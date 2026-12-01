import type { BaselineItem, DeviceCatalogEntry, Issue, Port, ProjectInput, Source } from "../model.ts";
import type { PlatformAdapter, PlatformOutput } from "../platform.ts";
import { baselineControlStatus } from "../platform.ts";
import { integerInRange, isFqdn, isUnicastIpv4, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";

const docs = "https://docs.paloaltonetworks.com";
const frontPanel = `${docs}/hardware/pa-400-hardware-reference/pa-400-firewall-overview/pa-400-front-panel`;
const ruggedPanel = `${docs}/hardware/pa-400r-hardware-reference/pa-400r-firewall-overview/pa-400r-front-panel`;
const ruggedBottom = `${docs}/hardware/pa-400r-hardware-reference/pa-400r-firewall-overview/pa-400r-top-and-bottom-panels`;
const failOpenHelp = `${docs}/ngfw/help/11-1/network/network-interfaces-fail-open`;
const pa800Panel = `${docs}/hardware/pa-800-hardware-reference/pa-800-firewall-overview/pa-800-front-panel`;
const pa1400Panel = `${docs}/hardware/pa-1400-hardware-reference/pa-1400-series-overview/front-panel-1400-series`;
const pa3200Panel = `${docs}/hardware/pa-3200-hardware-reference/pa-3220-series-overview/front-panel-3200-series`;
const pa3400Panel = `${docs}/hardware/pa-3400-hardware-reference/pa-3400-series-overview/front-panel-3400-series`;
const pa5200Panel = `${docs}/hardware/pa-5200-hardware-reference/pa-5200-series-firewall-overview/pa-5200-front-panel`;
const pa5400Panel = `${docs}/hardware/pa-5400-hardware-reference/pa-5400-series-firewall-overview/pa-5400-series-front-and-back-panel-descriptions/pa-5400-series-front-panel`;
const pa500Panel = `${docs}/hardware/pa-500-hardware-reference/pa-500-series-firewall-overview/pa-500-series-firewall-components`;
const virtualWire = `${docs}/ngfw/getting-started/segment-your-network-using-interfaces-and-zones/configure-interfaces-and-zones-on-the-ngfw`;
const factoryVirtualWire = "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA14u000000HF2rCAG";
const aeCapacityIncrease = `${docs}/pan-os/10-0/pan-os-release-notes/pan-os-10-0-release-information/features-introduced-in-pan-os-10-0/networking-features`;
const aeLegacyCapacity = "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA10g000000ClVxCAK";
const hardwareLifecycle = "https://www.paloaltonetworks.com/services/support/end-of-life-announcements/hardware-end-of-life-dates";
const cve0331 = { label: "Palo Alto · CVE-2026-0331", url: "https://security.paloaltonetworks.com/CVE-2026-0331" };
const fixedForCve0331 = new Map([
  ["11.1.16-h1", "11.1.16-h5"],
  ["11.1.16-h2", "11.1.16-h5"],
  ["11.2.15", "11.2.16-h2"],
]);
const esxiGuide = `${docs}/vm-series/deployment/private-cloud/set-up-a-vm-series-firewall-on-an-esxi-server/install-a-vm-series-firewall-on-vmware-vsphere-hypervisor-esxi`;
const kvmGuide = `${docs}/vm-series/deployment/private-cloud/set-up-the-vm-series-firewall-on-kvm/install-the-vm-series-firewall-on-kvm`;
const hypervGuide = `${docs}/vm-series/deployment/private-cloud/set-up-the-vm-series-firewall-on-hyper-v/install-the-vm-series-firewall-on-hyper-v`;
const vmMatrix = `${docs}/compatibility-matrix/reference/vm-series-firewalls/vms-series-hypervisor-support`;
const vmRequirements = `${docs}/vm-series/activation-and-onboarding/vm-series-models/vm-series-system-requirements`;
const awsDeploy = `${docs}/vm-series/deployment/public-cloud/set-up-the-vm-series-firewall-on-aws/deploy-the-vm-series-firewall-on-aws`;
const vmUpgrade = `${docs}/vm-series/upgrade/upgrade-pan-os`;
const ociDeploy = `${docs}/vm-series/deployment/public-cloud/set-up-the-vm-series-firewall-on-oracle-cloud-infrastructure`;
const azureDeploy = `${docs}/vm-series/deployment/public-cloud/set-up-the-vm-series-firewall-on-azure`;
const azureMana = "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA1Ki000000sYKXKA2";
const azureNicMapping = "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA1Ki000000kCD9KAM";
const azureManaPolicy = "https://learn.microsoft.com/en-us/azure/virtual-network/accelerated-networking-mana-network-virtual-appliance-opt-out";
const gcpDeploy = `${docs}/vm-series/deployment/public-cloud/set-up-the-vm-series-firewall-on-google-cloud-platform`;
const pan12RemovedSet = `${docs}/ngfw/pan-os-cli-quick-start/cli-changes/deleted-set-commands-12-1`;
const pan12RemovedShow = `${docs}/ngfw/pan-os-cli-quick-start/cli-changes/deleted-show-commands-12-1`;
const pan12Layer3 = `${docs}/ngfw/help/12-1/network/network-interfaces/layer-3-interface`;
const pan12NetworkSources = [
  { label: "PAN-OS 12.1 · Lệnh set được loại khỏi CLI", url: pan12RemovedSet },
  { label: "PAN-OS 12.1 · Lệnh show được loại khỏi CLI", url: pan12RemovedShow },
  { label: "PAN-OS 12.1 · Cấu hình Ethernet Layer 3 và VLAN tag trên Web UI", url: pan12Layer3 },
  { label: "PAN-OS 12.1 · Virtual router trên Web UI", url: `${docs}/ngfw/help/12-1/network/network-virtual-routers` },
  { label: "PAN-OS 12.1 · Security zone trên Web UI", url: `${docs}/ngfw/help/12-1/network/network-zones` },
];
const modelSources: Source[] = [
  { label: "Tương thích PAN-OS theo model", url: `${docs}/compatibility-matrix/reference/supported-os-releases-by-model/palo-alto-networks-next-gen-firewalls` },
  { label: "Virtual wire mặc định và cấu hình L3", url: virtualWire },
  { label: "Palo Alto · Kiểm tra và dọn virtual wire xuất xưởng", url: factoryVirtualWire },
  { label: "Cấu hình Aggregate Ethernet", url: `${docs}/ngfw/networking/configure-interfaces/configure-an-aggregate-interface-group` },
];
const patched11_1 = { version: "11.1.16-h5", train: "11-1", notes: "pan-os-11-1-16-known-and-addressed-issues/pan-os-11-1-16-h5-addressed-issues" };
const older11_1 = { version: "11.1.16-h1", train: "11-1", notes: "pan-os-11-1-16-known-and-addressed-issues/pan-os-11-1-16-h1-addressed-issues" };
const releases = [
  {
    version: "11.2.16-h2", train: "11-2", notes: "pan-os-11-2-16-known-and-addressed-issues/pan-os-11-2-16-h2-addressed-issues",
  },
  {
    version: "11.2.15", train: "11-2", notes: "pan-os-11-2-15-known-and-addressed-issues",
  },
  patched11_1,
  older11_1,
  {
    version: "12.1.10-h4", train: "12-1", notes: "pan-os-12-1-10-known-and-addressed-issues/pan-os-12-1-10-h4-addressed-issues",
  },
];
const legacyReleases = [
  patched11_1,
  { version: "11.1.16-h2", train: "11-1", notes: "pan-os-11-1-16-known-and-addressed-issues/pan-os-11-1-16-h2-addressed-issues" },
  older11_1,
];
const managementUrl = (train: string) => `${docs}/ngfw/help/${train}/device/device-setup-management`;
const networkSupported = (device: DeviceCatalogEntry) => device.version !== "12.1.10-h4";

interface HardwareLayout {
  model: string;
  ports: number;
  aeLimit: number;
  panel: string;
  qsfp?: number[];
  ports500?: { copper: number; fastFiber: number; multiGig?: number; ztp: boolean };
  rugged?: { failOpen: readonly number[]; media: "sfp" | "combo"; poe?: boolean };
}

const hardware: HardwareLayout[] = [
  { model: "PA-440", ports: 8, aeLimit: 4, panel: frontPanel },
  { model: "PA-450", ports: 8, aeLimit: 4, panel: frontPanel },
  { model: "PA-460", ports: 8, aeLimit: 4, panel: frontPanel },
  { model: "PA-415", ports: 9, aeLimit: 3, panel: frontPanel },
  { model: "PA-445", ports: 9, aeLimit: 4, panel: frontPanel },
  { model: "PA-410", ports: 7, aeLimit: 3, panel: frontPanel },
  { model: "PA-415-5G", ports: 9, aeLimit: 3, panel: frontPanel },
  { model: "PA-455", ports: 8, aeLimit: 4, panel: frontPanel },
  { model: "PA-455-5G", ports: 8, aeLimit: 8, panel: frontPanel },
  ...["PA-410R", "PA-410R-5G"].map((model): HardwareLayout => ({
    model, ports: 6, aeLimit: 0, panel: ruggedBottom, rugged: { failOpen: [1, 2], media: "sfp" },
  })),
  ...["PA-450R", "PA-450R-5G"].map((model): HardwareLayout => ({
    model, ports: 8, aeLimit: 0, panel: ruggedPanel, rugged: { failOpen: [3, 4], media: "combo" },
  })),
  { model: "PA-455R-5G", ports: 8, aeLimit: 0, panel: ruggedBottom, rugged: { failOpen: [], media: "combo", poe: true } },
  ...["PA-820", "PA-850"].map((model) => ({ model, ports: 12, aeLimit: 6, panel: pa800Panel })),
  { model: "PA-1410", ports: 22, aeLimit: 8, panel: pa1400Panel },
  { model: "PA-1420", ports: 22, aeLimit: 8, panel: pa1400Panel },
  ...["PA-3220", "PA-3250"].map((model) => ({ model, ports: 20, aeLimit: 16, panel: pa3200Panel })),
  { model: "PA-3260", ports: 20, aeLimit: 16, panel: pa3200Panel, qsfp: [21, 22, 23, 24] },
  { model: "PA-3410", ports: 26, aeLimit: 8, panel: pa3400Panel },
  { model: "PA-3420", ports: 26, aeLimit: 8, panel: pa3400Panel },
  { model: "PA-3430", ports: 26, aeLimit: 8, panel: pa3400Panel, qsfp: [35, 36] },
  { model: "PA-3440", ports: 26, aeLimit: 8, panel: pa3400Panel, qsfp: [35, 36] },
  ...["PA-5220", "PA-5250", "PA-5260", "PA-5280"].map((model) =>
    ({ model, ports: 20, aeLimit: 16, panel: pa5200Panel, qsfp: [21, 22, 23, 24] })),
  ...["PA-5410", "PA-5420", "PA-5430", "PA-5440", "PA-5445"].map((model) =>
    ({ model, ports: 24, aeLimit: 8, panel: pa5400Panel, qsfp: [41, 42, 43, 44] })),
  ...[
    { model: "PA-520", ports: 8, copper: 8, fastFiber: 9, ztp: true },
    { model: "PA-501", ports: 7, copper: 7, fastFiber: 8, ztp: false },
    { model: "PA-505", ports: 7, copper: 7, fastFiber: 8, ztp: false },
    { model: "PA-510", ports: 8, copper: 8, fastFiber: 9, ztp: false },
    { model: "PA-520-5G", ports: 10, copper: 8, fastFiber: 11, ztp: true },
    { model: "PA-540", ports: 10, copper: 8, fastFiber: 11, ztp: true },
    { model: "PA-545-POE", ports: 16, copper: 12, fastFiber: 17, multiGig: 9, ztp: true },
    { model: "PA-550", ports: 16, copper: 12, fastFiber: 15, ztp: true },
    { model: "PA-555-POE", ports: 16, copper: 12, fastFiber: 15, multiGig: 9, ztp: true },
    { model: "PA-560", ports: 24, copper: 16, fastFiber: 21, ztp: true },
  ].map(({ model, ports, ...ports500 }) => ({ model, ports, aeLimit: 0, panel: pa500Panel, ports500 })),
];

const ruggedLayout = (device: DeviceCatalogEntry) => hardware.find(({ model }) => model === device.model)?.rugged;

function dataplanePorts({ model, ports: count, panel, qsfp, ports500, rugged }: HardwareLayout): Port[] {
  const numbers = [...Array.from({ length: count }, (_, index) => index + 1), ...(qsfp ?? [])];
  return numbers.map((number) => {
    let media = "RJ45 10/100/1000";
    if (panel === frontPanel && ((count === 9 && number === 1) || (model.startsWith("PA-455") && number <= 2))) {
      media = "1 GbE RJ45/SFP dùng chung";
    }
    if (panel === pa800Panel && number >= 5) {
      media = model === "PA-850" && number >= 9 ? "1/10 GbE SFP/SFP+ · tốc độ theo nhóm 9–12" : "1 GbE SFP";
    }
    if (panel === pa1400Panel) {
      const fasterCopper = model === "PA-1410" ? 9 : 5;
      const fasterFiber = model === "PA-1410" ? 19 : 15;
      if (number >= 13) media = number >= fasterFiber ? "1/10 GbE SFP/SFP+" : "1 GbE SFP";
      else if (number >= fasterCopper) media = "RJ45 tới 5 GbE";
    }
    if (panel === pa3400Panel) {
      media = number <= 12 ? "RJ45 tới 10 GbE"
        : number <= 22 ? "1/10 GbE SFP/SFP+"
          : number <= 26 ? "1/10/25 GbE SFP/SFP+/SFP28" : "40/100 GbE QSFP+/QSFP28";
    }
    if (panel === pa3200Panel && number >= 13) {
      media = number >= 21 ? "40 GbE QSFP+" : model === "PA-3220" && number <= 16 ? "1 GbE SFP" : "1/10 GbE SFP/SFP+";
    }
    if (panel === pa5200Panel) {
      media = number <= 4 ? "100M/1/10 GbE RJ45" : number <= 20 ? "1/10 GbE SFP/SFP+"
        : model === "PA-5220" ? "40 GbE QSFP+" : "40/100 GbE QSFP+/QSFP28";
    }
    if (panel === pa5400Panel) {
      media = number <= 8 ? "RJ45 tới 10 GbE"
        : number <= 20 ? "1/10 GbE SFP/SFP+"
          : number <= 24 ? "1/10/25 GbE SFP/SFP+/SFP28" : "40/100 GbE QSFP+/QSFP28";
    }
    if (ports500) {
      if (number > ports500.copper) media = number >= ports500.fastFiber ? "1/10 GbE SFP/SFP+" : "1 GbE SFP";
      else if (ports500.multiGig && number >= ports500.multiGig) media = "1/2.5 GbE RJ45";
    }
    if (rugged?.media === "sfp" && number >= 5) media = "1 GbE SFP";
    if (rugged?.media === "combo" && number <= 2) media = "1 GbE RJ45/SFP dùng chung";
    const failOpen = rugged?.failOpen.includes(number);
    const displayOnly = failOpen || (panel === pa5400Panel && number >= 41);
    const role = failOpen ? "Dataplane · fail-open"
      : rugged?.poe && number >= 5 ? "Dataplane · PoE"
      : number === 1 && (panel === pa1400Panel || panel === pa3400Panel || panel === pa5400Panel || ports500?.ztp) ? "Dataplane · cổng ZTP"
      : number <= 2 ? "Dataplane · kiểm tra virtual wire" : "Dataplane";
    return {
      name: `ethernet1/${number}`, label: `Ethernet ${number}`, role, media,
      physical: !displayOnly, vlan: !displayOnly, lacp: !displayOnly && !rugged,
      verification: "Palo Alto Hardware Reference",
      note: failOpen ? "Cổng fail-open dành cho quy trình triển khai riêng."
        : displayOnly ? "Cổng QSFP đổi số khi bật breakout. Hiển thị để đối chiếu phần cứng."
        : model === "PA-850" && number >= 9 ? "Đối chiếu chế độ SFP hoặc SFP+ của cả nhóm trước khi nạp cấu hình."
        : number >= 35 ? "Cổng QSFP chạy native. Đối chiếu breakout và FEC của hai đầu." : undefined,
    };
  });
}

const physicalDevices: DeviceCatalogEntry[] = hardware.flatMap((sku) => {
  const legacy = [pa800Panel, pa3200Panel, pa5200Panel].includes(sku.panel);
  const eligible = legacy ? (sku.panel === pa5200Panel
    ? [releases[0], patched11_1, releases[1], ...legacyReleases.slice(1)] : legacyReleases) : releases.filter(({ train, version }) => {
    if (sku.panel === pa500Panel || sku.model === "PA-455R-5G") return train === "12-1";
    if (sku.rugged) return version === patched11_1.version || version === "11.2.16-h2" || train === "12-1";
    return sku.model !== "PA-455-5G" || train !== "11-1";
  });
  return eligible.map(({ version, train, notes }) => ({
    vendor: "paloalto", model: sku.model, product: sku.model, os: "PAN-OS", version, build: "",
    ports: dataplanePorts(sku).map((port) => train === "12-1"
      ? { ...port, physical: false, lacp: false, vlan: false,
        note: (sku.rugged && port.note) || "Danh mục phần cứng. Phiên bản này mới hỗ trợ baseline quản trị." } : port),
    reservedNames: [],
    sources: [
      { label: `PAN-OS ${version} release notes`, url: train === "12-1"
        ? `${docs}/ngfw/release-notes/${train}/${notes}`
        : `${docs}/pan-os/${train}/pan-os-release-notes/${notes}` },
      { label: "PAN-OS CLI configuration", url: `${docs}/ngfw/pan-os-cli-quick-start/cli-command-hierarchy/pan-os-${train}-configure-cli-command-hierarchy` },
      { label: "PAN-OS CLI operational", url: `${docs}/ngfw/pan-os-cli-quick-start/cli-command-hierarchy/pan-os-${train}-cli-ops-command-hierarchy` },
      { label: "Thiết lập quản trị PAN-OS", url: managementUrl(train) },
      { label: `${sku.model} · Hardware Reference`, url: sku.panel },
      ...(sku.model === "PA-455R-5G" ? [{ label: "PA-455R-5G · Phiên bản PAN-OS tối thiểu",
        url: `${docs}/ngfw/release-notes/12-1/features-introduced-in-pan-os/hardware-features` }] : []),
      ...(train === "12-1" ? pan12NetworkSources : sku.rugged ? [
        { label: "Palo Alto · Cổng fail-open", url: failOpenHelp },
        { label: "Palo Alto · Ethernet và VLAN tag", url: `${docs}/ngfw/help/${train}/network/network-interfaces/common-building-blocks-for-firewall-interfaces` },
      ] : [{ label: "Giới hạn AE theo model", url: legacy ? (sku.panel === pa800Panel ? aeLegacyCapacity : aeCapacityIncrease)
        : `https://www.paloaltonetworks.com/products/product-comparison?chosen=${sku.model.toLowerCase()}` }]),
      ...(legacy ? [{ label: "Palo Alto · Vòng đời phần cứng và nhánh PAN-OS hỗ trợ", url: hardwareLifecycle }] : []),
      cve0331,
      ...(sku.panel === pa3200Panel || sku.panel === pa5200Panel ? [{ label: "Palo Alto · Khả năng breakout theo model",
        url: `${docs}/compatibility-matrix/reference/supported-os-releases-by-model/breakout-port-support` }] : []),
      ...modelSources,
    ],
  }));
});

const vmPlatforms = [
  { hypervisor: "ESXi", limit: 9, platform: "ESXi 8.0, vmx-15", mapping: esxiGuide, trains: ["11-1", "11-2"] },
  { hypervisor: "KVM", limit: 24, platform: "KVM trên RHEL 9.6", mapping: `${kvmGuide}/verify-pci-id-for-ordering-of-network-interfaces-on-the-vm-series-firewall`, trains: ["11-1", "11-2"] },
  { hypervisor: "Hyper-V", limit: 7, platform: "Hyper-V trên Windows Server 2022/2025", mapping: hypervGuide, trains: ["11-2"] },
] as const satisfies { hypervisor: NonNullable<DeviceCatalogEntry["hypervisor"]>; limit: number; platform: string; mapping: string; trains: readonly string[] }[];
const vmDevices: DeviceCatalogEntry[] = ["VM-50", "VM-100", "VM-300", "VM-500", "VM-700"].flatMap((model) =>
  vmPlatforms.flatMap(({ hypervisor, limit, mapping, trains }) =>
    releases.filter(({ train }) => trains.some((supported) => supported === train)).map(({ version, train, notes }) => ({
    vendor: "paloalto", os: "PAN-OS", model: `${model}-${hypervisor}`, product: `${model} · ${hypervisor}`,
    version, build: "", hypervisor, reservedNames: [],
    ports: [
      { name: "management", label: "NIC quản trị", role: "Management", media: "vNIC", physical: false, lacp: false, vlan: false,
        verification: "eth0 khi giữ ánh xạ mặc định" },
      ...Array.from({ length: limit }, (_, index): Port => ({
        name: `ethernet1/${index + 1}`, label: `Dataplane ${index + 1}`, role: "Dataplane", media: "vNIC",
        physical: true, lacp: false, vlan: true,
        verification: hypervisor === "Hyper-V" ? "Đối chiếu show interface all và ánh xạ vNIC/vSwitch"
          : "Cổng phải xuất hiện trong debug show vm-series interfaces all",
      })),
    ],
    sources: [
      { label: `PAN-OS ${version} release notes`, url: `${docs}/pan-os/${train}/pan-os-release-notes/${notes}` },
      { label: "VM-Series · Ma trận hypervisor", url: vmMatrix },
      { label: `${model} · Yêu cầu hệ thống và license`, url: vmRequirements },
      { label: "VM-Series · Ánh xạ vNIC", url: mapping },
      ...(train === "11-1" ? [{ label: "VM-Series · Cài đặt cập nhật PAN-OS trên VM đã kích hoạt", url: vmUpgrade }] : []),
      ...(hypervisor === "KVM" ? [{ label: "VM-Series · Giới hạn NIC trên KVM", url: `${docs}/vm-series/deployment/private-cloud/set-up-the-vm-series-firewall-on-kvm/vm-series-on-kvm-requirements-and-prerequisites` }] : []),
      ...(hypervisor === "Hyper-V" ? [
        { label: "VM-Series · Giới hạn vNIC trên Hyper-V", url: `${hypervGuide}/increase-in-interfaces-for-vm-series-on-hyper-v` },
        { label: "VM-Series · Yêu cầu Hyper-V và giới hạn trunk", url: hypervGuide.replace("install-the-vm-series-firewall-on-hyper-v", "system-requirements-on-hyper-v") },
      ] : []),
      { label: "PAN-OS CLI configuration", url: `${docs}/ngfw/pan-os-cli-quick-start/cli-command-hierarchy/pan-os-${train}-configure-cli-command-hierarchy` },
      { label: "Thiết lập quản trị PAN-OS", url: managementUrl(train) },
      cve0331,
    ],
  }))),
);

const cloudPlatforms = {
  AWS: { trains: ["11-1"], nic: "ENI", addressing: "static-or-dhcp", sources: [
    { label: "VM-Series · Model và EC2 instance trên AWS", url: `${docs}/vm-series/getting-started/vm-series-on-aws-models-and-instances` },
    { label: "VM-Series · ENI và IPv4 tĩnh hoặc DHCP", url: `${awsDeploy}/launch-the-vm-series-firewall-on-aws` },
    { label: "VM-Series · Kiểm tra ánh xạ management và dataplane", url: `${awsDeploy}/use-the-vm-series-firewall-cli-to-swap-the-management-interface` },
    { label: "VM-Series · Nâng cấp PAN-OS trên AWS và tạo AMI BYOL riêng", url: `${awsDeploy}/create-custom-ami` },
  ] },
  OCI: { trains: ["11-2"], nic: "VNIC", addressing: "static", sources: [
    { label: "VM-Series · Model và OCI shape", url: ociDeploy },
    { label: "VM-Series · VNIC và IPv4 tĩnh trên OCI", url: `${ociDeploy}/deploy-the-vm-series-firewall-on-oracle-cloud-marketplace` },
    { label: "Oracle · Định tuyến và source/destination check", url: "https://docs.oracle.com/en/solutions/secure-work-vm-series-firewall/index.html" },
  ] },
  GCP: { trains: ["11-2", "12-1"], nic: "NIC", addressing: "dhcp", sources: [
    { label: "VM-Series · GCP instance và phiên bản PAN-OS", url: `${docs}/vm-series/getting-started/vm-series-on-google-performance-and-capacity/vm-series-on-google-cloud-platform-supported-gcp-instance-types` },
    { label: "VM-Series · Hệ số vCPU và loại instance trên GCP", url: `${docs}/vm-series/getting-started/vm-series-on-google-performance-and-capacity/vm-series-on-google-performance-and-capacity-12-1` },
    { label: "VM-Series · Địa chỉ DHCP, zone và virtual router trên GCP", url: `${gcpDeploy}/autoscaling-on-google-cloud-platform` },
  ] },
  Azure: { trains: ["11-2", "12-1"], nic: "NIC", addressing: "dhcp", sources: [
    { label: "VM-Series · Yêu cầu Azure và NIC Layer 3", url: `${azureDeploy}/minimum-system-requirements-for-the-vm-series-on-azure` },
    { label: "Palo Alto · Đối chiếu MAC và ánh xạ NIC trên Azure", url: azureNicMapping },
    { label: "Palo Alto · Tương thích Azure MANA theo phiên bản", url: azureMana },
  ] },
} as const;
type PanCloud = keyof typeof cloudPlatforms;
const panCloud = (device: DeviceCatalogEntry) => device.cloudProvider && cloudPlatforms[device.cloudProvider];
const cloudDevices: DeviceCatalogEntry[] = (Object.keys(cloudPlatforms) as PanCloud[]).flatMap((cloudProvider) => {
  const cloud = cloudPlatforms[cloudProvider];
  const eligible = releases.filter(({ train, version }) => cloud.trains.some((supported) => supported === train) &&
    (cloudProvider !== "Azure" || train === "12-1" || version === "11.2.16-h2"));
  if (cloudProvider === "Azure") eligible.reverse();
  return ["VM-100", "VM-300", "VM-500", "VM-700"].flatMap((model) =>
    eligible.map(({ version, train, notes }) => ({
      vendor: "paloalto", os: "PAN-OS", model: `${model}-${cloudProvider}`, product: `${model} · ${cloudProvider}`,
      version, build: "", cloudProvider, reservedNames: [],
      ports: [
        { name: "management", label: "NIC quản trị", role: "Management", media: cloud.nic, physical: false, lacp: false, vlan: false,
          verification: `Giữ ánh xạ ${cloud.nic} quản trị riêng đã đối chiếu` },
        ...[1, 2].map((number): Port => ({
          name: `ethernet1/${number}`, label: `Dataplane ${number}`, role: "Layer 3", media: cloud.nic,
          physical: train !== "12-1", lacp: false, vlan: false,
          verification: `Đối chiếu tên, MAC, subnet và IPv4 riêng với ${cloud.nic} đã gắn`,
        })),
      ],
      sources: [
        { label: `PAN-OS ${version} release notes`, url: train === "12-1" ? `${docs}/ngfw/release-notes/${train}/${notes}`
          : `${docs}/pan-os/${train}/pan-os-release-notes/${notes}` },
        ...(cloudProvider === "AWS" || cloudProvider === "OCI" ? [{ label: "VM-Series · Ma trận cloud", url: vmMatrix }] : []),
        { label: `${model} · Yêu cầu hệ thống và license`, url: vmRequirements },
        ...cloud.sources,
        ...(cloudProvider !== "Azure" ? [] : train === "12-1" ? [
          { label: "VM-Series · Model và kích thước Azure VM trên 12.1", url: `${docs}/vm-series/getting-started/vm-series-performance/vm-series-on-azure-models-and-vms/vm-series-on-azure-models-and-vms-12-1` },
        ] : [
          { label: "Palo Alto · Hỗ trợ Azure với PAN-OS 11.2.5 trở lên", url: `${azureDeploy}/simplified-onboarding-of-vm-series-on-azure` },
          { label: "Palo Alto · Dataplane DHCP và default route trên Azure", url: `${azureDeploy}/deploy-the-vm-series-firewall-on-azure-solution-template` },
          { label: "Microsoft · MANA opt-out cho thiết bị mạng ảo", url: azureManaPolicy },
          { label: "Microsoft · Cấu hình NIC và IP forwarding", url: "https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-network-interface" },
        ]),
        ...(train === "12-1" ? pan12NetworkSources : []),
        { label: "PAN-OS CLI configuration", url: `${docs}/ngfw/pan-os-cli-quick-start/cli-command-hierarchy/pan-os-${train}-configure-cli-command-hierarchy` },
        { label: "Thiết lập quản trị PAN-OS", url: managementUrl(train) },
        cve0331,
      ],
    })));
});

const timezones = [
  { value: "UTC", label: "UTC" },
  { value: "Asia/Ho_Chi_Minh", label: "Việt Nam · Asia/Ho_Chi_Minh" },
  { value: "Asia/Singapore", label: "Singapore · Asia/Singapore" },
];
export const panosCandidate = (commands: readonly string[]) => ["configure", ...commands, "exit", ""].join("\n");
const cfgSystem = "set deviceconfig system";
const cfgManagement = "set deviceconfig setting management";
const cfgPassword = "set mgt-config password-complexity";
const cfgInterface = "set network interface";
const factoryPorts = ["ethernet1/1", "ethernet1/2"];
export const panosFactoryVirtualWireCommands = [
  "delete rulebase security rules rule1",
  "delete network virtual-wire default-vwire",
  "delete zone trust",
  "delete zone untrust",
  ...factoryPorts.map((port) => `delete network interface ethernet ${port}`),
];
const objectName = (value: string) => /^[a-zA-Z][a-zA-Z0-9_-]{0,30}(?![\s\S])/.test(value);

type Report = (key: string, message: string, line?: number, requiresVerification?: true) => void;

function rows(value: string) {
  return value.split(/\r?\n/).flatMap((line, index) => {
    const content = line.trim();
    return content ? [{ line: index + 1, fields: content.split(/[ \t]+/) }] : [];
  });
}

export function renderPanosBaseline(input: ProjectInput, device: DeviceCatalogEntry, report: Report,
  includePasswordPolicy = true, hostname: string | null = input.device.hostname) {
  const fields = input.platform ?? {};
  const idle = fields.idleMinutes || "10";
  const timezone = fields.timezone || "";
  const audit = fields.auditSyslog || "";
  if (hostname !== null && !validHostname(hostname)) report("hostname", "Hostname cần là tên ASCII hợp lệ, từ 1 đến 24 ký tự.");
  if (!integerInRange(idle, 1, 1440)) report("idleMinutes", "Idle timeout phải là số nguyên từ 1 đến 1440 phút.");
  if (timezone && !timezones.some(({ value }) => value === timezone)) report("timezone", "Múi giờ không nằm trong danh sách đã đối chiếu.");
  if (audit && !objectName(audit)) report("auditSyslog", "Nhập tên Syslog Server Profile đã kiểm tra. Dùng chữ cái đầu và tối đa 31 ký tự chữ, số, gạch dưới hoặc gạch ngang.");
  const commands = [
    ...(hostname === null ? [] : [`${cfgSystem} hostname ${hostname}`]),
    `${cfgManagement} idle-timeout ${idle}`,
    `${cfgManagement} admin-lockout failed-attempts 5`,
    `${cfgManagement} admin-lockout lockout-time 10`,
    `${cfgSystem} service disable-http yes`,
    `${cfgSystem} service disable-telnet yes`,
    ...(includePasswordPolicy ? [
      `${cfgPassword} enabled yes`,
      `${cfgPassword} minimum-length 14`,
      `${cfgPassword} minimum-uppercase-letters 1`,
      `${cfgPassword} minimum-lowercase-letters 1`,
      `${cfgPassword} minimum-numeric-letters 1`,
      `${cfgPassword} minimum-special-characters 1`,
    ] : []),
  ];
  if (timezone) commands.push(`${cfgSystem} timezone ${timezone}`);
  if (audit && objectName(audit)) {
    commands.push(
      `${cfgManagement} audit-tracking send-syslog ${audit}`,
      `${cfgManagement} audit-tracking op-commands yes`,
      `${cfgManagement} audit-tracking ui-actions yes`,
    );
  }
  const services = [
    {
      key: "dns",
      valid: isUnicastIpv4,
      command: (side: string, value: string) => `${cfgSystem} dns-setting servers ${side} ${value}`,
    },
    {
      key: "ntp",
      valid: (value: string) => isUnicastIpv4(value) || isFqdn(value, 253),
      command: (side: string, value: string) => `${cfgSystem} ntp-servers ${side}-ntp-server ntp-server-address ${value}`,
    },
  ];
  for (const { key, valid, command } of services) {
    const primary = fields[`${key}Primary`] || "";
    const secondary = fields[`${key}Secondary`] || "";
    if (secondary && !primary) report(`${key}Primary`, "Điền máy chủ chính trước máy chủ dự phòng.");
    if (secondary && primary.toLowerCase() === secondary.toLowerCase()) report(`${key}Secondary`, "Máy chủ dự phòng phải khác máy chủ chính.");
    for (const [side, value] of [["primary", primary], ["secondary", secondary]]) {
      if (!value) continue;
      if (valid(value)) commands.push(command(side, value));
      else report(`${key}${side === "primary" ? "Primary" : "Secondary"}`, `Địa chỉ ${key.toUpperCase()} không hợp lệ.`);
    }
  }
  const control = (id: string, code: string, label: string, value: string, status: BaselineItem["status"],
    evidence: string, source = "Đề xuất nội bộ"): BaselineItem => ({
    id, code, label, value, status, source, evidence,
    group: "PAN-OS · Thiết lập quản trị", criterion: label,
    url: device.sources.find(({ label }) => label === "Thiết lập quản trị PAN-OS")?.url,
  });
  return {
    commands,
    controls: [
      control("panHost", "PAN-01", "Hostname", hostname || "Chưa nhập", hostname ? "emit" : "missing", "Đối chiếu hostname trong show system info.", "Người dùng"),
      control("panIdle", "PAN-02", "Idle timeout", `${idle} phút`, "emit", "Kiểm tra tại Device > Setup > Management."),
      control("panLockout", "PAN-03", "Khóa truy cập quản trị", "5 lần / 10 phút", "emit", "Đối chiếu Authentication Settings và xác thực quản trị còn truy cập."),
      control("panMgt", "PAN-04", "Dịch vụ MGT", "Tắt HTTP và Telnet", "emit", "Kiểm tra truy cập HTTPS hoặc SSH đã được thiết lập trên mạng quản trị."),
      control("panPassword", "PAN-05", "Độ mạnh mật khẩu cục bộ", "14 ký tự và đủ 4 nhóm ký tự", "emit", "Đối chiếu Minimum Password Complexity. Kiểm tra riêng tài khoản dùng password profile hay xác thực ngoài."),
      control("panAudit", "PAN-06", "Audit hoạt động quản trị",
        audit || "Cần Syslog Server Profile đã kiểm tra", audit ? "emit" : "manual",
        "Xác minh profile syslog tồn tại và firewall gửi được log trước khi bật Log Admin Activity. Kiểm tra lệnh CLI và thao tác giao diện xuất hiện ở collector.",
        audit ? "Người dùng" : "Đề xuất nội bộ"),
      control("panTls", "PAN-07", "HTTPS, MFA và AAA", "Theo hồ sơ quản trị đã duyệt", "manual", "Kiểm tra chứng thư, SSL/TLS Service Profile, phân quyền, MFA và đường console."),
    ],
  };
}

export function renderPanosInterfaces(input: ProjectInput, device: DeviceCatalogEntry, report: Report,
  checkSubnet?: (key: string, name: string, address: ParsedAddress, line: number) => void): string[] {
  const fields = input.platform ?? {};
  const cloud = panCloud(device);
  const azure = device.cloudProvider === "Azure";
  const rugged = ruggedLayout(device);
  const physicalRows = rows(fields.layer3 ?? "");
  const aggregateRows = rows(fields.aggregate ?? "");
  const vlanRows = rows(fields.subinterfaces ?? "");
  if (cloud && (fields.defaults === "removeFactoryVwire" || fields.vwireConfirmed || input.factory || input.fortilink)) {
    report("defaults", "VM-Series trên cloud cần giữ cấu hình bootstrap và ánh xạ quản trị đã triển khai.");
  }
  if (rugged && (fields.defaults === "removeFactoryVwire" || fields.vwireConfirmed || input.factory || input.fortilink)) {
    report("defaults", "Profile PA rugged cần đối chiếu virtual wire và fail-open trên thiết bị trước khi cấu hình Ethernet.");
    return [];
  }
  if (!physicalRows.length && !aggregateRows.length && !vlanRows.length) return [];
  if (cloud) {
    if (fields.defaults !== "reviewed") report("defaults", `Xác nhận candidate, MAC và IPv4/subnet của từng ${cloud.nic} đã gắn.`, undefined, true);
    if (aggregateRows.length) report("aggregate", "Profile cloud chỉ xuất Ethernet Layer 3 trực tiếp cho cổng đã gắn.");
    if (vlanRows.length) report("subinterfaces", "Profile cloud chỉ xuất Layer 3 trực tiếp trên ENI/VNIC của mô hình standalone.");
    if (azure && physicalRows.length && fields.azureNicReviewed !== "yes") {
      report("azureNicReviewed", "Xác nhận VM Azure chạy trên phần cứng ngoài MANA, đối chiếu chính sách opt-out nếu áp dụng và kiểm tra NIC trước khi xuất CLI mạng.", undefined, true);
    }
    if (aggregateRows.length || vlanRows.length) return [];
  } else if (device.hypervisor && fields.defaults !== "reviewed") {
    report("defaults", "Xác nhận ánh xạ NIC, management interface chưa swap và các cổng ảo đã sẵn sàng.", undefined, true);
  } else if (!device.hypervisor && fields.defaults !== "reviewed" && fields.defaults !== "removeFactoryVwire") {
    report("defaults", "Xác nhận đã đối chiếu candidate, virtual wire xuất xưởng và các cổng còn trống.", undefined, true);
  }
  if (device.hypervisor && aggregateRows.length) {
    report("aggregate", "Profile VM-Series hiện xuất Ethernet Layer 3 và subinterface. LACP cần thiết kế và kiểm tra riêng theo hypervisor.");
    return [];
  }
  if (rugged && aggregateRows.length) {
    report("aggregate", "Profile PA rugged chỉ xuất Ethernet Layer 3 và subinterface 802.1Q trên cổng được hỗ trợ.");
    return [];
  }
  const router = fields.virtualRouter || "default";
  if (!objectName(router)) report("virtualRouter", "Virtual router cần có tên ASCII hợp lệ, dài tối đa 31 ký tự.");
  const physicalPorts = new Set(device.ports.filter(({ physical }) => physical).map(({ name }) => name));
  const excludedPorts = new Map(device.ports.filter(({ physical, note }) => !physical && note).map(({ name, note }) => [name, note]));
  const layout = hardware.find(({ model }) => model === device.model);
  const aeLimit = layout?.aeLimit ?? 0;
  const nativeQsfp = new Set(layout?.qsfp?.map((port) => `ethernet1/${port}`));
  const aeName = (name: string) => name.startsWith("ae") && integerInRange(name.slice(2), 1, aeLimit);
  const parents = new Set<string>();
  const assignedMembers = new Set<string>();
  const interfacesToRoute: string[] = [];
  const zones = new Map<string, string[]>();
  const networks: Array<{ first: number; last: number }> = [];
  const commands: string[] = [];
  let dhcpDefaultRoute = false;

  function addAddress(key: string, name: string, path: string, cidr: string, zone: string, line: number) {
    if (cidr === "-" && zone === "-") return;
    const parsed = parseCidr(cidr);
    if (!parsed || !objectName(zone)) {
      report(key, cloud ? `${name} cần IPv4/CIDR của ${cloud.nic} và tên zone L3 hợp lệ.${cloud.addressing === "static-or-dhcp" ? " Có thể dùng dhcp cho ENI." : ""}`
        : `${name} cần IPv4/CIDR và tên zone L3 hợp lệ, hoặc - - cho parent không IP.`, line);
      return;
    }
    if (networks.some(({ first, last }) => parsed.first <= last && first <= parsed.last)) {
      report(key, `${name}: subnet trùng hoặc chồng lấn với một cổng khác của virtual router.`, line);
    }
    checkSubnet?.(key, name, parsed, line);
    networks.push({ first: parsed.first, last: parsed.last });
    interfacesToRoute.push(name);
    zones.set(zone, [...(zones.get(zone) ?? []), name]);
    commands.push(`set ${path} ip ${cidr}`);
  }

  for (const { line, fields: row } of physicalRows) {
    const [name, cidr, zone] = row;
    if (row.length !== 3 || !physicalPorts.has(name) || parents.has(name)) {
      report("layer3", excludedPorts.get(name) ?? "Mỗi dòng cần một cổng Ethernet trong catalog, duy nhất, theo cú pháp cổng IPv4/CIDR zone.", line);
      continue;
    }
    parents.add(name);
    const path = `network interface ethernet ${name} layer3`;
    if (cloud && (cidr === "-" || zone === "-")) {
      report("layer3", `${name} cần IPv4 và zone theo thiết kế ${device.cloudProvider}.`, line);
      continue;
    }
    const dhcp = ((cloud?.addressing === "static-or-dhcp" || cloud?.addressing === "dhcp") && cidr === "dhcp") ||
      (device.cloudProvider === "GCP" && cidr === "dhcp-default");
    if (cloud?.addressing === "dhcp" && (!dhcp || !objectName(zone))) {
      report("layer3", azure ? `${name}: dùng dhcp và tên zone hợp lệ để nhận một IPv4 riêng từ NIC Azure.`
        : `${name}: dùng dhcp hoặc dhcp-default và tên zone hợp lệ để nhận IP từ NIC GCP.`, line);
      continue;
    }
    if (dhcp && objectName(zone)) {
      const useDefault = cidr === "dhcp-default";
      if (dhcpDefaultRoute && useDefault) {
        report("layer3", "Chỉ chọn một cổng tạo default route qua DHCP trong virtual router.", line);
        continue;
      }
      dhcpDefaultRoute ||= useDefault;
      interfacesToRoute.push(name);
      zones.set(zone, [...(zones.get(zone) ?? []), name]);
      commands.push(`set ${path} dhcp-client enable yes`, `set ${path} dhcp-client create-default-route ${useDefault ? "yes" : "no"}`);
      continue;
    }
    if (cidr === "-" && zone === "-") commands.push(`set ${path}`);
    addAddress("layer3", name, path, cidr, zone, line);
  }
  for (const { line, fields: row } of aggregateRows) {
    const [name, mode, list, cidr, zone] = row;
    if (row.length !== 5 || !aeName(name) ||
        !["active", "passive"].includes(mode) || parents.has(name)) {
      report("aggregate", `Mỗi dòng cần một AE duy nhất ae1–ae${aeLimit} và chế độ active hoặc passive.`, line);
      continue;
    }
    const members = list.split(",");
    const excluded = members.find((port) => excludedPorts.has(port));
    if (excluded) {
      report("aggregate", excludedPorts.get(excluded)!, line);
      continue;
    }
    if (members.length < 2 || members.length > 8 || new Set(members).size !== members.length ||
        members.some((port) => !physicalPorts.has(port) || parents.has(port) || assignedMembers.has(port))) {
      report("aggregate", `${name}: cần 2–8 member hợp lệ, chưa dùng cho L3 hoặc AE khác.`, line);
      continue;
    }
    const qsfpCount = members.filter((port) => nativeQsfp.has(port)).length;
    if (qsfpCount > 0 && qsfpCount < members.length) {
      report("aggregate", `${name}: cổng QSFP 40/100 GbE ở chế độ native và cổng Ethernet/SFP trên SKU này không có tốc độ chung. Tách thành các nhóm AE riêng.`, line);
      continue;
    }
    parents.add(name);
    const path = `network interface aggregate-ethernet ${name} layer3`;
    commands.push(`set ${path} lacp enable yes`, `set ${path} lacp mode ${mode}`);
    for (const port of members) {
      assignedMembers.add(port);
      commands.push(`${cfgInterface} ethernet ${port} aggregate-group ${name}`);
    }
    addAddress("aggregate", name, path, cidr, zone, line);
  }
  const units = new Set<string>();
  for (const { line, fields: row } of vlanRows) {
    const [parent, tag, cidr, zone] = row;
    const name = `${parent}.${tag}`;
    if (row.length !== 4 || !parents.has(parent) || !integerInRange(tag, 1, 4094) || units.has(name) || cidr === "-" || zone === "-") {
      report("subinterfaces", excludedPorts.get(parent) ?? "Subinterface cần parent L3/AE đã khai báo, tag 1–4094 không trùng, IPv4/CIDR và zone.", line);
      continue;
    }
    units.add(name);
    const type = aeName(parent) ? "aggregate-ethernet" : "ethernet";
    const path = `network interface ${type} ${parent} layer3 units ${name}`;
    commands.push(`set ${path} tag ${tag}`);
    addAddress("subinterfaces", name, path, cidr, zone, line);
  }
  if (interfacesToRoute.length) {
    commands.push(`set network virtual-router ${router} interface [ ${interfacesToRoute.join(" ")} ]`);
  }
  for (const [zone, ports] of zones) commands.push(`set zone ${zone} network layer3 [ ${ports.join(" ")} ]`);
  return commands;
}

export const paloalto: PlatformAdapter = {
  devices: [...physicalDevices, ...vmDevices, ...cloudDevices],
  fields: [
    { key: "idleMinutes", label: "Idle timeout quản trị (phút)", hint: "Mặc định 10 phút." },
    { key: "timezone", label: "Múi giờ", options: timezones, hint: "Để trống để giữ cấu hình xuất xưởng." },
    { key: "dnsPrimary", label: "DNS IPv4 chính" },
    { key: "dnsSecondary", label: "DNS IPv4 dự phòng" },
    { key: "ntpPrimary", label: "NTP chính (IPv4 hoặc FQDN)" },
    { key: "ntpSecondary", label: "NTP dự phòng (IPv4 hoặc FQDN)" },
    { key: "auditSyslog", label: "Syslog Server Profile cho audit", hint: "Tùy chọn. Dùng profile đã có và đã kiểm tra đường gửi log." },
    { key: "defaults", label: "Xác nhận trạng thái PAN-OS", section: "interfaces",
      hint: "Standalone, một VSYS, virtual router truyền thống. Chỉ chọn dọn khi candidate có đúng rule1, default-vwire, trust/untrust và ethernet1/1–2 xuất xưởng, với cáp dữ liệu chưa nối.",
      options: [
        { value: "reviewed", label: "Đã đối chiếu và các cổng sẵn sàng" },
        { value: "removeFactoryVwire", label: "Dọn virtual wire xuất xưởng trên thiết bị mới" },
      ] },
    { key: "vwireConfirmed", label: "Xác nhận dọn virtual wire", section: "interfaces",
      visibleWhen: { key: "defaults", value: "removeFactoryVwire" },
      hint: "Kiểm tra lệnh đọc trong 00-preflight-readonly.txt và xác nhận các đối tượng xuất xưởng chưa được dùng ở chỗ khác.",
      options: [{ value: "yes", label: "Đã đối chiếu candidate, phụ thuộc và bản sao lưu" }] },
    { key: "virtualRouter", label: "Virtual router L3", section: "interfaces", hint: "Mặc định: default. Tên phân biệt chữ hoa và thường." },
    { key: "layer3", label: "Ethernet Layer 3", section: "interfaces", multiline: true,
      hint: "Một dòng mỗi cổng. Ví dụ: ethernet1/3 192.0.2.1/24 trust. Parent không IP: ethernet1/3 - -" },
    { key: "aggregate", label: "Aggregate Ethernet (LACP)", section: "interfaces", multiline: true,
      hint: "Một dòng mỗi AE. Ví dụ: ae1 active ethernet1/4,ethernet1/5 - -" },
    { key: "subinterfaces", label: "Subinterface 802.1Q", section: "interfaces", multiline: true,
      hint: "Một dòng mỗi tag. Ví dụ: ae1 100 198.51.100.1/24 app. Tên kết quả: ae1.100." },
  ],
  fieldsForDevice(device) {
    if (!networkSupported(device)) return this.fields.filter(({ section }) => section !== "interfaces");
    const cloud = panCloud(device);
    if (cloud) {
      const azure = device.cloudProvider === "Azure";
      return [
        ...this.fields.filter(({ key }) => !["aggregate", "subinterfaces", "vwireConfirmed", "defaults"].includes(key)).map((field) =>
          field.key === "layer3" ? { ...field, hint: azure
            ? "Một dòng mỗi NIC dataplane. Ví dụ ethernet1/1 dhcp untrust và ethernet1/2 dhcp trust. Mỗi NIC dùng một IPv4 riêng và route theo thiết kế Azure."
            : cloud.addressing === "dhcp"
            ? "Một dòng mỗi cổng. Ví dụ ethernet1/1 dhcp-default untrust và ethernet1/2 dhcp trust. Chọn dhcp-default cho một cổng nếu thiết kế dùng default route từ DHCP."
            : `Mỗi dòng gồm cổng, IPv4/CIDR đã cấp cho ${cloud.nic} và zone. Ví dụ ethernet1/1 192.0.2.10/24 untrust.${
            device.cloudProvider === "AWS" ? " Dùng ethernet1/2 dhcp trust cho DHCP client. Wizard tắt tạo default route qua DHCP dataplane." : ""}` } : field),
        { key: "defaults", section: "interfaces", label: "Xác nhận ánh xạ vNIC",
          hint: `Đối chiếu MAC, IPv4 riêng, vai trò và subnet của từng ${cloud.nic}. Xác nhận các subnet dataplane trong cùng VR không chồng lấn, kể cả khi dùng DHCP. Kiểm tra candidate và NIC quản trị riêng.${azure ? " Kiểm tra đường đi hiện tại trước khi tắt default route từ DHCP." : ""}`,
          options: [{ value: "reviewed", label: "Đã đối chiếu vNIC, địa chỉ và candidate" }] },
        ...(azure ? [{
          key: "azureNicReviewed", section: "interfaces" as const, label: "Xác nhận Azure MANA",
          hint: "Dùng debug show vm-series system platform-info để xác minh phần cứng ngoài MANA. Kiểm tra opt-out Azure khi áp dụng theo hướng dẫn Palo Alto và Microsoft.",
          options: [{ value: "yes", label: "Đã xác minh phần cứng ngoài MANA và chính sách Azure" }],
        }] : []),
      ];
    }
    if (device.hypervisor) {
      return [
        ...this.fields.filter(({ key }) => !["aggregate", "vwireConfirmed", "defaults"].includes(key)).map((field) =>
          field.key === "subinterfaces" ? { ...field, hint: "Một dòng mỗi tag. Ví dụ ethernet1/2 100 198.51.100.1/24 app." } : field),
        { key: "defaults", section: "interfaces", label: "Xác nhận ánh xạ vNIC",
          hint: device.hypervisor === "Hyper-V"
            ? "Đối chiếu vNIC bằng show interface all và kiểm tra candidate. Nếu khai báo VLAN, dùng vNIC synthetic ở chế độ trunk và đưa tag vào allowed VLAN, khác native VLAN."
            : "Đối chiếu MAC và cổng đang gắn bằng debug show vm-series interfaces all. Kiểm tra virtual wire, zone và virtual router trong candidate. Giữ NIC quản trị ở ánh xạ mặc định.",
          options: [{ value: "reviewed", label: "Đã đối chiếu vNIC" }] },
      ];
    }
    if (ruggedLayout(device)) {
      const examplePort = device.ports.find(({ physical }) => physical)!.name;
      return this.fields.filter(({ key }) => !["aggregate", "vwireConfirmed"].includes(key)).map((field) => {
        if (field.key === "defaults") return {
          ...field, hint: "Đối chiếu candidate và xác nhận cổng Ethernet được chọn đã sẵn sàng. Các cổng fail-open dùng quy trình riêng.",
          options: [{ value: "reviewed", label: "Đã đối chiếu candidate và cổng Ethernet" }],
        };
        if (field.key === "layer3") return {
          ...field, hint: `Một dòng mỗi cổng. Ví dụ ${examplePort} 192.0.2.1/24 trust hoặc ${examplePort} - - cho parent không IP.`,
        };
        if (field.key === "subinterfaces") return {
          ...field, hint: `Một dòng mỗi tag. Ví dụ ${examplePort} 100 198.51.100.1/24 app.`,
        };
        return field;
      });
    }
    return this.fields;
  },
  generate(input, device) {
    const issues: Issue[] = [];
    const cloud = panCloud(device);
    const azure = device.cloudProvider === "Azure";
    const rugged = ruggedLayout(device);
    const supportsNetwork = networkSupported(device);
    const networkCliLimit = "Tài liệu CLI PAN-OS 12.1 liệt kê lệnh set standalone cho Ethernet Layer 3, subinterface 802.1Q, AE/LACP, virtual router và zone trong danh sách lệnh đã loại.";
    const fixed = fixedForCve0331.get(device.version);
    const cveGuidance = fixed && `PAN-OS ${device.version} bị ảnh hưởng bởi CVE-2026-0331. Trước triển khai, đối chiếu advisory và dùng PAN-OS ${fixed} hoặc bản đã vá mới hơn mà model và môi trường hỗ trợ.`;
    const vmPlatform = vmPlatforms.find(({ hypervisor }) => hypervisor === device.hypervisor);
    const removeFactoryVwire = supportsNetwork && !device.hypervisor && !cloud && !rugged && input.platform?.defaults === "removeFactoryVwire";
    const result: PlatformOutput = {
      issues, blocks: [],
      preflight: ["show system info", "show config diff", supportsNetwork ? "show interface all" : "show config candidate",
        ...(device.model === "PA-850" ? ["show system setting ports-9-12-speed"] : []),
        ...((cloud && supportsNetwork) || azure || (device.hypervisor && device.hypervisor !== "Hyper-V") ? ["debug show vm-series interfaces all"] : []),
        ...(azure && supportsNetwork ? ["debug show vm-series system platform-info"] : []),
        ...(cloud && supportsNetwork ? ["show interface management", "show routing route",
          ...(cloud.addressing !== "static" ? ["show dhcp client state all"] : []),
          "configure", ...factoryPorts.map((port) => `show network interface ethernet ${port}`),
          "show network virtual-wire", "show zone", "show network virtual-router", "exit",
        ] : []), ...(rugged && supportsNetwork ? [
          "show virtual-wire all",
          "configure", "show network interface ethernet", "show network virtual-wire", "show zone", "show network virtual-router", "exit",
        ] : []), ...(removeFactoryVwire ? [
        "show virtual-wire all", "show running security-policy",
        "configure",
        "show rulebase security rules rule1", "show network virtual-wire default-vwire",
        "show zone trust", "show zone untrust",
        ...factoryPorts.map((port) => `show network interface ethernet ${port}`),
        "exit",
      ] : [])],
      checks: [
        "Đối chiếu model, sw-version và candidate. Lưu và xuất snapshot qua console/MGT trước thay đổi.",
        ...(cveGuidance ? [cveGuidance] : []),
        "Kiểm tra Device > Setup > Interfaces. Duy trì HTTPS/SSH và đường console đã xác nhận trước khi tắt HTTP/Telnet.",
        "Nếu nhập Syslog Server Profile, xác minh profile thuộc thiết bị và đã gửi log thành công trước khi bật audit.",
        ...(cloud ? [
          `Đối chiếu image, license và loại instance/shape theo tài liệu ${device.cloudProvider}. Profile dành cho standalone với một ${cloud.nic} quản trị riêng và tối đa hai cổng dataplane trong wizard.`,
          `Đối chiếu MAC, IPv4 riêng và subnet của ${cloud.nic} qua ${supportsNetwork || azure ? "debug show vm-series interfaces all" : "candidate và Web UI PAN-OS"} và cấu hình cloud. Giữ nguyên bootstrap, management và ánh xạ ${cloud.nic}.`,
          ...(supportsNetwork ? ["Dùng preflight đối chiếu virtual wire, DHCP/IP, VR và zone trong candidate. Nếu show config diff còn thay đổi ngoài phạm vi, phối hợp xử lý chúng trước khi nạp hoặc commit."]
            : [networkCliLimit, "Cấu hình NIC, zone và định tuyến trên Web UI PAN-OS theo hướng dẫn triển khai cloud."]),
          ...(device.cloudProvider === "AWS" && device.version === patched11_1.version ? [
            "Profile AWS áp dụng sau khi show system info xác nhận PAN-OS 11.1.16-h5. Đối chiếu AMI theo vùng và license. Khi cần, dùng quy trình nâng cấp VM-Series đã kích hoạt hoặc tạo AMI BYOL riêng.",
          ] : []),
          ...(azure && supportsNetwork ? [
            "Azure PAN-OS 11.2.16-h2 áp dụng trên VM standalone đã xác nhận phần cứng ngoài MANA. Nếu VM thuộc diện chuyển MANA, kiểm tra opt-out LegacyVMNVA đã có hiệu lực. Theo Microsoft, Azure public cloud ngừng áp dụng opt-out sau 31/05/2027. MANA cần PAN-OS 12.1.7-h2 trở lên.",
            "Đối chiếu MAC của NIC quản trị và từng dataplane giữa Azure Portal và PAN-OS. Nếu khác ánh xạ hoặc thiết bị đã bootstrap với virtual router/zone khác, xử lý các tham chiếu trước khi nạp.",
            "Mỗi NIC dataplane nhận một IPv4 riêng qua DHCP. Đối chiếu lease với primary private IPv4 trên Azure. Wizard tắt default route từ DHCP trên cả hai NIC. Cấu hình route trên PAN-OS và UDR Azure theo thiết kế.",
            "Nếu thiết bị đã bootstrap, kiểm tra bảng định tuyến hiện tại. Khi dataplane đang phụ thuộc vào default route từ DHCP, đưa tuyến thay thế đã duyệt vào cùng candidate trước khi commit.",
          ] : []),
          device.cloudProvider === "AWS"
            ? "Đối chiếu Security Groups, bảng định tuyến VPC và Source/Destination check theo thiết kế dataplane. Với DHCP, đối chiếu các subnet của ENI trong cùng VR để tránh chồng lấn, kiểm tra lease khớp IPv4 riêng của ENI và kiểm tra default route của VR."
            : device.cloudProvider === "OCI"
              ? "Đối chiếu NSG/security lists, bảng định tuyến VCN và Skip source/destination check theo thiết kế dataplane. Kiểm tra IP tĩnh và prefix trùng với VNIC/subnet đã cấp."
              : device.cloudProvider === "GCP"
                ? "Đối chiếu VPC, subnet, IP forwarding, firewall rules và route của từng NIC. Trước khi dùng dhcp-default, kiểm tra default route tĩnh và DHCP trên mọi member của VR, kể cả cổng ngoài tệp xuất. Đối chiếu lease và route dự phòng với thiết kế."
                : "Đối chiếu VNet, subnet, IP forwarding, NSG và UDR của các NIC. Kiểm tra kích thước VM hỗ trợ đủ NIC và giữ đường quản trị riêng.",
          "Kiểm tra đường đến DNS/NTP nếu nhập giá trị riêng, và đường đến dịch vụ cấp phép qua management trước khi commit.",
        ] : device.hypervisor ? [
          `Đối chiếu license và nền tảng ${vmPlatform?.platform} theo ma trận Palo Alto. Dùng console hypervisor và giữ NIC quản trị ở ánh xạ mặc định.`,
          ...(device.hypervisor === "Hyper-V" ? [
            "Đối chiếu cổng và MAC bằng show interface all và cấu hình vNIC/vSwitch trên Hyper-V. Dùng MAC do hypervisor cấp hoặc chính sách MAC spoofing đã duyệt.",
            "Giới hạn profile 7 cổng dữ liệu. Với subinterface, vNIC phải là synthetic, tắt SR-IOV và chạy trunk. VLAN tag phải thuộc danh sách cho phép và khác native VLAN.",
          ] : ["Đối chiếu MAC, PCI-ID và mạng ảo của từng NIC qua debug show vm-series interfaces all. Với VLAN, xác nhận tag đi tới được VM."]),
          "Chỉ cấu hình cổng đang gắn và đã đối chiếu các tham chiếu virtual wire, zone và virtual router trong candidate.",
        ] : !supportsNetwork ? [
          networkCliLimit,
          "Dùng Web UI để đối chiếu Ethernet, virtual wire, zone và Security policy đang tham chiếu trước khi đổi vai trò cổng. Cấu hình Layer 3, VLAN tag và gán virtual router/zone theo thiết kế đã duyệt.",
          "Nếu tái sử dụng ethernet1/1–2, rà soát virtual wire và policy xuất xưởng theo hướng dẫn của Palo Alto trước khi tháo các tham chiếu trong Web UI.",
        ] : rugged ? [
          `Đối chiếu candidate, virtual wire và cổng đã sẵn sàng bằng show interface all. Cổng fail-open ${rugged.failOpen.map((port) => `ethernet1/${port}`).join(", ")} và thiết lập cellular dùng quy trình riêng.`,
        ] : removeFactoryVwire ? [
          "Dùng lệnh chỉ đọc trong 00-preflight-readonly.txt. Xác nhận candidate sạch, chỉ có cấu hình virtual wire xuất xưởng trên ethernet1/1 và ethernet1/2, hai zone chưa được dùng ở chỗ khác, cáp dữ liệu rời và ZTP đã xử lý.",
          "Nạp 00-factory-cleanup.cli vào candidate trước. Xem show config diff và chạy validate full. Thực hiện commit bước dọn qua quy trình bàn giao trước khi nạp cấu hình mạng mới. Dừng khi có lỗi hoặc khác với cấu hình xuất xưởng.",
        ] : [
          "Nếu giữ virtual wire, dùng cổng đã sẵn sàng ngoài virtual wire. Với cổng từng dùng ZTP, xác nhận đã hoàn tất thiết lập trước khi dùng lại.",
        ]),
        ...(device.ports.some(({ name }) => name === "ethernet1/35") ? [
          "Các cổng ethernet1/35 và ethernet1/36 chạy native. Đối chiếu breakout, FEC và transceiver hai đầu trước khi dùng.",
        ] : []),
        ...(device.model === "PA-850" ? [
          "Đối chiếu nhóm cổng 9–12 bằng show system setting ports-9-12-speed. Cả nhóm dùng chung chế độ SFP 1G hoặc SFP+ 10G. Nếu ghép với cổng chỉ chạy 1G, xác nhận nhóm 9–12 đang ở chế độ SFP.",
        ] : []),
        ...(device.ports.some(({ name }) => name === "ethernet1/41") ? [
          "Các cổng SFP 9–20 có thể được gán lại thành HA1. Kiểm tra vai trò thực tế trước khi dùng làm dataplane. Đối chiếu RS-FEC đầu xa khi dùng SFP28 25G trên cổng 21–24. Phạm vi CLI đến ethernet1/24.",
        ] : []),
        ...(supportsNetwork ? [
          device.hypervisor || cloud || rugged
            ? "CLI mạng này dành cho candidate của firewall standalone, một VSYS, virtual router truyền thống. Đối chiếu zone, VR và Security/NAT policy."
            : "CLI mạng này dành cho candidate của firewall standalone, một VSYS, virtual router truyền thống. Đối chiếu zone, VR, LACP peer, tốc độ và duplex đồng nhất của member, cùng Security/NAT policy trong hồ sơ triển khai.",
          "Nếu nhiều interface Layer 3 dùng cùng zone, rule intrazone-default cho phép lưu lượng nội zone chưa khớp rule khác. Xác nhận yêu cầu phân đoạn và Security policy trước khi commit.",
        ] : []),
        "Sau khi nhập từng tệp, xem show config diff ở operational mode. Chạy validate full trong configuration mode và review trước khi quyết định commit riêng.",
        cloud && supportsNetwork ? "Sau khi áp dụng, đối chiếu show interface all, show routing route và HTTPS/SSH qua NIC quản trị. Kiểm tra luồng qua dataplane với Security/NAT policy đã duyệt."
          : device.hypervisor ? "Sau khi áp dụng, đối chiếu show interface all và kiểm tra HTTPS/SSH qua NIC quản trị."
          : rugged && supportsNetwork ? "Sau khi triển khai có phê duyệt, kiểm tra show interface all, VLAN tag và luồng qua các zone theo Security policy."
          : supportsNetwork
          ? "Sau khi triển khai có phê duyệt, kiểm tra show interface all, show lacp aggregate-ethernet all nếu dùng AE và show ntp nếu cấu hình NTP."
          : "Sau khi áp dụng baseline đã review, kiểm tra HTTPS/SSH qua cổng MGT và đối chiếu DNS/NTP nếu đã cấu hình.",
      ],
    };
    const report = (section: "baseline" | "interfaces"): Report => (key, message, line) =>
      issues.push({ path: key === "hostname" ? "device.hostname" : `platform.${key}`,
        message: line === undefined ? message : `Dòng ${line}: ${message}`, section, severity: "error",
        ...(line !== undefined ? { line } : {}) });
    const system = renderPanosBaseline(input, device, report("baseline"));
    result.controls = baselineControlStatus(system.controls, issues.length === 0);
    if (!supportsNetwork) {
      result.controls.push({
        id: "pan12Network", code: "PAN-08", label: "Mạng PAN-OS 12.1", group: "PAN-OS · Thiết lập mạng",
        value: "Cấu hình Ethernet Layer 3, VLAN, virtual router và zone qua Web UI", status: "manual",
        source: "Palo Alto Networks", criterion: "Đối chiếu cấu hình mạng và virtual wire trong candidate",
        evidence: networkCliLimit, url: pan12RemovedSet,
      });
    }
    if (issues.length === 0) {
      result.blocks.push({ title: "PAN-OS · Baseline quản trị", cli: panosCandidate(system.commands), file: "01-baseline.cli" });
    }
    const networkIssues = report("interfaces");
    let networkDesignValid = true;
    const network = supportsNetwork ? renderPanosInterfaces(input, device, (key, message, line, requiresVerification) => {
      if (!requiresVerification) networkDesignValid = false;
      networkIssues(key, message, line);
    }) : [];
    if (removeFactoryVwire && input.platform?.vwireConfirmed !== "yes") {
      report("interfaces")("vwireConfirmed", "Xác nhận đúng candidate xuất xưởng, các tham chiếu và bản sao lưu trước khi xuất tệp dọn virtual wire.");
    }
    if (!supportsNetwork) {
      for (const key of ["layer3", "aggregate", "subinterfaces", "defaults", "vwireConfirmed", "virtualRouter", "azureNicReviewed"]) {
        if (input.platform?.[key]?.trim()) {
          report("interfaces")(key, "PAN-OS 12.1.10-h4 xuất baseline quản trị. Dùng Web UI cho cấu hình mạng và xử lý virtual wire.");
        }
      }
    }
    const networkReady = validHostname(input.device.hostname) && !issues.some(({ section }) => section === "interfaces");
    if (removeFactoryVwire && networkReady) {
      result.blocks.unshift({ title: "PAN-OS · Dọn virtual wire xuất xưởng", cli: panosCandidate(panosFactoryVirtualWireCommands), file: "00-factory-cleanup.cli" });
    }
    if (network.length) {
      const block = { title: device.hypervisor || cloud ? "PAN-OS · vNIC Layer 3 và zone" : "PAN-OS · Interface L3, AE, zone",
        cli: panosCandidate(network), file: "02-interfaces.cli" as const };
      if (networkDesignValid && validHostname(input.device.hostname)) result.previewBlocks = [block];
      if (networkReady) result.blocks.push(block);
    }
    if (cveGuidance) issues.push({ path: "device.version", section: "device", severity: "warning", message: cveGuidance });
    return result;
  },
};
