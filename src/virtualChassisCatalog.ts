import type { DeviceCatalogEntry, Port } from "./model.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";

export interface VirtualChassisProfile {
  versions: readonly string[];
  physicalSpeed: string;
  logicalSpeed: string;
  media: string;
  panel: string;
  logicalPorts: readonly string[];
  lanesPerCage?: 2;
  configurableUplinks?: readonly string[];
  requiresLicense?: true;
  qfxLicense?: true;
  pic0PortCount?: number;
  statusModel?: string;
  sparePorts?: readonly string[];
  spareNetworkPorts?: true;
  memberScopedVcpNames?: true;
  linkSpeedMbps?: number;
  sameNumberCabling?: boolean;
  mode: string;
  verifyMode?: true;
  hgoe?: true;
  hardwareUrl: string;
  cableUrl: string;
  cableExample: string;
  cable40g?: string;
  explicitRstp: boolean;
  lagMembers: number;
  lagGroups?: number;
  nonstopBridging: boolean;
}

const ex2300: VirtualChassisProfile = {
  versions: ["23.2R2-S7"],
  physicalSpeed: "10G",
  logicalSpeed: "10G",
  media: "SFP+",
  panel: "mặt trước",
  logicalPorts: ["0", "1"],
  configurableUplinks: ["0", "1", "2", "3"],
  requiresLicense: true,
  linkSpeedMbps: 10000,
  sameNumberCabling: true,
  mode: "uplink chuyển thành VCP",
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex2300/topics/topic-map/ex2300-system-overview.html",
  cableUrl: "https://apps.juniper.net/hct/product/EX2300/100001",
  cableExample: "EX-SFP-10GE-DAC-1M",
  explicitRstp: true,
  lagMembers: 8,
  nonstopBridging: false,
};

const ex2300Compact: VirtualChassisProfile = {
  ...ex2300,
  configurableUplinks: ["0", "1"],
  cableUrl: "https://apps.juniper.net/hct/product/EX2300-C/100001",
};

const ex3400: VirtualChassisProfile = {
  versions: ["23.2R2-S7"],
  physicalSpeed: "40G",
  logicalSpeed: "40G",
  media: "QSFP+",
  panel: "mặt sau",
  logicalPorts: ["0", "1"],
  linkSpeedMbps: 40000,
  mode: "VCP mặc định",
  verifyMode: true,
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex3400/topics/topic-map/ex3400-system-overview.html",
  cableUrl: "https://apps.juniper.net/hct/product/EX3400/100001",
  cableExample: "QFX-QSFP-DAC-1M",
  explicitRstp: true,
  lagMembers: 16,
  nonstopBridging: true,
};

const ex4300: VirtualChassisProfile = {
  versions: ["21.4R3-S11"],
  physicalSpeed: "40G",
  logicalSpeed: "40G",
  media: "QSFP+",
  panel: "mặt sau",
  logicalPorts: ["0", "1"],
  sparePorts: ["2", "3"],
  linkSpeedMbps: 40000,
  sameNumberCabling: true,
  mode: "VCP mặc định",
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex4300/topics/topic-map/ex4300-system-overview.html",
  cableUrl: "https://www.juniper.net/content/dam/www/assets/datasheets/us/en/switches/ex4300-line-of-ethernet-switches-datasheet.pdf",
  cableExample: "EX-QSFP-40GE-DAC-50CM",
  explicitRstp: false,
  lagMembers: 16,
  nonstopBridging: true,
};

const ex4100: VirtualChassisProfile = {
  versions: ["23.4R2-S7", "25.2R2-S1"],
  physicalSpeed: "25G",
  logicalSpeed: "25G",
  media: "SFP28",
  panel: "mặt trước",
  logicalPorts: ["0", "1"],
  sparePorts: ["2", "3"],
  linkSpeedMbps: 25000,
  sameNumberCabling: true,
  mode: "HiGig mặc định",
  verifyMode: true,
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex4100/topics/concept/ex4100-models.html",
  cableUrl: "https://apps.juniper.net/hct/product/EX4100/100001",
  cableExample: "JNP-SFP-25G-DAC-1M",
  explicitRstp: true,
  lagMembers: 8,
  nonstopBridging: true,
};

