import type { DeviceCatalogEntry, FactoryCleanupInput, FortiEvidence, Issue, ObservedDhcp, ObservedLanSwitch, ObservedMembership, ObservedNtp, Port } from "./model.ts";
import { integerInRange } from "./validator.ts";

export const factoryFilename = "00-factory-cleanup.cli";

export function normalizeObservedLan(switches: NonNullable<FactoryCleanupInput["observedLan"]> = []) {
  return switches.map(({ name, type, members }) => ({ name, type, members: [...members].sort() }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function clearFactoryDiscovery(input: FactoryCleanupInput | undefined, parts = { lan: true, dhcp: true }) {
  if (!input) return input;
  const lanChanged = parts.lan && Boolean(input.observedLan?.length || input.unresolvedLan);
  const dhcpChanged = parts.dhcp && Boolean(input.fromShowDhcp?.length);
  if (!lanChanged && !dhcpChanged) return input;
  return {
    ...input,
    confirmed: false,
    ...(lanChanged ? { unresolvedLan: undefined } : {}),
    ...(lanChanged && input.observedLan?.length ? { lanMode: "check" as const, lanMembers: "", observedLan: undefined,
      fromShowLan: undefined, removeEmptySwitches: undefined } : {}),
    ...(dhcpChanged ? { fromShowDhcp: undefined,
      dhcpIds: input.dhcpIds.split(/[ ,]+/).filter((id) => !input.fromShowDhcp?.includes(id)).join(" ") } : {}),
  };
}

export function factoryForTarget(input: FactoryCleanupInput | undefined, key: string) {
  if (!input || input.key === key) return input;
  return { ...input, ...clearFactoryDiscovery(input), confirmed: false, clearZtp: false, dhcpClientPorts: undefined, lanMode: "check" as const };
}

export function observedDhcpForDeletion(evidence: FortiEvidence | undefined, interfaces: readonly string[]): ObservedDhcp[] {
  return (evidence?.dhcp ?? []).filter(({ id, interface: name }) =>
    interfaces.includes(name) && integerInRange(id, 1, 4294967295)).sort((a, b) => Number(a.id) - Number(b.id));
}

export function guidableLan(evidence: FortiEvidence | undefined, targets: readonly string[]): ObservedLanSwitch[] {
  return evidence?.lan?.filter(({ name, members }) => !evidence.nonDefaultInterfaces?.includes(name) &&
    members.some((name) => targets.includes(name))) ?? [];
}

export function fortilinkNtpCleanup(ntp: ObservedNtp | undefined): 'unknown' | 'none' | 'disable' | 'manual' {
  if (!ntp) return 'unknown';
  if (ntp.clientEgress.includes('fortilink')) return 'manual';
  if (ntp.listen.includes('fortilink')) return ntp.listen.length === 1 ? 'disable' : 'manual';
  return ntp.serverMode === 'enable' && !ntp.listen.length ? 'manual' : 'none';
}

export function observedMembershipBlockers(evidence: FortiEvidence | undefined, targets: readonly string[],
  fortilinkTargets: readonly string[], ports: readonly Port[], includeDefaultFortilink = true) {
  const membership: ObservedMembership[] = [...(evidence?.otherMembership ?? [])];
  for (const entry of evidence?.lan ?? []) {
    if (evidence?.nonDefaultInterfaces?.includes(entry.name)) {
      membership.push({ name: entry.name, source: entry.type, members: entry.members });
    }
  }
  const owners = new Map<string, string>();
  for (const entry of [...(evidence?.lan ?? []), ...(evidence?.fortilink ? [{ name: 'fortilink', members: evidence.fortilink.members }] : [])]) {
    for (const member of entry.members) {
      const owner = owners.get(member);
      if (owner) membership.push({ source: 'interface', name: `${owner} / ${entry.name}`, members: [member] });
      owners.set(member, entry.name);
    }
  }
  const fortilink = evidence?.fortilink;
  if (includeDefaultFortilink && fortilink && (!fortilink.active || fortilink.members.some((name) => !ports.some((port) => port.name === name && port.lacp) ||
    (targets.includes(name) && !fortilinkTargets.includes(name))))) {
    membership.push({ name: 'fortilink', source: 'interface', members: [...fortilink.members] });
  }
  return membership.flatMap(({ name, members, source }) => {
    const overlap = members.filter((member) => targets.includes(member));
    return overlap.length ? [{ name, members: overlap, source }] : [];
  });
}

export function lanSwitchesToDelete(input: FactoryCleanupInput | undefined, targets: readonly string[]): string[] {
  if (input?.lanMode === 'delete') return [input.lanName];
  if (input?.lanMode !== 'observed' || !input.removeEmptySwitches) return [];
  return (input.observedLan ?? []).filter(({ members }) => members.length > 0 && members.every((name) => targets.includes(name)))
    .map(({ name }) => name);
}

export function plannedDhcpForDeletion(evidence: FortiEvidence | undefined, input: FactoryCleanupInput | undefined,
  targets: readonly string[], deleteFortilink: boolean): ObservedDhcp[] {
  const interfaces = lanSwitchesToDelete(input, targets);
  if (deleteFortilink) interfaces.push('fortilink');
  return observedDhcpForDeletion(evidence, interfaces);
}

export function matchesObservedLan(input: FactoryCleanupInput, observed: ObservedLanSwitch): boolean {
  return input.lanName === observed.name && (input.lanType ?? 'hardware') === observed.type &&
    JSON.stringify(input.lanMembers.split(/[ ,]+/).filter(Boolean).sort()) === JSON.stringify([...observed.members].sort());
}

type LanOperation = { type: "hardware" | "software"; name: string; remove: string[]; deleteSwitch: boolean };

export interface FactoryPlan {
  policies: string[];
  addresses: string[];
  dhcp: string[];
  helpers: string[];
  lan: LanOperation[];
  lanMembers: string[];
  clearZtp: string[];
}

export function prepareFactoryCleanup(
  input: FactoryCleanupInput | undefined,
  targets: string[],
  lanPorts: string[],
  ztpPorts: string[],
  checkDhcpPorts: string[],
  device: DeviceCatalogEntry,
  evidence?: FortiEvidence,
  deleteFortilink = false,
) {
  const issues: Issue[] = [];
  const error = (field: string, message: string) => {
    issues.push({ path: `factory.${field}`, message, severity: "error", section: "interfaces" });
  };
  if (lanPorts.length && (!input || input.lanMode === "check") &&
    !(evidence?.hasBothLanTables && guidableLan(evidence, targets).length === 0)) {
    error("lanMode", "Xác nhận trạng thái của cổng LAN được chọn trước khi xuất Interfaces.");
  }
  if (ztpPorts.length && !input?.clearZtp) {
    error("clearZtp", `Kiểm tra DHCP client cho ZTP trên FortiOS ${device.version}. Xác nhận bỏ IP/DHCP client trên cổng được dùng làm LACP.`);
  }
  if (checkDhcpPorts.length && !input?.dhcpClientPorts?.trim()) {
    error("dhcpClientPorts", `Đối chiếu DHCP client trên ${checkDhcpPorts.join(", ")}. Nhập đúng cổng đang dùng DHCP hoặc chọn trạng thái không có DHCP client.`);
  }
  if (!input) {
    const dhcp = deleteFortilink ? observedDhcpForDeletion(evidence, ['fortilink']).map(({ id }) => id) : [];
    // FortiLink has its own confirmation control covering its derived DHCP dependencies.
    const plan: FactoryPlan | undefined = dhcp.length && !issues.length
      ? { dhcp, policies: [], addresses: [], helpers: [], lan: [], lanMembers: [], clearZtp: [] } : undefined;
    return { issues, plan };
  }
  if (input.unresolvedLan) error("lanMode", "Kết quả show còn membership chưa xử lý. Sau khi giải phóng cổng, dán lại kết quả show của các bảng LAN đã kiểm tra.");
  if (input.observedLan?.length && input.lanMode !== "observed") {
    error("lanMode", "Kết quả show xác nhận cổng còn nằm trong LAN switch. Chọn tháo theo kết quả show hoặc dán lại sau khi xử lý qua console.");
  }

  function list(field: keyof FactoryCleanupInput, value: string, valid: (token: string) => boolean, hint: string) {
    const tokens = value.split(/[ ,]+/).filter(Boolean);
    if (/[\x00-\x1f\x7f]/.test(value) || tokens.some((token) => !valid(token)) ||
      new Set(tokens.map((token) => token.toLowerCase())).size !== tokens.length) {
      error(field, hint);
      return [];
    }
    return tokens;
  }
  const policies = list("policyIds", input.policyIds, (id) => integerInRange(id, 1, 4294967294), "Nhập ID policy dương, cách nhau bằng dấu phẩy hoặc khoảng trắng, không trùng.");
  const explicitDhcp = list("dhcpIds", input.dhcpIds, (id) => integerInRange(id, 1, 4294967295), "Nhập ID DHCP server dương đã đối chiếu với interface, không trùng.");
  const deleteLan = lanSwitchesToDelete(input, targets);
  if (input.fromShowLan && input.lanMode === 'observed' &&
    JSON.stringify(normalizeObservedLan(input.observedLan)) !== JSON.stringify(normalizeObservedLan(guidableLan(evidence, targets)))) {
    error('lanMode', 'Chọn lại cách xử lý LAN switch theo membership đã đọc cho các cổng hiện được chọn.');
  }
  if (input.lanMode === 'observed' && deleteLan.length && (!evidence?.hasBothLanTables || !evidence.dhcp)) {
    error('lanMode', 'Đọc đủ hai bảng LAN switch và bảng DHCP server trước khi dọn LAN switch sẽ hết member.');
  }
  const lanDhcp = observedDhcpForDeletion(evidence, deleteLan).map(({ id }) => id);
  const fortilinkDhcp = deleteFortilink ? observedDhcpForDeletion(evidence, ['fortilink']).map(({ id }) => id) : [];
  const dhcp = [...new Set([...explicitDhcp, ...lanDhcp, ...fortilinkDhcp])];
  const helpers = list("helperIds", input.helperIds, (id) => integerInRange(id, 1, 4294967295), "Nhập ID session helper dương đã đối chiếu theo tên, protocol và port.");
  const addresses = list("addressNames", input.addressNames,
    (name) => ["lan", "internal"].includes(name),
    "Chỉ hỗ trợ đối tượng địa chỉ mặc định tên lan hoặc internal. Chọn đúng tên đã xác nhận.");
  const lan: LanOperation[] = [];
  const lanMembers: string[] = [];
  const physical = new Set(device.ports.filter((port) => port.physical).map((port) => port.name));
  if (input.lanMode === "release" || input.lanMode === "delete") {
    const members = list("lanMembers", input.lanMembers, (port) => physical.has(port), "Nhập toàn bộ member hiện tại của switch, dùng tên cổng CLI và không nhập trùng.");
    lanMembers.push(...members);
    const type = input.lanType ?? "hardware";
    if (type !== "hardware" && type !== "software") error("lanType", "Chọn đúng loại LAN switch đã đối chiếu.");
    if (!["lan", "internal"].includes(input.lanName)) error("lanName", "Chọn tên LAN switch mặc định đã xác nhận.");
    const observed = evidence?.lan?.find(({ name }) => name === input.lanName);
    const completeTable = type === 'hardware' ? evidence?.hasHardwareLanTable : evidence?.hasSoftwareLanTable;
    if (evidence?.nonDefaultInterfaces?.includes(input.lanName) || evidence?.otherMembership?.some(({ name }) => name === input.lanName)) {
      error('lanName', 'Kết quả show cho thấy switch này nằm ngoài phạm vi dọn cấu hình xuất xưởng. Xử lý trên thiết bị rồi đọc lại bảng liên quan.');
    } else if (observed ? !matchesObservedLan(input, observed) : completeTable || evidence?.hasBothLanTables) {
      error('lanMembers', 'Kiểm tra tên, loại và toàn bộ member của switch theo kết quả show hiện tại.');
    }
    const remove = members.filter((port) => targets.includes(port)).sort();
    if (input.lanMode === "delete" && !members.length) {
      error("lanMembers", "Nhập toàn bộ member đã xác nhận trước khi chọn xóa switch.");
    }
    if (input.lanMode === "release" && (!remove.length || remove.length === members.length)) {
      error("lanMembers", remove.length
        ? "Tháo các cổng đã chọn sẽ làm switch hết member. Chọn xóa cả switch nếu đã xử lý phụ thuộc, hoặc giữ lại ít nhất một cổng."
        : "Danh sách phải có ít nhất một member thuộc thiết kế. Nếu cổng đã trống, chọn trạng thái tương ứng.");
    }
    lan.push({ type, name: input.lanName, remove, deleteSwitch: input.lanMode === "delete" });
  } else if (input.lanMode === "observed") {
    const observed = input.observedLan;
    if (!observed?.length || new Set(observed.map(({ name }) => name)).size !== observed.length) {
      error("lanMode", "Cần kết quả show có các LAN switch khác tên trước khi tháo member.");
    }
    for (const { type, name, members } of observed ?? []) {
      const remove = members.filter((port) => targets.includes(port)).sort();
      const deleteSwitch = deleteLan.includes(name);
      if ((type !== "hardware" && type !== "software") || (name !== "lan" && name !== "internal") ||
        members.some((port) => !physical.has(port)) || !remove.length || (!deleteSwitch && remove.length === members.length)) {
        error("lanMode", "Đối chiếu tên, loại và member của LAN switch. Chọn dọn toàn bộ những switch sẽ hết member.");
      }
      lanMembers.push(...members);
      lan.push({ type, name, remove, deleteSwitch });
    }
    if (new Set(lanMembers).size !== lanMembers.length) error("lanMode", "Có cổng trùng giữa các LAN switch đã nhập.");
  }
  const observedDhcp = input.dhcpClientPorts;
  const extraDhcp = checkDhcpPorts.length && observedDhcp && observedDhcp !== "none"
    ? list("dhcpClientPorts", observedDhcp, (name) => checkDhcpPorts.includes(name), "Chỉ nhập cổng cần dùng đã đối chiếu đang ở chế độ DHCP client.")
    : [];
  if (checkDhcpPorts.length && observedDhcp && observedDhcp !== "none" && !extraDhcp.length &&
    !issues.some(({ path }) => path === "factory.dhcpClientPorts")) {
    error("dhcpClientPorts", "Chọn trạng thái không có DHCP client hoặc nhập ít nhất một cổng.");
  }
  const clearZtp = [...(input.clearZtp ? ztpPorts : []), ...extraDhcp];
  if (clearZtp.some((port) => lanMembers.includes(port))) {
    error("dhcpClientPorts", "Một cổng vừa được chọn dọn DHCP client vừa được nhập là member LAN switch. Đối chiếu lại trạng thái cổng.");
  }
  const needsFactoryConfirmation = Boolean(policies.length || addresses.length || explicitDhcp.length || helpers.length || lan.length || clearZtp.length);
  if (needsFactoryConfirmation && input.confirmed !== true) {
    error("confirmed", "Xác nhận thiết bị mới, console, bản sao lưu và đúng đối tượng/phụ thuộc trước khi xuất tệp dọn mặc định.");
  }
  const plan: FactoryPlan | undefined = (needsFactoryConfirmation || fortilinkDhcp.length > 0) && !issues.length
    ? { policies, addresses, dhcp, helpers, lan, lanMembers, clearZtp }
    : undefined;
  return { issues, plan };
}
