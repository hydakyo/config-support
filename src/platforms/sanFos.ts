import type { DeviceCatalogEntry, Port, Source } from "../model.ts";
import type { SanCommandSet, SanFabricDesign } from "./san.ts";

export const sanFosOs = "Fabric OS";

const techdocs = "https://techdocs.broadcom.com/content/dam/broadcom/techdocs/us/en/pdf/fc-networking";
const release: Source = {
  label: "Broadcom · Fabric OS 9.2.2c/c1 và model được hỗ trợ",
  url: "https://docs.broadcom.com/doc/FOS-922c-RN",
};
const commands: Source = {
  label: "Broadcom · Fabric OS 9.2.x Command Reference",
  url: `${techdocs}/software-fabric-os/fos-92x-command.pdf`,
};
const transceivers: Source = {
  label: "Broadcom · Ma trận transceiver Fibre Channel",
  url: "https://docs.broadcom.com/doc/GA-MX-460",
};
interface FabricModel {
  model: string;
  switchTypes: readonly string[];
  dell: string;
  dellV2?: { model: string; switchTypes: readonly string[] };
  hpe: { model: string; hardware: string };
  ibm: { model: string; hardware: string };
  sfpPorts: number;
  speed: number;
  hardware: string;
  qsfpCages?: number;
  sfpDdCages?: number;
}

const models: readonly FabricModel[] = [
  { model: "G610", switchTypes: ["170"], dell: "DS-6610B", sfpPorts: 24, speed: 32,
    hpe: { model: "SN3600B", hardware: "https://www.hpe.com/psnow/doc/a00000578enw.html" },
    ibm: { model: "SAN24B-6", hardware: "https://www.ibm.com/docs/en/HW29A/SAN24B6_B40A.doc/san24b6_8969_installation_service_and_user_guide.pdf" },
    hardware: `${techdocs}/hardware-switches/g610-hig.pdf` },
  { model: "G620", switchTypes: ["162.0", "162.5"], dell: "DS-6620B", sfpPorts: 48, speed: 32, qsfpCages: 4,
    dellV2: { model: "DS-6620B-V2", switchTypes: ["183.0", "183.5"] },
    hpe: { model: "SN6600B", hardware: "https://support.hpe.com/hpesc/public/api/document/c05351001?v=1758164489000" },
    ibm: { model: "SAN64B-6", hardware: "https://www.ibm.com/docs/HW29A/san64b6.doc/san64b6_sc27896502.pdf" },
    hardware: `${techdocs}/hardware-switches/g620-hig.pdf` },
  { model: "G630", switchTypes: ["173"], dell: "DS-6630B", sfpPorts: 96, speed: 32, qsfpCages: 8,
    dellV2: { model: "DS-6630B-V2", switchTypes: ["184"] },
    hpe: { model: "SN6650B", hardware: "https://www.hpe.com/us/en/collaterals/collateral.a00043974enw.html" },
    ibm: { model: "SAN128B-6", hardware: "https://www.ibm.com/docs/HW29A/san128b6.doc/san128b6_sc27925101.pdf" },
    hardware: `${techdocs}/hardware-switches/g630-hig.pdf` },
  { model: "G710", switchTypes: ["191"], dell: "DS-7710B", sfpPorts: 24, speed: 64,
    hpe: { model: "SN3700B", hardware: "https://support.hpe.com/hpesc/public/api/document/sd00005662en_us?page=GUID-1AA5A365-14CD-4C3F-85FE-D41F9C476B82.html" },
    ibm: { model: "SAN24B-7", hardware: "https://www.ibm.com/products/san24b-7" },
    hardware: `${techdocs}/hardware-switches/g710-hig.pdf` },
  { model: "G720", switchTypes: ["181"], dell: "DS-7720B", sfpPorts: 48, speed: 64, sfpDdCages: 8,
    hpe: { model: "SN6700B", hardware: "https://www.hpe.com/us/en/collaterals/collateral.a50002550enw.html" },
    ibm: { model: "SAN64B-7", hardware: "https://www.ibm.com/downloads/documents/us-en/107a02e95b48f678" },
    hardware: `${techdocs}/hardware-switches/g720-hig.pdf` },
  { model: "G730", switchTypes: ["189"], dell: "DS-7730B", sfpPorts: 96, speed: 64, sfpDdCages: 16,
    hpe: { model: "SN6750B", hardware: "https://support.hpe.com/hpesc/public/docDisplay?docId=a00108787en_us&docLocale=en_US&page=GUID-D7147C7F-2016-0901-0929-000000000444.html" },
    ibm: { model: "SAN128B-7", hardware: "https://www.ibm.com/docs/en/HW29A/pdfs/san_128b7.pdf" },
    hardware: `${techdocs}/hardware-switches/g730-hig.pdf` },
];
const dellSources: Source[] = [
  { label: "Dell · Đối chiếu ASIC và model Connectrix B-Series",
    url: "https://www.dell.com/support/kbdoc/en-us/000082340/emc112746-brocade-switch-types-versus-asic-versus-fos-family-code" },
  { label: "Dell · Firmware Connectrix đã được Dell đối chiếu",
    url: "https://www.dell.com/support/kbdoc/en-lr/000228560/minimum-recommended-and-latest-code-versions-for-networking-products" },
];
const hpeSources: Source[] = [
  { label: "HPE · Danh mục B-series theo Fabric OS",
    url: "https://support.hpe.com/hpesc/public/docDisplay?docId=sd00001803en_us&docLocale=en_US&page=GUID-D7147C7F-2016-0901-03BB-0000000009FE.html" },
  { label: "HPE · Release notes B-series Fabric OS 9.2.2c",
    url: "https://downloads.hpe.com/pub/softlib2/software1/pubsw-windows/p2007118470/v282375/HPE_FOS_9.2.2c_RN_v1.pdf" },
];
const ibmSources: Source[] = [
  { label: "IBM · Đối chiếu model IBM b-type và Brocade", url: "https://www.ibm.com/support/pages/node/7154918" },
  { label: "IBM · Phiên bản Fabric OS đã đối chiếu", url: "https://www.ibm.com/support/pages/ibm-san-b-type-firmware-version-9x-qualification" },
];

