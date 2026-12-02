import { devices, findDevice } from './catalog.ts';
import { catalogTopologyLabels, supportsCatalogTopology } from './catalogTopology.ts';
import { newDeployment, type DeploymentInput } from './deployment.ts';
import { readAssistantSwitchRows, readInterfaceEntries } from './interfaceEntryDraft.ts';
import { switchInputFormat } from './switchInput.ts';
import type { SwitchDesignRow } from './liveSwitchDesign.ts';
import type { WorkspaceDraft } from './draft.ts';
import { isDeviceReviewField, readWorkspaceDraft, retargetFirmwareDesign, serializeWorkspaceDraft } from './draft.ts';
import { canRetainDeviceDesign, sameDeviceTarget } from './deviceIdentity.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { findAdapter } from './platforms/index.ts';
import { internalStandard, profiles, timezoneOptions } from './profiles.ts';
import { fortiDnsTransports, fortiSyslogFormats } from './baseline.ts';
import { assistantCatalogGroups, findAssistantModelHints } from './assistantCatalog.ts';
import { assistantDeploymentContext, assistantDeploymentFieldPaths, assistantDeploymentShape, blockedAssistantField } from './assistantDeploymentFields.ts';
export { findAssistantModelHints } from './assistantCatalog.ts';
import { batchDeviceLimit, batchSelectionResults, batchSwitchCatalog, evaluateBatchDevice, newBatchDevice, newSwitchTemplate, type SwitchBatchWorkspace } from './switchFleet.ts';
import { fortiBaselineOverrideSchema, type AssistantPlan, type AssistantSwitchBatchPatch, type AssistantWorkspacePatch } from './assistantContract.ts';
import type { DeviceCatalogEntry, Issue, ProjectInput } from './model.ts';

const baselineKeys = new Set(Object.keys(fortiBaselineOverrideSchema.properties));
const structuredEditors = new Set(['fortigate-rows', 'switch-rows', 'panos-rows', 'routed-rows', 'gaia-cluster-rows',
  'srx-cluster-rows', 'san-aliases', 'san-zone']);
export function isAssistantPlatformField(key: string) { return !blockedAssistantField.test(key) && !isDeviceReviewField(key); }

const safeValue = (value: unknown, label: string, max = 4096, allowNewlines = false): string | undefined =>
  typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) &&
    (allowNewlines || !/[\r\n]/u.test(value))
    ? value : undefined;

function normalized(value: string) { return value.toLowerCase().replace(/[^a-z0-9]/g, ''); }

function issue(path: string, message: string): Issue {
  return { path, message, severity: 'error', section: path.startsWith('deployment') || path.startsWith('interfaces') ? 'interfaces' : 'device' };
}

export function assistantHasBlockingErrors(issues: readonly Issue[]) {
  return issues.some(({ severity, pending, path }) => severity === 'error' && !pending &&
    path !== 'factory.dhcpClientPorts' && path !== 'platform.factoryReviewed');
}

export function assistantHasReviewGates(issues: readonly Issue[]) {
  return issues.some(({ pending, path }) => pending || path === 'factory.dhcpClientPorts' || path === 'platform.factoryReviewed');
}

function deviceMatches(patch: NonNullable<AssistantWorkspacePatch['device']>, current: ProjectInput['device']) {
  const model = safeValue(patch.model, 'model');
  const vendor = safeValue(patch.vendor, 'vendor');
  const version = safeValue(patch.version, 'version');
  const build = safeValue(patch.build, 'build');
  const revision = safeValue(patch.hardwareRevision, 'hardwareRevision');
  const requestedModel = normalized(model ?? current.model);
  const sameModel = requestedModel === normalized(current.model) && (!vendor || normalized(vendor) === normalized(current.vendor));
  const targetRevision = revision ?? (sameModel ? current.hardwareRevision : undefined);
  let matches = devices.filter((entry) => normalized(entry.model) === requestedModel &&
    (!vendor || normalized(entry.vendor) === normalized(vendor)) &&
    (!version || entry.version === version) && (!build || entry.build === build) &&
    (targetRevision === undefined || (entry.hardwareRevision ?? '') === targetRevision));
  if (sameModel && !version && !build) {
    matches = matches.filter((entry) => entry.version === current.version && entry.build === current.build);
  }
  return { matches, model, vendor, version, build, revision };
}

