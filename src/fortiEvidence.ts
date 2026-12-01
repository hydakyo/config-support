import { clearFactoryDiscovery, clearObservedHelpers, clearReferenceSelections, fortilinkNtpCleanup, guidableLan, lanSwitchesToDelete, normalizeObservedLan, observedDhcpForDeletion, sameSessionHelper } from './factory.ts';
import { fortiManagedSwitchCommand } from './fortiShowParser.ts';
import { isFortiCleanupObjectReference, type FortiRefTarget, type readFortiRefcount } from './fortiRefcount.ts';
import type { readFortiDiscovery } from './fortiShowParser.ts';
import type { FortiEvidence, FortiRecheckTable, ObservedInterfaceParent, ObservedLanSwitch, ObservedMembership, ObservedPhysicalInterface, ProjectInput } from './model.ts';

export type SuccessfulFortiDiscovery = Extract<ReturnType<typeof readFortiDiscovery>, { switches: ObservedLanSwitch[] }>;
export type SuccessfulFortiRefcount = Extract<ReturnType<typeof readFortiRefcount>, { sourceHost: string }> & { sourceSerial?: string };

export function conflictingFortiHost(previous: FortiEvidence | undefined, result: { sourceHost?: string; sourceSerial?: string },
  plannedHostname?: string): boolean {
  const sameSerial = previous?.sourceSerial && result.sourceSerial === previous.sourceSerial;
  if (previous?.sourceSerial && result.sourceSerial && !sameSerial) return true;
  return Boolean(previous?.sourceHost && result.sourceHost && previous.sourceHost.toLowerCase() !== result.sourceHost.toLowerCase() &&
    !(sameSerial && plannedHostname?.toLowerCase() === result.sourceHost.toLowerCase()));
}


function positiveAddressEvidence(partial: ObservedPhysicalInterface, previous?: ObservedPhysicalInterface): ObservedPhysicalInterface {
  const before = previous?.mode === 'static' ? undefined : previous?.mode;
  const seen = partial.mode === 'static' ? undefined : partial.mode;
  const mode = seen && before && before !== seen ? 'other' : seen ?? before;
  // Piped output may omit active settings. Keep known blockers and drop negative findings.
  return {
    name: partial.name,
    ...(mode ? { mode } : {}),
    ...(partial.hasIpv4 || previous?.hasIpv4 ? { hasIpv4: true } : {}),
    ...(partial.hasSecondaryIpv4 || previous?.hasSecondaryIpv4 ? { hasSecondaryIpv4: true } : {}),
    ...(partial.hasDhcpRelay || previous?.hasDhcpRelay ? { hasDhcpRelay: true } : {}),
    ...(partial.hasIpv6 || previous?.hasIpv6 ? { hasIpv6: true } : {}),
  };
}

function sameAddressObservation(first?: ObservedPhysicalInterface, second?: ObservedPhysicalInterface): boolean {
  return first?.name === second?.name && first?.mode === second?.mode && first?.hasIpv4 === second?.hasIpv4 &&
    first?.hasSecondaryIpv4 === second?.hasSecondaryIpv4 && first?.hasDhcpRelay === second?.hasDhcpRelay &&
    first?.hasIpv6 === second?.hasIpv6;
}

