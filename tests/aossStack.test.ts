import assert from "node:assert/strict";
import { test } from "node:test";
import { aossStackNetworkDevice, aossStackTarget, supportsAossStack } from "../src/aossStack.ts";
import { aossStackKey } from "../src/aossStackObservation.ts";
import type { AossStackInput } from "../src/deployment.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const enable = "01-aoss-stack-enable.cli";
const provision = "02-aoss-stack-provision.cli";
const baseline = "03-aoss-stack-baseline.cli";
const network = "04-aoss-stack-interfaces.cli";
const design: AossStackInput = {
  kind: "aoss-stack", member1Mac: "02:00:00:00:00:01", member2Mac: "020000-000002",
  vlans: "20 USERS 192.0.2.2/24\n30 VOICE", ports: "1/1-1/3+2/1-2/3 access 20",
  lags: "10 1/4,2/4 trunk 20 30",
};
const models = [
  ["JL319A", "WC.16.11.0024", 24], ["JL320A", "WC.16.11.0027", 24],
  ["JL321A", "WC.16.11.0024", 48], ["JL322A", "WC.16.11.0027", 48],
] as const;

function project(deployment = design, model = "JL322A", version = "WC.16.11.0027"): ProjectInput {
  return {
    device: { vendor: "aruba", model, version, build: "", hostname: "lab-2930m" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment,
  };
}

function exportsFor(result: ReturnType<typeof generate>) {
  return result.files.filter(({ name }) => name.endsWith(".cli")).map(({ name }) => name);
}

function cli(result: ReturnType<typeof generate>, file: string) {
  return result.previewBlocks.find((block) => block.file === file)?.cli ?? "";
}

test("2930M renders setup and data previews with the exact inventory on each supported SKU", () => {
  for (const [model, version, portCount] of models) {
    const result = generate(project(design, model, version));
    assert.ok(result.device && supportsAossStack(result.device));
    const { ports } = aossStackNetworkDevice(result.device);
    assert.equal(ports.length, 2 * portCount);
    assert.equal(ports.at(-1)?.name, `2/${portCount}`);
    assert.equal(ports.find(({ name }) => name === `2/${portCount - 3}`)?.role, "Uplink");
    assert.deepEqual(exportsFor(result), []);
    assert.equal(cli(result, enable), "configure terminal\nstacking enable\n");
    assert.equal(cli(result, provision), [
      "configure terminal", "stacking set-stack", "stacking member 1 priority 200",
      `stacking member 2 type ${model} mac-address 020000-000002`, "stacking member 2 priority 150", "end", "",
    ].join("\n"));
    assert.match(cli(result, baseline), /hostname "lab-2930m"/);
    assert.match(cli(result, network), /trunk 1\/4,2\/4 Trk10 lacp/);
    assert.match(cli(result, network), /vlan 20 untagged 1\/1-1\/3\nvlan 20 untagged 2\/1-2\/3/);
    const checklist = result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "";
    assert.match(checklist, /STACK-01 \| JL325A · cổng stack 1 \| JL325A · cổng stack 2/);
    assert.match(checklist, /STACK-02 \| JL325A · cổng stack 2 \| JL325A · cổng stack 1/);
    assert.match(checklist, /J9734A.*J9735A.*J9736A/);
  }
  for (const input of [project(design, "JL255A"), project(design, "JL319A", "WC.16.11.0027")]) {
    assert.equal(supportsAossStack(generate(input).device), false);
    assert.deepEqual(exportsFor(generate(input)), []);
  }
});

test("2930M downloads follow preparation and keyed joined proof while previews use the current design", () => {
  const initial = generate(project());
  const device = initial.device;
  assert.ok(device);
  const target = aossStackTarget(device, design);
  assert.ok(target);
  const prepared = generate(project({ ...design, prepReviewed: true }));
  assert.deepEqual(exportsFor(prepared), [enable, provision]);
  for (const name of [enable, provision]) assert.equal(prepared.files.find((file) => file.name === name)?.text, cli(initial, name));

  const observation = { key: aossStackKey(target), commander: 2, serials: ["LABA-001", "LABB-002"] } as const;
  const state: AossStackInput = {
    ...design, prepReviewed: true, observation: { ...observation, serials: [...observation.serials] },
  };
  const joined = generate(project(state));
  assert.deepEqual(exportsFor(joined), []);
  assert.equal(cli(joined, enable), "");
  assert.equal(cli(joined, provision), "");
  const reviewed = generate(project({ ...state, reviewed: true }));
  assert.deepEqual(exportsFor(reviewed), [baseline, network]);
  assert.match(reviewed.files.find(({ name }) => name === network)?.detail ?? "", /Commander member 2/);

  const stale = generate(project({ ...state, priority1: "210", reviewed: true }));
  assert.deepEqual(exportsFor(stale), []);
  assert.ok(stale.issues.some(({ path }) => path === "deployment.observation"));
  assert.ok(cli(stale, network));
});

test("2930M validates MACs, priorities, range boundaries and port reservations independently", () => {
  for (const [override, field] of [
    [{ member1Mac: "01:00:00:00:00:01" }, "member1Mac"],
    [{ member2Mac: "02-00-00-00-00-01" }, "member2Mac"],
    [{ priority1: "256" }, "priority1"],
    [{ priority2: "200" }, "priority2"],
  ] as const) {
    const result = generate(project({ ...design, prepReviewed: true, ...override }));
    assert.equal(cli(result, provision), "");
    assert.deepEqual(exportsFor(result), []);
    assert.ok(cli(result, network));
    assert.ok(result.issues.some(({ path }) => path === `deployment.${field}`), field);
  }
  for (const ports of ["1/3-2/3 access 20", "2/49 access 20", "1/A1 access 20", "1/4 access 20"]) {
    const result = generate(project({ ...design, ports }));
    assert.equal(cli(result, network), "", ports);
    assert.ok(cli(result, baseline));
  }
});
