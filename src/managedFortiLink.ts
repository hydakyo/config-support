import { directFortiLinkHardware, managedFortiSwitchOptions, type DeploymentOutput, type ManagedFortiLinkInput } from "./deployment.ts";
import type { DeviceCatalogEntry, Issue, PreviewBlock } from "./model.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";
import { integerInRange, validHostname } from "./validator.ts";

const docs = {
  compatibility: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/d756e8a9-6d2d-11e9-81a4-00505692583a/FortiLinkCompatibility.pdf",
  topology: "https://docs.fortinet.com/document/fortiswitch/7.6.6/fortilink-guide/801203/single-fortigate-managing-a-single-fortiswitch-unit",
  setup: "https://docs.fortinet.com/document/fortiswitch/7.6.6/fortilink-guide/173260/configuring-fortilink",
  reservedVlans: "https://community.fortinet.com/fortigate-3/technical-tip-special-reserved-vlan-ids-on-the-fortigate-142743",
  vlans: "https://docs.fortinet.com/document/fortiswitch/7.6.6/fortilink-guide/546342/configuring-vlans",
  ports: "https://docs.fortinet.com/document/fortigate/7.6.6/cli-reference/308952696/config-switch-controller-managed-switch",
  aggregation: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortilink-guide/801170/adding-802-3ad-link-aggregation-groups-trunks",
  diagnostics: "https://docs.fortinet.com/document/fortigate/7.6.6/cli-reference/324047635/execute-switch-controller",
  snooping: "https://community.fortinet.com/fortiswitch-36/fortiswitch-1xx-series-igmp-snooping-limit-reduced-in-fortiswitchos-7-6-6-231258",
};

const controllerFile = "02-fortilink-controller.cli";
const vlanFile = "03-fortilink-vlans-ports.cli";
const vlanNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}(?![\s\S])/;
const switchIdPattern = /^[A-Z0-9]{16}(?![\s\S])/;
const reservedVlanNames = ["default", "_default", "quarantine", "rspan", "voice", "video", "onboarding", "nac_segment"];

export function fortilinkSwitchPorts(device: DeviceCatalogEntry, medium: "optical" | "copper" = "optical") {
  const ports = device.ports.filter(({ physical, cliNameVerified, media }) =>
    physical && cliNameVerified !== false && media.endsWith(medium === "copper" ? "RJ45" : "SFP+"));
  return medium === "copper" ? ports.reverse() : ports;
}

export function validFortiLinkQuarantine(name: string, device: DeviceCatalogEntry, vlans: ReadonlyMap<string, string>) {
  const key = name.toLowerCase();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}(?![\s\S])/.test(name) &&
    !["fortilink", "_default", "default", "rspan", "voice", "video", "onboarding", "nac_segment"].includes(key) &&
    !device.ports.some(({ name }) => name.toLowerCase() === key) &&
    ![...vlans.values()].some((name) => name.toLowerCase() === key);
}

type NetworkReport = (field: "vlans" | "ports", message: string, line: number) => void;

function* rows(text: string, field: "vlans" | "ports", report: NetworkReport) {
  for (const [index, row] of text.split(/\r?\n/).entries()) {
    const line = index + 1;
    if (/[^\x09\x20-\x7e]/.test(row)) {
      report(field, "Chỉ dùng ký tự ASCII và xuống dòng giữa các mục.", line);
      continue;
    }
    if (row.trim()) yield { line, fields: row.split(",").map((part) => part.trim()) };
  }
}

export function readFortiLinkVlans(text: string, device: DeviceCatalogEntry, switches: readonly DeviceCatalogEntry[], report: NetworkReport) {
  const reserved = new Set([...device.reservedNames, ...device.ports.map(({ name }) => name),
    ...switches.flatMap(({ reservedNames }) => reservedNames), ...reservedVlanNames].map((name) => name.toLowerCase()));
  const vlans = new Map<string, string>();
  const names = new Set<string>();
  for (const { line, fields } of rows(text, "vlans", report)) {
    const [id, name = ""] = fields;
    const key = name.toLowerCase();
    // The default FortiLink setup reserves VLAN 1, 4088–4093 and management VLAN 4094.
    if (fields.length !== 2 || !integerInRange(id, 2, 4087) || !vlanNamePattern.test(name)) {
      report("vlans", "Nhập ID VLAN từ 2 đến 4087 và tên interface ASCII dài 1–15 ký tự.", line);
    } else if (reserved.has(key) || vlans.has(id) || names.has(key)) {
      report("vlans", "ID hoặc tên VLAN bị trùng, hoặc tên thuộc cấu hình hệ thống.", line);
    } else {
      vlans.set(id, name);
      names.add(key);
    }
  }
  return vlans;
}

