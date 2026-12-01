import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInterfaceEntry } from './interfaceEntrySession';
import { supportsRoutedDesign, type RoutedEntryRow } from './liveRoutedDesign';
import type { DeviceCatalogEntry, Port, ProjectInput } from './model';
import { asa1010Model } from './platforms/asa';
import { formatPortRange, portNameMap, resolvePortSelection, splitPortRow } from './portRange';
import { integerInRange } from './validator';
import { SingleLineInput } from './SwitchDesignTable';

const rowNames = { ethernet: 'Cổng Layer 3', aggregate: 'Nhóm LACP', vlan: 'VLAN 802.1Q' };

function AggregateAddress({ row, children }: { row: RoutedEntryRow; children: ReactNode }) {
  const [initialOpen] = useState(() => Boolean(row.cidr || row.nameif || row.level || row.standby));
  return <details className="full-width" open={initialOpen || undefined}>
    <summary>Gán IPv4 trực tiếp cho nhóm</summary>
    <div className="form-grid">{children}</div>
  </details>;
}

export function PortSelect({ label, id, value, options, change }: {
  label: string; id: string; value: string; options: readonly string[]; change: (value: string) => void;
}) {
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} onChange={(event) => change(event.target.value)}>
      <option value="">Chọn cổng</option>
      {value && !options.includes(value) && <option value={value} disabled>{value} · chọn lại</option>}
      {options.map((name) => <option key={name} value={name}>{name}</option>)}
    </select>
  </div>;
}

export function MemberPicker({ id, ports, members, change }: {
  id: string; ports: Port[]; members: string[]; change: (members: string[]) => void;
}) {
  const media = new Map(ports.map(({ name, media }) => [name, media]));
  const chosenMedia = members.map((name) => media.get(name)).find(Boolean);
  const names = portNameMap(ports);
  const selected = new Set(members);
  const listed = ports.map(({ name }) => name);
  const first = members[0] ?? '';
  const ranges = new Map<string, string[]>();
  if (first && media.has(first)) {
    for (const { name } of ports) {
      const range = resolvePortSelection(formatPortRange(first, name), names);
      if (typeof range !== 'string' && range.names.every((port) => media.get(port) === media.get(first))) {
        ranges.set(name, range.names);
      }
    }
  }
  const last = [...ranges].find(([, range]) => range.length === selected.size && range.every((port) => selected.has(port)))?.[0];

  return <fieldset className="member-picker full-width">
    <legend>Cổng thành viên</legend>
    <div className="member-grid">
      {[...new Set([...listed, ...members])].map((name) => <label key={name}>
        <input type="checkbox" aria-label={name} checked={selected.has(name)}
          disabled={!selected.has(name) && Boolean(chosenMedia && media.get(name) !== chosenMedia)}
          onChange={(event) => change(event.target.checked ? [...members, name] : members.filter((port) => port !== name))} />
        <code>{name}</code>{!media.has(name) && <span> · chọn lại</span>}
      </label>)}
    </div>
    <details>
      <summary>Chọn lại theo dải cổng</summary>
      <div className="form-grid">
        <PortSelect label="Cổng đầu dải" id={`${id}-start`} options={listed} value={first}
          change={(name) => change(name ? [name] : [])} />
        <div className="field">
          <label htmlFor={`${id}-end`}>Cổng cuối dải</label>
          <select id={`${id}-end`} disabled={!ranges.size} value={last ?? ''} onChange={(event) => {
            const range = ranges.get(event.target.value);
            if (range) change(range);
          }}>
            {!last && <option value="">{members.length > 1 ? 'Các cổng rời' : 'Chọn cổng'}</option>}
            {[...ranges.keys()].map((name) => <option key={name}>{name}</option>)}
          </select>
        </div>
      </div>
    </details>
  </fieldset>;
}

