import type { BaselineItem, Block, DeviceCatalogEntry, Issue, ProjectInput } from "./model.ts";

export interface PlatformField {
  key: string;
  label: string;
  hint?: string;
  options?: { value: string; label: string }[];
  multiline?: boolean;
  visibleWhen?: { key: string; value: string };
  section?: "baseline" | "interfaces";
}

export interface SwitchVlan {
  id: string;
  name: string;
}

export interface SwitchLagChoices {
  groups: ReadonlySet<string>;
  minId?: number;
  maxId?: number;
  maxMembers?: number;
  maxGroups?: number;
  memberGrouping?: 'role' | 'media';
}

export interface SwitchChoices {
  vlans: readonly SwitchVlan[];
  usedPorts: ReadonlySet<string>;
  lag: SwitchLagChoices;
}

export interface PlatformOutput {
  issues: Issue[];
  blocks: Block[];
  preflight: string[];
  checks: string[];
  controls?: BaselineItem[];
  switching?: SwitchChoices;
}

export interface PlatformAdapter {
  devices: DeviceCatalogEntry[];
  fields: PlatformField[];
  fieldsForDevice?(device: DeviceCatalogEntry): PlatformField[];
  generate(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput;
}
