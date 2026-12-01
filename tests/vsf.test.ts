import assert from "node:assert/strict";
import { test } from "node:test";
import { updateVsfNetwork, vsfChainFilename, vsfChainLinkFilename } from "../src/arubaVsf.ts";
import type { VsfInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { checkVsfSplitStatus } from "../src/vsfObservation.ts";

const design: VsfInput = {
  kind: "aruba-vsf", member1Serial: "LAB000000001", member2Serial: "LAB000000002",
  vlans: "20 USERS\n30 VOICE", ports: "2:1-23 access 20",
  lags: "10 active 1:24,2:24 trunk 20 tagged 20,30", svis: "30 192.0.2.30/24",
};
const ring = { conductor: 2, standby: 1, splitDetection: "none" } as const;
const ready: VsfInput = { ...design, observation: { ...ring, splitDetection: "mgmt" }, splitUp: true, reviewed: true };
const preflight = "00-preflight-readonly.txt";
const split = "01-vsf-split-detect.cli";
const baseline = "02-vsf-baseline.cli";
const network = "03-vsf-interfaces.cli";
const checklist = "review-checklist.md";

function project(deployment = design, model = "JL724A", version = "10.16.1060"): ProjectInput {
  return { device: { vendor: "aruba", model, version, build: "", hostname: "lab-vsf" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

function exportsFor(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("VSF exports wiring guide first, then the split-detection step, then shared configuration", () => {
  const initialResult = generate(project());
  const initial = Object.fromEntries(initialResult.files.map(({ name, text }) => [name, text]));
  assert.deepEqual(Object.keys(initial), [preflight, checklist]);
  assert.match(initial[checklist], /\| A \| 1\/1\/26 \| 2\/1\/25 \|\n\| B \| 1\/1\/25 \| 2\/1\/26 \|/);
  const files = exportsFor(project({ ...design, observation: ring }));
  assert.deepEqual(Object.keys(files), [preflight, split, checklist]);
  assert.equal(files[split], "configure terminal\nvsf split-detect mgmt\nend\n");
  for (const unconfirmed of [
    { ...ready, observation: undefined }, { ...ready, splitUp: undefined }, { ...ready, reviewed: undefined },
  ]) assert.deepEqual(Object.keys(exportsFor(project(unconfirmed))), [preflight, checklist]);
  const joined = exportsFor(project(ready));
  assert.deepEqual(Object.keys(joined), [preflight, baseline, network, checklist]);
  assert.deepEqual(Object.fromEntries(initialResult.previewBlocks.map(({ file, cli }) => [file, cli])), {
    "00-vsf-auto-stack.cli": "configure terminal\nvsf start-auto-stacking\n",
    [split]: files[split], [baseline]: joined[baseline], [network]: joined[network],
  });
  assert.equal(generate(project({ ...design, observation: ring })).previewBlocks.some(({ file }) => file === "00-vsf-auto-stack.cli"), false);
});

test("VSF shared files use only the selected stack design and verified model ports", () => {
  const input = { ...project(ready),
    platform: { ntp: "192.0.2.123", vlans: "99 STANDALONE", ports: "1/1/2 access 99", svis: "99 192.0.2.99/24" },
  };
  const outputs = exportsFor(input);
  assert.deepEqual(generate(input).issues, []);
  assert.match(outputs[baseline], /hostname lab-vsf[\s\S]*ntp server 192\.0\.2\.123 iburst/);
  assert.match(outputs[network], /interface 2\/1\/23\n vlan access 20\n no shutdown/);
  assert.match(outputs[network], /interface 1\/1\/24\n lag 10[\s\S]*interface 2\/1\/24\n lag 10/);
  assert.match(outputs[network], /interface vlan 30\n ip address 192\.0\.2\.30\/24/);
  assert.doesNotMatch(outputs[network], /STANDALONE|vlan 99|[12]\/1\/(?:25|26)\b|vsf |write memory/);
  assert.match(outputs[checklist], /Member 2 Conductor và member 1 Standby/);
  assert.doesNotMatch(outputs[checklist], /LAB00000000[12]/);
  assert.match(outputs[preflight], /show running-config vsf/);
});

test("Reserved VSF ports are blocked and unsupported models or invalid identity cannot export CLI", () => {
  for (const [target, low, speed] of [
    ["JL724A", 25, 10], ["JL725A", 25, 10], ["JL726A", 49, 10], ["JL727A", 49, 10],
    ["JL725B", 25, 10], ["JL727B", 49, 10], ["JL728A", 49, 10], ["JL728B", 49, 10],
    ["R8Q68A", 25, 10], ["R8Q70A", 49, 10],
    ["JL668A", 25, 50], ["JL666A", 25, 50], ["JL667A", 49, 50], ["JL665A", 49, 50],
    ["JL658A", 25, 50], ["JL660A", 25, 50], ["JL662A", 25, 50], ["JL664A", 25, 50],
    ["JL659A", 49, 50], ["JL661A", 49, 50], ["JL663A", 49, 50], ["JL762A", 49, 50],
  ] as const) {
    const check = generate(project({ ...ready, ports: `2:${low} shutdown` }, target));
    assert.ok(check.issues.some(({ path, message }) => path === "platform.ports" && message.includes("dành cho VSF.")), target);
    assert.ok(!check.files.some(({ name }) => name === network));
    assert.ok(!check.previewBlocks.some(({ file }) => file === network));
    const guide = check.files.find(({ name }) => name === checklist)?.text ?? "";
    assert.ok(guide.includes(`| A | 1/1/${low + 1} | 2/1/${low} |`), target);
    assert.match(guide, speed === 10 ? /J9281D.*J9283D/ : /R0M46A.*R0M47A/);
    assert.match(guide, new RegExp(`hai đường VSF ${speed}G`));
  }
  for (const input of [
    project(ready, "JL724A", "10.13.1000"), project(ready, "R8Q70A", "10.13.1000"), project(ready, "R8N85A"),
    project({ ...ready, member2Serial: design.member1Serial.toLowerCase() }),
  ]) {
    const output = generate(input);
    assert.ok(output.files.every(({ name }) => !name.endsWith(".cli")));
    assert.deepEqual(output.previewBlocks, []);
  }
});

const chainDesign: VsfInput = { ...design, ports: "2:5-7 access 20", lags: "10 active 1:9,2:9 access 20",
  madVlan: "3999", madPort1: "1/1/2", madPort2: "2/1/3" };
const chainObserved = { conductor: 1, standby: 2, topology: "chain", splitDetection: "none" } as const;
const chainVerified: VsfInput = { ...chainDesign, observation: { ...chainObserved, splitDetection: "vlan",
  madVlan: "3999", madPorts: ["1/1/2", "2/1/3"] }, splitUp: true, reviewed: true };

test("CX 6100 pre-provisions both members and builds a dedicated MAD access link for each supported SKU", () => {
  for (const [sku, low, speed] of [
    ["JL675A", 49, "10G"], ["JL676A", 49, "10G"], ["R9Y04A", 49, "10G"],
    ["JL677A", 25, "10G"], ["JL678A", 25, "10G"], ["JL679A", 13, "1G"],
  ] as const) {
    const planned = generate(project(chainDesign, sku));
    const previews = new Map(planned.previewBlocks.map(({ file, cli }) => [file, cli]));
    const setup = previews.get(vsfChainFilename) ?? "";
    assert.match(setup, new RegExp(`^configure terminal\nvsf member 2\n type ${sku.toLowerCase()}\n link 1 2/1/${low},2/1/${low + 1}\n exit\nvsf secondary-member 2\n$`), sku);
    const conductorLink = previews.get(vsfChainLinkFilename) ?? "";
    assert.match(conductorLink, new RegExp(`^configure terminal\nvsf member 1\n link 1 1/1/${low + 1},1/1/${low}\n exit\nend\n$`), sku);
    assert.doesNotMatch(setup + conductorLink, /start-auto-stacking|link 2 |^y$/m);
    const mad = previews.get(split) ?? "";
    assert.match(mad, /vlan 3999\n exit\ninterface 1\/1\/2\n vlan access 3999\n no shutdown\n exit\ninterface 2\/1\/3[\s\S]*vsf split-detect vlan 3999/);
    assert.doesNotMatch(mad, /split-detect mgmt|interface vlan/);
    assert.deepEqual(planned.files.map(({ name }) => name), [preflight, checklist]);
    assert.equal(exportsFor(project({ ...chainDesign, prepReviewed: true }, sku))[vsfChainFilename], setup);
    assert.equal(exportsFor(project({ ...chainDesign, prepReviewed: true }, sku))[vsfChainLinkFilename], conductorLink);
    assert.equal(exportsFor(project({ ...chainDesign, observation: chainObserved }, sku))[split], mad);
    const final = exportsFor(project(chainVerified, sku));
    assert.deepEqual(Object.keys(final), [preflight, baseline, network, checklist]);
    assert.match(final[network], /interface 2\/1\/7\n vlan access 20/);
    assert.doesNotMatch(final[network], /vlan 3999|1\/1\/2\n|2\/1\/3\n/);
    assert.match(final[checklist], new RegExp(`Chain với hai cáp ${speed} trong VSF Link 1`));
    assert.match(final[checklist], /\| MAD \| 1\/1\/2 \| 2\/1\/3 \|/);
  }
});

test("CX 6100 reserves MAD ports and VLAN, rejects stale proof, and restores only the design", () => {
  const makeProject = (settings: VsfInput) => project(settings, "JL679A");
  for (const invalid of [
    { ...chainVerified, ports: "2:2-3 access 20" }, { ...chainVerified, lags: "10 active 1:2,2:9 access 20" },
    { ...chainVerified, vlans: "3999 USERS" }, { ...chainVerified, svis: "3999 192.0.2.30/24" },
    { ...chainVerified, madPort1: "1/1/13" }, { ...chainVerified, madPort2: "1/1/3" }, { ...chainVerified, madVlan: "1" },
  ]) assert.ok(!generate(makeProject(invalid)).previewBlocks.some(({ file }) => file === network));
  for (const changed of [
    { ...chainVerified, madPort2: "2/1/4", ports: "2:3 access 20", splitUp: undefined },
    { ...chainVerified, madVlan: "3998", vlans: "20 USERS\n30 VOICE\n3999 DATA", splitUp: undefined },
    { ...chainVerified, observation: { ...chainObserved, splitDetection: "vlan" } as const, splitUp: undefined },
  ]) {
    const result = generate(makeProject(changed));
    assert.equal(result.previewBlocks.some(({ file }) => file === network), false);
    assert.equal(result.files.some(({ name }) => name === network), false);
  }
  for (const changed of [
    { ...chainVerified, observation: { ...ring, splitDetection: "mgmt" } as const },
  ]) assert.equal(exportsFor(makeProject(changed))[network], undefined);
  const draft = serializeDraft(makeProject({ ...chainVerified, prepReviewed: true }));
  assert.doesNotMatch(draft, /prepReviewed|observation|splitUp|madPorts/);
  assert.deepEqual(readDraft(draft).deployment, chainDesign);
});

test("VSF drafts keep optional serials and design but reacquire observation and split status", () => {
  const draft = serializeDraft(project({ ...ready,
    observation: { ...ring, splitDetection: "mgmt", memberSerials: ["OBS000000001", "OBS000000002"] } }));
  assert.doesNotMatch(draft, /observation|splitUp|reviewed|conductor|OBS00000000/);
  const json = JSON.parse(draft);
  assert.equal(json.version, 2);
  Object.assign(json.project.deployment, { observation: ready.observation, splitUp: true, reviewed: true });
  const loaded = readDraft(JSON.stringify(json));
  assert.deepEqual(loaded.deployment, design);
  assert.deepEqual(Object.keys(exportsFor(loaded)), [preflight, checklist]);
  const changed = updateVsfNetwork(ready, { ports: "2:1-17 access 20" });
  assert.equal(changed.reviewed, undefined);
  assert.equal(changed.splitUp, true);
});

test("VSF requires an unfiltered operational mgmt Up status from the second command", () => {
  const output = "Split Detection Method             : mgmt\nSplit Detection Operational Status : Up";
  assert.equal(checkVsfSplitStatus(output), undefined);
  assert.equal(checkVsfSplitStatus(`LAB# show vsf split-detection status\r\n${output.replace("\n", "\r\n")}\r\nLAB#`), undefined);
  assert.equal(checkVsfSplitStatus(`LAB# show vsf split-detection status\n${output}\nLAB#`, "lab"), undefined);
  assert.match(checkVsfSplitStatus(`OTHER# show vsf split-detection status\n${output}\nOTHER#`, "lab") ?? "", /console khác/);
  for (const capture of [
    output.replace("Up", "Down (Mgmt interface admin state is down)"), output.replace("mgmt", "vlan"),
    `LAB# show vsf split-detection status | include Up\n${output}`, `${output}\n-- More --`,
    `${output}\n${output}`, `LAB# show vsf split-detection status\n${output}\nOTHER#`,
  ]) assert.equal(typeof checkVsfSplitStatus(capture), "string", capture);
});
