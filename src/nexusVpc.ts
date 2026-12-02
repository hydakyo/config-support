import type { NexusVpcInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, ProjectInput } from "./model.ts";
import { nxos, nxosBlock } from "./platforms/nxos.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, isUnicastIpv4, validHostname } from "./validator.ts";
import { supportsVpc, vpcKeepaliveCandidates, vpcKeepalivePair, vpcLinks, vpcModels, vpcPeerLinkCandidates,
  vpcVersionsForModel, type VpcLinkSelection } from "./vpcCatalog.ts";
import { renderVpcDownstream } from "./vpcDownstream.ts";
import { vpcBriefCommand } from "./vpcObservation.ts";

export const vpcSetupFiles = ["01-vpc-peer-a-setup.cli", "02-vpc-peer-b-setup.cli"] as const;
const baselineFiles = ["03-vpc-peer-a-baseline.cli", "04-vpc-peer-b-baseline.cli"] as const;
const networkFiles = ["05-vpc-peer-a-network.cli", "06-vpc-peer-b-network.cli"] as const;
const cisco = "https://www.cisco.com/c/en/us/td/docs";
const bestPractices = "https://www.cisco.com/c/en/us/support/docs/switches/nexus-9000-series-switches/218333-understand-and-configure-nexus-9000-vpc.html";
const cableMatrix = "https://tmgmatrix.cisco.com/";

export function vpcLinkCommands(settings: VpcLinkSelection, device: DeviceCatalogEntry) {
  const { id, vrf, management } = vpcLinks(settings, device);
  return ["show vpc role", "show vpc peer-keepalive", "show vpc consistency-parameters global",
    "show port-channel summary", `show ip interface brief vrf ${vrf}`,
    ...(integerInRange(id, 1, 4096) ? [`show vpc consistency-parameters interface port-channel ${id}`,
      `show running-config interface port-channel ${id}`, `show interface port-channel ${id}`,
      `show spanning-tree interface port-channel ${id}`] : []),
    ...(management ? ["show running-config interface mgmt0"] : []),
  ];
}

export function vpcKeepaliveCable(model: string) {
  if (model === "N9K-C9336C-FX2") return "QSFP28 DAC 100G";
  return model === "N9K-C93108TC-FX3" || model === "N9K-C93108TC-EX" ? "RJ45 Cat 6A · 10GBASE-T" : "SFP28 DAC 25G";
}

function validOobAddress(address: string) {
  return isUnicastIpv4(address) && !address.startsWith("169.254.");
}

