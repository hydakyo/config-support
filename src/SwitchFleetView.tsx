import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import App from './App';
import CliPreview, { type CliPreviewFile } from './CliPreview';
import ResizableWorkspace from './ResizableWorkspace';
import { BatchAddDialog, BatchDialog, BatchTemplateDialog, type BatchAddOptions } from './SwitchBatchDialogs';
import { readWorkspaceDraft, type WorkspaceDraft } from './draft';
import type { Issue } from './model';
import { WorkspaceOverridesContext } from './workspaceOverrides';
import { managementVlans, supportsManagementVlan, switchAddresses } from './switchManagement';
import { allocateBatchAddresses, batchDeviceLimit, batchDraftMaxBytes, batchFields, batchSelectionResults, batchSwitchCatalog,
  batchReviewFields, confirmBatchFactory, effectiveBatchWorkspace, evaluateBatchDevice, newBatchDevice,
  newSwitchTemplate, parseBatchDeviceTable, recordDeviceEdit,
  type BatchDeviceResult, type SwitchBatchDevice, type SwitchBatchTemplate, type SwitchBatchWorkspace } from './switchFleet';
import { readSwitchBatchDraft, serializeSwitchBatchDraft } from './switchFleetDraft';
import { exportSwitchBatch, type BatchExportProgress } from './switchFleetExport';
import { isUnicastIpv4, validHostname } from './validator';
import './switch-fleet.css';

type BatchSetter = Dispatch<SetStateAction<SwitchBatchWorkspace>>;
type Editing = { kind: 'template' | 'device'; id: string; issue?: Issue; token: number };
const statusText = { ready: 'Sẵn sàng', pending: 'Cần xác nhận', missing: 'Thiếu thông tin', error: 'Có lỗi' };

