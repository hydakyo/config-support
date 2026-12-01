import type { VsxInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, ProjectInput } from "./model.ts";
import { aruba, arubaChassis } from "./platforms/aruba.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "./validator.ts";
import { isLocallyAdministeredUnicastMac, vsxIslCandidates, vsxKeepaliveCandidates, vsxLinks, vsxMaxLagId, vsxProfile, vsxVersion } from "./vsxCatalog.ts";
import { renderVsxDownstream } from "./vsxDownstream.ts";
import { vsxBriefCommand, vsxBriefPeerCommand } from "./vsxObservation.ts";

export const vsxPrimarySetupFilename = "01-vsx-primary-setup.cli";
export const vsxSecondarySetupFilename = "02-vsx-secondary-setup.cli";
const primaryBaseline = "03-vsx-primary-baseline.cli";
const secondaryBaseline = "04-vsx-secondary-baseline.cli";
const primaryNetwork = "05-vsx-primary-network.cli";
const secondaryNetwork = "06-vsx-secondary-network.cli";
const docs = "https://arubanetworking.hpe.com/techdocs/AOS-CX/10.16";
const vsxGuide = `${docs}/HTML/vsx/Content`;
const requirements = `${vsxGuide}/Chp_Start/vsx-sol-req-10.htm`;
const cx6300ProfileCommand = "show running-config | include ^profile";
const cx6300Sources = [
  { label: "CX 6300 · Đổi profile VSX qua console", url: "https://arubanetworking.hpe.com/techdocs/central/latest/content/nms/aos-cx/get-started/cx-caveats.htm" },
  { label: "CX 6300 · Dung lượng VLAN và SVI", url: `${docs}/PDF/l2_bridging_6300-6400.pdf` },
];
const sources = [
  { label: "Điều kiện triển khai VSX", url: requirements },
  { label: "SKU có trong hướng dẫn VSX", url: `${vsxGuide}/GPL_Abt/app-pro-all-con1.htm` },
  { label: "ISL và MTU mặc định theo dòng switch", url: `${vsxGuide}/Chp_Start/int-swi-lin-isl-10.htm` },
  { label: "Profile CX 8325 và cách kiểm tra sau reboot", url: `${docs}/PDF/fundamentals_8100-83xx-9300-10000.pdf` },
  { label: "Cấu hình hai switch VSX", url: `${vsxGuide}/Chp_Setup/cnf-agg-1-agg-2-10.htm` },
  { label: "Ví dụ CX 8325 với ISL 49/50 và keepalive 41", url: `${docs}/PDF/vxlan.pdf` },
  { label: "Keepalive và VRF riêng", url: `${vsxGuide}/Chp_Pre_tra_loss/kee-10.htm` },
  { label: "Cấu hình keepalive qua VRF mgmt", url: `${vsxGuide}/VSX_cmds/kee-pee-10.htm` },
  { label: "Split recovery khi mất ISL hoặc keepalive", url: `${vsxGuide}/Chp_TS/fai-sce-spl-rec.htm` },
  { label: "Giới hạn LAG multi-chassis", url: `${vsxGuide}/VSX_cmds/int-lag-mul-cha-10.htm` },
  { label: "Active Gateway qua VSX", url: `${vsxGuide}/VSX_cmds/act-gat-10.htm` },
  { label: "Ma trận DAC QSFP28", url: "https://arubanetworking.hpe.com/techdocs/Switches/xcvrs/xcvr_guide/Content/GUID-0CE7214C-D5AF-4EF5-9110-1E4B7BC4A280.html" },
  { label: "Ma trận DAC SFP28", url: "https://arubanetworking.hpe.com/techdocs/Switches/xcvrs/xcvr_guide/Content/GUID-E065D3F8-5430-4ECA-A794-59CA10704B85.html" },
];

export function vsxKeepalivePair(cidr: string) {
  const network = parseCidr(cidr);
  if (!network || !cidr.endsWith("/31") || !validOobAddress(network.address)) return;
  const primary = network.address;
  const parts = primary.split(".");
  parts[3] = String(Number(parts[3]) ^ 1);
  return { primary, secondary: parts.join(".") };
}

function validOobAddress(address: string) {
  return isUnicastIpv4(address) && !address.startsWith("169.254.");
}