const ex4100F: VirtualChassisProfile = {
  ...ex4100,
  versions: ["25.4R1-S1"],
  physicalSpeed: "10G",
  logicalSpeed: "10G",
  media: "SFP+",
  linkSpeedMbps: 10000,
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex4100-f/topics/concept/EX4100-f-models.html",
  cableUrl: "https://apps.juniper.net/hct/product/EX4100-F/100001",
  cableExample: "EX-SFP-10GE-DAC-1M",
};

const ex4000: VirtualChassisProfile = {
  versions: ["25.4R1-S1"],
  physicalSpeed: "10G",
  logicalSpeed: "10G",
  media: "SFP+",
  panel: "mặt trước",
  logicalPorts: ["0", "1"],
  sparePorts: ["2", "3"],
  spareNetworkPorts: true,
  memberScopedVcpNames: true,
  linkSpeedMbps: 10000,
  sameNumberCabling: true,
  mode: "HiGig mặc định",
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex4000/topics/concept/ex4000-models.html",
  cableUrl: "https://apps.juniper.net/hct/product/EX4000/100001",
  cableExample: "EX-SFP-10GE-DAC-1M",
  explicitRstp: false,
  lagMembers: 8,
  nonstopBridging: true,
};

const ex4000EightPort: VirtualChassisProfile = {
  ...ex4000,
  logicalPorts: ["2", "3"],
  configurableUplinks: ["2", "3"],
  sparePorts: ["0", "1"],
  mode: "HiGig · chuyển uplink thành VCP",
};

const ex4400: VirtualChassisProfile = {
  versions: ["23.4R2-S7", "25.2R2-S1"],
  physicalSpeed: "100G",
  logicalSpeed: "50G",
  media: "QSFP28",
  panel: "mặt sau",
  logicalPorts: ["0", "1", "2", "3"],
  lanesPerCage: 2,
  mode: "HiGig mặc định",
  verifyMode: true,
  hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/ex4400/topics/topic-map/ex4400-system-overview.html",
  cableUrl: "https://apps.juniper.net/hct/category/100001",
  cableExample: "JNP-100G-DAC-1M",
  explicitRstp: false,
  lagMembers: 16,
  nonstopBridging: true,
};

const ex4400Poe: VirtualChassisProfile = { ...ex4400, versions: ["23.4R2-S7"] };

const ex4400Fiber: VirtualChassisProfile = {
  ...ex4400, versions: ["25.2R2-S1"], cableUrl: "https://apps.juniper.net/hct/product/EX4400-48F/100001",
};

const ex4400Multigigabit: VirtualChassisProfile = {
  ...ex4400, versions: ["25.2R2-S1"], cableUrl: "https://apps.juniper.net/hct/product/EX4400%20Multigigabit/100001",
};

const ex4400Hgoe: VirtualChassisProfile = {
  ...ex4400, versions: ["25.2R2-S1"], logicalPorts: ["0", "1"], lanesPerCage: undefined,
  mode: "HGoE", hgoe: true, panel: "mặt trước", logicalSpeed: "100G", linkSpeedMbps: 100000, sameNumberCabling: true,
  cableUrl: "https://apps.juniper.net/hct/product/EX4400-24X/100001",
  cable40g: "QFX-QSFP-DAC-1M",
};

const qfxVcpProfile = {
  physicalSpeed: "100G",
  logicalSpeed: "100G",
  media: "QSFP28",
  panel: "mặt trước",
  linkSpeedMbps: 100000,
  sameNumberCabling: true,
  mode: "cổng QSFP chuyển thành VCP",
  cableExample: "DAC QSFP28 100G theo HCT của model",
  cable40g: "DAC QSFP+ 40G theo HCT của model",
  explicitRstp: true,
  lagMembers: 64,
  nonstopBridging: true,
} satisfies Partial<VirtualChassisProfile>;

function pic0Profile(model: string, version: string, first: number, count: number, statusModel?: string): VirtualChassisProfile {
  const family = model.split("-")[0].toLowerCase();
  const qfx = model.startsWith("QFX");
  const configurableUplinks = Array.from({ length: count - first }, (_, index) => String(first + index));
  return {
    ...qfxVcpProfile, versions: [version], statusModel, pic0PortCount: count, configurableUplinks,
    logicalPorts: first === 0 ? configurableUplinks.slice(-2) : configurableUplinks.slice(0, 2),
    hardwareUrl: `https://www.juniper.net/documentation/us/en/hardware/${family}/topics/topic-map/${family}-${family === "qfx5110" ? "port-panel" : family === "ex4650" ? "hardware-overview" : "system-overview"}.html`,
    cableUrl: `https://apps.juniper.net/hct/product/${family === "qfx5110" ? "QFX5110" : model}/100001`,
    lagGroups: family === "qfx5110" ? 96 : 72,
    ...(qfx ? { requiresLicense: true, qfxLicense: true } : {}),
  };
}

