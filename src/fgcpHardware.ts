import { forti200gBranchPoint } from "./forti200gBranch.ts";
import type { DeviceCatalogEntry } from "./model.ts";

type PortPair = readonly [string, string];

export interface FortiLinkHardware {
  fortiLink: PortPair;
  fortiLinkMedium: "copper" | "optical";
}

export interface FgcpHardware {
  heartbeat: PortPair;
  heartbeatMbps: readonly [readonly number[], readonly number[]];
  priorities: readonly [number, number];
  hardwareGuide: string;
  verifyDataHeartbeat?: true;
  verifyLanHeartbeat?: true;
  smcTargetBuild?: string;
  directFortiLinkPort?: "a";
  uplinkCheck?: string;
  fortiLink?: PortPair;
  fortiLinkMedium?: FortiLinkHardware["fortiLinkMedium"];
}

const docs = "https://docs.fortinet.com/document/fortigate/7.6.8/hardware-acceleration";
const copper: PortPair = ["a", "b"];
const sfp: PortPair = ["x1", "x2"];
const oneGb = [1000] as const;
const multiGig = [1000, 2500, 5000] as const;
const gbHeartbeat = { heartbeatMbps: [oneGb, oneGb], priorities: [150, 100] } as const;
const desktopHeartbeat = { ...gbHeartbeat, fortiLink: copper, fortiLinkMedium: "copper" } as const;
const rackHeartbeat = { ...gbHeartbeat, fortiLink: sfp, fortiLinkMedium: "optical" } as const;

const desktop5 = { ...desktopHeartbeat, heartbeat: ["internal4", "internal5"], verifyDataHeartbeat: true } as const;
const desktop6 = { ...desktopHeartbeat, heartbeat: ["internal5", "internal6"], verifyDataHeartbeat: true } as const;
const desktopG = { ...desktopHeartbeat, heartbeat: ["port5", "port6"] } as const;
const fg60f: FgcpHardware = { ...desktop5, hardwareGuide: `${docs}/758378` };
const fg70f: FgcpHardware = { ...desktop5, hardwareGuide: `${docs}/749156` };
const fg70g: FgcpHardware = { ...desktopG, hardwareGuide: `${docs}/218161` };
const fg80f: FgcpHardware = { ...desktop6, hardwareGuide: `${docs}/300792` };
const fg90g: FgcpHardware = { ...desktopG, hardwareGuide: `${docs}/403368` };
const fg90gRev2: FgcpHardware = {
  ...fg90g, fortiLink: sfp, fortiLinkMedium: "optical",
  uplinkCheck: "Dùng SFP+ 10G trên X1/X2 và để hai đầu RJ45 dùng chung rời. X2 có thể dùng DHCP client xuất xưởng. Kiểm tra và chuyển X2 sang static, bỏ IP trên cổng, sau khi đối chiếu tham chiếu.",
};
const fg100f: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha1", "ha2"], hardwareGuide: `${docs}/47902` };
const fg120g: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "port16"], verifyDataHeartbeat: true, hardwareGuide: `${docs}/221839` };
const fg200e: FgcpHardware = { ...gbHeartbeat, heartbeat: ["ha", "port14"], hardwareGuide: `${docs}/854455` };
const fg200f: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "port16"], fortiLink: ["x3", "x4"], hardwareGuide: `${docs}/336140` };
const fg200g: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "port16"], heartbeatMbps: [oneGb, [1000, 2500, 5000]],
  hardwareGuide: `${docs}/793766` };
const fg400f: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "port16"], verifyDataHeartbeat: true,
  hardwareGuide: "https://docs.fortinet.com/document/fortigate/7.6.6/hardware-acceleration/785717/fortigate-400f-and-401f-fast-path-architecture" };
