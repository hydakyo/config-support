import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { newDeployment, type HuaweiStackInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { huaweiStackCables, huaweiStackNetworkDevice, supportsHuaweiStack } from "../src/huaweiStack.ts";
import { huaweiStackCommands, huaweiStackKey, type HuaweiStackObservation } from "../src/huaweiStackObservation.ts";
import type { ProjectInput } from "../src/model.ts";
import { huawei } from "../src/platforms/huawei.ts";

const device = huawei.devices[0];
const design = {
  ...newDeployment("huawei-stack") as HuaweiStackInput,
  vlans: "20,USERS\n30,MGMT,192.0.2.1/24",
  ports: "GE1/0/1-2+GE2/0/1-2,access,20",
  lacp: "4,10GE1/0/1+10GE2/0/1,trunk,20+30,30",
};
const observation: HuaweiStackObservation = {
  key: huaweiStackKey(device), host: "factory-vrp", master: 2, macs: ["00e0-fc00-0101", "00e0-fc00-0202"],
};
const input = (settings: HuaweiStackInput, selected = device): ProjectInput => ({
  device: { vendor: selected.vendor, model: selected.model, version: selected.version, build: selected.build, hostname: "lab-istack" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment: settings,
});
const render = (settings = design, selected = device) => generate(input(settings, selected));
const cliFiles = (result: ReturnType<typeof generate>) => result.files.filter(({ name }) => name.endsWith(".cli"));
const preview = (result: ReturnType<typeof generate>, file: string) => result.previewBlocks.find((block) => block.file === file);
const dadFile = "00-huawei-istack-dad.md";
const direct: HuaweiStackInput = { ...design, dad: { portA: "GE1/0/24", portB: "GE2/0/24" } };

test("Huawei iStack uses the exact supported model inventory for both members", () => {
  for (const selected of huawei.devices) {
    assert.equal(supportsHuaweiStack(selected), true);
    const { ports } = huaweiStackNetworkDevice(selected);
    const count = selected.model.includes("L24") ? 24 : 48;
    assert.equal(ports.length, 2 * (count + 4));
    for (const member of [1, 2]) {
      assert.ok(ports.some(({ name }) => name === `GE${member}/0/${count}`));
      assert.ok(ports.some(({ name }) => name === `10GE${member}/0/4`));
    }
    assert.ok(ports.every(({ name, label, frontPanelNumber }) => label === name && frontPanelNumber === undefined));
    assert.ok(ports.every(({ name }) => !name.startsWith("12GE")));
  }
  for (const patch of [{ build: "SPC500" }, { version: "V600R024C00" }, { model: "S5735-L24T4S-A-V2" }]) {
    assert.equal(supportsHuaweiStack({ ...device, ...patch }), false);
    const rejected = render(design, { ...device, ...patch });
    assert.equal(rejected.previewBlocks.length, 0);
    assert.equal(cliFiles(rejected).length, 0);
    assert.ok(rejected.issues.some(({ path }) => path === "device.build"));
  }
  const differentVendor = devices.find(({ vendor }) => vendor !== device.vendor);
  assert.ok(differentVendor);
  assert.ok(render(design, differentVendor).issues.some(({ path }) => path === "deployment.kind"));
});

test("Huawei iStack previews shared baseline, ranges, VLANIF and cross-member Eth-Trunk before evidence", () => {
  const result = render();
  assert.equal(cliFiles(result).length, 0);
  assert.ok(result.issues.some(({ path, pending }) => path === "deployment.observation" && pending));
  assert.match(preview(result, "01-baseline.cli")?.cli ?? "", /sysname lab-istack\nuser-interface console 0/);
  assert.equal(result.baselineItems.find(({ id }) => id === "huawei-console")?.status, "emit");
  const network = preview(result, "02-interfaces.cli")?.cli;
  assert.ok(network);
  assert.match(network, /interface GE1\/0\/2\n port link-type access/);
  assert.match(network, /interface GE2\/0\/2\n port link-type access/);
  assert.match(network, /interface Eth-Trunk 4\n mode lacp-static/);
  assert.match(network, /interface 10GE1\/0\/1\n eth-trunk 4\n shutdown/);
  assert.match(network, /interface 10GE2\/0\/1\n eth-trunk 4\n shutdown/);
  assert.match(network, /interface Vlanif 30\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  assert.doesNotMatch(network, /\b(?:Stack-Port|undo shutdown|reboot|save)\b/);
  assert.deepEqual([...result.switching?.usedPorts ?? []], ["GE1/0/1", "GE1/0/2", "GE2/0/1", "GE2/0/2", "10GE1/0/1", "10GE2/0/1"]);
});

test("Huawei iStack downloads only after matching readback and manual review", () => {
  assert.equal(cliFiles(render({ ...design, reviewed: true })).length, 0);
  const unconfirmed = render({ ...design, observation });
  assert.equal(cliFiles(unconfirmed).length, 0);
  assert.ok(unconfirmed.issues.some(({ path, pending }) => path === "deployment.reviewed" && pending));
  const stale = render({ ...design, reviewed: true, observation: { ...observation, key: "unrelated" } });
  assert.equal(cliFiles(stale).length, 0);
  const approved = render({ ...design, observation, reviewed: true });
  const files = cliFiles(approved);
  assert.equal(files.length, 2);
  for (const { name, text, detail } of files) {
    assert.equal(text, preview(unconfirmed, name)?.cli);
    assert.match(detail ?? "", /Master member 2/);
  }
  const checks = approved.files.find(({ name }) => name === "review-checklist.md")?.text ?? "";
  for (const { id, a, b } of huaweiStackCables) {
    assert.ok(checks.includes(`| ${id} | 10G[STACK] ${a} | 10G[STACK] ${b} |`));
  }
  assert.doesNotMatch(checks, /00e0-fc00|factory-vrp/i);
  const commands = approved.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "";
  for (const command of huaweiStackCommands) assert.ok(commands.split("\n").includes(command));
});

test("Huawei iStack drafts retain the shared design and recheck the ring when opened", () => {
  const draft = serializeDraft(input({ ...design, observation, reviewed: true }));
  assert.doesNotMatch(draft, /00e0-fc00|factory-vrp|observation|reviewed/i);
  const restored = readDraft(draft);
  assert.deepEqual(restored.deployment, design);
  const result = generate(restored);
  assert.equal(cliFiles(result).length, 0);
  assert.ok(preview(result, "02-interfaces.cli"));
});

test("Huawei iStack rejects ports outside the two members and mixed-media Eth-Trunks", () => {
  for (const ports of ["1-4,access,20", "GE3/0/1,access,20", "GE2/0/25,access,20", "12GE2/0/1,access,20"]) {
    const result = render({ ...design, ports, observation, reviewed: true });
    assert.equal(preview(result, "02-interfaces.cli"), undefined, ports);
    assert.ok(result.issues.some(({ path }) => path === "platform.ports"), ports);
    assert.equal(cliFiles(result).length, 1, ports);
  }
  const mixed = render({ ...design, lacp: "4,GE1/0/3+10GE2/0/1,access,20" });
  assert.equal(preview(mixed, "02-interfaces.cli"), undefined);
  assert.ok(mixed.issues.some(({ path }) => path === "platform.lacp"));
});

test("Huawei iStack DAD previews interactive steps and verifies readback before data export", () => {
  const planned = render(direct);
  const steps = preview(planned, dadFile)?.steps;
  assert.deepEqual(steps?.map(({ cli }) => cli), [
    "system-view\ninterface GE1/0/24\n dual-active detect mode direct\n",
    "quit\ninterface GE2/0/24\n dual-active detect mode direct\n",
    "return\n",
  ]);
  assert.equal(planned.files.some(({ name }) => name === dadFile), false);
  assert.ok(preview(planned, "02-interfaces.cli"));
  assert.ok(planned.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text.includes("display dual-active\n"));

  const ringReady: HuaweiStackInput = { ...direct, observation, reviewed: true };
  const waiting = render(ringReady);
  const guide = waiting.files.find(({ name }) => name === dadFile)?.text ?? "";
  assert.match(guide, /DAD-01 \| GE1\/0\/24 \| GE2\/0\/24[\s\S]*Bước 1[\s\S]*trả lời Y[\s\S]*Bước 2[\s\S]*Bước 3/);
  assert.doesNotMatch(guide, /^\s*y$/im);
  assert.deepEqual(cliFiles(waiting).map(({ name }) => name), ["01-baseline.cli"]);
  const dadObservation = { ring: observation, ports: ["GE1/0/24", "GE2/0/24"] as const, domain: 10 };
  const awaitingCable = render({ ...ringReady, dadObservation });
  assert.ok(awaitingCable.issues.some(({ path, pending }) => path === "deployment.dadReviewed" && pending));
  assert.deepEqual(cliFiles(awaitingCable).map(({ name }) => name), ["01-baseline.cli"]);
  assert.deepEqual(cliFiles(render({ ...ringReady, dadReviewed: true })).map(({ name }) => name), ["01-baseline.cli"]);
  const approved = render({ ...ringReady, dadObservation, dadReviewed: true });
  assert.deepEqual(cliFiles(approved).map(({ name }) => name), ["01-baseline.cli", "02-interfaces.cli"]);
  const checks = approved.files.find(({ name }) => name === "review-checklist.md")?.text ?? "";
  assert.match(checks, /`save stack configuration`[\s\S]*Đã đọc trạng thái DAD/);
  for (const stale of [
    { ...dadObservation, ring: { ...observation, master: 1 as const } },
    { ...dadObservation, ports: ["GE1/0/24", "GE2/0/23"] as const },
  ]) assert.equal(cliFiles(render({ ...ringReady, dadObservation: stale, dadReviewed: true })).length, 1);

  const draft = serializeDraft(input({ ...ringReady, dadObservation, dadReviewed: true }));
  assert.doesNotMatch(draft, /dadObservation|00e0-fc00|factory-vrp|reviewed/i);
  assert.deepEqual(readDraft(draft).deployment, direct);
});

test("Huawei iStack reserves DAD service ports for the correct members, including for raw ranges and LACP", () => {
  const result = render({ ...direct, ports: "GE2/0/20-24,access,20" });
  assert.ok(result.issues.some(({ path, message }) => path === "platform.ports" && message.includes("GE2/0/24")));
  assert.equal(preview(result, "02-interfaces.cli"), undefined);
  assert.ok(preview(result, dadFile));

  const optical = render({ ...design, dad: { portA: "10GE1/0/1", portB: "10GE2/0/4" } });
  assert.ok(optical.issues.some(({ path, message }) => path === "platform.lacp" && message.includes("10GE1/0/1")));
  assert.equal(preview(optical, "02-interfaces.cli"), undefined);
  assert.ok(preview(optical, dadFile));

  for (const invalid of ["10GE2/0/5", "GE1/0/24", "GE2/0/25", "10GE2/0/1", "GE2/0/24\nreturn", ""]) {
    const checked = render({ ...direct, dad: { portA: "GE1/0/24", portB: invalid }, observation, reviewed: true });
    assert.ok(checked.issues.some(({ path }) => path === "deployment.dad.portB"), invalid);
    assert.equal(preview(checked, dadFile), undefined, invalid);
    assert.equal(checked.files.some(({ name }) => name === dadFile), false, invalid);
    assert.deepEqual(cliFiles(checked).map(({ name }) => name), ["01-baseline.cli"], invalid);
  }
});
