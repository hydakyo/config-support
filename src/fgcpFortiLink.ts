import { fortiLinkPairMode, managedFortiSwitchOptions, resetFortiLinkMclagChecks, supportsFgcpFortiLink, type DeploymentOutput,
  type FgcpFortiLinkInput, type FgcpFortiLinkMclagInput } from "./deployment.ts";
import { fgcpFortiLinkHardware } from "./fgcpHardware.ts";
import { fgcpReadCommands } from "./fgcpObservation.ts";
import { fgcpOobDocs } from "./fgcpOob.ts";
import { fgcpDesignIssues, fgcpNodeFiles, fgcpNodeGuide, fgcpNodePrepIssues, fgcpNodePreviews, fgcpPrepChecks, fgcpPrimary, fgcpSmcCheck,
  prepareFgcpOob } from "./fortigateHa.ts";
import { fortiLinkConnCommand, readManagementAddress } from "./fortiLinkObservation.ts";
import { appendFortiLinkMclagStages, fortiLinkMclagDataNotes, fortiLinkMclagReadCommands } from "./fortiLinkMclag.ts";
import { checkedFortiLinkSwitch, fortiLinkSplitCheckCommands, fortiLinkSplitInterfaceCommands, planFortiLinkSplitNetwork } from "./fortiLinkSplit.ts";
import { fortiLinkDataLagChecks, fortiLinkLagReview, previewFortiLinkVlans, renderFortiLinkVlans } from "./managedFortiLink.ts";
import type { DeviceCatalogEntry, PreviewBlock } from "./model.ts";
import { preflightFilename } from "./preflight.ts";
import { validHostname } from "./validator.ts";

export const fgcpFortiLinkBaselineFile = "03-ha-cluster-baseline.cli";
export const fgcpFortiLinkEnableFile = "04-fgcp-enable-switch-controller.cli";
export const fgcpFortiLinkControllerFile = "05-fgcp-fortilink-split.cli";
export const fgcpFortiLinkNetworkFile = "06-fgcp-fortilink-vlans-ports.cli";
export const fgcpFortiLinkMclagIclFile = "06-fgcp-fortilink-mclag-icl.cli";
export const fgcpFortiLinkMclagActivateFile = "07-fgcp-fortilink-mclag-enable.cli";
export const fgcpFortiLinkMclagNetworkFile = "08-fgcp-fortilink-mclag-vlans-ports.cli";

const release = "https://docs.fortinet.com/document/fortigate/7.6.8";
const fortiLinkGuide = "https://docs.fortinet.com/document/fortiswitch/7.6.7/fortilink-guide";
const topology = `${fortiLinkGuide}/801190`;
const mclagTopology = `${fortiLinkGuide}/780635/switch-redundancy-with-mclag`;
const mclagSequence = "https://community.fortinet.com/fortiswitch-36/technical-tip-tier-1-mclag-icl-setup-and-troubleshooting-guide-145879";
const standaloneBehavior = "https://community.fortinet.com/fortiswitch-36/technical-tip-supported-802-3ad-fortilink-topologies-and-split-interface-215416";
const primaryBehavior = "https://community.fortinet.com/fortigate-3/technical-tip-what-to-expect-for-fortiswitches-managed-by-ha-fortigates-229820";
const powerOnIssue = "https://community.fortinet.com/fortigate-3/troubleshooting-tip-fortiswitch-remains-authorized-down-after-a-simultaneous-power-up-in-a-fortilink-split-interface-fortigate-ha-topology-230184";
const compat = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/d756e8a9-6d2d-11e9-81a4-00505692583a/FortiLinkCompatibility.pdf";

