import type { DeviceCatalogEntry, Port } from "./model.ts";
import { stackPortsResolver } from "./stackwiseCatalog.ts";

export const catalyst1300StackVersion = "4.1.9.94";
export const catalyst1300xStackVersion = "4.10.3.26";

const c1300 = { family: "Catalyst 1300", speed: "10G", media: "SFP+", version: catalyst1300StackVersion } as const;
const c1300x = { family: "Catalyst 1300X", speed: "25G", media: "SFP28", version: catalyst1300xStackVersion } as const;

export function catalyst1300StackProfile(model: string, version: string) {
  if (version === c1300.version && /^C1300-(?:16P|(?:24|48)(?:T|P|FP))-4X$/.test(model)) return c1300;
  if (version === c1300x.version && /^C1300X-(?:24|48)[TP]-4X$/.test(model)) return c1300x;
}

export function supportsCatalyst1300Stack(device?: DeviceCatalogEntry): boolean {
  return device?.vendor === "cisco" && device.os === "Catalyst 1200/1300" &&
    device.build === "" && Boolean(catalyst1300StackProfile(device.model, device.version));
}

export function catalyst1300StackDevice(device: DeviceCatalogEntry): DeviceCatalogEntry | undefined {
  if (!supportsCatalyst1300Stack(device)) return;
  const profile = catalyst1300StackProfile(device.model, device.version)!;
  const ports = [1, 2].flatMap((member) => device.ports.map((port): Port => {
    const name = port.name.replace("1/0/", `${member}/0/`);
    const stackLink = /^te1\/0\/[34]$/.test(port.name);
    return {
      ...port, name, frontPanelNumber: undefined,
      label: port.name.startsWith("gi") ? `${member}:${port.name.slice(6)}` : name,
      role: `Unit ${member} · ${stackLink ? "Stack link" : port.role}`,
      ...(stackLink ? { physical: false, vlan: false, lacp: false, media: `${profile.media} ${profile.speed}`, note: `Dành cho ghép stack ${profile.speed}.` } : {}),
      verification: "Cisco CLI · unit 1 hoặc 2, slot 0.",
    };
  }));
  return { ...device, product: `${profile.family} Stack · 2 × ${device.model}`, ports };
}

export const catalyst1300PortsResolver = stackPortsResolver;
