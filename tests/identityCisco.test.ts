import assert from "node:assert/strict";
import test from "node:test";
import { parseCiscoIdentity } from "../src/identityCisco.ts";

function classic(model = "C1000-8P-E-2G-L", version = "15.2(7)E14") {
  return `Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version ${version}, RELEASE SOFTWARE (fc3)
Model number                    : ${model}`;
}

function iosXe(model = "C9200L-24P-4G", version = "17.15.06", secondary = "17.15.6") {
  return `Cisco IOS XE Software, Version ${version}
Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version ${secondary}, RELEASE SOFTWARE (fc3)
BOOTLDR: System Bootstrap, Version 17.13.1r[FC3], RELEASE SOFTWARE (P)
System image file is "flash:packages.conf"
cisco ${model} (X86) processor with 1317097K/6147K bytes of memory.
Model Number                       : ${model}
System Serial Number               : REDACTED

Switch Ports Model              SW Version        SW Image              Mode
------ ----- -----              ----------        ----------            ----
*    1 28    ${model}           ${version}       CAT9K_IOSXE           INSTALL`;
}

function nxos(version = "10.4(8) [Maintenance Release]", activeImage = "nxos64-cs.10.4.8.M.bin") {
  return `Cisco Nexus Operating System (NX-OS) Software

Software
  BIOS: version 07.69
  NXOS: version ${version}
${activeImage ? `  NXOS image file is: bootflash:///${activeImage}\n` : ""}
Hardware
  cisco Nexus9000 C93180YC-FX3 Chassis
  Processor Board ID REDACTED

Last reset
  System version: 10.3(6)
  Boot variable: bootflash:///nxos64-cs.10.6.4.M.bin`;
}

function smart(model = "C1300-24T-4G", active = "4.1.9.94", inventoryHost = "factory") {
  return `factory# show version
Active-image: flash://system/images/running.ros
  Version: ${active}
  Inactive after reboot
Inactive-image: flash://system/images/staged.ros
  Version: 4.1.5.82
  Active after reboot
${inventoryHost}> show inventory
NAME: "1", DESCR: "24-Port Managed Switch"
PID: ${model} , VID: V01, SN: REDACTED
NAME: "GigabitEthernet1/0/28", DESCR: "1000M SFP Transceiver"
PID: SFP-1000-LX, VID: V01, SN: REDACTED`;
}

test("Cisco IOS reads the immutable model for compact C1000 and C1000FE separately", () => {
  assert.deepEqual(parseCiscoIdentity(`factory#sh ver\n${classic()}\nfactory#`), {
    identity: { os: "IOS", model: "C1000-8P-E-2G-L", version: "15.2(7)E14" },
  });
  assert.deepEqual(parseCiscoIdentity(classic("C1000FE-24T-4G-L", "15.2(7)E13")), {
    identity: { os: "IOS", model: "C1000FE-24T-4G-L", version: "15.2(7)E13" },
  });
  assert.deepEqual(parseCiscoIdentity(classic("C1000-24T-4X-L", "15.2(7)E14a")), {
    identity: { os: "IOS", model: "C1000-24T-4X-L", version: "15.2(7)E14a" },
  });
});

test("Cisco IOS XE normalizes numeric segments and keeps the platform and exact firmware", () => {
  for (const [model, display, canonical] of [
    ["C9200L-24P-4G", "17.15.06", "17.15.6"],
    ["C9300-24T", "17.18.05", "17.18.5"],
    ["C9500X-60L4D", "17.18.05", "17.18.5"],
    ["C9300-24T", "26.02.01", "26.2.1"],
    ["C9300-24T", "17.18.05a", "17.18.05a"],
  ]) {
    assert.deepEqual(parseCiscoIdentity(iosXe(model, display, canonical)), {
      identity: { os: "IOS XE", model, version: canonical },
    });
  }
});

test("Cisco IOS rejects disagreeing current version and model fields", () => {
  const transcript = iosXe();
  assert.match((parseCiscoIdentity(iosXe("C9200L-24P-4G", "17.15.06", "17.12.6")) as { error: string }).error, /phiên bản/);
  assert.match((parseCiscoIdentity(transcript.replace("C9200L-24P-4G (X86)", "C9200L-48P-4G (X86)")) as { error: string }).error, /chênh lệch/);
  assert.match((parseCiscoIdentity(classic().split("\n")[0]!) as { error: string }).error, /thiếu model/);
  assert.match((parseCiscoIdentity(`${classic()}\ncisco C1000-8T-2G-L (Marvell PJ4B (584) v7 (Rev 2)) processor (revision A0) with 524288K bytes of memory.`) as { error: string }).error, /chênh lệch/);
});

test("Cisco IOS refuses stack rows and non-default member numbering", () => {
  const transcript = iosXe();
  assert.match((parseCiscoIdentity(`${transcript}\n     2 28 C9200L-24P-4G 17.15.06 CAT9K_IOSXE INSTALL`) as { error: string }).error, /stack/);
  assert.match((parseCiscoIdentity(`${transcript}\nSwitch 02\n---------`) as { error: string }).error, /stack/);
  assert.match((parseCiscoIdentity(transcript.replace("*    1 28", "*    2 28")) as { error: string }).error, /member khác 1/);
  const classicGroup = `${classic()}
factory#show switch
Switch# Role Mac Address Priority Version State
-----------------------------------------------
*1 Master 0000.0000.0001 1 P2B Ready
 2 Member 0000.0000.0002 1 P2B Ready`;
  assert.match((parseCiscoIdentity(classicGroup) as { error: string }).error, /stack/);
});

