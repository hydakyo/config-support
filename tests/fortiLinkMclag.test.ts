import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { managedFortiSwitchOptions, resetDeploymentReview, type FortiLinkMclagInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { fortiLinkMclagActivateFile, fortiLinkMclagIclFile, fortiLinkMclagNetworkFile, fortiLinkMclagPrepFile } from "../src/fortiLinkMclag.ts";
import { readFortiLinkSplitAggregate } from "../src/fortiLinkObservation.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const hostname = "lab-forti-mclag";
const device = { vendor: "fortinet", model: "FG-201G", version: "7.6.8", build: "3744", hostname };
const a = { model: "FS-424E", serial: "S424ETST00000001", uplink: "port25", isl: "port26", icl2: "port27", ports: "1-24,access,20" };
const b = { ...a, serial: "S424ETST00000002", isl: "port28", ports: "1-24,trunk,20+30,30" };
const design: FortiLinkMclagInput = { kind: "fortilink-mclag", a, b, vlans: "20,USERS\n30,IOT", quarantineVlan: "quarantine" };
const management = { hostname, ipv4: "169.254.1.1", mask: "255.255.255.0" };
const observation = { switchIdA: a.serial, switchIdB: b.serial, switchVersion: "7.6.8", switchBuild: "1164" };
const split: FortiLinkMclagInput = { ...design, aggregateState: "split", management, observation };
const icl: FortiLinkMclagInput = { ...split, iclVerified: true, iclConsistencyVerified: true, iclReviewed: true };
const active: FortiLinkMclagInput = { ...icl, aggregateState: "mclag", lagVerified: true, reviewed: true };

function input(deployment: FortiLinkMclagInput): ProjectInput {
  return { device, deployment, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
}

const output = (settings: FortiLinkMclagInput) => generate(input(settings));
const preview = (settings: FortiLinkMclagInput, name: string) => output(settings).previewBlocks.find(({ file }) => file === name)?.cli;
const file = (settings: FortiLinkMclagInput, filename: string) => output(settings).files.find(({ name }) => name === filename)?.text;

test("FortiLink MCLAG is selected by exact firmware and medium, requires same SKU and three distinct transport ports", () => {
  const profiles = (model: string, version = "7.6.8", build = "3744") =>
    managedFortiSwitchOptions(findDevice({ ...device, model, version, build }), "mclag").map(({ model }) => model);
  assert.deepEqual(profiles("FG-201G", "7.6.7", "3704"), []);
  assert.ok(profiles("FG-60F").includes("FS-224E-POE"));
  assert.ok(!profiles("FG-60F").some((model) => /^FS-(?:124F|424E-FIBER)$/.test(model)));
  assert.ok(!profiles("FG-201G").includes("FS-224E-POE"));
  assert.ok(profiles("FG-201G").includes("FS-424E-FIBER"));
  for (const invalid of [{ ...design, b: { ...b, model: "FS-448E" } }, { ...design, a: { ...a, model: "FS-124F" } },
    { ...design, a: { ...a, icl2: "port25" } }, { ...design, a: { ...a, icl2: "mgmt" } }, { ...design, a: { ...a, serial: b.serial } }]) {
    assert.ok(output(invalid).issues.some(({ pending }) => !pending));
    assert.ok(!output(invalid).previewBlocks.some(({ file }) => file.includes("mclag")));
  }
});

test("FortiLink MCLAG leaves Split enabled until both ICL checks and cable confirmation pass", () => {
  assert.match(preview(design, fortiLinkMclagPrepFile) ?? "", /set fortilink-split-interface enable/);
  assert.match(preview(design, fortiLinkMclagNetworkFile) ?? "", /set vlanid 20[\s\S]*edit "port24"/);
  assert.equal(preview(design, fortiLinkMclagIclFile), undefined);
  assert.equal(file({ ...split, observation: undefined }, fortiLinkMclagIclFile), undefined);
  const managedIcl = file(split, fortiLinkMclagIclFile);
  assert.match(managedIcl ?? "", /edit "S424ETST00000001"[\s\S]*edit "port26"[\s\S]*edit "port27"[\s\S]*edit "S424ETST00000002"[\s\S]*edit "port28"[\s\S]*edit "port27"/);
  assert.doesNotMatch(managedIcl ?? "", /edit "port25"|set member|delete/);
  assert.equal(file(split, fortiLinkMclagPrepFile), undefined);
  for (const waiting of [design, split, { ...icl, observation: undefined }, { ...icl, iclReviewed: undefined },
    { ...icl, iclConsistencyVerified: undefined }, { ...icl, iclVerified: undefined },
    { ...icl, observation: { ...observation, switchIdB: a.serial } }]) {
    assert.equal(file(waiting, fortiLinkMclagActivateFile), undefined);
    assert.equal(preview(waiting, fortiLinkMclagActivateFile), undefined);
  }
  assert.equal(file(icl, fortiLinkMclagActivateFile),
    'config system interface\n    edit "fortilink"\n        set fortilink-split-interface disable\n    next\nend\n');
  const isolated = { ...design, management, aggregateState: "mclag" as const };
  assert.equal(file(isolated, fortiLinkMclagPrepFile), undefined);
  assert.match(file({ ...isolated, prepReviewed: true }, fortiLinkMclagPrepFile) ?? "", /set fortilink-split-interface enable/);
});

test("FortiLink MCLAG exports live preview after post-activation review and reserves uplink and both ICLs", () => {
  const network = file(active, fortiLinkMclagNetworkFile);
  assert.equal(network, preview(design, fortiLinkMclagNetworkFile));
  assert.doesNotMatch(network ?? "", /edit "port(?:25|26|27|28)"|edit "mgmt"/);
  assert.equal(file(active, fortiLinkMclagActivateFile), undefined);
  for (const invalid of [{ ...active, lagVerified: undefined }, { ...active, reviewed: undefined }, { ...active, management: undefined },
    { ...active, b: { ...b, ports: "24-27,access,20" } }]) assert.equal(file(invalid, fortiLinkMclagNetworkFile), undefined);
  const reserved = { ...design, b: { ...b, ports: "27,access,20" } };
  assert.match(output(reserved).issues.find(({ path }) => path === "deployment.b.ports")?.message ?? "", /ICL-2/);
  assert.equal(preview(reserved, fortiLinkMclagNetworkFile), undefined);
  const saved = serializeDraft(input(active));
  assert.doesNotMatch(saved, /iclVerified|ConsistencyVerified|iclReviewed|lagVerified|169\.254|aggregateState|observation/);
  assert.deepEqual(readDraft(saved).deployment, design);
  const reset = resetDeploymentReview(active) as FortiLinkMclagInput;
  assert.equal(file(reset, fortiLinkMclagNetworkFile), undefined);
  assert.equal(preview(reset, fortiLinkMclagNetworkFile), network);
});

test("FortiLink downstream MCLAG emits both peers together and rejects mismatched service settings", () => {
  const ports = "mclag,server01,active,1,trunk,20+30,20";
  const ais = { ...a, ports };
  const bis = { ...b, ports: ports.replace(",1,", ",2,") };
  const planned = { ...design, a: ais, b: bis };
  const cli = preview(planned, fortiLinkMclagNetworkFile) ?? "";
  assert.match(cli, /edit "S424ETST00000001"[\s\S]*edit "server01"[\s\S]*set members "port1"[\s\S]*set mclag enable/);
  assert.match(cli, /edit "S424ETST00000002"[\s\S]*edit "server01"[\s\S]*set members "port2"[\s\S]*set mclag enable/);
  assert.equal(file({ ...active, a: ais, b: bis }, fortiLinkMclagNetworkFile), cli);
  assert.match(file(planned, "review-checklist.md") ?? "", /mclag-stp-bpdu single/);
  assert.doesNotMatch(preview({ ...planned, b: { ...bis, serial: "" } }, fortiLinkMclagNetworkFile) ?? "", /set mclag enable/);
  for (const invalid of ["", bis.ports.replace("server01", "Server01"), bis.ports.replace("active", "passive"),
    bis.ports.replace("20+30,20", "20+30,30"), bis.ports.replace(",2,", ",28,"), bis.ports.replace(",2,", ",27,")]) {
    const bad = { ...active, a: ais, b: { ...bis, ports: invalid } };
    assert.equal(preview(bad, fortiLinkMclagNetworkFile), undefined, invalid);
    assert.equal(file(bad, fortiLinkMclagNetworkFile), undefined, invalid);
  }
});

test("MCLAG aggregate requires the explicit post-activation values", () => {
  const transcript = [
    `${hostname} # show full-configuration system interface fortilink`, "config system interface", 'edit "fortilink"',
    'set vdom "root"', "set type aggregate", "set fortilink enable", 'set member "x1" "x2"', "set ip 169.254.1.1 255.255.255.0",
    "set allowaccess fabric", "set min-links 1", "set lacp-mode active", "set auto-auth-extension-device disable",
    "set fortilink-neighbor-detect fortilink", "set fortilink-split-interface disable", "next", "end", `${hostname} #`,
  ].join("\n");
  const read = (body: string) => readFortiLinkSplitAggregate(body, hostname, undefined, ["x1", "x2"]);
  assert.equal(read(transcript).mclagApplied, true);
  assert.equal(read(transcript.replace("min-links 1", "min-links 2")).mclagApplied, undefined);
  assert.equal(read(transcript.replace("split-interface disable", "split-interface enable")).splitApplied, true);
  assert.ok(read(transcript.replace('"x1" "x2"', '"x3" "x4"')).error);
});
