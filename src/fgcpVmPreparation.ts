import { fortiRefcountCommands, readFortiRefcount, type FortiRefTarget } from "./fortiRefcount.ts";
import { fortiConsolePrompt, fortiosStatements } from "./fortiShowParser.ts";
import { fgcpVmSelectedPort, isFgcpVmConsoleTarget, type FgcpVmHeartbeatPort } from "./fgcpVmDesign.ts";
import { parseFortinetIdentity } from "./identityFirewalls.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { integerInRange, parseCidr } from "./validator.ts";

export const fgcpVmPrepMaxLength = 48_000;

export type { FgcpVmHeartbeatPort } from "./fgcpVmDesign.ts";
type Address = { address: string; mask: string };
type Device = Pick<DeviceCatalogEntry, "model" | "version" | "build">;
export type FgcpVmResources = { vcpu: number; vcpuLimit: number; ramMb: number };

export interface FgcpVmPreparation extends Device {
  hostname: string;
  serial: string;
  port: FgcpVmHeartbeatPort;
  mac: string;
  address?: Address;
  resources?: FgcpVmResources;
}

type Result = { observation: FgcpVmPreparation; error?: never } | { error: string; observation?: never };

const badCapture = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu;
const cliError = /^(?:command fail|command parse error|parse error|unknown action|invalid command|permission denied|access denied|entry is not found|return code|(?:error|warning) *:)/i;
const incomplete = "Dán đủ bốn lệnh theo thứ tự trên cùng console của VM standalone. Giữ dòng lệnh, hostname và dấu nhắc # cuối. Bỏ lọc và phân trang.";

export function fgcpVmPrepCommands(port: FgcpVmHeartbeatPort): readonly string[] {
  return ["get system status", `diagnose netlink interface list ${port}`, `show full-configuration system interface ${port}`,
    ...fortiRefcountCommands([`interface/${port}`])];
}

function readTranscript(text: string, commands: readonly string[]) {
  if (text.length > fgcpVmPrepMaxLength) return;
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (badCapture.test(normalized)) return;
  const lines = fortiosStatements(normalized)?.map((line) => line.trim()).filter(Boolean);
  if (!lines) return;
  const bodies: string[][] = [];
  let hostname = "";
  let closed = false;
  for (const line of lines) {
    const prompt = fortiConsolePrompt.exec(line);
    if (prompt) {
      const [, host, qualifier, , symbol, command] = prompt;
      if (!host || symbol !== "#" || (qualifier?.trim() && qualifier.trim().toLowerCase() !== "(root)") ||
        (hostname && hostname.toLowerCase() !== host.toLowerCase())) return;
      hostname ||= host;
      closed = !command;
      if (closed) continue;
      const invocation = command.toLowerCase().replace(/[ \t]+/g, " ");
      if (invocation !== commands[bodies.length]) return;
      bodies.push([]);
    } else {
      const body = bodies.at(-1);
      if (closed || !body || cliError.test(line)) return;
      body.push(line);
    }
  }
  if (closed && bodies.length === commands.length && bodies.every((body) => body.length)) return { hostname, bodies };
}

function statusValue(lines: readonly string[], key: string): string | undefined {
  let value: string | undefined;
  for (const line of lines) {
    const split = line.indexOf(":");
    if (split < 0 || line.slice(0, split).trim().toLowerCase() !== key) continue;
    if (value !== undefined) return;
    value = line.slice(split + 1).trim();
  }
  return value || undefined;
}

function readMac(lines: readonly string[], port: FgcpVmHeartbeatPort): string | undefined {
  const headers = lines.filter((line) => /^if=/i.test(line));
  if (headers.length !== 1) return;
  const fields = (line: string, key: string) => line.split(/[ \t]+/)
    .filter((token) => token.startsWith(key + "=")).map((token) => token.slice(key.length + 1));
  const [header] = headers;
  const headerMatches = ([key, value]: [string, string]) => {
    const matches = fields(header, key);
    return matches.length === 1 && matches[0] === value;
  };
  const physical: [string, string][] = [["if", port], ["family", "00"], ["type", "1"], ["link", "0"], ["master", "0"]];
  if (!physical.every(headerMatches)) return;
  const macs = lines.flatMap((line) => fields(line, "hw_addr"));
  const mac = macs[0]?.toLowerCase();
  if (macs.length === 1 && mac && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(mac) &&
    mac !== "00:00:00:00:00:00" && !(parseInt(mac.slice(0, 2), 16) & 1)) return mac;
}

