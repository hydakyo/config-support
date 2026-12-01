import assert from "node:assert/strict";
import test from "node:test";
import { parseSwitchIdentity } from "../src/identitySwitches.ts";

const aosCx = `
new-cx# show system
System Description : user-defined JL724A 10.16.9999
Product Name       : JL678A 6100 24G 4SFP+ Swch
Chassis Serial Nbr : SYNTHETIC
AOS-CX Version     : PL.10.16.1060
`;

const aosSwitch = `
access-sw# show version
Image stamp: /ws/swbuildm/example
             Jan 01 2025 00:00:00
             WC.16.11.0027
             633
Boot Image: Primary
Boot ROM Version: WC.16.01.0010
access-sw# show modules
Status and Counters - Module Information
Chassis: 2930F-24G-4SFP+ JL253A     Serial Number: SYNTHETIC
A     J9992A  Example expansion module
`;

const comware = `
<HPE>display version
HPE Comware Software, Version 7.1.070, Release 6351P02
HPE 5140 24G 4SFP+ EI Sw uptime is 0 weeks, 0 days, 1 minute
Boot image: flash:/5140ei-cmw710-boot-R6351P02-US.bin
Boot image version: 7.1.070, Release 6351P02
System image: flash:/5140ei-cmw710-system-r6351p02-US.bin
Slot 1:
Release Version: HPE 5140 24G 4SFP+ EI Sw JL828A-6351P02
`;

const junos = `
user@sw> show version
fpc0:
Hostname: sw
Model: ex4400-48f
Junos: 23.4R2-S7.6
JUNOS Base OS boot [23.4R2-S7.6]
`;

const eos = `
arista-sw# show version
Arista DCS-7050SX3-48YC8C
Serial number: SYNTHETIC
Software image version: 4.34.9.2M
Internal build version: 4.34.9.2M-EXAMPLE
`;

function assertIdentityError(text: string, expectedMessage: RegExp): void {
  const result = parseSwitchIdentity(text);
  assert.ok(result && "error" in result);
  assert.match(result.error, expectedMessage);
}

test("reads AOS-CX from Product Name and keeps padded version fields", () => {
  assert.deepEqual(parseSwitchIdentity(aosCx.replace("PL.10.16.1060", "PL.10.16.0060").replaceAll("\n", "\r\n")), {
    identity: { os: "AOS-CX", model: "JL678A", version: "10.16.0060" },
  });
  assert.deepEqual(parseSwitchIdentity(aosCx.replace("AOS-CX Version", "ArubaOS-CX Version")), parseSwitchIdentity(aosCx));
  const chassis = parseSwitchIdentity(aosCx.replace("JL678A 6100 24G 4SFP+ Swch", "JL635A 8325-48Y8C"));
  assert.ok(chassis && "identity" in chassis);
  assert.equal(chassis.identity.model, "JL635A");
  assert.match(chassis.identity.scopeIssue ?? "", /SKU bundle/);
  assertIdentityError(aosCx.replace(/^Product Name.*$/m, "Product Name: Aruba CX 6100"), /Product Name/);
});

test("uses image stamp and chassis SKU on AOS-Switch", () => {
  assert.deepEqual(parseSwitchIdentity(aosSwitch), {
    identity: { os: "AOS-Switch", model: "JL253A", version: "WC.16.11.0027" },
  });
  assertIdentityError(aosSwitch.replace(/^Chassis:.*$/m, "Chassis: 2930F-24G-4SFP+"), /Mã J/);
  assertIdentityError(aosSwitch.replace("access-sw# show modules", "other-switch# show modules"), /một thiết bị/);
});

test("uses standalone AOS-Switch Product SKU from show system memory", () => {
  const memory = `
access-sw(Standalone)# show system memory
RAM and Flash – System Memory Information
System Name : user-defined JL253A
Product SKU : J9779A
Flash Size  : 128 MB
RAM Size    : 256 MB
`;
  const version = aosSwitch.slice(0, aosSwitch.indexOf("access-sw# show modules")).replace("WC.16.11.0027", "YB.16.11.0024");
  assert.deepEqual(parseSwitchIdentity(version + memory), {
    identity: { os: "AOS-Switch", model: "J9779A", version: "YB.16.11.0024" },
  });
  assertIdentityError(aosSwitch + memory, /Chassis và Product SKU/);
});

