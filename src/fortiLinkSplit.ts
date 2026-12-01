import { fortiLinkPairMode, managedFortiSwitchOptions, standaloneFortiLinkHardware, type DeploymentOutput,
  type FortiLinkPairInput, type FortiLinkSplitInput, type FortiLinkSplitSwitch } from "./deployment.ts";
import { fortiLinkAggregateCommand, fortiLinkConnCommand, validFortiLinkSwitchId } from "./fortiLinkObservation.ts";
import { fortilinkSwitchPorts, fortiLinkDataLagChecks, fortiLinkLagReview, previewFortiLinkVlans, readFortiLinkPorts, readFortiLinkVlans,
  renderFortiLinkVlans, validFortiLinkQuarantine } from "./managedFortiLink.ts";
import type { DeviceCatalogEntry, Issue, PreviewBlock } from "./model.ts";
import { preflightFilename } from "./preflight.ts";
import { validHostname } from "./validator.ts";

export const fortiLinkSplitControllerFile = "02-fortilink-split-controller.cli";
export const fortiLinkSplitNetworkFile = "03-fortilink-split-vlans-ports.cli";
export const fortiLinkSplitInterfaceCommands = [
  "        set auto-auth-extension-device disable", "        set lacp-mode active", "        set min-links 1",
  "        set fortilink-neighbor-detect fortilink", "        set fortilink-split-interface enable",
];
export const fortiLinkSplitCheckCommands = [
  fortiLinkAggregateCommand, "diagnose netlink aggregate name fortilink",
  "execute switch-controller get-physical-conn standard fortilink", "execute switch-controller get-sync-status all",
];

const sides = ["a", "b"] as const;
const fortilink = "https://docs.fortinet.com/document/fortiswitch";
const topology = `${fortilink}/7.6.5/fortilink-guide/801204/single-fortigate-unit-managing-a-stack-of-several-fortiswitch-units`;
const compatibility = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/d756e8a9-6d2d-11e9-81a4-00505692583a/FortiLinkCompatibility.pdf";
const featureMatrix = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/742a8550-038e-11f1-8b43-d2943efe5b2f/FortiSwitch-7.6.6-Feature-Matrix.pdf";
const release768 = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/e049918c-7c77-11f1-a18e-02356ffb40d9/FortiSwitchOS-7.6.8-Release-Notes.pdf#page=6";
const igmpLimit = "https://community.fortinet.com/fortiswitch-36/fortiswitch-1xx-series-igmp-snooping-limit-reduced-in-fortiswitchos-7-6-6-231258";
const ntpIssue = "https://community.fortinet.com/fortiswitch-36/managed-fortiswitches-go-to-offline-state-on-the-fortigate-due-to-ntp-daemon-consuming-high-levels-of-cpu-on-fortiswitch-229431";
const onboarding = "https://community.fortinet.com/fortiswitch-36/technical-tip-managed-fortiswitch-onboarding-troubleshooting-guide-148448";
const quarantineGuide = `${fortilink}/7.6.5/fortilink-guide/173282/quarantines`;

type Report = (path: string, message: string, line?: number) => void;

function splitIssue(path: string, message: string, line?: number): Issue {
  return { path: `deployment.${path}`, message: line === undefined ? message : `Dòng ${line}: ${message}`,
    section: "interfaces", severity: "error", ...(line !== undefined ? { line } : {}) };
}

export function fortiLinkSplitReserved({ uplink, isl, secondaryUplink, icl2 }: FortiLinkSplitSwitch & { secondaryUplink?: string; icl2?: string }) {
  return [{ port: uplink, purpose: "uplink FortiLink" }, { port: isl, purpose: icl2 === undefined ? "ISL giữa hai switch" : "ICL-1" },
    ...(icl2 ? [{ port: icl2, purpose: "ICL-2" }] : []),
    ...(secondaryUplink ? [{ port: secondaryUplink, purpose: "uplink FortiLink đến FortiGate B" }] : [])];
}

