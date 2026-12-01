import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { managedFortiSwitchOptions, supportsFgcpFortiLink, type FgcpFortiLinkInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { fgcpFortiLinkBaselineFile, fgcpFortiLinkEnableFile, fgcpFortiLinkControllerFile, fgcpFortiLinkNetworkFile, renderFgcpFortiLink } from "../src/fgcpFortiLink.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const hostname = "lab-ha-a";
const device = { vendor: "fortinet", model: "FG-1801F", version: "7.6.8", build: "3744", hostname };
const profile = findDevice(device);
assert.ok(profile);

const design: FgcpFortiLinkInput = {
  kind: "fgcp-fortilink", peerHostname: "lab-ha-b", groupName: "LAB-HQ", groupId: "54", sessionPickup: true,
  a: { model: "FS-124F", uplink: "port25", secondaryUplink: "port26", isl: "port27", serial: "S124FTTEST000001", ports: "1-24,access,20" },
  b: { model: "FS-148F-POE", uplink: "port49", secondaryUplink: "port50", isl: "port51", serial: "S148FTTEST000002", ports: "1-36,access,30\n37-48,trunk,20+30,30" },
  vlans: "20,USERS\n30,IOT", quarantineVlan: "quarantine",
};
const haObservation = { primary: "b" as const, serialA: "FG181FTLAB000001", serialB: "FG181FTLAB000002",
  hostnameA: hostname, hostnameB: design.peerHostname, model: device.model, version: device.version, build: device.build,
  groupId: design.groupId, groupName: design.groupName, sessionPickup: true };
const aggregate = { primary: "b" as const, exactMembers: true, splitApplied: true, ipv4: "169.254.1.1", mask: "255.255.255.0",
  members: ["port25", "port26"] };
const observation = { primary: "b" as const, switchIdA: design.a.serial, switchIdB: design.b.serial, switchVersion: "7.6.8", switchBuild: "1164" };
const online: FgcpFortiLinkInput = { ...design, haObservation, aggregate, observation, reviewed: true };

function project(settings: FgcpFortiLinkInput): ProjectInput {
  return { device, deployment: settings, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
}

function files(settings: FgcpFortiLinkInput) {
  return Object.fromEntries(generate(project(settings)).files.map((file) => [file.name, file]));
}

test("FGCP + FortiLink offers exact FG-1800F and FG-1801F with 10G managed FortiSwitch models", () => {
  for (const model of ["FG-1800F", "FG-1801F"]) {
    const target = findDevice({ ...device, model });
    assert.ok(supportsFgcpFortiLink(target));
    const switches = managedFortiSwitchOptions(target, "fgcp");
    assert.equal(switches.length, 15);
    assert.ok(switches.every(({ version, build }) => version === "7.6.8" && build === "1164"));
  }
  for (const target of [{ ...profile, build: "8768" }, { ...profile, version: "7.6.6", build: "3652" }, { ...profile, model: "FG-200E" }]) {
    assert.equal(supportsFgcpFortiLink(target), false);
  }
});

test("FGCP setup emits interactive node guides, then cluster baseline only on verified Primary", () => {
  const prep = files({ ...design, haPrepReviewed: true });
  assert.deepEqual(Object.keys(prep), ["00-preflight-readonly.txt", "01-ha-node-a.md", "02-ha-node-b.md", "review-checklist.md"]);
  assert.match(prep["01-ha-node-a.md"].text, /Node A · lab-ha-a[\s\S]*FG-1801F, FortiOS 7\.6\.8 build 3744/);
  assert.match(prep["02-ha-node-b.md"].text, /Node B · lab-ha-b[\s\S]*set hbdev "ha1" 0 "ha2" 0/);
  assert.doesNotMatch(prep["01-ha-node-a.md"].text, /^\s*set password /m);
  const synced = files({ ...design, haObservation });
  assert.ok(!synced["01-ha-node-a.md"]);
  assert.match(synced[fgcpFortiLinkBaselineFile].detail ?? "", /Primary lab-ha-b/);
  assert.doesNotMatch(synced[fgcpFortiLinkBaselineFile].text, /set hostname|config system ha/);
  assert.equal(synced[fgcpFortiLinkEnableFile].text, "config system global\n    set switch-controller enable\nend\n");
  for (const proof of [{ ...haObservation, build: "3652" }, { ...haObservation, groupId: "7" }, { ...haObservation, sessionPickup: false }]) {
    assert.equal(files({ ...design, haObservation: proof })[fgcpFortiLinkBaselineFile], undefined);
  }
});

test("FortiLink CLI transitions approved members to port25/26 and preserves management addressing and services", () => {
  const prep = { ...design, haObservation, aggregate: { ...aggregate, exactMembers: false, splitApplied: false, members: ["port21"] }, prepReviewed: true as const };
  assert.equal(files({ ...prep, prepReviewed: undefined })[fgcpFortiLinkControllerFile], undefined);
  const output = files(prep);
  assert.equal(output[fgcpFortiLinkEnableFile], undefined);
  assert.match(output[fgcpFortiLinkControllerFile].detail ?? "", /Primary lab-ha-b/);
  assert.match(output[fgcpFortiLinkControllerFile].text, /set member "port25" "port26"[\s\S]*set lacp-mode active[\s\S]*set min-links 1[\s\S]*set fortilink-neighbor-detect fortilink[\s\S]*set fortilink-split-interface enable/);
  assert.doesNotMatch(output[fgcpFortiLinkControllerFile].text, /delete|purge|set ip |config system dhcp|config system ntp|set monitor|set speed/);
  assert.doesNotMatch(files({ ...prep, aggregate })[fgcpFortiLinkControllerFile].text, /set member/);
  assert.equal(files({ ...prep, aggregate: { ...aggregate, primary: "a" } })[fgcpFortiLinkControllerFile], undefined);
  assert.match(output["review-checklist.md"].text, /FortiGate A port25 \| Switch A port25[\s\S]*FortiGate B port25 \| Switch A port26[\s\S]*FortiGate A port26 \| Switch B port49[\s\S]*FortiGate B port26 \| Switch B port50[\s\S]*Switch A port27 \| Switch B port51/);
});

test("FGCP + FortiLink previews both nodes without readback and only shows aggregate member changes after comparison", () => {
  const pending = renderFgcpFortiLink(design, profile, hostname);
  const previews = new Map(pending.previewBlocks?.map(({ file, cli }) => [file, cli]));
  assert.match(previews.get("01-ha-node-a.md") ?? "", /set hostname "lab-ha-a"[\s\S]*set mode a-p/);
  assert.match(previews.get("02-ha-node-b.md") ?? "", /set hostname "lab-ha-b"[\s\S]*set mode a-p/);
  const nodes = pending.previewBlocks?.filter(({ file }) => file.endsWith(".md")) ?? [];
  assert.deepEqual(nodes.map(({ steps }) => steps?.length), [2, 2]);
  for (const { steps } of nodes) {
    assert.match(steps![0].cli, /config system ha\n {4}set mode a-p\n$/);
    assert.match(steps![1].cli, /^ {4}set group-id \d+\n[\s\S]*\nend\n$/);
  }
  assert.match(previews.get(fgcpFortiLinkEnableFile) ?? "", /set switch-controller enable/);
  assert.match(previews.get(fgcpFortiLinkControllerFile) ?? "", /set fortilink-split-interface enable/);
  assert.doesNotMatch([...previews.values()].join("\n"), /set member|set ip |set password|FG181FTLAB/);
  assert.equal(previews.get(fgcpFortiLinkNetworkFile), files(online)[fgcpFortiLinkNetworkFile].text);
  assert.deepEqual(pending.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);

  const aggregatePlan = { ...aggregate, exactMembers: false, splitApplied: false, members: ["port21"] };
  const stale = renderFgcpFortiLink({ ...design, aggregate: aggregatePlan }, profile, hostname);
  assert.doesNotMatch(stale.previewBlocks?.find(({ file }) => file === fgcpFortiLinkControllerFile)?.cli ?? "", /set member/);
  const verified = { ...design, haObservation, aggregate: aggregatePlan };
  const planned = renderFgcpFortiLink(verified, profile, hostname);
  const commands = planned.previewBlocks?.find(({ file }) => file === fgcpFortiLinkControllerFile)?.cli ?? "";
  assert.match(commands, /set member "port25" "port26"/);
  assert.equal(commands, files({ ...verified, prepReviewed: true })[fgcpFortiLinkControllerFile].text);
  assert.equal(planned.files.find(({ name }) => name === fgcpFortiLinkControllerFile), undefined);
  assert.ok(!renderFgcpFortiLink({ ...design, groupId: "" }, profile, hostname).previewBlocks?.length);
});

test("VLAN CLI binds current Primary and both Switch IDs while keeping two uplinks and ISL per switch", () => {
  const output = files(online);
  assert.deepEqual(Object.keys(output), ["00-preflight-readonly.txt", fgcpFortiLinkNetworkFile, "review-checklist.md"]);
  const [left, right] = output[fgcpFortiLinkNetworkFile].text.split('    edit "S148FTTEST000002"');
  assert.match(output[fgcpFortiLinkNetworkFile].detail ?? "", /Primary lab-ha-b/);
  assert.match(left, /edit "USERS"[\s\S]*edit "S124FTTEST000001"[\s\S]*edit "port24"\n\s*set vlan "USERS"/);
  assert.match(right, /edit "port48"\n\s*set vlan "IOT"[\s\S]*set untagged-vlans "quarantine"\n\s*set allowed-vlans "USERS" "quarantine"/);
  assert.doesNotMatch(left, /edit "port(?:25|26|27)"/);
  assert.doesNotMatch(right, /edit "port(?:49|50|51)"/);
  for (const patch of [
    { haObservation: { ...haObservation, primary: "a" as const } }, { aggregate: { ...aggregate, splitApplied: false } },
    { reviewed: undefined }, { observation: { ...observation, switchBuild: "1137" } },
    { a: { ...online.a, ports: "24-26,access,20" } }, { b: { ...online.b, ports: "51,trunk,20+30,30" } },
    { a: { ...online.a, secondaryUplink: online.a.isl } },
  ]) assert.equal(files({ ...online, ...patch })[fgcpFortiLinkNetworkFile], undefined, JSON.stringify(patch));
  const outOfModel = generate(project({ ...online, a: { ...online.a, ports: "29,access,20" } }));
  assert.ok(outOfModel.issues.some(({ path, line }) => path === "deployment.a.ports" && line === 1));
});

test("FGCP + FortiLink drafts keep wiring and VLANs without reusing live authority", () => {
  const draft = serializeDraft(project(online));
  assert.doesNotMatch(draft, /haObservation|haPrepReviewed|prepReviewed|"aggregate"|169\.254|FG181FTLAB|"observation"|reviewed/i);
  assert.deepEqual(readDraft(draft).deployment, design);
  const restored = generate(readDraft(draft));
  assert.ok(restored.files.every(({ name }) => !name.endsWith(".cli")));
  assert.equal(generate({ ...project(online), physical: [{ port: "port25", alias: "Standalone", cidr: "" }] }).files
    .some(({ name }) => name.endsWith(".cli")), false);
});
