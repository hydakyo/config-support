import assert from "node:assert/strict";
import { test } from "node:test";
import { updateVsxNetwork, vsxKeepalivePair } from "../src/arubaVsx.ts";
import type { VsxInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { preparePairedSwitchBatch } from "../src/pairedSwitchBatch.ts";

const planned: VsxInput = {
  kind: "aruba-vsx", peerHostname: "lab-vsx-b",
  systemMac: "02:00:00:00:01:00", keepalivePrimary: "192.0.2.1/31",
  vlans: "20 USERS\n30 VOICE", primaryPorts: "7-10 access 20", secondaryPorts: "11-12 access 30",
  lags: "10 active 1-2 3-4 trunk 20 tagged 20,30",
  activeGateways: "20 198.51.100.2/24 198.51.100.3/24 198.51.100.1 02:00:00:20:00:01",
};
const joined = { primaryLags: 0, secondaryLags: 0 };
const ready: VsxInput = { ...planned, observation: joined, reviewed: true };
const preflight = "00-preflight-readonly.txt";
const primarySetup = "01-vsx-primary-setup.cli";
const secondarySetup = "02-vsx-secondary-setup.cli";
const primaryBase = "03-vsx-primary-baseline.cli";
const secondaryBase = "04-vsx-secondary-baseline.cli";
const primaryNet = "05-vsx-primary-network.cli";
const secondaryNet = "06-vsx-secondary-network.cli";
const guide = "review-checklist.md";

function project(deployment = planned, model = "JL624A", version = "10.16.1060"): ProjectInput {
  return { device: { vendor: "aruba", model, version, build: "", hostname: "lab-vsx-a" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

function filesOf(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("VSX foundation uses two files, mirrored ISL and opposite keepalive addressing", () => {
  assert.deepEqual(vsxKeepalivePair("192.0.2.1/31"), { primary: "192.0.2.1", secondary: "192.0.2.0" });
  assert.deepEqual(vsxKeepalivePair("192.0.2.24/31"), { primary: "192.0.2.24", secondary: "192.0.2.25" });
  assert.equal(vsxKeepalivePair("192.0.2.1/30"), undefined);
  const pending = generate(project());
  assert.ok(pending.issues.some(({ path }) => path === "deployment.prepReviewed"));
  assert.deepEqual(pending.files.map(({ name }) => name), [preflight, guide]);
  for (const model of ["JL624A", "JL625A"]) {
    const files = filesOf(project({ ...planned, prepReviewed: true }, model));
    assert.deepEqual(Object.keys(files), [preflight, primarySetup, secondarySetup, guide]);
    assert.match(files[primarySetup], /^configure terminal\nhostname lab-vsx-a\n/);
    assert.match(files[secondarySetup], /^configure terminal\nhostname lab-vsx-b\n/);
    for (const [name, role, local, remote] of [
      [primarySetup, "primary", "192.0.2.1", "192.0.2.0"], [secondarySetup, "secondary", "192.0.2.0", "192.0.2.1"],
    ]) {
      const text = files[name];
      assert.match(text, /vrf VSXKA\n exit\ninterface 1\/1\/41\n routing\n vrf attach VSXKA/);
      assert.ok(text.includes(` ip address ${local}/31\n`));
      assert.match(text, /interface lag 256\n no routing\n vlan trunk native 1 tag\n vlan trunk allowed all\n lacp mode active/);
      assert.match(text, /interface 1\/1\/49\n lag 256[\s\S]*interface 1\/1\/50\n lag 256/);
      assert.ok(text.includes(` system-mac 02:00:00:00:01:00\n role ${role}\n inter-switch-link lag 256\n keepalive peer ${remote} source ${local} vrf VSXKA`));
      assert.doesNotMatch(text, /multi-chassis|active-gateway|^profile |^boot |^copy |^ mtu |password plaintext/m);
    }
    assert.match(files[guide], /profile xuất xưởng Leaf[\s\S]*khởi động lại/);
    assert.match(files[preflight], /^show profile current$/m);
  }
});

test("VSX emits validated baseline and network per peer only after fresh match and review", () => {
  for (const state of [
    { ...ready, reviewed: undefined, prepReviewed: true },
    { ...ready, observation: { primaryLags: 1, secondaryLags: 1 }, prepReviewed: true },
  ] as const) {
    assert.deepEqual(Object.keys(filesOf(project(state))), [preflight, guide]);
  }
  const input = { ...project(ready), platform: { dns: "203.0.113.53", vlans: "99 STANDALONE", ports: "1/1/35 access 99" } };
  const files = filesOf(input);
  assert.deepEqual(generate(input).issues, []);
  assert.deepEqual(Object.keys(files), [preflight, primaryBase, secondaryBase, primaryNet, secondaryNet, guide]);
  assert.match(files[primaryBase], /hostname lab-vsx-a[\s\S]*ip dns server-address 203\.0\.113\.53 vrf mgmt/);
  assert.match(files[secondaryBase], /hostname lab-vsx-b[\s\S]*ip dns server-address 203\.0\.113\.53 vrf mgmt/);
  assert.doesNotMatch(files[primaryBase] + files[secondaryBase], /inter-switch-link|keepalive peer|interface lag 256/);
  assert.match(files[primaryNet], /interface lag 10 multi-chassis[\s\S]*interface 1\/1\/1\n lag 10[\s\S]*interface 1\/1\/2\n lag 10/);
  assert.match(files[secondaryNet], /interface 1\/1\/3\n lag 10[\s\S]*interface 1\/1\/4\n lag 10/);
  assert.match(files[primaryNet], /interface vlan 20\n ip address 198\.51\.100\.2\/24\n active-gateway ip 198\.51\.100\.1 mac 02:00:00:20:00:01/);
  assert.match(files[secondaryNet], /interface vlan 20\n ip address 198\.51\.100\.3\/24\n active-gateway ip 198\.51\.100\.1 mac 02:00:00:20:00:01/);
  assert.doesNotMatch(files[primaryNet] + files[secondaryNet], /STANDALONE|lag 256|vsx-sync|copy running-config/);
  assert.ok(files[guide].includes(primaryBase) && files[guide].includes(secondaryBase));
});

test("VSX previews both peers before hardware verification and uses the same CLI for export", () => {
  const input = { ...project(), platform: { dns: "203.0.113.53" } };
  const pending = generate(input);
  assert.deepEqual(pending.files.map(({ name }) => name), [preflight, guide]);
  assert.deepEqual(pending.blocks, []);
  const released = { ...filesOf({ ...input, deployment: { ...planned, prepReviewed: true } }),
    ...filesOf({ ...input, deployment: ready }) };
  assert.deepEqual(pending.previewBlocks.map(({ file }) => file),
    [primarySetup, secondarySetup, primaryBase, secondaryBase, primaryNet, secondaryNet]);
  for (const { file, cli } of pending.previewBlocks) assert.equal(cli, released[file]);
  const reserved = generate(project({ ...planned, primaryPorts: "41 shutdown" }));
  assert.ok(reserved.previewBlocks.every(({ file }) => file !== primaryNet && file !== secondaryNet));
  assert.deepEqual(generate(project({ ...planned, systemMac: "01:00:00:00:00:00" })).previewBlocks, []);
});

test("VSX separates setup validation from the optional network design and fails closed on target", () => {
  const input = project(ready);
  const invalidBaseline = generate({ ...input, platform: { ...input.platform, dns: "invalid" } });
  assert.ok(invalidBaseline.issues.some(({ path }) => path === "platform.dns"));
  assert.ok(!invalidBaseline.previewBlocks.some(({ file }) => file.includes("baseline")));
  assert.ok(!invalidBaseline.files.some(({ name }) => name.includes("baseline")));
  for (const name of [primaryNet, secondaryNet]) {
    assert.equal(invalidBaseline.files.find((f) => f.name === name)?.text, filesOf(input)[name]);
  }
  const invalid = [
    project({ ...ready, peerHostname: "LAB-VSX-A" }), project({ ...ready, keepalivePrimary: "192.0.2.10/24" }),
    project({ ...ready, systemMac: "01:00:00:00:00:01" }), project(ready, "JL724A"),
    project(ready, "JL624A", "10.16.1000"), project({ ...ready, peerHostname: "lab-b\nvsx" }),
  ];
  for (const input of invalid) assert.ok(generate(input).files.every(({ name }) => !name.endsWith(".cli")));
  const rejectedNetwork = { ...ready, primaryPorts: "41 shutdown" };
  const result = generate(project(rejectedNetwork));
  assert.ok(result.issues.some(({ path, line }) => path === "deployment.primaryPorts" && line === 1));
  assert.deepEqual(result.files.map(({ name }) => name), [preflight, primaryBase, secondaryBase, guide]);
  const prep = { ...rejectedNetwork, observation: undefined, reviewed: undefined, prepReviewed: true as const };
  assert.deepEqual(Object.keys(filesOf(project(prep))), [preflight, primarySetup, secondarySetup, guide]);
});

test("VSX draft retains the two-peer design and strips both hardware decisions", () => {
  const input = project({ ...ready, prepReviewed: true });
  const json = serializeDraft(input);
  assert.doesNotMatch(json, /observation|reviewed|prepReviewed|primaryLags/);
  const envelope = JSON.parse(json);
  assert.equal(envelope.version, 2);
  Object.assign(envelope.project.deployment, { observation: joined, reviewed: true, prepReviewed: true });
  const restored = readDraft(JSON.stringify(envelope));
  assert.deepEqual(restored.deployment, planned);
  assert.deepEqual(Object.keys(filesOf(restored)), [preflight, guide]);
  const edited = updateVsxNetwork(ready, { lags: "" });
  assert.equal(edited.observation, joined);
  assert.equal(edited.reviewed, undefined);
});

test("VSX uses exact ISL and keepalive defaults for CX 8325-32C, 8100 and 8360 v2", () => {
  for (const [model, first, second, keepalive, chassis, mtu] of [
    ["JL626A", 31, 32, 30, "JL636A", 9198], ["JL627A", 31, 32, 30, "JL636A", 9198],
    ["R9W94A", 25, 26, 24, "R9W86A", 9500], ["R9W95A", 29, 30, 28, "R9W88A", 9500],
    ["R9W96A", 49, 50, 48, "R9W90A", 9500], ["R9W97A", 49, 50, 48, "R9W92A", 9500],
    ["JL700C", 33, 34, 32, "JL717C", 9500], ["JL701C", 33, 34, 32, "JL717C", 9500],
    ["JL702C", 17, 18, 16, "JL718C", 9500], ["JL703C", 17, 18, 16, "JL718C", 9500],
  ] as const) {
    const settings = { ...planned, prepReviewed: true as const };
    const files = filesOf(project(settings, model));
    assert.deepEqual(Object.keys(files), [preflight, primarySetup, secondarySetup, guide], model);
    for (const file of [primarySetup, secondarySetup]) {
      assert.ok(files[file].includes(`interface 1/1/${keepalive}\n routing\n vrf attach VSXKA`), model);
      assert.ok(files[file].includes(`interface 1/1/${first}\n lag 256`), model);
      assert.ok(files[file].includes(`interface 1/1/${second}\n lag 256`), model);
      assert.doesNotMatch(files[file], /^ mtu |^profile |^boot /m);
    }
    assert.ok(files[guide].includes(chassis));
    assert.ok(files[guide].includes(`MTU ISL tự đặt ${mtu} byte`));
    assert.equal(/^show profile current$/m.test(files[preflight]), !model.startsWith("R9W"));
    const active = filesOf(project({ ...settings, observation: joined, reviewed: true }, model));
    assert.match(active[primaryNet], /interface lag 10 multi-chassis/);
    assert.match(active[secondaryNet], /active-gateway ip 198\.51\.100\.1/);
  }
});

test("CX 6300F/M VSX previews per peer on 25G uplinks and gates the release by stage", () => {
  for (const [model, downlinks] of [
    ["JL658A", 24], ["JL659A", 48], ["JL660A", 24], ["JL661A", 48], ["JL662A", 24], ["JL663A", 48],
    ["JL664A", 24], ["JL665A", 48], ["JL666A", 24], ["JL667A", 48], ["JL668A", 24], ["JL762A", 48],
  ] as const) {
    const waiting = generate(project(planned, model));
    assert.deepEqual(waiting.files.map(({ name }) => name), [preflight, guide], model);
    const preview = Object.fromEntries(waiting.previewBlocks.map(({ file, cli }) => [file, cli]));
    assert.equal(Object.keys(preview).length, 6, model);
    const setup = filesOf(project({ ...planned, prepReviewed: true }, model));
    for (const file of [primarySetup, secondarySetup]) {
      assert.equal(preview[file], setup[file], model);
      assert.match(preview[file], new RegExp(`interface 1/1/${downlinks}\\n routing`), model);
      assert.match(preview[file], new RegExp(`interface 1/1/${downlinks + 1}\\n lag 256[\\s\\S]*interface 1/1/${downlinks + 2}\\n lag 256`), model);
      assert.doesNotMatch(preview[file], /^\s*(?:profile |boot |erase |copy |mtu )/m, model);
    }
    assert.match(setup[guide], /profile vsx[\s\S]*xóa startup-config[\s\S]*ISL 1 · 25G[\s\S]*MTU ISL tự đặt 9281 byte/, model);
    assert.match(setup[preflight], /^show profiles available$/m, model);
    assert.doesNotMatch(setup[preflight], /show system internal-vlan-range|^profile |^boot /m, model);
    assert.doesNotMatch(setup[guide], /native 100G|ISL [12] · 100G/, model);
    const network = filesOf(project({ ...ready, vlans: `${ready.vlans}\n4094 SERVICE` }, model));
    assert.match(network[primaryNet], /^vlan 4094$/m, model);
    assert.match(network[secondaryNet], /interface lag 10 multi-chassis[\s\S]*active-gateway ip 198\.51\.100\.1/, model);
    for (const port of [downlinks, downlinks + 1, downlinks + 2]) {
      const badPort = generate(project({ ...ready, primaryPorts: `${port} access 20` }, model));
      assert.ok(badPort.issues.some(({ path, severity }) => path === "deployment.primaryPorts" && severity === "error"), model);
      assert.ok(!badPort.previewBlocks.some(({ file }) => file === primaryNet), model);
    }
    assert.equal(generate(project({ ...planned, islA1: "1/1/1" }, model)).previewBlocks.length, 0, model);
    assert.equal(generate(project(planned, model, "10.16.1051")).previewBlocks.length, 0, model);
  }
});

const customLinks = { islLag: "220", islA1: "1/1/51", islA2: "1/1/52", islB1: "1/1/53", islB2: "1/1/54",
  keepalivePortA: "1/1/38", keepalivePortB: "1/1/39" };

test("VSX as-designed per-peer reservations and OOB addressing flow into preview, export and drafts", () => {
  const settings: VsxInput = { ...planned, ...customLinks, keepaliveMode: "management", oobAddressA: "198.51.100.21",
    oobAddressB: "203.0.113.22", primaryPorts: "38 access 20", secondaryPorts: "51 access 20" };
  const preview = generate(project(settings));
  const blocks = Object.fromEntries(preview.previewBlocks.map(({ file, cli }) => [file, cli]));
  assert.deepEqual(preview.files.map(({ name }) => name), [preflight, guide]);
  assert.match(blocks[primarySetup], /interface 1\/1\/51\n lag 220[\s\S]*keepalive peer 203\.0\.113\.22 source 198\.51\.100\.21 vrf mgmt/);
  assert.match(blocks[secondarySetup], /interface 1\/1\/53\n lag 220[\s\S]*keepalive peer 198\.51\.100\.21 source 203\.0\.113\.22 vrf mgmt/);
  assert.doesNotMatch(blocks[primarySetup] + blocks[secondarySetup], /interface mgmt|ip address|vrf attach|\bVSXKA\b/);
  assert.match(blocks[primaryNet], /interface 1\/1\/38\n/);
  assert.match(blocks[secondaryNet], /interface 1\/1\/51\n/);
  const downloaded = filesOf(project({ ...settings, prepReviewed: true }));
  assert.equal(downloaded[primarySetup], blocks[primarySetup]);
  assert.match(downloaded[guide], /ISL 1 · 100G \| 1\/1\/51 \| 1\/1\/53/);
  assert.match(downloaded[guide], /Keepalive · OOB · VRF mgmt \| mgmt · 198\.51\.100\.21 \| mgmt · 203\.0\.113\.22/);
  assert.match(downloaded[preflight], /^show interface mgmt$/m);
  assert.ok(preview.device);
  const reserved = preparePairedSwitchBatch("Type\tPorts A\tPorts B\tMode\tVLAN\nport\t52\t50\taccess\t20", preview.device, settings);
  assert.ok("error" in reserved && /Primary.*1\/1\/52.*ISL/.test(reserved.error));
  const sameId = generate(project({ ...settings, lags: "220 active 1 3 access 20" }));
  assert.ok(sameId.issues.some(({ message }) => /LAG 220 dành cho ISL/.test(message)));
  assert.ok(sameId.previewBlocks.every(({ file }) => file !== primaryNet && file !== secondaryNet));
  const restored = readDraft(serializeDraft(project({ ...settings, observation: joined, reviewed: true })));
  assert.deepEqual(restored.deployment, settings);
});

test("VSX rejects malformed or conflicting ISL and keepalive settings without misleading wiring endpoints", () => {
  for (const [patch, field] of [
    [{ islLag: "257" }, "islLag"], [{ islLag: "1\nshow tech" }, "islLag"],
    [{ islA1: "1/1/51:1" }, "islA1"], [{ islA2: "1/1/51" }, "islA2"],
    [{ keepalivePortA: "1/1/51" }, "keepalivePortA"], [{ keepalivePortB: "1/1/49" }, "keepalivePortB"],
    [{ keepaliveMode: "management", oobAddressA: "198.51.100.2", oobAddressB: "198.51.100.2" }, "oobAddressB"],
    [{ keepaliveMode: "management", oobAddressA: "198.51.100.2", oobAddressB: "198.51.100.3\nshow tech" }, "oobAddressB"],
  ] as const) {
    const result = generate(project({ ...ready, ...customLinks, ...patch }));
    assert.equal(result.previewBlocks.length, 0, field);
    assert.deepEqual(result.files.map(({ name }) => name), [preflight, guide]);
    assert.ok(result.issues.some(({ path }) => path === `deployment.${field}`), field);
  }
  const duplicate = filesOf(project({ ...planned, ...customLinks, islA2: customLinks.islA1 }));
  assert.match(duplicate[guide], /ISL 2 · 100G \| TBD \| 1\/1\/54/);
  const direct = filesOf(project({ ...planned, ...customLinks, prepReviewed: true }));
  assert.match(direct[primarySetup], /interface 1\/1\/38\n routing\n vrf attach VSXKA/);
  assert.match(direct[secondarySetup], /interface 1\/1\/39\n routing\n vrf attach VSXKA/);
});
