import assert from "node:assert/strict";
import { test } from "node:test";
import { catalyst1000SimDevice, catalyst1000SimProfile } from "../src/catalyst1000Catalog.ts";
import { readCatalyst1000Observation } from "../src/catalyst1000Observation.ts";
import { newDeployment, resetDeploymentReview } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { cisco } from "../src/platforms/cisco.ts";

const hostname = "lab-c1000";
const version = "15.2(7)E14";
const deviceFor = (model: string) => cisco.devices.find((item) => item.model === model && item.version === version)!;
const model = "C1000-24T-4X-L";
const device = deviceFor(model);

function capture(target = model) {
  const tenGig = target.endsWith("-4X-L");
  const prefix = tenGig ? "Te" : "Gi";
  const first = tenGig ? 1 : Number(target.split("-")[1].slice(0, 2)) + 1;
  return [
    "Switch# show switch detail", "Switch/Stack Mac Address : 0200.0000.0001", "Mac persistency wait time: 7 mins",
    "H/W Current", "Switch# Role Mac Address Priority Version State", "---------------------",
    "*1 Master 0200.0000.0001 1 0 Ready", "2 Member 0200.0000.0002 1 0 Ready",
    "Stack Port Status Neighbors", "Switch# Port 1 Port 2 Port 1 Port 2", "---------------------",
    "1 Ok Down 2 None", "2 Down Ok None 1",
    "Switch #show switch hstack-ports", "Horizontal stack port status :",
    `${prefix} Ports Stack Port Operational Status Next Reload Status Media Type`, "------ ---- ----- ------ ------",
    ...[1, 2].flatMap((member) => [0, 1, 2, 3].map((index) => {
      const state = index === 0 ? `${member} Stack Port Stack Port Fiber` : "NA N/W Port N/W Port Fiber";
      return `${prefix}${member}/0/${first + index} ${state}`;
    })),
    "Switch#show version", `Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version ${version}, RELEASE SOFTWARE (fc1)`,
    "Switch Ports Model SW Version SW Image", "------ ---- ----- ------ ------",
    `* 1 32 ${target} ${version} C1000-UNIVERSALK9-M`, `2 32 ${target} ${version} C1000-UNIVERSALK9-M`, "Switch#", "",
  ].join("\n");
}

function project(target = model) {
  const deployment = newDeployment("c1000-single-ip");
  assert.equal(deployment.kind, "c1000-single-ip");
  return { device: { vendor: "cisco", model: target, version, build: "", hostname }, profile: "standard",
    physical: [], aggregates: [], vlans: [], baseline: {}, deployment } satisfies ProjectInput;
}

const cli = (input: ProjectInput) => Object.fromEntries(generate(input).files.filter(({ name }) => name.endsWith(".cli"))
  .map(({ name, text }) => [name, text]));

test("C1000 uses supported same-SKU Gigabit layouts and takes the correct optical uplinks out of the data catalog", () => {
  for (const count of [24, 48]) {
    for (const variant of ["T", "P", "FP"]) {
      for (const generation of ["G", "X"]) {
        const item = deviceFor(`C1000-${count}${variant}-4${generation}-L`);
        const profile = catalyst1000SimProfile(item)!;
        const first = generation === "G" ? `Gi1/0/${count + 1}` : "Te1/0/1";
        const second = generation === "G" ? `Gi2/0/${count + 2}` : "Te2/0/2";
        assert.equal(profile.uplinks[0], first);
        assert.equal(profile.speed, generation === "G" ? "1G" : "10G");
        const half = catalyst1000SimDevice(item)!;
        assert.equal(half.ports.length, 2 * (count + 3));
        assert.ok(half.ports.some(({ name }) => name === second));
        assert.ok(!half.ports.some(({ name }) => name === first));
      }
    }
  }
  for (const other of [deviceFor("C1000FE-24T-4G-L"), deviceFor("C1000-8T-2G-L"), { ...device, version: "15.2(7)E13" }]) {
    assert.equal(catalyst1000SimProfile(other), undefined);
  }
});

test("C1000 setup files use the local switch number and distinct hstack IDs on a half-ring", () => {
  const input = project("C1000-48P-4G-L");
  assert.deepEqual(cli(input), {});
  const preview = generate(input).previewBlocks;
  input.deployment.prepReviewed = true;
  const half = cli(input);
  for (const name of Object.keys(half)) {
    assert.equal(preview.find(({ file }) => file === name)?.cli, half[name]);
  }
  assert.match(half["01-c1000-switch-a.cli"], /^configure terminal\nswitch 1 hstack-port 1 GigabitEthernet 1\/0\/49\nend\n$/);
  assert.match(half["02-c1000-switch-b.cli"], /^configure terminal\nswitch 1 hstack-port 2 GigabitEthernet 1\/0\/49\nend\n$/);
  assert.doesNotMatch(half["02-c1000-switch-b.cli"], /reload|startup-config|1\/0\/50/);
  const checklist = generate(input).files.find(({ name }) => name === "review-checklist.md")!.text;
  assert.match(checklist, /GLC-SX-MMD[\s\S]*Gi1\/0\/49 · hstack 1 \| Gi1\/0\/49 · hstack 2/);
});