export function mergeFortiEvidence(previous: FortiEvidence | undefined, result: SuccessfulFortiDiscovery): FortiEvidence {
  const unsupported = result.otherMembership ?? [];
  const interfaceNames = new Set(result.interfaceObjects);
  const hardwareRead = Boolean(result.hasHardwareLanTable || result.hasBothLanTables);
  const softwareRead = Boolean(result.hasSoftwareLanTable || result.hasBothLanTables);

  function replaces(source: ObservedMembership['source'], name: string): boolean {
    if (source === 'interface') return Boolean(result.hasFullInterfaceTable) || interfaceNames.has(name);
    return source === 'hardware' ? hardwareRead : softwareRead;
  }
  const lanInterfaceTypes = { ...previous?.lanInterfaceTypes };
  for (const name of ["lan", "internal"] as const) {
    if (replaces('interface', name)) delete lanInterfaceTypes[name];
  }
  Object.assign(lanInterfaceTypes, result.lanInterfaceTypes);

  const lan = [...(previous?.lan ?? []).filter(({ type, name }) => !replaces(type, name)), ...result.switches];
  const extra = new Map<string, ObservedMembership>();
  for (const entry of [...(previous?.otherMembership ?? []).filter(({ source, name }) => !replaces(source, name)), ...unsupported]) {
    const key = `${entry.source}/${entry.name}`;
    const old = extra.get(key);
    extra.set(key, old ? { ...entry, members: [...new Set([...old.members, ...entry.members])] } : entry);
  }
  const otherMembership = [...extra.values()];
  const hasHardwareLanTable = hardwareRead || (!result.hasHardwareLanOutput && Boolean(previous?.hasHardwareLanTable || previous?.hasBothLanTables));
  const hasSoftwareLanTable = softwareRead || (!result.hasSoftwareLanOutput && Boolean(previous?.hasSoftwareLanTable || previous?.hasBothLanTables));
  const conflictingDhcp = result.dhcp.some(({ id, interface: name }) =>
    !previous?.dhcp?.some((entry) => entry.id === id && entry.interface === name));
  const dhcp = result.hasDhcpTable ? result.dhcp : [...(previous?.dhcp ?? []).filter(({ id }) =>
    !result.dhcp.some((entry) => entry.id === id)), ...result.dhcp];
  const hasDhcpTable = result.hasDhcpTable || (previous?.hasDhcpTable && !conflictingDhcp);
  const nonDefaultInterfaces = [...new Set([
    ...(previous?.nonDefaultInterfaces ?? []).filter((name) => !replaces('interface', name)),
    ...(result.nonDefaultInterfaces ?? []),
  ])];
  const parents = new Map<string, ObservedInterfaceParent>();
  for (const entry of [...(previous?.interfaceParents ?? []).filter(({ name }) => !replaces('interface', name)),
    ...(result.interfaceParents ?? [])]) parents.set(`${entry.name}/${entry.parent}`, entry);
  const partialNames = new Set(result.partialPhysicalInterfaces?.map(({ name }) => name));
  const physicalInterfaces = new Map((previous?.physicalInterfaces ?? [])
    .filter(({ name }) => !replaces('interface', name) || partialNames.has(name)).map((entry) => [entry.name, entry]));
  for (const row of result.physicalInterfaces ?? []) physicalInterfaces.set(row.name, row);
  for (const row of result.partialPhysicalInterfaces ?? []) {
    const merged = positiveAddressEvidence(row, physicalInterfaces.get(row.name));
    physicalInterfaces.set(row.name, merged);
  }
  const link = result.fortilinkObject;
  let fortilink = link ?? (replaces('interface', 'fortilink') ? null : previous?.fortilink);
  if (previous?.fortilink?.members.length && !result.hasBoundedFortilinkObject && !result.hasBoundedInterfaceTable) {
    if (!link?.members.length) fortilink = previous.fortilink;
    else {
      const members = [...new Set([...previous.fortilink.members, ...link.members])];
      const compatible = members.length === link.members.length && link.active === previous.fortilink.active;
      fortilink = { ...link, members, active: link.active && compatible,
        ...(link.active && link.minLinks === undefined && previous.fortilink.minLinks !== undefined ? { minLinks: previous.fortilink.minLinks } : {}) };
    }
  }

  return {
    sourceHost: result.sourceHost ?? previous?.sourceHost,
    ...(result.sourceSerial || previous?.sourceSerial ? { sourceSerial: result.sourceSerial ?? previous?.sourceSerial } : {}),
    sessionHelpers: result.sessionHelpers ?? previous?.sessionHelpers,
    ...(previous?.references ? { references: previous.references } : {}),
    ...(previous?.unreadReferences?.length ? { unreadReferences: previous.unreadReferences } : {}),
    lan,
    ...(hasHardwareLanTable ? { hasHardwareLanTable: true as const } : {}),
    ...(hasSoftwareLanTable ? { hasSoftwareLanTable: true as const } : {}),
    hasBothLanTables: hasHardwareLanTable && hasSoftwareLanTable,
    fortilink,
    hasManagedFortiSwitches: result.sourceSerial ? result.hasManagedFortiSwitches ?? previous?.hasManagedFortiSwitches : previous?.hasManagedFortiSwitches,
    dhcp,
    ...(hasDhcpTable ? { hasDhcpTable: true as const } : {}),
    ntp: result.ntp ?? previous?.ntp,
    otherMembership,
    nonDefaultInterfaces,
    interfaceParents: [...parents.values()],
    ...(result.hasFullInterfaceTable || previous?.hasFullInterfaceTable ? { hasFullInterfaceTable: true as const } : {}),
    hasBoundedInterfaceTable: result.hasFullInterfaceTable ? result.hasBoundedInterfaceTable : previous?.hasBoundedInterfaceTable,
    interfaceNames: [...new Set([...(result.hasFullInterfaceTable ? [] : previous?.interfaceNames ?? []), ...interfaceNames])],
    ...(Object.keys(lanInterfaceTypes).length ? { lanInterfaceTypes } : {}),
    ...(physicalInterfaces.size ? { physicalInterfaces: [...physicalInterfaces.values()] } : {}),
  };
}

