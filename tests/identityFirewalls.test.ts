import assert from "node:assert/strict";
import test from "node:test";
import type { IdentityParse } from "../src/deviceIdentityTypes.ts";
import { parseFortinetIdentity, parsePanosIdentity } from "../src/identityFirewalls.ts";

function recognized(result: IdentityParse) {
  assert.ok(result && "identity" in result);
  return result.identity;
}

function rejected(result: IdentityParse) {
  assert.ok(result && "error" in result);
  return result.error;
}

const gate90 = "Version: FortiGate-90G v8.0.0,build0167,260609 (GA.F)";
const panosVm = "model: PA-VM\nsw-version: 11.2.16-h2";

test("Fortinet identity preserves a leading zero in build and ignores other firmware versions and identifiers", () => {
  assert.deepEqual(recognized(parseFortinetIdentity([
    "branch-lab # get system status",
    gate90,
    "Branch point: 0168",
    "Hostname: branch-lab",
    "Serial-Number: redacted",
    "Operation Mode: NAT",
    "Current virtual domain: root",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode",
    "Virtual domain configuration: disable",
    "Current HA mode: standalone",
  ].join("\r\n"))), { os: "FortiOS", model: "FG-90G", version: "8.0.0", build: "0167" });
});

test("Fortinet detects the physical model variants from the Version row", () => {
  assert.deepEqual(recognized(parseFortinetIdentity("  Version : FortiSwitch-124G-Fpoe v7.6.6,build1137,260402 (GA)")), {
    os: "FortiSwitchOS", model: "FS-124G-FPOE", version: "7.6.6", build: "1137",
  });
  assert.deepEqual(recognized(parseFortinetIdentity("Version: FortiGate-61F v7.6.8, build3744")), {
    os: "FortiOS", model: "FG-61F", version: "7.6.8", build: "3744",
  });
  assert.match(rejected(parseFortinetIdentity("Version: FortiGate-61F v7.6.8\nBranch point: 3744")), /build/);
});

test("Fortinet maps valid revision and board only on the exact 90G/91G model", () => {
  const gate91 = gate90.replace("90G", "91G");
  const hardware = "lab # get hardware status\nModel name: FortiGate-90G";
  const gen1 = parseFortinetIdentity(`lab # get sys status\n${gate90}\n${hardware}\nHardware Revision: Rev1\nHardware Board ID: 002`);
  assert.equal(recognized(gen1).hardwareRevision, "Rev1");
  const gen2 = parseFortinetIdentity(`${gate91}\nModel name: FortiGate-91G\nHardware Board ID: 003`);
  assert.equal(recognized(gen2).hardwareRevision, "Rev2");
  const revisionOnly = parseFortinetIdentity(`${gate91}\nModel name: FortiGate-91G\nHardware Revision: Rev2`);
  assert.equal(recognized(revisionOnly).hardwareRevision, "Rev2");
  const otherModel = parseFortinetIdentity(`${gate90.replace("90G", "100F")}\nModel name: FortiGate-100F\nHardware Board ID: 003`);
  assert.equal(recognized(otherModel).hardwareRevision, undefined);
});

test("Fortinet rejects unbound or contradictory hardware evidence and combined outputs", () => {
  assert.match(rejected(parseFortinetIdentity(`${gate90}\nHardware Board ID: 003`)), /Model name/);
  assert.match(rejected(parseFortinetIdentity(`${gate90}\nModel name: FortiGate-91G\nHardware Board ID: 003`)), /khác model/);
  const hardware = `${gate90}\nModel name: FortiGate-90G`;
  assert.match(rejected(parseFortinetIdentity(`${hardware}\nHardware Revision: Rev1\nHardware Board ID: 003`)), /Hardware Revision/);
  assert.match(rejected(parseFortinetIdentity(`${hardware}\nHardware Revision: Rev9\nHardware Board ID: 003`)), /Hardware Revision/);
  assert.match(rejected(parseFortinetIdentity(`${hardware}\nHardware Board ID: 002\nHardware Board ID: 003`)), /Hardware Board ID/);
  assert.match(rejected(parseFortinetIdentity(`${hardware}\nModel name: FortiGate-90G`)), /nhiều kết quả/);
  assert.match(rejected(parseFortinetIdentity(`${gate90}\n${gate90}`)), /nhiều kết quả/);
  assert.match(rejected(parseFortinetIdentity(`${gate90}\nlab# get hardware status\nModel name: FortiGate-90G\nlab# get hardware status\nHardware Board ID: 003`)), /nhiều kết quả/);
  const mixed = rejected(parseFortinetIdentity(`lab-one# get system status\n${hardware.replace("Model name:", "lab-two# get hardware status\nModel name:")}\nHardware Board ID: 002`));
  assert.match(mixed, /nhiều hostname/);
  assert.doesNotMatch(mixed, /lab-one|lab-two/);
  const redacted = rejected(parseFortinetIdentity(`${gate90}\nHostname: lab-one\nlab-two# get hardware status\nModel name: FortiGate-90G\nHardware Board ID: 002`));
  assert.match(redacted, /nhiều hostname/);
});

test("Fortinet flags explicit HA, transparent, multi-VDOM and interim release evidence", () => {
  assert.match(recognized(parseFortinetIdentity(`${gate90}\nCurrent HA mode: a-p, primary`)).scopeIssue ?? "", /HA/);
  assert.match(recognized(parseFortinetIdentity(`${gate90}\nOperation Mode: Transparent`)).scopeIssue ?? "", /Transparent/);
  assert.match(recognized(parseFortinetIdentity(`${gate90}\nVirtual domain configuration: multiple`)).scopeIssue ?? "", /VDOM/);
  assert.match(recognized(parseFortinetIdentity(`${gate90}\nVirtual domains status: 2 in NAT mode, 0 in TP mode`)).scopeIssue ?? "", /VDOM/);
  assert.match(recognized(parseFortinetIdentity(gate90.replace("GA.F", "interim"))).scopeIssue ?? "", /GA/);
  assert.equal(recognized(parseFortinetIdentity(`${gate90}\nMax number of virtual domains: 10`)).scopeIssue, undefined);
});

