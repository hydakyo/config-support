import { useLayoutEffect, useId, useRef, useState, type ComponentProps } from 'react';
import DesignTablePaste from './DesignTablePaste';
import { useInterfaceEntry } from './interfaceEntrySession';
import type { LiveSwitchFeedback, SwitchDesignRow } from './liveSwitchDesign';
import type { Port } from './model';
import type { SwitchLagChoices, SwitchVlan } from './platform';
import { compactPortRange, formatPortRange, portNameMap, resolvePortSelection } from './portRange';
import type { PairedSwitchSettings } from './pairedSwitchBatch';
import type { SwitchPortResolver } from './switchBatch';
import type { SwitchInputFormat } from './switchInput';
import SwitchMembershipFields, { initialMembership } from './SwitchMembershipFields';
import { integerInRange } from './validator';

const rowLabels = { vlan: 'VLAN', port: 'Cổng', lacp: 'LACP' };
type RowType = keyof typeof rowLabels;
type DesignKind = 'single' | 'fortilink-direct' | 'fortilink-split' | 'fortilink-mclag' | PairedSwitchSettings['kind'];
type PortSelection = ReturnType<SwitchPortResolver>;
type LagLimits = SwitchLagChoices & { reservedIds?: readonly string[] };

function availableVlans(vlans: readonly SwitchVlan[], rows: readonly SwitchDesignRow[], pasted: readonly SwitchVlan[] = []) {
  const options = new Map(vlans.map((vlan) => [vlan.id, vlan]));
  for (const row of rows) {
    if (row.type !== 'vlan') continue;
    const id = row.id.trim();
    const name = row.name.trim();
    if (integerInRange(id, 1, 4094) && name && !options.has(id)) options.set(id, { id, name });
  }
  for (const vlan of pasted) if (!options.has(vlan.id)) options.set(vlan.id, vlan);
  return [...options.values()];
}

export function SingleLineInput({ id, onChange, 'aria-describedby': hint, ...props }: ComponentProps<'input'> & { id: string }) {
  const [lineBreakRejected, setLineBreakRejected] = useState(false);
  const rejected = `${id}-rejected`;
  function rejectLineBreaks(event: { preventDefault(): void }, value: string) {
    const hasLineBreaks = /[\r\n\u2028\u2029]/u.test(value);
    if (hasLineBreaks) event.preventDefault();
    setLineBreakRejected(hasLineBreaks);
  }
  return <>
    <input {...props} id={id} aria-describedby={[hint, lineBreakRejected && rejected].filter(Boolean).join(' ') || undefined}
      onPaste={(event) => rejectLineBreaks(event, event.clipboardData.getData('text/plain'))}
      onDrop={(event) => rejectLineBreaks(event, event.dataTransfer.getData('text/plain'))}
      onChange={(event) => { setLineBreakRejected(false); onChange?.(event); }} />
    {lineBreakRejected && <p id={rejected} className="field-errors" role="status">
      Đã chặn nội dung có ký tự xuống dòng. Giá trị hiện tại được giữ nguyên.
    </p>}
  </>;
}

function portScope(inventory: readonly Port[], os: string | undefined, resolveSelection: SwitchPortResolver | undefined,
  allowCommas: boolean) {
  const ports = new Map(inventory.filter((port) => port.physical && port.cliNameVerified !== false).map((port) => [port.name, port]));
  const vlanNames = portNameMap(inventory);
  const physicalNames = portNameMap(inventory, false);
  function supports(port: Port, row: SwitchDesignRow) {
    return row.type === 'lacp' ? port.lacp : port.vlan || (!row.membership && os === 'AOS-CX');
  }
  function resolve(value: string, row: SwitchDesignRow): PortSelection {
    const input = allowCommas ? value.replaceAll(',', '+') : value;
    const names = row.type === 'lacp' || (!row.membership && os === 'AOS-CX') ? physicalNames : vlanNames;
    const selection = resolveSelection ? resolveSelection(input) : resolvePortSelection(input, names, os);
    if (typeof selection === 'string') return selection;
    const unsupported = selection.names.find((name) => {
      const port = ports.get(name);
      return !port || !supports(port, row);
    });
    return unsupported ? `Cổng ${unsupported} không hỗ trợ ${row.type === 'lacp' ? 'LACP' : 'chế độ đã chọn'}.` : selection;
  }
  return { ports, supports, resolve, names: physicalNames };
}

