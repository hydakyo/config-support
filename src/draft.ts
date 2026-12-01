import { devices, findDevice } from "./catalog.ts";
import { hasStandaloneNetwork, resetDeploymentReview, supportsFortiGateHa, type DeploymentInput } from "./deployment.ts";
import { sameDeviceHardware } from "./deviceIdentity.ts";
import { cleanupReferenceTargets, clearFactoryDiscovery, observedDhcpForDeletion, reviewLacpMemberAddresses } from "./factory.ts";
import { usesLegacyFgcpGuide } from "./fgcpHardware.ts";
import { fortiRecheckTables, markFortiTargetChanged, requiredFortiTables, unreadFortiTargets } from "./fortiEvidence.ts";
import { fgcpDataDevice } from "./fortigateHa.ts";
import { fortiNetworkPortNames, parseFortiNetworkBatch } from "./fortiNetworkImport.ts";
import type { FortiRefTarget } from "./fortiRefcount.ts";
import { checkedText, own, readInterfaceEntries, record, rows, type DraftInterfaceEntries } from "./interfaceEntryDraft.ts";
import type { InterfaceEntryValues } from "./interfaceEntrySession.ts";
import type { BaselineOverrides, DeviceCatalogEntry, DeviceInput, FactoryCleanupInput, FortiEvidence, FortiRecheckTable, ProjectInput } from "./model.ts";
import type { PlatformField } from "./platform.ts";
import { findAdapter } from "./platforms/index.ts";
import { isSanDevice, sanReviewFields } from "./platforms/san.ts";
import { resolvePortSelection } from "./portRange.ts";
import { profiles } from "./profiles.ts";
import { validHostname } from "./validator.ts";

export const draftMaxBytes = 2 * 1024 * 1024;
const format = "network-config-support-draft";
const standaloneVersion = 1;
const deploymentVersion = 2;
const workspaceVersion = 3;
const clusterRowsVersion = 4;
const baselineFields = [
  "timezone", "idleMinutes", "tls", "ntpPrimary", "ntpSecondary", "dnsPrimary", "dnsSecondary", "dnsTransport", "dnsServerHostnames",
  "fortianalyzerServer", "fortianalyzerSerial", "syslogServer", "syslogPort", "syslogFormat",
  "adminCertName", "adminCertHosts",
] as const satisfies readonly (keyof BaselineOverrides)[];
// These fields record prerequisites that must be checked against the destination device again.
const deviceReviews = new Set([
  "factoryReviewed", "virtualPortsReviewed", "ssh", "defaults", "vwireConfirmed", "azureNicReviewed", "ztp",
  "routingIntent", "auditSyslog", "dhcpDownloads", ...sanReviewFields,
]);

export function isDeviceReviewField(key: string) { return deviceReviews.has(key); }

type CleanupSelection = Pick<FactoryCleanupInput, "policyIds" | "dhcpIds" | "addressNames" | "helperIds">;
type DraftFortiRecheck = { tables: FortiRecheckTable[]; references?: FortiRefTarget[]; networkOnly?: true };
type DraftProject = Pick<ProjectInput, "device" | "deployment" | "profile" | "baseline" | "physical" | "aggregates" | "vlans" | "platform"> & {
  factory?: CleanupSelection;
  fortiRecheck?: DraftFortiRecheck;
};

function deviceFields(device: DeviceCatalogEntry) {
  const adapter = findAdapter(device);
  return adapter?.fieldsForDevice?.(device) ?? adapter?.fields ?? [];
}

function designFields(device: DeviceCatalogEntry) {
  const fields = new Map<string, PlatformField>();
  for (const entry of [device, ...devices.filter((candidate) => candidate !== device && sameDeviceHardware(candidate, device))]) {
    for (const field of deviceFields(entry)) {
      if (!deviceReviews.has(field.key) && !fields.has(field.key)) fields.set(field.key, field);
    }
  }
  return [...fields.values()];
}

export function inactivePlatformFields(device: DeviceCatalogEntry, platform?: ProjectInput["platform"]): PlatformField[] {
  if (!platform) return [];
  const active = new Set(deviceFields(device).map(({ key }) => key));
  return designFields(device).filter(({ key }) => !active.has(key) && platform[key]?.trim());
}

function draftDevice(device: DeviceInput) {
  const entry = findDevice(device);
  if (entry || device.hardwareRevision !== undefined) return entry;
  // Allow drafts saved while the user was still choosing between hardware revisions.
  const candidates = devices.filter((candidate) => candidate.vendor === device.vendor && candidate.model === device.model &&
    candidate.version === device.version && candidate.build === device.build);
  if (candidates.length > 1 && candidates.every((candidate) => candidate.hardwareRevision)) return candidates[0];
}

