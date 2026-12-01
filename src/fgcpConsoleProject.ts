import { findDevice } from "./catalog.ts";
import { usesLegacyFgcpGuide } from "./fgcpHardware.ts";
import type { FgcpObservation } from "./fgcpObservation.ts";
import { applyFortiEvidence, fortiReplacementIssue, markFortiTargetChanged, type SuccessfulFortiDiscovery } from "./fortiEvidence.ts";
import { fgcpDataDevice, fgcpPrimary } from "./fortigateHa.ts";
import { evidenceMatchesPrimary } from "./fortiPrimaryCapture.ts";
import type { ProjectInput } from "./model.ts";
import { physicalPortsUsed } from "./preflight.ts";
import { validateInterfaces } from "./validator.ts";

export function stageFgcpConsoleProject(project: ProjectInput, observation: FgcpObservation,
  evidence: SuccessfulFortiDiscovery): { project: ProjectInput } | { error: string } {
  const device = findDevice(project.device);
  const current = project.deployment;
  if (!device?.fortios || device.hypervisor || device.cloudProvider || usesLegacyFgcpGuide(device) || current?.kind !== "fortigate-ha") {
    return { error: "Chọn đúng cặp FortiGate vật lý để đọc các bảng từ Primary." };
  }
  const deployment = { ...current, haObservation: observation, oobJoined: true as const, haPrepReviewed: undefined, reviewed: undefined };
  const primary = fgcpPrimary(deployment, device, project.device.hostname);
  if (!evidenceMatchesPrimary(evidence, primary)) {
    return { error: "Kết quả bảng cấu hình cần khớp hostname và serial của Primary vừa xác minh." };
  }

  const updated: ProjectInput = { ...project, deployment, baseline: { ...project.baseline, syslogReviewed: undefined },
    restoreNeedsPortReview: true, restoredPortReviewKey: undefined };
  const staged = evidenceMatchesPrimary(project.fortiEvidence, primary) ? updated : markFortiTargetChanged(updated);
  const missing = fortiReplacementIssue(staged.fortiEvidence, evidence);
  if (missing) return { error: missing };
  const { interfaces } = validateInterfaces(staged, fgcpDataDevice(device, deployment));
  const next = applyFortiEvidence(staged, evidence, physicalPortsUsed(interfaces));
  return evidenceMatchesPrimary(next.fortiEvidence, primary) ? { project: next }
    : { error: "Đọc lại trạng thái HA và các bảng cấu hình từ cùng console Primary." };
}
