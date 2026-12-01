import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInterfaceEntry } from './interfaceEntrySession';
import type { GaiaClusterRow } from './liveGaiaClusterDesign';
import type { DeviceCatalogEntry, ProjectInput } from './model';
import { portNameMap, resolvePortSelection, splitPortRow } from './portRange';
import { MemberPicker, PortSelect } from './RoutedNetworkPlanner';
import { SingleLineInput } from './SwitchDesignTable';
import { integerInRange } from './validator';

const labels = { ethernet: 'Cổng Layer 3', aggregate: 'Bond LACP', vlan: 'VLAN' };

function BondAddresses({ row, children }: { row: GaiaClusterRow; children: ReactNode }) {
  const [resume] = useState(() => Boolean(row.cidr || row.peer || row.vip));
  return <details className="full-width" open={resume || undefined}>
    <summary>Gán IP và VIP trực tiếp cho bond</summary>
    <div className="form-grid">{children}</div>
  </details>;
}

export default function GaiaClusterPlanner({ project, device, issues }: {
  project: ProjectInput; device: DeviceCatalogEntry; issues: readonly { line?: number; message: string }[];
}) {
  const id = useId();
  const [rows, setRows] = useInterfaceEntry<GaiaClusterRow[]>('gaia-cluster-rows', () => []);
  const nextKey = useRef(rows.reduce((max, row) => Math.max(max, row.key), -1) + 1);
  const focusAfterRender = useRef('');
  useLayoutEffect(() => {
    if (focusAfterRender.current) document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = '';
  }, [rows]);
  const settings = project.deployment;
  if (settings?.kind !== 'gaia-clusterxl') return null;
  const names = portNameMap(device.ports);
  const sync = names.get(settings.syncPort.toLowerCase());
  const ports = device.ports.filter(({ name, physical, cliNameVerified, vlan }) => physical && vlan && cliNameVerified !== false && name !== sync);
  const occupied = new Map<string, Set<number>>();
  const tagged = new Set<string>();
  const bonds = new Set<string>();
  function claim(port: string, key: number) {
    const owners = occupied.get(port) ?? new Set<number>();
    owners.add(key);
    occupied.set(port, owners);
  }
  const rawRows = (text: string) => text.split(/\r?\n/).filter((line) => line.trim()).map(splitPortRow);
  for (const [port] of rawRows(settings.ports)) claim(names.get(port.toLowerCase()) ?? port, -1);
  for (const [parent] of rawRows(settings.vlans)) tagged.add(names.get(parent.toLowerCase()) ?? parent);
  for (const [group, selection, ...addresses] of rawRows(settings.lags)) {
    const members = resolvePortSelection(selection ?? '', names);
    if (typeof members === 'string') continue;
    members.names.forEach((port) => claim(port, -1));
    if (!addresses.length && integerInRange(group, 0, 1024)) bonds.add('bond' + group);
  }
  for (const row of rows) {
    if (row.kind === 'ethernet') claim(row.port, row.key);
    if (row.kind === 'vlan') tagged.add(row.parent);
    if (row.kind === 'aggregate') {
      row.members.forEach((port) => claim(port, row.key));
      if (integerInRange(row.id, 0, 1024) && !row.cidr && !row.peer && !row.vip) bonds.add('bond' + row.id);
    }
  }
  function add(kind: GaiaClusterRow['kind']) {
    const key = nextKey.current++;
    const address = { key, cidr: '', peer: '', vip: '' };
    const row: GaiaClusterRow = kind === 'ethernet' ? { ...address, kind, port: '' }
      : kind === 'aggregate' ? { ...address, kind, id: '', members: [] } : { ...address, kind, parent: '', tag: '' };
    focusAfterRender.current = `${id}-${key}-first`;
    setRows((current) => [...current, row]);
  }
  function remove(index: number) {
    const next = rows[index + 1] ?? rows[index - 1];
    focusAfterRender.current = next ? `${id}-${next.key}-first` : `${id}-add`;
    setRows((current) => current.filter((item) => item.key !== rows[index].key));
  }
  function edit(row: GaiaClusterRow) {
    setRows((current) => current.map((item) => item.key === row.key ? row : item));
  }
  return <details className="catalog switch-tool" open>
    <summary id="field-liveGaiaClusterRows">Thiết kế cổng, bond và VLAN của cụm</summary>
    <div className="switch-form">
      <div className="switch-form-actions">
        <button className="button secondary" id={`${id}-add`} type="button" onClick={() => add('ethernet')}>Thêm cổng Layer 3</button>
        <button className="button secondary" type="button" onClick={() => add('aggregate')}>Thêm bond LACP</button>
        <button className="button secondary" type="button" onClick={() => add('vlan')}>Thêm VLAN</button>
      </div>
      <div className="network-rows">{rows.map((row, index) => {
        const rowId = `${id}-${row.key}`;
        const first = `${rowId}-first`;
        const available = ports.filter(({ name }) => {
          const owners = occupied.get(name);
          return (!owners || (owners.size === 1 && owners.has(row.key))) && (row.kind === 'vlan' || !tagged.has(name));
        });
        const problems = issues.filter(({ line }) => line === index + 1);
        function text(label: string, fieldId: string, value: string, set: (value: string) => void, numeric = false) {
          return <div className="field">
            <label htmlFor={fieldId}>{label}</label>
            <SingleLineInput id={fieldId} autoComplete="off" spellCheck={false} inputMode={numeric ? 'numeric' : undefined}
              value={value} onChange={(event) => set(event.target.value)} />
          </div>;
        }
        const addresses = <>
          {text('IPv4/CIDR node A', `${rowId}-cidr`, row.cidr, (cidr) => edit({ ...row, cidr }))}
          {text('IPv4 node B', `${rowId}-peer`, row.peer, (peer) => edit({ ...row, peer }))}
          {text('VIP của cụm', `${rowId}-vip`, row.vip, (vip) => edit({ ...row, vip }))}
        </>;
        return <fieldset className="network-row" id={`field-liveGaiaClusterRows.${index + 1}`} key={row.key} tabIndex={-1}
          aria-invalid={problems.length > 0 || undefined} aria-describedby={problems.length ? `${rowId}-issues` : undefined}>
          <legend>Dòng {index + 1} · {labels[row.kind]}</legend>
          <div className="form-grid">
            {row.kind === 'ethernet' && <PortSelect id={first} label="Cổng dữ liệu" value={row.port}
              options={available.map(({ name }) => name)} change={(port) => edit({ ...row, port })} />}
            {row.kind === 'aggregate' && <>
              {text('ID bond', first, row.id, (value) => edit({ ...row, id: value }), true)}
              <MemberPicker id={rowId} ports={available.filter(({ lacp }) => lacp)} members={row.members}
                change={(members) => edit({ ...row, members })} />
            </>}
            {row.kind === 'vlan' && <>
              <PortSelect id={first} label="Interface cha" value={row.parent} options={[...available.map(({ name }) => name), ...bonds]}
                change={(parent) => edit({ ...row, parent })} />
              {text('VLAN ID', `${rowId}-tag`, row.tag, (tag) => edit({ ...row, tag }), true)}
            </>}
            {row.kind === 'aggregate' ? <BondAddresses row={row}>{addresses}</BondAddresses> : addresses}
          </div>
          {problems.length > 0 && <ul id={`${rowId}-issues`} className="field-errors">{problems.map(({ message }, n) => <li key={n}>{message}</li>)}</ul>}
          <button type="button" className="text-button" onClick={() => remove(index)}>Xóa dòng {index + 1}</button>
        </fieldset>;
      })}</div>
      {issues.some(({ line }) => line === undefined) && <ul className="field-errors" role="status">
        {issues.filter(({ line }) => line === undefined).map(({ message }, index) => <li key={index}>{message}</li>)}
      </ul>}
    </div>
  </details>;
}
