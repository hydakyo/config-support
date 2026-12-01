import assert from "node:assert/strict";
import { test } from "node:test";
import { newDeployment, resetDeploymentReview, type PanosHaInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { planLiveInterfaces, resultWithLiveInterfaces } from "../src/liveInterfaceDesign.ts";
import type { ProjectInput } from "../src/model.ts";
import { panosBranchHaPorts, panosHaLinkPair, panosHaSetupFiles, panosHaVersions, panosWebHaRows, supportsPanosHa } from "../src/panosHa.ts";

const pair: PanosHaInput = {
  kind: "panos-ha", peerHostname: "lab-pan-b", groupId: "7",
  managementA: "192.0.2.11/24", managementB: "192.0.2.12/24", gatewayA: "192.0.2.1", gatewayB: "",
  ha1A: "198.51.100.1/30", ha1BackupA: "198.51.100.6/30", ha2A: "198.51.100.9/30", heartbeatBackup: false,
};
const setup = { ...pair, prepReviewed: true } as const;
const joined = { ...pair, observation: { active: "b" }, reviewed: true } as const;
const readOnly = ["00-preflight-readonly.txt", "review-checklist.md"];
const baseline = ["03-panos-ha-active-baseline.cli", "04-panos-ha-passive-baseline.cli"];
const activeCleanup = "05-panos-ha-active-cleanup.cli";
const activeNetwork = "06-panos-ha-active-network.cli";

function project(deployment = pair, platform: Record<string, string> = {}, model = "PA-1410", version = "11.2.16-h2"): ProjectInput {
  return { device: { vendor: "paloalto", model, version, build: "", hostname: "lab-pan-a" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], deployment, platform };
}

const filesOf = (input: ProjectInput) => generate(input).files.map(({ name }) => name);

test("PAN-OS PA-1400 and PA-3400 HA renders local candidate from independent /30 links", () => {
  assert.equal(panosHaLinkPair("198.51.100.5/30")?.peer, "198.51.100.6");
  assert.equal(panosHaLinkPair("198.51.100.6/30")?.peer, "198.51.100.5");
  assert.equal(panosHaLinkPair("198.51.100.7/30"), undefined);
  assert.equal(panosHaLinkPair("198.51.100.6/31"), undefined);
  assert.deepEqual(filesOf(project()), readOnly);
  assert.ok(generate(project()).issues.some(({ path }) => path === "deployment.prepReviewed"));
  for (const model of ["PA-1410", "PA-1420", "PA-3410", "PA-3420", "PA-3430", "PA-3440"]) {
    const files = generate(project(setup, {}, model)).files;
    assert.deepEqual(files.map(({ name }) => name), [readOnly[0], ...panosHaSetupFiles, readOnly[1]]);
    const [a, b] = files.slice(1, 3).map(({ text }) => text);
    assert.match(a, /^configure\nset deviceconfig system hostname lab-pan-a\nset deviceconfig system type static\nset deviceconfig system ip-address 192\.0\.2\.11 netmask 255\.255\.255\.0 default-gateway 192\.0\.2\.1/m);
    assert.match(b, /hostname lab-pan-b[\s\S]*system ip-address 192\.0\.2\.12 netmask 255\.255\.255\.0 default-gateway 192\.0\.2\.1/);
    assert.match(a, /interface ha1 port ha1-a\n.*ha1 ip-address 198\.51\.100\.1\n.*ha1 netmask 255\.255\.255\.252/);
    assert.match(b, /interface ha1-backup port ha1-b\n.*ha1-backup ip-address 198\.51\.100\.5\n.*ha1-backup netmask 255\.255\.255\.252/);
    assert.match(b, /interface ha2 port hsci\n.*ha2 ip-address 198\.51\.100\.10/);
    assert.match(a, /group peer-ip 198\.51\.100\.2\n.*group peer-ip-backup 198\.51\.100\.5/);
    assert.match(b, /group peer-ip 198\.51\.100\.1\n.*group peer-ip-backup 198\.51\.100\.6/);
    assert.match(a, /device-priority 100[\s\S]*transport udp[\s\S]*ha2-keep-alive action log-only/);
    assert.match(b, /device-priority 110[\s\S]*preemptive no[\s\S]*configuration-synchronization enabled yes/);
    assert.match(b, /heartbeat-backup no/);
    assert.doesNotMatch(a + b, /\n(?:commit|request |delete |validate )|disable-icmp|password|\bHA3\b/);
    assert.match(files[0].text, /^show high-availability interface ha1-backup$/m);
    assert.doesNotMatch(a + b, /^set network interface ethernet/m);
    if (model.startsWith("PA-34")) {
      const checklist = files.at(-1)!.text;
      assert.match(checklist, /HSCI ↔ HSCI · SFP\+ DAC thụ động 10G/);
      assert.match(checklist, /HA1-B khởi động lại cùng dataplane/);
      assert.match(checklist, /front-panel-3400-series/);
      assert.doesNotMatch(checklist, /PA-1400|PA-1420/);
    }
  }
  const heartbeat = generate(project({ ...setup, heartbeatBackup: true })).files[1].text;
  assert.match(heartbeat, /heartbeat-backup yes/);
  assert.doesNotMatch(heartbeat, /disable-icmp|permitted-ip/);
});

test("PA-820 and PA-850 use dedicated copper links and the peer MGT address for HA1 Backup", () => {
  const design: PanosHaInput = { ...pair, ha1BackupA: "", ha2A: "" };
  for (const model of ["PA-820", "PA-850"]) {
    const firmware = "11.1.16-h5";
    const input = project(design, { layer3: "ethernet1/3 203.0.113.2/29 users" }, model, firmware);
    const pending = generate(input);
    assert.deepEqual(pending.files.map(({ name }) => name), readOnly);
    assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline, activeNetwork]);
    const [a, b] = pending.previewBlocks.map(({ cli }) => cli);
    assert.match(a, /ha1 port dedicated-ha1\n.*ha1 ip-address 198\.51\.100\.1\n.*ha1 netmask 255\.255\.255\.252/);
    assert.match(b, /ha1 port dedicated-ha1\n.*ha1 ip-address 198\.51\.100\.2\n.*ha1 netmask 255\.255\.255\.252/);
    for (const [cli, backupPeer] of [[a, "192.0.2.12"], [b, "192.0.2.11"]]) {
      assert.ok(cli.includes("ha1-backup port management\n"));
      assert.ok(cli.includes("ha2 port dedicated-ha2\n"));
      assert.ok(cli.includes(`peer-ip-backup ${backupPeer}\n`));
      assert.match(cli, /heartbeat-backup no\n[\s\S]*state-synchronization transport ethernet\n/);
      assert.doesNotMatch(cli, /(?:ha1-backup|ha2) (?:ip-address|netmask)|ha1-a|ha1-b\b|hsci|^set network interface ethernet|^(?:commit|request |delete )/m);
    }
    const prepared = generate({ ...input, deployment: { ...design, prepReviewed: true } });
    assert.equal(prepared.files.find(({ name }) => name === panosHaSetupFiles[1])?.text, b);
    const checklist = pending.files.find(({ name }) => name === readOnly[1])?.text ?? "";
    assert.match(checklist, /\| HA1 \| HA1 ↔ HA1 · RJ45.*\n\| HA1 Backup \| MGT ↔ MGT.*\n\| HA2 \| HA2 ↔ HA2 · RJ45/);
    assert.doesNotMatch(checklist, /HSCI|HA1-A|HA1-B/);
    assert.equal(pending.files[0].text.includes("show system setting ports-9-12-speed"), model === "PA-850");
    for (const edited of [
      { ...design, ha1A: "192.0.2.21/30" },
      { ...design, heartbeatBackup: true },
    ]) {
      assert.deepEqual(generate({ ...input, deployment: edited }).previewBlocks, []);
    }
    const released = generate({ ...input, platform: { ...input.platform, defaults: "reviewed" },
      deployment: { ...design, observation: { active: "b" }, reviewed: true } });
    assert.match(released.files.find(({ name }) => name === baseline[0])?.text ?? "", /hostname lab-pan-b/);
    assert.ok(released.files.some(({ name }) => name === activeNetwork));
  }
});