test("C1000 parser validates member roles, reciprocal links, optical mappings and IOS for 1G and 10G", () => {
  for (const target of ["C1000-48P-4G-L", model]) {
    const active = capture(target);
    const candidate = deviceFor(target);
    const read = (value: string) => readCatalyst1000Observation(value, candidate, hostname);
    assert.deepEqual(read(active.replaceAll("\n", "\r\n")), { activeMember: 1, hostname, model: target, version });
    for (const invalid of [
      active.replace("Switch #show switch hstack-ports", "Other#show switch hstack-ports"),
      active.replace("2 Member", "3 Member"), active.replace("2 Member 0200.0000.0002 1 0 Ready", "2 Member 0200.0000.0002 1 0 Provisioned"),
      active.replace("1 Ok", "1 Down"), active.replace("1 Ok", "2 Ok"),
      active.replace("1 Ok Down 2 None", "1 Ok Ok 2 2").replace("2 Down Ok None 1", "2 Ok Ok 1 1"),
      active.replace("Stack Port Stack Port Fiber", "Stack Port N/W Port Fiber"),
      active.replace("Stack Port Stack Port Fiber", "Stack Port Stack Port Copper"),
      active.replace("N/W Port N/W Port Fiber", "N/W Port Stack Port Fiber"),
      active.replace(`2 32 ${target} ${version}`, `2 32 ${target} 15.2(7)E13`),
      active.replace("Switch#show version", "Switch#show version | include C1000"),
      active.replace("H/W Current", "--More--"),
    ]) assert.ok("error" in read(invalid), invalid);
  }
});

test("C1000 export accepts verified design and blocks cross-switch LACP, reserved ports and stale captures", () => {
  const input = project();
  const proof = readCatalyst1000Observation(capture(), device, hostname);
  assert.ok("activeMember" in proof);
  input.deployment.vlans = "20,USERS\n30,VOICE,192.0.2.1/24";
  input.deployment.ports = "1:1-12,access,20\nTe2/0/2,trunk,20+30,30";
  input.deployment.lacp = "1,active,2:21-22,trunk,20+30,30";
  const ready = { ...input.deployment, observation: proof, reviewed: true } as const;
  assert.deepEqual(cli({ ...input, deployment: { ...ready, reviewed: undefined } }), {});
  const files = cli({ ...input, deployment: ready });
  const preview = generate(input).previewBlocks;
  assert.equal(preview.find(({ file }) => file === "03-c1000-baseline.cli")?.cli, files["03-c1000-baseline.cli"]);
  assert.equal(preview.find(({ file }) => file === "04-c1000-interfaces.cli")?.cli, files["04-c1000-interfaces.cli"]);
  const badDns = { ...input, platform: { dns: "192.0.2." }, deployment: ready };
  const pending = generate(badDns);
  assert.ok(pending.issues.some(({ path }) => path === "platform.dns"));
  assert.equal(pending.previewBlocks.find(({ file }) => file === "04-c1000-interfaces.cli")?.cli, files["04-c1000-interfaces.cli"]);
  assert.deepEqual(cli(badDns), { "04-c1000-interfaces.cli": files["04-c1000-interfaces.cli"] });
  assert.ok(!pending.previewBlocks.some(({ file }) => file === "03-c1000-baseline.cli"));
  assert.match(files["03-c1000-baseline.cli"], /hostname lab-c1000/);
  assert.match(files["04-c1000-interfaces.cli"], /interface Te2\/0\/2[\s\S]*interface Gi2\/0\/21[\s\S]*channel-group 1 mode active/);
  for (const patch of [{ lacp: "1,active,1:23+2:23,access,20" }, { ports: "Te2/0/1,access,20" }, { ports: "2:23-25,access,20" }]) {
    const blocked = generate({ ...input, deployment: { ...ready, ...patch } });
    assert.ok(blocked.issues.some(({ severity, section }) => severity === "error" && section === "interfaces"));
    assert.ok(!blocked.files.some(({ name }) => name === "04-c1000-interfaces.cli"));
    assert.ok(!blocked.previewBlocks.some(({ file }) => file === "04-c1000-interfaces.cli"));
    const pendingConflict = generate({ ...badDns, deployment: { ...ready, ...patch } });
    assert.ok(!pendingConflict.previewBlocks.some(({ file }) => file === "04-c1000-interfaces.cli"));
  }
  assert.deepEqual(cli({ ...input, device: { ...input.device, hostname: "another" }, deployment: ready }), {});
  const draft = serializeDraft({ ...input, deployment: ready });
  assert.doesNotMatch(draft, /observation|reviewed|activeMember|prepReviewed/);
  assert.deepEqual(readDraft(draft).deployment, input.deployment);
  assert.deepEqual(cli(readDraft(draft)), {});
  assert.equal(resetDeploymentReview(ready)?.kind, "c1000-single-ip");
});