function isPhysicalFortiGate(device?: DeviceCatalogEntry) {
  return Boolean(device?.fortios && !device.hypervisor && !device.cloudProvider);
}

function editorFortiPorts(design: DraftProject, device: DeviceCatalogEntry, values: DraftInterfaceEntries) {
  const ports: string[] = [];
  const members: string[] = [];
  const names: string[] = [];
  if (device.hardwareRevision !== design.device.hardwareRevision) return { ports, members, names };
  const deployment = design.deployment;
  const ha = deployment?.kind === "fortigate-ha" && supportsFortiGateHa(device) && !usesLegacyFgcpGuide(device);
  if (deployment && !ha) return { ports, members, names };
  const choices = fortiNetworkPortNames(ha ? fgcpDataDevice(device, deployment) : device);
  const table = values["fortigate-table"];
  const pasted = table?.trim() ? parseFortiNetworkBatch(table).rows : undefined;
  const entries = [...(values["fortigate-rows"] ?? []), ...(pasted ?? [])];
  // One unfinished form row must not erase a known reference for another row.
  for (const { row } of entries) {
    if (row.type !== "port") names.push(row.name.trim());
    if (row.type === "vlan") {
      const parent = choices.vlan.get(row.parent.trim().toLowerCase());
      if (parent !== undefined) ports.push(parent);
      continue;
    }
    const eligible = row.type === "aggregate" ? choices.lacp : choices.physical;
    for (const part of row.ports.split("+")) {
      const selected = resolvePortSelection(part.trim(), eligible, device.os);
      if (typeof selected === "string") continue;
      ports.push(...selected.names);
      if (row.type === "aggregate") members.push(...selected.names);
    }
  }
  return { ports, members, names };
}

function fortiDraftIntent(design: DraftProject, device: DeviceCatalogEntry, values: DraftInterfaceEntries) {
  const physical = new Set(device.ports.filter(({ physical }) => physical).map(({ name }) => name));
  const haPorts = design.deployment?.kind === "fortigate-ha" ? [design.deployment.lanPort, design.deployment.wanPort] : [];
  const editor = editorFortiPorts(design, device, values);
  const members = [...new Set([...design.aggregates.flatMap(({ members }) => members), ...editor.members]
    .map((name) => name.trim()).filter((name) => physical.has(name)))];
  const ports = [...new Set([...design.physical.map(({ port }) => port), ...members,
    ...design.vlans.map(({ parent }) => parent), ...haPorts, ...editor.ports]
    .map((name) => name.trim()).filter((name) => physical.has(name)))];
  const names = new Set([...design.aggregates.map(({ name }) => name.trim()), ...design.vlans.map(({ name }) => name.trim()), ...editor.names]);
  return { ports, members, names };
}

function scopeFortiRecheckTargets(targets: readonly string[], chosen: readonly string[]): FortiRefTarget[] {
  const allowed = new Set<string>(cleanupReferenceTargets(["lan", "internal", "fortilink"], ["lan", "internal"], undefined, chosen));
  return [...new Set(targets)].filter((target): target is FortiRefTarget => allowed.has(target));
}

function fortiDependencyTables(evidence: FortiEvidence, device: DeviceCatalogEntry, intent: ReturnType<typeof fortiDraftIntent>): FortiRecheckTable[] {
  const tables = new Set<FortiRecheckTable>();
  const parents = new Set(intent.members);
  const wantedPorts = new Set(intent.ports);
  for (const { type, name, members } of evidence.lan ?? []) {
    if (!members.some((member) => wantedPorts.has(member))) continue;
    tables.add(type === "hardware" ? "hardwareLan" : "softwareLan");
    parents.add(name);
  }
  for (const { source, name, members } of evidence.otherMembership ?? []) {
    if (!intent.names.has(name) && !members.some((member) => wantedPorts.has(member))) continue;
    tables.add(source === "hardware" ? "hardwareLan" : source === "software" ? "softwareLan" : "interfaces");
  }
  if (evidence.fortilink?.members.some((member) => wantedPorts.has(member))) {
    tables.add("interfaces");
    parents.add("fortilink");
    if (evidence.hasManagedFortiSwitches !== undefined) tables.add("managedSwitches");
  }
  const addresses = reviewLacpMemberAddresses(intent.members, device, evidence);
  if (addresses.blockers.length || addresses.observedDhcpPorts.length || addresses.incompleteDhcpPorts.length ||
    evidence.interfaceNames?.some((name) => intent.names.has(name)) ||
    evidence.interfaceParents?.some(({ name, parent }) => intent.names.has(name) || parents.has(parent))) {
    tables.add("interfaces");
  }
  if (observedDhcpForDeletion(evidence, [...parents]).length) tables.add("dhcp");
  if (evidence.ntp?.listen.some((name) => parents.has(name)) || evidence.ntp?.clientEgress.some((name) => parents.has(name))) tables.add("ntp");
  return fortiRecheckTables.filter((table) => tables.has(table));
}

