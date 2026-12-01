import { isFgcpFortiLink, supportsFortiGateHa } from './deployment.ts';
import { factoryFilename } from './factory.ts';
import { usesLegacyFgcpGuide } from './fgcpHardware.ts';
import { fgcpDataDevice, monitoringFile } from './fortigateHa.ts';
import { parseFortiNetworkBatch, prepareFortiNetworkRows, type FortiNetworkDraftRow, type BatchIssue } from './fortiNetworkImport.ts';
import { generate, type Generation } from './generate.ts';
import { gaiaClusterNetworkFiles, supportsGaiaCluster } from './gaiaCluster.ts';
import { srxClusterFiles, supportsSrxCluster } from './srxCluster.ts';
import { planLiveGaiaCluster, type GaiaClusterRow } from './liveGaiaClusterDesign.ts';
import { planLiveSrxCluster, type SrxClusterRow } from './liveSrxClusterDesign.ts';
import type { InterfaceEntryValues } from './interfaceEntrySession.ts';
import { isFortiLinkDeployment, planLiveFortiLink } from './liveFortiLinkDesign.ts';
import { planLivePanos, type PanosEntryRow } from './livePanosDesign.ts';
import { planLiveRouted, supportsRoutedDesign, type RoutedEntryRow } from './liveRoutedDesign.ts';
import { planLiveSan, type SanAliasEntry, type SanZoneDraft } from './liveSanDesign.ts';
import { planLiveSwitch, type LiveSwitchFeedback, type SwitchDesignRow } from './liveSwitchDesign.ts';
import type { DeviceCatalogEntry, Issue, ProjectInput } from './model.ts';
import { panosHaNetworkDevice, panosHaProfile, panosHaSetupFiles, panosPlannedDataPorts, supportsPanosHa } from './panosHa.ts';
import { cleanupFilename } from './preflight.ts';
import { isSanDevice, sanFileName, sanMdsZoningModeValue, sanReviewFields, sanZoningObservationsForDesign, updateSanPlatform } from './platforms/san.ts';
import { findAdapter } from './platforms/index.ts';

export type FortiEntryRow = { key: number; row: FortiNetworkDraftRow };

export function fortiInterfaceValues(project: ProjectInput) {
  return { physical: project.physical, aggregates: project.aggregates, vlans: project.vlans };
}

function fortiRows(project: ProjectInput, device: DeviceCatalogEntry, rows: readonly FortiEntryRow[], table: string) {
  const entered = rows.map(({ row }, index) => ({ line: index + 1, row })).filter(({ row }) => {
    const fields = row.type === 'vlan' ? [row.name, row.parent, row.vlanId] : row.type === 'aggregate'
      ? [row.name, row.ports, row.mode === 'active' ? '' : row.mode] : [row.ports];
    return [row.alias, row.cidr, ...fields].some((value) => value.trim());
  });
  if (table.trim()) {
    const parsed = parseFortiNetworkBatch(table);
    if (parsed.issues) return { project, issues: [], tableIssues: parsed.issues };
    for (const { line, row } of parsed.rows) entered.push({ line: rows.length + line, row });
  }
  if (!entered.length) return { project, issues: [] as BatchIssue[] };
  const checked = prepareFortiNetworkRows(entered, project, device);
  if (!('issues' in checked)) return { project: { ...project, ...checked.network }, issues: [] };
  return { project,
    issues: checked.issues.filter(({ line }) => line === undefined || line <= rows.length),
    tableIssues: checked.issues.flatMap(({ line, message }) =>
      line !== undefined && line > rows.length ? [{ line: line - rows.length, message }] : []),
  };
}

export type LiveInterfaceDesign =
  | { kind: 'forti'; project: ProjectInput; issues: BatchIssue[]; tableIssues?: BatchIssue[] }
  | ({ kind: 'switch'; project: ProjectInput } & LiveSwitchFeedback)
  | { kind: 'panos'; panos: ReturnType<typeof planLivePanos>; project: ProjectInput; setupConflict?: boolean }
  | ({ kind: 'routed' } & ReturnType<typeof planLiveRouted>)
  | ({ kind: 'gaiaCluster' } & ReturnType<typeof planLiveGaiaCluster>)
  | ({ kind: 'srxCluster'; memberDesign: string } & ReturnType<typeof planLiveSrxCluster>)
  | { kind: 'san'; project: ProjectInput; san: ReturnType<typeof planLiveSan> }
  | { kind: 'none'; project: ProjectInput };

