import assert from "node:assert/strict";
import { test } from "node:test";
import type { VirtualChassisInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { updateVirtualChassisNetwork, virtualChassisHgoeFile, virtualChassisUplinksFile } from "../src/juniperVirtualChassis.ts";
import type { ProjectInput } from "../src/model.ts";
import { readVirtualChassisObservation } from "../src/virtualChassisObservation.ts";
import { pic0VcCapture } from "./fixtures/pic0VirtualChassis.ts";

const planned: VirtualChassisInput = {
  kind: "juniper-virtual-chassis",
  member0Serial: "LAB000000001", member1Serial: "LAB000000002", splitPolicy: "disable",
  vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
  ports: "1:0-21 access USERS\n0:23 trunk USERS,VOICE\nae10 trunk USERS,VOICE",
  lags: "ae10 active 0:22 1:22",
};
const online: VirtualChassisInput = {
  ...planned, observation: { primaryMember: 1, backupMember: 0 }, reviewed: true,
};
const primary = "02-vc-baseline.cli";
const network = "03-vc-interfaces.cli";
const prep = "01-vc-preprovision.cli";
const preflight = "00-preflight-readonly.txt";
const review = "review-checklist.md";

function project(deployment = planned, model = "EX4400-24T", version = "25.2R2-S1"): ProjectInput {
  return { device: { vendor: "juniper", model, version, build: "", hostname: "lab-vc" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

function exportsFor(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("EX4650 and QFX preprovision two chosen native PIC 0 VCPs and show the remaining switchports before export", () => {
  const profiles = [
    ["EX4650-48Y", "24.4R2-S1", "EX4650-48Y-8C", 48, 55, 56, 71, "xe"],
    ["QFX5110-48S", "25.2R2-S1", "QFX5110-48S-4C", 48, 51, 52, 95, "xe"],
    ["QFX5120-48T", "25.2R2-S1", "QFX5120-48T-6C", 48, 53, 54, 71, "xe"],
    ["QFX5120-48Y", "25.4R1-S1", "QFX5120-48Y-8C", 48, 55, 56, 71, "xe"],
    ["QFX5120-32C", "25.4R1-S1", "QFX5120-32C", 1, 31, 32, 71, "et"],
  ] as const;
  for (const [model, version, statusModel, a, b, ports, maxAe, prefix] of profiles) {
    const pick = { ...planned, vcpPortA: String(a), vcpPortB: String(b), vcpSpeed: "40G" as const,
      ports: `1:${a + 1} access USERS\nae${maxAe} trunk USERS,VOICE`, lags: `ae${maxAe} active 0:0 1:0` };
    const result = generate(project(pick, model, version));
    const cli = result.previewBlocks.find(({ file }) => file === network)?.cli;
    assert.ok(cli, model);
    assert.ok(cli.includes(`set interfaces ${prefix}-0/0/0 ether-options 802.3ad ae${maxAe}`), model);
    assert.ok(cli.includes(`set protocols rstp interface ae${maxAe}`), model);
    assert.ok(cli.includes(`set protocols rstp interface et-1/0/${a + 1}`), model);
    assert.doesNotMatch(cli, /^delete /m);
    assert.equal(result.switching?.lag.maxId, maxAe);
    assert.equal(result.switching?.lag.maxMembers, 64);
    assert.equal(result.switching?.usedPorts.size, 3);
    assert.deepEqual(result.files.map(({ name }) => name), [preflight, review]);
    const conversion = [a, b].map((port) => `request virtual-chassis vc-port set pic-slot 0 port ${port} local\n`).join("");
    assert.equal(result.previewBlocks.find(({ file }) => file === virtualChassisUplinksFile)?.cli, conversion);
    assert.ok(result.previewBlocks.some(({ file }) => file === primary));
    assert.equal(exportsFor(project({ ...pick, prepReviewed: true }, model, version))[virtualChassisUplinksFile], conversion);

    const capture = pic0VcCapture(statusModel, [a, b], 40000, 1);
    const observation = readVirtualChassisObservation(capture, { ...pick, model });
    assert.deepEqual(observation, { primaryMember: 1, backupMember: 0, uplinkPorts: [String(a), String(b)], linkSpeedMbps: 40000 });
    if ("error" in observation) throw new Error(observation.error);
    const joined: VirtualChassisInput = { ...pick, observation, reviewed: true };
    const exports = exportsFor(project(joined, model, version));
    assert.equal(exports[network], cli);
    assert.ok(exports[review].includes(`| A | PIC 0/${a} | PIC 0/${a} |`));
    assert.ok(exports[review].includes(`vc-port delete pic-slot 0 port ${b} local`));
    assert.equal(exportsFor(project({ ...joined, vcpSpeed: "100G" }, model, version))[network], undefined);
    assert.equal(exportsFor(project({ ...joined, vcpPortB: String(b - 1) }, model, version))[network], undefined);
    const reserved = generate(project({ ...pick, ports: `0:${a - 1}-${a + 1} access USERS` }, model, version));
    assert.ok(reserved.issues.some(({ path, line }) => path === "platform.ports" && line === 1), model);
    assert.ok(!reserved.previewBlocks.some(({ file }) => file === network));
    const illegalPort = generate(project({ ...pick, vcpPortB: String(ports) }, model, version));
    assert.ok(illegalPort.issues.some(({ path }) => path === "deployment.vcpPortA"));
    assert.deepEqual(illegalPort.previewBlocks, []);
  }
});

test("QFX5100 pairs preview 40G PIC 0 VCPs and clean only the selected factory L2 ports", () => {
  const targets = [
    ["24Q", "2P", 20, 23, 22, 24, "et", true],
    ["48S", "6Q", 48, 53, 52, 54, "xe", false],
    ["48T", "6Q", 49, 52, 53, 54, "xe", false],
    ["96S", "8Q", 96, 103, 102, 104, "xe", true],
  ] as const;
  for (const [sku, alias, a, b, data, count, prefix, systemMode] of targets) {
    const model = `QFX5100-${sku}`;
    const version = "21.4R3-S10";
    const settings: VirtualChassisInput = { ...planned, vcpPortA: String(a), vcpPortB: String(b),
      ports: `1:${data} access USERS\nae95 trunk USERS,VOICE`, lags: "ae95 active 0:0+1:0" };
    const pending = generate(project(settings, model, version));
    const interfaces = pending.previewBlocks.find(({ file }) => file === network)?.cli;
    assert.ok(interfaces, model);
    assert.deepEqual(interfaces.split("\n").filter((line) => line.startsWith("delete ")), [
      `delete protocols rstp interface ${prefix}-0/0/0`,
      `delete protocols rstp interface ${prefix}-0/0/0.0`,
      `delete interfaces ${prefix}-0/0/0 unit 0`,
      `delete protocols rstp interface ${prefix}-1/0/0`,
      `delete protocols rstp interface ${prefix}-1/0/0.0`,
      `delete interfaces ${prefix}-1/0/0 unit 0`,
      `delete interfaces et-1/0/${data} unit 0 family ethernet-switching vlan members default`,
      `delete protocols rstp interface et-1/0/${data}.0`,
    ], model);
    assert.match(interfaces, /set chassis aggregated-devices ethernet device-count 96\n/);
    assert.equal(pending.switching?.lag.maxMembers, 32);
    assert.equal(pending.previewBlocks.find(({ file }) => file === virtualChassisUplinksFile)?.cli,
      `request virtual-chassis vc-port set pic-slot 0 port ${a} local\nrequest virtual-chassis vc-port set pic-slot 0 port ${b} local\n`);
    const checkFile = pending.files.find(({ name }) => name === preflight)?.text ?? "";
    assert.equal(checkFile.includes("show chassis system-mode\n"), systemMode);
    assert.doesNotMatch(checkFile, /show system license usage/);
    assert.equal(pending.files.some(({ name }) => name === network), false);

    const capture = pic0VcCapture(`${model}-${alias}`, [a, b], 40000).replace("localre:", "fpc0:").replaceAll("\n-\n", "\n-------\n");
    assert.ok("error" in readVirtualChassisObservation(capture.replaceAll("40000", "100000"), { ...settings, model }));
    assert.ok("error" in readVirtualChassisObservation(capture.replaceAll("qfx5100-", "qfx5100e-"), { ...settings, model }));
    const observation = readVirtualChassisObservation(capture, { ...settings, model });
    assert.ok(!("error" in observation), model);
    const witnessed = exportsFor(project({ ...settings, observation, reviewed: true }, model, version));
    assert.equal(witnessed[network], interfaces);
    assert.match(witnessed[primary], /graceful-switchover[\s\S]*commit synchronize[\s\S]*nonstop-bridging/);
    assert.match(witnessed[review], /image|gói QFX5 chuẩn/);
    assert.equal(Boolean(witnessed[review].includes("cổng 96 và 100")), sku === "96S");
    const overlaps = generate(project({ ...settings, lags: `ae95 active 0:${a}+1:${a}` }, model, version));
    assert.ok(overlaps.issues.some(({ path }) => path === "platform.lags"), model);
    assert.equal(overlaps.previewBlocks.some(({ file }) => file === network), false);
    const outOfRange = generate(project({ ...settings, vcpPortB: String(count) }, model, version));
    assert.deepEqual(outOfRange.previewBlocks, []);
  }
});

test("Virtual Chassis releases deterministic preprovision on the standalone switch after review", () => {
  const pending = generate(project());
  assert.ok(pending.issues.some(({ path }) => path === "deployment.prepReviewed"));
  assert.deepEqual(pending.files.map(({ name }) => name), [preflight, review]);
  const configured = exportsFor(project({ ...planned, prepReviewed: true }));
  assert.deepEqual(Object.keys(configured), [preflight, prep, review]);
  assert.equal(pending.previewBlocks.find(({ file }) => file === prep)?.cli, configured[prep]);
  assert.match(configured[prep], /^set virtual-chassis preprovisioned\nset virtual-chassis member 0 serial-number LAB000000001 role routing-engine\nset virtual-chassis member 1 serial-number LAB000000002 role routing-engine\nset virtual-chassis no-split-detection\n$/);
  assert.doesNotMatch(configured[prep], /\b(?:commit|reboot|request)\b/);
  assert.match(configured[review], /hai nhánh|cả hai có thể lên Primary/);
  assert.match(configured[review], /\| A \| PIC 1\/0 \(VCP logic 0, 1\) \| PIC 1\/0 \(VCP logic 0, 1\) \|\n\| B \| PIC 1\/1 \(VCP logic 2, 3\) \| PIC 1\/1 \(VCP logic 2, 3\) \|/);
  const keep = exportsFor(project({ ...planned, splitPolicy: "keep", prepReviewed: true }));
  assert.doesNotMatch(keep[prep], /no-split-detection/);
  assert.match(keep[review], /Mất riêng Backup.*Primary dừng chuyển tiếp/);
});

test("Virtual Chassis shared baseline and network require an observed pair and separate post-join review", () => {
  const read = generate(project({ ...online, prepReviewed: true, reviewed: undefined }));
  assert.ok(read.issues.some(({ path }) => path === "deployment.reviewed"));
  assert.deepEqual(read.files.map(({ name }) => name), [preflight, review]);
  const input = { ...project(online), platform: { ntp: "192.0.2.123", vlans: "STANDALONE 99", ports: "ge-0/0/21 access STANDALONE" } };
  const result = generate(input);
  const files = exportsFor(input);
  const preview = generate({ ...input, deployment: planned });
  assert.deepEqual(preview.files.map(({ name }) => name), [preflight, review]);
  for (const name of [primary, network]) assert.equal(preview.previewBlocks.find(({ file }) => file === name)?.cli, files[name]);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(Object.keys(files), [preflight, primary, network, review]);
  assert.deepEqual(result.blocks.map(({ file }) => file), [primary, network]);
  assert.match(files[primary], /set system host-name lab-vc[\s\S]*set system ntp server 192\.0\.2\.123/);
  assert.match(files[primary], /set chassis redundancy graceful-switchover\nset system commit synchronize\nset protocols layer2-control nonstop-bridging\n$/);
  assert.doesNotMatch(files[primary], /LAB00000000[12]|^commit\b/m);
  assert.match(files[network], /set interfaces ge-1\/0\/21 unit 0 family ethernet-switching interface-mode access/);
  assert.match(files[network], /delete interfaces ge-0\/0\/22 unit 0\nset interfaces ge-0\/0\/22 ether-options 802\.3ad ae10/);
  assert.match(files[network], /delete interfaces ge-1\/0\/22 unit 0\nset interfaces ge-1\/0\/22 ether-options 802\.3ad ae10/);
  assert.match(files[network], /set interfaces ae10 unit 0 family ethernet-switching interface-mode trunk/);
  assert.match(files[network], /set interfaces irb unit 20 family inet address 192\.0\.2\.1\/24/);
  assert.doesNotMatch(files[network], /STANDALONE|delete protocols|delete interfaces ge-1\/0\/21|^commit\b/m);
  assert.match(files[review], /Member 1 Primary và member 0 Backup/);
  assert.match(files[preflight], /show virtual-chassis vc-port all-members/);
  assert.match(files[review], /commit check[\s\S]*commit synchronize/);
  assert.doesNotMatch(files[review], /LAB00000000[12]/);
});

test("Virtual Chassis keeps valid member network CLI visible while a baseline value needs correction", () => {
  const expected = exportsFor(project(online))[network];
  assert.ok(expected);
  const platform = { dns: "bad-dns" };
  for (const deployment of [planned, online]) {
    const result = generate({ ...project(deployment), platform });
    assert.ok(result.issues.some(({ path }) => path === "platform.dns"));
    assert.equal(result.previewBlocks.find(({ file }) => file === network)?.cli, expected);
    assert.ok(!result.previewBlocks.some(({ file }) => file === primary));
    assert.ok(!result.files.some(({ name }) => name === primary));
    assert.equal(result.files.find(({ name }) => name === network)?.text, deployment === online ? expected : undefined);
  }
  for (const deployment of [{ ...online, ports: "1:24 access USERS" }, { ...online, member0Serial: online.member1Serial }]) {
    const result = generate({ ...project(deployment), platform });
    assert.ok(!result.previewBlocks.some(({ file }) => file === network));
  }
  const corrected = exportsFor({ ...project(online), platform: { dns: "192.0.2.53" } });
  assert.equal(corrected[network], expected);
  assert.match(corrected[primary], /set system name-server 192\.0\.2\.53/);
});

test("Virtual Chassis drafts persist serial and network intent and discard current confirmations", () => {
  const before = project({ ...online, prepReviewed: true });
  const draft = serializeDraft(before);
  const envelope = JSON.parse(draft);
  assert.equal(envelope.version, 2);
  assert.doesNotMatch(draft, /prepReviewed|reviewed|observation|primaryMember/);
  const loaded = readDraft(draft);
  assert.deepEqual(loaded, project());
  assert.deepEqual(Object.keys(exportsFor(loaded)), [preflight, review]);
  assert.equal(updateVirtualChassisNetwork(online, { ports: "1:0-12 access USERS" }).reviewed, undefined);
  envelope.project.deployment.splitPolicy = "bad";
  assert.throws(() => readDraft(JSON.stringify(envelope)), /split detection/);
});

test("Virtual Chassis blocks mismatched releases, unsafe serials, unresolved split mode and out-of-model commands", () => {
  for (const input of [
    project({ ...planned, prepReviewed: true }, "EX4400-24X", "23.4R2-S7"),
    project(online, "EX4100-F-48T", "25.2R2-S1"),
    project({ ...online, member1Serial: `${planned.member0Serial}\nset system services telnet` }),
    project({ ...online, member1Serial: planned.member0Serial.toLowerCase() }),
    project({ ...online, splitPolicy: "" }),
  ]) {
    const result = generate(input);
    assert.ok(result.issues.some(({ severity }) => severity === "error"));
    assert.equal(result.blocks.length, 0);
    assert.ok(result.files.every(({ name }) => !name.endsWith(".cli")));
    assert.deepEqual(result.previewBlocks, []);
  }
  const invalid = generate(project({ ...online, ports: "1:0-47 access USERS\nae10 trunk USERS,VOICE" }));
  assert.ok(invalid.issues.some(({ path, line }) => path === "platform.ports" && line === 1));
  assert.deepEqual(invalid.files.map(({ name }) => name), [preflight, primary, review]);
  assert.ok(!invalid.previewBlocks.some(({ file }) => file === network));
  const upgraded = exportsFor(project({ ...online, ports: "1:24-47 access USERS\nae10 trunk USERS,VOICE" }, "EX4400-48T"));
  assert.match(upgraded[network], /set interfaces ge-1\/0\/47 unit 0 family ethernet-switching interface-mode access/);
});

test("EX4300 exposes factory 40G VCP, 128 AE and RSTP-safe shared CLI on the catalogued release", () => {
  for (const suffix of ["24T", "24P", "48T", "48P"]) {
    const model = `EX4300-${suffix}`;
    const last = Number.parseInt(suffix, 10) - 1;
    const version = "21.4R3-S11";
    const input = { ...planned, ports: `1:${last} access USERS\nae10 trunk USERS,VOICE`, lags: "ae10 active 0:0 1:0" };
    const pending = generate(project(input, model, version));
    assert.deepEqual(pending.files.map(({ name }) => name), [preflight, review]);
    assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [prep, primary, network]);
    const ready = exportsFor(project({ ...input, observation: online.observation, reviewed: true }, model, version));
    assert.deepEqual(Object.keys(ready), [preflight, primary, network, review]);
    assert.match(ready[review], /hai cáp QSFP\+ 40G[\s\S]*EX-QSFP-40GE-DAC-50CM[\s\S]*Giữ trống VCP 2 và 3/);
    assert.match(ready[review], /\| A \| VCP 0 \| VCP 0 \|\n\| B \| VCP 1 \| VCP 1 \|/);
    assert.match(ready[primary], /set protocols layer2-control nonstop-bridging/);
    assert.match(ready[network], /delete interfaces ge-1\/0\/0 unit 0\nset interfaces ge-1\/0\/0 ether-options 802\.3ad ae10/);
    assert.ok(ready[network].includes(`set interfaces ge-1/0/${last} unit 0 family ethernet-switching`));
    assert.doesNotMatch(ready[network], /protocols rstp|vcp/);
    assert.equal(pending.switching?.lag.maxId, 127);
    assert.equal(pending.switching?.lag.maxMembers, 16);
    assert.match(ready[preflight], /show virtual-chassis vc-port all-members \| no-more/);
    assert.doesNotMatch(ready[preflight], /show virtual-chassis mode/);
    assert.equal(exportsFor(project(online, model, "25.2R2-S1"))[network], undefined);
  }
});

test("EX4400 expands only rear-VC models and their individually catalogued firmware combinations", () => {
  for (const [version, models] of [
    ["23.4R2-S7", ["EX4400-24T", "EX4400-24P", "EX4400-48T", "EX4400-48P"]],
    ["25.2R2-S1", ["EX4400-24T", "EX4400-48T", "EX4400-48F", "EX4400-24MP", "EX4400-48MP"]],
  ] as const) {
    for (const model of models) {
      const result = generate(project(planned, model, version));
      assert.deepEqual(result.previewBlocks.map(({ file }) => file), [prep, primary, network]);
      assert.match(result.files.find(({ name }) => name === review)!.text, /hai cáp QSFP28 100G[\s\S]*4 VCP logic Up ở 50G/);
      assert.equal(result.switching?.lag.maxMembers, 16);
    }
  }
  for (const [model, version] of [["EX4400-24X", "23.4R2-S7"], ["EX4400-48MP", "23.4R2-S7"], ["EX4400-48P", "25.2R2-S1"]]) {
    assert.deepEqual(generate(project(online, model, version)).previewBlocks, []);
  }
});

test("EX4400-24X separates preprovision, HGoE preparation and the witnessed shared configuration", () => {
  const model = "EX4400-24X";
  const hgoeCli = "request virtual-chassis mode hgoe\n";
  const system = generate(project(planned, model));
  assert.deepEqual(system.files.map(({ name }) => name), [preflight, review]);
  assert.deepEqual(system.previewBlocks.map(({ file }) => file), [prep, virtualChassisHgoeFile, primary, network]);
  assert.equal(system.previewBlocks.find(({ file }) => file === virtualChassisHgoeFile)?.cli, hgoeCli);
  assert.doesNotMatch(hgoeCli, /reboot|all-members/);
  for (const [vcpSpeed, rate, cage, dac] of [
    ["40G", 40000, "QSFP+", "QFX-QSFP-DAC-1M"], ["100G", 100000, "QSFP28", "JNP-100G-DAC-1M"],
  ] as const) {
    const settings = { ...planned, vcpSpeed };
    const prepared = exportsFor(project({ ...settings, prepReviewed: true }, model));
    assert.deepEqual(Object.keys(prepared), [preflight, prep, virtualChassisHgoeFile, review]);
    assert.equal(prepared[virtualChassisHgoeFile], hgoeCli);
    assert.match(prepared[review], new RegExp(`${cage.replace("+", "\\+")} ${vcpSpeed}[\\s\\S]*${dac}`));
    assert.match(prepared[review], /\| A \| PIC 1\/0 \(HGoE\) \| PIC 1\/0 \(HGoE\) \|\n\| B \| PIC 1\/1 \(HGoE\) \| PIC 1\/1 \(HGoE\) \|/);
    assert.match(prepared[review], /commit comment "Preprovision Virtual Chassis"[\s\S]*01-vc-set-hgoe.cli[\s\S]*request system reboot[\s\S]*HGoE hiện tại[\s\S]*nối cáp A/);
    assert.match(prepared[review], /request virtual-chassis mode hgoe disable/);
    assert.match(prepared[review], /Nếu HGoE đã có hiệu lực[\s\S]*request virtual-chassis vc-port set pic-slot 1 port 0[\s\S]*pic-slot 1 port 1/);
    assert.doesNotMatch(prepared[review], /HiGig|VCP logic Up ở 50G|License Virtual Chassis phải/);
    assert.match(prepared[preflight], /show virtual-chassis mode\nshow virtual-chassis vc-port\n/);
    assert.match(prepared[preflight], /show virtual-chassis mode all-members/);
    const observations = { primaryMember: 0, backupMember: 1, linkSpeedMbps: rate } as const;
    const ready = exportsFor(project({ ...settings, observation: observations, reviewed: true }, model));
    assert.deepEqual(Object.keys(ready), [preflight, primary, network, review]);
    assert.match(ready[network], /set interfaces xe-1\/0\/21 unit 0 family ethernet-switching/);
    assert.match(ready[network], /delete interfaces xe-1\/0\/22 unit 0\nset interfaces xe-1\/0\/22 ether-options 802\.3ad ae10/);
    assert.doesNotMatch(ready[network], /protocols rstp|set interfaces (?:ge|mge)-|\/1\//);
    assert.match(ready[primary], /graceful-switchover\nset system commit synchronize\nset protocols layer2-control nonstop-bridging\n$/);
    assert.deepEqual(readDraft(serializeDraft(project({ ...settings, observation: observations, reviewed: true }, model))), project(settings, model));
    const pastProof = exportsFor(project({ ...settings, reviewed: true, observation: { ...observations, linkSpeedMbps: rate === 40000 ? 100000 : 40000 } }, model));
    assert.deepEqual(Object.keys(pastProof), [preflight, review]);
  }
  const rolesOnly = generate(project(online, model));
  assert.ok(rolesOnly.issues.some(({ path }) => path === "deployment.observation"));
  assert.deepEqual(rolesOnly.files.map(({ name }) => name), [preflight, review]);
  const corrupted = JSON.parse(serializeDraft(project(planned, model)));
  corrupted.project.deployment.vcpSpeed = "50G";
  assert.throws(() => readDraft(JSON.stringify(corrupted)), /Chọn tốc độ VCP/);
});

test("EX3400 exact 24/48-port PoE and non-PoE profiles protect RSTP when replacing factory ports with cross-member AE", () => {
  for (const suffix of ["24T", "24P", "48T", "48P"]) {
    const model = `EX3400-${suffix}`;
    const version = "23.2R2-S7";
    const last = Number(suffix.slice(0, 2)) - 1;
    const before = project({ ...planned, prepReviewed: true }, model, version);
    const setup = exportsFor(before);
    assert.ok(setup[prep]);
    assert.match(setup[review], /QSFP\+ 40G[\s\S]*QFX-QSFP-DAC-1M[\s\S]*2 VCP logic Up ở 40G/);
    assert.doesNotMatch(setup[review], /HiGig|100G/);
    const input = project({ ...online, ports: `1:${last} access USERS\nae10 trunk USERS,VOICE` }, model, version);
    const ready = exportsFor(input);
    assert.match(ready[network], /set protocols rstp interface ae10[\s\S]*delete protocols rstp interface ge-0\/0\/22\ndelete interfaces ge-0\/0\/22 unit 0/);
    assert.match(ready[network], /delete protocols rstp interface ge-1\/0\/22\ndelete interfaces ge-1\/0\/22 unit 0/);
    assert.ok(ready[network].includes(`set protocols rstp interface ge-1/0/${last}`));
    assert.doesNotMatch(ready[network], /vcp-|delete protocols rstp$/m);
    assert.ok(!exportsFor(project(online, model, "25.2R2-S1"))[network]);
  }
});

test("EX4100 keeps both supported releases, front-panel 25G VCPs and model-specific cross-member LACP limits", () => {
  for (const version of ["23.4R2-S7", "25.2R2-S1"]) {
    for (const suffix of ["24T", "24P", "48T", "48P"]) {
      const model = `EX4100-${suffix}`;
      const last = Number(suffix.slice(0, 2)) - 1;
      const settings = { ...planned, ports: `1:${last} access USERS\nae10 trunk USERS,VOICE` };
      const pending = generate(project(settings, model, version));
      assert.deepEqual(pending.files.map(({ name }) => name), [preflight, review]);
      assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [prep, primary, network]);
      const plan = exportsFor(project({ ...settings, ...online, ports: settings.ports }, model, version));
      assert.match(plan[review], /SFP28 25G[\s\S]*PIC 1 ở mặt trước[\s\S]*JNP-SFP-25G-DAC-1M[\s\S]*Giữ trống VCP 2 và 3/);
      assert.doesNotMatch(plan[review], /mặt sau|QSFP|100G/);
      assert.match(plan[network], /delete protocols rstp interface ge-0\/0\/22\ndelete interfaces ge-0\/0\/22 unit 0/);
      assert.match(plan[network], /set interfaces ge-1\/0\/22 ether-options 802\.3ad ae10/);
      assert.ok(plan[network].includes(`set protocols rstp interface ge-1/0/${last}`));
      assert.doesNotMatch(plan[network], /vcp-|delete protocols rstp$/m);
      assert.equal(pending.switching?.lag.maxMembers, 8);
    }
  }
  const invalid = generate(project({ ...online, lags: "ae10 active 0:0-7+1:22" }, "EX4100-24T"));
  assert.ok(invalid.issues.some(({ path, severity }) => path === "platform.lags" && severity === "error"));
  assert.ok(invalid.files.every(({ name }) => name !== network));
});

test("EX2300 previews conversion on both consoles and shares GRES, commit and PIC 0 intent after verification", () => {
  const version = "23.2R2-S7";
  for (const [family, suffixes] of [["EX2300", ["24T", "24P", "48T", "48P"]], ["EX2300-C", ["12T", "12P"]]] as const) {
    for (const suffix of suffixes) {
      const model = `${family}-${suffix}`;
      const last = Number(suffix.slice(0, 2)) - 1;
      const settings: VirtualChassisInput = { ...planned, ports: `1:${last} access USERS\nae10 trunk USERS,VOICE`,
        lags: "ae10 active 0:0 1:0", ...(family === "EX2300" ? { vcpPortA: "1", vcpPortB: "3" } : {}) };
      const ports = [settings.vcpPortA ?? "0", settings.vcpPortB ?? "1"];
      const input = project(settings, model, version);
      const pending = generate(input);
      assert.deepEqual(pending.files.map(({ name }) => name), [preflight, review]);
      assert.equal(pending.switching?.lag.maxMembers, 8);
      assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [prep, virtualChassisUplinksFile, primary, network]);
      const convert = pending.previewBlocks.find(({ file }) => file === virtualChassisUplinksFile)!;
      assert.equal(convert.cli, ports.map((port) => `request virtual-chassis vc-port set pic-slot 1 port ${port} local\n`).join(""));
      assert.match(convert.detail!, /từng console[\s\S]*trước khi nối cáp VCP/);
      const prepared = exportsFor(project({ ...settings, prepReviewed: true }, model, version));
      assert.deepEqual(Object.keys(prepared), [preflight, prep, virtualChassisUplinksFile, review]);
      assert.equal(prepared[virtualChassisUplinksFile], convert.cli);
      assert.ok(prepared[review].includes(`| A | VCP ${ports[0]} | VCP ${ports[0]} |`));
      assert.ok(prepared[review].includes(`| B | VCP ${ports[1]} | VCP ${ports[1]} |`));
      assert.match(prepared[review], /License Virtual Chassis phải có hiệu lực trên từng switch[\s\S]*EX-SFP-10GE-DAC-1M/);
      assert.match(prepared[preflight], /show system license usage \| no-more/);
      assert.doesNotMatch(prepared[preflight], /show virtual-chassis mode|layer2-control/);
      const observation = { primaryMember: 1, backupMember: 0, uplinkPorts: ports } as const;
      const ready = exportsFor(project({ ...settings, observation, reviewed: true }, model, version));
      assert.deepEqual(Object.keys(ready), [preflight, primary, network, review]);
      for (const file of [primary, network]) assert.equal(ready[file], pending.previewBlocks.find((block) => block.file === file)?.cli);
      assert.match(ready[primary], /set chassis redundancy graceful-switchover\nset system commit synchronize\n$/);
      assert.doesNotMatch(ready[primary], /nonstop-bridging/);
      assert.match(ready[network], /delete protocols rstp interface ge-1\/0\/0\ndelete interfaces ge-1\/0\/0 unit 0/);
      assert.ok(ready[network].includes(`set interfaces ge-1/0/${last} unit 0 family ethernet-switching interface-mode access`));
      assert.doesNotMatch(ready[network], /vcp-|\/1\//);
      const beyond = exportsFor(project({ ...settings, observation, reviewed: true, ports: `1:${last + 1} access USERS` }, model, version));
      assert.ok(!beyond[network]);
      assert.deepEqual(readDraft(serializeDraft(project({ ...settings, observation, reviewed: true }, model, version))), input);
    }
  }
});

test("EX2300 suppresses CLI for duplicate or out-of-model uplinks and requires evidence for the chosen pair", () => {
  const version = "23.2R2-S7";
  for (const [model, vcpPortA, vcpPortB] of [["EX2300-24T", "1", "1"], ["EX2300-C-12P", "0", "2"], ["EX2300-48P", "0\ncommit", "3"]]) {
    const result = generate(project({ ...online, vcpPortA, vcpPortB }, model, version));
    assert.ok(result.issues.some(({ path }) => path === "deployment.vcpPortA"));
    assert.deepEqual(result.files.map(({ name }) => name), [preflight, review]);
    assert.deepEqual(result.previewBlocks, []);
    assert.match(result.files.find(({ name }) => name === review)!.text, /\| A \| TBD \| TBD \|/);
  }
  const oldWiring = { primaryMember: 0, backupMember: 1, uplinkPorts: ["0", "1"] } as const;
  const changed = generate(project({ ...online, vcpPortA: "1", vcpPortB: "3", observation: oldWiring }, "EX2300-48P", version));
  assert.deepEqual(changed.files.map(({ name }) => name), [preflight, review]);
  assert.deepEqual(changed.previewBlocks.map(({ file }) => file), [primary, network]);
  assert.ok(changed.issues.some(({ path }) => path === "deployment.observation"));
});

test("EX4000 and EX4100-F VC profiles respect model-specific defaults, copper ranges and RSTP", () => {
  const version = "25.4R1-S1";
  for (const family of ["EX4000", "EX4100-F"]) {
    const suffixes = ["12T", "12P", "24T", "24P", "48T", "48P", ...(family === "EX4000" ? ["8P"] : [])];
    for (const suffix of suffixes) {
      const model = `${family}-${suffix}`;
      const edge = suffix === "8P";
      const last = Number.parseInt(suffix, 10) - 1;
      const settings = { ...planned, ports: `1:${last} access USERS\nae127 trunk USERS,VOICE`, lags: "ae127 active 0:0 1:0" };
      const pending = generate(project(settings, model, version));
      assert.deepEqual(pending.files.map(({ name }) => name), [preflight, review]);
      const cliFiles = Object.fromEntries(pending.previewBlocks.map(({ file, cli }) => [file, cli]));
      assert.match(cliFiles[prep], /member 1 serial-number LAB000000002 role routing-engine/);
      assert.match(cliFiles[primary], /graceful-switchover\nset system commit synchronize\nset protocols layer2-control nonstop-bridging\n$/);
      assert.match(cliFiles[network], /set chassis aggregated-devices ethernet device-count 128\n/);
      assert.match(cliFiles[network], /delete interfaces ge-1\/0\/0 unit 0\nset interfaces ge-1\/0\/0 ether-options 802\.3ad ae127/);
      assert.ok(cliFiles[network].includes(`set interfaces ge-1/0/${last} unit 0 family ethernet-switching`));
      assert.doesNotMatch(cliFiles[network], /vcp-|\/1\//);
      assert.equal(pending.switching?.lag.maxMembers, 8);
      const checklist = pending.files.find(({ name }) => name === review)!.text;
      assert.match(checklist, /SFP\+ 10G[\s\S]*EX-SFP-10GE-DAC-1M/);
      assert.doesNotMatch(checklist, /license Virtual Chassis|SFP28|25G/);
      if (edge) {
        assert.equal(cliFiles[virtualChassisUplinksFile], "request virtual-chassis vc-port set pic-slot 1 port 2 local\nrequest virtual-chassis vc-port set pic-slot 1 port 3 local\n");
        assert.match(checklist, /\| A \| VCP 2 \| VCP 2 \|\n\| B \| VCP 3 \| VCP 3 \|/);
        assert.match(checklist, /cổng mạng PIC 1 số 0 và 1 ngoài đường ghép VCP/);
      } else {
        assert.equal(cliFiles[virtualChassisUplinksFile], undefined);
        assert.match(checklist, /\| A \| VCP 0 \| VCP 0 \|\n\| B \| VCP 1 \| VCP 1 \|/);
      }
      if (family === "EX4000") {
        assert.doesNotMatch(cliFiles[network], /protocols rstp/);
        assert.doesNotMatch(checklist, /uplink PIC 2|show virtual-chassis mode/);
      } else {
        assert.match(cliFiles[network], /set protocols rstp interface ae127[\s\S]*delete protocols rstp interface ge-1\/0\/0/);
        assert.match(checklist, /Giữ trống VCP 2 và 3/);
      }
      const observation = { primaryMember: 1, backupMember: 0, ...(edge ? { uplinkPorts: ["2", "3"] } : {}) } as const;
      const prepped = exportsFor(project({ ...settings, prepReviewed: true }, model, version));
      assert.equal(prepped[virtualChassisUplinksFile], cliFiles[virtualChassisUplinksFile]);
      assert.equal(prepped[primary], undefined);
      const verified = exportsFor(project({ ...settings, observation, reviewed: true }, model, version));
      assert.deepEqual(Object.keys(verified), [preflight, primary, network, review]);
      assert.equal(verified[primary], cliFiles[primary]);
      assert.equal(verified[network], cliFiles[network]);
      const outside = generate(project({ ...settings, ports: `1:${last + 1} access USERS` }, model, version));
      assert.ok(!outside.previewBlocks.some(({ file }) => file === network));
    }
  }
  const wrongUplink = generate(project({ ...planned, vcpPortA: "0", prepReviewed: true }, "EX4000-8P", version));
  assert.ok(wrongUplink.issues.some(({ path }) => path === "deployment.vcpPortA"));
  assert.deepEqual(wrongUplink.previewBlocks, []);
});