function downloadLocal(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useBatchResults(batch: SwitchBatchWorkspace, activeId: string) {
  const [computed, setComputed] = useState<{ batch: SwitchBatchWorkspace; results: Map<string, BatchDeviceResult> }>();
  useEffect(() => {
    let canceled = false;
    const results = new Map<string, BatchDeviceResult>();
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    function next() {
      if (canceled) return;
      const end = Math.min(index + 4, batch.devices.length);
      while (index < end) {
        const row = batch.devices[index++];
        const template = batch.templates.find(({ id }) => id === row.templateId);
        if (template) results.set(row.id, evaluateBatchDevice(template, row));
      }
      setComputed({ batch, results: new Map(results) });
      if (index < batch.devices.length) timer = setTimeout(next, 0);
    }
    timer = setTimeout(next, 0);
    return () => { canceled = true; clearTimeout(timer); };
  }, [batch]);
  return useMemo(() => {
    const results = new Map(computed?.batch === batch ? computed.results : []);
    const active = batch.devices.find(({ id }) => id === activeId);
    const template = active && batch.templates.find(({ id }) => id === active.templateId);
    if (active && template) results.set(active.id, evaluateBatchDevice(template, active));
    return batchSelectionResults(batch, results);
  }, [batch, computed, activeId]);
}

function BatchPreview({ row, result, template, openIssue }: {
  row?: SwitchBatchDevice; result?: BatchDeviceResult; template?: SwitchBatchTemplate; openIssue: (issue: Issue) => void;
}) {
  const [file, setFile] = useState('');
  useEffect(() => setFile(''), [row?.id]);
  const configs = useMemo(() => {
    if (!result) return [];
    const generation = result.result;
    const hostConflict = generation.issues.some(({ path }) => path === 'batch.hostname');
    const ipConflict = generation.issues.some(({ path }) => path === 'batch.managementCidr');
    const byName = new Map<string, CliPreviewFile>();
    for (const block of generation.previewBlocks) byName.set(block.file, { ...block, exportable: false });
    for (const artifact of generation.files) if (artifact.name.endsWith('.cli')) byName.set(artifact.name, {
      file: artifact.name, cli: artifact.text, title: artifact.title ?? artifact.name, detail: artifact.detail, exportable: true,
    });
    return [...byName.values()].filter(({ file }) => !hostConflict && (!ipConflict || file === '01-baseline.cli'))
      .sort((a, b) => a.file.localeCompare(b.file));
  }, [result]);
  const issue = result?.result.issues.find(({ severity }) => severity === 'error');
  return <aside className="preview batch-preview" aria-label="Xem trước cấu hình hàng loạt">
    <div className="preview-header"><span className="terminal-mark" aria-hidden="true">›_</span>
      <div><h2 id="batch-preview-heading" tabIndex={-1}>{row?.hostname || 'Xem trước CLI'}</h2>
        <p>{template ? `${template.name} · ${template.workspace.project.device.model}` : 'Chọn một switch trong bảng'}</p></div>
      {row && <span className="preview-count">{configs.length} khối CLI</span>}
    </div>
    <div className="preview-body">
      {issue && <div className="ha-preview-next cli-preview-note" role="status"><p>{issue.message}</p>
        <button className="text-button" onClick={() => openIssue(issue)}>Đi tới mục cần sửa →</button></div>}
      {configs.length ? <CliPreview configs={configs} file={file} selectFile={setFile} showExportStatus />
        : <div className="preview-empty preview-empty--hostname"><h3>{row ? 'Đang chờ thông số hợp lệ' : 'Chọn switch để xem CLI'}</h3>
          <p>{row ? 'CLI cập nhật ngay khi thông số của switch hợp lệ.' : 'Thêm thiết bị hoặc chọn một dòng trong bảng bên trái.'}</p></div>}
    </div>
  </aside>;
}

function BatchWorkspaceEditor({ batch, setBatch, editing, result, close, save, feedback, openBatchIssue }: {
  batch: SwitchBatchWorkspace; setBatch: BatchSetter; editing: Editing; result?: BatchDeviceResult; close: () => void; save: () => void; feedback: string;
  openBatchIssue: (issue: Issue) => void;
}) {
  const row = editing.kind === 'device' ? batch.devices.find(({ id }) => id === editing.id) : undefined;
  const template = batch.templates.find(({ id }) => id === (row?.templateId ?? editing.id))!;
  const workspace = row ? effectiveBatchWorkspace(template, row) : template.workspace;
  const update = useCallback<Dispatch<SetStateAction<WorkspaceDraft>>>((action) => {
    setBatch((current) => {
      const currentRow = editing.kind === 'device' ? current.devices.find(({ id }) => id === editing.id) : undefined;
      const currentTemplate = current.templates.find(({ id }) => id === (currentRow?.templateId ?? editing.id));
      if (!currentTemplate) return current;
      const before = currentRow ? effectiveBatchWorkspace(currentTemplate, currentRow) : currentTemplate.workspace;
      const next = typeof action === 'function' ? action(before) : action;
      if (currentRow) return { ...current, devices: current.devices.map((item) => item.id === currentRow.id
        ? recordDeviceEdit(currentTemplate, item, next) : item) };
      const platform = Object.fromEntries(Object.entries(next.project.platform ?? {}).filter(([key]) => !batchReviewFields.has(key)));
      const design: WorkspaceDraft = { values: next.values, project: {
        device: { ...currentTemplate.workspace.project.device, hostname: '' }, profile: next.project.profile,
        baseline: next.project.baseline, physical: [], aggregates: [], vlans: [], platform,
      } };
      return { ...current, templates: current.templates.map((item) => item.id === currentTemplate.id ? { ...item, workspace: design } : item) };
    });
  }, [editing.id, editing.kind, setBatch]);
  const overrideFields = useMemo(() => new Set(Object.keys(row?.baselineOverrides ?? {}).map((key) => `platform.${key}`)), [row?.baselineOverrides]);
  const reset = (path: string) => setBatch((current) => ({ ...current, devices: current.devices.map((item) => {
    if (item.id !== row?.id) return item;
    const baselineOverrides = { ...item.baselineOverrides }; delete baselineOverrides[path.replace(/^platform\./, '')];
    return { ...item, baselineOverrides };
  }) }));
  const vlans = managementVlans(template.workspace);
  const canManage = supportsManagementVlan(template.workspace);
  const toolbar = editing.kind === 'template' ? <div className="batch-editor-toolbar">
    <div className="field"><label htmlFor="batch-edit-name">Tên mẫu</label><input id="batch-edit-name" value={template.name}
      onChange={(event) => setBatch((current) => ({ ...current, templates: current.templates.map((item) => item.id === template.id ? { ...item, name: event.target.value } : item) }))} /></div>
    <div className="field"><label htmlFor="batch-management-vlan">VLAN quản trị của mẫu</label>
      <select id="batch-management-vlan" value={template.managementVlanId} disabled={!canManage}
        onChange={(event) => setBatch((current) => ({ ...current, templates: current.templates.map((item) => item.id === template.id ? { ...item, managementVlanId: event.target.value } : item) }))}>
        <option value="">Để IP quản trị ngoài mẫu</option>
        {template.managementVlanId && !vlans.some(({ id }) => id === template.managementVlanId) && <option value={template.managementVlanId}>{template.managementVlanId} · cần khai báo lại</option>}
        {vlans.map(({ id, name }) => <option key={id} value={id}>{id} · {name}</option>)}
      </select></div>
    <p className="field-hint">{canManage ? 'Khai báo VLAN tại Interfaces rồi chọn làm VLAN quản trị. IP riêng lấy từ bảng thiết bị.'
      : 'Model này chưa hỗ trợ gán IP quản trị riêng trong chế độ hàng loạt. Có thể dùng mẫu baseline, VLAN và cổng.'}</p>
  </div> : <div className="batch-editor-toolbar batch-override-tools">
    <span>Mẫu <strong>{template.name}</strong></span>
    {row?.interfacesOverride && <button className="button secondary" onClick={() => setBatch((current) => ({ ...current,
      devices: current.devices.map((item) => item.id === row.id ? { ...item, interfacesOverride: undefined, reviews: undefined } : item) }))}>
      Interfaces đã chỉnh riêng · Dùng mẫu
    </button>}
    {!row?.interfacesOverride && <span className="field-hint">Interfaces đang theo mẫu</span>}
  </div>;
  return <WorkspaceOverridesContext.Provider value={{ fields: overrideFields, reset }}>
    <App workspace={workspace} onWorkspaceChange={update} editor={{ kind: editing.kind, title: editing.kind === 'template'
      ? `Mẫu · ${template.name || 'Chưa đặt tên'}` : row?.hostname || 'Thông số riêng của switch', onBack: close,
      initialIssue: editing.issue, openBatchIssue, toolbar: <>{toolbar}{feedback && <p className="batch-global-feedback" role="status">{feedback}</p>}</>,
      preview: result && { project: result.workspace.project, result: result.result } }}
      headerTools={<div className="draft-actions"><button className="button secondary" onClick={save}>Lưu đợt</button><button className="button secondary" onClick={close}>Về bảng</button></div>} />
  </WorkspaceOverridesContext.Provider>;
}

export default function SwitchFleet({ batch, setBatch, source, close, onOpenAssistant }: {
  batch: SwitchBatchWorkspace; setBatch: BatchSetter; source: WorkspaceDraft; close: () => void;
  onOpenAssistant?: () => void;
}) {
  const [tab, setTab] = useState<'devices' | 'templates'>('devices');
  const [activeId, setActiveId] = useState(batch.devices[0]?.id ?? '');
  const [editing, setEditing] = useState<Editing>();
  const [modal, setModal] = useState<'add' | 'template' | 'paste' | 'confirm' | undefined>();
  const [clone, setClone] = useState<SwitchBatchTemplate>();
  const [templateSource, setTemplateSource] = useState<WorkspaceDraft>();
  const [paste, setPaste] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [assignTemplate, setAssignTemplate] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pendingBatch, setPendingBatch] = useState<SwitchBatchWorkspace>();
  const [undo, setUndo] = useState<SwitchBatchWorkspace>();
  const [focusTarget, setFocusTarget] = useState('');
  const [progress, setProgress] = useState<BatchExportProgress>();
  const exportController = useRef<AbortController | undefined>(undefined);
  const batchRef = useRef(batch); batchRef.current = batch;
  const draftFile = useRef<HTMLInputElement>(null);
  const templateFile = useRef<HTMLInputElement>(null);
  const rows = batch.devices;
  const selected = rows.filter(({ selected }) => selected);
  const editingTemplate = editing?.kind === 'template' ? batch.templates.find(({ id }) => id === editing.id) : undefined;
  const activeRow = editingTemplate ? rows.find(({ id, templateId }) => id === activeId && templateId === editingTemplate.id)
    ?? rows.find(({ templateId }) => templateId === editingTemplate.id) : rows.find(({ id }) => id === activeId) ?? rows[0];
  const results = useBatchResults(batch, activeRow?.id ?? '');
  const currentResult = activeRow && results.get(activeRow.id);
  const currentTemplate = activeRow && batch.templates.find(({ id }) => id === activeRow.templateId);
  const readyCount = selected.filter(({ id }) => results.get(id)?.ready).length;
  const allReady = selected.length > 0 && readyCount === selected.length;
  const shown = rows.filter((row) => {
    const template = batch.templates.find(({ id }) => id === row.templateId);
    const matches = `${row.hostname} ${template?.name} ${template?.workspace.project.device.model}`.toLowerCase().includes(search.toLowerCase());
    return matches && (filter === 'all' || (filter === 'selected' ? row.selected : filter === 'ready' ? results.get(row.id)?.ready : !results.get(row.id)?.ready));
  });
  const confirmable = selected.filter((row) => {
    const template = batch.templates.find(({ id }) => id === row.templateId);
    return template && batchFields(template.workspace).some(({ key }) => key === 'factoryReviewed');
  });
  useEffect(() => {
    if (exportController.current) { exportController.current.abort(); exportController.current = undefined; setProgress(undefined); }
  }, [batch]);
  useEffect(() => () => exportController.current?.abort(), []);
  useLayoutEffect(() => { if (focusTarget) { document.getElementById(focusTarget)?.focus(); setFocusTarget(''); } }, [focusTarget]);

  function updateRow(id: string, patch: Partial<SwitchBatchDevice>) {
    setBatch((current) => ({ ...current, devices: current.devices.map((row) => row.id === id ? { ...row, ...patch } : row) }));
  }
  function save() {
    try { downloadLocal('switch-batch-draft.json', serializeSwitchBatchDraft(batchRef.current), 'application/json;charset=utf-8'); setMessage('Đã yêu cầu tải bản nháp đợt.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Chưa lưu được đợt.'); }
  }
  function openEditor(kind: Editing['kind'], id: string, issue?: Issue) {
    setMessage('');
    if (kind === 'device') setActiveId(id);
    setEditing({ kind, id, issue, token: Date.now() });
  }
  function openIssue(row: SwitchBatchDevice, issue: Issue) {
    setActiveId(row.id);
    setSearch(''); setFilter('all');
    if (issue.path === 'batch.templateName') openEditor('template', row.templateId);
    else if (issue.path === 'batch.hostname' || issue.path === 'device.hostname') { setTab('devices'); setFocusTarget(`batch-host-${row.id}`); }
    else if (issue.path === 'batch.managementCidr' && !issue.message.includes('chưa có trong thiết kế')) { setTab('devices'); setFocusTarget(`batch-ip-${row.id}`); }
    else if (issue.path.startsWith('batch.')) openEditor('template', row.templateId, { ...issue, path: 'platform.vlans', section: 'interfaces' });
    else openEditor('device', row.id, issue);
  }
  function createTemplate(name: string, workspace: WorkspaceDraft) {
    if (batch.templates.some((template) => template.name.toLowerCase() === name.toLowerCase())) throw new Error('Tên mẫu đã có. Chọn tên khác.');
    const template = newSwitchTemplate(name, workspace);
    if (clone && supportsManagementVlan(template.workspace)) template.managementVlanId = clone.managementVlanId;
    setBatch((current) => ({ ...current, templates: [...current.templates, template] }));
    setModal(undefined); setClone(undefined); setTemplateSource(undefined); openEditor('template', template.id);
  }
  function addDevices(options: BatchAddOptions) {
    if (rows.length + options.count > batchDeviceLimit) throw new Error('Một đợt hỗ trợ tối đa 100 switch.');
    const template = batch.templates.find(({ id }) => id === options.templateId);
    if (!template) throw new Error('Chọn mẫu trước khi thêm switch.');
    const excluded = options.excluded.split(/[\s,]+/).filter(Boolean);
    if (excluded.some((value) => !isUnicastIpv4(value))) throw new Error('Nhập IPv4 unicast hợp lệ trong danh sách loại trừ.');
    const used = rows.flatMap((row) => {
      const source = batch.templates.find(({ id }) => id === row.templateId);
      return [row.managementCidr, ...(source ? switchAddresses(effectiveBatchWorkspace(source, row)) : [])];
    });
    const addresses = options.startCidr ? allocateBatchAddresses(options.startCidr, options.count, [...excluded, ...used]) : [];
    const existing = new Set(rows.map(({ hostname }) => hostname.toLowerCase()).filter(Boolean));
    const added = Array.from({ length: options.count }, (_, index) => {
      const hostname = options.prefix || options.suffix ? `${options.prefix}${String(options.start + index).padStart(options.digits, '0')}${options.suffix}` : '';
      if (hostname && (!validHostname(hostname) || existing.has(hostname.toLowerCase()))) throw new Error(`Hostname ${hostname} chưa hợp lệ hoặc đã có. Chỉnh quy tắc đánh số.`);
      if (hostname) existing.add(hostname.toLowerCase());
      return newBatchDevice(template.id, hostname, addresses[index] ?? '');
    });
    setBatch((current) => ({ ...current, devices: [...current.devices, ...added] }));
    setActiveId(added[0].id); setModal(undefined); setTab('devices');
  }
  async function exportZip() {
    const controller = new AbortController(); exportController.current = controller;
    const snapshot = batchRef.current;
    setMessage('');
    try {
      const bytes = await exportSwitchBatch(snapshot, controller.signal, setProgress);
      if (batchRef.current !== snapshot || controller.signal.aborted) return;
      downloadLocal('switch-batch-review.zip', new Uint8Array(bytes), 'application/zip');
      setMessage(`Đã yêu cầu tải cấu hình của ${snapshot.devices.filter(({ selected }) => selected).length} switch.`);
    } catch (error) {
      setMessage(error instanceof DOMException && error.name === 'AbortError' ? 'Đã hủy xuất. Dữ liệu hiện tại được giữ trong đợt.'
        : error instanceof Error ? error.message : 'Chưa xuất được ZIP.');
    } finally { if (exportController.current === controller) { exportController.current = undefined; setProgress(undefined); } }
  }
  async function loadFile(file: File, asTemplate: boolean) {
    try {
      if (file.size > (asTemplate ? 2 * 1024 * 1024 : batchDraftMaxBytes)) throw new Error('Bản nháp quá lớn để mở trong chế độ này.');
      const text = await file.text();
      if (asTemplate) {
        const workspace = readWorkspaceDraft(text);
        if (!batchSwitchCatalog.some((entry) => entry.vendor === workspace.project.device.vendor && entry.model === workspace.project.device.model) || workspace.project.deployment) throw new Error('Chọn bản nháp switch Ethernet standalone.');
        setTemplateSource(workspace); setClone(undefined); setModal('template');
      } else setPendingBatch(readSwitchBatchDraft(text));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Chưa mở được bản nháp.'); }
  }
  const canUseSource = !source.project.deployment && batchSwitchCatalog.some((entry) => entry.vendor === source.project.device.vendor && entry.model === source.project.device.model);

  if (editing && (editing.kind === 'template' ? batch.templates.some(({ id }) => id === editing.id) : rows.some(({ id }) => id === editing.id))) {
    return <BatchWorkspaceEditor key={`${editing.kind}/${editing.id}/${editing.token}`} batch={batch} setBatch={setBatch} editing={editing}
      result={currentResult} close={() => setEditing(undefined)} save={save} feedback={message}
      openBatchIssue={(issue) => { setEditing(undefined); if (activeRow) openIssue(activeRow, issue); }} />;
  }

  return <>
    <header className="topbar"><div className="topbar-inner"><span className="app-mark" aria-hidden="true"><i /><i /></span>
      <span className="app-name">Network Baseline</span><span className="app-section">Cấu hình hàng loạt</span>
      {onOpenAssistant && <button className="mode-switch" onClick={onOpenAssistant}>Network Assistant</button>}
      <button className="mode-switch" onClick={close}>Một thiết bị</button><span className="offline"><span aria-hidden="true" /> Offline</span>
    </div></header>
    <main className="workspace batch-workspace">
      <div className="intro"><div className="device-heading"><h1>{batch.name || 'Đợt cấu hình switch'}</h1>
        <p>{rows.length}/100 switch · {batch.templates.length} mẫu · Standalone</p></div>
        <div className="draft-actions"><button className="button secondary" onClick={save}>Lưu đợt</button>
          <button className="button secondary" onClick={() => draftFile.current?.click()}>Mở đợt</button></div>
      </div>
      <input ref={draftFile} type="file" hidden accept=".json,application/json" aria-label="Bản nháp đợt cấu hình" onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = ''; if (file) void loadFile(file, false);
      }} />
      <input ref={templateFile} type="file" hidden accept=".json,application/json" aria-label="Bản nháp switch làm mẫu" onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = ''; if (file) void loadFile(file, true);
      }} />
      <div className="batch-global-feedback" role="status">{message}
        {undo && <button className="text-button" onClick={() => { setBatch(undo); setUndo(undefined); setMessage('Đã hoàn tác.'); }}>Hoàn tác</button>}</div>
      <ResizableWorkspace>
        <section className="step-panel batch-panel" id="workspace-form" aria-label="Đợt cấu hình switch">
          <div className="batch-panel-toolbar">
            <div className="batch-tabs" role="group" aria-label="Nội dung hàng loạt">
              <button aria-pressed={tab === 'devices'} onClick={() => setTab('devices')}>Thiết bị ({rows.length})</button>
              <button aria-pressed={tab === 'templates'} onClick={() => setTab('templates')}>Mẫu ({batch.templates.length})</button>
            </div>
            <label className="batch-name-label">Tên đợt<input aria-label="Tên đợt cấu hình" value={batch.name}
              onChange={(event) => setBatch((current) => ({ ...current, name: event.target.value }))} placeholder="Đặt tên đợt" /></label>
          </div>
          <div className={`step-content batch-content${tab === 'devices' && rows.length ? ' batch-content--table' : ''}`}>
            {tab === 'templates' ? <>
              <div className="batch-actions"><button className="button primary" onClick={() => { setClone(undefined); setTemplateSource(undefined); setModal('template'); }}>Tạo mẫu</button>
                <button className="button secondary" onClick={() => templateFile.current?.click()}>Lấy từ bản nháp</button>
                {canUseSource && <button className="button secondary" onClick={() => { setTemplateSource(source); setClone(undefined); setModal('template'); }}>Dùng cấu hình đang mở</button>}</div>
              <div className="batch-template-list">
                {batch.templates.map((template) => {
                  const target = template.workspace.project.device;
                  const count = rows.filter(({ templateId }) => templateId === template.id).length;
                  return <article className="batch-template-card" key={template.id}>
                    <div><h2>{template.name || 'Mẫu chưa đặt tên'}</h2><p>{target.model} · {target.version}{target.build && ` build ${target.build}`}</p>
                      <p>{count} switch · {template.managementVlanId ? `VLAN quản trị ${template.managementVlanId}` : 'Chưa gắn IP quản trị'}</p></div>
                    <div className="batch-actions"><button className="button primary" onClick={() => openEditor('template', template.id)}>Sửa mẫu</button>
                      <button className="button secondary" onClick={() => { setClone(template); setTemplateSource(template.workspace); setModal('template'); }}>Nhân mẫu</button>
                      <button className="text-button" onClick={() => {
                        if (count) { setMessage(`Mẫu đang được ${count} switch sử dụng. Gán mẫu khác cho các dòng đó trước khi xóa.`); return; }
                        setUndo(batch); setBatch((current) => ({ ...current, templates: current.templates.filter(({ id }) => id !== template.id) })); setMessage('Đã xóa mẫu.');
                      }}>Xóa mẫu</button></div>
                  </article>;
                })}
              </div>
              {!batch.templates.length && <p className="batch-empty">Tạo mẫu baseline, VLAN, cổng và LACP để dùng chung cho các switch.</p>}
            </> : <>
              <div className="batch-actions batch-primary-actions">
                <button className="button primary" disabled={!batch.templates.length || rows.length >= batchDeviceLimit} onClick={() => setModal('add')}>Thêm switch</button>
                <button className="button secondary" disabled={!batch.templates.length} onClick={() => { setPaste(''); setModal('paste'); }}>Dán danh sách</button>
                <button className="button secondary" onClick={() => { setClone(undefined); setTemplateSource(undefined); setModal('template'); }}>Tạo mẫu</button>
              </div>
              {rows.length > 0 && <>
                <div className="batch-filters"><input type="search" aria-label="Tìm switch trong đợt" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tìm hostname hoặc mẫu" />
                  <select aria-label="Lọc trạng thái switch" value={filter} onChange={(event) => setFilter(event.target.value)}>
                    <option value="all">Tất cả trạng thái</option><option value="selected">Đã chọn</option><option value="ready">Sẵn sàng</option><option value="issues">Cần xử lý</option></select></div>
                <div className="batch-selection-actions"><span>{selected.length} đã chọn · {readyCount} sẵn sàng</span>
                  <select aria-label="Gán mẫu cho switch đã chọn" value={assignTemplate} disabled={!selected.length} onChange={(event) => {
                    const id = event.target.value; setAssignTemplate(''); if (!id) return;
                    const chosen = batch.templates.find((template) => template.id === id)!;
                    const affected = selected.filter((row) => row.templateId !== id);
                    setUndo(batch);
                    setBatch((current) => ({ ...current, devices: current.devices.map((row) => {
                      if (!row.selected || row.templateId === id) return row;
                      const old = current.templates.find((template) => template.id === row.templateId);
                      const sameTarget = old && JSON.stringify(old.workspace.project.device) === JSON.stringify(chosen.workspace.project.device);
                      return { ...row, templateId: id, baselineOverrides: sameTarget ? row.baselineOverrides : {},
                        interfacesOverride: sameTarget ? row.interfacesOverride : undefined, reviews: undefined };
                    }) }));
                    setMessage(`Đã gán mẫu cho ${affected.length} switch. Thông số chỉnh riêng theo model cũ được giữ trong Hoàn tác.`);
                  }}><option value="">Gán mẫu…</option>{batch.templates.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}</select>
                  <button className="button secondary" disabled={!confirmable.length} onClick={() => { setConfirmed(false); setModal('confirm'); }}>Xác nhận xuất xưởng</button>
                  <button className="text-button" disabled={!selected.length} onClick={() => {
                    setUndo(batch); setBatch((current) => ({ ...current, devices: current.devices.filter(({ selected }) => !selected) })); setMessage(`Đã xóa ${selected.length} dòng.`);
                  }}>Xóa dòng đã chọn</button>
                </div>
              </>}
              {!rows.length ? <div className="batch-empty"><h2>{batch.templates.length ? 'Thêm switch để bắt đầu' : 'Tạo mẫu đầu tiên'}</h2>
                <p>{batch.templates.length ? 'Nhập hostname và IP riêng cho từng switch hoặc thêm theo dải.' : 'Mẫu chứa cấu hình dùng chung. Bảng thiết bị giữ các thông số riêng.'}</p>
                {!batch.templates.length && <button className="button primary" onClick={() => { setTemplateSource(undefined); setModal('template'); }}>Tạo mẫu đầu tiên</button>}</div>
                : <div className="batch-table-wrap"><table className="batch-table"><thead><tr>
                  <th><input type="checkbox" aria-label="Chọn các switch đang hiển thị" checked={shown.length > 0 && shown.every(({ selected }) => selected)}
                    ref={(element) => { if (element) element.indeterminate = shown.some(({ selected }) => selected) && !shown.every(({ selected }) => selected); }}
                    onChange={(event) => { const visible = new Set(shown.map(({ id }) => id)); setBatch((current) => ({ ...current, devices: current.devices.map((row) => visible.has(row.id) ? { ...row, selected: event.target.checked } : row) })); }} /></th>
                  <th>Hostname</th><th>Mẫu cấu hình</th><th>IP quản trị/CIDR</th><th>Trạng thái</th><th>Chi tiết</th>
                </tr></thead><tbody>{shown.map((row, index) => {
                  const template = batch.templates.find(({ id }) => id === row.templateId);
                  const evaluated = results.get(row.id);
                  const issue = evaluated?.result.issues.find(({ severity }) => severity === 'error');
                  return <tr key={row.id} className={row.id === activeRow?.id ? 'batch-active-row' : undefined}
                    onClick={() => setActiveId(row.id)} onFocusCapture={() => setActiveId(row.id)}>
                    <td><input type="checkbox" aria-label={`Chọn switch ${index + 1}`} checked={row.selected} onChange={(event) => updateRow(row.id, { selected: event.target.checked })} /></td>
                    <td><input id={`batch-host-${row.id}`} aria-label={`Hostname switch ${index + 1}`} value={row.hostname} spellCheck={false}
                      aria-invalid={evaluated?.result.issues.some(({ path }) => path === 'batch.hostname' || path === 'device.hostname') || undefined}
                      onChange={(event) => updateRow(row.id, { hostname: event.target.value })} />
                      {(Object.keys(row.baselineOverrides).length > 0 || row.interfacesOverride) && <small>Đã chỉnh riêng</small>}</td>
                    <td><select aria-label={`Mẫu switch ${index + 1}`} value={row.templateId} onChange={(event) => {
                      const next = batch.templates.find(({ id }) => id === event.target.value)!;
                      const same = template && JSON.stringify(template.workspace.project.device) === JSON.stringify(next.workspace.project.device);
                      setUndo(batch); updateRow(row.id, { templateId: next.id, baselineOverrides: same ? row.baselineOverrides : {},
                        interfacesOverride: same ? row.interfacesOverride : undefined, reviews: undefined });
                      if (!same) setMessage('Đã đổi model theo mẫu mới. Có thể Hoàn tác để lấy lại thông số chỉnh riêng trước đó.');
                    }}>{batch.templates.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select><small>{template?.workspace.project.device.model}</small></td>
                    <td><input id={`batch-ip-${row.id}`} aria-label={`IP quản trị switch ${index + 1}`} value={row.managementCidr} spellCheck={false}
                      disabled={!template?.managementVlanId && !row.managementCidr} placeholder={template?.managementVlanId ? `VLAN ${template.managementVlanId}`
                        : template && supportsManagementVlan(template.workspace) ? 'Chọn VLAN trong mẫu' : 'IP quản trị ngoài mẫu'}
                      aria-invalid={evaluated?.result.issues.some(({ path }) => path === 'batch.managementCidr') || undefined}
                      onChange={(event) => updateRow(row.id, { managementCidr: event.target.value })} /></td>
                    <td><button className={`batch-status ${evaluated?.status ?? 'checking'}`} title={issue?.message}
                      onClick={() => issue ? openIssue(row, issue) : setActiveId(row.id)}>
                      {evaluated ? statusText[evaluated.status] : 'Đang kiểm tra'}</button></td>
                    <td><button className="text-button" aria-label={`Chi tiết switch ${index + 1}`} onClick={() => openEditor('device', row.id)}>Sửa</button>
                      <button className="text-button" aria-label={`Sửa mẫu của switch ${index + 1}`} onClick={() => openEditor('template', row.templateId)}>Mẫu</button></td>
                  </tr>;
                })}</tbody></table></div>}
            </>}
          </div>
          <div className="step-footer batch-footer"><span>{selected.length} switch được chọn · {readyCount} sẵn sàng</span>
            {progress ? <div className="batch-actions" role="status"><span>{progress.phase === 'zip' ? 'Đang nén ZIP' : `Kiểm tra ${progress.done}/${progress.total}`}</span>
              <button className="button secondary" onClick={() => exportController.current?.abort()}>Hủy xuất</button></div>
              : <button className="button primary" disabled={!allReady} onClick={() => void exportZip()}>Xuất {selected.length} switch · ZIP</button>}
          </div>
        </section>
        <BatchPreview row={activeRow} template={currentTemplate} result={currentResult} openIssue={(issue) => activeRow && openIssue(activeRow, issue)} />
      </ResizableWorkspace>
      <div className="preview-shortcut"><a className="button secondary" href="#batch-preview-heading">Đến phần xem trước CLI</a></div>
    </main>
    {modal === 'template' && <BatchTemplateDialog source={templateSource} initialName={clone ? `${clone.name} (bản sao)` : undefined}
      close={() => setModal(undefined)} create={createTemplate} />}
    {modal === 'add' && <BatchAddDialog templates={batch.templates} remaining={batchDeviceLimit - rows.length} close={() => setModal(undefined)} add={addDevices} />}
    {modal === 'paste' && <BatchDialog title="Dán danh sách switch" close={() => setModal(undefined)}>
      <div className="field"><label htmlFor="batch-device-paste">Bảng thiết bị</label><textarea id="batch-device-paste" rows={9} className="cli-editor" value={paste}
        placeholder={'Hostname\tMẫu\tIP/CIDR'} onChange={(event) => setPaste(event.target.value)} /></div>
      <p className="field-hint">Dán tiêu đề và dữ liệu phân cách bằng Tab. Tên mẫu phải khớp mẫu trong đợt.</p>
      <p className="field-errors" role="alert">{message}</p>
      <div className="batch-dialog-actions"><button className="button secondary" onClick={() => setModal(undefined)}>Hủy</button>
        <button className="button primary" onClick={() => {
          try { const parsed = parseBatchDeviceTable(paste, batch.templates);
            if (rows.length + parsed.length > batchDeviceLimit) throw new Error('Một đợt hỗ trợ tối đa 100 switch.');
            const added = parsed.map(({ templateId, hostname, managementCidr }) => newBatchDevice(templateId, hostname, managementCidr));
            setBatch((current) => ({ ...current, devices: [...current.devices, ...added] })); setActiveId(added[0].id); setModal(undefined); setMessage('Đã thêm danh sách. Kiểm tra trạng thái từng dòng.');
          } catch (error) { setMessage(error instanceof Error ? error.message : 'Chưa đọc được bảng.'); }
        }}>Thêm danh sách</button></div>
    </BatchDialog>}
    {modal === 'confirm' && <BatchDialog title={`Xác nhận ${confirmable.length} switch xuất xưởng`} close={() => setModal(undefined)}>
      <ul className="batch-confirm-list">{batch.templates.map((template) => {
        const matching = confirmable.filter(({ templateId }) => templateId === template.id);
        const field = batchFields(template.workspace).find(({ key }) => key === 'factoryReviewed');
        return matching.length ? <li key={template.id}><strong>{template.name} · {matching.length} switch</strong><p>{field?.options?.find(({ value }) => value === 'yes')?.label}</p></li> : null;
      })}</ul>
      <label className="batch-confirm-label"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> Tôi đã đối chiếu các điều kiện trên cho từng switch trong nhóm được chọn.</label>
      <div className="batch-dialog-actions"><button className="button secondary" onClick={() => setModal(undefined)}>Hủy</button>
        <button className="button primary" disabled={!confirmed} onClick={() => {
          const ids = new Set(confirmable.map(({ id }) => id));
          setBatch((current) => ({ ...current, devices: current.devices.map((row) => ids.has(row.id)
            ? confirmBatchFactory(current.templates.find(({ id }) => id === row.templateId)!, row) : row) })); setModal(undefined); setMessage('Đã ghi nhận xác nhận riêng cho các switch trong nhóm.');
        }}>Xác nhận cho nhóm đã chọn</button></div>
    </BatchDialog>}
    {pendingBatch && <BatchDialog title="Mở đợt cấu hình" close={() => setPendingBatch(undefined)}>
      <p>Đợt được mở có {pendingBatch.devices.length} switch và {pendingBatch.templates.length} mẫu. Lưu bản nháp hiện tại trước khi chuyển nếu cần giữ lại.</p>
      <div className="batch-dialog-actions"><button className="button secondary" onClick={() => setPendingBatch(undefined)}>Giữ đợt hiện tại</button>
        <button className="button secondary" onClick={save}>Lưu đợt hiện tại</button>
        <button className="button primary" onClick={() => { setUndo(batch); setBatch(pendingBatch); setActiveId(pendingBatch.devices[0]?.id ?? ''); setPendingBatch(undefined); setMessage('Đã mở thiết kế. Các xác nhận theo thiết bị cần được đối chiếu lại.'); }}>Mở đợt</button></div>
    </BatchDialog>}
  </>;
}
