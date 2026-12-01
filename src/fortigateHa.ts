import { supportsFortiGateHa, type DeploymentOutput, type FgcpDesign, type FgcpSetupState, type FortiGateHaInput } from "./deployment.ts";
import { forti200gBranchPoint } from "./forti200gBranch.ts";
import { fgcpHeartbeatDataPorts, fgcpSelectedHardware, usesLegacyFgcpGuide, type FgcpHardware } from "./fgcpHardware.ts";
import { fgcpHeartbeatPrepCommands, type FgcpHeartbeatPrep } from "./fgcpHeartbeatPrep.ts";
import { fgcpReadCommands } from "./fgcpObservation.ts";
import { fgcpOobDocs, fgcpOobDocumented, fgcpOobSteps, planFgcpOob, type FgcpOobPlan } from "./fgcpOob.ts";
import { fortios } from "./fortios.ts";
import type { DeviceCatalogEntry, Issue, PreviewBlock, PreviewStep } from "./model.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, validHostname, type ParsedAddress } from "./validator.ts";

export const fgcpNodeFiles = ["01-ha-node-a.md", "02-ha-node-b.md"] as const;
export const fgcpPriorityDefaults = { a: "128", b: "127" } as const;
const [nodeAFile, nodeBFile] = fgcpNodeFiles;
export const monitoringFile = "04-ha-link-monitor.cli";
const smcCommand = "diagnose debug SMC-DATE";
const smcSource = "https://community.fortinet.com/fortigate-3/investigating-unexpected-fortigate-reboot-events-triggered-by-ipmc-event-logs-227816";

export function fgcpSmcCheck(hardware: FgcpHardware) {
  return hardware.smcTargetBuild
    ? `Kiểm tra SMC trên từng FortiGate bằng ${smcCommand}. Đối chiếu build đích ${hardware.smcTargetBuild} theo CSB-260817-1 hoặc xác nhận bản thay thế với Fortinet TAC trước khi ghép cụm.`
    : undefined;
}

function fgcpSources(device: DeviceCatalogEntry, hardware: FgcpHardware) {
  const docs = `https://docs.fortinet.com/document/fortigate/${device.version}`;
  const ha = device.version === "7.4.12"
    ? "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/f178ac04-47e1-11f1-b31d-02356ffb40d9/FortiOS-7.4.12-CLI_Reference.pdf#page=1596"
    : `${docs}/cli-reference/857448677/config-system-ha`;
  return [
    `- [Fortinet · Tham số system ha](${ha})`,
    `- [Fortinet · Heartbeat và bầu Primary](${docs}/administration-guide/849059/ha-heartbeat-interface)`,
    `- [Fortinet · Sơ đồ cổng ${device.model}](${hardware.hardwareGuide})`,
    ...(forti200gBranchPoint(device) ? ["- [Fortinet · Build riêng 6687 và Branch point 1762](https://docs2.fortinet.com/document/fortigate/7.2.13/fortios-release-notes/760203/introduction-and-supported-models)"] : []),
    ...(hardware.smcTargetBuild ? [`- [Fortinet · Đối chiếu SMC và CSB-260817-1](${smcSource})`] : []),
    ...(device.hardwareRevision ? ["- [Fortinet · Cặp 90G/91G cùng revision](https://community.fortinet.com/fortigate-3/troubleshooting-tip-ha-out-of-sync-in-fortigate-90g-and-91g-due-to-hardware-revision-generation-incompatibility-215989)"] : []),
  ];
}

type FgcpSetup = FgcpDesign & FgcpSetupState & Pick<FortiGateHaInput,
  "heartbeat1" | "heartbeat2" | "heartbeatPriority1" | "heartbeatPriority2" | "priorityA" | "priorityB">;

function heartbeatPriorities(input: FgcpSetup, hardware: FgcpHardware) {
  return [input.heartbeatPriority1 ?? String(hardware.priorities[0]), input.heartbeatPriority2 ?? String(hardware.priorities[1])];
}

