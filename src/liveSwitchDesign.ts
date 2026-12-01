import { aossStackNetworkDevice } from './aossStack.ts';
import { aossVsfNetworkDevice } from './aossVsf.ts';
import { catalyst1000SimDevice } from './catalyst1000Catalog.ts';
import { catalyst1300PortsResolver, catalyst1300StackDevice } from './catalyst1300Catalog.ts';
import { withCatalystUplinks } from './catalystUplinks.ts';
import { comwareIrfNetworkDevice } from './comwareIrf.ts';
import { generate, type Generation } from './generate.ts';
import { huaweiStackNetworkDevice } from './huaweiStack.ts';
import type { BatchIssue } from './fortiNetworkImport.ts';
import type { DeviceCatalogEntry, Issue, ProjectInput } from './model.ts';
import { pairedSwitchBatchHeader, parsePairedSwitchBatch, preparePairedSwitchRows } from './pairedSwitchBatch.ts';
import { panosHaNetworkDevice } from './panosHa.ts';
import type { SwitchChoices, SwitchVlan } from './platform.ts';
import { resolveAossMemberPorts } from './platforms/aosswitch.ts';
import { findAdapter } from './platforms/index.ts';
import { portNameMap } from './portRange.ts';
import { stackPortsResolver, stackwiseDevice } from './stackwiseCatalog.ts';
import { stackwiseVirtualDevice, stackwiseVirtualPortsResolver } from './stackwiseVirtualCatalog.ts';
import { parseEthernetBatch, prepareEthernetRows, switchBatchHeader, type SwitchBatchRow, type SwitchBatchSourceRows, type SwitchPortResolver } from './switchBatch.ts';
import type { MembershipDraft } from './SwitchMembershipFields.tsx';
import { newSwitchError, switchInputFormat } from './switchInput.ts';
import { virtualChassisDevice, virtualChassisPortsResolver } from './virtualChassisCatalog.ts';
import { vsfDevice, vsfPortsResolver } from './vsfCatalog.ts';
import { integerInRange } from './validator.ts';

export interface SwitchDesignRow {
  key: number;
  type: 'vlan' | 'port' | 'lacp';
  id: string;
  name: string;
  portsA: string;
  portsB: string;
  membership: MembershipDraft | null;
  lacp: string;
  lagScope?: 'a' | 'b' | 'mclag';
}

export interface LiveSwitchFeedback {
  message?: string;
  sourceRow?: number;
  tableIssue?: BatchIssue;
  tableVlans?: SwitchVlan[];
}

type LogicalDeploymentKind = 'cisco-stackwise' | 'cisco-stackwise-virtual' | 'c1000-single-ip' | 'c1300-stack' |
  'juniper-virtual-chassis' | 'aruba-vsf' | 'aoss-vsf' | 'aoss-stack' | 'huawei-stack' | 'comware-irf';
type LogicalSwitchDeployment = Extract<NonNullable<ProjectInput['deployment']>, { kind: LogicalDeploymentKind }>;

function isLogicalSwitch(deployment: ProjectInput['deployment']): deployment is LogicalSwitchDeployment {
  switch (deployment?.kind) {
    case 'cisco-stackwise':
    case 'cisco-stackwise-virtual':
    case 'c1000-single-ip':
    case 'c1300-stack':
    case 'juniper-virtual-chassis':
    case 'aruba-vsf':
    case 'aoss-vsf':
    case 'aoss-stack':
    case 'huawei-stack':
    case 'comware-irf': return true;
    default: return false;
  }
}

