import assert from "node:assert/strict";
import { test } from "node:test";
import { newDeployment, resetDeploymentReview, type NexusVpcInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { pairedSwitchDataPorts, preparePairedSwitchBatch } from "../src/pairedSwitchBatch.ts";
import { vpcSetupFiles } from "../src/nexusVpc.ts";
import { vpcKeepalivePair, vpcModels, vpcVersionsForModel } from "../src/vpcCatalog.ts";

const plan: NexusVpcInput = {
  kind: "nexus-vpc", peerHostname: "lab-vpc-b", domainId: "42", keepalivePrimary: "198.51.100.1/31", stpRoot: true,
  vlans: "20,USERS\n30,VOICE", primaryPorts: "7-10,access,20", secondaryPorts: "11-12,trunk,20+30,30",
  lags: "10,active,1-2,3-4,trunk,20+30,30", gateways: "20,192.0.2.2/24,192.0.2.3/24,192.0.2.1",
};
const ready = { ...plan, observation: { primary: "a", aCount: 0, bCount: 0 }, reviewed: true } as const;
const preflight = "00-preflight-readonly.txt";
const checklist = "review-checklist.md";
const baselineA = "03-vpc-peer-a-baseline.cli";
const baselineB = "04-vpc-peer-b-baseline.cli";
const networkA = "05-vpc-peer-a-network.cli";
const networkB = "06-vpc-peer-b-network.cli";

function project(deployment = plan, model = "N9K-C93180YC-FX3", version = "10.4(8)M"): ProjectInput {
  return { device: { vendor: "cisco", model, version, build: "", hostname: "lab-vpc-a" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

function filesOf(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

test("Nexus vPC setup selects an independent keepalive and two native peer-links by PID and NX-OS release", () => {
  assert.equal(vpcKeepalivePair("198.51.100.0/31")?.peer, "198.51.100.1");
  assert.equal(vpcKeepalivePair("198.51.100.1/31")?.peer, "198.51.100.0");
  assert.equal(vpcKeepalivePair("169.254.1.0/31"), undefined);
  assert.equal(vpcKeepalivePair("198.51.100.1/30"), undefined);
  assert.deepEqual(Object.keys(filesOf(project())), [preflight, checklist]);
  assert.deepEqual(vpcVersionsForModel("N9K-C93180YC-EX"), ["10.3(9)M"]);
  assert.deepEqual(vpcVersionsForModel("N9K-C93108TC-EX"), ["10.3(9)M"]);
  assert.deepEqual(vpcVersionsForModel("N9K-C9336C-FX2"), ["10.4(8)M", "10.6(4)M"]);
  for (const model of vpcModels) {
    const allQsfp = model === "N9K-C9336C-FX2";
    const keepalive = allQsfp ? 34 : 48;
    const peerLink1 = allQsfp ? 35 : 49;
    const peerLink2 = allQsfp ? 36 : 50;
    for (const version of vpcVersionsForModel(model)) {
      const files = filesOf(project({ ...plan, prepReviewed: true }, model, version));
      assert.deepEqual(Object.keys(files), [preflight, ...vpcSetupFiles, checklist]);
      for (const [index, filename] of vpcSetupFiles.entries()) {
        const local = index === 0 ? "198.51.100.1" : "198.51.100.0";
        const remote = index === 0 ? "198.51.100.0" : "198.51.100.1";
        const expectedName = index === 0 ? "lab-vpc-a" : "lab-vpc-b";
        const text = files[filename];
        assert.ok(text.startsWith(`configure terminal\nswitchname ${expectedName}\nfeature lacp\nfeature vpc\n`));
        assert.ok(text.includes(`interface Ethernet1/${keepalive}\n shutdown\n no switchport\n vrf member VPCKA\n ip address ${local}/31`));
        assert.ok(text.includes(`vpc domain 42\n role priority ${index === 0 ? 200 : 300}\n peer-keepalive destination ${remote} source ${local} vrf VPCKA`));
        assert.match(text, /interface port-channel 100\n shutdown\n switchport\n switchport mode trunk\n switchport trunk native vlan 1\n switchport trunk allowed vlan none\n switchport trunk allowed vlan add 1\n spanning-tree port type network/);
        assert.match(text, new RegExp(`interface Ethernet1/${peerLink1}\\n[\\s\\S]* channel-group 100 mode active[\\s\\S]*interface Ethernet1/${peerLink2}\\n[\\s\\S]* channel-group 100 mode active[\\s\\S]*interface port-channel 100\\n no shutdown\\n vpc peer-link\\nend\\n$`));
        assert.doesNotMatch(text, /(^copy |^rollback |^terminal dont-ask|^feature hsrp|^interface mgmt0|^default interface|^no vlan|^ peer-switch)/m);
        if (allQsfp) assert.doesNotMatch(text, /^interface Ethernet1\/(?:48|49|50)$/m);
      }
      if (allQsfp) {
        assert.match(files[checklist], /Keepalive · VRF VPCKA \| Ethernet1\/34 · 198\.51\.100\.1\/31 \| Ethernet1\/34 · 198\.51\.100\.0\/31 \| [^\n]*QSFP/);
      } else {
        assert.match(files[checklist], model.includes("YC") ? /SFP28 DAC 25G/ : /RJ45 Cat 6A/);
      }
      if (model === "N9K-C93180YC-FX") assert.match(files[checklist], /Ethernet1\/48[^\n]*chế độ Fibre Channel/);
      if (model === "N9K-C93240YC-FX2") assert.match(files[checklist], /Ethernet1\/49 và Ethernet1\/50[^\n]*native 100G/);
      assert.match(files[preflight], /^show vpc peer-keepalive$/m);
    }
  }
});

test("Nexus vPC uses static peer filenames after verifying a new pair, including changed operational roles", () => {
  assert.deepEqual(Object.keys(filesOf(project({ ...ready, reviewed: undefined }))), [preflight, checklist]);
  const usedPair = { ...ready, observation: { primary: "a", aCount: 1, bCount: 1 } } as const;
  assert.deepEqual(Object.keys(filesOf(project(usedPair))), [preflight, checklist]);
  const flipped = { ...ready, observation: { primary: "b", aCount: 0, bCount: 0 } } as const;
  const input = { ...project(flipped), platform: { dns: "203.0.113.53", ntp: "203.0.113.123", vlans: "99,STANDALONE" } };
  const files = filesOf(input);
  assert.deepEqual(generate(input).issues, []);
  assert.deepEqual(Object.keys(files), [preflight, baselineA, baselineB, networkA, networkB, checklist]);
  assert.match(files[baselineA], /switchname lab-vpc-a[\s\S]*ip name-server 203\.0\.113\.53[\s\S]*ntp server 203\.0\.113\.123 use-vrf management/);
  assert.match(files[baselineB], /switchname lab-vpc-b[\s\S]*ip name-server 203\.0\.113\.53/);
  assert.match(files[networkA], /interface port-channel 100\n switchport trunk allowed vlan add 20,30\n exit[\s\S]*spanning-tree vlan 20,30 priority 4096[\s\S]*interface Ethernet1\/1[\s\S]* channel-group 10 mode active/);
  assert.match(files[networkB], /spanning-tree vlan 20,30 priority 8192[\s\S]*interface Ethernet1\/3[\s\S]* channel-group 10 mode active[\s\S]*interface Ethernet1\/12\n shutdown\n switchport\n switchport mode trunk/);
  assert.match(files[networkA], /interface vlan 20\n ip address 192\.0\.2\.2\/24\n no ip redirects\n hsrp version 2\n hsrp 20\n  priority 110\n  ip 192\.0\.2\.1/);
  assert.match(files[networkB], /ip address 192\.0\.2\.3\/24[\s\S]*priority 100\n  ip 192\.0\.2\.1/);
  assert.doesNotMatch(files[networkA] + files[networkB], /STANDALONE|interface Ethernet1\/(?:48|49|50)\b|interface port-channel 100\n shutdown|^ip route|mgmt0|^copy /m);
});

test("Nexus vPC independently gates setup, both network files and target changes", () => {
  const input = project(ready);
  const brokenBaseline = generate({ ...input, platform: { ...input.platform, dns: "invalid" } });
  assert.ok(brokenBaseline.issues.some(({ path }) => path === "platform.dns"));
  assert.ok(!brokenBaseline.previewBlocks.some(({ file }) => file === baselineA || file === baselineB));
  assert.deepEqual(brokenBaseline.files.map(({ name }) => name), [preflight, networkA, networkB, checklist]);
  for (const name of [networkA, networkB]) {
    assert.equal(brokenBaseline.files.find((f) => f.name === name)?.text, filesOf(input)[name]);
  }
  const broken = { ...ready, primaryPorts: "47-48,access,20" };
  assert.ok(generate(project(broken)).issues.some(({ path, line }) => path === "deployment.primaryPorts" && line === 1));
  assert.deepEqual(Object.keys(filesOf(project(broken))), [preflight, baselineA, baselineB, checklist]);
  const beforeJoin = { ...broken, observation: undefined, reviewed: undefined, prepReviewed: true as const };
  assert.deepEqual(Object.keys(filesOf({ ...project(beforeJoin), platform: { timeout: "-1" } })),
    [preflight, ...vpcSetupFiles, checklist]);
  for (const bad of [
    project({ ...ready, domainId: "1001" }), project({ ...ready, domainId: "42\ncopy running-config startup-config" }),
    project({ ...ready, peerHostname: "LAB-VPC-A" }), project({ ...ready, keepalivePrimary: "169.254.0.0/31" }),
    project(ready, "N9K-C93180YC-EX", "10.4(8)M"), project(ready, "N9K-C93108TC-FX3", "10.3(9)M"),
  ]) assert.ok(Object.keys(filesOf(bad)).every((name) => !name.endsWith(".cli")));
  const noRoot = filesOf(project({ ...ready, stpRoot: false, gateways: "" }));
  assert.doesNotMatch(noRoot[networkA] + noRoot[networkB], /spanning-tree vlan|feature hsrp|peer-gateway/);
});

test("vPC previews both peers before setup or pair confirmation without adding deployable files", () => {
  const input = { ...project(), platform: { dns: "203.0.113.53" } };
  const pending = generate(input);
  assert.deepEqual(pending.files.map(({ name }) => name), [preflight, checklist]);
  assert.deepEqual(pending.blocks, []);
  const released = { ...filesOf({ ...input, deployment: { ...plan, prepReviewed: true } }),
    ...filesOf({ ...input, deployment: ready }) };
  assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [...vpcSetupFiles, baselineA, baselineB, networkA, networkB]);
  for (const { file, cli } of pending.previewBlocks) assert.equal(cli, released[file]);
  const reserved = generate(project({ ...plan, primaryPorts: "47-48,access,20" }));
  assert.ok(reserved.previewBlocks.every(({ file }) => file !== networkA && file !== networkB));
  assert.deepEqual(generate(project({ ...plan, keepalivePrimary: "169.254.0.0/31" })).previewBlocks, []);
});

test("9336C-FX2 vPC preview reserves native ports through both peer verification stages", () => {
  const model = "N9K-C9336C-FX2";
  const result = generate(project({ ...plan, primaryPorts: "32-33,access,20" }, model));
  assert.ok(result.device);
  const preview = Object.fromEntries(result.previewBlocks.map(({ file, cli }) => [file, cli]));
  assert.deepEqual(Object.keys(preview), [...vpcSetupFiles, baselineA, baselineB, networkA, networkB]);
  assert.deepEqual(result.files.map(({ name }) => name), [preflight, checklist]);
  assert.match(preview[networkA], /^interface Ethernet1\/33\n shutdown/m);
  assert.doesNotMatch(preview[networkA] + preview[networkB], /^interface Ethernet1\/(?:34|35|36)$/m);
  assert.deepEqual(pairedSwitchDataPorts(result.device, plan, 0).slice(-3).map(({ name }) => name),
    ["Ethernet1/31", "Ethernet1/32", "Ethernet1/33"]);
  const settings = { ...ready, primaryPorts: "32-33,access,20" };
  const deployed = filesOf(project(settings, model));
  assert.equal(deployed[networkA], preview[networkA]);
  assert.equal(deployed[networkB], preview[networkB]);
  assert.equal(filesOf(project({ ...settings, reviewed: undefined }, model))[networkA], undefined);
  const mgmt = generate(project({ ...plan, keepaliveMode: "management", oobAddressA: "198.51.100.21", oobAddressB: "198.51.100.22",
    primaryPorts: "34,access,20" }, model));
  assert.match(mgmt.previewBlocks.find(({ file }) => file === networkA)?.cli ?? "", /^interface Ethernet1\/34\n shutdown/m);
  assert.match(mgmt.previewBlocks.find(({ file }) => file === vpcSetupFiles[0])?.cli ?? "",
    /peer-keepalive destination 198\.51\.100\.22 source 198\.51\.100\.21 vrf management/);
  const collision = generate(project({ ...ready, peerLinkB2: "Ethernet1/34" }, model));
  assert.ok(collision.issues.some(({ path, message }) => path === "deployment.keepalivePortB" && /tách riêng.*peer-link/.test(message)));
  assert.deepEqual(collision.previewBlocks, []);
  assert.deepEqual(collision.files.map(({ name }) => name), [preflight, checklist]);
});

test("Nexus vPC v2 draft restores design, but requires new physical and pair evidence", () => {
  const initial = newDeployment("nexus-vpc");
  assert.equal(initial.kind, "nexus-vpc");
  assert.equal(initial.kind === "nexus-vpc" && initial.stpRoot, false);
  const input = project({ ...ready, prepReviewed: true });
  const json = serializeDraft(input);
  assert.doesNotMatch(json, /observation|prepReviewed|reviewed|aCount/);
  const edited = JSON.parse(json);
  assert.equal(edited.version, 2);
  Object.assign(edited.project.deployment, { observation: ready.observation, prepReviewed: true, reviewed: true });
  const restored = readDraft(JSON.stringify(edited));
  assert.deepEqual(restored.deployment, plan);
  assert.deepEqual(Object.keys(filesOf(restored)), [preflight, checklist]);
  const reset = resetDeploymentReview(input.deployment);
  assert.equal(reset?.kind === "nexus-vpc" && reset.observation, undefined);
  assert.equal(reset?.kind === "nexus-vpc" && reset.prepReviewed, undefined);
});

const customLinks = { peerLinkId: "220", peerLinkA1: "Ethernet1/51", peerLinkA2: "Ethernet1/52",
  peerLinkB1: "Ethernet1/53", peerLinkB2: "Ethernet1/54", keepalivePortA: "Ethernet1/45", keepalivePortB: "Ethernet1/47" };

test("vPC per-peer uplink and direct keepalive selections drive preview, wiring and downstream reservations", () => {
  const settings = { ...plan, ...customLinks, primaryPorts: "47,access,20\n53,trunk,20+30,30", secondaryPorts: "51,access,20" };
  const result = generate(project(settings));
  const preview = Object.fromEntries(result.previewBlocks.map(({ file, cli }) => [file, cli]));
  assert.match(preview[vpcSetupFiles[0]], /interface Ethernet1\/45\n shutdown\n no switchport[\s\S]*interface Ethernet1\/51\n[\s\S]*channel-group 220 mode active[\s\S]*interface Ethernet1\/52\n/);
  assert.doesNotMatch(preview[vpcSetupFiles[0]], /interface Ethernet1\/(?:47|48|49|50|53|54)\n/);
  assert.match(preview[vpcSetupFiles[1]], /interface Ethernet1\/47\n[\s\S]*interface Ethernet1\/53\n[\s\S]*interface Ethernet1\/54\n/);
  assert.match(preview[networkA], /interface port-channel 220\n switchport trunk allowed vlan add 20,30[\s\S]*interface Ethernet1\/53\n/);
  assert.match(preview[networkB], /interface Ethernet1\/51\n/);
  assert.deepEqual(result.files.map(({ name }) => name), [preflight, checklist]);
  const files = filesOf(project({ ...settings, prepReviewed: true }));
  assert.equal(files[vpcSetupFiles[0]], preview[vpcSetupFiles[0]]);
  assert.match(files[checklist], /Peer-link 1 · 100G \| Ethernet1\/51 \| Ethernet1\/53 \|/);
  assert.match(files[checklist], /VRF VPCKA \| Ethernet1\/45 · 198\.51\.100\.1\/31 \| Ethernet1\/47 · 198\.51\.100\.0\/31 \|/);
  assert.match(files[preflight], /^show running-config interface port-channel 220$/m);
  assert.doesNotMatch(files[preflight], /port-channel 100$/m);
  assert.ok(result.device);
  assert.equal(pairedSwitchDataPorts(result.device, settings, 0).some(({ name }) => name === "Ethernet1/51"), false);
  assert.equal(pairedSwitchDataPorts(result.device, settings, 1).some(({ name }) => name === "Ethernet1/51"), true);
  const imported = preparePairedSwitchBatch("Type\tPorts A\tPorts B\tMode\tVLAN\nport\t52\t50\taccess\t20", result.device, settings);
  assert.ok("error" in imported);
  assert.match(imported.error, /Peer A.*Ethernet1\/52.*peer-link/);
  const usedId = generate(project({ ...settings, lags: "220,active,1,3,access,20" }));
  assert.ok(usedId.issues.some(({ message }) => /Port-channel 220 dành cho peer-link/.test(message)));
  assert.ok(usedId.previewBlocks.every(({ file }) => file !== networkA && file !== networkB));
});

test("Nexus vPC can use already configured management IPv4s and releases dedicated keepalive ports for data", () => {
  const settings = { ...plan, ...customLinks, keepaliveMode: "management" as const, keepalivePrimary: "",
    oobAddressA: "192.0.2.21", oobAddressB: "198.51.100.22", primaryPorts: "45,access,20", secondaryPorts: "47,access,20" };
  const files = filesOf(project({ ...settings, prepReviewed: true }));
  assert.match(files[vpcSetupFiles[0]], /peer-keepalive destination 198\.51\.100\.22 source 192\.0\.2\.21 vrf management/);
  assert.match(files[vpcSetupFiles[1]], /peer-keepalive destination 192\.0\.2\.21 source 198\.51\.100\.22 vrf management/);
  assert.doesNotMatch(files[vpcSetupFiles[0]] + files[vpcSetupFiles[1]], /^interface mgmt0|\bVPCKA\b|^ ip address|^ ip route/m);
  assert.match(files[preflight], /^show running-config interface mgmt0$/m);
  assert.match(files[checklist], /Keepalive · VRF management \| mgmt0 · 192\.0\.2\.21 \| mgmt0 · 198\.51\.100\.22 \| Qua switch OOB/);
  const pending = generate(project(settings));
  assert.match(pending.previewBlocks.find(({ file }) => file === networkA)?.cli ?? "", /interface Ethernet1\/45\n/);
  assert.match(pending.previewBlocks.find(({ file }) => file === networkB)?.cli ?? "", /interface Ethernet1\/47\n/);
  const restored = readDraft(serializeDraft(project({ ...settings, reviewed: true, prepReviewed: true, observation: ready.observation })));
  assert.deepEqual(restored.deployment, settings);
});

test("vPC link IDs, native port ranges, duplicate links and management addresses are checked before output", () => {
  const readyCustom = { ...ready, ...customLinks };
  for (const [patch, field] of [
    [{ peerLinkId: "220\nshow running-config" }, "peerLinkId"],
    [{ peerLinkId: "4097" }, "peerLinkId"],
    [{ peerLinkA1: "Ethernet1/49/1" }, "peerLinkA1"],
    [{ peerLinkA2: "Ethernet1/51" }, "peerLinkA2"],
    [{ peerLinkB2: "Ethernet1/60" }, "peerLinkB2"],
    [{ keepalivePortB: "Ethernet1/51" }, "keepalivePortB"],
    [{ keepaliveMode: "management", oobAddressA: "192.0.2.10", oobAddressB: "192.0.2.10" }, "oobAddressB"],
    [{ keepaliveMode: "management", oobAddressA: "169.254.0.1", oobAddressB: "192.0.2.10" }, "oobAddressA"],
    [{ keepaliveMode: "management", oobAddressA: "192.0.2.11", oobAddressB: "192.0.2.10\nshow running-config" }, "oobAddressB"],
  ] as const) {
    const result = generate(project({ ...readyCustom, ...patch }));
    assert.equal(result.previewBlocks.length, 0, field);
    assert.deepEqual(result.files.map(({ name }) => name), [preflight, checklist]);
    assert.ok(result.issues.some(({ path }) => path === `deployment.${field}`), field);
    assert.doesNotMatch(result.files.find(({ name }) => name === preflight)?.text ?? "", /^show running-config$/m);
  }
  const repeatedPort = filesOf(project({ ...readyCustom, peerLinkA2: customLinks.peerLinkA1 }));
  assert.match(repeatedPort[checklist], /Peer-link 2 · 100G \| TBD \| Ethernet1\/54/);
  const repeatedIp = filesOf(project({ ...readyCustom, keepaliveMode: "management", oobAddressA: "192.0.2.10", oobAddressB: "192.0.2.10" }));
  assert.match(repeatedIp[checklist], /mgmt0 · 192\.0\.2\.10 \| mgmt0 · TBD/);
  const fx2 = generate(project({ ...plan, ...customLinks, peerLinkB2: "Ethernet1/60" }, "N9K-C93240YC-FX2"));
  assert.match(fx2.previewBlocks.find(({ file }) => file === vpcSetupFiles[1])?.cli ?? "", /interface Ethernet1\/60\n/);
});
