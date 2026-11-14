import { useRef, useState, type FormEvent } from 'react';
import type { Port } from './model';
import type { SwitchChoices } from './platform';
import { resolvePortSelection } from './portRange';
import { switchPortLine, switchVlanLine, type SwitchInputFormat } from './switchInput';
import SwitchMembershipFields, { initialMembership, selectedMembership } from './SwitchMembershipFields';

interface Feedback {
  message: string;
  error: boolean;
}

export function SwitchVlanForm({ format, choices, add }: {
  format: SwitchInputFormat;
  choices: SwitchChoices;
  add: (line: string, matches: (next: SwitchChoices) => boolean) => string | undefined;
}) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [feedback, setFeedback] = useState<Feedback>();
  const idField = useRef<HTMLInputElement>(null);

  function rejectMultiline(event: { preventDefault(): void }, value: string) {
    if (/[\r\n\u2028\u2029]/.test(value)) {
      event.preventDefault();
      setFeedback({ error: true, message: 'Dùng một VLAN ID và một tên VLAN. Dán nhiều dòng vào ô nhập VLAN bên dưới.' });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^[1-9][0-9]{0,3}(?![\s\S])/.test(id) || !/^[A-Za-z0-9_. -]{1,32}(?![\s\S])/.test(name.trim())) {
      setFeedback({ error: true, message: 'Nhập VLAN ID và tên từ 1 đến 32 ký tự ASCII.' });
      return;
    }
    if (choices.vlans.some((vlan) => vlan.id === id)) {
      setFeedback({ error: true, message: `VLAN ${id} đã có trong danh sách.` });
      return;
    }
    const vlan = { id, name: name.trim() };
    const error = add(switchVlanLine(format, vlan), (next) => next.vlans.some((item) => item.id === vlan.id && item.name === vlan.name));
    if (error) {
      setFeedback({ error: true, message: error });
      return;
    }
    setFeedback({ error: false, message: `Đã thêm VLAN ${vlan.id} · ${vlan.name}.` });
    setId('');
    setName('');
    idField.current?.focus();
  }

  return (
    <details className="catalog switch-tool switch-vlan-tool">
      <summary>Thêm VLAN theo biểu mẫu</summary>
      <form className="switch-form" onSubmit={submit}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="switch-vlan-id">VLAN ID</label>
            <input id="switch-vlan-id" ref={idField} inputMode="numeric" autoComplete="off"
              onPaste={(event) => rejectMultiline(event, event.clipboardData.getData('text/plain'))}
              onDrop={(event) => rejectMultiline(event, event.dataTransfer.getData('text/plain'))}
              value={id} onChange={(event) => { setId(event.target.value); setFeedback(undefined); }} />
          </div>
          <div className="field">
            <label htmlFor="switch-vlan-name">Tên VLAN</label>
            <input id="switch-vlan-name" autoComplete="off" spellCheck={false}
              onPaste={(event) => rejectMultiline(event, event.clipboardData.getData('text/plain'))}
              onDrop={(event) => rejectMultiline(event, event.dataTransfer.getData('text/plain'))}
              value={name} onChange={(event) => { setName(event.target.value); setFeedback(undefined); }} />
          </div>
        </div>
        <div className="switch-form-actions">
          <button className="button secondary" type="submit" disabled={!id || !name.trim()}>Thêm VLAN</button>
          <p role="status" className={feedback?.error ? 'switch-feedback field-errors' : 'switch-feedback'}>{feedback?.message}</p>
        </div>
      </form>
    </details>
  );
}

function portSelector(first: string, last: string): string {
  if (!last) return first;
  const prefix = first.replace(/\d+$/, '');
  return `${first}-${prefix === last.replace(/\d+$/, '') ? last.slice(prefix.length) : last}`;
}

