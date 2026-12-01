import type { StackwiseVirtualInput } from "./deployment.ts";
import type { DeviceCatalogEntry, Port } from "./model.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";

export const stackwiseVirtualVersion = "17.18.5";
export const svlReservedVlan = "4094";
export const svlMaxUserPortChannel = 126;
export const svlPriorities = ["15", "14"] as const;
export const svlLinkSteps = [
  { label: "SVL 1", a: "svlA1", b: "svlB1" },
  { label: "SVL 2", a: "svlA2", b: "svlB2" },
  { label: "Fast Hello DAD", a: "dadA", b: "dadB" },
] as const;

export const svlCiscoGuide = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9500/software/release/17-18/configuration_guide/ha/b_1718_ha_9500_cg/configuring_cisco_stackwise_virtual.html";
export const svlCiscoRestrictions = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9000/nb-06-cat-9k-stack-wp-cte-en.html";
export const svlCiscoVerify = "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9500-series-switches/216537-troubleshoot-svl-on-catalyst-9000-switch.html";
export const svlxMigrationGuide = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9500-series-switches/catalyst-migration-4500x-6880x-to-9500-switches.html";
export const svlxCiscoVerify = "https://www.ciscolive.com/c/dam/r/ciscolive/global-event/docs/2025/pdf/TACENT-2023.pdf";

interface StackwiseVirtualProfile {
  svlA1: string;
  svlA2: string;
  dadA: string;
  nextGeneration?: {
    dadPrefix: "Hu" | "Fif";
    presetSvl: string;
    presetDad: string;
    opticsUrl: string;
  };
}

const profiles: Readonly<Record<string, StackwiseVirtualProfile>> = {
  "C9500-24Y4C": { svlA1: "Hu1/0/25", svlA2: "Hu1/0/26", dadA: "Twe1/0/24" },
  "C9500-48Y4C": { svlA1: "Hu1/0/49", svlA2: "Hu1/0/50", dadA: "Twe1/0/48" },
  "C9500X-28C8D": {
    svlA1: "Hu1/0/34", svlA2: "Hu1/0/35", dadA: "Hu1/0/36",
    nextGeneration: {
      dadPrefix: "Hu", presetSvl: "100G QSFP28", presetDad: "100G QSFP28",
      opticsUrl: "https://tmgmatrix.cisco.com/?npid=5152",
    },
  },
  "C9500X-60L4D": {
    svlA1: "Fou1/0/31", svlA2: "Fou1/0/34", dadA: "Fif1/0/64",
    nextGeneration: {
      dadPrefix: "Fif", presetSvl: "400G QSFP-DD", presetDad: "25G SFP28",
      opticsUrl: "https://tmgmatrix.cisco.com/?npid=5721",
    },
  },
};

export const stackwiseVirtualModels = Object.keys(profiles);

export function stackwiseVirtualProfile(device?: DeviceCatalogEntry): StackwiseVirtualProfile | undefined {
  if (device?.vendor !== "cisco" || device.os !== "IOS XE" || device.version !== stackwiseVirtualVersion ||
      device.build !== "" || !Object.hasOwn(profiles, device.model)) return;
  return profiles[device.model];
}

export function svlStandalonePorts(device: DeviceCatalogEntry, role?: "dad"): Port[] {
  const profile = stackwiseVirtualProfile(device);
  if (!profile) return [];
  const dadPrefix = role === "dad" ? profile.nextGeneration?.dadPrefix : undefined;
  return device.ports.filter(({ name, physical, cliNameVerified }) => physical && cliNameVerified !== false &&
    /^(?:Hu|Twe|Fif|Fou)1\/0\/[1-9]\d*$/.test(name) && (!dadPrefix || name.startsWith(dadPrefix)));
}

export function svlWiring(device: DeviceCatalogEntry, settings: StackwiseVirtualInput) {
  const defaults = stackwiseVirtualProfile(device);
  return svlLinkSteps.map(({ label, a, b }) => {
    const portA = settings[a] ?? defaults?.[a] ?? "";
    return { label, fieldA: a, fieldB: b, a: portA, b: settings[b] ?? portA };
  });
}

export function svlMemberPort(port: string, member: 1 | 2): string {
  return port.replace(/^([A-Za-z]+)1\//, `$1${member}/`);
}

export function stackwiseVirtualDevice(device: DeviceCatalogEntry, settings: StackwiseVirtualInput): DeviceCatalogEntry | undefined {
  const physical = svlStandalonePorts(device);
  if (!physical.length) return;
  const links = svlWiring(device, settings);
  const ports = ([1, 2] as const).flatMap((member) => physical.map((port): Port => {
    const name = svlMemberPort(port.name, member);
    const number = port.name.slice(port.name.lastIndexOf("/") + 1);
    const reserved = links.find((link) => port.name === (member === 1 ? link.a : link.b));
    return {
      ...port, name, label: `${member}:${number}`, frontPanelNumber: number, role: `Member ${member} · ${reserved?.label ?? port.role}`,
      physical: !reserved, vlan: port.vlan && !reserved, lacp: port.lacp && !reserved,
      verification: "Cổng native theo SKU · đối chiếu media và số member sau khi ghép.",
      ...(reserved ? { note: `${name} dành riêng cho ${reserved.label}.` } : {}),
    };
  }));
  return { ...device, product: `StackWise Virtual · 2 × ${device.model}`, ports };
}

export function stackwiseVirtualPortsResolver(device: DeviceCatalogEntry) {
  const portTables = [device.ports, ...[1, 2].map((member) => device.ports.filter(({ name }) =>
    /^[A-Za-z]+([12])\//.exec(name)?.[1] === String(member)))].map((ports) => ({
    eligible: portNameMap(ports),
    faceplate: portNameMap(ports.map((port) => ({ ...port, physical: true, vlan: true }))),
  }));
  const reserved = new Map(device.ports.filter(({ physical, note }) => !physical && note).map(({ name, note }) => [name, note!]));
  return (value: string): ReturnType<typeof resolvePortSelection> => {
    if (value.length > 4096) return "Danh sách cổng vượt quá 4.096 ký tự.";
    const chosen = new Set<string>();
    const ranges: string[][] = [];
    for (const part of value.split("+")) {
      const selection = part.trim();
      const shorthand = /^([12]):([1-9]\d*(?: *- *[1-9]\d*)?)$/.exec(selection);
      if (!shorthand && /^\d/.test(selection)) {
        return "Chỉ rõ member 1 hoặc 2. Ví dụ 2:1-12 hoặc 1:11+2:11.";
      }
      const { eligible, faceplate } = portTables[shorthand ? Number(shorthand[1]) : 0];
      const range = shorthand?.[2] ?? selection;
      const resolved = resolvePortSelection(range, eligible, device.os);
      if (typeof resolved === "string") {
        // Resolve against the full faceplate to explain an otherwise valid range hitting SVL/DAD.
        const full = resolvePortSelection(range, faceplate, device.os);
        if (typeof full !== "string") {
          const used = full.names.find((name) => reserved.has(name));
          if (used) return reserved.get(used)!;
        }
        return resolved;
      }
      if (new Set(resolved.names.map((name) => /^[A-Za-z]+([12])\//.exec(name)?.[1])).size > 1) {
        return "Mỗi dải phải nằm trên một member. Dùng dấu + để ghép các dải của hai member.";
      }
      for (const name of resolved.names) {
        if (chosen.has(name)) return `Cổng ${name} bị lặp trong cùng danh sách.`;
        chosen.add(name);
      }
      ranges.push(...resolved.ranges);
    }
    return { names: [...chosen], ranges };
  };
}