export function fgcpPrimary(input: FgcpSetup, device: DeviceCatalogEntry, hostname: string) {
  const ha = input.haObservation;
  const hardware = fgcpSelectedHardware(device, input);
  if (!ha || !hardware || (ha.primary !== "a" && ha.primary !== "b") || ha.hostnameA !== hostname || ha.hostnameB !== input.peerHostname ||
    ha.model !== device.model || ha.version !== device.version || ha.build !== device.build || ha.hardwareRevision !== device.hardwareRevision ||
    ha.groupName !== input.groupName || ha.groupId !== input.groupId || ha.sessionPickup !== input.sessionPickup ||
    ((input.heartbeat1 !== undefined || input.heartbeat2 !== undefined || ha.heartbeat) &&
      !hardware.heartbeat.every((port, index) => port === ha.heartbeat?.[index])) ||
    !integerInRange(input.priorityA ?? "128", 0, 255) || !integerInRange(input.priorityB ?? "127", 0, 255) ||
    heartbeatPriorities(input, hardware).some((value) => !integerInRange(value, 0, 512)) ||
    (input.haNodePrep?.a && input.haNodePrep.a.serial !== ha.serialA) || (input.haNodePrep?.b && input.haNodePrep.b.serial !== ha.serialB)) return;
  return { side: ha.primary, name: ha.primary === "a" ? hostname : input.peerHostname,
    serial: ha.primary === "a" ? ha.serialA : ha.serialB, model: device.model, version: device.version, build: device.build };
}

export function fgcpPrepChecks(device: DeviceCatalogEntry, hardware: FgcpHardware, oobPort?: string) {
  return [...fgcpHeartbeatPrepCommands(device, hardware.heartbeat, oobPort), "get system interface physical",
    ...(hardware.smcTargetBuild ? [smcCommand] : [])];
}

function nodePreparationMatches(prep: FgcpHeartbeatPrep | undefined, device: DeviceCatalogEntry, hardware: FgcpHardware) {
  if (!prep || prep.model !== device.model || prep.version !== device.version || prep.build !== device.build ||
    prep.hardwareRevision !== device.hardwareRevision || !/^[A-Z0-9]{16}$/.test(prep.serial) || !validHostname(prep.hostname) ||
    prep.ports.length !== hardware.heartbeat.length || !hardware.heartbeat.every((port, index) => port === prep.ports[index])) return false;
  const dataPorts = fgcpHeartbeatDataPorts(hardware);
  const operations = prep.lan.flatMap(({ remove }) => remove);
  return (!dataPorts.length || prep.heartbeatRefsChecked === true) &&
    new Set(operations).size === operations.length && operations.every((port) => dataPorts.includes(port)) &&
    new Set(prep.lan.map(({ name }) => name)).size === prep.lan.length &&
    prep.lan.every(({ name, type, remove, deleteSwitch }) => !deleteSwitch && remove.length > 0 &&
      (name === "lan" || name === "internal") && (type === "hardware" || type === "software"));
}

export function prepareFgcpOob(input: FgcpSetup, device: DeviceCatalogEntry, hardware: FgcpHardware, data: readonly ParsedAddress[]) {
  const { plan, issues } = planFgcpOob(device, input.oob, data);
  if (!input.oob || !plan || input.haObservation || input.oobJoined) return { plan, issues, preview: undefined, nodesReady: !input.oob };
  const captures = input.haNodePrep;
  for (const side of ["a", "b"] as const) {
    const prep = captures?.[side];
    if (prep?.oobPort === plan.port && nodePreparationMatches(prep, device, hardware)) continue;
    issues.push({ path: `deployment.haNodePrep.${side}`, section: "interfaces", severity: "error", pending: true,
      message: `Đọc cấu hình node ${side.toUpperCase()} để xác minh cổng OOB ${plan.port} và refcnt trước khi tải hướng dẫn.` });
  }
  const nodesReady = !issues.length && captures?.a?.serial !== captures?.b?.serial;
  return { plan, issues, nodesReady, preview: nodesReady || fgcpOobDocumented(device, plan.port) ? plan : undefined };
}

export function fgcpNodePrepIssues(input: FgcpSetup, device: DeviceCatalogEntry, hardware: FgcpHardware): Issue[] {
  const issues: Issue[] = [];
  const verifyNodes = device.hardwareRevision || hardware.verifyLanHeartbeat ||
    (hardware.verifyDataHeartbeat && fgcpHeartbeatDataPorts(hardware).length > 0);
  const report = (path: string, message: string, pending = false) =>
    issues.push({ path: `deployment.${path}`, message, severity: "error", section: "interfaces", ...(pending ? { pending: true } : {}) });
  for (const side of ["a", "b"] as const) {
    const prep = input.haNodePrep?.[side];
    if (prep && !nodePreparationMatches(prep, device, hardware)) {
      report(`haNodePrep.${side}`, `Đọc lại console của node ${side.toUpperCase()} theo model, build và cổng heartbeat hiện tại.`);
    } else if (!prep && !input.haObservation && !input.oobJoined && verifyNodes) {
      const target = device.hardwareRevision ?? hardware.heartbeat.join(", ");
      report(`haNodePrep.${side}`, `Đọc cấu hình node ${side.toUpperCase()} để đối chiếu ${target} trước khi ghép.`, true);
    }
  }
  if (input.haNodePrep?.a && input.haNodePrep.a.serial === input.haNodePrep.b?.serial) {
    report("haNodePrep.b", "Node A và B cần hai serial FortiGate khác nhau.");
  }
  return issues;
}

