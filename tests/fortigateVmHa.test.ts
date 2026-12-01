import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { supportsFortiGateHa, type FortiGateHaInput } from "../src/deployment.ts";
import { readDraft, retargetFirmwareDesign, serializeDraft } from "../src/draft.ts";
import { fgcpVmHeartbeatPair } from "../src/fgcpVmDesign.ts";
import { fgcpVmPrepCommands, readFgcpVmPreparation } from "../src/fgcpVmPreparation.ts";
import { readFortiGateVmHaStatus, renderFortiGateVmHa } from "../src/fortigateVmHa.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const base: ProjectInput = {
  device: { vendor: "fortinet", model: "FG-VM64", version: "7.6.8", build: "3744", hostname: "lab-vm-a" },
  profile: "standard", baseline: {}, aggregates: [], vlans: [], physical: [],
};
const design: FortiGateHaInput = { kind: "fortigate-ha", peerHostname: "lab-vm-b", groupName: "Lab_VM", groupId: "44",
  sessionPickup: true, wanPort: "", lanPort: "", vmHeartbeatPort: "port4", vmAddressA: "192.0.2.1/30" };
const serials = { a: "FGVM020000000001", b: "FGVM020000000002" };
const hostnames = { a: base.device.hostname, b: design.peerHostname };
const macs = { a: "02:00:00:00:aa:04", b: "02:00:00:00:bb:04" };
const build = "03-ha-cluster-baseline.cli";
const aGuide = "01-ha-node-a.md";
const bGuide = "02-ha-node-b.md";
const network = "02-interfaces.cli";
type Side = keyof typeof serials;

