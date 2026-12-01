import assert from "node:assert/strict";
import { test } from "node:test";
import { asaHaLinkDesign } from "../src/asaHa.ts";
import { asaHaObservationKey } from "../src/asaHaObservation.ts";
import { findDevice } from "../src/catalog.ts";
import { resetDeploymentReview, type AsaHaInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const deployment: AsaHaInput = {
  kind: "asa-ha", controlPort: "Ethernet1/7", statePort: "Ethernet1/8", shareState: false,
  controlAddress: "203.0.113.1/30", controlStandby: "", stateAddress: "203.0.113.4/31", stateStandby: "",
};
const plan: ProjectInput = {
  device: { vendor: "cisco", model: "FPR-1150", version: "9.24(10)", build: "", hostname: "lab-asa-ha" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment,
  platform: { ports: "3 dmz 50 192.0.2.1/24 192.0.2.2" },
};
const plan1010: ProjectInput = { ...plan, device: { ...plan.device, model: "FPR-1010" } };
const nodeA = "01-asa-ha-node-a.md";
const nodeB = "02-asa-ha-node-b.md";
const baseline = "03-asa-ha-baseline.cli";
const network = "02-interfaces.cli";
const preview = (result: ReturnType<typeof generate>, name: string) => result.previewBlocks.find(({ file }) => file === name)?.cli;
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name);

test("ASA HA produces copyable CLI from design fields before any console proof", () => {
  const partial = generate({ ...plan, deployment: { ...deployment, stateAddress: "" } });
  assert.match(preview(partial, baseline) ?? "", /hostname lab-asa-ha/);
  assert.equal(preview(partial, nodeA), undefined);
  assert.equal(preview(partial, network), undefined);
  const result = generate(plan);
  assert.match(preview(result, nodeA) ?? "", /failover lan unit primary/);
  assert.match(preview(result, nodeB) ?? "", /failover lan unit secondary/);
  for (const name of [nodeA, nodeB]) {
    const cli = preview(result, name)!;
    assert.match(cli, /failover interface ip FO_CONTROL 203\.0\.113\.1 255\.255\.255\.252 standby 203\.0\.113\.2/);
    assert.match(cli, /failover interface ip FO_STATE 203\.0\.113\.4 255\.255\.255\.254 standby 203\.0\.113\.5/);
    assert.doesNotMatch(cli, /^failover$|pre-shared-key|no ip address/m);
    assert.equal(file(result, name), undefined);
  }
  assert.match(preview(result, network) ?? "", /ip address 192\.0\.2\.1 255\.255\.255\.0 standby 192\.0\.2\.2/);
  assert.equal(file(result, network), undefined);
  assert.equal(file(result, baseline), undefined);
});

test("ASA HA offers each standby IP independently of incomplete input on the other link", () => {
  const device = findDevice(plan1010.device)!;
  const controlOnly = asaHaLinkDesign({ ...deployment, stateAddress: "" }, device);
  assert.equal(controlOnly.controlIp?.standby, "203.0.113.2");
  assert.equal(controlOnly.stateIp, undefined);
  assert.equal(controlOnly.links, undefined);
  const stateOnly = asaHaLinkDesign({ ...deployment, controlAddress: "192.168.45.1/30" }, device);
  assert.equal(stateOnly.controlIp, undefined);
  assert.equal(stateOnly.stateIp?.standby, "203.0.113.5");
  assert.equal(stateOnly.links, undefined);
  const invalidControlStandby = asaHaLinkDesign({ ...deployment, controlStandby: "203.0.113.5" }, device);
  assert.equal(invalidControlStandby.stateIp?.standby, "203.0.113.5");
  assert.equal(invalidControlStandby.links, undefined);
  const shared = asaHaLinkDesign({ ...deployment, shareState: true, stateAddress: "invalid" }, device);
  assert.equal(shared.links?.state, "Ethernet1/7");
  assert.equal(shared.links?.controlIp.standby, "203.0.113.2");
  assert.equal(shared.stateIp, undefined);
});

test("1010 HA isolates the factory switch, routes only chosen links and never cleans MGMT", () => {
  const device = findDevice(plan1010.device)!;
  const linkDesign = asaHaLinkDesign(deployment, device);
  assert.deepEqual(linkDesign.ports, Array.from({ length: 6 }, (_, index) => `Ethernet1/${index + 3}`));
  const targetKey = asaHaObservationKey(device, linkDesign.links!);
  const preparation = {
    a: { serial: "JAD1234ABCD", targetKey, dhcpPorts: ["Ethernet1/1", "Management1/1"] },
    b: { serial: "JAD4321WXYZ", targetKey, dhcpPorts: ["Management1/1"] },
  };
  const prepared = generate({ ...plan1010, deployment: { ...deployment, preparation, prepReviewed: true } });
  for (const [name, role] of [[nodeA, "primary"], [nodeB, "secondary"]]) {
    const cli = preview(prepared, name) ?? "";
    assert.equal(cli.match(/^ no switchport$/gm)?.length, 2);
    assert.match(cli, new RegExp(`interface Ethernet1/7\\n shutdown\\n no switchport\\nexit\\ninterface Ethernet1/8\\n shutdown\\n no switchport\\nexit\\nfailover lan unit ${role}`));
    for (const port of [2, 3, 4, 5, 6]) assert.match(cli, new RegExp(`interface Ethernet1/${port}\\n shutdown\\nexit`));
    assert.doesNotMatch(cli, /Management1\/1|Vlan1|power inline/);
    assert.match(file(prepared, name)?.text ?? "", /Essentials, Security Plus/);
  }
  assert.match(preview(prepared, nodeA) ?? "", /interface Ethernet1\/1\n shutdown\n no ip address/);
  assert.doesNotMatch(preview(prepared, nodeB) ?? "", /interface Ethernet1\/1|no ip address/);
  for (const port of ["Ethernet1/1", "Ethernet1/2", "Ethernet1/9", "Management1/1"]) {
    assert.ok(asaHaLinkDesign({ ...deployment, controlPort: port }, device).issues.some(({ path }) => path === "deployment.controlPort"), port);
  }
});

test("ASA HA retains independent previews when the selected link conflicts or a console rejects a node", () => {
  for (const patch of [{ stateAddress: "203.0.113.2/30" }, { controlAddress: "169.254.1.1/30" }, { statePort: "Ethernet1/7" }]) {
    const result = generate({ ...plan, deployment: { ...deployment, ...patch } });
    assert.equal(preview(result, nodeA), undefined);
    assert.ok(preview(result, baseline));
  }
  const rejected = generate({ ...plan, deployment: { ...deployment, prepRejected: { a: true } } });
  assert.equal(preview(rejected, nodeA), undefined);
  assert.ok(preview(rejected, nodeB));
  const shared = generate({ ...plan, deployment: { ...deployment, shareState: true } });
  assert.match(preview(shared, nodeA) ?? "", /failover link FO_CONTROL Ethernet1\/7/);
  assert.doesNotMatch(preview(shared, nodeA) ?? "", /FO_STATE/);
  const collision = generate({ ...plan, platform: { ports: "7 dmz 50 192.0.2.1/24 192.0.2.2" } });
  assert.equal(preview(collision, network), undefined);
});

test("ASA HA scopes factory DHCP cleanup and shared exports to respective current console results", () => {
  const device = findDevice(plan.device)!;
  const targetKey = asaHaObservationKey(device, asaHaLinkDesign(deployment, device).links!);
  const serialA = "JAD1234ABCD";
  const serialB = "JAD4321WXYZ";
  const preparation = {
    a: { serial: serialA, targetKey, dhcpPorts: ["Ethernet1/1"] },
    b: { serial: serialB, targetKey, dhcpPorts: [] },
  };
  const prepared = { ...deployment, preparation, prepReviewed: true as const };
  const pending = generate({ ...plan, deployment: prepared });
  assert.match(file(pending, nodeA)?.text ?? "", /interface Ethernet1\/1\n shutdown\n no ip address/);
  assert.doesNotMatch(file(pending, nodeB)?.text ?? "", /no ip address/);
  const duplicate = generate({ ...plan, deployment: { ...prepared, preparation: { a: preparation.a, b: preparation.a } } });
  assert.ok(preview(duplicate, nodeA));
  assert.equal(preview(duplicate, nodeB), undefined);
  assert.equal(file(duplicate, nodeA), undefined);
  const status = {
    a: { serial: serialA, mateSerial: serialB, targetKey, unit: "primary" as const, active: false },
    b: { serial: serialB, mateSerial: serialA, targetKey, unit: "secondary" as const, active: true },
  };
  const joined = { ...plan, deployment: { ...prepared, status }, platform: { ...plan.platform, factoryReviewed: "yes" } };
  const result = generate(joined);
  for (const name of [baseline, network]) {
    assert.equal(file(result, name)?.text, preview(pending, name));
    assert.match(file(result, name)?.detail ?? "", /node B \(JAD4321WXYZ\) đang Active/);
  }
  assert.equal(preview(result, nodeA), undefined);
  const stale = generate({ ...joined, deployment: { ...joined.deployment, controlAddress: "203.0.113.13/30" } });
  assert.equal(file(stale, baseline), undefined);
  const mismatch = generate({ ...joined, deployment: { ...joined.deployment, status: { ...status, b: { ...status.b, mateSerial: "JAD5555ZZZZ" } } } });
  assert.equal(file(mismatch, baseline), undefined);
  const restored = readDraft(serializeDraft({ ...joined, deployment: { ...joined.deployment, prepRejected: { a: true } } }));
  assert.deepEqual(restored.deployment, deployment);
  assert.equal(restored.platform?.factoryReviewed, undefined);
  assert.equal(file(generate(restored), baseline), undefined);
});

test("ASA HA keeps setup unavailable after join until the relevant nodes prove standalone again", () => {
  const device = findDevice(plan1010.device)!;
  const targetKey = asaHaObservationKey(device, asaHaLinkDesign(deployment, device).links!);
  const serialA = "JAD1234ABCD";
  const serialB = "JAD4321WXYZ";
  const preparation = {
    a: { serial: serialA, targetKey, dhcpPorts: ["Ethernet1/1"] },
    b: { serial: serialB, targetKey, dhcpPorts: [] },
  };
  const status = {
    a: { serial: serialA, mateSerial: serialB, targetKey, unit: "primary" as const, active: true },
    b: { serial: serialB, mateSerial: serialA, targetKey, unit: "secondary" as const, active: false },
  };
  const prepared = { ...deployment, preparation, prepReviewed: true as const };
  const joinedNodes = { a: true as const, b: true as const };
  const joinedPlan = { ...plan1010, platform: { ...plan1010.platform, factoryReviewed: "yes" },
    deployment: { ...prepared, status, joinedNodes } };
  const verified = generate(joinedPlan);
  assert.ok(file(verified, baseline));
  assert.ok(file(verified, network));

  for (const next of [
    { ...joinedPlan.deployment, status: undefined },
    { ...joinedPlan.deployment, status: { a: status.a } },
    { ...joinedPlan.deployment, stateAddress: "203.0.113.8/31" },
  ]) {
    const stale = generate({ ...joinedPlan, deployment: next });
    assert.ok(preview(stale, baseline));
    for (const name of [nodeA, nodeB]) assert.equal(preview(stale, name), undefined);
    for (const name of [nodeA, nodeB, baseline, network]) assert.equal(file(stale, name), undefined);
  }
  const oneStandalone = generate({ ...joinedPlan, deployment: { ...prepared, joinedNodes: { b: true } } });
  assert.ok(preview(oneStandalone, nodeA));
  assert.equal(preview(oneStandalone, nodeB), undefined);
  for (const name of [nodeA, nodeB]) assert.equal(file(oneStandalone, name), undefined);
  const standalone = generate({ ...joinedPlan, deployment: prepared });
  assert.ok(file(standalone, nodeA));
  assert.ok(file(standalone, nodeB));
  assert.deepEqual(readDraft(serializeDraft(joinedPlan)).deployment, deployment);
});

test("ASA HA review resets keep joined nodes out of setup after parking or renaming", () => {
  const device = findDevice(plan1010.device)!;
  const targetKey = asaHaObservationKey(device, asaHaLinkDesign(deployment, device).links!);
  const statusB = { serial: "JAD4321WXYZ", mateSerial: "JAD1234ABCD", targetKey, unit: "secondary" as const, active: false };
  const prepared = { ...deployment, preparation: { b: { serial: statusB.serial, targetKey, dhcpPorts: [] } },
    prepReviewed: true as const, prepRejected: { a: true as const } };
  for (const settings of [
    { ...prepared, joinedNodes: { a: true as const, b: true as const } },
    { ...prepared, status: { b: statusB } },
  ]) {
    const parked = resetDeploymentReview(settings);
    assert.ok(parked?.kind === "asa-ha");
    assert.deepEqual(parked.joinedNodes, { a: true, b: true });
    for (const field of ["preparation", "prepReviewed", "prepRejected", "status"] as const) assert.equal(parked[field], undefined);
    const renamed = { ...plan1010, device: { ...plan1010.device, hostname: "renamed-asa" }, deployment: resetDeploymentReview(parked) };
    const result = generate(renamed);
    assert.match(preview(result, baseline) ?? "", /hostname renamed-asa/);
    for (const name of [nodeA, nodeB]) assert.equal(preview(result, name), undefined);
    for (const name of [nodeA, nodeB, baseline, network]) assert.equal(file(result, name), undefined);
    assert.deepEqual(readDraft(serializeDraft(renamed)).deployment, deployment);
  }
  const releasedA = generate({ ...plan1010, deployment: resetDeploymentReview({ ...prepared, joinedNodes: { b: true } }) });
  assert.ok(preview(releasedA, nodeA));
  assert.equal(preview(releasedA, nodeB), undefined);
});
