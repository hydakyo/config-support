import type { HuaweiStackInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import { huaweiStackCommands, huaweiStackDadCommands, huaweiStackKey } from "./huaweiStackObservation.ts";
import type { Block, DeviceCatalogEntry, ProjectInput } from "./model.ts";
import { huawei, renderHuaweiWithPorts } from "./platforms/huawei.ts";
import { preflightFilename } from "./preflight.ts";
import { validHostname } from "./validator.ts";

export const huaweiStackCables = [
  { id: "STACK-01", a: 5, b: 6 },
  { id: "STACK-02", a: 6, b: 5 },
] as const;

const baselineFile = "01-baseline.cli";
const networkFile = "02-interfaces.cli";
const dadFile = "00-huawei-istack-dad.md";
const stackGuide = "https://www.scribd.com/document/731268316/Stacking-5735-Huawei";
const hardwareGuide = "https://support.huawei.com/enterprise/zh/doc/EDOC1100277350/a38f44b1";
const virtualizationGuide = "https://e.huawei.com/en/documents/products/enterprise-network/ae576a72b69f4a14af0d2639d0147692";

export function supportsHuaweiStack(device?: DeviceCatalogEntry): boolean {
  return device?.os === "VRP" && huawei.devices.some((candidate) =>
    candidate.vendor === device.vendor && candidate.model === device.model &&
    candidate.version === device.version && candidate.build === device.build);
}

export function huaweiStackDadOptions(device: DeviceCatalogEntry, member: 1 | 2) {
  return device.ports.flatMap((port) => {
    const match = /^((?:10)?GE)1\/0\/([1-9]\d*)$/.exec(port.name);
    if (!port.physical || !match) return [];
    const name = `${match[1]}${member}/0/${match[2]}`;
    return [{ ...port, name, label: name, frontPanelNumber: undefined, verification: `Cổng dịch vụ của member ${member} trên Huawei iStack.` }];
  });
}

export function huaweiStackNetworkDevice(device: DeviceCatalogEntry, dad?: HuaweiStackInput["dad"]): DeviceCatalogEntry {
  return { ...device, ports: [
    ...huaweiStackDadOptions(device, 1).filter(({ name }) => name !== dad?.portA),
    ...huaweiStackDadOptions(device, 2).filter(({ name }) => name !== dad?.portB),
  ] };
}

export function huaweiStackDadPorts(device: DeviceCatalogEntry, dad: HuaweiStackInput["dad"]) {
  if (!dad) return;
  const a = huaweiStackDadOptions(device, 1).find(({ name }) => name === dad.portA);
  const b = huaweiStackDadOptions(device, 2).find(({ name }) => name === dad.portB);
  if (a && b && a.media === b.media) return [a.name, b.name] as const;
}

export function huaweiStackDadVerified(settings: HuaweiStackInput, ports: readonly [string, string] | undefined) {
  const { dadObservation: dad, observation: ring } = settings;
  return dad && ring && ports && dad.ring.key === ring.key && dad.ring.master === ring.master &&
    dad.ring.macs.every((mac, index) => mac === ring.macs[index]) && dad.ports.every((port, index) => port === ports[index]) ? dad : undefined;
}

export function generateHuaweiStack(input: ProjectInput, settings: HuaweiStackInput, result: Generation): Generation {
  const { device, issues, blocks, files, previewBlocks } = result;
  if (!device || !supportsHuaweiStack(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn hai Huawei CloudEngine S5735-L-V2 cùng SKU và đúng bản VRP hỗ trợ iStack." });
    return result;
  }

  const observation = settings.observation?.key === huaweiStackKey(device) ? settings.observation : undefined;
  const hostnameValid = validHostname(input.device.hostname);
  const ready = hostnameValid && observation !== undefined && settings.reviewed === true;
  const dadPorts = huaweiStackDadPorts(device, settings.dad);
  const dadVerified = observation ? huaweiStackDadVerified(settings, dadPorts) : undefined;
  const dadReady = Boolean(dadVerified && settings.dadReviewed);
  if (!observation) {
    issues.push({ path: "deployment.observation", section: "interfaces", severity: "error", pending: true,
      message: "Đọc phiên bản, hai member và trạng thái hai đường stack trên cùng console trước khi tải tệp chung." });
  } else if (settings.reviewed !== true) {
    issues.push({ path: "deployment.reviewed", section: "interfaces", severity: "error", pending: true,
      message: "Đối chiếu member với nhãn chassis, Master hiện tại và cấu hình cổng dữ liệu trước khi tải tệp chung." });
  }

  if (settings.dad && !dadPorts) {
    const invalidPort = huaweiStackDadOptions(device, 1).some(({ name }) => name === settings.dad?.portA) ? "portB" : "portA";
    issues.push({ path: `deployment.dad.${invalidPort}`, section: "interfaces", severity: "error",
      message: "Chọn mỗi member một cổng Layer 2 riêng và dùng cùng loại cổng ở hai đầu DAD." });
  } else if (dadPorts && observation && !dadVerified) {
    issues.push({ path: "deployment.dadObservation", section: "interfaces", severity: "error", pending: true,
      message: "Đọc trạng thái hai cổng DAD sau khi đấu cáp để tải cấu hình VLAN, cổng và Eth-Trunk." });
  } else if (dadVerified && !dadReady) {
    issues.push({ path: "deployment.dadReviewed", section: "interfaces", severity: "error", pending: true,
      message: "Đối chiếu đường cáp DAD-01 trực tiếp giữa hai chassis trước khi tải cấu hình mạng." });
  }

  const { ports } = huaweiStackNetworkDevice(device, settings.dad);
  const output = renderHuaweiWithPorts({
    ...input,
    platform: { ...input.platform, vlans: settings.vlans, ports: settings.ports, lacp: settings.lacp, factoryReviewed: "yes" },
  }, device, ports);
  issues.push(...output.issues.filter(({ section }) => section !== "device"));
  result.switching = output.switching;
  result.baselineItems = output.controls ?? [];
  const consoleTarget = observation ? `Master member ${observation.master}` : "Master hiện tại";
  const applyHint = `Nạp một lần qua console ${consoleTarget} sau khi xác nhận vòng stack và đối chiếu member với chassis. Giữ cáp dữ liệu rời.`;

  if (hostnameValid && dadPorts) {
    const [a, b] = dadPorts;
    const confirm = "Nếu CLI hỏi xác nhận DAD, trả lời Y sau khi đối chiếu đúng cổng Layer 2 trống. Chờ trở lại dấu nhắc interface, dừng nếu báo lỗi hoặc đã từ chối.";
    const steps = [
      { title: `Bật DAD trên ${a}`, cli: `system-view\ninterface ${a}\n dual-active detect mode direct\n`, detail: confirm },
      { title: `Bật DAD trên ${b}`, cli: `quit\ninterface ${b}\n dual-active detect mode direct\n`, detail: confirm },
      { title: "Trở về dấu nhắc và kiểm tra DAD", cli: "return\n", detail: "Sau khi cấu hình cả hai cổng, nối trực tiếp DAD-01 và đối chiếu hai đầu với chassis. Chạy nhóm lệnh kiểm tra trong Interfaces." },
    ];
    const detail = `${applyHint} Xác nhận hai cổng DAD đang trống, ở Layer 2 và chưa đấu cáp. Sao chép theo từng bước.`;
    const title = "Huawei iStack · DAD trực tiếp";
    previewBlocks.push({ file: dadFile, title, detail, steps, cli: steps.map(({ cli }) => cli).join("") });
    if (ready) files.push({ name: dadFile, detail, text: [
      `# ${title}`, "", detail, "", `| Mã cáp | Member 1 | Member 2 |`, "| --- | --- | --- |",
      `| DAD-01 | ${a} | ${b} |`, "",
      ...steps.flatMap(({ title, cli, detail }, index) => [`## Bước ${index + 1} · ${title}`, "", "```text", cli.trimEnd(), "```", "", detail, ""]),
      "## Đọc lại trên cùng console", "", "```text", ...huaweiStackDadCommands, "```", "",
      "Dán kết quả lên wizard. Đối chiếu Direct, Normal và cả hai cổng ở trạng thái Up về Physical lẫn Protocol. Xác nhận cáp DAD-01 nối trực tiếp hai cổng được ghi trong bảng trước khi nối uplink.", "",
    ].join("\n") });
  }

  function add(file: typeof baselineFile | typeof networkFile, title: string, block: Pick<Block, "cli"> | undefined, detail: string) {
    if (!block) return;
    const { cli } = block;
    previewBlocks.push({ file, title, cli, detail });
    if (ready && (file === baselineFile || !settings.dad || dadReady)) {
      files.push({ name: file, text: cli, detail });
      blocks.push({ file, title, cli });
    }
  }

  add(baselineFile, "Huawei iStack · Baseline dùng chung", output.blocks.find(({ file }) => file === baselineFile), applyHint);
  add(networkFile, "Huawei iStack · VLAN, cổng và Eth-Trunk",
    output.previewBlocks?.find(({ file }) => file === networkFile),
    `${applyHint} ${settings.dad ? "Đọc lại hai cổng DAD trước khi nối uplink." : "Kiểm tra DAD theo thiết kế trước khi nối uplink."} Đối chiếu VLAN hai đầu và bật từng cổng đang shutdown khi sẵn sàng kết nối.`);

  const stackCommands = settings.dad ? huaweiStackDadCommands : huaweiStackCommands;
  files.unshift({ name: preflightFilename, text: [...new Set([...stackCommands, ...output.preflight])].join("\n") + "\n" });
  files.push({ name: "review-checklist.md", text: [
    "# Review Huawei iStack", "",
    `Hai switch mới cùng model ${device.model} và phiên bản ${device.version}. Hostname chung ${hostnameValid ? input.device.hostname : "TBD"}.`, "",
    "| Mã đường | Switch A · Member 1 | Switch B · Member 2 | Kết nối |",
    "| --- | --- | --- | --- |",
    ...huaweiStackCables.map(({ id, a, b }) => `| ${id} | 10G[STACK] ${a} | 10G[STACK] ${b} | Cáp stack chuyên dụng 12GE trực tiếp |`),
    ...(settings.dad ? [`| DAD-01 | ${dadPorts?.[0] ?? "TBD"} | ${dadPorts?.[1] ?? "TBD"} | Đường Layer 2 riêng · cáp phù hợp media |`] : []),
    "", "Xác định cặp cổng stack giữa nhóm uplink 10GE và CONSOLE. Đối chiếu ký hiệu cổng và dùng cáp SFP+STACK-CU0M5 (02311VGK, 0,5 m) hoặc SFP+STACK-CU1M5 (02311VGN, 1,5 m) theo phần cứng thực tế.", "",
    "## Ghép stack mới", "",
    "- [ ] Đấu console riêng từng chassis, sao lưu và xác nhận cùng SKU, bản VRP và cấu hình xuất xưởng. Kiểm tra cả hai đang chạy độc lập, chưa nhận cấu hình từ bộ điều khiển, và giữ cáp dữ liệu rời. Nếu firmware khác nhau, đồng nhất phiên bản theo quy trình đã duyệt trước khi ghép.",
    "- [ ] Khi hai switch tắt, nối hai cổng stack chuyên dụng theo bảng. Cấp nguồn switch A trước. Sau khi A hoàn tất khởi động, cấp nguồn B và chờ stack ổn định.",
    "- [ ] Dán kết quả ba lệnh đọc từ cùng console. Đối chiếu mode Ring, hai đường Up, đúng SKU của cả hai member, vai trò Master/Standby và member ID trên đúng chassis. Nếu ID khác sơ đồ, đối chiếu lại cổng thiết kế trước khi tiếp tục.",
    ...(observation ? [`- Master tại lúc đọc là member ${observation.master}.`] : []), "",
    "- [ ] Dùng `save stack configuration` sau khi đối chiếu vòng và chassis để lưu cấu hình stack sinh tự động trước mọi thử nghiệm tháo cáp.", "",
    ...(settings.dad ? ["## DAD trực tiếp", "",
      `- [ ] Dùng \`${dadFile}\` hoặc mục DAD ở Xem trước. Kiểm tra hai cổng Layer 2 đang trống rồi cấu hình từng cổng khi dây DAD và cáp dữ liệu còn rời.`,
      "- [ ] Nối DAD-01. Đọc lại vòng stack và `display dual-active` trên cùng console. Kiểm tra Direct, Normal, hai cổng Physical/Protocol Up đúng thiết kế trước khi tải tệp mạng và nối uplink.",
      "- [ ] Theo cáp DAD-01 để đối chiếu hai đầu nối trực tiếp đúng member và đúng cổng trong bảng.",
      ...(dadVerified ? ["- Đã đọc trạng thái DAD trực tiếp của hai cổng trên vòng stack hiện tại."] : []),
      ...(dadReady ? ["- Đã xác nhận hai đầu cáp DAD-01 trên chassis."] : []), ""] : []),
    "## Áp dụng cấu hình chung", "",
    "- [ ] Kiểm tra lại Master và trạng thái stack trên console ngay trước khi nạp. Nạp baseline và cấu hình mạng mỗi tệp một lần trên Master. Đối chiếu cổng dữ liệu theo member, card và cổng, với cổng Layer 2 ở trạng thái mặc định.",
    ...(settings.dad ? [] : ["- [ ] Đối chiếu cơ chế DAD theo thiết kế mạng trước khi nối uplink."]),
    "- [ ] Khi các cổng dữ liệu còn rời, thử mất từng đường stack có kiểm soát và kiểm tra vòng trở lại Ring sau khi khôi phục. Đọc lại trạng thái DAD nếu đã cấu hình.",
    ...output.checks.map((check) => `- [ ] ${check}`),
    "- [ ] Khi cần quay lui, cô lập cáp dữ liệu, tắt hai chassis trước khi tháo cáp stack và xác minh member ID trên từng console riêng trước khi phục hồi bản sao lưu.",
    ...(issues.length ? ["", "## Mục cần kiểm tra", "", ...issues.map(({ message }) => `- ${message}`)] : []), "",
    "## Tài liệu Huawei", "",
    `- [Phần cứng và cáp stack chuyên dụng](${hardwareGuide})`,
    `- [Huawei Stack Assistant · Ghép stack S5735-L-V2](${stackGuide})`,
    `- [Huawei · Hướng dẫn ảo hóa V600R024C10, mục Stack và DAD](${virtualizationGuide})`,
    ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