function qfx5100Profile(model: string, first: number, count: number, statusModel: string): VirtualChassisProfile {
  return {
    ...pic0Profile(model, "21.4R3-S10", first, count, statusModel),
    physicalSpeed: "40G", logicalSpeed: "40G", media: "QSFP+", linkSpeedMbps: 40000, cable40g: undefined,
    hardwareUrl: "https://www.juniper.net/documentation/us/en/hardware/qfx5100/qfx5100.pdf",
    cableUrl: "https://apps.juniper.net/hct/product/QFX5100/100001",
    cableExample: "QFX-QSFP-DAC-1M", requiresLicense: undefined, qfxLicense: undefined,
    lagGroups: 96, lagMembers: 32,
  };
}

const pic0Profiles = new Map([
  ["EX4650-48Y", pic0Profile("EX4650-48Y", "24.4R2-S1", 48, 56, "EX4650-48Y-8C")],
  ["QFX5120-48Y", pic0Profile("QFX5120-48Y", "25.4R1-S1", 48, 56, "QFX5120-48Y-8C")],
  ["QFX5120-48T", pic0Profile("QFX5120-48T", "25.2R2-S1", 48, 54, "QFX5120-48T-6C")],
  ["QFX5120-32C", pic0Profile("QFX5120-32C", "25.4R1-S1", 0, 32)],
  ["QFX5110-48S", pic0Profile("QFX5110-48S", "25.2R2-S1", 48, 52, "QFX5110-48S-4C")],
  ["QFX5100-24Q", qfx5100Profile("QFX5100-24Q", 0, 24, "QFX5100-24Q-2P")],
  ["QFX5100-48S", qfx5100Profile("QFX5100-48S", 48, 54, "QFX5100-48S-6Q")],
  ["QFX5100-48T", qfx5100Profile("QFX5100-48T", 48, 54, "QFX5100-48T-6Q")],
  ["QFX5100-96S", qfx5100Profile("QFX5100-96S", 96, 104, "QFX5100-96S-8Q")],
]);

export function virtualChassisProfile(model: string) {
  if (/^EX2300-(24|48)[TP](?![\s\S])/.test(model)) return ex2300;
  if (model === "EX2300-C-12T" || model === "EX2300-C-12P") return ex2300Compact;
  if (/^EX3400-(24|48)[TP](?![\s\S])/.test(model)) return ex3400;
  if (model === "EX4000-8P") return ex4000EightPort;
  if (/^EX4000-(12|24|48)[TP](?![\s\S])/.test(model)) return ex4000;
  if (/^EX4100-F-(12|24|48)[TP](?![\s\S])/.test(model)) return ex4100F;
  if (/^EX4100-(24|48)[TP](?![\s\S])/.test(model)) return ex4100;
  if (/^EX4300-(24|48)[TP](?![\s\S])/.test(model)) return ex4300;
  if (model === "EX4400-24T" || model === "EX4400-48T") return ex4400;
  if (model === "EX4400-24P" || model === "EX4400-48P") return ex4400Poe;
  if (model === "EX4400-48F") return ex4400Fiber;
  if (model === "EX4400-24MP" || model === "EX4400-48MP") return ex4400Multigigabit;
  if (model === "EX4400-24X") return ex4400Hgoe;
  return pic0Profiles.get(model);
}

type VcpSelection = { vcpPortA?: string; vcpPortB?: string; vcpSpeed?: string };

export function virtualChassisWiring(profile: VirtualChassisProfile, selection: VcpSelection) {
  if (profile.cable40g && selection.vcpSpeed !== undefined && selection.vcpSpeed !== "100G") {
    if (selection.vcpSpeed !== "40G") return;
    profile = { ...profile, physicalSpeed: "40G", logicalSpeed: "40G",
      linkSpeedMbps: 40000, media: "QSFP+", cableExample: profile.cable40g };
  }
  const { configurableUplinks } = profile;
  if (!configurableUplinks) return profile;
  const logicalPorts = [selection.vcpPortA ?? profile.logicalPorts[0], selection.vcpPortB ?? profile.logicalPorts[1]];
  if (logicalPorts[0] === logicalPorts[1] || logicalPorts.some((port) => !configurableUplinks.includes(port))) return;
  if (profile.pic0PortCount) return { ...profile, logicalPorts };
  const spare = profile.sparePorts ?? configurableUplinks;
  return { ...profile, logicalPorts, sparePorts: spare.filter((port) => !logicalPorts.includes(port)) };
}