export function applyFortiReferences(project: ProjectInput, result: SuccessfulFortiRefcount): ProjectInput {
  const previous = project.fortiEvidence;
  if (previous?.sourceChanged || conflictingFortiHost(previous, result, project.deployment ? undefined : project.device.hostname) ||
    (!project.deployment && previous?.sourceSerial !== result.sourceSerial)) return project;
  const reports = previous?.references;
  const changes = (Object.keys(result.reports) as (keyof typeof result.reports)[]).filter((target) =>
    JSON.stringify(reports?.[target]) !== JSON.stringify(result.reports[target]));
  if (!changes.length) return previous && result.sourceSerial && previous.sourceHost !== result.sourceHost
    ? { ...project, fortiEvidence: { ...previous, sourceHost: result.sourceHost } } : project;
  const objectReportsChanged = changes.some((target) => isFortiCleanupObjectReference(target));
  const factory = changes.some((target) => isFortiCleanupObjectReference(target) && reports?.[target] !== undefined)
    ? clearReferenceSelections(project.factory) : project.factory;
  const unread = previous?.unreadReferences?.filter((target) => !Object.hasOwn(result.reports, target));
  return {
    ...project,
    fortiEvidence: { ...previous, sourceHost: result.sourceHost,
      ...(result.sourceSerial ? { sourceSerial: result.sourceSerial } : {}),
      references: { ...reports, ...result.reports }, ...(unread?.length ? { unreadReferences: unread } : { unreadReferences: undefined }) },
    factory: factory && { ...factory, confirmed: false },
    fortilink: objectReportsChanged && project.fortilink?.mode === 'delete' ? { ...project.fortilink, confirmed: false } : project.fortilink,
    restoredPortReviewKey: undefined,
  };
}

export function invalidateFortiReferences(project: ProjectInput, targets?: readonly FortiRefTarget[]): ProjectInput {
  const previous = project.fortiEvidence;
  const invalidated = targets ?? (Object.keys(previous?.references ?? {}) as FortiRefTarget[]);
  const cleanupObjectsChanged = !targets || targets.some(isFortiCleanupObjectReference);
  const factory = cleanupObjectsChanged ? clearReferenceSelections(project.factory) : project.factory;
  const unread = [...new Set([...(previous?.unreadReferences ?? []), ...invalidated])];
  const references = { ...previous?.references };
  for (const target of invalidated) delete references[target];
  return { ...project, fortiEvidence: { ...previous, references, ...(unread.length ? { unreadReferences: unread } : {}) },
    factory: factory && { ...factory, confirmed: false },
    fortilink: cleanupObjectsChanged && project.fortilink?.mode === 'delete' ? { ...project.fortilink, confirmed: false } : project.fortilink,
    restoredPortReviewKey: undefined };
}