test("PA-3200, PA-5200 and PA-5400 show both node candidates immediately with Ethernet HSCI", () => {
  const models = [
    { names: ["PA-3220", "PA-3250", "PA-3260"], versions: ["11.1.16-h5"], cable: "SFP+ DAC thụ động 10G" },
    { names: ["PA-5220"], versions: ["11.1.16-h5", "11.2.16-h2"], cable: "QSFP+ AOC 40G" },
    { names: ["PA-5250", "PA-5260", "PA-5280"], versions: ["11.1.16-h5", "11.2.16-h2"], cable: "QSFP28 AOC 100G" },
    { names: ["PA-5410", "PA-5420", "PA-5430", "PA-5440", "PA-5445"], versions: ["11.1.16-h5", "11.2.16-h2"], cable: "QSFP+ 40G" },
  ];
  for (const { names, versions, cable } of models) {
    for (const model of names) for (const version of versions) {
      const settings = { ...pair, ha2A: "" };
      const draft = project(settings, {}, model, version);
      const result = generate(draft);
      assert.deepEqual(result.files.map(({ name }) => name), readOnly, `${model} ${version}`);
      assert.deepEqual(result.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline]);
      const [a, b] = result.previewBlocks.map(({ cli }) => cli);
      assert.match(a, /ha1 port ha1-a\n.*ha1 ip-address 198\.51\.100\.1/);
      assert.match(b, /ha1-backup port ha1-b\n.*ha1-backup ip-address 198\.51\.100\.5/);
      for (const cli of [a, b]) {
        assert.match(cli, /ha2 port hsci[\s\S]*state-synchronization transport ethernet/);
        assert.doesNotMatch(cli, /ha2 (?:ip-address|netmask)|^set network interface ethernet|^(?:commit|delete |request )/m);
      }
      assert.equal(result.files[0].text.includes("show system ztp status"), cable === "QSFP+ 40G");
      assert.ok(result.files[1].text.includes(`HSCI ↔ HSCI · ${cable} | Ethernet Layer 2`));
      if (cable === "QSFP+ 40G") assert.match(result.files[1].text, /HA1-A ↔ HA1-A · SFP\/SFP\+ 1\/10G/);
      const edited = generate({ ...draft, deployment: { ...settings, ha1BackupA: "198.51.100.13/30" } });
      assert.match(edited.previewBlocks[1].cli, /ha1-backup ip-address 198\.51\.100\.14/);
      assert.equal(generate({ ...draft, deployment: { ...settings, ha1BackupA: "198.51.100.3/30" } }).previewBlocks.length, 0);
      const approved = generate({ ...draft, deployment: { ...settings, prepReviewed: true } });
      assert.deepEqual(approved.files.slice(1, 3).map(({ text }) => text), [a, b]);
    }
  }
});

