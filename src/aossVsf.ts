import type { AossVsfInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, ProjectInput } from "./model.ts";
import { aossVsfCheckCommands, aossVsfMadCommand } from "./aossVsfObservation.ts";
import { renderAossVsf } from "./platforms/aosswitch.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange } from "./validator.ts";

const guide = "https://arubanetworking.hpe.com/techdocs/AOS-S/16.11/MCG/WC/content/wc";
const tenGig = ["JL253A", "JL254A", "JL255A", "JL256A", "JL258A"];
const oneGig = ["JL261A", "JL262A"];

export const aossVsfSetupFiles = ["01-wc-vsf-member-1.cli", "02-wc-vsf-member-2.cli"] as const;
export const aossVsfMadFile = "03-wc-vsf-mad.cli";
const baselineFile = "04-wc-vsf-baseline.cli";
const networkFile = "05-wc-vsf-interfaces.cli";

export function aossVsfProfile(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "aruba" || device.os !== "AOS-Switch" || device.build !== "") return;
  const { model, version } = device;
  if (version !== "WC.16.11.0027" && !(version === "WC.16.11.0024" && ["JL253A", "JL254A"].includes(model))) return;
  const speed = tenGig.includes(model) ? "10G" : oneGig.includes(model) ? "1G" : undefined;
  if (!speed) return;
  const candidates = device.ports.filter(({ physical, role }) => physical && role === "Uplink").map(({ name }) => name);
  if (candidates.length < 2) return;
  return { candidates, speed, media: speed === "10G" ? "DAC SFP+ 10G J9281D hoặc J9283D" : "SFP SX 1G J4858D và cáp quang MMF" } as const;
}

export const aossVsfLinkFields = [["link11", "link12"], ["link21", "link22"]] as const;
const members = [1, 2] as const;

export function aossVsfLinkPorts(device: DeviceCatalogEntry, settings: AossVsfInput) {
  const ports = aossVsfProfile(device)?.candidates ?? [];
  return [
    [settings.link11 ?? ports.at(-2) ?? "", settings.link12 ?? ports.at(-1) ?? ""],
    [settings.link21 ?? ports.at(-2) ?? "", settings.link22 ?? ports.at(-1) ?? ""],
  ] as const;
}

export function aossVsfPriorities(settings: AossVsfInput) {
  return [settings.priority1 ?? "200", settings.priority2 ?? "150"] as const;
}

export function aossVsfNetworkDevice(device: DeviceCatalogEntry, settings: AossVsfInput): DeviceCatalogEntry {
  const links = aossVsfLinkPorts(device, settings);
  const mad = [settings.madPort1, settings.madPort2];
  return { ...device, ports: members.flatMap((member, index) => device.ports.map((port) => {
    const name = `${member}/${port.name}`;
    const isVsf = links[index].some((link) => link === port.name);
    const isMad = mad[index] === port.name;
    return { ...port, name, label: name, frontPanelNumber: undefined, verification: "Cổng logic member/port của cụm VSF",
      ...(isVsf || isMad ? { role: isVsf ? "VSF Link 1" : "VLAN MAD", physical: false, vlan: false, lacp: false } : {}) };
  })) };
}

function madDesign(device: DeviceCatalogEntry, settings: AossVsfInput) {
  if (!integerInRange(settings.madVlan, 2, 4094)) return;
  const ports = [settings.madPort1, settings.madPort2] as const;
  if (!ports.every((port) => device.ports.some(({ name, physical, role }) => physical && name === port && role === "Downlink"))) return;
  return { vlan: settings.madVlan, ports: [`1/${ports[0]}`, `2/${ports[1]}`] as const };
}

export function aossVsfReadbackTarget(device: DeviceCatalogEntry, settings: AossVsfInput) {
  const profile = aossVsfProfile(device);
  const links = aossVsfLinkPorts(device, settings);
  if (!profile || !integerInRange(settings.domainId, 1, 4294967295) ||
    !links.every(([a, b]) => a !== b && profile.candidates.includes(a) && profile.candidates.includes(b))) return;
  const { model, version } = device;
  return { model, version, domainId: settings.domainId, speed: profile.speed, links, mad: madDesign(device, settings) };
}

export function aossVsfObservationKey(device: DeviceCatalogEntry, settings: AossVsfInput) {
  return JSON.stringify([aossVsfReadbackTarget(device, settings), aossVsfPriorities(settings)]);
}

