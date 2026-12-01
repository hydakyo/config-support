import type { DeviceCatalogEntry, FactoryCleanupInput, FortiEvidence, Issue, ObservedDhcp, ObservedLanSwitch, ObservedMembership, ObservedNtp, ObservedPhysicalInterface, ObservedSessionHelper, Port, ProjectInput } from "./model.ts";
import { evidenceMatchesPrimary, type FortiPrimaryTarget } from "./fortiPrimaryCapture.ts";
import { isFortiCleanupObjectReference, type FortiRefTarget } from "./fortiRefcount.ts";
import { integerInRange } from "./validator.ts";

export const factoryFilename = "00-factory-cleanup.cli";

export const initialCleanup: FactoryCleanupInput = {
  confirmed: false,
  lanMode: "check",
  lanName: "lan",
  lanMembers: "",
  dhcpIds: "",
  policyIds: "",
  addressNames: "",
  helperIds: "",
  clearZtp: false,
};

export function completeSessionHelper(row: ObservedSessionHelper | undefined): row is Required<ObservedSessionHelper> {
  return Boolean(row && row.protocol !== undefined && row.port !== undefined && row.port !== "0");
}

export function sameSessionHelper(first: ObservedSessionHelper | undefined, second: ObservedSessionHelper | undefined): boolean {
  return first?.id === second?.id && first?.name === second?.name && first?.protocol === second?.protocol && first?.port === second?.port;
}

export function clearObservedHelpers(input: FactoryCleanupInput | undefined, ids = input?.observedHelpers?.map(({ id }) => id) ?? []) {
  if (!input || !ids.length) return input;
  const removed = new Set(ids);
  return { ...input, confirmed: false,
    helperIds: input.helperIds.split(/[ ,]+/).filter((id) => id && !removed.has(id)).join(" "),
    observedHelpers: input.observedHelpers?.filter(({ id }) => !removed.has(id)) };
}

export function cleanupReferenceTargets(interfaces: readonly string[], addresses: readonly string[], evidence?: FortiEvidence,
  lacpMembers: readonly string[] = []): FortiRefTarget[] {
  const targets: FortiRefTarget[] = [];
  const addressNames = new Set(addresses);
  for (const name of new Set(interfaces)) {
    if (name !== "lan" && name !== "internal" && name !== "fortilink") continue;
    const target = `interface/${name}` as const;
    targets.push(target);
    for (const row of evidence?.references?.[target] ?? []) {
      if (row.kind === "address") addressNames.add(row.id);
    }
  }
  for (const name of addressNames) {
    if (name === "lan" || name === "internal") targets.push(`address/${name}`);
  }
  for (const name of lacpMembers) {
    if (/^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/.test(name)) targets.push(`interface/${name}`);
  }
  return [...new Set(targets)];
}

export function clearReferenceSelections(input: FactoryCleanupInput | undefined) {
  if (!input || (!input.refPolicies?.length && !input.refAddresses?.length)) return input;
  return { ...input, confirmed: false, refPolicies: undefined, refAddresses: undefined,
    policyIds: input.policyIds.split(/[ ,]+/).filter((id) => id && !input.refPolicies?.includes(id)).join(" "),
    addressNames: input.addressNames.split(/[ ,]+/).filter((name) => name && !input.refAddresses?.includes(name)).join(" "),
  };
}

