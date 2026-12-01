import { useId, useLayoutEffect, useRef, useState } from 'react';
import DesignTablePaste from './DesignTablePaste';
import { useInterfaceEntry } from './interfaceEntrySession';
import type { LiveSanDesign, SanAliasEntry, SanZoneDraft } from './liveSanDesign';
import type { ProjectInput } from './model';
import { sanFabricSides, sanZonePlannerOptions, type SanZoneScope } from './platforms/san';

function emptyAlias(id: number): SanAliasEntry {
  return { id, name: '', role: '', a: '', b: '' };
}

function emptyZone(id: number, requestedScope: SanZoneScope): SanZoneDraft {
  return { id, requestedScope, initiator: '', targets: [] };
}

export default function SanPlanner({ project, live }: {
  project: ProjectInput;
  live: LiveSanDesign;
}) {
  const dual = sanFabricSides(project.platform).length === 2;
  const prefix = useId();
  const addAliasButton = useRef<HTMLButtonElement>(null);
  const addZoneButton = useRef<HTMLButtonElement>(null);
  const focusAlias = useRef<number | undefined>(undefined);
  const focusZone = useRef<number | undefined>(undefined);
  const [aliases, setAliases] = useInterfaceEntry<SanAliasEntry[]>('san-aliases', () => [emptyAlias(0)]);
  const aliasSequence = useRef((aliases.at(-1)?.id ?? -1) + 1);
  const [aliasTable] = useInterfaceEntry('san-alias-table', () => '');
  const [resumeAliases] = useState(() =>
    Boolean(aliasTable.trim()) || aliases.length > 1 || aliases.some(({ name, role, a, b }) => name || role || a || b));
  const defaultScope = dual ? 'both' : 'A';
  const [zones, setZones] = useInterfaceEntry<SanZoneDraft[]>('san-zone', () => [emptyZone(0, defaultScope)]);
  const zoneSequence = useRef((zones.at(-1)?.id ?? -1) + 1);
  const [resumeZones] = useState(() => zones.length > 1 || zones.some((zone) =>
    zone.requestedScope !== defaultScope || zone.initiator || zone.targets.length || zone.name !== undefined || zone.batch));
  const tableHeader = ['Alias', 'Vai trò', 'WWPN A', ...(dual ? ['WWPN B'] : [])];
  const aliasErrorLine = Number(live.aliasMessage?.match(/^Dòng (\d+)\b/)?.[1]);

  useLayoutEffect(() => {
    const id = focusAlias.current;
    if (id === undefined) return;
    focusAlias.current = undefined;
    document.getElementById(`${prefix}-alias-${id}-name`)?.focus();
  }, [aliases, prefix]);

  useLayoutEffect(() => {
    const id = focusZone.current;
    if (id === undefined) return;
    focusZone.current = undefined;
    const firstField = dual ? 'scope' : zones.find((zone) => zone.id === id)?.batch ? 'layout' : 'initiator';
    document.getElementById(`${prefix}-zone-${id}-${firstField}`)?.focus();
  }, [zones, dual, prefix]);

  function editAlias(id: number, key: Exclude<keyof SanAliasEntry, 'id'>, value: string) {
    setAliases((previous) => previous.map((row) => row.id === id ? { ...row, [key]: value } : row));
  }

  function addZone(batch: boolean) {
    const id = zoneSequence.current++;
    focusZone.current = id;
    const draft = emptyZone(id, defaultScope);
    if (batch) draft.batch = { initiators: [], layout: 'per-pair' };
    setZones((previous) => {
      const [first] = previous;
      const onlyPlaceholder = batch && previous.length === 1 && first.requestedScope === defaultScope &&
        !first.batch && !first.initiator && !first.targets.length && first.name === undefined;
      return onlyPlaceholder ? [draft] : [...previous, draft];
    });
  }

  return <>
    <details className="catalog switch-tool" open={resumeAliases || undefined}>
      <summary id="field-liveSanAliases">Nhập alias và WWPN</summary>
      <div className="switch-form">
        <p className="field-hint">Mỗi alias ứng với một cổng HBA hoặc storage. {dual && 'Nhập WWPN ở các fabric có cổng đó.'}</p>
        <div className="network-rows">
          {aliases.map((row, index) => <fieldset className="network-row" key={row.id}
            aria-invalid={aliasErrorLine === index + 1 || undefined}
            aria-describedby={aliasErrorLine === index + 1 ? `${prefix}-alias-status` : undefined}>
            <legend>Dòng alias {index + 1}</legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor={`${prefix}-alias-${row.id}-name`}>Tên alias</label>
                <input id={`${prefix}-alias-${row.id}-name`} value={row.name} spellCheck={false} autoComplete="off"
                  onChange={(event) => editAlias(row.id, 'name', event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor={`${prefix}-alias-${row.id}-role`}>Vai trò</label>
                <select id={`${prefix}-alias-${row.id}-role`} value={row.role}
                  onChange={(event) => editAlias(row.id, 'role', event.target.value)}>
                  <option value="">Chọn vai trò</option>
                  <option value="initiator">Initiator</option>
                  <option value="target">Target</option>
                </select>
              </div>
              {(dual ? ['a', 'b'] as const : ['a'] as const).map((side) => <div className="field" key={side}>
                <label htmlFor={`${prefix}-alias-${row.id}-${side}`}>WWPN {side.toUpperCase()}</label>
                <input id={`${prefix}-alias-${row.id}-${side}`} value={row[side]} spellCheck={false} autoComplete="off"
                  onChange={(event) => editAlias(row.id, side, event.target.value)} />
              </div>)}
            </div>
            {(aliases.length > 1 || row.name || row.role || row.a || row.b) && <button type="button" className="text-button" onClick={() => {
              setAliases((previous) => previous.filter(({ id }) => id !== row.id));
              addAliasButton.current?.focus();
            }}>Xóa dòng alias {index + 1}</button>}
          </fieldset>)}
        </div>
        <div className="switch-form-actions">
          <button type="button" className="button secondary" ref={addAliasButton} onClick={() => {
            const id = aliasSequence.current++;
            focusAlias.current = id;
            setAliases((previous) => [...previous, emptyAlias(id)]);
          }}>Thêm dòng alias</button>
        </div>
        <p id={`${prefix}-alias-status`} role="status" className="switch-feedback field-errors">{live.aliasMessage}</p>
      </div>
      <DesignTablePaste editor="san-alias-table" id="field-liveSanAliasTable" label="Bảng alias và WWPN"
        summary="Dán nhiều alias có sẵn" placeholder={tableHeader.join('\t')}
        issues={live.tableMessage ? [{ message: live.tableMessage }] : undefined}
        hint={<>Các cột cách nhau bằng Tab theo thứ tự {tableHeader.join(' · ')}. Vai trò là <code>initiator</code> hoặc <code>target</code>.
          {dual && ' Để trống WWPN ở fabric không có alias này.'}</>} />
    </details>
    <details className="catalog switch-tool" open={resumeZones || undefined}>
      <summary id="field-liveSanZones">Tạo zone từ alias</summary>
      <div className="switch-form">
        <p className="field-hint">Chọn alias để cập nhật CLI ngay trong Xem trước. Sao chép khối zoning của fabric cần cấu hình.</p>
        <div className="switch-form-actions">
          <button type="button" className="button secondary" ref={addZoneButton} onClick={() => addZone(false)}>Thêm dòng zone</button>
          <button type="button" className="button secondary" onClick={() => addZone(true)}>Thêm nhóm zone</button>
        </div>
        <div className="network-rows">
          {zones.map((draft, index) => {
            const props: ZoneEditorProps = { prefix: `${prefix}-zone-${draft.id}`, index, dual, draft,
              options: live.zoneOptions[draft.id] ?? sanZonePlannerOptions(live.aliasProject, dual ? draft.requestedScope : 'A', draft.initiator),
              error: live.zoneMessages[draft.id],
              update: (next) => setZones((previous) => previous.map((row) => row.id === draft.id ? next : row)),
              remove: draft.batch || zones.length > 1 || draft.initiator || draft.targets.length || draft.name !== undefined ? () => {
                setZones((previous) => previous.filter(({ id }) => id !== draft.id));
                addZoneButton.current?.focus();
              } : undefined,
            };
            return draft.batch ? <ZoneBatchEditor key={draft.id} {...props} batch={draft.batch} count={live.zoneCounts[draft.id]} />
              : <ZoneEditor key={draft.id} {...props} />;
          })}
        </div>
      </div>
    </details>
  </>;
}

interface ZoneEditorProps {
  prefix: string;
  index: number;
  dual: boolean;
  draft: SanZoneDraft;
  options: ReturnType<typeof sanZonePlannerOptions>;
  error?: string;
  update: (zone: SanZoneDraft) => void;
  remove?: () => void;
}

function FabricScopeField({ prefix, value, update }: { prefix: string; value: SanZoneScope; update: (value: SanZoneScope) => void }) {
  return <div className="field">
    <label htmlFor={`${prefix}-scope`}>Phạm vi zone</label>
    <select id={`${prefix}-scope`} value={value} onChange={(event) => update(event.target.value as SanZoneScope)}>
      <option value="both">Fabric A và B</option>
      <option value="A">Fabric A</option>
      <option value="B">Fabric B</option>
    </select>
  </div>;
}

function AliasChecklist({ prefix, role, names, selected, update, fullWidth, removeMissing }: {
  prefix: string;
  role: 'initiator' | 'target';
  names: readonly string[];
  selected: readonly string[];
  update: (selected: string[]) => void;
  fullWidth?: boolean;
  removeMissing: string;
}) {
  const [searchText, setSearchText] = useState('');
  const search = searchText.trim().toLowerCase();
  const available = new Set(names.map((alias) => alias.toLowerCase()));
  const checked = new Set(selected);
  const hidden = selected.some((key) => !available.has(key));
  const visible = names.filter((alias) => {
    const key = alias.toLowerCase();
    return checked.has(key) || key.includes(search);
  });
  return <fieldset className={`switch-tagged${fullWidth ? ' full-width' : ''}`}>
    <legend>{role === 'initiator' ? 'Initiator' : 'Target'}</legend>
    {names.length > 12 && <div className="field switch-vlan-search">
      <label htmlFor={`${prefix}-${role}-search`}>Tìm alias {role}</label>
      <input id={`${prefix}-${role}-search`} type="search" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
    </div>}
    {visible.length ? <div className="switch-vlan-options">
      {visible.map((alias) => {
        const key = alias.toLowerCase();
        return <label key={key}>
          <input type="checkbox" checked={checked.has(key)} onChange={(event) => update(event.target.checked
            ? [...selected, key] : selected.filter((entry) => entry !== key))} />
          <span>{alias}</span>
        </label>;
      })}
    </div> : <p>{search ? `Không tìm thấy alias ${role} phù hợp.` : `Thêm alias ${role} hợp lệ cho fabric đã chọn.`}</p>}
    {hidden && <div className="switch-form-actions">
      <p role="status">Một số alias {role} đã thay đổi.</p>
      <button type="button" className="button secondary" onClick={() => update(selected.filter((key) => available.has(key)))}>{removeMissing}</button>
    </div>}
  </fieldset>;
}

function ZoneEditor({ prefix, index, dual, draft, options, error, update, remove }: ZoneEditorProps) {
  const { initiator, targets, name } = draft;
  const scope = dual ? draft.requestedScope : 'A';
  const availableInitiators = new Set(options.initiators.map((alias) => alias.toLowerCase()));

  return <fieldset className="network-row" aria-invalid={Boolean(error)}
    aria-describedby={error ? `${prefix}-status` : undefined}>
    <legend>Dòng zone {index + 1}</legend>
    <div className="form-grid">
      {dual && <FabricScopeField prefix={prefix} value={scope} update={(requestedScope) => update({ ...draft, requestedScope })} />}
      <div className="field">
        <label htmlFor={`${prefix}-initiator`}>Initiator</label>
        <select id={`${prefix}-initiator`} value={initiator}
          onChange={(event) => update({ ...draft, initiator: event.target.value })}>
          <option value="">Chọn một initiator</option>
          {initiator && !availableInitiators.has(initiator) && <option disabled value={initiator}>{initiator} · đã thay đổi</option>}
          {options.initiators.map((alias) => <option key={alias} value={alias.toLowerCase()}>{alias}</option>)}
        </select>
      </div>
      <AliasChecklist key={scope} prefix={prefix} role="target" names={options.targets} selected={targets} fullWidth
        removeMissing="Bỏ alias đã thay đổi" update={(targets) => update({ ...draft, targets })} />
      <div className="field full-width">
        <label htmlFor={`${prefix}-name`}>Tên zone</label>
        <input id={`${prefix}-name`} autoComplete="off" spellCheck={false} value={name ?? options.suggestion}
          aria-describedby={error ? `${prefix}-status` : undefined}
          onChange={(event) => update({ ...draft, name: event.target.value })} />
        {scope === 'both' && <p className="field-hint">Danh sách hiện alias có cùng vai trò ở cả hai fabric.</p>}
      </div>
    </div>
    {remove && <button type="button" className="text-button" onClick={remove}>Xóa dòng zone {index + 1}</button>}
    <p id={`${prefix}-status`} role="status" className="switch-feedback field-errors">{error}</p>
  </fieldset>;
}

function ZoneBatchEditor({ prefix, index, dual, draft, options, error, update, remove, batch, count }: ZoneEditorProps & {
  batch: NonNullable<SanZoneDraft['batch']>;
  count?: number;
}) {
  const scope = dual ? draft.requestedScope : 'A';
  return <fieldset className="network-row" aria-invalid={Boolean(error)} aria-describedby={`${prefix}-status`}>
    <legend>Nhóm zone {index + 1}</legend>
    <div className="form-grid">
      {dual && <FabricScopeField prefix={prefix} value={scope} update={(requestedScope) => update({ ...draft, requestedScope })} />}
      <div className="field">
        <label htmlFor={`${prefix}-layout`}>Cách chia zone</label>
        <select id={`${prefix}-layout`} value={batch.layout} onChange={(event) => {
          const layout = event.target.value;
          if (layout === 'per-pair' || layout === 'per-initiator') update({ ...draft, batch: { ...batch, layout } });
        }}>
          <option value="per-pair">Mỗi cặp initiator–target</option>
          <option value="per-initiator">Mỗi initiator</option>
        </select>
      </div>
      <p className="field-hint full-width">Mỗi initiator được chọn có đường tới tất cả target được chọn.
        {batch.layout === 'per-initiator' && ' Các target trong cùng zone cũng có thể liên lạc với nhau.'}
      </p>
      <AliasChecklist key={`initiator-${scope}`} prefix={prefix} role="initiator" names={options.initiators} selected={batch.initiators}
        removeMissing="Bỏ initiator đã thay đổi" update={(initiators) => update({ ...draft, batch: { ...batch, initiators } })} />
      <AliasChecklist key={`target-${scope}`} prefix={prefix} role="target" names={options.targets} selected={draft.targets}
        removeMissing="Bỏ target đã thay đổi" update={(targets) => update({ ...draft, targets })} />
    </div>
    <p id={`${prefix}-status`} role="status" className={error ? 'switch-feedback field-errors' : 'field-hint'}>
      {error ?? (count ? `${count} zone ${scope === 'both' ? 'trên mỗi fabric' : `trên fabric ${scope}`} từ ${batch.initiators.length} initiator và ${draft.targets.length} target.` : '')}
    </p>
    {remove && <button type="button" className="text-button" onClick={remove}>Xóa nhóm zone {index + 1}</button>}
  </fieldset>;
}
