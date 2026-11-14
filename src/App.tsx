import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEventHandler, type Dispatch, type DragEventHandler, type ReactNode, type SetStateAction } from 'react';
import { strToU8, zipSync } from 'fflate';
import { devices } from './catalog';
import { draftFilename, draftMaxBytes, readDraft, serializeDraft } from './draft';
import FactoryCleanup, { initialCleanup } from './FactoryCleanup';
import FortiDiscovery from './FortiDiscovery';
import { clearFactoryDiscovery, factoryFilename, factoryForTarget, normalizeObservedLan, plannedDhcpForDeletion } from './factory';
import { applyFortiEvidence } from './fortiEvidence';
import { generate } from './generate';
import type { BaselineOverrides, DeviceCatalogEntry, DeviceInput, ProjectInput } from './model';
import { internalStandard, profiles, timezoneOptions } from './profiles';
import type { PlatformField, SwitchChoices } from './platform';
import { findAdapter } from './platforms/index';
import { cleanupFilename, preflightFilename } from './preflight';
import { newSwitchError, switchInputFormat } from './switchInput';
import SwitchLagForm from './SwitchLagForm';
import { SwitchPortForm, SwitchVlanForm } from './SwitchPlanner';
import './styles.css';

const steps = [
  { title: 'Thiết bị', summary: 'Model và phiên bản' },
  { title: 'Baseline', summary: 'Thiết lập quản trị' },
  { title: 'Interfaces', summary: 'Cổng, LACP và VLAN' },
  { title: 'Review & Export', summary: 'Kiểm tra và tải tệp' },
];

const statusLabels = {
  emit: 'Sẽ sinh lệnh',
  missing: 'Cần thông tin',
  manual: 'Chỉ kiểm tra thủ công',
};

const vendorLabels: Record<string, string> = {
  fortinet: 'Fortinet', paloalto: 'Palo Alto Networks', cisco: 'Cisco', aruba: 'HPE Aruba Networking', hpe: 'HPE', juniper: 'Juniper Networks', arista: 'Arista',
};

const sections = ['physical', 'aggregates', 'vlans'] as const;
type InterfaceSection = (typeof sections)[number];
const sectionLabels = {
  physical: 'Cổng vật lý',
  aggregates: 'Aggregate LACP',
  vlans: 'VLAN',
};

type Result = ReturnType<typeof generate>;
type Issues = Result['issues'];
type Issue = Issues[number];

const stepBySection: Record<Issue['section'], number> = { device: 0, baseline: 1, interfaces: 2 };

function stepForIssue(issue: Issue) {
  return issue.path === 'profile' || issue.path.startsWith('device.') ? stepBySection.device : stepBySection[issue.section];
}

function focusIssue(issue: Issue): boolean {
  const path = issue.path === 'restore.lan' || issue.path === 'restore.fortilink' ? 'fortiDiscovery' : issue.path;
  const rowPath = /^(?:physical|aggregates|vlans)\.\d+/.exec(path)?.[0];
  const target = document.getElementById(`field-${path}`) ?? (rowPath ? document.getElementById(`field-${rowPath}`) : null);
  if (!target || target.matches(':disabled')) return false;
  for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
  }
  target.focus();
  if (document.activeElement !== target) return false;
  if (issue.line && target instanceof HTMLTextAreaElement) {
    let start = 0;
    for (let row = 1; row < issue.line; row += 1) {
      const newline = target.value.indexOf('\n', start);
      if (newline < 0) return true;
      start = newline + 1;
    }
    const newline = target.value.indexOf('\n', start);
    target.setSelectionRange(start, newline < 0 ? target.value.length : newline, 'forward');
    const lineHeight = Number.parseFloat(window.getComputedStyle(target).lineHeight);
    target.scrollTop = Math.max(0, (issue.line - 1) * lineHeight - (target.clientHeight - lineHeight) / 2);
  }
  return true;
}

function clearImportedState(project: ProjectInput): ProjectInput {
  return { ...project, fortilink: project.fortilink?.fromShow ? undefined : project.fortilink,
    factory: clearFactoryDiscovery(project.factory) };
}

function keepImportedForTarget(project: ProjectInput, previousKey: string): ProjectInput {
  if (project.fortilink?.fromShow || project.factory?.observedLan?.length || project.factory?.unresolvedLan || project.factory?.fromShowDhcp?.length) {
    if (generate(project).factoryKey !== previousKey) return clearImportedState(project);
  }
  return project;
}

const initialDevice = devices[0];
const initialProject: ProjectInput = {
  device: {
    vendor: initialDevice.vendor,
    model: initialDevice.model,
    version: initialDevice.version,
    build: initialDevice.build,
    hostname: '',
  },
  profile: profiles[0].id,
  baseline: {},
  physical: [],
  aggregates: [],
  vlans: [],
};

function Field({ name, label, issues, hint, children }: {
  name: string;
  label: string;
  issues: Issues;
  hint?: string;
  children: (attributes: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
    onPaste: ClipboardEventHandler;
    onDrop: DragEventHandler;
    onInput: () => void;
  }) => ReactNode;
}) {
  const [lineBreakRejected, setLineBreakRejected] = useState(false);
  const fieldIssues = issues.filter((issue) => issue.path === name);
  const id = `field-${name}`;
  const descriptionIds = [
    hint && `${id}-hint`,
    fieldIssues.length && `${id}-issues`,
    lineBreakRejected && `${id}-rejected`,
  ].filter(Boolean);

  function rejectLineBreaks(event: { preventDefault(): void }, value: string) {
    const hasLineBreaks = /[\r\n\u2028\u2029]/.test(value);
    if (hasLineBreaks) event.preventDefault();
    setLineBreakRejected(hasLineBreaks);
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-invalid': fieldIssues.some(({ severity }) => severity === 'error'),
        'aria-describedby': descriptionIds.join(' ') || undefined,
        onPaste: (event) => rejectLineBreaks(event, event.clipboardData.getData('text/plain')),
        onDrop: (event) => rejectLineBreaks(event, event.dataTransfer.getData('text/plain')),
        onInput: () => setLineBreakRejected(false),
      })}
      {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
      {lineBreakRejected && <p id={`${id}-rejected`} className="field-errors" role="status">
        Đã chặn nội dung có ký tự xuống dòng. Giá trị hiện tại được giữ nguyên.
      </p>}
      {fieldIssues.length > 0 && (
        <div id={`${id}-issues`}>
          {fieldIssues.map(({ message, severity }, index) =>
            <p className={severity === 'error' ? 'field-errors' : 'field-hint'} key={index}>{message}</p>)}
        </div>
      )}
    </div>
  );
}

function IssueList({ issues }: { issues: Issues }) {
  if (!issues.length) return null;
  return (
    <ul className="issues" aria-label="Kết quả kiểm tra">
      {issues.map(({ severity, message }, index) => (
        <li key={index} className={severity}>
          <strong>{severity === 'error' ? 'Lỗi' : 'Cảnh báo'}</strong> {message}
        </li>
      ))}
    </ul>
  );
}

function ReviewChecks({ issues, openIssue }: { issues: Issues; openIssue: (issue: Issue) => void }) {
  if (!issues.length) return null;
  const errors = issues.filter(({ severity }) => severity === 'error').length;
  const warnings = issues.length - errors;
  const counts = [errors && `${errors} lỗi`, warnings && `${warnings} cảnh báo`].filter(Boolean).join(' · ');
  return (
    <details className="review-checks" open={errors > 0}>
      <summary>Kết quả kiểm tra <span>{counts}</span></summary>
      {steps.slice(0, 3).map(({ title }, index) => {
        const group = issues.filter((issue) => stepForIssue(issue) === index);
        if (!group.length) return null;
        return <div className="review-check-group" key={title}>
          <h3>{title}</h3>
          <ul className="issues" aria-label={`Kiểm tra ${title}`}>
            {group.map((issue, row) => <li className={issue.severity} key={row}>
              <button type="button" onClick={() => openIssue(issue)}>
                <span><strong>{issue.severity === 'error' ? 'Lỗi' : 'Cảnh báo'}</strong>{issue.message}</span>
                <span className="review-jump">Đi tới <span aria-hidden="true">→</span></span>
              </button>
            </li>)}
          </ul>
        </div>;
      })}
    </details>
  );
}

