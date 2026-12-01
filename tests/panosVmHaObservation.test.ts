import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry } from "../src/model.ts";
import { panosHaStateCommand } from "../src/panosHaObservation.ts";
import {
  matchedPanosVmHaPorts,
  panosVmHaCommands,
  panosVmHaObservationMaxLength,
  panosVmHaPairError,
  readPanosVmHaJoinedCapture,
  readPanosVmHaObservation,
} from "../src/panosVmHaObservation.ts";
import { paloalto } from "../src/platforms/paloalto.ts";

function profile(model: string, version = "11.2.16-h2"): DeviceCatalogEntry {
  const device = paloalto.devices.find((entry) => entry.model === model && entry.version === version);
  assert.ok(device);
  return device;
}

const esxi = profile("VM-100-ESXi");
const kvm = profile("VM-300-KVM");
const serialA = "007900000000001";
const serialB = "007900000000002";
const macA = "02:00:00:00:0a:00";

interface CaptureOptions {
  node?: "a" | "b";
  device?: DeviceCatalogEntry;
  withDriver?: boolean;
  lastPort?: number;
  state?: "active" | "passive";
}

// Synthetic samples using the output fields shown in the Palo Alto CLI and VM-Series guides.
function capture({ node = "a", device = esxi, withDriver = true, lastPort = 4, state }: CaptureOptions = {}): string {
  const serial = node === "a" ? serialA : serialB;
  const mac = "02:00:00:00:0" + node + ":";
  const prompt = "admin@PAN-VM" + (state ? "(" + state + ")" : "") + ">";
  const driver = device.hypervisor === "KVM" ? " virtio_net" : " vmxnet3";
  return [
    prompt + " " + panosVmHaCommands[0],
    "hostname: PAN-VM",
    "mac-address: " + mac + "00",
    "family: vm",
    "model: PA-VM",
    "serial: " + serial,
    "vm-license: " + device.model.slice(0, device.model.lastIndexOf("-")),
    "vm-mode: " + (device.hypervisor === "KVM" ? "KVM" : "VMware ESXi"),
    "vm-cpuid: " + (device.hypervisor === "KVM" ? "KVM" : "ESX") + ":1111222233334444",
    "cloud-mode: non-cloud",
    "vm-cpu-count: 4",
    "sw-version: " + device.version,
    "vm_series: vm_series-6.0.0-c1000.main",
    "multi-vsys: off",
    "advanced-routing: off",
    "operational-mode: normal",
    "vm-uuid: synthetic-unused-id",
    "",
    prompt + " " + panosVmHaCommands[1],
    device.hypervisor === "KVM" ? "Phoenix_interface Base-OS_port Base-OS_MAC PCI-ID" + (withDriver ? " Driver" : "")
      : "Interface_name Base-OS_port Base-OS_MAC PCI-ID" + (withDriver ? " Driver" : ""),
    "mgt eth0 " + mac + "00 0000:03:00.0" + (withDriver ? driver : ""),
    "Ethernet1/1 eth1 " + mac + "01 0000:04:00.0" + (withDriver ? driver : ""),
    "Ethernet1/" + lastPort + " eth3 " + mac + "04 0000:05:01.0" + (withDriver ? driver : ""),
    "",
    prompt,
  ].join("\n");
}

function observed(output: string, device = esxi) {
  const result = readPanosVmHaObservation(output, device);
  assert.ok("observation" in result, "error" in result ? result.error : undefined);
  return result.observation;
}

function expectError(output: string, expected: RegExp, device = esxi) {
  const result = readPanosVmHaObservation(output, device);
  assert.ok("error" in result);
  assert.match(result.error, expected);
}

test("VM-Series HA reads installed ESXi and KVM vNICs from their named console sessions", () => {
  const vm = observed(capture().replaceAll(" eth", "\teth").replaceAll("\n", "\r\n"));
  assert.equal(vm.hostname, "pan-vm");
  assert.equal(vm.managementMac, macA);
  assert.equal(vm.serial, serialA);
  assert.equal(vm.cpuCount, 4);
  assert.equal(vm.pluginVersion, "vm_series-6.0.0-c1000.main");
  assert.deepEqual(vm.ports, [
    { name: "management", basePort: "eth0", mac: macA, pciId: "0000:03:00.0", driver: "vmxnet3" },
    { name: "ethernet1/1", basePort: "eth1", mac: "02:00:00:00:0a:01", pciId: "0000:04:00.0", driver: "vmxnet3" },
    { name: "ethernet1/4", basePort: "eth3", mac: "02:00:00:00:0a:04", pciId: "0000:05:01.0", driver: "vmxnet3" },
  ]);
  assert.doesNotMatch(JSON.stringify(vm), /synthetic-unused-id|1111222233334444|debug show vm-series/);

  const withoutOptionals = capture({ device: kvm, withDriver: false, lastPort: 24 })
    .replaceAll("admin@", "").replace(/^(?:vm_series|vm-cpu-count):.*\n/gm, "");
  const kvmVm = observed(withoutOptionals, kvm);
  assert.equal(kvmVm.hypervisor, "KVM");
  assert.equal(kvmVm.ports.at(-1)?.name, "ethernet1/24");
  assert.equal(kvmVm.ports.at(-1)?.driver, undefined);
  assert.equal(kvmVm.cpuCount, undefined);
  assert.equal(kvmVm.pluginVersion, undefined);
  assert.equal(observed(capture({ device: kvm }), kvm).ports[1].driver, "virtio_net");
});

