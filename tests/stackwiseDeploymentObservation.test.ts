import assert from "node:assert/strict";
import test from "node:test";
import {
  readStackwiseDeploymentObservation,
  stackwiseDeploymentCommands,
  stackwiseDeploymentObservationMaxLength,
} from "../src/stackwiseObservation.ts";

const target = { model: "C9300-48P", version: "17.18.4", ringGbps: 480, hostname: "Dist-Stack" };
const versionRow2 = "     2 53    C9300-48P          17.18.04          CAT9K_IOSXE           INSTALL";

// Synthetic hardware data using the table layouts from Cisco's StackWise and IOS XE command references.
function consoleOutput(
  model = target.model,
  ringGbps = target.ringGbps,
  image = "CAT9K_IOSXE",
  hostname = "Switch",
  active = 1,
): string {
  const firstMarker = active === 1 ? "*" : " ";
  const secondMarker = active === 2 ? "*" : " ";
  return `${hostname}#${stackwiseDeploymentCommands[0]}
Switch/Stack Mac Address : 0200.0000.00A1 - Local Mac Address
Mac persistency wait time: Indefinite
                                               H/W   Current
Switch#   Role    Mac Address     Priority Version  State
---------------------------------------------------------------------
${firstMarker}1       ${active === 1 ? "Active" : "Standby"}   0200.0000.00A1     15     V01     Ready
${secondMarker}2       ${active === 2 ? "Active" : "Standby"}   0200.0000.00A2     14     V01     Ready

         Stack Port Status             Neighbors
Switch#  Port 1     Port 2           Port 1   Port 2
--------------------------------------------------------
  1         OK         OK               2        2
  2         OK         OK               1        1
${hostname}#${stackwiseDeploymentCommands[1]}
Cisco IOS XE Software, Version 17.18.04
Cisco IOS Software [IOSXE], Catalyst L3 Switch Software (${image}), Version 17.18.4, RELEASE SOFTWARE (fc1)
System image file is "flash:packages.conf"

Switch Ports Model              SW Version        SW Image              Mode
------ ----- -----              ----------        ----------            ----
${firstMarker}    1 53    ${model}          17.18.4           ${image}           INSTALL
${secondMarker}    2 53    ${model}          17.18.04          ${image}           INSTALL

Switch 02
---------
Switch uptime                      : 19 minutes
Base Ethernet MAC Address          : 02:00:00:00:00:a2

${hostname}#${stackwiseDeploymentCommands[2]}
Stack Ring Speed        : ${ringGbps}G
Stack Ring Configuration: Full
Stack Ring Protocol     : StackWise${ringGbps === 1000 ? "\nStack Ring Next-boot Speed: 1000G" : ""}
${hostname}#${stackwiseDeploymentCommands[3]}
       my state = 13 -ACTIVE
     peer state = 8  -STANDBY HOT
           Mode = Duplex
           Unit = Primary
        Unit ID = ${active}

Redundancy Mode (Operational) = sso
Redundancy Mode (Configured)  = sso
Redundancy State              = sso
     Maintenance Mode = Disabled
    Manual Swact = enabled
Communications = Up

client count = 86
client_notification_TMR = 30000 milliseconds
RF debug mask = 0x0
${hostname}#`;
}

function reject(capture: string, error: RegExp, intended = target) {
  const result = readStackwiseDeploymentObservation(capture, intended);
  assert.ok("error" in result, `unexpected acceptance for ${error}`);
  assert.match(result.error, error);
}

test("StackWise checks the supported ring and IOS XE image by Catalyst family", () => {
  const families = [
    ["C9200L-24P-4X", 80, "CAT9K_LITE_IOSXE"],
    ["C9200-48T", 160, "CAT9K_LITE_IOSXE"],
    ["C9300L-48PF-4X", 320, "CAT9K_IOSXE"],
    ["C9300-48P", 480, "CAT9K_IOSXE"],
    ["C9300X-12Y", 1000, "CAT9K_IOSXE"],
    ["C9300X-24Y", 1000, "CAT9K_IOSXE"],
    ["C9300X-48HX", 1000, "CAT9K_IOSXE"],
    ["C9300X-48TX", 1000, "CAT9K_IOSXE"],
  ] as const;
  for (const [model, ringGbps, image] of families) {
    const capture = consoleOutput(model, ringGbps, image);
    assert.deepEqual(readStackwiseDeploymentObservation(capture, { ...target, model, ringGbps }), {
      activeMember: 1,
      standbyMember: 2,
      verification: { model, version: "17.18.4", ringGbps, hostname: "Switch" },
    });
  }
  reject(consoleOutput("C9200L-24P-4X", 80, "CAT9K_IOSXE"), /CAT9K_LITE_IOSXE/,
    { ...target, model: "C9200L-24P-4X", ringGbps: 80 });
  reject(consoleOutput(), /model, phiên bản IOS XE và tốc độ/, { ...target, ringGbps: 80 });
});

test("StackWise-1T requires both the running and next-boot speed at 1000G", () => {
  const model = "C9300X-24Y";
  const intended = { ...target, model, ringGbps: 1000 };
  const capture = consoleOutput(model, 1000);
  reject(capture.replace("Speed        : 1000G", "Speed        : 480G"), /Full, StackWise và tốc độ 1000G/, intended);
  reject(capture.replace("Next-boot Speed: 1000G", "Next-boot Speed: 480G"), /Next-boot Speed là 1000G/, intended);
  reject(capture.replace("Stack Ring Next-boot Speed: 1000G\n", ""), /Next-boot Speed là 1000G/, intended);
  reject(capture.replace("1 53    C9300X-24Y", "1 53    C9300X-12Y"), /Member 1.*model C9300X-24Y/, intended);
  reject(capture.replaceAll("17.18.4", "17.18.5").replaceAll("17.18.04", "17.18.05"),
    /Kiểm tra lại model, phiên bản IOS XE và tốc độ/, { ...intended, version: "17.18.5" });
  assert.ok("verification" in readStackwiseDeploymentObservation(capture.replace("Next-boot Speed: 1000G", "Next-boot Speed: 1000G."), intended));
});