test("FortiGate-VM uses an explicit VM image label and KVM requests platform confirmation", () => {
  const vmImage = (model: string) => `Version: FortiGate-${model} v8.0.0 build0167 (GA.F)\nSerial-Number: EXAMPLE-AZURE`;
  assert.equal(recognized(parseFortinetIdentity(vmImage("VM64-AWS"))).model, "FG-VM64-AWS");
  assert.equal(recognized(parseFortinetIdentity(vmImage("VM64-OPC"))).model, "FG-VM64-OPC");
  assert.deepEqual(recognized(parseFortinetIdentity(vmImage("VM64-KVM"))).candidates, ["FG-VM64-KVM", "FG-VM64-KVM-AHV"]);
});

test("PAN-OS recognizes only exact model and hotfix fields from show system info", () => {
  assert.deepEqual(recognized(parsePanosIdentity([
    "admin@example> show system info",
    "hostname: PA-440",
    "family: 500",
    "model: PA-545-POE",
    "serial: redacted",
    "sw-version: 12.1.10-h4",
    "app-version: 9238-10031",
    "multi-vsys: off",
  ].join("\r\n"))), { os: "PAN-OS", model: "PA-545-POE", version: "12.1.10-h4" });
  assert.equal(parsePanosIdentity("hostname: PA-450\nserial: redacted"), undefined);
  assert.equal(parseFortinetIdentity("Hostname: FortiGate-90G\nSerial-Number: redacted"), undefined);
  assert.match(rejected(parsePanosIdentity("model: PA-445\nsw-version: 11.2.16-h2.example")), /hotfix/);
  assert.match(rejected(parsePanosIdentity("model: PA-445\nsw-version: 11.2.16-h2\nmodel: PA-440\nsw-version: 11.2.16-h2")), /nhiều kết quả/);
  assert.match(rejected(parsePanosIdentity("admin@lab-1> show system info\nmodel: PA-440\nadmin@lab-2> show system info\nsw-version: 11.2.16-h2")), /nhiều kết quả/);
  assert.match(rejected(parsePanosIdentity("admin@lab-1> show system info\nmodel: PA-440\nsw-version: 11.2.16-h2\nadmin@lab-2>")), /nhiều kết quả/);
  assert.equal(recognized(parsePanosIdentity("admin@lab-1> show system info\nmodel: PA-440\nsw-version: 11.2.16-h2\nadmin@lab-1>")).model, "PA-440");
});

test("PAN-OS flags explicit incompatibility with profile scope", () => {
  const output = "model: PA-440\nsw-version: 11.2.16-h2";
  assert.match(recognized(parsePanosIdentity(`${output}\nmulti-vsys: on`)).scopeIssue ?? "", /multi-vsys/);
  assert.match(recognized(parsePanosIdentity(`${output}\nadvanced-routing: on`)).scopeIssue ?? "", /Advanced Routing/);
  const ha = recognized(parsePanosIdentity(`admin@example(active)> show system info\n${output}`));
  assert.match(ha.scopeIssue ?? "", /HA/);
  assert.doesNotMatch(JSON.stringify(ha), /admin|example/);
});

test("PAN-OS virtual identity requires evidence from vm-license or a known vm-mode", () => {
  assert.deepEqual(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-300\nvm-mode: VMWare ESXi\ncloud-mode: non-cloud`)), {
    os: "PAN-OS", model: "VM-300-ESXi", version: "11.2.16-h2",
  });
  assert.equal(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-100\nvm-mode: GCE\ncloud-mode: cloud`)).model, "VM-100-GCP");
  assert.equal(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-500\nvm-mode: Amazon AWS`)).model, "VM-500-AWS");
  assert.equal(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-700\nvm-mode: Microsoft Azure`)).model, "VM-700-Azure");
  const noEvidence = rejected(parsePanosIdentity(`${panosVm}\nhostname: VM-700-KVM\nserial: VM-700-AWS\nvm-mode: Custom Amazon AWS\nvm-license: VM-FLEX`));
  assert.match(noEvidence, /Chưa đủ thông tin/);
  assert.doesNotMatch(noEvidence, /VM-700|Custom/);
});

test("PAN-OS prefers confirmation for shared image or capacity-only VM evidence", () => {
  assert.deepEqual(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-100\nvm-mode: KVM\ncloud-mode: non-cloud`)).candidates, ["VM-100-KVM"]);
  assert.deepEqual(recognized(parsePanosIdentity(`${panosVm}\nvm-license: VM-50`)).candidates, ["VM-50-ESXi", "VM-50-KVM", "VM-50-Hyper-V"]);
  assert.deepEqual(recognized(parsePanosIdentity(`${panosVm}\nvm-mode: Amazon AWS\nvm-license: VM-FLEX`)).candidates, ["VM-100-AWS", "VM-300-AWS", "VM-500-AWS", "VM-700-AWS"]);
  assert.match(rejected(parsePanosIdentity(`${panosVm}\nvm-license: VM-50\nvm-mode: Amazon AWS`)), /chưa có profile/);
  assert.match(rejected(parsePanosIdentity(`${panosVm}\nvm-license: VM-100\nvm-mode: VMware ESXi\ncloud-mode: cloud`)), /không thống nhất/);
  assert.match(rejected(parsePanosIdentity(`${panosVm}\nvm-license: VM-100\nvm-license: VM-300`)), /nhiều trường/);
});
