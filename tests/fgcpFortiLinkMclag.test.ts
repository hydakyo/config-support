import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { managedFortiSwitchOptions, resetDeploymentReview, type FgcpFortiLinkMclagInput } from "../src/deployment.ts";
import { readDraft, retargetFirmwareDesign, serializeDraft } from "../src/draft.ts";
import {
  fgcpFortiLinkBaselineFile, fgcpFortiLinkControllerFile, fgcpFortiLinkMclagActivateFile,
  fgcpFortiLinkMclagIclFile, fgcpFortiLinkMclagNetworkFile,
} from "../src/fgcpFortiLink.ts";
import { generate } from "../src/generate.ts";
import { fortiLinkEditorInput } from "../src/liveFortiLinkDesign.ts";
import type { ProjectInput } from "../src/model.ts";

const device = { vendor: "fortinet", model: "FG-100F", version: "7.6.8", build: "3744", hostname: "lab-fg-a" };
const peerHostname = "lab-fg-b";
const a = { model: "FS-424E", serial: "S424ETST00000001", uplink: "port25", secondaryUplink: "port26",
  isl: "port27", icl2: "port28", ports: "1-24,access,20" };
const b = { ...a, serial: "S424ETST00000002", uplink: "port28", icl2: "port25", ports: "1-24,trunk,20+30,30" };
const design: FgcpFortiLinkMclagInput = { kind: "fgcp-fortilink-mclag", a, b, vlans: "20,USERS\n30,IOT", quarantineVlan: "quarantine",
  peerHostname, groupName: "LAB-FORTILINK", groupId: "57", sessionPickup: true };
const primary = { primary: "a" as const, serialA: "FGT100LAB0000001", serialB: "FGT100LAB0000002",
  hostnameA: device.hostname, hostnameB: peerHostname, model: device.model, version: device.version, build: device.build,
  groupId: design.groupId, groupName: design.groupName, sessionPickup: true };
const aggregate = { primary: "a" as const, exactMembers: true, splitApplied: true, ipv4: "169.254.1.1", mask: "255.255.255.0", members: ["x1", "x2"] };
const observation = { primary: "a" as const, switchIdA: a.serial, switchIdB: b.serial, switchVersion: "7.6.8", switchBuild: "1164" };
const split: FgcpFortiLinkMclagInput = { ...design, haObservation: primary, aggregate, observation };
const icl: FgcpFortiLinkMclagInput = { ...split, mclagPrimarySerial: primary.serialA,
  iclVerified: true, iclConsistencyVerified: true, iclReviewed: true };
const active: FgcpFortiLinkMclagInput = { ...icl, aggregate: { ...aggregate, splitApplied: false, mclagApplied: true }, lagVerified: true, reviewed: true };