export function supportsVirtualChassis(device?: DeviceCatalogEntry): boolean {
  if (device?.vendor !== "juniper" || device.os !== "Junos OS" || device.build !== "") return false;
  return Boolean(virtualChassisProfile(device.model)?.versions.includes(device.version));
}

export function virtualChassisDevice(device: DeviceCatalogEntry, selection: VcpSelection = {}): DeviceCatalogEntry | undefined {
  if (!supportsVirtualChassis(device)) return;
  const profile = virtualChassisProfile(device.model)!;
  const count = profile.pic0PortCount ?? Number(device.model.match(/-(\d+)(?:[TPFX]|MP)$/)?.[1]);
  const reserved = profile.pic0PortCount ? new Set((virtualChassisWiring(profile, selection) ?? profile).logicalPorts) : undefined;
  const portsByIndex = new Map<number, Port>();
  for (const port of device.ports) {
    const match = /^(?:ge|xe|mge|et)-0\/0\/(0|[1-9]\d*)$/.exec(port.name);
    if (!match || !port.physical || !port.vlan || !port.lacp || port.cliNameVerified === false) continue;
    const index = Number(match[1]);
    if (index >= count || portsByIndex.has(index)) return;
    portsByIndex.set(index, port);
  }
  if (portsByIndex.size !== count) return;
  const downlinks = Array.from({ length: count }, (_, index) => {
    const port = portsByIndex.get(index)!;
    // The QFX5120-48Y SFP28 bank defaults to 10G on a new switch.
    return { index, port: device.model === "QFX5120-48Y" && index < 48
      ? { ...port, name: `xe-0/0/${index}`, media: "10 GbE SFP+" } : port };
  }).filter(({ index }) => !reserved?.has(String(index)));
  const ports = [0, 1].flatMap((member) => downlinks.map(({ port, index }): Port => ({
    ...port, name: port.name.replace("-0/0/", `-${member}/0/`), label: `${member}:${index}`, frontPanelNumber: undefined,
    role: `Cổng dữ liệu tích hợp · member ${member} · PIC 0`,
    verification: "Đối chiếu FPC theo serial và cổng PIC 0 trên Virtual Chassis đã ghép.",
  })));
  return { ...device, product: `Virtual Chassis · 2 × ${device.model}`, ports };
}

export function virtualChassisPortsResolver(inventory: DeviceCatalogEntry) {
  const names = portNameMap(inventory.ports);
  const memberPorts = [new Map<string, string>(), new Map<string, string>()];
  const portMembers = new Map<string, string>();
  for (const port of inventory.ports) {
    const [member, index] = port.label.split(":");
    if (member !== "0" && member !== "1") continue;
    memberPorts[Number(member)].set(index, port.name);
    portMembers.set(port.name, member);
  }
  return (input: string): ReturnType<typeof resolvePortSelection> => {
    if (input.length > 4096) return "Danh sách cổng vượt quá 4.096 ký tự.";
    const selected = new Set<string>();
    const ranges: string[][] = [];
    for (const part of input.split("+")) {
      const value = part.trim();
      const numbered = /^([01]):((?:0|[1-9]\d*)(?: *- *(?:0|[1-9]\d*))?)$/.exec(value);
      if (!numbered && /^\d/.test(value)) return "Chỉ rõ member 0 hoặc 1. Ví dụ 1:0-7 hoặc 0:0+1:0.";
      const resolved = numbered
        ? resolvePortSelection(numbered[2], memberPorts[Number(numbered[1])], inventory.os)
        : resolvePortSelection(value, names, inventory.os);
      if (typeof resolved === "string") return numbered ? `Member ${numbered[1]} · ${resolved}` : resolved;
      const range = resolved.names;
      if (range.some((port) => portMembers.get(port) !== portMembers.get(range[0]))) {
        return "Mỗi dải phải nằm trên một member. Dùng dấu + để ghép các dải của hai member.";
      }
      for (const port of range) {
        if (selected.has(port)) return `Cổng ${port} bị lặp trong cùng danh sách.`;
        selected.add(port);
      }
      ranges.push(range);
    }
    return { names: [...selected], ranges };
  };
}