test("PA-500 previews MGT CLI and a live HA Web UI plan on PAN-OS 12.1", () => {
  const settings = { ...pair, ha1A: "", ha2A: "" };
  const models = [
    ["PA-501", 3, 7], ["PA-505", 3, 7], ["PA-510", 3, 8], ["PA-520", 3, 8], ["PA-520-5G", 5, 8],
    ["PA-540", 3, 8], ["PA-545-POE", 5, 8], ["PA-550", 5, 12], ["PA-555-POE", 5, 8], ["PA-560", 5, 16],
  ] as const;
  for (const [model, first, last] of models) {
    const draft = project(settings, {}, model, "12.1.10-h4");
    const result = generate(draft);
    assert.deepEqual(result.files.map(({ name }) => name), readOnly, model);
    assert.deepEqual(panosBranchHaPorts(result.device!), Array.from({ length: last - first + 1 }, (_, i) => `ethernet1/${first + i}`));
    assert.deepEqual(result.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline]);
    const [a, b] = result.previewBlocks.map(({ cli }) => cli);
    assert.equal(a.match(/^set deviceconfig system /gm)?.length, 3);
    assert.match(b, /hostname lab-pan-b[\s\S]*ip-address 192\.0\.2\.12 /);
    assert.doesNotMatch(a + b, /set deviceconfig high-availability|set network|^(?:delete|commit|request)\b/m);
    const edited = { ...settings, managementB: "192.0.2.17/24", priorityB: "115" };
    const rows = panosWebHaRows(result.device!, edited);
    assert.deepEqual(rows.find(([label]) => label === "Peer HA1 IP Address"), ["Peer HA1 IP Address", "192.0.2.17", "192.0.2.11"]);
    assert.deepEqual(rows.find(([label]) => label === "Device Priority"), ["Device Priority", "100", "115"]);
    const reviewed = generate({ ...draft, deployment: { ...settings, prepReviewed: true } });
    assert.deepEqual(reviewed.files.slice(1, 3).map(({ text }) => text), [a, b]);
    assert.equal(generate({ ...draft, deployment: { ...settings, ha2Port: "ethernet1/1" } }).previewBlocks.length, 0);
    assert.ok(result.files[1].text.includes("| Backup Peer HA1 IP Address | 198.51.100.5 | 198.51.100.6 |"));
  }
  const legacy = project({ ...settings, observation: { active: "b" }, reviewed: true },
    { defaults: "removeFactoryVwire", vwireConfirmed: "yes", layer3: "ethernet1/1 203.0.113.2/29 untrust" }, "PA-560", "12.1.10-h4");
  assert.deepEqual(filesOf(legacy), [readOnly[0], ...baseline, readOnly[1]]);
});