export function generateVpc(input: ProjectInput, settings: NexusVpcInput, result: Generation): Generation {
  const { device, files, blocks, issues, previewBlocks } = result;
  if (!device || !supportsVpc(device)) {
    const versions = device ? vpcVersionsForModel(device.model) : [];
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: versions.length ? `Chọn hai switch ${device?.model} cùng chạy NX-OS ${versions.join(" hoặc ")}.`
        : `Chọn hai switch cùng model trong danh sách ${vpcModels.join(", ")}.` });
    return result;
  }
  const legacy = device.version.startsWith("10.3(");
  const train = legacy ? "103x" : device.version.startsWith("10.4(") ? "104x" : "106x";
  const docs = `${cisco}/dcn/nx-os/nexus9000/${train}`;
  const interfaceDocs = `${docs}/configuration/interfaces/cisco-nexus-9000-${legacy ? "" : "series-"}nx-os-interfaces-configuration-guide-${legacy ? "" : "release-"}${train}`;
  const vpcGuide = `${interfaceDocs}/${legacy ? "b-cisco-nexus-9000-nx-os-interfaces-configuration-guide-93x_chapter_01000" : "m_configuring_vpcs_9x"}.html`;
  const lacpGuide = `${interfaceDocs}/${legacy ? "b-cisco-nexus-9000-nx-os-interfaces-configuration-guide-93x_chapter_010000" : "m_configuring_port_channels_93x"}.html`;
  const hsrpGuide = `${docs}/${train === "106x" ? "configuration/" : ""}unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide${legacy ? "-release-103x" : ""}/m_configuring_hsrp.html`;
  const { hostname } = input.device;
  const { peerHostname, domainId, keepalivePrimary, observation } = settings;
  const links = vpcLinks(settings, device);
  const linkIdValid = integerInRange(links.id, 1, 4096);
  const linkName = linkIdValid ? `Po${links.id}` : "peer-link";
  const peerLinkPorts = new Set(vpcPeerLinkCandidates(device).map(({ name }) => name));
  const keepalivePorts = new Set(vpcKeepaliveCandidates(device).map(({ name }) => name));
  const initialIssueCount = issues.length;
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }
  if (input.platform?.vxlanVnis?.trim()) {
    report('kind', 'Bản thiết kế đang có ánh xạ VLAN–VNI standalone. Cần đối chiếu cấu hình VXLAN của cả hai peer trước khi tạo gói vPC.');
  }
  const nameValid = validHostname(peerHostname) && peerHostname.toLowerCase() !== hostname.toLowerCase();
  if (!nameValid) report("peerHostname", "Nhập hostname riêng cho peer B, khác hostname của peer A.");
  const domainValid = integerInRange(domainId, 1, 1000);
  if (!domainValid) report("domainId", "Nhập một vPC Domain ID từ 1 đến 1000 và duy nhất trong miền Layer 2 liền kề.");
  if (!linkIdValid) report("peerLinkId", "Nhập Port-channel ID từ 1 đến 4096 cho peer-link.");
  for (const [index, { linkPorts, keepalivePort }] of links.peers.entries()) {
    const side = index === 0 ? "A" : "B";
    for (const [position, port] of linkPorts.entries()) {
      if (!peerLinkPorts.has(port)) report(`peerLink${side}${position + 1}`, "Chọn cổng native 100 GbE của model cho peer-link.");
    }
    if (linkPorts[0] && linkPorts[0] === linkPorts[1]) report(`peerLink${side}2`, "Hai đường peer-link trên cùng chassis phải dùng hai cổng khác nhau.");
    if (!links.management) {
      if (!keepalivePorts.has(keepalivePort)) report(`keepalivePort${side}`, "Chọn cổng Ethernet native phù hợp với model cho keepalive.");
      else if (linkPorts.includes(keepalivePort)) report(`keepalivePort${side}`, "Cổng keepalive phải tách riêng khỏi hai cổng peer-link trên cùng chassis.");
    }
  }
  const keepalive = links.management ? undefined : vpcKeepalivePair(keepalivePrimary);
  const addresses = links.management ? [settings.oobAddressA ?? "", settings.oobAddressB ?? ""]
    : [keepalive?.address ?? "", keepalive?.peer ?? ""];
  const duplicateManagementAddress = links.management && Boolean(addresses[0]) && addresses[0] === addresses[1];
  if (links.management) {
    for (const [index, address] of addresses.entries()) {
      if (!validOobAddress(address)) {
        report(index === 0 ? "oobAddressA" : "oobAddressB", "Nhập IPv4 unicast đã cấu hình trên mgmt0, bỏ phần prefix và tránh địa chỉ link-local.");
      }
    }
    if (duplicateManagementAddress) report("oobAddressB", "Hai peer cần địa chỉ IPv4 quản trị khác nhau.");
  } else if (!keepalive) report("keepalivePrimary", "Nhập một IPv4/31 unicast dành cho keepalive. Dùng dải IP đã cấp và tránh địa chỉ link-local.");
  const targetReady = validHostname(hostname) && issues.length === initialIssueCount;
  const freshPair = observation && observation.aCount === 0 && observation.bCount === 0;
  if (targetReady) {
    if (!observation) {
      if (settings.prepReviewed !== true) report("prepReviewed", "Đối chiếu hai thiết bị và cổng trước khi tải tệp dựng cặp.", true);
      report("observation", "Đọc show vpc brief từ cả hai peer trước khi tải baseline và cấu hình mạng.", true);
    } else if (!freshPair) {
      report("observation", "Cặp đã có vPC phía dưới. Profile thiết bị mới cần cả hai peer báo 0 vPC.");
    } else if (settings.reviewed !== true) {
      report("reviewed", `Đối chiếu cặp, hai link LACP của ${linkName}, keepalive và các cổng dự kiến trên từng peer trước khi tải tệp.`, true);
    }
  }
  const { timeout = "", vrf = "", dns = "", ntp = "" } = input.platform ?? {};
  const baselineInput = { ...input, platform: { timeout, vrf, dns, ntp } };
  const baseline = nxos.generate(baselineInput, device);
  const baselineIssues = baseline.issues.filter(({ section }) => section === "baseline");
  issues.push(...baselineIssues);
  const plan = renderVpcDownstream(device, settings);
  issues.push(...plan.issues);
  const baselineValid = baselineIssues.length === 0 && targetReady;
  const pairReady = targetReady && Boolean(freshPair) && settings.reviewed === true;
  const baselineReady = pairReady && baselineValid;
  const setupReady = targetReady && !observation && settings.prepReviewed === true;
  function addConfiguration(name: NonNullable<Block["file"]>, title: string, cli: string, detail: string, ready: boolean) {
    if (!cli) return;
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      blocks.push({ file: name, title, cli });
      files.push({ name, text: cli, detail });
    }
  }

  if (targetReady && !observation) {
    const trunk = [" switchport", " switchport mode trunk", " switchport trunk native vlan 1",
      " switchport trunk allowed vlan none", " switchport trunk allowed vlan add 1"];
    [hostname, peerHostname].forEach((name, index) => {
      const local = addresses[index];
      const remote = addresses[1 - index];
      const { keepalivePort, linkPorts } = links.peers[index];
      const side = index === 0 ? "A" : "B";
      const commands = [
        `switchname ${name}`, "feature lacp", "feature vpc", "spanning-tree mode rapid-pvst",
        ...(links.management ? [] : [
          `vrf context ${links.vrf}`, " exit",
          `interface ${keepalivePort}`, " shutdown", " no switchport", ` vrf member ${links.vrf}`,
          ` ip address ${local}/31`, " no shutdown", " exit",
        ]),
        `vpc domain ${domainId}`, ` role priority ${index === 0 ? 200 : 300}`,
        ` peer-keepalive destination ${remote} source ${local} vrf ${links.vrf}`, " exit",
        `interface port-channel ${links.id}`, " shutdown", ...trunk, " spanning-tree port type network", " exit",
        ...linkPorts.flatMap((port) => [
          `interface ${port}`, " shutdown", ...trunk, ` channel-group ${links.id} mode active`, " no shutdown", " exit",
        ]),
        `interface port-channel ${links.id}`, " no shutdown", " vpc peer-link",
      ];
      const title = `Dựng vPC · Peer ${side} ${name}`;
      addConfiguration(vpcSetupFiles[index], title, nxosBlock(title, commands).cli, `Nạp qua console ${name}. Giữ cáp peer-link và dữ liệu rời khi nhập.`, setupReady);
    });
  }
  if (baselineValid) {
    const secondaryBaseline = nxos.generate({ ...baselineInput, device: { ...input.device, hostname: peerHostname } }, device);
    [baseline, secondaryBaseline].forEach((output, index) => {
      const peer = index === 0 ? hostname : peerHostname;
      const title = `Baseline NX-OS · ${peer}`;
      addConfiguration(baselineFiles[index], title, output.blocks[0]?.cli ?? "", `Nạp baseline quản trị riêng trên ${peer}.`, baselineReady);
    });
  }
  if (targetReady) {
    addConfiguration(networkFiles[0], `Mạng vPC · Peer A ${hostname}`, plan.primary,
      `Nạp trên ${hostname}. Giữ cáp dữ liệu rời cho đến khi cấu hình cả hai peer.`, pairReady);
    addConfiguration(networkFiles[1], `Mạng vPC · Peer B ${peerHostname}`, plan.secondary,
      `Nạp trên ${peerHostname}. So VLAN, STP và LACP với peer A.`, pairReady);
  }

  result.baselineItems = (baseline.controls ?? []).map((item) => ({ ...item,
    ...(item.id === "nx-hostname" ? { value: `${hostname || "Peer A"} / ${peerHostname || "Peer B"}` } : {}),
    status: item.status === "emit" && !(item.id === "nx-hostname" && setupReady) && !baselineReady ? "missing" : item.status,
  }));
  result.baselineItems.push({ id: "nx-vpc", code: "NX-VPC-01", group: "Virtual Port Channel", label: "Peer-link và keepalive",
    value: observation && targetReady ? `${linkName} Up · Primary ${observation.primary === "a" ? hostname : peerHostname}`
      : `${linkName} · VRF ${links.vrf}`,
    source: "Baseline khuyến nghị", status: observation ? "manual" : setupReady ? "emit" : "missing",
    criterion: "Hai đường LACP cho peer-link và một đường Layer 3 riêng để kiểm tra tình trạng peer.",
    evidence: "show vpc brief, show vpc peer-keepalive, show port-channel summary", url: vpcGuide });

  const hasGateways = Boolean(settings.gateways.trim());
  const selectedPeerPorts = [...new Set(links.peers.flatMap(({ linkPorts }) => linkPorts).filter((port) => peerLinkPorts.has(port)))];
  const selectedKeepalivePorts = [...new Set(links.peers.map(({ keepalivePort }) => keepalivePort).filter((port) => keepalivePorts.has(port)))];
  const keepalivePortsText = selectedKeepalivePorts.join(", ");
  const wiringRows = [0, 1].map((position) => {
    const [a, b] = links.peers.map(({ linkPorts }) => {
      const port = linkPorts[position];
      const repeated = position === 1 && port === linkPorts[0];
      return peerLinkPorts.has(port) && !repeated ? port : "TBD";
    });
    return `| Peer-link ${position + 1} · 100G | ${a} | ${b} | QSFP28 DAC 100G |`;
  });
  const keepaliveEndpoint = (index: 0 | 1) => {
    const { keepalivePort, linkPorts } = links.peers[index];
    if (links.management) {
      const valid = validOobAddress(addresses[index]) && !(index === 1 && duplicateManagementAddress);
      return `mgmt0 · ${valid ? addresses[index] : "TBD"}`;
    }
    return `${keepalivePorts.has(keepalivePort) && !linkPorts.includes(keepalivePort) ? keepalivePort : "TBD"} · ${keepalive ? `${addresses[index]}/31` : "TBD"}`;
  };
  files.unshift({ name: preflightFilename, detail: `Lệnh kiểm tra model, ${linkName}, keepalive, cổng và STP trên hai peer.`, text: [
    "show version", "show inventory", "show module", "show feature", "show license usage", "show interface status",
    "show system vlan reserved", "show vlan brief", "show interface trunk", "show vrf", "show running-config vpc", vpcBriefCommand,
    ...vpcLinkCommands(settings, device), ...[...selectedKeepalivePorts, ...selectedPeerPorts].map((port) => `show interface ${port}`),
    ...selectedKeepalivePorts.map((port) => `show running-config interface ${port}`), "show port-channel capacity", "show spanning-tree summary", "show spanning-tree root",
    "show vpc orphan-ports", "show checkpoint summary user",
    ...(hasGateways ? ["show hsrp brief", "show ip interface brief", "show ip route"] : []),
  ].join("\n") + "\n" });
  files.push({ name: "review-checklist.md", detail: "Sơ đồ đấu dây, đích nạp từng peer, xác minh và thử failover.", text: [
    "# Review triển khai Cisco Nexus vPC", "",
    `- Hai ${device.model} mới, cùng NX-OS ${device.version}, dùng peer-link vật lý và Rapid PVST+.`,
    ...(targetReady ? [`- Peer A **${hostname}** (priority 200), peer B **${peerHostname}** (priority 300), vPC Domain ID **${domainId}**.`] : []),
    "", "## Chuẩn bị thiết bị và đường kết nối", "",
    `- [ ] Kiểm tra PID, serial của hai switch, NX-OS, license cổng đang dùng, cổng native Ethernet chưa breakout và cấu hình ban đầu của từng chassis. Giữ cáp dữ liệu rời. Chuẩn bị console và mạng quản trị độc lập qua mgmt0. Tạo checkpoint riêng trên mỗi peer bằng checkpoint <tên>.`,
    ...(device.model === "N9K-C93180YC-FX" ? [`- [ ] Trên 93180YC-FX, kiểm tra các cổng SFP28 dự kiến${keepalivePortsText ? ` (keepalive: ${keepalivePortsText})` : ""} đang ở chế độ Ethernet. Cổng đang ở chế độ Fibre Channel hoặc dùng cho FCoE cần chuẩn bị riêng trước khi dùng trong profile này.`] : []),
    ...(device.model === "N9K-C93240YC-FX2" && selectedPeerPorts.length ? [`- [ ] Trên 93240YC-FX2, kiểm tra ${selectedPeerPorts.join(" và ")} là cổng QSFP28 native 100G theo cấu hình cổng thực tế.`] : []),
    ...(device.model === "N9K-C9336C-FX2" ? [`- [ ] Trên 9336C-FX2, đối chiếu hai đường peer-link${links.management ? "" : " và đường keepalive trực tiếp"} dùng QSFP28 nguyên cổng. Kiểm tra tốc độ và FEC ở cả hai đầu từng dây. Với cổng 7–32, đối chiếu cấu hình tốc độ theo loại module trước khi nối.`] : []),
    `- [ ] Xác nhận Domain ID duy nhất trong miền Layer 2. Đối chiếu ${linkName} và các cổng peer-link còn trống. Dùng cáp và transceiver phù hợp PID. So tốc độ/FEC ở hai đầu từng đường.`,
    links.management
      ? "- [ ] Hai cổng mgmt0 nối tới mạng switch OOB riêng. Kiểm tra IP đã cấu hình, đường đi hai chiều trong VRF management và UDP 3200. Duy trì đường OOB độc lập với peer-link và mạng dữ liệu của cặp."
      : "- [ ] Đối chiếu hai cổng keepalive và VRF VPCKA còn trống. Giữ cáp keepalive rời trong lúc nạp setup.",
    "", "| Đường | Peer A | Peer B | Kết nối |", "| --- | --- | --- | --- |",
    ...wiringRows,
    `| Keepalive · VRF ${links.vrf} | ${keepaliveEndpoint(0)} | ${keepaliveEndpoint(1)} | ${links.management ? "Qua switch OOB" : vpcKeepaliveCable(device.model)} |`, "",
    `- [ ] Nạp ${vpcSetupFiles[0]} qua console peer A và ${vpcSetupFiles[1]} qua console peer B. Nạp từng khối, dừng nếu thiết bị hỏi xác nhận hoặc báo lỗi. Kiểm tra ${linkName} có LACP và trunk chỉ cho phép VLAN 1 để ghép cặp.`,
    `- [ ] Kiểm tra keepalive hai chiều trước khi nối peer-link. Dùng show port-channel summary để đối chiếu đúng hai member (P) trên mỗi peer. Đối chiếu tốc độ 100G và FEC qua show interface của từng cổng. Kiểm tra MTU 9216 với show interface ${linkName} và STP Network/P2p với show spanning-tree interface ${linkName}.`,
    `- [ ] Dán show vpc brief của cả hai peer. Kiểm tra domain, trạng thái peer, consistency, keepalive và ${linkName}. Đối chiếu riêng danh tính, IP, VRF, hai member và cổng/LAG/VLAN/SVI dự kiến. Nếu vai trò sau sự cố đổi chỗ, đích nạp vẫn theo hostname A/B.`,
    "", "## Baseline và cấu hình mạng", "",
    ...(baselineReady ? [`- [ ] Tạo checkpoint mới trên từng peer khi cặp đang hoạt động. Nạp ${baselineFiles[0]} và ${baselineFiles[1]} theo hostname. Kiểm tra SSH/AAA và đường đi DNS/NTP trong VRF đã chọn.`] : []),
    ...(plan.primary || plan.secondary ? [`- [ ] Nạp ${networkFiles[0]} và ${networkFiles[1]} trên đúng peer nếu wizard đã xuất. Giữ cáp dữ liệu rời. Kiểm tra VLAN, Port-channel, native/allowed VLAN hai đầu và STP trước khi cho phép thiết bị bên dưới chuyển tiếp.`] : []),
    `- [ ] VLAN 1 dùng trên peer-link để ghép cặp. Các VLAN khai báo được thêm vào ${linkName} ở cả hai peer. Xác nhận chúng thuộc miền Layer 2 chung và ${linkName} cho phép đúng danh sách. Đối chiếu cổng chưa dùng và VLAN dự trữ trước khi nạp.`,
    ...(settings.stpRoot ? ["- [ ] Với các VLAN đã khai báo, cấu hình đặt STP priority 4096 cho peer A và 8192 cho peer B. Xác nhận cặp này được thiết kế làm STP root cho các VLAN đó. Kiểm tra show spanning-tree root sau khi kết nối."] : []),
    ...(settings.lags.trim() ? ["- [ ] Trên thiết bị bên dưới, dùng cùng một LAG cho các cổng đến hai peer. Ít nhất một đầu LACP phải Active. Với switch phía dưới ngoài dòng Cisco Nexus, chọn tùy chọn tắt LACP graceful convergence trên nhóm đó. Xác nhận các cổng cùng tốc độ/duplex và ghép (P) ở cả hai peer. Kiểm tra type 1, type 2 và per-VLAN trên show vpc brief và show vpc consistency-parameters vpc <ID>."] : []),
    ...(settings.primaryPorts.trim() || settings.secondaryPorts.trim() ? ["- [ ] Đối chiếu cổng nối đơn (orphan) và tác động khi mất peer-link. Dùng một vPC LACP cho thiết bị cần kết nối dự phòng qua cả hai chassis. Kiểm tra chính sách STP cho đường nối switch khác."] : []),
    ...(hasGateways ? [
      "- [ ] HSRPv2 dùng địa chỉ SVI riêng từng peer và cùng VIP. Kiểm tra Active/Standby với show hsrp brief. Ưu tiên HSRP ở A, kiểm tra vai trò thực tế sau failover. Các SVI tạo route trực tiếp trong VRF default. Đối chiếu ACL, phân đoạn, firewall và đường ra trên mỗi peer theo thiết kế.",
      "- [ ] Trước khi nối cáp dữ liệu, kiểm tra cách bảo vệ gói HSRP trên từng VLAN. Nếu thiết kế yêu cầu xác thực, dùng cùng key-chain với các khóa đã cấp và cấu hình authentication md5 key-chain trên cả hai peer qua console.",
      "- [ ] Kiểm tra VIP và lưu lượng qua cả hai chassis trong lab. Thử mất riêng đường Layer 3 phía trên của từng peer và xác minh đường định tuyến dự phòng. Cả hai peer có thể chuyển tiếp lưu lượng gửi tới MAC ảo của HSRP.",
    ] : []),
    "", "## Nghiệm thu và khôi phục", "",
    `- [ ] Trong lab, lần lượt rút một member peer-link, một đường LACP downstream và một peer. Với cả hai link của ${linkName} mất và keepalive còn, kiểm tra Secondary ngừng chuyển tiếp trên vPC. Khi mất đồng thời peer-link và keepalive, hai peer có thể cùng vào Primary. Cô lập cổng dữ liệu của một chassis khi thử lỗi kép và phục hồi bằng console.`,
    "- [ ] Thử khôi phục sau khi mất nguồn cả cặp. Với auto-recovery ở mặc định, vPC có thể vẫn suspend nếu chỉ khởi động lại được một peer. Nếu yêu cầu site có kịch bản này, xác minh riêng cấu hình auto-recovery và cách cô lập peer lỗi trước khi bàn giao.",
    "- [ ] Trước khi lưu cấu hình, xác nhận CLI, trạng thái peer, STP, VLAN, LACP và đường quản trị trên cả hai. Lưu startup-config theo quy trình bàn giao.",
    "- [ ] Khi cần khôi phục cấu hình mạng, cô lập cáp dữ liệu, dùng checkpoint của từng peer khi cặp đã khỏe. Xem show diff rollback-patch running-config checkpoint <tên> rồi áp dụng rollback running-config checkpoint <tên> atomic từ console. Đối chiếu lại cấu hình và trạng thái của cả hai trước khi nối data hoặc lưu.",
    "- [ ] Khi cần tháo cặp, cô lập cáp dữ liệu trên cả hai rồi ngắt peer-link và keepalive. Dùng checkpoint trước khi dựng cặp đúng theo serial. Kiểm tra trạng thái cổng và IP quản trị sau rollback.", "",
    ...(issues.length ? ["## Mục cần hoàn thành", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
    "## Tài liệu Cisco", "",
    `- [Cấu hình vPC trên NX-OS ${device.version}](${vpcGuide})`, `- [LACP và tham số Port-channel](${lacpGuide})`,
    `- [Hướng dẫn Nexus 9000 vPC của Cisco TAC](${bestPractices})`, `- [Ma trận cáp và transceiver](${cableMatrix})`,
    ...(hasGateways ? [`- [Cấu hình HSRP](${hsrpGuide})`] : []),
    ...device.sources.filter(({ label }) => /Cổng vật lý|Giới hạn Nexus/.test(label)).map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