export function planLiveInterfaces(project: ProjectInput, base: Generation, values: InterfaceEntryValues): LiveInterfaceDesign {
  const { device } = base;
  if (!device) return { kind: 'none', project };
  const gaiaRows = values['gaia-cluster-rows'] as GaiaClusterRow[] | undefined;
  if (gaiaRows?.length && project.deployment?.kind === 'gaia-clusterxl' && supportsGaiaCluster(device)) {
    return { kind: 'gaiaCluster', ...planLiveGaiaCluster(project, device, gaiaRows) };
  }
  const srxRows = values['srx-cluster-rows'] as SrxClusterRow[] | undefined;
  if (srxRows?.length && project.deployment?.kind === 'srx-chassis-cluster' && supportsSrxCluster(device)) {
    const members = srxRows.flatMap((row) => row.kind === 'reth' && (row.membersA.length || row.membersB.length)
      ? [[row.membersA, row.membersB]] : []);
    return { kind: 'srxCluster', memberDesign: JSON.stringify([project.deployment.ports, ...members]),
      ...planLiveSrxCluster(project, device, srxRows) };
  }
  const routedRows = values['routed-rows'] as RoutedEntryRow[] | undefined;
  if (routedRows?.length && supportsRoutedDesign(project, device)) {
    return { kind: 'routed', ...planLiveRouted(project, device, routedRows) };
  }
  if (isSanDevice(device)) {
    const san = planLiveSan(project, (values['san-aliases'] as SanAliasEntry[] | undefined) ?? [],
      (values['san-zone'] as SanZoneDraft[] | undefined) ?? [], (values['san-alias-table'] as string | undefined) ?? '');
    return { kind: 'san', project: san.project, san };
  }
  const panosRows = values['panos-rows'] as PanosEntryRow[] | undefined;
  const deployment = project.deployment;
  if (panosRows?.length && device.vendor === 'paloalto' &&
    (!deployment || (deployment.kind === 'panos-ha' && supportsPanosHa(device)))) {
    const adapter = findAdapter(device);
    const fields = adapter?.fieldsForDevice?.(device) ?? adapter?.fields;
    if (fields?.some(({ key }) => key === 'layer3')) {
      const inventory = deployment?.kind === 'panos-ha' ? panosHaNetworkDevice(device, deployment) : device;
      const panos = planLivePanos(project, inventory, panosRows);
      const profile = deployment?.kind === 'panos-ha' ? panosHaProfile(device, deployment) : undefined;
      const planned = panosPlannedDataPorts(undefined, panosRows);
      const setupConflict = profile?.useManagement && (planned.has(profile.links[1].port) || planned.has(profile.links[2].port));
      return { kind: 'panos', project: panos.project, panos, setupConflict };
    }
  }
  const rows = values['fortigate-rows'] as FortiEntryRow[] | undefined;
  const fortiTable = (values['fortigate-table'] as string | undefined) ?? '';
  if ((rows?.length || fortiTable.trim()) && device.fortios && !device.hypervisor && !device.cloudProvider) {
    const ha = project.deployment?.kind === 'fortigate-ha' && supportsFortiGateHa(device) && !usesLegacyFgcpGuide(device)
      ? project.deployment : undefined;
    if (!project.deployment || ha) return { kind: 'forti', ...fortiRows(project, ha ? fgcpDataDevice(device, ha) : device, rows ?? [], fortiTable) };
  }
  const switching = values['switch-rows'] as SwitchDesignRow[] | undefined;
  const switchTable = (values['switch-table'] as string | undefined) ?? '';
  if (!switching?.length && !switchTable.trim()) return { kind: 'none', project };
  if (isFortiLinkDeployment(deployment)) {
    return switching?.length ? { kind: 'switch', ...planLiveFortiLink(project, device, switching) } : { kind: 'none', project };
  }
  return { kind: 'switch', ...planLiveSwitch(project, base, switching ?? [], switchTable) };
}

