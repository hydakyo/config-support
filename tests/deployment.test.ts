import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import type { FortiGateHaInput, ManagedFortiLinkInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

function project(model: string, version = "7.6.6", build = "3652"): ProjectInput {
  const device = { vendor: "fortinet", hostname: "lab-edge-a", model, version, build };
  assert.ok(findDevice(device), model);
  return { device, baseline: {}, profile: "standard", physical: [], aggregates: [], vlans: [] };
}

const ha: FortiGateHaInput = {
  kind: "fortigate-ha", peerHostname: "lab-edge-b", groupName: "edge-cluster", groupId: "28",
  sessionPickup: true, wanPort: "port1", lanPort: "port2", reviewed: true,
};
const managed: ManagedFortiLinkInput = {
  kind: "fortilink-managed", switchModel: "FS-124F", switchVersion: "7.6.6", switchBuild: "1137",
  fortigatePort: "x1", switchPort: "port25", switchId: "S124FTTEST000001",
  vlans: "20,USERS\n30,IOT", ports: "1-22,access,20\n23-24,trunk,20+30,30", switchReviewed: true,
};

function generated(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("HA routes each node to a console guide and shared baseline excludes hostname", () => {
  const input: ProjectInput = { ...project("FG-1800F"), deployment: ha };
  const output = generated(input);
  assert.match(output["01-ha-node-a.md"], /set hostname "lab-edge-a"/);
  assert.match(output["02-ha-node-b.md"], /set hostname "lab-edge-b"/);
  assert.match(output["03-ha-cluster-baseline.cli"], /set admintimeout/);
  assert.doesNotMatch(output["03-ha-cluster-baseline.cli"], /set hostname|set monitor|config system ha/);
  assert.match(output["04-ha-link-monitor.cli"], /set monitor "port1" "port2"/);
  assert.ok(!output["01-baseline.cli"] && !output["02-interfaces.cli"]);
});

test("topology drafts preserve intent, discard live reviews and retain standalone v1 compatibility", () => {
  const standalone = serializeDraft(project("FG-201G"));
  assert.equal(JSON.parse(standalone).version, 1);
  assert.ok(generated(readDraft(standalone))["01-baseline.cli"]);
  for (const input of [
    { ...project("FG-1800F"), deployment: { ...ha, injectedSecret: "LAB-TEST-ONLY" } },
    { ...project("FG-201G"), deployment: { ...managed, injectedSecret: "LAB-TEST-ONLY" } },
  ]) {
    const draft = serializeDraft(input);
    const parsed = JSON.parse(draft);
    assert.equal(parsed.version, 2);
    assert.doesNotMatch(draft, /injectedSecret|LAB-TEST-ONLY|reviewed|linkReviewed|switchReviewed/);
    const before = generated(input);
    assert.ok(before[input.deployment.kind === "fortigate-ha" ? "03-ha-cluster-baseline.cli" : "03-fortilink-vlans-ports.cli"]);
    const reopened = readDraft(draft);
    assert.equal(reopened.deployment?.kind, input.deployment.kind);
    assert.ok(Object.keys(generated(reopened)).every((name) => !name.endsWith(".cli")));
    parsed.version = 1;
    assert.throws(() => readDraft(JSON.stringify(parsed)), /phiên bản/);
  }
});

test("invalid topology target or legacy network inputs never fall back to standalone or topology CLI", () => {
  const invalid: ProjectInput[] = [
    { ...project("FG-1800F", "7.6.7", "3704"), deployment: ha },
    { ...project("FS-124F", "7.6.6", "1137"), deployment: managed, platform: { factoryReviewed: "yes" } },
    { ...project("FG-201G"), deployment: managed, physical: [{ port: "x1", alias: "Standalone", cidr: "" }] },
    { ...project("FG-1800F"), deployment: ha, fortilink: { ports: "port1", mode: "delete", members: "port1" } },
  ];
  for (const input of invalid) {
    const output = generate(input);
    assert.ok(output.issues.some(({ path, severity }) => path === "deployment.kind" && severity === "error"), input.device.model);
    assert.ok(output.files.every(({ name }) => name === "00-preflight-readonly.txt"), input.device.model);
    assert.equal(output.blocks.length, 0, input.device.model);
  }
});

test("managed transition and restored design scope allow the online phase without offline controller changes", () => {
  const base = project("FG-201G");
  const planned = { ...managed, switchId: "", switchReviewed: undefined, linkReviewed: true as const };
  const initial = generated({ ...base, deployment: planned });
  assert.match(initial["02-fortilink-controller.cli"], /auto-auth-extension-device disable/);
  assert.ok(initial["01-fgt-baseline.cli"]);
  assert.equal(initial["03-fortilink-vlans-ports.cli"], undefined);
  assert.match(initial["00-preflight-readonly.txt"], /get-physical-conn standard fortilink/);
  assert.doesNotMatch(initial["00-preflight-readonly.txt"], /get-conn-status/);

  const online = generated({ ...base, deployment: { ...managed, linkReviewed: true } });
  assert.ok(online["03-fortilink-vlans-ports.cli"]);
  assert.ok(!online["01-fgt-baseline.cli"] && !online["02-fortilink-controller.cli"]);
  assert.match(online["00-preflight-readonly.txt"], /get-conn-status S124FTTEST000001/);
});
