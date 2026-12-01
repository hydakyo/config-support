import { fortiSyslogFilename, fortiSyslogPreflight, prepareBaseline } from "./baseline.ts";
import { addFortiAdminCertificate, type FortiAdminCertReview } from "./fortiAdminCertificate.ts";
import { findDevice } from "./catalog.ts";
import { checklist, dnsTlsBaselineDetail } from "./checklist.ts";
import { canAutoDeleteFortiLink, canAutoDeleteLan, cleanupReferenceTargets, dhcpInterfaceRefConflict, factoryFilename, factoryForTarget, fortilinkNtpCleanup, guidableLan, lanSwitchesToDelete, matchesObservedLan, normalizeObservedLan,
  observedDhcpForDeletion, observedMembershipBlockers, planObservedCleanup, prepareFactoryCleanup, prepareObservedPortSelections, reviewCleanupReferences,
  reviewLacpMemberAddresses, reviewLacpReferences, type LacpMemberAddressReview } from "./factory.ts";
import { fortios as renderer } from "./fortios.ts";
import { fortiRefcountCommands } from "./fortiRefcount.ts";
import { fortiManagedSwitchCommand } from "./fortiShowParser.ts";
import type { FortiPrimaryTarget } from "./fortiPrimaryCapture.ts";
import { generateDeployment } from "./generateDeployment.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, ExportFile, Issue, PreviewBlock, ProjectInput } from "./model.ts";
import type { SwitchChoices } from "./platform.ts";
import { cleanupFilename, physicalPortsUsed, preflightCommands, preflightFilename } from "./preflight.ts";
import { internalStandard } from "./profiles.ts";
import { findAdapter } from "./platforms/index.ts";
import type { SanZoningReview } from "./sanZoningObservation.ts";
import type { SrxClusterFactoryReview, SrxRethLink } from "./srxCluster.ts";
import { validateInterfaces, validHostname } from "./validator.ts";

export interface Generation {
  device?: DeviceCatalogEntry;
  baselineItems: BaselineItem[];
  issues: Issue[];
  blocks: Block[];
  previewBlocks: PreviewBlock[];
  files: ExportFile[];
  fortilinkPorts: string[];
  lanPorts: string[];
  ztpPorts: string[];
  checkDhcpPorts: string[];
  memberAddresses?: LacpMemberAddressReview;
  factoryKey: string;
  usedPhysicalPorts: string[];
  lacpMembers?: string[];
  restoredPortReview?: { key: string; pending: boolean };
  switching?: SwitchChoices;
  sanZoningReview?: SanZoningReview;
  srxRethLinks?: readonly SrxRethLink[];
  srxClusterFactoryReview?: SrxClusterFactoryReview;
  fortiAdminCert?: FortiAdminCertReview;
  verifiedFortiPrimary?: FortiPrimaryTarget;
}

type FortiHaNetwork = {
  device: DeviceCatalogEntry; primarySerial: string; lacpSecondary?: "enable" | "disable";
};

export function generate(input: ProjectInput, haNetwork?: FortiHaNetwork): Generation {
  return generateProject(input, haNetwork, true);
}

