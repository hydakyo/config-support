import { useRef, useState, type FormEvent } from 'react';
import type { Port } from './model';
import type { SwitchChoices } from './platform';
import SwitchMembershipFields, { initialMembership, selectedMembership } from './SwitchMembershipFields';
import { switchLagLines, type SwitchInputFormat, type SwitchLagLines } from './switchInput';
import { integerInRange } from './validator';

export default function SwitchLagForm({ ports, reservedNames, format, choices, add }: {
  ports: Port[];
  reservedNames: readonly string[];
  format: SwitchInputFormat;
  choices: SwitchChoices;
  add: (lines: SwitchLagLines, matches: (next: SwitchChoices) => boolean) => string | undefined;
}) {
  const [groupInput, setGroupInput] = useState('');
  const [lacpMode, setLacpMode] = useState<'active' | 'passive'>('active');
  const [members, setMembers] = useState<string[]>([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [membership, setMembership] = useState(initialMembership);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>();
  const groupField = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLElement>(null);

  const { groups, minId, maxId, maxGroups, maxMembers, memberGrouping = 'media' } = choices.lag;
  const numericRange = minId !== undefined && maxId !== undefined ? { min: minId, max: maxId } : undefined;
  const prefix = format.lag === 'junos' ? 'ae' : '';
  const rawName = groupInput.trim();
  const id = prefix ? rawName.replace(/^ae/i, '') : rawName;
  const name = `${prefix}${id}`;
  const groupKey = name.toLowerCase();
  const groupRange = numericRange && `${prefix}${numericRange.min}–${prefix}${numericRange.max}`;
  const rangeExhausted = !!numericRange && groups.size >= numericRange.max - numericRange.min + 1;
  const atGroupLimit = maxGroups !== undefined && groups.size >= maxGroups;
  const groupIssue = !rawName ? undefined
    : numericRange && !integerInRange(id, numericRange.min, numericRange.max) ? `Dùng ID trong dải ${groupRange}.`
    : !numericRange && !/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(name) ? 'Dùng 1–15 ký tự, bắt đầu bằng chữ cái. Có thể dùng chữ số, dấu gạch ngang và gạch dưới.'
    : groups.has(groupKey) ? `Nhóm ${name} đã dùng trong bản nháp.`
    : !numericRange && (reservedNames.some((reserved) => reserved.toLowerCase() === groupKey) ||
      ports.some((port) => port.name.toLowerCase() === groupKey)) ? `Tên ${name} đã dành cho cổng hoặc hệ thống.` : undefined;
  let suggestedId: string | undefined;
  if (numericRange && !atGroupLimit && !rangeExhausted && (!rawName || groupIssue)) {
    for (let index = numericRange.min; index <= numericRange.max; index += 1) {
      if (groups.has(`${prefix}${index}`)) continue;
      suggestedId = `${prefix}${index}`;
      break;
    }
  }

  const eligible = ports.filter(({ physical, lacp, cliNameVerified }) => physical && lacp && cliNameVerified !== false);
  const available = eligible.filter(({ name }) => !choices.usedPorts.has(name));
  const chosen = eligible.filter(({ name }) => members.includes(name));
  const memberType = chosen[0]?.[memberGrouping];
  const compatible = memberType ? available.filter((port) => port[memberGrouping] === memberType) : available;
  const search = memberSearch.trim().toLowerCase();
  const visible = eligible.filter((port) => members.includes(port.name) ||
    (compatible.includes(port) && port.name.toLowerCase().includes(search)));
  const claimed = members.filter((member) => choices.usedPorts.has(member));
  const memberLimit = maxMembers !== undefined && members.length >= maxMembers;
  const hasPair = new Set(available.map((port) => port[memberGrouping])).size < available.length;
  const canAddGroup = !atGroupLimit && !rangeExhausted;
  const fixedMode = format.lag === 'csv-auto' ? 'LACP tự thương lượng (mode auto)'
    : format.lag === 'space-dynamic' ? (format.syntax === 'aos-switch' ? 'LACP tĩnh (Trk)' : 'LACP động') : undefined;

  const vlans = selectedMembership(format, choices.vlans, membership);
  const lines = vlans && rawName && !groupIssue && canAddGroup && !claimed.length && chosen.length === members.length
    ? switchLagLines(format, name, lacpMode, chosen.map((port) => port.name), vlans) : undefined;

  function updateGroup(value: string) {
    setGroupInput(value);
    setFeedback(undefined);
  }

  function rejectMultiline(event: { preventDefault(): void }, value: string) {
    if (!/[\r\n\u2028\u2029]/.test(value)) return;
    event.preventDefault();
    setFeedback({ error: true, message: 'Nhập một ID hoặc tên cho nhóm. Dán nhiều dòng vào ô nhập LACP bên dưới.' });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lines) return;
    const error = add(lines, (next) => next.lag.groups.has(groupKey) && members.every((member) => next.usedPorts.has(member)));
    if (error) {
      setFeedback({ error: true, message: error });
      return;
    }
    setFeedback({ error: false, message: `Đã thêm nhóm ${name} với ${members.length} cổng.` });
    setGroupInput('');
    setMembers([]);
    setMemberSearch('');
    const remaining = available.filter((port) => !members.includes(port.name));
    const anotherPair = new Set(remaining.map((port) => port[memberGrouping])).size < remaining.length;
    const lastGroup = (maxGroups !== undefined && groups.size + 1 >= maxGroups) ||
      (numericRange && groups.size + 1 >= numericRange.max - numericRange.min + 1);
    (anotherPair && !lastGroup ? groupField.current : summary.current)?.focus();
  }

  return <details className="catalog switch-tool switch-lag-tool">
    <summary ref={summary}>Thêm nhóm LACP theo biểu mẫu</summary>
    {!canAddGroup && <p>{atGroupLimit ? `Giới hạn ${maxGroups} nhóm trên model này đã đạt hoặc đã vượt.` : 'Đã dùng hết ID nhóm của model.'}</p>}
    {!hasPair && <p>Cần ít nhất hai cổng cùng loại còn trống. Kiểm tra lại các dải cổng và nhóm đã gán.</p>}
    {!choices.vlans.length && <p>Thêm VLAN ở phần trên để gán access hoặc trunk cho nhóm.</p>}
    {((canAddGroup && hasPair) || members.length > 0) && choices.vlans.length > 0 && <form className="switch-form" onSubmit={submit}>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="switch-lag-id">{numericRange ? 'ID nhóm LACP' : 'Tên nhóm LACP'}</label>
          <input id="switch-lag-id" ref={groupField} inputMode={numericRange && !prefix ? 'numeric' : undefined} autoComplete="off"
            spellCheck={false} value={groupInput} aria-invalid={!!groupIssue} aria-describedby="switch-lag-id-hint"
            onPaste={(event) => rejectMultiline(event, event.clipboardData.getData('text/plain'))}
            onDrop={(event) => rejectMultiline(event, event.dataTransfer.getData('text/plain'))}
            onChange={(event) => updateGroup(event.target.value)} />
          <p id="switch-lag-id-hint" className={groupIssue ? 'field-errors' : 'field-hint'}>
            {groupIssue ?? (numericRange ? `Dải ${groupRange} theo model.` : 'Tên riêng của nhóm trên FortiSwitch.')}
            {suggestedId && <> <button type="button" className="text-button" onClick={() => {
              updateGroup(suggestedId); groupField.current?.focus();
            }}>Dùng {suggestedId}</button></>}
          </p>
        </div>
        <div className="field">
          <label htmlFor="switch-lag-negotiation">Chế độ LACP</label>
          <select id="switch-lag-negotiation" value={fixedMode ? 'fixed' : lacpMode} disabled={!!fixedMode}
            onChange={(event) => { setLacpMode(event.target.value === 'passive' ? 'passive' : 'active'); setFeedback(undefined); }}>
            {fixedMode ? <option value="fixed">{fixedMode}</option> : <>
              <option value="active">Active</option><option value="passive">Passive</option>
            </>}
          </select>
          {!fixedMode && lacpMode === 'passive' && <p className="field-hint">Đầu đối diện phải dùng Active.</p>}
        </div>
        <fieldset className="switch-tagged full-width">
          <legend>Cổng thành viên</legend>
          {(compatible.length > 12 || memberSearch !== '') && <div className="field switch-vlan-search">
            <label htmlFor="switch-lag-search">Tìm theo tên cổng</label>
            <input id="switch-lag-search" type="search" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} />
          </div>}
          <p className="field-hint">Đã chọn {members.length}{maxMembers !== undefined && `/${maxMembers}`} cổng{memberType && ` · ${memberType}`}.
            {members.length < 2 && ' Chọn ít nhất hai cổng cùng loại.'}</p>
          {visible.length ? <div className="switch-vlan-options switch-lag-options">
            {visible.map((port) => {
              const checked = members.includes(port.name);
              return <label key={port.name}>
                <input type="checkbox" checked={checked} disabled={!checked && memberLimit} onChange={(event) => {
                  setMembers(event.target.checked ? [...members, port.name] : members.filter((name) => name !== port.name));
                  setFeedback(undefined);
                }} />
                <span>{port.name}<small>{choices.usedPorts.has(port.name) ? 'Đã gán trong bản nháp' : port.media}</small></span>
              </label>;
            })}
          </div> : <p>Không tìm thấy cổng phù hợp.</p>}
          {claimed.length > 0 && <p role="status" className="field-errors">Bỏ chọn cổng đã gán {claimed.join(', ')} để tiếp tục.</p>}
        </fieldset>
        <SwitchMembershipFields prefix="switch-lag" modeLabel="Chế độ VLAN của nhóm" format={format} vlans={choices.vlans}
          draft={membership} update={(next) => { setMembership(next); setFeedback(undefined); }} />
      </div>
      {lines && <div className="switch-line">
        <span>{members.length} cổng sẽ được thêm vào nhóm {name}</span>
        <code>{lines.lag}</code>
        {lines.port && <code>{lines.port}</code>}
      </div>}
      <button className="button primary switch-add" type="submit" disabled={!lines}>Thêm nhóm LACP</button>
    </form>}
    <p role="status" className={feedback?.error ? 'switch-feedback field-errors' : 'switch-feedback'}>{feedback?.message}</p>
  </details>;
}