const entryIssue = (path: string, message: string): Issue => ({ path, message, severity: 'error', section: 'interfaces' });
const panosDataFields = ['layer3', 'aggregate', 'subinterfaces'] as const;
const editorRowPaths = { panos: 'livePanosRows', routed: 'liveRoutedRows', gaiaCluster: 'liveGaiaClusterRows', srxCluster: 'liveSrxClusterRows' } as const;

function tableIssue(path: string, { line, message }: BatchIssue): Issue {
  return { ...entryIssue(path, line ? `Dòng ${line} · ${message}` : message), line };
}

export function liveInterfaceIssues(live: LiveInterfaceDesign): Issue[] {
  if (live.kind === 'forti') return [
    ...live.issues.map(({ line, message }) => entryIssue(line ? `liveFortiRows.${line}` : 'liveFortiRows', line ? `Dòng ${line} · ${message}` : message)),
    ...(live.tableIssues ?? []).map((issue) => tableIssue('liveFortiTable', issue)),
  ];
  if (live.kind === 'switch') {
    if (live.tableIssue) return [tableIssue('liveSwitchTable', live.tableIssue)];
    if (live.message) return [entryIssue(live.sourceRow ? `liveSwitchRows.${live.sourceRow}` : 'liveSwitchRows',
      live.sourceRow ? `Mục ${live.sourceRow} · ${live.message}` : live.message)];
  }
  if (live.kind === 'panos' || live.kind === 'routed' || live.kind === 'gaiaCluster' || live.kind === 'srxCluster') {
    const path = editorRowPaths[live.kind];
    const issues = live.kind === 'panos' ? live.panos.issues : live.issues;
    return issues.map(({ line, message }) => entryIssue(line === undefined ? path : `${path}.${line}`,
      line === undefined ? message : `Dòng ${line} · ${message}`));
  }
  if (live.kind === 'san') return [
    ...(live.san.aliasMessage ? [entryIssue('liveSanAliases', live.san.aliasMessage)] : []),
    ...(live.san.tableMessage ? [entryIssue('liveSanAliasTable', live.san.tableMessage)] : []),
    ...Object.values(live.san.zoneMessages ?? {}).map((message) => entryIssue('liveSanZones', message)),
  ];
  return [];
}

export function resultWithLiveInterfaces(project: ProjectInput, base: Generation, live: LiveInterfaceDesign): Generation {
  const result = live.project === project ? base : generate(live.project);
  const issues = liveInterfaceIssues(live);
  const rowPath = live.kind === 'routed' || live.kind === 'panos' || live.kind === 'gaiaCluster' || live.kind === 'srxCluster'
    ? editorRowPaths[live.kind] : undefined;
  const prefix = live.kind === 'gaiaCluster' || live.kind === 'srxCluster' ? 'deployment.' : 'platform.';
  const sourceRows: Partial<Record<string, Readonly<Record<number, number>>>> | undefined =
    live.kind === 'panos' ? live.panos.sourceRows : 'sourceRows' in live ? live.sourceRows : undefined;
  const generatedIssues = sourceRows ? result.issues.map((issue) => {
    if (!rowPath || issue.section !== 'interfaces' || !issue.path.startsWith(prefix) || issue.line === undefined) return issue;
    const line = sourceRows[issue.path.slice(prefix.length)]?.[issue.line];
    return line === undefined ? issue : { ...issue, path: `${rowPath}.${line}`, line,
      message: 'Dòng ' + line + ' · ' + issue.message.replace(/^Dòng \d+\s*[:·]\s*/u, '') };
  }) : result.issues;
  const blocking = [...issues, ...generatedIssues.filter(({ path, severity }) => rowPath && path.startsWith(rowPath + '.') && severity === 'error')];
  if (!blocking.length) return generatedIssues === result.issues ? result : { ...result, issues: generatedIssues };
  const blockedSanFiles = new Set(live.kind === 'san' ? (live.san.blockedSides ?? []).flatMap((side) =>
    (['mode', 'zoning', 'activate', 'commit', 'enable', 'save'] as const).map((stage) => sanFileName(side, stage))) : []);
  const blocked = (name = '') => live.kind === 'san' ? blockedSanFiles.has(name)
    : live.kind === 'gaiaCluster' ? gaiaClusterNetworkFiles.includes(name)
    : live.kind === 'srxCluster' ? [srxClusterFiles.cleanupA, srxClusterFiles.cleanupB, srxClusterFiles.reth].some((file) => file === name)
    : /-(?:interfaces|network|vlans-ports)\.cli$/.test(name) ||
      (live.kind === 'forti' && [factoryFilename, cleanupFilename, monitoringFile].includes(name)) ||
      (live.kind === 'panos' && ([factoryFilename, '05-panos-ha-active-cleanup.cli'].includes(name) ||
        (live.setupConflict && panosHaSetupFiles.some((file) => name === file))));
  const blockedCli = new Set(result.files.filter(({ name }) => blocked(name)).map(({ text }) => text));
  const available = result.files.filter(({ name }) => !blocked(name));
  const note = [
    '# Kiểm tra thiết kế đang nhập', '',
    `- Thiết bị: ${result.device?.product ?? project.device.model} · ${project.device.hostname || 'Chưa đặt hostname'}`, '',
    '## Dòng đang nhập cần sửa', '', ...blocking.map(({ message }) => '- ' + message), '',
    '## Tệp sẵn sàng ở bước hiện tại', '',
    ...available.filter(({ name }) => name !== 'review-checklist.md').map(({ name }) => `- \`${name}\``), '',
    ...(result.fortiAdminCert?.checklist ?? []),
    'Hoàn tất các dòng trong Interfaces để tạo checklist triển khai theo thiết kế.', '',
  ].join('\n');
  return { ...result, issues: [...issues, ...generatedIssues],
    ...(live.kind === 'srxCluster' ? { srxRethLinks: undefined, srxClusterFactoryReview: undefined } : {}),
    files: available.map((file) => file.name === 'review-checklist.md' ? { ...file, text: note } : file),
    blocks: result.blocks.filter(({ file, cli }) => !blocked(file) && !blockedCli.has(cli)),
    previewBlocks: result.previewBlocks.filter(({ file }) => !blocked(file)),
  };
}

