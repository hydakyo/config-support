import { managedFortiSwitchOptions, standaloneFortiLinkHardware, type DeploymentOutput, type FortiLinkMclagInput, type MclagFortiLinkPair } from "./deployment.ts";
import { fortiLinkMclagConsistencyCommand, fortiLinkMclagIclCommand, fortiLinkMclagLagCommand } from "./fortiLinkMclagObservation.ts";
import { fortiLinkAggregateCommand, fortiLinkConnCommand } from "./fortiLinkObservation.ts";
import { checkedFortiLinkSwitch, fortiLinkSplitCheckCommands, fortiLinkSplitInterfaceCommands, planFortiLinkSplitNetwork } from "./fortiLinkSplit.ts";
import { fortiLinkDataLagChecks, fortiLinkLagReview, previewFortiLinkVlans, renderFortiLinkVlans } from "./managedFortiLink.ts";
import type { Block, DeviceCatalogEntry, PreviewBlock } from "./model.ts";
import { preflightFilename } from "./preflight.ts";
import { validHostname } from "./validator.ts";

export const fortiLinkMclagPrepFile = "02-fortilink-mclag-bootstrap.cli";
export const fortiLinkMclagIclFile = "03-fortilink-mclag-icl.cli";
export const fortiLinkMclagActivateFile = "04-fortilink-mclag-enable.cli";
export const fortiLinkMclagNetworkFile = "05-fortilink-mclag-vlans-ports.cli";

const transition = "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortilink-guide/801208/transitioning-from-a-fortilink-split-interface-to-a-fortilink-mclag";
const requirements = "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortilink-guide/801193/mclag-requirements";
const onboarding = "https://community.fortinet.com/fortiswitch-36/technical-tip-tier-1-mclag-icl-setup-and-troubleshooting-guide-145879";

export const fortiLinkMclagReadCommands = [fortiLinkMclagIclCommand, fortiLinkMclagConsistencyCommand, fortiLinkMclagLagCommand];
type MclagStageFile = NonNullable<Block["file"]>;
type CheckedSwitch = ReturnType<typeof checkedFortiLinkSwitch>;

const thirdPartyStpSource = "https://community.fortinet.com/fortiswitch-36/technical-tip-designing-implementing-and-troubleshooting-mclag-on-fortiswitches-managed-by-fortigate-221419";
const thirdPartyStp = "Với switch đối tác hãng khác, đối chiếu cấu hình mclag-stp-bpdu single trên cặp trước khi nối cáp dữ liệu.";

function needsThirdPartyStpNote(plan: ReturnType<typeof planFortiLinkSplitNetwork>) {
  return [...plan.assignments.a, ...plan.assignments.b].some(({ lag }) => lag?.mclag);
}

export function fortiLinkMclagDataNotes(plan: ReturnType<typeof planFortiLinkSplitNetwork>) {
  return needsThirdPartyStpNote(plan) ? [`${thirdPartyStp} [Hướng dẫn STP của Fortinet](${thirdPartyStpSource})`, ""] : [];
}

