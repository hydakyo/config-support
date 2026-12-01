import { fortiosStatements, readFortiDiscovery } from "./fortiShowParser.ts";
import { fgcpFortiLinkHardware } from "./fgcpHardware.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "./validator.ts";

export const fortiLinkSplitMembers = ["x1", "x2"] as const;
export const fgcpFortiLinkMembers = ["port25", "port26"] as const;
export const fortiLinkAggregateCommand = "show full-configuration system interface fortilink";
export const fortiLinkConnCommand = "execute switch-controller get-conn-status";
export const fortiLinkObservationMaxLength = 32 * 1024;
const defaultSwitchVersion = "7.6.6";
const defaultSwitchBuild = "1137";

export interface FortiLinkPairObservation {
  switchIdA: string;
  switchIdB: string;
  switchVersion: string;
  switchBuild: string;
}

export interface FortiLinkDirectObservation {
  switchId: string;
  switchVersion: string;
  switchBuild: string;
}

interface ManagementAddress {
  ipv4: string;
  mask: string;
}

interface ConsoleTarget {
  hostname: string;
  factoryHostname?: string;
  haPrimary?: true;
  requireNamedPrompt?: true;
  requireClosingPrompt?: true;
}

interface AggregateTarget extends ConsoleTarget {
  members?: readonly [string, string];
  directMember?: string;
  physicalPorts?: ReadonlySet<string>;
}

type SwitchPairTarget = ConsoleTarget & Pick<FortiLinkPairObservation, "switchIdA" | "switchIdB"> &
  Partial<Pick<FortiLinkPairObservation, "switchVersion" | "switchBuild">> & {
    expectedManagement?: ManagementAddress;
  };
type DirectSwitchTarget = Pick<ConsoleTarget, "hostname" | "factoryHostname"> & FortiLinkDirectObservation & {
  expectedManagement: ManagementAddress;
};

const prompt = /^(?:([A-Za-z0-9_.-]+)((?: ?\([A-Za-z0-9_.-]+\)){0,2}) ?)?# *(.*)$/;
const unsafeCapture = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu;
const switchRow = /^([A-Z0-9]{16}) v(\d+\.\d+\.\d+) \((\d+)\) Authorized\/Up 2 ([0-9.]+) [A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4} ([A-Z0-9]{16})$/;
const directCount = /^Managed-Switches: *1 \(UP: *1 DOWN: *0 MAX: *(\d+)\)$/;
const managedCount = /^Managed-Switches: *2 \(UP: *2 DOWN: *0 MAX: *(\d+)\)$/;
const haStaleManagedCount = /^Managed-Switches: *2 \(UP: *0 DOWN: *2 MAX: *(\d+)\)$/;

export function validFortiLinkSwitchId(value: string): boolean {
  return /^[A-Z0-9]{16}(?![\s\S])/.test(value);
}

function compactSpaces(line: string): string {
  return line.replace(/[ \t\u00a0]+/g, " ");
}

export function fortiLinkPrimaryContext(contextLabels: string, allowGlobal = false): string | undefined {
  const labels = [...contextLabels.toLowerCase().matchAll(/\(([^()]+)\)/g)].map(([, value]) => value);
  const contexts = labels.filter((label) => label !== "primary");
  if (new Set(labels).size !== labels.length || contexts.length > 1 ||
    contexts.some((label) => label !== "root" && !(allowGlobal && label === "global"))) return;
  return labels.sort().join(" ");
}

