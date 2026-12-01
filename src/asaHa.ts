import { asaHaObservationKey, asaHaPreparationCommands, asaHaStatusCommandsForDevice, type AsaHaPreparation } from "./asaHaObservation.ts";
import type { AsaHaInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import { asa, asa1010FactoryManagementSubnet, asa1010FactorySwitchPorts, asa1010Model, renderAsaPlatform } from "./platforms/asa.ts";
import { preflightFilename } from "./preflight.ts";
import { parseCidr, validHostname, type ParsedAddress } from "./validator.ts";

const guide = "https://www.cisco.com/c/en/us/td/docs/security/asa/asa924/configuration/general/asa-924-general-config/ha-failover.html";
const licenses1010 = "https://www.cisco.com/c/en/us/td/docs/security/firepower/quick_start/fp1010/asa/cfp-1010-asa-get-start/before-you-begin-intro/obtain-licenses.html";
const sides = ["a", "b"] as const;
const unit = { a: "primary", b: "secondary" } as const;
const setupFiles = ["01-asa-ha-node-a.md", "02-asa-ha-node-b.md"] as const;
const baselineFile = "03-asa-ha-baseline.cli";
const networkFile = "02-interfaces.cli";
const reservedSubnets = [parseCidr("169.254.1.1/24")!, parseCidr("192.168.1.1/24")!];
const enableFailover = "Sau khi chuẩn bị cả hai node, nhập cùng khóa bằng failover ipsec pre-shared-key trong chế độ cấu hình trên hai console. Nối cáp HA, nhập failover trên node A trước node B, rồi gõ end trên từng node.";

export function supportsAsaHa(device?: DeviceCatalogEntry) {
  return device?.os === "Cisco ASA" && asa.devices.some(({ model, version, build }) =>
    device.model === model && device.version === version && device.build === build);
}

function linkIp(cidr: string, standby: string, reserved: readonly ParsedAddress[]) {
  const local = parseCidr(cidr);
  if (!local || local.first === local.last ||
    reserved.some(({ first, last }) => local.first <= last && local.last >= first)) return;
  const prefix = Number(cidr.slice(cidr.lastIndexOf("/") + 1));
  if (!standby && (prefix === 30 || prefix === 31)) {
    const octets = local.address.split(".");
    octets[3] = String(Number(octets[3]) ^ (prefix === 30 ? 3 : 1));
    standby = octets.join(".");
  }
  const peer = parseCidr(`${standby}/${prefix}`);
  if (peer && peer.first === local.first && peer.address !== local.address) return { ...local, standby: peer.address };
}

export function asaHaLinkDesign(settings: AsaHaInput, device: DeviceCatalogEntry) {
  const issues: Issue[] = [];
  const check = (field: string, message: string) =>
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message });
  const ports = device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false).map(({ name }) => name);
  const control = ports.find((port) => port === settings.controlPort);
  const state = settings.shareState ? control : ports.find((port) => port === settings.statePort && port !== control);
  const reserved = device.model === asa1010Model ? [...reservedSubnets, asa1010FactoryManagementSubnet] : reservedSubnets;
  const controlIp = linkIp(settings.controlAddress, settings.controlStandby, reserved);
  const stateIp = settings.shareState ? undefined : linkIp(settings.stateAddress, settings.stateStandby, reserved);
  if (!control) check("controlPort", "Chọn cổng failover còn trống trong danh mục.");
  if (!state && !settings.shareState) check("statePort", "Chọn cổng state link khác cổng failover.");
  if (!controlIp) check("controlAddress", "Nhập IPv4/CIDR hợp lệ cho link failover. Với subnet lớn hơn /30, nhập thêm IP Standby cùng subnet.");
  if (!settings.shareState && !stateIp) check("stateAddress", "Nhập IPv4/CIDR hợp lệ cho state link. Với subnet lớn hơn /30, nhập thêm IP Standby cùng subnet.");
  if (controlIp && stateIp && stateIp.first <= controlIp.last && controlIp.first <= stateIp.last) {
    check("stateAddress", "Subnet của state link phải khác và không chồng lấn với subnet failover.");
  }
  return { ports, issues, controlIp, stateIp, links: !issues.length && control && state && controlIp ? { control, state, controlIp, stateIp } : undefined };
}

type Links = NonNullable<ReturnType<typeof asaHaLinkDesign>["links"]>;