interface PortVlans {
  port: string;
  native: string;
  tagged: string[];
  lag?: { members: string[]; mode: "active" | "passive"; mclag: boolean; media: string; line: number };
}

export function fortiLinkUsedPorts(assignments: readonly PortVlans[]) {
  return new Set(assignments.flatMap(({ port, lag }) => lag?.members ?? [port]));
}

export const fortiLinkLagMaxMembers = 8;
export const fortiLinkLagReview = "Đối chiếu tên LACP/MCLAG còn trống, dung lượng trunk, cổng member chưa thuộc trunk khác và tốc độ hai đầu. Giữ cáp đối tác rời tới khi các nhóm đã đồng bộ. Sau khi nối, đọc trunk status để kiểm tra các member chuyển tiếp.";

export function fortiLinkDataLagChecks(assignments: readonly { switchId?: string; ports: readonly PortVlans[] }[]) {
  return assignments.flatMap(({ switchId, ports }) => {
    const groups = ports.filter(({ lag }) => lag);
    if (!switchId || !groups.length) return [];
    return [`diagnose switch-controller switch-info trunk config ${switchId}`,
      ...groups.map(({ port }) => `diagnose switch-controller switch-info trunk status ${switchId} ${port}`)];
  });
}

export function readFortiLinkPorts(text: string, fortiSwitch: DeviceCatalogEntry,
  reserved: readonly { port: string; purpose: string }[], vlans: ReadonlyMap<string, string>, report: NetworkReport, allowMclag = false) {
  const ports = portNameMap(fortiSwitch.ports);
  const lagPorts = new Map(fortiSwitch.ports.filter(({ lacp }) => lacp).map(({ name, media }) => [name, media]));
  const groups = new Set<string>();
  const names = new Set([...fortiSwitch.reservedNames, ...fortiSwitch.ports.map(({ name }) => name),
    ...reservedVlanNames, "fortilink"].map((name) => name.toLowerCase()));
  const hardwareGroups = /^FS-108F(?:-|$)/.test(fortiSwitch.model) ? 8 : /^FS-1/.test(fortiSwitch.model) ? 16 : lagPorts.size;
  const groupLimit = hardwareGroups - (reserved.length > 1 ? 2 : 1);
  const assigned = new Set<string>();
  const assignments: PortVlans[] = [];
  for (const { line, fields: input } of rows(text, "ports", report)) {
    const kind = input[0];
    const mclag = kind === "mclag";
    const group = kind === "lacp" || mclag ? input[1] ?? "" : undefined;
    const lacpMode = group !== undefined ? input[2] : undefined;
    const fields = group !== undefined ? input.slice(3) : input;
    const [selection = "", mode, allowed = "", native = ""] = fields;
    if (mclag && !allowMclag) {
      report("ports", "Nhóm chạy qua hai switch cần kiểu triển khai FortiLink MCLAG.", line);
      continue;
    }
    const listed = allowed.split("+").map((id) => id.trim());
    const access = mode === "access" && fields.length === 3 && listed.length === 1;
    const trunk = mode === "trunk" && fields.length === 4 && listed.length > 1 && listed.includes(native);
    if (!(access || trunk) || !listed.every((id) => vlans.has(id)) || new Set(listed).size !== listed.length) {
      report("ports", "Access dùng một VLAN. Trunk cần danh sách VLAN khác nhau gồm native VLAN và ít nhất một VLAN tagged. Khai báo các VLAN trước.", line);
      continue;
    }
    const selected = resolvePortSelection(selection, ports, fortiSwitch.os);
    if (typeof selected === "string") {
      report("ports", selected, line);
      continue;
    }
    const link = reserved.find(({ port }) => selected.names.includes(port));
    if (link) {
      report("ports", `Bỏ ${link.port} khỏi dải ${group === undefined ? "access/trunk" : "LACP"}. Cổng này dành cho ${link.purpose}.`, line);
      continue;
    }
    const duplicate = selected.names.find((port) => assigned.has(port));
    if (duplicate) {
      report("ports", `Cổng ${duplicate} đã được gán ở dòng khác.`, line);
      continue;
    }
    const nativeId = access ? listed[0] : native;
    const tagged = listed.filter((id) => id !== nativeId).sort((a, b) => Number(a) - Number(b)).map((id) => vlans.get(id)!);
    if (group !== undefined) {
      const key = group.toLowerCase();
      const min = mclag ? 1 : 2;
      const media = lagPorts.get(selected.names[0]);
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(group) || names.has(key) || groups.has(key)) {
        report("ports", "Dùng tên nhóm LACP riêng từ 1–15 ký tự, bắt đầu bằng chữ, gồm chữ, số, gạch ngang hoặc gạch dưới.", line);
        continue;
      }
      if (groups.size >= groupLimit) {
        report("ports", `Thiết kế cho tối đa ${groupLimit} nhóm dữ liệu sau khi dành chỗ cho trunk FortiLink và liên kết giữa switch khi có.`, line);
        continue;
      }
      if ((lacpMode !== "active" && lacpMode !== "passive") || selected.names.length < min || selected.names.length > fortiLinkLagMaxMembers ||
        !media || selected.names.some((name) => lagPorts.get(name) !== media)) {
        report("ports", `Chọn Active/Passive và ${min}–${fortiLinkLagMaxMembers} cổng hỗ trợ LACP cùng loại trên ${mclag ? "mỗi peer" : "switch"}.`, line);
        continue;
      }
      groups.add(key);
      selected.names.forEach((port) => assigned.add(port));
      assignments.push({ port: group, native: vlans.get(nativeId)!, tagged,
        lag: { members: selected.names, mode: lacpMode, mclag, media, line } });
      continue;
    }
    for (const port of selected.names) {
      assigned.add(port);
      assignments.push({ port, native: vlans.get(nativeId)!, tagged });
    }
  }
  return assignments;
}