export function planFortiLinkSplitNetwork(device: DeviceCatalogEntry, settings: FortiLinkPairInput) {
  const mode = fortiLinkPairMode(settings);
  const allowMclag = mode === "mclag" || mode === "fgcp-mclag";
  const candidates = managedFortiSwitchOptions(device, mode);
  const a = candidates.find(({ model }) => model === settings.a.model);
  const b = candidates.find(({ model }) => model === settings.b.model);
  const issues: Issue[] = [];
  const report: Report = (path, message, line) => issues.push(splitIssue(path, message, line));
  const vlans = readFortiLinkVlans(settings.vlans, device, [a, b].filter((entry) => entry !== undefined), report);
  function ports(side: "a" | "b", model: DeviceCatalogEntry | undefined) {
    const draft = settings[side];
    return model ? readFortiLinkPorts(draft.ports, model, fortiLinkSplitReserved(draft), vlans,
      (_, message, line) => report(`${side}.ports`, message, line), allowMclag) : [];
  }
  const assignments = { a: ports("a", a), b: ports("b", b) };
  for (const [side, other] of [["a", "b"], ["b", "a"]] as const) {
    for (const group of assignments[side].filter(({ lag }) => lag?.mclag)) {
      const peer = assignments[other].find(({ port, lag }) => port === group.port && lag?.mclag);
      if (!peer) {
        report(`${side}.ports`, `Nhóm ${group.port} cần cùng tên và có member trên switch ${other.toUpperCase()}.`, group.lag?.line);
      } else if (side === "a" && (group.lag?.mode !== peer.lag?.mode || group.lag?.media !== peer.lag?.media ||
        group.native !== peer.native || group.tagged.join(",") !== peer.tagged.join(","))) {
        report("b.ports", `Nhóm ${group.port} cần cùng mode LACP, loại cổng và cấu hình VLAN trên hai peer.`, peer.lag?.line);
      }
    }
  }
  const quarantine = settings.quarantineVlan;
  if ((assignments.a.length || assignments.b.length) && quarantine && !validFortiLinkQuarantine(quarantine, device, vlans)) {
    report("quarantineVlan", "Dùng đúng tên interface quarantine đã có trên FortiLink. Tên dài 1–15 ký tự, khác tên VLAN trong thiết kế và cổng FortiGate.");
  }
  return { vlans, assignments, issues };
}

export function checkedFortiLinkSwitch(settings: FortiLinkSplitSwitch & { secondaryUplink?: string; icl2?: string }, side: "a" | "b",
  candidates: DeviceCatalogEntry[], report: (path: string, message: string) => void, fortiLinkMedium: "optical" | "copper" = "optical") {
  const model = candidates.find((entry) => entry.model === settings.model);
  if (!model) report(`${side}.model`, `Chọn model FortiSwitch ${side.toUpperCase()} theo danh mục của bản FortiOS này.`);
  const uplinks = model ? fortilinkSwitchPorts(model, fortiLinkMedium) : [];
  const media = fortiLinkMedium === "copper" ? "RJ45" : "SFP/SFP+";
  const uplink = uplinks.find(({ name }) => name === settings.uplink)?.name;
  const isl = uplinks.find(({ name }) => name === settings.isl)?.name;
  const secondaryUplink = uplinks.find(({ name }) => name === settings.secondaryUplink)?.name;
  if (model && !uplink) report(`${side}.uplink`, `Chọn cổng ${media} dành cho đường FortiLink.`);
  if (model && (!isl || isl === uplink)) report(`${side}.isl`, `Chọn một cổng ${media} riêng cho ${settings.icl2 === undefined ? "ISL" : "ICL-1"}.`);
  const icl2 = uplinks.find(({ name }) => name === settings.icl2)?.name;
  if (model && settings.icl2 !== undefined && (!icl2 || icl2 === uplink || icl2 === secondaryUplink || icl2 === isl)) {
    report(`${side}.icl2`, `Chọn cổng ${media} riêng cho ICL-2, khác các uplink và ICL-1.`);
  }
  if (model && settings.secondaryUplink !== undefined && (!secondaryUplink || secondaryUplink === uplink || secondaryUplink === isl)) {
    report(`${side}.secondaryUplink`, `Chọn cổng ${media} riêng để nối FortiGate B, khác uplink đến A và ISL.`);
  }
  return { model, uplink, isl, icl2, secondaryUplink, serial: validFortiLinkSwitchId(settings.serial) ? settings.serial : undefined };
}