function readCapture(text: string, target: ConsoleTarget, command: string,
  allowGlobal = false): { lines: string[]; capturedHost?: string } | { error: string } {
  const full = `Dán một kết quả đầy đủ của \`${command}\` từ console FortiGate. Bỏ lọc và phân trang khi sao chép.`;
  if (text.length > fortiLinkObservationMaxLength || unsafeCapture.test(text)) return { error: full };
  const { hostname, factoryHostname, haPrimary, requireNamedPrompt, requireClosingPrompt } = target;
  if (!validHostname(hostname) || (factoryHostname !== undefined && !validHostname(factoryHostname))) {
    return { error: "Nhập hostname FortiGate hợp lệ tại bước Thiết bị." };
  }

  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  const opening = prompt.exec(compactSpaces(lines[0] ?? ""));
  const closing = prompt.exec(compactSpaces(lines.at(-1) ?? ""));
  if ((haPrimary || requireNamedPrompt || requireClosingPrompt) && !opening?.[1]) {
    const device = haPrimary ? "FortiGate Primary" : "FortiGate standalone";
    return { error: `Dán cả dòng lệnh \`${command}\` có hostname trong prompt của ${device} đã đối chiếu.` };
  }
  if (requireClosingPrompt && !closing?.[1]) {
    return { error: "Dán cả prompt cuối cùng của FortiGate sau kết quả lệnh." };
  }
  if (haPrimary && requireClosingPrompt) {
    const context = fortiLinkPrimaryContext(opening?.[2] ?? "", allowGlobal);
    if (context === undefined || context !== fortiLinkPrimaryContext(closing?.[2] ?? "", allowGlobal)) {
      return { error: "Dán cả prompt đầu và cuối từ cùng console FortiGate Primary trong đúng ngữ cảnh CLI." };
    }
  }
  let capturedHost: string | undefined;
  for (const match of [opening, closing]) {
    if (!match) continue;
    const [, host, contextLabels = ""] = match;
    const candidate = host?.toLowerCase();
    if (candidate) {
      if (capturedHost && candidate !== capturedHost) return { error: "Kết quả chứa prompt của hai FortiGate khác nhau." };
      if (candidate !== hostname.toLowerCase() && (haPrimary || candidate !== factoryHostname?.toLowerCase())) {
        return { error: "Hostname trong prompt khác hostname FortiGate đã khai báo. Kiểm tra đúng console rồi dán lại." };
      }
      capturedHost = candidate;
    }
    if (haPrimary && requireClosingPrompt) continue;
    const contexts = [...contextLabels.matchAll(/\(([^()]+)\)/g)].map(([, value]) => value.toLowerCase());
    if (haPrimary) {
      if (contexts.includes("secondary")) return { error: "Lấy output trên FortiGate đang giữ vai trò Primary. Prompt hiện báo Secondary." };
      if (contexts[0] === "primary") contexts.shift();
    } else if (contexts.includes("primary") || contexts.includes("secondary")) {
      return { error: "Profile này cần FortiGate standalone. Prompt hiện hiển thị vai trò HA." };
    }
    const [context] = contexts;
    if (contexts.length > 1 || (context && context !== "root" && !(allowGlobal && context === "global"))) {
      return { error: "Dùng console FortiGate trong VDOM root để lấy kết quả." };
    }
  }
  if (opening) {
    if (opening[3].toLowerCase() !== command) return { error: full };
    lines.shift();
  } else if (compactSpaces(lines[0] ?? "").toLowerCase() === command) {
    lines.shift();
  }
  if (closing) {
    if (closing[3]) return { error: full };
    lines.pop();
  }
  if (!lines.length || lines.some((line) => prompt.test(compactSpaces(line)))) return { error: full };
  return { lines, capturedHost };
}

function fortiLinkLacpReady(properties: ReadonlyMap<string, string>) {
  return properties.get("fortilink-neighbor-detect") === "fortilink" && properties.get("lacp-mode") === "active" &&
    properties.get("min-links") === "1" && properties.get("auto-auth-extension-device") === "disable";
}