test("Cisco NX-OS accepts consistent suffix evidence from the current version and image", () => {
  for (const [version, active, expected] of [
    ["10.4(8) [Maintenance Release]", "nxos64-cs.10.4.8.M.bin", "10.4(8)M"],
    ["10.4(8) [Maintenance Release]", "", "10.4(8)M"],
    ["10.4(8)", "nxos64-cs.10.4.8.M.bin", "10.4(8)M"],
    ["10.6(4)M", "", "10.6(4)M"],
    ["10.4(2) [Feature Release]", "nxos64-cs.10.4.2.F.bin", "10.4(2)F"],
    ["10.4(8a)M", "nxos64-cs.10.4.8a.M.bin", "10.4(8a)M"],
  ]) {
    assert.deepEqual(parseCiscoIdentity(nxos(version, active)), {
      identity: { os: "NX-OS", model: "N9K-C93180YC-FX3", version: expected },
    });
  }
});

test("Cisco NX-OS rejects missing and contradictory current version evidence", () => {
  assert.match((parseCiscoIdentity(nxos("10.4(8)", "")) as { error: string }).error, /hậu tố/);
  assert.match((parseCiscoIdentity(nxos("10.4(8) [Maintenance Release]", "nxos64-cs.10.4.8.F.bin")) as { error: string }).error, /hậu tố/);
  assert.match((parseCiscoIdentity(nxos("10.4(8)M [Feature Release]", "")) as { error: string }).error, /hậu tố/);
  assert.match((parseCiscoIdentity(nxos("10.4(8)M", "nxos64-cs.10.4.7.M.bin")) as { error: string }).error, /chênh lệch/);
  assert.match((parseCiscoIdentity(nxos("10.4(8)M", "aci-n9000.10.4.8.bin")) as { error: string }).error, /image ACI/);
  const editableDescription = nxos().replace("cisco Nexus9000 C93180YC-FX3 Chassis", "Description: N9K-C93180YC-FX3");
  assert.match((parseCiscoIdentity(editableDescription) as { error: string }).error, /chassis/);
});

test("Cisco Catalyst 1200, 1300, and 1300X use the active image and chassis PID", () => {
  for (const [model, version] of [["C1200-24T-4G", "4.1.9.94"], ["C1300-24T-4G", "4.0.0.76"], ["C1300X-24MU-4X", "4.10.3.26"]]) {
    assert.deepEqual(parseCiscoIdentity(smart(model, version)), {
      identity: { os: "Catalyst 1200/1300", model, version },
    });
  }
  const summary = `factory#show software versions
Active-image version: 4.1.9.94
In-active-image version: 4.1.5.82 (active after reboot)
factory#show inventory
NAME: "1" DESCR: "24-Port Managed Switch"
PID: C1300-24T-4G  VID: V01 SN: REDACTED`;
  assert.deepEqual(parseCiscoIdentity(summary), {
    identity: { os: "Catalyst 1200/1300", model: "C1300-24T-4G", version: "4.1.9.94" },
  });
});

test("Cisco Catalyst Smart rejects mutable descriptions, SFP identities and filtered or incomplete output", () => {
  const transcript = smart();
  const editableDescription = transcript.replace(/NAME: "1".*\nPID: C1300[^\n]+/, "System Description: C1300-24T-4G");
  assert.match((parseCiscoIdentity(editableDescription) as { error: string }).error, /thiếu dòng NAME/);
  assert.match((parseCiscoIdentity(transcript.replace('NAME: "1"', 'NAME: "gi1/0/1"')) as { error: string }).error, /thiếu dòng NAME/);
  assert.match((parseCiscoIdentity(transcript.replace("show inventory", "show inventory 1")) as { error: string }).error, /Bỏ tham số lọc/);
  assert.match((parseCiscoIdentity(transcript.replace("show inventory", "sh inven 1")) as { error: string }).error, /Bỏ tham số lọc/);
  assert.match((parseCiscoIdentity(transcript.replace("  Version: 4.1.9.94\n", "")) as { error: string }).error, /thiếu phiên bản Active-image/);
  assert.match((parseCiscoIdentity(transcript.replace('NAME: "1"', 'NAME: "2"')) as { error: string }).error, /member khác 1/);
  assert.match((parseCiscoIdentity(`${transcript}\nNAME: "2", DESCR: "Stack Member"\nPID: C1300-24T-4G , VID: V01, SN: REDACTED`) as { error: string }).error, /stack/);
  assert.match((parseCiscoIdentity(`${transcript}\n--More--`) as { error: string }).error, /mọi trang/);
});

test("Cisco parser rejects mixed captures, including identical hardware and release", () => {
  for (const transcript of [
    smart("C1300-24T-4G", "4.1.9.94", "other-factory").replace("show inventory", "sh inv"),
    `${classic()}\n${classic()}`,
    `${iosXe()}\n${iosXe()}`,
    `${nxos()}\n${iosXe()}`,
    `${smart()}\n${iosXe()}`,
    `${smart()}\nfactory#sh ver`,
  ]) {
    assert.match((parseCiscoIdentity(transcript) as { error: string }).error, /nhiều thiết bị|nhiều lần thu thập/);
  }
});

test("Cisco parser defers unrecognized output to other platform readers", () => {
  for (const transcript of [
    "C1000-8P-E-2G-L\nVersion: 15.2(7)E14",
    "Model number : C1000-24T-4X-L",
    "Version: FortiGate-90G v7.4.5,build2702,240814 (GA.M)",
    "Hostname: lab\nModel: ex3400-48p\nJunos: 22.4R3-S8.4",
    'PID: C1300-24T-4G , VID: V01, SN: REDACTED\nName: example',
  ]) {
    assert.equal(parseCiscoIdentity(transcript), undefined);
  }
});
