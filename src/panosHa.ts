import type { PanosHaInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { PanosEntryRow } from "./livePanosDesign.ts";
import type { Block, DeviceCatalogEntry, Issue, ProjectInput } from "./model.ts";
import { panosHaStateCommand, readPanosHaObservation } from "./panosHaObservation.ts";
import { matchedPanosVmHaPorts, panosVmHaCommands, panosVmHaPairError, readPanosVmHaJoinedCapture, readPanosVmHaObservation,
  type PanosVmHaObservation,
} from "./panosVmHaObservation.ts";
import { paloalto, panosCandidate, panosFactoryVirtualWireCommands, renderPanosBaseline, renderPanosInterfaces } from "./platforms/paloalto.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, parseCidr, validHostname, type ParsedAddress } from "./validator.ts";

const standardHaVersion = "11.2.16-h2";
const panos111HaVersion = "11.1.16-h5";
const webHaVersion = "12.1.10-h4";
const physicalHaVersions = [standardHaVersion, panos111HaVersion, webHaVersion] as const;
const sfpHaCable = "SFP+ DAC thụ động 10G";
const opticalManagement = "SFP/SFP+ 1/10G";
interface DedicatedHaProfile {
  models: readonly string[];
  series: string;
  versions: readonly string[];
  transport: "udp" | "ethernet";
  cable: string;
  checkZtp: boolean;
  opticalManagement?: true;
  dedicatedCopper?: true;
}
const dedicatedProfiles: readonly DedicatedHaProfile[] = [
  { models: ["PA-820", "PA-850"], series: "PA-800", versions: [panos111HaVersion], transport: "ethernet", cable: "RJ45", checkZtp: false, dedicatedCopper: true },
  { models: ["PA-1410", "PA-1420"], series: "PA-1400", versions: physicalHaVersions, transport: "udp", cable: sfpHaCable, checkZtp: true },
  { models: ["PA-3220", "PA-3250", "PA-3260"], series: "PA-3200", versions: [panos111HaVersion], transport: "ethernet", cable: sfpHaCable, checkZtp: false },
  { models: ["PA-3410", "PA-3420", "PA-3430", "PA-3440"], series: "PA-3400", versions: physicalHaVersions, transport: "udp", cable: sfpHaCable, checkZtp: true },
  { models: ["PA-5220"], series: "PA-5200", versions: [standardHaVersion, panos111HaVersion], transport: "ethernet", cable: "QSFP+ AOC 40G", checkZtp: false },
  { models: ["PA-5250", "PA-5260", "PA-5280"], series: "PA-5200", versions: [standardHaVersion, panos111HaVersion], transport: "ethernet",
    cable: "QSFP28 AOC 100G", checkZtp: false },
  { models: ["PA-5410", "PA-5420", "PA-5430", "PA-5440", "PA-5445"], series: "PA-5400", versions: [standardHaVersion, panos111HaVersion, webHaVersion],
    transport: "ethernet", cable: "QSFP+ 40G", checkZtp: true, opticalManagement: true },
];

function dedicatedHaProfile(model: string) {
  return dedicatedProfiles.find(({ models }) => models.includes(model));
}
// Last verified plain RJ45 data port before any PoE ports. Ports 1 and 2
// remain available for the existing default virtual wire procedure.
const branchPortLimit = new Map([
  ["PA-410", 7], ["PA-415", 5], ["PA-415-5G", 4],
  ["PA-440", 8], ["PA-445", 5], ["PA-450", 8],
  ["PA-455", 4], ["PA-455-5G", 4], ["PA-460", 8],
]);
// Limit to copper ports and keep the factory virtual wire, ZTP and hardware bypass ports free.
const pa500HaRanges = new Map<string, readonly [number, number]>([
  ["PA-501", [3, 7]], ["PA-505", [3, 7]], ["PA-510", [3, 8]], ["PA-520", [3, 8]],
  ["PA-520-5G", [5, 8]], ["PA-540", [3, 8]], ["PA-545-POE", [5, 8]],
  ["PA-550", [5, 12]], ["PA-555-POE", [5, 8]], ["PA-560", [5, 16]],
]);
const vmModels = ["VM-100-ESXi", "VM-300-ESXi", "VM-100-KVM", "VM-300-KVM"];
export const panosHaDefaultPriorities = ["100", "110"] as const;

export function usesPanosVmHa(device?: DeviceCatalogEntry): boolean {
  return Boolean(device && device.vendor === "paloalto" && device.os === "PAN-OS" && !device.cloudProvider &&
    vmModels.includes(device.model) && (device.hypervisor === "ESXi" || device.hypervisor === "KVM") &&
    device.model.endsWith("-" + device.hypervisor));
}

export function usesPanosWebHa(device?: DeviceCatalogEntry) {
  return device?.version === webHaVersion && supportsPanosHa(device);
}

export function panosHaVersions(device?: DeviceCatalogEntry): readonly string[] {
  if (device?.vendor !== "paloalto" || device.os !== "PAN-OS") return [];
  if (pa500HaRanges.has(device.model)) return [webHaVersion];
  if (branchPortLimit.has(device.model)) return physicalHaVersions.filter((version) =>
    paloalto.devices.some((entry) => entry.model === device.model && entry.version === version));
  return dedicatedHaProfile(device.model)?.versions ?? (usesPanosVmHa(device) ? [standardHaVersion] : []);
}

export function supportsPanosHa(device?: DeviceCatalogEntry): boolean {
  return Boolean(device && device.build === "" && panosHaVersions(device).includes(device.version));
}

export const panosHaSetupFiles = ["01-panos-ha-node-a.cli", "02-panos-ha-node-b.cli"] as const;
const baselineFiles = ["03-panos-ha-active-baseline.cli", "04-panos-ha-passive-baseline.cli"] as const;
const cleanupFile = "05-panos-ha-active-cleanup.cli";
const networkFile = "06-panos-ha-active-network.cli";
const dedicatedLinks = [
  { key: "ha1A", name: "HA1", port: "HA1-A", kind: "ha1", cable: "RJ45", addressing: "pair" },
  { key: "ha1BackupA", name: "HA1 Backup", port: "HA1-B", kind: "ha1-backup", cable: "RJ45", addressing: "pair" },
  { key: "ha2A", name: "HA2", port: "HSCI", kind: "ha2", cable: sfpHaCable, addressing: "pair" },
] as const;

const branchLinks = [
  { ...dedicatedLinks[0], port: "management", cable: "Mạng OOB", addressing: "mgt" },
  { ...dedicatedLinks[1], cable: "RJ45", addressing: "pair" },
  { ...dedicatedLinks[2], cable: "RJ45", addressing: "ethernet" },
] as const;

type HaPortDesign = Pick<PanosHaInput, "ha1BackupPort" | "ha2Port" | "vmHa1BackupPort" | "vmHa2Port">;

export function panosBranchHaPorts(device: DeviceCatalogEntry) {
  const web = usesPanosWebHa(device);
  const [start, end] = (web ? pa500HaRanges.get(device.model) : undefined) ?? [3, branchPortLimit.get(device.model)];
  if (end === undefined) return [];
  // PAN-OS 12.1 exposes these ports in the hardware catalog and configures them in the Web UI.
  const available = new Set(device.ports.filter(({ physical, cliNameVerified, vlan }) =>
    web || (physical && cliNameVerified !== false && vlan)).map(({ name }) => name));
  return Array.from({ length: end - start + 1 }, (_, index) => `ethernet1/${index + start}`).filter((name) => available.has(name));
}

export function panosHaProfile(device: DeviceCatalogEntry, design: HaPortDesign = {}) {
  if (usesPanosVmHa(device)) {
    const ethernetPorts = new Set(device.ports.filter(({ physical }) => physical).map(({ name }) => name));
    const backup = design.vmHa1BackupPort ?? "ethernet1/3";
    const data = design.vmHa2Port ?? "ethernet1/4";
    return { useManagement: true, checkZtp: false, opticalManagement: undefined, transport: "ethernet", links: [
      branchLinks[0],
      { ...branchLinks[1], port: ethernetPorts.has(backup) ? backup : "", cable: "Mạng ảo riêng cho HA1 Backup" },
      { ...branchLinks[2], port: ethernetPorts.has(data) ? data : "", cable: "Mạng ảo Layer 2 riêng cho HA2" },
    ] } as const;
  }
  if (!branchPortLimit.has(device.model) && !pa500HaRanges.has(device.model)) {
    const dedicated = dedicatedHaProfile(device.model);
    if (dedicated?.dedicatedCopper) {
      return { useManagement: false, checkZtp: false, opticalManagement: undefined, transport: dedicated.transport, links: [
        { ...dedicatedLinks[0], port: "dedicated-ha1" },
        { ...dedicatedLinks[1], port: "management", cable: "Mạng OOB", addressing: "mgt" },
        { ...dedicatedLinks[2], port: "dedicated-ha2", cable: dedicated.cable, addressing: "ethernet" },
      ] } as const;
    }
    // The 11.1 physical profiles use direct Ethernet on HSCI. UDP availability depends on the model and maintenance release.
    const transport = device.version === panos111HaVersion ? "ethernet" : dedicated?.transport ?? "udp";
    const optical = dedicated?.opticalManagement ? opticalManagement : undefined;
    return { useManagement: false, checkZtp: dedicated?.checkZtp ?? false, opticalManagement: optical, transport, links: [
      { ...dedicatedLinks[0], cable: optical ?? dedicatedLinks[0].cable },
      { ...dedicatedLinks[1], cable: optical ?? dedicatedLinks[1].cable },
      { ...dedicatedLinks[2], cable: dedicated?.cable ?? sfpHaCable, addressing: transport === "ethernet" ? "ethernet" : "pair" },
    ] } as const;
  }
  const ports = panosBranchHaPorts(device);
  const backup = design.ha1BackupPort ?? ports.at(-2) ?? "";
  const data = design.ha2Port ?? ports.at(-1) ?? "";
  return { useManagement: true, checkZtp: true, opticalManagement: undefined, transport: "ethernet", links: [
    branchLinks[0],
    { ...branchLinks[1], port: ports.includes(backup) ? backup : "" },
    { ...branchLinks[2], port: ports.includes(data) ? data : "" },
  ] } as const;
}

export function panosHaPortLabel(port: string): string {
  if (port === "dedicated-ha1") return "HA1";
  if (port === "dedicated-ha2") return "HA2";
  if (port === "management") return "MGT";
  return port;
}

export function panosVmHaPreparedPorts(device: DeviceCatalogEntry, settings: PanosHaInput) {
  const { a, b } = settings.vmPreparation ?? {};
  if (!a || !b || [a, b].some((read) => read.model !== device.model || read.version !== device.version ||
      read.hypervisor !== device.hypervisor) || panosVmHaPairError(a, b)) return;
  return new Set(matchedPanosVmHaPorts(a, b));
}

export function panosHaNetworkDevice(device: DeviceCatalogEntry, settings?: PanosHaInput): DeviceCatalogEntry {
  const { links } = panosHaProfile(device, settings);
  const preparedPorts = settings && usesPanosVmHa(device) ? panosVmHaPreparedPorts(device, settings) : undefined;
  return { ...device, ports: device.ports.map((port) => {
    const link = links.find((link) => link.port === port.name && link.port.startsWith("ethernet"));
    if (link) return { ...port, role: link.name, physical: false, lacp: false, vlan: false,
      note: `${port.name} dành riêng cho ${link.name} trong kiểu triển khai này.` };
    if (port.physical && preparedPorts && !preparedPorts.has(port.name)) return {
      ...port, physical: false, lacp: false, vlan: false, note: `${port.name} chưa xuất hiện trên cả hai VM.`,
    };
    return port;
  }) };
}

export function panosPlannedDataPorts(fields: ProjectInput["platform"], entries: readonly PanosEntryRow[] = []) {
  const physical = [fields?.layer3, fields?.subinterfaces].flatMap((raw) =>
    (raw ?? "").split(/\r?\n/).map((line) => line.trim().split(/[ \t]+/, 1)[0]));
  const members = (fields?.aggregate ?? "").split(/\r?\n/).flatMap((line) =>
    line.trim().split(/[ \t]+/, 3)[2]?.split(",") ?? []);
  const draft = entries.flatMap((entry) => entry.kind === "ethernet" ? [entry.port]
    : entry.kind === "vlan" ? [entry.parent] : entry.members);
  return new Set([...physical, ...members, ...draft].map((name) => name.trim()).filter(Boolean));
}

function panosVmPairKey(device: DeviceCatalogEntry, settings: PanosHaInput, hostname: string) {
  const { links } = panosHaProfile(device, settings);
  const { a, b } = settings.vmPreparation ?? {};
  if (!a || !b) return;
  return JSON.stringify([device.model, device.version, hostname, settings.peerHostname, settings.groupId,
    settings.managementA, settings.managementB, settings.gatewayA, settings.gatewayB, settings.ha1BackupA,
    settings.priorityA ?? panosHaDefaultPriorities[0], settings.priorityB ?? panosHaDefaultPriorities[1],
    links[1].port, links[2].port, [a, b].map(({ serial, phase, ports, cpuCount, pluginVersion }) =>
      [serial, phase, cpuCount, pluginVersion, ports.map(({ name, mac, pciId }) => [name, mac, pciId])])]);
}

export function readPanosPhysicalHaPair(text: string, device: DeviceCatalogEntry, settings: PanosHaInput, hostname: string) {
  const { useManagement, links, transport } = panosHaProfile(device, settings);
  const mgtBackup = links[1].addressing === "mgt";
  const ha1 = mgtBackup ? panosHaLinkPair(settings.ha1A) : undefined;
  if (mgtBackup && !ha1) return { error: "Nhập đúng IPv4/30 cho HA1 trước khi đọc hai console." };
  return readPanosHaObservation(text, {
    groupId: settings.groupId, model: device.model, version: device.version,
    a: { hostname, management: settings.managementA }, b: { hostname: settings.peerHostname, management: settings.managementB },
    ...(useManagement ? { branchPorts: { backup: links[1].port, data: links[2].port } } : {}),
    ...(ha1 ? { pa800Links: { ha1: { a: ha1.address, b: ha1.peer } } } : {}),
    ha2Transport: transport,
  });
}

export function readPanosVmHaPreparation(text: { a: string; b: string }, device: DeviceCatalogEntry):
  { preparation: Record<"a" | "b", PanosVmHaObservation> } | { error: string; side?: "a" | "b" } {
  const a = readPanosVmHaObservation(text.a, device);
  if ("error" in a) return { error: a.error, side: "a" };
  const b = readPanosVmHaObservation(text.b, device);
  if ("error" in b) return { error: b.error, side: "b" };
  const problem = panosVmHaPairError(a.observation, b.observation);
  if (problem) return { error: problem, side: "b" };
  if (a.observation.role || b.observation.role) return {
    error: "Hai node đã có vai trò HA. Dùng phần xác minh cặp sau khi ghép.", side: a.observation.role ? "a" : "b",
  };
  return { preparation: { a: a.observation, b: b.observation } };
}

export function updatePanosHaEvidence(project: ProjectInput, deployment: PanosHaInput): ProjectInput {
  const previous = project.deployment?.kind === "panos-ha" ? project.deployment.observation : undefined;
  const platform = { ...project.platform };
  if (deployment.observation !== previous) delete platform.vwireConfirmed;
  if (previous && deployment.observation?.active !== previous.active && platform.defaults === "reviewed") delete platform.defaults;
  return { ...project, deployment, platform };
}

// Re-read from each console so a reopened draft can resume directly after the pair is already formed.
export function readPanosVmHaPair(text: { a: string; b: string }, device: DeviceCatalogEntry, settings: PanosHaInput, hostname: string):
  { preparation: Record<"a" | "b", PanosVmHaObservation>; observation: NonNullable<PanosHaInput["observation"]> } |
  { error: string; side?: "a" | "b" } {
  if (!usesPanosVmHa(device) || !supportsPanosHa(device)) return { error: "Chọn profile HA cho hai VM-Series cùng hypervisor." };
  const captured = { a: readPanosVmHaJoinedCapture(text.a, device), b: readPanosVmHaJoinedCapture(text.b, device) };
  if ("error" in captured.a) return { error: captured.a.error, side: "a" as const };
  if ("error" in captured.b) return { error: captured.b.error, side: "b" as const };
  const preparation = { a: captured.a.observation, b: captured.b.observation };
  const mismatch = panosVmHaPairError(preparation.a, preparation.b);
  if (mismatch) return { error: mismatch };
  for (const side of ["a", "b"] as const) {
    const current = preparation[side];
    const prior = settings.vmPreparation?.[side];
    const expectedName = side === "a" ? hostname : settings.peerHostname;
    const mgt = parseCidr(side === "a" ? settings.managementA : settings.managementB);
    const gateway = side === "a" ? settings.gatewayA : settings.gatewayB || settings.gatewayA;
    if (current.hostname !== expectedName.toLowerCase() ||
        (prior && (prior.serial !== current.serial || prior.managementMac !== current.managementMac))) {
      return { error: `Đối chiếu hostname, serial và MAC quản trị của node ${side.toUpperCase()} với thiết kế.`, side };
    }
    if (!mgt || !current.management || current.management.assignment !== "static" ||
        current.management.address !== mgt.address || current.management.mask !== mgt.mask || current.management.gateway !== gateway) {
      return { error: `IP, subnet mask, gateway hoặc chế độ MGT của node ${side.toUpperCase()} chưa khớp cấu hình IPv4 tĩnh đã nhập.`, side };
    }
  }
  const { links } = panosHaProfile(device, settings);
  const backup = panosHaLinkPair(settings.ha1BackupA);
  const commonPorts = new Set(matchedPanosVmHaPorts(preparation.a, preparation.b));
  if (!backup || !commonPorts.has(links[1].port) || !commonPorts.has(links[2].port) || links[1].port === links[2].port) {
    return { error: "Chọn hai vNIC khác nhau có trên cả hai VM và dải IPv4/30 của HA1 Backup." };
  }
  for (const side of ["a", "b"] as const) {
    const prior = settings.vmPreparation?.[side];
    if (!prior) continue;
    if (links.slice(1).some(({ port }) => {
      const old = prior.ports.find(({ name }) => name === port);
      const current = preparation[side].ports.find(({ name }) => name === port);
      return old?.mac !== current?.mac || old?.pciId !== current?.pciId;
    })) return { error: `Ánh xạ HA của node ${side.toUpperCase()} đã thay đổi. Đối chiếu lại vNIC trên hypervisor. Mở “Đọc hai VM trước khi ghép”, chọn “Xóa ánh xạ đã đọc” rồi đọc lại trạng thái cặp đã ghép.`, side };
  }
  const result = readPanosHaObservation(captured.a.statusOutput + "\n\n" + captured.b.statusOutput, {
    groupId: settings.groupId, model: "PA-VM", version: device.version,
    a: { hostname, management: settings.managementA }, b: { hostname: settings.peerHostname, management: settings.managementB },
    vmLinks: { backupPort: links[1].port, dataPort: links[2].port, backupIp: { a: backup.address + "/30", b: backup.peer + "/30" } },
  });
  if ("error" in result) return result;
  const key = panosVmPairKey(device, { ...settings, vmPreparation: preparation }, hostname)!;
  return { preparation, observation: { ...result, vm: { key, serialA: preparation.a.serial, serialB: preparation.b.serial } } };
}

function panosHaVmPortErrors(device: DeviceCatalogEntry, settings: PanosHaInput) {
  const { links } = panosHaProfile(device, settings);
  const present = panosVmHaPreparedPorts(device, settings);
  const problems: { key: "vmHa1BackupPort" | "vmHa2Port"; message: string }[] = [];
  for (const [key, link] of [["vmHa1BackupPort", links[1]], ["vmHa2Port", links[2]]] as const) {
    const port = link.port;
    if (!port) problems.push({ key, message: `Chọn vNIC cho ${link.name} từ catalog.` });
    else if (present && !present.has(port)) problems.push({ key, message: `${port} cần xuất hiện trên cả hai VM để dùng cho ${link.name}.` });
  }
  if (links[1].port && links[1].port === links[2].port) {
    problems.push({ key: "vmHa2Port", message: "Chọn vNIC HA2 khác vNIC HA1 Backup." });
  }
  return problems;
}
export const panosHaLinkCommands = ["show high-availability interface ha1", "show high-availability interface ha1-backup",
  "show high-availability interface ha2", "show high-availability ha2_keepalive", "show high-availability state-synchronization"];

const panDocs = "https://docs.paloaltonetworks.com";
const haDocs = `${panDocs}/ngfw/administration/high-availability`;
const synchronization = `${haDocs}/reference-ha-synchronization`;
const sources = [
  { label: "Điều kiện ghép cặp Active/Passive", url: `${haDocs}/set-up-activepassive-ha/configuration-guidelines-for-activepassive-ha` },
  { label: "Cấu hình Active/Passive", url: `${haDocs}/set-up-activepassive-ha/configure-activepassive-ha/configure-activepassive-ha-pan-os` },
  { label: "Heartbeat Backup qua MGT", url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA14u000000HEoaCAG" },
  { label: "Phạm vi cấu hình và trạng thái được đồng bộ", url: synchronization },
  { label: "Thứ tự dọn virtual wire trước cấu hình Layer 3", url: `${panDocs}/ngfw/getting-started/segment-your-network-using-interfaces-and-zones/configure-interfaces-and-zones-on-the-ngfw` },
  { label: "Xác minh failover trên PAN-OS", url: `${haDocs}/set-up-activepassive-ha/verify-failover/verify-failover-pan-os` },
  { label: "Validate và commit candidate", url: `${panDocs}/ngfw/pan-os-cli-quick-start/use-the-cli/commit-configuration-changes` },
  { label: "Lưu và xuất snapshot", url: `${panDocs}/ngfw/administration/firewall-administration/manage-configuration-backups/save-and-export-firewall-configurations` },
];
const branchSources = [
  { label: "Mặt cổng PA-400", url: `${panDocs}/hardware/pa-400-hardware-reference/pa-400-firewall-overview/pa-400-front-panel` },
  { label: "Kết nối và khởi động PA-400 ở Standard Mode", url: `${panDocs}/hardware/pa-400-hardware-reference/install-the-pa-400-firewall/set-up-a-connection-to-the-firewall` },
  { label: "HA1 qua MGT và cổng dữ liệu dành cho HA", url: `${haDocs}/ha-ports-on-palo-alto-networks-firewalls` },
  { label: "Các giao thức và cổng của HA", url: `${panDocs}/ngfw/administration/firewall-administration/reference-port-number-usage/ports-used-for-ha` },
];
const pa500Sources = [
  { label: "Chi tiết cổng PA-500 theo model", url: `${panDocs}/hardware/pa-500-hardware-reference/pa-500-series-firewall-overview/pa-500-series-firewall-components` },
  { label: "Khởi động PA-500 ở Standard Mode", url: `${panDocs}/hardware/pa-500-hardware-reference/pa-500-series-firewall-installation/set-up-a-connection-to-the-firewall` },
  { label: "Thiết lập cổng HA và PoE trên Web UI", url: `${panDocs}/ngfw/help/12-1/network/network-interfaces/ha-interface` },
];
const pa800Sources = [
  { label: "Mặt cổng PA-820 và PA-850", url: `${panDocs}/hardware/pa-800-hardware-reference/pa-800-firewall-overview/pa-800-front-panel` },
  { label: "HA1, HA2 và cổng dự phòng", url: `${haDocs}/ha-ports-on-palo-alto-networks-firewalls` },
  { label: "Địa chỉ HA1 Backup qua MGT", url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA14u000000kHvHCAU" },
  { label: "TCP và giao thức trên từng đường HA", url: `${haDocs}/ha-links-and-backup-links` },
];
const webHaSources = [
  { label: "Thiết lập cặp Active/Passive trong Web UI", url: `${haDocs}/set-up-activepassive-ha/configure-activepassive-ha/configure-activepassive-ha-pan-os` },
  { label: "General · Thông số cặp và bầu Active", url: `${panDocs}/ngfw/help/12-1/device/device-high-availability/ha-general-settings` },
  { label: "Lệnh set HA bị loại từ PAN-OS 12.1", url: `${panDocs}/ngfw/pan-os-cli-quick-start/cli-changes/deleted-set-commands-12-1` },
  { label: "12.1.10 · Sự cố đã biết về đồng bộ cấu hình (PAN-312143)",
    url: `${panDocs}/ngfw/release-notes/12-1/pan-os-12-1-10-known-and-addressed-issues/pan-os-12-1-10-known-issues` },
];
const pa1400Sources = [
  { label: "Mặt cổng PA-1400", url: `${panDocs}/hardware/pa-1400-hardware-reference/pa-1400-series-overview/front-panel-1400-series` },
  { label: "Kết nối và khởi động PA-1400 ở Standard Mode", url: `${panDocs}/hardware/pa-1400-hardware-reference/connect-power-pa-1400-series/set-up-a-connection-to-the-firewall` },
  { label: "HA2 UDP trên PA-1420", url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA14u000000HEnXCAW" },
];
const pa3400Sources = [
  { label: "Mặt cổng PA-3400", url: `${panDocs}/hardware/pa-3400-hardware-reference/pa-3400-series-overview/front-panel-3400-series` },
  { label: "Kết nối và khởi động PA-3400 ở Standard Mode", url: `${panDocs}/hardware/pa-3400-hardware-reference/connect-power-pa-3400-series/set-up-a-connection-to-the-firewall` },
  { label: "HA1-A, HA1-B và HSCI trên PA-3400", url: `${haDocs}/ha-ports-on-palo-alto-networks-firewalls` },
  { label: "Kiểm tra keepalive HA2 và transport HSCI trên PA-3400", url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA1Ki000000sXy7KAE" },
];
const dedicatedEthernetPanels = {
  "PA-3200": `${panDocs}/hardware/pa-3200-hardware-reference/pa-3220-series-overview/front-panel-3200-series`,
  "PA-5200": `${panDocs}/hardware/pa-5200-hardware-reference/pa-5200-series-firewall-overview/pa-5200-front-panel`,
  "PA-5400": `${panDocs}/hardware/pa-5400-hardware-reference/pa-5400-series-firewall-overview/pa-5400-series-front-and-back-panel-descriptions/pa-5400-series-front-panel`,
};
const vmSources = [
  { label: "VM-Series · Khả năng HA theo hypervisor", url: `${panDocs}/vm-series/getting-started` },
  { label: "VM-Series · Hypervisor Assigned MAC Addresses và GARP", url: `${panDocs}/vm-series/getting-started/hypervisor-assigned-mac-addresses` },
  { label: "VM-Series · Kiểm tra Packet I/O mode khi HA2 down", url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA10g000000PMB9CAO" },
  { label: "VM-Series · Điều kiện và giới hạn HA trên ESXi", url: `${panDocs}/vm-series/deployment/private-cloud/set-up-a-vm-series-firewall-on-an-esxi-server` },
];

export function panosHaLinkPair(value: string) {
  const subnet = parseCidr(value);
  if (!subnet || !value.endsWith("/30")) return;
  const octets = subnet.address.split(".");
  // The two usable host numbers in a /30 have low bits 01 and 10.
  octets[3] = String(Number(octets[3]) ^ 3);
  return { ...subnet, peer: octets.join(".") };
}

export function panosWebHaRows(device: DeviceCatalogEntry, settings: PanosHaInput): [string, string, string][] {
  if (!usesPanosWebHa(device)) return [];
  const { links, useManagement, transport } = panosHaProfile(device, settings);
  const ha1 = useManagement ? undefined : panosHaLinkPair(settings.ha1A);
  const backup = panosHaLinkPair(settings.ha1BackupA);
  const ha2 = transport === "udp" ? panosHaLinkPair(settings.ha2A) : undefined;
  const mgmtA = parseCidr(settings.managementA);
  const mgmtB = parseCidr(settings.managementB);
  if (!backup || !mgmtA || !mgmtB || !links[1].port || !links[2].port ||
    (!useManagement && !ha1) || (transport === "udp" && !ha2)) return [];
  function addressRows(label: string, pair?: ReturnType<typeof panosHaLinkPair>): [string, string, string][] {
    return pair ? [[`${label} · IP Address`, pair.address, pair.peer], [`${label} · Netmask`, pair.mask, pair.mask]] : [];
  }
  const heartbeatBackup = !useManagement && settings.heartbeatBackup ? "Enabled" : "Disabled";
  const ha2Transport = transport === "udp" ? "UDP" : "Ethernet";
  return [
    ["Group ID", settings.groupId, settings.groupId],
    ["Peer HA1 IP Address", ha1?.peer ?? mgmtB.address, ha1?.address ?? mgmtA.address],
    ["Backup Peer HA1 IP Address", backup.peer, backup.address],
    ["Device Priority", settings.priorityA ?? panosHaDefaultPriorities[0], settings.priorityB ?? panosHaDefaultPriorities[1]],
    ["Heartbeat Backup", heartbeatBackup, heartbeatBackup],
    ["Control Link (HA1) · Port", links[0].port, links[0].port],
    ...addressRows("Control Link (HA1)", ha1),
    ["HA1 Backup · Port", links[1].port, links[1].port],
    ...addressRows("HA1 Backup", backup),
    ["Data Link (HA2) · Port", links[2].port, links[2].port],
    ["Data Link (HA2) · Transport", ha2Transport, ha2Transport],
    ...addressRows("Data Link (HA2)", ha2),
  ];
}

const overlaps = (a: Pick<ParsedAddress, "first" | "last">, b: Pick<ParsedAddress, "first" | "last">) =>
  a.first <= b.last && b.first <= a.last;

function validatePanosHa(input: ProjectInput, settings: PanosHaInput, profile: ReturnType<typeof panosHaProfile>,
  report: (field: string, message: string) => void) {
  const { peerHostname, groupId } = settings;
  if (!validHostname(peerHostname) || input.device.hostname.toLowerCase() === peerHostname.toLowerCase()) {
    report("peerHostname", "Nhập hostname riêng cho node B, khác hostname node A.");
  }
  if (!integerInRange(groupId, 1, 63)) report("groupId", "Nhập Group ID từ 1 đến 63, riêng cho cặp trong cùng miền Layer 2.");
  for (const [index, key] of (["priorityA", "priorityB"] as const).entries()) {
    if (!integerInRange(settings[key] ?? panosHaDefaultPriorities[index], 0, 255)) {
      report(key, "Nhập Device Priority từ 0 đến 255.");
    }
  }
  const management = ["A", "B"].map((node) => {
    const key = node === "A" ? "managementA" : "managementB";
    const cidr = settings[key];
    const address = parseCidr(cidr);
    if (!address || address.last - address.first < 3) {
      report(key, `Nhập IPv4/CIDR có địa chỉ host và gateway cho MGT node ${node}.`);
      return;
    }
    const gatewayKey = node === "A" ? "gatewayA" : "gatewayB";
    const gateway = parseCidr(`${settings[gatewayKey] || (node === "B" ? settings.gatewayA : "")}/32`);
    if (!gateway || gateway.first <= address.first || gateway.first >= address.last || gateway.address === address.address) {
      report(gatewayKey, `Gateway MGT node ${node} cần là IP host khác trong cùng subnet.`);
    }
    return { address, gateway: gateway?.address ?? "" };
  });
  const [a, b] = management;
  if (a && b) {
    const sameSubnet = a.address.first === b.address.first && a.address.last === b.address.last;
    if (a.address.address === b.address.address || a.address.address === b.gateway || b.address.address === a.gateway) {
      report("managementB", "Hai IP MGT phải khác nhau và khác IP gateway của cả hai node.");
    } else if (!sameSubnet && overlaps(a.address, b.address)) {
      report("managementB", "Subnet MGT phải trùng hoàn toàn hoặc tách riêng, kiểm tra lại prefix.");
    }
  }
  const links = profile.links.filter(({ addressing }) => addressing === "pair").map((link) => {
    const pair = panosHaLinkPair(settings[link.key]);
    if (!pair) report(link.key, `Nhập một IPv4 host /30 dành cho đường ${link.name} nối trực tiếp.`);
    return pair && { ...link, ...pair };
  }).filter((link) => link !== undefined);
  for (const [index, link] of links.entries()) {
    if (links.slice(0, index).some((other) => overlaps(link, other))) {
      report(link.key, "Mỗi đường HA cần một subnet riêng.");
    }
    if (management.some((entry) => entry && overlaps(link, entry.address))) {
      report(link.key, "Subnet của đường HA cần tách khỏi subnet MGT.");
    }
  }
  const mgtLink = profile.links.find(({ addressing }) => addressing === "mgt");
  if (mgtLink && settings.heartbeatBackup) {
    report("heartbeatBackup", `${mgtLink.name} đã dùng MGT. Tắt tùy chọn heartbeat backup qua MGT để tiếp tục.`);
  }
  return { a, b, links };
}

export function generatePanosHa(input: ProjectInput, settings: PanosHaInput, result: Generation): Generation {
  const { device, files, blocks, issues, previewBlocks } = result;
  if (!device || !supportsPanosHa(device)) {
    const versions = panosHaVersions(device);
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: versions.length ? `Dùng hai ${device?.model} cùng PAN-OS ${versions.join(" hoặc ")}.`
        : "Chọn model và firmware có tùy chọn Palo Alto HA Active/Passive ở bước Thiết bị." });
    return result;
  }
  function report(field: string, message: string, pending?: true) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending } : {}) });
  }
  function platformIssue(section: Issue["section"], key: string, message: string, line?: number, severity: Issue["severity"] = "error", pending = false) {
    // The outer generator reports the device hostname before invoking this renderer.
    if (key === "hostname") return;
    issues.push({ path: `platform.${key}`, section, severity,
      message: line === undefined ? message : `Dòng ${line}: ${message}`, line, ...(pending ? { pending } : {}) });
  }
  function addConfiguration(name: NonNullable<Block["file"]>, title: string, commands: readonly string[], detail: string, ready: boolean) {
    const cli = panosCandidate(commands);
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      files.push({ name, text: cli, detail });
      blocks.push({ file: name, title, cli });
    }
  }
  const vm = usesPanosVmHa(device);
  const web = usesPanosWebHa(device);
  const profile = panosHaProfile(device, settings);
  const dedicatedSeries = dedicatedHaProfile(device.model)?.series;
  const mgtBackup = profile.links[1].addressing === "mgt";
  const cliTrain = web ? "12.1" : device.version.startsWith("11.1.") ? "11.1" : "11.2";
  const hardwareSources = dedicatedSeries === "PA-3200" || dedicatedSeries === "PA-5200" || dedicatedSeries === "PA-5400" ? [
    { label: `Mặt cổng ${dedicatedSeries}`, url: dedicatedEthernetPanels[dedicatedSeries] },
    ...(dedicatedSeries === "PA-5400" ? [{ label: "Khởi động PA-5400 ở Standard Mode",
      url: `${panDocs}/hardware/pa-5400-hardware-reference/PA-5400-series-firewall-installation/set-up-a-connection-to-the-firewall` }] : []),
    { label: "Cổng HA1-A, HA1-B và HSCI", url: `${haDocs}/ha-ports-on-palo-alto-networks-firewalls` },
  ] : dedicatedSeries === "PA-3400" ? pa3400Sources : pa1400Sources;
  const modelSources = vm ? [...vmSources, ...device.sources] : mgtBackup ? pa800Sources : pa500HaRanges.has(device.model) ? pa500Sources
    : profile.useManagement ? branchSources : hardwareSources;
  const heartbeatBackup = !profile.useManagement && !mgtBackup && settings.heartbeatBackup;
  const { a: preparedA, b: preparedB } = settings.vmPreparation ?? {};
  const preparedPorts = vm ? panosVmHaPreparedPorts(device, settings) : undefined;
  const vmPrepared = Boolean(preparedPorts && profile.links.slice(1).every(({ port }) => preparedPorts.has(port)));
  const vmBeforeJoin = preparedA?.phase === "before-join" && !preparedA.role && preparedB?.phase === "before-join" && !preparedB.role;
  if (vm) for (const { key, message } of panosHaVmPortErrors(device, settings)) report(key, message);
  if (!vm && profile.useManagement) {
    if (!profile.links[1].port) report("ha1BackupPort", "Chọn một cổng RJ45 hỗ trợ HA1 Backup trên model này.");
    if (!profile.links[2].port) report("ha2Port", "Chọn một cổng RJ45 hỗ trợ HA2 trên model này.");
    else if (profile.links[2].port === profile.links[1].port) report("ha2Port", "Chọn cổng HA2 khác cổng HA1 Backup.");
  }
  const { a, b, links } = validatePanosHa(input, settings, profile, report);
  const dataLinks = profile.links.filter(({ port }) => port.startsWith("ethernet"));
  const targetReady = !issues.some(({ severity }) => severity === "error");
  const vmObservation = settings.observation?.vm;
  const vmObserved = vmPrepared && preparedA?.phase === "joined" && preparedB?.phase === "joined" &&
    vmObservation && vmObservation.serialA === preparedA.serial && vmObservation.serialB === preparedB.serial &&
    vmObservation.key === panosVmPairKey(device, settings, input.device.hostname);
  const active = vm && !vmObserved ? undefined : settings.observation?.active;
  const observed = active === "a" || active === "b";
  const planned = profile.useManagement && !observed ? panosPlannedDataPorts(input.platform) : undefined;
  const conflictingLinks = profile.links.slice(1).filter(({ port }) => planned?.has(port));
  if (conflictingLinks.length) {
    for (const link of conflictingLinks) {
      const field = link.kind === "ha1-backup" ? (vm ? "vmHa1BackupPort" : "ha1BackupPort") : (vm ? "vmHa2Port" : "ha2Port");
      report(field, `${link.port} đã dùng trong cấu hình Layer 3, AE hoặc VLAN. Chọn cổng HA khác hoặc sửa thiết kế mạng.`);
    }
  }
  const nodeA = input.device.hostname;
  const nodeB = settings.peerHostname;
  const activeHostname = observed ? active === "a" ? nodeA : nodeB : null;
  if (targetReady) {
    let waitingForVmSetup = false;
    if (vm && !vmPrepared) {
      if (preparedA && preparedB) {
        report("vmPreparation.b", panosVmHaPairError(preparedA, preparedB) ??
          "Đối chiếu hồ sơ, phiên bản và các vNIC dùng cho HA trên cả hai VM.");
      } else {
        report(`vmPreparation.${preparedA ? "b" : "a"}`,
          "Khi dựng cặp mới, đọc model, firmware và vNIC từ hai console trước khi tải candidate HA.", true);
      }
      waitingForVmSetup = true;
    } else if (!observed && (!vm || vmBeforeJoin) && settings.prepReviewed !== true) {
      report("prepReviewed", "Đối chiếu thiết bị, MGT và sơ đồ kết nối trước khi tải candidate HA.", true);
      waitingForVmSetup = vm;
    }
    if (!observed && !waitingForVmSetup) report("observation", "Đọc trạng thái từ cả hai node sau khi ghép và đồng bộ cấu hình.", true);
    if (observed && settings.reviewed !== true) report("reviewed", "Đối chiếu cả ba đường HA, cấu hình candidate và đích Active trước khi tải tệp sau ghép cặp.", true);
  }

  const baseline = renderPanosBaseline(input, device, (key, message) => platformIssue("baseline", key, message), true, activeHostname);
  const { defaults, vwireConfirmed, auditSyslog } = input.platform ?? {};
  const baselineValid = !issues.some(({ section, severity }) => section === "baseline" && severity === "error");
  const removeFactory = !web && defaults === "removeFactoryVwire";
  if (vm && removeFactory) {
    report("reviewed", "Đối chiếu bootstrap và xử lý đối tượng đang dùng vNIC trực tiếp trên đúng console trước khi xuất candidate mạng.");
  } else if (removeFactory && vwireConfirmed !== "yes") {
    platformIssue("interfaces", "vwireConfirmed", "Đối chiếu virtual wire xuất xưởng, các tham chiếu và snapshot của đúng node Active.");
  }
  const management = [a, b].filter((node) => node !== undefined);
  let networkDesignValid = true;
  const network = web ? [] : renderPanosInterfaces(input, panosHaNetworkDevice(device, settings), (key, message, line, requiresVerification) => {
    // VM HA verifies vNIC mapping through its paired captures instead of the standalone confirmation.
    if (vm && key === "defaults" && requiresVerification) return;
    if (!requiresVerification) networkDesignValid = false;
    platformIssue("interfaces", key, message, line, "error", Boolean(requiresVerification));
  },
    (key, name, address, line) => {
      if (links.some((link) => overlaps(link, address))) {
        networkDesignValid = false;
        platformIssue("interfaces", key, `${name} có subnet chồng lấn dải dành cho đường HA.`, line);
      }
      if (management.some((node) => address.address === node.address.address || address.address === node.gateway)) {
        networkDesignValid = false;
        platformIssue("interfaces", key, `${name} có địa chỉ trùng IP MGT hoặc gateway MGT của một node.`, line);
      } else if (management.some((node) => overlaps(node.address, address))) {
        platformIssue("interfaces", key, `${name} có subnet chồng lấn MGT. Đối chiếu mạng OOB và dataplane trên sơ đồ đấu dây.`, line, "warning");
      }
    });
  const networkValid = !issues.some(({ path, section, severity }) => path.startsWith("platform.") && section === "interfaces" && severity === "error");
  const joinedReady = targetReady && observed && settings.reviewed === true;
  const setupReady = targetReady && conflictingLinks.length === 0 && !observed && settings.prepReviewed === true &&
    (!vm || (vmPrepared && vmBeforeJoin));
  const priorities = [settings.priorityA ?? panosHaDefaultPriorities[0], settings.priorityB ?? panosHaDefaultPriorities[1]];
  const candidateInit = "Dùng console riêng cho từng VM. Kết nối hai MGT qua OOB sau khi đã cấp IP khác nhau và giữ dataplane cách ly.";

  if (targetReady && conflictingLinks.length === 0 && !observed && a && b) {
    const ha = "set deviceconfig high-availability";
    const group = `${ha} group`;
    const peerA1 = links.find(({ kind }) => kind === "ha1");
    const peerA1Backup = links.find(({ kind }) => kind === "ha1-backup");
    [a, b].forEach(({ address, gateway }, index) => {
      const name = index === 0 ? nodeA : nodeB;
      const peerMgt = index === 0 ? b.address.address : a.address.address;
      addConfiguration(panosHaSetupFiles[index], web ? `PAN-OS HA · Quản trị ${name}` : `PAN-OS HA · Candidate ${name}`, [
        `set deviceconfig system hostname ${name}`,
        "set deviceconfig system type static",
        `set deviceconfig system ip-address ${address.address} netmask ${address.mask} default-gateway ${gateway}`,
        ...(web ? [] : [
          ...dataLinks.map(({ port }) => `set network interface ethernet ${port} ha`),
          ...profile.links.flatMap((link) => {
            const intf = `${ha} interface ${link.kind}`;
            const pair = links.find(({ kind }) => kind === link.kind);
            return [`${intf} port ${link.port.toLowerCase()}`, ...(pair
              ? [`${intf} ip-address ${index === 0 ? pair.address : pair.peer}`, `${intf} netmask ${pair.mask}`] : [])];
          }),
          `${group} group-id ${settings.groupId}`,
          `${group} peer-ip ${peerA1 ? (index === 0 ? peerA1.peer : peerA1.address) : peerMgt}`,
          `${group} peer-ip-backup ${peerA1Backup ? (index === 0 ? peerA1Backup.peer : peerA1Backup.address) : peerMgt}`,
          `${group} mode active-passive passive-link-state shutdown`,
          `${group} election-option device-priority ${priorities[index]}`,
          `${group} election-option preemptive no`,
          `${group} election-option timers recommended`,
          `${group} election-option heartbeat-backup ${heartbeatBackup ? "yes" : "no"}`,
          `${group} state-synchronization transport ${profile.transport}`,
          `${group} state-synchronization enabled yes`,
          `${group} state-synchronization ha2-keep-alive action log-only`,
          `${group} state-synchronization ha2-keep-alive enabled yes`,
          `${group} configuration-synchronization enabled yes`,
          `${ha} enabled yes`,
        ]),
      ], `Nạp qua console node ${index === 0 ? "A" : "B"} ${name}. Validate và commit riêng theo checklist.${web ? " Cấu hình các đường HA trong Web UI theo bảng ở bước Interfaces." : ""}`, setupReady);
    });
  }

  if (targetReady && baselineValid) {
    const passiveHostname = observed ? active === "a" ? nodeB : nodeA : null;
    const passive = renderPanosBaseline(input, device, () => {}, false, passiveHostname);
    addConfiguration(baselineFiles[0], `PAN-OS HA · Baseline Active${activeHostname ? ` ${activeHostname}` : ""}`, baseline.commands,
      activeHostname ? `Nạp trước trên Active ${activeHostname}. Kiểm tra lại vai trò ngay trước khi nạp và commit.`
        : "Wizard bổ sung hostname theo vai trò Active đã xác minh khi xuất tệp.", joinedReady);
    addConfiguration(baselineFiles[1], `PAN-OS HA · Baseline Passive${passiveHostname ? ` ${passiveHostname}` : ""}`, passive.commands,
      passiveHostname ? `Nạp trên ${passiveHostname} sau khi baseline của Active đã commit và đồng bộ.`
        : "Wizard bổ sung hostname theo vai trò Passive đã xác minh khi xuất tệp.", joinedReady);
  }
  if (!vm && joinedReady && removeFactory && vwireConfirmed === "yes") {
    const cli = panosCandidate(panosFactoryVirtualWireCommands);
    files.push({ name: cleanupFile, text: cli, detail: `Nạp trên Active ${activeHostname}, validate, commit và xác minh đồng bộ trước khi lấy tệp mạng.` });
    blocks.push({ file: cleanupFile, title: `PAN-OS HA · Dọn virtual wire trên Active ${activeHostname}`, cli });
  }
  if (!vm && targetReady && removeFactory && network.length) {
    platformIssue("interfaces", "defaults", "Sau khi commit dọn virtual wire và xác nhận cổng sẵn sàng, đọc lại trạng thái hai node để tải candidate mạng.");
  }
  if (targetReady && conflictingLinks.length === 0 && networkDesignValid && network.length && (!vm || !removeFactory)) {
    addConfiguration(networkFile, `PAN-OS HA · Candidate mạng trên Active${activeHostname ? ` ${activeHostname}` : ""}`, network,
      removeFactory ? "Đợi hoàn tất bước dọn virtual wire và xác minh cổng trước khi xuất tệp."
        : activeHostname ? `Nạp một lần trên Active đã đọc là ${activeHostname}. Đọc lại vai trò ngay trước khi nạp và commit.`
          : "Đích nạp là node Active theo trạng thái cặp được xác minh.", joinedReady && !removeFactory && networkValid);
  }

  result.baselineItems = baseline.controls.map((item) => ({
    ...item,
    ...(item.id === "panHost" ? { value: `${nodeA || "Node A"} / ${nodeB || "Node B"}` } : {}),
    status: item.status === "emit" && !(item.id === "panHost" ? setupReady || joinedReady : joinedReady && baselineValid)
      ? "missing" : item.status,
  }));
  result.baselineItems.push({ id: "panHa", code: "PAN-HA-01", group: "PAN-OS · HA Active/Passive", label: "Đường HA và đồng bộ",
    value: observed ? `Active ${activeHostname} · Running Configuration synchronized`
      : mgtBackup ? "HA1 và HA2 chuyên dụng · HA1 Backup qua MGT"
        : profile.useManagement ? `HA1 qua MGT, HA1 Backup ${profile.links[1].port || "chưa chọn"}, HA2 ${profile.links[2].port || "chưa chọn"}` : "HA1-A, HA1-B, HSCI trực tiếp",
    source: "Baseline khuyến nghị", status: observed || web ? "manual" : setupReady ? "emit" : "missing",
    criterion: `Hai đường điều khiển độc lập và HA2 ${profile.transport === "ethernet" ? "Ethernet" : "UDP"} đồng bộ phiên.`,
    evidence: "show high-availability all và kiểm tra HA1, HA1 Backup, HA2 trên hai node.", url: synchronization });

  files.unshift({ name: preflightFilename, detail: "Đối chiếu thiết bị, candidate và HA trên hai node.", text: [
    "show system info", ...(vm ? [panosVmHaCommands[1], panosHaStateCommand, "show system setting dpdk-pkt-io"]
      : profile.checkZtp && !web ? ["show system ztp status"] : []),
    "show panorama status", "show config diff", "show interface management", "show interface all", ...(!vm ? [panosHaStateCommand] : []),
    ...(web ? [] : panosHaLinkCommands),
    ...(web ? [] : [...new Set(dataLinks.map(({ port }) => `show interface ${port}`))]),
    ...(device.model === "PA-850" ? ["show system setting ports-9-12-speed"] : []),
    ...(!web && input.platform?.aggregate?.trim() ? ["show lacp aggregate-ethernet all"] : []),
    ...(!vm && removeFactory ? ["show virtual-wire all", "show running security-policy", "configure", "show rulebase security rules rule1",
      "show network virtual-wire default-vwire", "show zone trust", "show zone untrust", "show network interface ethernet ethernet1/1",
      "show network interface ethernet ethernet1/2", "exit"] : []),
  ].join("\n") + "\n" });
  const renderedBaseline = files.some(({ name }) => name === baselineFiles[0]);
  files.push({ name: "review-checklist.md", detail: "Sơ đồ ba đường HA, thứ tự commit, đồng bộ và thử failover.", text: [
    "# Review cặp Palo Alto HA Active/Passive", "",
    `- Hai ${device.model} cùng model, PAN-OS ${device.version}, thiết bị mới quản lý cục bộ, một VSYS và virtual router truyền thống.`,
    ...(targetReady ? [`- Node A ${nodeA} · MGT ${settings.managementA}. Node B ${nodeB} · MGT ${settings.managementB}. Group ID ${settings.groupId}.`] : []),
    "", "## Chuẩn bị và ghép cặp mới", "",
    ...(observed ? ["Cặp đã được đọc sau khi ghép. Dùng phần này để đối chiếu thiết kế. Tiếp tục ở mục Baseline quản trị và candidate mạng.", ""] : []),
    vm ? `- [ ] Triển khai hai VM trên hai host phù hợp với thiết kế dự phòng. Dùng ${device.hypervisor === "ESXi" ? "ESXi 8.0, vmx-15 và VMXNET3" : "KVM trên RHEL 9.6 với Virtio và bridge"} theo ma trận hãng. Hoàn tất cấp license, dùng quản lý cục bộ và giữ MGT ở eth0. ${candidateInit}`
      : `- [ ] ${profile.checkZtp ? `Chọn Standard Mode ở console khi khởi động lần đầu${web ? ". " : " và xác minh show system ztp status. "}` : ""}Cô lập MGT từng firewall trong lúc thiết lập vì cả hai có thể dùng IP mặc định 192.168.1.1. Đưa MGT lên OOB chung khi IP của từng node đã khác nhau.`,
    "- [ ] Xác minh hai serial, model, phiên bản, license, content, plugin và khả năng VSYS. Dùng PAN-OS chế độ thường, hoàn thành thiết lập và đăng ký thiết bị cục bộ. Nếu dùng master key tùy chỉnh, đặt cùng khóa trên hai node theo quy trình riêng.",
    vm ? "- [ ] Giữ vNIC dataplane nối vào mạng cách ly, cùng mapping hai node. Chuẩn bị hai console và xuất named configuration snapshot từ PAN-OS của từng VM. Kiểm tra IP MGT, gateway, quyền truy cập OOB và show config diff trên cả hai."
      : "- [ ] Giữ cáp dataplane và HA nối trực tiếp rời, bảo đảm hai đường console. Xác minh IP MGT còn trống, gateway và quyền truy cập HTTPS/SSH qua mạng OOB. Export snapshot riêng của mỗi node. Kiểm tra show config diff trên cả hai và xử lý thay đổi đang chờ theo đúng chủ sở hữu.",
    "- [ ] Đối chiếu Group ID riêng trong miền Layer 2 có các cổng dataplane của cặp. Kiểm tra subnet HA tách khỏi các mạng khác theo sơ đồ IP. Nếu chính sách yêu cầu mã hóa HA1, trao đổi khóa và bật mã hóa theo hướng dẫn hãng trên cả hai trước khi ghép.",
    ...(vm ? [
      "- [ ] Dùng show system setting dpdk-pkt-io để đối chiếu Packet I/O mode hiện tại trên cả hai node. Xác minh cùng số vCPU, bộ license và phiên bản content/plugin. Xem cài đặt Hypervisor Assigned MAC Addresses trên cả hai cho thiết kế Layer 3.",
      "- [ ] So mapping MAC/PCI của các vNIC đã chọn với port group/bridge trên từng host. Hai vNIC HA phải còn trống và đi hai mạng ảo riêng biệt, tách khỏi OOB và dataplane. Dùng HA2 trong cùng miền Layer 2. Với firewall ở hai host, kiểm tra VLAN/uplink nối đúng hai miền HA giữa hai host.",
      "- [ ] Với HA1 Backup không mã hóa, cho phép TCP/28770 và TCP/28260 giữa đúng hai địa chỉ đã cấp. Với HA2 Ethernet, kiểm tra miền Layer 2 chuyển tiếp EtherType 0x7261. Nếu dùng subinterface, xác nhận tag 802.1Q đi tới đúng vNIC ở cả hai host.",
    ] : []),
    ...(profile.useManagement ? [
      `- [ ] Kiểm tra ${profile.links[1].port || "cổng HA1 Backup"} và ${profile.links[2].port || "cổng HA2"} còn trống và chưa thuộc zone, virtual router, virtual wire, aggregate hoặc cấu hình khác. ${web ? "Đặt Interface Type thành HA trên Web UI của mỗi node." : "Candidate sẽ chuyển hai cổng này sang loại HA."}`,
      "- [ ] Chuẩn bị mạng OOB. Chỉ cho phép quản trị từ các nguồn đã duyệt. Giới hạn ICMP và TCP/28769, TCP/28260 cho HA1 giữa đúng hai IP peer, hoặc áp dụng các cổng cho HA1 mã hóa theo tài liệu hãng. Nếu MGT đã dùng danh sách Permitted IP Addresses, thêm IP peer cùng các địa chỉ quản trị cần thiết.",
      "- [ ] Palo Alto Networks khuyến nghị mã hóa HA1 khi mạng trung gian có thể đọc lưu lượng. Nếu thiết kế dùng mã hóa, nhập khóa công khai HA1 của peer trên cả hai node rồi bật và kiểm tra theo hướng dẫn hãng.",
    ] : []),
    ...(mgtBackup ? [
      "- [ ] Dành hai cáp chéo RJ45 cho HA1 và HA2 chuyên dụng. HA2 đồng bộ phiên bằng Ethernet Layer 2 và báo log khi mất keepalive.",
      "- [ ] HA1 Backup đi qua MGT và dùng đúng IP MGT của peer. Xác minh định tuyến hai chiều và cho phép TCP/28770, TCP/28260 giữa đúng hai IP. Nếu dùng Permitted IP Addresses, đối chiếu IP peer và các nguồn quản trị được duyệt. Giữ Heartbeat Backup ở trạng thái tắt.",
      ...(device.model === "PA-850" ? ["- [ ] Trước khi nạp cấu hình mạng, dùng show system setting ports-9-12-speed ở cả hai node. Cổng dữ liệu 9–12 phải dùng cùng chế độ SFP hoặc SFP+ và optic tương thích ở mỗi chassis."] : []),
    ] : []),
    "", "| Đường | Kết nối | Node A | Node B |", "| --- | --- | --- | --- |",
    ...profile.links.map((link) => {
      const pair = links.find(({ kind }) => kind === link.kind);
      if (link.addressing === "mgt") return `| ${link.name} | MGT ↔ MGT qua mạng OOB | ${a ? settings.managementA : "TBD"} | ${b ? settings.managementB : "TBD"} |`;
      const port = panosHaPortLabel(link.port) || "TBD";
      if (link.addressing === "ethernet") return `| HA2 | ${port} ↔ ${port} · ${link.cable} | Ethernet Layer 2 | Ethernet Layer 2 |`;
      return `| ${link.name} | ${port} ↔ ${port} · ${link.cable} | ${pair ? `${pair.address}/30` : "TBD"} | ${pair ? `${pair.peer}/30` : "TBD"} |`;
    }),
    ...(profile.opticalManagement ? [`| OOB | MGT · ${profile.opticalManagement} qua mạng quản trị | ${a ? settings.managementA : "TBD"} | ${b ? settings.managementB : "TBD"} |`] : []), "",
    ...(mgtBackup ? [] : [vm ? "- [ ] Đưa các vNIC HA vào đúng mạng ảo đã đối chiếu. HA2 dùng Ethernet Layer 2 với keepalive log-only."
      : profile.useManagement
      ? `- [ ] Chuẩn bị hai cáp RJ45 theo bảng. HA2 dùng Ethernet Layer 2, keepalive log-only.${web ? device.model === "PA-555-POE" ? " Tắt PoE trên đúng hai cổng HA đã chọn ở cả hai node." : "" : " Chọn cổng dữ liệu RJ45 thường. Giữ cổng combo, PoE và ethernet1/1–2 cho thiết kế mạng."}`
      : `- [ ] ${profile.opticalManagement ? "Đấu riêng HA1-A và HA1-B trực tiếp bằng optic SFP/SFP+ cùng tốc độ và cáp quang tương thích. Dùng MGT SFP/SFP+ cho OOB."
        : "Nối trực tiếp hai cổng control bằng cáp chéo RJ45."} Nối trực tiếp HSCI bằng cáp ${profile.links[2].cable} tương thích ${device.model}. HSCI dùng ${profile.transport === "ethernet" ? "Ethernet Layer 2" : "UDP"} để đồng bộ trạng thái, log-only khi mất HA2.`]),
    ...(dedicatedSeries === "PA-3200" || dedicatedSeries === "PA-3400" || dedicatedSeries === "PA-5400" ?
      [`- [ ] Dùng HA1-A làm đường control chính. Trên ${dedicatedSeries}, HA1-B khởi động lại cùng dataplane. Xác minh HA1-A hoạt động trước khi thử sự cố trên HA1-B.`] : []),
    ...(dedicatedSeries === "PA-3400" && profile.transport === "ethernet" ? ["- [ ] Khi thử tải qua cặp, kiểm tra log HA2 keepalive trên cả hai node và xác nhận đồng bộ phiên ổn định qua HSCI."] : []),
    ...(heartbeatBackup ? ["- [ ] Cho phép ICMP và TCP/28771 giữa đúng hai IP MGT trong mạng OOB. Đối chiếu Permitted IP Addresses trên cả hai. Sau khi ghép và trao đổi địa chỉ MGT qua HA1, kiểm tra heartbeat backup Up trên cả hai. Nếu mất cả hai đường control và một node reboot, heartbeat qua MGT có thể không thiết lập lại."] : []),
    `- [ ] Nạp ${panosHaSetupFiles[0]} qua console A và ${panosHaSetupFiles[1]} qua console B. Với từng node, xem show config diff ở operational mode, chạy validate full trong configure rồi theo dõi show jobs id <id>. Review và commit ở từng console. Kiểm tra IP MGT mới trước khi tiếp tục.`,
    ...(web ? [
      ...(profile.useManagement || heartbeatBackup ? [
        "- [ ] Trên cả hai node, vào Device → Setup → Interfaces → Management và kiểm tra Ping được bật. Giới hạn nguồn truy cập trên mạng OOB.",
      ] : []),
      ...(profile.useManagement ? [
        "- [ ] Tại Network → Interfaces → Ethernet, đặt hai cổng dữ liệu đã chọn thành HA.",
      ] : []),
      "- [ ] Tại Device → High Availability → General, bật Enable HA Pair, chọn Active Passive và Enable Config Sync. Đặt Passive Link State là Shutdown, chọn Recommended timers và tắt Preemptive. Điền Group ID, IP peer, Device Priority và Heartbeat Backup theo bảng.",
      `- [ ] Tại HA Communications, nhập cổng và địa chỉ theo bảng. Để trống gateway trên các đường HA nối trực tiếp. ${profile.transport === "ethernet"
        ? "HA2 Ethernet để trống IP và netmask."
        : "HA2 UDP dùng IPv4 và netmask /30 theo bảng."} Bật Enable Session Synchronization và HA2 Keep-alive với Log Only, 10000 ms. Review và commit từng node khi các cáp HA trực tiếp còn rời.`,
      ...(targetReady && conflictingLinks.length === 0 ? ["", "| Trường Web UI | Node A | Node B |", "| --- | --- | --- |",
        ...panosWebHaRows(device, settings).map((row) => `| ${row.join(" | ")} |`), ""] : []),
    ] : []),
    `- [ ] ${vm ? "Sau khi commit riêng hai node, kiểm tra MGT qua OOB và gắn các vNIC HA theo bảng. Giữ dataplane cách ly cho tới khi review xong candidate mạng."
      : mgtBackup ? "Sau khi commit riêng hai node, nối HA1 và HA2 chuyên dụng theo bảng. Đưa hai MGT lên OOB và kiểm tra thông suốt HA1 Backup trước khi nối dataplane."
      : profile.useManagement ? "Sau khi commit và kiểm tra riêng hai IP MGT mới, kết nối hai MGT qua OOB và đấu hai cáp RJ45 theo bảng. Giữ console trong lúc kiểm tra Ping và các dịch vụ quản trị đã cho phép từ mạng OOB." : "Nối HA1-A và HA1-B, sau đó HSCI."} Đối chiếu cặp đúng serial, địa chỉ và vai trò qua show high-availability all. Priority là ${priorities[0]} cho node A và ${priorities[1]} cho node B, preemption tắt. Đọc vai trò thực tế trước khi chọn nguồn đồng bộ.`,
    "- [ ] Đối chiếu HA1, HA1 Backup và HA2 trên Dashboard > High Availability của cả hai node. Xác minh HA1 Backup kết nối peer, HA2 keepalive hoạt động và State Synchronization hoàn tất. Profile giữ dataplane Passive ở trạng thái shutdown.",
    vm ? "- [ ] Nếu cần phát hiện mất đường đi trên mạng ảo, cấu hình Path Monitoring theo thiết kế và thử đích kiểm tra. Tài liệu ESXi của Palo Alto ghi nhận giới hạn HA Link Monitoring."
      : "- [ ] Nếu yêu cầu mất uplink kích hoạt failover, cấu hình link/path monitoring theo sơ đồ dự phòng sau khi các đường dữ liệu sẵn sàng.",
    `- [ ] Nếu running config chưa đồng bộ, xác minh candidate sạch và đã export snapshot cả hai node. Từ đúng node Active được duyệt làm nguồn, thực hiện Sync to peer trên Dashboard${web ? "" : " hoặc request high-availability sync-to-remote running-config"}. Thao tác ghi candidate và khởi tạo commit trên peer. Đọc lại show high-availability all ở cả hai và dán kết quả sau khi báo synchronized.`,
    ...(web ? ["- [ ] Nếu Running Configuration vẫn chưa synchronized, đối chiếu PAN-312143 trong danh sách sự cố đã biết của PAN-OS 12.1.10 trước khi chuyển sang baseline của cặp."] : []),
    "", "## Baseline quản trị và candidate mạng", "",
    ...(renderedBaseline ? [`- [ ] Áp dụng ${baselineFiles[0]} và ${baselineFiles[1]} đúng hostname theo thứ tự Active rồi Passive. Password complexity nằm trong tệp của Active theo lúc đọc trạng thái. Nếu vai trò thay đổi, đọc lại hai node và tải lại tệp. Sau mỗi commit, kiểm tra HTTPS/SSH, DNS/NTP, chính sách quản trị và trạng thái đồng bộ trước khi chuyển node.`] : []),
    ...(auditSyslog ? ["- [ ] Đối chiếu Syslog Server Profile và chứng thư TLS nếu dùng trên cả hai peer. Kiểm tra gửi log tới collector trước khi bật audit và xác minh sau commit."] : []),
    ...(files.some(({ name }) => name === networkFile) ? [`- [ ] Dùng ${networkFile} trên Active đã đọc là ${activeHostname}. Đọc lại vai trò, snapshot và candidate ở cả hai trước khi áp dụng. Khi vai trò thay đổi, dán lại kết quả hai node để cập nhật nhãn tệp.`] : []),
    ...(!vm && removeFactory ? [`- [ ] So đúng rule1, default-vwire, trust/untrust và các tham chiếu gốc trên Active. Nạp ${cleanupFile} khi đúng điều kiện, kiểm tra diff, validate và commit riêng. Xác minh hai node đã đồng bộ và các đối tượng xuất xưởng đã được tháo. Chuyển sang lựa chọn đã đối chiếu cổng sẵn sàng rồi dán lại kết quả hai node trước khi lấy tệp mạng.`] : []),
    ...(vm ? [
      "- [ ] Dán lại ba lệnh đầu trong preflight từ từng console khi chuyển sang xác minh cặp. Wizard đối chiếu hai serial và vNIC có mặt trên cả hai VM, cùng cổng HA và trạng thái đồng bộ. Khi thay NIC hoặc đổi port group/bridge, đọc lại mapping và đối chiếu trên hypervisor.",
      "- [ ] Khi thử failover, xác nhận GARP cập nhật IP/MAC trên switch và thiết bị lân cận. Kiểm tra chính sách chống ARP spoofing cho đúng IP/MAC của hai VM theo thiết kế.",
    ] : profile.useManagement ? ["- [ ] Giữ ethernet1/1 và ethernet1/2 chưa đấu cáp dữ liệu khi default-vwire và rule1 xuất xưởng còn hiệu lực. Nếu dùng hai cổng này, xử lý virtual wire theo thiết kế trước khi kết nối."] : []),
    ...(input.platform?.aggregate?.trim() ? ["- [ ] Với mỗi AE, dùng một port-channel riêng ở switch cho từng firewall, giữ cùng cổng PAN-OS ở hai node, cùng tốc độ/duplex, ít nhất một đầu LACP active. Kiểm tra riêng cài đặt tốc độ từng chassis. Điều phối thời gian hội tụ vì Passive Link State là shutdown."] : []),
    "- [ ] Kiểm tra routing, Security/NAT policy, VLAN/zone và phân đoạn trước commit hoặc nối cáp dữ liệu. intrazone-default có thể cho phép lưu lượng cùng zone. Review policy theo thiết kế và kiểm tra diff, validate, commit. Xác minh candidate mạng đã đồng bộ sang Passive.",
    "- [ ] Trong lab, thử lỗi từng HA1 và HA1 Backup, kiểm tra log khi mất HA2 và khả năng phục hồi đồng bộ. Chuẩn bị cô lập dataplane của một node trước khi thử mất đồng thời các đường control.",
    "- [ ] Sau khi nạp và kiểm tra mạng trong lab, tạo các phiên TCP/UDP đi qua cặp và kiểm tra bộ đếm state synchronization. Trên Active đã xác minh, dùng request high-availability state suspend. Kiểm tra peer lên Active, route, uplink và các phiên thử, rồi dùng request high-availability state functional trên node đã suspend.",
    `- [ ] Nếu hoàn tác mạng, dùng snapshot đã phê duyệt của đúng cấu hình dịch vụ trên Active hiện tại. Rà diff, validate, commit rồi kiểm tra đồng bộ trên peer. Nếu cần tháo cặp, cô lập dataplane, ${vm ? "cô lập các mạng HA và HA1 qua MGT giữa hai peer"
      : mgtBackup ? "ngắt hai cáp HA1/HA2 chuyên dụng và cô lập HA1 Backup giữa hai IP MGT" : "ngắt các đường HA"} rồi phục hồi snapshot riêng qua console từng node và kiểm tra MGT.`, "",
    ...(issues.length ? ["## Mục cần hoàn thành", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
    "## Tài liệu Palo Alto Networks", "", ...[...modelSources, ...(web ? webHaSources : []),
      { label: `Cú pháp CLI PAN-OS ${cliTrain}`, url: `${panDocs}/ngfw/pan-os-cli-quick-start/cli-command-hierarchy/pan-os-${cliTrain.replace(".", "-")}-configure-cli-command-hierarchy` },
      { label: "Thiết lập quản trị và password complexity", url: `${panDocs}/ngfw/help/${cliTrain.replace(".", "-")}/device/device-setup-management` },
      { label: `Tham số đường HA trên PAN-OS ${cliTrain}`, url: `${panDocs}/ngfw/help/${cliTrain.replace(".", "-")}/device/device-high-availability/ha-communications` }, ...sources]
      .map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