function safeDeviceContext(entry: DeviceCatalogEntry, variants: DeviceCatalogEntry[], detailed: boolean) {
  const adapter = detailed ? findAdapter(entry) : undefined;
  const fields = (adapter?.fieldsForDevice?.(entry) ?? adapter?.fields)?.filter(({ key }) => isAssistantPlatformField(key))
    .map(({ key, label, hint, options, multiline, section }) => ({
      key, label, hint, options: options?.map(({ value, label }) => ({ value, label })), multiline, section: section ?? 'baseline',
    }));
  return {
    vendor: entry.vendor, model: entry.model, product: entry.product, os: entry.os, hardwareRevision: entry.hardwareRevision,
    releases: variants.map((variant) => ({ version: variant.version, build: variant.build,
      hardwareRevision: variant.hardwareRevision,
      topologies: detailed ? Object.keys(catalogTopologyLabels).filter((kind) => supportsCatalogTopology(variant, kind as keyof typeof catalogTopologyLabels))
        .map((kind) => {
          const topology = kind as DeploymentInput['kind'];
          if (kind === 'san-dual') return { kind, label: catalogTopologyLabels['san-dual'], fields: ['platform.sanMode'] };
          return { kind, label: catalogTopologyLabels[topology], fields: assistantDeploymentFieldPaths(assistantDeploymentShape(topology)) };
        }) : [] })),
    ports: detailed ? entry.ports.filter(({ physical, cliNameVerified }) => physical && cliNameVerified !== false).map(({ name }) => name) : [],
    fieldDefinitions: fields,
    fieldDefinitionsVersion: fields && entry.version,
  };
}

type ContextOptions = { priorUserMessages?: readonly string[]; hasDeviceTarget?: boolean;
  batchAllocation?: { count: number; templateName?: string; managementVlanId?: string } };

function candidateEntries(query: string, current: DeviceCatalogEntry | undefined, history: readonly string[]) {
  let hints = findAssistantModelHints(query);
  let source: 'turn' | 'history' | 'workspace' | 'unspecified' = 'turn';
  if (!hints.unknownModels.length && !hints.exactModels.length && !hints.familyModels.length) {
    source = 'unspecified';
    for (const previous of [...history].reverse()) {
      hints = findAssistantModelHints(previous);
      if (hints.exactModels.length || hints.familyModels.length || hints.unknownModels.length) { source = 'history'; break; }
    }
    if (source === 'unspecified' && current) {
      hints = { exactModels: [current.model], familyModels: [], unknownModels: [] };
      source = 'workspace';
    }
  }
  const exact = hints.exactModels.length > 0;
  const models = exact ? hints.exactModels : hints.familyModels;
  const groups = models.flatMap((model) => assistantCatalogGroups.get(model) ?? []);
  const recent = [query, ...[...history].reverse()];
  const candidates = groups.slice(0, 12).map((variants) => {
    const mentioned = recent.map((message) => variants.find(({ version }) => message.toLowerCase().includes(version.toLowerCase()))).find(Boolean);
    const selected = mentioned ?? variants.find((entry) => entry === current) ?? variants[0];
    return safeDeviceContext(selected, variants, exact && models.length === 1);
  });
  return { candidates, candidateListTruncated: groups.length > candidates.length, models, source, unknownModels: hints.unknownModels };
}

function safeDesign(project: ProjectInput, values: WorkspaceDraft['values']) {
  const selected = findDevice(project.device);
  const adapter = selected && findAdapter(selected);
  const deviceFields = selected ? adapter?.fieldsForDevice?.(selected) ?? adapter?.fields ?? [] : [];
  const allowedPlatform = new Set(deviceFields
    .filter(({ key }) => isAssistantPlatformField(key)).map(({ key }) => key));
  const platform = Object.fromEntries(Object.entries(project.platform ?? {}).filter(([key, value]) =>
    allowedPlatform.has(key) && typeof value === 'string').slice(0, 100));
  const safeDeployment = project.deployment && assistantDeploymentContext(project.deployment);
  const safeValues = Object.fromEntries(Object.entries(values).filter(([key, value]) => structuredEditors.has(key) && Array.isArray(value)));
  return {
    device: { ...project.device }, profile: project.profile,
    baseline: Object.fromEntries(Object.entries(project.baseline).filter(([key, value]) => baselineKeys.has(key) && typeof value === 'string')),
    deployment: safeDeployment,
    physical: project.physical.map(({ port, alias, cidr }) => ({ port, alias, cidr })),
    aggregates: project.aggregates.map(({ name, members, mode, alias, cidr }) => ({ name, members, mode, alias, cidr })),
    vlans: project.vlans.map(({ name, parent, vlanId, alias, cidr }) => ({ name, parent, vlanId, alias, cidr })),
    platform, values: safeValues,
  };
}

