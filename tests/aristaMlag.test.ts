import assert from "node:assert/strict";
import { test } from "node:test";
import { aristaMlagHardware, aristaMlagSetupFiles, mlagAddressPair, readAristaMlag } from "../src/aristaMlag.ts";
import { newDeployment } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { pairedSwitchDataPorts, preparePairedSwitchBatch } from "../src/pairedSwitchBatch.ts";

const hostname = "lab-eos-a";
function project() {
  const deployment = newDeployment("arista-mlag");
  assert.equal(deployment.kind, "arista-mlag");
  return {
    device: { vendor: "arista", model: "DCS-7010TX-48C", version: "4.34.9.2M", build: "", hostname },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform: { dns: "192.0.2.53" },
    deployment: { ...deployment, peerHostname: "lab-eos-b", domainId: "ACCESS-01", peerAddress: "198.51.100.2/30",
      heartbeatA: "192.0.2.10", heartbeatB: "192.0.2.11", heartbeatVrf: "MGMT", prepReviewed: true },
  } satisfies ProjectInput;
}

function capture(name: string, peer: string, heartbeat: string, role: "primary" | "secondary", {
  portChannel = "100", vlan = "4094", members = ["Ethernet51", "Ethernet52"],
}: { portChannel?: string; vlan?: string; members?: readonly string[] } = {}) {
  return [
    `${name}#show mlag detail`, "MLAG Configuration:", "domain-id : ACCESS-01", `local-interface : Vlan${vlan}`,
    `peer-address : ${peer}`, `peer-link : Port-Channel${portChannel}`, `hb-peer-address : ${heartbeat}`, "peer-config : consistent",
    "MLAG Status:", "state : Active", "negotiation status : Connected", "peer-link status : Up", "local-int status : Up",
    "system-id : 02:1c:73:c0:c6:12", "dual-primary detection : Configured", "dual-primary interface errdisabled : False",
    "MLAG Ports:", "Disabled : 0", "Configured : 0", "Inactive : 0", "Active-partial : 0", "Active-full : 0",
    "MLAG Detailed Status:", `State : ${role}`, `Peer State : ${role === "primary" ? "secondary" : "primary"}`,
    "Hardware ready : True", "Failover Cause(s) : None", "Heartbeats sent/received : 100/100", "UDP heartbeat alive : True",
    "Dual-primary action : errdisable-all", `${name}#show port-channel ${portChannel} all-ports`,
    `Port Channel Port-Channel${portChannel}:`, "Active Ports:", "Port                Time became active       Protocol    Mode",
    "-----------------------------------------------------------------------",
    ...members.map((port) => `${port}           15:33:41                 LACP        Active`), `${name}#`, "",
  ].join("\n");
}

const peerA = capture(hostname, "198.51.100.1", "192.0.2.11", "primary");
const peerB = capture("lab-eos-b", "198.51.100.2", "192.0.2.10", "secondary");
const cli = (input: ProjectInput) => generate(input).files.filter(({ name }) => name.endsWith(".cli"));