function readAggregate(text: string, target: AggregateTarget) {
  const capture = readCapture(text, target, fortiLinkAggregateCommand, true);
  if ("error" in capture) return capture;
  const incomplete = "Dán toàn bộ cấu hình của interface fortilink trong VDOM root, từ config system interface đến end.";
  const lines = fortiosStatements(capture.lines.join("\n"));
  if (!lines) return { error: incomplete };
  const [table, edit, vdom] = lines.slice(0, 3).map(compactSpaces);
  if (table !== "config system interface" || !/^edit (?:fortilink|"fortilink")$/.test(edit) ||
    !/^set vdom (?:root|"root")$/.test(vdom) || lines.at(-2) !== "next" || lines.at(-1) !== "end" ||
    lines.slice(1).some((line) => /^config[ \t]+system\b/.test(line))) return { error: incomplete };

  const relevant = new Set(["status", "switch-controller-mgmt-vlan", "allowaccess", "ip", "mode", "fortilink-split-interface",
    "fortilink-neighbor-detect", "lacp-mode", "min-links", "auto-auth-extension-device"]);
  if (target.haPrimary) {
    relevant.add("member");
    relevant.add("lacp-ha-secondary");
  }
  const properties = new Map<string, string>();
  let configDepth = 0;
  for (const [index, line] of lines.entries()) {
    const statement = compactSpaces(line);
    if (statement.startsWith("config ")) configDepth++;
    if (statement === "end") {
      configDepth--;
      if (configDepth === 0 && index !== lines.length - 1) return { error: incomplete };
    }
    if (configDepth !== 1) continue;
    const match = /^(set|unset) ([a-z0-9_-]+)(?: (.*))?$/.exec(statement);
    if (!match || !relevant.has(match[2])) continue;
    const [, action, property, value = ""] = match;
    if (properties.has(property) || (action === "unset" && value)) return { error: incomplete };
    properties.set(property, action === "set" ? value : "");
  }
  if (target.haPrimary && properties.get("member")?.includes("/")) {
    return { error: "FortiLink đang dùng member dạng breakout. Tháo member breakout theo quy trình của đơn vị rồi đọc lại aggregate." };
  }
  // Full output can print unset defaults, for example unset ip6-allowaccess.
  const body = lines.map((line) => {
    const unset = /^unset[ \t]+([a-z0-9_-]+)$/i.exec(line);
    if (target.haPrimary && unset?.[1] === "member") return 'set member ""';
    return unset && !["vdom", "fortilink", "type", "member"].includes(unset[1].toLowerCase()) ? "#" : line;
  });
  const config = readFortiDiscovery(body.join("\n"), { allowEmptyFortiLink: target.haPrimary });
  if (config.error || config.interfaceObjects?.length !== 1) return { error: incomplete };

  const link = config.fortilinkObject;
  if (!link?.active) return { error: "Cần interface fortilink kiểu aggregate đã bật FortiLink trong VDOM root." };

  const { members } = link;
  const targetMembers = target.members ?? (target.haPrimary ? fgcpFortiLinkMembers : fortiLinkSplitMembers);
  const exactMembers = members.length === targetMembers.length && targetMembers.every((port) => members.includes(port));
  if (target.haPrimary) {
    if (!members.every((port) => target.physicalPorts?.has(port) ?? /^port(?:[1-9]|[1-3][0-9]|40)$/.test(port))) {
      return { error: "Kiểm tra danh sách member fortilink. Chỉ dùng cổng dữ liệu vật lý theo danh mục model đã chọn." };
    }
  } else if (target.directMember !== undefined) {
    if (!members.includes(target.directMember)) {
      return { error: `Cần member ${target.directMember} trên aggregate fortilink. Chỉnh member trên FortiGate rồi đọc lại.` };
    }
  } else if (!exactMembers) {
    return { error: `Cần aggregate fortilink đã bật FortiLink với đúng hai member ${targetMembers.join(" và ")}.` };
  }
  if ((properties.has("status") && properties.get("status") !== "up") ||
      (properties.has("switch-controller-mgmt-vlan") && properties.get("switch-controller-mgmt-vlan") !== "4094")) {
    return { error: "Kiểm tra fortilink đang bật và dùng VLAN quản lý 4094 trước khi tiếp tục." };
  }
  if (!target.haPrimary && ((properties.has("allowaccess") && !properties.get("allowaccess")?.split(" ").includes("fabric")) ||
      (properties.has("ip") && !isUnicastIpv4(properties.get("ip")?.split(/[ /]/)[0] ?? "")))) {
    return { error: "Kiểm tra IPv4 quản lý và quyền Security Fabric (allowaccess fabric) trên fortilink." };
  }
  const splitApplied = exactMembers && properties.get("fortilink-split-interface") === "enable" && fortiLinkLacpReady(properties) &&
    (!properties.has("lacp-ha-secondary") || properties.get("lacp-ha-secondary") === "enable");
  return { splitApplied, exactMembers, properties, members, capturedHost: capture.capturedHost };
}