const fg400g: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "lan6"], heartbeatMbps: [[1000, 2500], multiGig],
  verifyDataHeartbeat: true, smcTargetBuild: "B0479",
  hardwareGuide: "https://docs.fortinet.com/document/fortigate/7.6.6/hardware-acceleration/258495/fortigate-400g-and-401g-fast-path-architecture" };
const fg600f: FgcpHardware = { ...rackHeartbeat, heartbeat: ["ha", "port16"], verifyDataHeartbeat: true,
  hardwareGuide: `${docs}/589036/fortigate-600f-and-601f-fast-path-architecture` };
const fg900g: FgcpHardware = { ...fg600f, heartbeatMbps: [[1000, 2500], oneGb],
  hardwareGuide: `${docs}/56929/fortigate-900g-and-901g-fast-path-architecture` };
const fg1000f: FgcpHardware = { ...gbHeartbeat, heartbeat: ["ha", "port8"], heartbeatMbps: [[1000, 2500], [1000, 2500, 5000, 10000]],
  verifyDataHeartbeat: true, hardwareGuide: `${docs}/658772/fortigate-1000f-and-1001f-fast-path-architecture` };
const fg1800f: FgcpHardware = {
  heartbeat: ["ha1", "ha2"], heartbeatMbps: [[10000], [10000]], priorities: [0, 0],
  fortiLink: ["port25", "port26"], fortiLinkMedium: "optical", hardwareGuide: `${docs}/403769`,
  uplinkCheck: "Kiểm tra nhóm 25–28 đang chạy 10G và media/FEC phù hợp.",
};

const compactHeartbeat = { ...gbHeartbeat, heartbeat: ["lan2", "lan3"], verifyLanHeartbeat: true, directFortiLinkPort: "a" } as const;
const fg40f: FgcpHardware = { ...compactHeartbeat, hardwareGuide: `${docs}/965349` };
const fg50g: FgcpHardware = { ...compactHeartbeat, hardwareGuide: `${docs}/201529` };

const common: Readonly<Record<string, FgcpHardware>> = {
  "FG-40F": fg40f, "FG-50G": fg50g, "FG-51G": fg50g,
  "FG-60F": fg60f, "FG-61F": fg60f, "FG-70F": fg70f, "FG-71F": fg70f,
  "FG-70G": fg70g, "FG-71G": fg70g, "FG-80F": fg80f, "FG-81F": fg80f,
  "FG-100F": fg100f, "FG-101F": fg100f, "FG-120G": fg120g, "FG-121G": fg120g,
  "FG-200F": fg200f, "FG-201F": fg200f, "FG-200G": fg200g, "FG-201G": fg200g,
  "FG-200E": fg200e, "FG-201E": fg200e,
  "FG-400F": fg400f, "FG-401F": fg400f, "FG-400G": fg400g, "FG-401G": fg400g,
  "FG-600F": fg600f, "FG-601F": fg600f, "FG-900G": fg900g, "FG-901G": fg900g,
  "FG-1000F": fg1000f, "FG-1001F": fg1000f,
};

type Target = Pick<DeviceCatalogEntry, "model" | "version" | "build" | "hardwareRevision">;
const classicDesktop = /^FG-[678][01]F$/;
const forti1000f = /^FG-100[01]F$/;
const rackHaModels = /^FG-(?:10[01]F|12[01]G|20[01][EFG]|60[01]F|90[01]G)$/;
const rackHa7213GaModels = /^FG-(?:10[01]F|12[01]G|20[01][EF])$/;
const haReleases: Readonly<Record<string, string>> = {
  "7.4.12": "2902", "7.6.6": "3652", "7.6.7": "3704", "8.0.0": "0167",
};