export function appendFortiLinkMclagStages(result: DeploymentOutput, settings: MclagFortiLinkPair,
  plan: ReturnType<typeof planFortiLinkSplitNetwork>, context: {
    a: CheckedSwitch;
    b: CheckedSwitch;
    online: boolean;
    splitApplied: boolean;
    mclagApplied: boolean;
    aggregateField: "aggregate" | "aggregateState";
    target: string;
    iclDetail: string;
    activateDetail: string;
    files: { icl: MclagStageFile; activate: MclagStageFile; network: MclagStageFile };
  }) {
  const { a, b, online, splitApplied, mclagApplied, target, files } = context;
  const peerHealthy = settings.iclVerified === true && settings.iclConsistencyVerified === true && settings.iclReviewed === true;
  const active = mclagApplied && online && peerHealthy && settings.lagVerified === true;
  const networkRequested = Boolean(settings.vlans.trim() || settings.a.ports.trim() || settings.b.ports.trim());
  const previews = result.previewBlocks ??= [];
  function pending(path: string, message: string) {
    result.issues.push({ path: `deployment.${path}`, message, section: "interfaces", severity: "error", pending: true });
  }
  function issue(path: string, message: string) {
    result.issues.push({ path: `deployment.${path}`, message, section: "interfaces", severity: "error" });
  }
  function release(file: MclagStageFile, title: string, cli: string, detail: string) {
    result.blocks.push({ file, title, cli });
    result.files.push({ name: file, text: cli, detail });
  }
  if (networkRequested || splitApplied || mclagApplied) {
    if (!a.serial) issue("a.serial", "Nhập serial switch A để kiểm tra phiên FortiLink.");
    if (!b.serial) issue("b.serial", "Nhập serial switch B để kiểm tra phiên FortiLink.");
    if (!online) pending("observation", "Đọc kết quả cả hai serial Authorized/Up trên fortilink.");
    else if (!settings.iclVerified) pending("iclVerified", "Đọc ICL để đối chiếu hai peer và cặp cổng trên từng switch.");
    else if (!settings.iclConsistencyVerified) pending("iclConsistencyVerified", "Đọc consistency để xác nhận ICL Up cùng LACP và STP khớp.");
    else if (!settings.iclReviewed) pending("iclReviewed", "Xác nhận cả hai đường ICL đang chuyển tiếp và đối chiếu thứ tự nạp.");
    else if (splitApplied) pending(context.aggregateField, "Sau khi tắt Split, nối các uplink còn lại theo bảng rồi đọc lại aggregate.");
    else if (!settings.lagVerified) pending("lagVerified", "Đọc FortiLink LACP để kiểm tra cả hai uplink thu phát trên cùng aggregator.");
    else if (networkRequested && settings.reviewed !== true) pending("reviewed", "Đối chiếu đồng bộ, cổng dữ liệu và kết quả thử dự phòng trước khi tải tệp.");
  }
  if (splitApplied && online && !peerHealthy) {
    const icl = ["config switch-controller managed-switch", ...[a, b].flatMap(({ serial, isl, icl2 }) => [
      `    edit "${serial}"`, "        config ports", ...[isl, icl2].flatMap((port) => [
        `            edit "${port}"`, '                set lldp-profile "default-auto-mclag-icl"', "            next",
      ]), "        end", "    next",
    ]), "end", ""].join("\n");
    release(files.icl, `${target} · Gán LLDP cho hai đường ICL`, icl, context.iclDetail);
  }
  if (splitApplied && online && peerHealthy) {
    release(files.activate, `${target} · Bật hai uplink FortiLink`, [
      "config system interface", '    edit "fortilink"', "        set fortilink-split-interface disable", "    next", "end", "",
    ].join("\n"), context.activateDetail);
  }
  if (plan.vlans.size && !plan.issues.length) {
    const title = `${target} · VLAN và cổng hai switch MCLAG`;
    const stpDetail = needsThirdPartyStpNote(plan) ? ` ${thirdPartyStp}` : "";
    if (active && settings.reviewed === true && !result.issues.length && a.serial && b.serial) {
      release(files.network, title, renderFortiLinkVlans(plan.vlans, [
        { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
      ], settings.quarantineVlan), `Nạp trên ${target} sau khi đối chiếu ICL và cả hai uplink đang thu phát.${stpDetail}`);
    } else {
      const preview = previewFortiLinkVlans(files.network, title, plan.vlans, [
        { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
      ], settings.quarantineVlan);
      previews.push(a.serial && b.serial ? {
        ...preview, detail: `Nạp trên ${target} sau khi hai switch báo Authorized/Up, ICL và cả hai uplink đang chuyển tiếp.${stpDetail}`,
      } : preview);
    }
  }
}

export function renderFortiLinkMclag(settings: FortiLinkMclagInput, device: DeviceCatalogEntry, hostname: string): DeploymentOutput {
  const previewBlocks: PreviewBlock[] = [];
  const result: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [], previewBlocks };
  const report = (path: string, message: string, pending = false) => {
    result.issues.push({ path: `deployment.${path}`, message, section: "interfaces", severity: "error", ...(pending ? { pending: true } : {}) });
  };
  const switches = managedFortiSwitchOptions(device, "mclag");
  const hardware = standaloneFortiLinkHardware(device);
  const [firmware] = switches;
  if (!hardware || !firmware) {
    result.issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn FortiGate có profile FortiLink MCLAG trên FortiOS 7.6.8 build 3744." });
    return result;
  }
  const { fortiLink: [portA, portB], fortiLinkMedium: medium } = hardware;
  const a = checkedFortiLinkSwitch(settings.a, "a", switches, report, medium);
  const b = checkedFortiLinkSwitch(settings.b, "b", switches, report, medium);
  if (a.model && (!b.model || a.model.model !== b.model.model)) report("a.model", "Chọn lại một SKU cho cả hai FortiSwitch.");
  for (const [side, checked] of [["a", a], ["b", b]] as const) {
    if (settings[side].serial && !checked.serial) report(`${side}.serial`, "Nhập serial gồm 16 chữ in hoa hoặc chữ số.");
  }
  if (a.serial && a.serial === b.serial) report("b.serial", "Nhập hai serial FortiSwitch khác nhau.");
  const validSerials = Boolean(a.serial && b.serial && a.serial !== b.serial);
  const topologyReady = validHostname(hostname) && result.issues.length === 0;
  result.designReady = topologyReady;
  const management = settings.management;
  const split = settings.aggregateState === "split";
  const mclag = settings.aggregateState === "mclag";
  const observation = settings.observation;
  const online = Boolean(management && (split || mclag) && validSerials && observation &&
    observation.switchIdA === a.serial && observation.switchIdB === b.serial &&
    observation.switchVersion === firmware.version && observation.switchBuild === firmware.build);
  const plan = planFortiLinkSplitNetwork(device, settings);
  if (topologyReady) {
    if (!management) report("aggregateState", "Đọc aggregate fortilink từ chính console FortiGate.", true);
    else if (!online && !mclag && settings.prepReviewed !== true && !split) {
      report("prepReviewed", "Đối chiếu dịch vụ FortiLink và cáp đang rời trước khi tải cấu hình bootstrap.", true);
    }
  }
  result.issues.push(...plan.issues);
  result.files.push({ name: preflightFilename, detail: "Lệnh đọc FortiLink, ICL, LACP và VLAN trên FortiGate.", text: [
    ...new Set(["get system status", "get system ha status", "show system dhcp server", "show system ntp",
      "show switch-controller managed-switch", fortiLinkConnCommand, ...fortiLinkSplitCheckCommands,
      ...fortiLinkMclagReadCommands, "show system interface"]),
    ...fortiLinkDataLagChecks([{ switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b }]),
    "",
  ].join("\n") });

  if (topologyReady && !observation && (!mclag || settings.prepReviewed === true)) {
    const cli = ["config system global", "    set switch-controller enable", "end", "",
      "config system interface", '    edit "fortilink"', ...fortiLinkSplitInterfaceCommands, "    next", "end", ""].join("\n");
    result.ready = Boolean(management && settings.prepReviewed === true);
    const detail = `Dùng qua console ${hostname} khi cáp còn rời và aggregate đã có đúng member ${portA}, ${portB}.`;
    const block = { file: fortiLinkMclagPrepFile, title: "FortiGate · Chuẩn bị FortiLink ở chế độ Split", cli } as const;
    if (result.ready) {
      result.blocks.push(block);
      result.files.push({ name: block.file, text: cli, detail });
    } else {
      previewBlocks.push({ ...block, detail });
    }
  }
  if (topologyReady) appendFortiLinkMclagStages(result, settings, plan, {
    a, b, online, splitApplied: split, mclagApplied: mclag, aggregateField: "aggregateState", target: "FortiGate",
    iclDetail: `Giữ ${portB} và ICL-2 rời lúc gán profile.`,
    activateDetail: `Trên ${hostname}, nạp khi ICL đã chuyển tiếp và ${portB} đang rời. Sau đó nối ${portB} đến B.`,
    files: { icl: fortiLinkMclagIclFile, activate: fortiLinkMclagActivateFile, network: fortiLinkMclagNetworkFile },
  });

  result.files.push({ name: "review-checklist.md", detail: "Bảng cáp, thứ tự onboard và thử dự phòng MCLAG.", text: [
    "# FortiLink MCLAG · Một FortiGate và hai FortiSwitch mới", "",
    `- FortiGate ${validHostname(hostname) ? hostname : "TBD"} · ${device.model} · FortiOS ${device.version} build ${device.build} · VDOM root.`,
    ...[a, b].map(({ model, serial }, index) =>
      `- Switch ${index ? "B" : "A"} · ${model?.model ?? "TBD"} · ${serial ?? "TBD"} · FortiSwitchOS ${firmware.version} build ${firmware.build}.`),
    "", `## Bảng cáp · ${medium === "optical" ? "SFP+ 10 GbE" : "RJ45 1 GbE"}`, "",
    "| Mã | Đầu 1 | Đầu 2 | Thời điểm đấu |", "|---|---|---|---|",
    `| FL-A | FortiGate ${portA} | A ${a.uplink ?? "TBD"} | Sau khi nạp Split |`,
    `| ICL-1 | A ${a.isl ?? "TBD"} | B ${b.isl ?? "TBD"} | Sau khi authorize A |`,
    `| ICL-2 | A ${a.icl2 ?? "TBD"} | B ${b.icl2 ?? "TBD"} | Sau khi ICL-1 chuyển tiếp |`,
    `| FL-B | FortiGate ${portB} | B ${b.uplink ?? "TBD"} | Sau khi tắt Split |`, "",
    "## Thứ tự triển khai", "",
    `1. Đối chiếu model, firmware, serial và media hai đầu. Chuẩn bị console riêng và bản sao cấu hình. Giữ cáp dữ liệu và các đường trong bảng rời. Khi cần, bật Switch Controller tại **System → Feature Visibility** rồi mở **WiFi & Switch Controller → FortiLink Interface**. Kiểm tra aggregate đã có ${portA}, ${portB}, VLAN quản lý 4094, subnet, DHCP đủ hai IP, NTP lắng nghe và chế độ auto-discovery của hai switch mới.`,
    `2. Tải baseline FortiGate nếu cần. Nạp \`${fortiLinkMclagPrepFile}\`, đọc lại \`${fortiLinkAggregateCommand}\` để kiểm tra Split bật, auto-authorize tắt, LACP Active và min-links 1. Đấu FL-A và authorize đúng serial A, sau đó đấu ICL-1 để phát hiện và authorize B.`,
    `3. Khi cả hai switch Authorized/Up, kiểm tra ICL-1 đúng cổng và ICL-2 cùng FL-B đang rời. Nạp \`${fortiLinkMclagIclFile}\`. Kiểm tra ICL-1 đã chuyển thành MCLAG ICL, giữ STP và mclag-stp-aware. Nối ICL-2, kiểm tra cả hai đầu cùng chuyển tiếp và trunk ICL \`up(2/2)\`. Dán hai bảng ICL/consistency vào wizard.`,
    `4. Khi wizard hiện \`${fortiLinkMclagActivateFile}\`, nạp trên FortiGate khi FL-B đang rời. Kiểm tra Split đã tắt rồi nối FL-B. Đọc lại aggregate, bảng hai switch và ICL trên cùng console FortiGate. Xác nhận cả hai uplink cùng aggregator, partner và đang thu phát.`,
    `5. Đối chiếu VLAN chưa dùng, cổng dữ liệu ở chế độ static và VLAN quarantine hiện có trước khi nạp \`${fortiLinkMclagNetworkFile}\`. Dừng nếu CLI báo tạo bản ghi switch mới. Kiểm tra đồng bộ, access, trunk, STP và lưu lượng theo VLAN.`, "",
    ...([...plan.assignments.a, ...plan.assignments.b].some(({ lag }) => lag) ? [fortiLinkLagReview, ""] : []),
    ...fortiLinkMclagDataNotes(plan),
    "## Kiểm tra dự phòng và hoàn tác", "",
    "- Thử mất riêng mỗi uplink, mỗi link ICL và mỗi switch trong lab. Xác nhận đường còn lại chuyển tiếp và switch vẫn được quản lý. Thử mất toàn bộ ICL riêng, trong lúc cáp dữ liệu đang rời. FortiGate đơn vẫn là điểm lỗi chung của hai đường.",
    "- Nếu cần quay về Split, cô lập cáp dữ liệu và FL-B, bật lại Split khi còn ICL-1. Xác nhận FL-A chuyển tiếp trước khi chỉnh hoặc gỡ ICL. Hoàn nguyên các thiết lập khác từ bản sao cấu hình.",
    "", `[Chuyển từ Split sang MCLAG](${transition}) · [Yêu cầu MCLAG](${requirements}) · [Onboard tier-1](${onboarding})`, "",
  ].join("\n") });
  return result;
}