test("Arista MLAG enables exact SKU and EOS only and exports reciprocal setup without activating data ports", () => {
  const input = project();
  const selected = generate(input).device!;
  assert.deepEqual(aristaMlagHardware(selected)?.ports, ["Ethernet51", "Ethernet52"]);
  assert.equal(aristaMlagHardware({ ...selected, version: "4.33.11.2M" }), undefined);
  assert.deepEqual(cli({ ...input, device: { ...input.device, model: "CCS-720XP-24Y6" } }), []);
  assert.deepEqual(cli({ ...input, deployment: { ...input.deployment, prepReviewed: undefined } }), []);
  const setup = cli(input);
  assert.deepEqual(setup.map(({ name }) => name), aristaMlagSetupFiles);
  for (const file of setup) {
    assert.match(file.text, /vlan 4094\n trunk group MLAG_PEER\n exit\nno spanning-tree vlan-id 4094/);
    assert.match(file.text, /interface Port-Channel100[\s\S]*switchport trunk allowed vlan all\n switchport trunk group MLAG_PEER/);
    assert.match(file.text, /interface Ethernet51\n[\s\S]*channel-group 100 mode active[\s\S]*interface Ethernet52\n[\s\S]*channel-group 100 mode active/);
    assert.match(file.text, /dual-primary detection delay 5 action errdisable all-interfaces/);
    assert.doesNotMatch(file.text, /^interface (?:Ethernet[1-4]\b|Management)|^write|^copy |^reload$/m);
  }
  assert.match(setup[0].text, /ip address 198\.51\.100\.2\/30[\s\S]*peer-address 198\.51\.100\.1\n[\s\S]*peer-address heartbeat 192\.0\.2\.11 vrf MGMT/);
  assert.match(setup[1].text, /ip address 198\.51\.100\.1\/30[\s\S]*peer-address 198\.51\.100\.2\n[\s\S]*peer-address heartbeat 192\.0\.2\.10 vrf MGMT/);
  for (const value of ["198.51.100.0/30", "198.51.100.3/30", "198.51.100.1/31", "169.254.0.1/30", "198.51.100.1/30\n"]) {
    assert.equal(mlagAddressPair(value), undefined);
  }
  assert.deepEqual(cli({ ...input, deployment: { ...input.deployment, heartbeatA: "198.51.100.2" } }), []);
  assert.deepEqual(cli({ ...input, deployment: { ...input.deployment, domainId: "test\nreload" } }), []);
});