test("reads official Comware SKU fields and preserves the running release variant", () => {
  assert.deepEqual(parseSwitchIdentity(comware), {
    identity: { os: "Comware 7", model: "JL828A", version: "7.1.070", build: "R6351P02-US" },
  });
  assert.deepEqual(parseSwitchIdentity(`HPE Comware Software, Version 7.1.070, Release 3507P18-US
HPE 5510 24G 4SFP+ HI 1-slot Switch JH145A uptime is 0 weeks`), {
    identity: { os: "Comware 7", model: "JH145A", version: "7.1.070", build: "R3507P18-US" },
  });
  assert.deepEqual(parseSwitchIdentity(`HPE Comware Software, Version 7.1.070, Release 6530P03
HPE 5520 24G 4SFP+ HI Swch R8M25A uptime is 0 weeks`), {
    identity: { os: "Comware 7", model: "R8M25A", version: "7.1.070", build: "R6530P03" },
  });
  const incompleteImagePair = comware.replace("flash:/5140ei-cmw710-system-r6351p02-US.bin", "flash:/renamed-US.bin");
  assertIdentityError(incompleteImagePair, /Cần cả Boot image và System image/);
  assert.deepEqual(parseSwitchIdentity(incompleteImagePair.replace("flash:/5140ei-cmw710-boot-R6351P02-US.bin", "flash:/renamed-boot-US.bin")), {
    identity: { os: "Comware 7", model: "JL828A", version: "7.1.070", build: "R6351P02" },
  });
  assert.deepEqual(parseSwitchIdentity(comware.replaceAll("-US.bin", "-EU.bin")), {
    identity: { os: "Comware 7", model: "JL828A", version: "7.1.070", build: "R6351P02-EU" },
  });
  assertIdentityError(comware.replace("system-r6351p02-US.bin", "system-r6351p03-US.bin"), /Release/);
  assertIdentityError(comware.replace("system-r6351p02-US.bin", "system-r6351p02.bin"), /biến thể/);
  assertIdentityError(comware.replace("Sw uptime", "Sw JL829A uptime"), /SKU/);
});

test("reads a Comware electronic chassis label without treating power supplies as chassis", () => {
  const cmd = `<HPE>display version
HPE Comware Software, Version 7.1.070, Release 3507P18-US
HPE 5510 24G 4SFP+ HI 1-slot Switch uptime is 0 weeks
<HPE>display device manuinfo
`;
  const chassis = `Slot 1 CPU 0:
DEVICE_NAME : 5510 24G 4SFP+ HI JH145A
DEVICE_SERIAL_NUMBER : SYNTHETIC
`;
  const power = `Power 1:
DEVICE_NAME : HPE X361 150W AC Power Supply JD362B
`;
  assert.deepEqual(parseSwitchIdentity(cmd + chassis + power), {
    identity: { os: "Comware 7", model: "JH145A", version: "7.1.070", build: "R3507P18-US" },
  });
  assertIdentityError(cmd + power, /SKU chassis/);
  assertIdentityError(cmd + chassis.replace("Slot 1", "Slot 2"), /member 1/);
  assertIdentityError(cmd.replace("<HPE>display device", "<OTHER>display device") + chassis, /một thiết bị/);
});

test("keeps the reported Junos maintenance version and Arista image build", () => {
  assert.deepEqual(parseSwitchIdentity(junos), {
    identity: { os: "Junos OS", model: "EX4400-48F", version: "23.4R2-S7.6" },
  });
  assert.deepEqual(parseSwitchIdentity(eos), {
    identity: { os: "EOS", model: "DCS-7050SX3-48YC8C", version: "4.34.9.2M" },
  });
  assert.deepEqual(parseSwitchIdentity(eos.replace("4.34.9.2M\n", "4.34.9.2M-12345678.EOS34392M\n")), {
    identity: { os: "EOS", model: "DCS-7050SX3-48YC8C", version: "4.34.9.2M-12345678.EOS34392M" },
  });
});

test("rejects repeated device outputs, mixed families and positive stack evidence", () => {
  for (const fixture of [aosCx, aosSwitch, comware, junos, eos]) {
    assertIdentityError(fixture + fixture, /một thiết bị/);
  }
  assertIdentityError(aosCx + eos, /nhiều hệ điều hành/);
  assertIdentityError(`${aosCx}\nother-cx#`, /một thiết bị/);
  assertIdentityError(`${aosCx}\nMbr Mac Address Type Status ID\n1 02:22:33:44:55:66 JL678A Conductor\n2 JL678A Not Present`, /VSF/);
  assertIdentityError(`${aosSwitch}\n1/A J9992A Up\n2/A J9992A Up`, /stacking hoặc VSF/);
  assertIdentityError(`${aosSwitch}\nVSF Status : Fragment Active`, /stacking hoặc VSF/);
  assertIdentityError(`${comware}\nSlot 2:`, /member 1/);
  assertIdentityError(junos.replace("fpc0:", "fpc1:"), /FPC 0/);
  assert.equal(parseSwitchIdentity("Model: PA-440\nProduct Name : example"), undefined);
});