export function fgcpHardware(target: Target): FgcpHardware | undefined {
  const { model, version, build, hardwareRevision } = target;
  if (model === "FG-1800F" && version === "7.6.6" && build === "3652") return fg1800f;
  if (!hardwareRevision && (rackHaModels.test(model) || classicDesktop.test(model) || forti1000f.test(model))) {
    if (forti200gBranchPoint(target)) return { ...fg200g, verifyDataHeartbeat: true };
    if (version === "7.2.13" && build === "1762" && (rackHa7213GaModels.test(model) || forti1000f.test(model))) return common[model];
    if (Object.hasOwn(haReleases, version) && haReleases[version] === build) return common[model];
  }
  if (version !== "7.6.8" || build !== "3744") return;
  if (model === "FG-1800F" || model === "FG-1801F") return fg1800f;
  if (model === "FG-90G" || model === "FG-91G") {
    return hardwareRevision === "Rev1" ? fg90g : hardwareRevision === "Rev2" ? fg90gRev2 : undefined;
  }
  if (!hardwareRevision && Object.hasOwn(common, model)) return common[model];
}

export function fgcpHeartbeatOptions(device: Target): readonly { name: string; mbps: readonly number[] }[] {
  const hardware = fgcpHardware(device);
  if (!hardware) return [];
  const ports = new Map(hardware.heartbeat.map((name, index) => [name, hardware.heartbeatMbps[index]]));
  const fg400gFamily = /^FG-40[01]G$/.test(device.model);
  if (classicDesktop.test(device.model)) {
    const count = device.model.startsWith("FG-8") ? 6 : 5;
    for (let number = 1; number <= count; number += 1) ports.set(`internal${number}`, oneGb);
  } else if (forti1000f.test(device.model)) {
    for (let number = 1; number <= 8; number += 1) ports.set(`port${number}`, fg1000f.heartbeatMbps[1]);
  } else if (rackHaModels.test(device.model) || /^FG-40[01]F$/.test(device.model) || fg400gFamily) {
    // Use fixed copper ports and keep shared-media and WAN interfaces out of the picker.
    const max = fg400gFamily ? 6 : /^FG-10[01]F$/.test(device.model) ? 12 : /^FG-20[01]E$/.test(device.model) ? 14 : 16;
    const prefix = fg400gFamily ? "lan" : "port";
    for (let number = 1; number <= max; number += 1) {
      const name = `${prefix}${number}`;
      const mbps = fg400gFamily || (/^FG-20[01]G$/.test(device.model) && number >= 9) ? multiGig : oneGb;
      if (!ports.has(name)) ports.set(name, mbps);
    }
  }
  return [...ports].map(([name, mbps]) => ({ name, mbps }));
}

export interface FgcpHeartbeatSelection {
  heartbeat1?: string;
  heartbeat2?: string;
}

export function fgcpSelectedHardware(device: Target, selection: FgcpHeartbeatSelection): FgcpHardware | undefined {
  const hardware = fgcpHardware(device);
  if (!hardware) return;
  const first = selection.heartbeat1 ?? hardware.heartbeat[0];
  const second = selection.heartbeat2 ?? hardware.heartbeat[1];
  const options = fgcpHeartbeatOptions(device);
  const a = options.find(({ name }) => name === first);
  const b = options.find(({ name }) => name === second);
  if (a && b && first !== second) return { ...hardware, heartbeat: [first, second], heartbeatMbps: [a.mbps, b.mbps] };
}

export function fgcpFortiLinkHardware(device: Target): (FgcpHardware & FortiLinkHardware) | undefined {
  if (device.version !== "7.6.8" || device.build !== "3744") return;
  const hardware = fgcpHardware(device);
  if (hardware?.fortiLink && hardware.fortiLinkMedium) {
    return { ...hardware, fortiLink: hardware.fortiLink, fortiLinkMedium: hardware.fortiLinkMedium };
  }
}

export function fgcpHeartbeatDataPorts(hardware: FgcpHardware): string[] {
  return hardware.heartbeat.filter((port) => !/^ha[12]?$/.test(port));
}

export const usesLegacyFgcpGuide = (device: DeviceCatalogEntry) =>
  device.model === "FG-1800F" && device.version === "7.6.6" && device.build === "3652";
