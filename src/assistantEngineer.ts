import type { AssistantMessage, AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { assistantCapabilities, capabilityQuestion, unsupportedAssistantFeatures } from './assistantCapabilities.ts';
import { localCatalogBaselinePlan } from './assistantCatalogBaseline.ts';
import { checkFortiBaselineProposal, describeFortiRequirements, readFortiRequirements, verifyFortiBaseline } from './assistantFortiRequirements.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { groundedFortiHaPlan, localFortiGatePlan } from './assistantLocal.ts';
import { assistantJobBoundary, assistantMessagesForTurns, assistantNarrowPrefix, requestedAssistantHostname } from './assistantConversation.ts';
import { findAssistantModelHints } from './assistantCatalog.ts';
import { localStackIntent, localSwitchIntent } from './assistantSwitchIntent.ts';
import { applyBatchRangeToPlan, declaredSwitchBatchCount, localBatchRangePlan, readAssistantBatchRange } from './assistantBatchIntent.ts';
import { checkPlanTarget, normalizeRequest, requestedScope, resolveAssistantDevice } from './assistantIntent.ts';
import { groundedNetworkChat, localNetworkChat, networkChatScopeIssue, requestedNetworkChat, TopologyEvidenceError } from './assistantNetworkChat.ts';
import { TopologyAmendmentTextError, updateAssistantNetwork } from './assistantNetwork.ts';
import { networkNatReply } from './assistantNetworkEgress.ts';
import { groundedTopologyAmendment } from './assistantTopologyAmendment.ts';
import { checkAssistantTopologyPlan, resolveAssistantTopology } from './assistantTopologyIntent.ts';
import { checkAssistantVniPlan, localNexusVniPlan, readAssistantVniRequest, requestsVni, unsupportedVniScope } from './assistantVxlanIntent.ts';
import { compileRoutingPlan, requestedRoutingProtocol, routingFeatureLabels, routingLanguageHold } from './assistantRoutingPlanner.ts';
import { routingAdapterIssue } from './assistantRoutingIntent.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import { readAssistantPlan, readAssistantTrafficPlan, containsConfigurationText, looksLikeConfiguration, looksLikePanosConsole, looksLikeSanConsole } from './assistantPlanValidation.ts';
import { ipsecPairExample, ipsecPairSensitive, isIpsecPairFollowup, readIpsecPairTurn, requestedIpsecPair } from './assistantIpsecPairIntent.ts';
import { compileIpsecPair } from './assistantIpsecPair.ts';
import { isSanZoningFollowup, readSanChatTurn, requestedSanZoning, sanScopeIssue, sanZoningExample } from './assistantSanIntent.ts';
import { compileSanChat, sanChatDesignFromWorkspace, sanChatHostnames } from './assistantSanWorkflow.ts';
import { isPanosHaChatFollowup, panosHaChatExample, panosHaChatScopeIssue, readPanosHaChat, requestedPanosHa } from './assistantPanosHaIntent.ts';
import { compilePanosHaChat, panosHaChatFromWorkspace, panosHaChatHostnames } from './assistantPanosHaWorkflow.ts';
import { emptySwitchPair, isSwitchPairFollowup, readSwitchPairChat, requestedSwitchPair, switchPairExamples, switchPairScopeIssue } from './assistantSwitchPairIntent.ts';
import { compileSwitchPairChat, switchPairFromWorkspace } from './assistantSwitchPairWorkflow.ts';
import { checkAssistantDesignFacts, checkAssistantNetworkIntent, checkCompiledVlanCoverage, checkFortiRowAssignments } from './assistantDesignFacts.ts';
import { buildAssistantContext, applyAssistantWorkspacePatch, applyAssistantSwitchBatchPatch, assistantHasBlockingErrors } from './assistantPatch.ts';
import { encodeAssistantTurn } from './assistantTurn.ts';
import { fetchAssistantApi } from './assistantSession.ts';
import { followNetwork } from './assistantWorkOrder.ts';
import type { AssistantProgress } from './assistantStore.ts';
import type { WorkspaceDraft } from './draft.ts';
import { batchDeviceLimit, batchSwitchCatalog, emptySwitchBatch, type SwitchBatchTemplate, type SwitchBatchWorkspace } from './switchFleet.ts';
import type { DeviceCatalogEntry, Issue } from './model.ts';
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
type RequestAmendment = (messages: AssistantMessage[], context: { topologyContext: { amendment: true; retryEvidence?: true } }) => Promise<AssistantPlan>;

function literalPlan(plan: AssistantPlan, kind: NonNullable<AssistantPlan['topologyPlan']>['kind']) {
  const topology = plan.topologyPlan;
  if (!topology || topology.kind !== kind || topology.links || topology.edits || topology.egress ||
      plan.routingPlan || plan.switchBatchPatch || Object.keys(plan.workspacePatch).length) return;
  return topology;
}

async function hostedProposal(messages: readonly Pick<AssistantMessage, 'role' | 'content'>[], context: unknown): Promise<unknown> {
  const response = await fetchAssistantApi('/api/assistant/turn', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: encodeAssistantTurn(messages, context),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Endpoint trợ lý chưa sẵn sàng. Kiểm tra phiên Cloudflare Access và cấu hình Worker.');
  const payload = await response.json().catch(() => null);
  return payload?.plan;
}

async function hostedPlan(messages: AssistantMessage[], context: unknown) {
  const plan = readAssistantPlan(await hostedProposal(messages, context));
  if (!plan) throw new Error('Dịch vụ trả về thiết kế không hợp lệ. Bản nháp trước vẫn được giữ.');
  return plan;
}

export async function interpretAssistantTrafficRequest(content: string) {
  if (looksLikeConfiguration(content, 1)) throw Error('Gửi câu hỏi luồng dưới dạng mô tả.');
  const plan = readAssistantTrafficPlan(await hostedProposal([{ role: 'user', content }], { trafficQuery: true }));
  if (!plan) throw Error('Chưa đọc được các dữ kiện của luồng.');
  return plan;
}

export function requestedTopologyAmendment(text: string) {
  const words = normalizeRequest(text);
  const change = /\b(?:doi|sua|cap nhat|chinh|thay|chuyen|them|bo sung|gan|dat|chon|dung|lay|bat|tat)\b/.test(words) ||
    /\b(?:cho|de)\b[^\r\n]*\blam\b/.test(words);
  return change &&
    /\b(?:route|tuyen|policy|vlan|sd[- ]?wan|wan|isp|nat|cong|gateway|next[- ]hop|lacp|port-channel)\b/.test(words) && !looksLikeConfiguration(text, 1);
}

export async function interpretTopologyAmendment(source: string, message: AssistantMessage, requestPlan: RequestAmendment = hostedPlan) {
  const text = message.content;
  if (message.role !== 'user' || message.localOnly || !requestedTopologyAmendment(text))
    throw Error('Ghi tên đối tượng và giá trị cần sửa trong topology.');
  // The provider interprets just the new request. The manifest, prior chat,
  // drafts, and attached console evidence stay inside the local compiler.
  const plan = await requestPlan([message], { topologyContext: { amendment: true } });
  const accept = (candidate: AssistantPlan) => {
    const topology = candidate.topologyPlan;
    if (!topology || (!topology.evidence.length && !topology.edits?.length) || topology.kind || topology.links?.length || topology.egress?.length ||
        candidate.routingPlan || candidate.switchBatchPatch || Object.keys(candidate.workspacePatch).length) {
      throw Error(candidate.clarifications.join('\n') || 'Chưa trích được các thao tác sửa topology. Ghi đối tượng, thuộc tính và giá trị mới.');
    }
    const edited = updateAssistantNetwork(source, groundedTopologyAmendment(text, topology));
    if (!topology.edits?.length && candidate.clarifications.length) throw Error(candidate.clarifications.join('\n'));
    return edited;
  };
  try { return accept(plan); }
  catch (error) {
    if (!(error instanceof TopologyAmendmentTextError) || plan.clarifications.length) throw error;
    return accept(await requestPlan([message], { topologyContext: { amendment: true, retryEvidence: true } }));
  }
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
  const { text, localOnly } = input;
  const networkHosts = input.progress.networkChat?.draft.nodes.map(({ hostname }) => hostname) ?? input.progress.ipsecPair?.draft.hosts ??
    (input.progress.sanChat ? sanChatHostnames(input.progress.sanChat.design) : input.progress.panosHaChat
      ? panosHaChatHostnames(input.progress.panosHaChat.design) : Object.values(input.progress.switchPairChat?.design.names ?? {}));
  const boundary = assistantJobBoundary(input.turns, input.progress.deviceIdentified ? input.workspace.project.device : undefined, input.target, networkHosts);
  const separateJob = boundary !== undefined;
  const workspace: WorkspaceDraft = separateJob ? {
    project: { device: { ...input.workspace.project.device, hostname: '' }, profile: 'standard',
      baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
  } : input.workspace;
  const batch = separateJob ? emptySwitchBatch() : input.batch;
  const target = separateJob ? requestedScope(input.turns[boundary]) ?? 'device' : input.target;
  const progress = separateJob ? { deviceIdentified: false } : input.progress;
  const scopedTurns = input.turns.slice(boundary);
  // A user can explicitly narrow an earlier blocked compound request to a supported subset.
  const narrowing = scopedTurns.findLastIndex(turn => assistantNarrowPrefix.test(turn));
  const requestedTurns = scopedTurns.slice(Math.max(0, narrowing));
  const turns = requestedTurns.map(turn => turn.replace(assistantNarrowPrefix, '').replace(/^(?:bây giờ|giờ|tiếp theo|sau đó)[, ]+/iu, ''));
  const localTexts = new Set(input.requestMessages.filter(message => message.localOnly).map(message => message.content));
  let retainedIdentity = '';
  if (narrowing > 0 && !requestedAssistantHostname(turns)) {
    const hints = findAssistantModelHints(turns[0]);
    if (!hints.exactModels.length && !hints.unknownModels.length && !hints.familyModels.length) {
      const priorTurns = scopedTurns.slice(0, narrowing).filter(turn => localOnly || !localTexts.has(turn));
      const hostname = requestedAssistantHostname(priorTurns);
      const entry = resolveAssistantDevice(priorTurns).entry;
      if (hostname && entry) {
        retainedIdentity = [/^\d+$/.test(entry.model) ? `${entry.vendor} ${entry.model}` : entry.model, entry.version,
          entry.build && 'build ' + entry.build, entry.hardwareRevision, 'hostname ' + hostname].filter(Boolean).join(' ');
        turns.unshift(retainedIdentity);
      }
    }
  }
  const scopedMessages = assistantMessagesForTurns(input.requestMessages, requestedTurns);
  const steps: AssistantToolStep[] = ['identify_device', 'get_capabilities'];
  const result: AssistantTurnResult = { workspace: input.workspace, batch: input.batch, target: input.target, message: '', steps,
    progress: { ...input.progress, networkChat: undefined, ipsecPair: undefined, sanChat: undefined, panosHaChat: undefined, switchPairChat: undefined,
      pendingFrom: boundary ? assistantMessagesForTurns(input.requestMessages, scopedTurns)[0]?.id ?? input.hold : input.hold,
      localBaselinePending: localOnly } };
  const stop = (message: string) => ({ ...result, message });
  const startsPair = !requestedNetworkChat(text) && !capabilityQuestion(text) ? requestedSwitchPair(text) : undefined;
  const priorPair = !startsPair && progress.switchPairChat &&
    (isSwitchPairFollowup(text) || (narrowing < 0 && progress.pendingFrom)) ? progress.switchPairChat : undefined;
  const pairKind = startsPair ?? priorPair?.design.kind;
  if (pairKind) {
    steps.push('plan_intent');
    const existing = priorPair && progress.deviceIdentified && !progress.pendingFrom ? switchPairFromWorkspace(workspace) : undefined;
    const checkpoint = existing ? { design: existing } : priorPair;
    result.progress.switchPairChat = checkpoint ?? { design: emptySwitchPair(pairKind) };
    const scopeIssue = switchPairScopeIssue(text);
    if (scopeIssue) return stop(scopeIssue);
    if (looksLikeSanConsole(text)) return stop('Nhắn “Kiểm tra cặp switch” để đọc console tại chỗ. Ô chat nhận thông số thiết kế.');
    try {
      let design = readSwitchPairChat(text, pairKind, checkpoint);
      if (!design && !localOnly && !input.offline) {
        const user = input.requestMessages.at(-1);
        if (user?.role === 'user' && user.content === text) {
          const context = { ...buildAssistantContext(workspace, emptySwitchBatch(), 'device', text, { hasDeviceTarget: false }), switchPair: pairKind };
          const plan = await requestPlan([user], context);
          const proposal = literalPlan(plan, 'switch-pair');
          if (!proposal) return stop('Phản hồi chưa tách đúng dữ kiện của hai switch. Dùng mẫu để tiếp tục.');
          if (proposal.evidence.length) design = readSwitchPairChat(text, pairKind, checkpoint, proposal.evidence);
          else if (plan.clarifications.length) return stop(plan.clarifications.join('\n'));
        }
      }
      if (!design) return stop('Tách riêng model, hai node, các đường nối và VLAN như mẫu.\n' + switchPairExamples[pairKind]);
      steps.push('validate_design');
      const compiled = compileSwitchPairChat(design, workspace);
      result.progress.switchPairChat = { design, slot: compiled.slot };
      if (!compiled.workspace) return stop(compiled.message);
      steps.push('generate_configuration');
      return { ...result, workspace: compiled.workspace, batch, target: 'device', message: compiled.message,
        progress: { ...result.progress, deviceIdentified: true, localDesign: true, delivery: undefined,
          pendingFrom: undefined, localBaselinePending: false } };
    } catch (error) {
      return stop(error instanceof Error ? error.message : 'Chưa hoàn tất thiết kế hai switch.');
    }
  }
  const startsPanos = requestedPanosHa(text) && !requestedNetworkChat(text) && !capabilityQuestion(text);
  const existingPanos = !separateJob && progress.deviceIdentified ? panosHaChatFromWorkspace(workspace) : undefined;
  const panosFollowup = !startsPanos && (isPanosHaChatFollowup(text) || (narrowing < 0 && progress.pendingFrom && progress.panosHaChat));
  if (startsPanos || (panosFollowup && (existingPanos || progress.panosHaChat))) {
    steps.push('plan_intent');
    const checkpoint = !startsPanos ? existingPanos && !progress.pendingFrom ? { design: existingPanos } : progress.panosHaChat : undefined;
    result.progress.panosHaChat = checkpoint ?? { design: { nodes: {}, links: {}, baseline: {}, rows: [] } };
    const scopeIssue = panosHaChatScopeIssue(text);
    if (scopeIssue) return stop(scopeIssue);
    if (looksLikePanosConsole(text)) return stop('Nhắn “Kiểm tra HA Palo Alto” để đọc console tại chỗ. Ô soạn thiết kế nhận model, địa chỉ và cổng HA.');
    try {
      let design = readPanosHaChat(text, checkpoint);
      if (!design && !localOnly && !input.offline) {
        const user = input.requestMessages.at(-1);
        if (user?.role === 'user' && user.content === text) {
          const context = { ...buildAssistantContext(workspace, emptySwitchBatch(), 'device', text, { hasDeviceTarget: false }), panosHa: true };
          const plan = await requestPlan([user], context);
          const proposal = literalPlan(plan, 'panos-ha');
          if (!proposal) return stop('Phản hồi chưa tách đúng dữ kiện Palo Alto HA. Dùng mẫu để tiếp tục.');
          if (proposal.evidence.length) design = readPanosHaChat(text, checkpoint, proposal.evidence);
          else if (plan.clarifications.length) return stop(plan.clarifications.join('\n'));
        }
      }
      if (!design) return stop('Tách riêng model và firmware, hai node và từng đường HA như mẫu.\n' + panosHaChatExample);
      steps.push('validate_design');
      const compiled = compilePanosHaChat(design, workspace);
      result.progress.panosHaChat = { design, slot: compiled.slot };
      if (!compiled.workspace) return stop(compiled.message);
      steps.push('generate_configuration');
      return { ...result, workspace: compiled.workspace, batch, target: 'device', message: compiled.message,
        progress: { ...result.progress, deviceIdentified: true, localDesign: true, delivery: undefined,
          pendingFrom: undefined, localBaselinePending: false } };
    } catch (error) {
      return stop(error instanceof Error ? error.message : 'Chưa hoàn tất thiết kế Palo Alto HA.');
    }
  }
  const startsSan = requestedSanZoning(text) && !capabilityQuestion(text);
  const priorSan = !startsSan && progress.sanChat &&
    (isSanZoningFollowup(text) || (narrowing < 0 && progress.pendingFrom)) ? progress.sanChat : undefined;
  if (startsSan || priorSan) {
    steps.push('plan_intent');
    const previousWorkspace = priorSan && progress.deviceIdentified ? workspace : undefined;
    const checkpoint = priorSan && previousWorkspace && !progress.pendingFrom
      ? { design: sanChatDesignFromWorkspace(previousWorkspace) } : priorSan;
    result.progress.sanChat = checkpoint ?? { design: { fabrics: {}, aliases: [], zones: [] } };
    const scopeIssue = sanScopeIssue(text);
    if (scopeIssue) return stop(scopeIssue);
    if (looksLikeSanConsole(text)) {
      return stop('Nhập thông số thiết kế SAN trong ô chat. Dùng “Kiểm tra zoning fabric A” để dán kết quả console tại chỗ.');
    }
    try {
      let design = readSanChatTurn(text, checkpoint);
      if (!design && !localOnly && !input.offline) {
        const user = input.requestMessages.at(-1);
        if (user?.role === 'user' && user.content === text) {
          const context = { ...buildAssistantContext(workspace, emptySwitchBatch(), 'device', text, { hasDeviceTarget: false }), sanZoning: true };
          const plan = await requestPlan([user], context);
          const proposal = literalPlan(plan, 'san-zoning');
          if (!proposal) return stop('Phản hồi chưa tách đúng dữ kiện SAN. Dùng mẫu theo từng fabric để tiếp tục.');
          if (proposal.evidence.length) design = readSanChatTurn(text, checkpoint, proposal.evidence);
          else if (plan.clarifications.length) return stop(plan.clarifications.join('\n'));
        }
      }
      if (!design) return stop('Tách riêng model và firmware, mỗi fabric, từng alias và mỗi nhóm zone như mẫu.\n' + sanZoningExample);
      steps.push('validate_design');
      const compiled = compileSanChat(design, previousWorkspace);
      result.progress.sanChat = { design, slot: compiled.slot };
      if (!compiled.workspace) return stop(compiled.message);
      steps.push('generate_configuration');
      return { ...result, workspace: compiled.workspace, batch, target: 'device', message: compiled.message,
        progress: { ...result.progress, deviceIdentified: true, localDesign: true, delivery: undefined,
          pendingFrom: undefined, localBaselinePending: false } };
    } catch (error) {
      return stop(error instanceof Error ? error.message : 'Chưa hoàn tất thiết kế SAN.');
    }
  }
  const startsIpsec = requestedIpsecPair(text);
  const ipsec = !startsIpsec && progress.ipsecPair &&
    (isIpsecPairFollowup(text) || (narrowing < 0 && progress.pendingFrom)) ? progress.ipsecPair : undefined;
  if (startsIpsec || ipsec) {
    steps.push('plan_intent');
    result.progress.ipsecPair = ipsec ?? { draft: { sites: [], flows: [] } };
    if (ipsecPairSensitive(text)) return stop('Chỉ gửi dữ kiện WAN, LAN và chiều policy. Nhập khóa chia sẻ trên console theo từng Phase 1.');
    try {
      let draft = ipsec && /^(?:kiem tra|doi chieu) (?:cau hinh|thiet ke) (?:nay|vpn)[.!?]?$/.test(normalizeRequest(text.trim()))
        ? ipsec.draft : readIpsecPairTurn(text, ipsec);
      if (!draft && !localOnly && !input.offline) {
        const user = input.requestMessages.at(-1);
        if (user?.role === 'user' && user.content === text) {
          const context = { ...buildAssistantContext(workspace, emptySwitchBatch(), 'device', text, { hasDeviceTarget: false }), vpnPair: true };
          const plan = await requestPlan([user], context);
          if (plan.topologyPlan?.kind !== 'ipsec-pair' || plan.topologyPlan.links?.length || plan.topologyPlan.edits?.length ||
              plan.topologyPlan.egress?.length || plan.routingPlan || plan.switchBatchPatch || Object.keys(plan.workspacePatch).length) {
            return stop(plan.clarifications.join('\n') || 'Chưa gắn được yêu cầu VPN với dữ kiện của hai đầu.');
          }
          if (!plan.topologyPlan.evidence.length) return stop(plan.clarifications.join('\n') || 'Cần tên tunnel và hai hostname.');
          draft = readIpsecPairTurn(text, ipsec, plan.topologyPlan.evidence);
          if (!draft && plan.clarifications.length) return stop(plan.clarifications.join('\n'));
        }
      }
      if (!draft) return stop('Chưa đọc được hết yêu cầu VPN. Nêu hai đầu, WAN, LAN và chiều dịch vụ theo mẫu.\n' + ipsecPairExample);
      result.progress.ipsecPair = { draft };
      steps.push('validate_design');
      const { ready, question, ...delivery } = compileIpsecPair(draft);
      if (ready || delivery.previewFiles?.length) steps.push('generate_configuration');
      return { ...result, message: delivery.summary,
        progress: { ...result.progress, ipsecPair: { draft, question }, delivery,
          pendingFrom: ready ? undefined : result.progress.pendingFrom } };
    } catch (error) {
      return stop(error instanceof Error ? error.message : 'Chưa biên dịch được gói VPN hai đầu.');
    }
  }
  const current = progress.deviceIdentified ? workspace.project.device : undefined;
  const resolved = resolveAssistantDevice(turns, current);
  if (capabilityQuestion(turns[0])) {
    if (!resolved.entry) return stop(resolved.question!);
    const caps = assistantCapabilities(resolved.entry);
    result.progress = { deviceIdentified: progress.deviceIdentified, localDesign: progress.localDesign };
    return stop([caps.firmware, 'Baseline: ' + caps.baseline.join(', '), 'Interfaces: ' + (caps.interfaces.join(', ') || 'Xem theo topology'),
      ...(caps.workOrders.length ? ['Tác vụ qua chat: '+caps.workOrders.join(' · ')] : []), 'Topology: ' + ['standalone', ...caps.topologies].join(', '), ...(caps.services.length ? ['Yêu cầu greenfield standalone: ' + caps.services.join(', ')] : []), 'Nguồn theo catalog: ' + caps.sources.slice(0, 2).map(source => source.url).join(' · ')].join('\n'));
  }
  const combined = turns.join(' ');
  const savedNetwork = input.progress.networkChat;
  const checkpoint = !separateJob && narrowing < 0 && savedNetwork?.anchor === input.progress.pendingFrom ? savedNetwork : undefined;
  const finishNetwork = (parsed: ReturnType<typeof groundedNetworkChat>): AssistantTurnResult => {
    const through = scopedMessages.findLast(message => message.role === 'user' && (localOnly || !message.localOnly));
    if (through && result.progress.pendingFrom) {
      result.progress.networkChat = { anchor: result.progress.pendingFrom, through: through.id, draft: parsed.draft,
        ...(!('source' in parsed) && { slot: parsed.slot }) };
    }
    if (!('source' in parsed)) return stop(parsed.message);
    steps.push('validate_design');
    const delivery = followNetwork(parsed.source, '');
    if (delivery.files.some(({ name }) => name.endsWith('.cli')) || delivery.previewFiles?.length) steps.push('generate_configuration');
    return { ...result, message: delivery.summary,
      progress: { ...result.progress, networkChat: delivery.topology ? undefined : result.progress.networkChat,
        ...(delivery.topology && { localBaselinePending: false }),
        delivery, pendingFrom: delivery.topology ? undefined : result.progress.pendingFrom } };
  };
  const receiveNetworkPlan = async (plan: AssistantPlan, { messages, context, publicTurns, resume }: {
    messages: AssistantMessage[];
    context: ReturnType<typeof buildAssistantContext> & { topologyContext?: Record<string, unknown> };
    publicTurns: readonly string[];
    resume?: typeof checkpoint;
  }): Promise<AssistantTurnResult> => {
    const accept = (candidate: AssistantPlan) => {
      const topology = candidate.topologyPlan;
      if (!topology || topology.kind || topology.edits?.length || candidate.routingPlan || candidate.switchBatchPatch || Object.keys(candidate.workspacePatch).length ||
          (!topology.evidence.length && !topology.links?.length && !topology.egress?.length)) {
        return stop(candidate.clarifications.join('\n') || 'Chưa đối chiếu được thiết bị và link từ mô tả. Hãy ghi hostname và cổng ở mỗi đầu link.');
      }
      const parsed = groundedNetworkChat(publicTurns, topology, resume);
      if ('source' in parsed && !topology.egress?.length && candidate.clarifications.length) return stop(candidate.clarifications.join('\n'));
      return finishNetwork(parsed);
    };
    try { return accept(plan); }
    catch (error) {
      if (!(error instanceof TopologyEvidenceError) || plan.clarifications.length) throw error;
      // Retry with the same permitted inputs. The previous proposal and local validation details stay in the browser.
      const retryContext = { ...context, topologyContext: { ...context.topologyContext, retryEvidence: true } };
      return accept(await requestPlan(messages, retryContext));
    }
  };
  if (checkpoint || requestedNetworkChat(combined)) {
    result.progress.networkChat = checkpoint;
    steps.push('plan_intent');
    try {
      const accepted = checkpoint ? scopedMessages.findIndex(m => m.role === 'user' && m.id === checkpoint.through) : -1;
      if (checkpoint && accepted < 0) return stop('Không còn mốc tin nhắn nối với bản nháp topology đã lưu. Hãy mở lại cuộc trò chuyện chứa yêu cầu.');
      const inputs = scopedMessages.slice(accepted + 1);
      const userTurns = checkpoint ? inputs.filter(m => m.role === 'user' && (localOnly || !m.localOnly)).map(m => m.content) : turns;
      const natAnswer = checkpoint?.slot?.kind === 'policy-nat' && userTurns.length === 1 && networkNatReply(userTurns[0]) !== undefined;
      const scopeIssue = natAnswer ? undefined : networkChatScopeIssue(userTurns.join(' '));
      if (scopeIssue) return stop(scopeIssue);
      const parsed = localNetworkChat(userTurns, checkpoint);
      if (parsed) return finishNetwork(parsed);
      if (input.offline || localOnly) {
        return stop(checkpoint ? 'Bản nháp đã giữ các dữ kiện trước. Ghi thêm hostname, VLAN hoặc mã link cho phần cần cập nhật.'
          : 'Mô tả hostname, model, firmware và từng link trên các câu riêng hoặc dùng mẫu Topology.');
      }
      const messages = inputs.filter(message => !message.localOnly);
      if (messages.at(-1)?.content !== text || containsConfigurationText(messages.map(message => message.content))) {
        return stop('Hãy dùng mẫu Topology trên máy cho nội dung có CLI hoặc thông tin truy cập.');
      }
      const publicTurns = (checkpoint ? userTurns : requestedTurns).filter(turn => !localTexts.has(turn));
      const context = { ...buildAssistantContext(workspace, emptySwitchBatch(), 'device', text, {
        priorUserMessages: publicTurns.slice(0, -1), hasDeviceTarget: false,
      }), ...(checkpoint && { topologyContext: { nodes: checkpoint.draft.nodes.map(({ hostname }) => hostname), awaiting: checkpoint.slot } }) };
      return await receiveNetworkPlan(await requestPlan(messages, context), { messages, context, publicTurns, resume: checkpoint });
    } catch (error) {
      return stop(error instanceof Error ? error.message : 'Chưa biên dịch được topology.');
    }
  }
  const requestedTopology = resolved.entry && resolveAssistantTopology(turns, resolved.entry);
  if (requestedTopology?.question) return stop(requestedTopology.question);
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
  const routing = requestedRoutingProtocol(combined);
  const unsupported = unsupportedAssistantFeatures(routing ? combined.replace(/\bvrf\b/gi, ' ') : combined)
    .filter(feature => (!vniRequest || feature !== 'VXLAN/EVPN') && (!routing || feature !== routingFeatureLabels[routing]));
  if (unsupported.length) return stop('Lượt này chưa thể biên dịch ' + unsupported.join(', ') +
    '. Với FortiOS 7.6.7 vật lý standalone, dùng mẫu Route và policy, SD-WAN hoặc VPN IKEv2 theo phạm vi. Để tạo riêng phần còn lại, nhắn “Chỉ …” kèm yêu cầu và thiết bị.');
  if (routing) {
    const hold = routingLanguageHold(combined);
    if (hold) return stop(hold);
    if (!resolved.entry) return stop(resolved.question!);
    const adapterIssue = routingAdapterIssue(routing, resolved.entry);
    if (adapterIssue) return stop(adapterIssue);
    if (scope === 'switch-batch' || (requestedTopology?.kind && requestedTopology.kind !== 'standalone') ||
        (current && sameDeviceTarget(current, resolved.entry) && workspace.project.deployment)) {
      return stop('Luồng routing này yêu cầu một thiết bị standalone.');
    }
  }
  let batchRange: ReturnType<typeof readAssistantBatchRange>;
  let declaredCount: ReturnType<typeof declaredSwitchBatchCount>;
  let rangeTemplate: SwitchBatchTemplate | undefined;
  let rangeEntry: DeviceCatalogEntry | undefined;
  if ((scope ?? target) === 'switch-batch' && !localOnly) {
    try {
      const managementReply = input.lastQuestion?.startsWith('Bạn muốn gán dải IP vào VLAN quản trị nào?') && /^(\d{1,4})[.!]?$/.exec(text.trim());
      batchRange = readAssistantBatchRange(managementReply ? [...turns.slice(0, -1), 'VLAN quản trị ' + managementReply[1]] : turns);
      if (!batchRange) declaredCount = declaredSwitchBatchCount(turns);
    } catch (error) { return stop((error as Error).message); }
    if (declaredCount !== undefined && (declaredCount < 1 || declaredCount > batchDeviceLimit)) return stop(`Một đợt nhận từ 1 đến ${batchDeviceLimit} switch.`);
    if (batchRange) {
      const range = batchRange;
      rangeTemplate = range.templateName ? batch.templates.find(({ name }) => name.toLowerCase() === range.templateName!.toLowerCase())
        : batch.templates.length === 1 ? batch.templates[0] : undefined;
      if (!range.templateName && batch.templates.length > 1) return stop('Đợt đang có nhiều mẫu. Bạn cho biết tên mẫu cho dải hostname này nhé.');
      const rangeTarget = resolveAssistantDevice(turns, rangeTemplate?.workspace.project.device);
      if (!rangeTarget.entry) return stop(rangeTarget.question!);
      if (!batchSwitchCatalog.includes(rangeTarget.entry)) return stop('Chọn model switch Ethernet standalone trong catalog cho đợt cấu hình.');
      rangeEntry = rangeTarget.entry;
      if (range.devices.some(row => row.managementCidr) && !range.managementVlanId && !rangeTemplate?.managementVlanId) {
        return stop('Bạn muốn gán dải IP vào VLAN quản trị nào? Ví dụ VLAN quản trị 99.');
      }
      const requestedHosts = new Set(range.devices.map(({ hostname }) => hostname.toLowerCase()));
      const existingHost = batch.devices.find(row => row.templateId !== rangeTemplate?.id && requestedHosts.has(row.hostname.toLowerCase()));
      if (existingHost) return stop(`Hostname ${existingHost.hostname} đã thuộc một mẫu khác. Hãy chọn đúng mẫu hoặc dải hostname cần tạo.`);
    }
  }
  const canUseLocal = !routing && (localOnly || (scope !== 'switch-batch' && (target === 'device' || scope === 'device' || vniRequest || /(?:fortigate|\bfg-\d)/i.test(text))));
  steps.push('resolve_baseline', 'plan_intent');
  let plan = batchRange ? localBatchRangePlan(batchRange, workspace, rangeTemplate)
    : canUseLocal ? localFortiGatePlan(turns, workspace, progress.deviceIdentified, input.lastQuestion) : undefined;
  if (canUseLocal && !plan && !localOnly) {
    plan = (vniRequest && localNexusVniPlan(vniRequest, workspace, progress.deviceIdentified, input.lastQuestion)) ??
      localStackIntent(requestedTopology?.kind, turns, workspace, progress.deviceIdentified, input.lastQuestion) ??
      localSwitchIntent(turns, workspace, progress.deviceIdentified, input.lastQuestion) ??
      localCatalogBaselinePlan(turns, workspace, progress.deviceIdentified, input.lastQuestion);
  }
  if (!routing && !plan && turns.length > 1 && /^(?:tạo |cấu hình |baseline )?(?:baseline )?(?:FortiGate|FG-)/i.test(text)) {
    const fresh = localFortiGatePlan([text], workspace, false);
    if (fresh && !fresh.clarifications.length) plan = fresh;
  }
  let online = !plan;
  if (!plan) {
    if (localOnly) return stop('Baseline vừa nhập dành cho FortiGate. Cho biết model FortiGate, firmware và hostname để xử lý trên máy.');
    if (input.offline) return stop('Yêu cầu này cần trợ lý trực tuyến hoặc thêm dữ liệu thiết kế. Bản offline hỗ trợ baseline theo catalog, VLAN FortiGate và VLAN, access, trunk, LACP trên switch standalone tương thích.');
    let messages = scopedMessages.filter(message => !message.localOnly);
    if (localTexts.has(text) || messages.at(-1)?.content !== text) return stop('Yêu cầu có nguồn cục bộ. Hãy dùng trình xử lý tệp trên máy.');
    const publicTurns = requestedTurns.filter(turn => !localTexts.has(turn));
    if (retainedIdentity) {
      messages = [{ ...messages[0], content: retainedIdentity + '\n' + messages[0].content }, ...messages.slice(1)];
      publicTurns.unshift(retainedIdentity);
    }
    const context = buildAssistantContext(workspace, progress.localDesign ? emptySwitchBatch() : batch, scope ?? target, text, {
      priorUserMessages: publicTurns.slice(0, -1), hasDeviceTarget: progress.deviceIdentified && !progress.localDesign,
      batchAllocation: batchRange && { count: batchRange.devices.length, templateName: batchRange.templateName ?? rangeTemplate?.name,
        managementVlanId: batchRange.managementVlanId ?? rangeTemplate?.managementVlanId },
    });
    if (progress.localDesign) context.contextOmissions.push('currentDesign', 'switchBatch');
    if (containsConfigurationText(messages.map(message => message.content)) || containsConfigurationText(context.currentDesign) ||
        containsConfigurationText(context.switchBatch)) return stop('Mô tả hoặc bản nháp có thông tin truy cập hoặc CLI. Hãy bỏ dữ liệu nhạy cảm hoặc dùng luồng nhập tệp trên máy.');
    plan = await requestPlan(messages, context);
    if (plan.topologyPlan && !plan.topologyPlan.kind) {
      const scopeIssue = networkChatScopeIssue(combined);
      if (scopeIssue) return stop(scopeIssue);
      if (scope === 'switch-batch' || routing) return stop('Yêu cầu có thêm phạm vi ngoài topology VLAN và link. Nêu riêng phần cần cấu hình để đối chiếu đầy đủ.');
      try { return await receiveNetworkPlan(plan, { messages, context, publicTurns }); }
      catch (error) { return stop(error instanceof Error ? error.message : 'Chưa đối chiếu được topology nhiều thiết bị.'); }
    }
    const fortiHa = resolved.entry?.fortios && (requestedTopology?.kind === 'fortigate-ha' || plan.workspacePatch.deployment?.kind === 'fortigate-ha');
    if (fortiHa && !plan.clarifications.length && plan.topologyPlan?.kind !== 'fortigate-ha' &&
        /\bvlan\s+(?:tu\s+)?\d{1,4}\s*(?:[-–]|den|toi)\s*\d{1,4}\b|\{(?:id|vid)(?::0[2-4])?\}/i.test(normalizeRequest(combined))) {
      return stop('Chưa đối chiếu được toàn bộ dải VLAN. Hãy giữ rõ dải ID, mẫu tên và CIDR gateway trong mô tả HA.');
    }
    if (plan.topologyPlan?.kind === 'fortigate-ha' && !plan.clarifications.length) {
      if (!resolved.entry?.fortios || scope === 'switch-batch' || routing || plan.routingPlan || plan.switchBatchPatch || Object.keys(plan.workspacePatch).length) {
        return stop('Cần chỉ rõ một cặp FortiGate cùng model và release để tạo thiết kế HA.');
      }
      try {
        const compiled = groundedFortiHaPlan(publicTurns, plan.topologyPlan.evidence, workspace, progress.deviceIdentified);
        if (!compiled || (!compiled.clarifications.length && compiled.workspacePatch.deployment?.kind !== 'fortigate-ha')) {
          return stop('Chưa ánh xạ được thiết kế HA. Hãy ghi riêng cổng heartbeat, cổng LACP và các VLAN hoặc mẫu gateway.');
        }
        plan = compiled;
        online = false;
      } catch (error) { return stop(error instanceof Error ? error.message : 'Chưa đối chiếu được thiết kế FortiGate HA.'); }
    }
  }
  if (plan.clarifications.length) return stop(plan.clarifications.join('\n'));
  if (plan.topologyPlan) return stop('Nêu rõ yêu cầu tạo topology và các thiết bị cần kết nối.');
  if (batchRange && rangeEntry) {
    try { plan = applyBatchRangeToPlan(plan, batchRange, rangeEntry, rangeTemplate); }
    catch (error) { return stop((error as Error).message); }
  } else if (declaredCount !== undefined && plan.switchBatchPatch) {
    const distinct = new Set(plan.switchBatchPatch.devices?.map(({ hostname }) => hostname.toLowerCase())).size;
    if (distinct !== declaredCount) return stop(`Bạn giao ${declaredCount} switch, thiết kế mới có ${distinct} hostname. Hãy nêu đủ hostname hoặc dải hostname cần tạo.`);
  }
  if (routing || plan.routingPlan) {
    if (!routing || !resolved.entry || !plan.routingPlan || plan.switchBatchPatch || Object.keys(plan.workspacePatch).length) {
      return stop('Chưa nhận được bộ thông số có thể đối chiếu cho yêu cầu routing. Hãy nêu giao thức, thiết bị và các vai trò cần thiết lập.');
    }
    steps.push('validate_design');
    try {
      const delivery = compileRoutingPlan(plan.routingPlan, routing, requestedTurns.filter(turn => !localTexts.has(turn)),
        resolved.entry, progress.deviceIdentified ? workspace : undefined);
      const configured = delivery.files.some(({ name }) => name.endsWith('.cli'));
      if (configured || delivery.previewFiles?.length) steps.push('generate_configuration');
      return { ...result, message: delivery.summary,
        progress: { ...result.progress, delivery, pendingFrom: configured ? undefined : result.progress.pendingFrom } };
    } catch (error) { return stop(error instanceof Error ? error.message : 'Chưa biên dịch được yêu cầu routing.'); }
  }
  const templateName = plan.switchBatchPatch?.template?.name;
  const template = templateName ? batch.templates.find(item => item.name.toLowerCase() === templateName.toLowerCase())
    : batch.templates.length === 1 ? batch.templates[0] : undefined;
  steps.push('validate_design');
  const mismatch = checkPlanTarget(plan, turns, current, target, template?.workspace.project.device);
  if (mismatch) return stop(mismatch);
  const expectedHostname = !plan.switchBatchPatch && Object.keys(plan.workspacePatch).length ? requestedAssistantHostname(turns) : undefined;
  if (expectedHostname) {
    const proposed = plan.workspacePatch.device?.hostname;
    if (proposed && proposed.toLowerCase() !== expectedHostname.toLowerCase()) {
      return stop('Yêu cầu ghi hostname ' + expectedHostname + ', nhưng bản thiết kế trả về dùng ' + proposed + '. Hãy xác nhận hostname cần cấu hình.');
    }
    plan.workspacePatch.device = { ...plan.workspacePatch.device, hostname: expectedHostname };
  }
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
  const checkFacts = () => {
    if (!online) return;
    // For a verified range, the browser produced every hostname/IP pair above.
    const facts = batchRange && plan!.switchBatchPatch ? { ...plan!, switchBatchPatch: { ...plan!.switchBatchPatch, devices: undefined } } : plan!;
    return checkAssistantDesignFacts(facts, turns, workspace, batch, progress.deviceIdentified) ??
      checkAssistantNetworkIntent(facts, turns, workspace, progress.deviceIdentified, batch, rangeEntry ?? resolved.entry);
  };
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