function draftFortiRecheck(evidence: FortiEvidence | undefined, design: DraftProject, device: DeviceCatalogEntry,
  values: DraftInterfaceEntries): DraftFortiRecheck | undefined {
  if (!evidence) return;
  const intent = fortiDraftIntent(design, device, values);
  const scoped = scopeFortiRecheckTargets(unreadFortiTargets(evidence), intent.ports);
  const pending = evidence.sourceChanged || scoped.some((target) => evidence.unreadReferences?.includes(target));
  const references = pending ? scoped : scoped.filter((target) => evidence.references?.[target]?.length);
  const tables = pending ? requiredFortiTables(evidence) : fortiDependencyTables(evidence, device, intent);
  if (pending || tables.length || references.length) return { tables, ...(references.length ? { references } : {}),
    ...(!pending || evidence.networkRecheckOnly ? { networkOnly: true } : {}) };
}

function readFortiRecheck(value: unknown, design: DraftProject, device: DeviceCatalogEntry, values: DraftInterfaceEntries): DraftFortiRecheck {
  const data = record(value, "yêu cầu kiểm tra lại FortiGate");
  const tables = new Set(rows(own(data, "tables"), "bảng FortiGate cần đọc lại", (item) => {
    const table = fortiRecheckTables.find((known) => known === item);
    if (!table) throw new Error("Bản nháp có bảng FortiGate cần đọc lại chưa được hỗ trợ.");
    return table;
  }));
  const rawReferences = own(data, "references");
  const references = rawReferences === undefined ? [] : scopeFortiRecheckTargets(
    rows(rawReferences, "đối tượng refcnt cần đọc lại", (item) => checkedText(item, "đối tượng refcnt")),
    fortiDraftIntent(design, device, values).ports,
  );
  const networkOnly = own(data, "networkOnly");
  if (networkOnly !== undefined && networkOnly !== true) throw new Error("Kiểm tra phạm vi đọc lại FortiGate trong bản nháp.");
  return { tables: fortiRecheckTables.filter((table) => tables.has(table)), ...(references.length ? { references } : {}),
    ...(networkOnly ? { networkOnly } : {}) };
}

