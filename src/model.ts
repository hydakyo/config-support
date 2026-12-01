import type { DeploymentInput } from "./deployment.ts";
import type { CatalystUplinkObservation } from "./catalystUplinks.ts";
import type { FortiReference, FortiRefTarget } from "./fortiRefcount.ts";
import type { SanPortLicenseObservation } from "./sanPortLicense.ts";
import type { SanZoningObservation } from "./sanZoningObservation.ts";
import type { SrxFactoryObservation } from "./srxFactoryObservation.ts";

export interface DeviceInput {
  vendor: string;
  model: string;
  version: string;
  build: string;
  hostname: string;
  hardwareRevision?: string;
}

export interface BaselineOverrides {
  timezone?: string;
  idleMinutes?: string;
  tls?: string;
  ntpPrimary?: string;
  ntpSecondary?: string;
  dnsPrimary?: string;
  dnsSecondary?: string;
  dnsTransport?: string;
  dnsServerHostnames?: string;
  adminCertName?: string;
  adminCertHosts?: string;
  adminCertReviewed?: string;
  fortianalyzerServer?: string;
  fortianalyzerSerial?: string;
  syslogServer?: string;
  syslogPort?: string;
  syslogFormat?: string;
  syslogReviewed?: string;
}

export interface InterfaceFields {
  alias: string;
  cidr: string;
}

export interface PhysicalInput extends InterfaceFields {
  port: string;
}

export interface AggregateInput extends InterfaceFields {
  name: string;
  members: string[];
  mode: string;
}

export interface VlanInput extends InterfaceFields {
  name: string;
  parent: string;
  vlanId: string;
}

export interface FactoryCleanupInput {
  key?: string;
  fromShowDhcp?: string[];
  refPolicies?: string[];
  refAddresses?: string[];
  observedHelpers?: ObservedSessionHelper[];
  observedLan?: ObservedLanSwitch[];
  unresolvedLan?: boolean;
  fromShowLan?: true;
  removeEmptySwitches?: boolean;
  autoLanDelete?: true;
  confirmed: boolean;
  lanMode: "check" | "free" | "release" | "delete" | "observed";
  lanName: string;
  lanMembers: string;
  lanType?: "hardware" | "software";
  dhcpIds: string;
  policyIds: string;
  addressNames: string;
  helperIds: string;
  clearZtp: boolean;
  dhcpClientPorts?: string;
  dhcpClientEvidenceKey?: string;
  manualDhcpClientsReviewed?: true;
}

export interface ObservedLanSwitch {
  type: "hardware" | "software";
  name: "lan" | "internal";
  members: string[];
}

export interface ObservedMembership {
  source: 'hardware' | 'software' | 'interface';
  name: string;
  members: string[];
}

export interface ObservedInterfaceParent {
  name: string;
  parent: string;
}

export interface ObservedPhysicalInterface {
  name: string;
  mode?: "static" | "dhcp" | "pppoe" | "other";
  hasIpv4?: boolean;
  hasSecondaryIpv4?: boolean;
  hasDhcpRelay?: boolean;
  hasIpv6?: boolean;
}

export interface ObservedDhcp {
  id: string;
  interface: string;
}

export interface ObservedSessionHelper {
  id: string;
  name: string;
  protocol?: string;
  port?: string;
}

export interface ObservedNtp {
  listen: string[];
  clientEgress: string[];
  serverMode?: 'enable' | 'disable';
}

export interface ObservedFortilink {
  members: readonly string[];
  active: boolean;
  minLinks?: number;
  hasCustomAccess?: true;
}

export type FortiRecheckTable = "interfaces" | "hardwareLan" | "softwareLan" | "dhcp" | "ntp" | "sessionHelpers" | "managedSwitches";

