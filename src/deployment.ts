import { devices } from "./catalog.ts";
import type { AossStackObservation } from "./aossStackObservation.ts";
import type { HuaweiStackDadObservation, HuaweiStackObservation } from "./huaweiStackObservation.ts";
import type { Block, DeviceCatalogEntry, ExportFile, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import type { StackwiseObservation } from "./stackwiseObservation.ts";
import type { SvlJoinedObservation, SvlStandaloneObservation } from "./stackwiseVirtualObservation.ts";
import type { Catalyst1300Observation } from "./catalyst1300Observation.ts";
import type { Catalyst1000Observation } from "./catalyst1000Observation.ts";
import type { VirtualChassisObservation } from "./virtualChassisObservation.ts";
import type { VsfObservation } from "./vsfObservation.ts";
import type { VsfMadSelection } from "./vsfCatalog.ts";
import type { VsxObservation } from "./vsxObservation.ts";
import type { VsxLinkSelection } from "./vsxCatalog.ts";
import type { PanosHaObservation } from "./panosHaObservation.ts";
import type { AsaHaPreparation, AsaHaStatus } from "./asaHaObservation.ts";
import type { GaiaClusterStatus } from "./gaiaClusterObservation.ts";
import type { SrxClusterObservation } from "./srxClusterObservation.ts";
import type { SrxClusterFactoryObservation } from "./srxFactoryObservation.ts";
import type { PanosVmHaObservation } from "./panosVmHaObservation.ts";
import type { VpcObservation } from "./vpcObservation.ts";
import type { VpcLinkSelection } from "./vpcCatalog.ts";
import type { FortiLinkDirectObservation, FortiLinkPairObservation } from "./fortiLinkObservation.ts";
import type { FgcpObservation, FgcpVmNodeObservation } from "./fgcpObservation.ts";
import type { FortiPrimaryTarget } from "./fortiPrimaryCapture.ts";
import { fgcpFortiLinkHardware, fgcpHardware } from "./fgcpHardware.ts";
import { fgcpVmProfile } from "./fgcpVmDesign.ts";
import type { FgcpHeartbeatPrep } from "./fgcpHeartbeatPrep.ts";
import type { FgcpOobInput } from "./fgcpOob.ts";
import type { FgcpVmPreparation } from "./fgcpVmPreparation.ts";
import type { AristaMlagLinkSelection, AristaMlagObservation } from "./aristaMlag.ts";

export interface FgcpDesign {
  peerHostname: string;
  groupName: string;
  groupId: string;
  sessionPickup: boolean;
  oob?: FgcpOobInput;
}

export interface FgcpSetupState {
  haPrepReviewed?: true;
  haNodePrep?: Partial<Record<"a" | "b", FgcpHeartbeatPrep>>;
  haObservation?: FgcpObservation;
  oobJoined?: true;
}

export interface FortiGateHaInput extends FgcpDesign, FgcpSetupState {
  kind: "fortigate-ha";
  heartbeat1?: string;
  heartbeat2?: string;
  heartbeatPriority1?: string;
  heartbeatPriority2?: string;
  priorityA?: string;
  priorityB?: string;
  lacpSecondary?: "enable" | "disable";
  wanPort: string;
  lanPort: string;
  reviewed?: true;
  vmHeartbeatPort?: string;
  vmAddressA?: string;
  vmAddressB?: string;
  vmPreparation?: Partial<Record<"a" | "b", FgcpVmPreparation>>;
  vmStatus?: Partial<Record<"a" | "b", FgcpVmNodeObservation>>;
  vmPairRead?: true;
}

export interface PanosHaInput {
  kind: "panos-ha";
  peerHostname: string;
  groupId: string;
  managementA: string;
  managementB: string;
  gatewayA: string;
  gatewayB: string;
  ha1A: string;
  ha1BackupA: string;
  ha2A: string;
  priorityA?: string;
  priorityB?: string;
  ha1BackupPort?: string;
  ha2Port?: string;
  vmHa1BackupPort?: string;
  vmHa2Port?: string;
  vmPreparation?: Partial<Record<"a" | "b", PanosVmHaObservation>>;
  heartbeatBackup: boolean;
  prepReviewed?: true;
  observation?: PanosHaObservation;
  reviewed?: true;
}

export interface ManagedFortiLinkInput {
  kind: "fortilink-managed";
  switchModel: string;
  switchVersion: string;
  switchBuild: string;
  fortigatePort: string;
  switchPort: string;
  switchId: string;
  vlans: string;
  ports: string;
  quarantineVlan?: string;
  aggregate?: { port: string; directApplied: boolean; hostname: string; ipv4: string; mask: string };
  observation?: FortiLinkDirectObservation;
  linkReviewed?: true;
  switchReviewed?: true;
}

export interface FortiLinkSplitSwitch {
  model: string;
  uplink: string;
  isl: string;
  serial: string;
  ports: string;
}

export interface FortiLinkSplitDesign {
  a: FortiLinkSplitSwitch;
  b: FortiLinkSplitSwitch;
  vlans: string;
  quarantineVlan: string;
}

export interface FortiLinkSplitInput extends FortiLinkSplitDesign {
  kind: "fortilink-split";
  aggregateState?: "existing" | "split";
  management?: { hostname: string; ipv4: string; mask: string };
  prepReviewed?: true;
  observation?: FortiLinkPairObservation;
  reviewed?: true;
}

interface FortiLinkMclagChecks {
  iclVerified?: true;
  iclConsistencyVerified?: true;
  iclReviewed?: true;
  lagVerified?: true;
}

export interface FortiLinkMclagInput extends Omit<FortiLinkSplitInput, "kind" | "aggregateState">, FortiLinkMclagChecks {
  kind: "fortilink-mclag";
  a: FortiLinkSplitSwitch & { icl2: string };
  b: FortiLinkSplitSwitch & { icl2: string };
  aggregateState?: "existing" | "split" | "mclag";
}

export interface FgcpFortiLinkInput extends FgcpDesign, FgcpSetupState, FortiLinkSplitDesign {
  kind: "fgcp-fortilink";
  a: FortiLinkSplitSwitch & { secondaryUplink: string };
  b: FortiLinkSplitSwitch & { secondaryUplink: string };
  // Evidence is tied to the console and invalidated on a Primary change.
  aggregate?: { primary: "a" | "b"; exactMembers: boolean; splitApplied: boolean; ipv4: string; mask: string; members: string[] };
  prepReviewed?: true;
  observation?: FortiLinkPairObservation & { primary: "a" | "b" };
  reviewed?: true;
}

export interface FgcpFortiLinkMclagInput extends Omit<FgcpFortiLinkInput, "kind" | "aggregate">, FortiLinkMclagChecks {
  kind: "fgcp-fortilink-mclag";
  a: FgcpFortiLinkInput["a"] & { icl2: string };
  b: FgcpFortiLinkInput["b"] & { icl2: string };
  aggregate?: NonNullable<FgcpFortiLinkInput["aggregate"]> & { mclagApplied?: true; splitEnabled?: true };
  mclagPrimarySerial?: string;
}

export type MclagFortiLinkPair = FortiLinkMclagInput | FgcpFortiLinkMclagInput;
export type FortiLinkPairInput = FortiLinkSplitInput | FgcpFortiLinkInput | MclagFortiLinkPair;

export function isFgcpFortiLink(input?: DeploymentInput): input is FgcpFortiLinkInput | FgcpFortiLinkMclagInput {
  return input?.kind === "fgcp-fortilink" || input?.kind === "fgcp-fortilink-mclag";
}

export function isMclagFortiLink(input?: DeploymentInput): input is MclagFortiLinkPair {
  return input?.kind === "fortilink-mclag" || input?.kind === "fgcp-fortilink-mclag";
}

export interface StackwiseInput {
  kind: "cisco-stackwise";
  vlans: string;
  ports: string;
  lacp: string;
  observation?: StackwiseObservation;
  reviewed?: true;
}

export interface StackwiseVirtualInput {
  kind: "cisco-stackwise-virtual";
  domainId: string;
  svlA1?: string;
  svlA2?: string;
  dadA?: string;
  svlB1?: string;
  svlB2?: string;
  dadB?: string;
  priorityA?: string;
  priorityB?: string;
  vlans: string;
  ports: string;
  lacp: string;
  preparation?: Partial<Record<"a" | "b", SvlStandaloneObservation>>;
  prepReviewed?: true;
  joinedSerials?: SvlJoinedObservation["serials"];
  observation?: SvlJoinedObservation;
  reviewed?: true;
  networkReviewed?: true;
}

export interface Catalyst1300StackInput {
  kind: "c1300-stack";
  vlans: string;
  ports: string;
  lacp: string;
  routingIntent?: string;
  prepReviewed?: true;
  observation?: Catalyst1300Observation;
  reviewed?: true;
}

export interface Catalyst1000SimInput {
  kind: "c1000-single-ip";
  vlans: string;
  ports: string;
  lacp: string;
  prepReviewed?: true;
  observation?: Catalyst1000Observation;
  reviewed?: true;
}

export interface VirtualChassisInput {
  kind: "juniper-virtual-chassis";
  member0Serial: string;
  member1Serial: string;
  splitPolicy: "" | "keep" | "disable";
  vcpPortA?: string;
  vcpPortB?: string;
  vcpSpeed?: "40G" | "100G";
  vlans: string;
  ports: string;
  lags: string;
  prepReviewed?: true;
  observation?: VirtualChassisObservation;
  reviewed?: true;
}

export interface VsfInput extends VsfMadSelection {
  kind: "aruba-vsf";
  member1Serial: string;
  member2Serial: string;
  vlans: string;
  ports: string;
  lags: string;
  svis: string;
  prepReviewed?: true;
  observation?: VsfObservation;
  splitUp?: true;
  reviewed?: true;
}

export interface AossVsfInput {
  kind: "aoss-vsf";
  domainId: string;
  link11?: string;
  link12?: string;
  link21?: string;
  link22?: string;
  priority1?: string;
  priority2?: string;
  madVlan: string;
  madPort1: string;
  madPort2: string;
  vlans: string;
  ports: string;
  lags: string;
  prepReviewed?: true;
  observation?: { key: string; commander: 1 | 2; serials: [string, string]; madConfigured: boolean; madUp: boolean };
  reviewed?: true;
}

export interface AossStackInput {
  kind: "aoss-stack";
  member1Mac: string;
  member2Mac: string;
  priority1?: string;
  priority2?: string;
  vlans: string;
  ports: string;
  lags: string;
  joined?: true;
  prepReviewed?: true;
  observation?: AossStackObservation;
  reviewed?: true;
}

export interface HuaweiStackInput {
  kind: "huawei-stack";
  vlans: string;
  ports: string;
  lacp: string;
  dad?: { portA: string; portB: string };
  observation?: HuaweiStackObservation;
  dadObservation?: HuaweiStackDadObservation;
  dadReviewed?: true;
  reviewed?: true;
}

export interface VsxInput extends VsxLinkSelection {
  kind: "aruba-vsx";
  peerHostname: string;
  systemMac: string;
  keepalivePrimary: string;
  vlans: string;
  primaryPorts: string;
  secondaryPorts: string;
  lags: string;
  activeGateways: string;
  prepReviewed?: true;
  observation?: VsxObservation;
  reviewed?: true;
}

export interface NexusVpcInput extends VpcLinkSelection {
  kind: "nexus-vpc";
  peerHostname: string;
  domainId: string;
  keepalivePrimary: string;
  stpRoot: boolean;
  vlans: string;
  primaryPorts: string;
  secondaryPorts: string;
  lags: string;
  gateways: string;
  prepReviewed?: true;
  observation?: VpcObservation;
  reviewed?: true;
}

export interface AristaMlagInput extends AristaMlagLinkSelection {
  kind: "arista-mlag";
  peerHostname: string;
  domainId: string;
  peerAddress: string;
  heartbeatA: string;
  heartbeatB: string;
  heartbeatVrf: string;
  vlans: string;
  primaryPorts: string;
  secondaryPorts: string;
  lags: string;
  prepReviewed?: true;
  observation?: AristaMlagObservation;
  reviewed?: true;
}

export interface ComwareIrfInput {
  kind: "comware-irf";
  madVlan: string;
  madAddress: string;
  vlans: string;
  ports: string;
  lacp: string;
  prepReviewed?: true;
  renumbered?: true;
  formed?: true;
  reviewed?: true;
}

export interface AsaHaInput {
  kind: "asa-ha";
  controlPort: string;
  controlAddress: string;
  controlStandby: string;
  statePort: string;
  stateAddress: string;
  stateStandby: string;
  shareState: boolean;
  prepReviewed?: true;
  preparation?: Partial<Record<"a" | "b", AsaHaPreparation>>;
  joinedNodes?: Partial<Record<"a" | "b", true>>;
  prepRejected?: Partial<Record<"a" | "b", true>>;
  status?: Partial<Record<"a" | "b", AsaHaStatus>>;
}

export interface GaiaClusterInput {
  kind: "gaia-clusterxl";
  clusterName: string;
  peerHostname: string;
  managementA: string;
  managementB: string;
  syncPort: string;
  syncAddressA: string;
  syncAddressB: string;
  mainInterface: string;
  failback: "active-up" | "primary-up";
  ports: string;
  lags: string;
  vlans: string;
  reviewed?: true;
  status?: Partial<Record<"a" | "b", GaiaClusterStatus>>;
}

export interface SrxClusterInput {
  kind: "srx-chassis-cluster";
  peerHostname: string;
  clusterId: string;
  fabricPort: string;
  managementA: string;
  managementB: string;
  priorityA: string;
  priorityB: string;
  ports: string;
  vlans: string;
  prepared?: true;
  setupReadRequired?: true;
  factoryPreparation?: Partial<Record<"a" | "b", SrxClusterFactoryCapture>>;
  observation?: SrxClusterObservation;
  fabricReviewed?: true;
}

export type SrxClusterFactoryCapture = { targetKey: string; reading?: SrxClusterFactoryObservation; serial?: string };

export type DeploymentInput = FortiGateHaInput | PanosHaInput | AsaHaInput | GaiaClusterInput | SrxClusterInput | ManagedFortiLinkInput | FortiLinkPairInput |
  StackwiseInput | StackwiseVirtualInput | Catalyst1300StackInput | Catalyst1000SimInput | VirtualChassisInput | VsfInput | VsxInput |
  NexusVpcInput | AristaMlagInput | ComwareIrfInput | AossVsfInput | AossStackInput | HuaweiStackInput;

export interface DeploymentOutput {
  designReady: boolean;
  ready: boolean;
  verifiedPrimary?: FortiPrimaryTarget;
  issues: Issue[];
  files: ExportFile[];
  blocks: Block[];
  previewBlocks?: PreviewBlock[];
}

export const deploymentLabels = {
  standalone: "Thiết bị độc lập",
  "fortigate-ha": "FortiGate HA Active/Passive",
  "panos-ha": "Palo Alto HA Active/Passive",
  "asa-ha": "Cisco ASA Active/Standby",
  "gaia-clusterxl": "Check Point ClusterXL High Availability",
  "srx-chassis-cluster": "Juniper SRX Chassis Cluster Active/Passive",
  "fortilink-managed": "FortiGate quản lý FortiSwitch qua FortiLink",
  "fortilink-split": "FortiLink Split · Một FortiGate + hai FortiSwitch",
  "fortilink-mclag": "FortiLink MCLAG · Một FortiGate + hai FortiSwitch",
  "fgcp-fortilink": "FGCP + FortiLink Split · Hai FortiGate + hai FortiSwitch",
  "fgcp-fortilink-mclag": "FGCP + FortiLink MCLAG · Hai FortiGate + hai FortiSwitch",
  "cisco-stackwise": "Cisco StackWise · Hai member",
  "cisco-stackwise-virtual": "Cisco StackWise Virtual · Hai member",
  "c1300-stack": "Catalyst 1300 Stack · Hai unit",
  "c1000-single-ip": "Catalyst 1000 Single IP Management · Hai switch",
  "juniper-virtual-chassis": "Juniper Virtual Chassis · Hai member",
  "aruba-vsf": "Aruba VSF · Hai member",
  "aoss-vsf": "Aruba 2930F VSF · Hai member",
  "aoss-stack": "Aruba 2930M Stack · Hai member",
  "huawei-stack": "Huawei iStack · Hai member",
  "aruba-vsx": "Aruba VSX · Hai peer",
  "nexus-vpc": "Cisco Nexus vPC · Hai peer",
  "arista-mlag": "Arista MLAG · Hai peer",
  "comware-irf": "HPE Comware IRF · Hai member",
};

export function supportsFortiGateHa(device?: DeviceCatalogEntry): boolean {
  return device?.os === "FortiOS" && Boolean(fgcpHardware(device) || fgcpVmProfile(device));
}

export function supportsFgcpFortiLink(device?: DeviceCatalogEntry): boolean {
  return device?.os === "FortiOS" && device.version === "7.6.8" && Boolean(fgcpFortiLinkHardware(device));
}

const managedModels = new Set([
  "FS-124F", "FS-124F-POE", "FS-124F-FPOE", "FS-148F", "FS-148F-POE", "FS-148F-FPOE", "FS-124G", "FS-124G-FPOE",
  "FS-424E", "FS-424E-POE", "FS-424E-FPOE", "FS-448E", "FS-448E-POE", "FS-448E-FPOE",
]);

const copperManagedModels = new Set([
  "FS-108F", "FS-108F-POE", "FS-108F-FPOE", "FS-224E", "FS-224E-POE", "FS-248E-POE", "FS-248E-FPOE",
]);

const fortiLinkReleases = {
  "7.6.6": { gateBuild: "3652", switchBuild: "1137" },
  "7.6.8": { gateBuild: "3744", switchBuild: "1164" },
};

export function standaloneFortiLinkHardware(device?: DeviceCatalogEntry) {
  if (device?.os !== "FortiOS") return;
  if (["FG-200G", "FG-201G"].includes(device.model) && device.version === "7.6.6" && device.build === "3652") {
    return { fortiLink: ["x1", "x2"] as const, fortiLinkMedium: "optical" as const };
  }
  if (device.version === "7.6.8" && device.build === "3744" && !/^FG-180[01]F$/.test(device.model)) return fgcpFortiLinkHardware(device);
}

export function directFortiLinkHardware(device?: DeviceCatalogEntry) {
  const port = device?.os === "FortiOS" ? fgcpHardware(device)?.directFortiLinkPort : undefined;
  if (port) return { fortiLink: [port] as const, fortiLinkMedium: "copper" as const };
  return standaloneFortiLinkHardware(device);
}

export function managedFortiSwitchOptions(device?: DeviceCatalogEntry, mode: "direct" | "split" | "mclag" | "fgcp" | "fgcp-mclag" = "direct"): DeviceCatalogEntry[] {
  if (!device) return [];
  const mclag = mode === "mclag" || mode === "fgcp-mclag";
  if (mclag && device.version !== "7.6.8") return [];
  const hardware = mode === "fgcp" || mode === "fgcp-mclag" ? (supportsFgcpFortiLink(device) ? fgcpFortiLinkHardware(device) : undefined)
    : mode === "direct" ? directFortiLinkHardware(device) : standaloneFortiLinkHardware(device);
  if (!hardware) return [];
  const release = device.version === "7.6.6" || device.version === "7.6.8"
    ? fortiLinkReleases[device.version] : undefined;
  if (!release || device.build !== release.gateBuild) return [];
  const compatible = devices.filter(({ os, version, build }) =>
    os === "FortiSwitchOS" && version === device.version && build === release.switchBuild);
  const managed = compatible.filter(({ model }) => managedModels.has(model));
  const candidates = hardware.fortiLinkMedium === "copper"
    ? [...compatible.filter(({ model }) => copperManagedModels.has(model)), ...managed]
    : [...managed, ...compatible.filter(({ model }) => model === "FS-424E-FIBER")];
  return mclag ? candidates.filter(({ model }) => /^FS-(?:224E|248E|424E|448E)(?:-|$)/.test(model)) : candidates;
}

export function fortiLinkPairMode(input: FortiLinkPairInput) {
  if (input.kind === "fgcp-fortilink-mclag") return "fgcp-mclag";
  if (input.kind === "fgcp-fortilink") return "fgcp";
  return input.kind === "fortilink-mclag" ? "mclag" : "split";
}

export function resetFortiLinkMclagChecks<T extends MclagFortiLinkPair>(settings: T): T {
  return { ...settings, iclVerified: undefined, iclConsistencyVerified: undefined, iclReviewed: undefined, lagVerified: undefined, reviewed: undefined,
    ...(settings.kind === "fgcp-fortilink-mclag" ? { mclagPrimarySerial: undefined } : {}) };
}

export function newDeployment(kind: DeploymentInput["kind"]): DeploymentInput {
  if (kind === "srx-chassis-cluster") return {
    kind, peerHostname: "", clusterId: "", fabricPort: "2", managementA: "", managementB: "",
    priorityA: "200", priorityB: "100", ports: "", vlans: "",
  };
  if (kind === "gaia-clusterxl") return {
    kind, clusterName: "", peerHostname: "", managementA: "", managementB: "", syncPort: "eth8",
    syncAddressA: "", syncAddressB: "", mainInterface: "", failback: "active-up", ports: "", lags: "", vlans: "",
  };
  if (kind === "asa-ha") return {
    kind, controlPort: "Ethernet1/7", statePort: "Ethernet1/8", shareState: false,
    controlAddress: "", controlStandby: "", stateAddress: "", stateStandby: "",
  };
  if (kind === "fortigate-ha") return {
    kind, peerHostname: "", groupName: "", groupId: "", sessionPickup: true, wanPort: "", lanPort: "",
  };
  if (kind === "panos-ha") return {
    kind, peerHostname: "", groupId: "", managementA: "", managementB: "", gatewayA: "", gatewayB: "",
    ha1A: "", ha1BackupA: "", ha2A: "", heartbeatBackup: false,
  };
  if (kind === "cisco-stackwise" || kind === "c1300-stack" || kind === "huawei-stack") return { kind, vlans: "", ports: "", lacp: "" };
  if (kind === "cisco-stackwise-virtual") return { kind, domainId: "", vlans: "", ports: "", lacp: "" };
  if (kind === "c1000-single-ip") return { kind, vlans: "", ports: "", lacp: "" };
  if (kind === "juniper-virtual-chassis") return {
    kind, member0Serial: "", member1Serial: "", splitPolicy: "", vlans: "", ports: "", lags: "",
  };
  if (kind === "aruba-vsf") return { kind, member1Serial: "", member2Serial: "", vlans: "", ports: "", lags: "", svis: "" };
  if (kind === "aoss-vsf") return { kind, domainId: "", madVlan: "", madPort1: "", madPort2: "", vlans: "", ports: "", lags: "" };
  if (kind === "aoss-stack") return { kind, member1Mac: "", member2Mac: "", vlans: "", ports: "", lags: "" };
  if (kind === "aruba-vsx") return {
    kind, peerHostname: "", systemMac: "", keepalivePrimary: "",
    vlans: "", primaryPorts: "", secondaryPorts: "", lags: "", activeGateways: "",
  };
  if (kind === "nexus-vpc") return {
    kind, peerHostname: "", domainId: "", keepalivePrimary: "", stpRoot: false,
    vlans: "", primaryPorts: "", secondaryPorts: "", lags: "", gateways: "",
  };
  if (kind === "arista-mlag") return {
    kind, peerHostname: "", domainId: "", peerAddress: "", heartbeatA: "", heartbeatB: "", heartbeatVrf: "",
    vlans: "", primaryPorts: "", secondaryPorts: "", lags: "",
  };
  if (kind === "comware-irf") return { kind, madVlan: "", madAddress: "", vlans: "", ports: "", lacp: "" };
  if (kind === "fortilink-split" || kind === "fortilink-mclag" || kind === "fgcp-fortilink" || kind === "fgcp-fortilink-mclag") {
    const empty = { model: "", uplink: "", isl: "", serial: "", ports: "" };
    if (kind === "fgcp-fortilink-mclag") {
      const member = { ...empty, secondaryUplink: "", icl2: "" };
      return { kind, a: { ...member }, b: { ...member }, vlans: "", quarantineVlan: "quarantine",
        peerHostname: "", groupName: "", groupId: "", sessionPickup: true };
    }
    if (kind === "fgcp-fortilink") return {
      kind, a: { ...empty, secondaryUplink: "" }, b: { ...empty, secondaryUplink: "" }, vlans: "", quarantineVlan: "quarantine",
      peerHostname: "", groupName: "", groupId: "", sessionPickup: true,
    };
    if (kind === "fortilink-mclag") return { kind, a: { ...empty, icl2: "" }, b: { ...empty, icl2: "" }, vlans: "", quarantineVlan: "quarantine" };
    return { kind, a: { ...empty }, b: { ...empty }, vlans: "", quarantineVlan: "quarantine" };
  }
  return {
    kind, switchModel: "", switchVersion: "", switchBuild: "", fortigatePort: "", switchPort: "",
    switchId: "", vlans: "", ports: "",
  };
}

export function resetDeploymentReview(input?: DeploymentInput): DeploymentInput | undefined {
  if (!input) return;
  if (input.kind === "asa-ha") {
    // A joined status sees both peers. Only a fresh standalone observation frees a node for setup.
    const joinedNodes = input.status?.a || input.status?.b ? { a: true, b: true } as const : input.joinedNodes;
    return { ...input, prepReviewed: undefined, preparation: undefined, prepRejected: undefined, status: undefined, joinedNodes };
  }
  if (input.kind === "gaia-clusterxl") return { ...input, reviewed: undefined, status: undefined };
  if (input.kind === "srx-chassis-cluster") return { ...input, prepared: undefined, factoryPreparation: undefined, observation: undefined,
    fabricReviewed: undefined, setupReadRequired: input.observation ? true : input.setupReadRequired };
  if (isFgcpFortiLink(input)) {
    const cleared = { ...input, haPrepReviewed: undefined, haObservation: undefined,
      haNodePrep: undefined, aggregate: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
    return cleared.kind === "fgcp-fortilink-mclag" ? resetFortiLinkMclagChecks(cleared) : cleared;
  }
  if (input.kind === "fortilink-mclag") return resetFortiLinkMclagChecks({ ...input, aggregateState: undefined,
    management: undefined, prepReviewed: undefined, observation: undefined });
  if (input.kind === "fortilink-split") {
    return { ...input, aggregateState: undefined, management: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  }
  if (input.kind === "cisco-stackwise") return { ...input, observation: undefined, reviewed: undefined };
  if (input.kind === "huawei-stack") return { ...input, observation: undefined, dadObservation: undefined, dadReviewed: undefined, reviewed: undefined };
  if (input.kind === "cisco-stackwise-virtual") {
    return { ...input, preparation: undefined, prepReviewed: undefined, joinedSerials: undefined, observation: undefined, reviewed: undefined, networkReviewed: undefined };
  }
  if (input.kind === "c1300-stack") {
    return { ...input, routingIntent: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  }
  if (input.kind === "c1000-single-ip") {
    return { ...input, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  }
  if (input.kind === "juniper-virtual-chassis") return { ...input, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  if (input.kind === "aruba-vsf") return { ...input, prepReviewed: undefined, observation: undefined, splitUp: undefined, reviewed: undefined };
  if (input.kind === "aoss-vsf") return { ...input, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  if (input.kind === "aoss-stack") return { ...input, joined: input.observation ? true : input.joined,
    prepReviewed: undefined, observation: undefined, reviewed: undefined };
  if (input.kind === "arista-mlag") return { ...input, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  if (input.kind === "comware-irf") return { ...input, prepReviewed: undefined, renumbered: undefined, formed: undefined, reviewed: undefined };
  if (input.kind === "panos-ha") {
    return { ...input, vmPreparation: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  }
  if (input.kind === "aruba-vsx" || input.kind === "nexus-vpc") {
    return { ...input, prepReviewed: undefined, observation: undefined, reviewed: undefined };
  }
  return input.kind === "fortigate-ha" ? { ...input, haPrepReviewed: undefined, haObservation: undefined, haNodePrep: undefined,
    reviewed: undefined, vmPreparation: undefined, vmStatus: undefined, vmPairRead: undefined }
    : { ...input, aggregate: undefined, observation: undefined, linkReviewed: undefined, switchReviewed: undefined };
}

export function hasStandaloneNetwork(input: Pick<ProjectInput, "physical" | "aggregates" | "vlans" | "factory" | "fortilink">) {
  return Boolean(input.physical.length || input.aggregates.length || input.vlans.length || input.factory || input.fortilink);
}
