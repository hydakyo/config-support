import { useId, useLayoutEffect, useMemo, useRef, type ComponentPropsWithoutRef } from 'react';
import DesignTablePaste from './DesignTablePaste';
import { fortiNetworkPortNames, parseFortiNetworkBatch, type BatchIssue, type FortiNetworkDraftRow } from './fortiNetworkImport';
import { useInterfaceEntry } from './interfaceEntrySession';
import type { FortiEntryRow } from './liveInterfaceDesign';
import type { DeviceCatalogEntry, ProjectInput } from './model';
import { formatPortRange, resolvePortSelection } from './portRange';

const rowLabels = { port: 'Cổng vật lý', aggregate: 'LACP', vlan: 'VLAN' };
const emptyAddressing = { alias: '', cidr: '' };
const newRows: Record<FortiNetworkDraftRow['type'], FortiNetworkDraftRow> = {
  port: { type: 'port', ports: '', ...emptyAddressing },
  aggregate: { type: 'aggregate', name: '', ports: '', mode: 'active', ...emptyAddressing },
  vlan: { type: 'vlan', name: '', parent: '', vlanId: '', ...emptyAddressing },
};

function DraftInput({ label, id, ...input }: ComponentPropsWithoutRef<'input'> & { label: string; id: string }) {
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input {...input} id={id} spellCheck={false} autoComplete="off" />
  </div>;
}

function rangeExample(ports: readonly string[], names: ReadonlyMap<string, string>, os?: string) {
  const [first, second] = ports;
  if (!second) return first;
  const range = formatPortRange(first, second);
  const selection = resolvePortSelection(range, names, os);
  return typeof selection === 'string' || selection.names.length !== 2 ? `${first}+${second}` : range;
}