export function readFortiLinkSplitAggregate(text: string, hostname: string, factoryHostname?: string, members?: readonly [string, string]):
  { verified: true; splitApplied: boolean; mclagApplied?: true; management?: ManagementAddress & { hostname: string }; error?: never } |
  { error: string; verified?: never; splitApplied?: never; mclagApplied?: never; management?: never } {
  const aggregate = readAggregate(text, { hostname, factoryHostname, members, requireNamedPrompt: members ? true : undefined });
  if ("error" in aggregate) return aggregate;
  if (members) {
    const management = verifiedManagement(aggregate.properties, 2);
    if (!management || !aggregate.capturedHost) {
      return { error: "Aggregate fortilink cần IPv4 tĩnh, subnet đủ chỗ cho hai switch và quyền Security Fabric (allowaccess fabric)." };
    }
    const properties = aggregate.properties;
    const mclagApplied = aggregate.exactMembers && properties.get("fortilink-split-interface") === "disable" && fortiLinkLacpReady(properties);
    return { verified: true, splitApplied: aggregate.splitApplied, ...(mclagApplied ? { mclagApplied: true } : {}),
      management: { ...management, hostname: aggregate.capturedHost } };
  }
  return { verified: true, splitApplied: aggregate.splitApplied };
}

export function readManagementAddress(value: string) {
  const [address, mask, extra] = value.split(" ");
  if (!mask && address.includes("/")) return parseCidr(address);
  if (!mask || extra !== undefined) return;
  const octets = mask.split(".");
  if (octets.length !== 4 || !octets.every((octet) => integerInRange(octet, 0, 255))) return;
  const bits = octets.map((octet) => Number(octet).toString(2).padStart(8, "0")).join("");
  if (!/^1+0*$/.test(bits)) return;
  const prefix = bits.replace(/0/g, "").length;
  return parseCidr(`${address}/${prefix}`);
}

function verifiedManagement(properties: ReadonlyMap<string, string>, switchCount: 1 | 2): ManagementAddress | undefined {
  const address = readManagementAddress(properties.get("ip") ?? "");
  if (!address || address.last - address.first < (switchCount === 2 ? 7 : 3) ||
    !properties.get("allowaccess")?.split(" ").includes("fabric") ||
    (properties.has("mode") && properties.get("mode") !== "static")) return;
  return { ipv4: address.address, mask: address.mask };
}

export function readFortiLinkDirectAggregate(text: string, hostname: string, factoryHostname: string | undefined, port: string, singleMember = false):
  ({ verified: true; directApplied: boolean; hostname: string; error?: never } & ManagementAddress) |
  { error: string; verified?: never; directApplied?: never; hostname?: never; ipv4?: never; mask?: never } {
  if (!/^[a-z][a-z0-9._-]{0,14}(?![\s\S])/.test(port) || /^(?:ha|mgmt)[0-9]*$/.test(port)) {
    return { error: "Chọn cổng FortiLink vật lý theo model trước khi đọc aggregate." };
  }
  const aggregate = readAggregate(text, { hostname, factoryHostname, directMember: port, requireNamedPrompt: true });
  if ("error" in aggregate) return aggregate;
  if (singleMember && aggregate.members.length !== 1) {
    return { error: `Profile này dùng aggregate fortilink với duy nhất member ${port}. Đối chiếu membership rồi đọc lại.` };
  }
  const { properties } = aggregate;
  if (properties.has("min-links") && properties.get("min-links") !== "1") {
    return { error: "Đường FortiLink trực tiếp dùng một cáp. Đặt min-links 1 trên aggregate rồi đọc lại." };
  }
  const management = verifiedManagement(properties, 1);
  if (!management || !aggregate.capturedHost) {
    return { error: "Aggregate fortilink cần IPv4 tĩnh, subnet đủ chỗ cho switch và quyền Security Fabric (allowaccess fabric)." };
  }
  const directApplied = properties.get("fortilink-split-interface") === "disable" &&
    properties.get("auto-auth-extension-device") === "disable";
  return { verified: true, directApplied, hostname: aggregate.capturedHost, ...management };
}

