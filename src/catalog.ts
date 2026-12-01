import { forti200gLegacyRelease } from "./forti200gBranch.ts";
import type { DeviceCatalogEntry, DeviceInput, Port } from "./model.ts";
import { adapters } from "./platforms/index.ts";
import { sources } from "./sources.ts";

function dataPorts(prefix: string, first: number, last: number, media: string, role: string, note?: string): Port[] {
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const number = first + index;
    return {
      name: `${prefix}${number}`,
      label: `${prefix === "x" ? "X" : ""}${number}`,
      media, role, note, physical: true, vlan: true, lacp: true,
      verification: "Tên CLI theo Fortinet · khả năng LACP theo điều kiện FortiOS",
    };
  });
}

const fg201g: DeviceCatalogEntry = {
  vendor: "fortinet",
  model: "FG-201G",
  product: "FortiGate 201G",
  version: "7.6.7",
  build: "3704",
  os: "FortiOS",
  fortios: {
    logStorage: "disk", lanCandidates: ["port3", "port4", "port5", "port6", "port7", "port8"],
    ztpPorts: ["port1", "port2"], fortilinkCandidates: ["x1", "x2"],
  },
  ports: [
    ...dataPorts("port", 1, 2, "1 GbE RJ45", "ZTP xuất xưởng", "Build 3704 cấu hình DHCP client trên cổng này khi xuất xưởng."),
    ...dataPorts("port", 3, 8, "1 GbE RJ45", "Cổng switch", "Kiểm tra membership của switch mặc định trước khi dùng."),
    ...dataPorts("port", 9, 16, "Tối đa 5 GbE RJ45", "Data"),
    ...dataPorts("port", 17, 20, "1 GbE SFP", "Data"),
    ...dataPorts("x", 1, 2, "1/10 GbE SFP/SFP+", "FortiLink / data", "Kiểm tra cấu hình và membership FortiLink trước khi dùng."),
    ...dataPorts("x", 3, 8, "1/10 GbE SFP/SFP+", "Data", "Kiểm tra membership FortiLink trước khi dùng."),
    ...[{ name: "mgmt", label: "MGMT", role: "Quản trị riêng" }, { name: "ha", label: "HA", role: "HA riêng" }].map(
      (port): Port => ({
        ...port, media: "1 GbE RJ45", physical: false, vlan: false, lacp: false, cliNameVerified: false,
        verification: "Nhãn và vai trò đã xác minh · tên CLI chưa xác minh cho SKU",
        note: "Dành riêng. Không xuất lệnh cho cổng này.",
      }),
    ),
  ],
  reservedNames: ["any", "root", "fortilink", "internal", "lan", "wan1", "wan2", "ssl.root", "naf.root", "l2t.root", "modem"],
  sources: [sources.release, sources.factoryChanges, sources.hardware, sources.qsg, sources.datasheet, sources.interface, sources.aggregation, sources.vlan],
};

const fortiReleases = [
  { version: "7.6.7", build: "3704", ztp20xg: true },
  { version: "7.6.8", build: "3744", ztp20xg: true },
  { version: "7.6.6", build: "3652", ztp20xg: false },
  { version: "7.4.12", build: "2902", ztp20xg: false },
  { version: "8.0.0", build: "0167", ztp20xg: false },
];

function releaseSources(version: string, build: string) {
  return [{ label: `FortiOS ${version} build ${build} · Supported models`, url: sources.release.url.replace("/7.6.7/", `/${version}/`) }];
}

function fortiVersionSources(entries: typeof fg201g.sources, version: string) {
  return entries.map((source) => ({
    label: source.label.replace("7.6.7", version),
    url: source.url.replace("/7.6.7/", `/${version}/`),
  }));
}

const forti200g = [...fortiReleases, { ...forti200gLegacyRelease, ztp20xg: false }].flatMap(({ version, build, ztp20xg }) =>
  ["FG-201G", "FG-200G"].map((model): DeviceCatalogEntry => {
    const legacyBranch = build === forti200gLegacyRelease.build;
    const checkDhcp = version === "8.0.0" || legacyBranch;
    return {
      ...fg201g, model, product: `FortiGate ${model.slice(3)}`, version, build,
      fortios: {
        ...fg201g.fortios!,
        logStorage: model === "FG-201G" ? "disk" : "memory",
        ztpPorts: ztp20xg ? ["port1", "port2"] : [],
        checkDhcpPorts: checkDhcp ? ["port1", "port2"] : undefined,
        lanCandidates: ztp20xg ? fg201g.fortios!.lanCandidates : ["port1", "port2", ...fg201g.fortios!.lanCandidates],
      },
      ports: fg201g.ports.map((port) =>
        port.name === "port1" || port.name === "port2"
          ? checkDhcp
            ? { ...port, role: "Data", note: "Đối chiếu membership LAN switch và chế độ DHCP client trên thiết bị." }
            : ztp20xg
            ? { ...port, note: "Đối chiếu DHCP client cho ZTP và điều kiện của cổng trước khi dùng." }
            : { ...port, role: "Cổng switch", note: "Kiểm tra membership của switch mặc định trước khi dùng." }
          : port,
      ),
      sources: [
        ...releaseSources(version, build),
        ...(ztp20xg ? [sources.factoryChanges] : []),
        ...fortiVersionSources(fg201g.sources.filter((source) =>
          source !== sources.release && source !== sources.factoryChanges && !(legacyBranch && source === sources.hardware)), version),
        ...(legacyBranch ? [sources.hardware] : []),
      ],
    };
  }),
);