function safeBatchContext(batch: SwitchBatchWorkspace) {
  return {
    name: batch.name,
    templates: batch.templates.map(({ id, name, managementVlanId, workspace }) => ({ id, name, managementVlanId,
      device: { ...workspace.project.device }, profile: workspace.project.profile,
      platform: Object.fromEntries(Object.entries(workspace.project.platform ?? {}).filter(([key]) => isAssistantPlatformField(key))),
      switchRows: workspace.values['switch-rows'] ?? [],
    })),
    devices: batch.devices.map(({ hostname, managementCidr, templateId, selected }) => ({ hostname, managementCidr,
      template: batch.templates.find(({ id }) => id === templateId)?.name ?? '', selected })).slice(0, 100),
  };
}

const fortiBaselineFields = [
  { key: 'timezone', label: 'Múi giờ', options: timezoneOptions.map(({ value, label }) => ({ value, label })) },
  { key: 'idleMinutes', label: 'Thời gian chờ đăng nhập (phút)' },
  { key: 'tls', label: 'TLS quản trị', options: ['modern', 'default'] },
  { key: 'ntpPrimary', label: 'NTP chính' }, { key: 'ntpSecondary', label: 'NTP dự phòng' },
  { key: 'dnsPrimary', label: 'DNS chính' }, { key: 'dnsSecondary', label: 'DNS phụ' },
  { key: 'dnsTransport', label: 'Giao thức DNS', options: fortiDnsTransports.map(({ value }) => value) },
  { key: 'dnsServerHostnames', label: 'Tên trong chứng thư resolver' },
  { key: 'fortianalyzerServer', label: 'FortiAnalyzer' }, { key: 'fortianalyzerSerial', label: 'Serial FortiAnalyzer' },
  { key: 'syslogServer', label: 'Máy chủ Syslog' }, { key: 'syslogPort', label: 'Cổng TCP Syslog' },
  { key: 'syslogFormat', label: 'Định dạng Syslog', options: fortiSyslogFormats.map(({ value }) => value) },
  { key: 'adminCertName', label: 'Tên chứng thư HTTPS quản trị' }, { key: 'adminCertHosts', label: 'Tên DNS hoặc IPv4 quản trị' },
];

// Keep room for conversation history and JSON overhead under the turn endpoint's limits.
const maxContextBytes = 30 * 1024;
function encodedBytes(value: unknown) { return new TextEncoder().encode(JSON.stringify(value)).length; }

export function buildAssistantContext(workspace: WorkspaceDraft, batch: SwitchBatchWorkspace, target: 'device' | 'switch-batch', query: string,
  options: ContextOptions = {}) {
  const current = options.hasDeviceTarget === false ? undefined : findDevice(workspace.project.device);
  const candidates = candidateEntries(query, current, options.priorUserMessages ?? []);
  const isFortiGate = candidates.candidates.length > 0 && candidates.candidates.every(({ os }) => os === 'FortiOS');
  const context = {
    target,
    catalogCandidates: candidates.candidates,
    catalogSource: candidates.source,
    unrecognizedModelHints: candidates.unknownModels,
    candidateListTruncated: candidates.candidateListTruncated,
    modelHintsMatchedInCatalog: candidates.models.slice(0, 40),
    modelHintsTruncated: candidates.models.length > 40,
    currentCatalogDevice: current && { vendor: current.vendor, model: current.model, version: current.version, build: current.build,
      hardwareRevision: current.hardwareRevision },
    defaultProfile: profiles[0].id,
    profiles: profiles.map(({ id, label }) => ({ id, label })),
    baselineStandard: isFortiGate ? internalStandard : undefined,
    baselineDefaults: isFortiGate ? { timezone: profiles[0].timezone, idleMinutes: profiles[0].idleMinutes, tls: profiles[0].tls } : undefined,
    baselineFields: isFortiGate ? fortiBaselineFields : [],
    currentDesign: current ? safeDesign(workspace.project, workspace.values) : undefined,
    switchBatch: safeBatchContext(batch),
    ...(options.batchAllocation ? { batchAllocation: options.batchAllocation } : {}),
    contextOmissions: [] as string[],
    policy: [
      'catalogCandidates là các kết quả tra từ lời người dùng. Nếu thiếu model, hỏi đúng SKU. Không chọn model khác để thay thế.',
      'Nếu SKU rõ và catalog chỉ có một bản phù hợp với thông tin đã biết, dùng bản đó cho bản thiết kế và nêu giả định khi người dùng chưa cho biết firmware. Khi nhiều bản hoặc revision còn phù hợp thì hỏi.',
      'Dùng baseline mặc định theo model. FortiOS nhận ghi đè ở baseline. Các hệ điều hành khác nhận các trường trong fieldDefinitions ở platform, gồm cả DNS/NTP theo adapter.',
      'Chỉ đặt topology khi được yêu cầu. Hai node HA hoặc stack thuộc một thiết kế thiết bị. Switch Ethernet standalone hàng loạt dùng switchBatchPatch.',
      'Luôn giữ nguyên các phần người dùng chưa yêu cầu đổi. contextOmissions liệt kê dữ liệu đang có nhưng không gửi đủ: không sửa, xóa hay thay thế các phần bị lược bỏ.',
    ],
  };

  // A family only needs its SKU/release list. For an unusually large design, drop
  // large collections as units rather than passing partial rows as if complete.
  while (encodedBytes(context) > maxContextBytes && context.catalogCandidates.length > 1) {
    context.catalogCandidates.pop();
    context.candidateListTruncated = true;
  }
  if (encodedBytes(context) > maxContextBytes) {
    const collections = [
      ...Object.entries(context.currentDesign ?? {}).filter(([key]) => key !== 'device' && key !== 'profile')
        .map(([key, value]) => ({ name: 'currentDesign.' + key, size: encodedBytes(value), omit: () => Reflect.deleteProperty(context.currentDesign!, key) })),
      ...Object.entries(context.switchBatch).map(([key, value]) => ({
        name: 'switchBatch.' + key, size: encodedBytes(value), omit: () => Reflect.deleteProperty(context.switchBatch, key),
      })),
    ].sort((a, b) => b.size - a.size);
    for (const item of collections) {
      item.omit();
      context.contextOmissions.push(item.name);
      if (encodedBytes(context) <= maxContextBytes) break;
    }
  }
  // A single SKU's releases remain available even if its port and field descriptions exceed the budget.
  if (encodedBytes(context) > maxContextBytes && context.catalogCandidates[0]) {
    const entry = context.catalogCandidates[0];
    entry.ports = [];
    entry.fieldDefinitions = undefined;
    for (const release of entry.releases) release.topologies = [];
    context.contextOmissions.push('catalogCandidates.details');
  }
  return context;
}