export interface FortiEvidence {
  sourceHost?: string;
  sourceSerial?: string;
  sourceChanged?: true;
  networkRecheckOnly?: true;
  recheckTables?: FortiRecheckTable[];
  references?: Partial<Record<FortiRefTarget, FortiReference[]>>;
  unreadReferences?: FortiRefTarget[];
  lan?: ObservedLanSwitch[];
  hasHardwareLanTable?: true;
  hasSoftwareLanTable?: true;
  hasBothLanTables?: boolean;
  fortilink?: ObservedFortilink | null;
  hasManagedFortiSwitches?: boolean;
  dhcp?: ObservedDhcp[];
  hasDhcpTable?: true;
  sessionHelpers?: ObservedSessionHelper[];
  ntp?: ObservedNtp;
  otherMembership?: ObservedMembership[];
  nonDefaultInterfaces?: string[];
  interfaceParents?: ObservedInterfaceParent[];
  interfaceNames?: string[];
  lanInterfaceTypes?: Partial<Record<ObservedLanSwitch["name"], ObservedLanSwitch["type"] | "other">>;
  hasFullInterfaceTable?: true;
  hasBoundedInterfaceTable?: true;
  physicalInterfaces?: ObservedPhysicalInterface[];
}

export interface ProjectInput {
  device: DeviceInput;
  deployment?: DeploymentInput;
  profile: string;
  baseline: BaselineOverrides;
  physical: PhysicalInput[];
  aggregates: AggregateInput[];
  vlans: VlanInput[];
  fortilink?: { ports: string; mode: "free" | "release" | "delete"; members: string; targetKey?: string; confirmed?: boolean; disableNtp?: boolean; fromShow?: boolean; autoDelete?: true };
  factory?: FactoryCleanupInput;
  platform?: Record<string, string>;
  srxFactoryObservation?: SrxFactoryObservation;
  srxFactoryRejected?: true;
  catalystUplinkObservation?: CatalystUplinkObservation;
  sanPortLicenseObservations?: Partial<Record<"A" | "B", SanPortLicenseObservation>>;
  sanZoningObservations?: Partial<Record<"A" | "B", SanZoningObservation>>;
  fortiEvidence?: FortiEvidence;
  restoreNeedsPortReview?: true;
  restoredPortReviewKey?: string;
  restoredFortilink?: ObservedFortilink;
  restoredLan?: ObservedLanSwitch[];
}

export interface Source {
  label: string;
  url: string;
}

export interface Port {
  name: string;
  label: string;
  frontPanelNumber?: string;
  role: string;
  media: string;
  physical: boolean;
  vlan: boolean;
  lacp: boolean;
  cliNameVerified?: false;
  verification: string;
  note?: string;
}

export interface DeviceCatalogEntry {
  vendor: string;
  model: string;
  version: string;
  build: string;
  product: string;
  ports: Port[];
  reservedNames: readonly string[];
  sources: Source[];
  os?: string;
  hardwareRevision?: string;
  hypervisor?: "ESXi" | "KVM" | "Hyper-V" | "Nutanix AHV";
  cloudProvider?: "AWS" | "Azure" | "GCP" | "OCI";
  fortios?: {
    logStorage: "disk" | "memory";
    lanCandidates: readonly string[];
    ztpPorts: readonly string[];
    checkDhcpPorts?: readonly string[];
    fortilinkCandidates: readonly string[];
    lacpOffloadGroups?: readonly (readonly string[])[];
  };
}

export interface Issue {
  path: string;
  message: string;
  severity: "error" | "warning";
  section: "device" | "baseline" | "interfaces";
  /** An expected operator step that blocks a later export. */
  pending?: true;
  /** One-based source line for a diagnostic on a multiline field. */
  line?: number;
}

export interface BaselineItem {
  id: string;
  label: string;
  value: string;
  source: string;
  status: "emit" | "missing" | "manual";
  code: string;
  group: string;
  criterion: string;
  evidence: string;
  note?: string;
  url?: string;
}