const desktopFamilies = [
  { models: ["FG-60F", "FG-61F"], ports: 5, dmz: true, sharedWan: false, hardware: "758378", datasheet: "fortigate-fortiwifi-60f-series.pdf" },
  { models: ["FG-70F", "FG-71F"], ports: 5, dmz: true, sharedWan: false, hardware: "749156", datasheet: "fortigate-70f-series.pdf" },
  { models: ["FG-80F", "FG-81F"], ports: 6, dmz: false, sharedWan: true, hardware: "300792", datasheet: "fortigate-fortiwifi-80f-series.pdf" },
];

const fortiDesktop = fortiReleases.flatMap(({ version, build }) =>
  desktopFamilies.flatMap((family) => family.models.map((model, index): DeviceCatalogEntry => {
    const lan = dataPorts("internal", 1, family.ports, "1 GbE RJ45", "Cổng switch", "Kiểm tra membership của switch mặc định.");
    const otherNames = ["a", "b", ...(family.dmz ? ["dmz"] : []), "wan1", "wan2"];
    const otherPorts: Port[] = otherNames.map((name) => {
      const wan = name.startsWith("wan");
      const fortilink = name === "a" || name === "b";
      return {
        name, label: name.toUpperCase(), media: wan && family.sharedWan ? "1 GbE RJ45/SFP dùng chung" : "1 GbE RJ45",
        role: fortilink ? "FortiLink / data" : wan ? "WAN" : "DMZ",
        physical: true, vlan: true, lacp: fortilink,
        verification: "Tên CLI theo Fortinet · kiểm tra cấu hình xuất xưởng",
        note: wan ? "Kiểm tra DHCP, SD-WAN và các tham chiếu xuất xưởng. Wizard chưa hỗ trợ dùng WAN làm LACP trên dòng này."
          : fortilink ? undefined : "Kiểm tra địa chỉ và tham chiếu xuất xưởng. Wizard chưa hỗ trợ dùng DMZ làm LACP trên dòng này.",
      };
    });
    return {
      vendor: "fortinet", model, version, build, os: "FortiOS", product: `FortiGate ${model.slice(3)}`,
      ports: [...lan, ...otherPorts], reservedNames: fg201g.reservedNames,
      fortios: { logStorage: index === 1 ? "disk" : "memory",
        lanCandidates: lan.map(({ name }) => name), ztpPorts: [], fortilinkCandidates: ["a", "b"] },
      sources: [
        ...releaseSources(version, build),
        { label: `${model} · Fast path và danh sách tên cổng`, url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/${family.hardware}` },
        { label: `${model} · Data Sheet`, url: `https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/${family.datasheet}` },
        ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
      ],
    };
  })),
);

const reservedPorts = fg201g.ports.filter(({ name }) => name === "ha" || name === "mgmt");
const compactFortiFamilies = [
  { models: ["30G", "31G"], architecture: "440669", prefix: "lan", count: 2, fortilink: ["a"], wan: ["wan"] },
  { models: ["40F"], architecture: "965349", prefix: "lan", count: 3, fortilink: ["a"], wan: ["wan"] },
  { models: ["50G", "51G"], architecture: "201529", prefix: "lan", count: 3, fortilink: ["a"], wan: ["wan"] },
  { models: ["70G", "71G"], architecture: "218161", prefix: "port", count: 6, fortilink: ["a", "b"], wan: ["wan1", "wan2"] },
];
const fortiCompact = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) =>
  compactFortiFamilies.flatMap(({ models, architecture, prefix, count, fortilink, wan }) => {
    if ((version === "7.2.13" && models[0] !== "40F") || (version === "7.6.6" && models[0] === "30G")) return [];
    const lan = dataPorts(prefix, 1, count, "1 GbE RJ45", "Cổng switch", "Đối chiếu membership của LAN switch.");
    const ports: Port[] = [...lan, ...[...fortilink, ...wan].map((name): Port => {
      const link = fortilink.includes(name);
      return { name, label: name.toUpperCase(), media: "1 GbE RJ45", role: link ? "FortiLink / data" : "WAN",
        physical: true, vlan: true, lacp: link, verification: "Tên CLI theo Fortinet · kiểm tra cấu hình xuất xưởng",
        note: link ? undefined : "Đối chiếu DHCP, SD-WAN và các tham chiếu xuất xưởng." };
    })];
    return models.map((model, index): DeviceCatalogEntry => ({
      vendor: "fortinet", model: `FG-${model}`, product: `FortiGate ${model}`, version, build, os: "FortiOS",
      ports, reservedNames: fg201g.reservedNames,
      fortios: { logStorage: index === 1 ? "disk" : "memory", lanCandidates: lan.map(({ name }) => name),
        ztpPorts: [], checkDhcpPorts: prefix === "port" ? ["port1", "port2"] : undefined, fortilinkCandidates: fortilink },
      sources: [
        ...releaseSources(version, build),
        { label: `${model} · Sơ đồ và tên CLI`, url: models[0] === "30G"
          ? "https://docs.fortinet.com/document/fortigate/7.2.8/hardware-acceleration/440669/fortigate-30g-fast-path-architecture"
          : `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/${architecture}` },
        ...(models[0] === "30G" ? [{ label: "Fortinet · Datasheet 30G/31G", url: "https://www.fortinet.com/resources/data-sheets/fortigate-fortiwifi-30g-series" }] : []),
        { label: "Fortinet · Danh mục model và phiên bản có lưu trữ", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/og-secure-sdwan.pdf" },
        ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
      ],
    }));
  }),
);

const fortiRackG = [
  { model: "400G", storage: false, architecture: "258495", versions: [{ version: "7.6.8", build: "3744" }] },
  { model: "401G", storage: true, architecture: "258495", versions: [{ version: "7.6.8", build: "3744" }] },
  { model: "700G", storage: false, architecture: "336816", versions: [{ version: "7.6.8", build: "3744" }, { version: "8.0.0", build: "0167" }] },
  { model: "701G", storage: true, architecture: "336816", versions: [{ version: "7.6.8", build: "3744" }, { version: "8.0.0", build: "0167" }] },
].flatMap(({ model, storage, architecture, versions }) => versions.map(({ version, build }): DeviceCatalogEntry => {
  const is700Series = architecture === "336816";
  const fortilinkCandidates = is700Series ? ["x1", "x2", "x3", "x4"] : ["x1", "x2"];
  const wan = dataPorts("wan", 1, 2, "Tối đa 5 GbE RJ45", "WAN", "Đối chiếu DHCP, SD-WAN và các tham chiếu xuất xưởng.")
    .map((port) => ({ ...port, lacp: false }));
  const data = [
    ...dataPorts("lan", 1, 6, "Tối đa 5 GbE RJ45", "Data"),
    ...dataPorts("lan", 7, 22, "1 GbE SFP", "Data"),
    ...dataPorts("x", 1, 2, "1/10 GbE SFP/SFP+", "FortiLink / data"),
    ...dataPorts("x", 3, 4, "1/10 GbE SFP/SFP+", is700Series ? "Data · kiểm tra FortiLink" : "Data"),
    ...dataPorts("x", 5, 8, "10/25 GbE SFP+/SFP28", "Data"),
  ];
  return {
    vendor: "fortinet", model: `FG-${model}`, product: `FortiGate ${model}`, version, build, os: "FortiOS",
    ports: [...data, ...wan, ...reservedPorts.map((port) => port.name === "ha" ? { ...port, media: "Tối đa 2.5 GbE RJ45" } : port)],
    reservedNames: fg201g.reservedNames,
    fortios: { logStorage: storage ? "disk" : "memory", lanCandidates: data.map(({ name }) => name),
      ztpPorts: [], checkDhcpPorts: ["lan1", "lan2"], fortilinkCandidates },
    sources: [
      ...releaseSources(version, build),
      { label: `${model} · Fast path và tên CLI`, url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/${architecture}` },
      { label: "Fortinet · Sơ đồ phần cứng và lưu trữ", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/Fortinet_Product_Matrix.pdf" },
      ...(is700Series ? [
        { label: "700G Series · Nhãn cổng FortiLink", url: "https://docs.fortinet.com/document/fortigate/hardware/fortigate-700g-series-quickstart-guide" },
        { label: "Fortinet · 701G và SSD", url: "https://support.fortinet.com.cn/attachments/product_hardware_specification/hardware_specification#fortigate-700g" },
        { label: "Fortinet · CSB-260817-1 và đối chiếu SMC", url: "https://community.fortinet.com/fortigate-3/unexpected-reboot-on-fortigate-700-701g-series-due-to-ipmc-monitor-warning-229967" },
      ] : []),
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  };
}));

const forti200eData = [
  ...dataPorts("port", 1, 8, "10/100/1000 RJ45", "Data · NP6Lite 1"),
  ...dataPorts("port", 9, 10, "1 GbE RJ45", "Data · NP6Lite 0"),
  ...dataPorts("port", 11, 14, "10/100/1000 RJ45", "Data · NP6Lite 0"),
  ...dataPorts("port", 15, 18, "1 GbE SFP", "Data · NP6Lite 0"),
];
const forti200eCandidates = forti200eData.map(({ name }) => name);
const forti200e = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) =>
  ["200E", "201E"].map((model): DeviceCatalogEntry => ({
    vendor: "fortinet", model: `FG-${model}`, product: `FortiGate ${model}`, version, build, os: "FortiOS",
    ports: [...forti200eData, ...dataPorts("wan", 1, 2, "1 GbE RJ45", "WAN · NP6Lite 1")
      .map((port) => ({ ...port, lacp: false, note: "Đối chiếu DHCP, SD-WAN và các tham chiếu xuất xưởng." })), ...reservedPorts],
    reservedNames: fg201g.reservedNames,
    fortios: {
      logStorage: model === "201E" ? "disk" : "memory", lanCandidates: forti200eCandidates, ztpPorts: [],
      checkDhcpPorts: forti200eCandidates, fortilinkCandidates: forti200eCandidates,
      lacpOffloadGroups: [forti200eCandidates.slice(0, 8), forti200eCandidates.slice(8)],
    },
    sources: [
      ...releaseSources(version, build),
      { label: "200E/201E · Tên CLI và hai nhóm NP6Lite", url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/854455` },
      { label: "200E/201E · Sơ đồ cổng và SSD", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/FortiGate_200E_Series.pdf" },
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  })),
);

const rackFamilies = [
  { models: ["100F", "101F"], architecture: "47902/fortigate-100f-and-101f-fast-path-architecture", fortilink: [1, 2] },
  { models: ["400F", "401F"], architecture: "785717/fortigate-400f-and-401f-fast-path-architecture", fortilink: [1, 2], ullMedia: "10 GbE SFP+ ULL" },
  { models: ["200F", "201F"], architecture: "336140/fortigate-200f-and-201f-fast-path-architecture", fortilink: [3, 4] },
  { models: ["600F", "601F"], architecture: "589036/fortigate-600f-and-601f-fast-path-architecture", fortilink: [1, 2], ullMedia: "10/25 GbE SFP+/SFP28 ULL" },
  { models: ["900G", "901G"], architecture: "56929/fortigate-900g-and-901g-fast-path-architecture", fortilink: [1, 2], ullMedia: "10/25 GbE SFP+/SFP28 ULL" },
];
const fortiRack = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) =>
  rackFamilies.flatMap(({ models, architecture, fortilink, ullMedia }) => {
    const series = models[0];
    if (version === "7.2.13" && (series === "600F" || series === "900G")) return [];
    const small = series === "100F";
    const copper = dataPorts("port", 1, small ? 12 : 16, "1 GbE RJ45", "Data");
    const sfp = dataPorts("port", small ? 13 : 17, small ? 16 : 24, "1 GbE SFP", "Data");
    const shared = small ? dataPorts("port", 17, 20, "1 GbE RJ45/SFP dùng chung", "Data", "Mỗi cặp RJ45/SFP dùng chung một tên CLI.") : [];
    const fortilinkCandidates = fortilink.map((number) => `x${number}`);
    const optical = dataPorts("x", 1, small ? 2 : 4, small || series === "200F" ? "10 GbE SFP+" : "1/10 GbE SFP/SFP+", "Data")
      .map((port) => fortilinkCandidates.includes(port.name) ? { ...port, role: "FortiLink / data" } : port);
    const ull = ullMedia ? dataPorts("x", 5, 8, ullMedia, "ULL").map((port) => ({
      ...port, physical: false, vlan: false, lacp: false, note: "Cổng ULL bypass ISF. Wizard chưa xuất CLI cho nhóm này.",
    })) : [];
    const dedicated = small ? [
      ...reservedPorts.filter(({ name }) => name === "mgmt"),
      ...["ha1", "ha2"].map((name): Port => ({
        name, label: name.toUpperCase(), role: "HA riêng", media: "1 GbE RJ45", physical: false, vlan: false, lacp: false,
        verification: "Fortinet Hardware Acceleration", note: "Dành riêng cho HA.",
      })),
    ] : reservedPorts.map((port) => series === "900G" && port.name === "ha" ? { ...port, media: "Tối đa 2.5 GbE RJ45" } : port);
    const wanDmz = small ? ["dmz", "wan1", "wan2"].map((name): Port => ({
      name, label: name.toUpperCase(), role: name === "dmz" ? "DMZ" : "WAN", media: "1 GbE RJ45",
      physical: true, vlan: true, lacp: false, verification: "Fortinet Hardware Acceleration",
      note: "Đối chiếu địa chỉ và tham chiếu xuất xưởng. WAN cần kiểm tra DHCP và SD-WAN.",
    })) : [];
    return models.map((model, index): DeviceCatalogEntry => ({
      vendor: "fortinet", model: `FG-${model}`, version, build, os: "FortiOS", product: `FortiGate ${model}`,
      ports: [...copper, ...sfp, ...shared, ...optical, ...ull, ...wanDmz, ...dedicated],
      reservedNames: fg201g.reservedNames,
      fortios: {
        logStorage: index === 1 ? "disk" : "memory",
        lanCandidates: [...copper, ...sfp, ...shared, ...optical].map(({ name }) => name),
        ztpPorts: [], checkDhcpPorts: small ? [] : ["port1", "port2"],
        fortilinkCandidates,
      },
      sources: [
        ...releaseSources(version, build),
        { label: `${model} · Fast path và tên cổng`, url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/${architecture}` },
        { label: `${model} · Data Sheet`, url: `https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-${series.toLowerCase()}-series.pdf` },
        ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
      ],
    }));
  }),
);