export function invalidateObservedHelpers(project: ProjectInput): ProjectInput {
  if (!project.fortiEvidence?.sessionHelpers && !project.factory?.helperIds.trim()) return project;
  const factory = clearObservedHelpers(project.factory);
  return { ...project, fortiEvidence: { ...project.fortiEvidence, sessionHelpers: [] },
    factory: factory?.helperIds !== undefined ? { ...factory, confirmed: false } : factory, restoredPortReviewKey: undefined };
}

export function invalidateFortiPortRead(project: ProjectInput, serial: string, tables: readonly FortiRecheckTable[]): ProjectInput {
  const evidence = project.fortiEvidence;
  if (!tables.length || !evidence || evidence.sourceSerial !== serial) return project;
  return resetFortiEvidence({ ...project, fortiEvidence: { ...evidence, sourceChanged: true, networkRecheckOnly: true,
    recheckTables: [...new Set([...(evidence.recheckTables ?? []), ...tables])] } });
}

export function resetFortiEvidence(project: ProjectInput, options?: { allowDifferentSource?: true }): ProjectInput {
  const factory = clearFactoryDiscovery(project.factory);
  let fortiEvidence = project.fortiEvidence?.sourceChanged ? project.fortiEvidence : undefined;
  if (fortiEvidence && options?.allowDifferentSource) {
    const { sourceHost, sourceSerial, ...pendingTables } = fortiEvidence;
    fortiEvidence = pendingTables;
  }
  return {
    ...project,
    fortiEvidence,
    ...((project.baseline.adminCertReviewed || project.baseline.syslogReviewed) && (options?.allowDifferentSource ||
      project.fortiEvidence?.sourceSerial !== fortiEvidence?.sourceSerial || (fortiEvidence?.sourceChanged && !fortiEvidence.networkRecheckOnly))
      ? { baseline: { ...project.baseline, adminCertReviewed: undefined, syslogReviewed: undefined } } : {}),
    factory: factory && { ...factory, confirmed: false, lanMode: 'check', clearZtp: false, dhcpClientPorts: undefined },
    fortilink: undefined,
    restoreNeedsPortReview: true,
    restoredPortReviewKey: undefined,
    restoredLan: undefined,
    restoredFortilink: undefined,
  };
}

export function unreadFortiTargets(evidence: FortiEvidence): FortiRefTarget[] {
  return [...new Set([...Object.keys(evidence.references ?? {}) as FortiRefTarget[], ...evidence.unreadReferences ?? []])];
}

const recheckCommands = {
  interfaces: 'show system interface',
  hardwareLan: 'show system virtual-switch',
  softwareLan: 'show system switch-interface',
  dhcp: 'show system dhcp server',
  ntp: 'show system ntp',
  sessionHelpers: 'show full-configuration system session-helper',
  managedSwitches: fortiManagedSwitchCommand,
} satisfies Record<FortiRecheckTable, string>;

export const fortiRecheckTables: readonly FortiRecheckTable[] = Object.keys(recheckCommands) as FortiRecheckTable[];

export function requiredFortiTables(evidence: FortiEvidence): FortiRecheckTable[] {
  const observed = {
    interfaces: evidence.hasFullInterfaceTable || evidence.fortilink !== undefined || evidence.interfaceNames?.length ||
      evidence.physicalInterfaces?.length || evidence.interfaceParents?.length || evidence.nonDefaultInterfaces?.length ||
      evidence.otherMembership?.some(({ source }) => source === 'interface'),
    hardwareLan: evidence.hasHardwareLanTable || evidence.hasBothLanTables || evidence.lan?.some(({ type }) => type === 'hardware') ||
      evidence.otherMembership?.some(({ source }) => source === 'hardware'),
    softwareLan: evidence.hasSoftwareLanTable || evidence.hasBothLanTables || evidence.lan?.some(({ type }) => type === 'software') ||
      evidence.otherMembership?.some(({ source }) => source === 'software'),
    dhcp: evidence.hasDhcpTable || evidence.dhcp?.length,
    ntp: evidence.ntp !== undefined,
    sessionHelpers: evidence.sessionHelpers !== undefined,
    managedSwitches: evidence.hasManagedFortiSwitches !== undefined,
  } satisfies Record<FortiRecheckTable, unknown>;
  return fortiRecheckTables.filter((table) => observed[table] || evidence.recheckTables?.includes(table));
}