export function planDirectFortiLinkNetwork(settings: ManagedFortiLinkInput, device: DeviceCatalogEntry, fortiSwitch?: DeviceCatalogEntry) {
  const issues: Issue[] = [];
  const report: NetworkReport = (field, message, line) => {
    issues.push({ path: `deployment.${field}`, severity: "error", section: "interfaces", message: `Dòng ${line}: ${message}`, line });
  };
  const vlans = readFortiLinkVlans(settings.vlans, device, fortiSwitch ? [fortiSwitch] : [], report);
  const ports = fortiSwitch && settings.switchPort
    ? readFortiLinkPorts(settings.ports, fortiSwitch, [{ port: settings.switchPort, purpose: "FortiLink" }], vlans, report) : [];
  return { issues, vlans, ports };
}

export function renderFortiLinkVlans(vlans: ReadonlyMap<string, string>,
  assignments: readonly { switchId: string; ports: PortVlans[] }[], quarantineVlan = ""): string {
  const lines = ["config system interface", ...Array.from(vlans, ([id, name]) => [
    `    edit "${name}"`, '        set vdom "root"', "        set type vlan",
    '        set interface "fortilink"', `        set vlanid ${id}`, "    next",
  ]).flat(), "end", ""];
  const portBlocks = assignments.filter(({ ports }) => ports.length).flatMap(({ switchId, ports }) => [
    `    edit "${switchId}"`, "        config ports",
    ...ports.flatMap(({ port, native, tagged, lag }) => {
      const allowed = quarantineVlan ? [...tagged, quarantineVlan] : tagged;
      return [
        `            edit "${port}"`,
        ...(lag ? ["                set type trunk", `                set mode lacp-${lag.mode}`,
          `                set members ${lag.members.map((name) => `"${name}"`).join(" ")}`,
          "                set member-withdrawal-behavior block", "                set stp-state enabled", "                set edge-port disabled",
          ...(lag.mclag ? ["                set mclag enable"] : [])] : []),
        `                set vlan "${native}"`,
        `                set discard-mode ${tagged.length ? "none" : "all-tagged"}`,
        "                set allowed-vlans-all disable",
        quarantineVlan ? `                set untagged-vlans "${quarantineVlan}"` : "                unset untagged-vlans",
        allowed.length ? `                set allowed-vlans ${allowed.map((name) => `"${name}"`).join(" ")}`
          : "                unset allowed-vlans",
        "            next",
      ];
    }),
    "        end", "    next",
  ]);
  if (portBlocks.length) lines.push("config switch-controller managed-switch", ...portBlocks, "end", "");
  return lines.join("\n");
}