export function haMonitorPorts(device: DeviceCatalogEntry, settings: Pick<FortiGateHaInput, "heartbeat1" | "heartbeat2"> = {}) {
  const hardware = fgcpSelectedHardware(device, settings);
  const heartbeat: readonly string[] = hardware?.heartbeat ?? [];
  return device.ports.filter(({ name, physical, cliNameVerified }) => physical && cliNameVerified !== false &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}(?![\s\S])/.test(name) &&
    !heartbeat.includes(name) && !(hardware?.verifyLanHeartbeat && name === "lan1") && !/^(?:ha|mgmt)\d*$/i.test(name));
}

export function fgcpDataDevice(device: DeviceCatalogEntry, settings: FortiGateHaInput): DeviceCatalogEntry {
  const ports: readonly string[] = fgcpSelectedHardware(device, settings)?.heartbeat ?? [];
  return { ...device, ports: device.ports.map((port) => ports.includes(port.name)
    ? { ...port, physical: false, vlan: false, lacp: false, role: "Heartbeat HA", note: "Cổng dành riêng cho cụm." }
    : port) };
}

function fgcpNodeCommands(role: "A" | "B", hostname: string, input: FgcpSetup, hardware: FgcpHardware) {
  const priority = role === "A" ? input.priorityA ?? fgcpPriorityDefaults.a : input.priorityB ?? fgcpPriorityDefaults.b;
  const priorities = heartbeatPriorities(input, hardware);
  return {
    system: ["config system global", `    set hostname "${hostname}"`, "end"],
    mode: ["config system ha", "    set mode a-p"],
    settings: [
      `    set group-id ${input.groupId}`,
      `    set group-name "${input.groupName}"`,
      `    set hbdev ${hardware.heartbeat.map((port, index) => `"${port}" ${priorities[index]}`).join(" ")}`,
      `    set priority ${priority}`,
      "    set override disable",
      `    set session-pickup ${input.sessionPickup ? "enable" : "disable"}`,
      "end",
    ],
  };
}

type NodeCleanup = { cli: string; detail: string; recheck?: string };

const cleanupCheck = "Ngay trước khi nạp, kiểm tra membership trên console vừa đối chiếu serial. LAN switch phải còn ít nhất một member khác các cổng sẽ tháo. Chỉ nạp khối dưới đây khi các cổng còn đúng membership và tham chiếu vào LAN switch đó. Dừng nếu CLI báo lỗi.";
const cleanupRecheck = "Sau khi tháo, chạy lại nhóm lệnh chuẩn bị node. Xác nhận các cổng vừa tách có refcnt bằng 0 và LAN switch vẫn giữ các member còn lại.";

function fgcpNodeRemoval(prep?: FgcpHeartbeatPrep) {
  if (!prep?.lan.length) return;
  return fortios.factoryCleanup({ policies: [], addresses: [], dhcp: [], helpers: [],
    lan: prep.lan, lanMembers: [], clearZtp: [] });
}

export function fgcpNodePreview(file: string, title: string, detail: string,
  commands: ReturnType<typeof fgcpNodeCommands>, options?: { cleanup?: NodeCleanup; verifyHeartbeatIp?: true; oob?: PreviewStep[] }): PreviewBlock {
  const { cleanup, verifyHeartbeatIp } = options ?? {};
  const steps: PreviewStep[] = [];
  if (cleanup) steps.push({ title: "Giải phóng cổng heartbeat", cli: cleanup.cli, detail: cleanup.detail });
  const system = [...commands.system, ""].join("\n");
  const mode = [...commands.mode, ""].join("\n");
  const keepContext = "Giữ nguyên ngữ cảnh config system ha sau khi dán.";
  if (verifyHeartbeatIp) {
    steps.push(
      {
        title: "Gán IP heartbeat và hostname",
        cli: system,
        detail: "Dán trên console của VM khi node còn độc lập.",
      },
      {
        title: "Vào chế độ HA",
        cli: mode,
        detail: `Kiểm tra IP heartbeat, VRF 0 và xác nhận vNIC heartbeat đứng riêng trước khi vào HA. ${keepContext}`,
      },
    );
  } else {
    steps.push({
      title: "Chuẩn bị node và vào HA",
      cli: `${system}\n${mode}`,
      detail: [cleanup?.recheck, "Dán trên console của node khi còn độc lập.", keepContext].filter(Boolean).join(" "),
    });
  }
  steps.push({
    title: "Hoàn tất cấu hình HA",
    cli: [...commands.settings, ""].join("\n"),
    detail: "Dùng set hbdev ? để đối chiếu cổng heartbeat. Nhập lệnh set password trực tiếp trên console trong ngữ cảnh config system ha. Dùng cùng mật khẩu trên hai node. Khi lệnh được chấp nhận, giữ nguyên ngữ cảnh và dán khối này.",
  });
  if (options?.oob) steps.push(...options.oob);
  return { file, title, detail, cli: steps.map(({ cli }) => cli).join(""), steps };
}

