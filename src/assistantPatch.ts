import { devices, findDevice } from './catalog.ts';
import { catalogTopologyLabels, supportsCatalogTopology } from './catalogTopology.ts';
import { newDeployment, type DeploymentInput } from './deployment.ts';
import { readInterfaceEntries } from './interfaceEntryDraft.ts';
import type { WorkspaceDraft } from './draft.ts';
import { readWorkspaceDraft, retargetFirmwareDesign, serializeWorkspaceDraft } from './draft.ts';
import { canRetainDeviceDesign, sameDeviceTarget } from './deviceIdentity.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { findAdapter } from './platforms/index.ts';
import { profiles } from './profiles.ts';
import { batchSwitchCatalog, newBatchDevice, newSwitchTemplate, type SwitchBatchWorkspace } from './switchFleet.ts';
import type { AssistantPlan, AssistantSwitchBatchPatch, AssistantWorkspacePatch } from './assistantContract.ts';
import type { DeviceCatalogEntry, Issue, ProjectInput } from './model.ts';

const baselineKeys = new Set([
  'timezone', 'idleMinutes', 'tls', 'ntpPrimary', 'ntpSecondary', 'dnsPrimary', 'dnsSecondary', 'dnsTransport',
  'dnsServerHostnames', 'fortianalyzerServer', 'fortianalyzerSerial', 'syslogServer', 'syslogPort', 'syslogFormat',
]);
const structuredEditors = new Set(['fortigate-rows', 'switch-rows', 'panos-rows', 'routed-rows', 'gaia-cluster-rows',
  'srx-cluster-rows', 'san-aliases', 'san-zone']);
const blockedField = /password|secret|token|credential|community|private|observation|review|verified|captured|serials|prep|joined|refcnt|factory|ztp/i;
const deploymentExtras: Partial<Record<DeploymentInput['kind'], readonly string[]>> = {
  'fortigate-ha': ['heartbeat1', 'heartbeat2', 'heartbeatPriority1', 'heartbeatPriority2', 'priorityA', 'priorityB', 'lacpSecondary'],
};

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
  const requestedModel = model ? normalized(model) : normalized(current.model);
  let matches = devices.filter((entry) => normalized(entry.model) === requestedModel &&
    (!vendor || normalized(entry.vendor) === normalized(vendor)) &&
    (!version || entry.version === version) && (!build || entry.build === build) &&
    (revision === undefined || entry.hardwareRevision === revision));
  if (model && !version && !build && normalized(model) === normalized(current.model) &&
    (!vendor || normalized(vendor) === normalized(current.vendor))) {
    const selected = matches.find((entry) => entry.version === current.version && entry.build === current.build &&
      entry.hardwareRevision === current.hardwareRevision);
    if (selected) matches = [selected];
  } else if (model && !version && !build && normalized(model) !== normalized(current.model) &&
    normalized(current.vendor) === normalized(vendor ?? current.vendor)) {
    const retainedRelease = matches.find((entry) => entry.version === current.version && entry.build === current.build &&
      entry.hardwareRevision === current.hardwareRevision);
    if (retainedRelease) matches = [retainedRelease];
  }
  return { matches, model, vendor, version, build, revision };
}

function safeDeviceContext(entry: DeviceCatalogEntry, variants: DeviceCatalogEntry[] = [entry], includePorts = true, includeFields = false) {
  const adapter = findAdapter(entry);
  const fields = includeFields ? (adapter?.fieldsForDevice?.(entry) ?? adapter?.fields ?? [])
    .filter(({ key }) => !blockedField.test(key)).slice(0, 50).map(({ key, label, hint, options, multiline, section }) => ({
      key, label, hint: hint?.slice(0, 240), options: options?.slice(0, 24), multiline: Boolean(multiline), section,
    })) : undefined;
  return {
    vendor: entry.vendor, model: entry.model, product: entry.product, os: entry.os, hardwareRevision: entry.hardwareRevision,
    releases: variants.map((variant) => ({ version: variant.version, build: variant.build,
      hardwareRevision: variant.hardwareRevision,
      topologies: Object.keys(catalogTopologyLabels).filter((kind) => supportsCatalogTopology(variant, kind as keyof typeof catalogTopologyLabels))
        .map((kind) => {
          const topology = kind as DeploymentInput['kind'];
          return { kind, label: catalogTopologyLabels[topology], fields: Object.keys(newDeployment(topology))
            .concat(deploymentExtras[topology] ?? []).filter((key, index, all) => key !== 'kind' && !blockedField.test(key) && all.indexOf(key) === index) };
        }) })),
    ports: includePorts ? entry.ports.filter(({ physical }) => physical).map(({ name }) => name) : [],
    ...(fields ? { fieldDefinitions: fields } : {}),
  };
}