function project(deployment: FgcpFortiLinkMclagInput): ProjectInput {
  return { device, deployment, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
}
const generateFor = (input: FgcpFortiLinkMclagInput) => generate(project(input));
const file = (input: FgcpFortiLinkMclagInput, name: string) => generateFor(input).files.find((item) => item.name === name);
const preview = (input: FgcpFortiLinkMclagInput, name: string) => generateFor(input).previewBlocks.find(({ file }) => file === name)?.cli;

test("FGCP + MCLAG previews both nodes and the shared network, and binds bootstrap CLI to a reviewed Primary", () => {
  for (const side of ["a", "b"]) assert.match(preview(design, `0${side === "a" ? 1 : 2}-ha-node-${side}.md`) ?? "", new RegExp(`set hostname "lab-fg-${side}"`));
  assert.match(preview(design, fgcpFortiLinkBaselineFile) ?? "", /config system global/);
  assert.match(preview(design, fgcpFortiLinkMclagNetworkFile) ?? "", /edit "S424ETST00000002"[\s\S]*edit "port24"/);
  assert.equal(preview(design, fgcpFortiLinkControllerFile), undefined);
  assert.equal(file(design, fgcpFortiLinkBaselineFile), undefined);
  const bootstrapDesign: FgcpFortiLinkMclagInput = { ...design, haObservation: primary, aggregate: { ...aggregate, splitEnabled: true } };
  const bootstrapPreview = preview(bootstrapDesign, fgcpFortiLinkControllerFile);
  assert.match(bootstrapPreview ?? "", /set fortilink-split-interface enable\n\s*set lacp-ha-secondary enable/);
  assert.equal(file(bootstrapDesign, fgcpFortiLinkControllerFile), undefined);
  assert.equal(preview({ ...bootstrapDesign, aggregate: { ...bootstrapDesign.aggregate!, exactMembers: false, members: ["x1"] } },
    fgcpFortiLinkControllerFile), undefined);
  assert.equal(preview({ ...bootstrapDesign, aggregate: { ...aggregate, splitApplied: false } },
    fgcpFortiLinkControllerFile), undefined);
  assert.equal(preview({ ...active, observation: undefined }, fgcpFortiLinkControllerFile), undefined);
  const bootstrap = file({ ...bootstrapDesign, prepReviewed: true }, fgcpFortiLinkControllerFile);
  assert.match(bootstrap?.detail ?? "", /Primary lab-fg-a/);
  assert.equal(bootstrap?.text, bootstrapPreview);
  assert.doesNotMatch(bootstrap?.text ?? "", /set ip|set member|delete/);
  const checklist = file(split, "review-checklist.md")?.text ?? "";
  assert.match(checklist, /Heartbeat 1 \| FortiGate A ha1 \| FortiGate B ha1/);
  assert.match(checklist, /Uplink A đến switch A \| FortiGate A x1 \| Switch A port25[\s\S]*Uplink B đến switch B \| FortiGate B x2 \| Switch B port26/);
  assert.match(checklist, /ICL-2 \| Switch A port28 \| Switch B port25/);
});

test("FGCP + MCLAG filters exact hardware and reserves all four transport ports per peer", () => {
  const profile = findDevice(device)!;
  const options = managedFortiSwitchOptions(profile, "fgcp-mclag");
  assert.ok(options.some(({ model }) => model === a.model));
  assert.ok(options.every(({ model, version }) => /^FS-(?:424E|448E)/.test(model) && version === "7.6.8"));
  assert.deepEqual(managedFortiSwitchOptions({ ...profile, version: "7.6.7", build: "3704" }, "fgcp-mclag"), []);
  const choices = fortiLinkEditorInput(profile, design);
  for (const side of ["a", "b"] as const) assert.ok(!choices.ports[side].some(({ name }) => /^port(?:25|26|27|28)$/.test(name)));
  for (const invalid of [{ ...a, icl2: a.secondaryUplink }, { ...a, model: "FS-148F" }, { ...a, model: "FS-448E" }]) {
    assert.equal(file({ ...icl, a: invalid }, fgcpFortiLinkMclagActivateFile), undefined);
    assert.equal(preview({ ...design, a: invalid }, fgcpFortiLinkMclagNetworkFile), undefined);
  }
});

test("FGCP + MCLAG releases topology changes in order, then withdraws files while the new Primary is checked", () => {
  assert.equal(file(design, fgcpFortiLinkMclagIclFile), undefined);
  assert.equal(preview(design, fgcpFortiLinkMclagIclFile), undefined);
  assert.match(file(split, fgcpFortiLinkMclagIclFile)?.text ?? "", /edit "port28"\n\s*set lldp-profile "default-auto-mclag-icl"/);
  assert.equal(file(split, fgcpFortiLinkMclagActivateFile), undefined);
  const enabled = file(icl, fgcpFortiLinkMclagActivateFile);
  assert.match(enabled?.detail ?? "", /Primary lab-fg-a/);
  assert.match(enabled?.text ?? "", /set fortilink-split-interface disable/);
  assert.equal(file(active, fgcpFortiLinkMclagActivateFile), undefined);
  assert.equal(file({ ...active, observation: undefined, prepReviewed: true }, fgcpFortiLinkControllerFile), undefined);
  assert.equal(file(active, fgcpFortiLinkMclagNetworkFile)?.text, preview(design, fgcpFortiLinkMclagNetworkFile));
  for (const patch of [
    { lagVerified: undefined }, { iclConsistencyVerified: undefined }, { reviewed: undefined }, { mclagPrimarySerial: primary.serialB },
    { haObservation: { ...primary, primary: "b" as const } }, { haObservation: undefined },
  ]) assert.equal(file({ ...active, ...patch }, fgcpFortiLinkMclagNetworkFile), undefined);
  const changed = { ...active, haObservation: { ...primary, primary: "b" as const } };
  assert.equal(file({ ...icl, haObservation: changed.haObservation }, fgcpFortiLinkMclagActivateFile), undefined);
  assert.equal(preview(changed, fgcpFortiLinkControllerFile), undefined);
  assert.equal(file({ ...changed, aggregate: { ...active.aggregate!, primary: "b" } }, fgcpFortiLinkMclagNetworkFile), undefined);
  const recovered: FgcpFortiLinkMclagInput = { ...changed, aggregate: { ...active.aggregate!, primary: "b" }, observation: { ...observation, primary: "b" } };
  assert.equal(file(recovered, fgcpFortiLinkMclagNetworkFile), undefined);
  assert.match(file({ ...recovered, mclagPrimarySerial: primary.serialB }, fgcpFortiLinkMclagNetworkFile)?.detail ?? "", /Primary lab-fg-b/);
});

test("FGCP + MCLAG draft and retarget preserve wiring only", () => {
  const text = serializeDraft(project(active));
  assert.doesNotMatch(text, /lagVerified|iclVerified|mclagApplied|mclagPrimarySerial|haObservation|169\.254|prepReviewed|reviewed/);
  assert.deepEqual(readDraft(text).deployment, design);
  const reset = resetDeploymentReview(active) as FgcpFortiLinkMclagInput;
  assert.equal(file(reset, fgcpFortiLinkMclagNetworkFile), undefined);
  const retargeted = retargetFirmwareDesign(project(active), { ...device, version: "7.6.7", build: "3704" });
  assert.deepEqual(readDraft(serializeDraft(retargeted)).deployment, design);
  assert.equal((retargeted.deployment as FgcpFortiLinkMclagInput).mclagPrimarySerial, undefined);
  assert.ok(generate(retargeted).issues.some(({ path }) => path === "deployment.kind"));
});
