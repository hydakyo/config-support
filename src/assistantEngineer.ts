import type { AssistantMessage, AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { assistantCapabilities, capabilityQuestion, unsupportedAssistantFeatures } from './assistantCapabilities.ts';
import { localCatalogBaselinePlan } from './assistantCatalogBaseline.ts';
import { checkFortiBaselineProposal, describeFortiRequirements, readFortiRequirements, verifyFortiBaseline } from './assistantFortiRequirements.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { localFortiGatePlan } from './assistantLocal.ts';
import { scopeFortiHaTurns } from './assistantFortiHaDesign.ts';
import { localStackIntent, localSwitchIntent } from './assistantSwitchIntent.ts';
import { checkPlanTarget, normalizeRequest, requestedScope, resolveAssistantDevice } from './assistantIntent.ts';
import { checkAssistantTopologyPlan, resolveAssistantTopology } from './assistantTopologyIntent.ts';
import { checkAssistantVniPlan, localNexusVniPlan, readAssistantVniRequest, requestsVni, unsupportedVniScope } from './assistantVxlanIntent.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import { readAssistantPlan, containsConfigurationText } from './assistantPlanValidation.ts';
import { checkAssistantDesignFacts, checkAssistantNetworkIntent, checkCompiledVlanCoverage, checkFortiRowAssignments } from './assistantDesignFacts.ts';
import { buildAssistantContext, applyAssistantWorkspacePatch, applyAssistantSwitchBatchPatch, assistantHasBlockingErrors } from './assistantPatch.ts';
import { encodeAssistantTurn } from './assistantTurn.ts';
import { fetchAssistantApi } from './assistantSession.ts';
import type { AssistantProgress } from './assistantStore.ts';
import type { WorkspaceDraft } from './draft.ts';
import { emptySwitchBatch, type SwitchBatchWorkspace } from './switchFleet.ts';
import type { Issue } from './model.ts';
import { parseCidr } from './validator.ts';

type Target = 'device' | 'switch-batch';
type DesignTurn = {
  text: string; turns: string[]; requestMessages: AssistantMessage[]; lastQuestion?: string;
  workspace: WorkspaceDraft; batch: SwitchBatchWorkspace; target: Target; progress: AssistantProgress;
  localOnly: boolean; hold: string; offline: boolean;
};
export type AssistantToolStep = 'identify_device' | 'get_capabilities' | 'resolve_baseline' | 'plan_intent' |
  'validate_design' | 'normalize_representation' | 'generate_configuration' | 'verify_exported_baseline';
export type AssistantTurnResult = {
  workspace: WorkspaceDraft; batch: SwitchBatchWorkspace; target: Target; progress: AssistantProgress;
  message: string; steps: AssistantToolStep[];
};
type RequestPlan = (messages: AssistantMessage[], context: ReturnType<typeof buildAssistantContext>) => Promise<AssistantPlan>;

async function hostedPlan(messages: AssistantMessage[], context: ReturnType<typeof buildAssistantContext>) {
  const response = await fetchAssistantApi('/api/assistant/turn', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: encodeAssistantTurn(messages, context),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Endpoint trợ lý chưa sẵn sàng. Kiểm tra phiên Cloudflare Access và cấu hình Worker.');
  const payload = await response.json().catch(() => null);
  const plan = readAssistantPlan(payload?.plan);
  if (!plan) throw new Error('Dịch vụ trả về thiết kế không hợp lệ. Bản nháp trước vẫn được giữ.');
  return plan;
}

function summary(plan: AssistantPlan) {
  return [plan.message, ...plan.assumptions.map(item => 'Giả định: ' + item),
    ...plan.clarifications].filter(Boolean).join('\n\n');
}

function problems(issues: Issue[]) {
  return issues.filter(issue => assistantHasBlockingErrors([issue])).slice(0, 5).map(issue => issue.message);
}

// Only equivalent spellings can be repaired locally. Never choose a free port,
// substitute a similar SKU, change a prefix, or remove an object to pass validation.
function normalizeNetworkPatch(input: AssistantWorkspacePatch, portNames: readonly string[]) {
  const patch = structuredClone(input);
  const canonical = new Map(portNames.map(name => [name.toLowerCase(), name]));
  const port = (name: string) => canonical.get(name.trim().toLowerCase()) ?? name;
  const cidr = (value: string) => {
    const parts = /^(\d+(?:\.\d+){3})\s+(?:mask\s+)?(\d+(?:\.\d+){3})$/i.exec(value.trim());
    if (!parts) return value.trim();
    for (let prefix = 1; prefix <= 32; prefix++) {
      const candidate = parts[1] + '/' + prefix;
      if (parseCidr(candidate)?.mask === parts[2]) return candidate;
    }
    return value;
  };
  for (const row of patch.physical ?? []) { row.port = port(row.port); row.cidr = cidr(row.cidr); }
  for (const row of patch.aggregates ?? []) { row.members = row.members.map(port); row.cidr = cidr(row.cidr); }
  for (const row of patch.vlans ?? []) {
    // VLANs can be attached to user-named aggregates. Only physical ports are canonicalized.
    row.parent = port(row.parent); row.cidr = cidr(row.cidr);
  }
  return JSON.stringify(patch) === JSON.stringify(input) ? undefined : patch;
}

export async function runAssistantDesignTurn(input: DesignTurn, requestPlan: RequestPlan = hostedPlan): Promise<AssistantTurnResult> {
  const { workspace, batch, text, target, progress, localOnly } = input;
  let turns = scopeFortiHaTurns(input.turns);
  // A user can explicitly narrow an earlier blocked compound request to a supported subset.
  if (/^(?:chi|chi can|only)\s+/i.test(normalizeRequest(text))) turns = [text.replace(/^(?:chỉ cần|chỉ|chi can|chi|only)\s+/iu, '')];
  const steps: AssistantToolStep[] = ['identify_device', 'get_capabilities'];
  const result: AssistantTurnResult = { workspace, batch, target, message: '', steps,
    progress: { ...progress, pendingFrom: input.hold, localBaselinePending: localOnly } };
  const stop = (message: string) => ({ ...result, message });
  const current = progress.deviceIdentified ? workspace.project.device : undefined;
  const resolved = resolveAssistantDevice(turns, current);
  if (capabilityQuestion(turns[0])) {
    if (!resolved.entry) return stop(resolved.question!);
    const caps = assistantCapabilities(resolved.entry);
    result.progress = { deviceIdentified: progress.deviceIdentified, localDesign: progress.localDesign };
    return stop([caps.firmware, 'Baseline: ' + caps.baseline.join(', '), 'Interfaces: ' + (caps.interfaces.join(', ') || 'Xem theo topology'),
      ...(caps.workOrders.length ? ['Tác vụ qua chat: '+caps.workOrders.join(' · ')] : []), 'Topology: ' + ['standalone', ...caps.topologies].join(', '), ...(caps.services.length ? ['Yêu cầu greenfield standalone: ' + caps.services.join(', ')] : []), 'Nguồn theo catalog: ' + caps.sources.slice(0, 2).map(source => source.url).join(' · ')].join('\n'));
  }
  const requestedTopology = resolved.entry && resolveAssistantTopology(turns, resolved.entry);
  if (requestedTopology?.question) return stop(requestedTopology.question);
  const combined = turns.join(' ');
  const scope = requestedScope(text) ?? turns.map(requestedScope).filter(Boolean).at(-1);
  let vniRequest: ReturnType<typeof readAssistantVniRequest>;
  if (requestsVni(combined)) {
    if (!resolved.entry) return stop(resolved.question!);
    if (resolved.entry.os !== 'NX-OS' || scope === 'switch-batch' ||
        (requestedTopology?.kind && requestedTopology.kind !== 'standalone') || unsupportedVniScope(combined)) {
      return stop('Hiện có thể tạo ánh xạ VLAN–VNI Layer 2 cho một Nexus standalone. Hãy giao riêng cặp VLAN và VNI cần ánh xạ.');
    }
    if (current && sameDeviceTarget(current, resolved.entry) && workspace.project.deployment) {
      return stop('Bản nháp Nexus đang dùng topology cụm. Hãy mở bản nháp standalone để tạo ánh xạ VLAN–VNI Layer 2.');
    }
    try { vniRequest = readAssistantVniRequest(turns); }
    catch (error) { return stop((error as Error).message); }
    if (!vniRequest) return stop('Bạn muốn ánh xạ VLAN nào vào VNI nào? Ví dụ VLAN 200 VNI 10200.');
  }
  const unsupported = unsupportedAssistantFeatures(combined).filter(feature => !vniRequest || feature !== 'VXLAN/EVPN');
  if (unsupported.length) return stop('Lượt này chưa thể biên dịch ' + unsupported.join(', ') +
    '. Với FortiOS 7.6.7 vật lý standalone, dùng mẫu Route và policy, SD-WAN hoặc VPN IKEv2 theo phạm vi. Để tạo riêng phần còn lại, nhắn “Chỉ …” kèm yêu cầu và thiết bị.');
  const canUseLocal = localOnly || (scope !== 'switch-batch' && (target === 'device' || scope === 'device' || vniRequest || /(?:fortigate|\bfg-\d)/i.test(text)));
  steps.push('resolve_baseline', 'plan_intent');
  let plan = canUseLocal ? localFortiGatePlan(turns, workspace, progress.deviceIdentified, input.lastQuestion) : undefined;
  if (canUseLocal && !plan && !localOnly) {
    plan = (vniRequest && localNexusVniPlan(vniRequest, workspace, progress.deviceIdentified, input.lastQuestion)) ??
      localStackIntent(requestedTopology?.kind, turns, workspace, progress.deviceIdentified, input.lastQuestion) ??
      localSwitchIntent(turns, workspace, progress.deviceIdentified, input.lastQuestion) ??
      localCatalogBaselinePlan(turns, workspace, progress.deviceIdentified, input.lastQuestion);
  }
  if (!plan && turns.length > 1 && /^(?:tạo |cấu hình |baseline )?(?:baseline )?(?:FortiGate|FG-)/i.test(text)) {
    const fresh = localFortiGatePlan([text], workspace, false);
    if (fresh && !fresh.clarifications.length) plan = fresh;
  }
  const online = !plan;
  if (!plan) {
    if (localOnly) return stop('Baseline vừa nhập dành cho FortiGate. Cho biết model FortiGate, firmware và hostname để xử lý trên máy.');
    if (input.offline) return stop('Yêu cầu này cần trợ lý trực tuyến hoặc thêm dữ liệu thiết kế. Bản offline hỗ trợ baseline theo catalog, VLAN FortiGate và VLAN, access, trunk, LACP trên switch standalone tương thích.');
    let scopedMessages = input.requestMessages;
    if (turns.length < input.turns.length) {
      const index = scopedMessages.findLastIndex(message => message.role === 'user' && message.content === turns[0]);
      if (index >= 0) scopedMessages = scopedMessages.slice(index);
    }
    const messages = scopedMessages.filter(message => !message.localOnly);
    const localTexts = new Set(input.requestMessages.filter(message => message.localOnly).map(message => message.content));
    if (localTexts.has(text) || messages.at(-1)?.content !== text) return stop('Yêu cầu có nguồn cục bộ. Hãy dùng trình xử lý tệp trên máy.');
    const publicTurns = turns.filter(turn => !localTexts.has(turn));
    const context = buildAssistantContext(workspace, progress.localDesign ? emptySwitchBatch() : batch, scope ?? target, text, {
      priorUserMessages: publicTurns.slice(0, -1), hasDeviceTarget: progress.deviceIdentified && !progress.localDesign,
    });
    if (progress.localDesign) context.contextOmissions.push('currentDesign', 'switchBatch');
    if (containsConfigurationText(messages.map(message => message.content)) || containsConfigurationText(context.currentDesign) ||
        containsConfigurationText(context.switchBatch)) return stop('Mô tả hoặc bản nháp có thông tin truy cập hoặc CLI. Hãy bỏ dữ liệu nhạy cảm hoặc dùng luồng nhập tệp trên máy.');
    plan = await requestPlan(messages, context);
  }
  if (plan.clarifications.length) return stop(plan.clarifications.join('\n'));
  const templateName = plan.switchBatchPatch?.template?.name;
  const template = templateName ? batch.templates.find(item => item.name.toLowerCase() === templateName.toLowerCase())
    : batch.templates.length === 1 ? batch.templates[0] : undefined;
  steps.push('validate_design');
  const mismatch = checkPlanTarget(plan, turns, current, target, template?.workspace.project.device);
  if (mismatch) return stop(mismatch);
  const vniPatch = plan.workspacePatch.platform?.vxlanVnis;
  if (plan.switchBatchPatch?.template?.platform?.vxlanVnis || (vniRequest && (plan.switchBatchPatch || plan.workspacePatch.deployment))) {
    return stop('Ánh xạ VLAN–VNI trong chat áp dụng cho một Nexus standalone.');
  }
  const differentHost = current?.hostname && plan.workspacePatch.device?.hostname &&
    current.hostname.toLowerCase() !== plan.workspacePatch.device.hostname.toLowerCase();
  if (vniRequest || vniPatch !== undefined) {
    const previous = current && resolved.entry && !differentHost && sameDeviceTarget(current, resolved.entry)
      ? workspace.project.platform?.vxlanVnis : undefined;
    const mappingMismatch = checkAssistantVniPlan(vniRequest, plan.workspacePatch, previous);
    if (mappingMismatch) return stop(mappingMismatch);
  }
  if (requestedTopology?.kind && !plan.switchBatchPatch && Object.keys(plan.workspacePatch).length) {
    const previous = current && resolved.entry && sameDeviceTarget(current, resolved.entry) ? workspace.project : undefined;
    const topologyMismatch = checkAssistantTopologyPlan(requestedTopology.kind, plan.workspacePatch, previous);
    if (topologyMismatch) return stop(topologyMismatch);
  }
  const sameFortiTarget = current && resolved.entry?.fortios && current.vendor === resolved.entry.vendor &&
    current.model === resolved.entry.model && current.version === resolved.entry.version && current.build === resolved.entry.build &&
    current.hardwareRevision === resolved.entry.hardwareRevision && (!plan.workspacePatch.device?.hostname ||
      plan.workspacePatch.device.hostname.toLowerCase() === current.hostname.toLowerCase());
  const priorBaseline = sameFortiTarget ? workspace.project.baseline : undefined;
  const fortiRequirements = resolved.entry?.fortios && !plan.switchBatchPatch
    ? readFortiRequirements(turns, { ...workspace.project.device, ...plan.workspacePatch.device, version: resolved.entry.version }, priorBaseline)
    : undefined;
  if (fortiRequirements?.question) return stop(fortiRequirements.question);
  const explicitBaseline = fortiRequirements?.values;
  if (online && explicitBaseline) {
    const ungrounded = checkFortiBaselineProposal(explicitBaseline, plan.workspacePatch.baseline,
      priorBaseline, plan.workspacePatch.profile ?? workspace.project.profile);
    if (ungrounded) return stop(ungrounded);
    if (priorBaseline?.syslogReviewed === 'yes' &&
        (['syslogServer', 'syslogPort', 'syslogFormat'] as const).some(key => explicitBaseline[key] !== undefined &&
          explicitBaseline[key] !== workspace.project.baseline[key])) {
      return stop('Cần xác nhận lại listener TLS, CA và bộ lọc log cho đích hoặc tham số Syslog mới.');
    }
  }
  let baselineReconciled = false;
  if (online && explicitBaseline && Object.keys(explicitBaseline).length && Object.keys(plan.workspacePatch).length) {
    // Only explicit user assignments override model suggestions. Factory review,
    // host identity and all other policy decisions stay with the normal validator.
    baselineReconciled = Object.entries(explicitBaseline).some(([key, value]) => plan!.workspacePatch.baseline?.[key] !== value);
    plan = { ...plan, workspacePatch: { ...plan.workspacePatch,
      baseline: { ...plan.workspacePatch.baseline, ...explicitBaseline } } };
  }
  const checkFacts = () => online ? checkAssistantDesignFacts(plan!, turns, workspace, batch, progress.deviceIdentified) ??
    checkAssistantNetworkIntent(plan!, turns, workspace, progress.deviceIdentified, batch, resolved.entry) : undefined;
  if (plan.switchBatchPatch) {
    const question = checkFacts();
    if (question) return stop(question);
    const applied = applyAssistantSwitchBatchPatch(batch, workspace, plan.switchBatchPatch);
    const errors = problems(applied.issues);
    if (applied.rejected || errors.length) return stop(errors.join('\n') || 'Chưa thể áp dụng thay đổi cho đợt switch.');
    if (online && plan.switchBatchPatch.template) {
      const changed = templateName ? applied.batch.templates.find(item => item.name.toLowerCase() === templateName.toLowerCase())
        : applied.batch.templates.length === 1 ? applied.batch.templates[0] : undefined;
      if (changed) {
        const host = applied.batch.devices.find(item => item.templateId === changed.id);
        const coverage = checkCompiledVlanCoverage(turns, { ...changed.workspace, project: { ...changed.workspace.project,
          device: { ...changed.workspace.project.device, hostname: host?.hostname || changed.workspace.project.device.hostname } } });
        if (coverage) return stop(coverage);
      }
    }
    steps.push('generate_configuration');
    return { ...result, batch: applied.batch, target: 'switch-batch', message: summary(plan), progress: { deviceIdentified: progress.deviceIdentified, localDesign: progress.localDesign } };
  }
  if (!Object.keys(plan.workspacePatch).length) {
    if (online && !/^(?:tai sao|vi sao|giai thich|y nghia|how|why|what)\b/i.test(normalizeRequest(text))) {
      return stop('Kế hoạch chưa có thay đổi cấu hình có thể kiểm chứng. Hãy nêu đối tượng hoặc trường cần cập nhật.');
    }
    return { ...result, message: summary(plan) || 'Bạn muốn tạo phần cấu hình nào?', progress };
  }
  // The initial editor may contain a saved project, including a hostname,
  // reviewed collector and baseline overrides. It isn't evidence for a new chat target.
  const newHost = differentHost && /\b(?:thiet bi (?:moi|khac)|new device|new firewall|greenfield)\b/.test(normalizeRequest(text));
  if (online && resolved.entry?.fortios && differentHost && !newHost &&
      !/\b(?:doi (?:ten|hostname)|rename|change (?:the )?hostname)\b/.test(normalizeRequest(text))) {
    return stop('Cần xác nhận đổi hostname của thiết bị đang sửa hay bắt đầu cấu hình cho một thiết bị mới.');
  }
  const newFortiHa = !current && plan.workspacePatch.deployment?.kind === 'fortigate-ha';
  const newVniTarget = vniRequest && (!current || differentHost);
  const source = newVniTarget || ((online || newFortiHa) && resolved.entry?.fortios && (!current || newHost)) ? {
    project: { device: { ...workspace.project.device, hostname: '' }, profile: 'standard',
      baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
  } : workspace;
  let applied = applyAssistantWorkspacePatch(source, plan.workspacePatch);
  if ((applied.rejected || assistantHasBlockingErrors(applied.issues)) && resolved.entry) {
    const repair = normalizeNetworkPatch(plan.workspacePatch, resolved.entry.ports.filter(p => p.physical && p.cliNameVerified !== false).map(p => p.name));
    if (repair) {
      steps.push('normalize_representation', 'validate_design');
      plan = { ...plan, workspacePatch: repair };
      applied = applyAssistantWorkspacePatch(source, repair);
    }
  }
  const question = checkFacts();
  if (question) return stop(question);
  const errors = problems(applied.issues);
  if (applied.rejected || errors.length) return stop(errors.join('\n') || 'Chưa thể áp dụng thay đổi cho thiết bị.');
  if (online) {
    const evaluated = resolved.entry?.fortios ? evaluateWorkspace(applied.workspace) : undefined;
    if (explicitBaseline && evaluated) {
      const baselineCheck = verifyFortiBaseline(explicitBaseline, applied.workspace.project.device, evaluated.result.files);
      if (baselineCheck) return stop(baselineCheck);
    }
    const coverage = checkCompiledVlanCoverage(turns, applied.workspace, evaluated);
    if (coverage) return stop(coverage);
    if (evaluated) {
      const rowCheck = checkFortiRowAssignments(turns, evaluated.resolved);
      if (rowCheck) return stop(rowCheck);
    }
  }
  steps.push('generate_configuration');
  const verified = online && explicitBaseline && describeFortiRequirements(explicitBaseline);
  if (verified) steps.push('verify_exported_baseline');
  const response = summary(baselineReconciled
    ? { ...plan, message: 'Đã biên dịch theo các giá trị ghi trong yêu cầu.' }
    : plan);
  const message = verified ? response + '\n\nĐã đối chiếu trong baseline CLI: ' + verified + '.' : response;
  return { ...result, workspace: applied.workspace, target: 'device',
    progress: { deviceIdentified: true, localDesign: localOnly || progress.localDesign }, message };
}
