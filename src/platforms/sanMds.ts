import type { DeviceCatalogEntry, Source } from "../model.ts";
import type { SanCommandSet, SanFabricDesign } from "./san.ts";

export const sanMdsOs = "MDS NX-OS";
export type SanMdsZoningMode = "basic" | "enhanced";
export const mds9132t = { model: "DS-C9132T-K9", basePorts: 16, fullPorts: 32, module: "M9XT-FC1632" } as const;

export function isMds9132t(device: DeviceCatalogEntry) {
  return device.os === sanMdsOs && device.model === mds9132t.model;
}

export function isMds9132tExpansionPort(port: string) {
  const number = Number(port.slice("fc1/".length));
  return port.startsWith("fc1/") && number > mds9132t.basePorts && number <= mds9132t.fullPorts;
}

const docs = "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x";
const interfaces = `${docs}/configuration/interfaces/cisco-mds-9000-nx-os-interfaces-configuration-guide-9x`;
const fabric = `${docs}/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x`;
const hardware = "https://www.cisco.com/c/en/us/td/docs/switches/datacenter/mds9000/hw";
const portLicensing = `${docs}/configuration/licensing/cisco-mds-9000-nx-os-licensing-guide-9x/m_licensing_cisco_mds_9000_family_nx-os_software_features.html`;
const multiserviceModels = [
  { model: "DS-C9220I-K9", name: "MDS 9220i", count: 12, licensed: 4, speed: "4/8/16/32",
    source: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/hw/hig/9220i/cisco-mds-9220i-hardware-installation-guide/overview.html" },
  { model: "DS-C9250I-K9", name: "MDS 9250i", count: 40, licensed: 20, speed: "2/4/8/16",
    source: `${hardware}/9250i/installation/guide/mds_9250i_hig/overview.html` },
] as const;

export function isMdsMultiservice(device: DeviceCatalogEntry) {
  return device.os === sanMdsOs && multiserviceModels.some(({ model }) => device.model === model);
}

const models = [
  { model: "DS-C9124V-K9", name: "MDS 9124V", count: 24, licensed: 8, speed: "8/16/32/64",
    source: `${hardware}/9124v-k9/installation/cisco-mds-9124v-k9-switch-hardware-installation-guide/overview.html` },
  { model: mds9132t.model, name: "MDS 9132T", count: mds9132t.fullPorts, licensed: 8, speed: "4/8/16/32",
    source: `${hardware}/9132t/cisco_mds9132T_hardware_install_guide/overview.html` },
  { model: "DS-C9148S-K9", name: "MDS 9148S", count: 48, licensed: 12, speed: "2/4/8/16",
    source: `${hardware}/9148S/install/guide/9148S_hig/overview.html` },
  { model: "DS-C9148T-K9", name: "MDS 9148T", count: 48, licensed: 24, speed: "4/8/16/32",
    source: `${hardware}/9148T/cisco_mds9148T_hardware_install_guide/overview.html` },
  { model: "DS-C9148V-K9", name: "MDS 9148V", count: 48, licensed: 24, speed: "8/16/32/64",
    source: `${hardware}/9148v-k9/installation/cisco-mds-9148v-k9-switch-hardware-installation-guide/overview.html` },
  ...multiserviceModels,
  { model: "DS-C9396S-K9", name: "MDS 9396S", count: 96, licensed: 48, speed: "2/4/8/10/16",
    source: `${hardware}/9396S/installation/guide/b_mds9396_hardware_install_guide/overview.html` },
  { model: "DS-C9396T-K9", name: "MDS 9396T", count: 96, licensed: 48, speed: "4/8/16/32",
    source: `${hardware}/9396T/cisco_mds9396T_hardware_install_guide/overview.html` },
  { model: "DS-C9396V-K9", name: "MDS 9396V", count: 96, licensed: 48, speed: "8/16/32/64",
    source: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/hw/9396v/cisco_mds9396v_hardware_install_guide/product-overview.html" },
];
const mdsReleases = [
  { version: "9.4(5)", guide: "945" },
  { version: "9.4(5a)", guide: "945a" },
];
const sources: Source[] = [
  { label: "Cisco · Phiên bản NX-OS hỗ trợ theo model",
    url: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/interop/cisco-mds-9000-interop-matrix/switch-interop11.html" },
  { label: "Cisco · Cổng FC và quản trị IPv4", url: `${interfaces}/configuring_interfaces.html` },
  { label: "Cisco · Đánh số cổng FC", url: `${interfaces}/configuring_portchannels.html` },
  { label: "Cisco · Kiểm tra port license", url: `${docs}/configuration/licensing/cisco-mds-9000-nx-os-licensing-guide-9x/smart-licensing-using-policy.html` },
  { label: "Cisco · Hostname", url: `${docs}/command/cisco-mds-9000-nx-os-command-reference-guide-9x/s_commands.html` },
  { label: "Cisco · NTP", url: `${docs}/configuration/fundamentals/cisco-mds-9000-nx-os-fundamentals-configuration-guide-9x/configuring_ntp.html` },
  { label: "Cisco · VSAN", url: `${fabric}/configuring_and_managing_vsans.html` },
  { label: "Cisco · Alias, zoning và kích hoạt zoneset", url: `${fabric}/configuring_and_managing_zones.html` },
];

export const sanMdsDevices: DeviceCatalogEntry[] = models.flatMap(({ model, name, count, licensed, speed, source }) => {
  const ports = Array.from({ length: count }, (_, index) => {
    const expansion = model === mds9132t.model && index >= mds9132t.basePorts;
    return {
      name: `fc1/${index + 1}`, label: `FC ${index + 1}`, frontPanelNumber: String(index + 1),
      role: expansion ? `Fibre Channel · ${mds9132t.module}` : "Fibre Channel",
      media: `${model === mds9132t.model || model === "DS-C9396S-K9" ? "SFP+" : "SFP/SFP+"} · ${speed}G FC${expansion ? " · Module mở rộng" : ""}`,
      physical: true, vlan: false, lacp: false,
      verification: "Đối chiếu cổng và trạng thái acquired qua show port-license trước khi bật.",
      note: expansion ? `Chỉ có khi lắp module ${mds9132t.module}. Giấy phép của module tách riêng với chassis.`
        : `Chassis có ${model === mds9132t.model ? mds9132t.basePorts : count} cổng FC cố định, giấy phép gốc cho ${licensed} cổng. Kiểm tra phân bổ thực tế.`,
    };
  });
  return mdsReleases.map(({ version, guide }) => ({
    vendor: "cisco", model, version, build: "", os: sanMdsOs, product: `${name} · Fibre Channel`,
    ports,
    reservedNames: ["mgmt0"],
    sources: [
      { label: `Cisco · Phần cứng ${name}`, url: source },
      ...(model === mds9132t.model ? [{ label: "Cisco · Cổng chassis, module và phân bổ license 9132T", url: portLicensing }] : []),
      ...(multiserviceModels.some((entry) => entry.model === model) ?
        [{ label: "Cisco · Phân bổ license cổng FC và IPS", url: portLicensing }] : []),
      { label: `Cisco · Release Notes NX-OS ${version}`, url: `${docs}/release-notes/cisco-mds-9000-nx-os-release-notes-${guide}.html` },
      ...sources,
    ],
  }));
});

function cli(lines: string[]) {
  return `${lines.join("\n")}\n`;
}

export function renderSanMds(design: SanFabricDesign): SanCommandSet {
  const { hostname, address, gateway, ntp, ports, vsan, endpoints, zones, zoneset } = design;
  const baseline = cli([
    "configure terminal", `switchname ${hostname}`,
    ...(address ? ["interface mgmt0", ` ip address ${address.address} ${address.mask}`, " no shutdown", "exit"] : []),
    ...(gateway ? [`ip default-gateway ${gateway}`] : []),
    ...(ntp ? [`ntp server ${ntp}`] : []),
    "end",
  ]);
  const save = cli(["copy running-config startup-config"]);
  if (!vsan || !ports.length) return { baseline, save };

  const prepare = cli([
    "configure terminal",
    ...ports.flatMap((port) => [`interface ${port}`, " shutdown", " switchport mode F", " switchport trunk mode off", "exit"]),
    "vsan database", ` vsan ${vsan}`,
    ...ports.map((port) => ` vsan ${vsan} interface ${port}`),
    "exit", "end",
  ]);
  if (!zones.length || !zoneset) return { baseline, ports: prepare, save };

  const enhanced = design.mdsZoningMode === "enhanced";
  const zoning = cli([
    "configure terminal", `no zone default-zone permit vsan ${vsan}`,
    ...endpoints.flatMap(({ name, wwpn }) => [`fcalias name ${name} vsan ${vsan}`, ` member pwwn ${wwpn}`, "exit"]),
    ...zones.flatMap(({ name, initiator, targets }) => [
      `zone name ${name} vsan ${vsan}`, ` member fcalias ${initiator}`,
      ...targets.map((target) => ` member fcalias ${target}`),
      "exit",
    ]),
    `zoneset name ${zoneset} vsan ${vsan}`, ...zones.map(({ name }) => ` member ${name}`), "exit",
    "end",
  ]);
  const activate = cli(["configure terminal", `zoneset activate name ${zoneset} vsan ${vsan}`]);
  const enable = cli([
    "configure terminal",
    ...ports.flatMap((port) => [`interface ${port}`, " no shutdown", "exit"]),
    "end",
  ]);
  return { baseline, ports: prepare, zoning, activate, enable, save,
    // Each interactive command is the last line of its paste block.
    ...(enhanced ? { mode: cli(["configure terminal", `zone mode enhanced vsan ${vsan}`]),
      commit: cli(["configure terminal", `zone commit vsan ${vsan}`]) } : {}),
  };
}