export function readFgcpFortiLinkAggregate(text: string, primaryHostname: string, device?: DeviceCatalogEntry, mode?: "mclag"):
  { verified: true; splitApplied: boolean; mclagApplied?: true; splitEnabled?: true; exactMembers: boolean; members: string[]; ipv4: string; mask: string; error?: never } |
  { error: string; verified?: never; splitApplied?: never; mclagApplied?: never; splitEnabled?: never; exactMembers?: never; members?: never; ipv4?: never; mask?: never } {
  const hardware = device && fgcpFortiLinkHardware(device);
  if (device && !hardware) return { error: "Chọn model, build và revision có profile FGCP + FortiLink Split." };
  const physicalPorts = device && new Set(device.ports.filter(({ name, physical, cliNameVerified }) =>
    physical && cliNameVerified !== false && !hardware?.heartbeat.includes(name)).map(({ name }) => name));
  const aggregate = readAggregate(text, { hostname: primaryHostname, haPrimary: true, members: hardware?.fortiLink, physicalPorts,
    requireClosingPrompt: mode === "mclag" ? true : undefined });
  if ("error" in aggregate) return aggregate;
  const { splitApplied, exactMembers, members, properties } = aggregate;
  const management = verifiedManagement(properties, 2);
  if (!management) {
    return { error: "Aggregate fortilink cần IPv4 tĩnh, subnet đủ chỗ cho hai switch và quyền Security Fabric (allowaccess fabric)." };
  }
  const secondaryEnabled = properties.get("lacp-ha-secondary") === "enable";
  const splitEnabled = mode === "mclag" && properties.get("fortilink-split-interface") === "enable";
  const mclagApplied = mode === "mclag" && exactMembers && secondaryEnabled && fortiLinkLacpReady(properties) &&
    properties.get("fortilink-split-interface") === "disable";
  return { verified: true, splitApplied: splitApplied && (mode !== "mclag" || secondaryEnabled),
    ...(mclagApplied ? { mclagApplied: true } : {}), ...(splitEnabled ? { splitEnabled: true } : {}), exactMembers, members, ...management };
}

function readSwitchRows(text: string, target: ConsoleTarget, switchCount: 1 | 2) {
  const capture = readCapture(text, target, fortiLinkConnCommand);
  if ("error" in capture) return capture;
  const [vdom, link, header, ...rows] = capture.lines.map(compactSpaces);
  const summary = rows.pop() ?? "";
  // Fortinet documents a stale zero-UP summary on HA Primary even though each switch is Authorized/Up.
  const footer = switchCount === 1 ? directCount.exec(summary)
    : managedCount.exec(summary) ?? (target.haPrimary ? haStaleManagedCount.exec(summary) : null);
  if (rows.at(-1)?.startsWith("Flags: ")) rows.pop();
  if (vdom !== "Managed-devices in current vdom root:" || !/^FortiLink interface *: *fortilink$/.test(link) ||
    !/^SWITCH-ID VERSION STATUS FLAG (?:ADDRESS|ADD) JOIN-TIME SERIAL$/.test(header) ||
    rows.length !== switchCount || !footer || !integerInRange(footer[1], switchCount, Number.MAX_SAFE_INTEGER)) {
    if (target.haPrimary) return { error: "Cần bảng đầy đủ của fortilink trong VDOM root từ Primary, có đúng hai switch." };
    return { error: `Cần bảng đầy đủ của fortilink trong VDOM root, có đúng ${switchCount} switch với tổng UP: ${switchCount} và DOWN: 0.` };
  }
  return { rows };
}

