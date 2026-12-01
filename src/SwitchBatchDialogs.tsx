import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkspaceDraft } from './draft';
import { deviceTarget } from './deviceIdentity';
import { batchSwitchCatalog, type SwitchBatchTemplate } from './switchFleet';
import { integerInRange } from './validator';

export function BatchDialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useEffect(() => {
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.showModal();
    return () => { previous.current?.focus(); };
  }, []);
  return <dialog className="batch-dialog" ref={dialog} aria-labelledby="batch-dialog-title" onCancel={(event) => {
    event.preventDefault(); close();
  }}>
    <div className="batch-dialog-heading"><h2 id="batch-dialog-title">{title}</h2>
      <button className="text-button" type="button" aria-label="Đóng hộp thoại" onClick={close}>Đóng</button></div>
    {children}
  </dialog>;
}

export function BatchTemplateDialog({ source, initialName, close, create }: {
  source?: WorkspaceDraft;
  initialName?: string;
  close: () => void;
  create: (name: string, workspace: WorkspaceDraft) => void;
}) {
  const models = [...new Map(batchSwitchCatalog.map((device) => [`${device.vendor}/${device.model}`, device])).values()];
  const first = source?.project.device ?? models[0];
  const [name, setName] = useState(initialName ?? '');
  const [search, setSearch] = useState('');
  const [model, setModel] = useState(`${first.vendor}/${first.model}`);
  const entries = batchSwitchCatalog.filter((entry) => `${entry.vendor}/${entry.model}` === model);
  const [version, setVersion] = useState(first.version);
  const versions = [...new Set(entries.map((entry) => entry.version))];
  const [build, setBuild] = useState(first.build);
  const builds = [...new Set(entries.filter((entry) => entry.version === version).map((entry) => entry.build))];
  const [revision, setRevision] = useState(first.hardwareRevision ?? '');
  const [error, setError] = useState('');
  const words = search.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const sku = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = words.length > 0 && models.some((entry) => sku(entry.model) === words.join(''));
  const matching = models.filter((entry) => exact ? sku(entry.model) === words.join('') : words.every((word) =>
    word === 'c1xxx' ? entry.vendor === 'cisco' && /^C1(?:000|200|300|300X)-/.test(entry.model)
      : `${entry.vendor} ${entry.model} ${entry.product} ${entry.os}`.toLowerCase().includes(word) || sku(entry.model).includes(word)));
  const selected = entries.find((entry) => entry.version === version && entry.build === build && (entry.hardwareRevision ?? '') === revision);
  const revisions = entries.filter((entry) => entry.version === version && entry.build === build).flatMap((entry) => entry.hardwareRevision ? [entry.hardwareRevision] : []);

  function submit() {
    try {
      if (!name.trim()) throw new Error('Nhập tên mẫu để nhận diện trong bảng thiết bị.');
      if (!selected) throw new Error('Chọn đúng model, firmware, build và revision trong catalog.');
      const workspace: WorkspaceDraft = source ? structuredClone(source) : { project: {
        device: { ...deviceTarget(selected), hostname: '' }, profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [], platform: {},
      }, values: {} };
      workspace.project.device = { ...deviceTarget(selected), hostname: '' };
      workspace.project.deployment = undefined;
      create(name.trim(), workspace);
    } catch (error) { setError(error instanceof Error ? error.message : 'Chưa tạo được mẫu.'); }
  }

  return <BatchDialog title={source ? 'Nhân mẫu cấu hình' : 'Tạo mẫu cấu hình'} close={close}>
    <div className="form-grid">
      <div className="field full-width"><label htmlFor="batch-template-name">Tên mẫu</label>
        <input id="batch-template-name" autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Access 24 cổng" /></div>
      <div className="field full-width"><label htmlFor="batch-model-search">Tìm model switch</label>
        <input id="batch-model-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      <div className="field full-width"><label htmlFor="batch-template-model">Model switch</label>
        <select id="batch-template-model" value={model} onChange={(event) => {
          const entry = batchSwitchCatalog.find((entry) => `${entry.vendor}/${entry.model}` === event.target.value)!;
          setModel(event.target.value); setVersion(entry.version); setBuild(entry.build); setRevision(entry.hardwareRevision ?? '');
        }}>
          {!matching.some((entry) => `${entry.vendor}/${entry.model}` === model) && <option value={model}>{entries[0]?.product ?? model} · đang chọn</option>}
          {matching.map((entry) => <option key={`${entry.vendor}/${entry.model}`} value={`${entry.vendor}/${entry.model}`}>
            {entry.product} · {entry.os}
          </option>)}
        </select></div>
      <div className="field"><label htmlFor="batch-template-version">Firmware của mẫu</label>
        <select id="batch-template-version" value={version} onChange={(event) => {
          const entry = entries.find((entry) => entry.version === event.target.value)!;
          setVersion(entry.version); setBuild(entry.build); setRevision(entry.hardwareRevision ?? '');
        }}>{versions.map((value) => <option key={value}>{value}</option>)}</select></div>
      {builds.some(Boolean) && <div className="field"><label htmlFor="batch-template-build">Build của mẫu</label>
        <select id="batch-template-build" value={build} onChange={(event) => {
          const entry = entries.find((entry) => entry.version === version && entry.build === event.target.value)!;
          setBuild(entry.build); setRevision(entry.hardwareRevision ?? '');
        }}>{builds.map((value) => <option key={value}>{value}</option>)}</select></div>}
      {revisions.length > 0 && <div className="field"><label htmlFor="batch-template-revision">Revision phần cứng</label>
        <select id="batch-template-revision" value={revision} onChange={(event) => setRevision(event.target.value)}>
          {revisions.map((value) => <option key={value}>{value}</option>)}
        </select></div>}
    </div>
    {source && <p className="field-hint">Mẫu mới được kiểm tra theo model đã chọn. Đối chiếu lại VLAN, tên cổng và dải cổng khi thay model.</p>}
    {error && <p className="field-errors" role="alert">{error}</p>}
    <div className="batch-dialog-actions"><button className="button secondary" onClick={close}>Hủy</button>
      <button className="button primary" onClick={submit}>Tạo và sửa mẫu</button></div>
  </BatchDialog>;
}