export function fgcpNodePreviews(input: FgcpSetup, hostname: string, device: DeviceCatalogEntry, hardware: FgcpHardware,
  oob?: FgcpOobPlan): PreviewBlock[] {
  const dataPorts = fgcpHeartbeatDataPorts(hardware);
  const smc = fgcpSmcCheck(hardware);
  const captures = input.haNodePrep;
  const showCleanup = !input.haObservation && !input.oobJoined && !usesLegacyFgcpGuide(device) &&
    captures?.a?.serial !== captures?.b?.serial;
  return fgcpNodeFiles.map((file, index) => {
    const role = index === 0 ? "A" : "B";
    const name = index === 0 ? hostname : input.peerHostname;
    const commands = fgcpNodeCommands(role, name, input, hardware);
    const capture = captures?.[index === 0 ? "a" : "b"];
    const prep = showCleanup && nodePreparationMatches(capture, device, hardware) ? capture : undefined;
    const removal = fgcpNodeRemoval(prep);
    const cleanup = prep && removal ? {
      cli: removal,
      detail: `Dùng console node ${role}, serial ${prep.serial}. ${cleanupCheck}`,
      recheck: cleanupRecheck,
    } : undefined;
    return fgcpNodePreview(file, `FortiGate · HA node ${role} · ${name}`,
      [
        `Dùng console của ${name}. Giữ cáp heartbeat và dữ liệu rời.`,
        dataPorts.length ? `Đối chiếu membership và tham chiếu của ${dataPorts.join(", ")} trước khi dùng làm heartbeat.` : undefined,
        smc,
      ].filter(Boolean).join(" "),
      commands, { cleanup, oob: oob && fgcpOobSteps(oob, role) });
  });
}