export function previewFortiLinkVlans(file: string, title: string, vlans: ReadonlyMap<string, string>,
  assignments: readonly { switchId?: string; ports: PortVlans[] }[], quarantineVlan: string): PreviewBlock {
  const serialsReady = assignments.every(({ switchId }) => switchId);
  const known = assignments.flatMap(({ switchId, ports }) => switchId
    ? [{ switchId, ports: serialsReady ? ports : ports.filter(({ lag }) => !lag?.mclag) }] : []);
  return { file, title, cli: renderFortiLinkVlans(vlans, known, quarantineVlan),
    detail: assignments.some(({ switchId, ports }) => !switchId && ports.length)
      ? "Nhập serial của switch để xem phần gán cổng tương ứng."
      : "Đối chiếu FortiLink, serial và trạng thái switch trước khi xuất." };
}

export function renderManagedFortiLink(settings: ManagedFortiLinkInput, device: DeviceCatalogEntry, hostname: string): DeploymentOutput {
  const previewBlocks: PreviewBlock[] = [];
  const result: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [], previewBlocks };
  function report(field: keyof ManagedFortiLinkInput, message: string, pending = false) {
    result.issues.push({ path: `deployment.${field}`, severity: "error", section: "interfaces", message, ...(pending ? { pending: true } : {}) });
  }

  const candidates = managedFortiSwitchOptions(device);
  const hardware = directFortiLinkHardware(device);
  if (!hardware || !candidates.length) {
    report("kind", "Chọn model, revision và build có profile FortiLink một switch.");
    return result;
  }
  const fortiSwitch = candidates.find(({ model, version, build }) =>
    model === settings.switchModel && version === settings.switchVersion && build === settings.switchBuild);
  if (!fortiSwitch) report("switchModel", "Chọn đúng model, firmware và build FortiSwitch có trong danh mục FortiLink.");
  const controllerPort = device.ports.find(({ name, physical, cliNameVerified }) =>
    physical && cliNameVerified !== false && name === settings.fortigatePort && hardware.fortiLink.some((member) => member === name));
  if (!controllerPort) report("fortigatePort", "Chọn cổng FortiGate trong danh mục member FortiLink của model này.");
  const switchPort = fortiSwitch && fortilinkSwitchPorts(fortiSwitch, hardware.fortiLinkMedium).find(({ name }) => name === settings.switchPort);
  const strict = device.version === "7.6.8";
  const media = hardware.fortiLinkMedium === "copper" ? "RJ45 1 GbE" : strict ? "SFP+ 10 GbE" : "SFP/SFP+ 1 hoặc 10 GbE";
  if (fortiSwitch && !switchPort) report("switchPort", `Chọn cổng ${media} trên FortiSwitch đã đối chiếu auto-discovery.`);
  const hostnameReady = validHostname(hostname);
  const topologyReady = hostnameReady && result.issues.length === 0;
  result.designReady = topologyReady;
  const aggregate = settings.aggregate?.port === settings.fortigatePort ? settings.aggregate : undefined;
  const proof = settings.observation;
  const online = strict ? Boolean(aggregate?.directApplied && proof?.switchId === settings.switchId &&
    proof?.switchBuild === settings.switchBuild && proof?.switchVersion === settings.switchVersion) : settings.switchReviewed === true;
  if (strict && topologyReady && !aggregate) {
    report("aggregate", "Đọc aggregate fortilink có sẵn để đối chiếu member và IP quản lý.", !settings.aggregate);
  } else if (!online && settings.linkReviewed !== true && !result.issues.length) {
    report("linkReviewed", "Xác nhận đúng thiết bị, FortiLink hiện có và cáp nối trực tiếp trước khi xuất tệp controller.", true);
  }
  result.ready = topologyReady && !online && settings.linkReviewed === true && (!strict || Boolean(aggregate));

  const networkRequested = Boolean(settings.vlans.trim() || settings.ports.trim());
  const switchId = switchIdPattern.test(settings.switchId) ? settings.switchId : undefined;
  if ((settings.switchId !== "" || online) && !switchId) {
    report("switchId", "Nhập Switch ID khớp serial của FortiSwitch, gồm 16 ký tự là chữ in hoa hoặc chữ số.");
  }
  const plan = planDirectFortiLinkNetwork(settings, device, switchPort ? fortiSwitch : undefined);
  result.issues.push(...plan.issues);
  const { vlans, ports } = plan;
  const quarantine = settings.quarantineVlan ?? (strict ? "quarantine" : "");
  const validQuarantine = !(ports.length && quarantine) || validFortiLinkQuarantine(quarantine, device, vlans);
  if (!validQuarantine) {
    report("quarantineVlan", "Dùng tên interface quarantine đang có, khác tên hệ thống, cổng và VLAN mới.");
  }
  if (networkRequested && !online) {
    report(strict ? "observation" : "switchReviewed", strict ? "Đọc bảng kết nối của switch sau authorize và đọc lại aggregate đã tắt Split."
      : "Xác nhận FortiGate hiển thị đúng switch đã authorize và online, rồi đối chiếu VLAN và từng cổng trước khi xuất.", !strict || !proof);
  } else if (networkRequested && settings.switchReviewed !== true) {
    report("switchReviewed", "Đối chiếu VLAN và từng cổng trước khi xuất.", true);
  }
  const target = hostnameReady ? `FortiGate ${hostname}` : device.product;
  const preflight = [
    "get system status", "get system ha status", "show full-configuration system interface fortilink",
    "show system dhcp server", "show system ntp", "show switch-controller managed-switch",
    ...(strict ? ["execute switch-controller get-conn-status"] : switchId ? [`execute switch-controller get-conn-status ${switchId}`] : []),
    "execute switch-controller get-physical-conn standard fortilink", "execute switch-controller get-sync-status all",
    "show switch-controller initial-config template",
    ...(networkRequested ? ["show system interface", "print tablesize"] : []),
    ...fortiLinkDataLagChecks([{ switchId, ports }]),
  ];
  result.files.push({ name: "00-preflight-readonly.txt", text: preflight.join("\n") + "\n",
    detail: `Lệnh chỉ đọc chạy qua console ${target} để đối chiếu FortiLink và switch được phát hiện.` });

  const controllerCli = [
    "config system global", "    set switch-controller enable", "end", "",
    "config system interface", '    edit "fortilink"', "        set auto-auth-extension-device disable",
    "        set fortilink-split-interface disable", "    next", "end", "",
  ].join("\n");
  const controllerTitle = "FortiGate · Chuẩn bị controller FortiLink";
  const networkTitle = "FortiGate · VLAN và cổng của FortiSwitch được quản lý";
  if (topologyReady && !online) {
    previewBlocks.push({ file: controllerFile, title: controllerTitle, cli: controllerCli,
      detail: `Nạp trên ${target} sau khi đối chiếu aggregate fortilink và kết nối theo thiết kế.` });
  }
  if (topologyReady && vlans.size && (!settings.switchId || switchId) && !plan.issues.length && validQuarantine) {
    previewBlocks.push(previewFortiLinkVlans(vlanFile, networkTitle, vlans, [{ switchId, ports }], quarantine));
  }
  if (result.ready) {
    result.files.push({ name: controllerFile, text: controllerCli, detail: `Nạp trên ${target} khi FortiSwitch còn ngắt cáp. Sau đó đấu FortiLink và authorize thủ công.` });
    result.blocks.push({ title: controllerTitle, cli: controllerCli });
  }
  if (topologyReady && online && settings.switchReviewed === true && !result.issues.length && vlans.size && switchId) {
    const cli = renderFortiLinkVlans(vlans, [{ switchId, ports }], quarantine);
    result.files.push({ name: vlanFile, text: cli, detail: `Nạp trên ${target} sau khi ${switchId} online qua đúng FortiLink.` });
    result.blocks.push({ title: networkTitle, cli });
  }
  result.files.push({ name: "review-checklist.md", detail: "Sơ đồ cáp, thứ tự nạp, bước authorize và cách kiểm tra.",
    text: [
      "# Checklist FortiLink · Một FortiGate quản lý một FortiSwitch", "",
      `- FortiGate đích **${target}** · ${device.model} · FortiOS ${device.version} build ${device.build}.`,
      fortiSwitch ? `- FortiSwitch đích **${fortiSwitch.model}** · FortiSwitchOS ${fortiSwitch.version} build ${fortiSwitch.build}.`
        : "- Chọn đúng model, firmware và build của FortiSwitch để xác định thiết bị đích.",
      ...(switchId ? [`- Switch ID thiết kế **${switchId}**. Đối chiếu lại serial và bản ghi managed trước khi nạp cấu hình cổng.`] : []),
      "- Kết nối Layer 2 trực tiếp trong VDOM root trên thiết bị mới. FortiGate, FortiSwitch và đường FortiLink đều là điểm lỗi đơn.", "",
      "## Bảng đấu cáp", "",
      "| Đường nối | Cổng FortiGate | Cổng FortiSwitch | Media |", "|---|---|---|---|",
      `| FortiLink trực tiếp | ${controllerPort?.name ?? "Chờ chọn"} | ${switchPort?.name ?? "Chờ chọn"} | ${media} |`, "",
      ...(!online ? [
        "## Chuẩn bị khi lắp mới", "",
        "- [ ] Kiểm tra model, build và trạng thái standalone của FortiGate. Chuẩn bị console, sao lưu cả hai thiết bị và để cáp FortiLink cùng các cáp dữ liệu rời.",
        "- [ ] Trên FortiGate, dùng `00-preflight-readonly.txt` để xác nhận `fortilink` đã tồn tại ở dạng aggregate trong root, được bật FortiLink và có đúng member dự kiến. FortiLink này chưa quản lý switch khác. Chỉ nối một cáp theo bảng.",
        "- [ ] Kiểm tra DHCP của FortiLink cấp được IP quản lý cho switch, địa chỉ không chồng lấn, LLDP và NTP sẵn sàng. Giữ cấu hình FortiLink hiện có về IP, DHCP, NTP và danh sách member.",
        ...(strict ? ["- [ ] Bật Switch Controller tại **System → Feature Visibility** nếu menu chưa hiện. Tạo hoặc chỉnh aggregate trong **WiFi & Switch Controller → FortiLink Interface**. Đọc aggregate trước khi tải tệp controller. Sau khi nạp, đọc lại để xác nhận Split và auto-authorize đã tắt."] : []),
        ...("uplinkCheck" in hardware && hardware.uplinkCheck ? [`- [ ] ${hardware.uplinkCheck}`] : []),
        "- [ ] Trên console FortiSwitch, chạy `get system status` để lấy model, build và serial. Kiểm tra `show switch interface` để xác nhận auto-discovery trên cổng đã chọn. Đối chiếu media, tốc độ và loại transceiver hai đầu.",
        "- [ ] Nạp baseline quản trị được xuất trong gói trên FortiGate nếu áp dụng. Sau đó nạp `02-fortilink-controller.cli` cũng trên FortiGate. Kiểm tra switch controller được bật, auto-authorize và split interface đã tắt.",
        "- [ ] Nối FortiLink. Trên **WiFi & Switch Controller → Managed FortiSwitches**, đối chiếu serial của switch vừa được phát hiện với nhãn thiết bị và `get system status`. Authorize đúng switch. Switch có thể khởi động lại trong quá trình này.", "",
      ] : []),
      "## Sau khi authorize", "",
      "- [ ] Dùng console FortiGate và lưu bản sao cấu hình trước khi gán VLAN hoặc đổi cấu hình cổng.",
      strict ? "- [ ] Dán bảng đầy đủ từ `execute switch-controller get-conn-status`, cùng hostname với lần đọc aggregate mới nhất. Giữ các member FortiLink ngoài sơ đồ rời."
        : switchId ? `- [ ] Xác nhận **online** qua đúng FortiLink bằng \`execute switch-controller get-conn-status ${switchId}\`.`
        : "- [ ] Xác nhận switch **online** qua đúng FortiLink tại **WiFi & Switch Controller → Managed FortiSwitches**.",
      "- [ ] Xác nhận đây là switch duy nhất do FortiLink này quản lý. Kiểm tra bản ghi `edit` hiện có trong `show switch-controller managed-switch` khớp chính xác Switch ID và serial.",
      "- [ ] Kiểm tra model và serial bằng `get system status` trên FortiSwitch. Từ FortiGate đối chiếu cổng FortiLink thực tế bằng `execute switch-controller get-physical-conn standard fortilink`. Nếu khác sơ đồ, sửa cổng trong wizard và đọc lại trạng thái trước khi xuất.",
      "- [ ] Đối chiếu tên/ID VLAN và trạng thái static của từng cổng. Kiểm tra các cổng khác đang dùng Allowed VLANs = ALL và policy động, vì VLAN mới có thể được phép trên các cổng đó. Đối chiếu cả uplink đang rút cáp để tránh thay đổi NAC, voice, auto-ISL, trunk quản trị hoặc cổng thuộc LAG.",
      ...(ports.some(({ lag }) => lag) ? [`- [ ] ${fortiLinkLagReview} [Fortinet · LACP](${docs.aggregation})`] : []),
      ...(strict && ports.length ? [quarantine
        ? `- [ ] Đối chiếu interface quarantine \`${quarantine}\` trước khi nạp. Tệp giữ interface này trên các cổng được gán.`
        : "- [ ] Kiểm tra các cổng được gán không dùng quarantine-by-VLAN trước khi để trống trường VLAN quarantine."] : []),
      "- [ ] Khi có `03-fortilink-vlans-ports.cli`, nạp từng khối trên FortiGate. Kiểm tra VLAN tạo thành công trước khối gán cổng. Dừng nếu báo lỗi hoặc CLI báo tạo bản ghi switch mới.",
      "- [ ] Kiểm tra cấu hình đồng bộ trên FortiSwitch. Thử cổng access nhận frame untagged và loại frame tagged. Đối chiếu native VLAN, danh sách VLAN tagged và STP ở hai đầu trunk trước khi thử lưu lượng L2 trên từng VLAN. Thiết kế gateway, dịch vụ IP và policy cần được xử lý riêng.",
      `- [ ] Nếu đồng bộ VLAN thất bại và báo lỗi IGMP snooping, dùng \`execute switch-controller get-sync-status all\` và kiểm tra giới hạn 5 VLAN bật IGMP snooping của dòng 1xx ở build này. [Hướng dẫn Fortinet](${docs.snooping})`,
      "- [ ] Nếu lỗi, giữ console, cô lập cáp dữ liệu liên quan và đối chiếu bản sao lưu. Khôi phục các mục đã thay đổi theo quy trình của đơn vị. Kiểm tra chế độ deauthorize trước khi thay đổi trạng thái authorization.", "",
      ...(result.issues.length ? ["## Mục cần đối chiếu trong wizard", "", ...result.issues.map(({ message }) => `- ${message}`), ""] : []),
      "## Tài liệu Fortinet", "",
      `- [Ma trận FortiLink](${docs.compatibility})`, `- [Topo một FortiGate và một FortiSwitch](${docs.topology})`,
      `- [Thiết lập FortiLink và authorize](${docs.setup})`, `- [VLAN dành riêng](${docs.reservedVlans})`,
      `- [VLAN trên FortiSwitch managed](${docs.vlans})`, `- [CLI managed-switch](${docs.ports})`,
      `- [CLI kiểm tra managed-switch](${docs.diagnostics})`, "",
    ].join("\n"),
  });
  return result;
}
