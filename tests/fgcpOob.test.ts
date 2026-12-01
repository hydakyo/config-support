import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import type { FgcpFortiLinkMclagInput, FortiGateHaInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { fgcpFortiLinkBaselineFile, renderFgcpFortiLink } from "../src/fgcpFortiLink.ts";
import { readFgcpHeartbeatPrep } from "../src/fgcpHeartbeatPrep.ts";
import { planFgcpOob, type FgcpOobInput } from "../src/fgcpOob.ts";
import { fgcpNodeFiles, renderFortiGateHa } from "../src/fortigateHa.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { parseCidr } from "../src/validator.ts";
import { fgcpOobCapture } from "./fixtures/fgcpOob.ts";

const target = { vendor: "fortinet", model: "FG-100F", version: "7.6.8", build: "3744", hostname: "lab-oob-a" };
const device = findDevice(target)!;
const serialA = "FG100FTLAB000001";
const serialB = "FG100FTLAB000002";
const oob: FgcpOobInput = { port: "mgmt", addressA: "192.0.2.11/24", addressB: "192.0.2.12/24", gateway: "192.0.2.1" };
const ha: FortiGateHaInput = {
  kind: "fortigate-ha", peerHostname: "lab-oob-b", groupName: "LAB-OOB", groupId: "52", sessionPickup: true,
  wanPort: "", lanPort: "", haPrepReviewed: true, oob,
};
const ports = ["ha1", "ha2"] as const;
const a = readFgcpHeartbeatPrep(fgcpOobCapture(serialA), device, ports, "mgmt").checked!;
const b = readFgcpHeartbeatPrep(fgcpOobCapture(serialB), device, ports, "mgmt").checked!;
const observed = { primary: "b" as const, hostnameA: target.hostname, hostnameB: ha.peerHostname,
  serialA, serialB, model: target.model, version: target.version, build: target.build,
  groupName: ha.groupName, groupId: ha.groupId, sessionPickup: ha.sessionPickup, heartbeat: ports };
const input: ProjectInput = { device: target, profile: "standard", baseline: {},
  deployment: { ...ha, haNodePrep: { a, b } }, aggregates: [], physical: [], vlans: [] };

test("OOB rejects unsafe names, duplicate or mismatched node IPs, invalid gateways and overlapping data subnets", () => {
  assert.ok(planFgcpOob(device, oob).plan);
  for (const patch of [
    { port: "ha1" }, { port: 'mgmt"\nend' }, { addressB: oob.addressA }, { addressA: "192.0.2.0/24" },
    { addressA: "192.0.2.11/31", addressB: "192.0.2.10/31" }, { addressA: "192.0.2.11/25" },
    { gateway: "192.0.2.255" }, { gateway: "192.0.2.12" }, { gateway: "198.51.100.1" }, { gateway: "192.0.2.1\n" },
  ]) {
    const candidate = { ...oob, ...patch };
    assert.equal(planFgcpOob(device, candidate).plan, undefined, JSON.stringify(patch));
    assert.ok(!renderFortiGateHa({ ...ha, oob: candidate }, device, target.hostname).previewBlocks?.some(({ cli }) => cli.includes("ha-mgmt-status")));
  }
  const result = generate({ ...input, physical: [{ port: "port5", alias: "", cidr: "192.0.2.30/25" }] });
  assert.ok(result.issues.some(({ path }) => path === "deployment.oob.addressA"));
  assert.ok(result.previewBlocks.some(({ file }) => file === fgcpFortiLinkBaselineFile));
});

test("OOB captures require a matching physical root MGMT and explicit zero references on each console", () => {
  const capture = fgcpOobCapture(serialA);
  assert.equal(a.oobPort, "mgmt");
  assert.equal(b.serial, serialB);
  for (const raw of [
    capture.replace('edit "mgmt"', 'edit "port9"'),
    capture.replace("set type physical", "set type aggregate"), capture.replace('set vdom "root"', 'set vdom "wrong"'),
    capture.replace("set type physical", "set type physical\nset mode dhcp"),
    capture.replace("The total reference number is 0", "The total reference number is 1"),
    capture.replace("config system dhcp server\nend", 'config system dhcp server\nedit 1\nset interface "mgmt"\nnext\nend'),
    capture.replace(/\nFortiGate-100F #$/u, ""), capture.replace("Current HA mode: standalone", "Current HA mode: a-p, primary"),
  ]) assert.ok(readFgcpHeartbeatPrep(raw, device, ports, "mgmt").error);
});

test("OOB is ordered in node CLI and guides, preserves access services and is withdrawn after a joined read", () => {
  const planned = renderFortiGateHa(ha, device, target.hostname);
  for (const [index, block] of (planned.previewBlocks ?? []).entries()) {
    assert.match(block.cli, /set ha-mgmt-status enable[\s\S]*set interface "mgmt"[\s\S]*config system interface[\s\S]*set ip/);
    assert.match(block.steps?.at(-1)?.cli ?? "", new RegExp(`set ip 192\\.0\\.2\\.${11 + index} 255\\.255\\.255\\.0[\\s\\S]*set gateway 192\\.0\\.2\\.1`));
    assert.doesNotMatch(block.cli, /allowaccess|ha-direct|execute ha manage|set password/);
  }
  assert.ok(!planned.files.some(({ name }) => name === fgcpNodeFiles[0]));
  const partial = renderFortiGateHa({ ...ha, haNodePrep: { a, b: { ...b, oobPort: undefined } } }, device, target.hostname);
  assert.ok(!partial.files.some(({ name }) => name === fgcpNodeFiles[0]));
  const confirmed = generate(input);
  for (const [i, filename] of fgcpNodeFiles.entries()) {
    const file = confirmed.files.find(({ name }) => name === filename)!;
    assert.match(file.text, /Dành cổng cho quản trị OOB[\s\S]*Đặt IP OOB/);
    assert.match(file.text, new RegExp(`set ip 192\\.0\\.2\\.${11 + i}`));
    assert.doesNotMatch(file.text, /set allowaccess|set ha-direct/);
  }
  const joined = generate({ ...input, deployment: { ...ha, haNodePrep: { a, b }, haObservation: observed } });
  assert.ok(joined.files.some(({ name }) => name === "03-ha-cluster-baseline.cli"));
  assert.ok(joined.previewBlocks.every(({ cli }) => !cli.includes("ha-mgmt-status")));
  const reread = generate({ ...input, deployment: { ...ha, haNodePrep: { a, b }, oobJoined: true } });
  assert.ok(reread.previewBlocks.every(({ cli }) => !cli.includes("ha-mgmt-status")));
  assert.ok(reread.files.every(({ name }) => name !== fgcpNodeFiles[0]));
  const text = serializeDraft(input);
  assert.equal(readDraft(text).deployment?.kind, "fortigate-ha");
  assert.deepEqual(readDraft(text).deployment, {
    kind: ha.kind, peerHostname: ha.peerHostname, groupId: ha.groupId, groupName: ha.groupName,
    sessionPickup: true, lanPort: "", wanPort: "", oob,
  });
  assert.doesNotMatch(text, /haNodePrep|haPrepReviewed|FG100FTLAB/);
  assert.doesNotMatch(serializeDraft({ ...input, deployment: { ...ha, oobJoined: true } }), /oobJoined/);
});

test("An unverified MGMT CLI name starts rendering only after both same-model console captures", () => {
  const rack = findDevice({ ...target, model: "FG-400G" })!;
  const portPair = ["ha", "lan6"] as const;
  const rawA = fgcpOobCapture("FG400GTLAB000001", "400G", "lan6");
  const rawB = fgcpOobCapture("FG400GTLAB000002", "400G", "lan6");
  const rackA = readFgcpHeartbeatPrep(rawA, rack, portPair, "mgmt");
  const rackB = readFgcpHeartbeatPrep(rawB, rack, portPair, "mgmt");
  assert.ok(rackA.checked && rackB.checked);
  assert.equal(rackA.checked.heartbeatRefsChecked, true);
  const heartbeatRef = "FortiGate-400G # diagnose sys cmdb refcnt show system.interface.name lan6\nThe total reference number is 0";
  const oobRef = heartbeatRef.replace("lan6", "mgmt");
  assert.ok(rawA.includes(`${heartbeatRef}\n${oobRef}`));
  for (const raw of [rawA.replace(`${heartbeatRef}\n`, ""), rawA.replace(`${oobRef}\n`, ""),
    rawA.replace(`${heartbeatRef}\n${oobRef}`, `${oobRef}\n${heartbeatRef}`)]) {
    assert.ok(readFgcpHeartbeatPrep(raw, rack, portPair, "mgmt").error);
  }
  assert.ok(!renderFortiGateHa(ha, rack, target.hostname).previewBlocks?.some(({ cli }) => cli.includes("ha-mgmt-status")));
  const staged = renderFortiGateHa({ ...ha, oob: { ...oob, gateway: "" }, haNodePrep: { a: rackA.checked, b: rackB.checked } }, rack, target.hostname);
  const file = staged.files.find(({ name }) => name === "01-ha-node-a.md");
  assert.match(file?.text ?? "", /set ip 192\.0\.2\.11 255\.255\.255\.0/);
  assert.doesNotMatch(file?.text ?? "", /set gateway/);
});

test("FGCP FortiLink OOB reuses staged node guides and checks the observed FortiLink subnet", () => {
  const sw = { model: "FS-424E", serial: "S424ETST00000001", uplink: "port25", secondaryUplink: "port26", isl: "port27", icl2: "port28", ports: "" };
  const design: FgcpFortiLinkMclagInput = {
    kind: "fgcp-fortilink-mclag", peerHostname: ha.peerHostname, groupId: ha.groupId, groupName: ha.groupName,
    sessionPickup: true, haPrepReviewed: true, haNodePrep: { a, b }, oob,
    a: sw, b: { ...sw, serial: "S424ETST00000002" }, vlans: "", quarantineVlan: "",
  };
  const planned = renderFgcpFortiLink(design, device, target.hostname);
  assert.match(planned.files.find(({ name }) => name === fgcpNodeFiles[0])?.text ?? "", /set ip 192\.0\.2\.11/);
  const joined = renderFgcpFortiLink({ ...design, haObservation: observed, aggregate: {
    primary: "b", exactMembers: true, splitApplied: true, members: ["x1", "x2"], ipv4: "192.0.2.2", mask: "255.255.255.128",
  } }, device, target.hostname);
  assert.ok(joined.issues.some(({ path }) => path === "deployment.oob.addressA"));
  assert.ok(joined.previewBlocks?.every(({ cli }) => !cli.includes("ha-mgmt-status")));
  assert.ok(planFgcpOob(device, oob, [parseCidr("198.51.100.2/24")!]).plan);
});
