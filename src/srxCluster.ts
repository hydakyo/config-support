import type { SrxClusterFactoryCapture, SrxClusterInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { DeviceCatalogEntry, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import { srx, supportsSrx } from "./platforms/srx.ts";
import { resolvePortSelection, splitPortRow } from "./portRange.ts";
import { preflightFilename } from "./preflight.ts";
import { srxClusterObservationCommands } from "./srxClusterObservation.ts";
import { srxFactoryKey, type SrxClusterFactoryObservation, type SrxFactoryTarget } from "./srxFactoryObservation.ts";
import { integerInRange, parseCidr, validHostname, type ParsedAddress } from "./validator.ts";

const chassisGuide = "https://www.juniper.net/documentation/us/en/software/junos/chassis-cluster-security-devices/topics/task/chassis-cluster-srx-series-creating.html";
const portGuide = "https://www.juniper.net/documentation/us/en/software/junos/chassis-cluster-security-devices/topics/concept/chassis-cluster-srx-series-node-interface-understanding.html";
const clusterGuide = "https://www.juniper.net/documentation/us/en/software/junos/chassis-cluster-security-devices/topics/topic-map/security-chassis-cluster-verification.html";
const commandGuide = "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/command/set-chassis-cluster-clusterid-node-reboot.html";
const rethGuide = "https://www.juniper.net/documentation/us/en/software/junos/chassis-cluster-security-devices/topics/topic-map/security-chassis-cluster-active-passive-deployments.html";
const rethLacpGuide = "https://www.juniper.net/documentation/us/en/software/junos/chassis-cluster-security-devices/topics/topic-map/security-chassis-cluster-redundant-ethernet-lag-interfaces.html";

export const srxClusterFiles = { cleanupA: "00-srx-factory-a.cli", cleanupB: "00-srx-factory-b.cli", nodeA: "01-srx-cluster-node-a.cli", nodeB: "02-srx-cluster-node-b.cli",
  baseline: "03-srx-cluster-baseline.cli", reth: "04-srx-cluster-reth.cli" } as const;

const renumbering = { SRX300: 1, SRX320: 3, SRX340: 5, SRX345: 5 } as const;
const maximumLogicalInterfaces = 1024;
const maximumRethMembersPerNode = 4;
const rowCharacterLimit = 64_000;
const badRowCharacters = /[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}/u;
const factoryLan = parseCidr("192.168.1.1/24")!;
const largeFactoryLan = parseCidr("192.168.2.1/24")!;

type Side = 0 | 1;
type RethVlan = { tag: string; cidr: string };
type Reth = { name: string; id: number; membersA: string[]; membersB: string[]; cidr?: string; vlans: RethVlan[]; line: number };
export type SrxRethLink = { code: string; side: "A" | "B"; port: string; cliPort: string; reth: string; peerLag?: string };
type FactoryNode = {
  side: "a" | "b";
  target: SrxFactoryTarget;
  targetKey: string;
  manualPorts: string[];
  capture?: SrxClusterFactoryCapture;
  reading?: SrxClusterFactoryObservation;
  remove: string[];
};
export type SrxClusterFactoryReview = {
  nodes: readonly [FactoryNode, FactoryNode];
  pairIssue?: string;
  pairMatches: boolean;
  awaitsCleanup: boolean;
  blocksSetup: boolean;
};
type SrxClusterPlan = {
  issues: Issue[];
  bootstrapReady: boolean;
  baselineReady: boolean;
  reths: Reth[];
  network?: string;
};

function confirmedFactoryReading(targetKey: string, ports: readonly string[], capture?: SrxClusterFactoryCapture) {
  const reading = capture?.reading;
  return capture?.targetKey === targetKey && reading?.targetKey === targetKey && (!capture.serial || reading.serial === capture.serial) &&
    ports.every((port) => reading.ports[port] === "empty" || reading.ports[port] === "factory-trust") ? reading : undefined;
}

export function updateSrxClusterFactoryCapture(settings: SrxClusterInput, review: SrxClusterFactoryReview,
  side: "a" | "b", capture?: SrxClusterFactoryCapture): SrxClusterInput {
  const next = settings.observation ? {} : { ...settings.factoryPreparation };
  if (!settings.observation && review.pairMatches) for (const node of review.nodes) {
    if (node.capture && node.reading) next[node.side] = { ...node.capture, serial: node.reading.serial };
  }
  next[side] = capture;
  const node = review.nodes[side === "a" ? 0 : 1];
  const incoming = confirmedFactoryReading(node.targetKey, node.target.ports, capture);
  const other = settings.observation ? undefined : review.nodes[side === "a" ? 1 : 0].reading;
  const cleanPair = incoming && other && incoming.serial !== other.serial && incoming.junos === other.junos &&
    [incoming, other].every((reading) => Object.values(reading.ports).every((state) => state === "empty"));
  return { ...settings, factoryPreparation: next, setupReadRequired: cleanPair ? undefined : true,
    prepared: undefined, observation: undefined, fabricReviewed: undefined };
}

export function supportsSrxCluster(device?: DeviceCatalogEntry): boolean {
  return !!device && Object.hasOwn(renumbering, device.model) && supportsSrx(device);
}

export function srxClusterHardware(device: DeviceCatalogEntry) {
  const nodeBSlot = renumbering[device.model as keyof typeof renumbering];
  const managementPhysical = nodeBSlot === 5 ? "MGMT" : "0/0";
  const ports = device.ports.flatMap(({ name, label, media, physical, cliNameVerified, frontPanelNumber: id }) => {
    if (!nodeBSlot || !physical || cliNameVerified === false || id === undefined || !integerInRange(id, 0, 15) ||
      name !== `ge-0/0/${id}` || id === "1" || (id === "0" && nodeBSlot !== 5)) return [];
    return [{ id, label: `${label} · ${media}` }];
  });
  return { nodeBSlot, managementPhysical, ports, portNumbers: new Map(ports.map(({ id }) => [id, id])) };
}

export function srxClusterObservationKey(device: DeviceCatalogEntry, inputHostname: string, settings: SrxClusterInput): string {
  const { peerHostname, clusterId, fabricPort } = settings;
  return JSON.stringify([device.vendor, device.os, device.model, device.version, device.build, device.hardwareRevision,
    inputHostname, peerHostname, clusterId, fabricPort]);
}

export function srxClusterPreparationCommands(device: DeviceCatalogEntry, settings: SrxClusterInput): readonly string[] {
  const hardware = srxClusterHardware(device);
  const eligible = hardware.portNumbers;
  const ports = new Set(["ge-0/0/1", "fxp0"]);
  if (hardware.managementPhysical === "0/0") ports.add("ge-0/0/0");
  if (eligible.has(settings.fabricPort)) ports.add(`ge-0/0/${settings.fabricPort}`);
  if (settings.ports.length <= rowCharacterLimit) for (const line of settings.ports.split(/\r?\n/)) {
    const [name, a, b] = splitPortRow(line);
    const reth = name.toLowerCase();
    if (reth.startsWith("reth") && integerInRange(reth.slice(4), 0, 127)) ports.add(reth);
    for (const token of [a, b]) {
      if (!token) continue;
      const members = resolvePortSelection(token, eligible);
      if (typeof members !== "string") for (const port of members.names) ports.add(`ge-0/0/${port}`);
    }
  }
  const references = `(^|[^A-Za-z0-9_./-])(${[...ports].sort().join("|")})([.][0-9]+)?([^A-Za-z0-9_./-]|$)`;
  const globals = "^((set|deactivate) (groups|interfaces interface-range|system host-name|system configuration-database ephemeral instance)( |$))|(^| )apply-groups(-except)?( |$)";
  return ["show version | no-more", "show chassis hardware | no-more", "show chassis cluster status | no-more",
    "show interfaces terse | no-more", `show configuration | display set | match "${references}" | count`,
    `show configuration | display set | match "${globals}" | count`, 'show ephemeral-configuration instance default | except "^## " | count'];
}

function overlaps(a: ParsedAddress, b: ParsedAddress): boolean {
  return a.first <= b.last && b.first <= a.last;
}

function chassisPort(side: Side, nodeBSlot: number, port: string): string {
  return `ge-${side === 0 ? 0 : nodeBSlot}/0/${port}`;
}

function rethLinks(reths: readonly Reth[], nodeBSlot: number): SrxRethLink[] {
  return reths.flatMap(({ name, id, membersA, membersB }) => ([0, 1] as const).flatMap((node) => {
    const [side, members] = node === 0 ? ["A", membersA] as const : ["B", membersB] as const;
    return members.map((port, index) => ({
      code: `DATA-${side}${id}${members.length > 1 ? `.${index + 1}` : ""}`,
      side, port: `0/${port}`, cliPort: chassisPort(node, nodeBSlot, port), reth: name,
      peerLag: members.length > 1 ? `LAG ${side} · ${name}` : undefined,
    }));
  }));
}

function factoryReview(input: ProjectInput, settings: SrxClusterInput, device: DeviceCatalogEntry,
  plan: SrxClusterPlan, hardware: ReturnType<typeof srxClusterHardware>): SrxClusterFactoryReview | undefined {
  if (!plan.baselineReady || plan.issues.length) return;
  const factoryLanPorts = new Set(device.ports.filter(({ vlan }) => vlan).map(({ name }) => name));
  const hostname = input.device.hostname;
  function node(side: FactoryNode["side"]): FactoryNode {
    // Both appliances still use their standalone interface names at this stage.
    const selected = [...new Set(["1", settings.fabricPort,
      ...plan.reths.flatMap(({ membersA, membersB }) => side === "a" ? membersA : membersB)])].map((port) => chassisPort(0, hardware.nodeBSlot, port));
    const target: SrxFactoryTarget = {
      hostname: side === "a" ? hostname : settings.peerHostname,
      ports: selected.filter((port) => factoryLanPorts.has(port)),
      aggregates: [],
      fingerprint: JSON.stringify(["srx-cluster-preparation", side, srxClusterObservationKey(device, hostname, settings), selected]),
    };
    const targetKey = srxFactoryKey(device, target);
    const current = settings.factoryPreparation?.[side];
    const capture = current?.targetKey === targetKey ? current : undefined;
    const reading = confirmedFactoryReading(targetKey, target.ports, capture);
    return { side, target, targetKey, capture, reading, remove: reading ? target.ports.filter((port) => reading.ports[port] === "factory-trust") : [],
      manualPorts: [hardware.managementPhysical === "MGMT" ? "fxp0" : "ge-0/0/0", ...selected.filter((port) => !factoryLanPorts.has(port))] };
  }

  const a = node("a");
  const b = node("b");
  const pairIssue = a.reading && b.reading ? a.reading.serial === b.reading.serial
    ? "Hai kết quả cùng serial. Dán lại từ hai console của hai SRX riêng."
    : a.reading.junos !== b.reading.junos ? "Hai kết quả khác bản Junos đang chạy. Đối chiếu build của cả hai node." : undefined : undefined;
  const pairMatches = Boolean(a.reading && b.reading && !pairIssue);
  const awaitsCleanup = a.remove.length > 0 || b.remove.length > 0;
  return { nodes: [a, b], pairIssue, pairMatches, awaitsCleanup, blocksSetup: awaitsCleanup || Boolean((a.capture || b.capture) && !pairMatches) };
}

function srxClusterPlan(input: ProjectInput, settings: SrxClusterInput, device: DeviceCatalogEntry, hardware: ReturnType<typeof srxClusterHardware>): SrxClusterPlan {
  const issues: Issue[] = [];
  const { peerHostname, clusterId, fabricPort, managementA, managementB, priorityA, priorityB } = settings;
  const report = (field: keyof SrxClusterInput, message: string, line?: number) => issues.push({ path: `deployment.${field}`,
    section: "interfaces", severity: "error", message: line === undefined ? message : `Dòng ${line} · ${message}`, line });
  const eligible = new Map(hardware.portNumbers);
  if (!validHostname(peerHostname) || input.device.hostname.toLowerCase() === peerHostname.toLowerCase()) {
    report("peerHostname", "Nhập hostname node B hợp lệ, khác node A.");
  }
  if (!integerInRange(clusterId, 1, 255)) report("clusterId", "Nhập Cluster ID từ 1 đến 255, duy nhất trong broadcast domain.");
  if (!eligible.has(fabricPort)) report("fabricPort", "Chọn một cổng GE tích hợp giống nhau trên hai node, dành riêng cho fabric.");
  eligible.delete(fabricPort);
  const bootstrapReady = validHostname(input.device.hostname) && !issues.length;

  const a = parseCidr(managementA);
  const b = parseCidr(managementB);
  const reserved = hardware.nodeBSlot === 5 ? [factoryLan, largeFactoryLan] : [factoryLan];
  if (!a || a.last === a.first) report("managementA", "Nhập IPv4/CIDR OOB trên fxp0 node A. Prefix cần đủ địa chỉ cho hai node.");
  if (!b || b.last === b.first || (a && (a.first !== b.first || a.last !== b.last || a.address === b.address))) {
    report("managementB", "Nhập IPv4/CIDR OOB node B khác node A và cùng subnet, gồm cả prefix.");
  }
  if (a && reserved.some((subnet) => overlaps(a, subnet))) report("managementA", "Chọn subnet OOB tách khỏi các subnet quản trị và LAN xuất xưởng.");
  if (!integerInRange(priorityA, 1, 254)) report("priorityA", "Nhập priority node A từ 1 đến 254.");
  if (!integerInRange(priorityB, 1, 254) || priorityB === priorityA) report("priorityB", "Nhập priority node B từ 1 đến 254 và khác node A.");
  const baselineReady = bootstrapReady && !issues.length;

  const claims = [...reserved, ...(a ? [a] : []), ...(b ? [b] : [])];
  const selectedA = new Set<string>();
  const selectedB = new Set<string>();
  const reths = new Map<string, Reth>();
  let logicalUnits = 0;

  function rows(field: "ports" | "vlans", enter: (row: string[], fail: (message: string) => void, line: number) => void) {
    const text = settings[field];
    if (text.length > rowCharacterLimit) {
      report(field, `Giới hạn ${rowCharacterLimit} ký tự cho bảng ${field === "ports" ? "reth" : "VLAN"}.`);
      return;
    }
    for (const [index, row] of text.split(/\r?\n/).entries()) {
      const line = index + 1;
      const fail = (message: string) => report(field, message, line);
      if (badRowCharacters.test(row)) fail("Dòng có ký tự điều khiển. Nhập lại cấu hình cổng.");
      else if (row.trim()) enter(splitPortRow(row), fail, line);
    }
  }

  function acceptSubnet(cidr: string, fail: (message: string) => void): boolean {
    const address = parseCidr(cidr);
    if (!address) fail("Nhập IPv4/CIDR khả dụng cho interface dùng chung của cụm.");
    else if (claims.some((subnet) => overlaps(address, subnet))) fail("Subnet dùng chung chồng lấn với OOB, subnet xuất xưởng hoặc interface dữ liệu khác.");
    else {
      claims.push(address);
      return true;
    }
    return false;
  }

  rows("ports", ([raw = "", portA = "", portB = "", ...addresses], fail, line) => {
    const name = raw.toLowerCase();
    const id = name.slice(4);
    if (!name.startsWith("reth") || !integerInRange(id, 0, 127) || reths.has(name) || addresses.length > 1) {
      fail("Dùng reth0–reth127 duy nhất, cổng hoặc dải cổng của A và B, rồi thêm IPv4/CIDR nếu chạy untagged.");
      return;
    }
    const a = resolvePortSelection(portA, eligible);
    const b = resolvePortSelection(portB, eligible);
    if (typeof a === "string" || typeof b === "string") {
      const detail = typeof a === "string" ? `Node A · ${a}` : `Node B · ${b}`;
      fail(`${detail} Cổng OOB, control và fabric đã dành riêng.`);
      return;
    }
    const membersA = a.names;
    const membersB = b.names;
    if (Math.max(membersA.length, membersB.length) > maximumRethMembersPerNode ||
      (membersA.length === 1) !== (membersB.length === 1)) {
      fail("Dùng một cổng trên cả hai node cho reth thường, hoặc 2–4 cổng trên từng node cho LACP.");
      return;
    }
    if (membersA.some((port) => selectedA.has(port)) || membersB.some((port) => selectedB.has(port))) {
      fail("Một cổng trên cùng node chỉ được dùng trong một reth.");
      return;
    }
    const cidr = addresses[0];
    if (addresses.length && !acceptSubnet(cidr, fail)) return;
    membersA.forEach((port) => selectedA.add(port));
    membersB.forEach((port) => selectedB.add(port));
    reths.set(name, { name, id: Number(id), membersA, membersB, cidr, vlans: [], line });
    if (cidr) logicalUnits++;
  });

  rows("vlans", ([raw = "", tag = "", ...addresses], fail) => {
    const reth = reths.get(raw.toLowerCase());
    if (!reth || reth.cidr || !integerInRange(tag, 1, 4094) || reth.vlans.some((vlan) => vlan.tag === tag) || addresses.length !== 1) {
      fail("Chọn reth chưa có IP untagged, VLAN ID duy nhất từ 1 đến 4094 trên reth và IPv4/CIDR dùng chung.");
      return;
    }
    if (!acceptSubnet(addresses[0], fail)) return;
    reth.vlans.push({ tag, cidr: addresses[0] });
    logicalUnits++;
  });

  if (logicalUnits > maximumLogicalInterfaces) report("vlans", `Số logical interface reth vượt giới hạn ${maximumLogicalInterfaces} của profile.`);
  for (const { cidr, vlans, name, line } of reths.values()) {
    if (!cidr && !vlans.length) report("ports", `${name} cần IPv4/CIDR untagged hoặc ít nhất một dòng VLAN.`, line);
  }

  const rethList = [...reths.values()];
  const plan: SrxClusterPlan = { issues, bootstrapReady, baselineReady, reths: rethList };
  if (!baselineReady || issues.length || !rethList.length) return plan;

  const lines = [`set chassis cluster reth-count ${Math.max(...rethList.map(({ id }) => id)) + 1}`,
    `set chassis cluster redundancy-group 1 node 0 priority ${priorityA}`,
    `set chassis cluster redundancy-group 1 node 1 priority ${priorityB}`];
  for (const { name, cidr, membersA, membersB, vlans } of rethList) {
    for (const port of membersA) lines.push(`set interfaces ${chassisPort(0, hardware.nodeBSlot, port)} gigether-options redundant-parent ${name}`);
    for (const port of membersB) lines.push(`set interfaces ${chassisPort(1, hardware.nodeBSlot, port)} gigether-options redundant-parent ${name}`);
    lines.push(`set interfaces ${name} redundant-ether-options redundancy-group 1`);
    if (membersA.length > 1) lines.push(`set interfaces ${name} redundant-ether-options lacp active`);
    if (vlans.length) lines.push(`set interfaces ${name} vlan-tagging`);
    const units = cidr ? [{ tag: "0", cidr }] : vlans;
    for (const unit of units) {
      const prefix = `interfaces ${name} unit ${unit.tag}`;
      if (!cidr) lines.push(`set ${prefix} vlan-id ${unit.tag}`);
      lines.push(`set ${prefix} disable`, `set ${prefix} family inet address ${unit.cidr}`);
    }
  }
  plan.network = `${lines.join("\n")}\n`;
  return plan;
}

function sharedBaseline(input: ProjectInput, settings: SrxClusterInput, device: DeviceCatalogEntry, nodeBSlot: number) {
  const { ntpPrimary, ntpSecondary, dnsPrimary, dnsSecondary } = input.platform ?? {};
  const output = srx.generate({ ...input, deployment: undefined, platform: { ntpPrimary, ntpSecondary, dnsPrimary, dnsSecondary } }, device);
  const services = output.blocks.find(({ file }) => file === "01-baseline.cli")?.cli.trim().split("\n").slice(1) ?? [];
  const { peerHostname, managementA, managementB, fabricPort, priorityA, priorityB } = settings;
  const cli = [
    `set groups node0 system host-name ${input.device.hostname}`,
    `set groups node0 interfaces fxp0 unit 0 family inet address ${managementA}`,
    `set groups node1 system host-name ${peerHostname}`,
    `set groups node1 interfaces fxp0 unit 0 family inet address ${managementB}`,
    'set apply-groups "${node}"',
    `set interfaces fab0 fabric-options member-interfaces ${chassisPort(0, nodeBSlot, fabricPort)}`,
    `set interfaces fab1 fabric-options member-interfaces ${chassisPort(1, nodeBSlot, fabricPort)}`,
    `set chassis cluster redundancy-group 0 node 0 priority ${priorityA}`,
    `set chassis cluster redundancy-group 0 node 1 priority ${priorityB}`,
    ...services, "",
  ].join("\n");
  return { cli, issues: output.issues, controls: output.controls ?? [] };
}

function checklist(device: DeviceCatalogEntry, settings: SrxClusterInput, plan: SrxClusterPlan, hardware: ReturnType<typeof srxClusterHardware>,
  dataLinks: readonly SrxRethLink[], lacp: readonly string[], cleanup?: SrxClusterFactoryReview, primary?: Side): string {
  const slot = hardware.nodeBSlot;
  const row = (id: string, type: string, a: string, b: string, use: string) => `| ${id} | ${type} | ${a} | ${b} | ${use} |`;
  const primaryText = primary === undefined ? "console của RG0 Primary đã kiểm tra" : `console node ${primary === 0 ? "A" : "B"} đang giữ RG0 Primary`;
  return [
    "# Juniper SRX Chassis Cluster · Active/Passive", "",
    `Hai ${device.product} · ${device.os} ${device.version}.`,
    "> Target cho hai thiết bị mới. Kiểm tra hiện trạng qua từng console trước khi nạp.", "",
    "## Bảng đấu cáp", "",
    "| Mã link | Vai trò | Đầu trên node A | Đầu trên node B | Đầu nối |", "|---|---|---|---|---|",
    row("HA-CTRL", "HA control", "0/1 → fxp1", "0/1 → fxp1", "Nối trực tiếp hai chassis"),
    row("HA-FAB", "HA fabric", plan.bootstrapReady ? `0/${settings.fabricPort} → fab0 (${chassisPort(0, slot, settings.fabricPort)})` : "TBD",
      plan.bootstrapReady ? `0/${settings.fabricPort} → fab1 (${chassisPort(1, slot, settings.fabricPort)})` : "TBD", "Nối trực tiếp hai chassis · 1 GbE"),
    row("OOB-A", "OOB", `${hardware.managementPhysical} → fxp0`, "—", "Switch OOB · cổng TBD"),
    row("OOB-B", "OOB", "—", `${hardware.managementPhysical} → fxp0`, "Switch OOB · cổng TBD"),
    ...dataLinks.map(({ code, side, port, cliPort, reth, peerLag }) => row(code, "Data", side === "A" ? `${port} · ${cliPort}` : "—",
      side === "B" ? `${port} · ${cliPort}` : "—", `${peerLag ?? reth} · Switch dữ liệu ${side}, cổng TBD`)), "",
    "## Trình tự thao tác", "",
    "1. Giữ cáp dữ liệu và OOB rời, chuẩn bị console riêng và sao lưu hai thiết bị. Dùng show version và show chassis hardware để kiểm tra đúng model, Junos cùng build, phần cứng và hai serial riêng. Đối chiếu loại và vị trí card mở rộng, license, chế độ bảo mật, hai node standalone và thiết lập xác thực root trước khi commit đầu tiên.",
    "2. Đối chiếu cấu hình hiệu lực trên cả hai console. Chuẩn bị cổng 0/1, cổng OOB, cổng fabric và các cổng reth đã chọn để chúng sẵn sàng chuyển vai trò. Kiểm tra VLAN xuất xưởng, irb, DHCP client WAN cũ, DHCP server và pool OOB cũ, zones, NAT, routing, cấu hình kế thừa và ephemeral. Kiểm tra ZTP, USB và system autoinstallation để tránh Junos tái tạo cấu hình cổng fabric. Rà soát system host-name, interfaces fxp0 và apply-groups cũ để hai group node nhận đúng hostname và địa chỉ quản trị riêng.",
    "   Dùng nhóm lệnh riêng cho từng node tại Interfaces để đối chiếu cổng LAN. Nếu có khối dọn, đối chiếu serial trên console, vào configure exclusive, kiểm tra show | compare và commit check trước khi commit. Dán lại kết quả của node đã dọn để xác nhận các cổng đã trống.",
    ...(cleanup?.pairMatches ? cleanup.nodes.filter(({ remove }) => remove.length > 0).map(({ side, reading, remove }) =>
      `   - Node ${side.toUpperCase()} · serial ${reading!.serial} · \`${side === "a" ? srxClusterFiles.cleanupA : srxClusterFiles.cleanupB}\` cho ${remove.join(", ")}.`) : []),
    "3. Đối chiếu Cluster ID duy nhất trên các broadcast domain dự kiến. Nối trực tiếp hai đường HA theo bảng sau khi dọn cổng. Gán ID ở dấu nhắc operational. Khởi động node A (node0) trước, rồi mới khởi động node B (node1). Xác nhận console, ID và trạng thái của cả hai node.",
    `4. Dùng ${primaryText}. Sau khi xác nhận control Up, vào configure exclusive và nạp khối baseline dùng chung. So show | compare, chạy commit check rồi commit. Xác nhận hostname và địa chỉ quản trị riêng từng node qua console, fabric Up với đúng hai cổng, vai trò RG0 và trạng thái đồng bộ. Chỉ nối cáp OOB sau khi đã xác nhận IP đúng, không trùng và DHCP server cũ đã được xử lý. Cổng fxp0 theo profile dùng OOB cùng subnet. Kiểm tra dịch vụ DNS/NTP và tuyến quản trị theo thiết kế.`,
    ...(plan.network ? [
      "5. Kiểm tra lại RG0 Primary và fabric trước khi nạp khối reth qua configure exclusive. Giữ cáp dữ liệu rời. Đối chiếu cổng thành viên, reth-count và reth hiện có. Nếu đã nạp thiết kế cũ, rà soát diff để xử lý những member, unit và tùy chọn còn sót. Kiểm tra vai trò RG1, VLAN và trạng thái disable từng unit sau commit check và commit.",
      `6. Đối chiếu zone, host-inbound, policy, NAT, tuyến, quản trị và VLAN của switch đối tác. Chuẩn bị thử ở mạng cách ly.${lacp.length
        ? " Trước khi nối cáp LACP, tạo hai LAG 802.3ad độc lập cho mỗi reth theo nhãn A/B trong bảng. Hai LAG của cùng reth phải tới cùng mạng Layer 2 và VLAN dự kiến. Các member phải chạy cùng tốc độ và full duplex." : ""}`,
      "7. Khi đủ điều kiện, bỏ disable trên từng logical unit đã đối chiếu trong một candidate riêng. Kiểm tra diff, commit check rồi commit. Đối chiếu interface, route, lưu lượng và thử failover theo kế hoạch. Xác minh RG1 giữ tất cả reth trên cùng một node. Với yêu cầu failover do lỗi đường data, thiết kế interface-monitor trên RG1 và thử riêng khi các liên kết dữ liệu đã hoạt động.",
      ...(lacp.length ? ["   Khi thử failover, đối chiếu đúng bundle phía switch và các link đang Collecting/Distributing trên node giữ RG1 ở mỗi lượt.",
        ...lacp.map((name) => `   - \`show lacp interfaces ${name}\``)] : []),
    ] : []),
    "", "## Tài liệu chính hãng", "",
    `- [Chuẩn bị phần cứng và cấu hình hiện tại](${chassisGuide})`,
    `- [Cổng control, management và đánh số slot](${portGuide})`,
    `- [Cluster ID và node ID](${commandGuide})`,
    `- [Xác minh Chassis Cluster](${clusterGuide})`,
    `- [Active/Passive và redundant Ethernet](${rethGuide})`,
    ...(lacp.length ? [`- [LACP trên reth và LAG theo từng node](${rethLacpGuide})`] : []), "",
  ].join("\n");
}

export function generateSrxCluster(input: ProjectInput, settings: SrxClusterInput, result: Generation): Generation {
  const { device, previewBlocks, files, blocks, issues } = result;
  if (!device || !supportsSrxCluster(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn hai SRX300, SRX320, SRX340 hoặc SRX345 cùng model chạy Junos OS 24.4R2-S5." });
    return result;
  }
  const hardware = srxClusterHardware(device);
  const plan = srxClusterPlan(input, settings, device, hardware);
  const dataLinks = plan.network ? rethLinks(plan.reths, hardware.nodeBSlot) : [];
  const lacp = plan.network ? plan.reths.filter(({ membersA }) => membersA.length > 1).map(({ name }) => name) : [];
  if (dataLinks.length) result.srxRethLinks = dataLinks;
  issues.push(...plan.issues);
  const factory = factoryReview(input, settings, device, plan, hardware);
  const prepared = plan.bootstrapReady && settings.prepared === true && !factory?.blocksSetup;
  const record = settings.observation;
  const primary = prepared && record?.key === srxClusterObservationKey(device, input.device.hostname, settings) &&
    record.clusterId === Number(settings.clusterId) && (record.primary === 0 || record.primary === 1) ? record.primary : undefined;
  const fabricReady = primary !== undefined && settings.fabricReviewed === true;
  const cleanup = prepared || record ? undefined : factory;
  if (factory && (cleanup || record || settings.setupReadRequired)) result.srxClusterFactoryReview = factory;
  const setupBlocked = Boolean(record || factory?.blocksSetup || (settings.setupReadRequired && !factory?.pairMatches) ||
    (!factory && (settings.factoryPreparation?.a || settings.factoryPreparation?.b)));

  function include(file: string, title: string, cli: string, detail: string, ready: boolean) {
    previewBlocks.push({ file, title, cli, detail });
    if (ready) {
      blocks.push({ title, cli });
      files.push({ name: file, text: cli, detail });
    }
  }
  function pending(field: keyof SrxClusterInput, message: string) {
    issues.push({ path: `deployment.${field}`, severity: "error", section: "interfaces", pending: true, message });
  }

  if (cleanup?.pairMatches) for (const { side, target, reading, remove } of cleanup.nodes) {
    if (!reading || !remove.length) continue;
    const file = side === "a" ? srxClusterFiles.cleanupA : srxClusterFiles.cleanupB;
    const cli = `${remove.map((port) => `delete interfaces ${port} unit 0`).join("\n")}\n`;
    include(file, `SRX HA · Dọn cổng LAN node ${side.toUpperCase()}`, cli,
      `Dùng console của ${target.hostname} có serial ${reading.serial}, khi node còn standalone và cáp dữ liệu rời. Vào configure exclusive, kiểm tra show | compare và commit check trước khi commit. Đọc lại các cổng sau khi dọn.`, true);
  }
  if (cleanup?.blocksSetup) pending("factoryPreparation", cleanup.pairIssue ?? (cleanup.pairMatches
    ? "Còn cổng đã chọn thuộc VLAN xuất xưởng. Dọn trên từng console rồi dán lại kết quả để xác nhận cổng đã trống."
    : "Đọc đủ kết quả hợp lệ từ hai console để xác nhận quá trình dọn cổng."));

  if (plan.bootstrapReady && !setupBlocked) {
    const setupReady = prepared;
    const stage = "Dọn cổng và kiểm tra cáp HA trước khi nạp. Reboot theo checklist sau khi gán ID.";
    include(srxClusterFiles.nodeA, "SRX HA · Cluster ID node A", `set chassis cluster cluster-id ${settings.clusterId} node 0\n`,
      `Operational mode trên console node A (${input.device.hostname}). ${stage}`, setupReady);
    include(srxClusterFiles.nodeB, "SRX HA · Cluster ID node B", `set chassis cluster cluster-id ${settings.clusterId} node 1\n`,
      `Operational mode trên console node B (${settings.peerHostname}). ${stage}`, setupReady);
    if (!prepared) pending("prepared", "Xác nhận hai SRX mới cùng model, cùng build, các cổng đã chuẩn bị, cáp dữ liệu rời và truy cập được console để tải tệp node A/B.");
  }
  if (plan.bootstrapReady && settings.setupReadRequired && !record && !factory?.blocksSetup && !factory?.pairMatches) {
    pending("factoryPreparation", "Để dựng lại cụm, đọc trạng thái standalone và cổng LAN qua hai console. Với cụm đang chạy, tiếp tục đối chiếu RG0 Primary.");
  }

  if (plan.baselineReady) {
    const baseline = sharedBaseline(input, settings, device, hardware.nodeBSlot);
    result.baselineItems = baseline.controls;
    issues.push(...baseline.issues);
    if (!baseline.issues.some(({ severity }) => severity === "error")) include(srxClusterFiles.baseline, "SRX HA · Baseline dùng chung", baseline.cli,
      `${primary === undefined ? "Nạp sau khi xác định RG0 Primary" : `Nạp trên node ${primary === 0 ? "A" : "B"} đang giữ RG0 Primary`}. Vào configure exclusive, kiểm tra diff và commit trên đúng console.`,
      primary !== undefined);
    if (prepared && primary === undefined) pending("observation", "Đọc trạng thái RG0 và control Up từ console Primary để tải baseline của cụm.");
  }

  if (plan.network) {
    include(srxClusterFiles.reth, "SRX HA · reth và VLAN", plan.network,
      "Nạp trên RG0 Primary sau baseline và xác nhận fabric Up. Dùng configure exclusive. Các unit IPv4 giữ disable cho đến khi đã kiểm tra zone, policy, route và đấu cáp.", fabricReady);
    if (primary !== undefined && !fabricReady) pending("fabricReviewed", "Xác nhận đồng bộ cấu hình, đúng fabric Up và RG0 Primary hiện tại để tải CLI reth.");
  }

  const preflight = [...srxClusterPreparationCommands(device, settings), ...srxClusterObservationCommands,
    "show chassis cluster information configuration-synchronization | no-more", ...lacp.map((name) => `show lacp interfaces ${name} | no-more`)];
  files.unshift({ name: preflightFilename, text: `${[...new Set(preflight)].join("\n")}\n`,
    detail: "Chạy nhóm phù hợp với giai đoạn. Trước khi bật cluster, đối chiếu hai console riêng. Sau reboot, đọc trạng thái tại console RG0 Primary." });
  files.push({ name: "review-checklist.md", text: checklist(device, settings, plan, hardware, dataLinks, lacp, cleanup, primary) });
  return result;
}