/** The planner sends complete changed rows. Sibling rows belong to the draft. */
function upsertRows<T>(current: T[], edits: T[], identity: (row: T) => string): T[] {
  const rows = [...current];
  const seen = new Set<string>();
  for (const edit of edits) {
    const key = identity(edit).trim().toLowerCase();
    if (!key || seen.has(key)) throw new Error('Dòng cấu hình thiếu hoặc trùng định danh trong cùng yêu cầu.');
    seen.add(key);
    const index = rows.findIndex((row) => identity(row).trim().toLowerCase() === key);
    if (index < 0) rows.push(edit);
    else rows[index] = edit;
  }
  return rows;
}

function mergeSwitchField(field: string, current: string, update: string, os?: string) {
  const format = switchInputFormat(os);
  if (!format || !['vlans', 'svis', 'ports', 'lags', 'lacp', 'vxlanVnis'].includes(field)) return update;
  const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const identity = (line: string) => {
    const cells = format.syntax === 'csv' ? line.split(',') : line.split(/\s+/);
    return (cells[format.syntax === 'junos' && field === 'vlans' ? 1 : 0] ?? '').trim();
  };
  return upsertRows(lines(current), lines(update), identity).join('\n');
}

function switchIdentity(row: SwitchDesignRow) {
  if (row.type === 'port') return row.portsA.trim() || row.portsB.trim() ? JSON.stringify(['port', row.portsA.trim(), row.portsB.trim()]) : '';
  return row.id.trim() ? JSON.stringify([row.type, row.id.trim(), row.lagScope ?? '']) : '';
}

function applyEditorRows(values: WorkspaceDraft['values'], patch: NonNullable<AssistantWorkspacePatch['values']>) {
  const next = { ...values };
  for (const [name, edits] of Object.entries(patch)) {
    if (!structuredEditors.has(name) || !Array.isArray(edits)) throw new Error('Kiểu bảng cấu hình chưa được hỗ trợ.');
    if (!edits.length) continue;
    if (name === 'switch-rows') {
      const previous = readInterfaceEntries(values)['switch-rows'] ?? [];
      const checked = readAssistantSwitchRows(edits);
      const keys = new Map(previous.map((row) => [switchIdentity(row).toLowerCase(), row.key]));
      let lastKey = previous.at(-1)?.key ?? -1;
      next[name] = upsertRows(previous, checked.map((row) => ({
        ...row, key: keys.get(switchIdentity(row).toLowerCase()) ?? ++lastKey,
      })), switchIdentity);
      continue;
    }
    const field = name as keyof typeof next;
    const idField = name.startsWith('san-') ? 'id' : 'key';
    const existing = next[field];
    const merged = upsertRows<Record<string, unknown>>(Array.isArray(existing) ? existing : [], edits,
      (row) => String(row[idField] ?? '')).sort((a, b) => Number(a[idField]) - Number(b[idField]));
    next[field] = readInterfaceEntries({ [name]: merged })[field];
  }
  return next;
}

