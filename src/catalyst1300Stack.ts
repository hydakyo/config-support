import { catalyst1300Commands } from "./catalyst1300Observation.ts";
import { catalyst1300StackProfile, supportsCatalyst1300Stack } from "./catalyst1300Catalog.ts";
import type { Catalyst1300StackInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { renderCatalyst1300Stack } from "./platforms/catalystSmart.ts";
import { preflightFilename } from "./preflight.ts";

export const catalyst1300SetupFiles = ["01-c1300-unit-1.cli", "02-c1300-unit-2.cli"] as const;
export const catalyst1300PrepareCommands = ["show system", "show software versions", "show bootvar", "show stack", "show stack configuration", "show interfaces status"] as const;
const baselineName = "01-stack-baseline.cli";
const interfacesName = "02-stack-interfaces.cli";

export function updateCatalyst1300Network(settings: Catalyst1300StackInput, patch: Record<string, string>): Catalyst1300StackInput {
  return { ...settings, vlans: patch.vlans ?? settings.vlans, ports: patch.ports ?? settings.ports, lacp: patch.lacp ?? settings.lacp,
    routingIntent: patch.routingIntent ?? (patch.vlans === undefined || patch.vlans === settings.vlans ? settings.routingIntent : undefined),
    reviewed: undefined };
}

export function generateCatalyst1300Stack(input: ProjectInput, settings: Catalyst1300StackInput, result: Generation): Generation {
  const { device, issues, files, blocks, previewBlocks } = result;
  if (!device || !supportsCatalyst1300Stack(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn hai Catalyst 1300 hoặc 1300X cùng model và firmware có profile stack." });
    return result;
  }
  const { family, media, speed } = catalyst1300StackProfile(device.model, device.version)!;
  const speedCheck = speed === "25G"
    ? "- [ ] Trong Administration → Stack Management, xác nhận Stack Connection Speed After Reset là 25G trên cả hai unit. Dùng hai DAC SFP28 tương thích theo ma trận Cisco."
    : undefined;
  const { hostname } = input.device;
  const { vlans, ports, lacp, routingIntent, observation } = settings;
  const output = renderCatalyst1300Stack({ ...input, platform: {
    dns: input.platform?.dns ?? "", sntp: input.platform?.sntp ?? "", vlans, ports, lacp, routingIntent: routingIntent ?? "",
  } }, device);
  issues.push(...output.issues.filter(({ path }) => path !== "device.hostname" ||
    !issues.some((issue) => issue.path === "device.hostname")));
  result.switching = output.switching;

  const joined = observation?.model === device.model && observation.version === device.version &&
    (observation.hostname === hostname.toLowerCase() || /^switch[0-9a-f]{6}$/.test(observation.hostname)) &&
    ((observation.activeMember === 1 && observation.standbyMember === 2) || (observation.activeMember === 2 && observation.standbyMember === 1));
  const validTarget = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  const ready = validTarget && joined && settings.reviewed === true;
  if (!joined) issues.push({ path: "deployment.observation", section: "interfaces", severity: "error",
    ...(!observation ? { pending: true } : {}),
    message: `Dán kết quả console của stack để kiểm tra hai unit, firmware và hai đường ${speed}.` });
  else if (!settings.reviewed) issues.push({ path: "deployment.reviewed", section: "interfaces", severity: "error", pending: true,
    message: "Đối chiếu serial, cổng dữ liệu và bản sao lưu trước khi tải CLI dùng chung." });

  result.baselineItems = (output.controls ?? []).map((item) => !ready && item.status === "emit" ? { ...item, status: "missing" } : item);
  files.push({
    name: preflightFilename,
    text: [...new Set([...catalyst1300Commands, "show stack configuration", ...output.preflight])].join("\n") + "\n",
    detail: "Chạy nhóm năm lệnh đầu trên Active để kiểm tra stack. Các lệnh sau dùng để đối chiếu cổng và baseline.",
  });
  if (validTarget && !joined) {
    for (const [index, name] of catalyst1300SetupFiles.entries()) {
      const cli = `configure terminal\nstack configuration links te3-4 unit-id ${index + 1}\nend\n`;
      const detail = `Chỉ nạp qua console switch độc lập dự kiến là unit ${index + 1}. Sau đó làm theo checklist.`;
      previewBlocks.push({ file: name, title: `${family} Stack · Chuẩn bị unit ${index + 1}`, cli, detail });
      if (settings.prepReviewed === true) files.push({ name, text: cli, detail });
    }
  }
  if (validTarget) {
    const detail = "Nạp một lần qua console của unit Active khi cáp dữ liệu đang rời.";
    for (const block of output.previewBlocks ?? []) {
      previewBlocks.push({ ...block, file: interfacesName, detail });
    }
    for (const block of output.blocks) {
      const name = block.file === "02-interfaces.cli" ? interfacesName : baselineName;
      previewBlocks.push({ ...block, file: name, detail });
      if (ready) {
        files.push({ name, text: block.cli, detail });
        blocks.push({ ...block, file: name });
      }
    }
  }
  files.push({
    name: "review-checklist.md",
    detail: "Cổng nối stack, thứ tự nạp và kiểm tra chuyển vai trò Active.",
    text: [
      `# Review triển khai ${family} Stack`, "",
      `- Hai switch cùng PID ${device.model} và firmware ${device.version}.`,
      `- Hai đường ${media} ${speed} dùng cổng số 3 và 4 trên cả hai unit. Ưu tiên DAC được Cisco công bố tương thích.`,
      ...(joined ? [`- Đã đọc unit ${observation.activeMember} Active, unit ${observation.standbyMember} Standby và hai đường stack ${speed} Active.`] : []), "",
      "## Chuẩn bị từng switch khi vẫn còn độc lập", "",
      `- [ ] Giữ cáp stack và cáp dữ liệu rời. Qua console từng switch, kiểm tra PID, firmware đang chạy và image cho lần khởi động tiếp theo bằng \`show bootvar\`. Kiểm tra cổng ${media} 3 và 4 đang trống. Ghi serial dự kiến cho unit 1 và 2. Sao lưu từng switch và kiểm tra switch ở trạng thái xuất xưởng.`,
      ...(speedCheck ? [speedCheck] : []),
      "- [ ] Sau khi xác nhận bước chuẩn bị, nạp `01-c1300-unit-1.cli` trên switch dự kiến là unit 1 và `02-c1300-unit-2.cli` trên switch dự kiến là unit 2. Trên từng console, dùng `show stack configuration` để kiểm tra ID và `te3-4` sẽ được dùng sau reboot.",
      "- [ ] Khi cả hai kết quả đúng, lưu từng switch bằng `copy running-config startup-config` rồi `reload` từng switch qua console. Chờ cả hai khởi động. Xác minh ID và cổng stack trên từng switch trước khi nối.",
      "", "## Nối stack khi cáp dữ liệu còn rời", "",
      "| Đường | Unit 1 | Unit 2 |", "| --- | --- | --- |", `| A | ${media} 3 | ${media} 3 |`, `| B | ${media} 4 | ${media} 4 |`, "",
      `- [ ] Sau khi hai switch ghép stack, chạy riêng \`terminal datadump\` và \`terminal width 160\`. Mở rộng cửa sổ console để bảng không bị ngắt dòng. Dán kết quả năm lệnh đầu trong preflight, bắt đầu từ prompt của \`show stack\`. Đối chiếu model và firmware từng unit, một Active và một Standby, hai đường ${speed} ở trạng thái Active hai đầu.`,
      "- [ ] Đối chiếu serial theo unit với `show inventory`. Dùng `show interfaces status` để kiểm tra các cổng còn ở chế độ network và khớp sơ đồ dữ liệu.",
      "- [ ] Khi khai báo SVI, kiểm tra địa chỉ, subnet và reachability của VLAN quản trị mặc định bằng `show ip interface` và `show ip route`. Đối chiếu với yêu cầu phân đoạn.",
      "", "## Nạp cấu hình và kiểm tra", "",
      ...files.filter(({ name }) => name === baselineName || name === interfacesName).map(({ name }) => `- [ ] Nạp \`${name}\` qua console của unit Active.`),
      ...output.checks.map((check) => `- [ ] ${check}`),
      "- [ ] Ở lab, thử lần lượt mất một đường stack và mất một unit. Khôi phục đủ hai đường trước ca tiếp theo. Khi đổi Active, đo gián đoạn thực tế, kiểm tra lại STP, LACP, lưu lượng và quản trị.",
      "- [ ] Nếu ghép sai hoặc bị tách stack, giữ cáp dữ liệu rời. Cô lập hai switch và dùng console để đối chiếu ID, firmware, cổng stack.",
      "- [ ] Nếu quay lại độc lập, rút cả hai cáp stack khi cáp dữ liệu đang rời. Qua từng console độc lập, dùng `no stack configuration` ở Global Configuration. Kiểm tra `show stack configuration`, lưu và khởi động lại. Khôi phục bản sao lưu của đúng switch nếu cần và kiểm tra cổng đã trở về chế độ network trước khi nối.",
      ...(issues.length ? ["", "## Mục cần xử lý", "", ...issues.map(({ message }) => `- ${message}`)] : []),
      "", "## Tài liệu Cisco", "",
      ...(speed === "25G" ? [
        "- [Cisco · Chọn tốc độ stack 25G](https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1300x/Release4_10_0_82/c1300x-administration-guide/m_administration.html)",
      ] : []),
      ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n"),
  });
  return result;
}