function candidateEntries(query: string, current: ProjectInput['device']) {
  const q = normalized(query);
  const modelHints = new Set<string>();
  for (const entry of devices) {
    const code = entry.model.replace(/^[A-Z]+-?/i, '');
    const family = entry.model.split(/[-\s]/, 1)[0];
    const product = normalized(entry.product);
    if (q.includes(normalized(entry.model)) || (code.length >= 3 && q.includes(normalized(code))) ||
      (family.length >= 4 && q.includes(normalized(family))) || (q.length >= 5 && product.includes(q))) modelHints.add(entry.model);
  }
  const groups = new Map<string, DeviceCatalogEntry[]>();
  for (const entry of devices.filter((item) => modelHints.has(item.model))) {
    const key = `${normalized(entry.vendor)}|${normalized(entry.model)}|${normalized(entry.hardwareRevision ?? '')}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const selected = findDevice(current);
  const candidateList = [...groups.values()];
  const result = candidateList.slice(0, 12).map((variants) => {
    const currentRelease = selected && variants.find((entry) => entry.version === selected.version && entry.build === selected.build);
    const representative = currentRelease ?? variants[0];
    const exactModelInRequest = variants.some((entry) => q.includes(normalized(entry.model)) ||
      (entry.model.replace(/^[A-Z]+-?/i, '').length >= 3 && q.includes(normalized(entry.model.replace(/^[A-Z]+-?/i, '')))));
    return safeDeviceContext(representative, variants, exactModelInRequest, exactModelInRequest);
  });
  const currentKey = selected && `${normalized(selected.vendor)}|${normalized(selected.model)}|${normalized(selected.hardwareRevision ?? '')}`;
  if (selected && currentKey && ![...groups.keys()].includes(currentKey)) {
    result.unshift(safeDeviceContext(selected, devices.filter((entry) => entry.vendor === selected.vendor && entry.model === selected.model &&
      entry.hardwareRevision === selected.hardwareRevision)));
  }
  return { candidates: result, candidateListTruncated: candidateList.length > 12,
    modelHints: [...modelHints].slice(0, 40), modelHintsTruncated: modelHints.size > 40, current: selected
    ? safeDeviceContext(selected, devices.filter((entry) => entry.vendor === selected.vendor && entry.model === selected.model &&
      entry.hardwareRevision === selected.hardwareRevision), true, true) : undefined };
}

function safeDesign(project: ProjectInput, values: WorkspaceDraft['values']) {
  const selected = findDevice(project.device);
  const adapter = selected && findAdapter(selected);
  const deviceFields = selected ? adapter?.fieldsForDevice?.(selected) ?? adapter?.fields ?? [] : [];
  const allowedPlatform = new Set(deviceFields
    .filter(({ key }) => !blockedField.test(key)).map(({ key }) => key));
  const platform = Object.fromEntries(Object.entries(project.platform ?? {}).filter(([key, value]) =>
    allowedPlatform.has(key) && !blockedField.test(key) && typeof value === 'string').slice(0, 100));
  const safeDeployment = project.deployment ? Object.fromEntries(Object.entries(project.deployment)
    .filter(([key, value]) => key === 'kind' || (!blockedField.test(key) &&
      ((typeof value === 'string' && value.length <= 4096) || typeof value === 'boolean')))) : undefined;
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
      platform: Object.fromEntries(Object.entries(workspace.project.platform ?? {}).filter(([key]) => !blockedField.test(key))),
      switchRows: workspace.values['switch-rows'] ?? [],
    })),
    devices: batch.devices.map(({ hostname, managementCidr, templateId, selected }) => ({ hostname, managementCidr,
      template: batch.templates.find(({ id }) => id === templateId)?.name ?? '', selected })).slice(0, 100),
  };
}

export function buildAssistantContext(workspace: WorkspaceDraft, batch: SwitchBatchWorkspace, target: 'device' | 'switch-batch', query: string) {
  const candidates = candidateEntries(query, workspace.project.device);
  return {
    target,
    catalogCandidates: candidates.candidates,
    candidateListTruncated: candidates.candidateListTruncated,
    modelHintsMatchedInCatalog: candidates.modelHints,
    modelHintsTruncated: candidates.modelHintsTruncated,
    currentCatalogDevice: candidates.current,
    profiles: profiles.map(({ id, label }) => ({ id, label })),
    baselineStandard: { id: 'FGT-BL-001', version: '0.4', state: 'Khuyến nghị cho thiết bị mới' },
    baselineFields: [
      { key: 'timezone', label: 'Múi giờ' }, { key: 'idleMinutes', label: 'Thời gian chờ đăng nhập' },
      { key: 'tls', label: 'Phiên bản TLS quản trị' }, { key: 'ntpPrimary', label: 'Máy chủ NTP chính' },
      { key: 'ntpSecondary', label: 'Máy chủ NTP phụ' }, { key: 'dnsPrimary', label: 'DNS chính' },
      { key: 'dnsSecondary', label: 'DNS phụ' }, { key: 'dnsTransport', label: 'Kiểu truyền DNS' },
      { key: 'dnsServerHostnames', label: 'Tên máy chủ DNS' }, { key: 'fortianalyzerServer', label: 'FortiAnalyzer' },
      { key: 'fortianalyzerSerial', label: 'Serial FortiAnalyzer' }, { key: 'syslogServer', label: 'Máy chủ Syslog' },
      { key: 'syslogPort', label: 'Cổng Syslog' }, { key: 'syslogFormat', label: 'Định dạng Syslog' },
    ],
    currentDesign: safeDesign(workspace.project, workspace.values),
    switchBatch: safeBatchContext(batch),
    policy: [
      'Thiết bị chỉ được chọn từ catalogCandidates. Nếu không có đúng model thì hỏi, không tự chọn model gần nhất.',
      'Nếu candidateListTruncated hoặc modelHintsTruncated là true, danh sách chưa đầy đủ; phải hỏi model/SKU chính xác, không tự chọn một mục đang hiện ra.',
      'Giữ nguyên firmware đang chọn nếu người dùng không yêu cầu đổi và model mới có đúng cặp firmware/build đó. Nếu không có cặp trùng, hỏi firmware/build.',
      'Mọi port, VLAN và địa chỉ phải theo mô tả rõ của người dùng hoặc currentDesign; không tự sinh giá trị mạng.',
      target === 'switch-batch'
        ? 'Tạo hoặc cập nhật switchBatchPatch. Chỉ áp dụng cho switch Ethernet standalone trong batch hiện có. Không đặt switchBatchPatch.devices nếu thiếu hostname/IP.'
        : 'Cập nhật workspacePatch cho một thiết bị. Không tạo switchBatchPatch trừ khi người dùng chuyển sang cấu hình hàng loạt switch.',
    ],
  };
}

function safeRows(value: unknown, key: string): Partial<WorkspaceDraft['values']> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const raw = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([name, rows]) =>
    structuredEditors.has(name) && Array.isArray(rows)));
  try { return readInterfaceEntries(raw) as Partial<WorkspaceDraft['values']>; } catch { return; }
}

function cleanDeployment(kind: DeploymentInput['kind'], source: Record<string, unknown>, current?: DeploymentInput): DeploymentInput {
  const base = current?.kind === kind ? structuredClone(current) : newDeployment(kind);
  const allowed = new Set([...Object.keys(base).filter((key) => !blockedField.test(key)), ...(deploymentExtras[kind] ?? [])]);
  const result: Record<string, unknown> = Object.fromEntries(Object.entries(base).filter(([key]) => !blockedField.test(key)));
  result.kind = kind;
  for (const [key, value] of Object.entries(source)) {
    if (key === 'kind' || !allowed.has(key) || blockedField.test(key)) continue;
    const previous = (base as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string' && (typeof previous === 'string' || (deploymentExtras[kind] ?? []).includes(key))) {
      const text = safeValue(value, key);
      if (text !== undefined) result[key] = text;
    } else if (typeof value === 'boolean' && typeof previous === 'boolean') result[key] = value;
  }
  return result as unknown as DeploymentInput;
}

export function applyAssistantWorkspacePatch(current: WorkspaceDraft, patch: AssistantWorkspacePatch) {
  const issues: Issue[] = [];
  let project = structuredClone(current.project);
  let values = structuredClone(current.values);
  let identityBlocked = false;
  const rawDevice = patch.device;
  if (rawDevice) {
    const match = deviceMatches(rawDevice, project.device);
    const hostname = rawDevice.hostname === undefined ? project.device.hostname : safeValue(rawDevice.hostname, 'hostname');
    if (rawDevice.hostname !== undefined && hostname === undefined) issues.push(issue('device.hostname', 'Hostname không đúng định dạng văn bản.'));
    if (rawDevice.model !== undefined || rawDevice.vendor !== undefined || rawDevice.version !== undefined || rawDevice.build !== undefined || rawDevice.hardwareRevision !== undefined) {
      if (match.matches.length !== 1) {
        identityBlocked = true;
        const model = match.model ?? project.device.model;
        issues.push(issue('device.model', match.matches.length
          ? `Model ${model} có nhiều firmware/build trong catalog. Nêu rõ firmware và build để chọn chính xác.`
          : `Không tìm thấy đúng model/firmware/build ${model} trong catalog. Giữ thiết bị hiện tại và cần chọn lại chính xác.`));
      } else {
        const selected = match.matches[0];
        const nextDevice = { vendor: selected.vendor, model: selected.model, version: selected.version, build: selected.build,
          hardwareRevision: selected.hardwareRevision, hostname: hostname ?? project.device.hostname };
        if (!sameDeviceTarget(project.device, nextDevice)) {
          const previousDevice = project.device;
          if (canRetainDeviceDesign(project, nextDevice)) project = retargetFirmwareDesign(project, nextDevice);
          else {
            const kind = project.deployment?.kind;
            const retainTopology = Boolean(kind && previousDevice.vendor === nextDevice.vendor && supportsCatalogTopology(selected, kind));
            Object.assign(project, {
              device: nextDevice, profile: profiles[0]?.id ?? project.profile, baseline: {}, physical: [], aggregates: [], vlans: [],
              deployment: retainTopology && kind ? newDeployment(kind) : undefined,
              platform: undefined,
            });
            values = {};
          }
        } else project.device = nextDevice;
      }
    } else if (hostname !== undefined) project.device.hostname = hostname;
  }

  if (identityBlocked) return { workspace: current, issues };

  const selectedDevice = findDevice(project.device);
  if (patch.profile !== undefined) {
    if (profiles.some(({ id }) => id === patch.profile)) project.profile = patch.profile;
    else issues.push(issue('profile', 'Profile không có trong danh mục baseline.'));
  }
  if (patch.baseline) {
    const next = { ...project.baseline };
    for (const [key, value] of Object.entries(patch.baseline)) {
      if (!baselineKeys.has(key)) continue;
      const text = safeValue(value, key);
      if (text !== undefined) next[key as keyof typeof next] = text;
    }
    project.baseline = next;
  }
  if (patch.deployment !== undefined) {
    if (patch.deployment === null) project.deployment = undefined;
    else if (!patch.deployment || typeof patch.deployment !== 'object' || typeof patch.deployment.kind !== 'string' ||
      !(patch.deployment.kind in catalogTopologyLabels)) {
      issues.push(issue('deployment.kind', 'Kiểu triển khai chưa được hỗ trợ.'));
    } else {
      const kind = patch.deployment.kind as DeploymentInput['kind'];
      if (!selectedDevice || !supportsCatalogTopology(selectedDevice, kind)) {
        issues.push(issue('deployment.kind', `${selectedDevice?.product ?? project.device.model} chưa có topology ${catalogTopologyLabels[kind]} trong catalog.`));
      } else project.deployment = cleanDeployment(kind, patch.deployment, project.deployment);
    }
  }

  if (patch.physical) project.physical = patch.physical.flatMap((row) => {
    const port = safeValue(row?.port, 'port'); const alias = safeValue(row?.alias, 'alias'); const cidr = safeValue(row?.cidr, 'cidr');
    return port !== undefined && alias !== undefined && cidr !== undefined ? [{ port, alias, cidr }] : [];
  });
  if (patch.aggregates) project.aggregates = patch.aggregates.flatMap((row) => {
    const name = safeValue(row?.name, 'aggregate'); const alias = safeValue(row?.alias, 'alias'); const cidr = safeValue(row?.cidr, 'cidr');
    const mode = safeValue(row?.mode, 'mode'); const members = Array.isArray(row?.members)
      ? row.members.flatMap((member) => { const text = safeValue(member, 'member'); return text === undefined ? [] : [text]; }) : [];
    return name !== undefined && alias !== undefined && cidr !== undefined && mode !== undefined ? [{ name, members, mode, alias, cidr }] : [];
  });
  if (patch.vlans) project.vlans = patch.vlans.flatMap((row) => {
    const name = safeValue(row?.name, 'VLAN'); const parent = safeValue(row?.parent, 'parent');
    const vlanId = safeValue(row?.vlanId, 'vlanId'); const alias = safeValue(row?.alias, 'alias'); const cidr = safeValue(row?.cidr, 'cidr');
    return name !== undefined && parent !== undefined && vlanId !== undefined && alias !== undefined && cidr !== undefined
      ? [{ name, parent, vlanId, alias, cidr }] : [];
  });

  if (patch.platform && selectedDevice) {
    const adapter = findAdapter(selectedDevice);
    const allowed = new Set((adapter?.fieldsForDevice?.(selectedDevice) ?? adapter?.fields ?? [])
      .filter(({ key }) => !blockedField.test(key)).map(({ key }) => key));
    const platform = { ...project.platform };
    for (const [key, value] of Object.entries(patch.platform)) {
      if (!allowed.has(key) || blockedField.test(key)) continue;
      const field = (adapter?.fieldsForDevice?.(selectedDevice) ?? adapter?.fields ?? []).find((item) => item.key === key);
      const text = safeValue(value, key, field?.multiline ? 512 * 1024 : 4096, Boolean(field?.multiline));
      if (text !== undefined) platform[key] = text;
    }
    project.platform = platform;
  }
  if (patch.values) {
    const accepted = safeRows(patch.values, 'values');
    if (!accepted) issues.push(issue('interfaces', 'Không đọc được các dòng cấu hình mạng do trợ lý đề xuất.'));
    else values = { ...values, ...accepted };
  }

  // A conversational edit is a new design revision; stored observations and review flags must be re-confirmed.
  project.fortiEvidence = undefined;
  project.srxFactoryObservation = undefined;
  project.srxFactoryRejected = undefined;
  project.catalystUplinkObservation = undefined;
  project.sanPortLicenseObservations = undefined;
  project.sanZoningObservations = undefined;
  if (project.platform) for (const key of Object.keys(project.platform)) if (blockedField.test(key)) delete project.platform[key];
  if (project.deployment) {
    project.deployment = Object.fromEntries(Object.entries(project.deployment).filter(([key]) => !blockedField.test(key))) as unknown as DeploymentInput;
  }

  let workspace = { project, values } as WorkspaceDraft;
  try { workspace = readWorkspaceDraft(serializeWorkspaceDraft(workspace)); }
  catch { issues.push(issue('interfaces', 'Thiết kế chưa qua được bộ đọc bản nháp. Kiểm tra dòng cổng/VLAN rồi thử lại.')); return { workspace: current, issues }; }
  const evaluated = evaluateWorkspace(workspace);
  return { workspace, issues: [...issues, ...evaluated.result.issues] };
}

export function applyAssistantSwitchBatchPatch(batch: SwitchBatchWorkspace, source: WorkspaceDraft, patch?: AssistantSwitchBatchPatch) {
  if (!patch) return { batch, issues: [] as Issue[] };
  const issues: Issue[] = [];
  let next = structuredClone(batch);
  if (patch.name !== undefined) next.name = safeValue(patch.name, 'tên đợt') ?? next.name;
  let template = patch.template;
  let active: SwitchBatchWorkspace['templates'][number] | undefined;
  if (template) {
    const templateName = safeValue(template.name, 'tên mẫu')?.trim() || next.templates[0]?.name || 'Mẫu trợ lý';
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
      values: template.switchRows ? { 'switch-rows': template.switchRows.map((row, index) => ({ key: index + 1, ...row })) } : undefined,
      deployment: null,
    };
    const applied = applyAssistantWorkspacePatch(baseWorkspace, starting);
    const model = findDevice(applied.workspace.project.device);
    if (!model || !batchSwitchCatalog.includes(model) || applied.workspace.project.deployment) {
      issues.push(issue('switchBatch.template', 'Mẫu hàng loạt cần là switch Ethernet standalone có trong danh mục được hỗ trợ.'));
      return { batch, issues: [...issues, ...applied.issues] };
    }
    const existing = next.templates.find(({ name }) => name.toLowerCase() === templateName.toLowerCase());
    if (existing) {
      active = { ...existing, workspace: applied.workspace,
        managementVlanId: safeValue(template.managementVlanId, 'VLAN quản trị') ?? existing.managementVlanId };
      next.templates = next.templates.map((item) => item.id === existing.id ? active! : item);
      next.devices = next.devices.map((row) => row.templateId === existing.id ? { ...row, reviews: undefined } : row);
    } else {
      try {
        active = { ...newSwitchTemplate(templateName, applied.workspace),
          managementVlanId: safeValue(template.managementVlanId, 'VLAN quản trị') ?? '' };
        next.templates = [...next.templates, active];
      } catch (error) {
        issues.push(issue('switchBatch.template', error instanceof Error ? error.message : 'Mẫu switch chưa hợp lệ.'));
        return { batch, issues: [...issues, ...applied.issues] };
      }
    }
    const invalid = applied.issues.filter(({ severity, path }) => severity === 'error' && path !== 'device.hostname');
    if (invalid.length) issues.push(...invalid);
  }
  if (patch.devices) {
    if (!patch.template && next.templates.length > 1) {
      issues.push(issue('switchBatch.devices', 'Đợt có nhiều mẫu. Nêu rõ tên mẫu cần gán cho danh sách switch.'));
      return { batch, issues };
    }
    active ??= next.templates[0];
    if (!active) {
      issues.push(issue('switchBatch.devices', 'Hãy chọn model và tạo mẫu switch trước khi thêm thiết bị.'));
      return { batch, issues };
    }
    if (patch.devices.length > 100) issues.push(issue('switchBatch.devices', 'Mỗi tin nhắn chỉ thêm tối đa 100 switch.'));
    for (const item of patch.devices.slice(0, 100)) {
      const hostname = safeValue(item?.hostname, 'hostname')?.trim() ?? '';
      const managementCidr = safeValue(item?.managementCidr, 'managementCidr')?.trim() ?? '';
      if (!hostname || !managementCidr) {
        issues.push(issue('switchBatch.devices', 'Mỗi switch cần hostname và IP/CIDR quản trị rõ ràng.'));
        continue;
      }
      const existing = next.devices.find((row) => row.templateId === active!.id && row.hostname.toLowerCase() === hostname.toLowerCase());
      if (existing) next.devices = next.devices.map((row) => row.id === existing.id
        ? { ...row, managementCidr, reviews: undefined } : row);
      else next.devices = [...next.devices, newBatchDevice(active.id, hostname, managementCidr)];
    }
  }
  if (next.devices.length > 100) {
    issues.push(issue('switchBatch.devices', 'Mỗi đợt hỗ trợ tối đa 100 switch. Tách danh sách thành các đợt nhỏ hơn.'));
    return { batch, issues };
  }
  return { batch: next, issues };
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