export function fgcpNodeGuide(role: "A" | "B", hostname: string, input: FgcpSetup, device: DeviceCatalogEntry, hardware: FgcpHardware,
  oob?: FgcpOobPlan): string {
  const commands = fgcpNodeCommands(role, hostname, input, hardware);
  const indent = (lines: string[]) => lines.map((line) => `   ${line}`);
  const prep = input.haNodePrep?.[role === "A" ? "a" : "b"];
  const dataPorts = fgcpHeartbeatDataPorts(hardware);
  const ports = hardware.heartbeat;
  const removal = fgcpNodeRemoval(prep);
  const smc = fgcpSmcCheck(hardware);
  const branch = forti200gBranchPoint(device);
  return [
    `# FGCP Active/Passive · Node ${role} · ${hostname}`, "",
    `Chỉ dành cho console của node ghi trên đầu tệp. Hai máy mới cùng ${device.model}${device.hardwareRevision ? ` ${device.hardwareRevision}` : ""}, FortiOS ${device.version} build ${device.build}, chế độ NAT/route và single VDOM root. Giữ cáp heartbeat và data rời trong suốt bước cấu hình từng node.`, "",
    ...(!usesLegacyFgcpGuide(device) ? [
      "## Chuẩn bị trước khi cấu hình HA", "",
      prep ? `Đích nạp serial \`${prep.serial}\`. Đối chiếu \`get system status\` trên đúng console trước khi thực hiện các bước bên dưới.`
        : "Đối chiếu model, serial, build và trạng thái standalone trên console. Sao lưu cấu hình của node này.",
      ...(branch ? [`Đối chiếu \`Branch point: ${branch}\` trên cả hai node qua \`get system status\` trước khi ghép.`] : []),
      ...(device.hardwareRevision ? [`Chạy \`get hardware status\` trên cả hai node. Xác nhận hai node cùng ${device.hardwareRevision} trước khi ghép.`] : []),
      ...(dataPorts.length ? [`Dành riêng ${dataPorts.join(", ")} cho heartbeat. ${prep?.heartbeatRefsChecked
        ? "Wizard đã đối chiếu refcnt với bảng LAN trên node này."
        : "Kiểm tra tham chiếu của từng cổng bằng `diagnose sys cmdb refcnt show system.interface.name <cổng>`."}`] : []),
      ...(smc ? [smc] : []),
      ...(hardware.verifyLanHeartbeat ? [
        "Giữ lan1 cho mạng LAN. Với mỗi cổng cần tháo, refcnt chỉ được có tham chiếu membership thuộc đúng LAN switch trong kết quả đã đọc. Nếu cổng đã tách, refcnt phải về 0. Dừng khi có tham chiếu khác.",
      ] : []),
      ...(removal ? [
        cleanupCheck, "",
        "```text", removal.trimEnd(), "```", "",
        cleanupRecheck, "",
      ] : []),
      "## Cấu hình từng node", "",
    ] : []),
    "1. Đối chiếu thiết bị và đặt hostname. Dừng nếu có lỗi CLI.", "",
    "   ```text",
    ...indent(commands.system),
    "   ```", "",
    "2. Vào ngữ cảnh HA qua console rồi chọn Active/Passive. Giữ nguyên ngữ cảnh `config system ha` để nhập mật khẩu ở bước kế tiếp.", "",
    "   ```text",
    ...indent(commands.mode),
    "   ```", "",
    ...(!usesLegacyFgcpGuide(device) ? [
      `   Trong cùng ngữ cảnh, kiểm tra ${ports.join(" và ")} có trong danh sách \`set hbdev ?\`. Khi thiếu cổng, kiểm tra tên CLI, chế độ IPv4 và membership trước khi tiếp tục.`, "",
    ] : []),
    "3. Trong cùng ngữ cảnh, tự nhập lệnh `set password` kèm mật khẩu HA từ kho bí mật theo quy trình xử lý thông tin xác thực của đơn vị. Hai node phải dùng cùng mật khẩu. Tiếp tục khi thiết bị đã chấp nhận mật khẩu.", "",
    "4. Vẫn trong `config system ha`, nhập các dòng còn lại rồi thoát ngữ cảnh bằng `end`.", "",
    "   ```text",
    ...indent(commands.settings),
    "   ```", "",
    ...(oob ? fgcpOobSteps(oob, role).flatMap(({ title, detail, cli }, index) => [
      `${index + 5}. ${title}. ${detail}`, "", "   ```text", ...indent(cli.trimEnd().split("\n")), "   ```", "",
    ]) : []),
    `${oob ? 7 : 5}. ${hardware.verifyLanHeartbeat
      ? "Chạy `show system ha` và `get system ha status` trên console. Đối chiếu hostname, group, mode và xác nhận `hbdev` đã lưu đúng lan2, lan3. Nếu có lỗi hoặc thiếu một cổng, giữ cáp rời. Chỉ nối hai đường heartbeat sau khi đối chiếu xong cả hai node theo `review-checklist.md`."
      : "Đối chiếu hostname, group và mode. Dùng `show system ha | grep 'set hbdev'` để kiểm tra hai cổng heartbeat và priority trên console. Khi cả hai node đã cấu hình xong, nối hai đường heartbeat theo `review-checklist.md`."}`, "",
    "## Tài liệu chính hãng", "",
    ...fgcpSources(device, hardware), ...(oob ? [`- [Fortinet · Quản trị OOB từng node](${fgcpOobDocs(device.version)})`] : []), "",
  ].join("\n");
}

export function fgcpDesignIssues(input: FgcpDesign, hostname: string): Issue[] {
  const issues: Issue[] = [];
  const report = (path: string, message: string, section: Issue["section"] = "interfaces") =>
    issues.push({ path, message, section, severity: "error" });
  if (!validHostname(hostname)) report("device.hostname", "Nhập hostname node A từ 1 đến 24 ký tự ASCII.", "device");
  if (!validHostname(input.peerHostname)) {
    report("deployment.peerHostname", "Nhập hostname node B từ 1 đến 24 ký tự ASCII.");
  } else if (input.peerHostname.toLowerCase() === hostname.toLowerCase()) {
    report("deployment.peerHostname", "Hostname node A và node B phải khác nhau.");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}(?![\s\S])/.test(input.groupName)) {
    report("deployment.groupName", "Nhập tên group từ 1 đến 32 ký tự ASCII. Bắt đầu bằng chữ hoặc số, dùng thêm dấu chấm, gạch dưới hoặc gạch ngang.");
  }
  if (!integerInRange(input.groupId, 0, 1023)) report("deployment.groupId", "Nhập group ID là số nguyên từ 0 đến 1023.");
  if (typeof input.sessionPickup !== "boolean") report("deployment.sessionPickup", "Chọn bật hoặc tắt session pickup.");
  return issues;
}

