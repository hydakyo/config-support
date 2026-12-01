import assert from "node:assert/strict";
import { test } from "node:test";
import { readSvlJoined, readSvlStandalone, svlObservationMaxLength } from "../src/stackwiseVirtualObservation.ts";
import { configTable, design, joined, model, neighborsTable, serialA, serialB, standalone, svlxDesigns, svlxJoined, svlxStandalone,
  version } from "./fixtures/ciscoStackwiseVirtual.ts";

const target = { ...design, serials: { a: serialA, b: serialB }, bootMode: "INSTALL" } as const;

test("StackWise Virtual reads each standalone identity, boot mode, active Network Advantage and SDM", () => {
  assert.deepEqual(readSvlStandalone(standalone().replaceAll("\n", "\r\n"), { model: model.toLowerCase(), version: "17.18.05" }), {
    hostname: "Switch", serial: serialA, model, version, bootMode: "INSTALL", sdmTemplate: "advanced",
  });
  const otherChassis = standalone().replace(serialA, serialB).replaceAll(model, "C9500-48Y4C")
    .replace("INSTALL", "BUNDLE").replace("bootflash:packages.conf", "flash:cat9k_iosxe.17.18.05.SPA.bin");
  const result = readSvlStandalone(otherChassis, { model: "C9500-48Y4C", version });
  assert.ok(!("error" in result));
  assert.equal(result.serial, serialB);
  assert.equal(result.bootMode, "BUNDLE");
});

test("StackWise Virtual recognizes current and queued prep configuration separately", () => {
  const before = standalone();
  const marker = "Switch#show license summary";
  const evidence = (tail: string) => before.replace(marker, `Stackwise Virtual Configuration After Reboot:\n${tail}\n${marker}`);
  const pendingEnable = `Stackwise Virtual : Enabled\nDomain Number : 40\n${configTable}\n1 1 HundredGigE1/0/25`;
  assert.match(errorOf(readSvlStandalone(evidence(pendingEnable), design)), /cấu hình SVL chờ reboot/);
  assert.match(errorOf(readSvlStandalone(before.replace("Virtual : Disabled", "Virtual : Enabled"), design)), /Disabled/);
  assert.match(errorOf(readSvlStandalone(evidence(`${configTable}\n1 1 Hu1/0/25`), design)), /chờ reboot/);
  assert.ok(!("error" in readSvlStandalone(evidence(`Stackwise Virtual : Disabled\n${configTable}`), design)));
});

test("StackWise Virtual rejects standalone identity, role, license and SDM mismatches", () => {
  const input = standalone();
  const cases: readonly [string, RegExp][] = [
    [input.replaceAll(model, "C9500-48Y4C"), /model C9500-24Y4C/],
    [input.replaceAll("17.18.05", "17.18.5a"), /IOS XE 17\.18\.5/],
    [input.replace("(CAT9K_IOSXE)", "(CAT9K_IOSXE_NPE)"), /mã hóa payload/],
    [input.replace("*1 Active", "*2 Active"), /member số 1/],
    [input.replace("V02 Ready", "V02 Provisioned"), /Active\/Ready/],
    [input.replace(`System Serial Number : ${serialA}`, "Processor Board ID : LAB00000001"), /System Serial Number/],
    [input.replace("1 IN USE", "1 NOT IN USE"), /network-advantage/],
    [input.replace("1 IN USE", "2 IN USE"), /network-advantage/],
    [input.replace("dna-advantage", "network-essentials"), /network-advantage/],
    [input.replace("This is the Advanced template.", "SDM template: Advanced"), /SDM template/],
  ];
  for (const [transcript, reason] of cases) assert.match(errorOf(readSvlStandalone(transcript, design)), reason);
});

test("StackWise Virtual reads the tableless C9500 High Performance version format in INSTALL and BUNDLE", () => {
  const input = standalone(false);
  const prep = readSvlStandalone(input, design);
  assert.deepEqual(prep, { hostname: "Switch", serial: serialA, model, version, bootMode: "INSTALL", sdmTemplate: "advanced" });
  const bundle = readSvlStandalone(input.replace("bootflash:packages.conf", "flash:cat9k_iosxe.17.18.05.SPA.bin"), design);
  assert.ok(!("error" in bundle));
  assert.equal(bundle.bootMode, "BUNDLE");
  assert.match(errorOf(readSvlStandalone(input.replace("bootflash:packages.conf", "flash:unknown"), design)), /System image file/);
  assert.match(errorOf(readSvlStandalone(input.replace("Cisco IOS XE Software, Version 17.18.05", "Cisco IOS XE Software, Version 17.18.04"), design)), /đang chạy IOS XE 17\.18\.5/);
  assert.match(errorOf(readSvlStandalone(input.replace("17.18.05, RELEASE", "17.18.4, RELEASE"), design)), /đang chạy IOS XE 17\.18\.5/);
});