test("MLAG detail reader rejects unhealthy, incomplete, mismatched and active downstream outputs", () => {
  const input = project();
  const { deployment } = input;
  const device = generate(input).device!;
  const read = (text: string) => readAristaMlag(text, device, hostname, deployment);
  const valid = read(peerB + peerA);
  assert.ok("systemId" in valid);
  const inline = peerA.replace(/Active Ports:\nPort[^\n]+\n-+\nEthernet51[^\n]+\nEthernet52[^\n]+/, "Active Ports: Et51 Ethernet52");
  assert.ok("systemId" in read(inline + peerB));
  for (const malformed of [
    peerB, peerA + peerA, peerA + peerB.replace("lab-eos-b#", "other#"),
    peerA + peerB.replace("Connected", "Connecting"), peerA + peerB.replace("consistent", "inconsistent"),
    peerA + peerB.replace("UDP heartbeat alive : True", "UDP heartbeat alive : False"),
    peerA + peerB.replace("errdisable-all", "none"),
    peerA + peerB.replace("dual-primary detection : Configured", "dual-primary detection : Detected"),
    peerA + peerB.replace("Port-Channel100", "Port-Channel10"),
    peerA + peerB.replace("Active-full : 0", "Active-full : 1"),
    peerA + peerB.replace("02:1c:73:c0:c6:12", "02:1c:73:c0:c6:14"),
    peerA.replaceAll("02:1c:73:c0:c6:12", "03:1c:73:c0:c6:14") + peerB.replaceAll("02:1c:73:c0:c6:12", "03:1c:73:c0:c6:14"),
    peerA + peerB.replace("State : secondary", "State : primary"),
    peerA + peerB.replace("192.0.2.10", "192.0.2.20"), peerA + peerB + "--More--",
    peerA + peerB.replace("lab-eos-b#\n", "other#\n"),
    peerA + peerB.replace(/lab-eos-b#show port-channel 100 all-ports\n[\s\S]*?(?=lab-eos-b#\n)/, ""),
    peerA + peerB.replace(/^Ethernet52[^\n]+\n/m, ""),
    peerA + peerB.replace(/(^Ethernet52[^\n]+)/m, "$1\nEthernet53           15:33:41                 LACP        Active"),
    peerA + peerB.replace(/(^Ethernet52[^\n]+)/m, "$1\nConfigured, but inactive ports: Ethernet53"),
    peerA + peerB.replace(/(^Ethernet52[^\n]+LACP\s+)Active/m, "$1Passive"),
  ]) assert.ok("error" in read(malformed), malformed);
});

test("MLAG exports isolated per-peer network only after verified pair, enforces reserved ports/VLAN and keeps selected ports shutdown", () => {
  const input = project();
  const { deployment } = input;
  const observation = readAristaMlag(peerA + peerB, generate(input).device!, hostname, deployment);
  assert.ok("systemId" in observation);
  const design = { ...deployment, observation, vlans: "20 USERS\n30 VOICE", primaryPorts: "1-12 access 20",
    secondaryPorts: "13-14 shutdown", lags: "10 active 23-24 45-46 trunk 20 20,30" } as const;
  assert.deepEqual(cli({ ...input, deployment: design }), []);
  const ready = { ...design, reviewed: true } as const;
  const files = cli({ ...input, deployment: ready });
  assert.deepEqual(files.map(({ name }) => name), ["03-mlag-peer-a-baseline.cli", "05-mlag-peer-a-network.cli",
    "04-mlag-peer-b-baseline.cli", "06-mlag-peer-b-network.cli"]);
  const a = files.find(({ name }) => name === "05-mlag-peer-a-network.cli")!.text;
  const b = files.find(({ name }) => name === "06-mlag-peer-b-network.cli")!.text;
  for (const network of [a, b]) {
    assert.match(network, /vlan 20\n name USERS\n exit\nvlan 30/);
    assert.match(network, /interface Port-Channel10\n shutdown\n switchport[\s\S]*switchport trunk allowed vlan 20,30[\s\S]*mlag 10/);
    assert.doesNotMatch(network, /no shutdown|Port-Channel100|vlan 4094|^interface Vlan/m);
  }
  assert.match(a, /interface Ethernet12\n shutdown\n switchport\n switchport mode access/);
  assert.doesNotMatch(b, /interface Ethernet12\b/);
  assert.match(b, /interface Ethernet46\n shutdown\n switchport\n channel-group 10 mode active/);
  for (const patch of [{ vlans: "20 USERS\n4094 PEER" }, { primaryPorts: "50-52 access 20" }, { lags: "100 active 23 45 access 20" },
    { lags: "10 active 23-24 50-51 access 20" }, { lags: "10 active 23 49 access 20" }, { secondaryPorts: "45 access 20" },
    { primaryPorts: "1-3 trunk 20 30" }, { vlans: "20 USERS 192.0.2.1/24" }]) {
    const output = generate({ ...input, deployment: { ...ready, ...patch } });
    assert.ok(output.issues.some(({ severity, section }) => severity === "error" && section === "interfaces"));
    assert.ok(!output.files.some(({ name }) => name.endsWith("-network.cli")));
  }
  assert.ok(!cli({ ...input, deployment: { ...ready, heartbeatB: "192.0.2.99" } }).some(({ name }) => name.endsWith("-network.cli")));
  const draft = serializeDraft({ ...input, deployment: ready });
  assert.doesNotMatch(draft, /systemId|observation|prepReviewed|reviewed/);
  const restored = readDraft(draft);
  assert.equal(restored.deployment?.kind, "arista-mlag");
  assert.deepEqual(cli(restored), []);
});

test("MLAG previews the authored peer configs and keeps verified files gated", () => {
  const input = project();
  const deployment = { ...input.deployment, prepReviewed: undefined, vlans: "20 USERS",
    primaryPorts: "1-12 access 20", secondaryPorts: "13-14 shutdown", lags: "10 active 23-24 45-46 access 20" };
  const pending = generate({ ...input, deployment });
  assert.deepEqual(pending.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
  assert.deepEqual(pending.blocks, []);
  const observation = readAristaMlag(peerA + peerB, pending.device!, hostname, deployment);
  assert.ok("systemId" in observation);
  const released = [...cli({ ...input, deployment: { ...deployment, prepReviewed: true } }),
    ...cli({ ...input, deployment: { ...deployment, prepReviewed: true, observation, reviewed: true } })];
  assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [...aristaMlagSetupFiles,
    "03-mlag-peer-a-baseline.cli", "05-mlag-peer-a-network.cli", "04-mlag-peer-b-baseline.cli", "06-mlag-peer-b-network.cli"]);
  for (const { file, cli: candidate } of pending.previewBlocks) {
    assert.equal(candidate, released.find(({ name }) => name === file)?.text);
  }
  const reserved = generate({ ...input, deployment: { ...deployment, primaryPorts: "51 access 20" } });
  assert.ok(reserved.previewBlocks.every(({ file }) => !file.endsWith("-network.cli")));
  assert.deepEqual(generate({ ...input, deployment: { ...deployment, heartbeatA: "198.51.100.2" } }).previewBlocks, []);
});

test("Arista MLAG uses native peer-link ports on each catalogued 7050X3, 7060X4 and 7280R3 SKU", () => {
  const input = project();
  for (const [model, first, speed] of [
    ["DCS-7050SX3-24YC4C-S", 25, 100], ["DCS-7050SX3-48YC8C", 49, 100],
    ["DCS-7050SX3-48C8", 49, 100], ["DCS-7050SX3-48C8C", 49, 100],
    ["DCS-7050SX3-48YC8", 49, 100], ["DCS-7050SX3-48YC12", 49, 100], ["DCS-7050TX3-48C8", 49, 100],
    ["DCS-7060DX4-32", 1, 400], ["DCS-7060PX4-32", 1, 400],
    ["DCS-7280SR3-40YC6", 41, 100], ["DCS-7280SR3-48YC8", 49, 100], ["DCS-7280SR3K-48YC8", 49, 100],
  ] as const) {
    const target = { ...input, device: { ...input.device, model } };
    const result = generate(target);
    const setup = result.files.filter(({ name }) => name.endsWith("-setup.cli"));
    assert.deepEqual(setup.map(({ name }) => name), aristaMlagSetupFiles, model);
    for (const { text } of setup) {
      assert.ok(text.includes(`interface Ethernet${first}/1\n shutdown\n switchport\n channel-group 100 mode active`), model);
      assert.ok(text.includes(`interface Ethernet${first + 1}/1\n shutdown\n switchport\n channel-group 100 mode active`), model);
      assert.doesNotMatch(text, /^ speed |^ip(?:v6)? routing|^interface Management/m);
    }
    assert.ok(result.files.find(({ name }) => name === "review-checklist.md")?.text.includes(`Peer-link 1 · ${speed} GbE`));
    const preflight = result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "";
    assert.match(preflight, /^show port-channel limits$/m);
    assert.match(preflight, /^show vlan internal usage$/m);
    assert.deepEqual(cli({ ...target, device: { ...target.device, version: "4.33.11.2M" } }), []);
  }
});

const customLinks = {
  peerLinkId: "230", peerVlanId: "4010", peerLinkA1: "Ethernet51/1", peerLinkA2: "Ethernet52/1",
  peerLinkB1: "Ethernet53/1", peerLinkB2: "Ethernet54/1",
};

test("MLAG customized peer-link, VLAN and peer ports feed preview, export, evidence and per-peer validation", () => {
  const input = project();
  const target = { ...input, device: { ...input.device, model: "DCS-7050SX3-48YC8C" } };
  const settings = { ...input.deployment, ...customLinks, prepReviewed: undefined, vlans: "20 USERS\n4094 DATA",
    primaryPorts: "Ethernet53/1 access 20", secondaryPorts: "Ethernet51/1 access 4094" };
  const output = generate({ ...target, deployment: settings });
  const preview = Object.fromEntries(output.previewBlocks.map(({ file, cli }) => [file, cli]));
  const [setupA, setupB] = aristaMlagSetupFiles;
  assert.deepEqual(output.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
  assert.match(preview[setupA], /vlan 4010\n trunk group MLAG_PEER\n exit\nno spanning-tree vlan-id 4010/);
  assert.match(preview[setupA], /interface Ethernet51\/1\n[\s\S]*channel-group 230 mode active[\s\S]*interface Ethernet52\/1\n/);
  assert.doesNotMatch(preview[setupA], /Ethernet53|Ethernet54|Port-Channel100|Vlan4094/);
  assert.match(preview[setupB], /interface Ethernet53\/1\n[\s\S]*interface Ethernet54\/1\n[\s\S]*local-interface Vlan4010[\s\S]*peer-link Port-Channel230/);
  assert.match(preview["06-mlag-peer-b-network.cli"], /interface Ethernet51\/1\n shutdown[\s\S]*vlan 4094/);
  assert.match(output.files.find(({ name }) => name === "review-checklist.md")!.text, /Peer-link 1 · 100 GbE \| Ethernet51\/1 \| Ethernet53\/1/);
  const device = output.device!;
  assert.equal(pairedSwitchDataPorts(device, settings, 0).some(({ name }) => name === "Ethernet51/1"), false);
  assert.equal(pairedSwitchDataPorts(device, settings, 1).some(({ name }) => name === "Ethernet51/1"), true);
  const batch = preparePairedSwitchBatch("Type\tPorts A\tMode\tVLAN\nport\tEthernet52/1\taccess\t20", device, settings);
  assert.ok("error" in batch && /Ethernet52\/1.*dành cho peer-link/.test(batch.error));
  assert.ok("error" in readAristaMlag(peerA + peerB, device, hostname, settings));
  const bundle = { portChannel: settings.peerLinkId, vlan: settings.peerVlanId };
  const customCapture = capture(hostname, "198.51.100.1", "192.0.2.11", "primary", { ...bundle, members: ["Ethernet51/1", "Ethernet52/1"] }) +
    capture("lab-eos-b", "198.51.100.2", "192.0.2.10", "secondary", { ...bundle, members: ["Ethernet53/1", "Ethernet54/1"] });
  const observation = readAristaMlag(customCapture, device, hostname, settings);
  assert.ok("systemId" in observation);
  const staleCapture = readAristaMlag(customCapture, device, hostname, { ...settings, peerLinkA2: "Ethernet55/1" });
  assert.ok("error" in staleCapture && /lab-eos-a cần đúng hai member/.test(staleCapture.error));
  const ready = { ...settings, prepReviewed: true, observation, reviewed: true } as const;
  assert.equal(cli({ ...target, deployment: ready }).find(({ name }) => name === "06-mlag-peer-b-network.cli")?.text,
    preview["06-mlag-peer-b-network.cli"]);
  assert.ok(cli({ ...target, deployment: { ...ready, peerLinkA2: "Ethernet55/1" } }).every(({ name }) => !name.endsWith("-network.cli")));
  assert.equal(readDraft(serializeDraft({ ...target, deployment: ready })).deployment?.kind, settings.kind);
  assert.deepEqual(readDraft(serializeDraft({ ...target, deployment: ready })).deployment,
    Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)));
  for (const conflict of [
    { vlans: "4010 CONTROL" }, { lags: "230 active 23 24 access 20" }, { secondaryPorts: "Ethernet53/1 access 20" },
  ]) {
    assert.ok(cli({ ...target, deployment: { ...ready, ...conflict } }).every(({ name }) => !name.endsWith("-network.cli")));
  }
});