function draftPortClaims(rows: readonly SwitchDesignRow[], scope: ReturnType<typeof portScope>, side: 'portsA' | 'portsB') {
  const selected = new Map<number, PortSelection>();
  const claimed = new Map<string, number>();
  for (const row of rows) {
    const input = row[side].trim();
    if (row.type === 'vlan' || !input) continue;
    const selection = scope.resolve(input, row);
    selected.set(row.key, selection);
    if (typeof selection === 'string') continue;
    for (const name of selection.names) {
      if (!claimed.has(name)) claimed.set(name, row.key);
    }
  }
  return { selected, claimed };
}

function freePortRanges(ranges: readonly string[][], isUsed: (name: string) => boolean, names: ReadonlyMap<string, string>) {
  const free: string[][] = [];
  for (const range of ranges) {
    let segment: string[] | undefined;
    for (const name of range) {
      if (isUsed(name)) segment = undefined;
      else if (segment) segment.push(name);
      else free.push(segment = [name]);
    }
  }
  return free.map((range) => compactPortRange(range, names) ?? range.join('+')).join('+');
}

function PortRangeField({ id, label, row, side, scope, draft, used, example, numberExample, lagLimits, lagPortGroup, update }: {
  id: string;
  label: string;
  row: SwitchDesignRow;
  side: 'portsA' | 'portsB';
  scope: ReturnType<typeof portScope>;
  draft: ReturnType<typeof draftPortClaims>;
  used?: ReadonlySet<string>;
  example?: string;
  numberExample?: string;
  lagLimits?: LagLimits;
  lagPortGroup?: (port: Port) => string;
  update: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const startInput = useRef<HTMLSelectElement>(null);
  const [picking, setPicking] = useState(false);
  const [selection, setSelection] = useState<{ prefix: string; first: string; last: string }>();
  const value = row[side];
  const lag = row.type === 'lacp';
  const resolved = draft.selected.get(row.key);
  const isUsed = (name: string) => used?.has(name) || (draft.claimed.has(name) && draft.claimed.get(name) !== row.key);
  const eligible = [...scope.ports.values()].filter((port) => scope.supports(port, row));
  const available = eligible.filter(({ name }) => !isUsed(name));
  const occupied = typeof resolved === 'object' ? resolved.names.filter(isUsed) : [];
  const freeCount = typeof resolved === 'object' ? resolved.names.length - occupied.length : 0;

  function rangeIssue(result: PortSelection | undefined) {
    if (typeof result === 'string' || !result) return result;
    const claimed = result.names.find(isUsed);
    if (claimed) return `Cổng ${claimed} đã gán trong thiết kế hoặc một dòng khác.`;
    if (!lag) return;
    const memberGrouping = lagLimits?.memberGrouping ?? 'media';
    const ports = result.names.map((name) => scope.ports.get(name)!);
    if (new Set(ports.map((port) => port[memberGrouping])).size > 1) return 'Chọn các cổng cùng loại cho mỗi nhóm LACP.';
    if (lagPortGroup && new Set(ports.map(lagPortGroup)).size > 1) return 'Chọn cổng cùng loại trên một member cho mỗi nhóm LACP.';
    if (lagLimits?.maxMembers !== undefined && ports.length > lagLimits.maxMembers) {
      return `Tối đa ${lagLimits.maxMembers} cổng.`;
    }
  }

  const issue = rangeIssue(resolved);
  const rangeText = (range: NonNullable<typeof selection>) => [range.prefix,
    range.first ? formatPortRange(range.first, range.last) : ''].filter(Boolean).join('+');
  const selected = selection && rangeText(selection) === value.trim() ? selection : undefined;
  const prefix = selected?.prefix ?? (issue ? '' : value.trim());
  const first = selected?.first ?? '';
  const last = selected?.last ?? '';
  const canPick = (start: string, end = '') => !rangeIssue(scope.resolve(rangeText({ prefix, first: start, last: end }), row));
  const starts = picking ? available.filter(({ name }) => canPick(name)) : [];
  const startValid = starts.some(({ name }) => name === first);
  const ends = startValid ? available.filter(({ name }) => name !== first && canPick(first, name)) : [];
  const lastValid = !last || ends.some(({ name }) => name === last);
  const modelExample = example ?? eligible[0]?.name;

  function choose(next: NonNullable<typeof selection>) {
    setSelection(next.first ? next : undefined);
    update(rangeText(next));
  }

  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <SingleLineInput id={id} ref={input} value={value} autoComplete="off" spellCheck={false} maxLength={4096}
      onChange={(event) => { setSelection(undefined); update(event.target.value); }}
      placeholder={numberExample ?? modelExample} aria-invalid={Boolean(issue) || undefined} aria-describedby={`${id}-hint ${id}-status`} />
    <p id={`${id}-hint`} className="field-hint">
      Dùng dấu + giữa các cổng hoặc dải.{modelExample && <> Ví dụ <code>{modelExample}</code>{numberExample && numberExample !== modelExample
        ? <> hoặc <code>{numberExample}</code>.</> : '.'}</>}
    </p>
    <p id={`${id}-status`} className={issue ? 'field-errors' : 'field-hint'} aria-live="polite">
      {issue ?? (typeof resolved === 'object' ? `${resolved.names.length} cổng hợp lệ theo model.`
        : available.length ? `Có ${available.length} cổng khả dụng.` : eligible.length ? 'Các cổng phù hợp đã được gán.' : '')}
    </p>
    {typeof resolved === 'object' && occupied.length > 0 && freeCount > 0 && <div className="switch-form-actions">
      <button className="button secondary" type="button" onClick={() => {
        setSelection(undefined);
        update(freePortRanges(resolved.ranges, isUsed, scope.names));
        input.current?.focus();
      }}>Giữ {freeCount} cổng chưa gán</button>
    </div>}
    {eligible.length > 0 && <details onToggle={(event) => setPicking(event.currentTarget.open)}>
      <summary>Chọn cổng từ danh mục</summary>
      {picking && <div className="switch-form">
        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${id}-first`}>Cổng đầu</label>
            <select id={`${id}-first`} ref={startInput} value={startValid ? first : ''}
              onChange={(event) => choose({ prefix, first: event.target.value, last: '' })}>
              <option value="">Chọn cổng</option>
              {starts.map(({ name, role }) => <option key={name} value={name}>{name} · {role}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-last`}>Cổng cuối</label>
            <select id={`${id}-last`} value={lastValid ? last : ''} disabled={!startValid || !ends.length}
              onChange={(event) => { if (selected) choose({ ...selected, last: event.target.value }); }}>
              <option value="">Chỉ cổng đầu</option>
              {ends.map(({ name }) => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
        </div>
        <button className="button secondary switch-add" type="button" disabled={!startValid || !lastValid ||
          (lag && lagLimits?.maxMembers !== undefined && freeCount >= lagLimits.maxMembers)} onClick={() => {
          setSelection(undefined);
          startInput.current?.focus();
        }}>Thêm dải khác</button>
      </div>}
    </details>}
  </div>;
}

function lagKey(id: string, prefix: string) {
  const name = id.trim().toLowerCase();
  return name && !name.startsWith(prefix) ? `${prefix}${name}` : name;
}

function LagIdField({ id, row, prefix, limits, otherIds, update }: {
  id: string;
  row: SwitchDesignRow;
  prefix: string;
  limits?: LagLimits;
  otherIds: ReadonlyMap<string, number>;
  update: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const key = lagKey(row.id, prefix);
  const { minId, maxId, maxMembers, maxGroups, groups, reservedIds = [] } = limits ?? {};
  const range = minId !== undefined && maxId !== undefined ? `${prefix}${minId}–${prefix}${maxId}` : undefined;
  const isReserved = (name: string) => reservedIds.includes(name);
  const isUsed = (name: string) => groups?.has(name) || (otherIds.has(name) && otherIds.get(name) !== row.key);
  const issue = !key ? undefined : minId !== undefined && maxId !== undefined && !integerInRange(key.slice(prefix.length), minId, maxId)
    ? `Chọn ID trong dải ${range}.` : isReserved(key) ? `ID ${key} dành cho liên kết của cụm.`
      : isUsed(key) ? `Nhóm ${key} đã gán trong thiết kế hoặc một dòng khác.` : undefined;
  const otherGroups = new Set(groups);
  for (const [name, owner] of otherIds) {
    if (owner !== row.key && !isReserved(name)) otherGroups.add(name);
  }
  let suggested: string | undefined;
  if (minId !== undefined && maxId !== undefined && (!key || issue) && (maxGroups === undefined || otherGroups.size < maxGroups)) {
    for (let number = minId; number <= maxId; number += 1) {
      const name = `${prefix}${number}`;
      if (isUsed(name) || isReserved(name)) continue;
      suggested = name;
      break;
    }
  }
  return <div className="field">
    <label htmlFor={id}>{range ? 'ID nhóm LACP' : 'Tên nhóm LACP'}</label>
    <SingleLineInput id={id} ref={input} value={row.id} inputMode={range && !prefix ? 'numeric' : 'text'} maxLength={32}
      autoComplete="off" spellCheck={false} aria-invalid={Boolean(issue) || undefined} aria-describedby={`${id}-hint`}
      onChange={(event) => update(event.target.value)} />
    <p id={`${id}-hint`} className={issue ? 'field-errors' : 'field-hint'}>
      {issue ?? <>{range ? `ID ${range}.` : 'Tên riêng của nhóm.'}
        {maxMembers !== undefined && ` Tối đa ${maxMembers} cổng${reservedIds.length || row.lagScope === 'mclag' ? ' mỗi peer' : ''}.`}
        {maxGroups !== undefined && ` Tối đa ${maxGroups} nhóm.`}</>}
      {suggested && <> <button type="button" className="text-button" onClick={() => {
        update(suggested);
        input.current?.focus();
      }}>Dùng {suggested}</button></>}
    </p>
  </div>;
}

export default function SwitchDesignTable({ kind, format, vlans, ports, secondaryPorts = ports, usedPrimaryPorts, usedSecondaryPorts,
  os, resolveSelection, portExample, numberExample, shutdown, allowLacp = true, lagLimits, lagPortGroup, feedback }: {
  kind: DesignKind;
  format: SwitchInputFormat;
  vlans: readonly SwitchVlan[];
  ports: readonly Port[];
  secondaryPorts?: readonly Port[];
  usedPrimaryPorts: ReadonlySet<string>;
  usedSecondaryPorts?: ReadonlySet<string>;
  os?: string;
  resolveSelection?: SwitchPortResolver;
  portExample?: string;
  numberExample?: string;
  shutdown: boolean;
  allowLacp?: boolean;
  lagLimits?: LagLimits;
  lagPortGroup?: (port: Port) => string;
  feedback?: LiveSwitchFeedback;
}) {
  const id = useId();
  const [rows, setRows] = useInterfaceEntry<SwitchDesignRow[]>('switch-rows', () => []);
  const nextRow = useRef((rows.at(-1)?.key ?? -1) + 1);
  const pendingFocus = useRef<number>(undefined);
  const form = useRef<HTMLDivElement>(null);
  const addVlan = useRef<HTMLButtonElement>(null);
  const paired = kind !== 'single' && kind !== 'fortilink-direct';
  const fortiLinkPair = kind === 'fortilink-split' || kind === 'fortilink-mclag';
  const defaultLagScope = kind === 'fortilink-mclag' ? 'mclag' : 'a';
  const fixedLacp = format.lag === 'csv-auto' || format.lag === 'space-dynamic';
  const vlanOptions = availableVlans(vlans, rows, feedback?.tableVlans);
  const primary = portScope(ports, os, resolveSelection, paired || kind === 'fortilink-direct' || !allowLacp);
  const secondary = secondaryPorts === ports ? primary : portScope(secondaryPorts, os, resolveSelection, true);
  const draftPrimary = draftPortClaims(rows, primary, 'portsA');
  const draftSecondary = paired ? draftPortClaims(rows, secondary, 'portsB') : undefined;
  const lagPrefix = format.lag === 'junos' ? 'ae' : '';
  const lagIdsA = new Map<string, number>();
  const lagIdsB = new Map<string, number>();
  for (const row of rows) {
    const key = row.type === 'lacp' && lagKey(row.id, lagPrefix);
    if (!key) continue;
    const scope = fortiLinkPair ? row.lagScope ?? defaultLagScope : 'a';
    if (scope !== 'b' && !lagIdsA.has(key)) lagIdsA.set(key, row.key);
    if (scope !== 'a' && !lagIdsB.has(key)) lagIdsB.set(key, row.key);
  }
  const lagIdsBoth = new Map([...lagIdsA, ...lagIdsB]);

  useLayoutEffect(() => {
    const row = pendingFocus.current;
    if (row === undefined) return;
    pendingFocus.current = undefined;
    form.current?.querySelector<HTMLInputElement>(`[data-design-row="${row}"] input`)?.focus();
  }, [rows]);

  function addRow(type: RowType) {
    pendingFocus.current = rows.length + 1;
    const key = nextRow.current++;
    setRows((current) => [...current, { key, type, id: '', name: '', portsA: '', portsB: '',
      membership: initialMembership, lacp: fixedLacp ? '' : 'active',
      ...(type === 'lacp' && fortiLinkPair ? { lagScope: defaultLagScope } : {}) }]);
  }

  function changeRow(key: number, patch: Partial<SwitchDesignRow>) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, ...patch } : row));
  }

  function removeRow(key: number) {
    setRows((current) => current.filter((row) => row.key !== key));
    addVlan.current?.focus();
  }

  const fieldsetError = feedback?.sourceRow;
  return <div className="switch-form" ref={form}>
    <div className="switch-form-actions">
      <button className="button secondary" ref={addVlan} type="button" onClick={() => addRow('vlan')}>Thêm dòng VLAN</button>
      <button className="button secondary" type="button" onClick={() => addRow('port')}>Thêm dòng cổng</button>
      {allowLacp && <button className="button secondary" type="button" onClick={() => addRow('lacp')}>Thêm dòng LACP</button>}
    </div>
    {rows.length > 0 && <div className="form-grid switch-form">
      {rows.map((row, index) => {
        const rowId = `${id}-${row.key}`;
        const number = index + 1;
        const lag = row.type === 'lacp';
        const lagScope = lag && fortiLinkPair ? row.lagScope ?? defaultLagScope : undefined;
        return <fieldset key={row.key} id={`field-liveSwitchRows.${number}`} className="switch-tagged switch-design-row full-width" data-design-row={number} tabIndex={-1}
          aria-invalid={fieldsetError === number || undefined} aria-describedby={fieldsetError === number ? `${id}-status` : undefined}>
          <legend>Mục {number} · {rowLabels[row.type]}</legend>
          <div className="form-grid">
            {lag && <LagIdField id={`${rowId}-value`} row={row} prefix={lagPrefix} limits={lagLimits}
              otherIds={lagScope === 'b' ? lagIdsB : lagScope === 'mclag' ? lagIdsBoth : lagIdsA}
              update={(id) => changeRow(row.key, { id })} />}
            {row.type === 'vlan' && <div className="field">
              <label htmlFor={`${rowId}-value`}>VLAN ID</label>
              <SingleLineInput id={`${rowId}-value`} value={row.id} inputMode="numeric"
                maxLength={32} onChange={(event) => changeRow(row.key, { id: event.target.value })} />
            </div>}
            {row.type === 'vlan' ? <div className="field">
              <label htmlFor={`${rowId}-name`}>Tên VLAN</label>
              <SingleLineInput id={`${rowId}-name`} value={row.name} maxLength={32} autoComplete="off" spellCheck={false}
                onChange={(event) => changeRow(row.key, { name: event.target.value })} />
            </div> : <>
              {lag && <div className="field">
                <label htmlFor={`${rowId}-lacp`}>Chế độ LACP</label>
                <select id={`${rowId}-lacp`} value={row.lacp} disabled={fixedLacp}
                  onChange={(event) => changeRow(row.key, { lacp: event.target.value })}>
                  {fixedLacp ? <option value="">{format.fixedLagLabel ?? (format.lag === 'csv-auto' ? 'Auto' : format.syntax === 'aos-switch' ? 'LACP tĩnh (Trk)' : 'Dynamic')}</option> : <>
                    <option value="active">Active</option>
                    <option value="passive">Passive</option>
                    {kind === 'nexus-vpc' && <>
                      <option value="active/non-nexus">Active · thiết bị ngoài Nexus</option>
                      <option value="passive/non-nexus">Passive · thiết bị ngoài Nexus</option>
                    </>}
                  </>}
                </select>
                {!fixedLacp && row.lacp.startsWith('passive') && <p className="field-hint">Đầu đối diện phải dùng Active.</p>}
              </div>}
              {lagScope && <div className={lagScope === 'mclag' ? 'field full-width' : 'field'}>
                <label htmlFor={`${rowId}-lag-scope`}>Phạm vi nhóm LACP</label>
                <select id={`${rowId}-lag-scope`} value={lagScope} onChange={(event) => {
                  const scope = event.target.value;
                  if (scope === 'a' || scope === 'b' || scope === 'mclag') changeRow(row.key, { lagScope: scope,
                    ...(scope === 'a' ? { portsB: '' } : scope === 'b' ? { portsA: '' } : {}) });
                }}>
                  {kind === 'fortilink-mclag' && <option value="mclag">MCLAG qua A và B</option>}
                  <option value="a">LACP trên switch A</option>
                  <option value="b">LACP trên switch B</option>
                </select>
              </div>}
              {lagScope !== 'b' && <PortRangeField id={`${rowId}-a`} label={fortiLinkPair ? 'Cổng switch A' : paired ? 'Cổng peer A' : 'Cổng hoặc dải cổng'}
                row={row} side="portsA" scope={primary} draft={draftPrimary} used={usedPrimaryPorts} example={portExample}
                numberExample={numberExample} lagLimits={lagLimits} lagPortGroup={lagPortGroup} update={(portsA) => changeRow(row.key, { portsA })} />}
              {draftSecondary && lagScope !== 'a' && <PortRangeField id={`${rowId}-b`} label={fortiLinkPair ? 'Cổng switch B' : 'Cổng peer B'}
                row={row} side="portsB" scope={secondary} draft={draftSecondary} used={usedSecondaryPorts} lagLimits={lagLimits}
                update={(portsB) => changeRow(row.key, { portsB })} />}
              <div className="field">
                <label htmlFor={`${rowId}-mode`}>Mode</label>
                <select id={`${rowId}-mode`} value={row.membership?.mode ?? 'shutdown'} onChange={(event) => {
                  const mode = event.target.value;
                  changeRow(row.key, { membership: mode === 'shutdown' ? null : { ...initialMembership, mode: mode === 'trunk' ? 'trunk' : 'access' } });
                }}>
                  <option value="access">Access</option>
                  <option value="trunk">Trunk</option>
                  {shutdown && !lag && <option value="shutdown">Shutdown</option>}
                </select>
              </div>
              {row.membership && <SwitchMembershipFields key={row.membership.mode} prefix={rowId} format={format}
                vlans={vlanOptions} draft={row.membership} update={(membership) => changeRow(row.key, { membership })}
                labels={{ primary: 'VLAN chính', tagged: 'VLAN tagged', nativeTag: 'Native tagged' }}
                primaryHint={row.membership.mode === 'trunk' ? 'Native VLAN (PVID) của trunk.' : undefined} />}
            </>}
          </div>
          <div className="switch-form-actions">
            <button className="text-button" type="button" aria-label={`Xóa mục ${number} · ${rowLabels[row.type]}`}
              onClick={() => removeRow(row.key)}>Xóa mục</button>
          </div>
        </fieldset>;
      })}
    </div>}
    <p id={`${id}-status`} role="status" className={feedback?.message ? 'switch-feedback field-errors' : 'switch-feedback'}>
      {fieldsetError !== undefined && fieldsetError >= 1 ? `Mục ${fieldsetError} · ` : ''}{feedback?.message}
    </p>
  </div>;
}

export function SwitchDesignPaste({ label, columns, feedback }: {
  label: string; columns: readonly string[]; feedback?: LiveSwitchFeedback;
}) {
  return <DesignTablePaste editor="switch-table" id="field-liveSwitchTable" label={label}
    placeholder={columns.join('\t')} issues={feedback?.tableIssue ? [feedback.tableIssue] : undefined}
    hint={<>Dán hàng tiêu đề và dữ liệu phân cách bằng Tab. Cột hỗ trợ gồm {columns.join(', ')}. Type dùng vlan, port hoặc lacp.</>} />;
}
