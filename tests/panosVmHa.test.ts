import assert from "node:assert/strict";
import { test } from "node:test";
import type { PanosHaInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { panosHaSetupFiles, readPanosVmHaPair, supportsPanosHa } from "../src/panosHa.ts";
import { readPanosVmHaObservation } from "../src/panosVmHaObservation.ts";
import { paloalto } from "../src/platforms/paloalto.ts";

const version = "11.2.16-h2";
const hostnames = { a: "lab-vm-a", b: "lab-vm-b" };
const management = { a: "192.0.2.11", b: "192.0.2.12" };
const backup = { a: "198.51.100.5", b: "198.51.100.6" };
const settings: PanosHaInput = {
  kind: "panos-ha", peerHostname: hostnames.b, groupId: "7",
  managementA: management.a + "/24", managementB: management.b + "/24", gatewayA: "192.0.2.1", gatewayB: "",
  ha1A: "", ha1BackupA: backup.a + "/30", ha2A: "", heartbeatBackup: false,
};
const design = { layer3: "ethernet1/2 203.0.113.2/29 untrust\nethernet1/1 - -", subinterfaces: "ethernet1/1 20 10.0.20.1/24 users" };
const networkFile = "06-panos-ha-active-network.cli";
const baselineFiles = ["03-panos-ha-active-baseline.cli", "04-panos-ha-passive-baseline.cli"];
const guides = ["00-preflight-readonly.txt", "review-checklist.md"];

function device(model = "VM-100-ESXi", release = version) {
  const entry = paloalto.devices.find((entry) => entry.model === model && entry.version === release);
  assert.ok(entry);
  return entry;
}

function project(deployment = settings, target = device(), platform = design): ProjectInput {
  const { model, vendor, version, build } = target;
  return { device: { model, vendor, version, build, hostname: hostnames.a }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], deployment, platform };
}

// Synthetic output using the documented PAN-OS VM identity and HA status fields.
function capture(side: "a" | "b", target: DeviceCatalogEntry, joined = false, last = 4) {
  const peer = side === "a" ? "b" : "a";
  const role = side === "a" ? "passive" : "active";
  const peerRole = side === "a" ? "active" : "passive";
  const host = joined ? hostnames[side] : "PAN-VM";
  const prompt = `admin@${host}>`;
  const credential = side === "a" ? "007900000000001" : "007900000000002";
  const mac = `02:00:00:00:0${side}:`;
  const driver = target.hypervisor === "ESXi" ? "vmxnet3" : "virtio_net";
  const links = [
    ["HA1 Control Link Information", "management"],
    ["HA1 Backup Control Link Information", "ethernet1/3"],
    ["HA2 Data Link Information", "ethernet1/4"],
  ].flatMap(([label, port]) => [
    `    ${label}:`,
    `      Interface: ${port}`,
    "      Link State: Up; Setting: auto",
    ...(label.startsWith("HA1 Backup") ? [`      IP Address: ${backup[side]}/30`] : []),
  ]);
  const info = (node: "a" | "b", state: string) => [
    "    Mode: Active-Passive", `    State: ${state} (last 4 minutes)`,
    "    Device Information:", "      Model: PA-VM", `      Management IPv4 Address: ${management[node]}/24`,
    "    Version Information:", `      Build Release: ${version}`,
  ];
  return [
    `${prompt} show system info`,
    `hostname: ${host}`, `ip-address: ${management[side]}`, "netmask: 255.255.255.0",
    "default-gateway: 192.0.2.1", "ip-assignment: static", `mac-address: ${mac}00`, "model: PA-VM", `serial: ${credential}`,
    `vm-license: ${target.model.slice(0, -target.hypervisor!.length - 1)}`,
    `vm-mode: ${target.hypervisor === "ESXi" ? "VMware ESXi" : "KVM"}`, "vm-cpu-count: 4", `sw-version: ${target.version}`, "",
    `${prompt} debug show vm-series interfaces all`,
    "Interface_name Base-OS_port Base-OS_MAC PCI-ID Driver",
    `mgt eth0 ${mac}00 0000:03:00.0 ${driver}`,
    ...Array.from({ length: last }, (_, index) => {
      const number = index + 1;
      return `Ethernet1/${number} eth${number} ${mac}0${number} 0000:04:0${number}.0 ${driver}`;
    }),
    ...(joined ? [
      "", `${prompt} show high-availability all`, "Group 7:", "  Mode: Active-Passive",
      "  Local Information:", ...info(side, role), ...links, "    State Synchronization: Complete; type: ethernet",
      "  Peer Information:", "    Connection status: up", ...info(peer, peerRole),
      "    HA1 Backup Control Link Information:", `      IP Address: ${backup[peer]}`, "      Connection up",
      "    HA2 Data Link Information:", "      Keep-alive config log-only; status up; Primary HA2 Link",
      "  Configuration Synchronization:", "    Enabled: yes", "    Running Configuration: synchronized",
    ] : []),
    prompt,
  ].join("\n");
}