function interfaceFields(lines: readonly string[], port: FgcpVmHeartbeatPort) {
  if (lines[0] !== "config system interface" || (lines[1] !== `edit "${port}"` && lines[1] !== `edit ${port}`) ||
    lines.at(-2) !== "next" || lines.at(-1) !== "end") return;
  const ipv4 = new Map<string, string>();
  const ipv6 = new Map<string, string>();
  let inIpv6 = false;
  let seenIpv6 = false;
  const body = lines.slice(2, -2);
  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    if (line === "config ipv6" && !seenIpv6) {
      inIpv6 = true;
      seenIpv6 = true;
    } else if (line === "end" && inIpv6) {
      inIpv6 = false;
    } else if (/^config [a-z0-9-]+$/.test(line) && line !== "config ipv6" && body[i + 1] === "end") {
      i++;
    } else {
      const field = /^(set|unset)[ \t]+([a-z0-9_-]+)(?:[ \t]+([\s\S]+))?$/i.exec(line);
      if (!field || (field[1] === "set") !== Boolean(field[3])) return;
      const fields = inIpv6 ? ipv6 : ipv4;
      const key = field[2].toLowerCase();
      if (fields.has(key)) return;
      fields.set(key, field[3] ?? "");
    }
  }
  if (!inIpv6) return { ipv4, ipv6 };
}

function permits(fields: ReadonlyMap<string, string>, constraints: Readonly<Record<string, RegExp>>): boolean {
  return Object.entries(constraints).every(([key, pattern]) => !fields.has(key) || pattern.test(fields.get(key)!));
}

export function readFgcpVmHeartbeatInterface(lines: readonly string[], port: FgcpVmHeartbeatPort, expected?: Address,
  joined = false): { error: string; address?: never } | { address?: Address; error?: never } {
  const fields = interfaceFields(lines, port);
  if (!fields || !/^(?:root|"root")$/.test(fields.ipv4.get("vdom") ?? "") || fields.ipv4.get("type") !== "physical" ||
    (fields.ipv4.get("mode") ?? (joined ? "static" : "")) !== "static" || !fields.ipv4.has("ip") ||
    (!joined && (!fields.ipv4.has("allowaccess") || (fields.ipv6.size > 0 && !fields.ipv6.has("ip6-allowaccess")))) ||
    !permits(fields.ipv4, ipv4Constraints) || !permits(fields.ipv6, ipv6Constraints)) {
    return { error: `Kiểm tra cấu hình ${port}. Dùng cổng vật lý ở root, VRF 0, static và Up. Bỏ truy cập quản trị, IP phụ, IPv6 đang hoạt động và DHCP relay.` };
  }
  if (joined && fields.ipv4.get("role") === "lan" && fields.ipv4.get("ip-managed-by-fortiipam") !== "disable") {
    return { error: `Đối chiếu IPAM trên ${port}. Cổng heartbeat có role LAN cần tắt quản lý IP từ FortiIPAM.` };
  }
  const ip = fields.ipv4.get("ip") ?? "";
  const addressed = !noIpv4.test(ip);
  const address = addressed ? readIpv4(ip) : undefined;
  if ((joined || addressed) && (!address || address.address !== expected?.address || address.mask !== expected.mask)) {
    return { error: joined ? `IPv4 hoặc subnet mask trên ${port} khác thiết kế heartbeat của node này.`
      : `Cổng ${port} phải để trống IPv4 hoặc đã đặt đúng IP heartbeat và subnet mask của node này.` };
  }
  return address ? { address: { address: address.address, mask: address.mask } } : {};
}

const empty = /^(?:""|'')?$/;
const off = /^(?:disable)?$/;
const noIpv4 = /^(?:0\.0\.0\.0(?:[ \t]+0\.0\.0\.0|\/0))?$/;
const noIpv6 = /^(?:(?:::|0(?::0){7})\/0)?$/;
const noIpv6Host = /^(?:::|0(?::0){7})?$/;
const unsetMac = /^(?:00:00:00:00:00:00)?$/;
const ipv4Constraints = {
  allowaccess: empty, vrf: /^(?:0)?$/, status: /^(?:up)?$/, "dedicated-to": /^(?:none)?$/,
  "secondary-ip": off, "dhcp-relay-service": off, "ip-managed-by-fortiipam": /^(?:disable|inherit-global)?$/,
  "management-ip": noIpv4, ipunnumbered: /^(?:0\.0\.0\.0)?$/, fortilink: off,
  interface: empty, aggregate: empty, member: empty, l2forward: off, "ips-sniffer-mode": off,
  "explicit-web-proxy": off, "explicit-ftp-proxy": off, "proxy-captive-portal": off,
  "vrrp-virtual-mac": off, "virtual-mac": unsetMac, macaddr: unsetMac, "eap-supplicant": off, "ike-saml-server": empty,
};
const ipv6Constraints = {
  "ip6-mode": /^(?:static)?$/, "ip6-address": noIpv6, "ip6-subnet": noIpv6,
  "ip6-allowaccess": empty, "ip6-upstream-interface": empty, "ip6-send-adv": off, "ip6-adv-rio": off,
  autoconf: off, "unique-autoconf-addr": off, "dhcp6-relay-service": off, "dhcp6-relay-ip": empty,
  "dhcp6-prefix-delegation": off, "dhcp6-information-request": off, "vrrp-virtual-mac6": off,
  "interface-identifier": noIpv6Host, vrip6_link_local: noIpv6Host, "dhcp6-relay-source-ip": noIpv6Host,
};

