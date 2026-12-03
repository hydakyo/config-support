import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { notifyAssistantLogout } from './assistantSession.ts';
import { strToU8, zipSync, unzipSync } from 'fflate';
import { parseAssistantBaselineInput } from './assistantBaselineInput';
import { readAssistantAttachment, type AssistantAttachment } from './assistantAttachments';
import { AssistantDiagramPreview, prepareAssistantDiagram, readDiagramWithDeepSeek, type DiagramDraft } from './AssistantDiagramPreview';
import { diagramTopologyRequest } from './assistantDiagram';
import { requestedNetworkChat } from './assistantNetworkChat';
import { looksLikeConfiguration, looksLikePanosConsole, looksLikeSanConsole } from './assistantPlanValidation';
import { runLocalWorkOrder, runLocalConversationTurn, deliverTopologyAmendment, holdTopologyAmendment, changeExample,
  type LocalWorkResult } from './assistantWorkOrder';
import { assistantNetworkExample, assistantNetworkHaExample, networkHaConsoleRead } from './assistantNetwork';
import { readEgressEditAnswer } from './assistantNetworkEgress';
import { runAssistantTrafficTurn } from './assistantTrafficQuery';
import { prepareNetworkVerification, type NetworkVerification } from './assistantNetworkVerification';
import { ipsecVerificationSummary, prepareIpsecVerification, type IpsecVerification } from './assistantIpsecVerification';
import type { NetworkRepairPackage } from './assistantNetworkRepair';
import { assistantBranchExample, assistantNetworkHaLacpExample, readNetworkIntent } from './assistantNetworkInput';
import { fortiSdwanExample, fortiVpnExample } from './assistantFortiWan';
import { ipsecPairExample, ipsecPairSensitive, isIpsecPairFollowup, requestedIpsecPair } from './assistantIpsecPairIntent';
import { isSanZoningFollowup, requestedSanZoning, sanZoningExample, type SanSide } from './assistantSanIntent';
import { requestedSanReview, reviewSanChat } from './assistantSanReview';
import { sanChatHostnames } from './assistantSanWorkflow';
import { isPanosHaChatFollowup, panosHaChatExample, requestedPanosHa } from './assistantPanosHaIntent';
import { requestedPanosHaReview, reviewPanosHaChat } from './assistantPanosHaReview';
import { panosHaChatHostnames } from './assistantPanosHaWorkflow';
import { isSwitchPairFollowup, requestedSwitchPair, switchPairExamples, switchPairName } from './assistantSwitchPairIntent';
import { requestedSwitchPairReview, reviewSwitchPairChat } from './assistantSwitchPairReview';
import { isSwitchPairDeployment, switchPairSetupFiles } from './assistantSwitchPairWorkflow';
import { isSanDevice, sanFabricFilePrefix, sanFabricSides, sanFileName, type SanCommandSet } from './platforms/san';
import { routingExamples } from './assistantRoutingIntent';
import { requestedRoutingProtocol } from './assistantRoutingPlanner';
import { fortiServiceExample } from './assistantFortiServices';
import { interpretAssistantTrafficRequest, interpretTopologyAmendment, requestedTopologyAmendment, runAssistantDesignTurn } from './assistantEngineer';
import App, { initialProject } from './App';
import { AssistantObservationContext, type AssistantObservation } from './assistantObservation';
import { normalizeRequest, requestedScope } from './assistantIntent';
import { assistantJobBoundary, pendingAssistantMessages, requestedAssistantHostname, requestedConversationHost } from './assistantConversation';
import CliPreview, { type CliPreviewFile } from './CliPreview';
import ResizableWorkspace from './ResizableWorkspace';
import type { AssistantMessage } from './assistantContract';
import { assistantHasBlockingErrors, assistantHasReviewGates } from './assistantPatch';
import { readWorkspaceDraft, serializeWorkspaceDraft, type WorkspaceDraft } from './draft';
import { evaluateWorkspace } from './evaluateWorkspace';
import type { Issue } from './model';
import type { Generation } from './generate';
import { readAssistantStore, removeAssistantSession, saveAssistantSession, setActiveAssistantSession,
  type AssistantSessionRecord, type AssistantProgress } from './assistantStore';
import { batchFactoryGroups, batchSelectionResults, confirmBatchFactory, effectiveBatchWorkspace, emptySwitchBatch, evaluateBatchDevice, recordDeviceEdit,
  type BatchDeviceResult, type SwitchBatchWorkspace } from './switchFleet';
import { readSwitchBatchDraft, serializeSwitchBatchDraft } from './switchFleetDraft';
import { exportSwitchBatch } from './switchFleetExport';
import './assistant.css';

type Target = 'device' | 'switch-batch';
type TopologyObservation = NonNullable<ReturnType<typeof networkHaConsoleRead>>;
type ReadOnlyCli = { title: string; commands: readonly string[]; detail: string };
type LocalReviewResult = { message: string; workspace?: WorkspaceDraft; error?: string };
type LocalReviewCapture = ReadOnlyCli & { maxLength: number; read: (text: string) => LocalReviewResult | { capture: LocalReviewCapture } };
type ConversationState = {
  id: string; messages: AssistantMessage[]; workspace: WorkspaceDraft;
  batch: SwitchBatchWorkspace; target: Target; progress: AssistantProgress;
};
type Props = {
  fromEditor?: Target;
  workspace: WorkspaceDraft;
  setWorkspace: Dispatch<SetStateAction<WorkspaceDraft>>;
  batch: SwitchBatchWorkspace;
  setBatch: Dispatch<SetStateAction<SwitchBatchWorkspace>>;
  onOpenWizard: () => void;
  onOpenBatch: () => void;
};

const storageErrorText = 'Không mở được vùng lưu cục bộ. Chat và bản nháp chưa được lưu trên máy.';
function issueText(issues: Issue[], count = 4) {
  return issues.filter((issue) => issue.severity === 'error' && assistantHasBlockingErrors([issue]))
    .slice(0, count).map(({ message }) => message);
}

function hasUserDesign(workspace: WorkspaceDraft) {
  return serializeWorkspaceDraft(workspace) !== serializeWorkspaceDraft({ project: initialProject, values: {} });
}

function restoredProgress(record: AssistantSessionRecord, workspace: WorkspaceDraft): AssistantProgress {
  return record.progress ?? { deviceIdentified: hasUserDesign(workspace) };
}

function localId() { return crypto.randomUUID(); }

function newAssistantWorkspace(): WorkspaceDraft {
  return { project: structuredClone(initialProject), values: {} };
}

function deliveryOrder(delivery?: LocalWorkResult) {
  return delivery?.routingReview ?? delivery?.routingOrder ?? delivery?.serviceOrder ?? delivery?.continuation;
}

function topologyHostnames(progress?: AssistantProgress) {
  if (progress?.ipsecPair?.draft.hosts) return progress.ipsecPair.draft.hosts;
  if (progress?.sanChat) return sanChatHostnames(progress.sanChat.design);
  if (progress?.panosHaChat) return panosHaChatHostnames(progress.panosHaChat.design);
  if (progress?.switchPairChat) return Object.values(progress.switchPairChat.design.names).filter((host): host is string => Boolean(host));
  if (progress?.networkChat && progress.networkChat.anchor === progress.pendingFrom) return progress.networkChat.draft.nodes.map(node => node.hostname);
  const source = progress?.delivery?.topology;
  if (!source) return [];
  try { return readNetworkIntent(source).nodes.map(node => node.hostname); }
  catch { return []; }
}

function conversationHostnames(record: AssistantSessionRecord) {
  const { progress } = record;
  const topology = topologyHostnames(progress);
  if (topology.length) return topology;
  const pending = pendingAssistantMessages(record.messages, progress?.pendingFrom).filter(({ role }) => role === 'user');
  const order = deliveryOrder(progress?.delivery);
  const named = requestedAssistantHostname(pending.map(({ content }) => content)) ?? progress?.delivery?.verification?.device.hostname ??
    (order ? requestedAssistantHostname([order]) : undefined);
  if (named) return [named];
  if (record.target !== 'device' || !progress?.deviceIdentified) return [];
  try { return [readWorkspaceDraft(record.workspaceDraft).project.device.hostname]; }
  catch { return []; }
}

function freshRecord(workspace: WorkspaceDraft, batch: SwitchBatchWorkspace, target: Target = 'device'): AssistantSessionRecord {
  const now = Date.now();
  return { id: localId(), title: 'Cuộc trò chuyện mới', createdAt: now, updatedAt: now, messages: [],
    workspaceDraft: serializeWorkspaceDraft(workspace), batchDraft: serializeSwitchBatchDraft(batch), target };
}

function configsFor(generation: Generation): CliPreviewFile[] {
  const exportable = new Set(generation.files.map(({ name }) => name));
  const byName = new Map<string, CliPreviewFile>(generation.previewBlocks.map((block) => [block.file, {
    ...block, exportable: exportable.has(block.file),
  }]));
  for (const { name, text, title, detail } of generation.files) {
    if (!name.endsWith('.cli')) continue;
    const planned = byName.get(name);
    byName.set(name, { file: name, title: title ?? planned?.title ?? name, cli: text, detail: detail ?? planned?.detail,
      steps: planned && planned.cli === text ? planned.steps : undefined, exportable: true });
  }
  return [...byName.values()].sort((a, b) => a.file.localeCompare(b.file));
}

function batchConfigs(result?: BatchDeviceResult): CliPreviewFile[] {
  return result ? configsFor(result.result) : [];
}

function downloadZip(bytes: Uint8Array, name: string) {
  const payload = bytes.slice().buffer as ArrayBuffer;
  const href = URL.createObjectURL(new Blob([payload], { type: 'application/zip' }));
  const link = document.createElement('a'); link.href = href; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1200);
}

