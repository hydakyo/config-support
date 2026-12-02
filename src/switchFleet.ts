import { devices, findDevice } from './catalog.ts';
import { readWorkspaceDraft, serializeWorkspaceDraft, type WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import type { Generation } from './generate.ts';
import type { Issue, ProjectInput } from './model.ts';
import { findAdapter } from './platforms/index.ts';
import { readPastedTable } from './pasteTable.ts';
import { applyManagementCidr, managementVlans, switchAddresses } from './switchManagement.ts';
import { switchInputFormat } from './switchInput.ts';
import { parseCidr, validHostname } from './validator.ts';

export const batchDeviceLimit = 100;
export const batchDraftMaxBytes = 10 * 1024 * 1024;
export const batchReviewFields = new Set(['factoryReviewed', 'ssh', 'defaults', 'ztp', 'routingIntent', 'auditSyslog', 'dhcpDownloads']);

export interface SwitchBatchTemplate {
  id: string;
  name: string;
  workspace: WorkspaceDraft;
  managementVlanId: string;
}

export interface SwitchInterfacesOverride {
  platform: Record<string, string>;
  values: WorkspaceDraft['values'];
}

export interface SwitchBatchDevice {
  id: string;
  templateId: string;
  hostname: string;
  managementCidr: string;
  selected: boolean;
  baselineOverrides: Record<string, string>;
  interfacesOverride?: SwitchInterfacesOverride;
  reviews?: { key: string; platform: Record<string, string>; catalystUplinkObservation?: ProjectInput['catalystUplinkObservation'] };
}

export interface SwitchBatchWorkspace {
  name: string;
  templates: SwitchBatchTemplate[];
  devices: SwitchBatchDevice[];
}

export interface BatchDeviceResult {
  deviceId: string;
  workspace: WorkspaceDraft;
  resolved: ProjectInput;
  result: Generation;
  ready: boolean;
  status: 'ready' | 'error' | 'pending' | 'missing';
}

export function batchId() { return crypto.randomUUID(); }
export function emptySwitchBatch(): SwitchBatchWorkspace { return { name: '', templates: [], devices: [] }; }
export const batchSwitchCatalog = devices.filter((device) => Boolean(switchInputFormat(device.os)));

export function batchFields(workspace: WorkspaceDraft) {
  const device = findDevice(workspace.project.device);
  const adapter = device && findAdapter(device);
  return device && adapter ? adapter.fieldsForDevice?.(device) ?? adapter.fields : [];
}

export function cleanSwitchWorkspace(workspace: WorkspaceDraft): WorkspaceDraft {
  const clean = readWorkspaceDraft(serializeWorkspaceDraft(workspace));
  const device = findDevice(clean.project.device);
  if (!device || !switchInputFormat(device.os) || clean.project.deployment) {
    throw new Error('Chọn switch Ethernet standalone đúng model, firmware và build trong catalog.');
  }
  return clean;
}

export function newSwitchTemplate(name: string, workspace: WorkspaceDraft): SwitchBatchTemplate {
  const clean = cleanSwitchWorkspace(workspace);
  clean.project.device.hostname = '';
  return { id: batchId(), name, workspace: clean, managementVlanId: '' };
}

export function newBatchDevice(templateId: string, hostname = '', managementCidr = ''): SwitchBatchDevice {
  return { id: batchId(), templateId, hostname, managementCidr, selected: true, baselineOverrides: {} };
}

function ownNetwork(workspace: WorkspaceDraft): SwitchInterfacesOverride {
  const keys = new Set(batchFields(workspace).filter(({ section, key }) => section === 'interfaces' && !batchReviewFields.has(key)).map(({ key }) => key));
  return { platform: Object.fromEntries(Object.entries(workspace.project.platform ?? {}).filter(([key]) => keys.has(key))),
    values: structuredClone(workspace.values) };
}

export function deviceReviewKey(workspace: WorkspaceDraft, managementCidr: string, managementVlanId = '') {
  return JSON.stringify([workspace.project.device, ownNetwork(workspace), managementCidr, managementVlanId]);
}

export function batchDeviceWorkspace(template: SwitchBatchTemplate, row: SwitchBatchDevice): WorkspaceDraft {
  const workspace = structuredClone(template.workspace);
  const platform = { ...workspace.project.platform, ...row.baselineOverrides };
  for (const key of batchReviewFields) delete platform[key];
  if (row.interfacesOverride) {
    for (const field of batchFields(workspace)) if (field.section === 'interfaces') delete platform[field.key];
    Object.assign(platform, row.interfacesOverride.platform);
    workspace.values = structuredClone(row.interfacesOverride.values);
  }
  workspace.project = { ...workspace.project, platform,
    device: { ...workspace.project.device, hostname: row.hostname } };
  const key = deviceReviewKey(workspace, row.managementCidr, template.managementVlanId);
  if (row.reviews?.key === key) {
    workspace.project.platform = { ...platform, ...row.reviews.platform };
    workspace.project.catalystUplinkObservation = row.reviews.catalystUplinkObservation;
  }
  return workspace;
}

export function effectiveBatchWorkspace(template: SwitchBatchTemplate, row: SwitchBatchDevice) {
  const raw = batchDeviceWorkspace(template, row);
  if (!template.managementVlanId || !parseCidr(row.managementCidr)) return raw;
  const bound = applyManagementCidr(raw, template.managementVlanId, row.managementCidr);
  return typeof bound === 'string' ? raw : bound;
}

function batchIssue(path: string, message: string, section: Issue['section'] = 'device'): Issue {
  return { path, message, section, severity: 'error' };
}

export function evaluateBatchDevice(template: SwitchBatchTemplate, row: SwitchBatchDevice): BatchDeviceResult {
  let workspace = batchDeviceWorkspace(template, row);
  const extra: Issue[] = [];
  if (template.managementVlanId) {
    if (!parseCidr(row.managementCidr)) extra.push(batchIssue('batch.managementCidr',
      row.managementCidr ? 'Nhập IPv4/CIDR quản trị hợp lệ.' : `Nhập IP/CIDR riêng cho VLAN quản trị ${template.managementVlanId}.`, 'interfaces'));
    else {
      const bound = applyManagementCidr(workspace, template.managementVlanId, row.managementCidr);
      if (typeof bound === 'string') extra.push(batchIssue('batch.managementCidr', bound, 'interfaces'));
      else workspace = bound;
    }
  } else if (row.managementCidr) extra.push(batchIssue('batch.managementCidr', 'Chọn VLAN quản trị trong mẫu trước khi gán IP.', 'interfaces'));
  const evaluated = evaluateWorkspace(workspace);
  let result = evaluated.result;
  if (extra.length) {
    const keep = (name: string) => !name.endsWith('.cli') || name === '01-baseline.cli';
    result = { ...result, issues: [...extra, ...result.issues],
      files: result.files.filter(({ name }) => keep(name)), previewBlocks: result.previewBlocks.filter(({ file }) => keep(file)),
      blocks: result.blocks.filter(({ file }) => !file || keep(file)) };
  }
  return classified(row.id, workspace, evaluated.resolved, result);
}

function classified(deviceId: string, workspace: WorkspaceDraft, resolved: ProjectInput, result: Generation): BatchDeviceResult {
  const requiresReview = (issue: Issue) => issue.pending ||
    (issue.severity === 'error' && issue.path.startsWith('platform.') && batchReviewFields.has(issue.path.slice('platform.'.length)));
  const errors = result.issues.filter((issue) => issue.severity === 'error' && !requiresReview(issue));
  const pending = result.issues.some(requiresReview);
  const ready = !errors.length && !pending && result.files.some(({ name }) => name.endsWith('.cli')) &&
    result.previewBlocks.every(({ file }) => result.files.some(({ name }) => name === file));
  const status = errors.length ? (!workspace.project.device.hostname ? 'missing' : 'error') : pending ? 'pending' : ready ? 'ready' : 'missing';
  return { deviceId, workspace, resolved, result, ready, status };
}

export function batchSelectionResults(batch: SwitchBatchWorkspace, results: ReadonlyMap<string, BatchDeviceResult>) {
  const collisions = new Map<string, string[]>();
  for (const row of batch.devices.filter(({ selected }) => selected)) {
    const result = results.get(row.id);
    const keys: string[] = [];
    if (validHostname(row.hostname)) keys.push(`hostname:${row.hostname.toLowerCase()}`);
    const addresses = new Set(result ? switchAddresses({ project: result.resolved, values: {} }) : []);
    const assigned = parseCidr(row.managementCidr);
    if (assigned) addresses.add(assigned.address);
    for (const address of addresses) keys.push(`ip:${address}`);
    for (const key of keys) collisions.set(key, [...(collisions.get(key) ?? []), row.id]);
  }
  const extra = new Map<string, Issue[]>();
  for (const row of batch.devices.filter(({ selected }) => selected)) {
    const template = batch.templates.find(({ id }) => id === row.templateId);
    const name = template?.name.trim().toLowerCase();
    if (!name || batch.templates.filter((item) => item.name.trim().toLowerCase() === name).length > 1) {
      extra.set(row.id, [batchIssue('batch.templateName', 'Đặt tên mẫu duy nhất để đối chiếu switch và gói xuất.')]);
    }
  }
  for (const [key, ids] of collisions) if (ids.length > 1) for (const id of ids) {
    const hostname = key.startsWith('hostname:');
    const issue = batchIssue(hostname ? 'batch.hostname' : 'batch.managementCidr',
      `${hostname ? 'Hostname' : 'IP'} ${key.slice(key.indexOf(':') + 1)} trùng trong các switch đã chọn.`);
    extra.set(id, [...(extra.get(id) ?? []), issue]);
  }
  return new Map([...results].map(([id, value]) => {
    const issues = extra.get(id);
    if (!issues) return [id, value];
    const hostConflict = issues.some(({ path }) => path === 'batch.hostname');
    const ipConflict = issues.some(({ path }) => path === 'batch.managementCidr');
    const keep = (name: string) => !name.endsWith('.cli') || (!hostConflict && (!ipConflict || name === '01-baseline.cli'));
    return [id, { ...value, ready: false, status: 'error' as const,
      result: { ...value.result, issues: [...issues, ...value.result.issues],
        files: value.result.files.filter(({ name }) => keep(name)),
        previewBlocks: value.result.previewBlocks.filter(({ file }) => keep(file)),
        blocks: value.result.blocks.filter(({ file }) => file ? keep(file) : !hostConflict && !ipConflict) } }];
  }));
}

export function recordDeviceEdit(template: SwitchBatchTemplate, row: SwitchBatchDevice, edited: WorkspaceDraft): SwitchBatchDevice {
  const before = effectiveBatchWorkspace(template, row);
  const platform = edited.project.platform ?? {};
  const baselineOverrides: Record<string, string> = {};
  for (const field of batchFields(edited)) if (field.section !== 'interfaces' && !batchReviewFields.has(field.key)) {
    const value = platform[field.key] ?? '';
    if (value !== (template.workspace.project.platform?.[field.key] ?? '')) baselineOverrides[field.key] = value;
  }
  const beforeNetwork = ownNetwork(before);
  const afterNetwork = ownNetwork(edited);
  let interfacesOverride = row.interfacesOverride;
  if (JSON.stringify(beforeNetwork) !== JSON.stringify(afterNetwork)) interfacesOverride = afterNetwork;
  let managementCidr = row.managementCidr;
  if (template.managementVlanId && JSON.stringify(before.project.platform) !== JSON.stringify(edited.project.platform)) {
    const oldAddress = managementVlans(before).find(({ id }) => id === template.managementVlanId)?.cidr;
    const address = managementVlans(edited).find(({ id }) => id === template.managementVlanId)?.cidr;
    if (address !== undefined && address !== oldAddress) managementCidr = address;
  }
  const updated = { ...row, hostname: edited.project.device.hostname, managementCidr, baselineOverrides, interfacesOverride };
  const raw = batchDeviceWorkspace(template, { ...updated, reviews: undefined });
  const key = deviceReviewKey(raw, updated.managementCidr, template.managementVlanId);
  const unchanged = row.reviews?.key === key;
  const reviews = { key,
    platform: Object.fromEntries(Object.entries(platform).filter(([field, value]) => batchReviewFields.has(field) &&
      (unchanged || value !== before.project.platform?.[field]))),
    catalystUplinkObservation: unchanged || JSON.stringify(edited.project.catalystUplinkObservation) !== JSON.stringify(before.project.catalystUplinkObservation)
      ? edited.project.catalystUplinkObservation : undefined };
  return { ...updated, reviews };
}

export function batchFactoryGroups(batch: SwitchBatchWorkspace) {
  return batch.templates.flatMap(template => {
    const field = batchFields(template.workspace).find(({ key }) => key === 'factoryReviewed');
    const rows = batch.devices.filter(row => row.selected && row.templateId === template.id);
    return field && rows.length ? [{ template, rows, condition: field.options?.find(({ value }) => value === 'yes')?.label ?? field.label }] : [];
  });
}

export function confirmBatchFactory(template: SwitchBatchTemplate, row: SwitchBatchDevice): SwitchBatchDevice {
  const workspace = batchDeviceWorkspace(template, row);
  if (!batchFields(workspace).some(({ key }) => key === 'factoryReviewed')) return row;
  const key = deviceReviewKey(workspace, row.managementCidr, template.managementVlanId);
  const existing = row.reviews?.key === key ? row.reviews : undefined;
  return { ...row, reviews: { ...existing, key, platform: { ...existing?.platform, factoryReviewed: 'yes' } } };
}

export function allocateBatchAddresses(startCidr: string, count: number, excluded: string[]): string[] {
  const parsed = parseCidr(startCidr);
  if (!parsed) throw new Error('Nhập địa chỉ host IPv4/CIDR bắt đầu hợp lệ.');
  if (!Number.isInteger(count) || count < 1 || count > batchDeviceLimit) throw new Error('Chọn từ 1 đến 100 switch.');
  const prefix = startCidr.slice(startCidr.indexOf('/') + 1);
  const excludedSet = new Set(excluded.map((address) => parseCidr(address)?.address ?? address));
  const result: string[] = [];
  let current = parsed.address.split('.').reduce((number, octet) => number * 256 + Number(octet), 0);
  const last = Math.min(parsed.last, 224 * 2 ** 24 - 1);
  while (current <= last && result.length < count) {
    // Skip the entire loopback range without scanning millions of invalid hosts.
    if (current >= 127 * 2 ** 24 && current < 128 * 2 ** 24) { current = 128 * 2 ** 24; continue; }
    const address = [24, 16, 8, 0].map((shift) => (current >>> shift) & 255).join('.');
    if (parseCidr(`${address}/${prefix}`) && !excludedSet.has(address)) result.push(`${address}/${prefix}`);
    current += 1;
  }
  if (result.length !== count) throw new Error('Dải IP còn lại không đủ cho số switch đã chọn. Chỉnh dải hoặc danh sách loại trừ.');
  return result;
}

export function parseBatchDeviceTable(text: string, templates: readonly SwitchBatchTemplate[]): { hostname: string; templateId: string; managementCidr: string }[] {
  const parsed = readPastedTable(text);
  if ('error' in parsed) throw new Error(parsed.error);
  const [header, ...rows] = parsed.rows;
  if (!header || !rows.length) throw new Error('Dán tiêu đề Hostname, Mẫu, IP/CIDR và ít nhất một thiết bị.');
  const aliases: Record<string, string> = { hostname: 'hostname', template: 'template', 'mẫu': 'template', 'ip/cidr': 'ip', ip: 'ip' };
  const columns = header.cells.map((value) => aliases[value.trim().toLowerCase()]);
  if (columns.some((value) => !value) || new Set(columns).size !== columns.length || !columns.includes('hostname') || !columns.includes('template')) {
    throw new Error('Dùng các cột duy nhất Hostname, Mẫu, IP/CIDR. Hostname và Mẫu là bắt buộc.');
  }
  return rows.map(({ cells, line }) => {
    if (cells.length > columns.length) throw new Error(`Dòng ${line}: có ô ngoài các cột đã khai báo.`);
    const value = (key: string) => cells[columns.indexOf(key)]?.trim() ?? '';
    const matches = templates.filter(({ id, name }) => id === value('template') || name.trim().toLowerCase() === value('template').toLowerCase());
    if (matches.length !== 1) throw new Error(`Dòng ${line}: chọn đúng một mẫu duy nhất cho ${value('template')}.`);
    const template = matches[0];
    return { hostname: value('hostname'), templateId: template.id, managementCidr: value('ip') };
  });
}