test("VM-Series HA binds both commands to one console and rejects partial or filtered captures", () => {
  const raw = capture();
  expectError(raw.replace("hostname: PAN-VM", "hostname: OTHER-VM"), /Hostname/);
  expectError(raw.replace("admin@PAN-VM> debug", "admin@OTHER-VM> debug"), /nguyên một phiên CLI/);
  expectError(raw.replace("admin@PAN-VM> debug", "other@PAN-VM> debug"), /nguyên một phiên CLI/);
  expectError(raw.replaceAll("admin@PAN-VM>", ">"), /nguyên một phiên CLI/);
  expectError(raw.replaceAll("admin@PAN-VM>", "admin@PAN-VM#"), /nguyên một phiên CLI/);
  expectError(raw.replace("interfaces all", "interfaces all | match Ethernet"), /nguyên một phiên CLI/);
  expectError(raw.replace(/\nadmin@PAN-VM>$/, ""), /nguyên một phiên CLI/);
  expectError(raw.replace("mgt eth0", "--More--\nmgt eth0"), /phân trang/);
  expectError(raw.replace("mgt eth0", "\x1b[0mmgt eth0"), /nguyên một phiên CLI/);
  expectError(raw.replace("PCI-ID Driver", "Driver"), /bảng vNIC đầy đủ/);
  expectError(raw.replace(/ 0000:05:01.0.*/, ""), /bảng vNIC đầy đủ/);
  expectError(raw + "\n" + " ".repeat(panosVmHaObservationMaxLength), /32 KiB/);
  expectError(raw + "\n" + raw, /nguyên một phiên CLI/);

  const tableB = capture({ node: "b" }).slice(raw.indexOf(panosVmHaCommands[1]));
  expectError(raw.slice(0, raw.indexOf(panosVmHaCommands[1])) + tableB, /MAC của mgt eth0/);
});

test("VM-Series HA requires exact license, hypervisor, PAN-OS hotfix and supported operating scope", () => {
  const raw = capture();
  expectError(raw.replace("vm-license: VM-100", "vm-license: VM-SERIES-2"), /vm-license/);
  expectError(raw.replace("vm-license: VM-100", "vm-license: VM-300"), /vm-license/);
  expectError(raw.replace("vm-mode: VMware ESXi", "vm-mode: KVM"), /vm-mode/);
  expectError(raw.replace("vm-cpuid: ESX:", "vm-cpuid: NSX:"), /vm-cpuid/);
  expectError(capture({ device: kvm }).replace("vm-cpuid: KVM:", "vm-cpuid: OCI:"), /vm-cpuid/, kvm);
  expectError(raw.replace("cloud-mode: non-cloud", "cloud-mode: cloud"), /cloud-mode/);
  expectError(raw.replace("sw-version: 11.2.16-h2", "sw-version: 11.2.16"), /hotfix/);
  expectError(raw.replace("model: PA-VM", "model: PA-460"), /Model PA-VM/);
  expectError(raw.replace("serial: " + serialA, "serial: unknown"), /serial/);
  expectError(raw.replace("multi-vsys: off", "multi-vsys: on"), /multi-vsys/);
  expectError(raw.replace("advanced-routing: off", "advanced-routing: on"), /Advanced Routing/);
  expectError(raw.replace("operational-mode: normal", "operational-mode: fips-cc"), /chế độ normal/);
  expectError(raw.replace("vm-cpu-count: 4", "vm-cpu-count: 4\nvm-cpu-count: 8"), /trường lặp/);
  expectError(raw.replace("vm-cpu-count: 4", "vm-cpu-count: -4"), /vm-cpu-count/);
  expectError(raw, /ESXi hoặc KVM/, profile("VM-100-Hyper-V"));
});