function prepare(target: DeviceCatalogEntry, lastA = 4, lastB = 4) {
  const a = readPanosVmHaObservation(capture("a", target, false, lastA), target);
  const b = readPanosVmHaObservation(capture("b", target, false, lastB), target);
  assert.ok("observation" in a && "observation" in b);
  return { a: a.observation, b: b.observation };
}

const filesFor = (input: ProjectInput) => Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));

test("VM-Series HA setup uses one pair of vNICs, MGT, a backup /30 and editable priorities", () => {
  for (const model of ["VM-100-ESXi", "VM-300-ESXi", "VM-100-KVM", "VM-300-KVM"]) {
    const target = device(model);
    assert.equal(supportsPanosHa(target), true);
    const vmPreparation = prepare(target);
    const result = generate(project({ ...settings, vmPreparation, prepReviewed: true, priorityA: "80" }, target));
    const pending = generate(project({ ...settings, priorityA: "80" }, target));
    assert.deepEqual(pending.files.map(({ name }) => name), guides);
    assert.deepEqual(pending.previewBlocks.map(({ file }) => file), [...panosHaSetupFiles, ...baselineFiles, networkFile]);
    for (const file of panosHaSetupFiles) {
      assert.equal(pending.previewBlocks.find((block) => block.file === file)?.cli, result.files.find(({ name }) => name === file)?.text);
    }
    assert.deepEqual(result.files.map(({ name }) => name), [guides[0], ...panosHaSetupFiles, guides[1]]);
    assert.ok(result.issues.every(({ path, pending }) => path === "deployment.observation" && pending === true));
    const [, a, b] = result.files.map(({ text }) => text);
    assert.match(a, /ethernet1\/3 ha\nset network interface ethernet ethernet1\/4 ha\n.*ha1 port management/);
    assert.match(a, /ha1-backup ip-address 198\.51\.100\.5/);
    assert.match(b, /ha1-backup ip-address 198\.51\.100\.6/);
    assert.match(a, /peer-ip 192\.0\.2\.12\n.*peer-ip-backup 198\.51\.100\.6/);
    assert.match(a, /device-priority 80[\s\S]*transport ethernet/);
    assert.match(b, /device-priority 110/);
    assert.doesNotMatch(a + b, /interface ha(?:1|2) (?:ip-address|netmask)|^commit|^request |^delete |02:00:00|007900000000/m);
  }
  assert.equal(supportsPanosHa(device("VM-100-ESXi", "11.2.15")), false);
  assert.equal(supportsPanosHa(device("VM-100-Azure")), false);
});

test("VM-Series HA rejects invalid planned ports and never uses joined evidence for setup", () => {
  const target = device();
  const beforeJoin = prepare(target);
  const state = { ...settings, prepReviewed: true, vmPreparation: beforeJoin } as const;
  for (const [patch, field] of [
    [{ vmHa1BackupPort: "ethernet1/1" }, "vmHa1BackupPort"],
    [{ vmHa2Port: "ethernet1/2" }, "vmHa2Port"],
    [{ vmHa2Port: "ethernet1/3" }, "vmHa2Port"],
    [{ vmHa2Port: "ethernet1/5" }, "vmHa2Port"],
    [{ vmHa2Port: "management" }, "vmHa2Port"],
    [{ priorityA: "256" }, "priorityA"],
  ] as const) {
    const attempt = project({ ...state, ...patch }, target);
    assert.deepEqual(Object.keys(filesFor(attempt)), guides);
    assert.ok(generate(attempt).issues.some(({ path }) => path === `deployment.${field}`));
  }
  assert.deepEqual(Object.keys(filesFor(project({ ...state, vmPreparation: prepare(target, 5, 4) }))), guides);
  assert.deepEqual(Object.keys(filesFor(project({ ...settings, prepReviewed: true }))), guides);
  const reserved = generate(project({ ...settings, vmHa2Port: "ethernet1/2" }, target));
  assert.deepEqual(reserved.previewBlocks.map(({ file }) => file), baselineFiles);
  const checked = readPanosVmHaPair({ a: capture("a", target, true), b: capture("b", target, true) }, target, state, hostnames.a);
  assert.ok("observation" in checked, "error" in checked ? checked.error : undefined);
  assert.deepEqual(Object.keys(filesFor(project({ ...state, vmPreparation: checked.preparation }))), guides);
});