function cleanDeployment(kind: DeploymentInput['kind'], source: Record<string, unknown>, current?: DeploymentInput): DeploymentInput {
  const defaults = newDeployment(kind);
  const base = current?.kind === kind ? structuredClone(current) : defaults;
  // Only persisted design fields may be set by a plan. An existing observation never becomes an editable field.
  function mergeFields(template: Record<string, unknown>, existing: Record<string, unknown>, edits: Record<string, unknown>, root = false) {
    const result = { ...existing };
    for (const [key, value] of Object.entries(edits)) {
      if (root && key === 'kind') continue;
      const prototypeValue = Object.hasOwn(template, key) ? template[key] : undefined;
      if (blockedAssistantField.test(key)) throw new Error(`Trường ${key} cần được xác nhận trên thiết bị.`);
      if (typeof prototypeValue === 'string') {
        const text = safeValue(value, key, 4096, ['vlans', 'ports', 'lags', 'lacp', 'svis', 'primaryPorts', 'secondaryPorts', 'gateways', 'activeGateways'].includes(key));
        if (text !== undefined) { result[key] = text; continue; }
      }
      if (typeof prototypeValue === 'boolean' && typeof value === 'boolean') { result[key] = value; continue; }
      if (prototypeValue && typeof prototypeValue === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
        result[key] = mergeFields(prototypeValue as Record<string, unknown>, existing[key] as Record<string, unknown>, value as Record<string, unknown>);
        continue;
      }
      throw new Error(`Trường ${key} không hợp lệ cho topology ${kind}.`);
    }
    return result;
  }
  return mergeFields(assistantDeploymentShape(kind), { ...base }, source, true) as unknown as DeploymentInput;
}