test("MLAG rejects invalid VLAN, Port-channel and native uplink selections and marks invalid wires TBD", () => {
  const input = project();
  const target = { ...input, device: { ...input.device, model: "DCS-7060DX4-32" } };
  for (const [patch, field] of [
    [{ peerLinkId: "2001" }, "peerLinkId"], [{ peerLinkId: "1\nshow tech" }, "peerLinkId"],
    [{ peerVlanId: "1" }, "peerVlanId"], [{ peerVlanId: "4095" }, "peerVlanId"],
    [{ peerLinkA1: "Ethernet33" }, "peerLinkA1"], [{ peerLinkA1: "Ethernet1/2" }, "peerLinkA1"],
    [{ peerLinkB2: "Ethernet1/1" }, "peerLinkB2"],
  ] as const) {
    const output = generate({ ...target, deployment: { ...input.deployment, ...patch } });
    assert.deepEqual(output.previewBlocks, [], field);
    assert.deepEqual(output.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
    assert.ok(output.issues.some(({ path }) => path === `deployment.${field}`), field);
    if (field === "peerLinkB2") {
      assert.match(output.files.find(({ name }) => name === "review-checklist.md")!.text, /Peer-link 2 · 400 GbE \| Ethernet2\/1 \| TBD/);
    }
  }
});