test("VM-Series HA shared network follows observed Active and requires a fresh match after reopening", () => {
  const target = device("VM-300-KVM");
  const captures = { a: capture("a", target, true), b: capture("b", target, true) };
  const read = readPanosVmHaPair(captures, target, settings, hostnames.a);
  assert.ok("observation" in read, "error" in read ? read.error : undefined);
  const joined = { ...settings, vmHa1BackupPort: "ethernet1/3", vmHa2Port: "ethernet1/4",
    vmPreparation: read.preparation, observation: read.observation, reviewed: true } as const;
  const cfg = project(joined, target);
  const output = filesFor(cfg);
  const pending = generate(project(settings, target));
  assert.equal(pending.previewBlocks.find(({ file }) => file === networkFile)?.cli, output[networkFile]);
  assert.deepEqual(Object.keys(output), [guides[0], ...baselineFiles, networkFile, guides[1]]);
  assert.match(output[baselineFiles[0]], /hostname lab-vm-b[\s\S]*password-complexity/);
  assert.match(output[baselineFiles[1]], /hostname lab-vm-a/);
  assert.match(output[networkFile], /ethernet1\/2 layer3 ip 203\.0\.113\.2\/29[\s\S]*ethernet1\/1 layer3 units ethernet1\/1\.20 tag 20/);
  assert.doesNotMatch(Object.values(output).filter((_, index) => index > 0 && index < 4).join(""), /^commit|^request |02:00:00|007900000000/m);
  const invalidData = { ...cfg, platform: { ...design, layer3: design.layer3.replace("ethernet1/2", "ethernet1/5") } };
  assert.deepEqual(Object.keys(filesFor(invalidData)), [guides[0], ...baselineFiles, guides[1]]);
  const reservedData = { ...cfg, platform: { ...design, layer3: design.layer3.replace("ethernet1/2", "ethernet1/3") } };
  assert.deepEqual(Object.keys(filesFor(reservedData)), [guides[0], ...baselineFiles, guides[1]]);
  assert.ok(generate(reservedData).issues.some(({ path, message }) => path === "platform.layer3" && /dành riêng cho HA1 Backup/.test(message)));
  assert.deepEqual(Object.keys(filesFor(project({ ...joined, vmHa2Port: "ethernet1/5" }, target))), guides);
  assert.deepEqual(Object.keys(filesFor(project({ ...joined, groupId: "8" }, target))), guides);
  const json = serializeDraft(cfg);
  assert.doesNotMatch(json, /prepReviewed|vmPreparation|observation|serial|mac-address|007900000000/);
  const restored = readDraft(json);
  assert.equal(restored.deployment?.kind === "panos-ha" && restored.deployment.vmHa2Port, "ethernet1/4");
  assert.deepEqual(Object.keys(filesFor(restored)), guides);
  assert.equal(filesFor({ ...cfg, deployment: undefined, platform: { ...design, defaults: "reviewed" } })["02-interfaces.cli"] !== undefined, true);
});

test("VM-Series HA rejects mismatched MGT, peer backup, HA2 and a different prepared VM", () => {
  const target = device();
  const a = capture("a", target, true);
  const b = capture("b", target, true);
  for (const [from, to, expected] of [
    ["netmask: 255.255.255.0", "netmask: 255.255.255.128", /subnet mask/],
    ["default-gateway: 192.0.2.1", "default-gateway: 192.0.2.2", /gateway/],
    ["Management IPv4 Address: 192.0.2.12/24", "Management IPv4 Address: 192.0.2.12/25", /Prefix/],
    ["      Connection up", "      Connection down", /HA1 Backup đang báo Down/],
    ["      Connection up", "", /HA1 Backup cần báo Connection up/],
    ["      IP Address: 198.51.100.6", "      IP Address: 198.51.100.7", /đúng IP của peer/],
    ["Interface: ethernet1/4", "Interface: ethernet1/5", /cần cổng ethernet1\/4/],
    ["State Synchronization: Complete; type: ethernet", "State Synchronization: Complete; type: ip", /đồng bộ phiên/],
    ["    State Synchronization: Complete; type: ethernet", "", /đồng bộ phiên/],
    ["status up; Primary HA2 Link", "status down; Primary HA2 Link", /HA2 keepalive/],
    ["007900000000001", "007900000000003", /serial và MAC/],
  ] as const) {
    const vmPreparation = prepare(target);
    const result = readPanosVmHaPair({ a: a.replace(from, to), b }, target, { ...settings, vmPreparation }, hostnames.a);
    assert.ok("error" in result, from);
    assert.match(result.error, expected, from);
  }
});