test("StackWise Virtual honors an explicit current or next-reboot Network Essentials license", () => {
  const input = standalone(false);
  const captureVersion = (current: string, next: string) => input.replace("System image file is", `Technology Package License Information:
------------------------------------------------------------------
Technology-package Technology-package
Current Type Next reboot
------------------------------------------------------------------
${current} Smart License ${next}
dna-advantage Subscription Smart License dna-advantage
System image file is`);
  assert.ok(!("error" in readSvlStandalone(captureVersion("network-advantage", "network-advantage"), design)));
  assert.match(errorOf(readSvlStandalone(captureVersion("network-advantage", "network-essentials"), design)), /lần reboot kế tiếp/);
  assert.match(errorOf(readSvlStandalone(captureVersion("network-essentials", "network-advantage"), design)), /Network Essentials/);
  const wrapped = captureVersion("network-advantage", "\nnetwork-essentials");
  assert.match(errorOf(readSvlStandalone(wrapped, design)), /lần reboot kế tiếp/);
});

test("StackWise Virtual recognizes both Active-member orders and binds proof to planned endpoints", () => {
  for (const activeMember of [1, 2] as const) {
    assert.deepEqual(readSvlJoined(joined(activeMember), target), {
      hostname: "Lab-Core", activeMember, standbyMember: activeMember === 1 ? 2 : 1,
      serials: target.serials, bootMode: "INSTALL", verification: design,
    });
  }
  const otherChassis = joined().replaceAll(model, "C9500-48Y4C").replaceAll("28 C9500-48Y4C", "52 C9500-48Y4C")
    .replaceAll(/(HundredGigE|Hu)([12])\/0\/(25|26)\b/g, (_port, label, member, number) => `${label}${member}/0/${Number(number) + 24}`);
  const result = readSvlJoined(otherChassis, {
    ...design, model: "C9500-48Y4C", links: [{ a: "Hu1/0/49", b: "Hu1/0/50" }, { a: "Hu1/0/50", b: "Hu1/0/49" }],
  });
  assert.ok(!("error" in result), JSON.stringify(result));
});

test("C9500X preparation checks model, crypto image, boot mode and Core SDM on both supported SKUs", () => {
  for (const design of Object.values(svlxDesigns)) {
    for (const table of [true, false]) {
      const input = svlxStandalone(design.model, table);
      assert.deepEqual(readSvlStandalone(input, design), {
        hostname: "Switch", serial: serialA, model: design.model, version, bootMode: "INSTALL", sdmTemplate: "core",
      });
      assert.match(errorOf(readSvlStandalone(input.replaceAll("CAT9K_IOSXE", "CAT9K_IOSXE_NPE"), design)), /mã hóa payload/);
    }
  }
});

test("C9500X verifies bundled SVL, DAD and hot standby across both port families", () => {
  for (const design of Object.values(svlxDesigns)) {
    const joinedTarget = { ...design, serials: target.serials, bootMode: "INSTALL" } as const;
    for (const activeMember of [1, 2] as const) {
      assert.deepEqual(readSvlJoined(svlxJoined(design.model, activeMember), joinedTarget), {
        hostname: "Lab-Core", activeMember, standbyMember: activeMember === 1 ? 2 : 1,
        serials: target.serials, bootMode: "INSTALL", verification: design,
      });
    }
  }
  const plan = svlxDesigns["C9500X-60L4D"];
  const input = svlxJoined(plan.model, 2, false)
    .replaceAll("FourHundredGigE2/", "FourHundredGig2/").replaceAll("FourHundredGigE1/", "Fou1/")
    .replace("FiftyGigE1/0/64", "FiftyGigabitEthernet1/0/64").replace("Fif2/0/64", "FiftyGigE2/0/64");
  assert.ok(!("error" in readSvlJoined(input, plan)));
  assert.match(errorOf(readSvlJoined(input.replace("Fou1/0/31 U P", "FiftyGigE1/0/31 U P"), plan)), /Protocol Bundled/);
  const other = svlxDesigns["C9500X-28C8D"];
  assert.ok(!("error" in readSvlJoined(svlxJoined(other.model).replaceAll("HundredGigE", "HundredGigabitEthernet"), other)));
});