test("PAN-OS 12.1 shows node CLI and the HA plan before export review on PA-400/1400/3400/5400", () => {
  const groups = [
    { models: ["PA-410", "PA-415", "PA-415-5G", "PA-440", "PA-445", "PA-450", "PA-455", "PA-455-5G", "PA-460"],
      ha1: "management", transport: "Ethernet" },
    { models: ["PA-1410", "PA-1420", "PA-3410", "PA-3420", "PA-3430", "PA-3440"], ha1: "HA1-A", transport: "UDP" },
    { models: ["PA-5410", "PA-5420", "PA-5430", "PA-5440", "PA-5445"], ha1: "HA1-A", transport: "Ethernet" },
  ];
  for (const { models, ha1, transport } of groups) for (const model of models) {
    const dedicated = ha1 === "HA1-A";
    const settings = { ...pair, ha1A: dedicated ? pair.ha1A : "", ha2A: transport === "UDP" ? pair.ha2A : "",
      heartbeatBackup: dedicated };
    const draft = project(settings, { dnsPrimary: "203.0.113.53" }, model, "12.1.10-h4");
    const result = generate(draft);
    assert.deepEqual(result.files.map(({ name }) => name), readOnly, model);
    assert.deepEqual(result.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline], model);
    const [a, b, active, passive] = result.previewBlocks.map(({ cli }) => cli);
    for (const cli of [a, b]) {
      assert.equal(cli.match(/^set deviceconfig system /gm)?.length, 3);
      assert.doesNotMatch(cli, /high-availability|^set network |^(?:delete|commit|request)\b/m);
    }
    assert.match(active, /dns-setting servers primary 203\.0\.113\.53/);
    assert.doesNotMatch(active + passive, /hostname lab-pan-/);
    const rows = new Map(panosWebHaRows(result.device!, settings).map(([label, left, right]) => [label, [left, right]]));
    assert.deepEqual(rows.get("Control Link (HA1) · Port"), [ha1, ha1]);
    assert.deepEqual(rows.get("Peer HA1 IP Address"), dedicated ? ["198.51.100.2", "198.51.100.1"] : ["192.0.2.12", "192.0.2.11"]);
    assert.deepEqual(rows.get("Data Link (HA2) · Transport"), [transport, transport]);
    assert.deepEqual(rows.get("Data Link (HA2) · IP Address"), transport === "UDP" ? ["198.51.100.9", "198.51.100.10"] : undefined);
    assert.deepEqual(rows.get("Heartbeat Backup"), dedicated ? ["Enabled", "Enabled"] : ["Disabled", "Disabled"]);
    assert.doesNotMatch(result.files[0].text, /show high-availability (?:interface|ha2_keepalive|state-synchronization)/);
    const prepared = generate({ ...draft, deployment: { ...settings, prepReviewed: true } });
    assert.deepEqual(prepared.files.slice(1, 3).map(({ text }) => text), [a, b]);
    const invalid = generate({ ...draft, deployment: { ...settings, priorityB: "256" } });
    assert.equal(invalid.previewBlocks.length, 0, model);
  }
});

