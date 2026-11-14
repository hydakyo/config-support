import { prepareBaseline } from "./baseline.ts";
import { findDevice } from "./catalog.ts";
import { checklist } from "./checklist.ts";
import { factoryFilename, factoryForTarget, fortilinkNtpCleanup, guidableLan, lanSwitchesToDelete, matchesObservedLan, normalizeObservedLan,
  observedMembershipBlockers, prepareFactoryCleanup } from "./factory.ts";
import { fortios as renderer } from "./fortios.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, ExportFile, Issue, ProjectInput } from "./model.ts";
import type { SwitchChoices } from "./platform.ts";
import { cleanupFilename, physicalPortsUsed, preflightCommands, preflightFilename } from "./preflight.ts";
import { internalStandard } from "./profiles.ts";
import { findAdapter } from "./platforms/index.ts";
import { validateInterfaces, validHostname } from "./validator.ts";

export interface Generation {
  device?: DeviceCatalogEntry;
  baselineItems: BaselineItem[];
  issues: Issue[];
  blocks: Block[];
  files: ExportFile[];
  fortilinkPorts: string[];
  lanPorts: string[];
  ztpPorts: string[];
  checkDhcpPorts: string[];
  factoryKey: string;
  usedPhysicalPorts: string[];
  restoredPortReview?: { key: string; pending: boolean };
  switching?: SwitchChoices;
}