function readDeployment(value: unknown, source: "app" | "file"): DeploymentInput {
  const data = record(value, "kiểu triển khai");
  function field(key: string, multiline = false): string {
    const text = checkedText(own(data, key), key, multiline);
    return source === "file" && multiline ? text.replace(/\r\n?/g, "\n") : text;
  }
  function readOob() {
    const raw = own(data, "oob");
    if (raw === undefined) return {};
    const oob = record(raw, "quản trị OOB FortiGate");
    return { oob: { port: checkedText(own(oob, "port"), "cổng OOB"),
      addressA: checkedText(own(oob, "addressA"), "IPv4 OOB node A"),
      addressB: checkedText(own(oob, "addressB"), "IPv4 OOB node B"),
      gateway: checkedText(own(oob, "gateway"), "gateway OOB") } };
  }
  const kind = own(data, "kind");
  if (kind === "srx-chassis-cluster") return {
    kind, peerHostname: field("peerHostname"), clusterId: field("clusterId"), fabricPort: field("fabricPort"),
    managementA: field("managementA"), managementB: field("managementB"), priorityA: field("priorityA"), priorityB: field("priorityB"),
    ports: field("ports", true), vlans: field("vlans", true),
  };
  if (kind === "gaia-clusterxl") return {
    kind, clusterName: field("clusterName"), peerHostname: field("peerHostname"), managementA: field("managementA"),
    managementB: field("managementB"), syncPort: field("syncPort"), syncAddressA: field("syncAddressA"), syncAddressB: field("syncAddressB"),
    mainInterface: field("mainInterface"), failback: own(data, "failback") === "primary-up" ? "primary-up" : "active-up",
    ports: field("ports", true), lags: field("lags", true), vlans: field("vlans", true),
  };
  if (kind === "asa-ha") return {
    kind, controlPort: field("controlPort"), controlAddress: field("controlAddress"), controlStandby: field("controlStandby"),
    statePort: field("statePort"), stateAddress: field("stateAddress"), stateStandby: field("stateStandby"),
    shareState: own(data, "shareState") === true,
  };
  if (kind === "huawei-stack") {
    const raw = own(data, "dad");
    const draft = { kind, vlans: field("vlans", true), ports: field("ports", true), lacp: field("lacp", true) } as const;
    if (raw === undefined) return draft;
    const dad = record(raw, "DAD Huawei iStack");
    return { ...draft, dad: { portA: checkedText(own(dad, "portA"), "cổng DAD member 1"),
      portB: checkedText(own(dad, "portB"), "cổng DAD member 2") } };
  }
  if (kind === "cisco-stackwise" || kind === "c1300-stack" || kind === "c1000-single-ip") {
    return { kind, vlans: field("vlans", true), ports: field("ports", true), lacp: field("lacp", true) };
  }
  if (kind === "cisco-stackwise-virtual") return {
    kind, domainId: field("domainId"), vlans: field("vlans", true), ports: field("ports", true), lacp: field("lacp", true),
    ...Object.fromEntries(["svlA1", "svlA2", "dadA", "svlB1", "svlB2", "dadB", "priorityA", "priorityB"]
      .filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
  };
  if (kind === "aruba-vsf") return {
    kind, member1Serial: field("member1Serial"), member2Serial: field("member2Serial"),
    vlans: field("vlans", true), ports: field("ports", true), lags: field("lags", true), svis: field("svis", true),
    ...Object.fromEntries(["madVlan", "madPort1", "madPort2"]
      .filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
  };
  if (kind === "aoss-vsf") return {
    kind, domainId: field("domainId"), madVlan: field("madVlan"), madPort1: field("madPort1"), madPort2: field("madPort2"),
    vlans: field("vlans", true), ports: field("ports", true), lags: field("lags", true),
    ...Object.fromEntries(["link11", "link12", "link21", "link22", "priority1", "priority2"]
      .filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
  };
  if (kind === "aoss-stack") return {
    kind, member1Mac: field("member1Mac"), member2Mac: field("member2Mac"),
    vlans: field("vlans", true), ports: field("ports", true), lags: field("lags", true),
    ...(own(data, "joined") === true ? { joined: true as const } : {}),
    ...Object.fromEntries(["priority1", "priority2"].filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
  };
  if (kind === "aruba-vsx") {
    const keepaliveMode = own(data, "keepaliveMode");
    if (keepaliveMode !== undefined && keepaliveMode !== "direct" && keepaliveMode !== "management") {
      throw new Error("Chọn đường keepalive riêng hoặc qua mạng quản trị OOB của cặp VSX.");
    }
    return {
      kind, peerHostname: field("peerHostname"), systemMac: field("systemMac"), keepalivePrimary: field("keepalivePrimary"),
      vlans: field("vlans", true), primaryPorts: field("primaryPorts", true), secondaryPorts: field("secondaryPorts", true),
      lags: field("lags", true), activeGateways: field("activeGateways", true),
      ...(keepaliveMode === undefined ? {} : { keepaliveMode }),
      ...Object.fromEntries(["islLag", "islA1", "islA2", "islB1", "islB2", "keepalivePortA", "keepalivePortB",
        "oobAddressA", "oobAddressB"].filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
    };
  }
  if (kind === "arista-mlag") return {
    kind, peerHostname: field("peerHostname"), domainId: field("domainId"), peerAddress: field("peerAddress"),
    heartbeatA: field("heartbeatA"), heartbeatB: field("heartbeatB"), heartbeatVrf: field("heartbeatVrf"),
    vlans: field("vlans", true), primaryPorts: field("primaryPorts", true), secondaryPorts: field("secondaryPorts", true), lags: field("lags", true),
    ...Object.fromEntries(["peerLinkId", "peerVlanId", "peerLinkA1", "peerLinkA2", "peerLinkB1", "peerLinkB2"]
      .filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
  };
  if (kind === "comware-irf") return {
    kind, madVlan: field("madVlan"), madAddress: field("madAddress"),
    vlans: field("vlans", true), ports: field("ports", true), lacp: field("lacp", true),
  };
  if (kind === "nexus-vpc") {
    const stpRoot = own(data, "stpRoot");
    if (typeof stpRoot !== "boolean") throw new Error("Kiểm tra tùy chọn STP root của cặp Nexus.");
    const keepaliveMode = own(data, "keepaliveMode");
    if (keepaliveMode !== undefined && keepaliveMode !== "direct" && keepaliveMode !== "management") {
      throw new Error("Chọn đường keepalive riêng hoặc qua mạng quản trị OOB của cặp Nexus.");
    }
    return {
      kind, stpRoot, peerHostname: field("peerHostname"), domainId: field("domainId"), keepalivePrimary: field("keepalivePrimary"),
      vlans: field("vlans", true), primaryPorts: field("primaryPorts", true), secondaryPorts: field("secondaryPorts", true),
      lags: field("lags", true), gateways: field("gateways", true),
      ...(keepaliveMode === undefined ? {} : { keepaliveMode }),
      ...Object.fromEntries(["peerLinkId", "peerLinkA1", "peerLinkA2", "peerLinkB1", "peerLinkB2", "keepalivePortA", "keepalivePortB",
        "oobAddressA", "oobAddressB"].filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
    };
  }
  if (kind === "juniper-virtual-chassis") {
    const splitPolicy = field("splitPolicy");
    if (splitPolicy !== "" && splitPolicy !== "keep" && splitPolicy !== "disable") {
      throw new Error("Kiểm tra lựa chọn split detection của Juniper Virtual Chassis.");
    }
    const vcpSpeed = own(data, "vcpSpeed");
    if (vcpSpeed !== undefined && vcpSpeed !== "40G" && vcpSpeed !== "100G") throw new Error("Chọn tốc độ VCP 40G hoặc 100G.");
    return { kind, splitPolicy, member0Serial: field("member0Serial"), member1Serial: field("member1Serial"),
      ...(own(data, "vcpPortA") !== undefined ? { vcpPortA: field("vcpPortA") } : {}),
      ...(own(data, "vcpPortB") !== undefined ? { vcpPortB: field("vcpPortB") } : {}),
      ...(vcpSpeed !== undefined ? { vcpSpeed } : {}),
      vlans: field("vlans", true), ports: field("ports", true), lags: field("lags", true) };
  }
  if (kind === "fortigate-ha") {
    const sessionPickup = own(data, "sessionPickup");
    const lacpSecondary = own(data, "lacpSecondary");
    if (typeof sessionPickup !== "boolean") throw new Error("Kiểm tra tùy chọn đồng bộ phiên của cụm HA.");
    if (lacpSecondary !== undefined && lacpSecondary !== "enable" && lacpSecondary !== "disable") {
      throw new Error("Kiểm tra lựa chọn LACP trên Secondary.");
    }
    return {
      kind, sessionPickup, peerHostname: field("peerHostname"), groupName: field("groupName"), groupId: field("groupId"),
      wanPort: field("wanPort"), lanPort: field("lanPort"), ...readOob(),
      ...(own(data, "heartbeat1") !== undefined ? { heartbeat1: field("heartbeat1") } : {}),
      ...(own(data, "heartbeat2") !== undefined ? { heartbeat2: field("heartbeat2") } : {}),
      ...(own(data, "heartbeatPriority1") !== undefined ? { heartbeatPriority1: field("heartbeatPriority1") } : {}),
      ...(own(data, "heartbeatPriority2") !== undefined ? { heartbeatPriority2: field("heartbeatPriority2") } : {}),
      ...(own(data, "priorityA") !== undefined ? { priorityA: field("priorityA") } : {}),
      ...(own(data, "priorityB") !== undefined ? { priorityB: field("priorityB") } : {}),
      ...Object.fromEntries(["vmHeartbeatPort", "vmAddressA", "vmAddressB"]
        .filter((key) => own(data, key) !== undefined).map((key) => [key, field(key)])),
      ...(lacpSecondary !== undefined ? { lacpSecondary } : {}),
    };
  }
  if (kind === "panos-ha") {
    const heartbeatBackup = own(data, "heartbeatBackup");
    if (typeof heartbeatBackup !== "boolean") throw new Error("Kiểm tra tùy chọn heartbeat qua MGT của cặp Palo Alto.");
    return {
      kind, heartbeatBackup, peerHostname: field("peerHostname"), groupId: field("groupId"),
      managementA: field("managementA"), managementB: field("managementB"), gatewayA: field("gatewayA"), gatewayB: field("gatewayB"),
      ha1A: field("ha1A"), ha1BackupA: field("ha1BackupA"), ha2A: field("ha2A"),
      ...(own(data, "priorityA") !== undefined ? { priorityA: field("priorityA") } : {}),
      ...(own(data, "priorityB") !== undefined ? { priorityB: field("priorityB") } : {}),
      ...(own(data, "ha1BackupPort") !== undefined ? { ha1BackupPort: field("ha1BackupPort") } : {}),
      ...(own(data, "ha2Port") !== undefined ? { ha2Port: field("ha2Port") } : {}),
      ...(own(data, "vmHa1BackupPort") !== undefined ? { vmHa1BackupPort: field("vmHa1BackupPort") } : {}),
      ...(own(data, "vmHa2Port") !== undefined ? { vmHa2Port: field("vmHa2Port") } : {}),
    };
  }
  if (kind === "fortilink-managed") return {
    kind, switchModel: field("switchModel"), switchVersion: field("switchVersion"), switchBuild: field("switchBuild"),
    fortigatePort: field("fortigatePort"), switchPort: field("switchPort"), switchId: field("switchId"),
    vlans: field("vlans", true), ports: field("ports", true),
    ...(own(data, "quarantineVlan") !== undefined ? { quarantineVlan: field("quarantineVlan") } : {}),
  };
  if (kind === "fortilink-split" || kind === "fortilink-mclag" || kind === "fgcp-fortilink" || kind === "fgcp-fortilink-mclag") {
    function readSwitch(side: "a" | "b") {
      const item = record(own(data, side), `FortiSwitch ${side.toUpperCase()}`);
      const ports = checkedText(own(item, "ports"), `dải cổng switch ${side.toUpperCase()}`, true);
      return { model: checkedText(own(item, "model"), "model FortiSwitch"),
        uplink: checkedText(own(item, "uplink"), "cổng FortiLink"), isl: checkedText(own(item, "isl"), "cổng ISL"),
        serial: checkedText(own(item, "serial"), "serial FortiSwitch"), ports: source === "file" ? ports.replace(/\r\n?/g, "\n") : ports };
    }
    const split = { a: readSwitch("a"), b: readSwitch("b"), vlans: field("vlans", true), quarantineVlan: field("quarantineVlan") };
    function icl2(side: "a" | "b") {
      return checkedText(own(record(own(data, side), "FortiSwitch"), "icl2"), "cổng ICL thứ hai");
    }
    if (kind === "fortilink-mclag") {
      return { ...split, kind, a: { ...split.a, icl2: icl2("a") }, b: { ...split.b, icl2: icl2("b") } };
    }
    if (kind === "fgcp-fortilink" || kind === "fgcp-fortilink-mclag") {
      const sessionPickup = own(data, "sessionPickup");
      if (typeof sessionPickup !== "boolean") throw new Error("Kiểm tra tùy chọn đồng bộ phiên của cụm HA.");
      function secondaryUplink(side: "a" | "b") {
        return checkedText(own(record(own(data, side), "FortiSwitch"), "secondaryUplink"), "cổng đến FortiGate B");
      }
      const ha = { ...split, ...readOob(), sessionPickup, peerHostname: field("peerHostname"), groupName: field("groupName"), groupId: field("groupId"),
        a: { ...split.a, secondaryUplink: secondaryUplink("a") }, b: { ...split.b, secondaryUplink: secondaryUplink("b") } };
      return kind === "fgcp-fortilink-mclag"
        ? { ...ha, kind, a: { ...ha.a, icl2: icl2("a") }, b: { ...ha.b, icl2: icl2("b") } }
        : { ...ha, kind };
    }
    return { ...split, kind };
  }
  throw new Error("Kiểu triển khai của bản nháp chưa được wizard hỗ trợ.");
}

function projectDesign(value: unknown, source: "app" | "file", fortiEvidence?: FortiEvidence, entryValues: DraftInterfaceEntries = {})
  : { design: DraftProject; physicalFortiGate: boolean } {
  const input = record(value, "cấu hình thiết bị");
  const rawDevice = record(own(input, "device"), "thiết bị");
  const revision = own(rawDevice, "hardwareRevision");
  const hardwareRevision = revision === undefined || revision === "" ? undefined : checkedText(revision, "revision phần cứng");
  const device: DeviceInput = {
    vendor: checkedText(own(rawDevice, "vendor"), "hãng"),
    model: checkedText(own(rawDevice, "model"), "model"),
    version: checkedText(own(rawDevice, "version"), "firmware"),
    build: checkedText(own(rawDevice, "build"), "build"),
    hostname: checkedText(own(rawDevice, "hostname"), "hostname"),
    ...(hardwareRevision ? { hardwareRevision } : {}),
  };
  const entry = draftDevice(device);
  if (!entry) throw new Error("Tổ hợp model, firmware, build hoặc revision trong bản nháp chưa được wizard hỗ trợ.");
  const profile = checkedText(own(input, "profile"), "profile baseline");
  if (!profiles.some(({ id }) => id === profile)) throw new Error("Profile baseline của bản nháp chưa được wizard hỗ trợ.");

  const baseline: BaselineOverrides = {};
  const rawBaseline = record(own(input, "baseline"), "baseline");
  if (entry.fortios) {
    for (const field of baselineFields) {
      const value = own(rawBaseline, field);
      if (value !== undefined) baseline[field] = checkedText(value, field);
    }
  }
  const design: DraftProject = {
    device, profile, baseline,
    physical: entry.fortios ? rows(own(input, "physical"), "cổng vật lý", (value) => {
      const row = record(value, "cổng vật lý");
      return { port: checkedText(own(row, "port"), "cổng vật lý"), ...readAddressing(row) };
    }) : [],
    aggregates: entry.fortios ? rows(own(input, "aggregates"), "aggregate", (value) => {
      const row = record(value, "aggregate");
      return {
        name: checkedText(own(row, "name"), "tên aggregate"),
        members: rows(own(row, "members"), "cổng thành viên", (name) => checkedText(name, "cổng thành viên")),
        mode: checkedText(own(row, "mode"), "chế độ LACP"),
        ...readAddressing(row),
      };
    }) : [],
    vlans: entry.fortios ? rows(own(input, "vlans"), "VLAN", (value) => {
      const row = record(value, "VLAN");
      return {
        name: checkedText(own(row, "name"), "tên VLAN"),
        parent: checkedText(own(row, "parent"), "cổng cha của VLAN"),
        vlanId: checkedText(own(row, "vlanId"), "ID VLAN"),
        ...readAddressing(row),
      };
    }) : [],
  };
  const rawDeployment = own(input, "deployment");
  if (rawDeployment !== undefined && isSanDevice(entry)) throw new Error("Bản nháp SAN dùng kiểu triển khai fabric trong biểu mẫu Fibre Channel.");
  if (rawDeployment !== undefined) design.deployment = readDeployment(rawDeployment, source);
  const rawPlatform = own(input, "platform");
  if (rawPlatform !== undefined) {
    const platform = record(rawPlatform, "biểu mẫu theo hệ điều hành");
    const fields = entry.hardwareRevision === device.hardwareRevision ? designFields(entry) : deviceFields(entry);
    const values: Record<string, string> = {};
    for (const { key, label, multiline } of fields) {
      const value = own(platform, key);
      if (value !== undefined && !deviceReviews.has(key)) {
        const text = checkedText(value, label, multiline);
        // Match the browser textarea's newline normalization when loading editable text.
        values[key] = source === "file" && multiline ? text.replace(/\r\n?/g, "\n") : text;
      }
    }
    if (Object.keys(values).length) design.platform = values;
  }
  const physicalFortiGate = isPhysicalFortiGate(entry);
  const rawFactory = own(input, "factory");
  if (physicalFortiGate && rawFactory !== undefined) {
    const factory = record(rawFactory, "dọn cấu hình xuất xưởng");
    const parked = parkedCleanup({
      policyIds: checkedText(own(factory, "policyIds"), "ID policy"),
      dhcpIds: checkedText(own(factory, "dhcpIds"), "ID DHCP server"),
      addressNames: checkedText(own(factory, "addressNames"), "tên address object"),
      helperIds: checkedText(own(factory, "helperIds"), "ID session helper"),
    });
    const discoveredDhcp = source === "app" ? own(factory, "fromShowDhcp") : undefined;
    if (discoveredDhcp !== undefined) {
      parked.fromShowDhcp = rows(discoveredDhcp, "ID DHCP đã đọc từ thiết bị", (id) => checkedText(id, "ID DHCP"));
    }
    if (source === "app") {
      const policyRefs = own(factory, "refPolicies");
      const addressRefs = own(factory, "refAddresses");
      if (policyRefs !== undefined) parked.refPolicies = rows(policyRefs, "Policy đã đọc từ refcnt", (id) => checkedText(id, "ID policy"));
      if (addressRefs !== undefined) parked.refAddresses = rows(addressRefs, "Address đã đọc từ refcnt", (name) => checkedText(name, "Tên address"));
    }
    const { policyIds, dhcpIds, addressNames, helperIds: savedHelperIds } = clearFactoryDiscovery(parked) ?? parked;
    const helperRows = source === "app" ? own(factory, "observedHelpers") : undefined;
    const importedHelperIds = new Set(helperRows === undefined ? [] : rows(helperRows, "Session helper đã đọc", (row) =>
      checkedText(own(record(row, "session helper"), "id"), "ID session helper")));
    const helperIds = importedHelperIds.size
      ? savedHelperIds.split(/[ ,]+/).filter((id) => id && !importedHelperIds.has(id)).join(" ") : savedHelperIds;
    design.factory = cleanupSelection({ policyIds, dhcpIds, addressNames, helperIds });
  }
  if (physicalFortiGate) {
    const raw = own(input, "fortiRecheck");
    if (source === "app") design.fortiRecheck = draftFortiRecheck(fortiEvidence, design, entry, entryValues);
    else if (raw !== undefined) design.fortiRecheck = readFortiRecheck(raw, design, entry, entryValues);
  }
  return { design, physicalFortiGate };
}

function readAddressing(row: Record<string, unknown>) {
  return { alias: checkedText(own(row, "alias"), "alias"), cidr: checkedText(own(row, "cidr"), "IPv4/CIDR") };
}

function parkedCleanup(selection: CleanupSelection): FactoryCleanupInput {
  return { ...selection, confirmed: false, lanMode: "check", lanName: "lan", lanMembers: "", clearZtp: false };
}

function cleanupSelection(input?: CleanupSelection): CleanupSelection | undefined {
  if (!input) return;
  const { policyIds, dhcpIds, addressNames, helperIds } = input;
  if (policyIds || dhcpIds || addressNames || helperIds) return { policyIds, dhcpIds, addressNames, helperIds };
}

export function retargetFirmwareDesign(project: ProjectInput, device: DeviceInput): ProjectInput {
  const { syslogReviewed, adminCertReviewed, ...baseline } = project.baseline;
  const platform = Object.fromEntries(Object.entries(project.platform ?? {}).filter(([key]) => !deviceReviews.has(key)));
  const deployment = resetDeploymentReview(project.deployment);
  const physicalFortiGate = isPhysicalFortiGate(draftDevice(device) ?? draftDevice(project.device));
  const reviewPorts = physicalFortiGate && (hasStandaloneNetwork(project) || project.fortiEvidence || project.restoreNeedsPortReview);
  const forti = physicalFortiGate ? markFortiTargetChanged(project) : undefined;
  const factory = forti ? cleanupSelection(forti === project ? clearFactoryDiscovery(project.factory) : forti.factory) : undefined;
  // The stale snapshot keeps known blockers in place until the corresponding tables are read again.
  const staleEvidence = forti !== project && forti?.fortiEvidence?.sourceChanged ? forti.fortiEvidence : undefined;

  return {
    device, profile: project.profile, baseline, physical: project.physical, aggregates: project.aggregates, vlans: project.vlans,
    ...(deployment ? { deployment } : {}),
    ...(Object.keys(platform).length ? { platform } : {}),
    ...(reviewPorts ? { restoreNeedsPortReview: true } : {}),
    ...(factory ? { factory: parkedCleanup(factory) } : {}),
    ...(staleEvidence ? { fortiEvidence: staleEvidence } : {}),
  };
}

function checkSize(text: string) {
  if (text.length > draftMaxBytes || new TextEncoder().encode(text).byteLength > draftMaxBytes) {
    throw new Error("Bản nháp vượt quá 2 MiB. Rút gọn dữ liệu rồi thử lại.");
  }
}

export interface WorkspaceDraft {
  project: ProjectInput;
  values: InterfaceEntryValues;
}

function writeDraft(project: ProjectInput, values: DraftInterfaceEntries): string {
  const evidence = project.fortiEvidence ?? (project.restoreNeedsPortReview && (project.restoredLan?.length || project.restoredFortilink)
    ? { lan: project.restoredLan, fortilink: project.restoredFortilink } : undefined);
  const { design } = projectDesign(project, "app", evidence, values);
  const hasEntries = Object.keys(values).length > 0;
  const workspaceFormat = values["gaia-cluster-rows"] || values["srx-cluster-rows"] ? clusterRowsVersion : workspaceVersion;
  const version = hasEntries ? workspaceFormat : design.deployment ? deploymentVersion : standaloneVersion;
  const text = JSON.stringify({ format, version, project: design, ...(hasEntries ? { interfaceEntries: values } : {}) }, null, 2) + "\n";
  checkSize(text);
  return text;
}

export function serializeDraft(project: ProjectInput): string {
  return writeDraft(project, {});
}

export function serializeWorkspaceDraft({ project, values }: WorkspaceDraft): string {
  return writeDraft(project, readInterfaceEntries(values));
}

function decodeDraft(text: string, allowWorkspace: boolean): WorkspaceDraft {
  checkSize(text);
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Tệp JSON chưa đọc được. Chọn lại bản nháp đã tải từ wizard.");
  }
  const envelope = record(value, "tệp JSON");
  if (own(envelope, "format") !== format) throw new Error("Chọn tệp JSON bản nháp đã tải từ wizard.");
  const version = own(envelope, "version");
  const workspace = allowWorkspace && (version === workspaceVersion || version === clusterRowsVersion);
  if (version !== standaloneVersion && version !== deploymentVersion && !workspace) {
    throw new Error("Phiên bản bản nháp chưa được hỗ trợ. Mở tệp bằng wizard tương thích.");
  }
  const values = workspace ? readInterfaceEntries(own(envelope, "interfaceEntries")) : {};
  const { design, physicalFortiGate } = projectDesign(own(envelope, "project"), "file", undefined, values);
  if (!workspace && Boolean(design.deployment) !== (version === deploymentVersion)) {
    throw new Error("Kiểu triển khai không khớp phiên bản của bản nháp.");
  }
  const { factory, fortiRecheck, ...saved } = design;
  const project: ProjectInput = { ...saved, ...(factory ? { factory: parkedCleanup(factory) } : {}) };
  if (physicalFortiGate) project.restoreNeedsPortReview = true;
  if (fortiRecheck) project.fortiEvidence = { sourceChanged: true, recheckTables: fortiRecheck.tables,
    ...(fortiRecheck.references ? { unreadReferences: fortiRecheck.references } : {}),
    ...(fortiRecheck.networkOnly ? { networkRecheckOnly: true } : {}) };
  return { project, values };
}

export function readDraft(text: string): ProjectInput {
  return decodeDraft(text, false).project;
}

export function readWorkspaceDraft(text: string): WorkspaceDraft {
  return decodeDraft(text, true);
}

export function draftFilename(project: ProjectInput): string {
  const { hostname } = project.device;
  return `${validHostname(hostname) ? hostname : "network"}-draft.json`;
}