export default function AssistantView({ fromEditor, workspace, setWorkspace, batch, setBatch, onOpenWizard, onOpenBatch }: Props) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [sessions, setSessions] = useState<AssistantSessionRecord[]>([]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [activeId, setActiveId] = useState('');
  const [target, setTarget] = useState<Target>('device');
  const [progress, setProgress] = useState<AssistantProgress>({ deviceIdentified: false });
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const [changingSession, setChangingSession] = useState(false);
  const [readingFiles, setReadingFiles] = useState(false);
  const [attachments, setAttachments] = useState<AssistantAttachment[]>([]);
  const [diagram, setDiagram] = useState<DiagramDraft>();
  const [fileProblem, setFileProblem] = useState(false);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const diagramPicker = useRef<HTMLInputElement>(null);
  const [savingReadback, setSavingReadback] = useState(false);
  const busy = pending || changingSession || readingFiles || savingReadback;
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [repair, setRepair] = useState<NetworkRepairPackage>();
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [review, setReview] = useState<{ revision: number; issue?: Issue }>();
  const [localReadOnly, setLocalReadOnly] = useState<ReadOnlyCli>();
  const [sanPreviewSide, setSanPreviewSide] = useState<SanSide | ''>('');
  const [observation, setObservation] = useState<AssistantObservation | TopologyObservation | NetworkVerification | IpsecVerification>();
  const topologyObservation = observation && 'host' in observation ? observation : undefined;
  const verificationObservation = observation && 'verify' in observation ? observation : undefined;
  const consolePreview = verificationObservation ? { title: verificationObservation.title, commands: verificationObservation.commands,
    detail: 'Chạy cả nhóm lệnh trên đúng console rồi dán kết quả gồm prompt đầu và prompt cuối.' }
    : topologyObservation ? { title: `Lệnh đọc FGCP · ${topologyObservation.host}`, commands: topologyObservation.commands,
      detail: topologyObservation.phase === 'primary' ? 'Chạy cả nhóm lệnh từ console Primary khi cụm đã in-sync.'
        : 'Chạy cả nhóm lệnh trên console riêng của node trước khi ghép cụm.' }
    : observation && 'read' in observation && observation.commands
      ? { title: observation.label, commands: observation.commands, detail: observation.detail }
      : localReadOnly;
  const [consoleInput, setConsoleInput] = useState('');
  const [consoleStatus, setConsoleStatus] = useState('');
  const [exportState, setExportState] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const messageList = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const persist = useCallback(async (id: string, nextMessages: AssistantMessage[], nextWorkspace: WorkspaceDraft,
    nextBatch: SwitchBatchWorkspace, nextTarget: Target, nextProgress: AssistantProgress, isActive = true) => {
    const previous = sessionsRef.current.find((session) => session.id === id);
    const firstUserText = nextMessages.find(({ role }) => role === 'user')?.content.trim();
    const title = firstUserText ? firstUserText.slice(0, 48) : previous?.title ?? 'Cuộc trò chuyện mới';
    const pins = new Set([nextProgress.pendingFrom, nextProgress.networkChat?.through].filter(Boolean));
    const pinned = nextMessages.filter(message => pins.has(message.id));
    const recent = nextMessages.filter(message => !pins.has(message.id)).slice(pinned.length - 40);
    const keep = new Set([...pinned, ...recent].map(message => message.id));
    const savedMessages = nextMessages.filter(message => keep.has(message.id));
    const record: AssistantSessionRecord = { id, title, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now(),
      messages: savedMessages, workspaceDraft: serializeWorkspaceDraft(nextWorkspace),
      batchDraft: serializeSwitchBatchDraft(nextBatch), target: nextTarget, progress: nextProgress };
    try {
      await saveAssistantSession(record, isActive);
      setSessions((items) => [record, ...items.filter((item) => item.id !== id)].sort((a, b) => b.updatedAt - a.updatedAt));
      setStorageError('');
      return record;
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : storageErrorText);
    }
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const saved = await readAssistantStore();
        if (!live) return;
        const chosen = saved.sessions.find(({ id }) => id === saved.activeId) ?? saved.sessions[0];
        if (chosen) {
          setSessions(saved.sessions); setActiveId(chosen.id); setMessages(chosen.messages); setTarget(fromEditor ?? chosen.target ?? 'device');
          try {
            const restored = readWorkspaceDraft(chosen.workspaceDraft);
            const resume = restoredProgress(chosen, restored);
            const editorChanged = fromEditor && (serializeWorkspaceDraft(workspace) !== chosen.workspaceDraft || serializeSwitchBatchDraft(batch) !== chosen.batchDraft);
            if (!fromEditor) setWorkspace(restored);
            setProgress(editorChanged ? { deviceIdentified: hasUserDesign(workspace) } : resume);
          } catch { setStorageError('Bản nháp cũ chưa đọc được; bắt đầu từ thiết bị mặc định.'); }
          try { if (!fromEditor) setBatch(readSwitchBatchDraft(chosen.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
          await setActiveAssistantSession(chosen.id);
        } else {
          const record = freshRecord(workspace, batch);
          setSessions([record]); setActiveId(record.id); setTarget(fromEditor ?? record.target); setProgress({ deviceIdentified: hasUserDesign(workspace) });
          await saveAssistantSession(record, true);
        }
      } catch (error) {
        if (live) setStorageError(error instanceof Error ? error.message : storageErrorText);
      } finally {
        if (live) setStorageReady(true);
      }
    })();
    return () => { live = false; };
    // Initial read must happen once; it restores the draft into the shared editor state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!storageReady || !activeId || pending || savingReadback) return;
    const timer = setTimeout(() => { void persist(activeId, messages, workspace, batch, target, progress); }, 450);
    return () => clearTimeout(timer);
  }, [activeId, batch, messages, persist, pending, savingReadback, storageReady, target, progress, workspace]);

  useEffect(() => { setSelectedFile(''); setSanPreviewSide(''); }, [target, selectedBatchId, activeId]);

  useEffect(() => {
    const element = messageList.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, pending]);

  const evaluation = useMemo(() => evaluateWorkspace(workspace), [workspace]);
  const singleConfigs = useMemo(() => configsFor(evaluation.result), [evaluation.result]);
  const isSanDesign = target === 'device' && isSanDevice(evaluation.result.device);
  const isPanosHa = target === 'device' && workspace.project.deployment?.kind === 'panos-ha';
  const switchPair = target === 'device' && isSwitchPairDeployment(workspace.project.deployment) ? workspace.project.deployment : undefined;
  const sanSides = isSanDesign ? sanFabricSides(workspace.project.platform) : [];
  const singleBlocked = assistantHasBlockingErrors(evaluation.result.issues);
  const batchActive = batch.devices.find(({ id }) => id === selectedBatchId) ?? batch.devices.find(({ selected }) => selected) ?? batch.devices[0];
  const batchTemplate = batchActive && batch.templates.find(({ id }) => id === batchActive.templateId);
  const batchResults = useMemo(() => {
    const results = new Map<string, BatchDeviceResult>();
    for (const row of batch.devices) {
      const template = batch.templates.find(item => item.id === row.templateId);
      if (template) results.set(row.id, evaluateBatchDevice(template, row));
    }
    return batchSelectionResults(batch, results);
  }, [batch]);
  const batchResult = batchActive && batchResults.get(batchActive.id);
  const batchPreviewFiles = useMemo(() => batchConfigs(batchResult), [batchResult]);
  const batchBlocked = Boolean(batchResult && assistantHasBlockingErrors(batchResult.result.issues));
  const batchPending = Boolean(batchResult && batchResult.status === 'pending');
  const batchWorkspace = review && batchActive && batchTemplate && effectiveBatchWorkspace(batchTemplate, batchActive);
  const hasDesign = target === 'device' ? progress.deviceIdentified : batch.templates.length > 0;
  const delivery = progress.delivery;
  const showDesign = hasDesign && !delivery && !progress.pendingFrom && !pending;
  const canReview = showDesign && (target === 'device' || Boolean(batchResult));
  const showReview = canReview && Boolean(review);
  const activeIssues = target === 'device' ? evaluation.result.issues : batchResult?.result.issues ?? [];
  const selectedTargetName = target === 'device' ? `${evaluation.result.device?.product ?? workspace.project.device.model} · ${workspace.project.device.version}`
    : `${batch.devices.length} switch · ${batch.templates.length} mẫu`;

  async function changeSession(action: () => Promise<void>) {
    setChangingSession(true); setAttachments([]); setDiagram(undefined); setFileProblem(false);
    closeReview();
    try { await action(); }
    finally { setChangingSession(false); }
  }

  async function switchSession(id: string) {
    if (!id || id === activeId) return;
    if (activeId) await persist(activeId, messages, workspace, batch, target, progress);
    const record = sessions.find((item) => item.id === id);
    if (!record) return;
    setActiveId(id); setMessages(record.messages); setTarget(record.target ?? 'device');
    try { const restored = readWorkspaceDraft(record.workspaceDraft); setWorkspace(restored); setProgress(restoredProgress(record, restored)); } catch { setStorageError('Bản nháp cuộc trò chuyện này chưa đọc được.'); }
    try { setBatch(readSwitchBatchDraft(record.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
    setRequestError(''); setInput(''); setExportState(''); setSelectedFile(''); setSelectedBatchId('');
    await setActiveAssistantSession(id).catch(() => setStorageError(storageErrorText));
  }

  async function createConversation() {
    if (activeId) await persist(activeId, messages, workspace, batch, target, progress);
    const cleared = newAssistantWorkspace();
    const record = freshRecord(cleared, emptySwitchBatch());
    setSessions((items) => [record, ...items]); setActiveId(record.id); setMessages([]); setTarget('device'); setProgress({ deviceIdentified: false });
    setWorkspace(cleared); setBatch(emptySwitchBatch());
    setRequestError(''); setInput(''); setExportState(''); setSelectedFile(''); setSelectedBatchId('');
    await saveAssistantSession(record, true).catch(() => setStorageError(storageErrorText));
  }

  async function removeConversation() {
    if (!activeId) return;
    setRequestError(''); setInput(''); setExportState(''); setSelectedFile(''); setSelectedBatchId('');
    const remaining = sessions.filter(({ id }) => id !== activeId);
    await removeAssistantSession(activeId).catch(() => setStorageError(storageErrorText));
    if (remaining[0]) {
      const record = remaining[0];
      setSessions(remaining); setActiveId(record.id); setMessages(record.messages); setTarget(record.target ?? 'device');
      try { const restored = readWorkspaceDraft(record.workspaceDraft); setWorkspace(restored); setProgress(restoredProgress(record, restored)); } catch { setStorageError('Bản nháp cuộc trò chuyện này chưa đọc được.'); }
      try { setBatch(readSwitchBatchDraft(record.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
      await setActiveAssistantSession(record.id).catch(() => setStorageError(storageErrorText));
    } else {
      const record = freshRecord({ project: structuredClone(initialProject), values: {} }, emptySwitchBatch());
      setSessions([record]); setActiveId(record.id); setMessages([]); setTarget(record.target); setProgress({ deviceIdentified: false });
      setWorkspace({ project: structuredClone(initialProject), values: {} }); setBatch(emptySwitchBatch());
      await saveAssistantSession(record, true).catch(() => setStorageError(storageErrorText));
    }
  }

  async function openWizard() {
    if (activeId) await persist(activeId, messages, workspace, batch, target, progress);
    onOpenWizard();
  }

  async function openBatch() {
    if (activeId) await persist(activeId, messages, workspace, batch, target, progress);
    onOpenBatch();
  }

  async function attachFiles(files: File[]) {
    if (!files.length) return;
    setRepair(undefined);
    setReadingFiles(true); setRequestError(''); setFileProblem(false);
    try {
      const names = new Set(files.map(file => file.name));
      if (names.size !== files.length) throw Error('Hai tệp có cùng tên.');
      const remaining = attachments.filter(file => !names.has(file.name));
      if (remaining.length + files.length > 8) throw Error('Một yêu cầu nhận tối đa tám tệp. Gỡ tệp cũ trước khi tiếp tục.');
      const loaded = await Promise.all(files.map(readAssistantAttachment));
      setAttachments([...remaining,...loaded]);
      setProgress(p => ({ ...p, delivery: { ...p.delivery, title: 'Tệp vừa thay đổi', files: [],
        previewFiles: undefined, factoryReviewHosts: undefined,
        summary: p.delivery?.topology
          ? 'Đang giữ thiết kế đã sửa. Để thay bằng planning đính kèm, nhắn “Nạp lại topology từ tệp đính kèm”.'
          : 'Gửi yêu cầu để đối chiếu với tệp vừa chọn.' } }));
    } catch (error) {
      setFileProblem(true);
      setProgress(p => ({ ...p, delivery: { ...p.delivery, title: 'Chờ tệp hợp lệ', summary: 'Kiểm tra thông báo ở ô nhập.',
        files: [], previewFiles: undefined, factoryReviewHosts: undefined } }));
      setRequestError(error instanceof Error ? error.message : 'Không đọc được tệp.');
    } finally {setReadingFiles(false);}
  }

  async function chooseDiagram(file?: File) {
    if (!file || busy || !storageReady || attachments.length || location.protocol === 'file:') return;
    setReadingFiles(true); setRequestError('');
    try {
      setDiagram(await prepareAssistantDiagram(file));
      setFileProblem(false);
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Không đọc được ảnh sơ đồ.');
    } finally { setReadingFiles(false); }
  }

  async function readDiagram(draft: DiagramDraft) {
    setPending(true); setRequestError('');
    try {
      const reading = await readDiagramWithDeepSeek(draft.image);
      const topology = diagramTopologyRequest(reading);
      const note = input.trim();
      const genericRequest = /^(?:(?:hay|giup toi)\s+)?(?:tao|gen|sinh|soan|cau hinh)\s+(?:topology|mang|cau hinh)?\s*(?:theo|tu)\s+(?:anh|hinh|so do)(?: nay)?[.!?]?$/.test(normalizeRequest(note));
      const text = topology && [topology, genericRequest ? '' : note].filter(Boolean).join('\n');
      setDiagram({ ...draft, reading, text });
      requestAnimationFrame(() => {
        const field = inputRef.current;
        field?.focus();
        if (field) { field.setSelectionRange(0, 0); field.scrollTop = 0; }
      });
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Không đọc được ảnh sơ đồ.');
    } finally { setPending(false); }
  }

  function resetLocalJob() {
    setAttachments([]); setDiagram(undefined); setFileProblem(false); setRequestError(''); setSelectedFile(''); setRepair(undefined);
    setProgress(p=>({...p,delivery:undefined,pendingFrom:undefined,networkChat:undefined,ipsecPair:undefined,ipsecVerification:undefined,localBaselinePending:false,trafficQuestion:undefined,
      trafficQuery:undefined,repairSnapshot:undefined}));
  }

  async function finishLocal(result:LocalWorkResult, label:string, job: ConversationState = { id: activeId, messages, workspace, batch, target, progress }) {
    const nextMessages: AssistantMessage[] = [...job.messages,
      {id:localId(),role:'user',content:label,localOnly:true,createdAt:Date.now()},
      {id:localId(),role:'assistant',content:result.summary,localOnly:true,createdAt:Date.now()}];
    const sameTrafficSource = (result.topology && result.topology === job.progress.delivery?.topology) ||
      (result.serviceOrder && result.serviceOrder === job.progress.delivery?.serviceOrder);
    const nextProgress: AssistantProgress = {deviceIdentified:job.progress.deviceIdentified,localDesign:job.progress.localDesign,trace:job.progress.trace,delivery:result,
      ...(sameTrafficSource && { trafficQuestion: job.progress.trafficQuestion, trafficQuery: job.progress.trafficQuery })};
    setMessages(nextMessages); setProgress(nextProgress); setInput(''); setRequestError(''); setConsoleStatus(''); setSelectedFile(''); setRepair(undefined); setPending(true);
    try {if (job.id) await persist(job.id,nextMessages,job.workspace,job.batch,job.target,nextProgress);}
    finally {setPending(false);requestAnimationFrame(()=>inputRef.current?.focus());}
  }

  async function answerTraffic(raw: string) {
    if (attachments.length) return false;
    const state = { pending: progress.trafficQuestion, previous: progress.trafficQuery };
    const local = runAssistantTrafficTurn(raw, delivery, state);
    if (!local) return false;
    setInput(''); setRequestError(''); setPending(true);
    try {
      let result = local;
      if (local.needsInterpretation && location.protocol !== 'file:' && !progress.localDesign && !progress.localBaselinePending) {
        try {
          const proposal = await interpretAssistantTrafficRequest(raw);
          result = runAssistantTrafficTurn(raw, delivery, state, proposal) ?? local;
        } catch {
          result = { ...local, summary: 'DeepSeek chưa diễn giải được câu hỏi. ' + local.summary };
        }
      }
      const nextProgress = { ...progress, trafficQuestion: result.question, trafficQuery: result.query ?? progress.trafficQuery };
      await recordReadOnly(raw, result.summary, nextProgress);
    }
    finally { setPending(false); requestAnimationFrame(() => inputRef.current?.focus()); }
    return true;
  }

  async function recordReadOnly(label: string, summary: string, nextProgress = progress, nextWorkspace = workspace) {
    const nextMessages: AssistantMessage[] = [...messages,
      { id: localId(), role: 'user', content: label, localOnly: true, readOnly: true, createdAt: Date.now() },
      { id: localId(), role: 'assistant', content: summary, localOnly: true, readOnly: true, createdAt: Date.now() }];
    await saveReadback(nextWorkspace, nextMessages, nextProgress);
  }

  async function saveReadback(nextWorkspace: WorkspaceDraft, nextMessages = messages, nextProgress = progress) {
    setSavingReadback(true);
    try {
      if (activeId) await persist(activeId, nextMessages, nextWorkspace, batch, target, nextProgress);
      setMessages(nextMessages); setProgress(nextProgress); setWorkspace(nextWorkspace);
    } finally { setSavingReadback(false); }
  }

  function exportDelivery() {
    const files = repair?.files ?? delivery?.files;
    if (!files?.length || fileProblem || busy) return;
    const entries = Object.fromEntries(files.map(file => [file.name, strToU8(file.text)]));
    downloadZip(zipSync(entries), repair ? `${repair.hostname}-repair.zip` : 'network-configuration-review.zip');
  }

  function cancelObservation() {
    setObservation(undefined);
    setConsoleInput('');
    setConsoleStatus('');
  }

  function closeReview() {
    setReview(undefined);
    setRepair(undefined);
    setLocalReadOnly(undefined);
    cancelObservation();
  }

  function openReview(issue?: Issue) {
    cancelObservation();
    setLocalReadOnly(undefined);
    setReview(current => ({ issue, revision: (current?.revision ?? 0) + 1 }));
  }

  function startObservation(source: AssistantObservation | TopologyObservation | NetworkVerification | IpsecVerification) {
    if (busy) return;
    setRepair(undefined);
    setObservation(source);
    setConsoleInput('');
    setConsoleStatus('');
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  async function presentLocalReview(raw: string, result: LocalReviewResult | { cli: ReadOnlyCli } | { capture: LocalReviewCapture }) {
    if ('cli' in result) setLocalReadOnly(result.cli);
    else if ('capture' in result) {
      function observationFor({ title, commands, detail, maxLength, read }: LocalReviewCapture): AssistantObservation {
        return { label: title, commands, detail, maxLength, async read(transcript) {
          const checked = read(transcript);
          if ('capture' in checked) return { next: observationFor(checked.capture) };
          if (checked.error) {
            if (checked.workspace) await saveReadback(checked.workspace);
            return checked.error;
          }
          await recordReadOnly(raw, checked.message, progress, checked.workspace ?? workspace);
          return undefined;
        } };
      }
      startObservation(observationFor(result.capture));
    } else await recordReadOnly(raw, result.message, progress, result.workspace ?? workspace);
  }

  async function answerSanReview(raw: string) {
    const command = requestedSanReview(raw);
    if (!command || (!progress.sanChat && !isSanDesign)) return false;
    setInput(''); setRequestError(''); closeReview();
    if (!showDesign || !isSanDesign) {
      setRequestError('Hoàn tất thông số của thiết kế SAN đang soạn để đối chiếu theo fabric.');
      return true;
    }
    await presentLocalReview(raw, reviewSanChat(workspace, command));
    return true;
  }

  async function answerPanosHaReview(raw: string) {
    const order = requestedPanosHaReview(raw);
    if (!order || (!isPanosHa && !progress.panosHaChat)) return false;
    setInput(''); setRequestError(''); closeReview();
    if (!isPanosHa || !showDesign) {
      setRequestError('Hoàn tất thiết kế cặp Palo Alto trước khi đọc hoặc xác nhận trạng thái.');
      return true;
    }
    await presentLocalReview(raw, reviewPanosHaChat(workspace, order));
    return true;
  }

  async function answerSwitchPairReview(raw: string) {
    const command = requestedSwitchPairReview(raw);
    if (!command || (!switchPair && !progress.switchPairChat)) return false;
    setInput(''); setRequestError(''); closeReview();
    if (!switchPair || !showDesign) {
      setRequestError('Hoàn tất thiết kế cặp switch trước khi đối chiếu trạng thái.');
      return true;
    }
    await presentLocalReview(raw, reviewSwitchPairChat(workspace, command));
    return true;
  }

  function confirmTopologyReview() {
    const source = delivery?.topology, pendingHosts = delivery?.factoryReviewHosts;
    if (!source || !pendingHosts?.length || busy || fileProblem) return;
    const hosts = [...new Set([...(delivery.topologyReviewed ?? []), ...pendingHosts])];
    try {
      const result = runLocalWorkOrder(source, attachments, workspace, false, undefined, { input: source, hosts });
      if (result) void finishLocal(result, 'Tôi đã đối chiếu điều kiện topology.');
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Chưa thể xác nhận điều kiện topology.');
    }
  }

  async function readTopologyObservation(plan: TopologyObservation, text: string) {
    const hosts = plan.phase === 'primary' ? plan.members : [plan.host];
    const replaced = new Set(hosts.flatMap(host => ['txt', 'log'].map(ext => `${host.toLowerCase()}.${plan.phase}.${ext}`)));
    const name = `${plan.host}.${plan.phase}.txt`;
    const updated = [...attachments.filter(file => !replaced.has(file.name.toLowerCase())), { name, text }];
    const result = runLocalConversationTurn('Kiểm tra cấu hình này', updated, workspace, false, delivery);
    if (!result) {
      setConsoleStatus('Mở lại topology cần đối chiếu rồi thử lại.');
      return;
    }
    setAttachments(updated);
    cancelObservation();
    await finishLocal(result, plan.phase === 'primary' ? `Đọc kết quả Primary của ${plan.host} trên máy.` : `Đọc kết quả chuẩn bị của ${plan.host} trên máy.`);
  }

  async function readVerification(plan: NetworkVerification, text: string) {
    setPending(true);
    try {
      const report = await plan.verify(text);
      if (report.error !== undefined) {
        setConsoleStatus(report.error);
        if (progress.repairSnapshot) {
          const nextProgress = { ...progress, repairSnapshot: undefined };
          setProgress(nextProgress);
          if (activeId) await persist(activeId, messages, workspace, batch, target, nextProgress);
        }
        return;
      }
      cancelObservation();
      await recordReadOnly(plan.label, report.summary, { ...progress, repairSnapshot: report.snapshot });
    } finally { setPending(false); requestAnimationFrame(() => inputRef.current?.focus()); }
  }

  async function readIpsecObservation(plan: IpsecVerification, text: string) {
    setPending(true);
    try {
      const { summary, evidence } = await plan.verify(text, progress.ipsecVerification);
      cancelObservation();
      await recordReadOnly(plan.label, summary, { ...progress, ipsecVerification: evidence });
    } catch (error) {
      setConsoleStatus(error instanceof Error ? error.message : 'Chưa đọc được kết quả VPN.');
    } finally { setPending(false); requestAnimationFrame(() => inputRef.current?.focus()); }
  }

  async function answerIpsecCheck(raw: string) {
    const draft = progress.ipsecPair?.draft;
    const hosts = draft?.hosts;
    if (!draft || !hosts) return false;
    const text = normalizeRequest(raw).replace(/[.!?]+$/, '').trim();
    const result = /^(?:xem|cho toi xem) (?:bao cao|ket qua|trang thai) (?:vpn|ipsec)(?: ([a-z0-9_-]+))?$/.exec(text) ??
      /^(?:vpn|ipsec)(?: ([a-z0-9_-]+))?? (?:da len chua|len chua|co len khong|dang o trang thai nao)$/.exec(text);
    const check = /^(?:kiem tra|doi chieu|xac minh|doc) (?:vpn|ipsec)(?: (?:tren |cua )?(hai dau|[a-z0-9_-]+))?$/.exec(text) ??
      /^(?:doi chieu|kiem tra|xac minh) (?:cau hinh )?sau (?:trien khai|khi nap) (?:tren )?([a-z0-9-]+)$/.exec(text);
    if (!result && !check) return false;
    setPending(true); setRequestError(''); setInput('');
    try {
      if (result?.[1] && ![draft.name, ...hosts].some(name => name?.toLowerCase() === result[1]))
        throw Error('Mở đúng cuộc trò chuyện của tunnel cần xem kết quả.');
      const target = check?.[1];
      const chosen = target && target !== 'hai dau' && target !== draft.name?.toLowerCase() ? target : undefined;
      const initial = prepareIpsecVerification(draft, delivery, chosen ?? hosts[0]);
      if (!initial) throw Error('Cần bản thiết kế VPN đã có CLI của cả hai đầu.');
      const revision = await initial.revision();
      const stored = progress.ipsecVerification;
      if (result) await recordReadOnly(raw, ipsecVerificationSummary(stored, revision, hosts));
      else {
        const next = chosen ?? (stored?.revision === revision ? hosts.find(host => !stored.sides.some(side => side.hostname === host)) : undefined);
        const plan = next && next.toLowerCase() !== initial.hostname.toLowerCase() ? prepareIpsecVerification(draft, delivery, next) : initial;
        if (!plan) throw Error('Chưa có nhóm lệnh đọc VPN của đầu được chọn.');
        startObservation(plan);
      }
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Chưa mở được hậu kiểm VPN.');
    } finally { setPending(false); requestAnimationFrame(() => inputRef.current?.focus()); }
    return true;
  }

  async function answerRepair(raw: string) {
    const command = /^(?:(?:tao|sinh|xem) (?:(?:goi|cli) )?)?sua(?: phan)? lech(?: vua doc)?(?: (?:tren|cua) ([a-z0-9-]+))?$/.exec(
      normalizeRequest(raw).replace(/[.!?]+$/, '').trim());
    if (!command) return false;
    setRepair(undefined); setInput(''); setRequestError(''); setConsoleStatus(''); setPending(true);
    try {
      const snapshot = progress.repairSnapshot;
      if (!snapshot || (command[1] && command[1] !== snapshot.hostname.toLowerCase())) {
        throw Error('Đọc hậu kiểm của đúng thiết bị trong topology này trước khi tạo gói sửa.');
      }
      const plan = prepareNetworkVerification(delivery, snapshot.hostname);
      if (!plan) throw Error('Mở topology cần sửa và đọc lại kết quả sau triển khai.');
      const result = await plan.repair(snapshot);
      setRepair(result); setSelectedFile('01-sua-lech.cli');
      await recordReadOnly(raw, `${result.summary} CLI sửa và rollback đã có ở khung xem trước.`);
    } catch (error) {
      await recordReadOnly(raw, error instanceof Error ? error.message : 'Chưa thể tạo gói sửa từ hậu kiểm.');
    } finally { setPending(false); requestAnimationFrame(() => inputRef.current?.focus()); }
    return true;
  }

  const updateReviewWorkspace: Dispatch<SetStateAction<WorkspaceDraft>> = useCallback(update => {
    setWorkspace(update);
    setProgress(current => current.trace ? { ...current, trace: undefined } : current);
  }, [setWorkspace]);

  const updateBatchWorkspace: Dispatch<SetStateAction<WorkspaceDraft>> = useCallback(update => {
    const id = batchActive?.id;
    if (!id) return;
    setBatch(current => {
      const row = current.devices.find(item => item.id === id);
      const template = row && current.templates.find(item => item.id === row.templateId);
      if (!row || !template) return current;
      const before = effectiveBatchWorkspace(template, row);
      const next = typeof update === 'function' ? update(before) : update;
      if (next === before) return current;
      const edited = recordDeviceEdit(template, row, next);
      return { ...current, devices: current.devices.map(item => item.id === id ? edited : item) };
    });
    setProgress(current => current.trace ? { ...current, trace: undefined } : current);
  }, [batchActive?.id, setBatch]);

  function reviewBatchByChat(raw: string, command: string) {
    if (target !== 'switch-batch' || !canReview) return false;
    const ask = /^(?:xem|mo) (?:dieu kien|checklist) xuat xuong$/.test(command);
    const attestation = /^(?:toi )?da doi chieu xuat xuong cho (\d+) switch da chon$/.exec(command);
    if (!ask && !attestation) return false;
    const groups = batchFactoryGroups(batch);
    const count = groups.reduce((total, group) => total + group.rows.length, 0);
    let nextBatch = batch;
    let answer = 'Đợt hiện tại chưa có switch được chọn cần xác nhận xuất xưởng.';
    if (count && ask) {
      answer = groups.map(({ template, rows, condition }) => `${template.name} · ${template.workspace.project.device.model} · ${rows.length} switch\n${condition}`).join('\n\n') +
        `\n\nSau khi đối chiếu từng switch, nhắn “Tôi đã đối chiếu xuất xưởng cho ${count} switch đã chọn”.`;
    } else if (count && Number(attestation?.[1]) !== count) {
      answer = `Nhóm đang chọn có ${count} switch cần xác nhận xuất xưởng. Nhắn “Xem điều kiện xuất xưởng” để đối chiếu nhóm hiện tại.`;
    } else if (count) {
      const templates = new Map(groups.flatMap(({ rows, template }) => rows.map(row => [row.id, template] as const)));
      nextBatch = { ...batch, devices: batch.devices.map(row => {
        const template = templates.get(row.id);
        return template ? confirmBatchFactory(template, row) : row;
      }) };
      setBatch(nextBatch);
      answer = `Đã ghi nhận xác nhận xuất xưởng của bạn cho ${count} switch. Nhắn “Xuất ZIP” để kiểm tra và đóng gói các switch đã chọn.`;
    }
    const nextMessages: AssistantMessage[] = [...messages,
      { id: localId(), role: 'user', content: raw, localOnly: true, createdAt: Date.now() },
      { id: localId(), role: 'assistant', content: answer, localOnly: true, createdAt: Date.now() }];
    setMessages(nextMessages); setInput(''); setRequestError('');
    if (activeId) void persist(activeId, nextMessages, workspace, nextBatch, target, progress);
    return true;
  }

  function showRequestedPreview(raw: string) {
    const command = normalizeRequest(raw).replace(/[.!?]+$/, '').trim();
    const pairFile = (switchPair || progress.switchPairChat) && /^(?:xem|mo|show) (cli|setup|baseline|mang) (?:cua )?(?:peer|node) ([ab])$/.exec(command);
    if (pairFile) {
      const index = pairFile[2] === 'a' ? 0 : 1;
      const actual = showDesign && switchPair && (() => {
        const setup = singleConfigs.find(({ file }) => file === switchPairSetupFiles[switchPair.kind][index]);
        const baseline = singleConfigs.filter(({ file }) => file.endsWith('-baseline.cli'))[index];
        const network = singleConfigs.filter(({ file }) => file.endsWith('-network.cli'))[index];
        return pairFile[1] === 'setup' ? setup : pairFile[1] === 'mang' ? network : pairFile[1] === 'baseline' ? baseline : setup ?? baseline;
      })();
      if (actual) { closeReview(); setSelectedFile(actual.file); setInput(''); setRequestError(''); }
      else setRequestError(`Khối này chưa sẵn sàng cho node ${pairFile[2].toUpperCase()}. Kiểm tra thiết kế và trạng thái cặp.`);
      return true;
    }
    const sanFile = (progress.sanChat || isSanDesign) && /^(?:xem|mo|show) (cli|baseline|zoning|kich hoat|commit|cong fc|mo cong) (?:cua )?fabric ([ab])$/.exec(command);
    if (sanFile) {
      const side = sanFile[2].toUpperCase() as SanSide;
      const stages: Record<string, keyof SanCommandSet> = {
        baseline: 'baseline', zoning: 'zoning', 'kich hoat': 'activate', commit: 'commit', 'cong fc': 'ports', 'mo cong': 'enable',
      };
      const file = sanFile[1] === 'cli' ? '' : sanFileName(side, stages[sanFile[1]]);
      if (showDesign && sanSides.some(item => item === side) && (!file || singleConfigs.some(item => item.file === file))) {
        closeReview(); setSanPreviewSide(side); setSelectedFile(file); setInput(''); setRequestError('');
      } else setRequestError(`Khối này chưa sẵn sàng cho Fabric ${side}. Kiểm tra thiết kế và các điều kiện của fabric.`);
      return true;
    }
    const vpnFile = progress.ipsecPair && /^(?:xem|mo|show) (cli|vpn|phase ?1|interfaces|rollback) (?:cua )?([a-z0-9-]+)$/.exec(command);
    if (vpnFile) {
      const parts: Record<string, string> = {
        cli: '04-vpn.cli', vpn: '04-vpn.cli', phase1: '03-phase1.md', 'phase 1': '03-phase1.md',
        interfaces: '02-interfaces.cli', rollback: '06-rollback-vpn.cli',
      };
      const name = 'devices/' + vpnFile[2] + '/' + parts[vpnFile[1]];
      const file = [...delivery?.previewFiles ?? [], ...delivery?.files ?? []].find(item => item.name.toLowerCase() === name);
      if (file) { setRepair(undefined); setSelectedFile(file.name); setInput(''); setRequestError(''); }
      else setRequestError('Chưa có phần cấu hình VPN này cho ' + vpnFile[2] + '.');
      return true;
    }
    const awaitingTopology = progress.networkChat && progress.networkChat.anchor === progress.pendingFrom;
    const amendment = delivery?.topologyAmendment;
    if ((awaitingTopology || amendment) && /^(?:con thieu gi|thieu gi|(?:mo|xem|show) (?:cli|interfaces?|cong|policy|route|sd[- ]?wan|wan|baseline)(?: (?:cua )?[a-z0-9-]+)?)$/.test(command)) {
      const question = amendment?.prompt ?? messages.findLast(message => message.role === 'assistant' && !message.readOnly)?.content;
      setConsoleStatus(question ?? 'Topology đang chờ dữ kiện bổ sung.'); setInput(''); setRequestError('');
      return true;
    }
    if (repair && /^(?:xem|mo) (?:goi )?thiet ke$/.test(command)) {
      setRepair(undefined); setSelectedFile(''); setInput(''); setRequestError('');
      return true;
    }
    if (repair && /^(?:xuat|tai) (?:goi )?sua zip$/.test(command)) {
      exportDelivery(); setInput(''); setRequestError('');
      return true;
    }
    if (delivery && (delivery.files.length || delivery.topology) && /^(?:xuat|tai) (?:goi )?zip$/.test(command)) {
      if (repair || delivery.files.length) exportDelivery();
      else setConsoleStatus(delivery.summary);
      setInput(''); setRequestError('');
      return true;
    }
    const capture = /^(?:xac minh|kiem tra|doc|dan ket qua) (primary|chuan bi) (?:cua )?([a-z0-9-]+)$/.exec(command);
    if (capture && delivery?.topology) {
      try {
        const plan = networkHaConsoleRead(delivery.topology, capture[2], capture[1] === 'primary' ? 'primary' : 'prep');
        if (!plan) throw Error('Không tìm thấy node FGCP ' + capture[2] + ' trong topology này.');
        setInput(''); setRequestError('');
        startObservation(plan);
      } catch (error) { setRequestError(error instanceof Error ? error.message : 'Chưa có lệnh đọc cho node này.'); }
      return true;
    }
    const postcheck = /^(?:doi chieu|kiem tra|xac minh) (?:cau hinh )?sau (?:trien khai|khi nap) (?:tren )?([a-z0-9-]+)$/.exec(command);
    if (postcheck && delivery?.topology) {
      try {
        const plan = prepareNetworkVerification(delivery, postcheck[1]);
        if (!plan) throw Error('Mở thiết kế topology cần đối chiếu.');
        setInput(''); setRequestError('');
        startObservation(plan);
      } catch (error) { setRequestError(error instanceof Error ? error.message : 'Chưa mở được nhóm lệnh đối chiếu.'); }
      return true;
    }
    if (delivery?.topology && /^(?:con thieu gi|(?:xem|kiem tra) dieu kien (?:topology|xuat))$/.test(command)) {
      setConsoleStatus(delivery.summary); setInput(''); setRequestError('');
      return true;
    }
    if (delivery?.topology && /^(?:toi )?(?:da doi chieu|xac nhan da doi chieu) dieu kien (?:cua )?topology$/.test(command)) {
      if (delivery.factoryReviewHosts?.length) confirmTopologyReview();
      else { setConsoleStatus(delivery.summary); setInput(''); setRequestError(''); }
      return true;
    }
    const topologyPreview = delivery?.topology && /^(?:mo|xem|show) (cli|interfaces?|cong|policy|route|sd[- ]?wan|wan|baseline) (?:cua )?([a-z0-9-]+)$/.exec(command);
    if (topologyPreview && delivery?.topology) {
      const [, section, hostname] = topologyPreview;
      const available = [...delivery.previewFiles ?? [], ...delivery.files];
      const intent = readNetworkIntent(delivery.topology);
      const cluster = intent.ha.find(({ a, b }) => [a, b].some(host => host.toLowerCase() === hostname));
      const isSdwan = /^sd[- ]?wan$/.test(section);
      if (isSdwan && !intent.sdwan?.some(row => row.host.toLowerCase() === (cluster?.a.toLowerCase() ?? hostname))) {
        setRequestError('Thiết kế hiện tại chưa có SD-WAN cho ' + hostname + '.');
        return true;
      }
      const files = available.filter(({ name }) =>
        name.toLowerCase().startsWith(`devices/${hostname}/`) && name.endsWith('.cli'));
      const suffix = isSdwan || section === 'policy' || section === 'route' ? '-services.cli' : section === 'baseline' ? '/01-baseline.cli' : '/02-interfaces.cli';
      let file = files.find(({ name }) => name.endsWith(suffix)) ?? (section === 'cli' ? files[0] : undefined);
      if (!file && section !== 'cli') {
        const shared = section === 'baseline' ? '/03-ha-cluster-baseline.cli' : suffix;
        if (cluster) file = available.find(({ name }) => name.startsWith(`clusters/${cluster.a}--${cluster.b}/`) && name.endsWith(shared));
      }
      if (!file) { setRequestError('Chưa có CLI tương ứng để xem cho ' + hostname + '.'); return true; }
      setRepair(undefined); setSelectedFile(file.name); setInput(''); setRequestError('');
      return true;
    }
    if (!canReview || attachments.length) return false;
    if (reviewBatchByChat(raw, command)) return true;
    const switchPreview = target === 'switch-batch' && /^(?:mo|xem|show) cli (?:(?:cua |switch )?)([a-z0-9-]+)$/.exec(command);
    if (switchPreview && switchPreview[1] !== 'baseline') {
      const selected = batch.devices.find(row => row.hostname.toLowerCase() === switchPreview[1]);
      if (!selected) { setRequestError('Đợt này chưa có switch ' + switchPreview[1] + '.'); return true; }
      closeReview(); setSelectedBatchId(selected.id); setSelectedFile(''); setInput(''); setRequestError('');
      return true;
    }
    if (/^(?:(?:mo|xem) )?(?:ra soat|checklist|dieu kien xuat)$/.test(command) ||
        /^(?:vi sao|tai sao) chua xuat (?:duoc )?(?:cli|zip|cau hinh)$/.test(command)) {
      openReview();
    } else if (/^(?:xac minh|kiem tra) primary(?: fortigate| fgcp)?$/.test(command) && target === 'device') {
      openReview(activeIssues.find(({ path }) => path === 'deployment.haObservation'));
    } else if (/^(?:xuat|tai) (?:goi )?(?:zip|cau hinh)$/.test(command)) {
      closeReview();
      if ((progress.sanChat || progress.panosHaChat || progress.switchPairChat) && progress.pendingFrom) {
        setRequestError('Hoàn tất thông số còn thiếu trong hội thoại để tải ZIP của thiết kế mới.');
        return true;
      }
      if (target === 'switch-batch') void exportBatch();
      else if (!singleBlocked && evaluation.result.files.length) exportSingle();
      else openReview();
    } else if (/^(?:mo|xem|show) (?:cli|(?:cli )?(?:baseline|node [ab]))$/.test(command)) {
      const files = target === 'device' ? singleConfigs : batchPreviewFiles;
      const node = /node ([ab])$/.exec(command)?.[1];
      const requestedFile = node ? files.find(({ file }) => file.includes(`node-${node}`))
        : command.endsWith('baseline') ? files.find(({ file }) => file.includes('baseline')) : undefined;
      if ((node || command.endsWith('baseline')) && !requestedFile) {
        setRequestError('Thiết kế đang mở chưa có khối CLI tương ứng.');
        return true;
      }
      closeReview();
      setSanPreviewSide('');
      setSelectedFile(requestedFile?.file ?? '');
    } else return false;
    setInput('');
    setRequestError('');
    return true;
  }

  async function resumeConversation(raw: string) {
    const request = requestedConversationHost(raw);
    if (!request || attachments.length) return false;
    const matching = sessions.filter(record => conversationHostnames(record).some(hostname => hostname.toLowerCase() === request.hostname));
    if (!matching.length && !request.explicit) return false;
    if (matching.length !== 1) {
      setRequestError(matching.length ? 'Có nhiều cuộc trò chuyện cùng hostname. Chọn bản cần tiếp tục ở mục Cuộc trò chuyện.' :
        'Chưa tìm thấy cuộc trò chuyện có hostname ' + request.hostname + '.');
    } else if (matching[0].id !== activeId) {
      await changeSession(() => switchSession(matching[0].id));
    } else {
      setRequestError(''); setInput('');
    }
    return true;
  }

  async function conversationForOrder(raw: string): Promise<ConversationState | undefined> {
    const current = { id: activeId, messages, workspace, batch, target, progress };
    if (!activeId || attachments.length) return current;
    const unresolved = pendingAssistantMessages(messages, progress.pendingFrom).filter(({ role }) => role === 'user').map(({ content }) => content);
    const order = deliveryOrder(progress.delivery);
    if (!unresolved.length && order) unresolved.push(order);
    if (!unresolved.length && progress.delivery?.topology) unresolved.push('Tạo topology thiết bị mới');
    if (!unresolved.length && progress.ipsecPair) unresolved.push('Tạo VPN IKEv2 giữa hai FortiGate');
    const bound = progress.deviceIdentified ? workspace.project.device : undefined;
    if (!bound && !unresolved.length && !batch.templates.length) return current;
    const boundary = assistantJobBoundary([...unresolved, raw], bound, target, topologyHostnames(progress));
    if (boundary !== unresolved.length) return current;

    setPending(true);
    const saved = await persist(activeId, messages, workspace, batch, target, progress, false);
    if (!saved) { setPending(false); return; }
    const cleared = newAssistantWorkspace();
    const newBatch = emptySwitchBatch();
    const nextTarget = requestedScope(raw) ?? 'device';
    const record = freshRecord(cleared, newBatch, nextTarget);
    const newProgress = { deviceIdentified: false };
    setSessions(items => [record, ...items]);
    setActiveId(record.id); setWorkspace(cleared); setBatch(newBatch); setTarget(nextTarget);
    setSelectedBatchId(''); setMessages([]); setProgress(newProgress);
    return { id: record.id, messages: [], workspace: cleared, batch: newBatch, target: nextTarget, progress: newProgress };
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (observation) {
      if (busy || (!showReview && !consolePreview) || !storageReady || !consoleInput.trim()) return;
      if (consoleInput.length > observation.maxLength) {
        setConsoleStatus('Kết quả vượt giới hạn. Dán đúng nhóm lệnh của mục đang xác minh.');
        return;
      }
      if ('host' in observation) {
        await readTopologyObservation(observation, consoleInput);
        return;
      }
      if ('verify' in observation) {
        if (observation.kind === 'ipsec-verification') await readIpsecObservation(observation, consoleInput);
        else await readVerification(observation, consoleInput);
        return;
      }
      const checked = await observation.read(consoleInput);
      if (typeof checked === 'string') { setConsoleStatus(checked); return; }
      if (checked) { startObservation(checked.next); return; }
      cancelObservation();
      setConsoleStatus('Đã đối chiếu kết quả console trên máy.');
      return;
    }
    if (diagram && !diagram.reading) {
      if (!busy && storageReady) await readDiagram(diagram);
      return;
    }
    const fromDiagram = Boolean(diagram?.reading);
    const raw = (diagram?.text ?? input).trim();
    if ((!raw && !attachments.length) || busy || fileProblem || !storageReady) return;
    if ((requestedIpsecPair(raw) || progress.ipsecPair) && ipsecPairSensitive(raw)) {
      setRequestError('Gửi thông số thiết kế VPN. Khóa chia sẻ được nhập trực tiếp trên console.');
      return;
    }
    if (fromDiagram && (!requestedNetworkChat(raw) || raw.length > 8000 || looksLikeConfiguration(raw))) {
      setRequestError('Giữ yêu cầu “Tạo topology” dưới 8.000 ký tự và dùng dữ kiện thiết kế trong ô chat.');
      return;
    }
    if (await answerIpsecCheck(raw)) return;
    if (await answerSanReview(raw)) return;
    if (await answerPanosHaReview(raw)) return;
    if (await answerSwitchPairReview(raw)) return;
    if (await answerRepair(raw)) return;
    if (await answerTraffic(raw)) return;
    if (await resumeConversation(raw)) return;
    if (showRequestedPreview(raw)) return;
    if ((requestedSwitchPair(raw) || progress.switchPairChat || switchPair) && looksLikeSanConsole(raw)) {
      setRequestError('Nhắn “Kiểm tra cặp switch” để đọc console tại chỗ.');
      return;
    }
    if ((requestedPanosHa(raw) || progress.panosHaChat || isPanosHa) && looksLikePanosConsole(raw)) {
      setRequestError('Nhắn “Kiểm tra HA Palo Alto” để đọc console tại chỗ.');
      return;
    }
    if ((requestedSanZoning(raw) || (progress.sanChat && (progress.pendingFrom || isSanZoningFollowup(raw)))) && looksLikeSanConsole(raw)) {
      setRequestError('Gửi thông số thiết kế SAN hoặc nhắn “Kiểm tra zoning fabric A” để dán kết quả console tại chỗ.');
      return;
    }
    closeReview();
    const job = await conversationForOrder(raw);
    if (!job) return;
    const pendingTopology = !attachments.length && job.progress.networkChat && job.progress.networkChat.anchor === job.progress.pendingFrom;
    const vpnTurn = !attachments.length && (requestedIpsecPair(raw) ||
      Boolean(job.progress.ipsecPair && (job.progress.pendingFrom || isIpsecPairFollowup(raw))));
    const sanTurn = !attachments.length && (requestedSanZoning(raw) ||
      Boolean(job.progress.sanChat && (job.progress.pendingFrom || isSanZoningFollowup(raw))));
    const panosTurn = !attachments.length && (requestedPanosHa(raw) ||
      Boolean((job.progress.panosHaChat || job.workspace.project.deployment?.kind === 'panos-ha') && (job.progress.pendingFrom || isPanosHaChatFollowup(raw))));
    const switchPairTurn = !attachments.length && (requestedSwitchPair(raw) ||
      Boolean(job.progress.switchPairChat && (job.progress.pendingFrom || isSwitchPairFollowup(raw))));
    const work = pendingTopology || fromDiagram || vpnTurn || sanTurn || panosTurn || switchPairTurn ? undefined : runLocalConversationTurn(raw, attachments, job.workspace,
      job.target === 'device' && job.progress.deviceIdentified, job.progress.delivery);
    if (work?.topology && work.topologyNeedsInterpretation && location.protocol !== 'file:' && requestedTopologyAmendment(raw)) {
      setPending(true); setRequestError('');
      let result = work;
      try {
        const source = await interpretTopologyAmendment(work.topology,
          { id: localId(), role: 'user', content: raw, createdAt: Date.now() });
        result = deliverTopologyAmendment(source, work, attachments, job.workspace);
      } catch (error) {
        result = holdTopologyAmendment(work, error) ?? { ...work, summary: error instanceof Error ? error.message : 'Chưa xử lý được yêu cầu sửa topology.' };
      }
      await finishLocal(result, raw, job);
      return;
    }
    const interpretRouting = work?.routingNeedsInterpretation && requestedRoutingProtocol(raw) && !attachments.length && location.protocol !== 'file:';
    if (work && !interpretRouting) {
      // Never put uploaded configuration, pasted manifests or unparsed user clauses in history.
      const question = job.progress.delivery?.topologyAmendment?.question;
      const answered = question && readEgressEditAnswer(question, raw);
      const label = answered ? raw : attachments.length ? 'Xử lý ' + attachments.length + ' tệp trên máy.' : 'Xử lý yêu cầu cục bộ · ' + work.title;
      await finishLocal(work, label, job);
      return;
    }
    const parsed = parseAssistantBaselineInput(raw);
    if (parsed.kind === 'error') { setRequestError(parsed.message); setPending(false); return; }
    const localOnly = fromDiagram || parsed.kind === 'baseline' || Boolean(job.progress.localBaselinePending);
    const text = parsed.kind === 'baseline' ? parsed.text : raw;
    const user: AssistantMessage = { id: localId(), role: 'user', content: text, localOnly, createdAt: Date.now() };
    const requestMessages = [...job.messages, user];
    const activeMessages = [...pendingAssistantMessages(job.messages, job.progress.pendingFrom), user];
    const turns = activeMessages.filter(item => item.role === 'user' && (localOnly || !item.localOnly)).map(item => item.content);
    const hold = activeMessages[0].id;
    let nextWorkspace = job.workspace, nextBatch = job.batch, nextTarget = job.target;
    let nextProgress: AssistantProgress = { ...job.progress, delivery:undefined, pendingFrom: hold, localBaselinePending: localOnly,
      trafficQuestion:undefined, trafficQuery:undefined, repairSnapshot:undefined };
    let content: string;
    setInput(''); setDiagram(undefined); setRequestError(''); setExportState(''); setPending(true); setMessages(requestMessages);
    try {
      const result = await runAssistantDesignTurn({ text, turns, requestMessages: activeMessages, lastQuestion: activeMessages.at(-2)?.content,
        workspace: job.workspace, batch: job.batch, target: job.target,
        progress:{...job.progress,delivery:undefined,trafficQuestion:undefined,trafficQuery:undefined,repairSnapshot:undefined}, localOnly, hold, offline: location.protocol === 'file:' });
      nextWorkspace = result.workspace; nextBatch = result.batch; nextTarget = result.target;
      nextProgress = result.progress; content = result.message;
      if (result.steps.includes('generate_configuration') && !nextProgress.pendingFrom && !nextProgress.delivery) {
        const previous = nextTarget==='device' ? job.workspace.project : job.batch;
        const after = nextTarget==='device' ? nextWorkspace.project : nextBatch;
        const sections = Object.keys({...previous,...after}).filter(key=>
          JSON.stringify(Reflect.get(previous,key))!==JSON.stringify(Reflect.get(after,key)));
        if (nextTarget==='device' && JSON.stringify(job.workspace.values)!==JSON.stringify(nextWorkspace.values)) sections.push('values');
        const ids = activeMessages.filter(m=>m.role==='user').map(m=>m.id);
        const priorTrace = job.target===nextTarget && (nextTarget==='switch-batch' || job.workspace.project.device.model===nextWorkspace.project.device.model) ? job.progress.trace??[] : [];
        nextProgress.trace = [...priorTrace,{requestIds:ids,steps:result.steps,sections}].slice(-40);
      }
    } catch (error) {
      content = error instanceof Error ? error.message : 'Không gửi được yêu cầu đến trợ lý.';
    }
    const nextMessages = [...requestMessages, { id: localId(), role: 'assistant' as const, content, localOnly, createdAt: Date.now() }];
    setWorkspace(nextWorkspace); setBatch(nextBatch); setTarget(nextTarget); setProgress(nextProgress);
    setSelectedFile(''); setMessages(nextMessages);
    if (job.id) await persist(job.id, nextMessages, nextWorkspace, nextBatch, nextTarget, nextProgress);
    setPending(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function traceEntry() {
    const history=progress.trace??[];
    const ids=new Set(history.flatMap(t=>t.requestIds));
    const requests=messages.filter(m=>m.role==='user' && ids.has(m.id)).map(m=>({
      id:m.id, text:m.localOnly?'Yêu cầu xử lý cục bộ':m.content
    }));
    return strToU8(JSON.stringify({target,requests,history},null,2));
  }

  function exportSingle() {
    if (busy) return;
    const files = evaluation.result.files;
    const entries = Object.fromEntries(files.map(file => [file.name, strToU8(file.text)]));
    if (progress.trace?.length) entries['08-Assistant-intent.json']=traceEntry();
    const stem = (workspace.project.device.hostname || 'network').replace(/[^A-Za-z0-9_.-]+/g, '-');
    downloadZip(zipSync(entries), `${stem}-review.zip`);
  }

  async function exportBatch() {
    if (!batch.devices.length) return;
    setSavingDraft(true); setExportState('Đang kiểm tra thiết bị và đóng gói ZIP…');
    try {
      let bytes = await exportSwitchBatch(batch);
      if (progress.trace?.length) bytes = zipSync({...unzipSync(bytes),'08-Assistant-intent.json':traceEntry()});
      downloadZip(bytes, `${(batch.name || 'switch-batch').replace(/[^A-Za-z0-9_.-]+/g, '-')}.zip`);
      setExportState(`Đã tạo ZIP cho ${batch.devices.filter(({ selected }) => selected).length} switch.`);
    } catch (error) { setExportState(error instanceof Error ? error.message : 'Chưa xuất được ZIP.'); }
    finally { setSavingDraft(false); }
  }

  const issueCount = evaluation.result.issues.filter((issue) => assistantHasBlockingErrors([issue])).length;
  const pendingCount = evaluation.result.issues.filter((issue) => assistantHasReviewGates([issue])).length;
  const batchIssues = batchResult?.result.issues ?? [];
  const reviewIssues = activeIssues.filter(issue => issue.severity === 'warning' ||
    assistantHasBlockingErrors([issue]) || assistantHasReviewGates([issue]));
  const previewFiles = repair && !pending ? repair.files.map(({ name, title, text, detail }) =>
    ({ file: name, title: title ?? name, cli: text, detail, exportable: true })) : delivery && !pending ? [
    ...(delivery.previewFiles ?? []).map(({ name, title, text, detail, steps }) => ({ file: name, title: title ?? name, cli: text, detail, steps, exportable: false })),
    ...delivery.files.map(({ name, title, text, detail }) => ({ file: name, title: title ?? name, cli: text, detail, exportable: true })),
  ] : !showDesign ? [] : target === 'device' ? isSanDesign && sanPreviewSide && sanSides.some(side => side === sanPreviewSide)
    ? singleConfigs.filter(({ file }) => file.startsWith(sanFabricFilePrefix(sanPreviewSide))) : singleConfigs : batchPreviewFiles;
  const previewBlocked = showDesign && (target === 'device' ? singleBlocked : batchBlocked);
  const panosPreviewTitle = isPanosHa && showDesign ? (consolePreview ? 'Đối chiếu Palo Alto HA' : 'Palo Alto HA') : undefined;
  const switchPairPreviewTitle = switchPair && showDesign ? switchPairName[switchPair.kind] : undefined;
  const sanPreviewTitle = isSanDesign && showDesign
    ? consolePreview ? 'Đối chiếu SAN'
      : !showReview && sanPreviewSide === 'B' && workspace.project.platform?.sanHostnameB
        ? `Fabric B · ${workspace.project.platform.sanHostnameB}`
        : (!showReview && sanPreviewSide === 'A') || sanSides.length === 1
          ? `Fabric A · ${workspace.project.device.hostname}` : 'Fabric A và B'
    : undefined;

  return <>
    <header className="topbar assistant-topbar">
      <div className="topbar-inner">
        <span className="app-mark" aria-hidden="true"><i /><i /></span>
        <span className="app-name">Network Config Assistant</span>
        <span className="app-section">Soạn bằng hội thoại</span>
        <nav className="assistant-topbar-actions" aria-label="Chế độ làm việc">
          <button type="button" className="mode-switch" disabled={busy || !storageReady} onClick={() => void openWizard()}>Trình soạn chi tiết</button>
          <button type="button" className="mode-switch" disabled={busy || !storageReady} onClick={() => void openBatch()}>Bảng switch</button>
          {location.protocol !== 'file:' && <a className="mode-switch" href="/cdn-cgi/access/logout" onClick={notifyAssistantLogout}>Đăng xuất</a>}
        </nav>
        {location.protocol === 'file:' && <span className="offline assistant-access"><span aria-hidden="true" /> Bản offline</span>}
      </div>
    </header>
    <main className="assistant-workspace">
      <div className="assistant-heading">
        <div><h1>Thiết kế mạng, nhận CLI ngay</h1>
          <p>{delivery?.title ?? (hasDesign ? selectedTargetName : 'Nhập yêu cầu để bắt đầu một bản cấu hình')}</p></div>
        <div className="assistant-heading-actions">
          <label className="assistant-session-label" htmlFor="assistant-session">Cuộc trò chuyện</label>
          <select id="assistant-session" value={activeId} onChange={(event) => { const id = event.target.value; void changeSession(() => switchSession(id)); }} disabled={!storageReady || busy}>
            {sessions.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
          <button type="button" className="button secondary" onClick={() => void changeSession(createConversation)} disabled={!storageReady || busy}>Cuộc trò chuyện mới</button>
          <button type="button" className="button secondary assistant-delete" onClick={() => void changeSession(removeConversation)} disabled={!activeId || busy}>Xóa</button>
        </div>
      </div>
      <ResizableWorkspace defaultShare={54}>
        <section id="workspace-form" className="step-panel assistant-chat-panel" aria-label="Network Config Assistant">
          <div className="assistant-panel-heading">
            <h2>Yêu cầu cấu hình</h2>
          </div>
          <div className="assistant-chat-scroll" ref={messageList} aria-live="polite">
            {!messages.length && <div className="assistant-welcome">
              <h3>Bạn muốn cấu hình gì?</h3>
              <p>Nêu model, firmware, hostname và mục tiêu. Với thiết bị đang chạy, đính kèm running-config. Với nhiều thiết bị, gửi bảng VLAN, IP và hai đầu link.</p>
              <button type="button" onClick={() => { setInput('Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, múi giờ Việt Nam, timeout 10 phút, NTP 192.0.2.10.'); inputRef.current?.focus(); }}>
                Baseline FortiGate
              </button>
              <button type="button" onClick={()=>{setInput(changeExample);inputRef.current?.focus();}}>Đổi cấu hình đang chạy</button>
              <button type="button" onClick={()=>{setInput(assistantNetworkExample);inputRef.current?.focus();}}>Topology nhiều thiết bị</button>
              <button type="button" onClick={()=>{setInput(fortiServiceExample);inputRef.current?.focus();}}>Route và policy</button>
              <details><summary>Mẫu chi nhánh, HA, WAN và baseline dự án</summary>
                {([
                  ['Chi nhánh · VLAN và policy',assistantBranchExample], ['Cụm HA và Cisco Core',assistantNetworkHaExample],
                  ['FortiGate HA qua LACP',assistantNetworkHaLacpExample],
                  ['OSPF trên SVI',routingExamples.ospf], ['eBGP IPv4',routingExamples.bgp],
                  ['SD-WAN chính/dự phòng',routingExamples.sdwan], ['SD-WAN theo luồng',fortiSdwanExample],
                  ['VPN IKEv2 hai đầu',ipsecPairExample], ['VPN IKEv2 một đầu',fortiVpnExample], ['Zoning SAN',sanZoningExample], ['Palo Alto HA',panosHaChatExample],
                  ...Object.entries(switchPairExamples).map(([kind, example]) => [switchPairName[kind as keyof typeof switchPairName], example]),
                  ['Lưu baseline dự án','Lưu baseline BANK@1 [project]\nDự án BANK\nFG-201G FortiOS 7.6.7 hostname FW-HQ\nTimeout 10 phút\nKhóa idleMinutes'],
                  ['Dùng baseline đã lưu','Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-DR\nDự án BANK\nDùng baseline dự án']
                ] as const).map(([label,example])=><button key={label} type="button" onClick={()=>{setInput(example);inputRef.current?.focus();}}>{label}</button>)}
              </details>
              {location.protocol !== 'file:' && <button type="button" onClick={() => { setInput('Tạo cấu hình cho hai switch C1000-24T-4G-L chạy 15.2(7)E14. VLAN quản trị 20 tên MGMT, access cổng 1-12 vào VLAN 20. SW-01 dùng 192.0.2.11/24, SW-02 dùng 192.0.2.12/24.'); inputRef.current?.focus(); }}>
                Hai switch cùng mẫu
              </button>}
            </div>}
            {messages.map((message) => <article key={message.id} className={`assistant-message assistant-message--${message.role}`}>
              <span>{message.role === 'user' ? 'Bạn' : 'Trợ lý'}</span><p>{message.content}</p>
            </article>)}
            {pending && <div className="assistant-thinking" role="status"><span />
              {diagram ? 'Đang đọc nhãn trên sơ đồ…' : 'Đang phân tích thiết kế và kiểm tra danh mục…'}</div>}
          </div>
          <form className="assistant-composer" onSubmit={(event) => void send(event)}>
            {!observation && <div className="assistant-evidence">
              <input type="file" hidden ref={attachmentPicker} multiple aria-label="Tệp cấu hình và planning" accept=".txt,.conf,.cfg,.log,.cli,.json,.md,.tsv,.xlsx,.docx" onChange={event=>{
                const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';void attachFiles(files);
              }}/>
              <button type="button" disabled={busy || !storageReady || Boolean(diagram)} onClick={()=>attachmentPicker.current?.click()}>{readingFiles?'Đang đọc…':'Đính kèm tệp'}</button>
              {location.protocol !== 'file:' && <>
                <input type="file" hidden ref={diagramPicker} aria-label="Ảnh sơ đồ PNG hoặc JPEG" accept="image/png,image/jpeg" onChange={event => {
                  const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void chooseDiagram(file);
                }}/>
                <button type="button" disabled={busy || !storageReady || attachments.length > 0} onClick={() => diagramPicker.current?.click()}>
                  {diagram ? 'Đổi ảnh sơ đồ' : 'Thêm ảnh sơ đồ'}
                </button>
              </>}
              {attachments.map(file => <button type="button" key={file.name} disabled={busy}
                aria-label={'Gỡ tệp ' + file.name} title={'Gỡ ' + file.name} onClick={() => {
                  setAttachments(items => items.filter(item => item.name !== file.name));
                  setRepair(undefined);
                  setProgress(p => ({ ...p, delivery: { ...p.delivery, title: 'Tệp vừa thay đổi', summary: 'Nhắn “Kiểm tra cấu hình này” để đối chiếu lại nguồn.',
                    files: [], previewFiles: undefined, factoryReviewHosts: undefined } }));
                }}>{file.name} ×</button>)}
              {(attachments.length>0 || fileProblem || delivery) && <button type="button" disabled={busy} onClick={resetLocalJob}>Kết thúc tác vụ cục bộ</button>}
            </div>}
            {diagram && !observation && <AssistantDiagramPreview draft={diagram} busy={busy} onRemove={() => { setDiagram(undefined); setRequestError(''); }}/>}
            {requestError && !observation && <p className="assistant-error" role="alert">{requestError}</p>}
            {observation && <div className="assistant-capture-heading">
              <label htmlFor="assistant-message">{'host' in observation
                ? (observation.phase === 'primary' ? 'Kết quả Primary · ' : 'Kết quả chuẩn bị · ') + observation.host
                : observation.label}</label>
              <button type="button" className="text-button" onClick={cancelObservation}>Hủy dán console</button>
            </div>}
            {consoleStatus && <p className={observation ? 'assistant-error' : 'assistant-console-status'} role={observation ? 'alert' : 'status'}>{consoleStatus}</p>}
            <textarea id="assistant-message" ref={inputRef} value={observation ? consoleInput : diagram?.text ?? input}
              onChange={(event) => {
                if (observation) setConsoleInput(event.target.value);
                else if (diagram?.reading) setDiagram({ ...diagram, text: event.target.value });
                else setInput(event.target.value);
              }}
              onPaste={(event) => {
                if (observation || busy || !storageReady || attachments.length || location.protocol === 'file:') return;
                const file = Array.from(event.clipboardData.files).find(item => /^image\/(png|jpeg)$/.test(item.type));
                if (file) { event.preventDefault(); void chooseDiagram(file); }
              }}
              onKeyDown={(event) => { if (!observation && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
              placeholder={observation ? 'Dán đầy đủ kết quả từ console…' : hasDesign ? 'Mô tả thay đổi tiếp theo…' : 'Ví dụ: Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, timeout 10 phút.'}
              rows={diagram?.reading && !observation ? 6 : 3} maxLength={observation ? observation.maxLength + 1 : 8_000}
              autoComplete="off" spellCheck={!observation}
              aria-label={observation ? 'Dán kết quả console' : 'Mô tả thiết kế mạng'} disabled={!storageReady || busy} />
            <div className="assistant-composer-footer">
              <span>{observation ? 'Kết quả console được đọc trên trình duyệt.'
                : diagram?.reading ? 'Assistant kiểm tra dữ kiện và sinh CLI trên trình duyệt.'
                : diagram ? 'Ảnh PNG hoặc JPEG.'
                : location.protocol === 'file:' ? 'Xử lý trên trình duyệt. Bản trực tuyến có DeepSeek để hiểu yêu cầu viết tự do.'
                : 'Baseline cơ bản xử lý trên máy. Chat trực tuyến gửi mô tả và thông số thiết kế, gồm hostname và IP, đến DeepSeek. Chỉ nhập dữ liệu được phép chia sẻ.'}</span>
              <button type="submit" className="button primary" disabled={busy || !storageReady ||
                (observation ? !consoleInput.trim() : fileProblem || (diagram ? Boolean(diagram.reading && !diagram.text?.trim()) : !input.trim() && !attachments.length))}>
                {pending ? 'Đang xử lý…' : observation ? 'Đọc kết quả' : diagram && !diagram.reading ? 'Đọc ảnh bằng DeepSeek' : 'Tạo / cập nhật CLI'}
              </button>
            </div>
          </form>
          {storageError && <p className="assistant-storage-error" role="status">{storageError}</p>}
        </section>

        <aside className="preview assistant-preview" aria-label="Xem trước CLI">
          <div className="preview-header">
            <span className="terminal-mark" aria-hidden="true">›_</span>
            <div><h2>{delivery?.title ?? sanPreviewTitle ?? panosPreviewTitle ?? switchPairPreviewTitle ?? (!showDesign ? 'Xem trước CLI' : target === 'device' ? workspace.project.device.hostname || evaluation.result.device?.product || 'Xem trước CLI' : batchActive?.hostname || 'Chọn switch')}</h2>
              <p>{delivery ? 'Xử lý cục bộ · '+delivery.files.length+' tệp đầu ra' : !showDesign ? 'Bản cấu hình theo yêu cầu của bạn' : target === 'device' ? `${evaluation.result.device?.os ?? workspace.project.device.vendor} ${workspace.project.device.version} · ${issueCount} lỗi · ${pendingCount} mục rà soát`
                : `${batchTemplate?.name ?? 'Chưa có mẫu'} · ${batch.devices.length} thiết bị trong đợt`}</p></div>
            <span className="preview-count">{consolePreview ? 'Lệnh chỉ đọc' : `${previewFiles.length} ${delivery ? 'tệp' : 'khối CLI'}`}</span>
          </div>
          {canReview && <div className="assistant-review-tabs" role="group" aria-label="Chế độ xem cấu hình">
            <button type="button" aria-pressed={!showReview} onClick={closeReview}>CLI</button>
            <button type="button" aria-pressed={showReview} onClick={() => { if (!review) openReview(); }}>Rà soát</button>
          </div>}
          <div className="preview-body assistant-preview-body">
            {consolePreview ? <CliPreview configs={[{ file: 'console-readonly.txt', title: consolePreview.title,
              cli: consolePreview.commands.join('\n') + '\n', exportable: false, detail: consolePreview.detail }]}
              file="" selectFile={setSelectedFile} showExportStatus={false} /> : showReview && review ? <div className="assistant-review-panel">
              {reviewIssues.length > 0 && <details className="assistant-review-list">
                <summary>Kết quả kiểm tra ({reviewIssues.length})</summary>
                <ul>{reviewIssues.map((issue, index) => <li key={`${issue.path}-${index}`}>
                  <button type="button" className="text-button" onClick={() => {
                    if (issue.path.startsWith('batch.')) void openBatch();
                    else openReview(issue);
                  }}>{issue.message}</button>
                </li>)}</ul>
              </details>}
              <AssistantObservationContext.Provider value={startObservation}>
                {target === 'device' && <App key={review.revision} embeddedReview startAtIssue={review.issue}
                  workspace={workspace} onWorkspaceChange={updateReviewWorkspace} />}
                {target === 'switch-batch' && batchWorkspace && batchActive && batchResult && <App key={`${batchActive.id}-${review.revision}`}
                  embeddedReview workspace={batchWorkspace} onWorkspaceChange={updateBatchWorkspace}
                  editor={{ kind: 'device', title: batchActive.hostname, onBack: closeReview, initialIssue: review.issue,
                    preview: { project: batchResult.resolved, result: batchResult.result }, openBatchIssue: () => void openBatch() }} />}
              </AssistantObservationContext.Provider>
            </div> : <>
            {repair ? <div className="assistant-delivery">
              <p>{repair.summary}</p>
              <button type="button" className="button secondary" disabled={busy} onClick={exportDelivery}>Tải gói sửa ZIP</button>
              <button type="button" className="button secondary" disabled={busy} onClick={() => { setRepair(undefined); setSelectedFile(''); }}>Xem gói thiết kế</button>
            </div> : delivery && <div className="assistant-delivery">
              <p>{delivery.summary}</p>
              {Boolean(delivery.files.length) && <button type="button" className="button secondary" disabled={busy} onClick={exportDelivery}>Tải gói kỹ thuật ZIP</button>}
              {delivery.topology && Boolean(delivery.factoryReviewHosts?.length) && <button type="button" className="button secondary" disabled={busy || fileProblem}
                onClick={confirmTopologyReview}>Xác nhận đã hoàn tất kiểm tra nêu trên</button>}
              {progress.ipsecPair && [...delivery.files, ...delivery.previewFiles ?? []].some(file => file.name.endsWith('/04-vpn.cli')) &&
                <button type="button" className="button secondary" style={{ marginInlineStart: 6 }}
                  disabled={busy} onClick={() => void answerIpsecCheck('Kiểm tra VPN')}>Kiểm tra VPN</button>}
            </div>}
            {showDesign && target === 'device' && !previewBlocked && evaluation.result.files.length > 0 &&
              <div className="assistant-review-download"><button className="button secondary" type="button" disabled={busy} onClick={exportSingle}>Tải gói review ZIP</button></div>}
            {showDesign && isSanDesign && sanSides.length > 1 && <div className="assistant-batch-strip">
              <label htmlFor="assistant-san-fabric">Fabric xem trước</label>
              <select id="assistant-san-fabric" value={sanPreviewSide}
                onChange={event => { setSanPreviewSide(event.target.value as SanSide | ''); setSelectedFile(''); }}>
                <option value="">Cả hai fabric</option>
                {sanSides.map(side => <option key={side} value={side}>Fabric {side}</option>)}
              </select>
            </div>}
            {showDesign && target === 'switch-batch' && <div className="assistant-batch-strip">
              <label htmlFor="assistant-batch-device">Thiết bị xem trước</label>
              <select id="assistant-batch-device" value={batchActive?.id ?? ''} onChange={(event) => setSelectedBatchId(event.target.value)}>
                {!batch.devices.length && <option value="">Chưa có switch</option>}
                {batch.devices.map((row) => <option key={row.id} value={row.id}>{row.hostname || 'Chưa có hostname'} · {row.managementCidr || 'Chưa có IP'}</option>)}
              </select>
              <button type="button" className="button secondary" onClick={() => void exportBatch()} disabled={!batch.devices.some(row => row.selected) || savingDraft}>
                {savingDraft ? 'Đang kiểm tra…' : 'Xuất ZIP'}</button>
              {exportState && <p role="status">{exportState}</p>}
            </div>}
            {previewBlocked && <div className="assistant-preview-alert" role="status">
              <strong>{target === 'device' ? `${issueCount} mục cần sửa` : 'Switch chưa sẵn sàng xuất'}</strong>
              <ul>{issueText(target === 'device' ? evaluation.result.issues : batchIssues).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
              <button type="button" onClick={() => openReview(activeIssues.find(issue => assistantHasBlockingErrors([issue])))}>
                Mở mục cần sửa →
              </button>
            </div>}
            {delivery && !previewFiles.length ? null : !previewFiles.length ? <div className="preview-empty assistant-preview-empty">
              <h3>{pending ? 'Đang xử lý yêu cầu…' : progress.pendingFrom ? 'Yêu cầu chưa tạo được CLI mới' : target === 'device' ? 'Mô tả model và thiết kế để bắt đầu' : 'Mô tả mẫu switch và danh sách thiết bị'}</h3>
              <p>{progress.pendingFrom ? 'Xem phản hồi trong cuộc trò chuyện để tiếp tục.' : target === 'device' ? 'CLI sẽ cập nhật ngay khi bộ sinh có đủ thông tin theo catalog.' : 'Assistant tạo mẫu trên giao diện, kiểm tra từng dòng và xuất cả gói ZIP.'}</p>
            </div> : <CliPreview configs={previewFiles} file={selectedFile} selectFile={setSelectedFile} showExportStatus={true} copyDisabled={previewBlocked} />}
            {showDesign && target === 'device' && !previewBlocked && assistantHasReviewGates(evaluation.result.issues) &&
              <p className="assistant-preview-footnote">{isSanDesign ? 'ZIP chứa các bước đã đủ điều kiện của từng fabric. Xem checklist trước khi nạp CLI.'
                : 'Preview CLI vẫn sao chép được. Hoàn tất các mục rà soát trong checklist trước khi xuất tệp dùng chung.'}</p>}
            {showDesign && target === 'switch-batch' && !previewBlocked && (batchPending || assistantHasReviewGates(batchIssues)) &&
              <p className="assistant-preview-footnote">Preview CLI vẫn sao chép được. Xác nhận trạng thái từng switch trước khi xuất ZIP.</p>}
            </>}
          </div>
        </aside>
      </ResizableWorkspace>
    </main>
  </>;
}