test("PAN-OS HA blocks malformed/overlapping addressing and unsupported targets", () => {
  const cases = [
    { patch: { peerHostname: "LAB-PAN-A" }, field: "peerHostname" },
    { patch: { groupId: "64" }, field: "groupId" },
    { patch: { groupId: "7\ncommit" }, field: "groupId" },
    { patch: { ha1BackupA: "198.51.100.2/30" }, field: "ha1BackupA" },
    { patch: { ha2A: "192.0.2.21/30" }, field: "ha2A" },
    { patch: { managementB: "192.0.2.11/24" }, field: "managementB" },
    { patch: { managementB: "192.0.2.12/25" }, field: "managementB" },
    { patch: { gatewayB: "192.0.2.11" }, field: "managementB" },
    { patch: { gatewayA: "192.0.2.255" }, field: "gatewayA" },
    { patch: { managementB: "203.0.113.10/24" }, field: "gatewayB" },
    { patch: { ha2A: "198.51.100.9/30\n set bogus" }, field: "ha2A" },
  ];
  for (const { patch, field } of cases) {
    const result = generate(project({ ...setup, ...patch }));
    assert.ok(result.issues.some(({ path }) => path === `deployment.${field}`), field);
    assert.deepEqual(result.files.map(({ name }) => name), readOnly);
    assert.deepEqual(result.previewBlocks, []);
  }
  for (const target of [project(setup, {}, "PA-820", "11.1.16-h2"), project(setup, {}, "PA-1420", "12.1.5"),
    project(setup, {}, "PA-440", "11.2.15"), project(setup, {}, "PA-3410", "11.2.15"),
    project(setup, {}, "PA-3220", "11.2.16-h2"), project(setup, {}, "PA-5220", "11.2.15")]) {
    const result = generate(target);
    assert.ok(result.issues.some(({ path }) => path === (result.device ? "deployment.kind" : "device.build")));
    assert.ok(!result.files.some(({ name }) => name.endsWith(".cli")));
    assert.deepEqual(result.previewBlocks, []);
  }
});

test("PAN-OS HA previews node setup and role baselines without assuming the Active hostname", () => {
  const design = { dnsPrimary: "203.0.113.53", layer3: "ethernet1/3 203.0.113.2/29 users" };
  const pending = generate(project(pair, design));
  assert.deepEqual(pending.files.map(({ name }) => name), readOnly);
  assert.deepEqual(pending.blocks, []);
  assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline, activeNetwork]);
  const preview = Object.fromEntries(pending.previewBlocks.map(({ file, cli }) => [file, cli]));
  const prepared = generate(project(setup, design));
  for (const file of panosHaSetupFiles) {
    assert.equal(preview[file], prepared.files.find(({ name }) => name === file)?.text);
  }
  assert.match(preview[baseline[0]], /password-complexity minimum-length 14[\s\S]*dns-setting servers primary 203\.0\.113\.53/);
  assert.doesNotMatch(preview[baseline[1]], /password-complexity/);
  assert.doesNotMatch(preview[baseline[0]] + preview[baseline[1]], /hostname lab-pan-/);
  const released = generate(project(joined, { ...design, defaults: "reviewed" }));
  assert.equal(released.files.find(({ name }) => name === activeNetwork)?.text, preview[activeNetwork]);
  assert.equal(released.files.find(({ name }) => name === baseline[0])?.text.replace("set deviceconfig system hostname lab-pan-b\n", ""), preview[baseline[0]]);
  const overlap = generate(project(pair, { ...design, layer3: "ethernet1/3 198.51.100.2/30 users" }));
  assert.ok(overlap.previewBlocks.every(({ file }) => file !== activeNetwork));
  const cleanup = generate(project(pair, { ...design, defaults: "removeFactoryVwire" }));
  assert.equal(cleanup.previewBlocks.find(({ file }) => file === activeNetwork)?.cli, preview[activeNetwork]);
  assert.ok(cleanup.previewBlocks.every(({ file }) => file !== activeCleanup));
});