export function fortiReplacementIssue(previous: FortiEvidence | undefined, result: SuccessfulFortiDiscovery): string | undefined {
  if (!previous || !result.sourceSerial || (previous.sourceSerial && !previous.sourceChanged)) return;
  const read = {
    interfaces: result.hasBoundedInterfaceTable,
    hardwareLan: result.hasHardwareLanTable,
    softwareLan: result.hasSoftwareLanTable,
    dhcp: result.hasDhcpTable,
    ntp: result.ntp !== undefined,
    sessionHelpers: result.sessionHelpers !== undefined,
    managedSwitches: result.hasManagedFortiSwitches !== undefined,
  } satisfies Record<FortiRecheckTable, boolean | undefined>;
  const missing = requiredFortiTables(previous).filter((table) => !read[table]).map((table) => recheckCommands[table]);
  if (missing.length) return `Chạy và dán thêm ${missing.join(', ')} cùng get system status để kiểm tra lại các bảng đã đọc trước đó.`;
}

export function markFortiTargetChanged(project: ProjectInput): ProjectInput {
  if (project.deployment && project.deployment.kind !== 'fortigate-ha') return project;
  const evidence = project.fortiEvidence ?? (project.restoreNeedsPortReview && (project.restoredLan?.length || project.restoredFortilink)
    ? { lan: project.restoredLan, fortilink: project.restoredFortilink } : undefined);
  if (!evidence) return project;
  const { networkRecheckOnly: _networkRecheckOnly, ...pending } = evidence;
  return resetFortiEvidence({ ...project, fortiEvidence: { ...pending, sourceChanged: true } },
    project.deployment ? { allowDifferentSource: true } : undefined);
}