function setup(side: (typeof sides)[number], links: Links, preparation: AsaHaPreparation | undefined, file: string, is1010: boolean): PreviewBlock {
  const { control, state, controlIp, stateIp } = links;
  const separate = state !== control;
  const physical = (port: string, lines: string[]) => [`interface ${port}`, ...lines.map((line) => " " + line), "exit"];
  const isolateSwitch = is1010 ? asa1010FactorySwitchPorts.flatMap((port) => physical(port,
    port === control || port === state ? ["shutdown", "no switchport"] : ["shutdown"])) : [];
  const dhcpCleanup = (preparation?.dhcpPorts ?? []).filter((port) => port === "Ethernet1/1" || (!is1010 && port === "Management1/1"))
    .flatMap((port) => physical(port, ["shutdown", "no ip address"]));
  const assign = (name: string, ip: NonNullable<Links["stateIp"]>) =>
    `failover interface ip ${name} ${ip.address} ${ip.mask} standby ${ip.standby}`;
  const role = unit[side];
  const steps = [
    { title: "Khai báo cổng và vai trò", detail: "Dùng console riêng trên thiết bị mới. Giữ cáp dữ liệu và quản trị rời. ASA xóa cấu hình trên cổng được chọn làm failover và các subinterface của cổng đó. Đối chiếu cổng trống và xử lý DHCP client trước khi bật failover.",
      cli: ["configure terminal", ...dhcpCleanup, ...isolateSwitch, `failover lan unit ${role}`,
        `failover lan interface FO_CONTROL ${control}`, assign("FO_CONTROL", controlIp),
        ...physical(control, ["no shutdown"]),
        `failover link ${separate ? "FO_STATE" : "FO_CONTROL"} ${state}`,
        ...(separate && stateIp ? [assign("FO_STATE", stateIp), ...physical(state, ["no shutdown"])] : []), ""].join("\n") },
  ];
  return { file, title: `ASA HA · Node ${side.toUpperCase()} · ${role === "primary" ? "Primary" : "Secondary"}`,
    detail: [
      ...(is1010 ? ["Firepower 1010 cần Security Plus trên cả hai node. Đối chiếu VLAN 1 mặc định qua show running-config interface. Khối này tắt Ethernet1/2–8 và chuyển cổng HA đã chọn sang routed. Giữ cáp rời khỏi cổng switch chưa chuyển routed."] : []),
      dhcpCleanup.length ? `Khối chuẩn bị bỏ DHCP client mặc định đã đọc từ console serial ${preparation?.serial}.` : "", enableFailover,
    ].filter(Boolean).join(" "),
    steps, cli: steps.map(({ cli }) => cli).join("") };
}

