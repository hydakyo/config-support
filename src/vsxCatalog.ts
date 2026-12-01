import { cx6300fModels, cx6300mModels } from "./aruba6300Catalog.ts";
import type { DeviceCatalogEntry } from "./model.ts";

export const vsxVersion = "10.16.1060";
export const vsxMaxLagId = 256;
export const vsxMaxPeerLagMembers = 4;
const cx6300Models = [...cx6300fModels, ...cx6300mModels];
const profiles = [
  { models: ["JL624A", "JL625A"], family: "8325", firstIsl: 49, keepalive: 41, islMtu: 9198, gatewaySvis: 512 },
  { models: ["JL626A", "JL627A"], family: "8325", firstIsl: 31, keepalive: 30, islMtu: 9198, gatewaySvis: 512 },
  { models: ["R9W94A"], family: "8100", firstIsl: 25, keepalive: 24, islMtu: 9500, gatewaySvis: 256 },
  { models: ["R9W95A"], family: "8100", firstIsl: 29, keepalive: 28, islMtu: 9500, gatewaySvis: 256 },
  { models: ["R9W96A", "R9W97A"], family: "8100", firstIsl: 49, keepalive: 48, islMtu: 9500, gatewaySvis: 256 },
  { models: ["JL700C", "JL701C"], family: "8360", firstIsl: 33, keepalive: 32, islMtu: 9500, gatewaySvis: 384 },
  { models: ["JL702C", "JL703C"], family: "8360", firstIsl: 17, keepalive: 16, islMtu: 9500, gatewaySvis: 384 },
] as const;

export interface VsxLinkSelection {
  islLag?: string;
  islA1?: string;
  islA2?: string;
  islB1?: string;
  islB2?: string;
  keepaliveMode?: "direct" | "management";
  keepalivePortA?: string;
  keepalivePortB?: string;
  oobAddressA?: string;
  oobAddressB?: string;
}

export function vsxProfile(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "aruba" || device.os !== "AOS-CX" || device.version !== vsxVersion || device.build !== "") return;
  const cx6300 = cx6300Models.find(({ model }) => model === device.model);
  if (cx6300) return {
    family: "6300" as const,
    firstIsl: cx6300.downlinks + 1,
    keepalive: cx6300.downlinks,
    islSpeed: 25,
    islMtu: 9281,
    maxDownstreamLags: undefined,
    maxVlanId: 4094,
    maxVlans: 4094,
    gatewaySvis: 1024,
  };
  const profile = profiles.find(({ models }) => (models as readonly string[]).includes(device.model));
  if (!profile) return;
  return {
    ...profile,
    islSpeed: 100,
    maxDownstreamLags: profile.family === "8100" ? 49 : 53, // Reserve one LAG for ISL.
    maxVlanId: profile.family === "8360" ? 4094 : 4040,
    maxVlans: profile.family === "8100" ? 1024 : 4094,
  };
}

export function supportsVsx(device?: DeviceCatalogEntry): boolean {
  return Boolean(vsxProfile(device));
}

export function vsxLinks(device: DeviceCatalogEntry, settings: VsxLinkSelection) {
  const profile = vsxProfile(device);
  const first = profile ? `1/1/${profile.firstIsl}` : "";
  const second = profile ? `1/1/${profile.firstIsl + 1}` : "";
  const keepalive = profile ? `1/1/${profile.keepalive}` : "";
  const management = settings.keepaliveMode === "management";
  return {
    id: settings.islLag ?? String(vsxMaxLagId),
    management,
    vrf: management ? "mgmt" : "VSXKA",
    peers: [
      { isl: [settings.islA1 ?? first, settings.islA2 ?? second], keepalivePort: management ? "mgmt" : settings.keepalivePortA ?? keepalive },
      { isl: [settings.islB1 ?? first, settings.islB2 ?? second], keepalivePort: management ? "mgmt" : settings.keepalivePortB ?? keepalive },
    ] as const,
  };
}

export function vsxKeepaliveCandidates(device: DeviceCatalogEntry) {
  return device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false);
}

export function vsxIslCandidates(device: DeviceCatalogEntry) {
  const profile = vsxProfile(device);
  if (!profile) return [];
  const islMedia = profile.family === "6300" ? "1/10/25/50 GbE SFP56" : "40/100 GbE QSFP+/QSFP28";
  return vsxKeepaliveCandidates(device).filter(({ media, lacp }) => media === islMedia && lacp);
}

export function vsxDataPorts(device: DeviceCatalogEntry, settings: VsxLinkSelection, peer: 0 | 1) {
  const { isl, keepalivePort } = vsxLinks(device, settings).peers[peer];
  return vsxKeepaliveCandidates(device).filter(({ name }) => name !== keepalivePort && !isl.includes(name));
}

export function isLocallyAdministeredUnicastMac(value: string): boolean {
  return /^[a-f\d][26ae](?::[a-f\d]{2}){5}(?![\s\S])/i.test(value);
}