export function generate(input: ProjectInput): Generation {
  const device = findDevice(input.device);
  const result: Generation = { device, baselineItems: [], issues: [], blocks: [], files: [], fortilinkPorts: [], lanPorts: [], ztpPorts: [], checkDhcpPorts: [], factoryKey: "", usedPhysicalPorts: [] };
  const { issues, blocks, files } = result;
  const { hostname, model, version, build } = input.device;
  const adapter = device && findAdapter(device);
  const fortios = device?.fortios;
  const hostnameValid = validHostname(hostname);
  if (!device || (!fortios && !adapter)) {
    issues.push(input.device.vendor === "fortinet" && ["FG-90G", "FG-91G"].includes(model)
      ? { path: "device.hardwareRevision", message: "Chọn đúng revision phần cứng và firmware đã đối chiếu bằng get hardware status.", severity: "error", section: "device" }
      : { path: "device.build", message: "Tổ hợp vendor, model, firmware và build chưa có renderer được xác minh.", severity: "error", section: "device" });
  }
  if (!hostnameValid) issues.push({ path: "device.hostname", message: "Nhập hostname 1–24 ký tự ASCII. Dùng chữ, số và gạch ngang ở giữa.", severity: "error", section: "device" });
  if (device && adapter) {
    if (!hostnameValid) return result;
    const output = adapter.generate(input, device);
    issues.push(...output.issues);
    if (output.switching) result.switching = output.switching;
    result.baselineItems = output.controls ?? [];
    blocks.push(...output.blocks);
    for (const name of [factoryFilename, "01-baseline.cli", "02-interfaces.cli"] as const) {
      const selected = output.blocks.filter((block) => (block.file ?? "01-baseline.cli") === name);
      if (selected.length) files.push({ name, text: selected.map(({ cli }) => cli.trimEnd()).join("\n\n") + "\n" });
    }
    if (output.preflight.length) files.push({ name: preflightFilename, text: output.preflight.join("\n") + "\n" });
    const text = [
      "# Checklist review cấu hình thiết bị", "",
      `- Thiết bị: ${device.product} · ${device.os ?? device.vendor} ${device.version}${device.build ? ` build ${device.build}` : ""}`,
      `- Hostname: ${hostname}`,
      "- Phạm vi: thiết bị mới. Tệp chỉ dùng để review, chưa xác nhận trên thiết bị.", "",
      "## Trước khi áp dụng", "",
      "- [ ] Đối chiếu model, OS và cấu hình xuất xưởng. Chuẩn bị console và bản sao lưu.",
      ...output.checks.map((check) => `- [ ] ${check}`), "",
      ...(output.controls?.length ? [
        "## Bằng chứng theo kiểm soát", "",
        ...output.controls.map(({ code, label, criterion, evidence }) => `- [ ] **${code} · ${label}**. ${criterion} ${evidence}`), "",
      ] : []),
      "## Kết quả kiểm tra đầu vào", "",
      ...issues.map((issue) => `- ${issue.message}`), "",
      "## Tài liệu chính hãng", "",
      ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
    ].join("\n");
    files.push({ name: "review-checklist.md", text });
    return result;
  }
  if (!device || !fortios) return result;
  const { profile, items, values, issues: baselineIssues } = prepareBaseline(input, true, hostnameValid, fortios.logStorage);
  issues.push(...baselineIssues);
  const exactSource = (url: string) => url.replace("/7.6.7/", `/${version}/`);
  result.baselineItems = items.map((item) => item.url ? { ...item, url: exactSource(item.url) } : item);

  const validated = validateInterfaces(input, device);
  issues.push(...validated.issues);
  const targets = physicalPortsUsed(validated.interfaces);
  result.usedPhysicalPorts = targets;
  result.lanPorts = targets.filter((port) => fortios.lanCandidates.includes(port));
  const members = validated.interfaces.flatMap((entry) => entry.kind === "aggregate" ? entry.members : []);
  result.ztpPorts = members.filter((port) => fortios.ztpPorts.includes(port)).sort();
  result.checkDhcpPorts = members.filter((port) => fortios.checkDhcpPorts?.includes(port)).sort();
  result.factoryKey = [hostname, model, version, build, device.hardwareRevision, targets.join(","),
    result.ztpPorts.join(","), result.checkDhcpPorts.join(",")].join("/");
  const factoryInput = factoryForTarget(input.factory, result.factoryKey);
  const vm = device.cloudProvider ? "public" : device.hypervisor ? "private" : undefined;
  const evidence = vm ? undefined : input.fortiEvidence;
  const fortilinkPorts = targets.filter((port) => fortios.fortilinkCandidates.includes(port));
  result.fortilinkPorts = fortilinkPorts;
  const confirmation = input.fortilink?.ports === fortilinkPorts.join(",") &&
    (!input.fortilink.fromShow || input.fortilink.targetKey === result.factoryKey) ? input.fortilink : undefined;
  const inputNtp = fortilinkNtpCleanup(evidence?.ntp);
  const factory = prepareFactoryCleanup(vm ? undefined : factoryInput, targets, result.lanPorts, result.ztpPorts, result.checkDhcpPorts,
    device, evidence, confirmation?.mode === "delete");
  issues.push(...factory.issues);
  for (const { name, members } of observedMembershipBlockers(evidence, targets, fortilinkPorts, device.ports, false)) {
    issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
      message: `Kết quả show cho thấy ${members.join(', ')} đang thuộc ${name}. Xử lý qua console rồi dán lại bảng tương ứng.` });
  }
  if (input.restoreNeedsPortReview && !vm && (targets.length || input.factory)) {
    const key = JSON.stringify([result.factoryKey, input.physical, input.aggregates, input.vlans, input.factory,
      input.fortilink, input.restoredFortilink, input.restoredLan, evidence]);
    const pending = input.restoredPortReviewKey !== key;
    result.restoredPortReview = { key, pending };
    if (pending) issues.push({ path: "restore.portReview", section: "interfaces", severity: "error",
      message: "Đối chiếu lại cổng và các phụ thuộc trong Interfaces sau khi mở bản nháp." });
  }
  const effectiveEvidence = evidence ?? (!vm && input.restoreNeedsPortReview
    ? { lan: input.restoredLan, fortilink: input.restoredFortilink } : undefined);
  const lanSightings = guidableLan(effectiveEvidence, targets);
  const reviewedLan = factoryInput?.lanMode === "observed" && factoryInput.confirmed === true &&
    JSON.stringify(normalizeObservedLan(factoryInput.observedLan)) === JSON.stringify(normalizeObservedLan(lanSightings));
  const manualLan = Boolean(evidence) && lanSightings.length === 1 && (factoryInput?.lanMode === 'release' || factoryInput?.lanMode === 'delete') &&
    matchesObservedLan(factoryInput, lanSightings[0]);
  const unresolvedLan = lanSightings.length > 0 && !reviewedLan && !manualLan;
  if (unresolvedLan) issues.push({ path: "restore.lan", section: "interfaces", severity: "error",
    message: "Cần xử lý hoặc xác minh lại LAN switch. Dán lại cả hai bảng LAN cho các cổng hiện được chọn." });
  const observedFortilink = effectiveEvidence?.fortilink;
  const observedFortilinkMembers = observedFortilink?.members ?? [];
  const compatibleFortilinkMembers = observedFortilinkMembers.every((name) => device.ports.some((port) => port.name === name && port.lacp));
  const confirmedFortilinkMembers = confirmation?.members.split(/[ ,]+/).filter(Boolean) ?? [];
  const matchesFortilinkObservation = confirmedFortilinkMembers.length === observedFortilinkMembers.length &&
    observedFortilinkMembers.every((name) => confirmedFortilinkMembers.includes(name));
  const unresolvedFortilinkPorts = observedFortilinkMembers.filter((name) => targets.includes(name) &&
    (!observedFortilink?.active || !compatibleFortilinkMembers || !fortios.fortilinkCandidates.includes(name) ||
      confirmation?.mode === "free" || !matchesFortilinkObservation));
  if (unresolvedFortilinkPorts.length) issues.push({ path: "restore.fortilink", section: "interfaces", severity: "error",
    message: `Kết quả show cho thấy ${unresolvedFortilinkPorts.join(", ")} vẫn thuộc FortiLink. Đối chiếu cách giải phóng cổng hoặc xử lý qua console và dán lại kết quả show system interface fortilink.` });
  const ociStatic = device.cloudProvider === "OCI" && validated.interfaces.some(({ address }) => Boolean(address));
  if (vm && targets.length > 0 && input.platform?.virtualPortsReviewed !== (ociStatic ? "staticReady" : "yes")) {
    issues.push({ path: "platform.virtualPortsReviewed", section: "interfaces", severity: "error",
      message: ociStatic
        ? "Xác nhận private IP/subnet và MAC khớp vNIC OCI, port2 mới hoặc đã ở mode static, và đã kiểm tra phụ thuộc định tuyến."
        : device.cloudProvider
        ? `Xác nhận port2 đã tồn tại. Đối chiếu MAC, subnet và vai trò của vNIC trên ${device.cloudProvider} trước khi xuất alias.`
        : "Đối chiếu MAC, vai trò, tham chiếu và mạng ảo của từng vNIC được chọn. Nếu có VLAN, xác nhận mạng ảo chuyển tiếp tag đến VM." });
  }
  const deletedInterfaces = [...lanSwitchesToDelete(factoryInput, targets), ...(confirmation?.mode === 'delete' ? ['fortilink'] : [])];
  const observedNtp = evidence?.ntp;
  const unresolvedNtp = deletedInterfaces.some((name) => name !== 'fortilink' &&
    (observedNtp?.listen.includes(name) || observedNtp?.clientEgress.includes(name)));
  if (unresolvedNtp) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
    message: 'LAN switch sẽ xóa đang được NTP tham chiếu. Xử lý liên kết NTP trên thiết bị rồi dán lại kết quả show system ntp.' });
  let releasePorts: string[] = [];
  let deleteFortiLink = false;
  let blocked = false;
  if (fortilinkPorts.length) {
    let path = "fortilink";
    let message = "Xác nhận trạng thái FortiLink tại bước Interfaces trước khi xuất cấu hình mạng.";
    if (confirmation?.mode === "release" || confirmation?.mode === "delete") {
      const members = confirmation.members.trim().split(/[ ,]+/);
      const allowed = new Set(device.ports.filter((port) => port.lacp).map((port) => port.name));
      if (observedFortilink === null || (observedFortilink && (!observedFortilink.active || !matchesFortilinkObservation))) {
        path = 'fortilink.members';
        message = 'Danh sách member hoặc trạng thái FortiLink không khớp kết quả show. Đọc lại kết quả và chọn đúng cách xử lý.';
        blocked = true;
      } else if (/[\r\n]/.test(confirmation.members) || members.some((port) => !allowed.has(port)) ||
        new Set(members).size !== members.length || !members.some((port) => fortilinkPorts.includes(port))) {
        path = "fortilink.members";
        message = `Nhập đầy đủ danh sách member FortiLink hiện tại, không trùng, gồm ít nhất một cổng cần dùng (${fortilinkPorts.join(", ")}).`;
        blocked = true;
      } else {
        releasePorts = fortilinkPorts.filter((port) => members.includes(port));
        const switchMembers = factory.plan?.lanMembers;
        if (switchMembers && members.some((port) => switchMembers.includes(port))) {
          path = "fortilink.members";
          message = "Danh sách LAN và FortiLink có cổng trùng. Đối chiếu lại membership trên thiết bị.";
          blocked = true;
        } else if (factory.plan?.clearZtp.some((port) => members.includes(port))) {
          path = "fortilink.members";
          message = "Một cổng vừa được xác nhận dùng DHCP client vừa được nhập là member FortiLink. Đối chiếu lại trạng thái cổng.";
          blocked = true;
        } else if (members.some((port) => targets.includes(port) && !releasePorts.includes(port))) {
          path = "fortilink.members";
          message = "Một member FortiLink khác cũng được dùng trong thiết kế. Giải phóng cổng đó theo thiết kế trước rồi kiểm tra lại danh sách member.";
          blocked = true;
        } else if (confirmation.mode === "release" && members.length === releasePorts.length) {
          message = "Thiết kế dùng hết member FortiLink. Chọn dọn FortiLink xuất xưởng và xác nhận các phụ thuộc trước khi xuất.";
          blocked = true;
        } else if (confirmation.mode === "release" && confirmation.fromShow && confirmation.confirmed !== true) {
          path = "fortilink.confirmed";
          message = "Xác nhận FortiLink xuất xưởng chưa được sử dụng trước khi xuất lệnh tháo member.";
          blocked = true;
        } else if (confirmation.mode === "delete") {
          if (members.length !== releasePorts.length || confirmation.targetKey !== result.factoryKey || confirmation.confirmed !== true) {
            path = members.length === releasePorts.length ? "fortilink.confirmed" : "fortilink";
            message = "Chỉ dọn FortiLink khi dùng hết member đã đối chiếu và đã kiểm tra DHCP server, NTP cùng các tham chiếu.";
            blocked = true;
          } else if (evidence?.fortilink && (!evidence.dhcp || inputNtp === 'unknown')) {
            path = 'fortiDiscovery';
            message = 'Đọc đủ bảng DHCP server và NTP trước khi dọn FortiLink theo kết quả show.';
            blocked = true;
          } else if (inputNtp === 'manual' || (inputNtp === 'disable' && confirmation.disableNtp !== true) ||
            (inputNtp === 'none' && confirmation.disableNtp === true)) {
            path = 'fortiDiscovery';
            message = 'Đối chiếu và xử lý tham chiếu NTP trước khi xóa FortiLink. Chỉ tắt NTP server khi FortiLink là interface lắng nghe duy nhất.';
            blocked = true;
          } else {
            deleteFortiLink = true;
          }
        }
      }
    } else {
      const observedFree = observedFortilink === null || (observedFortilink && !observedFortilinkMembers.some((name) => fortilinkPorts.includes(name)));
      blocked = confirmation?.mode !== "free" && !observedFree;
    }
    if (blocked) issues.push({ path, message, severity: "error", section: "interfaces" });
  }
  if (!hostnameValid || !profile) return result;
  if (values) {
    const baselineBlocks = renderer.baseline(values, fortios.logStorage);
    blocks.push(...baselineBlocks);
    files.push({ name: "01-baseline.cli", text: baselineBlocks.map(({ cli }) => cli).join("\n") });
  }
  const invalidNetwork = validated.issues.some(({ severity }) => severity === "error");
  const readyInterfaces = blocked || issues.some(({ section, severity }) => section === "interfaces" && severity === "error")
    ? [] : validated.interfaces;
  const hasCleanup = readyInterfaces.length > 0 && releasePorts.length > 0;
  const hasFactoryCleanup = Boolean(factory.plan && !invalidNetwork && !blocked &&
    !issues.some(({ section, severity }) => section === 'interfaces' && severity === 'error'));
  if (hasFactoryCleanup && factory.plan) {
    const cli = renderer.factoryCleanup(factory.plan);
    blocks.push({ title: "Dọn cấu hình xuất xưởng", cli });
    files.push({ name: factoryFilename, text: cli });
  }
  if (hasCleanup) {
    const cli = deleteFortiLink ? renderer.deleteFortiLink(confirmation?.disableNtp === true) : renderer.releaseFortiLink(releasePorts);
    blocks.push({ title: "Dọn mặc định · Giải phóng FortiLink", cli });
    files.push({ name: cleanupFilename, text: cli });
  }
  if (readyInterfaces.length) {
    const cli = renderer.interfaces(readyInterfaces);
    blocks.push({ title: "Interfaces · config system interface", cli });
    files.push({ name: "02-interfaces.cli", text: cli });
  }
  files.push({
    name: "review-checklist.md",
    text: checklist({
      device, hostname, profile: `${profile.label} · ${internalStandard.id} v${internalStandard.version} · ${internalStandard.state}`, baselineItems: result.baselineItems, issues,
      hasBaseline: Boolean(values), interfaces: readyInterfaces, skippedPorts: validated.skippedPorts, hasCleanup, hasFactoryCleanup, deleteFortiLink,
      networkRequested: Boolean(input.physical.length || input.aggregates.length || input.vlans.length),
    }),
  });
  files.push({ name: preflightFilename, text: preflightCommands(validated.interfaces,
    !vm && (Boolean(input.factory || result.restoredPortReview) || result.lanPorts.length > 0),
    fortilinkPorts.length > 0 || Boolean(result.restoredPortReview), Boolean(device.hardwareRevision), vm) });
  return result;
}
