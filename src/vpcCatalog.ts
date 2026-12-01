import type { DeviceCatalogEntry } from "./model.ts";
import { parseCidr } from "./validator.ts";

const modernVersions = ["10.4(8)M", "10.6(4)M"];
const exVersions = ["10.3(9)M"];
const qsfpOnlyModel = "N9K-C9336C-FX2";
const vpcReleases = new Map<string, readonly string[]>([
  ["N9K-C93180YC-FX3", modernVersions], ["N9K-C93108TC-FX3", modernVersions],
  ["N9K-C93180YC-FX", modernVersions], ["N9K-C93240YC-FX2", modernVersions], [qsfpOnlyModel, modernVersions],
  ["N9K-C93180YC-EX", exVersions], ["N9K-C93108TC-EX", exVersions],
]);
export const vpcModels = [...vpcReleases.keys()];
const defaultPeerLinkId = "100";
const defaultPeerLinkPorts = ["Ethernet1/49", "Ethernet1/50"] as const;
const defaultKeepalivePort = "Ethernet1/48";
export const vpcMaxPeerMembers = 16;

export interface VpcLinkSelection {
  peerLinkId?: string;
  peerLinkA1?: string;
  peerLinkA2?: string;
  peerLinkB1?: string;
  peerLinkB2?: string;
  keepaliveMode?: "direct" | "management";
  keepalivePortA?: string;
  keepalivePortB?: string;
  oobAddressA?: string;
  oobAddressB?: string;
}

export function supportsVpc(device?: DeviceCatalogEntry): boolean {
  return device?.vendor === "cisco" && device.os === "NX-OS" && device.build === "" &&
    vpcVersionsForModel(device.model).includes(device.version);
}

export function vpcVersionsForModel(model: string): readonly string[] {
  return vpcReleases.get(model) ?? [];
}

export function vpcMaxDownstreamGroups(device: DeviceCatalogEntry): number | undefined {
  return device.model === "N9K-C93180YC-EX" || device.model === "N9K-C93108TC-EX" ? 48 : undefined;
}

export function vpcLinks(settings: VpcLinkSelection, device: DeviceCatalogEntry) {
  const management = settings.keepaliveMode === "management";
  const qsfpOnly = device.model === qsfpOnlyModel;
  const peerDefaults = qsfpOnly ? ["Ethernet1/35", "Ethernet1/36"] as const : defaultPeerLinkPorts;
  const keepaliveDefault = qsfpOnly ? "Ethernet1/34" : defaultKeepalivePort;
  return {
    id: settings.peerLinkId ?? defaultPeerLinkId,
    management,
    vrf: management ? "management" : "VPCKA",
    peers: [
      {
        linkPorts: [settings.peerLinkA1 ?? peerDefaults[0], settings.peerLinkA2 ?? peerDefaults[1]],
        keepalivePort: management ? "mgmt0" : settings.keepalivePortA ?? keepaliveDefault,
      },
      {
        linkPorts: [settings.peerLinkB1 ?? peerDefaults[0], settings.peerLinkB2 ?? peerDefaults[1]],
        keepalivePort: management ? "mgmt0" : settings.keepalivePortB ?? keepaliveDefault,
      },
    ] as const,
  };
}

function vpcEthernetPorts(device: DeviceCatalogEntry) {
  return device.ports.filter(({ physical, cliNameVerified }) => physical && cliNameVerified !== false);
}

export function vpcPeerLinkCandidates(device: DeviceCatalogEntry) {
  return vpcEthernetPorts(device).filter(({ role, media, lacp, vlan }) =>
    role === "Uplink" && media?.startsWith("QSFP28 · ") && media.endsWith("/100 GbE") && lacp && vlan);
}

export function vpcKeepaliveCandidates(device: DeviceCatalogEntry) {
  if (device.model === qsfpOnlyModel) return vpcPeerLinkCandidates(device);
  return vpcEthernetPorts(device).filter(({ role }) => role === "Downlink");
}

export function vpcDataPorts(device: DeviceCatalogEntry, selection: VpcLinkSelection, peer: 0 | 1) {
  const { linkPorts, keepalivePort } = vpcLinks(selection, device).peers[peer];
  return vpcEthernetPorts(device).filter(({ name }) => name !== keepalivePort && !linkPorts.includes(name));
}

export function vpcKeepalivePair(cidr: string) {
  const address = parseCidr(cidr);
  if (!address || !cidr.endsWith("/31") || address.address.startsWith("169.254.")) return;
  const parts = address.address.split(".");
  parts[3] = String(Number(parts[3]) ^ 1);
  return { ...address, peer: parts.join(".") };
}
