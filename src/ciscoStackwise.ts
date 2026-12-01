import type { StackwiseInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { renderCiscoStackwise } from "./platforms/cisco.ts";
import { preflightFilename } from "./preflight.ts";
import { stackwiseProfile } from "./stackwiseCatalog.ts";
import { stackwiseDeploymentCommands } from "./stackwiseObservation.ts";

const baselineName = "01-stack-baseline.cli";
const interfacesName = "02-stack-interfaces.cli";
function stackwiseSources(family: "9200" | "9300", version: string, highSpeed: boolean) {
  const train = version.startsWith("17.15.") ? "15" : "18";
  const cisco = `https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst${family}`;
  const guides = `${cisco}/software/release/17-${train}/configuration_guide`;
  const stackPath = family === "9200" ? "ha" : "stck_mgr_ha";
  return [
    { label: `Quản lý StackWise · IOS XE 17.${train}`, url: `${guides}/${stackPath}/b_17${train}_stck_mgr_ha_${family}_cg/managing_switch_stacks.html` },
    { label: "Lắp adapter và cáp StackWise", url: family === "9200" ? `${cisco}/hardware/install/b-c9200-hig/installing_the_switch.html`
      : `${cisco}/hardware/install/b_c9300_hig/Installing-a-switch.html` },
    { label: "Kiểm tra vòng StackWise và SSO", url: "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/217684-verify-and-troubleshoot-stackwise-on-cat.html" },
    { label: `Cross-stack EtherChannel · IOS XE 17.${train}`, url: `${guides}/lyr2/b_17${train}_lyr2_${family}_cg/configuring_etherchannels.html` },
    ...(highSpeed ? [
      { label: `StackWise-1T · IOS XE 17.${train}`, url: `${guides}/stck_mgr_ha/b_17${train}_stck_mgr_ha_9300_cg/configuring_high_speed_stacking.html` },
      { label: "Cáp STACK-T1 cho Catalyst 9300X", url: "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/nb-06-cat9300-ser-data-sheet-cte-en.html" },
    ] : []),
  ];
}

export function updateStackwiseNetwork(config: StackwiseInput, patch: Record<string, string>): StackwiseInput {
  return {
    ...config, vlans: patch.vlans ?? config.vlans, ports: patch.ports ?? config.ports, lacp: patch.lacp ?? config.lacp,
    reviewed: undefined,
  };
}

export function generateStackwise(input: ProjectInput, settings: StackwiseInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  const profile = stackwiseProfile(device);
  if (!device || !profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn hai Catalyst cùng model và firmware có profile StackWise." });
    return result;
  }

  const { hostname } = input.device;
  const { timeout, ssh, dns, ntp } = input.platform ?? {};
  const { vlans, ports, lacp, observation } = settings;
  const { ringGbps, cable, kit, name: stackingName } = profile;
  const highSpeed = ringGbps === 1000;
  const output = renderCiscoStackwise({ ...input, platform: {
    timeout: timeout ?? "", ssh: ssh ?? "", dns: dns ?? "", ntp: ntp ?? "", vlans, ports, lacp,
    uplinkModule1: input.platform?.uplinkModule1 ?? "", uplinkModule2: input.platform?.uplinkModule2 ?? "",
  } }, device);
  issues.push(...output.issues.filter(({ path }) => path !== "device.hostname" ||
    !issues.some((issue) => issue.path === "device.hostname")));
  result.switching = output.switching;

  const proof = observation?.verification;
  const ringReady = observation && proof && proof.model === device.model && proof.version === device.version && proof.ringGbps === ringGbps &&
    ["switch", hostname.toLowerCase()].includes(proof.hostname.toLowerCase()) &&
    ((observation.activeMember === 1 && observation.standbyMember === 2) ||
     (observation.activeMember === 2 && observation.standbyMember === 1));
  if (!ringReady) issues.push({ path: "deployment.observation", section: "interfaces", severity: "error",
    ...(!observation ? { pending: true } : {}),
    message: `Dán nhóm lệnh từ cùng console để xác nhận hai member, vòng Full ${ringGbps}G và SSO.` });
  else if (settings.reviewed !== true) issues.push({ path: "deployment.reviewed", section: "interfaces", severity: "error", pending: true,
    message: `Xác nhận cả hai switch đúng ${device.model}, IOS XE ${device.version} và các điều kiện của stack trước khi xuất CLI.` });

  const deviceValid = !issues.some(({ severity, section }) => severity === "error" && section === "device");
  const ready = ringReady && settings.reviewed === true && deviceValid;
  result.baselineItems = (output.controls ?? []).map((item) => !ready && item.status === "emit" ? { ...item, status: "missing" } : item);
  if (deviceValid) {
    const networkDetail = "Nạp qua console Active. Đối chiếu VTP mode off trước khi tạo VLAN và giữ cáp dữ liệu rời.";
    for (const block of output.previewBlocks ?? []) {
      previewBlocks.push({ ...block, file: interfacesName, detail: [networkDetail, block.detail].filter(Boolean).join(" ") });
    }
    for (const block of output.blocks) {
      const baseline = block.file !== "02-interfaces.cli";
      const name = baseline ? baselineName : interfacesName;
      const detail = baseline ? "Nạp một lần qua console của switch Active sau khi xác minh stack."
        : networkDetail;
      previewBlocks.push({ ...block, file: name, detail });
      if (ready) {
        files.push({ name, text: block.cli, detail });
        blocks.push({ ...block, file: name });
      }
    }
  }
  const baselineEmitted = files.some(({ name }) => name === baselineName);
  const networkEmitted = files.some(({ name }) => name === interfacesName);
  files.unshift({
    name: preflightFilename,
    text: [...new Set([
      ...stackwiseDeploymentCommands, "show inventory", "show license summary", "show switch stack-ports summary", ...output.preflight,
      ...(highSpeed ? ["show switch stack-bandwidth"] : []),
    ])].join("\n") + "\n",
    detail: "Chạy qua console để so model, firmware, license, vai trò và hai đường StackWise.",
  });
  files.push({
    name: "review-checklist.md",
    detail: "Bảng đấu cáp, thứ tự nạp và cách kiểm tra chuyển vai trò Active.",
    text: [
      "# Review triển khai Cisco StackWise", "",
      `- Hai switch ${device.model} · IOS XE ${device.version} · ${stackingName} · thiết bị mới.`,
      ...(baselineEmitted ? [`- Hostname chung đã chọn · ${hostname}.`] : []),
      ringReady ? `- Kết quả show đã đọc · member ${observation.activeMember} Active, member ${observation.standbyMember} Standby, bốn đầu cáp OK.`
        : "- Đang chờ kết quả kiểm tra hai member và vòng StackWise.", "",
      "## Chuẩn bị và nối vòng StackWise", "",
      `- [ ] Dùng console kiểm tra từng switch còn độc lập. Cả hai phải đúng PID \`${device.model}\`, IOS XE \`${device.version}\`, cùng cấp license và cùng chế độ boot (INSTALL hoặc BUNDLE). Kiểm tra POST và sao lưu cấu hình từng switch.`,
      `- [ ] Ghi serial dự kiến của member 1 và 2. ${ringGbps === 320
        ? "Chuẩn bị bốn adapter và hai cáp. Trên từng đường StackWise dùng cùng loại adapter ở hai đầu: C9300L-STACK với STACK-T3, hoặc C9300L-STACK-A với STACK-T3A. "
        : kit ? `Chuẩn bị một ${kit} mỗi switch và hai cáp ${cable} cho cả vòng. Lắp adapter đúng dòng ở cả bốn đầu. `
          : `Chuẩn bị hai cáp Cisco ${cable} đúng chiều dài. `}Tắt nguồn hai switch, giữ cáp mạng rời và nối qua hai cổng StackWise phía sau.`, "",
      "| Cáp | Member 1 | Member 2 |", "| --- | --- | --- |",
      "| A | StackWise 1 | StackWise 2 |", "| B | StackWise 2 | StackWise 1 |", "",
      ...(highSpeed ? [
        "- [ ] Khi vòng đã nối đủ hai cáp, cấp nguồn cả hai switch xuất xưởng trong vòng một phút. Stack có thể tự khởi động lại lần hai để chuyển từ 480G sang 1000G trong 15 phút đầu. Sau khi cả hai member Ready, ghi lại member ID theo serial thực tế.",
        "- [ ] Nếu stack mới vẫn ở 480G sau khi đối chiếu cáp, giữ cáp dữ liệu rời. Qua console kiểm tra Stack Ring Speed và Stack Ring Next-boot Speed. Nếu cần đặt lại tốc độ, làm theo quy trình Cisco cho từng switch còn độc lập: cấu hình switch stack-speed high, lưu, reload và xác nhận cả hai cùng 1000G trước khi ghép vòng.",
      ] : ["- [ ] Cấp nguồn switch dự kiến là member 1. Chờ ít nhất hai phút và kiểm tra switch đã khởi động đầy đủ rồi cấp nguồn switch còn lại. Switch mới sẽ nhận member ID còn trống khi gia nhập."]),
      `- [ ] Dùng \`show inventory\` để đối chiếu serial theo member. Dán nhóm lệnh hiện ở Interfaces theo đúng thứ tự từ cùng console. Wizard kiểm tra PID, phiên bản, chế độ boot, hai member Ready, vòng Full ${ringGbps}G và SSO STANDBY HOT. Nếu dùng uplink module, nhóm lệnh có thêm \`show inventory\` để đối chiếu PID theo member. Kiểm tra cấp license và sơ đồ cổng trước khi xác nhận.`, "",
      ...(highSpeed ? ["- [ ] Với StackWise-1T, xác nhận cả tốc độ đang chạy và tốc độ sau lần khởi động tiếp theo là 1000G."] : []),
      "## Thứ tự nạp cấu hình và nối cáp dữ liệu", "",
      ...(baselineEmitted ? [`- [ ] Nạp \`${baselineName}\` một lần qua console của Active. Kiểm tra truy cập quản trị, VTP và log.`] : []),
      ...(networkEmitted ? [`- [ ] Nạp \`${interfacesName}\` một lần qua console của Active. Số trước dấu / đầu tiên là số member. Đối chiếu VLAN, cổng và ID Port-channel trước khi nối cáp.`] : []),
      ...output.checks.map((check) => `- [ ] ${check}`),
      "- [ ] Khi cần uplink dự phòng theo chassis, dùng một hoặc nhiều member LACP trên mỗi switch và đối chiếu với cùng một nhóm ở đầu đối diện. Thiết bị chỉ cắm vào switch bị mất nguồn sẽ mất kết nối.",
      "- [ ] Thử mất một cáp StackWise và mất một member riêng ở lab. Giữa các ca, khôi phục vòng Full và STANDBY HOT rồi kiểm tra vai trò, STP, Port-channel và lưu lượng.",
      "- [ ] Nếu stack bị tách, cô lập cáp dữ liệu của member tách rời, tắt nguồn member đó, nối lại cả hai cáp StackWise rồi cấp nguồn. Kiểm tra lại vòng Full và SSO trước khi nối lại cáp dữ liệu.", "",
      ...(issues.length ? ["## Mục cần xử lý trong wizard", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu Cisco", "", ...stackwiseSources(profile.family, device.version, highSpeed).map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n"),
  });
  return result;
}
