import { aossStackCommands, aossStackKey, aossStackMac, type AossStackTarget } from "./aossStackObservation.ts";
import type { AossStackInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, ProjectInput } from "./model.ts";
import { renderAossStack } from "./platforms/aosswitch.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange } from "./validator.ts";

const releases = new Map([
  ["JL319A", "WC.16.11.0024"], ["JL321A", "WC.16.11.0024"],
  ["JL320A", "WC.16.11.0027"], ["JL322A", "WC.16.11.0027"],
]);
const guide = "https://arubanetworking.hpe.com/techdocs/AOS-S/16.11/ATMG/WC/content";
const stackGuide = "https://arubanetworking.hpe.com/techdocs/AOS-Switch/16.11/Aruba%202930F%262930M%20Advanced%20Traffic%20Management%20Guide%20for%20AOS-S%2016.11.pdf";

export const aossStackDefaultPriorities = ["200", "150"] as const;
const enableFile = "01-aoss-stack-enable.cli";
const provisionFile = "02-aoss-stack-provision.cli";
const baselineFile = "03-aoss-stack-baseline.cli";
const networkFile = "04-aoss-stack-interfaces.cli";
const members = [1, 2] as const;

export function supportsAossStack(device?: DeviceCatalogEntry): boolean {
  return device?.vendor === "aruba" && device.os === "AOS-Switch" && device.build === "" &&
    releases.get(device.model) === device.version;
}

function stackDesign(settings: AossStackInput) {
  const macs = [aossStackMac(settings.member1Mac), aossStackMac(settings.member2Mac)] as const;
  const priorities = [settings.priority1 ?? aossStackDefaultPriorities[0], settings.priority2 ?? aossStackDefaultPriorities[1]] as const;
  return { macs, priorities };
}

export function aossStackTarget(device: DeviceCatalogEntry, settings: AossStackInput): AossStackTarget | undefined {
  if (!supportsAossStack(device)) return;
  const { macs: [first, second], priorities: [priority1, priority2] } = stackDesign(settings);
  if (!first || !second || first === second || !integerInRange(priority1, 1, 255) ||
      !integerInRange(priority2, 1, 255) || Number(priority1) <= Number(priority2)) return;
  return { model: device.model, version: device.version, macs: [first, second], priorities: [Number(priority1), Number(priority2)] };
}

export function aossStackNetworkDevice(device: DeviceCatalogEntry): DeviceCatalogEntry {
  const builtInPorts = device.ports.filter(({ physical, name }) => physical && /^[1-9]\d*$/.test(name));
  const ports = members.flatMap((member) => builtInPorts.map((port) => {
    const name = `${member}/${port.name}`;
    return { ...port, name, label: name, frontPanelNumber: undefined, verification: "Cổng tích hợp member/port của stack 2930M" };
  }));
  return { ...device, ports };
}

