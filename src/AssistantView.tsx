import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { strToU8, zipSync } from 'fflate';
import { checkAssistantDesignFacts } from './assistantDesignFacts';
import { checkPlanTarget, requestedScope } from './assistantIntent';
import { localCatalogBaselinePlan } from './assistantCatalogBaseline';
import { localFortiGatePlan } from './assistantLocal';
import { parseAssistantBaselineInput } from './assistantBaselineInput';
import { readAssistantPlan } from './assistantPlanValidation';
import { encodeAssistantTurn } from './assistantTurn';
import { initialProject } from './App';
import CliPreview, { type CliPreviewFile } from './CliPreview';
import ResizableWorkspace from './ResizableWorkspace';
import type { AssistantMessage, AssistantPlan } from './assistantContract';
import { applyAssistantSwitchBatchPatch, applyAssistantWorkspacePatch, assistantHasBlockingErrors, assistantHasReviewGates, buildAssistantContext } from './assistantPatch';
import { readWorkspaceDraft, serializeWorkspaceDraft, type WorkspaceDraft } from './draft';
import { evaluateWorkspace } from './evaluateWorkspace';
import type { Issue } from './model';
import type { Generation } from './generate';
import { readAssistantStore, removeAssistantSession, saveAssistantSession, setActiveAssistantSession,
  type AssistantSessionRecord, type AssistantProgress } from './assistantStore';
import { batchSelectionResults, emptySwitchBatch, evaluateBatchDevice, type BatchDeviceResult, type SwitchBatchWorkspace } from './switchFleet';
import { readSwitchBatchDraft, serializeSwitchBatchDraft } from './switchFleetDraft';
import { exportSwitchBatch } from './switchFleetExport';
import './assistant.css';

type Target = 'device' | 'switch-batch';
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

