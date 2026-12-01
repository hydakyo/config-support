import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { updateStackwiseNetwork } from "../src/ciscoStackwise.ts";
import type { StackwiseInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const stack: StackwiseInput = {
  kind: "cisco-stackwise",
  vlans: "20,USERS,192.0.2.1/24\n30,IOT",
  ports: "2:1-20,access,20\n1:21,trunk,20+30,30",
  lacp: "10,active,1:23+2:23,trunk,20+30,30",
  observation: { activeMember: 2, standbyMember: 1,
    verification: { model: "C9300-24T", version: "17.18.4", ringGbps: 480, hostname: "lab-stack" } },
  reviewed: true,
};

function project(deployment = stack, model = "C9300-24T", version = "17.18.4"): ProjectInput {
  const device = { vendor: "cisco", model, version, build: "", hostname: "lab-stack" };
  assert.ok(findDevice(device), `${model} ${version}`);
  return { device, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

function exported(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("StackWise export releases the shared CLI only after both observation and review", () => {
  for (const [deployment, expected] of [
    [{ ...stack, observation: undefined }, "deployment.observation"],
    [{ ...stack, reviewed: undefined }, "deployment.reviewed"],
  ] as const) {
    const result = generate(project(deployment));
    assert.ok(result.issues.some(({ path, severity }) => path === expected && severity === "error"));
    assert.deepEqual(result.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
    assert.equal(result.blocks.length, 0);
    const preview = Object.fromEntries(result.previewBlocks.map(({ file, cli }) => [file, cli]));
    const ready = exported(project());
    assert.deepEqual(preview, {
      "01-stack-baseline.cli": ready["01-stack-baseline.cli"],
      "02-stack-interfaces.cli": ready["02-stack-interfaces.cli"],
    });
  }
  const input: ProjectInput = {
    ...project(),
    platform: { ntp: "192.0.2.123", vlans: "999,STANDALONE", ports: "Gi1/0/22,access,999" },
  };
  const result = generate(input);
  const files = exported(input);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(Object.keys(files), ["00-preflight-readonly.txt", "01-stack-baseline.cli", "02-stack-interfaces.cli", "review-checklist.md"]);
  assert.deepEqual(result.blocks.map(({ file }) => file), ["01-stack-baseline.cli", "02-stack-interfaces.cli"]);
  assert.match(files["00-preflight-readonly.txt"], /show switch detail[\s\S]*show redundancy states\n/);
  assert.match(files["01-stack-baseline.cli"], /hostname lab-stack[\s\S]*ntp server 192\.0\.2\.123/);
  const network = files["02-stack-interfaces.cli"];
  assert.equal([...network.matchAll(/^interface Gi2\/0\/\d+\n switchport\n switchport mode access$/gm)].length, 20);
  assert.match(network, /interface Gi1\/0\/21\n switchport\n switchport mode trunk/);
  assert.match(network, /interface Gi1\/0\/23[\s\S]*interface Gi2\/0\/23[\s\S]*interface Port-channel10/);
  assert.doesNotMatch(network, /STANDALONE|vlan 999|Gi1\/0\/22/);
  assert.match(files["review-checklist.md"], /member 2 Active, member 1 Standby/);
  assert.match(files["review-checklist.md"], /\| A \| StackWise 1 \| StackWise 2 \|[\s\S]*Nạp `01-stack-baseline\.cli` một lần qua console của Active/);
});

test("StackWise draft keeps both designs and requires fresh runtime evidence", () => {
  const input = { ...project(), platform: { ports: "Gi1/0/22,access,20" } };
  const draft = serializeDraft(input);
  assert.doesNotMatch(draft, /observation|activeMember|standbyMember|reviewed/);
  const loaded = readDraft(draft);
  assert.equal(JSON.parse(draft).version, 2);
  assert.deepEqual(loaded.deployment, { kind: stack.kind, vlans: stack.vlans, ports: stack.ports, lacp: stack.lacp });
  assert.deepEqual(loaded.platform, input.platform);
  assert.ok(generate(loaded).issues.some(({ path }) => path === "deployment.observation"));
  assert.deepEqual(Object.keys(exported(loaded)), ["00-preflight-readonly.txt", "review-checklist.md"]);

  const edited = updateStackwiseNetwork(stack, { ports: "2:1-22,access,20" });
  assert.equal(edited.observation, stack.observation);
  assert.equal(edited.reviewed, undefined);
  assert.ok(generate(project(edited)).issues.some(({ path }) => path === "deployment.reviewed"));
});

test("StackWise cannot use an unsupported target or release wrong-model port CLI", () => {
  const unsupported = project(stack, "C9200CX-8P-2X2G", "17.18.5");
  const result = generate(unsupported);
  assert.ok(result.issues.some(({ path, severity }) => path === "deployment.kind" && severity === "error"));
  assert.ok(result.files.every(({ name }) => !name.endsWith(".cli")));
  assert.deepEqual(result.previewBlocks, []);
  const range = { ...stack, ports: "2:25-48,access,20" };
  const short = generate(project(range));
  assert.ok(short.issues.some(({ path, severity, line }) => path === "platform.ports" && severity === "error" && line === 1));
  assert.ok(short.files.every(({ name }) => name !== "02-stack-interfaces.cli"));
  assert.ok(!short.previewBlocks.some(({ file }) => file === "02-stack-interfaces.cli"));
  const full = { ...range, observation: { ...stack.observation!, verification: { model: "C9300-48T", version: "17.18.5", ringGbps: 480, hostname: "switch" } } };
  assert.match(exported(project(full, "C9300-48T", "17.18.5"))["02-stack-interfaces.cli"], /interface Gi2\/0\/48/);
});

test("StackWise requires current hardware and speed evidence, using a distinct cable and port map per family", () => {
  for (const [model, version, ringGbps, kit, cable, physical] of [
    ["C9200L-24P-4X", "17.18.5", 80, "C9200L-STACK-KIT", "STACK-T4", "Te2/1/1"],
    ["C9200-24T", "17.15.6", 160, "C9200-STACK-KIT", "STACK-T4", "Gi2/0/21"],
    ["C9300L-48PF-4G", "17.18.4", 320, "C9300L-STACK-A với STACK-T3A", "STACK-T3", "Gi2/1/1"],
  ] as const) {
    const base = { ...stack, ports: `${physical},access,20` };
    const observation = { ...stack.observation!, verification: { model, version, ringGbps, hostname: "switch" } };
    const result = exported(project({ ...base, observation }, model, version));
    assert.match(result["02-stack-interfaces.cli"], new RegExp(`interface ${physical}\n`));
    assert.ok(result["review-checklist.md"].includes(kit));
    assert.ok(result["review-checklist.md"].includes(cable));
    assert.ok(result["review-checklist.md"].includes(`StackWise-${ringGbps}`));
    for (const stale of [
      stack.observation,
      { ...observation, verification: { ...observation.verification, ringGbps: 40 } },
      { ...observation, verification: { ...observation.verification, hostname: "wrong-stack" } },
    ]) assert.equal(exported(project({ ...base, observation: stale }, model, version))["01-stack-baseline.cli"], undefined);
  }
});
