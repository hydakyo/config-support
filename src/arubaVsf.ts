import type { VsfInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { renderArubaVsf } from "./platforms/aruba.ts";
import { preflightFilename } from "./preflight.ts";
import { vsfCablePairs, vsfMadCandidates, vsfMadDesign, vsfMadVlan, vsfProfile, vsfTargetMessage } from "./vsfCatalog.ts";
import { validVsfSerial, vsfChainProtectionCommands, vsfProtectionCommands, vsfSplitStatusCommand } from "./vsfObservation.ts";

export const vsfSplitFilename = "01-vsf-split-detect.cli";
export const vsfChainFilename = "00-vsf-chain-setup.cli";
export const vsfChainLinkFilename = "00-vsf-conductor-link.cli";
const autoStackFilename = "00-vsf-auto-stack.cli";
const baselineName = "02-vsf-baseline.cli";
const interfacesName = "03-vsf-interfaces.cli";
const docs = "https://arubanetworking.hpe.com/techdocs";
const guide = `${docs}/AOS-CX/10.16/HTML/vsf/Content`;
const splitGuide = `${guide}/VSF_cmds/vsf-spl-det-mgmt.htm`;
const madGuide = `${guide}/VSF_cmds/vsf-spl-det-vlan.htm`;
const sources = [
  { label: "Auto-stacking qua console", url: `${guide}/Chp_Cfg_Task/depl-auto-cli.htm` },
  { label: "Cổng auto-stacking theo SKU", url: `${guide}/Chp_Pro_Fea_Det/aut-sta-res-int.htm` },
  { label: "Cách chọn Conductor và nối vòng", url: `${guide}/Chp_Cfg_Task/pre-vsf-con-aut-joi.htm` },
  { label: "Split detection qua MGMT", url: splitGuide },
  { label: "Xác minh trạng thái split detection", url: `${guide}/VSF_cmds/sho-vsf-split-detection.htm` },
  { label: "Kiểm tra cổng VSF theo từng member", url: `${guide}/VSF_cmds/sho-vsf-lin.htm` },
  { label: "LACP qua hai member", url: `${guide}/Chp_Pro_Fea_Det/lin-agg.htm` },
];
const chainSources = [
  { label: "Chain hai member", url: `${guide}/Chp_Intro/con-top.htm` },
  { label: "Chuẩn bị nhiều cổng trên một VSF link", url: `${guide}/Chp_FAQ/faq-aut-sta.htm` },
  { label: "Thứ tự chuẩn bị Conductor", url: `${guide}/vsf-res.htm` },
  { label: "Tốc độ cổng VSF đồng nhất", url: `${guide}/Chp_Pro_Fea_Det/vsf-port-speeds.htm` },
  { label: "Cấu hình link", url: `${guide}/VSF_cmds/link.htm` },
  { label: "Khai báo SKU member", url: `${guide}/VSF_cmds/typ-vsf.htm` },
  { label: "Secondary member", url: `${guide}/VSF_cmds/vsf-sec-mem.htm` },
  { label: "Split detection qua MAD VLAN", url: madGuide },
  { label: "Kiểm tra bốn đầu cáp", url: `${guide}/VSF_cmds/sho-vsf-lin-det.htm` },
  ...sources.filter(({ label }) => label === "Xác minh trạng thái split detection" || label === "LACP qua hai member"),
];

export function updateVsfNetwork(config: VsfInput, patch: Record<string, string>): VsfInput {
  return {
    ...config, vlans: patch.vlans ?? config.vlans, ports: patch.ports ?? config.ports,
    lags: patch.lags ?? config.lags, svis: patch.svis ?? config.svis, reviewed: undefined,
  };
}

export function generateVsf(input: ProjectInput, settings: VsfInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  const profile = vsfProfile(device);
  if (!device || !profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: vsfTargetMessage });
    return result;
  }
  const { vlans, ports, lags, svis, member1Serial, member2Serial, observation, splitUp } = settings;
  const { idle, serviceVrf, dns, ntp, syslog, syslogTransport, syslogPort, stp } = input.platform ?? {};
  const output = renderArubaVsf({ ...input, platform: {
    idle: idle ?? "", serviceVrf: serviceVrf ?? "", dns: dns ?? "", ntp: ntp ?? "",
    syslog: syslog ?? "", syslogTransport: syslogTransport ?? "", syslogPort: syslogPort ?? "",
    stp: stp ?? "", vlans, ports, lags, svis,
  } }, device);
  const deviceIssues = new Set(issues.filter(({ section }) => section === "device").map(({ path }) => path));
  issues.push(...output.issues.filter(({ path }) => !deviceIssues.has(path)));
  result.switching = output.switching;
  const { lower, speed, cable, optics, family } = profile;
  const chain = family === "6100";
  const wiring = vsfCablePairs(lower);
  const mad = chain ? vsfMadDesign(device, settings) : undefined;

  const serial1Valid = !member1Serial || validVsfSerial(member1Serial);
  const serial2Valid = !member2Serial || validVsfSerial(member2Serial);
  const serialsDistinct = !member1Serial || !member2Serial || member1Serial.toLowerCase() !== member2Serial.toLowerCase();
  const stackPresent = serial1Valid && serial2Valid && serialsDistinct &&
    ((observation?.conductor === 1 && observation.standby === 2) ||
    (observation?.conductor === 2 && observation.standby === 1)) &&
    (chain ? observation.topology === "chain" && ["none", "vlan"].includes(observation.splitDetection)
      : observation.topology !== "chain" && ["none", "mgmt"].includes(observation.splitDetection));
  const madMatches = mad && observation?.madVlan === mad.vlan && mad.ports.every((port, index) => observation.madPorts?.[index] === port);
  const observedMadUnresolved = chain && observation?.splitDetection === "vlan" && !madMatches;
  const protectedStack = stackPresent && splitUp === true && (chain
    ? observation.splitDetection === "vlan" && madMatches : observation.splitDetection === "mgmt");
  const hostnameValid = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }
  if (!serial1Valid) report("member1Serial", "Nhập serial chassis hợp lệ của member 1 hoặc để trống.");
  if (!serial2Valid) report("member2Serial", "Nhập serial chassis hợp lệ của member 2 hoặc để trống.");
  else if (!serialsDistinct) report("member2Serial", "Chọn serial khác member 1.");
  if (chain && !mad) {
    if (!vsfMadVlan(device, settings)) report("madVlan", "Chọn một ID từ 2 đến 4094 dành riêng cho MAD VLAN.");
    if (!vsfMadCandidates(device, 1).some(({ name }) => name === settings.madPort1)) report("madPort1", "Chọn cổng RJ45 riêng cho MAD trên member 1.");
    if (!vsfMadCandidates(device, 2).some(({ name }) => name === settings.madPort2)) report("madPort2", "Chọn cổng RJ45 riêng cho MAD trên member 2.");
  }
  if (chain && !observation && settings.prepReviewed !== true) {
    report("prepReviewed", "Đối chiếu hai switch xuất xưởng, console và cáp trước khi tải CLI chuẩn bị Chain.", true);
  }
  if (!stackPresent) report("observation", `Dán kết quả show vsf detail để đối chiếu hai switch, ${chain ? "Chain" : "vòng VSF"} và phiên bản.`, !observation);
  else if (chain && observation.madVlan && mad && observation.madVlan !== mad.vlan) {
    report("madVlan", "VLAN MAD đã đọc khác thiết kế. Kiểm tra và xử lý cấu hình trên console trước khi đọc lại trạng thái.");
  } else if (observedMadUnresolved && mad && observation.madPorts) {
    const field = observation.madPorts[0] !== mad.ports[0] ? "madPort1" : "madPort2";
    report(field, "Cổng MAD đã đọc khác thiết kế. Đối chiếu và xử lý trên console trước khi dùng lại cổng cho dữ liệu.");
  } else if (!protectedStack) report("splitUp", `Thiết lập split detection qua ${chain ? "MAD VLAN" : "MGMT"} rồi dán nhóm lệnh để kiểm tra serial, cổng VSF và trạng thái Up.`, true);
  else if (settings.reviewed !== true) report("reviewed", "Đối chiếu serial, tốc độ cáp và cấu hình các cổng dữ liệu trước khi tải CLI.", true);

  const designValid = hostnameValid && serial1Valid && serial2Valid && serialsDistinct;
  if (designValid && !observation) {
    if (chain) {
      const stages = [
        { file: vsfChainFilename, title: "VSF Chain · Chuẩn bị member 2",
          cli: ["configure terminal", "vsf member 2", ` type ${device.model.toLowerCase()}`,
            ` link 1 ${wiring[0][1]},${wiring[1][1]}`, " exit", "vsf secondary-member 2", ""].join("\n"),
          detail: "Nạp trên console member 1 khi hai switch còn đứng riêng và cáp đang rời. Đối chiếu rồi xác nhận tại prompt nếu được hỏi." },
        { file: vsfChainLinkFilename, title: "VSF Chain · Tạo Link 1 trên Conductor",
          cli: ["configure terminal", "vsf member 1", ` link 1 ${wiring[0][0]},${wiring[1][0]}`, " exit", "end", ""].join("\n"),
          detail: "Sau khi chuẩn bị xong member 2, về dấu nhắc # trên console member 1 rồi dán khối này. Giữ cáp rời tới khi kiểm tra xong." },
      ];
      for (const stage of stages) {
        previewBlocks.push(stage);
        if (settings.prepReviewed === true) files.push({ name: stage.file, text: stage.cli, detail: stage.detail });
      }
    } else {
      previewBlocks.push({ file: autoStackFilename, title: "VSF · Khởi động ghép vòng", cli: "configure terminal\nvsf start-auto-stacking\n",
        detail: "Chạy qua console của member 1 trên hai switch xuất xưởng đã nối cáp VSF đúng bảng. Đối chiếu trước khi xác nhận tại prompt." });
    }
  }
  if (designValid && (!observation || (stackPresent && observation.splitDetection === "none")) && (!chain || mad)) {
    const cli = mad ? ["configure terminal", `vlan ${mad.vlan}`, " exit", ...mad.ports.flatMap((port) => [
      `interface ${port}`, ` vlan access ${mad.vlan}`, " no shutdown", " exit",
    ]), `vsf split-detect vlan ${mad.vlan}`, "end", ""].join("\n") : "configure terminal\nvsf split-detect mgmt\nend\n";
    const detail = mad ? "Nạp qua Conductor sau khi ghép Chain. Kiểm tra VLAN và hai cổng MAD còn trống, giữ cáp MAD rời tới khi hai cổng đã ở đúng VLAN."
      : "Nạp qua Conductor khi vòng VSF đã ghép, hai cổng MGMT đã nối và split detection còn ở trạng thái None.";
    const title = `VSF · Split detection qua ${chain ? "MAD VLAN" : "MGMT"}`;
    previewBlocks.push({ file: vsfSplitFilename, title, cli, detail });
    if (stackPresent) {
      files.push({ name: vsfSplitFilename, text: cli, detail });
      blocks.push({ file: vsfSplitFilename, title, cli });
    }
  }
  const ready = protectedStack && settings.reviewed === true && hostnameValid;
  if (designValid) {
    const baseline = output.blocks.filter(({ file }) => file !== "02-interfaces.cli");
    if (baseline.length) {
      const cli = baseline.map(({ cli }) => cli.trimEnd()).join("\n\n") + "\n";
      const detail = "Nạp qua console Conductor. Kiểm tra truy cập quản trị và dịch vụ trước khi nối data.";
      previewBlocks.push({ file: baselineName, title: "VSF · Baseline quản trị chung", cli, detail });
      if (ready) {
        files.push({ name: baselineName, text: cli, detail });
        for (const block of baseline) blocks.push({ ...block, file: baselineName });
      }
    }
    const network = output.blocks.find(({ file }) => file === "02-interfaces.cli");
    if (network && (!chain || (mad && !observedMadUnresolved))) {
      const detail = `Nạp một lần trên Conductor. Cổng VSF${chain ? " và MAD" : ""} được giữ riêng. LACP có thể dùng cổng trên cả hai member.`;
      previewBlocks.push({ ...network, file: interfacesName, detail });
      if (ready) {
        files.push({ name: interfacesName, text: network.cli, detail });
        blocks.push({ ...network, file: interfacesName });
      }
    }
  }
  result.baselineItems = [
    ...(output.controls ?? []).map((item) => !ready && item.status === "emit" ? { ...item, status: "missing" as const } : item),
    {
      id: "vsf-split-detection", group: "Virtual Switching Framework", code: "CX-VSF-01",
      label: `Split detection qua ${chain ? "MAD VLAN" : "MGMT"}`,
      value: protectedStack ? "Đã đọc trạng thái Up" : chain ? mad ? `VLAN ${mad.vlan} · ${mad.ports.join(" ↔ ")}` : "Chưa chọn VLAN và cổng"
        : "Hai cổng MGMT cùng mạng Layer 2 hoặc nối trực tiếp",
      status: files.some(({ name }) => name === vsfSplitFilename) ? "emit" : protectedStack ? "manual" : "missing",
      source: "Baseline khuyến nghị", criterion: `Đường ${chain ? "MAD" : "MGMT"} phát hiện hai phần còn hoạt động khi mất cả hai cáp VSF.`,
      evidence: vsfSplitStatusCommand, url: chain ? madGuide : splitGuide,
    },
  ];
  const verificationCommands = chain ? vsfChainProtectionCommands : vsfProtectionCommands;
  files.unshift({
    name: preflightFilename, detail: `Kiểm tra model, phiên bản, cổng VSF và đường ${chain ? "MAD" : "MGMT"}.`,
    text: [...new Set([
      "show version", "show system", "show vsf", ...verificationCommands, "show vsf link detail",
      "show running-config vsf", ...(mad ? [`show vlan ${mad.vlan}`, ...mad.ports.map((port) => `show interface ${port}`)] : []),
      ...output.preflight,
    ])].join("\n") + "\n",
  });
  const protection = chain ? "MAD VLAN" : "MGMT";
  const phase = protectedStack ? `Đã đối chiếu bốn đầu cáp VSF và split detection qua ${protection} ở trạng thái Up.`
    : stackPresent ? `Đã đọc stack VSF. Đang chờ xác minh split detection qua ${protection}.`
      : "Đang chờ kết quả show vsf detail của hai member.";
  const connectionSteps = chain ? [
    `- [ ] Giữ cáp rời. Qua console switch chọn làm member 1, nạp \`${vsfChainFilename}\` để khai báo member 2. Đối chiếu đúng đích trước khi trả lời prompt. Sau đó về dấu nhắc # và nạp \`${vsfChainLinkFilename}\` để cấu hình hai cổng Link 1 trên Conductor sau cùng. Kiểm tra show running-config vsf. Giữ switch còn lại xuất xưởng và Autojoin Eligible.`,
    "- [ ] Nối cáp A từ cổng số cao của member 1 trước. Chờ member 2 gia nhập. Sau đó nối cáp B và đối chiếu cả bốn đầu cáp bằng show vsf link detail. Kiểm tra tốc độ của cả hai dây theo SKU.",
  ] : [
    "- [ ] Nối hai cáp theo bảng. Dùng console USB-C của thiết bị chọn làm member 1. Với thiết bị mới xuất xưởng, đăng nhập admin và đặt mật khẩu trực tiếp nếu được hỏi. Giữ member 2 ở mặc định. Vào configure terminal, chạy vsf start-auto-stacking trên member 1 và xác nhận tại prompt. Chờ peer khởi động lại và gia nhập. Với thiết bị vừa zeroize, dùng quy trình LED Stk của HPE khi chưa đặt mật khẩu.",
  ];
  files.push({
    name: "review-checklist.md", detail: "Đấu dây theo SKU, ghép VSF, cấu hình split detection và kiểm tra chuyển vai trò.",
    text: [
      "# Review triển khai Aruba VSF", "",
      `- Hai Aruba CX ${family} (${device.model}) mới · AOS-CX ${device.version} · ${chain ? `Chain với hai cáp ${speed} trong VSF Link 1` : `hai đường VSF ${speed}`}.`,
      `- ${phase}`,
      ...(stackPresent ? [`- Member ${observation.conductor} Conductor và member ${observation.standby} Standby theo kết quả đã đọc.`] : []),
      "", "## Đấu hai đường VSF và ghép stack", "",
      `- [ ] Qua console từng switch, xác nhận đúng SKU ${device.model} và cùng AOS-CX ${device.version}. Dùng show vsf để kiểm tra Standalone và show vsf detail để xem điều kiện Autojoin. Giữ các cổng tới mạng dữ liệu, ZTP và Central rời trong quá trình ghép.`,
      `- [ ] Dán nhãn member 1 và 2 theo serial thực tế. Chuẩn bị hai cáp cùng tốc độ (${cable}).`,
      ...(speed === "10G" && optics ? [`- [ ] Đối chiếu mã part nội bộ 4x4 của từng DAC với ma trận HPE dành cho CX ${family} trước khi đấu cáp.`] : []), "",
      "| Cáp | Member 1 | Member 2 |", "| --- | --- | --- |",
      ...wiring.map(([a, b], index) => `| ${index === 0 ? "A" : "B"} | ${a} | ${b} |`),
      ...(chain ? [`| MAD | ${mad?.ports[0] ?? "TBD"} | ${mad?.ports[1] ?? "TBD"} |`] : []), "",
      ...connectionSteps,
      "- [ ] Đối chiếu show vsf link detail với bảng đấu dây. Cả bốn đầu cáp cần up, mã S và đúng cổng phía đối diện. Kiểm tra cả hai cáp dùng đúng tốc độ, rồi dán show vsf detail vào wizard.",
      "", `## Split detection qua ${protection}`, "",
      chain ? `- [ ] MAD VLAN ${mad?.vlan ?? "TBD"} dùng riêng một cổng access trên mỗi switch. Đối chiếu VLAN còn trống, không có SVI và hai cổng không thuộc LAG, trunk hay mạng đang dùng. Giữ cáp MAD rời đến khi nạp cấu hình đúng VLAN trên hai cổng, rồi nối trực tiếp theo bảng.`
        : "- [ ] Nối hai cổng MGMT vào cùng mạng Layer 2 quản trị độc lập với các đường VSF. Nếu nối trực tiếp, bố trí đường quản trị khác hoặc dùng console. Xác nhận interface mgmt đã bật.",
      `- [ ] Nếu Split Detection Method là None, nạp \`${vsfSplitFilename}\` qua Conductor. Dán cả nhóm ${verificationCommands.join(", ")} từ cùng console để đối chiếu serial, cổng và trạng thái Up.`,
      `- [ ] Nếu mất cả hai cáp VSF khi hai switch còn nguồn, ${protection} giúp nhận biết hai phần. Phần chứa member chính giữ cổng dữ liệu hoạt động. Phần chứa member phụ hạ cổng dữ liệu đến khi ghép lại hoặc member chính đi xuống.`,
      "", "## Nạp cấu hình chung và kiểm tra", "",
      "- [ ] Sau khi stack ổn định và split detection Up, lưu checkpoint. Dùng console Conductor và giữ cáp dữ liệu rời khi nhập tệp.",
      ...(files.some(({ name }) => name === baselineName) ? [`- [ ] Nạp \`${baselineName}\`. Đối chiếu AAA, đường quản trị và dịch vụ theo thiết kế.`] : []),
      ...(files.some(({ name }) => name === interfacesName) ? [`- [ ] Nạp \`${interfacesName}\`. Kiểm tra VLAN, SVI, STP, cổng access/trunk và LACP trước khi nối cáp dữ liệu.`] : []),
      ...output.checks.map((check) => `- [ ] ${check}`),
      `- [ ] Trong lab, thử từng cáp VSF, từng member và mất cả hai cáp khi đường ${protection} vẫn Up. Kiểm tra vai trò, cổng bị cô lập, LACP và lưu lượng. Khôi phục stack giữa các ca.`,
      "- [ ] Nếu cần hoàn tác baseline hoặc cấu hình mạng, dùng console và checkpoint đã lưu sau khi split detection Up. Đối chiếu show running-config vsf và bảo đảm cấu hình VSF khớp checkpoint trước khi khôi phục. Kiểm tra lại VSF, split detection và quản trị. Khi nghiệm thu đạt, lưu startup-config theo quy trình vận hành.", "",
      ...(issues.length ? ["## Mục cần xử lý trong wizard", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu HPE Aruba Networking", "",
      ...(chain ? chainSources : sources).map(({ label, url }) => `- [${label}](${url})`),
      ...(optics ? [`- [Ma trận DAC tương thích](${docs}/Switches/xcvrs/xcvr_guide/Content/${optics}.html)`] : []), "",
    ].join("\n"),
  });
  return result;
}
