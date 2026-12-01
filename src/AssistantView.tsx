import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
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
  type AssistantSessionRecord } from './assistantStore';
import { emptySwitchBatch, evaluateBatchDevice, type BatchDeviceResult, type SwitchBatchWorkspace } from './switchFleet';
import { readSwitchBatchDraft, serializeSwitchBatchDraft } from './switchFleetDraft';
import { exportSwitchBatch } from './switchFleetExport';
import './assistant.css';

type Target = 'device' | 'switch-batch';
type Props = {
  workspace: WorkspaceDraft;
  setWorkspace: Dispatch<SetStateAction<WorkspaceDraft>>;
  batch: SwitchBatchWorkspace;
  setBatch: Dispatch<SetStateAction<SwitchBatchWorkspace>>;
  onOpenWizard: () => void;
  onOpenBatch: () => void;
};

const storageErrorText = 'Không mở được vùng lưu cục bộ. Chat và bản nháp chưa được lưu trên máy.';
const commandLine = /^\s*(?:config(?:ure)?\s|show\s|set\s|unset\s|edit\s|delete\s|next\s*$|end\s*$|interface\s|router\s|vlan\s|system-view\s|undo\s|commit\s*$|ip address\s)/im;
const credentialText = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:set\s+(?:admin-)?(?:password|passwd|secret|token|community|psksecret)|(?:password|passwd|secret|token|api[_ -]?key|private[_ -]?key|community)\s*[:=])\s*["']?[^\s"']{6,})/i;

function issueText(issues: Issue[], count = 4) {
  return issues.filter((issue) => issue.severity === 'error' && assistantHasBlockingErrors([issue]))
    .slice(0, count).map(({ message }) => message);
}

function looksLikeConfiguration(text: string) {
  if (credentialText.test(text)) return true;
  const lines = text.split(/\r?\n/).filter((line) => commandLine.test(line));
  return lines.length >= 3;
}

function safeAssistantPlan(value: unknown): AssistantPlan | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const raw = value as Record<string, unknown>;
  if (typeof raw.message !== 'string' || raw.message.length > 6_000 || looksLikeConfiguration(raw.message) ||
    !Array.isArray(raw.clarifications) || !raw.clarifications.every((item) => typeof item === 'string' && item.length <= 1000 && !looksLikeConfiguration(item)) ||
    !Array.isArray(raw.assumptions) || !raw.assumptions.every((item) => typeof item === 'string' && item.length <= 1000 && !looksLikeConfiguration(item)) ||
    !raw.workspacePatch || typeof raw.workspacePatch !== 'object' || Array.isArray(raw.workspacePatch)) return;
  return raw as unknown as AssistantPlan;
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

function planText(plan: AssistantPlan, extra: string[] = []) {
  return [plan.message, ...plan.assumptions.map((item) => `Giả định: ${item}`),
    ...plan.clarifications.map((item) => `Cần bạn bổ sung: ${item}`), ...extra].filter(Boolean).join('\n\n');
}

export default function AssistantView({ workspace, setWorkspace, batch, setBatch, onOpenWizard, onOpenBatch }: Props) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [sessions, setSessions] = useState<AssistantSessionRecord[]>([]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [activeId, setActiveId] = useState('');
  const [target, setTarget] = useState<Target>('device');
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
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
    nextBatch: SwitchBatchWorkspace, nextTarget: Target, isActive = true) => {
    const previous = sessionsRef.current.find((session) => session.id === id);
    const firstUserText = nextMessages.find(({ role }) => role === 'user')?.content.trim();
    const title = firstUserText ? firstUserText.slice(0, 48) : previous?.title ?? 'Cuộc trò chuyện mới';
    const record: AssistantSessionRecord = { id, title, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now(),
      messages: nextMessages.slice(-40), workspaceDraft: serializeWorkspaceDraft(nextWorkspace),
      batchDraft: serializeSwitchBatchDraft(nextBatch), target: nextTarget };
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
          setSessions(saved.sessions); setActiveId(chosen.id); setMessages(chosen.messages); setTarget(chosen.target ?? 'device');
          try { setWorkspace(readWorkspaceDraft(chosen.workspaceDraft)); } catch { setStorageError('Bản nháp cũ chưa đọc được; bắt đầu từ thiết bị mặc định.'); }
          try { setBatch(readSwitchBatchDraft(chosen.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
          await setActiveAssistantSession(chosen.id);
        } else {
          const record = freshRecord(workspace, batch);
          setSessions([record]); setActiveId(record.id); setTarget(record.target);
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
    const timer = setTimeout(() => { void persist(activeId, messages, workspace, batch, target); }, 450);
    return () => clearTimeout(timer);
  }, [activeId, batch, messages, persist, pending, storageReady, target, workspace]);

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
  const batchResult = batchActive && batchTemplate ? evaluateBatchDevice(batchTemplate, batchActive) : undefined;
  const batchPreviewFiles = useMemo(() => batchConfigs(batchResult), [batchResult]);
  const batchBlocked = Boolean(batchResult && assistantHasBlockingErrors(batchResult.result.issues));
  const batchPending = Boolean(batchResult && batchResult.status === 'pending');
  const selectedTargetName = target === 'device' ? `${evaluation.result.device?.product ?? workspace.project.device.model} · ${workspace.project.device.version}`
    : `${batch.devices.length} switch · ${batch.templates.length} mẫu`;

  async function switchSession(id: string) {
    if (!id || id === activeId) return;
    if (activeId) await persist(activeId, messages, workspace, batch, target);
    const record = sessions.find((item) => item.id === id);
    if (!record) return;
    setActiveId(id); setMessages(record.messages); setTarget(record.target ?? 'device');
    try { setWorkspace(readWorkspaceDraft(record.workspaceDraft)); } catch { setStorageError('Bản nháp cuộc trò chuyện này chưa đọc được.'); }
    try { setBatch(readSwitchBatchDraft(record.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
    setRequestError(''); setSelectedBatchId('');
    await setActiveAssistantSession(id).catch(() => setStorageError(storageErrorText));
  }

  async function createConversation() {
    if (activeId) await persist(activeId, messages, workspace, batch, target);
    const record = freshRecord({ project: structuredClone(initialProject), values: {} }, emptySwitchBatch());
    setSessions((items) => [record, ...items]); setActiveId(record.id); setMessages([]); setTarget('device');
    setWorkspace({ project: structuredClone(initialProject), values: {} }); setBatch(emptySwitchBatch());
    setInput(''); setRequestError(''); setSelectedBatchId('');
    await saveAssistantSession(record, true).catch(() => setStorageError(storageErrorText));
  }

  async function removeConversation() {
    if (!activeId) return;
    const remaining = sessions.filter(({ id }) => id !== activeId);
    await removeAssistantSession(activeId).catch(() => setStorageError(storageErrorText));
    if (remaining[0]) {
      const record = remaining[0];
      setSessions(remaining); setActiveId(record.id); setMessages(record.messages); setTarget(record.target ?? 'device');
      try { setWorkspace(readWorkspaceDraft(record.workspaceDraft)); } catch { setStorageError('Bản nháp cuộc trò chuyện này chưa đọc được.'); }
      try { setBatch(readSwitchBatchDraft(record.batchDraft)); } catch { setBatch(emptySwitchBatch()); }
      await setActiveAssistantSession(record.id).catch(() => setStorageError(storageErrorText));
    } else {
      const record = freshRecord({ project: structuredClone(initialProject), values: {} }, emptySwitchBatch());
      setSessions([record]); setActiveId(record.id); setMessages([]); setTarget(record.target);
      setWorkspace({ project: structuredClone(initialProject), values: {} }); setBatch(emptySwitchBatch());
      await saveAssistantSession(record, true).catch(() => setStorageError(storageErrorText));
    }
  }

  async function openWizard() {
    if (activeId) await persist(activeId, messages, workspace, batch, target);
    onOpenWizard();
  }

  async function openBatch() {
    if (activeId) await persist(activeId, messages, workspace, batch, target);
    onOpenBatch();
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const text = input.trim();
    if (!text || pending) return;
    const requestMessages = [...messages, { id: localId(), role: 'user' as const, content: text, createdAt: Date.now() }];
    if (requestMessages.some((message) => looksLikeConfiguration(message.content))) {
      setRequestError('Tin nhắn có thể chứa mật khẩu, khóa hoặc CLI/console. Hãy xóa nội dung nhạy cảm và chỉ mô tả model, cổng, VLAN, IP cùng yêu cầu thiết kế.');
      return;
    }
    setInput(''); setRequestError(''); setPending(true); setMessages(requestMessages);
    try {
      if (location.protocol === 'file:') throw new Error('Mở bản Pages qua HTTPS và đăng nhập Cloudflare Access để dùng trợ lý. Bản file offline chỉ dùng được wizard.');
      const context = buildAssistantContext(workspace, batch, target, text);
      const response = await fetch('/api/assistant/turn', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ messages: requestMessages.slice(-20).map(({ role, content }) => ({ role, content })), context }),
      });
      const payload = await response.json() as { plan?: unknown; error?: string };
      if (!response.ok) throw new Error(payload.error ?? 'Không gửi được yêu cầu đến trợ lý.');
      const plan = safeAssistantPlan(payload.plan);
      if (!plan) throw new Error('Phản hồi của trợ lý chưa đúng định dạng. Chưa cập nhật bản nháp.');
      let appliedText: string[] = [];
      let nextTarget = target;
      if (target === 'switch-batch' || plan.switchBatchPatch) {
        const applied = applyAssistantSwitchBatchPatch(batch, workspace, plan.switchBatchPatch);
        if (plan.switchBatchPatch) setBatch(applied.batch);
        nextTarget = 'switch-batch'; setTarget(nextTarget);
        appliedText = issueText(applied.issues);
      } else {
        if (Object.keys(plan.workspacePatch).length) {
          const applied = applyAssistantWorkspacePatch(workspace, plan.workspacePatch);
          setWorkspace(applied.workspace);
          appliedText = issueText(applied.issues);
        }
      }
      const answer: AssistantMessage = { id: localId(), role: 'assistant', content: planText(plan, appliedText), createdAt: Date.now() };
      const nextMessages = [...requestMessages, answer];
      setMessages(nextMessages);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không gửi được yêu cầu đến trợ lý.';
      setRequestError(message);
      setMessages((items) => [...items, { id: localId(), role: 'assistant', content: `Chưa xử lý được yêu cầu. ${message}`, createdAt: Date.now() }]);
    } finally {
      setPending(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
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
  const previewFiles = target === 'device' ? singleConfigs : batchPreviewFiles;
  const previewBlocked = target === 'device' ? singleBlocked : batchBlocked;

  return <>
    <header className="topbar assistant-topbar">
      <div className="topbar-inner">
        <span className="app-mark" aria-hidden="true"><i /><i /></span>
        <span className="app-name">Network Config Assistant</span>
        <span className="app-section">Soạn bằng hội thoại</span>
        <button type="button" className="mode-switch" onClick={() => void openWizard()}>Trình soạn chi tiết</button>
        <button type="button" className="mode-switch" onClick={() => void openBatch()}>Bảng switch</button>
        <span className="offline assistant-access"><span aria-hidden="true" /> DeepSeek · Cloudflare Access</span>
      </div>
    </header>
    <main className="assistant-workspace">
      <div className="assistant-heading">
        <div><h1>Thiết kế mạng, nhận CLI ngay</h1>
          <p>{selectedTargetName} · Baseline và lệnh lấy từ bộ kiểm tra theo model</p></div>
        <div className="assistant-heading-actions">
          <label className="assistant-session-label" htmlFor="assistant-session">Cuộc trò chuyện</label>
          <select id="assistant-session" value={activeId} onChange={(event) => void switchSession(event.target.value)} disabled={!storageReady || pending}>
            {sessions.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
          <button type="button" className="button secondary" onClick={() => void createConversation()} disabled={!storageReady || pending}>Cuộc trò chuyện mới</button>
          <button type="button" className="button secondary assistant-delete" onClick={() => void removeConversation()} disabled={!activeId || pending}>Xóa</button>
        </div>
      </div>
      <ResizableWorkspace>
        <section className="step-panel assistant-chat-panel" aria-label="Network Config Assistant">
          <div className="assistant-panel-heading">
            <div><h2>Thiết kế qua chat</h2><p>Nêu model, phiên bản và thông số mạng theo cách của bạn.</p></div>
            <div className="assistant-target" role="group" aria-label="Loại cấu hình">
              <button type="button" aria-pressed={target === 'device'} onClick={() => setTarget('device')}>Một thiết bị</button>
              <button type="button" aria-pressed={target === 'switch-batch'} onClick={() => setTarget('switch-batch')}>Switch hàng loạt</button>
            </div>
          </div>
          <div className="assistant-chat-scroll" ref={messageList} aria-live="polite">
            {!messages.length && <div className="assistant-welcome">
              <span className="assistant-eyebrow">NETWORK CONFIG ASSISTANT</span>
              <h3>Mô tả cấu hình bằng một tin nhắn</h3>
              <p>Tôi chuyển thiết kế thành dữ liệu có cấu trúc, kiểm tra theo catalog rồi dùng engine hiện có để tạo CLI. Nếu còn thiếu dữ liệu, tôi hỏi ngay trong chat.</p>
              <button type="button" onClick={() => { setTarget('device'); setInput('FortiGate 200F, FortiOS 7.6.7 build 3704, hostname FW-A. Tạo HA Active/Passive, peer FW-B, heartbeat dùng ha và port16, group name DC-HA, group ID 10.'); inputRef.current?.focus(); }}>
                Thử: FortiGate HA
              </button>
              <button type="button" onClick={() => { setTarget('switch-batch'); setInput('Tạo mẫu switch Cisco Catalyst 1000, access VLAN 20 trên gi1/0/1-24, thêm 5 switch với hostname SW-01 đến SW-05 và IP quản trị lần lượt 10.20.0.11/24 đến 10.20.0.15/24.'); inputRef.current?.focus(); }}>
                Thử: switch hàng loạt
              </button>
            </div>}
            {messages.map((message) => <article key={message.id} className={`assistant-message assistant-message--${message.role}`}>
              <span>{message.role === 'user' ? 'Bạn' : 'Trợ lý'}</span><p>{message.content}</p>
            </article>)}
            {pending && <div className="assistant-thinking" role="status"><span /> Đang phân tích thiết kế và kiểm tra danh mục…</div>}
          </div>
          <form className="assistant-composer" onSubmit={(event) => void send(event)}>
            {requestError && <p className="assistant-error" role="alert">{requestError}</p>}
            <textarea ref={inputRef} value={input} onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }}
              placeholder="Ví dụ: FortiGate 200F HA, LACP port1+port2 tên ABCXYZ, VLAN 20 USERS 10.1.1.1/24…"
              rows={3} maxLength={8_000} aria-label="Mô tả thiết kế mạng" disabled={pending} />
            <div className="assistant-composer-footer">
              <span>Thiết kế, gồm hostname/IP, được gửi đến DeepSeek. Không gửi password, CLI hoặc kết quả console. Bản nháp lưu trên trình duyệt.</span>
              <button type="submit" className="button primary" disabled={pending || !input.trim()}>{pending ? 'Đang xử lý…' : 'Tạo / cập nhật CLI'}</button>
            </div>
          </form>
          {storageError && <p className="assistant-storage-error" role="status">{storageError}</p>}
        </section>

        <aside className="preview assistant-preview" aria-label="Xem trước CLI">
          <div className="preview-header">
            <span className="terminal-mark" aria-hidden="true">›_</span>
            <div><h2>{target === 'device' ? workspace.project.device.hostname || evaluation.result.device?.product || 'Xem trước CLI' : batchActive?.hostname || 'Chọn switch'}</h2>
              <p>{target === 'device' ? `${evaluation.result.device?.os ?? workspace.project.device.vendor} ${workspace.project.device.version} · ${issueCount} lỗi · ${pendingCount} mục rà soát`
                : `${batchTemplate?.name ?? 'Chưa có mẫu'} · ${batch.devices.length} thiết bị trong đợt`}</p></div>
            <span className="preview-count">{previewFiles.length} khối CLI</span>
          </div>
          <div className="preview-body assistant-preview-body">
            {target === 'switch-batch' && <div className="assistant-batch-strip">
              <label htmlFor="assistant-batch-device">Thiết bị xem trước</label>
              <select id="assistant-batch-device" value={batchActive?.id ?? ''} onChange={(event) => setSelectedBatchId(event.target.value)}>
                {!batch.devices.length && <option value="">Chưa có switch</option>}
                {batch.devices.map((row) => <option key={row.id} value={row.id}>{row.hostname || 'Chưa có hostname'} · {row.managementCidr || 'Chưa có IP'}</option>)}
              </select>
              <button type="button" className="button secondary" onClick={() => void exportBatch()} disabled={!batch.devices.length || savingDraft}>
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
              <h3>{target === 'device' ? 'Mô tả model và thiết kế để bắt đầu' : 'Mô tả mẫu switch và danh sách thiết bị'}</h3>
              <p>{target === 'device' ? 'CLI sẽ cập nhật ngay khi bộ sinh có đủ thông tin theo catalog.' : 'Assistant tạo mẫu trên giao diện, kiểm tra từng dòng và xuất cả gói ZIP.'}</p>
            </div> : <CliPreview configs={previewFiles} file={selectedFile} selectFile={setSelectedFile} showExportStatus={false} copyDisabled={previewBlocked} />}
            {target === 'device' && !previewBlocked && assistantHasReviewGates(evaluation.result.issues) &&
              <p className="assistant-preview-footnote">Preview CLI vẫn sao chép được. Hoàn tất các mục rà soát trong checklist trước khi xuất tệp dùng chung.</p>}
            {target === 'switch-batch' && !previewBlocked && (batchPending || assistantHasReviewGates(batchIssues)) &&
              <p className="assistant-preview-footnote">Preview CLI vẫn sao chép được. Xác nhận trạng thái từng switch trước khi xuất ZIP.</p>}
          </div>
        </aside>
      </ResizableWorkspace>
    </main>
  </>;
}