export function applyAssistantWorkspacePatch(current: WorkspaceDraft, patch: AssistantWorkspacePatch) {
  const issues: Issue[] = [];
  let project = structuredClone(current.project);
  let values = structuredClone(current.values);
  const reject = (path: string, message: string) => ({
    workspace: current, issues: [issue(path, message)], rejected: true,
  });
  const rawDevice = patch.device;
  if (rawDevice) {
    for (const [key, value] of Object.entries(rawDevice)) {
      if (value === undefined) continue;
      if (safeValue(value, key) === undefined || (['model', 'vendor', 'version'].includes(key) && !value.trim())) {
        return reject(`device.${key}`, `Thông tin ${key} của thiết bị không hợp lệ.`);
      }
    }
    const match = deviceMatches(rawDevice, project.device);
    const hostname = rawDevice.hostname === undefined ? project.device.hostname : safeValue(rawDevice.hostname, 'hostname');
    if (rawDevice.model !== undefined || rawDevice.vendor !== undefined || rawDevice.version !== undefined || rawDevice.build !== undefined || rawDevice.hardwareRevision !== undefined) {
      if (match.matches.length !== 1) {
        const model = match.model ?? project.device.model;
        return reject('device.model', match.matches.length
          ? `Model ${model} có nhiều firmware/build trong catalog. Nêu rõ firmware, build hoặc revision để chọn chính xác.`
          : `Không tìm thấy đúng model/firmware/build ${model} trong catalog. Giữ thiết bị hiện tại và cần chọn lại chính xác.`);
      } else {
        const selected = match.matches[0];
        const nextDevice = { vendor: selected.vendor, model: selected.model, version: selected.version, build: selected.build,
          hardwareRevision: selected.hardwareRevision, hostname: hostname ?? project.device.hostname };
        if (!sameDeviceTarget(project.device, nextDevice)) {
          if (canRetainDeviceDesign(project, nextDevice)) project = retargetFirmwareDesign(project, nextDevice);
          else {
            project = {
              device: { ...nextDevice, hostname: rawDevice.hostname ?? '' }, profile: profiles[0].id,
              baseline: {}, physical: [], aggregates: [], vlans: [],
            };
            values = {};
          }
        } else project.device = nextDevice;
      }
    } else if (hostname !== undefined) project.device.hostname = hostname;
  }

  const selectedDevice = findDevice(project.device);
  if (patch.profile !== undefined) {
    if (profiles.some(({ id }) => id === patch.profile)) project.profile = patch.profile;
    else issues.push(issue('profile', 'Profile không có trong danh mục baseline.'));
  }
  if (patch.baseline) {
    const next = { ...project.baseline };
    for (const [key, value] of Object.entries(patch.baseline)) {
      if (!selectedDevice?.fortios || !baselineKeys.has(key)) return reject('baseline', `Model này không hỗ trợ trường baseline ${key} tại mục này.`);
      const text = safeValue(value, key);
      if (text === undefined) return reject('baseline', `Giá trị baseline ${key} không hợp lệ.`);
      next[key as keyof typeof next] = text;
    }
    project.baseline = next;
  }
  if (patch.deployment !== undefined) {
    if (patch.deployment === null) project.deployment = undefined;
    else if (!patch.deployment || typeof patch.deployment !== 'object' || typeof patch.deployment.kind !== 'string' ||
      !Object.hasOwn(catalogTopologyLabels, patch.deployment.kind) || String(patch.deployment.kind) === 'san-dual') {
      issues.push(issue('deployment.kind', 'Kiểu triển khai chưa được hỗ trợ.'));
    } else {
      const kind = patch.deployment.kind as DeploymentInput['kind'];
      if (!selectedDevice || !supportsCatalogTopology(selectedDevice, kind)) {
        issues.push(issue('deployment.kind', `${selectedDevice?.product ?? project.device.model} chưa có topology ${catalogTopologyLabels[kind]} trong catalog.`));
      } else {
        try { project.deployment = cleanDeployment(kind, patch.deployment, project.deployment); }
        catch (error) { return reject('deployment', error instanceof Error ? error.message : 'Thông số topology không hợp lệ.'); }
      }
    }
  }

  const networkFields = ['physical', 'aggregates', 'vlans'] as const;
  if (networkFields.some((key) => patch[key]?.length)) {
    if (!selectedDevice?.fortios) return reject('interfaces', 'Model này dùng bảng cổng theo hệ điều hành riêng.');
    if (patch.values?.['fortigate-rows']) return reject('interfaces', 'Chỉ dùng một cách mô tả các dòng FortiGate trong cùng yêu cầu.');
    // Fold saved form/table entries into the same network before editing a port or VLAN from the wizard.
    if (values['fortigate-rows'] || values['fortigate-table']) {
      const { live } = evaluateWorkspace({ project, values });
      if (live.kind !== 'forti' || live.issues.length || live.tableIssues?.length) {
        return reject('interfaces', 'Bảng cổng FortiGate đang nhập còn dòng chưa hợp lệ. Cần sửa dòng đó trước khi gộp thiết kế.');
      }
      project = live.project;
      delete values['fortigate-rows'];
      delete values['fortigate-table'];
    }
    try {
      for (const field of networkFields) for (const row of patch[field] ?? []) {
        const required = field === 'vlans' ? ['name', 'parent', 'vlanId', 'alias', 'cidr'] :
          field === 'aggregates' ? ['name', 'mode', 'alias', 'cidr'] : ['port', 'alias', 'cidr'];
        if (!row || required.some((key) => safeValue((row as Record<string, unknown>)[key], key) === undefined)) {
          return reject('interfaces', `Dòng ${field} thiếu thông số hoặc có ký tự không hợp lệ.`);
        }
      }
      if (patch.physical) project.physical = upsertRows(project.physical, patch.physical, (row) => row.port);
      if (patch.aggregates) {
        if (patch.aggregates.some((row) => !Array.isArray(row.members) || row.members.some((member) => safeValue(member, 'member') === undefined))) {
          return reject('interfaces', 'Danh sách cổng thành viên aggregate không hợp lệ.');
        }
        project.aggregates = upsertRows(project.aggregates, patch.aggregates, (row) => row.name);
      }
      if (patch.vlans) project.vlans = upsertRows(project.vlans, patch.vlans, (row) => row.name);
    } catch (error) { return reject('interfaces', error instanceof Error ? error.message : 'Không đọc được dòng cấu hình mạng.'); }
  }

  if (patch.platform) {
    const adapter = selectedDevice && findAdapter(selectedDevice);
    const fields = (selectedDevice && adapter?.fieldsForDevice?.(selectedDevice)) ?? adapter?.fields ?? [];
    const platform = { ...project.platform };
    for (const [key, value] of Object.entries(patch.platform)) {
      const field = fields.find((item) => item.key === key);
      if (!field || !isAssistantPlatformField(key)) return reject('platform', `Trường ${key} chưa được phép soạn qua chat trên model này.`);
      const text = safeValue(value, key, field.multiline ? 512 * 1024 : 4096, Boolean(field.multiline));
      if (text === undefined) return reject('platform', `Giá trị ${field.label} không hợp lệ.`);
      try { platform[key] = field.multiline ? mergeSwitchField(key, platform[key] ?? '', text, selectedDevice?.os) : text; }
      catch (error) { return reject('platform', error instanceof Error ? error.message : `Dòng ${field.label} chưa hợp lệ.`); }
    }
    project.platform = platform;
  }
  if (patch.values) {
    try { values = applyEditorRows(values, patch.values); }
    catch (error) { return reject('interfaces', error instanceof Error ? error.message : 'Các dòng cấu hình mạng không hợp lệ.'); }
  }
  if (issues.length) return { workspace: current, issues, rejected: true };

  // Reuse the wizard's draft boundary: it invalidates device observations while retaining required rechecks.
  let workspace = { project, values } as WorkspaceDraft;
  try { workspace = readWorkspaceDraft(serializeWorkspaceDraft(workspace)); }
  catch { return reject('interfaces', 'Thiết kế chưa qua được bộ đọc bản nháp. Kiểm tra dòng cổng/VLAN rồi thử lại.'); }
  const evaluated = evaluateWorkspace(workspace);
  const supportedEditors: Record<string, string> = { 'fortigate-rows': 'forti', 'switch-rows': 'switch', 'panos-rows': 'panos',
    'routed-rows': 'routed', 'gaia-cluster-rows': 'gaiaCluster', 'srx-cluster-rows': 'srxCluster', 'san-aliases': 'san', 'san-zone': 'san' };
  if (Object.entries(patch.values ?? {}).some(([name, rows]) =>
    Array.isArray(rows) && rows.length && supportedEditors[name] !== evaluated.live.kind)) {
    return reject('interfaces', 'Bảng cổng yêu cầu không áp dụng cho thiết bị hoặc topology hiện tại.');
  }
  return { workspace, issues: evaluated.result.issues, rejected: false };
}