test("PA-400 profiles assign supported RJ45 ports for direct HA1 Backup and HA2", () => {
  const branch = { ...pair, ha1A: "", ha2A: "" };
  for (const [model, last] of Object.entries({
    "PA-410": 7, "PA-415": 5, "PA-415-5G": 4, "PA-440": 8, "PA-445": 5, "PA-450": 8, "PA-455": 4, "PA-455-5G": 4, "PA-460": 8,
  })) {
    const input = project({ ...branch, prepReviewed: true }, {}, model);
    const { device, files, issues } = generate(input);
    assert.deepEqual(panosBranchHaPorts(device!), Array.from({ length: last - 2 }, (_, index) => `ethernet1/${index + 3}`), model);
    assert.deepEqual(files.map(({ name }) => name), [readOnly[0], ...panosHaSetupFiles, readOnly[1]]);
    assert.ok(issues.every(({ path }) => path === "deployment.observation"));
    const [a, b] = files.slice(1, 3).map(({ text }) => text);
    const backup = `ethernet1/${last - 1}`;
    const data = `ethernet1/${last}`;
    assert.ok(a.includes(`set network interface ethernet ${backup} ha\nset network interface ethernet ${data} ha\nset deviceconfig high-availability interface ha1 port management`));
    assert.ok(a.includes(`interface ha1-backup port ${backup}\nset deviceconfig high-availability interface ha1-backup ip-address 198.51.100.6`));
    assert.ok(b.includes(`interface ha1-backup port ${backup}\nset deviceconfig high-availability interface ha1-backup ip-address 198.51.100.5`));
    assert.ok(a.includes(`interface ha2 port ${data}\n`));
    assert.match(a, /peer-ip 192\.0\.2\.12\n.*peer-ip-backup 198\.51\.100\.5/);
    assert.match(b, /peer-ip 192\.0\.2\.11\n.*peer-ip-backup 198\.51\.100\.6/);
    assert.match(a, /heartbeat-backup no\n.*transport ethernet/);
    assert.doesNotMatch(a + b, /interface ha(?:1|2) (?:ip-address|netmask)|service disable-|permitted-ip|\n(?:commit|request |delete )/);
    assert.match(files.at(-1)!.text, /HA1 \| MGT ↔ MGT qua mạng OOB/);
    assert.ok(files.at(-1)!.text.includes(`${data} ↔ ${data} · RJ45 | Ethernet Layer 2`));
  }
  for (const patch of [{ ha1BackupA: "192.0.2.21/30" }, { ha1BackupA: "" }, { heartbeatBackup: true }]) {
    assert.deepEqual(filesOf(project({ ...branch, prepReviewed: true, ...patch }, {}, "PA-440")), readOnly);
  }
});

test("PAN-OS 11.1.16-h5 physical pairs preview both nodes on model-specific ports before role verification", () => {
  const version = "11.1.16-h5";
  const branchModels = ["PA-410", "PA-415", "PA-415-5G", "PA-440", "PA-445", "PA-450", "PA-455", "PA-460"];
  const dedicatedModels = ["PA-1410", "PA-1420", "PA-3410", "PA-3420", "PA-3430", "PA-3440"];
  for (const model of [...branchModels, ...dedicatedModels]) {
    const branch = branchModels.includes(model);
    const design = { ...pair, ha1A: branch ? "" : pair.ha1A, ha2A: "" };
    const input = project(design, {}, model, version);
    const result = generate(input);
    assert.deepEqual(result.files.map(({ name }) => name), readOnly, model);
    assert.deepEqual(result.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baseline], model);
    const [a, b] = result.previewBlocks.map(({ cli }) => cli);
    assert.match(a, /system hostname lab-pan-a/);
    assert.match(b, /system hostname lab-pan-b/);
    for (const cli of [a, b]) {
      assert.match(cli, /state-synchronization transport ethernet/);
      assert.doesNotMatch(cli, /interface ha2 (?:ip-address|netmask)|^commit$/m);
      if (branch) {
        const ports = panosBranchHaPorts(result.device!);
        assert.match(cli, /interface ha1 port management/);
        assert.ok(cli.includes(`interface ha1-backup port ${ports.at(-2)}\n`));
        assert.ok(cli.includes(`interface ha2 port ${ports.at(-1)}\n`));
      } else {
        assert.match(cli, /interface ha1 port ha1-a[\s\S]*interface ha1-backup port ha1-b[\s\S]*interface ha2 port hsci/);
        assert.doesNotMatch(cli, /set network interface ethernet/);
      }
    }
    const prepared = generate({ ...input, deployment: { ...design, prepReviewed: true } });
    assert.deepEqual(prepared.files.slice(1, 3).map(({ text }) => text), [a, b], model);
    assert.equal(prepared.files.some(({ name }) => baseline.includes(name)), false);
  }
  const only112 = generate(project(pair, {}, "PA-455-5G")).device!;
  assert.ok(!panosHaVersions(only112).includes(version));
  assert.equal(supportsPanosHa({ ...only112, version }), false);
  assert.deepEqual(generate(project(pair, {}, "PA-440", "11.1.16-h1")).previewBlocks, []);
});