function planText(plan: AssistantPlan) {
  return [plan.message, ...plan.assumptions.map((item) => `Giả định: ${item}`),
    ...plan.clarifications.map((item) => `Cần bạn bổ sung: ${item}`)].filter(Boolean).join('\n\n');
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
  const busy = pending || changingSession;
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [exportState, setExportState] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const messageList = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const persist = useCallback(async (id: string, nextMessages: AssistantMessage[], nextWorkspace: WorkspaceDraft,
    nextBatch: SwitchBatchWorkspace, nextTarget: Target, nextProgress: AssistantProgress, isActive = true) => {
    const previous = sessionsRef.current.find((session) => session.id === id);
    const firstUserText = nextMessages.find(({ role }) => role === 'user')?.content.trim();
    const title = firstUserText ? firstUserText.slice(0, 48) : previous?.title ?? 'Cuộc trò chuyện mới';
    const record: AssistantSessionRecord = { id, title, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now(),
      messages: nextMessages.slice(-40), workspaceDraft: serializeWorkspaceDraft(nextWorkspace),
      batchDraft: serializeSwitchBatchDraft(nextBatch), target: nextTarget, progress: nextProgress };
    try {
      await saveAssistantSession(record, isActive);
      setSessions((items) => [record, ...items.filter((item) => item.id !== id)].sort((a, b) => b.updatedAt - a.updatedAt));
      setStorageError('');
      return record;
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : storageErrorText);
      return record;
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
    if (!storageReady || !activeId || pending) return;
    const timer = setTimeout(() => { void persist(activeId, messages, workspace, batch, target, progress); }, 450);
    return () => clearTimeout(timer);
  }, [activeId, batch, messages, persist, pending, storageReady, target, progress, workspace]);

  useEffect(() => { setSelectedFile(''); }, [target, selectedBatchId]);

  useEffect(() => {
    const element = messageList.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, pending]);

  const evaluation = useMemo(() => evaluateWorkspace(workspace), [workspace]);
  const singleConfigs = useMemo(() => configsFor(evaluation.result), [evaluation.result]);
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
  const hasDesign = target === 'device' ? progress.deviceIdentified : batch.templates.length > 0;
  const showDesign = hasDesign && !progress.pendingFrom && !pending;
  const selectedTargetName = target === 'device' ? `${evaluation.result.device?.product ?? workspace.project.device.model} · ${workspace.project.device.version}`
    : `${batch.devices.length} switch · ${batch.templates.length} mẫu`;

  async function changeSession(action: () => Promise<void>) {
    setChangingSession(true);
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
    const record = freshRecord({ project: structuredClone(initialProject), values: {} }, emptySwitchBatch());
    setSessions((items) => [record, ...items]); setActiveId(record.id); setMessages([]); setTarget('device'); setProgress({ deviceIdentified: false });
    setWorkspace({ project: structuredClone(initialProject), values: {} }); setBatch(emptySwitchBatch());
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

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const raw = input.trim();
    if (!raw || busy || !storageReady) return;
    const parsed = parseAssistantBaselineInput(raw);
    if (parsed.kind === 'error') { setRequestError(parsed.message); return; }
    const localOnly = parsed.kind === 'baseline' || Boolean(progress.localBaselinePending);
    const text = parsed.kind === 'baseline' ? parsed.text : raw;
    const user: AssistantMessage = { id: localId(), role: 'user', content: text, createdAt: Date.now() };
    const requestMessages = [...messages, user];
    const pendingIndex = progress.pendingFrom ? messages.findIndex(item => item.id === progress.pendingFrom) : -1;
    const turns = requestMessages.slice(pendingIndex >= 0 ? pendingIndex : -1)
      .filter(item => item.role === 'user').map(item => item.content);
    const hold = pendingIndex >= 0 ? progress.pendingFrom : user.id;
    let nextWorkspace = workspace, nextBatch = batch, nextTarget = target;
    let nextProgress: AssistantProgress = { ...progress, pendingFrom: hold, localBaselinePending: localOnly };
    let content: string;
    setInput(''); setRequestError(''); setExportState(''); setPending(true); setMessages(requestMessages);
    try {
      const scope = requestedScope(text);
      const canUseLocal = localOnly || (scope !== 'switch-batch' &&
        (target === 'device' || scope === 'device' || /(?:fortigate|\bfg-\d)/i.test(text)));
      const lastQuestion = messages.at(-1)?.content;
      let plan = canUseLocal ? localFortiGatePlan(turns, workspace, progress.deviceIdentified, lastQuestion) : undefined;
      if (canUseLocal && !plan && !localOnly) plan = localCatalogBaselinePlan(turns, workspace, progress.deviceIdentified, lastQuestion);
      if (!plan && turns.length > 1 && /^(?:tạo |cấu hình |baseline )?(?:baseline )?(?:FortiGate|FG-)/i.test(text)) {
        const fresh = localFortiGatePlan([text], workspace, false);
        if (fresh && !fresh.clarifications.length) plan = fresh;
      }
      const online = !plan;
      if (!plan) {
        if (localOnly) throw new Error('Baseline vừa nhập dành cho FortiGate. Hãy cho biết model FortiGate, firmware và hostname trong chat để xử lý trên máy.');
        if (location.protocol === 'file:') throw new Error('Yêu cầu này cần trợ lý trực tuyến. Mở ứng dụng qua Cloudflare Access để tiếp tục. Bản offline hỗ trợ baseline theo catalog và VLAN FortiGate có đủ tên, cổng cha, IP/CIDR.');
        const context = buildAssistantContext(workspace, batch, requestedScope(text) ?? target, text, {
          priorUserMessages: turns.slice(0, -1), hasDeviceTarget: progress.deviceIdentified,
        });
        const response = await fetch('/api/assistant/turn', {
          method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: encodeAssistantTurn(requestMessages, context),
        });
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Endpoint trợ lý chưa sẵn sàng. Kiểm tra phiên Cloudflare Access và cấu hình Worker.');
        const payload = await response.json() as { plan?: unknown; error?: string };
        if (!response.ok) throw new Error(payload.error ?? 'Không gửi được yêu cầu đến trợ lý.');
        plan = readAssistantPlan(payload.plan);
        if (!plan) throw new Error('Trợ lý trả về dữ liệu thiết kế không hợp lệ. Bản nháp trước vẫn được giữ.');
      }
      const templateName = plan.switchBatchPatch?.template?.name;
      const template = templateName ? batch.templates.find(item => item.name.toLowerCase() === templateName.toLowerCase())
        : batch.templates.length === 1 ? batch.templates[0] : undefined;
      const mismatch = !plan.clarifications.length && (checkPlanTarget(plan, turns,
        progress.deviceIdentified ? workspace.project.device : undefined, target, template?.workspace.project.device) ||
        (online ? checkAssistantDesignFacts(plan, turns, workspace, batch, progress.deviceIdentified) : undefined));
      if (mismatch || plan.clarifications.length) {
        content = mismatch || plan.clarifications.join('\n');
      } else if (plan.switchBatchPatch) {
        const applied = applyAssistantSwitchBatchPatch(batch, workspace, plan.switchBatchPatch);
        if (applied.rejected) content = issueText(applied.issues).join('\n') || 'Chưa thể áp dụng thay đổi cho đợt switch.';
        else {
          nextBatch = applied.batch; nextTarget = 'switch-batch'; nextProgress = { deviceIdentified: progress.deviceIdentified };
          const problems = issueText(applied.issues);
          content = problems.length ? ['Đã lưu bản nháp cho đợt switch. Cần sửa các mục sau trước khi xuất.', ...problems].join('\n') : planText(plan);
        }
      } else if (Object.keys(plan.workspacePatch).length) {
        const applied = applyAssistantWorkspacePatch(workspace, plan.workspacePatch);
        if (applied.rejected) content = issueText(applied.issues).join('\n') || 'Chưa thể áp dụng thay đổi cho thiết bị.';
        else {
          nextWorkspace = applied.workspace; nextTarget = 'device'; nextProgress = { deviceIdentified: true };
          const problems = issueText(applied.issues);
          content = problems.length ? ['Bản nháp cần bổ sung trước khi dùng CLI.', ...problems].join('\n') : planText(plan);
        }
      } else {
        content = planText(plan) || 'Bạn muốn tạo hoặc thay đổi phần cấu hình nào?';
        nextProgress = progress;
      }
    } catch (error) {
      content = error instanceof Error ? error.message : 'Không gửi được yêu cầu đến trợ lý.';
    }
    const nextMessages = [...requestMessages, { id: localId(), role: 'assistant' as const, content, createdAt: Date.now() }];
    setWorkspace(nextWorkspace); setBatch(nextBatch); setTarget(nextTarget); setProgress(nextProgress);
    setSelectedFile(''); setMessages(nextMessages);
    if (activeId) await persist(activeId, nextMessages, nextWorkspace, nextBatch, nextTarget, nextProgress);
    setPending(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function exportSingle() {
    const files = evaluation.result.files;
    const entries = Object.fromEntries(files.map(file => [file.name, strToU8(file.text)]));
    const stem = (workspace.project.device.hostname || 'network').replace(/[^A-Za-z0-9_.-]+/g, '-');
    downloadZip(zipSync(entries), `${stem}-review.zip`);
  }

  async function exportBatch() {
    if (!batch.devices.length) return;
    setSavingDraft(true); setExportState('Đang kiểm tra thiết bị và đóng gói ZIP…');
    try {
      const bytes = await exportSwitchBatch(batch);
      downloadZip(bytes, `${(batch.name || 'switch-batch').replace(/[^A-Za-z0-9_.-]+/g, '-')}.zip`);
      setExportState(`Đã tạo ZIP cho ${batch.devices.filter(({ selected }) => selected).length} switch.`);
    } catch (error) { setExportState(error instanceof Error ? error.message : 'Chưa xuất được ZIP.'); }
    finally { setSavingDraft(false); }
  }

  const issueCount = evaluation.result.issues.filter((issue) => assistantHasBlockingErrors([issue])).length;
  const pendingCount = evaluation.result.issues.filter((issue) => assistantHasReviewGates([issue])).length;
  const batchIssues = batchResult?.result.issues ?? [];
  const previewFiles = !showDesign ? [] : target === 'device' ? singleConfigs : batchPreviewFiles;
  const previewBlocked = showDesign && (target === 'device' ? singleBlocked : batchBlocked);

  return <>
    <header className="topbar assistant-topbar">
      <div className="topbar-inner">
        <span className="app-mark" aria-hidden="true"><i /><i /></span>
        <span className="app-name">Network Config Assistant</span>
        <span className="app-section">Soạn bằng hội thoại</span>
        <button type="button" className="mode-switch" disabled={busy || !storageReady} onClick={() => void openWizard()}>Trình soạn chi tiết</button>
        <button type="button" className="mode-switch" disabled={busy || !storageReady} onClick={() => void openBatch()}>Bảng switch</button>
        <span className="offline assistant-access"><span aria-hidden="true" /> {location.protocol === 'file:' ? 'Bản offline' : 'Trợ lý cấu hình'}</span>
      </div>
    </header>
    <main className="assistant-workspace">
      <div className="assistant-heading">
        <div><h1>Thiết kế mạng, nhận CLI ngay</h1>
          <p>{hasDesign ? selectedTargetName : 'Nhập yêu cầu để bắt đầu một bản cấu hình'}</p></div>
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
              <p>Nêu thiết bị, baseline và thay đổi cần làm. Với FortiGate, bạn có thể dán khối config system global cho hostname, timeout, múi giờ và TLS quản trị.</p>
              <button type="button" onClick={() => { setInput('Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, múi giờ Việt Nam, timeout 10 phút, NTP 192.0.2.10.'); inputRef.current?.focus(); }}>
                Baseline FortiGate
              </button>
              {location.protocol !== 'file:' && <button type="button" onClick={() => { setInput('Tạo cấu hình cho hai switch C1000-24T-4G-L chạy 15.2(7)E14. VLAN quản trị 20 tên MGMT, access cổng 1-12 vào VLAN 20. SW-01 dùng 192.0.2.11/24, SW-02 dùng 192.0.2.12/24.'); inputRef.current?.focus(); }}>
                Hai switch cùng mẫu
              </button>}
            </div>}
            {messages.map((message) => <article key={message.id} className={`assistant-message assistant-message--${message.role}`}>
              <span>{message.role === 'user' ? 'Bạn' : 'Trợ lý'}</span><p>{message.content}</p>
            </article>)}
            {pending && <div className="assistant-thinking" role="status"><span /> Đang phân tích thiết kế và kiểm tra danh mục…</div>}
          </div>
          <form className="assistant-composer" onSubmit={(event) => void send(event)}>
            {requestError && <p className="assistant-error" role="alert">{requestError}</p>}
            <textarea ref={inputRef} value={input} onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
              placeholder={hasDesign ? "Mô tả thay đổi tiếp theo…" : "Ví dụ: Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, timeout 10 phút."}
              rows={3} maxLength={8_000} aria-label="Mô tả thiết kế mạng" disabled={!storageReady || busy} />
            <div className="assistant-composer-footer">
              <span>{location.protocol === 'file:' ? 'Xử lý trên trình duyệt. Dùng bản trực tuyến cho thiết kế tự do, HA và switch hàng loạt.' : 'Baseline cơ bản xử lý trên máy. Chat trực tuyến gửi mô tả và thông số thiết kế, gồm hostname và IP, đến DeepSeek. Chỉ nhập dữ liệu được phép chia sẻ.'}</span>
              <button type="submit" className="button primary" disabled={busy || !storageReady || !input.trim()}>{pending ? 'Đang xử lý…' : 'Tạo / cập nhật CLI'}</button>
            </div>
          </form>
          {storageError && <p className="assistant-storage-error" role="status">{storageError}</p>}
        </section>

        <aside className="preview assistant-preview" aria-label="Xem trước CLI">
          <div className="preview-header">
            <span className="terminal-mark" aria-hidden="true">›_</span>
            <div><h2>{!showDesign ? 'Xem trước CLI' : target === 'device' ? workspace.project.device.hostname || evaluation.result.device?.product || 'Xem trước CLI' : batchActive?.hostname || 'Chọn switch'}</h2>
              <p>{!showDesign ? 'Bản cấu hình theo yêu cầu của bạn' : target === 'device' ? `${evaluation.result.device?.os ?? workspace.project.device.vendor} ${workspace.project.device.version} · ${issueCount} lỗi · ${pendingCount} mục rà soát`
                : `${batchTemplate?.name ?? 'Chưa có mẫu'} · ${batch.devices.length} thiết bị trong đợt`}</p></div>
            <span className="preview-count">{previewFiles.length} khối CLI</span>
          </div>
          <div className="preview-body assistant-preview-body">
            {showDesign && target === 'device' && !previewBlocked && evaluation.result.files.length > 0 &&
              <div className="assistant-review-download"><button className="button secondary" type="button" onClick={exportSingle}>Tải gói review ZIP</button></div>}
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
              <button type="button" onClick={() => target === 'device' ? void openWizard() : void openBatch()}>
                Mở phần cấu hình chi tiết →
              </button>
            </div>}
            {!previewFiles.length ? <div className="preview-empty assistant-preview-empty">
              <h3>{pending ? 'Đang xử lý yêu cầu…' : progress.pendingFrom ? 'Yêu cầu chưa tạo được CLI mới' : target === 'device' ? 'Mô tả model và thiết kế để bắt đầu' : 'Mô tả mẫu switch và danh sách thiết bị'}</h3>
              <p>{progress.pendingFrom ? 'Xem phản hồi trong cuộc trò chuyện để tiếp tục.' : target === 'device' ? 'CLI sẽ cập nhật ngay khi bộ sinh có đủ thông tin theo catalog.' : 'Assistant tạo mẫu trên giao diện, kiểm tra từng dòng và xuất cả gói ZIP.'}</p>
            </div> : <CliPreview configs={previewFiles} file={selectedFile} selectFile={setSelectedFile} showExportStatus={true} copyDisabled={previewBlocked} />}
            {showDesign && target === 'device' && !previewBlocked && assistantHasReviewGates(evaluation.result.issues) &&
              <p className="assistant-preview-footnote">Preview CLI vẫn sao chép được. Hoàn tất các mục rà soát trong checklist trước khi xuất tệp dùng chung.</p>}
            {showDesign && target === 'switch-batch' && !previewBlocked && (batchPending || assistantHasReviewGates(batchIssues)) &&
              <p className="assistant-preview-footnote">Preview CLI vẫn sao chép được. Xác nhận trạng thái từng switch trước khi xuất ZIP.</p>}
          </div>
        </aside>
      </ResizableWorkspace>
    </main>
  </>;
}
