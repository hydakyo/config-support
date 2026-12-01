import { svlJoinedCommands, svlPrepCommands, type SvlJoinedTarget } from "../../src/stackwiseVirtualObservation.ts";

export const model = "C9500-24Y4C";
export const version = "17.18.5";
export const serialA = "LAB00000001";
export const serialB = "LAB00000002";
export const configTable = "Switch Stackwise Virtual Link Ports\n--------------------------------";
export const neighborsTable = "Switch SVL Local Port Remote Port\n--------------------------------";

export const design = {
  model, version, domainId: "40",
  links: [{ a: "Hu1/0/25", b: "Hu1/0/26" }, { a: "Hu1/0/26", b: "Hu1/0/25" }],
  dad: { a: "Twe1/0/24", b: "Twe1/0/23" },
} satisfies SvlJoinedTarget;

// Synthetic captures with the C9500X table format documented by Cisco TACENT-2023.
export const svlxDesigns = {
  "C9500X-28C8D": {
    model: "C9500X-28C8D", version, domainId: "40",
    links: [{ a: "Hu1/0/34", b: "Hu1/0/34" }, { a: "Hu1/0/35", b: "Hu1/0/35" }],
    dad: { a: "Hu1/0/36", b: "Hu1/0/36" },
  },
  "C9500X-60L4D": {
    model: "C9500X-60L4D", version, domainId: "40",
    links: [{ a: "Fou1/0/31", b: "Fou1/0/31" }, { a: "Fou1/0/34", b: "Fou1/0/34" }],
    dad: { a: "Fif1/0/64", b: "Fif1/0/64" },
  },
} as const satisfies Record<string, SvlJoinedTarget>;
type SvlxModel = keyof typeof svlxDesigns;
const svlxPortCounts: Record<SvlxModel, number> = { "C9500X-28C8D": 36, "C9500X-60L4D": 64 };

function capture(host: string, commands: readonly string[], sections: readonly string[]): string {
  return commands.map((command, index) => `${host}#${command}\n${sections[index]}`).concat(`${host}#`).join("\n");
}

function versionInfo(active: 1 | 2, joined: boolean, table: boolean, sku: string, ports: number) {
  const versionTable = `\nSwitch Ports Model SW Version SW Image Mode
------ ----- ----- ---------- -------- ----
${active === 1 ? "* " : ""}1 ${ports} ${sku} 17.18.05 CAT9K_IOSXE INSTALL${joined
    ? `\n${active === 2 ? "* " : ""}2 ${ports} ${sku} 17.18.5 CAT9K_IOSXE INSTALL` : ""}`;
  return `Cisco IOS XE Software, Version 17.18.05
Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.18.05, RELEASE SOFTWARE
System image file is "bootflash:packages.conf"
Model Number : ${sku}
System Serial Number : ${active === 1 ? serialA : serialB}${table ? versionTable : ""}` + (joined ? `
Switch 0${active === 1 ? 2 : 1}
Model Number : ${sku}
System Serial Number : ${active === 1 ? serialB : serialA}` : "");
}

function switchInfo(active: 1 | 2, joined = false) {
  return `Switch/Stack Mac Address : 0102.0304.0506 - Local Mac Address
Mac persistency wait time: Indefinite
                            H/W Current
Switch# Role Mac Address Priority Version State
-----------------------------------------------
${active === 1 ? "*1 Active" : "1 Standby"} 0102.0304.0506 15 V02 Ready` + (joined ? `
${active === 2 ? "*2 Active" : "2 Standby"} 0102.0304.0607 14 V02 Ready` : "");
}

export function standalone(table = true) {
  return captureStandalone(table, model, 28, "Advanced");
}

export function svlxStandalone(sku: SvlxModel, table = true) {
  return captureStandalone(table, sku, svlxPortCounts[sku], "Core");
}

function captureStandalone(table: boolean, sku: string, ports: number, sdm: string) {
  return capture("Switch", svlPrepCommands, [
    versionInfo(1, false, table, sku, ports),
    switchInfo(1),
    `Stackwise Virtual Configuration:\n--------------------------------\nStackwise Virtual : Disabled\n${configTable}`,
    `Smart Licensing Using Policy:\n Status: ENABLED
License Usage:
License Entitlement Tag Count Status
---------------------------------------------------
  network-advantage (C9500 Network Advantage) 1 IN USE
  dna-advantage (C9500 DNA Advantage) 1 IN USE`,
    `Showing SDM Template Info\n\nThis is the ${sdm} template.\nNumber of VLANs: 4094`,
  ]);
}