export function renderFortiLinkSplit(settings: FortiLinkSplitInput, device: DeviceCatalogEntry, hostname: string): DeploymentOutput {
  const previewBlocks: PreviewBlock[] = [];
  const result: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [], previewBlocks };
  const report = (path: string, message: string, pending = false) => {
    result.issues.push({ ...splitIssue(path, message), ...(pending ? { pending: true } : {}) });
  };
  const candidates = managedFortiSwitchOptions(device, "split");
  const hardware = standaloneFortiLinkHardware(device);
  if (!hardware || !candidates.length) {
    report("kind", "Chọn model, revision và build FortiOS có profile FortiLink Split.");
    return result;
  }
  const { fortiLink: [portA, portB], fortiLinkMedium } = hardware;
  const media = fortiLinkMedium === "copper" ? "RJ45 1 GbE" : device.version === "7.6.6" ? "SFP/SFP+ 1 hoặc 10 GbE" : "SFP+ 10 GbE";
  const a = checkedFortiLinkSwitch(settings.a, "a", candidates, report, fortiLinkMedium);
  const b = checkedFortiLinkSwitch(settings.b, "b", candidates, report, fortiLinkMedium);
  const validTarget = validHostname(hostname);
  const { observation } = settings;
  const verifiedAggregate = Boolean(settings.aggregateState && (device.version !== "7.6.8" || settings.management));
  const firmware = candidates[0];
  const networkRequested = Boolean(settings.vlans.trim() || settings.a.ports.trim() || settings.b.ports.trim());
  for (const side of sides) {
    if (settings[side].serial && !validFortiLinkSwitchId(settings[side].serial)) {
      report(`${side}.serial`, "Serial trên nhãn hoặc get system status gồm 16 chữ in hoa hoặc chữ số.");
    }
  }
  if (a.serial && a.serial === b.serial) report("b.serial", "Dùng hai serial khác nhau theo sơ đồ cáp.");
  const topologyReady = validTarget && result.issues.length === 0;
  result.designReady = topologyReady;
  const online = Boolean(observation && a.serial && b.serial && a.serial !== b.serial &&
    observation.switchIdA === a.serial && observation.switchIdB === b.serial &&
    observation.switchVersion === firmware.version && observation.switchBuild === firmware.build);

  if (!observation && topologyReady) {
    if (!verifiedAggregate) report("aggregateState", `Đọc cấu hình aggregate fortilink có đúng hai member ${portA} và ${portB}.`, !settings.aggregateState);
    else if (settings.prepReviewed !== true) report("prepReviewed", "Đối chiếu thiết bị, DHCP, NTP và cáp đang rời trước khi xuất tệp controller.", true);
  }
  if (networkRequested || observation) {
    for (const side of sides) {
      if (!settings[side].serial) report(`${side}.serial`, "Nhập serial trên nhãn hoặc get system status trước khi đọc trạng thái cặp.");
    }
    if (!online) report("observation", "Đọc kết quả của cả hai serial ở trạng thái Authorized/Up trên fortilink.", !observation);
    else if (!verifiedAggregate || settings.aggregateState !== "split") report("aggregateState", "Đọc lại fortilink đã bật Split, neighbor fortilink, LACP Active, min-links 1 và tắt tự authorize.", !settings.aggregateState);
    else if (settings.reviewed !== true) report("reviewed", "Xác nhận uplink, ISL và cấu hình hiện tại của các cổng theo thiết kế.", true);
  }
  result.ready = topologyReady && !observation && verifiedAggregate && settings.prepReviewed === true;

  const plan = planFortiLinkSplitNetwork(device, settings);
  result.issues.push(...plan.issues);
  const hasPorts = plan.assignments.a.length > 0 || plan.assignments.b.length > 0;
  const quarantine = settings.quarantineVlan;
  const target = validTarget ? `FortiGate ${hostname}` : device.product;
  const preflight = ["get system status", "get system ha status", "show system dhcp server", "show system ntp",
    "show switch-controller managed-switch", fortiLinkConnCommand, ...fortiLinkSplitCheckCommands,
    "execute dhcp lease-list fortilink", "show switch-controller initial-config template", "show switch-controller initial-config vlans",
    "show full-configuration switch-controller global",
    ...(networkRequested ? ["show system interface", "print tablesize"] : []),
    ...fortiLinkDataLagChecks([{ switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b }])];
  result.files.push({ name: preflightFilename, text: preflight.join("\n") + "\n",
    detail: `Lệnh chỉ đọc chạy trên ${target} để đối chiếu FortiLink và trạng thái hai switch.` });

  const controllerCli = [
    "config system global", "    set switch-controller enable", "end", "",
    "config system interface", '    edit "fortilink"', ...fortiLinkSplitInterfaceCommands, "    next", "end", "",
  ].join("\n");
  const controllerTitle = "FortiGate · Bật FortiLink split-interface";
  const networkTitle = "FortiGate · VLAN FortiLink và cổng riêng switch A/B";
  if (topologyReady && !observation) {
    previewBlocks.push({ file: fortiLinkSplitControllerFile, title: controllerTitle, cli: controllerCli,
      detail: `Nạp trên ${target} sau khi đối chiếu aggregate fortilink có đúng hai member ${portA} và ${portB}.` });
  }
  if (topologyReady && plan.vlans.size && !plan.issues.length) {
    previewBlocks.push(previewFortiLinkVlans(fortiLinkSplitNetworkFile, networkTitle, plan.vlans, [
      { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
    ], quarantine));
  }
  if (result.ready) {
    result.files.push({ name: fortiLinkSplitControllerFile, text: controllerCli,
      detail: `Nạp trên ${target} khi cáp FortiLink và ISL còn rời. Sau đó đấu theo sơ đồ và authorize theo serial.` });
    result.blocks.push({ title: controllerTitle, cli: controllerCli, file: fortiLinkSplitControllerFile });
  }

  if (topologyReady && online && settings.reviewed === true && !result.issues.length && plan.vlans.size && a.serial && b.serial) {
    const cli = renderFortiLinkVlans(plan.vlans, [
      { switchId: a.serial, ports: plan.assignments.a }, { switchId: b.serial, ports: plan.assignments.b },
    ], quarantine);
    result.files.push({ name: fortiLinkSplitNetworkFile, text: cli,
      detail: `Nạp trên ${target} để tạo VLAN dùng chung và gán cổng cho switch A/B theo serial.` });
    result.blocks.push({ title: networkTitle, cli, file: fortiLinkSplitNetworkFile });
  }

  const cliDocs = `https://docs.fortinet.com/document/fortigate/${device.version}/cli-reference`;
  const knownIssues = `${fortilink}/${device.version === "7.6.8" ? "7.6.8" : "7.6.5"}/fortilink-release-notes/55061/known-issues`;
  result.files.push({ name: "review-checklist.md", detail: "Sơ đồ cáp, thứ tự authorize, kiểm tra mất uplink và khôi phục.", text: [
    "# FortiLink Split · Một FortiGate và hai FortiSwitch", "",
    `- ${target} · ${device.model} · FortiOS ${device.version} build ${device.build} · standalone, VDOM root.`,
    ...[a, b].map(({ model, serial }, index) => `- Switch ${sides[index].toUpperCase()} · ${model?.model ?? "Chờ chọn model"} · FortiSwitchOS ${firmware.version} build ${firmware.build}${serial ? ` · ${serial}` : ""}.`),
    "- Một uplink chuyển tiếp tại một thời điểm. Cả hai switch cùng được quản lý qua FortiGate này. FortiGate và ISL đơn là các điểm lỗi đơn tương ứng cho đường qua firewall và đường trực tiếp giữa hai switch.", "",
    `## Sơ đồ đấu dây · ${media}`, "",
    "| Thứ tự | Đầu 1 | Đầu 2 |", "|---|---|---|",
    `| 1 · FortiLink đến A | FortiGate ${portA} | A ${a.uplink ?? "Chờ chọn"} |`,
    `| 2 · ISL | A ${a.isl ?? "Chờ chọn"} | B ${b.isl ?? "Chờ chọn"} |`,
    `| 3 · FortiLink đến B | FortiGate ${portB} | B ${b.uplink ?? "Chờ chọn"} |`, "",
    "## Chuẩn bị và nạp cấu hình controller", "",
    "- [ ] Bật Switch Controller tại **System → Feature Visibility** nếu menu chưa hiện. Chuẩn bị aggregate trong **WiFi & Switch Controller → FortiLink Interface**.",
    "- [ ] Chuẩn bị console và bản sao cấu hình cho cả ba thiết bị. Giữ cáp FortiLink, ISL và cáp dữ liệu rời. Đối chiếu model, serial và firmware từ `get system status` trên từng thiết bị. Chuẩn bị quyền console trên hai switch sau authorize theo quy trình quản lý mật khẩu.",
    `- [ ] Dùng lệnh trong \`00-preflight-readonly.txt\` trên FortiGate. Xác nhận aggregate \`fortilink\` có đúng \`${portA}\`, \`${portB}\`, có IPv4/netmask riêng, \`allowaccess fabric\`, VLAN quản lý 4094 và chưa quản lý switch nào. Kiểm tra DHCP còn hai địa chỉ khả dụng và dùng \`ntp-service local\`. NTP cần \`server-mode enable\` và lắng nghe trên \`fortilink\`.`,
    ...("uplinkCheck" in hardware && hardware.uplinkCheck ? [`- [ ] ${hardware.uplinkCheck}`] : []),
    `- [ ] Trên cả hai switch, kiểm tra auto-network và cổng dự kiến có auto-discovery. Dùng \`show full-configuration switch auto-network\` và \`show switch interface\`. Dùng ${media} tương thích ở hai đầu từng dây. Giữ các cổng ISL ở chế độ tự nhận diện FortiLink.`,
    `- [ ] Nạp baseline quản trị nếu có trong gói, rồi nạp \`${fortiLinkSplitControllerFile}\` trên FortiGate. Kiểm tra split bật, neighbor detect là \`fortilink\`, LACP Active, min-links 1 và tắt tự authorize. IP, DHCP và NTP lấy theo cấu hình đã đối chiếu.`,
    `- [ ] Nối ${portA} đến A. Authorize đúng serial A và đợi online. Nối ISL A–B, authorize đúng serial B và đợi cả hai online. Đọc lại aggregate trong wizard, kiểm tra đúng cặp cổng ISL và ${portA} ở trạng thái \`COLLECTING_DISTRIBUTING\`. Sau khi các mục này đạt mới nối ${portB} đến B. Dừng nếu phát hiện sai serial hoặc interface.`, "",
    "## Xác minh cặp và cấu hình VLAN", "",
    "- [ ] Kiểm tra đúng cặp cổng ISL bằng `execute switch-controller get-physical-conn standard fortilink` hoặc `diagnose switch trunk list` trên từng switch. Trong lab với cáp dữ liệu rời, dùng `diagnose netlink aggregate name fortilink` để tìm member `COLLECTING_DISTRIBUTING`. Ngắt member này và xác nhận đường còn lại tiếp quản, cả hai switch trở lại online. Nối lại và chờ trạng thái ổn định. Với neighbor detect `fortilink`, standby có thể báo Down.",
    `- [ ] Dán đầy đủ \`${fortiLinkConnCommand}\` vào wizard sau khi thử uplink. Đối chiếu lại model theo serial bằng \`get system status\` trên từng switch và khóa \`edit\` trên FortiGate. Kiểm tra tên/ID VLAN chưa dùng và cổng dự kiến ở chế độ static, ngoài LAG và trunk quản trị. Đối chiếu các cổng dùng Allowed VLANs = ALL hoặc policy động.`,
      ...([...plan.assignments.a, ...plan.assignments.b].some(({ lag }) => lag) ? [`- [ ] ${fortiLinkLagReview}`] : []),
    ...(hasPorts ? [quarantine && validFortiLinkQuarantine(quarantine, device, plan.vlans)
      ? `- [ ] Đối chiếu interface quarantine \`${quarantine}\` trên FortiLink và trên các cổng sẽ gán. CLI giữ interface này trong allowed và untagged VLAN, cùng native/tagged theo thiết kế. Các VLAN allowed/untagged khác trên cổng được thay theo tệp.`
      : "- [ ] Tệp thay danh sách allowed/untagged của các cổng đã gán. Kiểm tra các cổng đó không sử dụng quarantine-by-VLAN trước khi để trống trường VLAN quarantine."] : []),
    `- [ ] Sao lưu trước khi nạp \`${fortiLinkSplitNetworkFile}\` trên FortiGate. Nạp khối tạo VLAN Layer 2 trước, xác nhận VLAN đã tạo đúng rồi nạp khối cổng. Dừng nếu CLI báo lỗi hoặc tạo mới bản ghi switch. Kiểm tra đồng bộ từng switch, VLAN qua ISL, access loại gói tagged, native/tagged và STP trên trunk.`,
    `- [ ] Nếu đồng bộ lỗi liên quan IGMP snooping, kiểm tra giới hạn năm VLAN bật IGMP snooping trên mỗi switch 1xx. [Fortinet TAC](${igmpLimit})`, "",
    "## Thử dự phòng và hoàn tác", "",
    "- [ ] Sau khi nạp VLAN/cổng, thử lưu lượng khi mất uplink Active. Xác nhận đường còn lại chuyển tiếp và lưu lượng đúng VLAN qua ISL. Cắm lại rồi thử mất từng switch và cấp nguồn lại cả hệ thống trong lab. Ghi riêng thời gian mất lưu lượng và thời gian controller quản lý lại switch.",
    "- [ ] Thử mất riêng ISL để biết switch nối standby có bị cô lập. Thiết bị đầu cuối chỉ nối vào một switch vẫn mất kết nối nếu switch đó hỏng. Duy trì một đường uplink active, tránh đấu thêm đường vòng qua FortiGate.",
    `- [ ] Để hoàn tác, giữ console và cô lập cáp dữ liệu. Rút đường ${portB} trước khi khôi phục cấu hình FortiLink trước triển khai. Dùng bản sao cấu hình để khôi phục cổng/VLAN và xác minh từng switch. Kiểm tra chế độ deauthorize trước khi thay đổi trạng thái authorization.`, "",
    ...(device.version === "7.6.6" ? [`- FortiSwitchOS 7.6.6 trên các dòng 1xx này có lỗi NTPD sau thời gian chạy dài. Xem bản vá và ma trận tương thích trước khi chọn firmware. [Fortinet TAC](${ntpIssue})`, ""] : []),
    "## Tài liệu Fortinet", "",
    `- [Topology FortiLink Split](${topology})`, `- [FortiLink Compatibility](${compatibility})`,
    `- [Onboard và kiểm tra FortiSwitch](${onboarding})`, `- [FortiSwitch quarantine](${quarantineGuide})`,
    `- [Feature Matrix FortiSwitch 7.6.6](${featureMatrix})`,
    ...(device.version === "7.6.8" ? [`- [FortiSwitchOS 7.6.8 build 1164](${release768})`] : []),
    `- [FortiLink Known Issues · 1264664](${knownIssues})`,
    `- [CLI aggregate](${cliDocs}/317104469/config-system-interface)`,
    `- [CLI VLAN và cổng managed-switch](${cliDocs}/308952696/config-switch-controller-managed-switch)`, "",
  ].join("\n") });
  return result;
}
