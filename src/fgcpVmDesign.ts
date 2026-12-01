import type { DeviceCatalogEntry } from "./model.ts";
import { parseCidr } from "./validator.ts";

export const fgcpVmHeartbeatPorts = ["port4", "port3", "port2"] as const;
export type FgcpVmHeartbeatPort = typeof fgcpVmHeartbeatPorts[number];
export const fgcpVmReleases = [
  { version: "7.2.13", build: "1762", hyperV: "Microsoft Hyper-V Server 2019" },
  { version: "7.4.12", build: "2902", hyperV: "Microsoft Hyper-V Server 2019" },
  { version: "7.6.6", build: "3652", hyperV: "Hyper-V của Windows Server 2022" },
  { version: "7.6.7", build: "3704", hyperV: "Hyper-V của Windows Server 2022" },
  { version: "7.6.8", build: "3744", hyperV: "Hyper-V của Windows Server 2022" },
  { version: "8.0.0", build: "0167", hyperV: "Hyper-V của Windows Server 2022" },
] as const;

type VmRelease = Pick<DeviceCatalogEntry, "version" | "build">;

function fgcpVmReleaseFor(device: VmRelease) {
  return fgcpVmReleases.find(({ version, build }) => device.version === version && device.build === build);
}

const platformProfiles: readonly {
  model: string;
  platform: NonNullable<DeviceCatalogEntry["hypervisor"]>;
  network: string;
  guidePlatform: string;
}[] = [
  { model: "FG-VM64", platform: "ESXi", network: "port group", guidePlatform: "vmware-esxi" },
  { model: "FG-VM64-KVM", platform: "KVM", network: "bridge", guidePlatform: "kvm" },
  { model: "FG-VM64-HV", platform: "Hyper-V", network: "mạng ảo Hyper-V", guidePlatform: "microsoft-hyper-v" },
];

function fgcpVmPlatformProfile(device?: DeviceCatalogEntry) {
  if (device?.os !== "FortiOS") return;
  return platformProfiles.find(({ model, platform }) => model === device.model && platform === device.hypervisor);
}

export function fgcpVmProfile(device?: DeviceCatalogEntry) {
  if (!device) return;
  const platform = fgcpVmPlatformProfile(device);
  const release = fgcpVmReleaseFor(device);
  if (!platform || !release) return;
  const guideVersion = release.version.replace(/\.\d+$/, ".0");
  return { ...platform,
    guide: `https://docs.fortinet.com/document/fortigate-private-cloud/${guideVersion}/${platform.guidePlatform}-administration-guide/397100/ha`,
    hostPreparation: platform.platform === "Hyper-V"
      ? `Trên ${release.hyperV}, dùng Get-VMNetworkAdapter và Get-VMNetworkAdapterVlan để đối chiếu MAC, vSwitch và VLAN của hai VM. Nếu dùng hai host, nối vNIC heartbeat qua external vSwitch ở mỗi host vào cùng VLAN Layer 2 riêng.`
      : undefined,
  };
}

export function isFgcpVmConsoleTarget(device: Pick<DeviceCatalogEntry, "model" | "version" | "build">) {
  return Boolean(fgcpVmReleaseFor(device)) &&
    platformProfiles.some(({ model }) => model === device.model);
}

export function fgcpVmPlatform(device?: DeviceCatalogEntry) {
  return fgcpVmPlatformProfile(device)?.platform;
}

export function fgcpVmSelectedPort(value: string = fgcpVmHeartbeatPorts[0]): FgcpVmHeartbeatPort | undefined {
  return fgcpVmHeartbeatPorts.find((name) => name === value);
}

export function fgcpVmHeartbeatPair(addressA: string, addressB = "") {
  const a = parseCidr(addressA);
  if (!a || a.first === a.last) return;
  const prefix = Number(addressA.split("/")[1]);
  const octets = a.address.split(".");
  if (!addressB && (prefix === 30 || prefix === 31)) {
    octets[3] = String(Number(octets[3]) ^ (prefix === 30 ? 3 : 1));
    addressB = octets.join(".");
  }
  const b = parseCidr(`${addressB}/${prefix}`);
  if (!b || b.first !== a.first || b.address === a.address) return;
  return { a, b, prefix };
}

export function fgcpVmDataDevice(device: DeviceCatalogEntry, heartbeat?: FgcpVmHeartbeatPort): DeviceCatalogEntry {
  const ports = [...device.ports, {
    name: "port4", label: "NIC 4", role: "vNIC bổ sung", media: "vNIC", physical: true, vlan: true, lacp: false,
    verification: "Kiểm tra cổng đã gắn và đối chiếu MAC trên cả hai VM",
  }];
  return { ...device, ports: ports.map((port) => port.name === heartbeat
    ? { ...port, physical: false, vlan: false, role: "Heartbeat HA", verification: "Dành riêng cho heartbeat của hai VM" }
    : port) };
}