function generateProject(input: ProjectInput, haNetwork: FortiHaNetwork | undefined, suggestCleanup: boolean): Generation {
  const device = haNetwork?.device ?? findDevice(input.device);
  const result: Generation = { device, baselineItems: [], issues: [], blocks: [], previewBlocks: [], files: [], fortilinkPorts: [], lanPorts: [], ztpPorts: [], checkDhcpPorts: [], factoryKey: "", usedPhysicalPorts: [] };
  const { issues, blocks, files, previewBlocks } = result;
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
  if (input.deployment !== undefined) return generateDeployment(input, result);
  if (device && adapter) {
    if (!hostnameValid) return result;
    const output = adapter.generate(input, device);
    issues.push(...output.issues);
    if (output.switching) result.switching = output.switching;
    if (output.sanZoningReview) result.sanZoningReview = output.sanZoningReview;
    result.baselineItems = output.controls ?? [];
    blocks.push(...output.blocks);
    previewBlocks.push(...output.previewBlocks ?? []);
    for (const name of [factoryFilename, "01-baseline.cli", "02-interfaces.cli"] as const) {
      const selected = output.blocks.filter((block) => (block.file ?? "01-baseline.cli") === name);
      if (selected.length) {
        const detail = selected.map((block) => block.detail).filter(Boolean).join(" ");
        files.push({ name, text: selected.map(({ cli }) => cli.trimEnd()).join("\n\n") + "\n", ...(detail && { detail }) });
      }
    }
    files.push(...output.files ?? []);
    if (output.preflight.length) files.push({ name: preflightFilename, text: output.preflight.join("\n") + "\n" });
    const text = [
      "# Checklist review cấu hình thiết bị", "",
      `- Thiết bị: ${device.product} · ${device.os ?? device.vendor} ${device.version}${device.build ? ` build ${device.build}` : ""}`,
      `- Hostname: ${hostname}`,
      "- Phạm vi: thiết bị mới. Tệp chỉ dùng để review, chưa xác nhận trên thiết bị.", "",
      "## Trước khi áp dụng", "",
      "- [ ] Đối chiếu model, OS và cấu hình xuất xưởng. Chuẩn bị console và bản sao lưu.",
      "- [ ] Review baseline khuyến nghị theo thiết kế của thiết bị và kiểm tra các giá trị đã nhập.",
      ...output.checks.map((check) => `- [ ] ${check}`), "",
      ...(output.controls?.length ? [
        "## Khuyến nghị và cách kiểm tra", "",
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
  const { profile, items, values, syslog, syslogPreview, issues: baselineIssues } = prepareBaseline(input, true, hostnameValid, fortios.logStorage);
  issues.push(...baselineIssues);
  const exactSource = (url: string) => url.replace("/7.6.7/", `/${version}/`);
  result.baselineItems = items.map((item) => item.url ? { ...item, url: exactSource(item.url) } : item);

  const validated = validateInterfaces(input, device);
  issues.push(...validated.issues);
  const targets = physicalPortsUsed(validated.interfaces);
  result.usedPhysicalPorts = targets;
  result.lanPorts = targets.filter((port) => fortios.lanCandidates.includes(port));
  const members = validated.interfaces.flatMap((entry) => entry.kind === "aggregate" ? entry.members : []);
  result.lacpMembers = members;
  const vm = device.cloudProvider ? "public" : device.hypervisor ? "private" : undefined;
  const sourceChanged = !vm && input.fortiEvidence?.sourceChanged;
  const evidence = vm || sourceChanged ? undefined : input.fortiEvidence;
  if (sourceChanged) issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error",
    message: "Dữ liệu cổng FortiGate cần đối chiếu lại. Đọc get system status cùng các bảng show được yêu cầu để cập nhật CLI." });
  const memberAddresses = reviewLacpMemberAddresses(members, device, evidence);
  result.memberAddresses = memberAddresses;
  result.ztpPorts = memberAddresses.ztpPorts;
  result.checkDhcpPorts = memberAddresses.checkDhcpPorts;
  const catalogZtpPorts = members.filter((port) => fortios.ztpPorts.includes(port)).sort();
  const catalogDhcpPorts = members.filter((port) => fortios.checkDhcpPorts?.includes(port)).sort();
  result.factoryKey = [hostname, model, version, build, device.hardwareRevision, targets.join(","),
    [...members].sort().join(","), catalogZtpPorts.join(","), catalogDhcpPorts.join(","), ...(haNetwork ? [haNetwork.primarySerial] : [])].join("/");
  const factoryInput = factoryForTarget(input.factory, result.factoryKey);
  const membershipEvidence = evidence ?? (!vm && input.restoreNeedsPortReview
    ? { lan: input.restoredLan, fortilink: input.restoredFortilink } : undefined);
  const fortilinkPorts = targets.filter((port) => fortios.fortilinkCandidates.includes(port));
  result.fortilinkPorts = fortilinkPorts;
  const confirmation = input.fortilink?.ports === fortilinkPorts.join(",") &&
    (!input.fortilink.fromShow || input.fortilink.targetKey === result.factoryKey) ? input.fortilink : undefined;
  const inputNtp = fortilinkNtpCleanup(evidence?.ntp);
  const autoDeleteLink = confirmation?.mode === "delete" && canAutoDeleteFortiLink(evidence) &&
    Boolean(confirmation.disableNtp) === (inputNtp === "disable");
  const factory = prepareFactoryCleanup(vm ? undefined : factoryInput, targets, result.lanPorts, memberAddresses,
    device, evidence, confirmation?.mode === "delete");
  issues.push(...factory.issues);
  const { custom: customMembership, defaultFortilink: unsupportedFortilink } =
    observedMembershipBlockers(membershipEvidence, targets, fortilinkPorts, device.ports);
  for (const { name, members } of customMembership) {
    issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
      message: `Kết quả show cho thấy ${members.join(', ')} đang thuộc ${name}. Xử lý qua console rồi dán lại bảng tương ứng.` });
  }
  if (input.restoreNeedsPortReview && !vm && (targets.length || input.factory)) {
    const key = JSON.stringify([result.factoryKey, input.physical, input.aggregates, input.vlans, input.factory,
      input.fortilink, input.restoredFortilink, input.restoredLan, evidence]);
    const pending = input.restoredPortReviewKey !== key;
    result.restoredPortReview = { key, pending };
    if (pending) issues.push({ path: "restore.portReview", section: "interfaces", severity: "error",
      message: "Đối chiếu lại cổng và các phụ thuộc trong Interfaces trước khi xuất.", pending: true });
  }
  const lanSightings = guidableLan(membershipEvidence, targets);
  const plannedLan = factoryInput?.lanMode === "observed" &&
    JSON.stringify(normalizeObservedLan(factoryInput.observedLan)) === JSON.stringify(normalizeObservedLan(lanSightings));
  const manualLan = Boolean(evidence) && lanSightings.length === 1 && (factoryInput?.lanMode === 'release' || factoryInput?.lanMode === 'delete') &&
    matchesObservedLan(factoryInput, lanSightings[0]);
  const unresolvedLan = lanSightings.length > 0 && !plannedLan && !manualLan;
  if (unresolvedLan) issues.push({ path: "restore.lan", section: "interfaces", severity: "error",
    message: evidence?.lan?.length ? "Đã thấy cổng thuộc LAN switch. Chuẩn bị thao tác tháo đúng member hoặc xử lý qua console rồi đọc lại."
      : "Dán lại bảng LAN để đối chiếu membership các cổng hiện được chọn.", pending: true });
  const observedFortilink = membershipEvidence?.fortilink;
  const observedFortilinkMembers = observedFortilink?.members ?? [];
  const knownFortilinkMembers = observedFortilink?.members ?? input.fortiEvidence?.fortilink?.members ?? [];
  const reuseWholeFortiLink = knownFortilinkMembers.length > 0 && knownFortilinkMembers.every((name) => fortilinkPorts.includes(name));
  const confirmedFortilinkMembers = confirmation?.members.split(/[ ,]+/).filter(Boolean) ?? [];
  const matchesFortilinkObservation = confirmedFortilinkMembers.length === observedFortilinkMembers.length &&
    observedFortilinkMembers.every((name) => confirmedFortilinkMembers.includes(name));
  const unresolvedFortilinkPorts = observedFortilinkMembers.filter((name) => targets.includes(name) &&
    (unsupportedFortilink.includes(name) ||
      confirmation?.mode === "free" || !matchesFortilinkObservation));
  if (unresolvedFortilinkPorts.length) issues.push({ path: "restore.fortilink", section: "interfaces", severity: "error",
    message: `Kết quả show cho thấy ${unresolvedFortilinkPorts.join(", ")} vẫn thuộc FortiLink. ${
      reuseWholeFortiLink && !unsupportedFortilink.length
        ? "Đọc đủ bảng interface, FortiSwitch, DHCP, NTP và refcnt để hiện CLI dọn trước khi tạo LACP."
        : "Chuẩn bị thao tác giải phóng đúng cổng hoặc cập nhật kết quả sau khi xử lý qua console."}`,
    ...(!confirmation && !unsupportedFortilink.length ? { pending: true } : {}) });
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
  const deletedAddresses = (factoryInput?.addressNames ?? '').split(/[ ,]+/).filter(Boolean);
  issues.push(...reviewCleanupReferences(evidence, deletedInterfaces, factory.proposedPlan, deletedAddresses,
    inputNtp === 'disable' && confirmation?.mode === 'delete' && confirmation.disableNtp === true));
  const occupiedNames = new Set([...(evidence?.interfaceNames ?? []), ...(evidence?.otherMembership ?? []).map(({ name }) => name),
    ...(evidence?.interfaceParents ?? []).map(({ name }) => name)]);
  for (const entry of validated.interfaces) {
    if (entry.kind !== 'physical' && occupiedNames.has(entry.name)) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
      message: `Tên ${entry.name} đã có trong kết quả show system interface. Đổi tên trong thiết kế hoặc xác minh lại trên thiết bị.` });
  }
  const pendingDhcp = observedDhcpForDeletion(evidence, members).filter(({ id }) => !factory.proposedPlan?.dhcp.includes(id));
  if (pendingDhcp.length) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
    message: `DHCP server ${pendingDhcp.map(({ id, interface: name }) => `${id} (${name})`).join(', ')} còn gắn với cổng LACP. Chọn dọn đúng ID và xác nhận trước khi xuất.`, pending: true });
  if (confirmation?.mode === 'delete' && !evidence?.hasDhcpTable &&
    observedDhcpForDeletion(evidence, ['fortilink']).some(({ id }) => !factory.proposedPlan?.dhcp.includes(id))) {
    issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
      message: 'Đọc đầy đủ bảng DHCP hoặc chọn đúng ID DHCP đã thấy trên FortiLink trước khi xóa interface.' });
  }
  for (const { name, parent } of evidence?.interfaceParents ?? []) {
    if (deletedInterfaces.includes(parent) || members.includes(parent)) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
      message: `Interface ${name} đang dùng ${parent} làm parent. Xử lý interface phụ thuộc rồi dán lại kết quả show system interface.` });
  }
  const observedNtp = evidence?.ntp;
  const unresolvedNtp = deletedInterfaces.some((name) => name !== 'fortilink' &&
    (observedNtp?.listen.includes(name) || observedNtp?.clientEgress.includes(name)));
  if (unresolvedNtp) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
    message: 'LAN switch sẽ xóa đang được NTP tham chiếu. Xử lý liên kết NTP trên thiết bị rồi dán lại kết quả show system ntp.' });
  const ntpMemberPorts = members.filter((name) => observedNtp?.listen.includes(name) || observedNtp?.clientEgress.includes(name));
  if (ntpMemberPorts.length) issues.push({ path: 'fortiDiscovery', section: 'interfaces', severity: 'error',
    message: `NTP đang tham chiếu cổng LACP ${ntpMemberPorts.join(', ')}. Xử lý liên kết NTP rồi dán lại kết quả show system ntp.` });
  let releasePorts: string[] = [];
  let deleteFortiLink = false;
  let blocked = false;
  if (fortilinkPorts.length && !unresolvedFortilinkPorts.length) {
    let path = "fortilink";
    let message = "Xác nhận trạng thái FortiLink tại bước Interfaces trước khi xuất cấu hình mạng.";
    if (confirmation?.mode === "release" || confirmation?.mode === "delete") {
      const members = confirmation.members.trim().split(/[ ,]+/);
      const allowed = new Set(device.ports.filter((port) => port.lacp).map((port) => port.name));
      if (evidence?.hasManagedFortiSwitches) {
        path = 'fortiDiscovery';
        message = 'FortiGate còn FortiSwitch đã khai báo. Giữ FortiLink và chọn cổng khác cho thiết kế này.';
        blocked = true;
      } else if (evidence?.otherMembership?.some(({ source, name }) => source === 'interface' && name === 'fortilink') ||
        observedFortilink === null || (observedFortilink && (!observedFortilink.active || !matchesFortilinkObservation))) {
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
        const switchMembers = factory.proposedPlan?.lanMembers;
        if (switchMembers && members.some((port) => switchMembers.includes(port))) {
          path = "fortilink.members";
          message = "Danh sách LAN và FortiLink có cổng trùng. Đối chiếu lại membership trên thiết bị.";
          blocked = true;
        } else if (factory.proposedPlan?.clearZtp.some((port) => members.includes(port))) {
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
        } else if (confirmation.mode === "release" && observedFortilink?.minLinks && members.length - releasePorts.length < observedFortilink.minLinks) {
          path = "fortiDiscovery";
          message = `FortiLink đang đặt min-links ${observedFortilink.minLinks}. Giữ thêm member hoặc chỉnh min-links theo thiết kế rồi đọc lại FortiLink.`;
          blocked = true;
        } else if (confirmation.mode === "release" && confirmation.fromShow && confirmation.confirmed !== true) {
          path = "fortilink.confirmed";
          message = "Xác nhận FortiLink xuất xưởng chưa được sử dụng trước khi xuất lệnh tháo member.";
          blocked = true;
        } else if (confirmation.mode === "delete") {
          if (evidence?.fortilink?.hasCustomAccess) {
            path = 'fortiDiscovery';
            message = 'FortiLink đang bật quyền truy cập ngoài mặc định. Kiểm tra đường quản trị, xử lý qua console rồi đọc lại bảng interface.';
            blocked = true;
          } else if (confirmation.autoDelete && !autoDeleteLink) {
            path = 'fortiDiscovery';
            message = 'Đọc lại bảng interface, FortiSwitch, DHCP, NTP và refcnt khi dữ liệu dọn FortiLink tự động đã thay đổi hoặc còn thiếu.';
            blocked = true;
          } else if (dhcpInterfaceRefConflict(evidence, 'fortilink')) {
            path = 'fortiReferences';
            message = 'Bảng DHCP và refcnt của FortiLink không khớp. Đọc lại hai kết quả từ cùng console.';
            blocked = true;
          } else if (members.length !== releasePorts.length || confirmation.targetKey !== result.factoryKey || confirmation.confirmed !== true) {
            path = members.length === releasePorts.length ? "fortilink.confirmed" : "fortilink";
            message = "Chỉ dọn FortiLink khi dùng hết member đã đối chiếu và đã kiểm tra DHCP server, NTP cùng các tham chiếu.";
            blocked = true;
          } else if (evidence?.fortilink && (!evidence.hasDhcpTable || inputNtp === 'unknown')) {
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
    if (blocked) issues.push({ path, message, severity: "error", section: "interfaces",
      ...((path === "fortilink.confirmed" || (path === "fortilink" && !confirmation)) ? { pending: true } : {}) });
  }
  const checkedLinkRelease = confirmation?.mode === 'release' || confirmation?.mode === 'delete'
    ? observedFortilink?.active && matchesFortilinkObservation ? releasePorts : [] : [];
  issues.push(...reviewLacpReferences(evidence, members, factory.proposedPlan, checkedLinkRelease));
  if (!hostnameValid || !profile) return result;
  const targetReady = !sourceChanged || input.fortiEvidence?.networkRecheckOnly;
  const reviewedBaseline = targetReady ? values : undefined;
  if (values) {
    const baselineBlocks = renderer.baseline(values, fortios.logStorage);
    const cli = baselineBlocks.map(({ cli }) => cli).join("\n");
    const detail = values.dns?.hostnames.length ? dnsTlsBaselineDetail : undefined;
    if (reviewedBaseline) {
      blocks.push(...baselineBlocks);
      files.push({ name: "01-baseline.cli", text: cli, ...(detail ? { detail } : {}) });
    } else {
      previewBlocks.push({ file: "01-baseline.cli", title: "FortiGate · Baseline quản trị", cli, detail });
    }
  }
  const networkBlocked = issues.some(({ section, severity }) => section === 'interfaces' && severity === 'error');
  const readyInterfaces = networkBlocked ? [] : validated.interfaces;
  const hasCleanup = readyInterfaces.length > 0 && releasePorts.length > 0;
  const hasFactoryCleanup = Boolean(factory.plan && !networkBlocked);
  const validInterfaces = validated.interfaces.length > 0 && !validated.issues.some(({ severity }) => severity === "error");
  const onlyCleanupReviewsPending = issues.every(({ section, severity, path, pending }) =>
    section !== "interfaces" || severity !== "error" ||
    (pending && ["fortilink.confirmed", "factory.confirmed", "restore.portReview"].includes(path)));
  const canPreviewCleanup = validInterfaces && evidence?.sourceSerial && onlyCleanupReviewsPending;
  const planned = factory.proposedPlan;
  const wholeLan = planned?.lan.filter(({ deleteSwitch }) => deleteSwitch).map(({ name }) => name) ?? [];
  const wholeCleanupInterfaces = autoDeleteLink ? [...wholeLan, "fortilink"] : wholeLan;
  const linkHasDhcp = autoDeleteLink && observedDhcpForDeletion(evidence, ["fortilink"]).length > 0;
  if (hasFactoryCleanup && factory.plan) {
    const cli = renderer.factoryCleanup(factory.plan);
    blocks.push({ title: "Dọn cấu hình xuất xưởng", cli });
    files.push({ name: factoryFilename, text: cli });
  } else if (canPreviewCleanup && planned &&
      !planned.policies.length && !planned.addresses.length && !planned.helpers.length &&
      (!planned.lan.length || (factoryInput?.fromShowLan && evidence.hasBothLanTables && wholeLan.every((name) => canAutoDeleteLan(evidence, name)))) &&
      planned.clearZtp.every((port) => memberAddresses.observedDhcpPorts.includes(port)) &&
      planned.dhcp.every((id) => evidence.hasDhcpTable && evidence.dhcp?.some(({ id: seen, interface: port }) =>
        seen === id && (members.includes(port) || wholeCleanupInterfaces.includes(port))))) {
    previewBlocks.push({ file: factoryFilename, title: "Dọn mặc định · LAN và DHCP", cli: renderer.factoryCleanup(planned),
      detail: wholeLan.length
        ? `Xóa switch ${wholeLan.join(", ")} và DHCP đã đối chiếu nếu có. Dùng console độc lập của ${evidence.sourceHost ?? hostname}, đối chiếu lại serial và refcnt, rồi nạp trước Interfaces. Xác nhận switch chưa phục vụ mạng quản trị và đã có bản sao lưu.`
        : "Qua console đúng thiết bị mới, đối chiếu cấu hình và bản sao lưu. Nạp khối này trước Interfaces." });
  }
  if (hasCleanup) {
    const cli = deleteFortiLink ? renderer.deleteFortiLink(confirmation?.disableNtp === true) : renderer.releaseFortiLink(releasePorts);
    blocks.push({ title: "Dọn mặc định · Giải phóng FortiLink", cli });
    files.push({ name: cleanupFilename, text: cli });
  } else if (canPreviewCleanup && autoDeleteLink && checkedLinkRelease.length === observedFortilinkMembers.length &&
      (!linkHasDhcp || previewBlocks.some(({ file }) => file === factoryFilename))) {
    const dhcpFirst = linkHasDhcp ? `Nạp ${factoryFilename} để gỡ DHCP của FortiLink trước khối này. ` : "";
    previewBlocks.push({ file: cleanupFilename, title: "Dọn mặc định · Xóa FortiLink", cli: renderer.deleteFortiLink(inputNtp === "disable"),
      detail: `${dhcpFirst}Dùng console độc lập của ${evidence.sourceHost ?? hostname}. Kiểm tra serial, bản sao lưu và FortiLink chưa dùng cho FortiSwitch hoặc quản trị. Nạp khối này trước Interfaces.` });
  } else if (canPreviewCleanup && confirmation?.mode === "release" && checkedLinkRelease.length) {
    previewBlocks.push({ file: cleanupFilename, title: "Dọn mặc định · Tháo member FortiLink đã chọn",
      cli: renderer.releaseFortiLink(checkedLinkRelease),
      detail: "Nạp trước Interfaces, sau khi xác nhận FortiLink xuất xưởng chưa được sử dụng và đã đối chiếu member trên console." });
  }
  if (suggestCleanup && networkBlocked && validInterfaces && evidence?.sourceSerial) {
    // Evaluate the observed proposal through the same guards, without changing the project or its exports.
    const observed = planObservedCleanup(evidence, targets, members, fortilinkPorts, device.ports, memberAddresses);
    const proposal = prepareObservedPortSelections(input, observed, result.factoryKey, fortilinkPorts, memberAddresses);
    if (proposal !== input) {
      for (const block of generateProject(proposal, haNetwork, false).previewBlocks) {
        if ((block.file === factoryFilename || block.file === cleanupFilename) &&
            !previewBlocks.some(({ file }) => file === block.file)) previewBlocks.push(block);
      }
    }
  }
  if (validInterfaces) {
    const cli = renderer.interfaces(validated.interfaces, haNetwork?.lacpSecondary);
    const block = { title: "Interfaces · config system interface", cli };
    if (networkBlocked) {
      const cleanup = previewBlocks.filter(({ file }) => file === factoryFilename || file === cleanupFilename).map(({ file }) => file).sort();
      const needsLinkCleanup = reuseWholeFortiLink || confirmation?.mode === "delete" ||
        (input.fortiEvidence?.hasManagedFortiSwitches && knownFortilinkMembers.some((name) => fortilinkPorts.includes(name)));
      if (!needsLinkCleanup || cleanup.includes(cleanupFilename)) previewBlocks.push({ ...block, file: "02-interfaces.cli",
        detail: cleanup.length ? `Chạy ${cleanup.join(" rồi ")} theo thứ tự. ${
          needsLinkCleanup ? "Kiểm tra cổng đã được giải phóng trước khi nạp Interfaces."
            : "Hoàn tất các phụ thuộc trong Review & Export và kiểm tra cổng trước khi nạp Interfaces."}` : undefined });
    }
    else {
      blocks.push(block);
      files.push({ name: "02-interfaces.cli", text: cli });
    }
  }
  if (targetReady && syslog) {
    const block = renderer.syslog(syslog);
    blocks.push(block);
    files.push({ name: fortiSyslogFilename, text: block.cli, detail: "Nạp sau khi đã kiểm tra đường tới collector, DNS nếu dùng FQDN, thời gian và CA." });
  } else if (syslogPreview) {
    previewBlocks.push({ ...renderer.syslog(syslogPreview), file: fortiSyslogFilename,
      detail: "Trước khi nạp, kiểm tra đường tới collector, DNS nếu dùng FQDN, thời gian và CA." });
  }
  addFortiAdminCertificate(result, input, {
    canPreview: true,
    reviewScope: !sourceChanged || input.fortiEvidence?.networkRecheckOnly ? [] : undefined,
  });
  files.push({
    name: "review-checklist.md",
    text: checklist({
      device, hostname, profile: `${profile.label} · ${internalStandard.id} v${internalStandard.version} · ${internalStandard.state}`, baselineItems: result.baselineItems, issues,
      hasBaseline: Boolean(reviewedBaseline), encryptedDns: Boolean(reviewedBaseline?.dns?.hostnames.length),
      adminCertChecklist: result.fortiAdminCert?.checklist,
      interfaces: readyInterfaces, skippedPorts: validated.skippedPorts, hasCleanup, hasFactoryCleanup, deleteFortiLink,
      cleanupHelpers: hasFactoryCleanup && factory.plan?.helpers.length
        ? { ids: factory.plan.helpers, observed: evidence?.sessionHelpers ?? [] } : undefined,
      checkedTarget: !haNetwork && evidence?.sourceSerial
        ? { host: evidence.sourceHost, serial: evidence.sourceSerial } : undefined,
      networkRequested: Boolean(input.physical.length || input.aggregates.length || input.vlans.length),
    }),
  });
  const serviceChecks = [
    ...(values?.dns ? [values.dns.hostnames.length ? "show full-configuration system dns" : "show system dns"] : []),
    ...(values?.ntp ? ["show system ntp"] : []),
    ...(values?.fortianalyzer ? ["show log fortianalyzer setting", "show log fortianalyzer filter"] : []),
    ...(input.baseline.syslogServer ? fortiSyslogPreflight : []),
    ...(result.fortiAdminCert?.preflight ?? []),
    ...(reuseWholeFortiLink || evidence?.recheckTables?.includes("managedSwitches") ? [fortiManagedSwitchCommand] : []),
    ...fortiRefcountCommands(cleanupReferenceTargets([...deletedInterfaces, ...(evidence?.sourceSerial ? lanSightings
      .filter(({ members }) => members.every((member) => targets.includes(member))).map(({ name }) => name) : [])], deletedAddresses, evidence)),
  ];
  files.push({ name: preflightFilename, text: preflightCommands(validated.interfaces,
    !vm && (Boolean(input.factory || result.restoredPortReview || evidence) || result.lanPorts.length > 0),
    fortilinkPorts.length > 0 || Boolean(result.restoredPortReview), Boolean(device.hardwareRevision), vm, serviceChecks) });
  return result;
}
