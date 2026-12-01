import type { BaselineItem, Block, DeviceCatalogEntry, ExportFile, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import type { SanZoningReview } from "./sanZoningObservation.ts";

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

export function baselineControlStatus(controls: BaselineItem[], ready: boolean): BaselineItem[] {
  return ready ? controls : controls.map((item) => item.status === "emit" ? { ...item, status: "missing" } : item);
}

export interface PlatformOutput {
  issues: Issue[];
  blocks: Block[];
  files?: ExportFile[];
  previewBlocks?: PreviewBlock[];
  preflight: string[];
  checks: string[];
  controls?: BaselineItem[];
  switching?: SwitchChoices;
  sanZoningReview?: SanZoningReview;
}

export interface PlatformAdapter {
  devices: DeviceCatalogEntry[];
  fields: PlatformField[];
  fieldsForDevice?(device: DeviceCatalogEntry): PlatformField[];
  generate(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput;
}