export default function RoutedNetworkPlanner({ project, device, issues }: {
  project: ProjectInput; device: DeviceCatalogEntry; issues: readonly { line?: number; message: string }[];
}) {
  const id = useId();
  const [rows, setRows] = useInterfaceEntry<RoutedEntryRow[]>('routed-rows', () => []);
  const nextKey = useRef(rows.reduce((max, row) => Math.max(max, row.key), -1) + 1);
  const focusAfterRender = useRef('');
  useLayoutEffect(() => {
    if (focusAfterRender.current) document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = '';
  }, [rows]);
  if (!supportsRoutedDesign(project, device)) return null;

  const asa = device.os === 'Cisco ASA';
  const gaia = device.os === 'Gaia';
  const prefix = asa ? 'Port-channel' : gaia ? 'bond' : 'ae';
  const minGroup = asa ? 1 : 0;
  const maxGroup = asa ? device.model === asa1010Model ? 8 : 48 : gaia ? 1024 : 127;
  const ha = project.deployment?.kind === 'asa-ha' ? project.deployment : undefined;
  const ports = device.ports.filter((port) => port.physical && port.vlan && port.cliNameVerified !== false &&
    !(ha && (ha.controlPort === port.name || (!ha.shareState && ha.statePort === port.name))));
  const names = portNameMap(ports);
  const rawRows = (field: string) => (project.platform?.[field] ?? '').split(/\r?\n/).filter((line) => line.trim()).map(splitPortRow);
  const rawUsed = new Set<string>();
  const taggedParents = new Set<string>();
  const rawParents = new Set<string>();
  for (const [port] of rawRows('ports')) rawUsed.add(names.get(port.toLowerCase()) ?? port);
  for (const [port] of rawRows('vlans')) taggedParents.add(names.get(port.toLowerCase()) ?? port);
  for (const [group, memberText, ...l3] of rawRows('lags')) {
    const members = resolvePortSelection(memberText ?? '', names);
    if (typeof members === 'string') continue;
    members.names.forEach((port) => rawUsed.add(port));
    const number = asa || gaia ? group : /^ae(\d+)$/i.exec(group)?.[1] ?? '';
    if (!l3.length && integerInRange(number, minGroup, maxGroup)) rawParents.add(prefix + number);
  }

  function add(kind: RoutedEntryRow['kind']) {
    const key = nextKey.current++;
    const values = { key, cidr: '', nameif: '', level: '', standby: '' };
    const row: RoutedEntryRow = kind === 'ethernet' ? { ...values, kind, port: '' }
      : kind === 'aggregate' ? { ...values, kind, id: '', members: [] }
      : { ...values, kind, parent: '', tag: '' };
    focusAfterRender.current = `${id}-${key}-first`;
    setRows((current) => [...current, row]);
  }
  function remove(index: number) {
    const neighbor = rows[index + 1] ?? rows[index - 1];
    focusAfterRender.current = neighbor ? `${id}-${neighbor.key}-first` : `${id}-add`;
    setRows((current) => current.filter((item) => item.key !== rows[index].key));
  }
  function edit(row: RoutedEntryRow) {
    setRows((current) => current.map((item) => item.key === row.key ? row : item));
  }

  return <details className="catalog switch-tool" open>
    <summary id="field-liveRoutedRows">Thiết kế cổng, LACP và VLAN</summary>
    <div className="switch-form">
      <div className="switch-form-actions">
        <button type="button" id={`${id}-add`} className="button secondary" onClick={() => add('ethernet')}>Thêm cổng Layer 3</button>
        <button type="button" className="button secondary" onClick={() => add('aggregate')}>Thêm nhóm LACP</button>
        <button type="button" className="button secondary" onClick={() => add('vlan')}>Thêm VLAN</button>
      </div>
      <div className="network-rows">
        {rows.map((row, index) => {
          const used = new Set(rawUsed);
          const tagged = new Set(taggedParents);
          const parents = new Set(rawParents);
          for (const other of rows) {
            if (other.key === row.key) continue;
            if (other.kind === 'ethernet') used.add(other.port);
            if (other.kind === 'aggregate') {
              other.members.forEach((port) => used.add(port));
              if (integerInRange(other.id, minGroup, maxGroup) && !other.cidr && !other.nameif && !other.level && !other.standby) {
                parents.add(prefix + other.id);
              }
            }
            if (other.kind === 'vlan') tagged.add(other.parent);
          }
          const available = ports.filter(({ name }) => !used.has(name) && (row.kind === 'vlan' || !tagged.has(name)));
          const rowId = `${id}-${row.key}`;
          const firstId = `${rowId}-first`;
          const problems = [...new Set(issues.filter(({ line }) => line === index + 1).map(({ message }) => message))];
          function textField(label: string, inputId: string, value: string, change: (value: string) => void, numeric = false, placeholder?: string) {
            return <div className="field">
              <label htmlFor={inputId}>{label}</label>
              <SingleLineInput id={inputId} value={value} autoComplete="off" spellCheck={false} inputMode={numeric ? 'numeric' : undefined}
                placeholder={placeholder} onChange={(event) => change(event.target.value)} />
            </div>;
          }
          const addressFields = <>
            {asa && <>
              {textField('nameif', `${rowId}-nameif`, row.nameif, (nameif) => edit({ ...row, nameif }))}
              {textField('Security level', `${rowId}-level`, row.level, (level) => edit({ ...row, level }), true, '0–100')}
            </>}
            {textField(ha ? 'IPv4/CIDR Active' : 'IPv4/CIDR', `${rowId}-cidr`, row.cidr, (cidr) => edit({ ...row, cidr }))}
            {ha && (!row.cidr.endsWith('/31') || row.standby) && textField('IPv4 Standby', `${rowId}-standby`, row.standby,
              (standby) => edit({ ...row, standby }))}
          </>;
          return <fieldset className="network-row" key={row.key} id={`field-liveRoutedRows.${index + 1}`} tabIndex={-1}
            aria-invalid={problems.length > 0 || undefined} aria-describedby={problems.length ? `${rowId}-issues` : undefined}>
            <legend>Dòng {index + 1} · {rowNames[row.kind]}</legend>
            <div className="form-grid">
              {row.kind === 'ethernet' && <PortSelect id={firstId} label="Cổng vật lý" value={row.port}
                options={available.map(({ name }) => name)} change={(port) => edit({ ...row, port })} />}
              {row.kind === 'aggregate' && <>
                {textField('ID nhóm LACP', firstId, row.id, (value) => edit({ ...row, id: value }), true, `${minGroup}–${maxGroup}`)}
                <MemberPicker id={rowId} members={row.members} ports={available.filter(({ lacp }) => lacp)}
                  change={(members) => edit({ ...row, members })} />
              </>}
              {row.kind === 'vlan' && <>
                <PortSelect id={firstId} label="Cổng cha" options={[...available.map(({ name }) => name), ...parents]}
                  value={row.parent} change={(parent) => edit({ ...row, parent })} />
                {textField('VLAN ID', `${rowId}-tag`, row.tag, (tag) => edit({ ...row, tag }), true)}
              </>}
              {row.kind === 'aggregate' ? <AggregateAddress row={row}>{addressFields}</AggregateAddress> : addressFields}
            </div>
            {problems.length > 0 && <ul className="field-errors" id={`${rowId}-issues`}>
              {problems.map((message) => <li key={message}>{message}</li>)}
            </ul>}
            <button type="button" className="text-button" onClick={() => remove(index)}>Xóa dòng {index + 1}</button>
          </fieldset>;
        })}
      </div>
      {issues.some(({ line }) => line === undefined) && <ul className="field-errors" role="status">
        {issues.filter(({ line }) => line === undefined).map(({ message }, index) => <li key={index}>{message}</li>)}
      </ul>}
    </div>
  </details>;
}
