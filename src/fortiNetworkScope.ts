import { hasStandaloneNetwork, type deploymentLabels } from "./deployment.ts";
import { retargetFirmwareDesign, type WorkspaceDraft } from "./draft.ts";
import { usesLegacyFgcpGuide } from "./fgcpHardware.ts";
import { resetFortiEvidence } from "./fortiEvidence.ts";
import type { DeviceCatalogEntry, ProjectInput } from "./model.ts";

type Mode = keyof typeof deploymentLabels;
type Network = Pick<ProjectInput, "physical" | "aggregates" | "vlans" | "factory" | "fortilink" |
  "fortiEvidence" | "restoreNeedsPortReview" | "restoredPortReviewKey" | "restoredLan" | "restoredFortilink">;

export interface ParkedFortiNetwork {
  mode: "standalone" | "fortigate-ha";
  network: Network;
  entries: WorkspaceDraft["values"];
}

export function switchFortiNetworkScope(workspace: WorkspaceDraft, device: DeviceCatalogEntry | undefined,
  from: Mode, to: Mode, parked?: ParkedFortiNetwork):
  { network: Network; entries?: WorkspaceDraft["values"]; parked?: ParkedFortiNetwork } | undefined {
  if (!device?.fortios || device.hypervisor || device.cloudProvider || from === to) return;
  const shared = (mode: Mode) => mode === "standalone" || (mode === "fortigate-ha" && !usesLegacyFgcpGuide(device));
  if (shared(from) && shared(to)) return;
  const { project, values } = workspace;
  const entries: WorkspaceDraft["values"] = {};
  for (const key of ["fortigate-rows", "fortigate-table"] as const) {
    if (Object.hasOwn(values, key)) entries[key] = values[key];
  }
  const hasNetwork = hasStandaloneNetwork(project) || project.fortiEvidence || project.restoredLan?.length ||
    project.restoredFortilink || project.restoreNeedsPortReview || Object.keys(entries).length > 0;
  const empty: Network = { physical: [], aggregates: [], vlans: [], factory: undefined, fortilink: undefined,
    fortiEvidence: undefined, restoredPortReviewKey: undefined, restoredLan: undefined, restoredFortilink: undefined,
    restoreNeedsPortReview: undefined };
  // Older drafts may contain a standalone design alongside an independent deployment.
  if (hasNetwork && (shared(from) || !parked)) {
    const design = retargetFirmwareDesign({ ...project, deployment: undefined }, project.device);
    const pending = resetFortiEvidence(design, { allowDifferentSource: true });
    parked = { mode: from === "fortigate-ha" && shared(from) ? from : "standalone", entries,
      network: { ...empty, physical: project.physical, aggregates: project.aggregates, vlans: project.vlans,
        factory: design.factory, fortiEvidence: pending.fortiEvidence, restoreNeedsPortReview: true } };
  }
  return shared(to)
    ? { network: parked?.network ?? empty, entries: parked?.entries, parked: undefined }
    : { network: empty, entries: undefined, parked };
}