function checkSwitchRows(rows: readonly string[], switchIds: readonly string[], switchVersion: string, switchBuild: string,
  expected?: ManagementAddress): string | undefined {
  const management = expected && readManagementAddress(`${expected.ipv4} ${expected.mask}`);
  if (expected && !management) return "Đọc lại IPv4 và subnet mask trên aggregate FortiLink đã xác minh.";
  const switches = switchIds.length === 1 ? "Switch" : "Cả hai switch";
  const found = new Set<string>();
  const addresses = new Set<string>();
  for (const row of rows) {
    const match = switchRow.exec(row);
    if (!match) return `${switches} phải Authorized/Up qua Layer 2 và hoàn tất đồng bộ.`;
    const [, key, version, build, address, serial] = match;
    if (version !== switchVersion || build !== switchBuild) {
      return `${switches} phải chạy FortiSwitchOS ${switchVersion} build ${switchBuild} theo profile đã chọn.`;
    }
    if (key !== serial || !switchIds.includes(serial) || found.has(serial)) {
      return "Đối chiếu SWITCH-ID và SERIAL với serial đã khai báo. Mỗi switch mới dùng chính serial làm SWITCH-ID.";
    }
    if (!isUnicastIpv4(address) || addresses.has(address)) {
      return "Kiểm tra DHCP FortiLink. Mỗi switch cần một địa chỉ IPv4 quản lý hợp lệ và riêng.";
    }
    if (management) {
      const lease = parseCidr(`${address}/32`);
      if (!lease || lease.first <= management.first || lease.first >= management.last || address === management.address) {
        return "Địa chỉ quản lý switch cần nằm trong subnet FortiLink đã đối chiếu và khác IP của FortiGate.";
      }
    }
    found.add(serial);
    addresses.add(address);
  }
}

function validSwitchRelease(version: string, build: string): boolean {
  return /^\d+\.\d+\.\d+(?![\s\S])/.test(version) && /^\d+(?![\s\S])/.test(build);
}

export function readFortiLinkDirectSwitch(text: string, target: DirectSwitchTarget):
  { observation: FortiLinkDirectObservation; error?: never } | { error: string; observation?: never } {
  const { switchVersion, switchBuild, expectedManagement } = target;
  if (target.switchId && !validFortiLinkSwitchId(target.switchId)) return { error: "Nhập serial FortiSwitch gồm 16 chữ in hoa hoặc chữ số, hoặc để trống để đọc từ bảng kết nối." };
  if (!validSwitchRelease(switchVersion, switchBuild)) return { error: "Chọn phiên bản và build FortiSwitchOS đã đối chiếu." };
  const captured = readSwitchRows(text, { ...target, requireNamedPrompt: true }, 1);
  if ("error" in captured) return captured;
  const switchId = target.switchId || switchRow.exec(captured.rows[0])?.[1] || "";
  const error = checkSwitchRows(captured.rows, [switchId], switchVersion, switchBuild, expectedManagement);
  return error ? { error } : { observation: { switchId, switchVersion, switchBuild } };
}

export function readFortiLinkPair(text: string, target: SwitchPairTarget):
  { observation: FortiLinkPairObservation; error?: never } | { error: string; observation?: never } {
  const { switchIdA, switchIdB, switchVersion = defaultSwitchVersion, switchBuild = defaultSwitchBuild, expectedManagement } = target;
  if (!validFortiLinkSwitchId(switchIdA) || !validFortiLinkSwitchId(switchIdB) || switchIdA === switchIdB) {
    return { error: "Nhập hai serial FortiSwitch khác nhau, mỗi serial gồm 16 chữ in hoa hoặc chữ số." };
  }
  if (!validSwitchRelease(switchVersion, switchBuild)) return { error: "Chọn phiên bản và build FortiSwitchOS đã đối chiếu." };
  const captured = readSwitchRows(text, { ...target, requireNamedPrompt: expectedManagement ? true : target.requireNamedPrompt }, 2);
  if ("error" in captured) return captured;
  const error = checkSwitchRows(captured.rows, [switchIdA, switchIdB], switchVersion, switchBuild, expectedManagement);
  return error ? { error } : { observation: { switchIdA, switchIdB, switchVersion, switchBuild } };
}