export function updateVsxNetwork(config: VsxInput, patch: Partial<Pick<VsxInput, "vlans" | "lags" | "primaryPorts" | "secondaryPorts" | "activeGateways">>): VsxInput {
  return { ...config, ...patch, reviewed: undefined };
}

export function generateVsx(input: ProjectInput, settings: VsxInput, result: Generation): Generation {
  const { device, files, blocks, issues, previewBlocks } = result;
  const profile = vsxProfile(device);
  if (!device || !profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: `Chọn hai CX 6300F/M, 8100, 8325 hoặc 8360 v2 cùng SKU trong danh mục VSX, chạy AOS-CX ${vsxVersion}.` });
    return result;
  }
  const { hostname } = input.device;
  const { peerHostname, systemMac, observation } = settings;
  const links = vsxLinks(device, settings);
  const lagValid = integerInRange(links.id, 1, vsxMaxLagId);
  const cx6300 = profile.family === "6300";
  const poe = cx6300 && device.ports.some(({ role }) => role === "Data PoE");
  const chassis = arubaChassis(device).join(" hoặc ") || device.model;
  const islSpeed = `${profile.islSpeed}G`;
  const islMedia = cx6300 ? "SFP56 với DAC SFP28 25 GbE" : "QSFP28 native 100 GbE";
  const validIslPorts = new Set(vsxIslCandidates(device).map(({ name }) => name));
  const validKeepalivePorts = new Map(vsxKeepaliveCandidates(device).map(({ name, media }) => [name, media]));
  const directPorts = links.peers.map(({ isl, keepalivePort }) =>
    validKeepalivePorts.has(keepalivePort) && !isl.includes(keepalivePort) ? keepalivePort : undefined);
  const [directA, directB] = directPorts;
  const mismatchedMedia = Boolean(directA && directB && validKeepalivePorts.get(directA) !== validKeepalivePorts.get(directB));
  const issueCountBeforeSetupChecks = issues.length;
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }
  const peerNameValid = validHostname(peerHostname) && peerHostname.toLowerCase() !== hostname.toLowerCase();
  if (!peerNameValid) report("peerHostname", "Nhập hostname riêng của Secondary, khác hostname Primary.");
  const macValid = isLocallyAdministeredUnicastMac(systemMac);
  if (!macValid) report("systemMac", "Nhập MAC unicast tự quản lý dành riêng cho cặp VSX, ví dụ 02:00:00:00:01:00.");
  if (!lagValid) report("islLag", "Nhập ID LAG từ 1 đến 256 cho ISL.");
  for (const [index, { isl }] of links.peers.entries()) {
    const side = index === 0 ? "A" : "B";
    for (const [position, name] of isl.entries()) {
      if (!validIslPorts.has(name)) report(`isl${side}${position + 1}`, `Chọn cổng ${islMedia} trong danh mục của model.`);
    }
    if (isl[0] && isl[0] === isl[1]) report(`isl${side}2`, "Hai đường ISL trên cùng chassis cần hai cổng khác nhau.");
    if (!links.management && !directPorts[index]) {
      report(`keepalivePort${side}`, "Chọn cổng Ethernet ngoài hai cổng ISL cho keepalive trực tiếp.");
    }
  }
  const keepalive = links.management ? undefined : vsxKeepalivePair(settings.keepalivePrimary);
  const addresses = links.management ? [settings.oobAddressA ?? "", settings.oobAddressB ?? ""]
    : [keepalive?.primary ?? "", keepalive?.secondary ?? ""];
  const duplicateOob = links.management && Boolean(addresses[0]) && addresses[0] === addresses[1];
  if (links.management) {
    for (const [index, address] of addresses.entries()) {
      if (!validOobAddress(address)) report(index === 0 ? "oobAddressA" : "oobAddressB", "Nhập IPv4 unicast của cổng mgmt, bỏ prefix và tránh địa chỉ link-local.");
    }
    if (duplicateOob) report("oobAddressB", "Hai peer phải có địa chỉ quản trị khác nhau.");
  } else {
    if (!keepalive) report("keepalivePrimary", "Nhập IPv4/31 dùng riêng cho đường keepalive trực tiếp.");
    if (mismatchedMedia) {
      report("keepalivePortB", "Chọn hai cổng keepalive cùng loại media. Kiểm tra tốc độ hai đầu trước khi đấu nối.");
    }
  }
  const observed = observation !== undefined && Number.isInteger(observation.primaryLags) && Number.isInteger(observation.secondaryLags) &&
    observation.primaryLags >= 0 && observation.secondaryLags >= 0;
  const emptyLags = observed && observation.primaryLags === 0 && observation.secondaryLags === 0;
  const targetValid = validHostname(hostname) && issues.length === issueCountBeforeSetupChecks;
  const plan = renderVsxDownstream(device, settings);
  issues.push(...plan.issues);
  if (targetValid) {
    if (!observed && settings.prepReviewed !== true) report("prepReviewed", cx6300
      ? "Xác nhận cả hai CX 6300 chạy profile VSX sau khởi động lại trước khi tải tệp dựng cặp."
      : "Đối chiếu profile, model và đường console của hai switch trước khi tải tệp dựng cặp.", true);
    if (!observed) report("observation", "Đọc trạng thái cặp VSX trước khi tải baseline và cấu hình mạng.", !observation);
    else if (observed && !emptyLags) report("observation", "Đã có multi-chassis LAG trên cặp này. Luồng thiết bị mới cần cặp còn trống để tránh xung đột ID.");
    else if (emptyLags && settings.reviewed !== true) report("reviewed", "Đối chiếu cấu hình thực tế của ISL, keepalive, system MAC và cổng trước khi tải tệp.", true);
  }
  const { idle, serviceVrf, dns, ntp, syslog, syslogTransport, syslogPort, stp } = input.platform ?? {};
  const baseline = aruba.generate({ ...input, platform: {
    idle: idle ?? "", serviceVrf: serviceVrf ?? "", dns: dns ?? "", ntp: ntp ?? "",
    syslog: syslog ?? "", syslogTransport: syslogTransport ?? "", syslogPort: syslogPort ?? "", stp: stp ?? "",
  } }, device);
  const baselineIssues = baseline.issues.filter(({ section }) => section === "baseline");
  issues.push(...baselineIssues);
  const baselineValid = !baselineIssues.some(({ severity }) => severity === "error");
  function addConfiguration(name: NonNullable<Block["file"]>, title: string, cli: string, detail: string, ready: boolean) {
    if (!cli) return;
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      files.push({ name, text: cli, detail });
      blocks.push({ file: name, title, cli });
    }
  }
  function baselineCommands(name: string) {
    return baseline.blocks.flatMap(({ cli }) =>
      cli.trimEnd().split("\n").slice(1, -1).map((line) => line.startsWith("hostname ") ? `hostname ${name}` : line));
  }

  if (targetValid && !observed) {
    for (const [index, { isl, keepalivePort }] of links.peers.entries()) {
      const primary = index === 0;
      const role = primary ? "primary" : "secondary";
      const name = primary ? hostname : peerHostname;
      const local = addresses[index];
      const remote = addresses[1 - index];
      const commands = [
        "configure terminal", `hostname ${name}`,
        ...(links.management ? [] : [`vrf ${links.vrf}`, " exit",
          `interface ${keepalivePort}`, " routing", ` vrf attach ${links.vrf}`, ` ip address ${local}/31`, " no shutdown", " exit"]),
        `interface lag ${links.id}`, " no routing", " vlan trunk native 1 tag", " vlan trunk allowed all",
        " lacp mode active", " no shutdown", " exit",
        ...isl.flatMap((port) => [`interface ${port}`, ` lag ${links.id}`, " no shutdown", " exit"]),
        "vsx", ` system-mac ${systemMac.toLowerCase()}`, ` role ${role}`, ` inter-switch-link lag ${links.id}`,
        ` keepalive peer ${remote} source ${local} vrf ${links.vrf}`, " exit", "end", "",
      ];
      addConfiguration(primary ? vsxPrimarySetupFilename : vsxSecondarySetupFilename, `VSX ${role} · ISL và keepalive`,
        commands.join("\n"), cx6300 ? `Nạp qua console của ${name} khi switch đã khởi động với profile VSX. Đối chiếu role và giữ cáp dữ liệu rời.`
          : `Nạp qua console của ${name} sau khi đối chiếu đúng role và profile.`, settings.prepReviewed === true);
    }
  }

  const pairReady = targetValid && emptyLags && settings.reviewed === true;
  const baselineReady = pairReady && baselineValid;
  if (targetValid && baselineValid) {
    const configuration = (name: string) => ["configure terminal", ...baselineCommands(name), "end", ""].join("\n");
    addConfiguration(primaryBaseline, "VSX Primary · Baseline", configuration(hostname),
      `Nạp baseline trên Primary ${hostname} sau khi xác minh cặp.`, baselineReady);
    addConfiguration(secondaryBaseline, "VSX Secondary · Baseline", configuration(peerHostname),
      `Nạp baseline trên Secondary ${peerHostname} sau khi xác minh cặp.`, baselineReady);
  }
  if (targetValid) {
    addConfiguration(primaryNetwork, "VSX Primary · VLAN và mạng", plan.primary,
      `Nạp trên Primary ${hostname}. Giữ dây xuống thiết bị rời đến khi cấu hình cả hai peer.`, pairReady);
    addConfiguration(secondaryNetwork, "VSX Secondary · VLAN và mạng", plan.secondary,
      `Nạp trên Secondary ${peerHostname}. Đối chiếu VLAN và LACP với Primary.`, pairReady);
  }
  const setupEmitted = files.some(({ name }) => name === vsxPrimarySetupFilename);
  result.baselineItems = [
    ...(baseline.controls ?? []).map((item) => item.status === "emit" && !baselineReady
      ? { ...item, status: "missing" as const } : item),
    {
      id: "vsx-links", code: "CX-VSX-01", group: "Virtual Switching Extension", label: "ISL và keepalive",
      value: observed && targetValid ? "Hai peer báo In-Sync và Keepalive-Established" : `LAG ${lagValid ? links.id : "TBD"} và VRF ${links.vrf}`,
      source: "Baseline khuyến nghị", status: setupEmitted ? "emit" : observed && targetValid ? "manual" : "missing",
      criterion: "Hai cổng dành cho ISL và một đường Layer 3 riêng dành cho keepalive.",
      evidence: "show vsx brief, show vsx brief vsx-peer và show vsx configuration keepalive", url: requirements,
    },
  ];
  const checkedIslPorts = [...new Set(links.peers.flatMap(({ isl }) => isl).filter((port) => validIslPorts.has(port)))];
  const checkedKeepalivePorts = [...new Set(directPorts.filter((port) => port !== undefined))];
  const wiringRows = [0, 1].map((position) => {
    const [a, b] = links.peers.map(({ isl }) =>
      validIslPorts.has(isl[position]) && (position === 0 || isl[0] !== isl[1]) ? isl[position] : "TBD");
    return `| ISL ${position + 1} · ${islSpeed} | ${a} | ${b} |`;
  });
  const keepaliveEndpoints = addresses.map((address, index) => {
    if (links.management) return `mgmt · ${validOobAddress(address) && !(index === 1 && duplicateOob) ? address : "TBD"}`;
    const port = index === 1 && mismatchedMedia ? "TBD" : directPorts[index] ?? "TBD";
    return `${port} · ${keepalive ? `${address}/31` : "TBD"}`;
  });
  files.unshift({
    name: preflightFilename, detail: "Đối chiếu chassis, profile, vai trò, ISL, keepalive và LACP.",
    text: [
      "show system", "show version",
      ...(cx6300 ? ["show profiles available", cx6300ProfileCommand] : profile.family === "8100" ? [] : ["show profile current"]),
      ...(profile.family === "8360" || profile.family === "8325" && profile.firstIsl === 49 ? ["show system interface-group"] : []),
      "show running-config vsx", "show interface brief",
      ...(cx6300 ? ["show vlan", "show capacities", "show capacities-status vlan-count", "show capacities svi-count"]
        : profile.family === "8360" ? [] : ["show system internal-vlan-range"]),
      ...(!cx6300 ? ["show capacities lag", "show capacities vsx"] : []),
      ...(poe ? ["show power-over-ethernet brief"] : []),
      "show running-config interface lag", "show running-config interface",
      vsxBriefCommand, vsxBriefPeerCommand, "show vsx status", "show vsx config-consistency",
      "show vsx configuration inter-switch-link", "show vsx configuration inter-switch-link vsx-peer",
      "show vsx configuration keepalive", "show vsx configuration keepalive vsx-peer", "show lacp aggregates",
      ...(links.management ? ["show interface mgmt"] : checkedKeepalivePorts.map((port) => `show interface ${port}`)),
      ...checkedIslPorts.map((port) => `show interface ${port}`),
      ...checkedIslPorts.map((port) => `show lacp interfaces ${port}`),
      "show vsx config-consistency lacp", "show lacp interfaces multi-chassis", "show checkpoint",
    ].join("\n") + "\n",
  });
  files.push({
    name: "review-checklist.md",
    detail: "Bảng đấu dây ISL và keepalive, thứ tự nạp từng peer và kiểm tra failover.",
    text: [
      "# Review triển khai Aruba VSX", "",
      `- Cặp ${device.product} · chassis ${chassis} · AOS-CX ${device.version} · thiết bị mới.`,
      ...(targetValid ? [`- Primary **${hostname}**, Secondary **${peerHostname}**, system MAC **${systemMac.toLowerCase()}**.`] : []),
      "", "## Kiểm tra trước khi ghép", "",
      `- [ ] Đối chiếu hai serial, mã ${device.model} trên nhãn hoặc BOM, chassis ${chassis} và AOS-CX ${device.version}. Giữ cáp dữ liệu rời. Chuẩn bị console và bản sao lưu riêng từng switch. Xác nhận hai switch dùng cấu hình quản lý cục bộ trong lúc dựng cặp.`,
      ...(profile.family === "8325" ? ["- [ ] Chạy show profile current trên cả hai switch. Cặp aggregation/core dùng cùng profile L3-agg hoặc L3-core. Nếu đang ở profile xuất xưởng Leaf, sao lưu riêng từng switch. Chọn profile theo thiết kế, ví dụ profile l3-agg. Lưu cấu hình, kiểm tra image sẽ boot, rồi khởi động lại từng switch khi còn cô lập. Đối chiếu lại phiên bản và profile sau reboot."]
        : profile.family === "8360" ? ["- [ ] Đối chiếu cùng profile trên hai switch bằng show profile current. HPE khuyến nghị giữ Aggregation-Leaf mặc định cho cặp CX 8360 theo mẫu thiết kế này."]
          : cx6300 ? [
            "- [ ] Chuẩn bị từng CX 6300 mới ở chế độ standalone, khi cả hai switch còn cách ly khỏi VSF, VSX và mạng dữ liệu. Sao lưu riêng từng máy trước khi đổi profile.",
            `- [ ] Nếu switch đang chạy Basic, thực hiện bước đổi profile riêng từ console theo tài liệu HPE bằng \`profile vsx\` trong chế độ cấu hình. Việc xác nhận prompt sẽ xóa startup-config và reboot. Sau khi switch khởi động, kiểm tra phiên bản, chạy \`${cx6300ProfileCommand}\` để đối chiếu profile VSX và kiểm tra \`show vsx status\` có phản hồi. Lưu và dùng checkpoint trong cùng profile.`,
            "- [ ] Dùng hai DAC SFP28 25G đã xác minh cho các cổng uplink SFP56. Mã cáp HPE JL487A, JL488A hoặc JL489A theo chiều dài.",
          ]
          : []),
      `- [ ] Đối chiếu LAG ${lagValid ? links.id : "TBD"} và hai cổng ISL theo bảng. Dùng cùng tốc độ ${islSpeed} trên mọi đầu cáp. So cáp, optics và chế độ cổng theo đúng SKU. Đối chiếu sức chứa LAG và VSX bằng ${cx6300 ? "show capacities" : "show capacities lag và show capacities vsx"}.`,
      links.management
        ? "- [ ] Cổng mgmt của cả hai peer đi qua mạng OOB độc lập với ISL và VSX LAG. Đối chiếu hai IP hiện có và kết nối hai chiều qua VRF mgmt, UDP 7678."
        : "- [ ] Đối chiếu các cổng keepalive còn trống, dùng cùng tốc độ và media. Nếu cổng thuộc nhóm đặt tốc độ, kiểm tra group hiện tại trước khi chọn optics. Nối trực tiếp và dùng VRF VSXKA.",
      "- [ ] Dùng một MAC tự quản lý duy nhất cho cặp. Đối chiếu MAC giữa các cặp và các MAC của Active Gateway trong cùng mạng.",
      "", "| Đường | Primary | Secondary |", "| --- | --- | --- |",
      ...wiringRows,
      `| Keepalive · ${links.management ? "OOB" : "trực tiếp"} · VRF ${links.vrf} | ${keepaliveEndpoints[0]} | ${keepaliveEndpoints[1]} |`, "",
      `- [ ] Lưu checkpoint riêng trước khi nạp setup trên đúng console từng switch. Kiểm tra keepalive hai chiều trước khi nối ISL. Xác nhận cả hai cổng ISL đạt ${islSpeed} và LACP InSync/Collecting/Distributing (N/C/D). Dùng show interface để kiểm tra MTU ISL tự đặt ${profile.islMtu} byte trên dòng này.`,
      "- [ ] Từ cùng phiên console, dán show vsx brief và show vsx brief vsx-peer. Cần In-Sync, Peer-Established và Keepalive-Established ở cả hai phía. Đối chiếu chassis và phiên bản, cấu hình ISL, system MAC và các cổng theo thiết kế. Giữ split recovery và các bộ định thời theo mặc định của hãng.",
      "", "## Nạp cấu hình mạng", "",
      "- [ ] Tạo checkpoint riêng cho từng peer sau khi VSX đã ổn định. Dùng show running-config interface lag và show running-config interface để đối chiếu ID LAG, SVI và từng cổng dự kiến. Kiểm tra dải VLAN dành riêng và các cấu hình có thể xung đột.",
      ...(cx6300 ? ["- [ ] Đối chiếu số MC-LAG, VLAN và SVI của thiết kế với dung lượng báo trên từng peer chạy profile VSX."] : []),
      ...(poe ? ["- [ ] Đối chiếu bộ nguồn và ngân sách PoE từng peer bằng show power-over-ethernet brief."] : []),
      ...(baselineReady ? [`- [ ] Nạp \`${primaryBaseline}\` và \`${secondaryBaseline}\` đúng peer. Đối chiếu STP, quản trị và dịch vụ trên cả hai trước khi nạp cấu hình mạng tương ứng.`] : []),
      "- [ ] Đối chiếu VLAN và tham số LACP bằng show vsx config-consistency và show vsx config-consistency lacp trước khi nối cáp dữ liệu.",
      "- [ ] Trên thiết bị bên dưới, dùng cùng một LAG cho cổng tới cả hai peer. Ít nhất một đầu phải ở mode active. Sau khi nối cáp, kiểm tra các link đạt tốc độ thiết kế và trạng thái N/C/D.",
      "- [ ] Đối chiếu STP mode, region, revision và root bridge theo thiết kế. Với kết nối cần dự phòng qua hai peer, dùng multi-chassis LAG giữa VSX và thiết bị bên dưới.",
      ...(settings.activeGateways.trim() ? ["- [ ] Với Active Gateway, đối chiếu IP SVI riêng từng peer và cùng IP/MAC ảo trên VLAN. Các SVI tạo route trực tiếp trong VRF default. Đối chiếu việc định tuyến giữa VLAN và thiết bị thực thi ACL hoặc firewall trước khi nối data. So MAC ảo với MAC hai chassis và VSX system MAC. Kiểm tra SVI up/up trên cả hai switch, rồi thử ARP và lưu lượng qua gateway. Đối chiếu yêu cầu thu thập flow tracking vì Active Gateway ảnh hưởng thống kê này."] : []),
      "- [ ] Trong lab, thử từng link ISL rồi từng peer. Khi mất toàn bộ ISL và keepalive vẫn hoạt động, Secondary hạ các VSX LAG. Mất đồng thời cả ISL và keepalive có thể khiến hai phía cùng chuyển tiếp. Cô lập một nhánh trước khi thử lỗi kép và phục hồi qua console.",
      "- [ ] Nếu cần hoàn tác phần mạng, dùng checkpoint đã tạo khi cặp VSX khỏe, theo đúng chassis và profile. Đối chiếu lại ISL, keepalive, cổng và truy cập quản trị. Lưu startup-config sau khi nghiệm thu.", "",
      `- [ ] Nếu cần gỡ cặp, cô lập cáp dữ liệu ở cả hai peer trước, rồi tách ISL và keepalive. Dùng console và checkpoint trước setup của đúng mỗi switch. Sau khi xác minh trạng thái phục hồi, lưu startup-config. ${cx6300
        ? "Nếu cần quay lại Basic, thực hiện đổi profile riêng theo hướng dẫn HPE vì thao tác xóa cấu hình và reboot. Khôi phục từ bản sao lưu thuộc profile Basic."
        : "Nếu hoàn tác hardware profile, khởi động lại và kiểm tra show profile current."}`, "",
      ...(issues.length ? ["## Mục cần hoàn thành", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu HPE Aruba Networking", "", ...[...sources, ...(cx6300 ? cx6300Sources : [])].map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n"),
  });
  return result;
}
