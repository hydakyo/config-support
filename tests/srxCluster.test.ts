import assert from "node:assert/strict";
import { test } from "node:test";
import { resetDeploymentReview, type SrxClusterInput } from "../src/deployment.ts";
import { readWorkspaceDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { srx } from "../src/platforms/srx.ts";
import { srxClusterFiles, srxClusterHardware, srxClusterObservationKey, srxClusterPreparationCommands,
  supportsSrxCluster, updateSrxClusterFactoryCapture } from "../src/srxCluster.ts";
import { srxFactoryKey, type SrxClusterFactoryObservation } from "../src/srxFactoryObservation.ts";

const settings: SrxClusterInput = {
  kind: "srx-chassis-cluster", peerHostname: "lab-ha-b", clusterId: "17", fabricPort: "2", managementA: "192.0.2.10/24",
  managementB: "192.0.2.11/24", priorityA: "200", priorityB: "100", ports: "reth0 3 4 198.51.100.1/24\nreth5 4 3", vlans: "reth5 50 203.0.113.1/24",
};
const main = srx.devices.find(({ model }) => model === "SRX345")!;
const input: ProjectInput = {
  device: { hostname: "lab-ha-a", vendor: main.vendor, model: main.model, version: main.version, build: main.build },
  profile: "standard", baseline: {}, platform: { ntpPrimary: "192.0.2.123", dnsPrimary: "192.0.2.53" },
  physical: [], aggregates: [], vlans: [], deployment: settings,
};
const run = (deployment: SrxClusterInput = settings) => generate({ ...input, deployment });
const preview = (result: ReturnType<typeof generate>, file: string) => result.previewBlocks.find((block) => block.file === file)?.cli;
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;
const { nodeA, nodeB, baseline, reth } = srxClusterFiles;

test("SRX cluster emits only the scoped factory deletes from each matched node and clashes block node ID export", () => {
  const design = { ...settings, ports: "reth0 3-4 4+6 198.51.100.1/24", vlans: "" };
  const review = run(design).srxClusterFactoryReview;
  assert.ok(review);
  const [a, b] = review.nodes;
  assert.deepEqual(a.target.ports, ["ge-0/0/1", "ge-0/0/2", "ge-0/0/3", "ge-0/0/4"]);
  assert.deepEqual(b.target.ports, ["ge-0/0/1", "ge-0/0/2", "ge-0/0/4", "ge-0/0/6"]);
  assert.deepEqual(a.manualPorts, ["fxp0"]);

  function reading(node: typeof a, serial: string, member: string): SrxClusterFactoryObservation {
    return { targetKey: srxFactoryKey(main, node.target), serial, junos: "24.4R2-S5.6", aeCount: 0,
      ports: Object.fromEntries(node.target.ports.map((port) => [port, port === member ? "factory-trust" : "empty"])) };
  }
  const readA = reading(a, "CZ0000AB0001", "ge-0/0/3");
  const readB = reading(b, "CZ0000AB0002", "ge-0/0/6");
  const capture = (read: SrxClusterFactoryObservation) => ({ targetKey: read.targetKey, reading: read });
  const cleanupA = srxClusterFiles.cleanupA;
  const cleanupB = srxClusterFiles.cleanupB;
  const inProgress = run({ ...design, factoryPreparation: { a: capture(readA) } });
  assert.equal(preview(inProgress, nodeA), undefined);
  assert.equal(preview(inProgress, nodeB), undefined);
  assert.equal(preview(inProgress, cleanupA), undefined);
  assert.match(preview(inProgress, baseline) ?? "", /set interfaces fab1/);
  for (const badB of [{ ...readB, serial: readA.serial }, { ...readB, junos: "24.4R2-S5.7" },
    { ...readB, targetKey: readA.targetKey }]) {
    const contradicted = run({ ...design, prepared: true, factoryPreparation: { a: capture(readA), b: capture(badB) } });
    assert.equal(preview(contradicted, cleanupA), undefined);
    assert.equal(file(contradicted, nodeA), undefined);
    assert.equal(preview(contradicted, nodeB), undefined);
  }

  const withCleanup = run({ ...design, prepared: true, factoryPreparation: { a: capture(readA), b: capture(readB) } });
  assert.equal(file(withCleanup, nodeA), undefined);
  assert.equal(file(withCleanup, nodeB), undefined);
  assert.equal(preview(withCleanup, nodeA), undefined);
  assert.equal(preview(withCleanup, nodeB), undefined);
  assert.equal(file(withCleanup, cleanupA), "delete interfaces ge-0/0/3 unit 0\n");
  assert.equal(file(withCleanup, cleanupB), "delete interfaces ge-0/0/6 unit 0\n");
  assert.equal(preview(withCleanup, cleanupB), file(withCleanup, cleanupB));
  assert.match(file(withCleanup, "review-checklist.md") ?? "", /CZ0000AB0002.*00-srx-factory-b\.cli/);

  const cleanA = capture(reading(a, readA.serial, ""));
  const cleanB = capture(reading(b, readB.serial, ""));
  const rejected = run({ ...design, prepared: true, factoryPreparation: { a: cleanA, b: { targetKey: readB.targetKey, serial: readB.serial } } });
  assert.equal(rejected.srxClusterFactoryReview?.blocksSetup, true);
  assert.equal(file(rejected, nodeA), undefined);
  assert.equal(preview(rejected, cleanupA), undefined);
  const ready = run({ ...design, prepared: true, factoryPreparation: { a: cleanA, b: cleanB } });
  assert.equal(ready.srxClusterFactoryReview, undefined);
  assert.equal(preview(ready, cleanupA), undefined);
  assert.match(file(ready, nodeA) ?? "", /cluster-id 17 node 0/);

  const changed = run({ ...design, ports: "reth0 3+5 4+6 198.51.100.1/24", factoryPreparation: { a: capture(readA), b: capture(readB) } });
  assert.equal(changed.srxClusterFactoryReview?.nodes[0].reading, undefined);
  assert.equal(preview(changed, cleanupA), undefined);
  assert.equal(preview(changed, cleanupB), undefined);
});

test("SRX cluster uses the exact onboard GE ports and node B FPC mapping of each supported model", () => {
  for (const [model, nodeBSlot, managementPhysical, eligible] of [
    ["SRX300", 1, "0/0", ["2", "3", "4", "5", "6", "7"]],
    ["SRX320", 3, "0/0", ["2", "3", "4", "5", "6", "7"]],
    ["SRX340", 5, "MGMT", ["0", ...Array.from({ length: 14 }, (_, n) => String(n + 2))]],
    ["SRX345", 5, "MGMT", ["0", ...Array.from({ length: 14 }, (_, n) => String(n + 2))]],
  ] as const) {
    const device = srx.devices.find((entry) => entry.model === model)!;
    assert.equal(supportsSrxCluster(device), true);
    const hardware = srxClusterHardware(device);
    assert.equal(hardware.nodeBSlot, nodeBSlot);
    assert.equal(hardware.managementPhysical, managementPhysical);
    assert.deepEqual(hardware.ports.map(({ id }) => id), eligible);
    const generated = generate({ ...input, device: { ...input.device, model } });
    assert.match(preview(generated, baseline) ?? "", new RegExp(`^set interfaces fab1 fabric-options member-interfaces ge-${nodeBSlot}/0/2$`, "m"));
    assert.match(preview(generated, reth) ?? "", new RegExp(`^set interfaces ge-${nodeBSlot}/0/4 gigether-options redundant-parent reth0$`, "m"));
  }
  assert.equal(supportsSrxCluster({ ...main, version: "24.4R2-S4" }), false);
  assert.equal(supportsSrxCluster({ ...main, model: "SRX380" }), false);
  assert.equal(supportsSrxCluster({ ...main, build: "155" }), false);
  assert.equal(supportsSrxCluster(undefined), false);
});

test("valid SRX HA settings immediately show distinct node commands, shared baseline, and disabled reth units", () => {
  const generated = run();
  assert.equal(preview(generated, nodeA), "set chassis cluster cluster-id 17 node 0\n");
  assert.equal(preview(generated, nodeB), "set chassis cluster cluster-id 17 node 1\n");
  const shared = preview(generated, baseline) ?? "";
  assert.match(shared, /set groups node0 system host-name lab-ha-a\nset groups node0 interfaces fxp0 unit 0 family inet address 192\.0\.2\.10\/24/);
  assert.match(shared, /set groups node1 system host-name lab-ha-b\nset groups node1 interfaces fxp0 unit 0 family inet address 192\.0\.2\.11\/24/);
  assert.match(shared, /^set apply-groups "\$\{node\}"$/m);
  assert.match(shared, /^set interfaces fab0 fabric-options member-interfaces ge-0\/0\/2$/m);
  assert.match(shared, /^set chassis cluster redundancy-group 0 node 0 priority 200\nset chassis cluster redundancy-group 0 node 1 priority 100$/m);
  assert.match(shared, /^set system ntp server 192\.0\.2\.123 prefer\nset system name-server 192\.0\.2\.53$/m);
  assert.doesNotMatch(shared, /redundancy-group 1|reth-count|backup-router|static route|set system services/);
  const network = preview(generated, reth) ?? "";
  assert.match(network, /^set chassis cluster reth-count 6\nset chassis cluster redundancy-group 1 node 0 priority 200\nset chassis cluster redundancy-group 1 node 1 priority 100\n/);
  assert.match(network, /reth0 unit 0 disable\nset interfaces reth0 unit 0 family inet address 198\.51\.100\.1\/24/);
  assert.match(network, /reth5 vlan-tagging\nset interfaces reth5 unit 50 vlan-id 50\nset interfaces reth5 unit 50 disable\nset interfaces reth5 unit 50 family inet address 203\.0\.113\.1\/24/);
  assert.doesNotMatch(network, /\blacp\b|control-interface|preempt|interface-monitor|^delete |^commit\b|security (zones|policies)/m);
  assert.deepEqual(generated.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
  const checklist = file(generated, "review-checklist.md") ?? "";
  assert.match(checklist, /\| HA-CTRL \|[\s\S]*\| HA-FAB \|[\s\S]*\| OOB-A \|[\s\S]*\| DATA-A0 \|/);
  assert.match(checklist, /DHCP server[\s\S]*system host-name[\s\S]*Chỉ nối cáp OOB sau khi đã xác nhận IP đúng/);
  assert.doesNotMatch(checklist, /delete interfaces [^\n]+ disable/);
});

test("SRX builds a reth LACP group from each node's port ranges and keeps VLAN activation staged", () => {
  const deployment = { ...settings, ports: "reth0 3-4+7 3+5-7", vlans: "reth0 20 198.51.100.1/24" };
  for (const [model, nodeBSlot] of [["SRX300", 1], ["SRX320", 3], ["SRX340", 5], ["SRX345", 5]] as const) {
    const result = generate({ ...input, device: { ...input.device, model }, deployment });
    const cli = preview(result, reth) ?? "";
    const expectedChildren = ["ge-0/0/3", "ge-0/0/4", "ge-0/0/7", ...[3, 5, 6, 7].map((port) => `ge-${nodeBSlot}/0/${port}`)];
    const children = [...cli.matchAll(/^set interfaces (\S+) gigether-options redundant-parent reth0$/gm)].map((match) => match[1]);
    assert.deepEqual(children.sort(), expectedChildren.sort(), model);
    assert.match(cli, /^set interfaces reth0 redundant-ether-options lacp active$/m, model);
    assert.match(cli, /^set interfaces reth0 unit 20 disable$/m, model);
    assert.doesNotMatch(cli, /\b802\.3ad\b|^set chassis aggregated-devices|^delete |^commit\b/m, model);
    assert.equal(file(result, reth), undefined, model);

    const preflight = file(result, "00-preflight-readonly.txt") ?? "";
    assert.match(preflight, /^show lacp interfaces reth0 \| no-more$/m, model);
    const count = preflight.split("\n").find((line) => line.includes("ge-0/0/1")) ?? "";
    assert.match(count, /ge-0\/0\/3\|ge-0\/0\/4\|ge-0\/0\/5\|ge-0\/0\/6\|ge-0\/0\/7/, model);
    const checklist = file(result, "review-checklist.md") ?? "";
    assert.match(checklist, /^\| DATA-A0\.3 \|[^\n]*ge-0\/0\/7[^\n]*LAG A · reth0/m, model);
    assert.match(checklist, new RegExp(`^\\| DATA-B0\\.4 \\|[^\\n]*ge-${nodeBSlot}/0/7[^\\n]*LAG B · reth0`, "m"), model);
  }
});

test("SRX cluster releases files in stages and binds joined evidence to hardware and transport", () => {
  const prepared = { ...settings, prepared: true as const };
  const staged = run(prepared);
  assert.equal(file(staged, nodeA), preview(staged, nodeA));
  assert.equal(file(staged, nodeB), preview(staged, nodeB));
  assert.equal(file(staged, baseline), undefined);
  assert.equal(file(staged, reth), undefined);
  const key = srxClusterObservationKey(main, input.device.hostname, prepared);
  const observation = { key, clusterId: 17, primary: 1 as const };
  const joined = run({ ...prepared, observation });
  assert.equal(file(joined, baseline), preview(joined, baseline));
  assert.equal(file(joined, nodeA), undefined);
  assert.equal(file(joined, nodeB), undefined);
  assert.equal(preview(joined, nodeA), undefined);
  assert.equal(preview(joined, nodeB), undefined);
  assert.equal(file(joined, reth), undefined);
  assert.match(file(joined, "review-checklist.md") ?? "", /console node B đang giữ RG0 Primary/);
  const ready = { ...prepared, observation, fabricReviewed: true as const };
  assert.equal(file(run(ready), reth), preview(joined, reth));
  assert.equal(file(run({ ...ready, prepared: undefined }), baseline), undefined);
  assert.equal(file(run({ ...ready, fabricPort: "5" }), baseline), undefined);
  const priorityEdit = run({ ...ready, priorityB: "240", fabricReviewed: undefined });
  assert.equal(file(priorityEdit, reth), undefined);
  assert.match(file(priorityEdit, baseline) ?? "", /redundancy-group 0 node 1 priority 240/);
  assert.equal(file(run({ ...ready, observation: { ...observation, clusterId: 18 } }), reth), undefined);
  assert.equal(file(generate({ ...input, device: { ...input.device, model: "SRX340" }, deployment: ready }), baseline), undefined);
});

test("SRX setup stays hidden after a joined pair is parked or renamed and returns on fresh clean standalone proof from both nodes", () => {
  const observation = { key: srxClusterObservationKey(main, input.device.hostname, settings), clusterId: 17, primary: 1 as const };
  const joined = { ...settings, prepared: true as const, observation };
  const parked = resetDeploymentReview(joined);
  assert.ok(parked?.kind === "srx-chassis-cluster");
  assert.equal(parked.observation, undefined);
  assert.equal(parked.setupReadRequired, true);
  const draft = serializeDraft({ ...input, deployment: parked });
  assert.doesNotMatch(draft, /setupReadRequired/);
  const reopened = readWorkspaceDraft(draft).project.deployment;
  assert.ok(reopened?.kind === "srx-chassis-cluster");
  assert.equal(reopened.setupReadRequired, undefined);
  for (const device of srx.devices) {
    const target = { ...input.device, hostname: "lab-renamed", model: device.model };
    const generateForTarget = (deployment: SrxClusterInput) => generate({ ...input, device: target, deployment });
    const current = generateForTarget(parked);
    assert.equal(preview(current, nodeA), undefined);
    assert.match(preview(current, baseline) ?? "", /set groups node0 system host-name lab-renamed/);
    assert.match(preview(current, reth) ?? "", /set interfaces reth0/);
    const review = current.srxClusterFactoryReview!;
    function clean(side: "a" | "b", serial: string) {
      const node = review.nodes[side === "a" ? 0 : 1];
      const targetKey = node.targetKey;
      const ports = Object.fromEntries(node.target.ports.map((port) => [port, "empty" as const]));
      return { targetKey, reading: { targetKey, serial, junos: "24.4R2-S5.6", aeCount: 0, ports } };
    }
    const first = updateSrxClusterFactoryCapture(parked, review, "a", clean("a", "CZ0000AB0001"));
    const partial = generateForTarget(first);
    assert.equal(preview(partial, nodeA), undefined);
    const second = clean("b", "CZ0000AB0002");
    const matching = updateSrxClusterFactoryCapture(first, partial.srxClusterFactoryReview!, "b", second);
    assert.equal(matching.setupReadRequired, undefined);
    const recovered = generateForTarget(matching);
    assert.equal(preview(recovered, nodeA), preview(run(), nodeA));
    assert.equal(preview(recovered, nodeB), preview(run(), nodeB));
    assert.equal(file(recovered, nodeA), undefined);
    for (const capture of [undefined, { ...second, targetKey: "stale" }, clean("b", "CZ0000AB0001"),
      { ...second, reading: { ...second.reading, ports: {} } }]) {
      const incomplete = updateSrxClusterFactoryCapture(first, partial.srxClusterFactoryReview!, "b", capture);
      assert.equal(incomplete.setupReadRequired, true);
      assert.equal(preview(generateForTarget(incomplete), nodeB), undefined);
    }
  }
});

test("SRX cluster withholds incomplete baseline CLI independently of reth and HA transport", () => {
  for (const key of ["ntpSecondary", "dnsPrimary"]) {
    const bad = generate({ ...input, platform: { ...input.platform, [key]: "wrong-address" } });
    assert.equal(preview(bad, baseline), undefined);
    assert.equal(file(bad, baseline), undefined);
    assert.equal(preview(bad, reth), preview(run(), reth));
    assert.equal(preview(bad, nodeA), preview(run(), nodeA));
  }
});

test("SRX preparation count reads cover reserved and selected interfaces without including input as a regex", () => {
  const commands = srxClusterPreparationCommands(main, { ...settings, ports: settings.ports + '\nreth4 5 4"set' });
  const references = commands.find((command) => command.includes("ge-0/0/1")) ?? "";
  assert.match(references, /fxp0\|ge-0\/0\/1\|ge-0\/0\/2\|ge-0\/0\/3\|ge-0\/0\/4\|ge-0\/0\/5/);
  assert.match(references, /\| count$/);
  assert.doesNotMatch(references, /4"set/);
  assert.ok(commands.some((command) => command.startsWith("show ephemeral-configuration instance default ") && command.endsWith("| count")));
});

test("SRX cluster validates identity, OOB subnet, fabric and non-manual priorities independently", () => {
  const bad: [Partial<SrxClusterInput>, keyof SrxClusterInput][] = [
    [{ peerHostname: "LAB-HA-A" }, "peerHostname"], [{ peerHostname: "peer\nset delete all" }, "peerHostname"],
    [{ clusterId: "0" }, "clusterId"], [{ clusterId: "256" }, "clusterId"], [{ clusterId: "1\n" }, "clusterId"],
    [{ fabricPort: "1" }, "fabricPort"], [{ fabricPort: "fxp0" }, "fabricPort"], [{ fabricPort: "16" }, "fabricPort"],
    [{ managementA: "192.0.2.10/32" }, "managementA"], [{ managementB: "192.0.2.10/24" }, "managementB"],
    [{ managementB: "192.0.2.11/25" }, "managementB"], [{ managementA: "192.168.2.10/24", managementB: "192.168.2.11/24" }, "managementA"],
    [{ priorityA: "255" }, "priorityA"], [{ priorityB: "0" }, "priorityB"], [{ priorityB: "200" }, "priorityB"],
  ];
  for (const [patch, path] of bad) {
    const result = run({ ...settings, ...patch });
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${path}`), JSON.stringify(patch));
    assert.equal(preview(result, baseline), undefined, JSON.stringify(patch));
    assert.equal(preview(result, reth), undefined, JSON.stringify(patch));
  }
  assert.match(preview(run({ ...settings, clusterId: "255", priorityB: "254" }), nodeB) ?? "", /cluster-id 255 node 1/);
});

test("SRX cluster rejects invalid or overlapping data rows and keeps a valid shared baseline visible", () => {
  const bad = [
    { ports: "reth0 1 3 198.51.100.1/24" }, { ports: "reth0 3 2 198.51.100.1/24" },
    { ports: "reth0 3 16 198.51.100.1/24" }, { ports: "reth0 3 4 192.0.2.39/24" },
    { ports: "reth0 3 4 192.168.1.39/24" }, { ports: "reth0 3 4 198.51.100.255/24" },
    { ports: "reth0 3 4 198.51.100.1/24\nreth1 3 5 203.0.113.1/24", vlans: "" },
    { ports: "reth0 3 4 198.51.100.1/24\nreth1 4 4 203.0.113.1/24", vlans: "" },
    { ports: "reth0 3 4 198.51.100.1/24\nreth0 4 3 203.0.113.1/24", vlans: "" },
    { ports: "reth0 3 4 198.51.100.1/24\nreth1 4 3 198.51.100.8/29", vlans: "" },
    { ports: "reth128 3 4 198.51.100.1/24", vlans: "" }, { ports: "reth0 3 4", vlans: "" },
    { ports: "reth0 3 4 198.51.100.1/24\u202e" }, { vlans: "reth0 20 203.0.113.1/24" },
    { vlans: "reth5 20 203.0.113.1/29\nreth5 20 203.0.113.9/29" }, { vlans: "reth5 4095 203.0.113.1/24" },
  ];
  for (const patch of bad) {
    const result = run({ ...settings, ...patch });
    assert.ok(result.issues.some(({ path, line }) => /deployment\.(ports|vlans)/.test(path) && line), JSON.stringify(patch));
    assert.equal(preview(result, reth), undefined, JSON.stringify(patch));
    assert.ok(preview(result, baseline), JSON.stringify(patch));
  }
  const onSmall = generate({ ...input, device: { ...input.device, model: "SRX300" }, deployment: { ...settings, fabricPort: "0" } });
  assert.ok(onSmall.issues.some(({ path }) => path === "deployment.fabricPort"));
  assert.match(preview(run({ ...settings, ports: "reth127 0 15 198.51.100.1/24", vlans: "" }), reth) ?? "", /^set chassis cluster reth-count 128\n/);
});

test("SRX blocks invalid reth LACP selections before preview or export", () => {
  const ready = { ...settings, prepared: true as const, fabricReviewed: true as const,
    observation: { key: srxClusterObservationKey(main, input.device.hostname, settings), clusterId: 17, primary: 1 as const } };
  const bad = [
    "reth0 3 4-5 198.51.100.1/24",
    "reth0 3-4 5 198.51.100.1/24",
    "reth0 3-7 4-5 198.51.100.1/24",
    "reth0 3-4 5-9 198.51.100.1/24",
    "reth0 3-4+4 5-6 198.51.100.1/24",
    "reth0 3-4 5-6+6 198.51.100.1/24",
    "reth0 3-4 4-3 198.51.100.1/24",
    "reth0 3-4 15-16 198.51.100.1/24",
    "reth0 0-3 4-5 198.51.100.1/24",
    "reth0 3-4 2+5 198.51.100.1/24",
    "reth0 3-4 5-6 198.51.100.1/24\nreth1 4+8 7-8 203.0.113.1/24",
    "reth0 3-4 5-6 198.51.100.1/24\nreth1 6-7 6+8 203.0.113.1/24",
  ];
  for (const ports of bad) {
    const result = run({ ...ready, ports, vlans: "" });
    assert.ok(result.issues.some(({ path, line }) => path === "deployment.ports" && line), ports);
    assert.equal(preview(result, reth), undefined, ports);
    assert.equal(file(result, reth), undefined, ports);
    assert.ok(file(result, baseline), ports);
  }
});

test("SRX counts logical units across tagged and untagged reth interfaces", () => {
  const tags = Array.from({ length: 1024 }, (_, index) => `reth5 ${index + 1} 10.10.${Math.floor(index / 256)}.${index % 256}/32`).join("\n");
  assert.ok(preview(run({ ...settings, ports: "reth5 4 3", vlans: tags }), reth));
  const tooMany = run({ ...settings, vlans: tags });
  assert.equal(preview(tooMany, reth), undefined);
  assert.ok(tooMany.issues.some(({ path, message }) => path === "deployment.vlans" && message.includes("1024")));
});