const forti1000fData = [
  ...dataPorts("port", 1, 8, "100M/1/2.5/5/10 GbE RJ45", "Data", "Đối chiếu tốc độ RJ45 với thiết bị đầu xa."),
  ...dataPorts("port", 9, 24, "1/10 GbE SFP/SFP+", "Data"),
  ...dataPorts("port", 25, 28, "1/10/25 GbE SFP/SFP+/SFP28", "Data", "Đối chiếu tốc độ nhóm port25–port28 trước khi dùng."),
  ...dataPorts("port", 29, 32, "1/10/25 GbE SFP/SFP+/SFP28", "Data", "Đối chiếu tốc độ nhóm port29–port32 trước khi dùng."),
];
const forti1000fCandidates = forti1000fData.map(({ name }) => name);
const forti1000f = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) =>
  ["1000F", "1001F"].map((model): DeviceCatalogEntry => ({
    vendor: "fortinet", model: `FG-${model}`, version, build, os: "FortiOS", product: `FortiGate ${model}`,
    ports: [
      ...forti1000fData,
      ...dataPorts("port", 33, 34, "40/100 GbE QSFP+/QSFP28", "Data · có breakout").map((port) => ({
        ...port, physical: false, vlan: false, lacp: false,
        note: "Kiểm tra chế độ native hoặc breakout. Cấu hình nhóm này theo quy trình riêng.",
      })),
      ...reservedPorts.map((port) => ({ ...port, media: port.name === "ha" ? "1/2.5 GbE RJ45" : "1 GbE RJ45" })),
    ],
    reservedNames: fg201g.reservedNames,
    fortios: {
      logStorage: model === "1001F" ? "disk" : "memory",
      // Factory memberships and DHCP client state are supplied from the console preflight.
      lanCandidates: forti1000fCandidates, ztpPorts: [], checkDhcpPorts: forti1000fCandidates, fortilinkCandidates: forti1000fCandidates,
    },
    sources: [
      ...releaseSources(version, build),
      { label: "1000F Series · Tên CLI, nhóm tốc độ và breakout", url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/658772` },
      { label: "1000F Series · CLI virtual-switch", url: `https://docs.fortinet.com/document/fortigate/${version}/cli-reference/101854390/config-system-virtual-switch` },
      { label: "1000F Series · Sơ đồ cổng và lưu trữ", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-1000f-series.pdf" },
      { label: "1000F Series · Quickstart Guide", url: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/eb96506e-920c-11ed-8e6d-fa163e15d75b/FG-1000F-Series-QSG.pdf" },
      { label: "Fortinet · Cổng Ethernet dùng được cho FortiLink", url: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortilink-guide/173260" },
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  })),
);

const forti1800fData = [
  ...dataPorts("port", 1, 16, "10/100/1000 RJ45", "Data"),
  ...dataPorts("port", 17, 24, "1 GbE SFP", "Data"),
  ...[25, 29, 33].flatMap((first) => dataPorts("port", first, first + 3, "1/10/25 GbE SFP/SFP+/SFP28", "Data",
    `Đối chiếu tốc độ, media và FEC của nhóm port${first}–port${first + 3}.`)),
];
const forti1800fCandidates = forti1800fData.map(({ name }) => name);
const forti1800f = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) =>
  ["1800F", "1801F"].map((model): DeviceCatalogEntry => ({
    vendor: "fortinet", model: `FG-${model}`, version, build, os: "FortiOS", product: `FortiGate ${model}`,
    ports: [
      ...forti1800fData,
      ...dataPorts("port", 37, 40, "40/100 GbE QSFP+/QSFP28", "Data · có breakout").map((port) => ({
        ...port, physical: false, vlan: false, lacp: false,
        note: "Đối chiếu cổng native hoặc breakout theo thiết kế.",
      })),
      ...reservedPorts.flatMap((port) => [1, 2].map((number) => ({ ...port, name: `${port.name}${number}`, label: `${port.label}${number}`,
        media: port.name === "ha" ? "10 GbE SFP+" : "1 GbE RJ45" }))),
    ],
    reservedNames: fg201g.reservedNames,
    fortios: { logStorage: model === "1801F" ? "disk" : "memory", lanCandidates: forti1800fCandidates, ztpPorts: [],
      checkDhcpPorts: forti1800fCandidates, fortilinkCandidates: forti1800fCandidates },
    sources: [
      ...releaseSources(version, build),
      { label: "1800F/1801F · Tên CLI, nhóm tốc độ, FEC và breakout", url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/403769` },
      { label: "1800F/1801F · Sơ đồ cổng và SSD", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-1800f-series.pdf" },
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  })),
);

const forti2600f = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) => {
  const data = [
    ...dataPorts("port", 1, 16, version === "7.2.13" ? "1/10 GbE RJ45" : "1/2.5/5/10 GbE RJ45", "Data"),
    ...[17, 21, 25, 29].flatMap((first) => dataPorts("port", first, first + 3, "1/10/25 GbE SFP/SFP+/SFP28", "Data",
      `Đối chiếu tốc độ, media và FEC của nhóm port${first}–port${first + 3}.`)),
  ];
  const candidates = data.map(({ name }) => name);
  return ["2600F", "2601F"].map((model): DeviceCatalogEntry => ({
    vendor: "fortinet", model: `FG-${model}`, version, build, os: "FortiOS", product: `FortiGate ${model}`,
    ports: [...data,
      ...dataPorts("port", 33, 36, "40/100 GbE QSFP+/QSFP28", "Data · có breakout").map((port) => ({
        ...port, physical: false, vlan: false, lacp: false, note: "Đối chiếu cổng native hoặc breakout theo thiết kế.",
      })),
      ...reservedPorts.flatMap((port) => [1, 2].map((number) => ({ ...port, name: `${port.name}${number}`, label: `${port.label}${number}`,
        media: port.name === "ha" ? "10 GbE SFP+" : "1 GbE RJ45" }))),
    ],
    reservedNames: fg201g.reservedNames,
    fortios: { logStorage: model === "2601F" ? "disk" : "memory", lanCandidates: candidates, ztpPorts: [],
      checkDhcpPorts: candidates, fortilinkCandidates: candidates },
    sources: [
      ...releaseSources(version, build),
      { label: "2600F/2601F · Tên CLI, nhóm tốc độ và breakout", url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/205818` },
      { label: "2600F/2601F · Sơ đồ cổng và SSD", url: "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-2600f-series.pdf" },
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  }));
});

const forti120g = [...fortiReleases, { version: "7.2.13", build: "1762" }].flatMap(({ version, build }) => ["FG-120G", "FG-121G"].map((model): DeviceCatalogEntry => {
  const copper = dataPorts("port", 1, 16, "1 GbE RJ45", "Data", "Đối chiếu membership LAN switch mặc định.");
  const sfp = version === "7.2.13" ? dataPorts("port", 17, 24, "1 GbE SFP", "Data")
    : dataPorts("port", 17, 24, "100M/1 GbE SFP", "Data", "100 Mbps cần transceiver SGMII phù hợp.");
  const optical = dataPorts("x", 1, 4, "10 GbE SFP+", "FortiLink / data", "Đối chiếu membership FortiLink.");
  const dedicated = reservedPorts.map((port) => ({ ...port, cliNameVerified: undefined,
    verification: "Tên CLI theo Fortinet · cổng riêng",
    note: port.name === "ha" ? "Cổng heartbeat HA riêng." : "Dành riêng cho quản trị OOB.",
  }));
  const hardwareRelease = version === "7.2.13" ? "7.2.11" : version;
  return {
    vendor: "fortinet", model, version, build, os: "FortiOS", product: `FortiGate ${model.slice(3)}`,
    ports: [...copper, ...sfp, ...optical, ...dedicated], reservedNames: fg201g.reservedNames,
    fortios: {
      logStorage: model === "FG-121G" ? "disk" : "memory",
      lanCandidates: copper.map(({ name }) => name), ztpPorts: [],
      checkDhcpPorts: ["port1", "port2"], fortilinkCandidates: optical.map(({ name }) => name),
    },
    sources: [
      ...releaseSources(version, build),
      { label: `${model} · Fast path và tên cổng`, url: `https://docs.fortinet.com/document/fortigate/${hardwareRelease}/hardware-acceleration/221839/fortigate-120g-and-121g-fast-path-architecture` },
      { label: "FortiGate 120G Series · QuickStart", url: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/f9fb064a-a672-11ee-8673-fa163e15d75b/FG-120G-QSG.pdf" },
      { label: "Fortinet · CLI HA và lỗi 1056138 đã xử lý", url: "https://community.fortinet.com/fortigate-3/technical-tip-ha-issues-after-upgrade-to-v7-2-9-for-fortigate-120g-121g-182279" },
      ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
    ],
  };
}));

const forti90g = fortiReleases.flatMap(({ version, build }) => ["FG-90G", "FG-91G"].flatMap((model) =>
  ["Rev1", "Rev2"].map((hardwareRevision): DeviceCatalogEntry => {
    const rev2 = hardwareRevision === "Rev2";
    const lan = dataPorts("port", 1, 6, "1 GbE RJ45", "Cổng switch", "Đối chiếu membership LAN switch.");
    const optical = rev2 ? ["x1", "x2"] : ["wan1", "wan2"];
    const otherPorts = ["a", "b", ...optical].map((name): Port => {
      const copper = name === "a" || name === "b";
      return {
        name, label: name.toUpperCase(),
        media: copper ? "1 GbE RJ45" : "Tối đa 10 GbE RJ45/SFP+ dùng chung",
        role: copper === rev2 ? "Data / WAN" : "FortiLink / data",
        physical: true, vlan: true, lacp: rev2 || copper,
        verification: `Tên CLI theo Fortinet · ${hardwareRevision}`,
        note: "Đối chiếu DHCP, SD-WAN và các tham chiếu trước khi dùng lại.",
      };
    });
    return {
      vendor: "fortinet", model, version, build, os: "FortiOS", hardwareRevision, product: `FortiGate ${model.slice(3)}`,
      ports: [...lan, ...otherPorts], reservedNames: fg201g.reservedNames,
      fortios: {
        logStorage: model === "FG-91G" ? "disk" : "memory",
        lanCandidates: lan.map(({ name }) => name), ztpPorts: [],
        checkDhcpPorts: rev2 ? ["a", "b", "x2"] : [],
        fortilinkCandidates: rev2 ? optical : ["a", "b"],
      },
      sources: [
        ...releaseSources(version, build),
        { label: "Fortinet · Board ID, revision và tên CLI", url: "https://community.fortinet.com/fortigate-3/troubleshooting-tip-ha-out-of-sync-in-fortigate-90g-and-91g-due-to-hardware-revision-generation-incompatibility-215989" },
        { label: "Fortinet · DHCP client và ZTP theo revision", url: "https://community.fortinet.com/fortigate-3/technical-tip-out-of-box-dhcp-client-interfaces-for-fortigate-90g-and-91g-affects-ztp-deployments-229078" },
        { label: "Fortinet · Fast path, tốc độ và cổng dùng chung", url: `https://docs.fortinet.com/document/fortigate/${version}/hardware-acceleration/403368` },
        ...fortiVersionSources([sources.interface, sources.hardwareSwitch, sources.aggregation, sources.vlan], version),
      ],
    };
  }),
));

const fortiVmPlatforms = [
  { model: "FG-VM64", hypervisor: "ESXi", guide: "vmware-esxi-administration-guide/42217/deployment-package-contents",
    portGuide: "vmware-esxi-administration-guide/713783/setting-up-fortigate-vm-ha-for-a-vmware-vmotion-environment" },
  { model: "FG-VM64-KVM", hypervisor: "KVM", guide: "kvm-administration-guide/615472/configuring-port-1",
    portGuide: "proxmox-administration-guide/37920/deploying-a-fortigate-vm-into-proxmox" },
  { model: "FG-ARM64-KVM", hypervisor: "KVM", guide: "kvm-administration-guide/615472/configuring-port-1",
    portGuide: "proxmox-administration-guide/37920/deploying-a-fortigate-vm-into-proxmox" },
  { model: "FG-VM64-HV", hypervisor: "Hyper-V", guide: "microsoft-hyper-v-administration-guide/615472/configuring-port-1",
    portGuide: "microsoft-hyper-v-administration-guide/397930/setting-up-fortigate-vm-ha-for-a-microsoft-hyper-v-live-migration-environment" },
] as const;
const fortiVmReleases = [...fortiReleases, { version: "7.2.13", build: "1762" }];

const vmGuideVersion = (version: string) => `${version.split(".").slice(0, 2).join(".")}.0`;

const fortiVm = fortiVmReleases.flatMap(({ version, build }) =>
  fortiVmPlatforms.map(({ model, hypervisor, guide, portGuide }): DeviceCatalogEntry => {
    const train = vmGuideVersion(version);
    const docs = "https://docs.fortinet.com/document/fortigate-private-cloud";
    return {
      vendor: "fortinet", model, version, build, os: "FortiOS", hypervisor,
      product: `${model === "FG-ARM64-KVM" ? "FortiGate-ARM64" : "FortiGate-VM64"} · ${hypervisor}`,
      ports: [
        { name: "port1", label: "NIC 1", role: "Quản trị ban đầu", media: "vNIC", physical: false, vlan: false, lacp: false,
          verification: "Fortinet · port1 dùng cho thiết lập quản trị ban đầu" },
        ...[2, 3].map((number): Port => ({
          name: `port${number}`, label: `NIC ${number}`, role: "Dataplane", media: "vNIC",
          physical: true, vlan: true, lacp: false,
          verification: "Đối chiếu NIC đã gắn, MAC và mạng ảo trên hypervisor",
        })),
      ],
      reservedNames: fg201g.reservedNames,
      fortios: { logStorage: "memory", lanCandidates: [], ztpPorts: [], fortilinkCandidates: [] },
      sources: [
        ...releaseSources(version, build),
        { label: `FortiOS ${version} · Nền tảng ảo hóa`, url: `https://docs.fortinet.com/document/fortigate/${version}/fortios-release-notes/157310/virtualization-environments` },
        { label: `FortiGate-VM · Triển khai trên ${hypervisor}`, url: `${docs}/${train}/${guide}` },
        ...(model === "FG-ARM64-KVM" ? [{ label: "Fortinet · Image ARM64 và ánh xạ NIC trên KVM",
          url: "https://docs.fortinet.com/document/fortigate/7.0.0/new-features/564436/fortigate-vm-on-kvm-running-arm-processors-7-0-1" }]
          : [{ label: "FortiGate-VM · Ví dụ cổng ảo port2/port3", url: `${docs}/7.6.0/${portGuide}` }]),
        { label: "FortiGate-VM · Giới hạn permanent trial", url: `https://docs.fortinet.com/document/fortigate/${version}/administration-guide/441460/permanent-trial-mode-for-fortigate-vm` },
        ...fortiVersionSources([sources.interface, sources.vlan], version),
      ],
    };
  }),
);

const fortiNutanix = fortiVm.filter(({ model }) => model === "FG-VM64-KVM").map((kvm): DeviceCatalogEntry => {
  const { version, build } = kvm;
  const docs = `https://docs.fortinet.com/document/fortigate-private-cloud/${vmGuideVersion(version)}/nutanix-administration-guide`;
  return {
    ...kvm, model: "FG-VM64-KVM-AHV", product: "FortiGate-VM64 · Nutanix AHV", hypervisor: "Nutanix AHV",
    ports: kvm.ports.filter(({ name }) => name !== "port3").map((port) => ({ ...port, vlan: false })),
    sources: [
      ...releaseSources(version, build),
      { label: "Fortinet · Image KVM dành cho Nutanix AHV", url: `${docs}/949175/obtaining-the-deployment-image` },
      { label: "Fortinet · Cấu hình vNIC thứ hai trên Nutanix AHV", url: `${docs}/453273/configuring-the-second-nic` },
      ...fortiVersionSources([sources.interface], version),
    ],
  };
});

const fortiCloudProviders = [
  { x86: "FG-VM64-AWS", arm: "FG-ARM64-AWS", cloudProvider: "AWS", guide: "aws-administration-guide/764350/subscribing-to-the-fortigate",
    networkGuide: "aws-administration-guide/904510/connecting-to-the-fortigate-vm", instanceGuide: "aws-administration-guide/261537/instance-type-support" },
  { x86: "FG-VM64-AZURE", arm: "FG-ARM64-AZURE", cloudProvider: "Azure", guide: "azure-administration-guide/632940/single-fortigate-vm-deployment",
    networkGuide: "azure-administration-guide/609353/azure-routing-and-network-interfaces", instanceGuide: "azure-administration-guide/562841/instance-type-support" },
  { x86: "FG-VM64-GCP", arm: "FG-ARM64-GCP", cloudProvider: "GCP", guide: "gcp-administration-guide/977377/deploying-the-fortigate-vm-instance",
    networkGuide: "gcp-administration-guide/709493/configuring-static-routing-in-fortigate-vm", instanceGuide: "gcp-administration-guide/304081/machine-type-support" },
  { x86: "FG-VM64-OPC", arm: "FG-ARM64-OCI", cloudProvider: "OCI", guide: "oci-administration-guide/393044/deploying-fortigate-vm-via-the-marketplace",
    networkGuide: "oci-administration-guide/915760/configuring-the-second-vnic-on-the-fortigate-vm", instanceGuide: "oci-administration-guide/456256/instance-type-support" },
] as const;

const fortiCloudVm = fortiVmReleases.flatMap(({ version, build }) => fortiCloudProviders.flatMap(({
  x86, arm, cloudProvider, guide, networkGuide, instanceGuide,
}) => {
  // FortiOS 8.0.0 lists the OCI ARM64 image only.
  const models = cloudProvider === "OCI" && version === "8.0.0" ? [arm] : [x86, arm];
  return models.map((model): DeviceCatalogEntry => {
    const isArm = model === arm;
    const docs = `https://docs.fortinet.com/document/fortigate-public-cloud/${vmGuideVersion(version)}`;
    return {
      vendor: "fortinet", model, version, build, os: "FortiOS", cloudProvider,
      product: `FortiGate-${isArm ? "ARM64" : "VM64"} · ${cloudProvider} · ${isArm ? "ARM64" : "x86-64"} BYOL`,
      ports: [
        { name: "port1", label: "NIC 1", role: "External / quản trị ban đầu", media: "vNIC",
          physical: false, vlan: false, lacp: false, verification: `Đối chiếu NIC và MAC trên ${cloudProvider}` },
        { name: "port2", label: "NIC 2", role: cloudProvider === "OCI" ? "Dataplane · IPv4 và alias" : "Dataplane · chỉ đặt alias", media: "vNIC",
          physical: true, vlan: false, lacp: false, verification: `Xác nhận NIC, MAC, subnet và vai trò trên ${cloudProvider}` },
      ],
      reservedNames: fg201g.reservedNames,
      fortios: { logStorage: "memory", lanCandidates: [], ztpPorts: [], fortilinkCandidates: [] },
      sources: [
        ...releaseSources(version, build),
        { label: `Fortinet · Triển khai FortiGate-VM trên ${cloudProvider}`, url: `${docs}/${guide}` },
        { label: `Fortinet · NIC, địa chỉ hoặc định tuyến trên ${cloudProvider}`, url: `${docs}/${networkGuide}` },
        { label: `Fortinet · Instance type trên ${cloudProvider}`, url: `${docs}/${instanceGuide}` },
        ...(cloudProvider === "OCI" ? [{ label: "Oracle · IPv4 và địa chỉ dành riêng trong subnet",
          url: "https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/overview.htm" }] : []),
        ...(isArm && cloudProvider === "GCP" ? [{ label: "Fortinet · FortiGate ARM64 trên T2A với hai vNIC",
          url: `${docs}/gcp-administration-guide/993542/deploying-a-fortigate-vm-on-a-t2a-instance` }] : []),
        ...fortiVersionSources([sources.interface], version),
      ],
    };
  });
}));

export const devices = [...forti200g, ...fortiDesktop, ...forti90g, ...forti120g, ...fortiRack, ...forti1000f, ...forti1800f, ...forti2600f, ...fortiCompact,
  ...fortiRackG, ...forti200e, ...fortiVm, ...fortiNutanix, ...fortiCloudVm, ...adapters.flatMap((adapter) => adapter.devices)];

export function findDevice(input: Pick<DeviceInput, "vendor" | "model" | "version" | "build" | "hardwareRevision">) {
  return devices.find((device) =>
    device.vendor === input.vendor && device.model === input.model &&
    device.version === input.version && device.build === input.build && device.hardwareRevision === input.hardwareRevision,
  );
}