function download(name: string, contents: Blob) {
  const url = URL.createObjectURL(contents);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function DraftControls({ project, openDraft }: { project: ProjectInput; openDraft: (draft: ProjectInput) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const [pending, setPending] = useState<ProjectInput>();

  useEffect(() => {
    if (pending && dialog.current && !dialog.current.open) {
      dialog.current.returnValue = '';
      dialog.current.showModal();
    }
  }, [pending]);

  async function pickFile(file: File) {
    const id = ++request.current;
    setFeedback({ message: 'Đang đọc bản nháp…' });
    try {
      if (file.size > draftMaxBytes) throw new Error('Tệp bản nháp lớn hơn 2 MiB. Chọn tệp nhỏ hơn.');
      const bytes = await file.arrayBuffer();
      if (request.current !== id) return;
      let contents: string;
      try { contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('Tệp bản nháp phải dùng mã hóa UTF-8.'); }
      const loaded = readDraft(contents);
      setPending(loaded);
      setFeedback(undefined);
    } catch (error) {
      if (request.current !== id) return;
      setPending(undefined);
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Chưa đọc được tệp bản nháp.' });
    }
  }

  return (
    <section className="draft-controls" aria-label="Bản nháp cấu hình">
      <div className="draft-actions">
        <button type="button" className="button secondary" onClick={() => {
          try {
            const text = serializeDraft(project);
            download(draftFilename(project), new Blob([text], { type: 'application/json;charset=utf-8' }));
            setFeedback({ message: 'Đã yêu cầu tải bản nháp JSON.' });
          } catch (error) {
            setFeedback({ error: true, message: error instanceof Error ? error.message : 'Chưa tải được bản nháp.' });
          }
        }}>Lưu bản nháp</button>
        <button ref={openButton} type="button" className="button secondary" onClick={() => fileInput.current?.click()}>Mở bản nháp</button>
        <input type="file" hidden ref={fileInput} aria-label="Tệp bản nháp JSON" accept=".json,application/json" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void pickFile(file);
        }} />
      </div>
      <p className={feedback?.error ? 'draft-feedback field-errors' : 'draft-feedback'} role="status">{feedback?.message}</p>
      <dialog className="draft-dialog" ref={dialog} aria-labelledby="draft-dialog-title" aria-describedby="draft-dialog-description"
        onClose={(event) => {
          setPending(undefined);
          if (event.currentTarget.returnValue !== 'open') openButton.current?.focus();
        }}>
        <h2 id="draft-dialog-title">Mở bản nháp</h2>
        {pending && <>
          <p className="draft-target">
            <strong>{pending.device.hostname.trim() || 'Chưa nhập hostname'}</strong>
            <span>{pending.device.model} · {pending.device.version}{pending.device.build && ` build ${pending.device.build}`}{pending.device.hardwareRevision && ` · ${pending.device.hardwareRevision}`}</span>
          </p>
          <p id="draft-dialog-description">Bản nháp này sẽ thay dữ liệu đang nhập. Có thể hủy để lưu bản hiện tại trước. Hãy đối chiếu lại thiết bị sau khi mở.</p>
          <div className="draft-dialog-actions">
            <button type="button" className="button secondary" autoFocus onClick={() => dialog.current?.close()}>Hủy</button>
            <button type="button" className="button primary" onClick={() => {
              dialog.current?.close('open');
              openDraft(pending);
              setFeedback({ message: 'Đã mở bản nháp. Kiểm tra model và các mục cần xác nhận lại.' });
            }}>Dùng bản nháp này</button>
          </div>
        </>}
      </dialog>
    </section>
  );
}

function Preview({ result, showChecklist }: { result: Result; showChecklist: boolean }) {
  const [tab, setTab] = useState<'cli' | 'checklist'>('cli');
  const checklist = result.files.find((file) => file.name === 'review-checklist.md');
  const checklistVisible = showChecklist && Boolean(checklist);
  const activeTab = checklistVisible ? tab : 'cli';
  return (
    <aside className="preview" aria-label="Xem trước cấu hình">
      <div className="preview-header">
        <span className="terminal-mark" aria-hidden="true">›_</span>
        <div>
          <h2>Xem trước</h2>
          <p>Cập nhật theo dữ liệu nhập</p>
        </div>
        <span className="preview-count">{result.blocks.length} khối CLI</span>
      </div>
      {checklistVisible && (
        <div className="preview-tabs" aria-label="Nội dung xem trước" role="group">
          <button type="button" aria-pressed={activeTab === 'cli'} onClick={() => setTab('cli')}>CLI</button>
          <button type="button" aria-pressed={activeTab === 'checklist'} onClick={() => setTab('checklist')}>Checklist</button>
        </div>
      )}
      <div className="preview-body">
        {activeTab === 'checklist' && checklist ? (
          <pre tabIndex={0} aria-label="Nội dung checklist">{checklist.text}</pre>
        ) : result.blocks.length > 0 ? (
          result.blocks.map(({ title, cli }, index) => (
            <section className="cli-block" key={index}>
              <h3>{title}</h3>
              <pre tabIndex={0} aria-label={title}><code>{cli.trimEnd()}</code></pre>
            </section>
          ))
        ) : (
          <p className="preview-empty">Nhập hostname và chọn đúng model, firmware, build để xem baseline.</p>
        )}
      </div>
    </aside>
  );
}