test("StackWise verifies member 2 after switchover and accepts one consistent BUNDLE boot mode", () => {
  const capture = consoleOutput(target.model, target.ringGbps, "CAT9K_IOSXE", "dist-stack", 2)
    .replaceAll("INSTALL", "BUNDLE")
    .replaceAll("packages.conf", "cat9k_iosxe.17.18.04.SPA.bin")
    .replaceAll("\n", "\r\n");
  assert.deepEqual(readStackwiseDeploymentObservation(capture, target), {
    activeMember: 2,
    standbyMember: 1,
    verification: { model: target.model, version: "17.18.4", ringGbps: 480, hostname: "dist-stack" },
  });
});

test("StackWise requires the four unfiltered commands from the same named privileged prompt", () => {
  const capture = consoleOutput();
  for (const paste of [
    capture.replace("Switch#show version", "Other#show version"),
    capture.replace("Switch#show version", "Switch>show version"),
    capture.replace("Switch#show version", "Switch(config)#show version"),
    capture.replace("Switch#show version", "show version"),
    capture.replace("Switch#show version", "Switch#show version | include Version"),
    capture.replace("Switch#show version", "Switch#show version\n--More--"),
    capture.replace("Switch#show version", "Switch#show version\n% Invalid input."),
    capture.replace("Switch#show version", "Switch#show inventory\nSwitch#show version"),
    capture.replace("Switch#show version", "Switch#show redundancy states"),
    capture.replace("Switch#show version", "Switch#show version\nSwitch#show version"),
    capture.replace(/Switch#show redundancy states[\s\S]+/, "Switch#"),
    `${capture}\n${" ".repeat(stackwiseDeploymentObservationMaxLength)}`,
  ]) reject(paste, /bốn lệnh kiểm tra/);
  reject(consoleOutput(target.model, target.ringGbps, "CAT9K_IOSXE", "Wrong-Stack"), /Prompt.*Switch#.*Dist-Stack#/);
});

test("StackWise detects wrong PID, release, image, boot mode or member set", () => {
  const capture = consoleOutput();
  reject(capture.replace(versionRow2, versionRow2.replace("C9300-48P", "C9300-48T")), /Member 2.*model C9300-48P/);
  reject(capture.replace(versionRow2, versionRow2.replace("17.18.04", "17.18.05")), /Member 2.*IOS XE 17.18.4/);
  reject(capture.replace(versionRow2, versionRow2.replace("17.18.04", "17.18.04a")), /Member 2.*IOS XE 17.18.4/);
  reject(capture.replace(versionRow2, versionRow2.replace("CAT9K_IOSXE", "CAT9K_LITE_IOSXE")), /Member 2.*image CAT9K_IOSXE/);
  reject(capture.replace(versionRow2, versionRow2.replace("INSTALL", "BUNDLE")), /cùng boot mode/);
  reject(capture.replace(versionRow2, versionRow2.replace("INSTALL", "-")), /cùng boot mode/);
  reject(capture.replace(versionRow2, ""), /một dòng cho member 1 và một dòng cho member 2/);
  reject(capture.replace(versionRow2, versionRow2.replace("2 53", "1 53")), /một dòng cho member 1 và một dòng cho member 2/);
  reject(capture.replace(versionRow2, `${versionRow2}\n${versionRow2.replace("2 53", "3 53")}`), /một dòng cho member 1 và một dòng cho member 2/);
  reject(capture.replace("Switch 02", `Switch 02\n${versionRow2.replace("2 53", "3 53")}`), /một dòng cho member 1 và một dòng cho member 2/);
  reject(capture.replace("*    1 53", "     1 53").replace(versionRow2, versionRow2.replace(/^ /, "*")), /dấu \*.*trùng với Active/);
  reject(capture.replace("Cisco IOS XE Software, Version 17.18.04", "Cisco IOS XE Software, Version 17.18.05"), /phiên bản trong bảng member/);
});

test("StackWise requires working neighbors, full rated ring and operational hot standby", () => {
  const capture = consoleOutput();
  reject(capture.replace("OK         OK               2", "OK         DOWN             2"), /1\/2.*neighbor 2/);
  for (const paste of [
    capture.replace("480G", "240G"),
    capture.replace("Configuration: Full", "Configuration: Half"),
    capture.replace("Protocol     : StackWise", "Protocol     : StackWise Virtual"),
    capture.replace("Configuration: Full", "Configuration: Half\nStack Ring Configuration: Full"),
  ]) reject(paste, /vòng Full.*StackWise.*480G/);
  for (const paste of [
    capture.replace("13 -ACTIVE", "8 -STANDBY HOT"),
    capture.replace("8  -STANDBY HOT", "6  -STANDBY COLD"),
    capture.replace("Unit ID = 1", "Unit ID = 2"),
    capture.replace("(Operational) = sso", "(Operational) = rpr"),
    capture.replace("(Configured)  = sso", "(Configured)  = rpr"),
    capture.replace("Communications = Up", "Communications = Down"),
    capture.replace("Communications = Up", "Communications = Down\nCommunications = Up"),
  ]) reject(paste, /STANDBY HOT.*SSO.*Communications Up/);
});