export function generateAossVsf(input: ProjectInput, settings: AossVsfInput, result: Generation): Generation {
  const { device, files, blocks, previewBlocks, issues } = result;
  const profile = aossVsfProfile(device);
  if (!device || !profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Chọn Aruba 2930F và firmware có tùy chọn VSF ở bước Thiết bị." });
    return result;
  }
  const report = (field: string, message: string, pending = false) =>
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error", message, ...(pending ? { pending: true } : {}) });
  const hostnameValid = !issues.some(({ section, severity }) => section === "device" && severity === "error");
  const links = aossVsfLinkPorts(device, settings);
  const priorities = aossVsfPriorities(settings);
  const target = aossVsfReadbackTarget(device, settings);
  const observed = settings.observation?.key === aossVsfObservationKey(device, settings) ? settings.observation : undefined;
  const output = renderAossVsf({ ...input, platform: { ...input.platform, vlans: settings.vlans, ports: settings.ports, lags: settings.lags } },
    aossVsfNetworkDevice(device, settings).ports, settings.madVlan);
  issues.push(...output.issues.filter(({ section }) => section !== "device"));
  result.switching = output.switching;
  if (!integerInRange(settings.domainId, 1, 4294967295)) report("domainId", "Nhập VSF Domain ID từ 1 đến 4294967295.");
  for (const [index, [a, b]] of links.entries()) {
    if (!profile.candidates.includes(a)) report(aossVsfLinkFields[index][0], "Chọn cổng uplink trong danh mục SKU.");
    if (!profile.candidates.includes(b) || a === b) report(aossVsfLinkFields[index][1], "Chọn cổng uplink khác cổng thứ nhất trên member này.");
  }
  for (const [index, priority] of priorities.entries()) {
    if (!integerInRange(priority, 1, 255)) report(`priority${index + 1}`, "Nhập priority từ 1 đến 255.");
  }
  const setupValid = hostnameValid && target && priorities.every((priority) => integerInRange(priority, 1, 255));
  const mad = madDesign(device, settings);
  if (!integerInRange(settings.madVlan, 2, 4094)) report("madVlan", "Nhập VLAN khác VLAN 1 để dành riêng cho MAD.");
  for (const [index, port] of [settings.madPort1, settings.madPort2].entries()) {
    if (!device.ports.some(({ name, physical, role }) => physical && name === port && role === "Downlink"))
      report(`madPort${index + 1}`, "Chọn một cổng RJ45 riêng để nối tới switch trung gian MAD.");
  }
  const madClash = Boolean(mad && settings.vlans.split(/\r?\n/).some((row) => row.trim().split(/\s+/, 1)[0] === mad.vlan));
  if (setupValid && !observed && settings.prepReviewed !== true)
    report("prepReviewed", "Đối chiếu hai switch xuất xưởng và các cổng VSF trước khi tải CLI từng member.", true);
  if (setupValid && !observed) report("observation", "Đọc trạng thái Chain và cả hai cáp VSF sau khi ghép cặp.", true);
  if (setupValid && observed && mad && !observed.madUp)
    report("observation", "Đọc lại cả nhóm lệnh sau khi hai cổng MAD báo Up và kết nối Full.", true);
  if (observed?.madUp && settings.reviewed !== true)
    report("reviewed", "Đối chiếu cổng, vai trò và cáp MAD trước khi tải cấu hình chung.", true);

  function add(name: NonNullable<Block["file"]>, title: string, cli: string, detail: string, ready: boolean) {
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      files.push({ name, text: cli, detail });
      blocks.push({ file: name, title, cli });
    }
  }
  if (setupValid && !observed) {
    for (const [index, member] of members.entries()) {
      add(aossVsfSetupFiles[index], `2930F VSF · Chuẩn bị member ${member}`, [
        "configure terminal",
        `vsf member ${member} priority ${priorities[index]}`,
        `vsf member ${member} link 1 ${links[index].join(",")}`,
        `vsf enable domain ${settings.domainId}`, "",
      ].join("\n"), `Dùng console riêng của member ${member} khi cáp VSF, MAD và dữ liệu còn rời. Lệnh cuối yêu cầu xác nhận lưu và khởi động lại.`,
      settings.prepReviewed === true);
    }
  }
  if (setupValid && mad && !madClash && !observed?.madConfigured) {
    add(aossVsfMadFile, "2930F VSF · VLAN MAD", [
      "configure terminal", `vlan ${mad.vlan}`, " name \"VSF_MAD\"", ` untagged ${mad.ports.join(",")}`, " exit",
      `vsf vlan-mad ${mad.vlan}`, "end", "",
    ].join("\n"), "Dùng một lần qua Commander sau khi xác minh hai cáp VSF. Nối hai cổng MAD vào cùng VLAN Layer 2 trên switch trung gian riêng.",
    Boolean(observed));
  }

  const ready = Boolean(setupValid && mad && observed?.madUp && settings.reviewed);
  if (hostnameValid) for (const block of output.blocks) {
    if (block.file && (!setupValid || !mad || madClash)) continue;
    const name = block.file ? networkFile : baselineFile;
    add(name, `2930F VSF · ${block.file ? "VLAN, cổng và LACP" : "Baseline quản trị"}`, block.cli,
      `Nạp một lần trên Commander${observed ? ` member ${observed.commander}` : " của cụm"} sau khi đối chiếu trạng thái VSF và VLAN MAD.`, ready);
  }
  result.baselineItems = output.controls?.map((item) => item.status === "emit" && !ready ? { ...item, status: "missing" } : item) ?? [];
  files.unshift({ name: preflightFilename, text: [...new Set([...output.preflight, ...aossVsfCheckCommands, aossVsfMadCommand])].join("\n") + "\n" });
  files.push({ name: "review-checklist.md", text: [
    "# Review Aruba 2930F VSF", "",
    `Hai ${device.model} cùng ${device.version}. Hostname cụm ${input.device.hostname || "TBD"}.`,
    "", "## Đấu nối dự kiến", "",
    "| Mã đường | Member 1 | Member 2 | Kết nối |", "| --- | --- | --- | --- |",
    ...members.map((cable, index) => `| VSF-${cable} | ${links[0][index] || "TBD"} | ${links[1][index] || "TBD"} | Cả hai cáp cùng VSF Link 1 · ${profile.media} |`),
    `| MAD | ${mad?.ports[0] ?? "TBD"} | ${mad?.ports[1] ?? "TBD"} | Qua switch trung gian riêng · VLAN ${mad?.vlan ?? "TBD"} |`, "",
    "## Thứ tự triển khai", "",
    "- [ ] Đối chiếu hai switch xuất xưởng cùng SKU và firmware, giữ cáp mạng rời, có console riêng và sao lưu. Kiểm tra switch chưa được Aruba Central provision.",
    "- [ ] Dùng đúng tệp từng member. Gán cổng VSF xóa cấu hình cũ trên cổng. Xác nhận dòng enable trên console sau khi đối chiếu, vì thao tác lưu cấu hình, tắt REST và khởi động lại.",
    "- [ ] Sau khi bật VSF trên cả hai, nối hai cáp VSF theo bảng. Giữ cáp data và MAD rời. Kiểm tra Chain Active, đúng domain, phiên bản, hai member và cả hai cáp của Link 1.",
    "- [ ] Trên Commander đã xác minh, đối chiếu VLAN MAD được cấp riêng và hai cổng chưa dùng cho LACP, trunk hoặc dịch vụ khác. Nạp tệp VLAN MAD. Đấu hai cổng access vào cùng VLAN trên switch trung gian ngoài cụm, cách ly khỏi mạng data và quản trị. Kiểm tra VLAN MAD Connectivity Status Full và cả hai port Up.",
    "- [ ] Đọc lại trạng thái qua cùng console để tải baseline và cấu hình mạng chung. Đối chiếu hostname, model, vai trò, VLAN, cổng và LACP trước khi nối các cáp dữ liệu.",
    "- [ ] Trong lab, thử mất từng cáp VSF và thử MAD theo quy trình. Lưu cấu hình theo quy trình sau khi xác nhận quản trị và luồng dữ liệu.",
    "", ...output.checks.map((check) => `- [ ] ${check}`),
    ...(issues.length ? ["", "## Mục cần kiểm tra", "", ...issues.map(({ message }) => `- ${message}`)] : []),
    "", "## Tài liệu Aruba", "",
    `- [Cấu hình VSF với hai cổng vật lý trong một link](${guide}/man-cnf-swi-wit-mul-por.htm)`,
    `- [VLAN MAD](${guide}/use-cas-1-mul-act-det.htm)`,
    `- [Lệnh chi tiết VSF](${guide}/sho-vsf-det.htm)`,
    ...(profile.speed === "10G"
      ? ["- [DAC SFP+ hỗ trợ theo SKU](https://arubanetworking.hpe.com/techdocs/Switches/xcvrs/xcvr_guide/Content/GUID-DDC75F60-4DFE-45DA-9C9A-ACBCFF075F88.html)"]
      : ["- [Optic SFP 1G hỗ trợ theo SKU](https://arubanetworking.hpe.com/techdocs/Switches/xcvrs/xcvr_guide/Content/GUID-58051440-1C05-4453-8D08-E9C0F3AEAB79.html)"]),
    ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
