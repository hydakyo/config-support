import type { StackwiseVirtualInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, ProjectInput } from "./model.ts";
import { renderCiscoStackwiseVirtual } from "./platforms/cisco.ts";
import { preflightFilename } from "./preflight.ts";
import {
  stackwiseVirtualDevice, stackwiseVirtualModels, stackwiseVirtualProfile, stackwiseVirtualVersion, svlCiscoGuide,
  svlCiscoRestrictions, svlCiscoVerify, svlMaxUserPortChannel, svlMemberPort, svlPriorities, svlStandalonePorts,
  svlWiring, svlxCiscoVerify, svlxMigrationGuide,
} from "./stackwiseVirtualCatalog.ts";
import { svlJoinedCommands, svlPrepCommands, type SvlJoinedTarget } from "./stackwiseVirtualObservation.ts";
import { integerInRange, validHostname } from "./validator.ts";

export const svlSetupFiles = ["01-svl-member-a-setup.cli", "02-svl-member-b-setup.cli"] as const;
const baselineFile = "03-svl-baseline.cli";
const networkFile = "04-svl-interfaces.cli";

export function updateStackwiseVirtualNetwork(settings: StackwiseVirtualInput, patch: Record<string, string>): StackwiseVirtualInput {
  const vlans = patch.vlans ?? settings.vlans;
  const ports = patch.ports ?? settings.ports;
  const lacp = patch.lacp ?? settings.lacp;
  if (vlans === settings.vlans && ports === settings.ports && lacp === settings.lacp) return settings;
  return { ...settings, vlans, ports, lacp, networkReviewed: undefined };
}

export function svlPreparationError(device: DeviceCatalogEntry, settings: StackwiseVirtualInput): { field: "a" | "b"; message: string } | undefined {
  const { a, b } = settings.preparation ?? {};
  for (const field of ["a", "b"] as const) {
    const observed = settings.preparation?.[field];
    if (observed && (observed.model !== device.model || observed.version !== device.version)) {
      return { field, message: `Đọc lại console ${field.toUpperCase()} của đúng model và firmware đã chọn.` };
    }
  }
  if (!a || !b) return;
  if (a.serial === b.serial) return { field: "b", message: "Console A và B báo cùng serial. Đọc lại từ hai chassis riêng." };
  if (a.bootMode !== b.bootMode) return { field: "b", message: "Hai switch cần cùng chế độ boot INSTALL hoặc BUNDLE." };
  if (a.sdmTemplate !== b.sdmTemplate) return { field: "b", message: "Hai switch cần cùng SDM template đang chạy. Kiểm tra show sdm prefer trên từng console." };
}

function svlJoinedDesign(device: DeviceCatalogEntry, settings: StackwiseVirtualInput) {
  const [first, second, dad] = svlWiring(device, settings);
  return { model: device.model, version: device.version, domainId: settings.domainId,
    links: [{ a: first.a, b: first.b }, { a: second.a, b: second.b }], dad: { a: dad.a, b: dad.b } } satisfies SvlJoinedTarget;
}

export function svlJoinedTarget(device: DeviceCatalogEntry, settings: StackwiseVirtualInput): SvlJoinedTarget {
  const { a, b } = settings.preparation ?? {};
  const serials = settings.joinedSerials ?? (a || b ? { a: a?.serial, b: b?.serial } : undefined);
  return { ...svlJoinedDesign(device, settings), serials, bootMode: a?.bootMode ?? b?.bootMode };
}

function setupCli(domainId: string, svl: readonly string[], dad: string, c9500x: boolean): string {
  const configurePort = (port: string, command: string) => [
    `interface ${port}`, ...(c9500x ? [" no shutdown", command] : [command, " no shutdown"]), " exit",
  ];
  return [
    "configure terminal", "stackwise-virtual", ` domain ${domainId}`, " exit",
    ...svl.flatMap((port) => configurePort(port, " stackwise-virtual link 1")),
    ...configurePort(dad, " stackwise-virtual dual-active-detection"),
    "end", "",
  ].join("\n");
}