export function switchEditorInput(project: ProjectInput, target: DeviceCatalogEntry | undefined,
  section: 'baseline' | 'interfaces') {
  const { deployment } = project;
  const logical = isLogicalSwitch(deployment) ? deployment : undefined;
  let device = target;
  let resolver: ((device: DeviceCatalogEntry) => SwitchPortResolver) | undefined;
  if (target) switch (deployment?.kind) {
    case 'cisco-stackwise':
      device = stackwiseDevice(target);
      resolver = stackPortsResolver;
      break;
    case 'cisco-stackwise-virtual':
      device = stackwiseVirtualDevice(target, deployment);
      resolver = stackwiseVirtualPortsResolver;
      break;
    case 'c1000-single-ip':
      device = catalyst1000SimDevice(target);
      resolver = stackPortsResolver;
      break;
    case 'c1300-stack':
      device = catalyst1300StackDevice(target);
      resolver = catalyst1300PortsResolver;
      break;
    case 'juniper-virtual-chassis':
      device = virtualChassisDevice(target, deployment);
      resolver = virtualChassisPortsResolver;
      break;
    case 'aruba-vsf':
      device = vsfDevice(target, deployment);
      resolver = vsfPortsResolver;
      break;
    case 'aoss-vsf':
    case 'aoss-stack':
      device = deployment.kind === 'aoss-stack' ? aossStackNetworkDevice(target) : aossVsfNetworkDevice(target, deployment);
      resolver = (inventory) => {
        const names = portNameMap(inventory.ports);
        return (value) => resolveAossMemberPorts(value, names);
      };
      break;
    case 'comware-irf':
      device = comwareIrfNetworkDevice(target);
      break;
    case 'huawei-stack':
      device = huaweiStackNetworkDevice(target, deployment.dad);
      break;
    case 'panos-ha':
      if (section === 'interfaces') device = panosHaNetworkDevice(target, deployment);
      break;
  }
  if (device && section === 'interfaces' && (!deployment || deployment.kind === 'cisco-stackwise')) {
    device = withCatalystUplinks(device, project.platform, deployment?.kind === 'cisco-stackwise');
  }
  let values = project.platform ?? {};
  if (section === 'interfaces' && logical) {
    values = { vlans: logical.vlans, ports: logical.ports,
      ...('lags' in logical ? { lags: logical.lags } : { lacp: logical.lacp }) };
    if (logical.kind === 'c1300-stack') values.routingIntent = logical.routingIntent ?? '';
    if (logical.kind === 'aruba-vsf') values.svis = logical.svis;
  }
  const format = section === 'interfaces' ? switchInputFormat(device?.os) : undefined;
  const adapter = format && target ? findAdapter(target) : undefined;
  const fields = target && adapter ? adapter.fieldsForDevice?.(target) ?? adapter.fields : [];
  const editableFields = fields.filter((field) => field.section === 'interfaces' &&
    (!field.visibleWhen || values[field.visibleWhen.key] === field.visibleWhen.value));
  const editable = editableFields.some(({ key }) => key === 'vlans') && editableFields.some(({ key }) => key === 'ports');
  const lagField = editableFields.some(({ key }) => key === 'lags') ? 'lags' as const : 'lacp' as const;
  return { device, values, format, resolveSelection: device && resolver?.(device), logical, lagField, editable };
}

type AppendResult = { project: ProjectInput; patch: Record<string, string> } |
  (LiveSwitchFeedback & { message: string });

export function checkSwitchAppend(project: ProjectInput, base: Generation, lines: Record<string, string>,
  matches: (next: SwitchChoices) => boolean, sourceRows?: SwitchBatchSourceRows): AppendResult {
  const { values, logical } = switchEditorInput(project, base.device, 'interfaces');
  const prefixes = Object.fromEntries(Object.keys(lines).map((key) => {
    const previous = values[key] ?? '';
    return [key, previous && !previous.endsWith('\n') ? previous + '\n' : previous];
  }));
  const patch = Object.fromEntries(Object.entries(lines).map(([key, line]) => [key, prefixes[key] + line]));
  const candidate = logical ? { ...project, deployment: { ...logical, ...patch } }
    : { ...project, platform: { ...values, ...patch } };
  const result = generate(candidate);
  function describe(issue: Issue) {
    const key = issue.path.split('.').at(-1) as keyof SwitchBatchSourceRows;
    const offset = (prefixes[key] ?? '').split(/\r?\n/).length - 1;
    const sourceRow = issue.line === undefined ? undefined : sourceRows?.[key]?.[issue.line - 1 - offset];
    return { message: sourceRow === undefined ? issue.message : issue.message.replace(/^Dòng \d+\s*[:·]\s*/u, ''), sourceRow };
  }
  const error = newSwitchError(base.issues, result.issues.filter(({ path, pending }) => !pending &&
    !['platform.factoryReviewed', 'platform.routingIntent', 'deployment.reviewed', 'deployment.networkReviewed'].includes(path)));
  if (error) return describe(error);
  if (!result.switching || !matches(result.switching)) {
    const prefix = logical?.kind === 'comware-irf' ? 'deployment.' : 'platform.';
    const issue = result.issues.find(({ path, severity }) => path.startsWith(prefix) &&
      Object.hasOwn(patch, path.slice(prefix.length)) && severity === 'error');
    return issue ? describe(issue) : { message: 'Kiểm tra các mục đã nhập trong Interfaces.' };
  }
  return { project: candidate, patch };
}

function hasSwitchDesignRowInput(row: SwitchDesignRow) {
  if (row.type === 'vlan') return Boolean(row.id.trim() || row.name.trim());
  return Boolean(row.id.trim() || row.portsA.trim() || row.portsB.trim() || row.lacp === 'passive' || row.lacp.endsWith('/non-nexus') ||
    !row.membership || row.membership.mode !== 'access' || row.membership.vlanId || row.membership.taggedIds.length || row.membership.tagNative);
}

function encodeRow(row: SwitchDesignRow, paired: boolean) {
  if (row.type === 'vlan') return [row.type, row.id, row.name];
  const trunk = row.membership?.mode === 'trunk' ? row.membership : undefined;
  return [row.type, row.type === 'lacp' ? row.id : '', '', row.portsA, ...(paired ? [row.portsB] : []),
    row.membership?.mode ?? 'shutdown', row.membership?.vlanId ?? '', trunk?.taggedIds.join('+') ?? '',
    row.type === 'lacp' ? row.lacp : '', trunk?.tagNative ? 'tagged' : ''];
}

function batchError(error: string): BatchIssue {
  const match = /^Dòng (\d+)(?: trong bảng)?\s*[:·]\s*/u.exec(error);
  return match ? { message: error.slice(match[0].length), line: Number(match[1]) } : { message: error };
}

