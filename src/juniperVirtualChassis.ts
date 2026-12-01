import type { VirtualChassisInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { renderJuniperVirtualChassis } from "./platforms/juniper.ts";
import { preflightFilename } from "./preflight.ts";
import { virtualChassisProfile, virtualChassisWiring, supportsVirtualChassis } from "./virtualChassisCatalog.ts";
import { virtualChassisLinksCommand, virtualChassisModeAllMembersCommand, virtualChassisStatusCommand } from "./virtualChassisObservation.ts";

const prepName = "01-vc-preprovision.cli";
export const virtualChassisHgoeFile = "01-vc-set-hgoe.cli";
export const virtualChassisUplinksFile = "01-vc-uplinks.cli";
const baselineName = "02-vc-baseline.cli";
const interfacesName = "03-vc-interfaces.cli";
const junos = "https://networkingdocs.hpe.com/documentation/us/en/software/junos";
const bridgingUrl = `${junos}/high-availability/topics/task/nonstop-bridging-configuring.html`;
const gresUrl = "https://apps.juniper.net/feature-explorer/feature/2324";
const sources = [
  { label: "Preprovision cặp EX Virtual Chassis", url: `${junos}/virtual-chassis/topics/task/virtual-chassis-ex4300-configuring.html` },
  { label: "Hành vi khi hai member bị tách", url: `${junos}/virtual-chassis/topics/concept/virtual-chassis-split-merge.html` },
  { label: "Tắt split detection", url: `${junos}/virtual-chassis/topics/task/virtual-chassis-ex4200-split-merge-disabling-cli.html` },
  { label: "Kiểm tra GRES trên Backup RE", url: `${junos}/virtual-chassis/topics/task/virtual-chassis-ex4200-gres.html` },
  { label: "Cross-member LAG", url: `${junos}/virtual-chassis/topics/concept/virtual-chassis-aggregated-ethernet.html` },
];

export function updateVirtualChassisNetwork(config: VirtualChassisInput, patch: Record<string, string>): VirtualChassisInput {
  return { ...config, vlans: patch.vlans ?? config.vlans, ports: patch.ports ?? config.ports,
    lags: patch.lags ?? config.lags, reviewed: undefined };
}

export function generateVirtualChassis(input: ProjectInput, settings: VirtualChassisInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  const modelProfile = device && virtualChassisProfile(device.model);
  if (!device || !modelProfile || !supportsVirtualChassis(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: modelProfile ? `Chọn hai ${device?.model} chạy cùng Junos OS ${modelProfile.versions.join(" hoặc ")}.`
        : "Chọn hai switch cùng SKU có profile Virtual Chassis trong danh mục." });
    return result;
  }
  const { member0Serial, member1Serial, splitPolicy, observation } = settings;
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  }
  const serialValid = /^[A-Za-z0-9][A-Za-z0-9-]{2,31}(?![\s\S])/;
  const firstValid = serialValid.test(member0Serial);
  const secondValid = serialValid.test(member1Serial);
  const distinct = member0Serial.toUpperCase() !== member1Serial.toUpperCase();
  if (!firstValid) report("member0Serial", "Nhập serial chassis của member 0 theo show chassis hardware.");
  if (!secondValid) report("member1Serial", "Nhập serial chassis của member 1 theo show chassis hardware.");
  else if (firstValid && !distinct) report("member1Serial", "Nhập serial khác member 0.");
  const policyValid = splitPolicy === "keep" || splitPolicy === "disable";
  if (!policyValid) report("splitPolicy", "Chọn cách xử lý nếu hai member mất liên lạc qua toàn bộ VCP.");
  const wiring = virtualChassisWiring(modelProfile, settings);
  const profile = wiring ?? modelProfile;
  const uplinks = profile.configurableUplinks;
  const hgoe = profile.hgoe;
  const pic0 = Boolean(profile.pic0PortCount);
  const pic = pic0 ? 0 : 1;
  const selectableSpeed = Boolean(profile.cable40g);
  const qfx5100 = device.model.startsWith("QFX5100-");
  const checkSystemMode = device.model === "QFX5100-24Q" || device.model === "QFX5100-96S";
  if (!wiring) {
    if (selectableSpeed && settings.vcpSpeed !== undefined && settings.vcpSpeed !== "40G" && settings.vcpSpeed !== "100G") {
      report("vcpSpeed", "Chọn tốc độ 40G hoặc 100G cho cả hai VCP.");
    } else report("vcpPortA", `Chọn hai cổng PIC ${pic} khác nhau trong danh mục đúng model.`);
  }
  const hasNsb = profile.nonstopBridging;
  const redundancy = hasNsb ? "GRES, NSB và đồng bộ commit" : "GRES và đồng bộ commit";
  const sparePorts = profile.sparePorts?.join(" và ");
  const spareHint = sparePorts && (profile.spareNetworkPorts
    ? `- [ ] Giữ cổng mạng PIC 1 số ${sparePorts} ngoài đường ghép VCP. Tệp Interfaces chỉ cấu hình cổng data PIC 0.`
    : `- [ ] Giữ trống VCP ${sparePorts}. Dùng đúng nhóm cổng VCP PIC 1 ở ${profile.panel}. Các uplink PIC 2 nằm ngoài thiết kế ghép cặp này.`);

  const validRoles = (observation?.primaryMember === 0 && observation.backupMember === 1) ||
    (observation?.primaryMember === 1 && observation.backupMember === 0);
  const joined = validRoles && (!uplinks || Boolean(wiring && observation.uplinkPorts?.join(",") === wiring.logicalPorts.join(","))) &&
    (!(pic0 || selectableSpeed) || Boolean(wiring && observation.linkSpeedMbps === wiring.linkSpeedMbps));
  const setupValid = firstValid && secondValid && distinct && policyValid && Boolean(wiring);
  if (setupValid && !observation && settings.prepReviewed !== true) {
    report("prepReviewed", qfx5100 ? "Đối chiếu serial, image QFX5 chuẩn và hai cổng QSFP+ PIC 0 native 40G trên từng switch trước khi tải CLI chuẩn bị."
      : pic0 ? "Đối chiếu serial, hai cổng QSFP PIC 0, tốc độ và chế độ non-FIPS trên từng switch trước khi tải CLI chuẩn bị."
      : profile.requiresLicense ? "Đối chiếu serial, hai uplink và license Virtual Chassis trên từng switch trước khi tải CLI chuẩn bị."
      : uplinks ? "Đối chiếu serial và hai uplink SFP+ trên từng switch trước khi tải CLI chuẩn bị."
        : "Xác nhận hai switch mới còn độc lập và đã đối chiếu serial để tải tệp preprovision.", true);
  }
  if (!joined) report("observation", profile.linkSpeedMbps
    ? `Dán kết quả show virtual-chassis status và show virtual-chassis vc-port all-members từ cùng console${pic0 ? " Primary" : ""} để xác minh hai đường ${wiring?.physicalSpeed ?? "VCP"}.`
    : "Dán kết quả show virtual-chassis status sau khi ghép VCP để xác minh cả hai member.", !observation);
  else if (settings.reviewed !== true) {
    report("reviewed", qfx5100 ? "Đối chiếu image, split detection và cấu hình cổng native trên hai member trước khi tải CLI dùng chung."
      : pic0 ? "Đối chiếu Junos OS, non-FIPS, split detection và cấu hình cổng native trên hai member trước khi tải CLI dùng chung."
      : profile.requiresLicense ? "Đối chiếu Junos OS, license hai switch, uplink VCP, split detection và cấu hình cổng trước khi tải CLI dùng chung."
      : "Đối chiếu Junos OS, chế độ và tốc độ VCP, split detection và cấu hình cổng trước khi tải CLI dùng chung.", true);
  }

  const { ztp, dns, ntp } = input.platform ?? {};
  const output = renderJuniperVirtualChassis({ ...input, deployment: settings, platform: {
    ztp: ztp ?? "", dns: dns ?? "", ntp: ntp ?? "", vlans: settings.vlans, ports: settings.ports, lags: settings.lags,
  } }, device);
  const deviceIssues = new Set(issues.filter(({ section }) => section === "device").map(({ path }) => path));
  issues.push(...output.issues.filter(({ path }) => !deviceIssues.has(path)));
  result.switching = output.switching;
  const deviceValid = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  const canPrepare = setupValid && deviceValid && !observation;
  const prepared = canPrepare && settings.prepReviewed === true;
  const ready = setupValid && deviceValid && joined && settings.reviewed === true;
  function addCandidate(name: NonNullable<Generation["blocks"][number]["file"]>, title: string, cli: string, detail: string, ready: boolean) {
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      files.push({ name, text: cli, detail });
      blocks.push({ file: name, title, cli });
    }
  }
  if (canPrepare) {
    addCandidate(prepName, "Virtual Chassis · Preprovision member 0 và 1", [
      "set virtual-chassis preprovisioned",
      `set virtual-chassis member 0 serial-number ${member0Serial} role routing-engine`,
      `set virtual-chassis member 1 serial-number ${member1Serial} role routing-engine`,
      ...(splitPolicy === "disable" ? ["set virtual-chassis no-split-detection"] : []),
    ].join("\n") + "\n", "Nạp qua console của member 0 khi hai switch còn độc lập và chưa nối VCP.", prepared);
    if (hgoe) {
      addCandidate(virtualChassisHgoeFile, "Virtual Chassis · Bật HGoE trên từng switch", "request virtual-chassis mode hgoe\n",
        "Chạy tại dấu nhắc > trên từng switch độc lập sau khi commit preprovision trên member 0. Reboot riêng từng switch và đối chiếu chế độ trước khi nối hai cáp VCP.", prepared);
    }
    if (uplinks && wiring) {
      addCandidate(virtualChassisUplinksFile, "Virtual Chassis · Chuyển uplink thành VCP",
        wiring.logicalPorts.map((port) => `request virtual-chassis vc-port set pic-slot ${pic} port ${port} local`).join("\n") + "\n",
        "Chạy tại dấu nhắc > trên từng console, sau khi commit preprovision trên member 0 và trước khi nối cáp VCP.", prepared);
    }
  }
  if (setupValid && deviceValid) {
    const baseline = output.blocks.find(({ file }) => !file || file === "01-baseline.cli");
    if (baseline) {
      const cli = baseline.cli.trimEnd() + "\n" + [
        "set chassis redundancy graceful-switchover",
        "set system commit synchronize",
        ...(hasNsb ? ["set protocols layer2-control nonstop-bridging"] : []),
      ].join("\n") + "\n";
      addCandidate(baselineName, baseline.title, cli, `Nạp một lần trên Primary. Baseline bật ${redundancy}.`, ready);
    }
    const exportableNetwork = output.blocks.find(({ file }) => file === "02-interfaces.cli");
    const network = exportableNetwork ?? output.previewBlocks?.find(({ file }) => file === "02-interfaces.cli");
    if (network) {
      const detail = qfx5100 ? "Nạp một lần trên Primary sau khi đối chiếu cấu hình Layer 2 xuất xưởng trên các cổng đã chọn. Chạy commit check trước khi commit."
        : "Nạp một lần trên Primary. Đối chiếu các thay đổi cổng và chạy commit check.";
      addCandidate(interfacesName, network.title, network.cli, detail, ready && Boolean(exportableNetwork));
    }
  }
  const baselineEmitted = files.some(({ name }) => name === baselineName);
  const networkEmitted = files.some(({ name }) => name === interfacesName);
  result.baselineItems = [
    ...(output.controls ?? []).map((item) => !baselineEmitted && item.status === "emit" ? { ...item, status: "missing" as const } : item),
    {
      id: "vc-nsb", group: "Virtual Chassis", code: "VC-HA-01", label: redundancy,
      value: hasNsb ? "Đồng bộ cấu hình và trạng thái bridge về Backup" : "Đồng bộ cấu hình về Backup", source: "Baseline khuyến nghị",
      status: baselineEmitted ? "emit" : "missing",
      criterion: "Peer Backup đã đồng bộ cấu hình và sẵn sàng tiếp quản Routing Engine.",
      evidence: hasNsb ? "Kiểm tra cấu hình layer2-control. Vào Backup RE bằng request session member rồi chạy show system switchover."
        : "Vào Backup RE bằng request session member rồi chạy show system switchover.",
      url: hasNsb ? bridgingUrl : gresUrl,
    },
  ];
  files.unshift({
    name: preflightFilename,
    detail: "Đối chiếu serial, Junos, vai trò, VCP và cấu hình cổng.",
    text: [...new Set([
      "show chassis hardware", "show version", ...(qfx5100 ? ["show configuration chassis | display set"] : pic0 ? ["show version local"] : []),
      ...(checkSystemMode ? ["show chassis system-mode"] : []),
      ...(profile.requiresLicense ? ["show system license usage | no-more"] : []),
      ...(profile.verifyMode ? ["show virtual-chassis mode"] : []),
      ...(!profile.verifyMode || hgoe ? ["show virtual-chassis vc-port"] : []), virtualChassisStatusCommand,
      "show version all-members", ...(profile.verifyMode ? [virtualChassisModeAllMembersCommand] : []),
      profile.linkSpeedMbps ? virtualChassisLinksCommand : "show virtual-chassis vc-port all-members", "show chassis routing-engine",
      "show configuration virtual-chassis | display set", ...(hasNsb ? ["show configuration protocols layer2-control | display set"] : []),
      ...output.preflight.filter((command) => command !== "show virtual-chassis status" && command !== "show virtual-chassis vc-port"),
    ])].join("\n") + "\n",
  });
  files.push({
    name: "review-checklist.md",
    detail: "Đấu VCP, gán member theo serial, nạp cấu hình và thử chuyển vai trò.",
    text: [
      "# Review triển khai Juniper Virtual Chassis", "",
      `- Hai switch ${device.model} mới · Junos OS ${device.version} · ${profile.mode} · hai cáp ${wiring ? `${wiring.media} ${wiring.physicalSpeed}` : "TBD"}.`,
      ...(joined ? [`- Member ${observation.primaryMember} Primary và member ${observation.backupMember} Backup theo kết quả đã đọc.`] : []),
      "",
      "## Chuẩn bị và ghép hai member", "",
      `- [ ] Qua console từng switch, đối chiếu chassis, serial và Junos OS bằng show chassis hardware và show version. Cả hai phải đúng ${device.model}, Junos OS ${device.version}. ${hgoe
        ? "Xác nhận hai cổng QSFP28 vật lý PIC 1/0 và 1/1 ở mặt trước còn trống. Giữ cáp VCP rời trong lúc chuẩn bị HGoE."
        : qfx5100 ? "Đối chiếu gói QFX5 chuẩn với cấu hình xuất xưởng Layer 2. Dùng hai cổng QSFP+ native 40G ở PIC 0 theo bảng."
        : pic0 ? "Đối chiếu hai cổng QSFP PIC 0 theo bảng và kiểm tra cổng chạy native, cùng tốc độ, không breakout. Cả hai switch chạy chế độ non-FIPS."
        : uplinks
        ? "Đối chiếu hai uplink 10G PIC 1 mặt trước theo bảng. Kiểm tra hai cổng chưa được dùng cho dữ liệu hoặc LACP."
        : `Dùng show virtual-chassis vc-port${profile.verifyMode ? " và show virtual-chassis mode" : ""} để kiểm tra ${profile.lanesPerCage
          ? "hai cổng vật lý 0 và 1 trên PIC 1 cùng bốn VCP logic" : "VCP 0 và 1 của PIC 1"} ở ${profile.panel}. Chế độ yêu cầu là ${profile.mode}.`}`,
      "- [ ] Khi hai switch còn rời nhau, chạy show virtual-chassis status | no-more trên từng switch. Mỗi switch chỉ có một member 0 với serial của chính nó. Dùng show configuration virtual-chassis | display set để kiểm tra cấu hình preprovision, ID và split detection cũ trước khi tiếp tục.",
      "- [ ] Giữ cáp dữ liệu rời và sao lưu cấu hình. Nếu có tính năng cần license, đối chiếu cùng license trên hai member. Khởi tạo root authentication theo quy trình của đơn vị qua console.",
      ...(qfx5100 ? [
        "- [ ] Kiểm tra system mode, channelization và tốc độ với `show configuration chassis | display set` và `show interfaces media`. Dùng hai cổng còn trống, giữ các cổng QSFP+ còn lại ở chế độ network.",
        ...(checkSystemMode ? ["- [ ] Dùng `show chassis system-mode` trên từng console để xác nhận chế độ phần cứng hiện tại trước khi nối VCP."] : []),
        ...(device.model === "QFX5100-96S"
          ? ["- [ ] Giữ chassis ở chế độ default và kiểm tra dải QSFP+ 96–103 hiện diện ở PIC 0. Kiểm tra cổng 96 và 100 đang chạy native vì khi chia lane, các cổng QSFP+ kế bên có thể bị vô hiệu hóa."]
          : device.model === "QFX5100-24Q" ? ["- [ ] Dùng cổng tích hợp PIC 0 và cấu hình phần cứng với hai khe mở rộng trống."] : []),
      ] : pic0 ? ["- [ ] Trên mỗi console, chạy `show version local` để đối chiếu Junos đang hoạt động ở chế độ non-FIPS. Đảm bảo hai cổng theo bảng còn trống và giữ các cổng QSFP còn lại ở chế độ network."] : []),
      ...(profile.qfxLicense ? ["- [ ] Đối chiếu quyền sử dụng Virtual Chassis theo tier áp dụng trên từng QFX. Kiểm tra `show system license usage` trên hai console."]
        : profile.requiresLicense ? ["- [ ] License Virtual Chassis phải có hiệu lực trên từng switch. Dùng `show system license usage` trên từng console để đối chiếu."] : []),
      ...(wiring ? [`- [ ] Dùng hai cáp DAC ${wiring.media} ${wiring.physicalSpeed} được HPE liệt kê cho đúng SKU${pic0 ? ". Tra mã cáp tại HCT bên dưới." : `, ví dụ ${wiring.cableExample}.`}`] : []),
      ...(spareHint ? [spareHint] : []), "",
      "| Cáp | Member 0 | Member 1 |", "| --- | --- | --- |",
      ...["A", "B"].map((cable, index) => {
        const port = wiring?.logicalPorts[index];
        const lanes = wiring?.lanesPerCage;
        const endpoint = lanes ? `PIC 1/${index} (VCP logic ${wiring.logicalPorts.slice(index * lanes, (index + 1) * lanes).join(", ")})`
          : port === undefined ? "TBD" : hgoe ? `PIC 1/${port} (HGoE)` : pic0 ? `PIC 0/${port}` : `VCP ${port}`;
        return `| ${cable} | ${endpoint} | ${endpoint} |`;
      }), "",
      '- [ ] Khi chưa nối VCP, cấp nguồn member 0. Nạp tệp preprovision trong chế độ configure exclusive tại [edit]. Chạy show | compare rồi commit check. Sau khi đối chiếu serial và split detection, chạy `commit comment "Preprovision Virtual Chassis"` trên member 0.',
      ...(uplinks ? [`- [ ] Cấp nguồn member 1. Chạy \`${virtualChassisUplinksFile}\` tại dấu nhắc vận hành > trên cả hai console khi cáp VCP còn rời. Dùng \`show virtual-chassis vc-port\` trên từng switch để đối chiếu cả hai cổng đã chuyển thành VCP.`] : []),
      ...(hgoe ? [
        `- [ ] Thoát về dấu nhắc > sau khi commit preprovision trên member 0. Cấp nguồn member 1. Chạy \`${virtualChassisHgoeFile}\` trên từng console khi hai switch còn độc lập và cáp VCP/data đang rời.`,
        "- [ ] Trên từng console, chạy riêng `request system reboot` và xác nhận khởi động lại. Đợi cả hai switch lên. Đối chiếu HGoE hiện tại và sau lần reboot kế tiếp bằng `show virtual-chassis mode`. Dùng `show virtual-chassis vc-port` để kiểm tra cổng 1/0 và 1/1 đã thành VCP rồi mới nối cáp.",
        "- [ ] Nếu HGoE đã có hiệu lực nhưng một cổng vẫn ở chế độ network, giữ cáp rời và chỉ chuyển cổng đó trên console đang kiểm tra. Dùng `request virtual-chassis vc-port set pic-slot 1 port 0` hoặc `request virtual-chassis vc-port set pic-slot 1 port 1` theo cổng thực tế. Đọc lại `show virtual-chassis vc-port` trước khi nối cáp.",
      ] : []),
      `- [ ] ${uplinks || hgoe ? "Sau khi đối chiếu chế độ VCP trên hai switch, nối" : "Cấp nguồn member 1 và chờ khởi động. Nối"} cáp A, đợi member 1 gia nhập, sau đó nối cáp B và kiểm tra cả hai đường. Dán kết quả ${virtualChassisStatusCommand}${profile.linkSpeedMbps ? ` và ${virtualChassisLinksCommand} từ cùng console, gồm prompt của cả hai lệnh` : ""} vào wizard.`,
      `- [ ] Trên Primary, kiểm tra show version all-members và show virtual-chassis vc-port all-members. Mỗi member phải có ${profile.logicalPorts.length} VCP logic Up ở ${profile.logicalSpeed} tới đúng member đối diện. ${profile.verifyMode
        ? `Dùng \`${virtualChassisModeAllMembersCommand}\` để xác nhận ${profile.mode} hiện tại và sau lần reboot kế tiếp cho cả hai member.`
        : "So PIC và số cổng theo bảng đấu cáp."} So split detection bằng show configuration virtual-chassis | display set.`,
      splitPolicy === "disable" ? "- [ ] Đã chọn no-split-detection để mỗi member còn sống có thể phục vụ. Nếu mất toàn bộ VCP khi hai switch còn nguồn, cả hai có thể lên Primary và dùng trùng IP. Cô lập uplink dữ liệu và cổng Ethernet quản trị của một nhánh. Tiếp tục kiểm tra qua console trước khi phục hồi VCP và xác nhận lại vai trò."
        : splitPolicy === "keep" ? "- [ ] Đã chọn giữ split detection mặc định. Khi hai member tách thành hai phần bằng nhau, nhánh có Backup trước đó còn hoạt động. Mất riêng Backup có thể khiến Primary dừng chuyển tiếp."
          : "- [ ] Chọn chế độ split detection theo khả năng cô lập một nhánh khi mất liên lạc giữa hai member.", "",
      "## Nạp cấu hình chung", "",
      ...(baselineEmitted ? [`- [ ] Qua console của Primary, vào configure exclusive tại [edit] rồi nạp \`${baselineName}\`. Chạy show | compare, commit check, rồi \`commit synchronize comment "Apply VC baseline"\`. Kiểm tra ${redundancy} trước khi nạp cấu hình mạng.`] : []),
      ...(networkEmitted ? [`- [ ] Nạp \`${interfacesName}\` qua console của Primary. Giữ cáp dữ liệu rời, kiểm tra ${pic0 && !qfx5100 ? "VLAN, IRB, LACP và RSTP" : "các lệnh delete unit 0, VLAN, IRB và LACP"}. Chạy show | compare, commit check, rồi \`commit synchronize comment "Apply VC interfaces"\` khi candidate đúng.`] : []),
      ...output.checks.map((check) => `- [ ] ${check}`),
      "- [ ] Nếu candidate sai trong phiên configure exclusive của bạn, dùng rollback 0 để bỏ thay đổi chưa commit rồi kiểm tra lại. Giữ bản sao lưu để phục hồi qua console nếu cần sau commit.",
      ...(uplinks && wiring ? [`- [ ] Nếu cần hoàn tác bước chuyển uplink khi hai switch còn độc lập và cáp VCP/data đang rời, trên từng console chạy ${wiring.logicalPorts.map((port) => `\`request virtual-chassis vc-port delete pic-slot ${pic} port ${port} local\``).join(" rồi ")}. Đối chiếu lại \`show virtual-chassis vc-port\`. Phục hồi cấu hình preprovision từ bản sao lưu theo quy trình riêng.`] : []),
      ...(hgoe ? ["- [ ] Nếu cần hoàn tác bước chuẩn bị HGoE khi hai switch còn độc lập và cáp VCP/data đang rời, chạy `request virtual-chassis mode hgoe disable` trên từng console. Reboot từng switch riêng rồi kiểm tra lại chế độ và cổng. Khôi phục cấu hình preprovision từ bản sao lưu theo quy trình riêng."] : []),
      "- [ ] Từ CLI vận hành của Primary, xem member nào đang là Backup và chạy `request session member <số member Backup>`. Trong phiên Backup, dùng `show system switchover` để kiểm tra GRES On, Configuration database Ready, Kernel database Ready và peer Steady State. Thoát phiên về Primary trước khi cấu hình.",
      "- [ ] Sau khi nối cáp dữ liệu, kiểm tra LACP, STP và truy cập quản trị khi chuyển vai trò.",
      ...(profile.qfxLicense ? ["- [ ] Kiểm tra riêng đường OOB. Khi chỉ mất đường Ethernet quản trị của Primary, VME trên các model QFX này không chuyển sang cổng quản trị Backup. Dùng console để kiểm tra và khôi phục."] : []),
      "- [ ] Trong lab, thử mất từng cáp VCP và mất nguồn từng member. Khôi phục đầy đủ VCP và đồng bộ trước ca tiếp theo. Kiểm tra hội tụ STP/LACP và lưu lượng ở thiết bị có hai uplink. Kiểm thử mất toàn bộ VCP chỉ khi cô lập mạng lab.", "",
      ...(issues.length ? ["## Mục cần hoàn thành trong wizard", "", ...issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu Juniper", "", `- [Cổng ${profile.media} và cách dùng VCP](${profile.hardwareUrl})`,
      `- [Cáp ${profile.media} tương thích](${profile.cableUrl})`, ...sources.slice(pic0 ? 1 : 0).map(({ label, url }) => `- [${label}](${url})`),
      ...(pic0 ? [
        `- [Preprovision cặp EX4650 và QFX](${junos}/virtual-chassis/topics/task/virtual-chassis-qfx-series-cli.html)`,
        `- [Danh sách cổng VCP theo model](${junos}/virtual-chassis/topics/concept/virtual-chassis-qfx-series-understanding.html)`,
        `- [Giới hạn nhóm AE và member LACP](${junos}/interfaces-ethernet-switches/topics/task/switches-interface-aggregated.html)`,
        ...(qfx5100 ? [
          `- [Gói QFX5 chuẩn và cấu hình xuất xưởng](${junos}/junos-install-upgrade/topics/topic-map/install-software-on-qfx.html)`,
          `- [Image Junos OS dùng cho QFX5100 và QFX5110](${junos}/virtual-chassis/topics/concept/virtual-chassis-ex-qfx-series-mixed-understanding.html)`,
          "- [Yêu cầu license trên QFX5100](https://www.juniper.net/documentation/us/en/software/license/juniper-licensing-user-guide/topics/concept/legacy-licenses-for-qfx.html)",
        ] : [
          "- [Đối chiếu chế độ FIPS](https://www.juniper.net/documentation/us/en/software/ccfips22.3/cc-switches-qfx5k-ex4650/cc-switches/topics/task/fips-mode-enable.html)",
          "- [Giới hạn Virtual Chassis trong chế độ FIPS](https://www.juniper.net/documentation/us/en/software/ccfips22.3/fips-switches-qfx5k-ex4650/fips-switches/topics/concept/fips-mode-ex-series.html)",
        ]),
        ...(profile.qfxLicense ? [`- [Quản trị VME trên QFX](${junos}/virtual-chassis/topics/concept/virtual-chassis-global-management.html)`] : []),
      ] : []),
      ...(uplinks ? [`- [Đổi cổng PIC ${pic} thành VCP](${junos}/cli-reference/topics/ref/command/request-virtual-chassis-vc-port-uplink.html)`] : []),
      ...(hgoe ? ["- [Bật HGoE và reboot trên EX4400-24X](https://www.juniper.net/documentation/us/en/software/mist/mist-wired/topics/task/vc-formation-ex4400-24x-mist.html)",
        "- [Đổi chế độ cho từng VCP sau khi bật HGoE](https://www.juniper.net/documentation/us/en/software/junos/virtual-chassis/topics/concept/virtual-chassis-higig-and-hgoe.html)"] : []),
      ...(profile.qfxLicense ? ["- [Yêu cầu license QFX theo tier](https://www.juniper.net/documentation/us/en/software/license/juniper-licensing-user-guide/topics/concept/licenses-for-qfx.html)"]
        : profile.requiresLicense ? ["- [Yêu cầu license Virtual Chassis từng switch](https://www.juniper.net/documentation/us/en/hardware/ex2300/topics/topic-map/ex2300-virtual-chassis.html)"] : []),
      ...(hasNsb ? [`- [GRES và Nonstop Bridging](${bridgingUrl})`, ...(device.model.startsWith("EX4300-")
        ? ["- [GRES và NSB trên EX4300](https://www.juniper.net/documentation/us/en/hardware/ex4300/topics/topic-map/ex4300-system-overview.html)"]
        : qfx5100 ? ["- [GRES, NSB và giới hạn LACP của QFX5100](https://www.juniper.net/content/dam/www/assets/datasheets/us/en/switches/qfx5100-ethernet-switch-datasheet.pdf)"]
          : pic0 ? [`- [GRES và NSB trên EX4650/QFX](${junos}/cli-reference/topics/ref/command/request-system-software-nonstop-upgrade-ex-series.html)`]
          : ["- [Nonstop Bridging theo model](https://apps.juniper.net/feature-explorer/feature/2517)"])]
        : [`- [GRES theo model](${gresUrl})`]), "",
    ].join("\n"),
  });
  return result;
}