export function normalizeObservedLan(switches: NonNullable<FactoryCleanupInput["observedLan"]> = []) {
  return switches.map(({ name, type, members }) => ({ name, type, members: [...members].sort() }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function clearFactoryDiscovery(input: FactoryCleanupInput | undefined, parts = { lan: true, dhcp: true }) {
  if (parts.lan && parts.dhcp) input = clearObservedHelpers(clearReferenceSelections(input));
  if (!input) return input;
  const lanChanged = parts.lan && Boolean(input.observedLan?.length || input.unresolvedLan);
  const dhcpChanged = parts.dhcp && Boolean(input.fromShowDhcp?.length);
  const dhcpClientChanged = parts.dhcp && Boolean(input.dhcpClientEvidenceKey);
  if (!lanChanged && !dhcpChanged && !dhcpClientChanged) return input;
  return {
    ...input,
    confirmed: false,
    ...(lanChanged ? { unresolvedLan: undefined } : {}),
    ...(lanChanged && input.observedLan?.length ? { lanMode: "check" as const, lanMembers: "", observedLan: undefined,
      fromShowLan: undefined, removeEmptySwitches: undefined, autoLanDelete: undefined } : {}),
    ...(dhcpChanged ? { fromShowDhcp: undefined,
      dhcpIds: input.dhcpIds.split(/[ ,]+/).filter((id) => !input.fromShowDhcp?.includes(id)).join(" ") } : {}),
    ...(dhcpClientChanged ? { dhcpClientEvidenceKey: undefined, dhcpClientPorts: undefined, manualDhcpClientsReviewed: undefined } : {}),
  };
}

export function factoryForTarget(input: FactoryCleanupInput | undefined, key: string) {
  if (!input || input.key === key) return input;
  return { ...input, ...clearFactoryDiscovery(input), confirmed: false, clearZtp: false, dhcpClientPorts: undefined,
    dhcpClientEvidenceKey: undefined, manualDhcpClientsReviewed: undefined, lanMode: "check" as const };
}

function memberAddressBlockers(row: ObservedPhysicalInterface): string[] {
  return [
    ...(row.mode === "pppoe" ? ["PPPoE"] : []),
    ...(row.mode === "other" ? ["loại cổng hoặc chế độ IP ngoài phạm vi"] : []),
    ...(row.hasIpv4 ? ["IPv4 đã cấu hình"] : []),
    ...(row.hasSecondaryIpv4 ? ["IPv4 phụ"] : []),
    ...(row.hasDhcpRelay ? ["DHCP relay"] : []),
    ...(row.hasIpv6 ? ["IPv6 hoặc DHCPv6 đã cấu hình"] : []),
  ];
}

export function reviewLacpMemberAddresses(members: string[], device: DeviceCatalogEntry, evidence?: FortiEvidence) {
  const rows = new Map(evidence?.physicalInterfaces?.map((row) => [row.name, row]));
  const ztpPorts: string[] = [];
  const checkDhcpPorts: string[] = [];
  const observedDhcpPorts: string[] = [];
  const unknownDhcpPorts: string[] = [];
  const incompleteDhcpPorts: string[] = [];
  const readyPorts: string[] = [];
  const blockers: { name: string; reasons: string[] }[] = [];
  const seenInterfaces = new Set(evidence?.interfaceNames);
  for (const name of [...members].sort()) {
    if (evidence?.hasFullInterfaceTable && !seenInterfaces.has(name)) {
      blockers.push({ name, reasons: ["thiếu trong bảng interface đã đọc"] });
      continue;
    }
    const row = rows.get(name);
    if (row) {
      const reasons = memberAddressBlockers(row);
      if (reasons.length > 0) {
        blockers.push({ name, reasons });
        continue;
      }
      const complete = row.hasIpv4 !== undefined && row.hasSecondaryIpv4 !== undefined && row.hasDhcpRelay !== undefined && row.hasIpv6 !== undefined;
      if (complete && row.mode === "static") {
        readyPorts.push(name);
        continue;
      }
      if (row.mode === "dhcp") {
        checkDhcpPorts.push(name);
        (complete ? observedDhcpPorts : incompleteDhcpPorts).push(name);
        continue;
      }
    }
    if (!row && device.fortios?.ztpPorts.includes(name)) ztpPorts.push(name);
    else if (device.fortios?.checkDhcpPorts?.includes(name) || row) {
      checkDhcpPorts.push(name);
      unknownDhcpPorts.push(name);
    }
  }
  const evidenceKey = observedDhcpPorts.length > 0
    ? JSON.stringify([observedDhcpPorts, unknownDhcpPorts, readyPorts, ztpPorts]) : undefined;
  return { ztpPorts, checkDhcpPorts, observedDhcpPorts, unknownDhcpPorts, incompleteDhcpPorts, readyPorts, blockers, evidenceKey };
}

export type LacpMemberAddressReview = ReturnType<typeof reviewLacpMemberAddresses>;

export function observedDhcpForDeletion(evidence: FortiEvidence | undefined, interfaces: readonly string[]): ObservedDhcp[] {
  return (evidence?.dhcp ?? []).filter(({ id, interface: name }) =>
    interfaces.includes(name) && integerInRange(id, 1, 4294967295)).sort((a, b) => Number(a.id) - Number(b.id));
}

export function dhcpInterfaceRefConflict(evidence: FortiEvidence | undefined, name: string): boolean {
  const refs = evidence?.references?.[`interface/${name}`];
  if (!evidence?.hasDhcpTable || !refs) return false;
  const ids = new Set(observedDhcpForDeletion(evidence, [name]).map(({ id }) => id));
  const referenced = refs.filter(({ kind }) => kind === "dhcp");
  return referenced.length !== ids.size || referenced.some(({ id }) => !ids.delete(id));
}

export function canAutoDeleteLan(evidence: FortiEvidence | undefined, name: string): boolean {
  if (name !== "lan" && name !== "internal") return false;
  if (!evidence?.sourceSerial || evidence.sourceChanged || !evidence.hasBothLanTables || !evidence.hasDhcpTable ||
    !evidence.hasFullInterfaceTable || !evidence.interfaceNames?.includes(name) || !evidence.ntp ||
    !evidence.lan?.some((entry) => entry.name === name && entry.type === evidence.lanInterfaceTypes?.[name]) ||
    evidence.otherMembership?.some((entry) => entry.name === name) || evidence.nonDefaultInterfaces?.includes(name) ||
    evidence.interfaceParents?.some((row) => row.name === name || row.parent === name) ||
    evidence.ntp.listen.includes(name) || evidence.ntp.clientEgress.includes(name) ||
    (evidence.ntp.serverMode === "enable" && !evidence.ntp.listen.length)) return false;
  const target = `interface/${name}` as const;
  return !evidence.unreadReferences?.includes(target) &&
    evidence.references?.[target]?.every(({ kind }) => kind === "dhcp") === true && !dhcpInterfaceRefConflict(evidence, name);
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

export function canAutoDeleteFortiLink(evidence: FortiEvidence | undefined): boolean {
  const name = "fortilink";
  const target = "interface/fortilink";
  if (!evidence?.sourceSerial || evidence.sourceChanged || !evidence.hasBoundedInterfaceTable ||
    !evidence.interfaceNames?.includes(name) || !evidence.fortilink?.active || !evidence.fortilink.members.length || evidence.fortilink.hasCustomAccess ||
    evidence.hasManagedFortiSwitches !== false || !evidence.hasDhcpTable || evidence.unreadReferences?.includes(target) ||
    evidence.otherMembership?.some((entry) => entry.name === name) ||
    evidence.interfaceParents?.some((row) => row.name === name || row.parent === name) || dhcpInterfaceRefConflict(evidence, name)) return false;
  const ntp = fortilinkNtpCleanup(evidence.ntp);
  const refs = evidence.references?.[target];
  if (!refs || (ntp !== "none" && ntp !== "disable")) return false;
  return refs.every(({ kind }) => kind === "dhcp" || kind === "ntp") &&
    refs.filter(({ kind }) => kind === "ntp").length === (ntp === "disable" ? 1 : 0);
}

export function observedMembershipBlockers(evidence: FortiEvidence | undefined, targets: readonly string[],
  fortilinkTargets: readonly string[], ports: readonly Port[]) {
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
  const custom = membership.flatMap(({ name, members }) => {
    const overlap = members.filter((member) => targets.includes(member));
    return overlap.length ? [{ name, members: overlap }] : [];
  });
  const defaultFortilink = fortilink?.members.filter((name) => targets.includes(name)) ?? [];
  if (defaultFortilink.length && fortilink?.active && fortilink.members.every((name) => ports.some((port) => port.name === name && port.lacp)) &&
    defaultFortilink.every((name) => fortilinkTargets.includes(name))) {
    return { custom, defaultFortilink: [] };
  }
  return { custom, defaultFortilink };
}

export function planObservedCleanup(observed: FortiEvidence | undefined, targets: readonly string[], lacpMembers: readonly string[],
  fortilinkTargets: readonly string[], ports: readonly Port[], memberAddresses?: LacpMemberAddressReview) {
  const selected = new Set(targets);
  const physical = new Set(ports.filter((port) => port.physical).map(({ name }) => name));
  const { custom, defaultFortilink } = observedMembershipBlockers(observed, targets, fortilinkTargets, ports);
  const blockers = defaultFortilink.length ? [...custom, { name: "fortilink", members: defaultFortilink }] : custom;
  const blockedPorts = new Set(blockers.flatMap(({ members }) => members));
  const childrenOf = (name: string) => observed?.interfaceParents?.filter(({ parent }) => parent === name).map((row) => row.name) ?? [];
  const lan = guidableLan(observed, targets).map((entry) => {
    const release = entry.members.filter((port) => selected.has(port));
    const retain = entry.members.filter((port) => !selected.has(port));
    const interfaceType = observed?.lanInterfaceTypes?.[entry.name];
    return { entry, release, retain, verified: entry.members.every((port) => physical.has(port)),
      typeConflict: Boolean(interfaceType && interfaceType !== entry.type),
      usedByNtp: !retain.length && Boolean(observed?.ntp?.listen.includes(entry.name) || observed?.ntp?.clientEgress.includes(entry.name)),
      dhcpRefConflict: !retain.length && dhcpInterfaceRefConflict(observed, entry.name),
      autoDelete: !retain.length && canAutoDeleteLan(observed, entry.name),
      children: retain.length ? [] : childrenOf(entry.name) };
  });
  const canApplyLan = lan.length > 0 && new Set(lan.map(({ entry }) => entry.name)).size === lan.length &&
    lan.every(({ verified, release, retain, usedByNtp, children, dhcpRefConflict, typeConflict }) => verified && !typeConflict &&
      !usedByNtp && !children.length && !dhcpRefConflict &&
      !release.some((port) => blockedPorts.has(port)) && (retain.length || (observed?.hasBothLanTables && observed.hasDhcpTable)));
  const link = observed?.fortilink;
  const release = link?.members.filter((port) => selected.has(port)) ?? [];
  const retain = link?.members.filter((port) => !selected.has(port)) ?? [];
  const ntpCleanup = fortilinkNtpCleanup(observed?.ntp);
  const conflictingFortilink = observed?.otherMembership?.some(({ source, name }) => source === "interface" && name === "fortilink");
  const children = retain.length ? [] : childrenOf("fortilink");
  const fortilink = link && release.length && !defaultFortilink.length ? {
    members: link.members, release, retain, children, ntpCleanup, minLinks: link.minLinks, hasCustomAccess: link.hasCustomAccess,
    disableNtp: !retain.length && ntpCleanup === "disable",
    autoDelete: !retain.length && canAutoDeleteFortiLink(observed),
    canApply: Boolean(link.active && observed?.hasManagedFortiSwitches !== true && !conflictingFortilink &&
      !release.some((port) => blockedPorts.has(port)) &&
      (retain.length ? retain.length >= (link.minLinks ?? 1) : !link.hasCustomAccess && !children.length && observed?.hasDhcpTable &&
        !dhcpInterfaceRefConflict(observed, "fortilink") && (ntpCleanup === "none" || ntpCleanup === "disable"))),
  } : undefined;
  const related = new Set([...targets, ...lan.map(({ entry }) => entry.name), ...(fortilink ? ["fortilink"] : [])]);
  const retained = new Set<string>([...lan.filter(({ retain }) => retain.length).map(({ entry }) => entry.name),
    ...(fortilink?.retain.length ? ["fortilink"] : [])]);
  const deleted = new Set<string>([...lan.filter(({ retain }) => !retain.length).map(({ entry }) => entry.name),
    ...(fortilink && !fortilink.retain.length ? ["fortilink"] : [])]);
  const relatedDhcp = (observed?.dhcp ?? []).filter((row) => related.has(row.interface) && !deleted.has(row.interface));
  const dhcpClients = memberAddresses && !memberAddresses.blockers.length && !memberAddresses.incompleteDhcpPorts.length &&
    !memberAddresses.observedDhcpPorts.some((port) => blockedPorts.has(port)) ? memberAddresses.observedDhcpPorts : [];
  return { blockers, lan, canApplyLan: Boolean(canApplyLan), fortilink, dhcpClients,
    lacpDhcpServers: observed?.hasDhcpTable ? observedDhcpForDeletion(observed, lacpMembers)
      .filter(({ interface: name }) => !blockedPorts.has(name)) : [],
    protectedDhcp: relatedDhcp.filter((row) => retained.has(row.interface)),
    relatedDhcp: relatedDhcp.filter((row) => !retained.has(row.interface)) };
}

export type ObservedPortCleanup = ReturnType<typeof planObservedCleanup>;

export function bulkCleanupOperations(plan: ObservedPortCleanup, plannedDeletes: readonly string[] = [], lanTablesReady = true) {
  // Include a whole LAN switch only after the interface and DHCP references have been reconciled.
  const lan = lanTablesReady && plan.canApplyLan && !plannedDeletes.some((name) => name !== "fortilink") &&
    plan.lan.every(({ retain, autoDelete }) => retain.length || autoDelete)
    ? plan.lan.map(({ entry }) => entry) : [];
  const removeEmptySwitches = lan.length > 0 && plan.lan.some(({ autoDelete }) => autoDelete);
  const fortilink = plan.fortilink?.canApply && (plan.fortilink.retain.length || plan.fortilink.autoDelete) &&
    !plannedDeletes.includes("fortilink") ? plan.fortilink : undefined;
  return { lan, removeEmptySwitches, fortilink, dhcpClients: plan.dhcpClients, dhcpServers: plan.lacpDhcpServers };
}

export function prepareObservedPortSelections(project: ProjectInput, plan: ObservedPortCleanup, factoryKey: string,
  fortilinkTargets: readonly string[], memberAddresses?: LacpMemberAddressReview, primary?: FortiPrimaryTarget): ProjectInput {
  if (project.fortiEvidence?.sourceChanged ||
      (project.deployment && (project.deployment.kind !== "fortigate-ha" || !evidenceMatchesPrimary(project.fortiEvidence, primary)))) return project;
  const before = factoryForTarget(project.factory, factoryKey);
  const previousLink = project.fortilink?.targetKey === factoryKey ? project.fortilink : undefined;
  const deletes = [...(before?.lanMode === "delete" ? [before.lanName] : []), ...(previousLink?.mode === "delete" ? ["fortilink"] : [])];
  const { lan, removeEmptySwitches, fortilink, dhcpClients, dhcpServers } = bulkCleanupOperations(plan, deletes,
    !project.deployment || project.fortiEvidence?.hasBothLanTables === true);
  const factory = { ...initialCleanup, ...before };
  let changedFactory = false;
  if (lan.length &&
      (before?.lanMode !== "observed" || !before.fromShowLan || before.unresolvedLan || Boolean(before.removeEmptySwitches) !== removeEmptySwitches ||
        JSON.stringify(normalizeObservedLan(before.observedLan)) !== JSON.stringify(normalizeObservedLan(lan)))) {
    Object.assign(factory, { lanMode: "observed", fromShowLan: true, observedLan: lan, removeEmptySwitches,
      autoLanDelete: removeEmptySwitches ? true : undefined, unresolvedLan: undefined });
    changedFactory = true;
  }
  if (dhcpClients.length && memberAddresses?.evidenceKey && factory.dhcpClientEvidenceKey !== memberAddresses.evidenceKey) {
    // Keep any manual selections for other selected members whose CLI state is still unknown.
    const current = factory.dhcpClientPorts?.split(/[ ,]+/).filter((name) => memberAddresses.unknownDhcpPorts.includes(name)) ?? [];
    Object.assign(factory, { dhcpClientPorts: [...new Set([...dhcpClients, ...current])].join(" "), dhcpClientEvidenceKey: memberAddresses.evidenceKey,
      manualDhcpClientsReviewed: factory.manualDhcpClientsReviewed ?? (!factory.dhcpClientEvidenceKey && factory.dhcpClientPorts ? true : undefined) });
    changedFactory = true;
  }
  const currentIds = factory.dhcpIds.split(/[ ,]+/).filter(Boolean);
  const addIds = dhcpServers.map(({ id }) => id).filter((id) => !currentIds.includes(id));
  if (addIds.length) {
    factory.dhcpIds = [...currentIds, ...addIds].join(" ");
    factory.fromShowDhcp = [...new Set([...(factory.fromShowDhcp ?? []), ...addIds])];
    changedFactory = true;
  }
  const linkMembers = fortilink?.members.join(" ");
  const linkMode = fortilink?.autoDelete ? "delete" : "release";
  const stageLink = fortilink && (previousLink?.mode !== linkMode || !previousLink.fromShow || previousLink.members !== linkMembers);
  if (!changedFactory && !stageLink) return project;
  return {
    ...project,
    factory: changedFactory ? { ...factory, key: factoryKey, confirmed: false } : project.factory,
    fortilink: stageLink ? { ports: fortilinkTargets.join(","), mode: linkMode, members: fortilink.members.join(" "),
      targetKey: factoryKey, confirmed: false, fromShow: true,
      ...(fortilink.autoDelete ? { autoDelete: true, disableNtp: fortilink.disableNtp } : {}) } : project.fortilink,
    restoredPortReviewKey: undefined,
  };
}

export function lanSwitchesToDelete(input: FactoryCleanupInput | undefined, targets: readonly string[]): string[] {
  if (input?.lanMode === 'delete') return [input.lanName];
  if (input?.lanMode !== 'observed' || !input.removeEmptySwitches) return [];
  return (input.observedLan ?? []).filter(({ members }) => members.length > 0 && members.every((name) => targets.includes(name)))
    .map(({ name }) => name);
}

export function plannedDhcpForDeletion(evidence: FortiEvidence | undefined, input: FactoryCleanupInput | undefined,
  targets: readonly string[], deleteFortilink: boolean): ObservedDhcp[] {
  if (!evidence?.hasDhcpTable) return [];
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

export function reviewCleanupReferences(
  evidence: FortiEvidence | undefined,
  interfaces: readonly string[],
  plan: FactoryPlan | undefined,
  addressNames: readonly string[],
  disableFortilinkNtp: boolean,
): Issue[] {
  if (![...Object.keys(evidence?.references ?? {}), ...(evidence?.unreadReferences ?? [])].some(isFortiCleanupObjectReference)) return [];
  const targets = cleanupReferenceTargets(interfaces, addressNames, evidence);
  const issues: Issue[] = [];
  const missing = new Set<string>();
  const addresses = new Set(addressNames);
  for (const target of targets) {
    const [kind, name] = target.split("/");
    if (kind === "address" && !addresses.has(name)) continue;
    const report = evidence?.references?.[target];
    if (!report) {
      missing.add(`Đọc thêm refcnt của ${kind === "address" ? "address" : "interface"} ${name} trước khi xóa.`);
      continue;
    }
    for (const row of report) {
      if (row.kind === "policy") {
        if (!plan?.policies.includes(row.id)) missing.add(`${name} còn policy ${row.id}. Chọn policy sau khi đối chiếu trên console.`);
      } else if (row.kind === "address") {
        if (!addresses.has(row.id)) missing.add(`${name} còn address ${row.id}. Chọn address sau khi đọc các tham chiếu của nó.`);
      } else if (row.kind === "dhcp") {
        if (!evidence.hasDhcpTable || !evidence.dhcp?.some((entry) => entry.id === row.id && entry.interface === name) ||
          (plan && !plan.dhcp.includes(row.id))) missing.add(`DHCP server ${row.id} còn tham chiếu ${name}. Đọc lại toàn bộ bảng DHCP và refcnt để đối chiếu.`);
      } else if (row.kind !== "ntp" || name !== "fortilink" || !disableFortilinkNtp) {
        missing.add(`${name} đang được dùng trong ${row.table}. Xử lý tham chiếu qua console rồi đọc lại refcnt.`);
      }
    }
  }
  for (const message of missing) issues.push({ path: "fortiReferences", section: "interfaces", severity: "error", message });
  return issues;
}

export function reviewLacpReferences(evidence: FortiEvidence | undefined, members: readonly string[], plan: FactoryPlan | undefined,
  fortilinkRelease: readonly string[]): Issue[] {
  const issues: Issue[] = [];
  for (const name of members) {
    const target: FortiRefTarget = `interface/${name}`;
    const references = evidence?.references?.[target];
    if (!references) {
      if (evidence?.unreadReferences?.includes(target)) issues.push({ path: "fortiReferences", section: "interfaces", severity: "error",
        message: `Đọc lại refcnt của cổng LACP ${name} để xác nhận tham chiếu hiện tại.` });
      continue;
    }
    for (const row of references) {
      const { kind, table, id } = row;
      let covered = false;
      if (kind === "membership") {
        covered = table === "system.interface" ? id === "fortilink" && fortilinkRelease.includes(name)
          : Boolean(plan?.lan.some((entry) => entry.name === id && entry.remove.includes(name) &&
            (table === "system.virtual-switch" || (table === "system.switch-interface" && entry.type === "software"))));
      } else if (kind === "dhcp") {
        covered = Boolean(plan?.dhcp.includes(id) && evidence?.dhcp?.some((item) => item.id === id && item.interface === name));
      } else if (kind === "policy") {
        covered = Boolean(plan?.policies.includes(id));
      }
      if (!covered) issues.push({ path: "fortiReferences", section: "interfaces", severity: "error",
        message: kind === "membership" ? `Cổng LACP ${name} còn thuộc ${id}. Đối chiếu và chuẩn bị thao tác tháo cổng này.` :
          `Cổng LACP ${name} còn tham chiếu ${table}${id ? ` (${id})` : ""}. Xử lý tham chiếu hoặc chọn đúng đối tượng cần dọn.` });
    }
  }
  return issues;
}

export function prepareFactoryCleanup(
  input: FactoryCleanupInput | undefined,
  targets: string[],
  lanPorts: string[],
  memberAddresses: LacpMemberAddressReview,
  device: DeviceCatalogEntry,
  evidence?: FortiEvidence,
  deleteFortilink = false,
) {
  const issues: Issue[] = [];
  const error = (field: string, message: string, pending = false) => {
    issues.push({ path: `factory.${field}`, message, severity: "error", section: "interfaces", ...(pending ? { pending: true } : {}) });
  };
  const { ztpPorts, checkDhcpPorts, observedDhcpPorts, incompleteDhcpPorts, blockers, evidenceKey } = memberAddresses;
  const matchingEvidence = !input?.dhcpClientEvidenceKey || input.dhcpClientEvidenceKey === evidenceKey;
  const observedLan = guidableLan(evidence, targets);
  if (lanPorts.length && (!input || input.lanMode === "check") && !evidence?.hasBothLanTables && !observedLan.length) {
    error("lanMode", "Xác nhận trạng thái của cổng LAN được chọn trước khi xuất Interfaces.", true);
  }
  if (ztpPorts.length && !input?.clearZtp) {
    error("clearZtp", `Kiểm tra DHCP client cho ZTP trên FortiOS ${device.version}. Xác nhận bỏ IP/DHCP client trên cổng được dùng làm LACP.`);
  }
  for (const { name, reasons } of blockers) {
    issues.push({ path: "fortiDiscovery", severity: "error", section: "interfaces",
      message: `Cổng LACP ${name} còn ${reasons.join(", ")}. Xử lý qua console rồi dán lại show system interface ${name}.` });
  }
  if (incompleteDhcpPorts.length) {
    issues.push({ path: "fortiDiscovery", severity: "error", section: "interfaces",
      message: `Kết quả xác định DHCP client trên ${incompleteDhcpPorts.join(", ")} nhưng thiếu thông tin cổng. Dán kết quả show system interface đầy đủ hoặc show từng cổng.` });
  }
  if (observedDhcpPorts.length > 0 && input?.dhcpClientEvidenceKey !== evidenceKey) {
    issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error", pending: true,
      message: `Kết quả show xác nhận ${observedDhcpPorts.join(", ")} đang dùng DHCP client. Chọn đề xuất dọn cổng đã đọc rồi xác nhận.` });
  }
  if (memberAddresses.unknownDhcpPorts.length &&
    (!matchingEvidence || !input?.dhcpClientPorts?.trim() || (input.dhcpClientEvidenceKey && !input.manualDhcpClientsReviewed))) {
    error("dhcpClientPorts", `Đối chiếu DHCP client trên ${memberAddresses.unknownDhcpPorts.join(", ")}. Chọn đúng cổng đang dùng DHCP hoặc đọc thêm kết quả show.`);
  }
  if (!input) {
    const dhcp = plannedDhcpForDeletion(evidence, undefined, targets, deleteFortilink).map(({ id }) => id);
    // FortiLink has its own confirmation control covering its derived DHCP dependencies.
    const plan: FactoryPlan | undefined = dhcp.length && !issues.length
      ? { dhcp, policies: [], addresses: [], helpers: [], lan: [], lanMembers: [], clearZtp: [] } : undefined;
    return { issues, plan, proposedPlan: plan };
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
  if (!evidence?.hasDhcpTable && explicitDhcp.some((id) => input.fromShowDhcp?.includes(id))) {
    issues.push({ path: "fortiDiscovery", section: "interfaces", severity: "error", pending: true,
      message: "Đọc lại toàn bộ show system dhcp server để xác nhận các ID DHCP đã chọn từ CLI." });
  }
  const absentDhcp = evidence?.hasDhcpTable ? explicitDhcp.filter((id) => !evidence.dhcp?.some((row) => row.id === id)) : [];
  if (absentDhcp.length) error('dhcpIds', `Bảng DHCP đã đọc không có ID ${absentDhcp.join(', ')}. Kiểm tra lại ID hoặc đọc bảng mới.`);
  const deleteLan = lanSwitchesToDelete(input, targets);
  if (input.lanMode === 'observed' && (input.fromShowLan || deleteLan.length > 0) &&
    JSON.stringify(normalizeObservedLan(input.observedLan)) !== JSON.stringify(normalizeObservedLan(guidableLan(evidence, targets)))) {
    error('lanMode', 'Chọn lại cách xử lý LAN switch theo membership đã đọc cho các cổng hiện được chọn.');
  }
  if (input.lanMode === 'observed' && deleteLan.length && (!evidence?.hasBothLanTables || !evidence.hasDhcpTable)) {
    error('lanMode', 'Đọc đủ hai bảng LAN switch và bảng DHCP server trước khi dọn LAN switch sẽ hết member.');
  }
  if (input.autoLanDelete && deleteLan.some((name) => !canAutoDeleteLan(evidence, name))) {
    error('lanMode', 'Dữ liệu dọn cả LAN switch đã thay đổi hoặc thiếu. Đọc lại bảng interface, DHCP, NTP và refcnt trước khi dùng phương án tự động.');
  }
  for (const name of deleteLan.filter((name) => dhcpInterfaceRefConflict(evidence, name))) {
    error('lanMode', `Bảng DHCP và refcnt của ${name} không khớp. Đọc lại hai kết quả từ cùng console trước khi xóa switch.`);
  }
  const implicitDhcp = plannedDhcpForDeletion(evidence, input, targets, deleteFortilink).map(({ id }) => id);
  const dhcp = [...new Set([...explicitDhcp, ...implicitDhcp])];
  const unselectedLanDhcp = observedDhcpForDeletion(evidence, deleteLan).filter(({ id }) => !dhcp.includes(id));
  if (unselectedLanDhcp.length) error('dhcpIds', `Đọc đầy đủ bảng DHCP hoặc chọn ID phụ thuộc ${unselectedLanDhcp.map(({ id }) => id).join(', ')} trước khi dọn switch.`);
  const helpers = list("helperIds", input.helperIds, (id) => integerInRange(id, 1, 4294967295), "Nhập ID session helper dương đã đối chiếu theo tên, protocol và port.");
  for (const id of helpers) {
    const selected = input.observedHelpers?.find((row) => row.id === id);
    const current = evidence?.sessionHelpers?.find((row) => row.id === id);
    if (selected && (!completeSessionHelper(current) || !sameSessionHelper(selected, current))) {
      error("helperIds", `Session helper ${id} đã thay đổi hoặc thiếu bằng chứng. Đọc lại bảng rồi chọn đúng mục cần dọn.`);
    } else if (evidence?.sessionHelpers && !completeSessionHelper(current)) {
      error("helperIds", `Không có đủ tên, protocol và port cho session helper ${id}. Đọc lại toàn bộ show full-configuration system session-helper.`);
    }
  }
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
    const observed = evidence?.lan?.filter(({ name }) => name === input.lanName) ?? [];
    const completeTable = type === 'hardware' ? evidence?.hasHardwareLanTable : evidence?.hasSoftwareLanTable;
    if (evidence?.nonDefaultInterfaces?.includes(input.lanName) || evidence?.otherMembership?.some(({ name }) => name === input.lanName)) {
      error('lanName', 'Kết quả show cho thấy switch này nằm ngoài phạm vi dọn cấu hình xuất xưởng. Xử lý trên thiết bị rồi đọc lại bảng liên quan.');
    } else if (observed.length ? observed.length !== 1 || !matchesObservedLan(input, observed[0]) : completeTable || evidence?.hasBothLanTables) {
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
  for (const { name, type } of lan) {
    if (name !== "lan" && name !== "internal") continue;
    const interfaceType = evidence?.lanInterfaceTypes?.[name];
    if (interfaceType && type !== interfaceType) {
      error("lanMode", `Loại interface ${name} không khớp bảng LAN switch. Đọc lại show system interface và hai bảng membership.`);
    }
  }
  const observedDhcp = input.dhcpClientPorts;
  const extraDhcp = matchingEvidence && checkDhcpPorts.length && observedDhcp && observedDhcp !== "none"
    ? list("dhcpClientPorts", observedDhcp, (name) => checkDhcpPorts.includes(name), "Chỉ nhập cổng cần dùng đã đối chiếu đang ở chế độ DHCP client.")
    : [];
  if (matchingEvidence && checkDhcpPorts.length && observedDhcp && observedDhcp !== "none" && !extraDhcp.length &&
    !issues.some(({ path }) => path === "factory.dhcpClientPorts")) {
    error("dhcpClientPorts", "Chọn trạng thái không có DHCP client hoặc nhập ít nhất một cổng.");
  }
  const missingObserved = observedDhcpPorts.filter((name) => !extraDhcp.includes(name));
  if (input.dhcpClientEvidenceKey === evidenceKey && observedDhcp && missingObserved.length > 0) {
    error("dhcpClientPorts", `Kết quả show xác nhận ${missingObserved.join(", ")} đang dùng DHCP client. Chọn đúng cổng cần dọn hoặc đọc lại sau khi xử lý qua console.`);
  }
  const clearZtp = [...(input.clearZtp ? ztpPorts : []), ...extraDhcp];
  if (clearZtp.some((port) => lanMembers.includes(port))) {
    error("dhcpClientPorts", "Một cổng vừa được chọn dọn DHCP client vừa được nhập là member LAN switch. Đối chiếu lại trạng thái cổng.");
  }
  const needsFactoryConfirmation = Boolean(policies.length || addresses.length || explicitDhcp.length || helpers.length || lan.length || clearZtp.length);
  if (needsFactoryConfirmation && input.confirmed !== true) {
    error("confirmed", "Xác nhận thiết bị mới, console, bản sao lưu và đúng đối tượng/phụ thuộc trước khi xuất tệp dọn mặc định.", true);
  }
  const proposedPlan: FactoryPlan | undefined = needsFactoryConfirmation || implicitDhcp.length > 0
    ? { policies, addresses, dhcp, helpers, lan, lanMembers, clearZtp } : undefined;
  return { issues, plan: issues.length ? undefined : proposedPlan, proposedPlan };
}