const switchKeys = ['vlans', 'ports', 'lacp', 'lags', 'primaryPorts', 'secondaryPorts'];
const sanDataKeys = ['sanEndpointsA', 'sanEndpointsB', 'sanZonesA', 'sanZonesB'];

export function invalidateLiveInterfaceReviews(project: ProjectInput, device: DeviceCatalogEntry | undefined,
  before: LiveInterfaceDesign, after: LiveInterfaceDesign): ProjectInput {
  const previousTopology = before.project.deployment;
  const currentTopology = after.project.deployment;
  if (project.deployment?.kind === 'gaia-clusterxl' && previousTopology?.kind === project.deployment.kind && currentTopology?.kind === previousTopology.kind &&
    (before.kind === 'gaiaCluster' || after.kind === 'gaiaCluster')) {
    if (previousTopology.ports === currentTopology.ports && previousTopology.lags === currentTopology.lags && previousTopology.vlans === currentTopology.vlans &&
      !(after.kind === 'gaiaCluster' && after.issues.length)) return project;
    return { ...project, deployment: { ...project.deployment, reviewed: undefined, status: undefined } };
  }
  if (project.deployment?.kind === 'srx-chassis-cluster' && previousTopology?.kind === project.deployment.kind && currentTopology?.kind === previousTopology.kind &&
    (before.kind === 'srxCluster' || after.kind === 'srxCluster')) {
    // Factory port checks concern physical members. Completing an IPv4 or VLAN
    // cell can temporarily withdraw the plan without changing those members.
    const portsChanged = (before.kind === 'srxCluster' ? before.memberDesign : JSON.stringify([previousTopology.ports])) !==
      (after.kind === 'srxCluster' ? after.memberDesign : JSON.stringify([currentTopology.ports]));
    if (!portsChanged && previousTopology.ports === currentTopology.ports && previousTopology.vlans === currentTopology.vlans &&
      !(after.kind === 'srxCluster' && after.issues.length)) return project;
    return { ...project, deployment: { ...project.deployment, fabricReviewed: undefined,
      ...(portsChanged && !project.deployment.observation ? { prepared: undefined, factoryPreparation: undefined } : {}) } };
  }
  if (before.kind === 'routed' || after.kind === 'routed') {
    const changed = ['ports', 'lags', 'vlans'].some((field) => before.project.platform?.[field] !== after.project.platform?.[field]);
    if (!changed && !(after.kind === 'routed' && after.issues.length &&
      (project.platform?.factoryReviewed || project.srxFactoryObservation))) return project;
    const platform = { ...project.platform };
    delete platform.factoryReviewed;
    return { ...project, platform, srxFactoryObservation: undefined,
      srxFactoryRejected: changed ? undefined : project.srxFactoryRejected };
  }
  if (before.kind === 'panos' || after.kind === 'panos') {
    const changed = panosDataFields.some((key) => before.project.platform?.[key] !== after.project.platform?.[key]);
    if (!changed) return project;
    const platform = { ...project.platform };
    if (platform.defaults === 'reviewed') delete platform.defaults;
    delete platform.vwireConfirmed;
    delete platform.azureNicReviewed;
    const { deployment } = project;
    return { ...project, platform,
      ...(deployment?.kind === 'panos-ha' ? { deployment: { ...deployment, reviewed: undefined } } : {}) };
  }
  if (before.kind === 'san' || after.kind === 'san') {
    const previous = before.project.platform;
    const next = after.project.platform;
    const changes = Object.fromEntries(sanDataKeys.filter((key) => previous?.[key] !== next?.[key]).map((key) => [key, next?.[key] ?? '']));
    const blockedEnhanced = after.kind === 'san' ? after.san.blockedSides.filter((side) => sanMdsZoningModeValue(next, side) === 'enhanced') : [];
    if (!Object.keys(changes).length && !blockedEnhanced.length) return project;
    const checked = updateSanPlatform(previous, changes);
    const platform = { ...project.platform };
    for (const key of sanReviewFields) if (previous?.[key] && !checked[key]) delete platform[key];
    for (const side of blockedEnhanced) {
      delete checked[`sanIsolated${side}`];
      delete checked[`sanActive${side}`];
      delete platform[`sanIsolated${side}`];
      delete platform[`sanActive${side}`];
    }
    return { ...project, platform, sanZoningObservations: sanZoningObservationsForDesign(project.sanZoningObservations, previous, checked) };
  }
  if (before.kind !== 'switch' && after.kind !== 'switch') return project;
  const topology = project.deployment;
  if (topology?.kind === 'fortilink-managed') {
    const previous = before.project.deployment;
    const next = after.project.deployment;
    if (previous?.kind === topology.kind && next?.kind === topology.kind &&
      (previous.ports !== next.ports || previous.vlans !== next.vlans)) {
      return { ...project, deployment: { ...topology, switchReviewed: undefined } };
    }
    return project;
  }
  if (topology?.kind === 'fortilink-split' || topology?.kind === 'fortilink-mclag' || isFgcpFortiLink(topology)) {
    const previous = before.project.deployment;
    const next = after.project.deployment;
    if (previous?.kind === topology.kind && next?.kind === topology.kind &&
      (previous.vlans !== next.vlans || previous.a.ports !== next.a.ports || previous.b.ports !== next.b.ports)) {
      return { ...project, deployment: { ...topology, reviewed: undefined } };
    }
    return project;
  }
  const values = (input: ProjectInput) => (input.deployment ?? input.platform) as Record<string, unknown> | undefined;
  const previous = values(before.project);
  const next = values(after.project);
  const changed = switchKeys.filter((key) => previous?.[key] !== next?.[key]);
  if (!changed.length) return project;
  if (topology?.kind === 'cisco-stackwise-virtual') return { ...project, deployment: { ...topology, networkReviewed: undefined } };
  if (topology?.kind === 'c1300-stack') return { ...project, deployment: { ...topology, reviewed: undefined,
    ...(changed.includes('vlans') ? { routingIntent: undefined } : {}) } };
  if (topology && 'reviewed' in topology) return { ...project, deployment: { ...topology, reviewed: undefined } };
  const adapter = device && findAdapter(device);
  const fields = adapter && (adapter.fieldsForDevice?.(device) ?? adapter.fields);
  const platform = { ...project.platform };
  if (fields?.some(({ key, section }) => key === 'factoryReviewed' && section === 'interfaces')) delete platform.factoryReviewed;
  if (project.device.vendor === 'cisco' && changed.includes('vlans')) delete platform.routingIntent;
  return { ...project, platform };
}