function combineSwitchRows<Column extends string>(parse: (text: string) => { rows: SwitchBatchRow<Column>[] } | { error: string },
  form: string, table: string, formLines: number) {
  const manual = form ? parse(form) : { rows: [] };
  if ('error' in manual) {
    const { line, message } = batchError(manual.error);
    return { feedback: { message, sourceRow: line === undefined ? undefined : line - 1 } };
  }
  const pasted = table.trim() ? parse(table) : { rows: [] };
  if ('error' in pasted) return { feedback: { tableIssue: batchError(pasted.error) } };
  const tableVlans = pasted.rows.flatMap(({ type, values }) => {
    const { ID, Name } = values as Record<Column | 'ID' | 'Name', string>;
    return type === 'vlan' && integerInRange(ID, 1, 4094) && /^[A-Za-z0-9_. -]{1,32}$/.test(Name)
      ? [{ id: ID, name: Name }] : [];
  });
  const pastedCounts = new Map<string, number>();
  for (const { id } of tableVlans) pastedCounts.set(id, (pastedCounts.get(id) ?? 0) + 1);
  const manualVlans = new Map(manual.rows.filter(({ type }) => type === 'vlan').map(({ values }) => {
    const { ID, Name } = values as Record<Column | 'ID' | 'Name', string>;
    return [ID, Name] as const;
  }));
  const additions = pasted.rows.filter(({ type, values }) => {
    const { ID, Name } = values as Record<Column | 'ID' | 'Name', string>;
    // A pasted assignment often includes the same VLAN declaration as the form.
    return type !== 'vlan' || pastedCounts.get(ID) !== 1 || manualVlans.get(ID) !== Name;
  });
  return { rows: [...manual.rows, ...additions.map((row) => ({ ...row, line: formLines + row.line }))], tableVlans };
}

export function planLiveSwitch(project: ProjectInput, base: Generation, rows: readonly SwitchDesignRow[], table = ''): LiveSwitchFeedback & {
  project: ProjectInput;
} {
  const activeRows = rows.map(hasSwitchDesignRowInput);
  const hasForm = activeRows.some(Boolean);
  if (!hasForm && !table.trim()) return { project };
  const fail = (feedback: LiveSwitchFeedback) => ({ project, ...feedback });
  const target = base.device;
  if (!target) return fail({ message: 'Chọn model và firmware cho thiết kế switch.' });
  const { deployment } = project;
  const paired = deployment?.kind === 'nexus-vpc' || deployment?.kind === 'aruba-vsx' || deployment?.kind === 'arista-mlag';
  const encoded = rows.map((row, index) => activeRows[index] ? encodeRow(row, paired) : []);
  const badCell = encoded.findIndex((row) => row.some((cell) => /[\u0000-\u001f\u007f\u0085\u2028\u2029]/u.test(cell)));
  if (badCell >= 0) return fail({ sourceRow: badCell + 1, message: 'Mỗi ô nhập trên một dòng và không chứa ký tự điều khiển.' });
  const header = paired ? pairedSwitchBatchHeader : switchBatchHeader;
  const text = hasForm ? [header, ...encoded].map((row) => row.join('\t')).join('\n') : '';
  const formLines = rows.length + 1;
  function location({ message, line }: BatchIssue): LiveSwitchFeedback {
    if (line !== undefined && line > formLines) return { tableIssue: { message, line: line - formLines } };
    if (line === undefined && !hasForm) return { tableIssue: { message } };
    return { message, sourceRow: line === undefined ? undefined : line - 1 };
  }
  if (paired) {
    const combined = combineSwitchRows(parsePairedSwitchBatch, text, table, formLines);
    if (combined.feedback) return fail(combined.feedback);
    const { tableVlans } = combined;
    const planned = preparePairedSwitchRows(combined.rows, target, deployment);
    if ('error' in planned) return fail({ ...location(batchError(planned.error)), tableVlans });
    return { project: Object.keys(planned.patch).length ? { ...project, deployment: { ...deployment, ...planned.patch } } : project, tableVlans };
  }
  const { device, format, resolveSelection, lagField, editable } = switchEditorInput(project, target, 'interfaces');
  const choices = base.switching;
  if (!device || !format || !editable || !choices) return fail({ message: 'Kiểm tra hostname, model và firmware để tạo cấu hình switch.' });
  const combined = combineSwitchRows(parseEthernetBatch, text, table, formLines);
  if (combined.feedback) return fail(combined.feedback);
  const { tableVlans } = combined;
  const planned = prepareEthernetRows(combined.rows, { format, choices, ports: device.ports, os: device.os, resolveSelection, lagField });
  if ('error' in planned) return fail({ ...location(batchError(planned.error)), tableVlans });
  if (!Object.keys(planned.lines).length) return { project, tableVlans };
  const checked = checkSwitchAppend(project, base, planned.lines, planned.matches, planned.sourceRows);
  if ('message' in checked) return fail({ ...location({ message: checked.message, line: checked.sourceRow }), tableVlans });
  return { project: checked.project, tableVlans };
}