export interface BatchAddOptions { templateId: string; count: number; prefix: string; suffix: string; start: number; digits: number; startCidr: string; excluded: string; }

export function BatchAddDialog({ templates, remaining, close, add }: {
  templates: readonly SwitchBatchTemplate[]; remaining: number; close: () => void; add: (options: BatchAddOptions) => void;
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [count, setCount] = useState('1');
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [start, setStart] = useState('1');
  const [digits, setDigits] = useState('3');
  const [startCidr, setStartCidr] = useState('');
  const [excluded, setExcluded] = useState('');
  const [error, setError] = useState('');
  const template = templates.find(({ id }) => id === templateId);
  return <BatchDialog title="Thêm switch vào đợt" close={close}>
    <div className="form-grid">
      <div className="field"><label htmlFor="batch-add-template">Mẫu cấu hình</label>
        <select id="batch-add-template" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
          {templates.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></div>
      <div className="field"><label htmlFor="batch-add-count">Số switch</label>
        <input id="batch-add-count" inputMode="numeric" value={count} onChange={(event) => setCount(event.target.value)} />
        <p className="field-hint">Còn {remaining} vị trí trong đợt.</p></div>
      <div className="field"><label htmlFor="batch-add-prefix">Tiền tố hostname</label>
        <input id="batch-add-prefix" value={prefix} onChange={(event) => setPrefix(event.target.value)} placeholder="SW-ACC-" /></div>
      <div className="field"><label htmlFor="batch-add-suffix">Hậu tố hostname</label>
        <input id="batch-add-suffix" value={suffix} onChange={(event) => setSuffix(event.target.value)} /></div>
      <div className="field"><label htmlFor="batch-add-start">Số bắt đầu</label>
        <input id="batch-add-start" inputMode="numeric" value={start} onChange={(event) => setStart(event.target.value)} /></div>
      <div className="field"><label htmlFor="batch-add-digits">Số chữ số</label>
        <input id="batch-add-digits" inputMode="numeric" value={digits} onChange={(event) => setDigits(event.target.value)} /></div>
      <div className="field full-width"><label htmlFor="batch-add-ip">IP/CIDR bắt đầu</label>
        <input id="batch-add-ip" value={startCidr} disabled={!template?.managementVlanId}
          onChange={(event) => setStartCidr(event.target.value)} placeholder="Nhập dải IP của đợt" />
        <p className="field-hint">{template?.managementVlanId ? `Gán vào VLAN quản trị ${template.managementVlanId}. Để trống để nhập IP sau.`
          : 'Chọn VLAN quản trị trong mẫu để cấp IP theo dải.'}</p></div>
      {startCidr && <div className="field full-width"><label htmlFor="batch-add-excluded">IP loại trừ</label>
        <textarea id="batch-add-excluded" rows={2} value={excluded} onChange={(event) => setExcluded(event.target.value)} />
        <p className="field-hint">Nhập IP đã dùng hoặc dành riêng, cách nhau bằng dấu phẩy hay xuống dòng.</p></div>}
    </div>
    <p className="field-hint">{prefix || suffix ? `Hostname đầu tiên: ${prefix}${start.padStart(Math.max(1, Math.min(6, Number(digits) || 1)), '0')}${suffix}` : 'Để trống tiền tố và hậu tố để nhập hostname tại bảng thiết bị.'}</p>
    {error && <p className="field-errors" role="alert">{error}</p>}
    <div className="batch-dialog-actions"><button className="button secondary" onClick={close}>Hủy</button>
      <button className="button primary" onClick={() => {
        try {
          if (!integerInRange(count, 1, remaining) || !integerInRange(start, 0, 999999) || !integerInRange(digits, 1, 6)) throw new Error('Kiểm tra số switch, số bắt đầu và số chữ số (1–6).');
          add({ templateId, count: Number(count), prefix, suffix, start: Number(start), digits: Number(digits), startCidr, excluded });
        } catch (error) { setError(error instanceof Error ? error.message : 'Chưa thêm được switch.'); }
      }}>Thêm {Number(count) || ''} switch</button></div>
  </BatchDialog>;
}