export function generateAsaHa(input: ProjectInput, settings: AsaHaInput, result: Generation): Generation {
  const { device, issues, previewBlocks, blocks, files } = result;
  if (!device || !supportsAsaHa(device)) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn Firepower 1010, 1120, 1140 hoặc 1150 chạy Cisco ASA 9.24(10)." });
    return result;
  }
  const is1010 = device.model === asa1010Model;
  const { links, issues: designIssues } = asaHaLinkDesign(settings, device);
  issues.push(...designIssues);
  const key = links ? asaHaObservationKey(device, links) : undefined;
  const a = settings.status?.a;
  const b = settings.status?.b;
  const prepA = settings.preparation?.a;
  const prepB = settings.preparation?.b;
  const formed = Boolean(a && b && key && a.targetKey === key && b.targetKey === key && a.unit === "primary" && b.unit === "secondary" &&
    a.serial !== b.serial && a.serial === b.mateSerial && b.serial === a.mateSerial && a.active !== b.active &&
    (!prepA || prepA.serial === a.serial) && (!prepB || prepB.serial === b.serial));
  const activeSide = formed ? a?.active ? "A" : "B" : undefined;
  const activeSerial = activeSide === "A" ? a?.serial : activeSide === "B" ? b?.serial : undefined;
  const duplicatePrepSerial = Boolean(prepA && prepB && prepA.targetKey === key && prepB.targetKey === key && prepA.serial === prepB.serial);
  const prepCurrent = Boolean(prepA && prepB && key && prepA.targetKey === key && prepB.targetKey === key && !duplicatePrepSerial &&
    !settings.prepRejected?.a && !settings.prepRejected?.b && !settings.joinedNodes?.a && !settings.joinedNodes?.b);
  const report = (field: string, message: string, pending: boolean = true) =>
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, pending: pending ? true : undefined });
  if (links && validHostname(input.device.hostname)) {
    if (!activeSide) {
      if (!settings.status?.a && !settings.status?.b) {
        if (duplicatePrepSerial) report("prep.b", "Hai kết quả chuẩn bị có cùng serial. Dùng console riêng của node B.", false);
        if (prepCurrent && settings.prepReviewed !== true) report("prepReviewed", `Xác nhận hai thiết bị mới, console và cáp${is1010 ? ", cùng Essentials và Security Plus trên cả hai node," : ""} trước khi tải hướng dẫn dựng cặp.`);
        for (const [index, side] of sides.entries()) {
          const prep = settings.preparation?.[side];
          const node = side.toUpperCase();
          if (settings.joinedNodes?.[side]) {
            report(`prep.${side}`, `Node ${node} đã tham gia HA. Đọc lại trạng thái cặp. Để dựng lại node, đối chiếu console khi thiết bị đã trở về standalone.`);
            continue;
          }
          if (settings.prepRejected?.[side]) {
            report(`prep.${side}`, `Console chuẩn bị của node ${node} chưa khớp. Đối chiếu rồi đọc lại để hiện CLI của node này.`, false);
            continue;
          }
          if (side === "b" && duplicatePrepSerial) continue;
          if (!prep || prep.targetKey !== key) report(`prep.${side}`, `Đọc console ASA node ${node} để đối chiếu cổng và DHCP client.`);
          const config = setup(side, links, prep?.targetKey === key ? prep : undefined, setupFiles[index], is1010);
          previewBlocks.push(config);
          if (prepCurrent && settings.prepReviewed && prep) files.push({
            name: config.file, detail: `Dùng console node ${side.toUpperCase()}, serial ${prep.serial}.`,
            text: [`# ${config.title}`, "", `Đối chiếu serial ${prep.serial} trên console. Giữ cáp dữ liệu rời và dừng khi có lỗi CLI.`, "",
              ...(is1010 ? ["Kiểm tra Essentials, Security Plus và trạng thái của Ethernet1/2–8. Giữ cáp rời khỏi cổng switch khi triển khai HA.", ""] : []),
              ...config.steps!.flatMap(({ title, detail, cli }) => [`## ${title}`, "", detail ?? "", "", "```text", cli.trimEnd(), "```", ""]),
              "## Bật failover sau khi đặt khóa", "", enableFailover, ""].join("\n"),
          });
        }
      }
      for (const side of sides) {
        if (settings.status?.[side]?.targetKey !== key) report(`status.${side}`, `Đọc trạng thái HA trên console riêng của node ${side.toUpperCase()}.`);
      }
      if (a?.targetKey === key && b?.targetKey === key) report("status.b", "Hai console chưa khớp cặp serial, vai trò Primary/Secondary hoặc Active/Standby Ready.", false);
    }
  }

  if (validHostname(input.device.hostname)) {
    const output = renderAsaPlatform(input, device, links && { ...links, linkSubnets: [links.controlIp, ...(links.stateIp ? [links.stateIp] : [])] });
    issues.push(...output.issues.filter(({ section }) => links || section === "baseline"));
    result.baselineItems = output.controls ?? [];
    const detail = activeSide ? `Nạp một lần qua node ${activeSide} (${activeSerial}) đang Active. Đối chiếu lại vai trò ngay trước khi nạp.`
      : "Nạp một lần qua ASA đang Active sau khi hai node đồng bộ.";
    const baseline = output.blocks.find(({ file }) => file === "01-baseline.cli");
    const baselineValid = !output.issues.some(({ section, severity }) => section === "baseline" && severity === "error");
    if (baseline && baselineValid) {
      const block: Block = { ...baseline, file: baselineFile, title: "ASA HA · Baseline dùng chung" };
      previewBlocks.push({ ...block, file: baselineFile, detail });
      if (activeSide) {
        blocks.push(block);
        files.push({ name: baselineFile, text: block.cli, detail });
      }
    }
    for (const block of links ? output.previewBlocks ?? [] : []) {
      const targetDetail = [detail, block.detail].filter(Boolean).join(" ");
      previewBlocks.push({ ...block, detail: targetDetail });
      if (activeSide && block.file === networkFile && output.blocks.some(({ file }) => file === networkFile)) {
        files.push({ name: networkFile, text: block.cli, detail: targetDetail });
        blocks.push({ ...block, file: networkFile });
      }
    }
  }
  files.unshift({ name: preflightFilename, text: [...new Set([...asaHaPreparationCommands, ...asaHaStatusCommandsForDevice(device), ...(is1010 ? ["show license all"] : [])])].join("\n") + "\n",
    detail: "Chạy từng nhóm chỉ đọc theo giai đoạn trên console riêng của từng node." });
  files.push({ name: "review-checklist.md", text: [
    "# Review Cisco ASA Active/Standby", "", `- Hai ${device.model} · ASA ${device.version} · routed, single context · ${input.device.hostname || "TBD"}.`,
    "", "## Đấu nối mục tiêu", "", "| Mã link | Node A (Primary) | Node B (Secondary) | Mạng |", "| --- | --- | --- | --- |",
    `| FO-01 | ${links?.control ?? "TBD"} | ${links?.control ?? "TBD"} | Failover, ${links ? `${settings.controlAddress} / ${links.controlIp.standby}` : "TBD"} |`,
    settings.shareState ? "| STATE-01 | Dùng chung FO-01 | Dùng chung FO-01 | Đồng bộ phiên |"
      : `| STATE-01 | ${links?.state ?? "TBD"} | ${links?.state ?? "TBD"} | Stateful, ${links?.stateIp ? `${settings.stateAddress} / ${links.stateIp.standby}` : "TBD"} |`,
    "", "## Triển khai và đối chiếu", "",
    "- [ ] Dùng đúng hai ASA mới cùng SKU, phiên bản và chế độ FIPS. Đăng ký license có hỗ trợ mã hóa AES trên cả hai. Chuẩn bị hai console và backup. Giữ cáp dữ liệu, bootstrap và quản trị rời.",
    ...(is1010 ? [
      "- [ ] Qua từng console, chạy show license all để đối chiếu Essentials và Security Plus. Kiểm tra quyền mã hóa cho IPsec dùng giữa hai node.",
      "- [ ] Khối dựng cặp tắt Ethernet1/2–8 và chuyển cổng HA sang routed. Sau khi ghép, đối chiếu show running-config interface trên cả hai node. Giữ các cổng còn ở switch mode tắt và rời cáp. Dùng switch ngoài cho chuyển mạch Layer 2.",
    ] : []),
    "- [ ] Đối chiếu từng đường HA trực tiếp. Dùng cùng khóa IPsec trên hai console. Kiểm tra các cổng HA độc lập, đúng media, subnet riêng và không có cấu hình phụ thuộc.",
    ...(settings.shareState ? ["- [ ] FO-01 mang cả heartbeat và đồng bộ phiên. Mất đường này làm mất cả hai chức năng."] : []),
    "- [ ] Xử lý các DHCP client trước khi bật HA. Khối chuẩn bị chỉ bỏ DHCP client mặc định đã đọc chính xác trên node tương ứng. Xác nhận còn console sau khi địa chỉ DHCP bị bỏ.",
    "- [ ] Chuẩn bị hai node, gắn đúng cáp theo bảng rồi bật failover trên node A trước node B. Đợi Active và Standby Ready. Kiểm tra IPsec bằng show vpn-sessiondb failover và đọc lại hai console.",
    activeSide ? `- [ ] Node ${activeSide} (${activeSerial}) đang Active theo kết quả đã đọc. Chạy lại show failover ngay trước khi nạp các tệp dùng chung.`
      : "- [ ] Đối chiếu hai serial, trạng thái failover/state link và đồng bộ trước khi tải cấu hình chung.",
    "- [ ] Kiểm tra chính sách firewall, NAT, tuyến, IP Active/Standby và đầu switch trước khi nối dữ liệu hoặc bật các cổng đã chuẩn bị. Đối chiếu riêng đường quản trị.",
    "- [ ] Sau khi đối chiếu thay đổi, lưu bằng write memory trên node đang Active theo quy trình triển khai.",
    "- [ ] Thử chuyển vai trò và đồng bộ phiên trong lab. Đối chiếu bảng MAC/ARP, đường quản trị, các luồng dữ liệu và cách khôi phục từ backup.",
    "", ...issues.map(({ message }) => `- ${message}`), "", `[Cisco · ASA Failover 9.24](${guide})`,
    ...(is1010 ? [`[Cisco · License Firepower 1010](${licenses1010})`] : []), "",
  ].join("\n") });
  return result;
}
