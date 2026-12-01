import { catalyst1000SimProfile, catalyst1000SimVersion } from "./catalyst1000Catalog.ts";
import { catalyst1000Commands } from "./catalyst1000Observation.ts";
import type { Catalyst1000SimInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { renderCatalyst1000Sim } from "./platforms/cisco.ts";
import { preflightFilename } from "./preflight.ts";

const commandGuide = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e/command_reference/b_1527e_1000_cr/m_c1000_single_ip_management__cr.html";
const ringNotice = "https://community.cisco.com/t5/tkb-ネットワークインフラ-ドキュメント/catalyst-1000-にて-single-ip-management-機能を利用する際の注意点/ta-p/5244326";
export const catalyst1000SetupFiles = ["01-c1000-switch-a.cli", "02-c1000-switch-b.cli"] as const;
const baselineName = "03-c1000-baseline.cli";
const networkName = "04-c1000-interfaces.cli";

export function updateCatalyst1000Network(settings: Catalyst1000SimInput, patch: Record<string, string>): Catalyst1000SimInput {
  return { ...settings, vlans: patch.vlans ?? settings.vlans, ports: patch.ports ?? settings.ports,
    lacp: patch.lacp ?? settings.lacp, reviewed: undefined };
}

export function generateCatalyst1000Sim(input: ProjectInput, settings: Catalyst1000SimInput, result: Generation): Generation {
  const { device, issues, files, blocks, previewBlocks } = result;
  const profile = catalyst1000SimProfile(device);
  if (!device || !profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: `Single IP Management dùng hai Catalyst 1000 cùng SKU Gigabit 24/48 cổng, IOS ${catalyst1000SimVersion}.` });
    return result;
  }
  const { hostname } = input.device;
  const { vlans, ports, lacp, observation } = settings;
  const { timeout = "", ssh = "", dns = "", ntp = "" } = input.platform ?? {};
  const output = renderCatalyst1000Sim({ ...input, platform: { timeout, ssh, dns, ntp, vlans, ports, lacp } }, device);
  issues.push(...output.issues.filter((issue) => issue.path !== "device.hostname" || !issues.some(({ path }) => path === issue.path)));
  result.switching = output.switching;
  const targetValid = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  const joined = observation?.model === device.model && observation.version === device.version &&
    observation.hostname === hostname.toLowerCase() && (observation.activeMember === 1 || observation.activeMember === 2);
  const ready = targetValid && joined && settings.reviewed === true;
  if (!joined) {
    if (settings.prepReviewed !== true) issues.push({ path: "deployment.prepReviewed", section: "interfaces", severity: "error", pending: true,
      message: "Đối chiếu hai switch độc lập và các uplink trước khi tải CLI chuyển chế độ cổng." });
    issues.push({ path: "deployment.observation", section: "interfaces", severity: "error",
      ...(!observation ? { pending: true } : {}),
      message: `Dán ba lệnh để kiểm tra đúng hai switch Ready, IOS và các uplink ${profile.speed} theo sơ đồ đã chọn.` });
  } else if (settings.reviewed !== true) {
    issues.push({ path: "deployment.reviewed", section: "interfaces", severity: "error", pending: true,
      message: "Đối chiếu serial theo member, bảo đảm các cổng dữ liệu sẵn sàng rồi tải cấu hình chung." });
  }
  result.baselineItems = (output.controls ?? []).map((item) => !ready && item.status === "emit" ? { ...item, status: "missing" } : item);
  files.push({ name: preflightFilename, detail: "Ba lệnh đầu dùng để xác minh nhóm. Các lệnh sau dùng để kiểm tra cổng và baseline.",
    text: [...new Set([...catalyst1000Commands, "show inventory", "show boot", ...output.preflight])].join("\n") + "\n" });
  if (targetValid && !joined) {
    for (const member of [1, 2] as const) {
      const name = catalyst1000SetupFiles[member - 1];
      const command = `switch 1 hstack-port ${member} ${profile.cliType} ${profile.uplinks[0].slice(2)}`;
      const cli = ["configure terminal", command, "end", ""].join("\n");
      const side = member === 1 ? "A" : "B";
      const detail = `Nạp từng dòng trên switch ${side} còn độc lập và đang có switch number 1. Xử lý prompt xác nhận tại console.`;
      previewBlocks.push({ file: name, title: `Single IP Management · Chuẩn bị switch ${side}`, cli, detail });
      if (settings.prepReviewed === true) files.push({ name, text: cli, detail });
    }
  }
  if (targetValid) {
    const detail = ready ? `Nạp qua console Master hiện tại (member ${observation.activeMember} khi kiểm tra).`
      : "Nạp một lần qua Master sau khi xác minh nhóm.";
    const networkDetail = `${detail} Đối chiếu VTP mode off trước khi tạo VLAN.`;
    const networkPreview = output.previewBlocks?.find(({ file }) => file === "02-interfaces.cli");
    if (networkPreview) previewBlocks.push({ ...networkPreview, file: networkName, detail: networkDetail });
    for (const block of output.blocks) {
      const name = block.file === "02-interfaces.cli" ? networkName : baselineName;
      const targetDetail = name === networkName ? networkDetail : detail;
      previewBlocks.push({ ...block, file: name, detail: targetDetail });
      if (ready) {
        files.push({ name, text: block.cli, detail: targetDetail });
        blocks.push({ ...block, file: name });
      }
    }
  }
  const [port] = profile.uplinks;
  files.push({ name: "review-checklist.md", detail: "Sơ đồ nối cáp, đổi chế độ uplink và kiểm tra Master.",
    text: [
      "# Review triển khai Catalyst 1000 Single IP Management", "",
      `- Hai switch mới cùng PID ${device.model}, IOS ${device.version} và image UNIVERSALK9. Sơ đồ half-ring một cáp, quang ${profile.media} ${profile.speed}.`,
      ...(joined ? [`- Kết quả đã đọc · member ${observation.activeMember} Master, member ${3 - observation.activeMember} Member, cả hai Ready.`] : []),
      "", "## Chuẩn bị hai console và cổng quang", "",
      "- [ ] Ghi serial và MAC chassis của từng máy. Xác nhận cả hai còn độc lập, switch number 1, đúng PID/IOS, image cho lần reboot kế tiếp, và đã sao lưu riêng. Giữ cáp ghép và cáp dữ liệu rời.",
      `- [ ] Dùng hai module quang ${profile.optic} trên mỗi đường, quang và sợi MMF duplex LC tương thích ở hai đầu. Giữ cổng ghép trống vì IOS xóa cấu hình trên cổng khi reboot để đổi chế độ.`,
      `- [ ] Nạp \`${catalyst1000SetupFiles[0]}\` trên A và \`${catalyst1000SetupFiles[1]}\` trên B qua console. Nhập từng dòng và xử lý [confirm] ngay trên thiết bị. Kiểm tra cổng dự kiến có Next Reload Status là Stack Port bằng show switch hstack-ports.`,
      "- [ ] Lưu từng máy bằng copy running-config startup-config, rồi reload từng máy với cáp rời. Sau khi khởi động, kiểm tra mỗi máy vẫn là switch 1 và cổng ghép báo Stack Port trong cả hai cột.",
      "", "## Ghép hai switch", "",
      "| Cáp | Switch A · console lúc còn độc lập | Switch B · console lúc còn độc lập |", "| --- | --- | --- |",
      `| 1 | ${port} · hstack 1 | ${port} · hstack 2 |`, "",
      "- [ ] Giữ A đang chạy, tắt nguồn B. Đấu cáp theo bảng rồi cấp nguồn B để B gia nhập A và nhận member ID 2. Đối chiếu lại MAC và serial thực tế theo member 1/2 trước khi dùng danh sách cổng.",
      `- [ ] Từ console Master, dùng terminal length 0 để tắt phân trang. Dán ${catalyst1000Commands.join(", ")} theo thứ tự, kèm prompt. Kiểm tra Ready, đúng PID/IOS, cổng quang đã đổi và các uplink dữ liệu còn ở N/W Port.`,
      "", "## Nạp cấu hình chung và nghiệm thu", "",
      ...files.filter(({ name }) => name === baselineName || name === networkName).map(({ name }) =>
        `- [ ] Nạp \`${name}\` một lần qua console Master. Giữ cáp dữ liệu rời khi đối chiếu VLAN, switchport và Port-channel.`),
      ...output.checks.map((check) => `- [ ] ${check}`),
      "- [ ] Mỗi nhóm EtherChannel chỉ dùng cổng của một member. Thiết kế và kiểm tra STP khi từng switch có uplink Ethernet riêng.",
      "- [ ] Cisco khuyến nghị half-ring cho hai C1000 vì vòng hai cáp có thể nhân đôi gói qua đường ghép. Mất cáp half-ring sẽ chia nhóm. Thử khi mạng dữ liệu được cô lập, rồi phục hồi cáp và kiểm tra lại Master cũng như cấu hình trước khi nối dữ liệu.",
      "- [ ] Mất toàn bộ đường ghép khi cả hai máy còn nguồn có thể tạo hai nhóm riêng dùng chung IP quản trị, hoặc cùng MAC nếu có cấu hình MAC persistency. Cô lập cổng mạng dữ liệu và đường quản trị của một switch, dùng console để ghép lại và xác minh trước khi nối mạng.",
      "- [ ] Thử mất Master trong lab. Member còn lại có thể lên Master và tiếp quản cấu hình đồng bộ định kỳ. Đo thời gian gián đoạn và kiểm tra IP quản trị, STP, LACP và đường dữ liệu trước khi bàn giao.",
      `- [ ] Nếu tách nhóm, cô lập cáp dữ liệu và giữ đường hstack để Master còn quản lý hai member. Từ console Master, dùng no switch <member> hstack-port <ID> ${profile.cliType} <member>/0/<port> cho tất cả mapping. Xử lý [confirm], kiểm tra cả hai member báo N/W Port cho lần khởi động tới và lưu. Reload cả hai theo quy trình Cisco rồi rút cáp hstack. Xác nhận mỗi switch độc lập, khôi phục backup đúng serial nếu cần và đối chiếu IP quản trị trước khi nối dữ liệu.`,
      "", "## Tài liệu Cisco", "", `- [Single IP Management CLI](${commandGuide})`, `- [Lưu ý khi ghép hai C1000](${ringNotice})`, `- [Ma trận transceiver](${profile.opticUrl})`,
      ...device.sources.filter(({ label }) => /Release Notes|Cổng vật lý|Single IP Management/.test(label)).map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n"),
  });
  return result;
}
