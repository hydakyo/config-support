import { clearFactoryDiscovery, fortilinkNtpCleanup, guidableLan, lanSwitchesToDelete, normalizeObservedLan, observedDhcpForDeletion } from './factory.ts';
import type { readFortiDiscovery } from './fortiShowParser.ts';
import type { FortiEvidence, ObservedLanSwitch, ObservedMembership, ProjectInput } from './model.ts';

export type SuccessfulFortiDiscovery = Extract<ReturnType<typeof readFortiDiscovery>, { switches: ObservedLanSwitch[] }>;

export function mergeFortiEvidence(previous: FortiEvidence | undefined, result: SuccessfulFortiDiscovery): FortiEvidence {
  const unsupported = result.otherMembership ?? [];
  const interfaceNames = new Set(result.interfaceObjects);
  const hardwareRead = Boolean(result.hasHardwareLanTable || result.hasBothLanTables);
  const softwareRead = Boolean(result.hasSoftwareLanTable || result.hasBothLanTables);

  function replaces(source: ObservedMembership['source'], name: string): boolean {
    if (source === 'interface') return Boolean(result.hasFullInterfaceTable) || interfaceNames.has(name);
    return source === 'hardware' ? hardwareRead : softwareRead;
  }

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
  const nonDefaultInterfaces = [...new Set([
    ...(previous?.nonDefaultInterfaces ?? []).filter((name) => !replaces('interface', name)),
    ...(result.nonDefaultInterfaces ?? []),
  ])];

  return {
    lan,
    ...(hasHardwareLanTable ? { hasHardwareLanTable: true as const } : {}),
    ...(hasSoftwareLanTable ? { hasSoftwareLanTable: true as const } : {}),
    hasBothLanTables: hasHardwareLanTable && hasSoftwareLanTable,
    fortilink: result.fortilinkObject ?? (replaces('interface', 'fortilink') ? null : previous?.fortilink),
    dhcp: result.hasDhcpTable ? result.dhcp : conflictingDhcp ? undefined : previous?.dhcp,
    ntp: result.ntp ?? previous?.ntp,
    otherMembership,
    nonDefaultInterfaces,
  };
}

export function applyFortiEvidence(project: ProjectInput, parsed: SuccessfulFortiDiscovery, targets: readonly string[]): ProjectInput {
  const previous = project.fortiEvidence;
  const fortiEvidence = mergeFortiEvidence(previous, parsed);
  const relatedLan = (evidence?: FortiEvidence) => normalizeObservedLan(guidableLan(evidence, targets));
  const lanChanged = JSON.stringify(relatedLan(previous)) !== JSON.stringify(relatedLan(fortiEvidence));
  const sameFortilink = JSON.stringify(previous?.fortilink && { ...previous.fortilink, members: [...previous.fortilink.members].sort() }) ===
    JSON.stringify(fortiEvidence.fortilink && { ...fortiEvidence.fortilink, members: [...fortiEvidence.fortilink.members].sort() });
  const lanToDelete = lanSwitchesToDelete(project.factory, targets);
  const dhcpChanged = (interfaces: string[]) => JSON.stringify(observedDhcpForDeletion(previous, interfaces)) !==
    JSON.stringify(observedDhcpForDeletion(fortiEvidence, interfaces));
  function dhcpBindingChanged(id: string) {
    const previousInterface = previous?.dhcp?.find((row) => row.id === id)?.interface;
    const actual = parsed.dhcp.find((row) => row.id === id)?.interface;
    return (actual !== undefined || parsed.hasDhcpTable === true) && previousInterface !== actual;
  }
  let factory = clearFactoryDiscovery(project.factory, { lan: lanChanged, dhcp: false });
  if (factory) {
    const ids = factory.dhcpIds.split(/[ ,]+/).filter(Boolean);
    const staleImported = (factory.fromShowDhcp ?? []).filter(dhcpBindingChanged);
    if (lanChanged || dhcpChanged(lanToDelete) || ids.some(dhcpBindingChanged) || staleImported.length) {
      factory = { ...factory, confirmed: false };
    }
    if (staleImported.length) {
      factory = { ...factory, fromShowDhcp: factory.fromShowDhcp?.filter((id) => !staleImported.includes(id)),
        dhcpIds: ids.filter((id) => !staleImported.includes(id)).join(' ') };
    }
  }
  const fortilink = sameFortilink ? project.fortilink : undefined;
  const dependenciesChanged = fortilink?.mode === 'delete' && (dhcpChanged(['fortilink']) ||
    fortilinkNtpCleanup(previous?.ntp) !== fortilinkNtpCleanup(fortiEvidence.ntp));
  return {
    ...project, fortiEvidence, factory,
    fortilink: dependenciesChanged ? { ...fortilink, confirmed: false } : fortilink,
    restoredPortReviewKey: project.restoreNeedsPortReview ? undefined : project.restoredPortReviewKey,
  };
}