function fabricPorts({ model, sfpPorts, speed, qsfpCages = 0, sfpDdCages = 0 }: FabricModel): Port[] {
  const attributes = { role: "Fibre Channel", physical: true, vlan: false, lacp: false };
  const ports: Port[] = Array.from({ length: sfpPorts }, (_, index) => ({
    ...attributes,
    name: String(index), label: String(index), frontPanelNumber: String(index),
    media: `SFP+ · đến ${speed}G FC`,
    verification: "Đối chiếu cổng SFP, transceiver và Ports on Demand trên thiết bị.",
  }));
  // Use FC indices in the CLI and show the shared connector separately.
  for (let lane = 0; lane < qsfpCages * 4; lane += 1) {
    const cage = Math.floor(lane / 4);
    const first = sfpPorts + 4 * cage;
    ports.push({
      ...attributes,
      name: String(sfpPorts + lane), label: `QSFP ${cage}`, media: "QSFP · 16/32G FC mỗi kênh",
      verification: "Đối chiếu cột Port trong switchshow, nhánh cáp breakout và license Q-Flex POD.",
      note: `Khe QSFP ${cage} dùng chung cho các cổng CLI ${first}–${first + 3}.`,
    });
  }
  for (let lane = 0; lane < sfpDdCages * 2; lane += 1) {
    const first = sfpPorts + lane - lane % 2;
    const g730 = model === "G730";
    const channel = g730 ? String(lane % 2 + 1) : lane % 2 === 0 ? "A" : "B";
    ports.push({
      ...attributes,
      name: String(sfpPorts + lane), label: `Khe ${first}/${first + 1} · kênh ${channel}`, media: "Khe SFP-DD · đến 64G FC mỗi kênh",
      verification: "Đối chiếu cột Port trong switchshow, transceiver, dây cáp và phân bổ license cho kênh này.",
      note: `Khe quang FC ${first}/${first + 1}. ${g730
        ? "Nếu lắp SFP+, dùng switchshow để xác định cổng hoạt động của khe."
        : "Nếu dùng optic không phải SFP-DD, chỉ dùng kênh A."}`,
    });
  }
  return ports;
}