export function SwitchPortForm({ ports, format, choices, add }: {
  ports: Port[];
  format: SwitchInputFormat;
  choices: SwitchChoices;
  add: (line: string, matches: (next: SwitchChoices) => boolean) => string | undefined;
}) {
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [membership, setMembership] = useState(initialMembership);
  const [feedback, setFeedback] = useState<Feedback>();
  const firstField = useRef<HTMLSelectElement>(null);
  const summary = useRef<HTMLElement>(null);

  const eligible = ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false);
  const available = eligible.filter(({ name }) => !choices.usedPorts.has(name));
  const eligibleNames = new Map(eligible.map(({ name }) => [name, name]));
  const firstAvailable = available.some(({ name }) => name === first);
  const endPorts = firstAvailable ? available.filter(({ name }) => {
    if (name === first) return false;
    const range = resolvePortSelection(`${first}-${name}`, eligibleNames);
    return typeof range !== 'string' && range.names.every((port) => !choices.usedPorts.has(port));
  }) : [];
  const lastAvailable = !last || endPorts.some(({ name }) => name === last);
  const selection = firstAvailable && lastAvailable ? portSelector(first, last) : '';
  const resolved = selection ? resolvePortSelection(selection, eligibleNames) : undefined;
  const vlans = selectedMembership(format, choices.vlans, membership);
  const line = typeof resolved === 'object' && vlans
    ? switchPortLine(format, selection, vlans.mode, vlans.primary, vlans.tagged, vlans.tagNative) : undefined;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!line || !resolved || typeof resolved === 'string') return;
    const error = add(line, (next) => resolved.names.every((name) => next.usedPorts.has(name)));
    if (error) {
      setFeedback({ error: true, message: error });
      return;
    }
    setFeedback({ error: false, message: `Đã thêm ${resolved.names.length} cổng · ${selection}.` });
    setFirst('');
    setLast('');
    (available.length === resolved.names.length ? summary.current : firstField.current)?.focus();
  }

  return (
    <details className="catalog switch-tool switch-port-tool">
      <summary ref={summary}>Chọn dải cổng theo model</summary>
      <p>{available.length ? `${available.length} cổng chưa gán trong bản nháp.` : 'Các cổng hỗ trợ đã được gán trong bản nháp.'}</p>
      {!choices.vlans.length && <p>Thêm VLAN ở phần trên để bắt đầu gán cổng.</p>}
      {choices.vlans.length > 0 && available.length > 0 && (
        <form className="switch-form" onSubmit={submit}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="switch-port-first">Cổng đầu</label>
              <select id="switch-port-first" ref={firstField} value={first} onChange={(event) => {
                setFirst(event.target.value); setLast(''); setFeedback(undefined);
              }}>
                <option value="">Chọn cổng</option>
                {first && !firstAvailable && <option value={first} disabled>{first} · đã gán</option>}
                {available.map(({ name, role }) => <option key={name} value={name}>{name} · {role}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="switch-port-last">Cổng cuối</label>
              <select id="switch-port-last" value={last} disabled={!firstAvailable || (!last && !endPorts.length)}
                onChange={(event) => { setLast(event.target.value); setFeedback(undefined); }}>
                <option value="">Chỉ cổng đầu</option>
                {last && !lastAvailable && <option value={last} disabled>{last} · dải không còn hợp lệ</option>}
                {endPorts.map(({ name, role }) => <option key={name} value={name}>{name} · {role}</option>)}
              </select>
            </div>
            <SwitchMembershipFields prefix="switch-port" modeLabel="Chế độ cổng" format={format} vlans={choices.vlans}
              draft={membership} update={(next) => { setMembership(next); setFeedback(undefined); }} />
          </div>
          {line && typeof resolved === 'object' && <div className="switch-line">
            <span>{resolved.names.length} cổng sẽ được thêm</span>
            <code>{line}</code>
          </div>}
          <button className="button primary switch-add" type="submit" disabled={!line}>Thêm vào cấu hình cổng</button>
        </form>
      )}
      <p role="status" className={feedback?.error ? 'switch-feedback field-errors' : 'switch-feedback'}>{feedback?.message}</p>
    </details>
  );
}