function checklist(hostname: string, input: FortiGateHaInput, monitor: string[], device: DeviceCatalogEntry, hardware: FgcpHardware, primary?: string,
  oob?: FgcpOobPlan) {
  const [first, second] = hardware.heartbeat.map((port) => /^ha\d*$/.test(port) ? port.toUpperCase() : port);
  const smc = fgcpSmcCheck(hardware);
  return [
    "# Review triển khai FortiGate HA Active/Passive", "",
    `- Node A ${hostname} · priority ${input.priorityA ?? "128"}. Node B ${input.peerHostname} · priority ${input.priorityB ?? "127"}.`,
    ...(primary ? [`- Primary đã đọc là ${primary}.`] : []),
    `- Cả hai node dùng ${device.model}${device.hardwareRevision ? ` ${device.hardwareRevision}` : ""} · FortiOS ${device.version} build ${device.build} · thiết bị mới · NAT/route · single VDOM root.`,
    `- Group ${input.groupName} · ID ${input.groupId}. Session pickup ${input.sessionPickup ? "bật" : "tắt"}. Override tắt ở cả hai node.`, "",
    "## Kiểm tra trước khi nối cáp", "",
    "- [ ] Dùng danh sách lệnh trong `00-preflight-readonly.txt` để tra cứu. Khi dán vào wizard, chạy đúng nhóm lệnh hiện trên từng ô đọc. Đối chiếu model, build, phần cứng, VDOM và trạng thái standalone trước khi cấu hình. Kiểm tra hai thiết bị đăng ký cùng tài khoản FortiCare.",
    "- [ ] Xác minh group ID và virtual MAC với các cụm dùng chung miền Layer 2. Chuẩn bị console riêng và sao lưu cấu hình gốc của từng node.",
    ...(smc ? [`- [ ] ${smc}`] : []),
    `- [ ] Đối chiếu nhãn và media của ${first}/${second} theo bảng. Hai đường heartbeat nối trực tiếp giữa các cổng cùng tên, tách riêng khỏi các mạng dữ liệu.`, "",
    "| Đường nối | Node A | Node B | Kết nối |",
    "| --- | --- | --- | --- |",
    ...[first, second].map((port) => `| Heartbeat ${port} | ${port} | ${port} | Nối trực tiếp hai cổng cùng nhãn |`),
    ...(oob ? [`| Quản trị OOB | ${oob.port} · ${input.oob?.addressA} | ${oob.port} · ${input.oob?.addressB} | Mạng quản trị riêng |`] : []),
    ...(input.wanPort ? [`| WAN giám sát | ${input.wanPort} | ${input.wanPort} | Cùng segment WAN theo thiết kế mạng đã duyệt |`] : []),
    ...(input.lanPort ? [`| LAN giám sát | ${input.lanPort} | ${input.lanPort} | Cùng segment LAN theo thiết kế mạng đã duyệt |`] : []), "",
    "## Thứ tự cấu hình qua console", "",
    `1. Thực hiện \`${nodeAFile}\` trên node A, sau đó \`${nodeBFile}\` trên node B. Giữ cáp heartbeat và data rời. Nhập cùng mật khẩu HA từ kho bí mật trực tiếp trên console hai node.`,
    `2. Nối ${first} với ${first} và ${second} với ${second}. Giữ cáp data rời. Trên mỗi console chạy \`get system ha status\`. Xác nhận đúng hai thiết bị, một primary, một secondary, health OK, hai đường heartbeat hoạt động và hai node đều \`in-sync\`. Chạy \`diagnose sys ha checksum cluster\` để đối chiếu cấu hình.`,
    ...(oob ? [`   Qua console từng node, đọc lại ${oob.port} sau đồng bộ. Xác nhận hai IP OOB vẫn đúng, kiểm tra dịch vụ và nguồn quản trị được phép rồi mới nối cáp OOB. Thử truy cập riêng từng node trước khi nối cáp dữ liệu.`] : []),
    "3. Đối chiếu build của Secondary qua console riêng. Khi `override disable`, uptime có thể được xét trước priority. Xác nhận Primary hiện tại trước khi nạp cấu hình chung.",
    "4. Nếu gói review có `03-ha-cluster-baseline.cli`, nạp một lần trên primary đang hoạt động. Kiểm tra lại trạng thái và checksum sau bước này. Cấu hình interface, IP, định tuyến và policy theo thiết kế mạng đã duyệt trước khi kết nối data.",
    "5. Nối WAN/LAN tương ứng cho cả hai node. Kiểm tra link, VLAN, đường quản trị và lưu lượng theo thiết kế.",
    ...(monitor.length > 0 ? [
      `6. Trên mỗi console kiểm tra \`get system interface physical\` và trạng thái các cổng ${monitor.map((name) => `\`${name}\``).join(", ")}. Đối chiếu cổng độc lập và có trong danh sách \`set monitor ?\` của HA. Khi cặp vẫn \`in-sync\` và các link được chọn đã lên trên cả hai node, nạp \`${monitoringFile}\` trên primary. Lệnh đặt danh sách monitor theo các cổng đã chọn. Kiểm tra vai trò, health và đồng bộ lần nữa.`,
    ] : []), "",
    "## Kiểm thử tại lab trước khi bàn giao", "",
    "- [ ] Mất từng đường heartbeat. Kiểm tra cụm còn đủ hai node qua đường còn lại. Phục hồi đường vừa thử trước khi sang ca kế tiếp.",
    "- [ ] Mất node primary và mất link được giám sát là hai ca riêng. Xác nhận node còn lại đủ kết nối, ghi thời gian gián đoạn và kiểm tra các phiên cần phục hồi theo thiết kế. Nếu bật session pickup, kiểm tra bằng lưu lượng đại diện qua cụm.",
    "- [ ] Sau khi phục hồi, đối chiếu vai trò thực tế, kết nối quản trị, trạng thái link và checksum cả hai node.",
    "- [ ] Khi cần hoàn tác, cô lập data của node cần tách trước để tránh hai node cùng chuyển tiếp. Dùng console và bản sao lưu đã đối chiếu để phục hồi từng thiết bị theo kế hoạch.", "",
    "## Tài liệu chính hãng", "",
    ...fgcpSources(device, hardware), "",
  ].join("\n");
}