test("C9500X rejects ambiguous protocol flags, a duplicated neighbor and absent or degraded DAD evidence", () => {
  const plan = svlxDesigns["C9500X-28C8D"];
  const input = svlxJoined(plan.model);
  const changes: readonly [string, string, RegExp][] = [
    ["P-Bundled", "P-Pending", /Protocol Bundled/],
    ["P-Bundled", "P-Bundled P-Pending", /Protocol Bundled/],
    ["P-Bundled", "", /Protocol Bundled/],
    ["HundredGigE1/0/34 U P", "HundredGigE1/0/34 U R", /Protocol Bundled/],
    ["HundredGigE1/0/34 U P", "HundredGigE1/0/34 D P", /Link Up/],
    ["HundredGigE1/0/34 Hu2/0/34", "HundredGigE1/0/34 Hu2/0/35", /đúng thiết kế theo cả hai chiều/],
    ["In dual-active recovery mode: No\n", "", /In dual-active recovery mode: No/],
    ["In dual-active recovery mode: No", "In dual-active recovery mode: Yes", /In dual-active recovery mode: No/],
    ["Hu2/0/36 up", "Hu2/0/36 down", /Fast Hello DAD/],
  ];
  for (const [from, to, reason] of changes) assert.match(errorOf(readSvlJoined(input.replace(from, to), plan)), reason);
});

test("StackWise Virtual checks both running images and chassis roles even when show version has no member table", () => {
  for (const active of [1, 2] as const) {
    const input = joined(active, false);
    assert.deepEqual(readSvlJoined(input, target), readSvlJoined(joined(active), target));
    const bundle = input.replaceAll(/(?:boot)?flash:packages\.conf/g, "flash:cat9k_iosxe.17.18.05.SPA.bin");
    assert.ok(!("error" in readSvlJoined(bundle, { ...target, bootMode: "BUNDLE" })));
  }
  const input = joined(1, false);
  const pendingCapture = (replacements: Readonly<Record<string, string>>, label: RegExp) => {
    let transcript = input;
    for (const [oldLine, newLine] of Object.entries(replacements)) transcript = transcript.replace(oldLine, newLine);
    assert.match(errorOf(readSvlJoined(transcript, target)), label);
  };
  pendingCapture({ "(CAT9K_IOSXE), Version 17.18.5,": "(CAT9K_IOSXE), Version 17.18.4," }, /Member 2.*show redundancy.*IOS XE 17\.18\.5/);
  pendingCapture({ "(CAT9K_IOSXE), Version 17.18.5,": "(CAT9K_IOSXE_NPE), Version 17.18.5," }, /Member 2.*CAT9K_IOSXE/);
  pendingCapture({ "Active Location = slot 1": "Active Location = slot 2" }, /STANDBY HOT/);
  pendingCapture({ "BOOT = flash:packages.conf;": "BOOT = flash:cat9k_iosxe.17.18.05.SPA.bin;" }, /BOOT của member 2/);
  pendingCapture({ "BOOT = flash:packages.conf;flash:;\n": "" }, /BOOT của member 2/);
  pendingCapture({ "Switch 02": "Switch 01" }, /chassis standby/);
  pendingCapture({ [`Switch 02\nModel Number : ${model}`]: "Switch 02\nModel Number : C9500-48Y4C" }, /Model Number/);
});

test("StackWise Virtual never falls back from a contradictory or malformed member table", () => {
  const input = joined();
  for (const transcript of [
    input.replace("Switch Ports Model SW Version SW Image Mode", "Switch Ports Model SW Image"),
    input.replace("------ ----- ----- ---------- -------- ----", "Broken separator"),
    input.replace(`2 28 ${model} 17.18.5 CAT9K_IOSXE INSTALL`, ""),
  ]) assert.match(errorOf(readSvlJoined(transcript, target)), /Bảng `show version`/);
  const conflictingRunningMode = input.replace("bootflash:packages.conf", "flash:cat9k_iosxe.17.18.05.SPA.bin");
  assert.match(errorOf(readSvlJoined(conflictingRunningMode, target)), /bảng member cần khớp System image file/);
  assert.match(errorOf(readSvlJoined(input.replace("(CAT9K_IOSXE), Version 17.18.5,", "(CAT9K_IOSXE), Version 17.18.4,"), target)), /Member 2.*show redundancy/);
});

