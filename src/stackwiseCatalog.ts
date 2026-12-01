import type { DeviceCatalogEntry, Port } from "./model.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";

const profiles = [
  { model: /^C9200L-(?:24|48)[TP]-4[GX]$/, family: "9200", ringGbps: 80, kit: "C9200L-STACK-KIT", cable: "STACK-T4" },
  { model: /^C9200-(?:24|48)[TP]$/, family: "9200", ringGbps: 160, kit: "C9200-STACK-KIT", cable: "STACK-T4" },
  { model: /^C9300L-(?:24[TP]|48(?:T|P|PF))-4[GX]$/, family: "9300", ringGbps: 320, kit: "",
    cable: "STACK-T3 hoặc STACK-T3A theo adapter" },
  { model: /^C9300-(?:24[TP]|48[TPU])$/, family: "9300", ringGbps: 480, kit: "", cable: "STACK-T1" },
  { model: /^C9300X-(?:12Y|24Y|24HX|48HX|48TX)$/, family: "9300", ringGbps: 1000, kit: "", cable: "STACK-T1" },
] as const;

const baseVersions = ["17.15.6", "17.18.4", "17.18.5"];
const highSpeedVersions = ["17.15.6", "17.18.4"];

export function stackwiseModelProfile(model: string) {
  const profile = profiles.find((entry) => entry.model.test(model));
  if (!profile) return;
  const highSpeed = profile.ringGbps === 1000;
  return {
    ...profile, name: highSpeed ? "StackWise-1T" : "StackWise-" + profile.ringGbps,
    downlinkCount: Number(model.split("-")[1].slice(0, 2)),
    downlinkType: highSpeed ? (model.endsWith("Y") ? "Twe" : "Te") : "Gi",
    fixedUplink: /-4([GX])$/.exec(model)?.[1],
    versions: highSpeed ? highSpeedVersions : baseVersions,
  };
}

export function stackwiseProfile(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "cisco" || device.os !== "IOS XE" || device.build !== "") return;
  const profile = stackwiseModelProfile(device.model);
  if (profile?.versions.includes(device.version)) return profile;
}

export function supportsStackwise(device?: DeviceCatalogEntry): boolean {
  return Boolean(stackwiseProfile(device));
}

export function stackwiseDevice(device: DeviceCatalogEntry): DeviceCatalogEntry | undefined {
  const profile = stackwiseProfile(device);
  if (!profile) return;
  const verified = device.ports.filter((port) => port.physical && port.vlan && port.cliNameVerified !== false);
  const uplinkPrefix = profile.fixedUplink === "G" ? "Gi1/1/" : "Te1/1/";
  const downlinkPrefix = profile.downlinkType + "1/0/";
  const names = Array.from({ length: profile.downlinkCount }, (_, index) => downlinkPrefix + (index + 1));
  if (profile.fixedUplink) names.push(...Array.from({ length: 4 }, (_, index) => `${uplinkPrefix}${index + 1}`));
  const byName = new Map(verified.map((port) => [port.name, port]));
  if (!names.every((name) => byName.has(name))) return;
  const ports = [1, 2].flatMap((member) => names.map((name): Port => {
    const port = byName.get(name)!;
    const cliName = name.replace("1/", `${member}/`);
    return {
      ...port, label: name.startsWith(downlinkPrefix) ? member + ":" + name.slice(downlinkPrefix.length) : cliName,
      name: cliName, frontPanelNumber: undefined, role: `Member ${member} · ${port.role}`,
      verification: "Cổng theo SKU · đối chiếu số member trên stack đã ghép.",
    };
  }));
  return { ...device, product: `StackWise · 2 × ${device.model}`, ports };
}

export function stackPortsResolver(stackDevice: DeviceCatalogEntry) {
  const names = portNameMap(stackDevice.ports);
  const downlinkType = stackwiseModelProfile(stackDevice.model)?.downlinkType ?? "Gi";
  return (value: string): ReturnType<typeof resolvePortSelection> => {
    if (value.length > 4096) return "Danh sách cổng vượt quá 4.096 ký tự.";
    const namesUsed = new Set<string>();
    const ranges: string[][] = [];
    for (const part of value.split("+")) {
      const selection = part.trim();
      const shorthand = /^([12]):([1-9]\d*(?: *- *[1-9]\d*)?)(?![\s\S])/.exec(selection);
      if (/^\d/.test(selection) && !shorthand) {
        return "Chỉ rõ member 1 hoặc 2. Ví dụ 2:1-12, " + downlinkType + "2/0/1-12 hoặc 1:11+2:11.";
      }
      const portRange = shorthand ? downlinkType + shorthand[1] + "/0/" + shorthand[2] : selection;
      const resolved = resolvePortSelection(portRange, names, stackDevice.os);
      if (typeof resolved === "string") return resolved;
      if (new Set(resolved.names.map((name) => /^[A-Za-z]+(\d+)\//.exec(name)?.[1])).size > 1) {
        return "Mỗi dải phải nằm trên một member. Dùng dấu + để ghép các dải của hai member.";
      }
      for (const name of resolved.names) {
        if (namesUsed.has(name)) return `Cổng ${name} bị lặp trong cùng danh sách.`;
        namesUsed.add(name);
      }
      ranges.push(...resolved.ranges);
    }
    return { names: [...namesUsed], ranges };
  };
}