export function applyFortiEvidence(project: ProjectInput, parsed: SuccessfulFortiDiscovery, targets: readonly string[]): ProjectInput {
  let previous = project.fortiEvidence;
  const standalone = !project.deployment;
  if (conflictingFortiHost(previous, parsed, standalone ? project.device.hostname : undefined) ||
    ((previous?.sourceChanged || (standalone && previous?.sourceSerial)) && !parsed.sourceSerial)) return project;
  if (previous?.sourceChanged || (standalone && parsed.sourceSerial && !previous?.sourceSerial)) {
    if (fortiReplacementIssue(previous, parsed)) return project;
    const unreadReferences = previous ? unreadFortiTargets(previous) : [];
    if (previous || project.factory || project.fortilink) {
      const restoreNeedsPortReview = previous?.sourceChanged || project.restoreNeedsPortReview || undefined;
      project = { ...resetFortiEvidence({ ...project, fortiEvidence: undefined }), restoreNeedsPortReview };
    }
    previous = unreadReferences.length ? { unreadReferences } : undefined;
  }
  const fortiEvidence = mergeFortiEvidence(previous, parsed);
  const lanReferenceState = (evidence: FortiEvidence | undefined, name: ObservedLanSwitch['name']) => JSON.stringify([
    normalizeObservedLan(evidence?.lan?.filter((entry) => entry.name === name)), evidence?.lanInterfaceTypes?.[name],
    observedDhcpForDeletion(evidence, [name]), Boolean(evidence?.nonDefaultInterfaces?.includes(name)),
    (evidence?.interfaceParents ?? []).filter(({ name: child, parent }) => child === name || parent === name)
      .map(({ name: child, parent }) => `${child}/${parent}`).sort(),
    Boolean(evidence?.ntp?.listen.includes(name)), Boolean(evidence?.ntp?.clientEgress.includes(name)),
  ]);
  const staleReferences: FortiRefTarget[] = (["lan", "internal"] as const).flatMap((name) => {
    const ref = `interface/${name}` as const;
    return previous?.sourceSerial && previous.references?.[ref] &&
      lanReferenceState(previous, name) !== lanReferenceState(fortiEvidence, name) ? [ref] : [];
  });
  const relatedLan = (evidence?: FortiEvidence) => normalizeObservedLan(guidableLan(evidence, targets));
  const lanChanged = JSON.stringify(relatedLan(previous)) !== JSON.stringify(relatedLan(fortiEvidence));
  const sameFortilink = JSON.stringify(previous?.fortilink && { ...previous.fortilink, members: [...previous.fortilink.members].sort() }) ===
    JSON.stringify(fortiEvidence.fortilink && { ...fortiEvidence.fortilink, members: [...fortiEvidence.fortilink.members].sort() });
  if (!sameFortilink && previous?.fortilink && parsed.hasManagedFortiSwitches === undefined && previous.hasManagedFortiSwitches === false) {
    fortiEvidence.hasManagedFortiSwitches = undefined;
  }
  const lanToDelete = lanSwitchesToDelete(project.factory, targets);
  const aggregateMembers = project.aggregates.flatMap(({ members }) => members);
  const previousAddresses = new Map(previous?.physicalInterfaces?.map((row) => [row.name, row]));
  const observedAddresses = new Map(fortiEvidence.physicalInterfaces?.map((row) => [row.name, row]));
  const memberAddressesChanged = aggregateMembers.some((name) => !sameAddressObservation(
    previousAddresses.get(name), observedAddresses.get(name),
  ));
  const factoryDependencies = [...new Set([...lanToDelete, ...aggregateMembers])];
  const ntpFactoryReferences = (evidence?: FortiEvidence) => factoryDependencies.filter((name) =>
    evidence?.ntp?.listen.includes(name) || evidence?.ntp?.clientEgress.includes(name));
  const parentsOf = (evidence: FortiEvidence | undefined, interfaces: readonly string[]) => JSON.stringify(
    evidence?.interfaceParents?.filter(({ parent }) => interfaces.includes(parent)).map(({ name, parent }) => `${parent}/${name}`).sort() ?? []);
  const lanDependenciesChanged = JSON.stringify(ntpFactoryReferences(previous)) !== JSON.stringify(ntpFactoryReferences(fortiEvidence)) ||
    parentsOf(previous, factoryDependencies) !== parentsOf(fortiEvidence, factoryDependencies);
  const dhcpChanged = (interfaces: string[]) => JSON.stringify(observedDhcpForDeletion(previous, interfaces)) !==
    JSON.stringify(observedDhcpForDeletion(fortiEvidence, interfaces));
  function dhcpBindingChanged(id: string) {
    const previousInterface = previous?.dhcp?.find((row) => row.id === id)?.interface;
    const actual = parsed.dhcp.find((row) => row.id === id)?.interface;
    return (actual !== undefined || parsed.hasDhcpTable === true) &&
      (previousInterface !== actual || (!previous?.hasDhcpTable && parsed.hasDhcpTable === true));
  }
  let factory = clearFactoryDiscovery(project.factory, { lan: lanChanged, dhcp: false });
  if (lanChanged || !sameFortilink) factory = clearReferenceSelections(factory);
  if (factory) {
    if (parsed.sessionHelpers && factory.helperIds.trim()) {
      const current = new Map(parsed.sessionHelpers.map((row) => [row.id, row]));
      const prior = new Map(previous?.sessionHelpers?.map((row) => [row.id, row]));
      const ids = factory.helperIds.split(/[ ,]+/).filter(Boolean);
      const changed = ids.filter((id) => !sameSessionHelper(prior.get(id), current.get(id)) || prior.size === 0);
      const stale = (factory.observedHelpers ?? []).filter((row) => !sameSessionHelper(row, current.get(row.id))).map(({ id }) => id);
      if (stale.length) factory = clearObservedHelpers(factory, stale)!;
      if (changed.length) factory = { ...factory, confirmed: false };
    }
    if (memberAddressesChanged && (factory.dhcpClientEvidenceKey || factory.dhcpClientPorts ||
      factory.manualDhcpClientsReviewed || factory.clearZtp)) {
      factory = { ...factory, confirmed: false, clearZtp: false, dhcpClientEvidenceKey: undefined,
        dhcpClientPorts: undefined, manualDhcpClientsReviewed: undefined };
    }
    const ids = factory.dhcpIds.split(/[ ,]+/).filter(Boolean);
    const staleImported = (factory.fromShowDhcp ?? []).filter(dhcpBindingChanged);
    const lanCoverageChanged = lanToDelete.length > 0 && (previous?.hasBothLanTables !== fortiEvidence.hasBothLanTables ||
      previous?.hasDhcpTable !== fortiEvidence.hasDhcpTable);
    if (lanChanged || lanDependenciesChanged || lanCoverageChanged || dhcpChanged(factoryDependencies) || ids.some(dhcpBindingChanged) || staleImported.length) {
      factory = { ...factory, confirmed: false };
    }
    if (staleImported.length) {
      factory = { ...factory, fromShowDhcp: factory.fromShowDhcp?.filter((id) => !staleImported.includes(id)),
        dhcpIds: ids.filter((id) => !staleImported.includes(id)).join(' ') };
    }
  }
  const fortilink = sameFortilink ? project.fortilink : undefined;
  const linkDependenciesChanged = dhcpChanged(['fortilink']) || previous?.hasDhcpTable !== fortiEvidence.hasDhcpTable ||
    fortilinkNtpCleanup(previous?.ntp) !== fortilinkNtpCleanup(fortiEvidence.ntp) ||
    parentsOf(previous, ['fortilink']) !== parentsOf(fortiEvidence, ['fortilink']) ||
    previous?.hasManagedFortiSwitches !== fortiEvidence.hasManagedFortiSwitches;
  const dependenciesChanged = fortilink?.mode === 'delete' && linkDependenciesChanged;
  const priorLinkStateChanged = (previous?.fortilink !== undefined && !sameFortilink) ||
    (previous?.hasDhcpTable && dhcpChanged(['fortilink'])) ||
    (previous?.ntp && fortilinkNtpCleanup(previous.ntp) !== fortilinkNtpCleanup(fortiEvidence.ntp)) ||
    (previous?.hasFullInterfaceTable && parentsOf(previous, ['fortilink']) !== parentsOf(fortiEvidence, ['fortilink'])) ||
    (previous?.hasManagedFortiSwitches !== undefined && previous.hasManagedFortiSwitches !== fortiEvidence.hasManagedFortiSwitches);
  if (previous?.sourceSerial && previous.references?.['interface/fortilink'] && priorLinkStateChanged) {
    staleReferences.push('interface/fortilink');
  }
  const sameEvidence = JSON.stringify(previous) === JSON.stringify(fortiEvidence);
  const updated = {
    ...project, fortiEvidence, factory,
    ...((project.baseline.adminCertReviewed || project.baseline.syslogReviewed) && project.fortiEvidence?.sourceSerial !== fortiEvidence.sourceSerial
      ? { baseline: { ...project.baseline, adminCertReviewed: undefined, syslogReviewed: undefined } } : {}),
    fortilink: dependenciesChanged ? { ...fortilink, confirmed: false, ...(fortilink.autoDelete
      ? { disableNtp: fortilinkNtpCleanup(fortiEvidence.ntp) === 'disable' } : {}) } : fortilink,
    restoredPortReviewKey: sameEvidence ? project.restoredPortReviewKey : undefined,
  };
  return staleReferences.length ? invalidateFortiReferences(updated, staleReferences) : updated;
}
