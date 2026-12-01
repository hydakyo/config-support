import { useId, useLayoutEffect, useRef } from 'react';
import { useInterfaceEntry } from './interfaceEntrySession';
import type { SrxClusterRow } from './liveSrxClusterDesign';
import type { DeviceCatalogEntry, ProjectInput } from './model';
import { formatPortRange, resolvePortSelection, splitPortRow } from './portRange';
import { srxClusterHardware } from './srxCluster';
import { SingleLineInput } from './SwitchDesignTable';
import { integerInRange } from './validator';

type Ports = ReturnType<typeof srxClusterHardware>['ports'];
type Side = 'A' | 'B';

function MemberPorts({ side, ports, members, change, id }: {
  side: Side; ports: Ports; members: string[]; change: (ports: string[]) => void; id: string;
}) {
  const names = new Map(ports.map((port) => [port.id, port.id]));
  const first = members[0] ?? '';
  const ranges = new Map<string, string[]>();
  if (names.has(first)) for (const port of names.keys()) {
    const range = resolvePortSelection(formatPortRange(first, port), names);
    if (typeof range !== 'string' && range.names.length <= 4) ranges.set(port, range.names);
  }
  const last = [...ranges].find(([, range]) => range.length === members.length && range.every((port) => members.includes(port)))?.[0];
  const unavailable = [...new Set(members.filter((port) => !names.has(port)))];
  return <fieldset className="member-picker">
    <legend>Node {side}</legend>
    <div className="field">
      <label htmlFor={id}>Cổng node {side}</label>
      <select id={id} value={first} onChange={(event) => change(event.target.value ? [event.target.value] : [])}>
        <option value="">Chọn cổng</option>
        {first && !names.has(first) && <option value={first} disabled>0/{first} · chọn lại</option>}
        {ports.map((port) => <option value={port.id} key={port.id}>{port.label}</option>)}
      </select>
    </div>
    <details>
      <summary>Thành viên LACP{members.length > 1 ? ' · ' + members.length + ' cổng' : ''}</summary>
      <div className="field">
        <label htmlFor={id + '-last'}>Cổng cuối dải node {side}</label>
        <select id={id + '-last'} value={last ?? ''} disabled={!ranges.size} onChange={(event) => {
          const range = ranges.get(event.target.value);
          if (range) change(range);
        }}>
          {!last && <option value="">{members.length > 1 ? 'Các cổng rời' : 'Chọn cổng đầu'}</option>}
          {[...ranges.keys()].map((port) => <option value={port} key={port}>0/{port}</option>)}
        </select>
      </div>
      <div className="member-grid">
        {[...names.keys(), ...unavailable].map((port) => <label key={port}>
          <input type="checkbox" checked={members.includes(port)} disabled={!members.includes(port) && members.length >= 4}
            onChange={(event) => change(event.target.checked ? [...members, port] : members.filter((member) => member !== port))} />
          <code>0/{port}</code>{!names.has(port) && ' · chọn lại'}
        </label>)}
      </div>
    </details>
  </fieldset>;
}

