import assert from "node:assert/strict";
import test from "node:test";
import { devices } from "../src/catalog.ts";
import { catalyst1300StackDevice, supportsCatalyst1300Stack } from "../src/catalyst1300Catalog.ts";
import { catalyst1300SetupFiles, updateCatalyst1300Network } from "../src/catalyst1300Stack.ts";
import type { Catalyst1300StackInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const device = devices.find(({ model }) => model === "C1300-24P-4X")!;
const deployment: Catalyst1300StackInput = {
  kind: "c1300-stack", vlans: "20,USERS\n30,NATIVE", ports: "2:1-24,access,20",
  lacp: "1,te1/0/1+te2/0/1,trunk,20+30,30",
};
const verified: Catalyst1300StackInput = { ...deployment, reviewed: true,
  observation: { model: device.model, version: device.version, hostname: "switch00a001", activeMember: 2, standbyMember: 1 } };
const input: ProjectInput = { device: { ...device, hostname: "lab-c1300" }, profile: "standard", baseline: {},
  physical: [], aggregates: [], vlans: [], platform: { dns: "192.0.2.10", ports: "gi1/0/1,access,99" } };
const render = (settings: Catalyst1300StackInput) => generate({ ...input, deployment: settings });

test("Catalyst 1300 and 1300X offer stack on verified 4X SKUs and reserve physical uplinks 3 and 4", () => {
  assert.deepEqual(devices.filter(supportsCatalyst1300Stack).map(({ model }) => model).sort(),
    [...["16P", "24FP", "24P", "24T", "48FP", "48P", "48T"].map((name) => `C1300-${name}-4X`),
      ...["24P", "24T", "48P", "48T"].map((name) => `C1300X-${name}-4X`)]);
  const ports = catalyst1300StackDevice(device)!.ports;
  assert.equal(ports.length, 56);
  assert.deepEqual(ports.filter(({ vlan, lacp }) => !vlan && !lacp).map(({ name }) => name),
    ["te1/0/3", "te1/0/4", "te2/0/3", "te2/0/4"]);
  assert.equal(catalyst1300StackDevice({ ...device, version: "4.1.9.85" }), undefined);
});

test("Catalyst 1300X uses a 25G stack plan and keeps reserved links out of its network CLI", () => {
  const target = devices.find(({ model }) => model === "C1300X-48P-4X")!;
  const project = { ...input, device: { ...target, hostname: "lab-c1300x" } };
  const prep = generate({ ...project, deployment: { ...deployment, prepReviewed: true } });
  assert.match(prep.files.find(({ name }) => name === "review-checklist.md")!.text, /SFP28 25G[\s\S]*Stack Connection Speed After Reset/);
  assert.match(prep.files.find(({ name }) => name === catalyst1300SetupFiles[0])!.text, /stack configuration links te3-4 unit-id 1/);
  const observation = { ...verified.observation!, model: target.model, version: target.version };
  const settings = { ...verified, observation, ports: "2:1-48,access,20" };
  const ready = generate({ ...project, deployment: settings });
  assert.deepEqual(ready.issues, []);
  assert.match(ready.blocks[1].cli, /interface range gi2\/0\/1-48/);
  assert.doesNotMatch(ready.blocks[1].cli, /interface te[12]\/0\/[34]/);
  const reserved = generate({ ...project, deployment: { ...settings, ports: "te2/0/4,access,20" } });
  assert.ok(reserved.issues.some(({ path }) => path === "platform.ports"));
  assert.ok(!reserved.files.some(({ name }) => name === "02-stack-interfaces.cli"));
  assert.ok(!reserved.previewBlocks.some(({ file }) => file === "02-stack-interfaces.cli"));
});

test("Catalyst 1300 exports isolated setup or one checked Active bundle according to state", () => {
  const blank = render(deployment);
  assert.equal(blank.blocks.length, 0);
  assert.ok(!blank.files.some(({ name }) => name.endsWith(".cli")));
  const prep = render({ ...deployment, prepReviewed: true });
  assert.equal(prep.blocks.length, 0);
  assert.deepEqual(prep.files.filter(({ name }) => name.endsWith(".cli")).map(({ name, text }) => [name, text]),
    catalyst1300SetupFiles.map((name, i) => [name, `configure terminal\nstack configuration links te3-4 unit-id ${i + 1}\nend\n`]));
  assert.ok(!render({ ...verified, reviewed: undefined }).files.some(({ name }) => name.endsWith(".cli")));
  const ready = render({ ...verified, prepReviewed: true });
  assert.deepEqual(Object.fromEntries(blank.previewBlocks.map(({ file, cli }) => [file, cli])),
    Object.fromEntries([...prep.files, ...ready.files].filter(({ name }) => name.endsWith(".cli")).map(({ name, text }) => [name, text])));
  assert.deepEqual(ready.issues, []);
  assert.deepEqual(ready.blocks.map(({ file }) => file), ["01-stack-baseline.cli", "02-stack-interfaces.cli"]);
  const badDns = { ...input, platform: { dns: "192.0.2." } };
  const pending = generate({ ...badDns, deployment: verified });
  assert.equal(pending.previewBlocks.find(({ file }) => file === "02-stack-interfaces.cli")?.cli, ready.blocks[1].cli);
  assert.deepEqual(pending.files.filter(({ name }) => name.endsWith(".cli")).map(({ name, text }) => [name, text]),
    [["02-stack-interfaces.cli", ready.blocks[1].cli]]);
  assert.ok(!pending.previewBlocks.some(({ file }) => file === "01-stack-baseline.cli"));
  const conflict = generate({ ...badDns, deployment: { ...verified, ports: "te2/0/4,access,20" } });
  assert.ok(!conflict.previewBlocks.some(({ file }) => file === "02-stack-interfaces.cli"));
  assert.match(ready.blocks[0].cli, /hostname lab-c1300[\s\S]*ip name-server 192\.0\.2\.10/);
  assert.match(ready.blocks[1].cli, /interface range gi2\/0\/1-24[\s\S]*interface te1\/0\/1\n channel-group 1 mode auto[\s\S]*interface te2\/0\/1\n channel-group 1 mode auto[\s\S]*interface port-channel 1\n shutdown/);
  assert.doesNotMatch(ready.blocks[1].cli, /access vlan 99|stack configuration|reload/);
  assert.ok(!ready.files.some(({ name }) => name.includes("c1300-unit")));
  assert.equal(render({ ...verified, observation: { ...verified.observation!, version: "4.1.9.85" } }).blocks.length, 0);
});

test("Catalyst 1300 blocks stack links, absent ports and canonical overlaps before emitting the network", () => {
  for (const patch of [
    { ports: "te1/0/2-4,access,20" }, { ports: "2:23-25,access,20" },
    { lacp: "1,te1/0/3+te2/0/3,access,20" }, { lacp: "1,1:23+gi1/0/23,access,20" },
    { lacp: "1,1:23+2:23,access,20" }, { lacp: "1,1:23+2:24-24,access,20" },
    { lacp: "1,te1/0/2-3,access,20" },
  ]) {
    const result = render({ ...verified, ...patch });
    assert.ok(result.issues.some(({ section, severity }) => section === "interfaces" && severity === "error"), JSON.stringify(patch));
    assert.ok(result.blocks.every(({ file }) => file !== "02-stack-interfaces.cli"));
  }
  assert.match(render({ ...verified, ports: "", lacp: "1,1:23+2:23,access,20" }).blocks[1].cli,
    /interface gi1\/0\/23[\s\S]*interface gi2\/0\/23[\s\S]*channel-group 1 mode auto/);
  const ranges = render({ ...verified, ports: "", lacp: "1,1:23-24+GigabitEthernet 2/0/23-24,access,20" });
  assert.deepEqual(ranges.issues, []);
  assert.deepEqual([...ranges.switching!.usedPorts], ["gi1/0/23", "gi1/0/24", "gi2/0/23", "gi2/0/24"]);
});

test("Catalyst 1300 preview state and identity evidence are rechecked after reopening a draft", () => {
  const draft = serializeDraft({ ...input, deployment: { ...verified, routingIntent: "enabled", prepReviewed: true } });
  assert.doesNotMatch(draft, /observation|reviewed|prepReviewed|routingIntent|switch00a001/);
  const reopened = readDraft(draft);
  assert.deepEqual(reopened.deployment, deployment);
  assert.equal(generate(reopened).blocks.length, 0);
  const modified = updateCatalyst1300Network({ ...verified, routingIntent: "enabled" }, { vlans: "40,LAB" });
  assert.equal(modified.reviewed, undefined);
  assert.equal(modified.routingIntent, undefined);
  assert.deepEqual(modified.observation, verified.observation);
});

test("Catalyst 1300 stack requires an explicit routing decision even for one new SVI", () => {
  const svi = { ...verified, vlans: "20,USERS,192.0.2.1/24\n30,NATIVE" };
  const pending = render(svi);
  assert.ok(pending.issues.some(({ path }) => path === "platform.routingIntent"));
  assert.ok(pending.blocks.every(({ file }) => file !== "02-stack-interfaces.cli"));
  const accepted = render({ ...svi, routingIntent: "enabled" });
  assert.deepEqual(accepted.issues, []);
  assert.match(accepted.blocks[1].cli, /interface vlan 20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  assert.equal(pending.previewBlocks.find(({ file }) => file === "02-stack-interfaces.cli")?.cli, accepted.blocks[1].cli);
});