test("PA-400 custom HA ports stay editable in drafts and block setup on conflicts with the network design", () => {
  const branch = { ...setup, ha1A: "", ha2A: "", ha1BackupPort: "ethernet1/3", ha2Port: "ethernet1/5" };
  const input = project(branch, {}, "PA-445");
  const prepared = generate(input);
  assert.ok(prepared.previewBlocks.find(({ file }) => file === panosHaSetupFiles[0])?.cli.includes("interface ha1-backup port ethernet1/3"));
  assert.ok(prepared.previewBlocks.find(({ file }) => file === panosHaSetupFiles[1])?.cli.includes("interface ha2 port ethernet1/5"));
  assert.doesNotMatch(prepared.files[0].text, /show interface ethernet1\/[78]/);
  const draft = readDraft(serializeDraft(input)).deployment as PanosHaInput;
  assert.equal(draft.ha1BackupPort, branch.ha1BackupPort);
  assert.equal(draft.ha2Port, branch.ha2Port);
  assert.equal(draft.prepReviewed, undefined);
  for (const port of ["ethernet1/1", "ethernet1/2", "ethernet1/6", "ethernet1/99", "ethernet1/3", "", "ethernet1/7\ncommit"]) {
    const result = generate(project({ ...branch, ha2Port: port }, {}, "PA-445"));
    assert.ok(result.issues.some(({ path }) => path === "deployment.ha2Port"), port);
    assert.deepEqual(result.files.map(({ name }) => name), readOnly);
  }
  const conflictingFields: Record<string, string>[] = [
    { layer3: "ethernet1/3 - -" }, { aggregate: "ae1 active ethernet1/3,ethernet1/4 - -" },
    { subinterfaces: "ethernet1/3 20 203.0.113.2/29 user" },
  ];
  for (const fields of conflictingFields) {
    const result = generate(project(branch, fields, "PA-445"));
    assert.ok(result.issues.some(({ path }) => path === "deployment.ha1BackupPort"));
    assert.ok(result.previewBlocks.every(({ file }) => !panosHaSetupFiles.some((setupFile) => setupFile === file)));
  }
  const values = { "panos-rows": [{ kind: "aggregate", key: 0, name: "ae1", members: ["ethernet1/3", "ethernet1/4"],
    mode: "active", addressMode: "none", cidr: "", zone: "" }] };
  const live = planLiveInterfaces(input, prepared, values);
  const blocked = resultWithLiveInterfaces(input, prepared, live);
  for (const name of panosHaSetupFiles) {
    assert.ok(blocked.previewBlocks.every(({ file }) => file !== name));
    assert.ok(blocked.files.every((file) => file.name !== name));
  }
  assert.ok(blocked.issues.some(({ path }) => path === "livePanosRows.1"));
});

test("PA-400 HA reserves both HA data ports throughout shared network and leaves standalone port use available", () => {
  const ready = { ...joined, ha1A: "", ha2A: "" };
  const design = { defaults: "reviewed", layer3: "ethernet1/6 203.0.113.2/29 users" };
  assert.ok(filesOf(project(ready, design, "PA-440")).includes(activeNetwork));
  for (const port of ["ethernet1/7", "ethernet1/8"]) {
    for (const platform of [
      { ...design, layer3: `${port} 203.0.113.2/29 users` },
      { ...design, aggregate: `ae1 active ethernet1/3,${port} - -` },
      { ...design, layer3: `${port} - -`, subinterfaces: `${port} 20 203.0.113.1/24 users` },
    ]) {
      const target = project(ready, platform, "PA-440");
      assert.ok(!filesOf(target).includes(activeNetwork));
      assert.ok(filesOf({ ...target, deployment: undefined }).includes("02-interfaces.cli"));
    }
  }
  assert.deepEqual(filesOf(readDraft(serializeDraft(project(ready, design, "PA-440")))), readOnly);
});