export default function FortiNetworkBatch({ project, design, device, issues, tableIssues }: {
  project: ProjectInput;
  design: ProjectInput;
  device: DeviceCatalogEntry;
  issues: readonly BatchIssue[];
  tableIssues?: readonly BatchIssue[];
}) {
  const id = useId();
  const focusAfterRender = useRef<string | null>(null);
  const [rows, setRows] = useInterfaceEntry<FortiEntryRow[]>('fortigate-rows', () => []);
  const [table] = useInterfaceEntry('fortigate-table', () => '');
  const nextKey = useRef((rows.at(-1)?.key ?? -1) + 1);

  useLayoutEffect(() => {
    if (!focusAfterRender.current) return;
    document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = null;
  }, [rows]);

  const ports = fortiNetworkPortNames(device);
  const physical = [...new Set(ports.physical.values())];
  const monitorPorts = project.deployment?.kind === 'fortigate-ha'
    ? [project.deployment.wanPort, project.deployment.lanPort] : [];
  const lacp = [...new Set(ports.lacp.values())].filter((name) => !monitorPorts.includes(name));
  const physicalExample = rangeExample(physical, ports.physical, device.os);
  const lacpExample = rangeExample(lacp, ports.lacp, device.os);

  const pasted = useMemo(() => table.trim() ? parseFortiNetworkBatch(table).rows ?? [] : [], [table]);
  const draftAggregates = [...rows, ...pasted].flatMap(({ row }) => row.type === 'aggregate' ? [row] : []);
  const memberPorts = new Set(design.aggregates.flatMap(({ members }) => members));
  for (const { ports: range } of draftAggregates) {
    const members = resolvePortSelection(range, ports.lacp, device.os);
    if (typeof members !== 'string') for (const name of members.names) memberPorts.add(name);
  }
  const physicalParents = [...new Set(ports.vlan.values())].filter((name) => !memberPorts.has(name));
  const aggregateParents = [...new Set([
    ...design.aggregates.map(({ name }) => name),
    ...draftAggregates.map(({ name }) => name.trim()),
  ].filter(Boolean))];

  function addRow(type: FortiNetworkDraftRow['type']) {
    const key = nextKey.current++;
    focusAfterRender.current = `${id}-${key}-first`;
    setRows((current) => [...current, { key, row: newRows[type] }]);
  }

  function editRow(key: number, row: FortiNetworkDraftRow) {
    setRows((current) => current.map((item) => item.key === key ? { key, row } : item));
  }

  function removeRow(key: number, index: number) {
    const neighbor = rows[index + 1] ?? rows[index - 1];
    focusAfterRender.current = neighbor ? `${id}-${neighbor.key}-first` : `${id}-add`;
    setRows((current) => current.filter((item) => item.key !== key));
  }

  const projectIssues = issues.filter(({ line }) => line === undefined);

  return (
    <section className="forti-interface-editor" id="forti-network-batch" aria-label="Cấu hình cổng, LACP và VLAN">
      <div className="forti-interface-actions" role="group" aria-label="Thêm interface" id="field-liveFortiRows" tabIndex={-1}>
        <button className="button secondary" id={`${id}-add`} type="button" disabled={!physical.length} onClick={() => addRow('port')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v10h-3v4H7v-4H4zM8 5v5m4-5v5m4-5v5" /></svg>
          Thêm cổng
        </button>
        <button className="button secondary" type="button" disabled={lacp.length < 2} onClick={() => addRow('aggregate')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="5" height="5" rx="1" /><rect x="3" y="16" width="5" height="5" rx="1" /><rect x="16" y="9.5" width="5" height="5" rx="1" /><path d="M8 5.5h3v13H8m3-6.5h5" /></svg>
          Thêm LACP
        </button>
        <button className="button secondary" type="button" disabled={!physicalParents.length && !aggregateParents.length} onClick={() => addRow('vlan')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5" /></svg>
          Thêm VLAN
        </button>
      </div>
      <div className="switch-form">
        {rows.length > 0 && <p className="field-hint" id={`${id}-port-hint`}>
          Dùng dấu <code>+</code> giữa các cổng hoặc dải rời. Cổng vật lý chỉ sinh CLI khi có alias hoặc IPv4/CIDR.
        </p>}
        <datalist id={`${id}-physical`}>{physical.map((name) => <option key={name} value={name} />)}</datalist>
        <datalist id={`${id}-members`}>{lacp.map((name) => <option key={name} value={name} />)}</datalist>
        <div className="network-rows">
          {rows.map(({ key, row }, index) => {
            const rowId = `${id}-${key}`;
            const problems = [...new Set(issues.filter(({ line }) => line === index + 1).map(({ message }) => message))];
            const isMissingParent = row.type === 'vlan' && row.parent &&
              !physicalParents.includes(row.parent) && !aggregateParents.includes(row.parent);
            return <fieldset key={key} id={`field-liveFortiRows.${index + 1}`} tabIndex={-1} className="network-row"
              aria-invalid={problems.length > 0 || undefined}
              aria-describedby={problems.length ? `${rowId}-issues` : undefined}>
              <legend>Dòng {index + 1} · {rowLabels[row.type]}</legend>
              <div className="form-grid">
                {row.type !== 'port' && <DraftInput id={`${rowId}-first`} label={row.type === 'aggregate' ? 'Tên aggregate' : 'Tên VLAN'}
                  value={row.name} onChange={(event) => editRow(key, { ...row, name: event.target.value })} required />}
                {row.type !== 'vlan' && <DraftInput id={row.type === 'port' ? `${rowId}-first` : `${rowId}-ports`}
                  label={row.type === 'port' ? 'Cổng hoặc dải cổng' : 'Member hoặc dải cổng'}
                  list={`${id}-${row.type === 'port' ? 'physical' : 'members'}`}
                  placeholder={row.type === 'port' ? physicalExample : lacpExample} aria-describedby={`${id}-port-hint`}
                  value={row.ports} onChange={(event) => editRow(key, { ...row, ports: event.target.value })} required />}
                {row.type === 'aggregate' && <div className="field">
                  <label htmlFor={`${rowId}-mode`}>Chế độ LACP</label>
                  <select id={`${rowId}-mode`} value={row.mode} onChange={(event) => editRow(key, { ...row, mode: event.target.value })}>
                    <option value="active">Active</option>
                    <option value="passive">Passive</option>
                  </select>
                </div>}
                {row.type === 'vlan' && <>
                  <div className="field">
                    <label htmlFor={`${rowId}-parent`}>Interface cha</label>
                    <select id={`${rowId}-parent`} value={row.parent}
                      onChange={(event) => editRow(key, { ...row, parent: event.target.value })} required>
                      <option value="">Chọn interface cha</option>
                      {isMissingParent && <option value={row.parent} disabled>{row.parent} · chọn lại</option>}
                      {physicalParents.length > 0 && <optgroup label="Cổng vật lý">
                        {physicalParents.map((name) => <option key={name} value={name}>{name}</option>)}
                      </optgroup>}
                      {aggregateParents.length > 0 && <optgroup label="Aggregate LACP">
                        {aggregateParents.map((name) => <option key={name} value={name}>{name}</option>)}
                      </optgroup>}
                    </select>
                  </div>
                  <DraftInput id={`${rowId}-vlan`} label="VLAN ID" inputMode="numeric" value={row.vlanId}
                    onChange={(event) => editRow(key, { ...row, vlanId: event.target.value })} required />
                </>}
                <DraftInput id={`${rowId}-alias`} label="Alias" value={row.alias}
                  onChange={(event) => editRow(key, { ...row, alias: event.target.value })} />
                <DraftInput id={`${rowId}-cidr`} label="IPv4/CIDR" placeholder="192.0.2.2/24" value={row.cidr}
                  onChange={(event) => editRow(key, { ...row, cidr: event.target.value })} />
              </div>
              {problems.length > 0 && <ul id={`${rowId}-issues`} className="field-errors" aria-live="polite">
                {problems.map((message) => <li key={message}>{message}</li>)}
              </ul>}
              <button className="remove" type="button" aria-label={`Xóa dòng ${index + 1}`} onClick={() => removeRow(key, index)}>Xóa dòng</button>
            </fieldset>;
          })}
        </div>
        {projectIssues.length > 0 && <ul className="field-errors" aria-live="polite">
          {projectIssues.map(({ message }, index) => <li key={index}>{message}</li>)}
        </ul>}
      </div>
      <DesignTablePaste editor="fortigate-table" id="field-liveFortiTable" label="Bảng cổng, LACP và VLAN" issues={tableIssues}
        placeholder={physicalExample ? `Type\tPorts\tAlias\nport\t${physicalExample}\tOffice` : undefined}
        hint={<>Dán hàng tiêu đề và dữ liệu phân cách bằng Tab. Dùng dấu <code>+</code> giữa các dải rời.
          Dùng <code>port</code> với Ports, <code>aggregate</code> với Name, Ports và Mode, hoặc <code>vlan</code> với Name, Parent và VLAN.
          Mode mặc định là active. Alias và IPv4/CIDR là tùy chọn. Mỗi cổng có địa chỉ IP dùng một dòng riêng.</>} />
    </section>
  );
}