export interface Block {
  title: string;
  cli: string;
  detail?: string;
  file?: "00-factory-cleanup.cli" | "01-baseline.cli" | "02-interfaces.cli" | "01-stack-baseline.cli" | "02-stack-interfaces.cli"
    | "01-svl-member-a-setup.cli" | "02-svl-member-b-setup.cli" | "03-svl-baseline.cli" | "04-svl-interfaces.cli"
    | "03-syslog-tls.cli"
    | "01-vc-preprovision.cli" | "01-vc-set-hgoe.cli" | "01-vc-uplinks.cli" | "02-vc-baseline.cli" | "03-vc-interfaces.cli"
    | "01-vsf-split-detect.cli" | "02-vsf-baseline.cli" | "03-vsf-interfaces.cli"
    | "01-wc-vsf-member-1.cli" | "02-wc-vsf-member-2.cli" | "03-wc-vsf-mad.cli" | "04-wc-vsf-baseline.cli" | "05-wc-vsf-interfaces.cli"
    | "01-aoss-stack-enable.cli" | "02-aoss-stack-provision.cli" | "03-aoss-stack-baseline.cli" | "04-aoss-stack-interfaces.cli"
    | "01-vsx-primary-setup.cli" | "02-vsx-secondary-setup.cli" | "03-vsx-primary-baseline.cli" | "04-vsx-secondary-baseline.cli"
    | "05-vsx-primary-network.cli" | "06-vsx-secondary-network.cli"
    | "01-panos-ha-node-a.cli" | "02-panos-ha-node-b.cli"
    | "03-panos-ha-active-baseline.cli" | "04-panos-ha-passive-baseline.cli"
    | "05-panos-ha-active-cleanup.cli" | "06-panos-ha-active-network.cli"
    | "03-asa-ha-baseline.cli"
    | "01-gaia-cluster-baseline-a.cli" | "02-gaia-cluster-baseline-b.cli"
    | "03-gaia-cluster-network-a.cli" | "04-gaia-cluster-network-b.cli" | "05-gaia-cluster-activate.cli"
    | "01-vpc-peer-a-setup.cli" | "02-vpc-peer-b-setup.cli" | "03-vpc-peer-a-baseline.cli" | "04-vpc-peer-b-baseline.cli"
    | "05-vpc-peer-a-network.cli" | "06-vpc-peer-b-network.cli"
    | "01-mlag-peer-a-setup.cli" | "02-mlag-peer-b-setup.cli" | "03-mlag-peer-a-baseline.cli" | "04-mlag-peer-b-baseline.cli"
    | "05-mlag-peer-a-network.cli" | "06-mlag-peer-b-network.cli"
    | "01-irf-member-b-renumber.cli" | "02-irf-member-a-links.cli" | "03-irf-member-b-links.cli"
    | "04-irf-bfd-mad.cli" | "05-irf-baseline.cli" | "06-irf-interfaces.cli"
    | "03-c1000-baseline.cli" | "04-c1000-interfaces.cli"
    | "02-fortilink-split-controller.cli" | "03-fortilink-split-vlans-ports.cli"
    | "02-fortilink-mclag-bootstrap.cli" | "03-fortilink-mclag-icl.cli" | "04-fortilink-mclag-enable.cli" | "05-fortilink-mclag-vlans-ports.cli"
    | "06-fgcp-fortilink-mclag-icl.cli" | "07-fgcp-fortilink-mclag-enable.cli" | "08-fgcp-fortilink-mclag-vlans-ports.cli"
    | "04-fgcp-enable-switch-controller.cli" | "05-fgcp-fortilink-split.cli" | "06-fgcp-fortilink-vlans-ports.cli";
}

export interface ExportFile {
  name: string;
  text: string;
  title?: string;
  detail?: string;
}

export interface PreviewStep {
  title: string;
  cli: string;
  detail?: string;
}

export interface PreviewBlock {
  file: string;
  title: string;
  cli: string;
  detail?: string;
  steps?: PreviewStep[];
}