export function fgcpFortiLinkControllerChecks(members: readonly string[]) {
  return [
    ...fortiLinkSplitCheckCommands, "show system dhcp server", "show system ntp",
    ...members.flatMap((port) => [`show system interface ${port}`, `diagnose sys cmdb refcnt show system.interface.name ${port}`]),
    "diagnose sys cmdb refcnt show system.interface.name fortilink",
  ];
}
export function renderFgcpFortiLink(settings: FgcpFortiLinkInput | FgcpFortiLinkMclagInput, device: DeviceCatalogEntry, hostname: string): DeploymentOutput {
  const previewBlocks: PreviewBlock[] = [];
  const result: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [], previewBlocks };
  const report = (path: string, message: string, pending = false) =>
    result.issues.push({ path: `deployment.${path}`, message, section: "interfaces", severity: "error", ...(pending ? { pending: true } : {}) });
  const mclag = settings.kind === "fgcp-fortilink-mclag" ? settings : undefined;
  const candidates = managedFortiSwitchOptions(device, fortiLinkPairMode(settings));
  const hardware = fgcpFortiLinkHardware(device);
  if (!supportsFgcpFortiLink(device) || !hardware || !candidates.length) {
    result.issues.push({ path: "deployment.kind", message: "Chọn cặp FortiGate cùng model và revision có profile FortiOS 7.6.8 build 3744.", section: "device", severity: "error" });
    return result;
  }
  const { heartbeat: [heartbeatA, heartbeatB], fortiLink: [portA, portB], fortiLinkMedium, uplinkCheck } = hardware;
  const uplinkNames = `${portA}/${portB}`;
  const smc = fgcpSmcCheck(hardware);

  const designIssues = fgcpDesignIssues(settings, hostname);
  result.designReady = !designIssues.length;
  const haIssues = [...designIssues, ...fgcpNodePrepIssues(settings, device, hardware)];
  const primary = haIssues.length === 0 ? fgcpPrimary(settings, device, hostname) : undefined;
  if (primary) result.verifiedPrimary = primary;
  const aggregate = primary && settings.aggregate?.primary === primary.side ? settings.aggregate : undefined;
  const fortiLinkSubnet = aggregate && readManagementAddress(`${aggregate.ipv4} ${aggregate.mask}`);
  const oob = prepareFgcpOob(settings, device, hardware, fortiLinkSubnet ? [fortiLinkSubnet] : []);
  const nodeGuidesReady = !settings.haObservation && !settings.oobJoined && !haIssues.length &&
    settings.haPrepReviewed === true && oob.nodesReady;
  if (result.designReady) previewBlocks.push(...fgcpNodePreviews(settings, hostname, device, hardware, oob.preview));
  result.issues.push(...haIssues);
  if (!primary && !haIssues.length) {
    if (settings.haPrepReviewed !== true && !settings.oobJoined) report("haPrepReviewed", "Đối chiếu hai FortiGate, backup và giữ cáp rời trước khi tải hướng dẫn từng node.", true);
    report("haObservation", "Dán trạng thái từ cùng console Primary sau khi cụm in-sync.", !settings.haObservation);
  }
  const firmware = candidates[0];
  const switchIssueStart = result.issues.length;
  const a = checkedFortiLinkSwitch(settings.a, "a", candidates, report, fortiLinkMedium);
  const b = checkedFortiLinkSwitch(settings.b, "b", candidates, report, fortiLinkMedium);
  if (mclag && a.model && (!b.model || a.model.model !== b.model.model)) report("a.model", "Chọn lại một SKU cho cả hai FortiSwitch.");
  if (settings.a.serial && !a.serial) report("a.serial", "Nhập serial FortiSwitch A gồm 16 chữ in hoa hoặc chữ số.");
  if (settings.b.serial && !b.serial) report("b.serial", "Nhập serial FortiSwitch B gồm 16 chữ in hoa hoặc chữ số.");
  if (a.serial && a.serial === b.serial) report("b.serial", "Dùng hai serial FortiSwitch khác nhau.");
  const switchesReady = result.issues.length === switchIssueStart;
  const observation = settings.observation;
  const online = Boolean(primary && observation?.primary === primary.side && a.serial && b.serial &&
    observation.switchIdA === a.serial && observation.switchIdB === b.serial &&
    observation.switchVersion === firmware.version && observation.switchBuild === firmware.build);
  const networkRequested = Boolean(settings.vlans.trim() || settings.a.ports.trim() || settings.b.ports.trim());
  const exactMembers = Boolean(aggregate?.exactMembers && aggregate.members.length === 2 &&
    hardware.fortiLink.every((member) => aggregate.members.includes(member)));
  const splitApplied = Boolean(exactMembers && aggregate?.splitApplied);
  const mclagApplied = Boolean(mclag && exactMembers && aggregate && "mclagApplied" in aggregate && aggregate.mclagApplied === true);
  if (mclag && aggregate && !splitApplied && !mclagApplied) {
    report("aggregate", "Đối chiếu member, trạng thái Split, LACP Active, min-links 1 và LACP Secondary. Có thể dùng bootstrap cho cặp mới đang cô lập.", true);
  }
  if (primary && switchesReady && !observation && aggregate && !mclagApplied && settings.prepReviewed !== true) {
    report("prepReviewed", "Xác nhận cổng, DHCP, NTP và trạng thái chưa quản lý switch trước khi xuất cấu hình FortiLink.", true);
  }
  if (primary && !aggregate) report("aggregate", "Đối chiếu cấu hình aggregate fortilink từ Primary đã xác minh.", !settings.aggregate);
  if (!mclag && (networkRequested || observation)) {
    if (!a.serial && !settings.a.serial) report("a.serial", "Nhập serial A để đối chiếu với bảng FortiLink.");
    if (!b.serial && !settings.b.serial) report("b.serial", "Nhập serial B để đối chiếu với bảng FortiLink.");
    if (!online) report("observation", "Đọc trạng thái hai FortiSwitch từ Primary FGCP đã xác minh.", !observation);
    else if (!splitApplied) report("aggregate", `Đọc lại aggregate có ${uplinkNames} và đúng các thiết lập Split trên Primary.`, !settings.aggregate);
    else if (settings.reviewed !== true) report("reviewed", "Đối chiếu ISL, chuyển đổi uplink, failover firewall và các cổng đã chọn.", true);
  }

  const plan = planFortiLinkSplitNetwork(device, settings);
  result.issues.push(...plan.issues);
  result.files.push({ name: preflightFilename, detail: "Lệnh kiểm tra hai FortiGate, aggregate, DHCP, ISL và switch managed.", text: [
    ...new Set([...fgcpPrepChecks(device, hardware, oob.plan?.port), ...fgcpReadCommands(device.hardwareRevision), "diagnose sys ha checksum cluster",
      ...fgcpFortiLinkControllerChecks(hardware.fortiLink)]),
    "show switch-controller managed-switch", fortiLinkConnCommand, "execute dhcp lease-list fortilink",
    "show switch-controller initial-config vlans", "show full-configuration switch-controller global", "show system interface", "print tablesize",
    ...fortiLinkDataLagChecks([{ switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b }]),
    ...(mclag ? fortiLinkMclagReadCommands.filter((command) => !fortiLinkSplitCheckCommands.includes(command)) : []), "",
  ].join("\n") });

  if (nodeGuidesReady) {
    [hostname, settings.peerHostname].forEach((name, index) => {
      const side = index === 0 ? "A" : "B";
      result.files.push({ name: fgcpNodeFiles[index], text: fgcpNodeGuide(side, name, settings, device, hardware, oob.plan),
        detail: `Thực hiện qua console node ${side} ${name}.` });
    });
  }

  const enableCli = "config system global\n    set switch-controller enable\nend\n";
  const controllerCli = ["config system interface", '    edit "fortilink"',
    ...(aggregate && !exactMembers ? [`        set member ${hardware.fortiLink.map((port) => `"${port}"`).join(" ")}`] : []),
    ...fortiLinkSplitInterfaceCommands, "        set lacp-ha-secondary enable", "    next", "end", ""].join("\n");
  if (result.designReady && switchesReady) {
    if (!observation) {
      if (!aggregate) previewBlocks.push({ file: fgcpFortiLinkEnableFile, title: "Primary · Bật Switch Controller", cli: enableCli,
        detail: "Dùng khi chưa có aggregate fortilink trên Primary đã xác minh." });
      if (!mclag || (exactMembers && aggregate && "splitEnabled" in aggregate && aggregate.splitEnabled === true && !mclagApplied)) {
        previewBlocks.push({ file: fgcpFortiLinkControllerFile, title: "Primary · FortiLink Split", cli: controllerCli,
          detail: aggregate ? "Đối chiếu aggregate trên Primary và giữ cáp FortiLink cùng ISL/ICL rời khi cấu hình."
            : `Đọc aggregate trên Primary để xác định có cần đặt lại hai member ${uplinkNames}.` });
      }
    }
    if (!mclag && plan.vlans.size && !plan.issues.length) {
      previewBlocks.push(previewFortiLinkVlans(fgcpFortiLinkNetworkFile, "Primary · VLAN và cổng hai FortiSwitch", plan.vlans, [
        { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
      ], settings.quarantineVlan));
    }
  }

  result.ready = Boolean(primary && !observation);
  if (primary && !aggregate && !observation) {
    result.files.push({ name: fgcpFortiLinkEnableFile, text: enableCli,
      detail: `Khi thiếu aggregate, nạp trên Primary ${primary.name}, sau đó đọc lại fortilink.` });
    result.blocks.push({ title: `Primary ${primary.name} · Bật Switch Controller`, cli: enableCli, file: fgcpFortiLinkEnableFile });
  }
  if (primary && aggregate && !observation && !mclagApplied && switchesReady && settings.prepReviewed === true) {
    result.files.push({ name: fgcpFortiLinkControllerFile, text: controllerCli,
      detail: `Nạp một lần trên Primary ${primary.name} khi dây FortiLink và ISL còn rời.${exactMembers ? "" : ` Tệp đặt lại danh sách member thành ${uplinkNames}.`}` });
    result.blocks.push({ title: `Primary ${primary.name} · FortiLink Split`, cli: controllerCli, file: fgcpFortiLinkControllerFile });
  }
  if (mclag && result.designReady && switchesReady) appendFortiLinkMclagStages(result,
    primary && mclag.mclagPrimarySerial === primary.serial ? mclag : resetFortiLinkMclagChecks(mclag), plan, {
    a, b, online: online && (splitApplied || mclagApplied), splitApplied, mclagApplied, aggregateField: "aggregate",
    target: primary ? `Primary ${primary.name}` : "Primary của cụm",
    iclDetail: `Nạp trên Primary ${primary?.name} khi cả hai switch đã online. Chỉ giữ uplink từ Primary đến switch A và ICL-1 đang đấu.`,
    activateDetail: `Nạp trên Primary ${primary?.name} khi hai ICL chuyển tiếp và ba uplink còn lại đang rời. Đấu Primary đến B trước, rồi đấu hai uplink của Secondary.`,
    files: { icl: fgcpFortiLinkMclagIclFile, activate: fgcpFortiLinkMclagActivateFile, network: fgcpFortiLinkMclagNetworkFile },
  });
  if (!mclag && primary && online && splitApplied && switchesReady && settings.reviewed === true && !result.issues.length && plan.vlans.size && a.serial && b.serial) {
    const cli = renderFortiLinkVlans(plan.vlans, [
      { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
    ], settings.quarantineVlan);
    result.files.push({ name: fgcpFortiLinkNetworkFile, text: cli,
      detail: `Nạp một lần trên Primary ${primary.name} sau khi xác minh HA và hai FortiSwitch.` });
    result.blocks.push({ title: `Primary ${primary.name} · VLAN và cổng hai FortiSwitch`, cli, file: fgcpFortiLinkNetworkFile });
  }

  const nameA = validHostname(hostname) ? hostname : "Chờ nhập hostname";
  const nameB = validHostname(settings.peerHostname) ? settings.peerHostname : "Chờ nhập hostname";
  result.issues.push(...oob.issues);
  result.files.push({ name: "review-checklist.md", detail: "Bảng cáp, thứ tự thiết lập, chuyển uplink và chuyển Primary.", text: [
    `# FGCP Active/Passive và FortiLink ${mclag ? "MCLAG" : "Split"} · Hai FortiGate và hai FortiSwitch`, "",
    `- Cặp ${device.model}${device.hardwareRevision ? ` ${device.hardwareRevision}` : ""} cùng FortiOS ${device.version} build ${device.build}, NAT/route, VDOM root.`,
    `- Node A ${nameA}. Node B ${nameB}. ${primary ? `Primary đã đọc là ${primary.name}.` : "Xác định Primary từ console sau khi ghép."}`,
    `- Switch A ${a.model?.model ?? "chờ chọn"}${a.serial ? ` · ${a.serial}` : ""}. Switch B ${b.model?.model ?? "chờ chọn"}${b.serial ? ` · ${b.serial}` : ""}. FortiSwitchOS ${firmware.version} build ${firmware.build}.`,
    mclag ? "- A/B là vị trí chassis cố định theo tên và serial. Primary có thể đổi. Mỗi FortiGate dùng một LAG qua cặp switch. Secondary đàm phán LACP; chỉ Primary chuyển tiếp dữ liệu."
      : "- FGCP dự phòng khi mất một firewall. FortiLink dùng một uplink chuyển tiếp tại một thời điểm. ISL đơn và thiết bị đầu cuối nối một switch có giới hạn dự phòng theo sơ đồ.",
    "- Các VLAN trong tệp là Layer 2. Triển khai IP gateway, WAN, routing, policy và giám sát đường WAN theo thiết kế mạng của site. Thử lỗi WAN riêng sau khi hoàn thành các cấu hình đó.", "",
    `## Đấu dây · FortiLink và ${mclag ? "ICL" : "ISL"} ${fortiLinkMedium === "optical" ? "SFP+ 10G" : "RJ45 1G"}`, "",
    "| Đường | Đầu 1 | Đầu 2 |", "|---|---|---|",
    `| Heartbeat 1 | FortiGate A ${heartbeatA} | FortiGate B ${heartbeatA} |`,
    `| Heartbeat 2 | FortiGate A ${heartbeatB} | FortiGate B ${heartbeatB} |`,
    ...(oob.plan ? [`| Quản trị OOB | FortiGate A ${oob.plan.port} · ${settings.oob?.addressA} | FortiGate B ${oob.plan.port} · ${settings.oob?.addressB} |`] : []),
    `| Uplink A đến switch A | FortiGate A ${portA} | Switch A ${a.uplink ?? "chờ chọn"} |`,
    `| Uplink B đến switch A | FortiGate B ${portA} | Switch A ${a.secondaryUplink ?? "chờ chọn"} |`,
    `| Uplink A đến switch B | FortiGate A ${portB} | Switch B ${b.uplink ?? "chờ chọn"} |`,
    `| Uplink B đến switch B | FortiGate B ${portB} | Switch B ${b.secondaryUplink ?? "chờ chọn"} |`,
    `| ${mclag ? "ICL-1" : "ISL"} | Switch A ${a.isl ?? "TBD"} | Switch B ${b.isl ?? "TBD"} |`,
    ...(mclag ? [`| ICL-2 | Switch A ${a.icl2 ?? "TBD"} | Switch B ${b.icl2 ?? "TBD"} |`] : []), "",
    "## Dựng và đối chiếu FGCP", "",
    "Dùng danh sách lệnh trong `00-preflight-readonly.txt` để tra cứu. Khi dán vào wizard, chạy đúng nhóm lệnh hiện trên từng ô đọc.", "",
    ...(smc ? [smc, ""] : []),
    `1. Qua console, kiểm tra model, build và serial của cả bốn thiết bị. Hai FortiGate cần cùng model và phần cứng tương thích. Sao lưu riêng từng thiết bị. Giữ cáp heartbeat và dữ liệu rời. Tải và thực hiện \`${fgcpNodeFiles[0]}\`, \`${fgcpNodeFiles[1]}\` trên đúng node. Nhập cùng mật khẩu HA trên console. Chuẩn bị mật khẩu quản trị FortiSwitch theo quy trình của đơn vị để truy cập console sau authorize. Dùng mật khẩu trực tiếp trên thiết bị.`,
    `2. Nối ${heartbeatA}↔${heartbeatA} và ${heartbeatB}↔${heartbeatB}. Kiểm tra hai đường heartbeat, hai node in-sync, checksum, build và revision nếu có trên cả hai máy. Khi cáp dữ liệu còn rời, thử mất từng heartbeat một rồi nối lại và xác nhận cụm đủ hai member trước ca tiếp theo. Dán kết quả ${fgcpReadCommands(device.hardwareRevision).map((command) => `\`${command}\``).join(", ")} từ cùng console Primary vào wizard.`,
    `3. Nạp \`${fgcpFortiLinkBaselineFile}\` nếu có trong gói, một lần trên Primary đã đối chiếu. Trước khi nạp mỗi tệp dùng chung, chạy lại lệnh để xác nhận Primary và kiểm tra thời gian cập nhật thông tin member. Nếu đổi vai trò, đọc lại HA trong wizard và tải lại tệp theo Primary mới.`, "",
    ...(oob.plan ? [`Đọc lại ${oob.plan.port} qua console từng node sau đồng bộ. Kiểm tra hai địa chỉ OOB, dịch vụ và nguồn quản trị được phép trước khi nối cáp vào mạng OOB. Đối chiếu subnet riêng này với mạng quản lý FortiLink.`, ""] : []),
    "## Chuẩn bị FortiLink trên Primary", "",
    `4. Nếu thiếu aggregate, dùng \`${fgcpFortiLinkEnableFile}\` để bật Switch Controller rồi đọc lại. Khi FortiLink chưa được tạo hoặc thiếu IPv4/DHCP, vào **WiFi & Switch Controller → FortiLink Interface** trên Primary. Tạo hoặc chỉnh aggregate \`fortilink\` trong root với hai member ${uplinkNames}, IP/netmask đã cấp, Security Fabric và DHCP. Bật NTP server lắng nghe trên \`fortilink\`. Sau khi cấu hình dịch vụ, dán lại \`show full-configuration system interface fortilink\`.`,
    `5. Dùng lệnh preflight để xác nhận ${uplinkNames} còn trống hoặc chỉ thuộc aggregate này. ${uplinkCheck ? `${uplinkCheck} ` : ""}Nếu có member cũ, kiểm tra aggregate, VLAN con và các đối tượng sử dụng trước khi thay toàn bộ member. Xác nhận VLAN quản lý 4094, IPv4 DHCP còn hai địa chỉ, DHCP dùng \`ntp-service local\`, NTP \`server-mode enable\` lắng nghe trên FortiLink. Xác nhận FortiLink chưa quản lý switch. ${mclag ? "Với aggregate của cặp mới đang cô lập mà wizard đọc là MCLAG, bật Split trong màn hình FortiLink Interface rồi đọc lại. " : ""}Nạp \`${fgcpFortiLinkControllerFile}\` trên Primary và kiểm tra đồng bộ hai firewall.`,
    `6. Đọc lại cấu hình FortiLink từ Primary. Xác nhận member ${uplinkNames}, Split bật, LACP Active, min-links 1, neighbor detect fortilink và tắt auto-authorize. Kiểm tra auto-network và cổng trên cả hai switch. Nối ${portA} của Primary hiện tại đến switch A và authorize theo serial. Nối ${mclag ? "ICL-1 làm ISL ban đầu" : "ISL A–B"} rồi authorize switch B. ${mclag
      ? "Giữ ICL-2, uplink của Primary đến B và hai uplink của Secondary rời."
      : `Xác nhận cả hai online, ISL đúng cổng và ${portA} chuyển tiếp trước khi nối ba uplink còn lại theo bảng.`}`, "",
    ...(mclag ? [
      "## Tạo ICL, tắt Split và kiểm tra dự phòng", "",
      `7. Khi cả hai switch Authorized/Up, nạp \`${fgcpFortiLinkMclagIclFile}\` trên Primary. Giữ STP trên ICL và \`mclag-stp-aware\` trên hai switch. Nối ICL-2 sau khi ICL-1 chuyển tiếp. Đối chiếu \`up(2/2)\`, đúng các đầu dây và dán hai bảng ICL/consistency.`,
      `8. Khi ba uplink còn lại đang rời, nạp \`${fgcpFortiLinkMclagActivateFile}\` trên Primary. Kiểm tra Split đã tắt và \`lacp-ha-secondary enable\` đã đồng bộ. Nối uplink Primary còn lại đến switch B, kiểm tra hai member Primary cùng aggregator, rồi nối hai uplink Secondary theo bảng.`,
      "9. Khi còn cô lập cáp dữ liệu, thử từng uplink, từng dây ICL và chuyển Primary. Sau mỗi lần thử, khôi phục cáp và chờ hai FortiGate in-sync. Đọc lại HA, aggregate, hai switch, ICL và LACP trên chính Primary hiện tại trước khi nạp VLAN. Đối chiếu VLAN chưa dùng và cổng dữ liệu static ngoài trunk quản trị.",
    ] : [
    "## Kiểm tra chuyển đổi và nạp VLAN", "",
    "7. Dùng `diagnose netlink aggregate name fortilink` trên Primary để xác định member COLLECTING_DISTRIBUTING. Cổng standby có thể Down. Kiểm tra hai đầu ISL bằng `diagnose switch trunk list`. Với cáp dữ liệu rời, thử mất uplink đang chạy, xác nhận uplink còn lại tiếp quản, rồi khôi phục. Thử chuyển firewall Primary trong ca riêng và phục hồi đủ hai node in-sync. Đừng gán monitor cho từng member standby của FortiLink.",
    `8. Từ Primary sau thử nghiệm, đọc lại HA, FortiLink và \`${fortiLinkConnCommand}\`. Đối chiếu cả hai serial \`Authorized/Up\`, firmware và đồng bộ, cùng model trên nhãn/console của mỗi switch. Kiểm tra các cổng dự kiến là cổng static ngoài LAG hoặc trunk quản trị, VLAN ID và tên chưa dùng. Kiểm tra VLAN quarantine đã có và các cổng/mẫu policy dùng Allowed VLANs = ALL.`,
    ]),
    ...(plan.assignments.a.length || plan.assignments.b.length ? [settings.quarantineVlan
      ? "   Trên các cổng đã gán, tệp giữ VLAN quarantine đã khai báo và thay các danh sách allowed/untagged còn lại theo thiết kế. Đối chiếu tên interface quarantine thực tế trước khi nạp."
      : "   Trên các cổng đã gán, tệp thay danh sách allowed/untagged. Chỉ để trống VLAN quarantine khi các cổng này không dùng quarantine-by-VLAN."] : []),
    ...([...plan.assignments.a, ...plan.assignments.b].some(({ lag }) => lag) ? [fortiLinkLagReview, ""] : []),
    ...fortiLinkMclagDataNotes(plan),
    `${mclag ? "10" : "9"}. Sao lưu rồi nạp \`${mclag ? fgcpFortiLinkMclagNetworkFile : fgcpFortiLinkNetworkFile}\` một lần trên Primary hiện tại. Nạp khối VLAN Layer 2 trước, rồi nạp khối cổng theo serial. Dừng nếu CLI báo lỗi hoặc tạo bản ghi switch mới. Kiểm tra đồng bộ, native/tagged, VLAN quarantine và lưu lượng.`,
    mclag ? "11. Thử mất toàn bộ ICL trong lab khi cáp dữ liệu còn rời. Ghi thời gian phục hồi khi thử mất riêng từng firewall, switch hoặc đường kết nối."
      : "10. Trong lab, kiểm tra lưu lượng khi mất uplink, mất từng firewall, mất từng switch, mất ISL và cấp nguồn đồng thời cả hệ thống. Ghi riêng thời gian phục hồi lưu lượng và thời gian FortiSwitch được quản lý lại. Cấp nguồn đồng thời từng gây lỗi LACP trong topology split HA trên 7.6.", "",
    "## Hoàn tác", "",
    mclag ? "- Cô lập cáp dữ liệu và ba uplink còn lại. Giữ đường từ Primary hiện tại đến A và ICL-1, bật lại Split trước khi thay đổi hoặc tháo ICL. Xác nhận đường quản lý ổn định rồi khôi phục từ bản sao cấu hình."
      : "- Giữ console và tách cáp dữ liệu. Tháo các uplink FortiLink trước khi khôi phục member hoặc đổi split. Khôi phục cấu hình từ bản sao đúng cụm. Nếu tách một node FGCP, cô lập dữ liệu node đó trước khi ngắt heartbeat. Đối chiếu chế độ deauthorize trước khi thao tác trên FortiSwitch.", "",
    ...(result.issues.length ? ["## Mục cần hoàn thành trong wizard", "", ...result.issues.map(({ message }) => `- ${message}`), ""] : []),
    "## Tài liệu Fortinet", "",
    `- [FGCP HA và heartbeat](${release}/administration-guide/849059/ha-heartbeat-interface)`,
    `- [Phần cứng ${device.model}](${hardware.hardwareGuide})`,
    ...(oob.plan ? [`- [Fortinet · Quản trị OOB từng node](${fgcpOobDocs(device.version)})`] : []),
    ...[a.model, b.model].flatMap((model, index) => model && (index === 0 || model.model !== a.model?.model)
      ? model.sources.filter(({ label }) => /QSG|Sơ đồ cổng/.test(label)).map(({ label, url }) => `- [${label}](${url})`) : []),
    `- [Topology FGCP và FortiLink Split](${topology})`, `- [FortiLink Compatibility](${compat})`,
    `- [Chuẩn bị và đấu FortiLink](${fortiLinkGuide}/173260/configuring-fortilink)`,
    `- [Các topology hỗ trợ Split](${standaloneBehavior})`, `- [Trạng thái chỉ đọc trên Primary](${primaryBehavior})`,
    ...(mclag ? [`- [Topology FGCP và MCLAG](${mclagTopology})`, `- [Thứ tự onboard tier-1](${mclagSequence})`] : []),
    `- [Khôi phục sau khi cấp nguồn đồng thời](${powerOnIssue})`,
    "- [Lỗi 1264664 · Chế độ FortiLink neighbor detect](https://docs.fortinet.com/document/fortiswitch/7.6.8/fortilink-release-notes/55061/known-issues)", "",
  ].join("\n") });
  return result;
}