test("StackWise Virtual binds whichever chassis serials were captured before joining", () => {
  const input = joined();
  assert.ok(!("error" in readSvlJoined(input, { ...target, serials: { a: serialA.toLowerCase() } })));
  assert.ok(!("error" in readSvlJoined(input, { ...target, serials: { b: serialB } })));
  assert.match(errorOf(readSvlJoined(input, { ...target, serials: { a: serialB } })), /đúng switch A và B/);
  assert.match(errorOf(readSvlJoined(input, { ...target, serials: { b: serialA } })), /đúng switch A và B/);
});

test("StackWise Virtual recognizes Cisco's neighbor and DAD table variants", () => {
  const alternate = joined().replace(neighborsTable, "Switch Number Local Interface Remote Interface")
    .replace("1 1 HundredGigE1/0/25 Hu2/0/26", "1 HundredGigE1/0/25 Hu2/0/26")
    .replace("2 1 HundredGigE2/0/25 Hu1/0/26", "2 HundredGigE2/0/25 Hu1/0/26")
    .replace("In dual-active recovery mode: No\nRecovery Reload: Enabled", "Recovery Reload for switch 1: Enabled\nRecovery Reload for switch 2: Enabled");
  assert.ok(!("error" in readSvlJoined(alternate, target)));
  assert.ok(!("error" in readSvlJoined(alternate.replace(/^Recovery Reload.*\n/gm, ""), target)));
});

test("StackWise Virtual rejects a moved cable, partial or extra SVL, degraded protocol, and wrong group", () => {
  const input = joined();
  const cases: readonly [string, RegExp][] = [
    [input.replace("Domain Number : 40", "Domain Number : 41"), /domain 40/],
    [input.replace("2 1 HundredGigE2/0/25\n", "2 2 HundredGigE2/0/25\n"), /nhóm link 1/],
    [input.replace("HundredGigE1/0/25 U R", "HundredGigE1/0/25 D R"), /Link Up/],
    [input.replace("HundredGigE1/0/25 U R", "HundredGigE1/0/25 U P"), /Protocol Ready/],
    [input.replace("    HundredGigE2/0/26 U R", ""), /hai cổng mỗi member/],
    [input.replace("    HundredGigE2/0/26 U R", "    HundredGigE2/0/26 U R\n    HundredGigE2/0/27 U R"), /hai cổng mỗi member/],
    [input.replace("HundredGigE1/0/25 Hu2/0/26", "HundredGigE1/0/25 Hu2/0/25"), /đúng thiết kế theo cả hai chiều/],
    [input.replace("HundredGigE2/0/25 Hu1/0/26", "HundredGigE2/0/25 Hu1/0/25"), /đúng thiết kế theo cả hai chiều/],
    [input.replace(/HundredGigE1\/0\/25 Hu2\/0\/26/, "HundredGigE1/0/27 AVOID"), /đúng thiết kế theo cả hai chiều/],
  ];
  for (const [transcript, reason] of cases) assert.match(errorOf(readSvlJoined(transcript, target)), reason);
  assert.match(errorOf(readSvlJoined(input, { ...target, links: [target.links[0], target.links[0]] })), /hai cặp cổng SVL/);
  assert.match(errorOf(readSvlJoined(input, { ...target, dad: target.links[0] })), /cặp Fast Hello DAD/);
});