function DeviceStep({ project, issues, revealHostnameIssue, setDevice, setProfile }: {
  project: ProjectInput;
  issues: Issues;
  revealHostnameIssue: boolean;
  setDevice: (patch: Partial<DeviceInput>) => void;
  setProfile: (profile: string) => void;
}) {
  const { device } = project;
  const [hostnameTouched, setHostnameTouched] = useState(Boolean(device.hostname));
  const [modelSearch, setModelSearch] = useState('');
  const vendors = [...new Set(devices.map((entry) => entry.vendor))];
  const vendorDevices = devices.filter((entry) => entry.vendor === device.vendor);
  const selectedDevice = vendorDevices.find((entry) => entry.model === device.model && entry.version === device.version);
  const selectedOs = selectedDevice?.os;
  const systems = [...new Set(vendorDevices.flatMap(({ os }) => os ? [os] : []))];
  const osDevices = selectedOs ? vendorDevices.filter(({ os }) => os === selectedOs) : vendorDevices;
  const models = [...new Map(vendorDevices.map((entry) => [entry.model, entry])).values()];
  const modelGroups = new Map<string, DeviceCatalogEntry[]>();
  for (const entry of models) {
    const catalyst = entry.vendor === 'cisco' && /^(C1(?:000|200|300X?))(?:FE)?-/.exec(entry.model);
    const label = catalyst ? `Catalyst ${catalyst[1]}` : entry.os ?? '';
    const group = modelGroups.get(label) ?? [];
    group.push(entry);
    modelGroups.set(label, group);
  }
  const groupedModels = [...modelGroups];
  if (device.vendor === 'cisco') groupedModels.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  const catalystGroups = device.vendor === 'cisco' ? groupedModels.filter(([label]) => label.startsWith('Catalyst C1')) : [];
  const searchWords = modelSearch.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const matchesSearch = ({ model, product, os }: DeviceCatalogEntry, group: string) => {
    const values = [model, product, os, group].filter(Boolean).join(' ').toLowerCase();
    const sku = model.toLowerCase().replace(/[^a-z0-9]/g, '');
    return searchWords.every((word) => word === 'c1xxx' ? group.startsWith('Catalyst C1') : values.includes(word) || sku.includes(word));
  };
  const matchingGroups = groupedModels.map(([label, entries]) => ({ label, entries: entries.filter((entry) => matchesSearch(entry, label)) }));
  const matchingModels = matchingGroups.flatMap(({ entries }) => entries);
  const matchCount = matchingModels.length;
  const currentModel = models.find(({ model }) => model === device.model);
  const retainCurrent = Boolean(currentModel && !matchingModels.includes(currentModel));
  const modelSelect = useRef<HTMLSelectElement>(null);
  const modelDevices = osDevices.filter((entry) => entry.model === device.model);
  const versions = [...new Set(modelDevices.map((entry) => entry.version))];
  const versionEntries = modelDevices.filter((entry) => entry.version === device.version);
  const builds = [...new Set(versionEntries.map(({ build }) => build))];
  const revisions = versionEntries.filter(({ build }) => build === device.build).flatMap(({ hardwareRevision }) =>
    hardwareRevision ? [hardwareRevision] : [],
  );

  function pickModel(model: string) {
    if (model === device.model) return;
    const selected = osDevices.find((entry) => entry.model === model) ??
      vendorDevices.find((entry) => entry.model === model);
    setDevice({ model, version: selected?.version ?? '', build: selected?.build ?? '', hardwareRevision: undefined });
  }

  const modelOption = ({ model, product }: DeviceCatalogEntry) => <option key={model} value={model}>
    {product.toLowerCase().includes(model.toLowerCase()) ? product : `${product} (${model})`}
  </option>;

  return (
    <>
      <p className="step-description">Chọn đúng thiết bị sẽ nhận cấu hình. Khi đổi model hoặc phiên bản, wizard giữ hostname và khởi tạo lại biểu mẫu theo thiết bị mới.</p>
      <div className="form-grid">
        <Field name="device.hostname" label="Hostname" issues={hostnameTouched || revealHostnameIssue ? issues : []}>
          {(field) => (
            <input {...field} value={device.hostname} placeholder="VD: lab-fgt-01" spellCheck={false}
              autoComplete="off"
              onBlur={() => setHostnameTouched(true)}
              onChange={(event) => {
                setHostnameTouched(true);
                setDevice({ hostname: event.target.value });
              }} />
          )}
        </Field>
        {selectedDevice?.fortios && <Field name="profile" label="Profile" issues={issues}>
          {(field) => (
            <select {...field} value={project.profile} onChange={(event) => setProfile(event.target.value)}>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
            </select>
          )}
        </Field>}
        <Field name="device.vendor" label="Vendor" issues={issues}>
          {(field) => (
            <select {...field} value={device.vendor} onChange={(event) => {
              const vendor = event.target.value;
              const selected = devices.find((entry) => entry.vendor === vendor);
              setModelSearch('');
              setDevice({ vendor, model: selected?.model ?? '', version: selected?.version ?? '', build: selected?.build ?? '', hardwareRevision: undefined });
            }}>
              {vendors.map((vendor) => (
                <option key={vendor} value={vendor}>{vendorLabels[vendor] ?? vendor}</option>
              ))}
            </select>
          )}
        </Field>
        {systems.length > 1 && <Field name="device.os" label="Hệ điều hành" issues={issues}>
          {(field) => <select {...field} value={selectedOs ?? ''} onChange={(event) => {
            const selected = vendorDevices.find(({ os }) => os === event.target.value);
            if (selected) {
              setModelSearch('');
              setDevice({ model: selected.model, version: selected.version, build: selected.build, hardwareRevision: undefined });
            }
          }}>
            {systems.map((os) => <option key={os} value={os}>{os}</option>)}
          </select>}
        </Field>}
        {catalystGroups.length > 0 && <div className="field full-width catalyst-families" role="group" aria-labelledby="catalyst-family-label">
          <span id="catalyst-family-label">Chọn nhanh dòng Catalyst C1xxx</span>
          <div className="catalyst-family-buttons">
            {catalystGroups.map(([label, entries]) => {
              const selected = entries.some(({ model }) => model === device.model);
              return <button key={label} type="button" className="button secondary" aria-pressed={selected}
                onClick={() => {
                  setModelSearch('');
                  if (!selected) pickModel(entries[0].model);
                }}>{label}</button>;
            })}
          </div>
        </div>}
        <div className="full-width">
          <Field name="device.modelSearch" label="Tìm model trong hãng đã chọn" issues={issues}
            hint={searchWords.length ? undefined : device.vendor === 'cisco'
              ? 'Ví dụ C1xxx, C1000FE-48P, C1300X hoặc NX-OS.'
              : 'Nhập SKU, tên dòng hoặc hệ điều hành.'}>
            {(field) => <input {...field} type="search" value={modelSearch} autoComplete="off" spellCheck={false}
              aria-describedby={[field['aria-describedby'], 'model-search-results'].filter(Boolean).join(' ')}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !searchWords.length || !matchCount) return;
                event.preventDefault();
                if (matchCount === 1) pickModel(matchingModels[0].model);
                modelSelect.current?.focus();
              }}
              onChange={(event) => setModelSearch(event.target.value)} />}
          </Field>
          <p className="field-hint" id="model-search-results" role="status">{searchWords.length > 0 && (matchCount
            ? matchCount === 1 ? '1 model phù hợp. Nhấn Enter hoặc mở Model để chọn.'
              : `${matchCount} model phù hợp. Mở Model để chọn.${retainCurrent ? ` Đang chọn ${device.model}.` : ''}`
            : 'Không tìm thấy model. Thử mã SKU hoặc tên dòng khác.')}</p>
        </div>
        <Field name="device.model" label="Model" issues={issues}>
          {(field) => (
            <select {...field} ref={modelSelect} value={device.model} onChange={(event) => pickModel(event.target.value)}>
              {retainCurrent && currentModel && <optgroup label="Thiết bị đang chọn">{modelOption(currentModel)}</optgroup>}
              {matchingGroups.filter(({ entries }) => entries.length > 0).map(({ label, entries }) =>
                groupedModels.length > 1 ? <optgroup key={label} label={label}>{entries.map(modelOption)}</optgroup> : entries.map(modelOption))}
            </select>
          )}
        </Field>
        <Field name="device.version" label="Firmware" issues={issues}>
          {(field) => (
            <select {...field} value={device.version} onChange={(event) => {
              const version = event.target.value;
              setDevice({ version, build: modelDevices.find((entry) => entry.version === version)?.build ?? '', hardwareRevision: undefined });
            }}>
              {versions.map((version) => <option key={version} value={version}>{version}</option>)}
            </select>
          )}
        </Field>
        {builds.some(Boolean) && <Field name="device.build" label="Build" issues={issues}>
          {(field) => (
            <select {...field} value={device.build} onChange={(event) => setDevice({ build: event.target.value, hardwareRevision: undefined })}>
              {builds.map((build) => <option key={build} value={build}>{build}</option>)}
            </select>
          )}
        </Field>}
        {revisions.length > 0 && <Field name="device.hardwareRevision" label="Revision phần cứng" issues={issues}
          hint="Chạy get hardware status và đối chiếu dòng Hardware Revision hoặc Hardware Board ID.">
          {(field) => <select {...field} value={device.hardwareRevision ?? ''}
            onChange={(event) => setDevice({ hardwareRevision: event.target.value || undefined })}>
            <option value="">Chọn revision đã đối chiếu</option>
            {revisions.map((revision) => <option key={revision} value={revision}>
              {revision}{revision === 'Rev1' ? ' · Board ID 002' : revision === 'Rev2' ? ' · Board ID 003' : ''}
            </option>)}
          </select>}
        </Field>}
      </div>
    </>
  );
}