function readIpv4(value: string): Address | undefined {
  const parts = value.split(/[ \t]+/);
  if (parts.length === 1) return parseCidr(value);
  if (parts.length !== 2) return;
  const octets = parts[1].split(".");
  if (octets.length !== 4 || !octets.every((octet) => integerInRange(octet, 0, 255))) return;
  const bits = octets.map((octet) => Number(octet).toString(2).padStart(8, "0")).join("");
  if (/^1+0*$/.test(bits)) return parseCidr(`${parts[0]}/${bits.replace(/0+$/, "").length}`);
}

export function readFgcpVmResourceLimits(lines: readonly string[]): FgcpVmResources | false | undefined {
  const match = /^(\d+)\s+CPUs?\s*\/\s*(\d+)\s+allowed,\s+(\d+)\s+MB RAM(?:\s*\/\s*(\d+)\s+MB allowed)?$/i
    .exec(statusValue(lines, "vm resources") ?? "");
  if (!match) return;
  const [vcpu, vcpuLimit, ramMb, ramLimit] = match.slice(1).map(Number);
  const valid = [vcpu, vcpuLimit, ramMb].every(Number.isSafeInteger) && vcpu > 0 && vcpu <= vcpuLimit && ramMb > 0 &&
    (match[4] === undefined || (Number.isSafeInteger(ramLimit) && ramMb <= ramLimit));
  return valid ? { vcpu, vcpuLimit, ramMb } : false;
}

export function readFgcpVmPreparation(text: string, { device, port, expected }: {
  device: Device;
  port: FgcpVmHeartbeatPort;
  expected?: Address;
}): Result {
  if (!isFgcpVmConsoleTarget(device) || fgcpVmSelectedPort(port) !== port) {
    return { error: "Chọn một cổng heartbeat trong port2–port4 cho profile FortiGate-VM HA có hỗ trợ." };
  }
  const commands = fgcpVmPrepCommands(port);
  const capture = readTranscript(text, commands);
  if (!capture) return { error: incomplete };
  const { hostname, bodies: [system, nic, configuration, references] } = capture;
  const identity = parseFortinetIdentity(system.join("\n"));
  const detected = identity && "identity" in identity ? identity.identity : undefined;
  if (!detected || detected.os !== "FortiOS" || detected.model !== device.model || detected.version !== device.version ||
    detected.build !== device.build || !/\(GA(?:\.[MF])?\)$/i.test(statusValue(system, "version") ?? "")) {
    return { error: `Kết quả cần đúng ${device.model} · FortiOS ${device.version} build ${device.build} GA.` };
  }
  if (detected.scopeIssue || !/^standalone$/i.test(statusValue(system, "current ha mode") ?? "") ||
    !/^nat$/i.test(statusValue(system, "operation mode") ?? "") || !/^root$/i.test(statusValue(system, "current virtual domain") ?? "") ||
    !/^disable$/i.test(statusValue(system, "virtual domain configuration") ?? "") ||
    !/^1 in NAT mode,\s*0 in TP mode$/i.test(statusValue(system, "virtual domains status") ?? "")) {
    return { error: "Dùng FortiGate-VM standalone ở chế độ NAT, VDOM root với multi-VDOM tắt trước khi ghép." };
  }
  const serial = statusValue(system, "serial-number");
  if (!serial || !/^FGVM[A-Z0-9]{12}$/.test(serial) || statusValue(system, "hostname")?.toLowerCase() !== hostname.toLowerCase()) {
    return { error: "Đối chiếu serial FortiGate-VM và hostname trong get system status của đúng node." };
  }
  if (/^FGVM(?:00|EV)/.test(serial) || !/^valid$/i.test(statusValue(system, "license status") ?? "")) {
    return { error: "Node cần license riêng đã kích hoạt. Kiểm tra dòng License Status: Valid và serial của FortiGate-VM." };
  }
  const resources = readFgcpVmResourceLimits(system);
  if (resources === false) {
    return { error: "CPU hoặc RAM của VM nằm ngoài giới hạn license. Đối chiếu VM Resources và điều chỉnh trên hypervisor." };
  }

  const mac = readMac(nic, port);
  if (!mac) return { error: `Cần MAC unicast của đúng vNIC ${port}, độc lập với bridge hoặc aggregate, trong kết quả diagnose netlink interface list.` };
  const { address, error: interfaceIssue } = readFgcpVmHeartbeatInterface(configuration, port, expected);
  if (interfaceIssue) return { error: interfaceIssue };

  const target: FortiRefTarget = `interface/${port}`;
  const checkedReferences = readFortiRefcount([`${hostname} # ${commands[3]}`, ...references, `${hostname} #`].join("\n"), undefined, [target], true);
  if ("error" in checkedReferences || checkedReferences.reports[target]?.length !== 0) {
    return { error: `Cần kết quả refcnt bằng 0 cho ${port}. Xử lý các tham chiếu trên console rồi đọc lại.` };
  }
  return { observation: { model: device.model, version: device.version, build: device.build, hostname, serial, port, mac,
    ...(address ? { address } : {}), ...(resources ? { resources } : {}) } };
}