export default function SrxClusterPlanner({ project, device, issues }: {
  project: ProjectInput; device: DeviceCatalogEntry; issues: readonly { line?: number; message: string }[];
}) {
  const [rows, setRows] = useInterfaceEntry<SrxClusterRow[]>('srx-cluster-rows', () => []);
  const nextKey = useRef(rows.reduce((max, row) => Math.max(max, row.key), -1) + 1);
  const id = useId();
  const focusAfter = useRef('');
  useLayoutEffect(() => {
    if (focusAfter.current) document.getElementById(focusAfter.current)?.focus();
    focusAfter.current = '';
  }, [rows]);
  const settings = project.deployment;
  if (settings?.kind !== 'srx-chassis-cluster') return null;
  const hardware = srxClusterHardware(device);
  const ports = hardware.ports.filter((port) => port.id !== settings.fabricPort);
  const used = { A: new Map<string, number>(), B: new Map<string, number>() };
  const parents = new Set<string>();
  const takenIds = new Set<string>();
  function claim(side: Side, members: string[]) {
    for (const member of new Set(members)) used[side].set(member, (used[side].get(member) ?? 0) + 1);
  }
  for (const line of settings.ports.split(/\r?\n/)) {
    const [name, a, b, ...addresses] = splitPortRow(line);
    const normalized = name.toLowerCase();
    if (!normalized.startsWith('reth') || !integerInRange(normalized.slice(4), 0, 127)) continue;
    takenIds.add(normalized.slice(4));
    if (!addresses.length && a && b) parents.add(normalized);
    for (const [side, value] of [['A', a], ['B', b]] as const) {
      const selected = value && resolvePortSelection(value, hardware.portNumbers);
      if (selected && typeof selected !== 'string') claim(side, selected.names);
    }
  }
  for (const row of rows) {
    if (row.kind !== 'reth') continue;
    claim('A', row.membersA);
    claim('B', row.membersB);
    if (integerInRange(row.id, 0, 127)) {
      takenIds.add(row.id);
      if (!row.cidr) parents.add('reth' + row.id);
    }
  }
  const nextReth = Array.from({ length: 128 }, (_, index) => String(index)).find((index) => !takenIds.has(index));
  function add(kind: SrxClusterRow['kind']) {
    const key = nextKey.current++;
    const row: SrxClusterRow = kind === 'reth' ? { key, kind, id: nextReth ?? '', membersA: [], membersB: [], cidr: '' }
      : { key, kind, parent: parents.size === 1 ? [...parents][0] : '', tag: '', cidr: '' };
    focusAfter.current = id + '-' + key;
    setRows((previous) => [...previous, row]);
  }
  function edit(row: SrxClusterRow) {
    setRows((previous) => previous.map((item) => item.key === row.key ? row : item));
  }
  function remove(index: number) {
    const next = rows[index + 1] ?? rows[index - 1];
    focusAfter.current = next ? id + '-' + next.key : id + '-add';
    setRows((previous) => previous.filter((item) => item.key !== rows[index].key));
  }
  return <details className="catalog switch-tool" open>
    <summary id="field-liveSrxClusterRows">Thiết kế reth và VLAN</summary>
    <div className="switch-form">
      <div className="switch-form-actions">
        <button type="button" className="button secondary" id={id + '-add'} onClick={() => add('reth')} disabled={nextReth === undefined}>Thêm reth</button>
        <button type="button" className="button secondary" onClick={() => add('vlan')}>Thêm VLAN trên reth</button>
      </div>
      <div className="network-rows">
        {rows.map((row, index) => {
          const errors = issues.filter(({ line }) => line === index + 1);
          const inputId = id + '-' + row.key;
          return <fieldset key={row.key} className="network-row" id={'field-liveSrxClusterRows.' + (index + 1)} tabIndex={-1}
            aria-invalid={errors.length > 0 || undefined} aria-describedby={errors.length ? inputId + '-errors' : undefined}>
            <legend>Dòng {index + 1} · {row.kind === 'reth' ? 'reth' : 'VLAN trên reth'}</legend>
            <div className="form-grid">
              {row.kind === 'reth' ? <>
                <div className="field full-width">
                  <label htmlFor={inputId}>ID reth</label>
                  <SingleLineInput id={inputId} inputMode="numeric" value={row.id} onChange={(event) => edit({ ...row, id: event.target.value })} />
                </div>
                {(['A', 'B'] as const).map((side) => {
                  const key = side === 'A' ? 'membersA' : 'membersB';
                  const members = row[key];
                  const available = ports.filter((port) => (used[side].get(port.id) ?? 0) <= Number(members.includes(port.id)));
                  return <MemberPorts key={side} id={inputId + '-' + side} side={side} ports={available} members={members}
                    change={(value) => edit({ ...row, [key]: value })} />;
                })}
              </> : <>
                <div className="field">
                  <label htmlFor={inputId}>reth cha</label>
                  <select id={inputId} value={row.parent} onChange={(event) => edit({ ...row, parent: event.target.value })}>
                    <option value="">Chọn reth</option>
                    {row.parent && !parents.has(row.parent) && <option value={row.parent} disabled>{row.parent} · chọn lại</option>}
                    {[...parents].map((parent) => <option key={parent}>{parent}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={inputId + '-tag'}>VLAN ID</label>
                  <SingleLineInput id={inputId + '-tag'} inputMode="numeric" value={row.tag} onChange={(event) => edit({ ...row, tag: event.target.value })} />
                </div>
              </>}
              <div className="field full-width">
                <label htmlFor={inputId + '-ip'}>IPv4/CIDR dùng chung</label>
                <SingleLineInput id={inputId + '-ip'} value={row.cidr} spellCheck={false} aria-describedby={row.kind === 'reth' ? inputId + '-ip-hint' : undefined}
                  onChange={(event) => edit({ ...row, cidr: event.target.value })} />
                {row.kind === 'reth' && <p className="field-hint" id={inputId + '-ip-hint'}>Để trống nếu reth mang VLAN.</p>}
              </div>
            </div>
            {errors.length > 0 && <ul id={inputId + '-errors'} className="field-errors">{errors.map(({ message }, i) => <li key={i}>{message}</li>)}</ul>}
            <button type="button" className="text-button" onClick={() => remove(index)}>Xóa dòng {index + 1}</button>
          </fieldset>;
        })}
      </div>
    </div>
  </details>;
}