const profiles = models.flatMap((spec) => {
  const { model, dell, dellV2, hpe, ibm, hardware } = spec;
  const broadcom = {
    vendor: "brocade", model, version: "9.2.2c1", build: "", product: `Brocade ${model}`, os: sanFosOs,
    switchTypes: [...spec.switchTypes, ...(dellV2?.switchTypes ?? [])],
    ports: fabricPorts(spec),
    reservedNames: [],
    sources: [
      release,
      { label: `Broadcom · Sơ đồ cổng ${model}`, url: hardware },
      transceivers,
      commands,
    ],
  };
  const connectrix = {
    ...broadcom, vendor: "dell", model: dell, product: `Connectrix ${dell}`, switchTypes: spec.switchTypes,
    sources: [...dellSources, ...broadcom.sources],
  };
  return [
    broadcom, { ...broadcom, version: "9.2.2c" }, connectrix,
    ...(dellV2 ? [{ ...connectrix, ...dellV2, product: `Connectrix ${dellV2.model}` }] : []),
    {
      ...broadcom, vendor: "hpe", model: hpe.model, version: "9.2.2c", product: `HPE ${hpe.model}`,
      sources: [{ label: `HPE · Phần cứng ${hpe.model}`, url: hpe.hardware }, ...hpeSources, ...broadcom.sources],
    },
    {
      ...broadcom, vendor: "ibm", model: ibm.model, product: `IBM ${ibm.model}`,
      sources: [{ label: `IBM · Phần cứng ${ibm.model}`, url: ibm.hardware }, ...ibmSources, ...broadcom.sources],
    },
  ];
});

export const sanFosDevices: DeviceCatalogEntry[] = profiles.map(({ switchTypes: _switchTypes, ...device }) => device);

export function sanFosModelsForSwitchType(type: string) {
  const family = /^(\d+)\.\d+$/.exec(type)?.[1];
  if (!family) return;
  const matches = [...new Set(profiles.filter(({ switchTypes }) => switchTypes.includes(type) || switchTypes.includes(family))
    .map(({ model }) => model))];
  return matches.length ? matches : undefined;
}

function zoneMemberCommands({ name, initiator, targets }: SanFabricDesign["zones"][number]) {
  // Limit generated line length for console paste, independently of fabric capacity.
  const maxCommandLength = 512;
  const commands: string[] = [];
  const args = ` "${name}", "`;
  let members = initiator;
  function emit() {
    const command = commands.length ? "zoneadd" : "zonecreate";
    commands.push(`${command}${args}${members}"`);
  }
  for (const target of targets) {
    if ("zonecreate".length + args.length + members.length + target.length + 2 > maxCommandLength) {
      emit();
      members = target;
    } else {
      members += `;${target}`;
    }
  }
  emit();
  return commands;
}

export function renderSanFos(design: SanFabricDesign): SanCommandSet {
  const { hostname, address, gateway, ntp, ports, endpoints, zones, zoneset } = design;
  const baseline = [`switchname ${hostname}`];
  if (address) {
    const gatewayOption = gateway ? ` -gwyip ${gateway}` : "";
    baseline.push(`ipaddrset -ipv4 -add -ethip ${address.address} -ethmask ${address.mask}${gatewayOption} -dhcp OFF`);
  }
  if (ntp) baseline.push(`tsclockserver ${ntp}`);
  const output: SanCommandSet = { baseline: `${baseline.join("\n")}\n` };
  if (!ports.length) return output;

  output.ports = [
    ...ports.map((port) => `portcfgpersistentdisable ${port}`),
    ...ports.map((port) => `portcfgeport ${port} -p 0`),
    "",
  ].join("\n");
  if (!zones.length) return output;

  output.zoning = [
    ...endpoints.map(({ name, wwpn }) => `alicreate "${name}", "${wwpn}"`),
    ...zones.flatMap(zoneMemberCommands),
    `cfgcreate "${zoneset}", "${zones[0].name}"`,
    ...zones.slice(1).map(({ name }) => `cfgadd "${zoneset}", "${name}"`),
    "defzone --noaccess",
    "",
  ].join("\n");
  output.activate = `cfgenable "${zoneset}"\n`;
  output.enable = [...ports.map((port) => `portcfgpersistentenable ${port}`), ""].join("\n");
  return output;
}
