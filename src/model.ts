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
  observedLan?: ObservedLanSwitch[];
  unresolvedLan?: boolean;
  fromShowLan?: true;
  removeEmptySwitches?: boolean;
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

export interface ObservedDhcp {
  id: string;
  interface: string;
}

export interface ObservedNtp {
  listen: string[];
  clientEgress: string[];
  serverMode?: 'enable' | 'disable';
}

export interface FortiEvidence {
  lan?: ObservedLanSwitch[];
  hasHardwareLanTable?: true;
  hasSoftwareLanTable?: true;
  hasBothLanTables?: boolean;
  fortilink?: { members: readonly string[]; active: boolean } | null;
  dhcp?: ObservedDhcp[];
  ntp?: ObservedNtp;
  otherMembership?: ObservedMembership[];
  nonDefaultInterfaces?: string[];
}

export interface ProjectInput {
  device: DeviceInput;
  profile: string;
  baseline: BaselineOverrides;
  physical: PhysicalInput[];
  aggregates: AggregateInput[];
  vlans: VlanInput[];
  fortilink?: { ports: string; mode: "free" | "release" | "delete"; members: string; targetKey?: string; confirmed?: boolean; disableNtp?: boolean; fromShow?: boolean };
  factory?: FactoryCleanupInput;
  platform?: Record<string, string>;
  fortiEvidence?: FortiEvidence;
  restoreNeedsPortReview?: true;
  restoredPortReviewKey?: string;
  restoredFortilink?: { members: readonly string[]; active: boolean };
  restoredLan?: ObservedLanSwitch[];
}

export interface Source {
  label: string;
  url: string;
}

export interface Port {
  name: string;
  label: string;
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
  file?: "00-factory-cleanup.cli" | "01-baseline.cli" | "02-interfaces.cli";
}

export interface ExportFile {
  name: string;
  text: string;
}