test("StackWise Virtual rejects mismatched or degraded chassis, DAD and SSO states", () => {
  const input = joined();
  const cases: readonly [string, RegExp][] = [
    [input.replace(`2 28 ${model} 17.18.5`, `2 28 ${model} 17.18.4`), /Member 2.*IOS XE 17\.18\.5/],
    [input.replace(`2 28 ${model}`, "2 52 C9500-48Y4C"), /Member 2.*model/],
    [input.replace("17.18.5 CAT9K_IOSXE INSTALL", "17.18.5 CAT9K_IOSXE BUNDLE"), /cùng boot mode/],
    [input.replace("* 1 28", "1 28").replace("2 28", "* 2 28"), /dấu \*/],
    [input.replace("Standby 0102.0304.0607 14 V02 Ready", "Standby 0102.0304.0607 14 V02 Init"), /member 1 và 2 Ready/],
    [input.replace(`Standby:PID:${model},SN:${serialB}`, `Standby:PID:${model},SN:${serialA}`), /serial riêng/],
    [input.replace(`System Serial Number : ${serialA}`, "System Serial Number : LAB00000003"), /danh tính/],
    [input.replace(`System Serial Number : ${serialB}`, `System Serial Number : ${serialA}`), /danh tính/],
    [input.replace("Twe2/0/23 up", "Twe2/0/23 down"), /Fast Hello DAD/],
    [input.replace("Twe2/0/23 up", "Twe2/0/22 up"), /Fast Hello DAD/],
    [input.replace("In dual-active recovery mode: No", "In dual-active recovery mode: Yes"), /dual-active recovery/],
    [input.replace("Recovery Reload: Enabled", "Recovery Reload for switch 2: Disabled"), /dual-active recovery/],
    [input.replace("state = STANDBY HOT", "state = STANDBY WARM"), /STANDBY HOT/],
    [input.replace("Communications = Up", "Communications = Down"), /Communications Up/],
    [input.replace("Maintenance Mode = Disabled", "Maintenance Mode = Enabled"), /STANDBY HOT/],
  ];
  for (const [transcript, reason] of cases) assert.match(errorOf(readSvlJoined(transcript, target)), reason);
  assert.match(errorOf(readSvlJoined(input, { ...target, bootMode: "BUNDLE" })), /khớp kết quả kiểm tra/);
  assert.match(errorOf(readSvlJoined(input, { ...target, serials: { a: serialB, b: serialA } })), /đúng switch A và B/);
});

test("StackWise Virtual accepts unchanged next-boot evidence and rejects staged wiring changes", () => {
  const input = joined();
  const pendingConfig = `Stackwise Virtual Configuration After Reboot:
Stackwise Virtual : Enabled
Domain Number : 40
${configTable}
1 1 Hu1/0/25
    Hu1/0/26
2 1 Hu2/0/25
    Hu2/0/26\n`;
  const pendingDad = `Distributed Stack DAD Configuration After Reboot:
Switch Dad port
1 Twe1/0/24
2 Twe2/0/23\n`;
  const evidence = (config: string, dad: string) => input
    .replace("Lab-Core#show stackwise-virtual link", `${config}Lab-Core#show stackwise-virtual link`)
    .replace("Lab-Core#show redundancy", `${dad}Lab-Core#show redundancy`);
  assert.ok(!("error" in readSvlJoined(evidence(pendingConfig, pendingDad), target)));
  assert.match(errorOf(readSvlJoined(evidence(pendingConfig.replace("40", "41"), pendingDad), target)), /domain 40/);
  assert.match(errorOf(readSvlJoined(evidence(pendingConfig, pendingDad.replace("Twe2/0/23", "Twe2/0/22")), target)), /Fast Hello DAD/);
});

test("StackWise Virtual requires a single complete privileged capture with no CLI errors, filters, or pagination", () => {
  const before = standalone();
  const input = joined();
  for (const transcript of [
    before.replace("Switch#show switch", "Other#show switch"),
    before.replace("Switch#show switch", "Switch>show switch"),
    before.replace("Switch#show switch", "Switch#show switch | include Ready"),
    before.replace("Switch#show switch", "Switch#show version"),
    before.replace("Switch#show switch", "Switch#show clock\nSwitch#show switch"),
    before.replace("Switch#show switch", "% Invalid input\nSwitch#show switch"),
    before.replace("Switch#show switch", "--More--\nSwitch#show switch"),
    before.replace(/\nSwitch#$/, ""),
  ]) assert.match(errorOf(readSvlStandalone(transcript, design)), /Dán đủ lệnh kiểm tra/);
  assert.match(errorOf(readSvlJoined(input.replace(/Lab-Core#$/, "Other#"), target)), /prompt # cuối/);
  assert.match(errorOf(readSvlJoined(input + " ".repeat(svlObservationMaxLength), target)), /Output dài hơn/);
});

function errorOf(result: { error: string } | object): string {
  assert.ok("error" in result, `Expected an error for ${JSON.stringify(result)}`);
  assert.equal(typeof result.error, "string");
  return result.error as string;
}