test("VM-Series HA rejects management swap, wrong adapter and duplicate or invalid vNIC identities", () => {
  const raw = capture();
  expectError(raw.replace("mgt eth0", "mgt(interface-swap) eth0"), /management interface swap/);
  expectError(raw.replace("mgt eth0", "mgt eth2"), /mgt trên eth0/);
  expectError(raw.replace("Ethernet1/1 eth1", "Ethernet1/1 eth0"), /mgt trên eth0/);
  expectError(raw.replace("Ethernet1/4", "Ethernet1/10"), /ngoài dải dataplane/);
  expectError(raw.replace("vmxnet3", "ixgbevf"), /VMXNET3/);
  expectError(capture({ device: kvm }).replace("virtio_net", "e1000"), /Virtio/, kvm);
  expectError(raw.replace("Ethernet1/4", "Ethernet1/1"), /trùng/);
  expectError(raw.replace("eth3", "eth1"), /trùng/);
  expectError(raw.replace("0a:04", "0a:01"), /trùng/);
  expectError(raw.replace("0000:05:01.0", "0000:04:00.0"), /trùng/);
  expectError(raw.replace("0000:05:01.0", "0000:05:ff.0"), /bảng vNIC đầy đủ/);
  expectError(raw.replace("02:00:00:00:0a:04", "01:00:00:00:0a:04"), /bảng vNIC đầy đủ/);
  expectError(raw.replace(/^Ethernet1\/.*\n/gm, ""), /ít nhất một cổng dataplane/);
});

test("VM-Series HA pair can use default hostnames and requires the same installed logical ports", () => {
  const a = observed(capture());
  const b = observed(capture({ node: "b" }));
  assert.equal(a.hostname, b.hostname);
  assert.equal(panosVmHaPairError(a, b), undefined);
  assert.equal(panosVmHaPairError(b, a), undefined);
  assert.deepEqual(matchedPanosVmHaPorts(a, b), ["ethernet1/1", "ethernet1/4"]);
  assert.deepEqual(matchedPanosVmHaPorts(b, a), ["ethernet1/1", "ethernet1/4"]);
  assert.deepEqual(matchedPanosVmHaPorts(a, undefined), []);
  const wrongPorts = observed(capture({ node: "b", lastPort: 9 }));
  assert.match(panosVmHaPairError(a, wrongPorts) ?? "", /cùng danh sách vNIC/);
  assert.deepEqual(matchedPanosVmHaPorts(a, wrongPorts), []);

  assert.match(panosVmHaPairError(a, a) ?? "", /Serial/);
  const duplicateMac = observed(capture({ node: "b" }).replace("0b:04", "0a:04"));
  assert.match(panosVmHaPairError(observed(capture()), duplicateMac) ?? "", /MAC vNIC trùng/);
  assert.match(panosVmHaPairError(a, observed(capture({ node: "b", device: kvm }), kvm)) ?? "", /cùng model/);
  assert.match(panosVmHaPairError(a, { ...b, cpuCount: 8 }) ?? "", /vCPU/);
  const fixedCountA = observed(capture().replace("vm-cpu-count: 4", "vm-cores: 4"));
  const fixedCountB = observed(capture({ node: "b" }).replace("vm-cpu-count: 4", "vm-cores: 8"));
  assert.equal(fixedCountA.cpuCount, 4);
  assert.match(panosVmHaPairError(fixedCountA, fixedCountB) ?? "", /vCPU/);
  assert.equal(panosVmHaPairError(a, fixedCountB), undefined);
  assert.match(panosVmHaPairError(a, { ...b, pluginVersion: "vm_series-6.0.1" }) ?? "", /phiên bản plugin/);
  assert.equal(panosVmHaPairError(a, { ...b, cpuCount: undefined, pluginVersion: undefined }), undefined);
  assert.deepEqual(matchedPanosVmHaPorts(a, { ...b, serial: a.serial }), []);
});

test("VM-Series HA joined capture keeps status tied to the observed NICs and named console", () => {
  const active = capture({ state: "active" });
  const prompt = "admin@PAN-VM(active)>";
  const status = [
    prompt + " " + panosHaStateCommand,
    "Group 7: LAB",
    "  Local Information:",
    "    State: active",
    prompt,
  ].join("\n");
  const joined = active.slice(0, -prompt.length) + status;
  const result = readPanosVmHaJoinedCapture(joined, esxi);
  assert.ok("observation" in result);
  assert.equal(result.observation.phase, "joined");
  assert.equal(result.observation.role, "active");
  assert.equal(result.observation.serial, serialA);
  assert.equal(result.statusOutput, status);
  assert.equal(observed(active).role, "active");
  assert.equal(observed(active).phase, "before-join");
  const withoutRole = readPanosVmHaJoinedCapture(joined.replaceAll("(active)>", ">"), esxi);
  assert.ok("observation" in withoutRole);
  assert.equal(withoutRole.observation.role, undefined);
  expectError(joined, /nguyên một phiên CLI/);
  assert.ok("error" in readPanosVmHaJoinedCapture(active, esxi));
  assert.ok("error" in readPanosVmHaJoinedCapture(joined.replace("State: active\n" + prompt, "State: active\nadmin@OTHER-VM(active)>"), esxi));
  assert.ok("error" in readPanosVmHaJoinedCapture(joined.replace("State: active\n" + prompt, "State: active\nadmin@PAN-VM(passive)>"), esxi));
  assert.ok("error" in readPanosVmHaJoinedCapture(joined.replace(panosHaStateCommand, "show high-availability state"), esxi));
});