export function applyAssistantSwitchBatchPatch(batch: SwitchBatchWorkspace, source: WorkspaceDraft, patch?: AssistantSwitchBatchPatch) {
  if (!patch) return { batch, issues: [] as Issue[], rejected: false };
  const issues: Issue[] = [];
  const next = structuredClone(batch);
  const reject = (path: string, message: string) => ({ batch, issues: [issue(path, message)], rejected: true });
  if (patch.name !== undefined) {
    const name = safeValue(patch.name, 'tên đợt');
    if (name === undefined) return reject('switchBatch.name', 'Tên đợt không hợp lệ.');
    next.name = name;
  }
  const template = patch.template;
  let active: SwitchBatchWorkspace['templates'][number] | undefined;
  if (template) {
    if (template.name !== undefined && safeValue(template.name, 'tên mẫu') === undefined) return reject('switchBatch.template', 'Tên mẫu không hợp lệ.');
    if (template.managementVlanId !== undefined && safeValue(template.managementVlanId, 'VLAN quản trị') === undefined) {
      return reject('switchBatch.template', 'VLAN quản trị không hợp lệ.');
    }
    if (!template.name?.trim() && next.templates.length > 1) return reject('switchBatch.template', 'Nêu rõ tên mẫu cần cập nhật trong đợt này.');
    const templateName = template.name?.trim() || next.templates[0]?.name || 'Mẫu trợ lý';
    const targetDevicePatch = template.device ?? {};
    const existingTemplate = next.templates.find(({ name }) => name.toLowerCase() === templateName.toLowerCase());
    const sourceProject = existingTemplate?.workspace.project ?? source.project;
    const baseWorkspace: WorkspaceDraft = existingTemplate?.workspace ?? {
      project: { device: { ...sourceProject.device, hostname: '' }, profile: sourceProject.profile,
        baseline: structuredClone(sourceProject.baseline), physical: [], aggregates: [], vlans: [], platform: {} },
      values: {},
    };
    const starting: AssistantWorkspacePatch = {
      device: targetDevicePatch,
      profile: template.profile,
      baseline: template.baseline,
      platform: template.platform,
      values: template.switchRows ? { 'switch-rows': template.switchRows } : undefined,
      deployment: null,
    };
    const applied = applyAssistantWorkspacePatch(baseWorkspace, starting);
    if (applied.rejected) return { batch, issues: applied.issues, rejected: true };
    const model = findDevice(applied.workspace.project.device);
    if (!model || !batchSwitchCatalog.includes(model) || applied.workspace.project.deployment) {
      issues.push(issue('switchBatch.template', 'Mẫu hàng loạt cần là switch Ethernet standalone có trong danh mục được hỗ trợ.'));
      return { batch, issues: [...issues, ...applied.issues], rejected: true };
    }
    const existing = existingTemplate;
    if (existing) {
      active = { ...existing, workspace: applied.workspace,
        managementVlanId: safeValue(template.managementVlanId, 'VLAN quản trị') ?? existing.managementVlanId };
      next.templates = next.templates.map((item) => item.id === existing.id ? active! : item);
      if (active.managementVlanId !== existing.managementVlanId || serializeWorkspaceDraft(active.workspace) !== serializeWorkspaceDraft(existing.workspace)) {
        next.devices = next.devices.map((row) => row.templateId === existing.id ? { ...row, reviews: undefined } : row);
      }
    } else {
      try {
        active = { ...newSwitchTemplate(templateName, applied.workspace),
          managementVlanId: safeValue(template.managementVlanId, 'VLAN quản trị') ?? '' };
        next.templates = [...next.templates, active];
      } catch (error) {
        issues.push(issue('switchBatch.template', error instanceof Error ? error.message : 'Mẫu switch chưa hợp lệ.'));
        return { batch, issues: [...issues, ...applied.issues], rejected: true };
      }
    }
    // Templates deliberately have no hostname. Render validation feedback against actual devices below.
  }
  if (patch.devices) {
    if (!patch.template && next.templates.length > 1) {
      issues.push(issue('switchBatch.devices', 'Đợt có nhiều mẫu. Nêu rõ tên mẫu cần gán cho danh sách switch.'));
      return { batch, issues, rejected: true };
    }
    active ??= next.templates[0];
    if (!active) {
      issues.push(issue('switchBatch.devices', 'Hãy chọn model và tạo mẫu switch trước khi thêm thiết bị.'));
      return { batch, issues, rejected: true };
    }
    if (patch.devices.length > batchDeviceLimit) return reject('switchBatch.devices', `Mỗi tin nhắn chỉ thêm tối đa ${batchDeviceLimit} switch.`);
    const addedNames = new Set<string>();
    for (const item of patch.devices) {
      const hostname = safeValue(item?.hostname, 'hostname')?.trim() ?? '';
      const managementCidr = safeValue(item?.managementCidr, 'managementCidr')?.trim() ?? '';
      if (!hostname || safeValue(item?.managementCidr, 'managementCidr') === undefined) {
        return reject('switchBatch.devices', 'Mỗi switch cần hostname. Nhập IP/CIDR quản trị nếu đã có thiết kế.');
      }
      if (addedNames.has(hostname.toLowerCase())) return reject('switchBatch.devices', `Hostname ${hostname} xuất hiện nhiều lần trong cùng yêu cầu.`);
      addedNames.add(hostname.toLowerCase());
      const existing = next.devices.find((row) => row.templateId === active!.id && row.hostname.toLowerCase() === hostname.toLowerCase());
      if (existing) {
        if (existing.managementCidr !== managementCidr) next.devices = next.devices.map((row) => row.id === existing.id
          ? { ...row, managementCidr, reviews: undefined } : row);
      }
      else next.devices = [...next.devices, newBatchDevice(active.id, hostname, managementCidr)];
    }
  }
  if (next.devices.length > batchDeviceLimit) {
    issues.push(issue('switchBatch.devices', `Mỗi đợt hỗ trợ tối đa ${batchDeviceLimit} switch. Tách danh sách thành các đợt nhỏ hơn.`));
    return { batch, issues, rejected: true };
  }
  const results = new Map(next.devices.flatMap((row) => {
    const assigned = next.templates.find((candidate) => candidate.id === row.templateId);
    return assigned ? [[row.id, evaluateBatchDevice(assigned, row)] as const] : [];
  }));
  const unique = new Set<string>();
  for (const result of batchSelectionResults(next, results).values()) {
    for (const item of result.result.issues) if (!unique.has(item.message) && assistantHasBlockingErrors([item])) {
      unique.add(item.message);
      issues.push({ ...item, message: `${result.workspace.project.device.hostname} · ${item.message}` });
    }
  }
  return { batch: next, issues, rejected: false };
}

export function assistantReviewSummary(plan: AssistantPlan) {
  return [plan.message, ...plan.assumptions.map((item) => `Giả định: ${item}`),
    ...plan.clarifications.map((item) => `Cần bổ sung: ${item}`)].filter(Boolean).join('\n');
}

export function exactDeviceForAssistant(input: Pick<ProjectInput['device'], 'vendor' | 'model' | 'version' | 'build' | 'hardwareRevision'>) {
  return findDevice(input);
}

export function assistantCatalogModelAvailable(vendor: string, model: string) {
  return devices.some((entry) => normalized(entry.vendor) === normalized(vendor) && normalized(entry.model) === normalized(model));
}