function PlatformStep({ fields, result, project, section, update, openDevice }: {
  fields: PlatformField[];
  result: Result;
  project: ProjectInput;
  section: 'baseline' | 'interfaces';
  update: (patch: Record<string, string>) => void;
  openDevice: () => void;
}) {
  const device = result.device;
  const values = project.platform ?? {};
  const format = section === 'interfaces' ? switchInputFormat(device?.os) : undefined;
  const choices = result.switching;
  const shownFields = fields.filter(({ section: fieldSection, visibleWhen }) =>
    (fieldSection ?? 'baseline') === section && (!visibleWhen || values[visibleWhen.key] === visibleWhen.value),
  );

  function appendSwitchLines(lines: Record<string, string>, matches: (next: SwitchChoices) => boolean): string | undefined {
    const patch = Object.fromEntries(Object.entries(lines).map(([key, line]) => {
      const previous = values[key] ?? '';
      return [key, `${previous}${previous && !previous.endsWith('\n') ? '\n' : ''}${line}`];
    }));
    const candidate = generate({ ...project, platform: { ...values, ...patch } });
    const error = newSwitchError(result.issues, candidate.issues.filter(({ path }) => path !== 'platform.factoryReviewed'));
    if (error) return error.message;
    if (!candidate.switching || !matches(candidate.switching)) {
      return candidate.issues.find(({ path, severity }) => path.startsWith('platform.') &&
        Object.hasOwn(patch, path.slice('platform.'.length)) && severity === 'error')?.message
        ?? 'Chưa thêm được cấu hình. Kiểm tra các mục đã nhập trong Interfaces.';
    }
    update(patch);
  }

  return (
    <>
      <p className="step-description">{device?.product} · {device?.os ?? vendorLabels[device?.vendor ?? '']} {device?.version}</p>
      {section === 'interfaces' && device && device.ports.length > 0 && <PortCatalog device={device} />}
      {format && !choices && <p className="field-hint">
        Nhập hostname hợp lệ để dùng biểu mẫu chọn cổng và VLAN. <button className="text-button" type="button" onClick={openDevice}>Mở Thiết bị</button>
      </p>}
      {!shownFields.length && <p className="step-description">
        {section === 'interfaces' ? 'Tổ hợp này chỉ hỗ trợ xuất baseline quản trị.' : 'Chưa có trường baseline cho tổ hợp đã chọn.'}
      </p>}
      <div className="form-grid baseline-form">
        {shownFields.map(({ key, label, hint, options, multiline }) => (
          <div className={multiline ? 'full-width' : ''} key={key}>
            {format && choices && key === 'vlans' && <SwitchVlanForm format={format} choices={choices}
              add={(line, matches) => appendSwitchLines({ vlans: line }, matches)} />}
            {format && choices && device && key === 'ports' && <SwitchPortForm ports={device.ports} format={format} choices={choices}
              add={(line, matches) => appendSwitchLines({ ports: line }, matches)} />}
            {format && choices && device && (key === 'lacp' || key === 'lags') && <SwitchLagForm
              ports={device.ports} reservedNames={device.reservedNames} format={format} choices={choices}
              add={({ lag, port }, matches) => appendSwitchLines(port ? { [key]: lag, ports: port } : { [key]: lag }, matches)} />}
            <Field name={`platform.${key}`} label={label} hint={hint} issues={result.issues}>
              {({ onPaste, onDrop, ...field }) => {
                const common = {
                  ...field, value: values[key] ?? '',
                  onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
                    update({ [key]: event.target.value }),
                };
                if (options) return <select {...common}>
                  {!options.some(({ value }) => value === '') && <option value="">Chưa chọn</option>}
                  {common.value && !options.some(({ value }) => value === common.value) &&
                    <option value={common.value} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
                  {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>;
                if (multiline) return <textarea {...common} className="cli-editor" rows={3} spellCheck={false} />;
                return <input {...common} onPaste={onPaste} onDrop={onDrop} autoComplete="off" spellCheck={false} />;
              }}
            </Field>
          </div>
        ))}
      </div>
      {section === 'baseline' && <div className="baseline-items">
        {result.baselineItems.map((item) => <article className="baseline-item" key={item.code}>
          <div className="item-heading"><h3><code>{item.code}</code> {item.label}</h3>
            <span className={`status ${item.status}`}>{statusLabels[item.status]}</span></div>
          <div className="item-value"><strong>{item.value}</strong> <span>{item.source}</span></div>
          <p>{item.criterion}</p><p>{item.evidence}</p>
          {item.url && <a href={item.url} target="_blank" rel="noreferrer">Tài liệu chính hãng</a>}
        </article>)}
      </div>}
      <IssueList issues={result.issues.filter((issue) => issue.section === section)} />
    </>
  );
}

function BaselineStep({ project, result, update }: {
  project: ProjectInput;
  result: Result;
  update: (patch: BaselineOverrides) => void;
}) {
  const { baseline } = project;
  const groups = [...new Set(result.baselineItems.map(({ group }) => group))];
  const serviceFields = [
    { name: 'dnsPrimary', label: 'DNS 1 (IPv4)' },
    { name: 'dnsSecondary', label: 'DNS 2 (IPv4)' },
    { name: 'ntpPrimary', label: 'NTP 1 (IPv4 hoặc FQDN)' },
    { name: 'ntpSecondary', label: 'NTP 2 (IPv4 hoặc FQDN)' },
  ] as const;
  return (
    <>
      <p className="step-description"><strong>{internalStandard.id} v{internalStandard.version}</strong> · {internalStandard.state}. Đối chiếu tiêu chí và bằng chứng trước khi bàn giao.</p>
      <div className="form-grid baseline-form">
        <Field name="baseline.idleMinutes" label="Timeout quản trị (phút)" issues={result.issues}>
          {(field) => (
            <input {...field} inputMode="numeric" placeholder="Theo profile" value={baseline.idleMinutes ?? ''}
              onChange={(event) => update({ idleMinutes: event.target.value })} />
          )}
        </Field>
        <Field name="baseline.tls" label="TLS cho HTTPS quản trị" issues={result.issues}>
          {(field) => (
            <select {...field} value={baseline.tls ?? ''} onChange={(event) => update({ tls: event.target.value })}>
              <option value="">Theo profile</option>
              {baseline.tls && baseline.tls !== 'modern' && baseline.tls !== 'default' &&
                <option value={baseline.tls} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
              <option value="modern">TLS 1.2 và 1.3</option>
              <option value="default">Giữ cấu hình trên thiết bị</option>
            </select>
          )}
        </Field>
        {baseline.timezone && !timezoneOptions.some(({ value }) => value === baseline.timezone) &&
          <Field name="baseline.timezone" label="Múi giờ" issues={result.issues}>
            {(field) => <select {...field} value={baseline.timezone} onChange={(event) => update({ timezone: event.target.value })}>
              <option value={baseline.timezone} disabled>Giá trị trong bản nháp chưa hợp lệ</option>
              {timezoneOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>}
          </Field>}
      </div>
      <details className="catalog baseline-services">
        <summary>Máy chủ DNS và NTP (tùy chọn)</summary>
        <p>Nhập đủ hai máy chủ cho dịch vụ cần cấu hình. Dùng các địa chỉ đã được duyệt. DoT/DoH và NTP có xác thực được xử lý theo checklist.</p>
        <div className="form-grid">
          {serviceFields.map(({ name, label }) => (
            <Field key={name} name={`baseline.${name}`} label={label} issues={result.issues}>
              {(field) => <input {...field} value={baseline[name] ?? ''} autoComplete="off" spellCheck={false}
                onChange={(event) => update({ [name]: event.target.value })} />}
            </Field>
          ))}
          <Field name="baseline.dnsTransport" label="Giao thức DNS" issues={result.issues}>
            {(field) => <select {...field} value={baseline.dnsTransport ?? ''}
              onChange={(event) => update({ dnsTransport: event.target.value })}>
              <option value="">Chưa chọn</option>
              {baseline.dnsTransport && baseline.dnsTransport !== 'cleartext' &&
                <option value={baseline.dnsTransport} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
              <option value="cleartext">UDP/TCP 53 trên mạng nội bộ đã duyệt</option>
            </select>}
          </Field>
        </div>
      </details>
      <IssueList issues={result.issues.filter(({ section }) => section === 'baseline')} />
      <div className="baseline-items" aria-label="Trạng thái từng mục baseline">
        {groups.map((group) => {
          const items = result.baselineItems.filter((item) => item.group === group);
          return (
            <details className="catalog baseline-group" key={group}>
              <summary>{group} <span>· {items.length} mục</span></summary>
              <div className="baseline-items">
                {items.map((item) => (
                  <article key={item.id} className="baseline-item">
                    <div className="item-heading">
                      <h3><code>{item.code}</code> {item.label}</h3>
                      <span className={`status ${item.status}`}>{statusLabels[item.status]}</span>
                    </div>
                    <div className="item-value"><strong>{item.value || '—'}</strong> <span>{item.source}</span></div>
                    {item.note && <p>{item.note}</p>}
                    <details className="control-evidence">
                      <summary>Tiêu chí và bằng chứng</summary>
                      <p>{item.criterion}</p><p>{item.evidence}</p>
                      {item.url && <a href={item.url} target="_blank" rel="noreferrer">Tài liệu Fortinet</a>}
                    </details>
                  </article>
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}

function PortCatalog({ device }: { device: NonNullable<Result['device']> }) {
  const capability = (enabled: boolean) => enabled ? 'Có' : 'Chặn';
  const virtual = Boolean(device.hypervisor || device.cloudProvider);
  return (
    <details className="catalog">
      <summary>Danh sách cổng và khả năng cấu hình ({device.ports.length})</summary>
      <p>{virtual
        ? 'Đối chiếu tên CLI với vNIC đã gắn, ánh xạ MAC và mạng ảo trước khi áp dụng.'
        : 'Đối chiếu tên CLI, khả năng cấu hình và nguồn theo model. Kiểm tra membership và các tham chiếu trên thiết bị trước khi áp dụng.'}</p>
      <div className="catalog-table" tabIndex={0} role="region" aria-label={virtual ? 'Bảng cổng ảo' : 'Bảng cổng vật lý'}>
        <table>
          <thead>
            <tr><th>Tên CLI</th><th>Vai trò / cổng</th><th>{device.fortios ? (device.cloudProvider && device.cloudProvider !== 'OCI' ? 'Alias' : 'IPv4 / alias') : 'Cấu hình riêng'}</th><th>{device.fortios ? 'VLAN parent' : 'VLAN'}</th><th>LACP member</th><th>Xác minh</th></tr>
          </thead>
          <tbody>
            {device.ports.map((port) => (
              <tr key={port.name}>
                <th scope="row">{port.cliNameVerified === false ? 'Chưa xác minh' : <code>{port.name}</code>}</th>
                <td>{port.label} · {port.role} · {port.media}</td>
                <td>{capability(port.physical)}</td>
                <td>{capability(port.vlan)}</td>
                <td>{capability(port.lacp)}</td>
                <td>{port.verification}{port.note && <small>{port.note}</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {device.sources.length > 0 && (
        <ul className="source-links">
          {device.sources.map(({ label, url }) => (
            <li key={url}><a href={url} target="_blank" rel="noreferrer">{label}</a></li>
          ))}
        </ul>
      )}
    </details>
  );
}

function NetworkStep({ project, result, initialSection, setProject }: {
  project: ProjectInput;
  result: Result;
  initialSection: InterfaceSection;
  setProject: Dispatch<SetStateAction<ProjectInput>>;
}) {
  const [section, setSection] = useState(initialSection);
  const { device, issues } = result;
  if (!device) return <p className="step-description">Chọn model và build có trong catalog để cấu hình interface.</p>;
  const { cloudProvider, hypervisor } = device;
  const oci = cloudProvider === 'OCI';
  const ociStatic = oci && project.physical.some(({ cidr }) => Boolean(cidr));
  const virtual = Boolean(cloudProvider || hypervisor);
  const labels = virtual ? { ...sectionLabels, physical: 'Cổng ảo' } : sectionLabels;

  const physicalPorts = device.ports.filter((port) => port.physical);
  const memberPorts = device.ports.filter((port) => port.lacp);
  const vlanParents = [
    ...device.ports.filter((port) => port.vlan).map((port) => port.name),
    ...(virtual ? [] : project.aggregates.map(({ name }) => name).filter(Boolean)),
  ];
  const hasOptions = { physical: physicalPorts.length > 0, aggregates: memberPorts.length >= 2, vlans: vlanParents.length > 0 };
  const removableOnly = section !== 'physical' && !hasOptions[section] && virtual;
  const showTabs = !cloudProvider || project.aggregates.length > 0 || project.vlans.length > 0;

  function addRow() {
    setProject((current) => {
      const common = { alias: '', cidr: '' };
      switch (section) {
        case 'physical':
          return { ...current, physical: [...current.physical, { port: cloudProvider ? physicalPorts[0].name : '', ...common }] };
        case 'aggregates':
          return { ...current, aggregates: [...current.aggregates, { name: '', members: [], mode: '', ...common }] };
        case 'vlans':
          return { ...current, vlans: [...current.vlans, { name: '', parent: '', vlanId: '', ...common }] };
      }
    });
  }

  function updateRow<K extends InterfaceSection>(key: K, index: number, patch: Partial<ProjectInput[K][number]>) {
    setProject((current) => keepImportedForTarget({
      ...current,
      [key]: current[key].map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row),
      ...(virtual && current.platform?.virtualPortsReviewed
        ? { platform: { ...current.platform, virtualPortsReviewed: '' } } : {}),
    }, result.factoryKey));
  }

  const rows = project[section];
  const fortilinkKey = result.fortilinkPorts.join(',');
  const fortilink = project.fortilink?.ports === fortilinkKey &&
    (!project.fortilink.fromShow || project.fortilink.targetKey === result.factoryKey) ? {
    ...project.fortilink,
    confirmed: project.fortilink.targetKey === result.factoryKey && project.fortilink.confirmed,
  } : undefined;
  const setFortilink = (mode: NonNullable<ProjectInput['fortilink']>['mode'], members = '', confirmed = false, disableNtp = false, fromShow = false) => {
    setProject((current) => ({
      ...current,
      fortilink: { ports: fortilinkKey, mode, members, confirmed, disableNtp, targetKey: result.factoryKey, fromShow },
    }));
  };
  const factory = factoryForTarget(project.factory, result.factoryKey);
  const plannedDhcp = plannedDhcpForDeletion(project.fortiEvidence, factory, result.usedPhysicalPorts, fortilink?.mode === 'delete');
  const restoredReview = result.restoredPortReview;
  function saveFactory(input: ProjectInput['factory']) {
    setProject((current) => ({ ...current, factory: input && { ...input, key: result.factoryKey } }));
  }
  return (
    <>
      <p className="step-description">{oci
        ? 'Sau khi gắn vNIC thứ hai và khởi động lại VM, đối chiếu MAC của port2. Có thể đặt alias và IPv4 tĩnh đúng theo private IP và subnet của vNIC trên OCI.'
        : cloudProvider
        ? `Đối chiếu port2 với NIC trên ${cloudProvider}. Wizard đặt alias cho port2 và giữ IP, DHCP, định tuyến theo cấu hình cloud.`
        : hypervisor === 'Nutanix AHV' ? 'Đối chiếu vNIC trên Nutanix AHV. Wizard cấu hình IPv4 và alias cho port2.'
        : hypervisor ? 'Đối chiếu cổng ảo trên hypervisor. Wizard cấu hình IPv4 và VLAN cho port2/port3.'
          : 'Bước tùy chọn. Nếu thiết kế dùng lại cổng thuộc switch hoặc FortiLink mặc định, kiểm tra và giải phóng đúng cổng trước khi áp dụng.'}</p>
      <PortCatalog device={device} />
      {restoredReview && <fieldset className="network-row baseline-services">
        <legend>Đối chiếu FortiGate sau khi mở bản nháp</legend>
        <p className="field-hint" id="restore-port-review-help">
          Dùng <code>00-preflight-readonly.txt</code> trong Review để kiểm tra LAN switch, FortiLink, DHCP và các tham chiếu.
          {result.usedPhysicalPorts.length > 0 && <> Cổng cần đối chiếu <strong>{result.usedPhysicalPorts.join(', ')}</strong>.</>}
        </p>
        <label><input id="field-restore.portReview" type="checkbox" aria-describedby="restore-port-review-help" checked={!restoredReview.pending}
          onChange={(event) => {
            const checked = event.target.checked;
            setProject((current) => ({ ...current, restoredPortReviewKey: checked ? restoredReview.key : undefined }));
          }} /> Đã đối chiếu cổng và phụ thuộc trên FortiGate đích</label>
      </fieldset>}
      {showTabs && <div className="segment" role="group" aria-label="Loại interface">
          {sections.filter((key) => key === 'physical' || project[key].length > 0 ||
            (!cloudProvider && (!hypervisor || key !== 'aggregates'))).map((key) => (
          <button id={`field-${key}`} type="button" key={key} aria-pressed={section === key} onClick={() => setSection(key)}>
            {labels[key]} <span>{project[key].length}</span>
          </button>
        ))}
      </div>}
      {rows.length === 0 && (
        <p className="network-empty">
          {hasOptions[section]
            ? 'Chưa có mục nào. Thêm cấu hình nếu cần.'
            : 'Catalog chưa có cổng hoặc parent đủ điều kiện cho mục này.'}
        </p>
      )}
      {removableOnly && rows.length > 0 && <p className="network-empty">Profile hiện tại chưa hỗ trợ mục này. Xóa các mục đã nhập để tiếp tục xuất cấu hình mạng.</p>}
      <div className="network-rows">
        {rows.map((row, index) => {
          const key = `${section}.${index}`;
          return (
            <fieldset id={`field-${key}`} tabIndex={-1} key={key} className="network-row">
              <legend>{labels[section]} {index + 1}</legend>
              {removableOnly ? <p className="field-hint">{'name' in row && row.name ? row.name : 'Chưa đặt tên'}</p> : <div className="form-grid">
                {'port' in row ? (
                    <Field name={`${key}.port`} label={labels.physical} issues={issues}>
                    {(field) => (
                      <select {...field} value={row.port}
                        onChange={(event) => updateRow('physical', index, { port: event.target.value })}>
                        <option value="">Chọn cổng</option>
                        {row.port && !physicalPorts.some(({ name }) => name === row.port) &&
                          <option value={row.port} disabled>{row.port} · không có trong danh mục</option>}
                        {physicalPorts.map(({ name, label }) => <option key={name} value={name}>{name} · {label}</option>)}
                      </select>
                    )}
                  </Field>
                ) : (
                  <Field name={`${key}.name`} label="Tên interface" issues={issues}>
                    {(field) => (
                      <input {...field} spellCheck={false} autoComplete="off" value={row.name}
                        onChange={(event) => updateRow(section, index, { name: event.target.value })} />
                    )}
                  </Field>
                )}
                {'members' in row && (
                  <>
                    <Field name={`${key}.mode`} label="Chế độ LACP" issues={issues}>
                      {(field) => (
                        <select {...field} value={row.mode}
                          onChange={(event) => updateRow('aggregates', index, { mode: event.target.value })}>
                          <option value="">Active (mặc định)</option>
                          {row.mode && row.mode !== 'active' && row.mode !== 'passive' &&
                            <option value={row.mode} disabled>Giá trị trong bản nháp chưa hợp lệ</option>}
                          <option value="active">Active</option>
                          <option value="passive">Passive</option>
                        </select>
                      )}
                    </Field>
                    <fieldset id={`field-${key}.members`} tabIndex={-1} className="member-picker full-width"
                      aria-describedby={issues.some(({ path }) => path === `${key}.members`) ? `field-${key}.members-issues` : undefined}>
                      <legend>Cổng thành viên</legend>
                      <div className="member-grid">
                        {memberPorts.map(({ name }) => (
                          <label key={name}>
                            <input type="checkbox" checked={row.members.includes(name)} onChange={(event) => {
                              const members = event.target.checked
                                ? [...row.members, name]
                                : row.members.filter((member) => member !== name);
                              updateRow('aggregates', index, { members });
                            }} /> <code>{name}</code>
                          </label>
                        ))}
                        {[...new Set(row.members.filter((name) => !memberPorts.some((port) => port.name === name)))].map((name) => (
                          <label key={name}>
                            <input type="checkbox" checked onChange={() => updateRow('aggregates', index, {
                              members: row.members.filter((member) => member !== name),
                            })} /> <code>{name || 'Chưa chọn tên cổng'}</code> · ngoài danh mục LACP
                          </label>
                        ))}
                      </div>
                      {issues.some(({ path }) => path === `${key}.members`) && <div id={`field-${key}.members-issues`}>
                        {issues.filter(({ path }) => path === `${key}.members`).map(({ message, severity }, i) =>
                          <p className={severity === 'error' ? 'field-errors' : 'field-hint'} key={i}>{message}</p>)}
                      </div>}
                    </fieldset>
                  </>
                )}
                {'parent' in row && (
                  <>
                    <Field name={`${key}.parent`} label="Parent" issues={issues}>
                      {(field) => (
                        <select {...field} value={row.parent}
                          onChange={(event) => updateRow('vlans', index, { parent: event.target.value })}>
                          <option value="">Chọn parent</option>
                          {row.parent && !vlanParents.includes(row.parent) && <option value={row.parent}>{row.parent} (không còn trong danh sách)</option>}
                          {[...new Set(vlanParents)].map((parent) => <option key={parent} value={parent}>{parent}</option>)}
                        </select>
                      )}
                    </Field>
                    <Field name={`${key}.vlanId`} label="VLAN ID" issues={issues}>
                      {(field) => (
                        <input {...field} inputMode="numeric" value={row.vlanId}
                          onChange={(event) => updateRow('vlans', index, { vlanId: event.target.value })} />
                      )}
                    </Field>
                  </>
                )}
                <Field name={`${key}.alias`} label={cloudProvider && !oci ? 'Alias' : 'Alias (tùy chọn)'} issues={issues}
                  hint="Tối đa 25 ký tự gồm chữ ASCII, số, khoảng trắng, dấu . _ -">
                  {(field) => (
                    <input {...field} value={row.alias} autoComplete="off"
                      onChange={(event) => updateRow(section, index, { alias: event.target.value })} />
                  )}
                </Field>
                {(!cloudProvider || oci || row.cidr) && <Field name={`${key}.cidr`} label="IPv4/CIDR (tùy chọn)" issues={issues}
                  hint={oci ? 'Nhập private IPv4 của vNIC đã gắn và prefix subnet trên OCI. Để trống để giữ địa chỉ hiện tại.'
                    : cloudProvider ? 'Xóa IPv4/CIDR trong bản nháp để giữ địa chỉ đã cấp trên cloud.' : undefined}>
                  {(field) => (
                    <input {...field} value={row.cidr} placeholder={oci ? 'VD: 10.0.4.2/24' : 'VD: 192.0.2.1/24'} spellCheck={false} autoComplete="off"
                      onChange={(event) => updateRow(section, index, { cidr: event.target.value })} />
                  )}
                </Field>}
              </div>}
              <button type="button" className="remove"
                aria-label={`Xóa ${labels[section]} ${index + 1}`}
                onClick={() => {
                  if (removableOnly && rows.length === 1) setSection('physical');
                  setProject((current) => keepImportedForTarget({
                    ...current,
                    [section]: current[section].filter((_, rowIndex) => rowIndex !== index),
                    ...(virtual && current.platform?.virtualPortsReviewed
                      ? { platform: { ...current.platform, virtualPortsReviewed: '' } } : {}),
                  }, result.factoryKey));
                }}>
                Xóa mục
              </button>
            </fieldset>
          );
        })}
      </div>
      {(!cloudProvider || !rows.length) && <button type="button" className="button secondary add" onClick={addRow} disabled={!hasOptions[section]}>
        + Thêm {labels[section].toLowerCase()}
      </button>}
      {virtual && result.usedPhysicalPorts.length > 0 && <Field name="platform.virtualPortsReviewed"
        label="Xác nhận ánh xạ vNIC" issues={issues}
        hint={ociStatic ? 'Đối chiếu MAC, private IP và subnet với vNIC thứ hai. Kiểm tra port2 mới hoặc đang dùng static, cùng các phụ thuộc định tuyến và đường quản trị.'
          : oci ? 'Đối chiếu MAC, subnet và tham chiếu của port2 với vNIC thứ hai. Xác nhận có đường truy cập quản trị dự phòng.'
          : cloudProvider ? `Đối chiếu MAC và subnet của port2 với NIC đã gắn trên ${cloudProvider}. Kiểm tra tham chiếu và truy cập quản trị.`
          : `Đối chiếu MAC, vai trò và mạng ảo của ${result.usedPhysicalPorts.join(', ')} qua console ${hypervisor}. Kiểm tra tham chiếu. Giữ port1 cho quản trị.${
            hypervisor === 'Hyper-V' && project.vlans.length ? ' Dùng vNIC synthetic ở chế độ trunk. VLAN tag phải được phép và khác native VLAN.' : ' Kiểm tra đường đi của VLAN tag nếu có.'
          }`}>
        {(field) => <select {...field} value={project.platform?.virtualPortsReviewed ?? ''} onChange={(event) => {
          const value = event.target.value;
          setProject((current) => ({ ...current, platform: { ...current.platform, virtualPortsReviewed: value } }));
        }}>
          <option value="">Chưa đối chiếu</option>
          {ociStatic ? <option value="staticReady">Đã đối chiếu vNIC, mode IP và định tuyến</option>
            : <option value="yes">Đã đối chiếu vNIC và tham chiếu</option>}
        </select>}
      </Field>}
      {!virtual && result.usedPhysicalPorts.length > 0 && <FortiDiscovery key={result.factoryKey}
        ports={device.ports} targets={result.usedPhysicalPorts} fortilinkTargets={result.fortilinkPorts}
        observed={project.fortiEvidence}
        applyLan={(observedLan, removeEmptySwitches) => {
          if (factory?.lanMode === 'observed' && factory.fromShowLan && factory.removeEmptySwitches === removeEmptySwitches &&
            JSON.stringify(normalizeObservedLan(factory.observedLan)) === JSON.stringify(normalizeObservedLan(observedLan))) return;
          saveFactory({ ...initialCleanup, ...factory, observedLan, removeEmptySwitches, fromShowLan: true,
            lanMode: 'observed', unresolvedLan: undefined, confirmed: false });
        }}
        applyFortilink={(members, mode, disableNtp) => {
          const list = members.join(' ');
          if (fortilink?.fromShow && fortilink.mode === mode && fortilink.members === list && Boolean(fortilink.disableNtp) === disableNtp) return;
          setFortilink(mode, list, false, disableNtp, true);
        }}
        addDhcp={(id) => {
          const ids = (factory?.dhcpIds ?? '').split(/[ ,]+/).filter(Boolean);
          if (ids.includes(id)) return;
          saveFactory({ ...initialCleanup, ...factory, confirmed: false,
            fromShowDhcp: [...(factory?.fromShowDhcp ?? []), id], dhcpIds: [...ids, id].join(' ') });
        }}
        replaceEvidence={(evidence) => setProject((current) => applyFortiEvidence(current, evidence, result.usedPhysicalPorts))} />}
      {!virtual && <FactoryCleanup
        input={factory}
        lanPorts={result.lanPorts}
        ztpPorts={result.ztpPorts}
        checkDhcpPorts={result.checkDhcpPorts}
        usedPhysicalPorts={result.usedPhysicalPorts}
        issues={issues}
        plannedDhcp={plannedDhcp}
        update={saveFactory}
      />}
      {result.fortilinkPorts.length > 0 && (
        <fieldset className="network-row baseline-services">
          <legend>Giải phóng cổng FortiLink</legend>
          <p className="field-hint">Cổng cần dùng: <strong>{result.fortilinkPorts.join(', ')}</strong>. Qua console, chạy <code>show system interface fortilink</code> và xem dòng <code>set member</code>.</p>
          <Field name="fortilink" label="Trạng thái các cổng trên thiết bị mới" issues={issues}>
            {(field) => (
              <select {...field} value={fortilink?.mode ?? ''} onChange={(event) => {
                const mode = event.target.value;
                if (mode === 'free' || mode === 'release' || mode === 'delete') setFortilink(mode, fortilink?.members, false, false, fortilink?.fromShow);
                else setProject((current) => ({ ...current, fortilink: undefined }));
              }}>
                <option value="">Chưa đối chiếu</option>
                <option value="free">Đã xác nhận các cổng trống và sẵn sàng</option>
                <option value="release">Tháo một phần member FortiLink xuất xưởng chưa sử dụng</option>
                <option value="delete">Dọn FortiLink xuất xưởng để giải phóng hết member</option>
              </select>
            )}
          </Field>
          {fortilink && fortilink.mode !== 'free' && (
            <Field name="fortilink.members" label="Toàn bộ member hiện tại của FortiLink" issues={issues}
              hint={`Nhập tên cổng cách nhau bằng khoảng trắng. Cổng cần dùng: ${result.fortilinkPorts.join(' ')}. Chỉ tiếp tục khi FortiLink chưa dùng để quản lý FortiSwitch hay truy cập FortiGate.`}>
              {(field) => <input {...field} value={fortilink.members} spellCheck={false} autoComplete="off"
                onChange={(event) => setFortilink(fortilink.mode, event.target.value, false, false, fortilink.fromShow)} />}
            </Field>
          )}
          {fortilink?.mode === 'release' && fortilink.fromShow && <label>
              <input id="field-fortilink.confirmed" type="checkbox" checked={Boolean(fortilink.confirmed)}
              onChange={(event) => setFortilink('release', fortilink.members, event.target.checked, false, true)} />
            Tôi xác nhận FortiLink xuất xưởng chưa được sử dụng và đã đối chiếu đầy đủ member.
          </label>}
          {fortilink?.mode === 'delete' && (
            <>
              <p className="field-hint">{project.fortiEvidence?.dhcp ? 'DHCP server gắn với FortiLink trong bảng đã đọc được đưa vào tệp dọn cấu hình xuất xưởng.'
                : 'Nếu DHCP server dùng interface fortilink, thêm đúng ID tại phần Dọn cấu hình xuất xưởng.'} Kiểm tra <code>show system ntp</code> và các tham chiếu trước khi dọn.</p>
              <div><label>
                <input type="checkbox" checked={Boolean(fortilink.disableNtp)}
                  onChange={(event) => setFortilink('delete', fortilink.members, false, event.target.checked, fortilink.fromShow)} />
                Tắt NTP server đang chỉ phục vụ FortiLink
              </label></div>
              <label>
                <input id="field-fortilink.confirmed" type="checkbox" checked={Boolean(fortilink.confirmed)}
                  onChange={(event) => setFortilink('delete', fortilink.members, event.target.checked, fortilink.disableNtp, fortilink.fromShow)} />
                Tôi xác nhận FortiLink xuất xưởng chưa dùng, có console và bản sao lưu. Đã kiểm tra NTP và DHCP cùng các tham chiếu, và xử lý hoặc chọn dọn đúng phụ thuộc.
              </label>
            </>
          )}
          {fortilink && fortilink.mode !== 'free' && result.files.some(({ name }) => name === cleanupFilename) &&
            <p className="field-hint">Tại Review &amp; Export, tải <code>{cleanupFilename}</code> để áp dụng trước tệp Interfaces.</p>}
        </fieldset>
      )}
      <IssueList issues={issues.filter(({ section: issueSection, path }) => issueSection === 'interfaces' && !path.startsWith('factory.'))} />
    </>
  );
}

const fileInfo = [
  { name: preflightFilename, detail: 'Xác nhận model và build. Khi có cấu hình mạng hợp lệ, tệp thêm lệnh kiểm tra các cổng được dùng.' },
  { name: factoryFilename, detail: 'Dọn các đối tượng xuất xưởng đã chọn. Thực hiện theo thứ tự trong checklist.' },
  { name: cleanupFilename, detail: 'Giải phóng member FortiLink đã xác nhận. Áp dụng trước 02-interfaces.cli.' },
  { name: '01-baseline.cli', detail: 'Các khối CLI theo hệ điều hành đã chọn.' },
  { name: '02-interfaces.cli', detail: 'Các nhóm cấu hình interface hợp lệ.' },
  { name: 'review-checklist.md', detail: 'Giả định, thứ tự áp dụng, mục bỏ qua và bước xác nhận.' },
];

function ReviewStep({ result, project, platformFields, openIssue }: {
  result: Result;
  project: ProjectInput;
  platformFields: PlatformField[];
  openIssue: (issue: Issue) => void;
}) {
  const hasNetworkInput = result.files.some(({ name }) => name === '02-interfaces.cli') || project.physical.some(({ alias, cidr }) => alias || cidr) ||
    project.aggregates.length > 0 || project.vlans.length > 0 ||
    platformFields.some(({ key, section, multiline }) => section === 'interfaces' && multiline && project.platform?.[key]?.trim()) ||
    result.issues.some(({ section }) => section === 'interfaces');
  const [downloaded, setDownloaded] = useState('');
  const hasErrors = result.issues.some(({ severity }) => severity === 'error');
  const filesReady = result.files.length;
  return (
    <>
      <p className="notice"><strong>Chỉ dùng để review.</strong> Cấu hình chưa được xác nhận trên thiết bị. Đối chiếu checklist trước khi áp dụng.</p>
      <ReviewChecks issues={result.issues} openIssue={openIssue} />
      {filesReady > 0 && <div className="file-row export-bundle">
        <div><h3>{hasErrors ? 'Tệp hiện có' : 'Gói cấu hình'}</h3>
          <p>{hasErrors ? `${filesReady} tệp có thể tải.` : `${filesReady} tệp cho ${project.device.hostname}.`}</p>
        </div>
        <button className="button primary" type="button" onClick={() => {
          const entries = Object.fromEntries(result.files.map(({ name, text }) => [name, strToU8(text)]));
          const name = `${project.device.hostname}-${hasErrors ? 'review-partial' : 'review'}.zip`;
          const bytes = zipSync(entries);
          download(name, new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
          setDownloaded(name);
        }}>Tải gói ZIP</button>
      </div>}
      <div className="file-list">
        {fileInfo.filter(({ name }) => {
          if (name === cleanupFilename || name === factoryFilename) return result.files.some((file) => file.name === name);
          return name !== '02-interfaces.cli' || hasNetworkInput;
        }).map(({ name, detail }) => {
          const file = result.files.find((candidate) => candidate.name === name);
          return (
            <article className="file-row" key={name}>
              <div><h3><code>{name}</code></h3><p>{file ? detail : hasErrors ? 'Chưa sinh tệp. Xem kết quả kiểm tra phía trên.' : 'Chưa có nội dung để xuất tệp này.'}</p></div>
              <button className="button primary" type="button" disabled={!file} aria-label={`Tải ${name}`} onClick={() => {
                if (!file) return;
                download(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
                setDownloaded(name);
              }}>Tải tệp</button>
            </article>
          );
        })}
      </div>
      <p className="download-feedback" role="status">{downloaded && `Đã yêu cầu tải ${downloaded}.`}</p>
    </>
  );
}

export default function App() {
  const [project, setProject] = useState(initialProject);
  const [navigation, navigate] = useState<{ step: number; issue?: Issue }>();
  const [draftRevision, setDraftRevision] = useState(0);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const step = navigation?.step ?? 0;
  const issue = navigation?.issue;
  const interfaceSection = issue && sections.find((section) => issue.path === section || issue.path.startsWith(`${section}.`));
  useLayoutEffect(() => {
    if (navigation && (!navigation.issue || !focusIssue(navigation.issue))) stepHeading.current?.focus();
  }, [navigation]);
  const result = generate(project);
  const adapter = result.device && findAdapter(result.device);
  const platformFields = adapter && result.device
    ? adapter.fieldsForDevice?.(result.device) ?? adapter.fields
    : [];
  const factoryReview = platformFields.find(({ key }) => key === 'factoryReviewed');

  function updateDevice(patch: Partial<DeviceInput>) {
    setProject((current) => {
      const device = { ...current.device, ...patch };
      const sameModelBuild = device.vendor === current.device.vendor && device.model === current.device.model &&
        device.version === current.device.version && device.build === current.device.build;
      if (sameModelBuild && current.restoreNeedsPortReview && !current.device.hardwareRevision && device.hardwareRevision) {
        return { ...current, device };
      }
      const sameTarget = sameModelBuild && device.hardwareRevision === current.device.hardwareRevision;
      if (!sameTarget) return { ...initialProject, device };
      if (device.hostname === current.device.hostname) return { ...current, device };
      const platform = { ...current.platform };
      if (factoryReview) delete platform.factoryReviewed;
      delete platform.virtualPortsReviewed;
      if (current.device.vendor === 'paloalto') {
        delete platform.vwireConfirmed;
        if (current.device.model.endsWith('-Azure')) {
          delete platform.defaults;
          delete platform.azureNicReviewed;
        }
      }
      return clearImportedState({ ...current, device, platform, restoredPortReviewKey: undefined,
        restoredFortilink: undefined, restoredLan: undefined, fortiEvidence: undefined });
    });
  }

  function updatePlatform(patch: Record<string, string>) {
    setProject((current) => {
      const platform = { ...current.platform, ...patch };
      const changes = Object.keys(patch).filter((key) => patch[key] !== current.platform?.[key]);
      if (current.device.vendor === 'paloalto' && Object.hasOwn(patch, 'defaults')) platform.vwireConfirmed = '';
      if (current.device.vendor === 'paloalto' && current.device.model.startsWith('VM-') &&
        ['layer3', 'subinterfaces', 'virtualRouter'].some((key) => changes.includes(key))) {
        delete platform.defaults;
        delete platform.azureNicReviewed;
      }
      if (factoryReview?.section === 'interfaces' &&
        current.platform?.factoryReviewed === 'yes' && ['vlans', 'ports', 'lacp', 'lags'].some((key) => changes.includes(key))) {
        platform.factoryReviewed = '';
      }
      if (current.device.vendor === 'cisco' && changes.includes('vlans')) {
        delete platform.routingIntent;
      }
      return { ...current, platform };
    });
  }

  function goTo(next: number, issue?: Issue) {
    navigate({ step: next, issue });
  }

  function openDraft(loaded: ProjectInput) {
    setProject(loaded);
    setDraftRevision((revision) => revision + 1);
    goTo(0);
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="app-mark" aria-hidden="true">›_</span>
          <span className="app-name">Network Baseline Config Generator</span>
          <span className="offline"><span aria-hidden="true" /> Offline</span>
        </div>
      </header>
      <main className="workspace">
        <div className="intro">
          <div>
            <h1>Soạn cấu hình thiết bị mạng</h1>
            <p>Thiết bị mới · Cấu hình xuất xưởng · Standalone</p>
          </div>
          <DraftControls project={project} openDraft={openDraft} />
        </div>
        <nav className="step-nav" aria-label="Các bước cấu hình">
          <ol>
            {steps.map(({ title, summary }, index) => (
              <li key={title}>
                <button type="button" aria-current={index === step ? 'step' : undefined} onClick={() => goTo(index)}>
                  <span className="step-number" aria-hidden="true">{index + 1}</span>
                  <span><strong>{title}</strong><small>{summary}</small></span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div className="layout">
          <section className="step-panel" aria-labelledby="step-heading">
            <div className="step-content" key={draftRevision}>
              <h2 id="step-heading" tabIndex={-1} ref={stepHeading}>{steps[step].title}</h2>
              {step === 0 && (
                <DeviceStep project={project} issues={result.issues} revealHostnameIssue={issue?.path === 'device.hostname'}
                  setDevice={updateDevice}
                  setProfile={(profile) => setProject((current) => ({ ...current, profile }))} />
              )}
              {step === 1 && !adapter && (
                <BaselineStep project={project} result={result}
                  update={(patch) => setProject((current) => ({ ...current, baseline: { ...current.baseline, ...patch } }))} />
              )}
              {step === 2 && !adapter && <NetworkStep project={project} result={result} initialSection={interfaceSection ?? 'physical'} setProject={setProject} />}
              {adapter && (step === 1 || step === 2) && <PlatformStep
                fields={platformFields} result={result} project={project} section={step === 1 ? 'baseline' : 'interfaces'} update={updatePlatform}
                openDevice={() => goTo(0)}
              />}
              {step === 3 && <ReviewStep result={result} project={project} platformFields={platformFields}
                openIssue={(issue) => goTo(stepForIssue(issue), issue)} />}
            </div>
            <div className="step-footer">
              {step > 0 && <button type="button" className="button secondary" onClick={() => goTo(step - 1)}>Quay lại</button>}
              {step < 3 && (
                <div className="step-actions">
                  {step < 2 && <button type="button" className="button secondary" onClick={() => goTo(3)}>Đến Review</button>}
                  <button type="button" className="button primary" onClick={() => goTo(step + 1)}>
                    {step === 2 ? 'Đến Review' : 'Tiếp tục'} <span aria-hidden="true">→</span>
                  </button>
                </div>
              )}
            </div>
          </section>
          <Preview result={result} showChecklist={step === 3} />
        </div>
      </main>
    </>
  );
}