export function joined(active: 1 | 2 = 1, table = true) {
  return captureJoined(active, table, design, 28, false);
}

export function svlxJoined(sku: SvlxModel, active: 1 | 2 = 1, table = true) {
  return captureJoined(active, table, svlxDesigns[sku], svlxPortCounts[sku], true);
}

const portLabels = new Map([["Hu", "HundredGigE"], ["Twe", "TwentyFiveGigE"], ["Fif", "FiftyGigE"], ["Fou", "FourHundredGigE"]]);

function fullPortName(port: string): string {
  return port.replace(/^[A-Za-z]+/, (prefix) => portLabels.get(prefix) ?? prefix);
}

function captureJoined(active: 1 | 2, table: boolean, target: SvlJoinedTarget, ports: number, bundled: boolean) {
  const activeSerial = active === 1 ? serialA : serialB;
  const standbySerial = active === 1 ? serialB : serialA;
  const { model: sku, domainId, links, dad } = target;
  const secondPort = (port: string) => port.replace("1/0/", "2/0/");
  const protocol = bundled ? "P" : "R";
  const protocolFlags = bundled ? "s-Suspended P-Bundled E-Error D-Down R-RLayer3 I-Indiv" : "S-Suspended P-Pending E-Error T-Timeout R-Ready";
  const linkRows = (extra: (neighbor: string) => string) => ([1, 2] as const).flatMap((member) => links
    .map(({ a, b }) => member === 1 ? [a, secondPort(b)] : [secondPort(b), a])
    .sort(([first], [second]) => first.localeCompare(second, "en", { numeric: true }))
    .map(([port, neighbor], index) => `${index === 0 ? `${member} 1 ` : "    "}${fullPortName(port)}${extra(neighbor)}`)).join("\n");
  return capture("Lab-Core", svlJoinedCommands, [
    versionInfo(active, true, table, sku, ports),
    switchInfo(active, true),
    `UDI: PID:${sku},SN:${activeSerial}
HA UDI List:
  Active:PID:${sku},SN:${activeSerial}
  Standby:PID:${sku},SN:${standbySerial}`,
    `Stackwise Virtual Configuration:
--------------------------------
Stackwise Virtual : Enabled
Domain Number : ${domainId}
${configTable}
${linkRows(() => "")}`,
    `Stackwise Virtual Link(SVL) Information:
----------------------------------------
Flags:
Link Status
U-Up D-Down
Protocol Status
${protocolFlags}
Switch SVL Ports Link-Status Protocol-Status
------ --- ----- ----------- ---------------
${linkRows(() => ` U ${protocol}`)}`,
    `Stackwise Virtual Link(SVL) Neighbors Information:
${neighborsTable}
${linkRows((neighbor) => ` ${neighbor}`)}`,
    `In dual-active recovery mode: No
Recovery Reload: Enabled
Dual-Active-Detection Configuration:
-------------------------------------
Switch Dad port Status
------ ------------ ---------
1 ${fullPortName(dad.a)} up
2 ${secondPort(dad.b)} up`,
    `Redundant System Information :
------------------------------
Available system uptime = 1 hour
Hardware Mode = Duplex
Configured Redundancy Mode = sso
Operating Redundancy Mode = sso
Maintenance Mode = Disabled
Communications = Up
Current Processor Information :
------------------------------
Active Location = slot ${active}
Current Software state = ACTIVE
Image Version = Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.18.05, RELEASE SOFTWARE (fc1)
BOOT = bootflash:packages.conf;
CONFIG_FILE =
Peer Processor Information :
------------------------------
Standby Location = slot ${active === 1 ? 2 : 1}
Current Software state = STANDBY HOT
Image Version = Cisco IOS Software, Catalyst L3 Switch Software
    (CAT9K_IOSXE), Version 17.18.5,
    RELEASE SOFTWARE (fc1)
BOOT = flash:packages.conf;flash:;
CONFIG_FILE =`,
  ]);
}