function status(model: string, host: string, serial: string, mode: string, { version, build } = base.device) {
  return [`Version: ${model} v${version},build${build},260101 (GA.M)`, `Serial-Number: ${serial}`, `Hostname: ${host}`,
    "License Status: Valid", "VM Resources: 2 CPU/2 allowed, 4096 MB RAM", "Operation Mode: NAT", "Current virtual domain: root",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Virtual domain configuration: disable", `Current HA mode: ${mode}`];
}

function prepText(side: Side, model: string, firmware = base.device) {
  const host = model;
  const [system, nic, show, ref] = fgcpVmPrepCommands("port4").map((cmd) => `${host} # ${cmd}`);
  return [system, ...status(model, host, serials[side], "standalone", firmware), nic,
    "if=port4 family=00 type=1 index=6 mtu=1500 link=0 master=0", `Qdisc=mq hw_addr=${macs[side]}`,
    show, "config system interface", 'edit "port4"', 'set vdom "root"', "set type physical", "set mode static",
    "set ip 0.0.0.0 0.0.0.0", "unset allowaccess", "next", "end", ref, "The total reference number is 0", `${host} #`].join("\n");
}

function observationText(side: Side, model: string, active: Side = "b", firmware = base.device) {
  const standby = active === "a" ? "b" : "a";
  const isActive = side === active;
  const role = isActive ? "primary" : "secondary";
  const prompt = `${hostnames[side]} (${isActive ? "Primary" : "Secondary"}) #`;
  const ip = (side: Side) => side === "a" ? "192.0.2.1" : "192.0.2.2";
  const members = [
    `Primary : ${hostnames[active]}, ${serials[active]}, HA cluster index = 1`,
    `Secondary : ${hostnames[standby]}, ${serials[standby]}, HA cluster index = 0`,
  ];
  const roles = [`Primary: ${serials[active]}, HA operating index = 0`, `Secondary: ${serials[standby]}, HA operating index = 1`];
  return [`${prompt} get system status`, ...status(model, hostnames[side], serials[side], `a-p, ${role}`, firmware), prompt,
    `${prompt} get system ha status`, "HA Health Status: OK", `Model: ${model}`, "Mode: HA A-P",
    "Group Name: Lab_VM", "Group ID: 44", `Cluster state change time: 2026-10-01 02:01:0${side === "a" ? "1" : "2"}`,
    "ses_pickup: enable, ses_pickup_delay=disable", "override: disable",
    `unicast_hb: peerip=${ip(side === "a" ? "b" : "a")}, myip=${ip(side)}, hasync_port='port4'`,
    "Configuration Status:", ...Object.values(serials).map((serial) => `${serial}(updated 3 seconds ago): in-sync`),
    "HBDEV stats:", ...Object.values(serials).flatMap((serial) => [`${serial}(updated 3 seconds ago):`, "port4: physical/00, up"]),
    ...(isActive ? members : [...members].reverse()), "number of vcluster: 1", `vcluster 1: ${isActive ? "work" : "standby"} ${ip(active)}`,
    ...(isActive ? roles : [...roles].reverse()), `${prompt} show system interface port4`, "config system interface",
    'edit "port4"', 'set vdom "root"', `set ip ${ip(side)} 255.255.255.252`, "set type physical", "next", "end", prompt].join("\n");
}

function files(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

function prepared(input: ProjectInput) {
  const device = findDevice(input.device)!;
  const model = device.model.replace("FG-", "FortiGate-");
  const a = readFgcpVmPreparation(prepText("a", model, input.device), { device, port: "port4" });
  const b = readFgcpVmPreparation(prepText("b", model, input.device), { device, port: "port4" });
  if (a.error !== undefined || b.error !== undefined) assert.fail(a.error ?? b.error);
  return { ...design, vmPreparation: { a: a.observation, b: b.observation }, haPrepReviewed: true as const };
}

function joined(input: ProjectInput, settings = design, active: Side = "b") {
  const device = findDevice(input.device)!;
  const model = device.model.replace("FG-", "FortiGate-");
  const a = readFortiGateVmHaStatus(observationText("a", model, active, input.device), device, input.device.hostname, settings, "a");
  const b = readFortiGateVmHaStatus(observationText("b", model, active, input.device), device, input.device.hostname, settings, "b");
  if (a.error !== undefined || b.error !== undefined) assert.fail(a.error ?? b.error);
  return { ...settings, vmStatus: { a: a.observation, b: b.observation } };
}

test("exact private-cloud profiles, standalone baseline, and host address calculation", () => {
  assert.equal(supportsFortiGateHa(findDevice(base.device)), true);
  assert.equal(supportsFortiGateHa(findDevice({ ...base.device, model: "FG-VM64-KVM" })), true);
  assert.equal(supportsFortiGateHa(findDevice({ ...base.device, model: "FG-VM64-HV" })), true);
  for (const model of ["FG-ARM64-KVM", "FG-VM64-KVM-AHV", "FG-VM64-AWS"]) {
    assert.equal(supportsFortiGateHa(findDevice({ ...base.device, model })), false, model);
  }
  assert.equal(supportsFortiGateHa({ ...findDevice(base.device)!, version: "7.6.7" }), false);
  assert.match(files(base)["01-baseline.cli"], /set hostname "lab-vm-a"/);
  assert.equal(fgcpVmHeartbeatPair("192.0.2.2/30")?.b.address, "192.0.2.1");
  assert.equal(fgcpVmHeartbeatPair("192.0.2.1/31")?.b.address, "192.0.2.0");
  assert.equal(fgcpVmHeartbeatPair("192.0.2.6/29", "192.0.2.1")?.b.address, "192.0.2.1");
  for (const [a, b] of [["192.0.2.1/32", ""], ["192.0.2.1/30", "192.0.2.1"], ["192.0.2.1/30", "192.0.2.3"],
    ["192.0.2.1/24", "198.51.100.2"], ["192.0.2.1/24", ""]]) assert.equal(fgcpVmHeartbeatPair(a, b), undefined);
});

test("verified per-VM vNICs unlock reciprocal unicast guides and withhold common files until both nodes sync", () => {
  const early = files({ ...base, deployment: design });
  assert.equal(early[aGuide], undefined);
  assert.equal(early[build], undefined);
  const opened = prepared(base);
  const ready = files({ ...base, deployment: opened });
  assert.match(ready[aGuide], /FGVM020000000001[\s\S]*set ip 192\.0\.2\.1 255\.255\.255\.252[\s\S]*set unicast-hb-peerip 192\.0\.2\.2/);
  assert.match(ready[bGuide], /FGVM020000000002[\s\S]*set ip 192\.0\.2\.2 255\.255\.255\.252[\s\S]*set unicast-hb-peerip 192\.0\.2\.1/);
  assert.doesNotMatch(ready[aGuide], /^\s*set password\b|edit "port1"/m);
  assert.equal(ready[build], undefined);
  const { vmStatus } = joined(base, opened);
  assert.ok(vmStatus?.a && vmStatus.b);
  const one = files({ ...base, deployment: { ...opened, vmStatus: { a: vmStatus.a } } });
  assert.equal(one[aGuide], undefined);
  assert.equal(one[build], undefined);
  assert.equal(files({ ...base, deployment: { ...opened, vmPairRead: true } })[aGuide], undefined);
});

test("Private-cloud VM profiles preview reciprocal unicast settings before vNIC or cluster readback", () => {
  for (const model of ["FG-VM64", "FG-VM64-KVM", "FG-VM64-HV"]) {
    const device = findDevice({ ...base.device, model })!;
    const pending = renderFortiGateVmHa(design, device, hostnames.a, false);
    const previews = new Map(pending.previewBlocks?.map(({ file, cli }) => [file, cli]));
    assert.match(previews.get(aGuide) ?? "", /edit "port4"[\s\S]*set ip 192\.0\.2\.1 255\.255\.255\.252[\s\S]*set unicast-hb-peerip 192\.0\.2\.2/);
    assert.match(previews.get(bGuide) ?? "", /edit "port4"[\s\S]*set ip 192\.0\.2\.2 255\.255\.255\.252[\s\S]*set unicast-hb-peerip 192\.0\.2\.1/);
    assert.doesNotMatch([...previews.values()].join("\n"), /set password|FGVM020000|02:00:00:00:/);
    assert.deepEqual(pending.previewBlocks?.map(({ steps }) => steps?.length), [3, 3]);
    for (const [index, block] of (pending.previewBlocks ?? []).entries()) {
      const [assign, enter, finish] = block.steps!;
      assert.ok(assign.cli.includes(`set ip 192.0.2.${index + 1} 255.255.255.252`));
      assert.match(assign.cli, /config system global\n {4}set hostname ".*"\nend\n$/);
      assert.doesNotMatch(assign.cli, /config system ha|set group-id|set unicast-hb/);
      assert.equal(enter.cli, "config system ha\n    set mode a-p\n");
      assert.match(enter.detail ?? "", /IP heartbeat, VRF 0.*vNIC heartbeat đứng riêng.*giữ nguyên ngữ cảnh/i);
      assert.match(finish.cli, /^ {4}set group-id \d+\n[\s\S]*\nend\n$/);
      assert.ok(finish.cli.includes(`set unicast-hb-peerip 192.0.2.${2 - index}`));
      assert.match(finish.detail ?? "", /set password .*config system ha.*cùng mật khẩu/);
      assert.equal(block.cli, assign.cli + enter.cli + finish.cli);
    }
    assert.deepEqual(pending.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
    assert.equal(pending.ready, false);
    assert.equal(renderFortiGateVmHa({ ...design, vmHeartbeatPort: "port1" }, device, hostnames.a, false).previewBlocks, undefined);
    assert.equal(renderFortiGateVmHa({ ...design, vmAddressB: "192.0.2.1" }, device, hostnames.a, false).previewBlocks, undefined);
  }
});

test("Hyper-V documents host wiring and verifies both exact guest consoles before export", () => {
  const hyperv = { ...base, device: { ...base.device, model: "FG-VM64-HV" },
    physical: [{ port: "port2", alias: "Data", cidr: "203.0.113.1/28" }],
    platform: { virtualPortsReviewed: "yes" } };
  const device = findDevice(hyperv.device)!;
  assert.equal(supportsFortiGateHa({ ...device, hypervisor: "KVM" }), false);
  assert.match(readFgcpVmPreparation(prepText("a", "FortiGate-VM64-KVM"), { device, port: "port4" }).error ?? "", /FG-VM64-HV/);
  assert.match(readFortiGateVmHaStatus(observationText("b", "FortiGate-VM64"), device, hostnames.a, design, "b").error ?? "", /FG-VM64-HV/);
  const pending = generate({ ...hyperv, deployment: design });
  assert.match(pending.previewBlocks.find(({ file }) => file === build)?.cli ?? "", /config log memory setting/);
  assert.match(pending.previewBlocks.find(({ file }) => file === network)?.cli ?? "", /edit "port2"/);
  assert.doesNotMatch(pending.previewBlocks.map(({ cli }) => cli).join("\n"), /-MacAddressSpoofing|^\s*set password\b/m);
  const prep = prepared(hyperv);
  const ready = files({ ...hyperv, deployment: prep });
  assert.match(ready[aGuide], /Windows Server 2022.*Get-VMNetworkAdapter.*external vSwitch/);
  assert.match(ready["review-checklist.md"], /external vSwitch.*VLAN Layer 2 riêng/);
  assert.equal(ready[build], undefined);
  const full = joined(hyperv, prep);
  assert.equal(files({ ...hyperv, deployment: { ...full, vmStatus: { a: full.vmStatus?.a } } })[build], undefined);
  const synced = generate({ ...hyperv, deployment: full });
  assert.match(synced.files.find(({ name }) => name === build)?.detail ?? "", /Primary lab-vm-b/);
  assert.match(synced.files.find(({ name }) => name === network)?.text ?? "", /edit "port2"[\s\S]*set ip 203\.0\.113\.1 255\.255\.255\.240/);
});

test("FortiGate-VM HA renders and verifies all three hypervisors on six exact releases", () => {
  for (const [version, imageBuild] of [
    ["7.2.13", "1762"], ["7.4.12", "2902"], ["7.6.6", "3652"], ["7.6.7", "3704"], ["7.6.8", "3744"], ["8.0.0", "0167"],
  ]) {
    for (const model of ["FG-VM64", "FG-VM64-KVM", "FG-VM64-HV"]) {
      const input = { ...base, device: { ...base.device, model, version, build: imageBuild } };
      const pending = generate({ ...input, deployment: design });
      assert.ok(pending.device && supportsFortiGateHa(pending.device), `${model} ${version}`);
      assert.match(pending.previewBlocks.find(({ file }) => file === bGuide)?.cli ?? "", /set unicast-hb-peerip 192\.0\.2\.1/);
      assert.match(pending.previewBlocks.find(({ file }) => file === build)?.cli ?? "", /config log memory setting/);
      const setup = files({ ...input, deployment: prepared(input) });
      assert.ok(setup[aGuide].includes(`fortigate/${version}/administration-guide/871027`));
      if (model === "FG-VM64-HV") {
        const host = version.startsWith("7.2.") || version.startsWith("7.4.") ? "Hyper-V Server 2019" : "Windows Server 2022";
        assert.ok(setup[aGuide].includes(host));
      }
      assert.equal(setup[build], undefined);
      const synced = files({ ...input, deployment: joined(input) });
      assert.match(synced[build], /config log memory setting/);
      assert.ok(synced["review-checklist.md"].includes(`FortiOS ${version} build ${imageBuild}`));
    }
  }
});

test("retargeting VM firmware preserves HA design and requires current build evidence for export", () => {
  const before = { ...base, deployment: joined(base, prepared(base)) };
  const updated = retargetFirmwareDesign(before, { ...base.device, version: "8.0.0", build: "0167" });
  const deployment = updated.deployment as FortiGateHaInput;
  assert.equal(deployment.vmAddressA, design.vmAddressA);
  assert.equal(deployment.vmPreparation, undefined);
  assert.equal(deployment.vmStatus, undefined);
  assert.ok(generate(updated).previewBlocks.some(({ file }) => file === aGuide));
  assert.equal(files(updated)[build], undefined);
  const current = findDevice(updated.device)!;
  assert.ok(readFortiGateVmHaStatus(observationText("a", "FortiGate-VM64"), current, hostnames.a, deployment, "a").error);
  assert.ok(readFgcpVmPreparation(prepText("a", "FortiGate-VM64"), { device: current, port: "port4" }).error);
  assert.equal(files({ ...updated, deployment: before.deployment })[build], undefined);
  assert.match(files({ ...updated, deployment: joined(updated, deployment) })[build], /config log memory setting/);
});

test("binds post-join reads to both exact devices and reciprocal unicast endpoints", () => {
  const device = findDevice(base.device)!;
  const input = prepared(base);
  const text = observationText("b", "FortiGate-VM64");
  for (const invalid of [text.replace("peerip=192.0.2.1", "peerip=192.0.2.3"), text.replace("physical/00, up", "physical/00, down"),
    text.replace("in-sync", "out-of-sync"), text.replace("License Status: Valid", "License Status: Duplicate copy"),
    text.replace("2 CPU/2 allowed", "8 CPU/2 allowed"),
    text.replaceAll(serials.b, "FGVM020000000003"), text.replace("build3744", "build3704"), text.replace("255.255.255.252", "255.255.255.248"),
    text.replace("set type physical\nnext", "set type physical\nset allowaccess https ssh\nnext"),
    text.replace("set type physical\nnext", "set type physical\nconfig ipv6\nset ip6-allowaccess https\nend\nnext"),
    text.replace("set type physical\nnext", "set type physical\nset role lan\nnext"),
    text.replace(/\nlab-vm-b \(Primary\) #$/, "\nlab-vm-b (Secondary) #"),
    text.replace(/\nlab-vm-b \(Primary\) #$/, "\nother #")]) {
    assert.ok(readFortiGateVmHaStatus(invalid, device, base.device.hostname, input, "b").error, invalid.slice(0, 90));
  }
  assert.ok(readFortiGateVmHaStatus(text, device, base.device.hostname, input, "a").error);
  const verified = joined(base, input);
  const { a, b } = verified.vmStatus!;
  assert.ok(a && b);
  for (const stale of [{ ...a, mask: "255.255.255.248" }, { ...a, primary: "a" as const },
    { ...a, resources: { vcpu: 4, vcpuLimit: 4, ramMb: 4096 } }]) {
    assert.equal(files({ ...base, deployment: { ...verified, vmStatus: { a: stale, b } } })[build], undefined);
  }
});

test("cluster network follows the verified Primary and protects the heartbeat interface and subnet", () => {
  const deployment = joined(base);
  const plan = { ...base, deployment, physical: [{ port: "port2", cidr: "203.0.113.1/28", alias: "Data" }],
    platform: { virtualPortsReviewed: "yes" } };
  const generated = generate(plan);
  const exported = files(plan);
  assert.match(exported[build], /config log memory setting/);
  assert.doesNotMatch(exported[build], /set hostname|config system ha/);
  assert.match(exported[network], /edit "port2"[\s\S]*set ip 203\.0\.113\.1 255\.255\.255\.240/);
  assert.match(generated.files.find(({ name }) => name === network)?.detail ?? "", /Primary lab-vm-b/);
  assert.equal(files({ ...plan, platform: {} })[network], undefined);
  assert.equal(files({ ...plan, physical: [{ ...plan.physical[0], port: "port4" }] })[network], undefined);
  assert.equal(files({ ...plan, physical: [{ ...plan.physical[0], cidr: "192.0.2.10/24" }] })[network], undefined);
  assert.match(files({ ...plan, physical: [{ ...plan.physical[0], cidr: "192.0.2.10/24" }] })[build], /config log memory setting/);
  const draft = serializeDraft(plan);
  assert.doesNotMatch(draft, /vmStatus|vmPreparation|virtualPortsReviewed|FGVM02/);
  const restored = readDraft(draft);
  assert.equal(files(restored)[build], undefined);
  assert.equal(files({ ...restored, deployment: joined(restored, restored.deployment as FortiGateHaInput) })[network], undefined);
  const kvm = { ...base, device: { ...base.device, model: "FG-VM64-KVM" } };
  assert.match(files({ ...kvm, deployment: joined(kvm, prepared(kvm), "a") })["review-checklist.md"], /Primary.*lab-vm-a/);
});