export function renderFortiGateHa(input: FortiGateHaInput, device: DeviceCatalogEntry, hostname: string,
  dataSubnets: readonly ParsedAddress[] = []): DeploymentOutput {
  const output: DeploymentOutput = { designReady: false, ready: false, issues: [], files: [], blocks: [] };
  const report = (path: string, message: string, pending = false) => {
    output.issues.push({ path, message, section: "interfaces", severity: "error", ...(pending ? { pending: true } : {}) });
  };
  if (!supportsFortiGateHa(device)) {
    report("deployment.kind", "Chọn model, revision và build có profile FortiGate HA trong bước Thiết bị.");
    return output;
  }
  const hardware = fgcpSelectedHardware(device, input);
  if (!hardware) {
    report("deployment.heartbeat2", "Chọn hai cổng heartbeat khác nhau, có trong hồ sơ của model hiện tại.");
    return output;
  }

  output.issues.push(...fgcpDesignIssues(input, hostname));
  for (const key of ["priorityA", "priorityB"] as const) {
    if (input[key] !== undefined && !integerInRange(input[key], 0, 255)) {
      report(`deployment.${key}`, "Priority của node phải là số nguyên từ 0 đến 255.");
    }
  }
  heartbeatPriorities(input, hardware).forEach((value, index) => {
    if (!integerInRange(value, 0, 512)) report(`deployment.heartbeatPriority${index + 1}`, "Priority của cổng heartbeat phải từ 0 đến 512.");
  });
  output.designReady = !output.issues.length;
  output.issues.push(...fgcpNodePrepIssues(input, device, hardware));
  const oob = prepareFgcpOob(input, device, hardware, dataSubnets);
  const nodePrepReady = !output.issues.length;
  const legacy = usesLegacyFgcpGuide(device);
  const primary = nodePrepReady ? fgcpPrimary(input, device, hostname) : undefined;
  if (primary) output.verifiedPrimary = primary;
  const prepared = legacy ? input.reviewed === true : input.haPrepReviewed === true;
  const available = new Set(haMonitorPorts(device, input).map(({ name }) => name));
  const monitorIssueStart = output.issues.length;
  for (const key of ["wanPort", "lanPort"] as const) {
    if (input[key] !== "" && !available.has(input[key])) {
      report(`deployment.${key}`, "Chọn cổng dữ liệu được hỗ trợ, khác cổng heartbeat, hoặc để trống.");
    }
  }
  if (input.wanPort && input.lanPort === input.wanPort && available.has(input.wanPort)) {
    report("deployment.lanPort", "Chọn hai cổng khác nhau cho WAN và LAN.");
  }
  const monitorValid = output.issues.length === monitorIssueStart;
  const hasMonitorIssue = output.issues.length > 0;
  const nodeGuidesReady = nodePrepReady && (!legacy || !hasMonitorIssue) && prepared &&
    !input.haObservation && !input.oobJoined && oob.nodesReady;
  if (output.designReady) output.previewBlocks = fgcpNodePreviews(input, hostname, device, hardware, oob.preview);
  if (!prepared && !primary && !input.oobJoined) {
    report(legacy ? "deployment.reviewed" : "deployment.haPrepReviewed", "Đối chiếu hai thiết bị mới, cùng model/build và cổng heartbeat. Chuẩn bị console, sao lưu và giữ cáp heartbeat/data rời.", true);
  }
  if (!legacy && !primary) {
    report("deployment.haObservation", "Đọc HA từ cùng console Primary sau khi cụm đã in-sync.", !input.haObservation);
  }

  const monitor = [...new Set([input.wanPort, input.lanPort].filter((name) => available.has(name)))];
  const monitorCli = ["config system ha", `    set monitor ${monitor.map((name) => `"${name}"`).join(" ")}`, "end", ""].join("\n");
  const monitorTitle = "FGCP · Giám sát link sau khi cụm đồng bộ và các link đã lên";
  if (monitor.length > 0 && monitorValid) {
    output.previewBlocks?.push({ file: monitoringFile, title: monitorTitle, cli: monitorCli,
      detail: "Nạp trên Primary sau khi các cổng đã lên ở cả hai node và cụm đã đồng bộ." });
  }
  if (!legacy && primary && !hasMonitorIssue && monitor.length > 0 && input.reviewed !== true) {
    report("deployment.reviewed", "Xác nhận cổng độc lập, có trong danh sách set monitor ? và đã Up trên cả hai node.", true);
  }
  output.files.push({
    name: preflightFilename,
      text: [...new Set([...fgcpPrepChecks(device, hardware, oob.plan?.port), ...fgcpReadCommands(device.hardwareRevision), "diagnose sys ha checksum cluster"]),
      ...monitor.map((name) => `diagnose hardware deviceinfo nic ${name}`), ""].join("\n"),
    detail: "Chạy qua console trên từng node trước khi cấu hình.",
  });
  output.ready = legacy ? !output.issues.length : Boolean(primary);
  if (nodeGuidesReady) {
    output.files.push(
      { name: nodeAFile, text: fgcpNodeGuide("A", hostname, input, device, hardware, oob.plan), detail: `Mở hướng dẫn và thực hiện qua console của ${hostname}.` },
      { name: nodeBFile, text: fgcpNodeGuide("B", input.peerHostname, input, device, hardware, oob.plan), detail: `Mở hướng dẫn và thực hiện qua console của ${input.peerHostname}.` },
    );
  }
  if (output.ready && !hasMonitorIssue && monitor.length > 0 && (legacy || input.reviewed === true)) {
    output.files.push({ name: monitoringFile, text: monitorCli,
      detail: `Nạp trên Primary${primary ? ` ${primary.name}` : ""} sau khi các cổng được chọn đã lên ở cả hai node và cụm đã đồng bộ.` });
    output.blocks.push({ title: monitorTitle, cli: monitorCli });
  }
  output.issues.push(...oob.issues);
  output.files.push({ name: "review-checklist.md", text: checklist(
    validHostname(hostname) ? hostname : "Chờ hostname A",
    { ...input, peerHostname: validHostname(input.peerHostname) ? input.peerHostname : "Chờ hostname B",
      groupName: /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(input.groupName) ? input.groupName : "Chờ tên nhóm",
      groupId: integerInRange(input.groupId, 0, 1023) ? input.groupId : "Chờ group ID",
      priorityA: integerInRange(input.priorityA ?? "", 0, 255) ? input.priorityA : undefined,
      priorityB: integerInRange(input.priorityB ?? "", 0, 255) ? input.priorityB : undefined,
      wanPort: available.has(input.wanPort) ? input.wanPort : "", lanPort: available.has(input.lanPort) ? input.lanPort : "" }, monitor, device, hardware, primary?.name, oob.plan,
  ) + (output.issues.length ? ["", "## Mục cần hoàn thành trong wizard", "", ...output.issues.map(({ message }) => `- [ ] ${message}`), ""].join("\n") : ""),
    detail: "Bảng đấu cáp, thứ tự nạp và kiểm thử failover." });
  return output;
}