export function generateAossStack(input: ProjectInput, settings: AossStackInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  if (!device || !supportsAossStack(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Chọn Aruba 2930M cùng SKU và firmware có tùy chọn Stack ở bước Thiết bị." });
    return result;
  }

  const hostnameValid = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  const { macs, priorities } = stackDesign(settings);
  const target = aossStackTarget(device, settings);
  const observed = target && settings.observation?.key === aossStackKey(target) ? settings.observation : undefined;
  const ready = hostnameValid && observed !== undefined && settings.reviewed === true;
  const prepare = !settings.joined && !settings.observation;
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }

  for (const [index, mac] of macs.entries()) {
    if (!mac) report(`member${index + 1}Mac`, "Nhập địa chỉ MAC chassis của switch từ console.");
  }
  if (macs[0] && macs[0] === macs[1]) report("member2Mac", "Hai chassis phải có địa chỉ MAC khác nhau.");
  for (const [index, priority] of priorities.entries()) {
    if (!integerInRange(priority, 1, 255)) report(`priority${index + 1}`, "Nhập priority từ 1 đến 255.");
  }
  if (priorities.every((priority) => integerInRange(priority, 1, 255)) && Number(priorities[0]) <= Number(priorities[1])) {
    report("priority2", "Đặt priority member 2 thấp hơn member 1.");
  }
  if (target && prepare && settings.prepReviewed !== true)
    report("prepReviewed", "Đối chiếu hai switch, module stacking và bản sao lưu trước khi tải tệp dựng stack.", true);
  if (target && !observed) report("observation", "Đọc trạng thái và bảng cổng stack sau khi hai switch đã ghép vòng.", true);
  if (observed && settings.reviewed !== true)
    report("reviewed", "Đối chiếu Commander, hai đầu cáp và cổng dữ liệu trước khi tải cấu hình chung.", true);

  const output = renderAossStack({
    ...input, platform: { ...input.platform, vlans: settings.vlans, ports: settings.ports, lags: settings.lags },
  }, aossStackNetworkDevice(device).ports);
  issues.push(...output.issues.filter(({ section }) => section !== "device"));
  result.switching = output.switching;
  result.baselineItems = output.controls?.map((item) => item.status === "emit" && !ready ? { ...item, status: "missing" } : item) ?? [];
  function add(file: NonNullable<Block["file"]>, title: string, cli: string, detail: string, downloadable: boolean) {
    previewBlocks.push({ file, title, cli, detail });
    if (downloadable) {
      files.push({ name: file, text: cli, detail });
      blocks.push({ file, title, cli });
    }
  }

  if (hostnameValid && prepare) {
    const prepReady = Boolean(target && settings.prepReviewed === true);
    add(enableFile, "2930M Stack · Bật stacking", "configure terminal\nstacking enable\n",
      "Lệnh làm switch khởi động lại. Dùng từng console riêng khi cáp stack và cáp dữ liệu còn rời, chỉ khi show stacking báo stacking đã tắt.", prepReady);
    if (target) {
      const provisionCli = [
        "configure terminal",
        "stacking set-stack",
        `stacking member 1 priority ${target.priorities[0]}`,
        `stacking member 2 type ${target.model} mac-address ${target.macs[1]}`,
        `stacking member 2 priority ${target.priorities[1]}`,
        "end", "",
      ].join("\n");
      add(provisionFile, "2930M Stack · Khai báo member trên switch A", provisionCli,
        `Dùng console switch A có MAC chassis ${target.macs[0]}. Xác nhận chỉ có Commander member 1 và chưa có Stack ID trước khi chạy cả khối.`, prepReady);
    }
  }
  if (hostnameValid) for (const block of output.blocks) {
    const file = block.file ? networkFile : baselineFile;
    const title = block.file ? "2930M Stack · VLAN, cổng và LACP" : "2930M Stack · Baseline quản trị";
    const commander = observed ? ` member ${observed.commander}` : " của cụm";
    add(file, title, block.cli, `Nạp một lần qua console Commander${commander} khi vòng stack đã được đối chiếu.`, ready);
  }
  files.unshift({ name: preflightFilename, text: [...new Set([...output.preflight, ...aossStackCommands])].join("\n") + "\n" });
  files.push({ name: "review-checklist.md", text: [
    "# Review Aruba 2930M Stack", "",
    `Hai switch ${device.model} cùng firmware ${device.version}. Hostname của stack ${hostnameValid ? input.device.hostname : "TBD"}.`, "",
    "| Mã đường | Switch A · Member 1 | Switch B · Member 2 | Loại kết nối |",
    "| --- | --- | --- | --- |",
    "| STACK-01 | JL325A · cổng stack 1 | JL325A · cổng stack 2 | Cáp stack trực tiếp |",
    "| STACK-02 | JL325A · cổng stack 2 | JL325A · cổng stack 1 | Cáp stack trực tiếp |",
    "| DATA | Theo thiết kế cổng member/port | Theo thiết kế cổng member/port | VLAN và LACP |",
    "| OOB | TBD | TBD | Theo thiết kế quản trị |", "",
    "Mỗi chassis dùng một module JL325A. Chọn cáp J9734A (0,5 m), J9735A (1 m) hoặc J9736A (3 m). Chọn chiều dài theo vị trí lắp.", "",
    "## Xác nhận chassis", "",
    ...members.map((member, index) => `- Member ${member}. MAC chassis ${macs[index] ?? "TBD"}. Priority ${target?.priorities[index] ?? "TBD"}.`),
    ...(observed ? [`- Serial member 1 ${observed.serials[0]}. Serial member 2 ${observed.serials[1]}. Commander tại lúc đọc là member ${observed.commander}.`] : []), "",
    ...(prepare ? [
      "## Dựng stack mới", "",
      "- [ ] Đấu console riêng, sao lưu cấu hình hai switch và kiểm tra SKU, firmware đang chạy và serial từ từng console. Dùng cùng chế độ bảo mật Standard hoặc Enhanced trên cả hai. Giữ cáp stack, data và OOB rời trong lúc chuẩn bị. Kiểm tra hai switch chưa nhận cấu hình từ Aruba Central.",
      "- [ ] Ngắt nguồn trước khi lắp module JL325A vào mỗi switch. Cấp nguồn từng switch khi còn cách ly. Dùng show stacking kiểm tra trạng thái stacking. Nếu đang tắt, nạp 01-aoss-stack-enable.cli trên switch đó và xác nhận khởi động lại tại console. Sau khi stacking đã bật, kiểm tra chỉ có một member trên mỗi chassis và chưa có Stack ID. Lấy MAC chassis từ hàng member 1 của từng switch.",
      "- [ ] Để switch A chạy với console riêng. Xác nhận đúng MAC chassis của A, Commander member 1 và chưa có Stack ID. Nạp 02-aoss-stack-provision.cli trên A. Kiểm tra Stack ID vừa tạo, MAC và SKU đã cấp cho member 2 trong cấu hình đang chạy, rồi tự lưu cấu hình A.",
      "- [ ] Tắt nguồn switch B. Giữ A chạy. Nối cả hai cáp stack theo bảng rồi bật B để tham gia stack. Chờ hai switch ổn định.", "",
    ] : []),
    "## Xác minh và cấu hình chung", "",
    "- [ ] Từ cùng console, dán trọn nhóm show stacking detail và show stacking stack-ports vào trình xác minh. Kiểm tra Ring và Active, One-Fragment-Up, hai vai trò Commander/Standby và cả bốn đầu cáp Up theo bảng.",
    "- [ ] Nạp baseline và VLAN, SVI, LACP dự kiến một lần trên Commander hiện tại. Kiểm tra lại đường quản trị, DHCP/BOOTP, VLAN, STP và đối chiếu cổng hai đầu trước khi nối data. Lưu cấu hình sau khi xác nhận hoạt động.",
    "- [ ] Kiểm thử failover trong lab và xác nhận lưu lượng qua từng member. Đối chiếu trạng thái sau khi rút từng cáp stack và sau khi gắn lại. Chỉ tiếp tục khi Ring trở lại đầy đủ.",
    "- [ ] Nếu cần quay lui, cô lập data và OOB của cả hai switch. Tắt nguồn trước khi tháo cáp stack và module JL325A, rồi khởi động riêng từng switch qua console. Nếu còn Stack ID, xử lý trạng thái stack cũ trên chassis đã cách ly theo tài liệu HPE và quy trình hoàn tác đã duyệt. Xác minh stacking đã tắt và cổng trở về định dạng standalone trước khi phục hồi bản sao lưu của đúng chassis.",
    "", ...output.checks.map((check) => `- [ ] ${check}`),
    ...(issues.length ? ["", "## Mục cần kiểm tra", "", ...issues.map(({ message }) => `- ${message}`)] : []),
    "", "## Tài liệu HPE Aruba", "",
    `- [Quy trình dựng stack theo thứ tự cấp nguồn và gán member](${stackGuide})`,
    `- [Khai báo chính xác SKU và MAC của switch gia nhập](${guide}/wc/add-swi-sta-as-new-mem-1.h.htm)`,
    `- [Đọc trạng thái stack và các member](${guide}/common%20files/mon-sta-1.h.htm)`,
    `- [Kiểm tra bảng bốn đầu cáp stack](${guide}/common%20files/tro-bad-cab.htm)`,
    `- [Xử lý Stack ID còn lưu](${guide}/common%20files/tro-mis-sta-id-1.h.htm)`,
    ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