test("PAN-OS HA separates node baselines, Active cleanup and Active network with a sync check between stages", () => {
  const platform = { dnsPrimary: "203.0.113.53", defaults: "removeFactoryVwire", vwireConfirmed: "yes",
    layer3: "ethernet1/1 203.0.113.2/29 untrust", aggregate: "ae1 active ethernet1/3,ethernet1/4 - -",
    subinterfaces: "ae1 100 203.0.113.129/25 users" };
  assert.deepEqual(filesOf(project({ ...joined, reviewed: undefined }, platform)), readOnly);
  const cleanup = generate(project(joined, platform));
  assert.deepEqual(cleanup.files.map(({ name }) => name), [readOnly[0], ...baseline, activeCleanup, readOnly[1]]);
  assert.match(cleanup.files[1].text, /hostname lab-pan-b[\s\S]*password-complexity minimum-length 14[\s\S]*dns-setting servers primary 203\.0\.113\.53/);
  assert.match(cleanup.files[2].text, /hostname lab-pan-a[\s\S]*dns-setting servers primary 203\.0\.113\.53/);
  assert.doesNotMatch(cleanup.files[2].text, /password-complexity/);
  assert.doesNotMatch(cleanup.files[1].text + cleanup.files[2].text, /high-availability|ip-address.*netmask/);
  assert.match(cleanup.files[3].text, /^configure\ndelete rulebase security rules rule1[\s\S]*delete network interface ethernet ethernet1\/2\nexit\n$/);
  assert.ok(cleanup.issues.some(({ path }) => path === "platform.defaults"));
  const result = generate(project(joined, { ...platform, defaults: "reviewed", vwireConfirmed: "" }));
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.files.map(({ name }) => name), [readOnly[0], ...baseline, activeNetwork, readOnly[1]]);
  const network = result.files[3];
  assert.match(network.detail!, /Active đã đọc là lab-pan-b/);
  assert.match(network.text, /^configure\nset network interface ethernet ethernet1\/1 layer3/);
  assert.match(network.text, /aggregate-ethernet ae1 layer3 units ae1\.100 tag 100/);
  assert.doesNotMatch(network.text, /\n(?:commit|request |validate |delete )|set deviceconfig|\nconfigure\n/);
  assert.doesNotMatch(result.files[0].text, /sync-to-remote|\bdelete\b|\bcommit\b/);
  assert.match(result.files.at(-1)!.text, /port-channel riêng ở switch cho từng firewall/);
  const unconfirmed = generate(project(joined, { ...platform, vwireConfirmed: "" }));
  assert.deepEqual(unconfirmed.files.map(({ name }) => name), [readOnly[0], ...baseline, readOnly[1]]);
  assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.vwireConfirmed"));
  const overlap = project(joined, { ...platform, defaults: "reviewed", layer3: "ethernet1/1 198.51.100.2/24 untrust" });
  assert.ok(generate(overlap).issues.some(({ path, line }) => path === "platform.layer3" && line === 1));
  assert.ok(!filesOf(overlap).includes(activeNetwork));
  for (const host of ["192.0.2.11", "192.0.2.12", "192.0.2.1"]) {
    const collision = project(joined, { defaults: "reviewed", layer3: `ethernet1/3 ${host}/24 users` });
    assert.ok(generate(collision).issues.some(({ path, severity, message }) =>
      path === "platform.layer3" && severity === "error" && /trùng IP MGT hoặc gateway/.test(message)));
    assert.ok(!filesOf(collision).includes(activeNetwork));
  }
  const managementOverlap = project(joined, { defaults: "reviewed", layer3: "ethernet1/3 192.0.2.31/24 users" });
  assert.ok(generate(managementOverlap).issues.some(({ severity }) => severity === "warning"));
  assert.ok(filesOf(managementOverlap).includes(activeNetwork));
});

test("PAN-OS HA draft keeps plan and invalidates hardware and candidate confirmations", () => {
  assert.equal(newDeployment("panos-ha").kind, "panos-ha");
  const input = project({ ...joined, prepReviewed: true }, { layer3: "ethernet1/5 203.0.113.1/24 users", defaults: "reviewed" });
  const json = serializeDraft(input);
  assert.doesNotMatch(json, /observation|reviewed|prepReviewed|\"active\": ?\"b\"/);
  const edited = JSON.parse(json);
  assert.equal(edited.version, 2);
  Object.assign(edited.project.deployment, { observation: { active: "b" }, prepReviewed: true, reviewed: true });
  const restored = readDraft(JSON.stringify(edited));
  assert.deepEqual(restored.deployment, pair);
  assert.deepEqual(restored.platform, { layer3: "ethernet1/5 203.0.113.1/24 users" });
  assert.deepEqual(filesOf(restored), readOnly);
  const reset = resetDeploymentReview(input.deployment);
  assert.equal(reset?.kind === "panos-ha" && reset.observation, undefined);
  assert.equal(reset?.kind === "panos-ha" && reset.prepReviewed, undefined);
});