export function generateStackwiseVirtual(input: ProjectInput, settings: StackwiseVirtualInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  const inventory = device && stackwiseVirtualDevice(device, settings);
  const profile = stackwiseVirtualProfile(device);
  if (!device || !inventory || !profile) {
    issues.push({ path: "deployment.kind", severity: "error", section: "device",
      message: `Chọn hai switch cùng model trong các dòng ${stackwiseVirtualModels.join(", ")}, chạy IOS XE ${stackwiseVirtualVersion}.` });
    return result;
  }
  const c9500x = profile.nextGeneration;
  const { hostname } = input.device;
  const report = (path: string, message: string, pending = false) => issues.push({
    path: `deployment.${path}`, message, severity: "error", section: "interfaces", ...(pending ? { pending: true } : {}),
  });
  const firstIssue = issues.length;
  const { observation } = settings;
  const preparing = !settings.joinedSerials && !observation;
  const wiring = svlWiring(device, settings);
  const media = new Map(svlStandalonePorts(device).map(({ name, media }) => [name, media]));
  const dadPorts = new Set(svlStandalonePorts(device, "dad").map(({ name }) => name));
  if (!integerInRange(settings.domainId, 1, 255)) {
    report("domainId", "Nhập Domain ID từ 1 đến 255 theo thiết kế của cặp.", !settings.domainId);
  }
  const priorities = [settings.priorityA ?? svlPriorities[0], settings.priorityB ?? svlPriorities[1]];
  if (preparing) priorities.forEach((priority, index) => {
    if (!integerInRange(priority, 1, 15)) report(index === 0 ? "priorityA" : "priorityB", "Nhập priority từ 1 đến 15.");
  });
  for (const side of ["a", "b"] as const) {
    const used = new Set<string>();
    for (const [index, link] of wiring.entries()) {
      const field = side === "a" ? link.fieldA : link.fieldB;
      const port = link[side];
      if (!media.has(port)) report(field, `Chọn cổng native cho ${link.label} theo đúng SKU.`);
      else if (c9500x && index === 2 && !dadPorts.has(port)) report(field, `Chọn cổng ${c9500x.dadPrefix} native cho Fast Hello DAD trên profile này.`);
      else if (used.has(port)) report(field, `Cổng ${port} đã được chọn cho đường khác trên chassis ${side.toUpperCase()}.`);
      else if (index === 1 && media.has(wiring[0][side]) && media.get(port) !== media.get(wiring[0][side])) {
        report(field, "Profile dùng cùng loại cổng cho hai đường SVL trên mỗi chassis. Kiểm tra thêm tốc độ thực tế của optic.");
      }
      used.add(port);
    }
  }
  for (const link of wiring) {
    if (media.has(link.a) && media.has(link.b) && media.get(link.a) !== media.get(link.b)) {
      report(link.fieldB, `Chọn cùng loại cổng native ở hai đầu ${link.label} theo phạm vi của profile.`);
    }
  }
  const target = svlJoinedTarget(device, settings);
  const designReady = issues.length === firstIssue && !issues.some(({ section }) => section === "device") &&
    validHostname(hostname) && /^[A-Za-z]/.test(hostname);
  const proof = observation?.verification;
  const serials = target.serials;
  const observed = designReady && observation && proof?.model === target.model && proof.version === target.version &&
    proof.domainId === target.domainId && proof.links.length === target.links.length &&
    proof.links.every(({ a, b }, index) => a === target.links[index].a && b === target.links[index].b) &&
    proof.dad.a === target.dad.a && proof.dad.b === target.dad.b &&
    (!serials?.a || serials.a === observation.serials.a) && (!serials?.b || serials.b === observation.serials.b) &&
    observation.serials.a !== observation.serials.b && observation.activeMember !== observation.standbyMember &&
    (!target.bootMode || target.bootMode === observation.bootMode);
  const prepProblem = svlPreparationError(device, settings);
  const { a, b } = settings.preparation ?? {};

  if (designReady) {
    if (preparing && prepProblem) report(`preparation.${prepProblem.field}`, prepProblem.message);
    else if (preparing && (!a || !b)) {
      report(`preparation.${a ? "b" : "a"}`, "Khi dựng cặp mới, đọc hai console độc lập để xác minh PID, firmware, Network Advantage và SDM.", true);
    } else if (preparing && !settings.prepReviewed) {
      report("prepReviewed", "Đối chiếu cổng SVL/DAD, optic và bản sao lưu để tải hai tệp dựng cặp.", true);
    } else if (!observed) {
      report("observation", observation ? "Trạng thái cụm đã đọc khác thiết kế hiện tại. Đọc lại console Active." :
        "Sau khi ghép, đọc từ console Active để xác minh hai member Ready, SVL, DAD và SSO.", !observation);
    } else if (!settings.reviewed) {
      report("reviewed", "Xác nhận đích Active và các cổng dữ liệu đã sẵn sàng để tải cấu hình chung.", true);
    }
  }

  const { timeout = "", ssh = "", ntp = "", dns = "" } = input.platform ?? {};
  const output = renderCiscoStackwiseVirtual({ ...input, platform: { timeout, ssh, ntp, dns,
    vlans: settings.vlans, ports: settings.ports, lacp: settings.lacp } }, device, inventory);
  issues.push(...output.issues.filter(({ path }) => path !== "device.hostname" || !issues.some((issue) => issue.path === path)));
  result.switching = output.switching;

  function emit(name: NonNullable<Block["file"]>, title: string, cli: string, detail: string) {
    blocks.push({ title, cli, file: name });
    files.push({ name, text: cli, detail });
  }
  const setupReady = designReady && preparing && a && b && !prepProblem && settings.prepReviewed === true;
  if (designReady && preparing) {
    for (const side of ["a", "b"] as const) {
      const member = side === "a" ? 1 : 2;
      const name = side.toUpperCase();
      const file = svlSetupFiles[member - 1];
      const title = `StackWise Virtual · Dựng chassis ${name}`;
      const cli = setupCli(target.domainId, target.links.map((link) => link[side]), target.dad[side], Boolean(c9500x));
      previewBlocks.push({ file, title, cli, detail: `Đích dự kiến là chassis ${name}, member ${member}, priority ${priorities[member - 1]}. Dùng console riêng khi switch còn độc lập.` });
      if (setupReady) {
        const serial = side === "a" ? a.serial : b.serial;
        emit(file, title, cli,
          `Nạp qua console riêng chassis ${name}, serial ${serial}, khi switch còn đứng riêng. Xem checklist để đặt ID và priority, lưu và reload.`);
      }
    }
  }
  const ready = Boolean(observed && settings.reviewed === true);
  result.baselineItems = (output.controls ?? []).map((item) =>
    !ready && item.status === "emit" ? { ...item, status: "missing" } : item);
  if (designReady) {
    const activeSerial = observation?.activeMember === 1 ? observation.serials.a : observation?.serials.b;
    const detail = ready && observation
      ? `Nạp một lần qua console của Active hiện tại. Khi đọc là member ${observation.activeMember}, serial ${activeSerial}, console ${observation.hostname}.`
      : "Nạp một lần qua console của Active sau khi xác minh cặp.";
    const networkDetail = `${detail} Đối chiếu VTP mode off trước khi tạo VLAN.`;
    const networkPreview = output.previewBlocks?.find(({ file }) => file === "02-interfaces.cli");
    if (networkPreview) previewBlocks.push({ ...networkPreview, file: networkFile, detail: networkDetail });
    for (const block of output.blocks) {
      const name = block.file === "02-interfaces.cli" ? networkFile : baselineFile;
      const targetDetail = name === networkFile ? networkDetail : detail;
      previewBlocks.push({ ...block, file: name, detail: targetDetail });
      if (!ready || !observation) continue;
      if (name === networkFile && settings.networkReviewed !== true) {
        report("reviewed", "Xác nhận lại VLAN, dải cổng và LACP đã chỉnh trước khi tải tệp mạng.", true);
        continue;
      }
      emit(name, block.title, block.cli, targetDetail);
    }
  }
  files.unshift({
    name: preflightFilename, detail: preparing
      ? "Chạy trên từng console khi dựng cặp mới. Với cặp đã ghép, dùng nhóm lệnh xác minh Active tại Interfaces."
      : "Chạy trên Active hiện tại và dán vào mục Xác minh cặp tại Interfaces.",
    text: (preparing ? svlPrepCommands : svlJoinedCommands).join("\n") + "\n",
  });

  files.push({ name: "review-checklist.md", detail: "Sơ đồ SVL/DAD, thứ tự chuẩn bị, reload, xác minh SSO và hoàn tác.",
    text: [
      "# Review triển khai Cisco StackWise Virtual", "",
      `- Cặp cùng model ${device.model} · IOS XE ${device.version} · hostname chung ${validHostname(hostname) ? hostname : "TBD"}.`,
      `- Domain ID ${integerInRange(target.domainId, 1, 255) ? target.domainId : "TBD"}. Dùng ID duy nhất cho cặp trong mạng. Hai dây SVL tạo thành một bundle. Một dây Fast Hello DAD đi trực tiếp riêng.`,
      ...(serials?.a ? [`- Chassis A / member 1 · serial ${serials.a}.`] : []),
      ...(serials?.b ? [`- Chassis B / member 2 · serial ${serials.b}.`] : []),
      ...(observed && observation ? [`- Đã đọc console ${observation.hostname}. Member ${observation.activeMember} Active, member ${observation.standbyMember} Standby. SVL ${c9500x ? "Up/Bundled" : "Up/Ready"}, DAD Up, SSO STANDBY HOT.`] : []),
      "", preparing && !setupReady ? "## Sơ đồ dự kiến" : "## Sơ đồ kết nối", "",
      ...(preparing && !setupReady ? ["Hoàn tất kiểm tra thiết kế và đọc hai console để tải hai tệp CLI dựng cặp.", ""] : []),
      "| Đường | Chassis A / member 1 | Chassis B khi còn độc lập | Chassis B sau khi ghép |",
      "| --- | --- | --- | --- |",
      ...wiring.map(({ label, a, b }) => {
        const knownA = media.has(a) && (label !== "Fast Hello DAD" || dadPorts.has(a));
        const knownB = media.has(b) && (label !== "Fast Hello DAD" || dadPorts.has(b));
        return `| ${label} | ${knownA ? a : "TBD"} | ${knownB ? b : "TBD"} | ${knownB ? svlMemberPort(b, 2) : "TBD"} |`;
      }), "",
      ...(preparing ? [
        "## Dựng cặp mới", "",
        "- [ ] Trên từng switch mới, chuẩn bị console riêng và sao lưu running/startup config. Đối chiếu System Serial Number trong show version theo chassis A/B. Xác nhận cùng PID, IOS XE, boot mode, SDM template và Network Advantage đang dùng lẫn sau lần reload tiếp theo. Giữ cáp SVL, DAD và dữ liệu rời khi chuẩn bị.",
        ...(c9500x ? [
          "- [ ] Xác nhận image CAT9K_IOSXE có mã hóa payload. Nếu đã tùy chỉnh SDM, so sánh cấu hình đang chạy và sau reload trên cả hai switch, gồm giá trị trong show sdm prefer custom.",
          "- [ ] Đối chiếu từng cổng bằng show interfaces status, show etherchannel summary và show running-config interface <cổng>. Cisco có thể xóa cấu hình cũ trên cổng ngay khi chuyển sang SVL hoặc DAD.",
          `- [ ] Với sơ đồ điền sẵn, dùng ${c9500x.presetSvl} cho mỗi SVL và ${c9500x.presetDad} cho Fast Hello DAD. Nếu đổi cổng, kiểm tra optic/DAC Cisco phù hợp với cổng native. Hai SVL phải chạy cùng tốc độ thực tế và mỗi đường phải khớp tốc độ hai đầu. Nếu dùng optic hai tốc độ, chọn theo tốc độ cao nhất của optic. Nối DAD trực tiếp và tách đường đi vật lý nếu hạ tầng cho phép.`,
          ...(device.model === "C9500X-60L4D" ? ["- [ ] Trên từng chassis chạy show hw-module slot 1 port-group speed. Hai cổng SFP56 cùng port group phải dùng optic cùng tốc độ."] : []),
          `- [ ] Chọn nhóm Port-channel 1–${svlMaxUserPortChannel} khi xuất CLI bằng wizard.`,
        ] : [
          "- [ ] Chạy show interfaces status, show etherchannel summary và show running-config interface <cổng> để kiểm tra từng cổng dự kiến. Chỉ dùng cổng riêng cho SVL/DAD. IOS XE sẽ bỏ các cấu hình cũ trên cổng chuyển chế độ khi reload.",
          "- [ ] Dùng Cisco optic/DAC tương thích và cổng native. Ưu tiên hai đường SVL 100G trên QSFP28 (40/100G) hoặc 25G trên SFP28 (10/25G). Hai SVL chạy cùng tốc độ thực tế. Đấu DAD trực tiếp riêng, cùng tốc độ ở hai đầu. Tách đường đi vật lý của DAD khỏi SVL nếu hạ tầng cho phép.",
          "- [ ] Kiểm tra VLAN 4094 không dùng trong mạng kết nối. Dành Port-channel 127–128 cho hệ thống.",
        ]),
      ] : []),
      ...(setupReady ? [
        `- [ ] Trên console B đang chạy member 1, nhập riêng switch 1 renumber 2 và xác nhận theo prompt. Cổng B vẫn dùng tên 1/0/... cho tới khi khởi động lại. Đặt priority riêng bằng switch 1 priority ${priorities[0]} trên A và switch 1 priority ${priorities[1]} trên B rồi xử lý prompt từng lệnh. Đọc vai trò Active thực tế sau khi ghép.`,
        `- [ ] Nạp ${svlSetupFiles[0]} trên A và ${svlSetupFiles[1]} trên B qua console riêng. ${c9500x
          ? "Đối chiếu domain và từng cổng mới theo bảng. Dùng show stackwise-virtual và show stackwise-virtual dual-active-detection. Chạy write memory trên từng chassis để cập nhật cơ sở dữ liệu hệ thống. Kiểm tra boot variable trước khi reload lần đầu."
          : "Kiểm tra các mục After Reboot trong show stackwise-virtual và show stackwise-virtual dual-active-detection theo bảng. Trên mỗi switch chạy write memory sau khi review để cập nhật cấu hình boot. Kiểm tra boot variable."}`,
        "- [ ] Bắt đầu reload trên hai console khi cả hai đang độc lập. Đấu đủ hai SVL và một DAD theo bảng trong khi cả hai đang khởi động lại. Giữ cáp SVL/DAD ổn định và cáp dữ liệu rời. Theo dõi member ID và quá trình đồng bộ. Cấu hình của Active sẽ đồng bộ sang Standby.",
      ] : []),
      "", "## Xác minh cặp", "",
      ...(c9500x ? ["- [ ] Chờ console IOSd-RP đầy đủ. Bảng SVL phải báo U và P-Bundled, Fast Hello DAD Up, và cặp ở ngoài chế độ dual-active recovery."] : []),
      `- [ ] Từ Active, chạy terminal length 0 rồi chạy ${svlJoinedCommands.join(", ")}. Dán từ lệnh đầu đến dấu nhắc cuối vào wizard. Đối chiếu member ID theo serial, hai đầu dây theo bảng, trạng thái Ready, SVL/DAD Up và SSO.`,
      "- [ ] Kiểm tra tốc độ từng SVL và dung lượng bằng show stackwise-virtual bandwidth cùng thông số cổng. Chờ cụm ổn định rồi tiếp tục.", "",
      "## Cấu hình dùng chung và bàn giao", "",
      ...(files.some(({ name }) => name === baselineFile) ? [`- [ ] Nạp ${baselineFile} một lần từ Active hiện tại qua console. Kiểm tra truy cập, VTP off, DNS/NTP và đồng bộ trước khi nạp mạng.`] : []),
      ...(files.some(({ name }) => name === networkFile) ? [`- [ ] Nạp ${networkFile} trên Active hiện tại. Đối chiếu cổng theo member 1 và 2, STP, VLAN và Port-channel với thiết bị đối diện trước khi nối cáp dữ liệu.`] : []),
      ...output.checks.map((check) => `- [ ] ${check}`),
      "- [ ] Dùng LACP với ít nhất một đầu active và cổng cùng tốc độ/duplex. Chia member của MEC qua hai chassis cho các thiết bị cần dự phòng qua switch. Kiểm tra SVI, trunk, STP và EtherChannel cùng kết nối với thiết bị đối diện.",
      "- [ ] Trong lab, thử lần lượt mất một đường SVL rồi mất một chassis. Khôi phục đủ hai SVL, DAD và STANDBY HOT giữa các lần thử. Đối chiếu vai trò, port-channel và lưu lượng đại diện.",
      c9500x
        ? "- [ ] Nếu cần tháo cặp, cách ly cáp dữ liệu và chuẩn bị console độc lập cho hai chassis. Trên C9500X, gỡ SVL/DAD khi đang ghép có thể có hiệu lực ngay. Kiểm tra kế hoạch đưa cả hai chassis về độc lập theo hướng dẫn Cisco trước khi tác động tới SVL cuối cùng. Khôi phục bản sao lưu độc lập và kiểm tra số switch trước khi nối lại dữ liệu."
        : "- [ ] Nếu cần tháo cặp, cách ly cáp dữ liệu và dùng quy trình Disabling Cisco StackWise Virtual của Cisco. Gỡ DAD và từng SVL theo member rồi gỡ StackWise Virtual, lưu và khởi động lại qua console theo kế hoạch. Lệnh reload từ Active khi còn ghép có thể khởi động lại toàn bộ cặp. Khôi phục bản sao lưu độc lập và kiểm tra số switch trước khi nối lại dữ liệu.", "",
      ...(issues.length ? ["## Mục cần xử lý trong wizard", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu Cisco", "", `- [StackWise Virtual · IOS XE 17.18.x](${svlCiscoGuide})`,
      ...(c9500x ? [
        `- [Trình tự đổi từ standalone sang StackWise Virtual](${svlxMigrationGuide})`,
        `- [Ví dụ xác minh C9500X từ Cisco TAC](${svlxCiscoVerify})`,
        `- [Ma trận optic và DAC Cisco theo model](${c9500x.opticsUrl})`,
      ] : [
        `- [Bảng cổng SVL/DAD và trình tự đổi chế độ](${svlCiscoRestrictions})`,
        `- [Cách kiểm tra SVL/DAD và xử lý sự cố](${svlCiscoVerify})`,
      ]),
      "- [Cisco Cloud Campus LAN Design Guide](https://www.cisco.com/c/en/us/solutions/collateral/enterprise/design-zone-campus/cloud-campus-lan-design-guide.html)", "",
    ].join("\n"),
  });
  return result;
}
