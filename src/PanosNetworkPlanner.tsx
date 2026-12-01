import { useId, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import { useInterfaceEntry } from './interfaceEntrySession';
import { panosAddressModes, panosNetworkFields, type PanosAddressMode, type PanosEntryIssue, type PanosEntryRow } from './livePanosDesign';
import type { DeviceCatalogEntry, ProjectInput } from './model';

const rowLabels = { ethernet: 'Ethernet Layer 3', aggregate: 'Aggregate Ethernet (LACP)', vlan: 'Subinterface 802.1Q' };
const modeLabels: Record<PanosAddressMode, string> = {
  none: 'Không gán IP', static: 'IPv4 tĩnh', dhcp: 'DHCP', 'dhcp-default': 'DHCP và default route',
};

function DraftInput({ label, id, ...input }: ComponentPropsWithoutRef<'input'> & { label: string; id: string }) {
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input {...input} id={id} spellCheck={false} autoComplete="off" />
  </div>;
}

function InterfaceSelect({ id, label, emptyLabel, value, options, onChange }: {
  id: string;
  label: string;
  emptyLabel: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {value && !options.includes(value) && <option value={value} disabled>{value} · chọn lại</option>}
      {options.map((name) => <option key={name} value={name}>{name}</option>)}
    </select>
  </div>;
}

function declaredNames(value = '') {
  return value.split(/\r?\n/).map((line) => line.trim().split(/\s+/, 1)[0]);
}

export default function PanosNetworkPlanner({ project, device, issues }: {
  project: ProjectInput;
  device: DeviceCatalogEntry;
  issues: readonly PanosEntryIssue[];
}) {
  const id = useId();
  const [rows, setRows] = useInterfaceEntry<PanosEntryRow[]>('panos-rows', () => []);
  const nextKey = useRef(rows.reduce((max, { key }) => Math.max(max, key), -1) + 1);
  const focusAfterRender = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterRender.current) document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = null;
  }, [rows]);

  const fields = panosNetworkFields(device);
  if (!fields.has('layer3')) return null;

  const modes = panosAddressModes(device);
  const ethernet = device.ports.filter(({ physical }) => physical).map(({ name }) => name);
  const members = device.ports.filter(({ physical, lacp }) => physical && lacp).map(({ name }) => name);
  const vlanPorts = new Set(device.ports.filter(({ physical, vlan }) => physical && vlan).map(({ name }) => name));
  const parents = [...new Set([
    ...declaredNames(project.platform?.layer3).filter((name) => vlanPorts.has(name)),
    ...declaredNames(project.platform?.aggregate).filter((name) => /^ae[1-9]\d*$/.test(name)),
    ...rows.flatMap((row) => row.kind === 'ethernet' && vlanPorts.has(row.port) ? [row.port]
      : row.kind === 'aggregate' && /^ae[1-9]\d*$/.test(row.name.trim()) ? [row.name.trim()] : []),
  ])];

  function add(kind: PanosEntryRow['kind']) {
    const key = nextKey.current++;
    const row = { key, cidr: '', zone: '' };
    focusAfterRender.current = `${id}-${key}-first`;
    setRows((current) => [...current, kind === 'ethernet' ? { ...row, kind, port: '', addressMode: modes[0] }
      : kind === 'aggregate' ? { ...row, kind, name: '', mode: 'active', members: [], addressMode: 'none' }
        : { ...row, kind, parent: '', tag: '' }]);
  }

  function edit(row: PanosEntryRow) {
    setRows((current) => current.map((item) => item.key === row.key ? row : item));
  }

  function remove(index: number) {
    const neighbor = rows[index + 1] ?? rows[index - 1];
    focusAfterRender.current = neighbor ? `${id}-${neighbor.key}-first` : `${id}-add`;
    setRows((current) => current.filter(({ key }) => key !== rows[index].key));
  }

  const designIssues = issues.filter(({ line }) => line === undefined);
  return <details className="catalog switch-tool" open>
    <summary id="field-livePanosRows">Nhập interface PAN-OS</summary>
    <div className="switch-form">
      <div className="switch-form-actions">
        <button className="button secondary" id={`${id}-add`} type="button" onClick={() => add('ethernet')}>Thêm cổng Layer 3</button>
        {fields.has('aggregate') && <button className="button secondary" type="button" onClick={() => add('aggregate')}>Thêm AE</button>}
        {fields.has('subinterfaces') && <button className="button secondary" type="button" onClick={() => add('vlan')}>Thêm subinterface</button>}
      </div>
      <div className="network-rows">
        {rows.map((row, index) => {
          const rowId = `${id}-${row.key}`;
          const problems = [...new Set(issues.filter(({ line }) => line === index + 1).map(({ message }) => message))];
          const addressMode = row.kind === 'vlan' ? 'static' : row.addressMode;
          const addressModes = row.kind === 'ethernet' ? modes : (['none', 'static'] as const);
          return <fieldset className="network-row" key={row.key} id={`field-livePanosRows.${index + 1}`} tabIndex={-1}
            aria-invalid={problems.length > 0 || undefined} aria-describedby={problems.length ? `${rowId}-issues` : undefined}>
            <legend>Dòng {index + 1} · {rowLabels[row.kind]}</legend>
            <div className="form-grid">
              {row.kind === 'ethernet' && <InterfaceSelect id={`${rowId}-first`} label="Cổng Ethernet" emptyLabel="Chọn cổng"
                value={row.port} options={ethernet} onChange={(port) => edit({ ...row, port })} />}
              {row.kind === 'aggregate' && <>
                <DraftInput id={`${rowId}-first`} label="Tên AE" placeholder="ae1" value={row.name}
                  onChange={(event) => edit({ ...row, name: event.target.value })} />
                <div className="field">
                  <label htmlFor={`${rowId}-mode`}>Chế độ LACP</label>
                  <select id={`${rowId}-mode`} value={row.mode}
                    onChange={(event) => edit({ ...row, mode: event.target.value === 'passive' ? 'passive' : 'active' })}>
                    <option value="active">Active</option>
                    <option value="passive">Passive</option>
                  </select>
                </div>
                <fieldset className="member-picker full-width">
                  <legend>Cổng thành viên</legend>
                  <div className="switch-vlan-options">
                    {[...new Set([...members, ...row.members])].map((name) => <label key={name}>
                      <input type="checkbox" checked={row.members.includes(name)} onChange={(event) => edit({ ...row, members: event.target.checked
                        ? [...row.members, name] : row.members.filter((member) => member !== name) })} />
                      <code>{name}</code>{!members.includes(name) && <span>· chọn lại</span>}
                    </label>)}
                  </div>
                </fieldset>
              </>}
              {row.kind === 'vlan' && <>
                <InterfaceSelect id={`${rowId}-first`} label="Interface cha" emptyLabel="Chọn interface cha"
                  value={row.parent} options={parents} onChange={(parent) => edit({ ...row, parent })} />
                <DraftInput id={`${rowId}-tag`} label="VLAN ID" inputMode="numeric" value={row.tag}
                  onChange={(event) => edit({ ...row, tag: event.target.value })} />
              </>}
              {row.kind !== 'vlan' && <div className="field">
                <label htmlFor={`${rowId}-address`}>Chế độ IPv4</label>
                <select id={`${rowId}-address`} value={addressMode} onChange={(event) => {
                  const value = event.target.value as PanosAddressMode;
                  if (row.kind === 'ethernet') edit({ ...row, addressMode: value });
                  else edit({ ...row, addressMode: value === 'static' ? 'static' : 'none' });
                }}>
                  {!addressModes.some((mode) => mode === addressMode) && <option value={addressMode} disabled>{modeLabels[addressMode]} · chọn lại</option>}
                  {addressModes.map((mode) => <option value={mode} key={mode}>{modeLabels[mode]}</option>)}
                </select>
              </div>}
              {addressMode === 'static' && <DraftInput id={`${rowId}-cidr`} label="IPv4/CIDR" placeholder="192.0.2.1/24"
                value={row.cidr} onChange={(event) => edit({ ...row, cidr: event.target.value })} />}
              {addressMode !== 'none' && <DraftInput id={`${rowId}-zone`} label="Zone Layer 3" value={row.zone}
                onChange={(event) => edit({ ...row, zone: event.target.value })} />}
            </div>
            {problems.length > 0 && <ul className="field-errors" id={`${rowId}-issues`} aria-live="polite">
              {problems.map((message) => <li key={message}>{message}</li>)}
            </ul>}
            <button type="button" className="remove" aria-label={`Xóa dòng PAN-OS ${index + 1}`} onClick={() => remove(index)}>Xóa dòng</button>
          </fieldset>;
        })}
      </div>
      {designIssues.length > 0 && <ul className="field-errors" aria-live="polite">
        {designIssues.map(({ message }, index) => <li key={index}>{message}</li>)}
      </ul>}
    </div>
  </details>;
}
