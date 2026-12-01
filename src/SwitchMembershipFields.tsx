import { useState } from 'react';
import type { SwitchVlan } from './platform';
import type { SwitchInputFormat, SwitchMembership } from './switchInput';

export interface MembershipDraft {
  mode: 'access' | 'trunk';
  vlanId: string;
  taggedIds: string[];
  tagNative: boolean;
}

export const initialMembership: MembershipDraft = { mode: 'access', vlanId: '', taggedIds: [], tagNative: false };

export function selectedMembership(format: SwitchInputFormat, vlans: readonly SwitchVlan[], draft: MembershipDraft): SwitchMembership | undefined {
  const { mode, vlanId, taggedIds, tagNative } = draft;
  const primary = vlans.find(({ id }) => id === vlanId);
  const tagged = mode === 'trunk'
    ? vlans.filter(({ id }) => taggedIds.includes(id)).sort((a, b) => Number(a.id) - Number(b.id)) : [];
  if (mode === 'trunk' && tagged.length !== taggedIds.length) return;
  return { mode, primary, tagged, tagNative: format.syntax === 'aos-cx' && tagNative };
}

export default function SwitchMembershipFields({ prefix, modeLabel, format, vlans, draft, update, labels, primaryHint }: {
  prefix: string;
  modeLabel?: string;
  format: SwitchInputFormat;
  vlans: readonly SwitchVlan[];
  draft: MembershipDraft;
  update: (next: MembershipDraft) => void;
  labels?: { primary: string; nativeTag: string; tagged: string };
  primaryHint?: string;
}) {
  const [vlanSearch, setVlanSearch] = useState('');
  const { mode, vlanId, taggedIds, tagNative } = draft;
  const vlanOptions = [...vlans].sort((a, b) => Number(a.id) - Number(b.id));
  const namedTrunk = mode === 'trunk' && format.syntax === 'junos';
  const extraVlans = vlanOptions.filter(({ id }) => namedTrunk || id !== vlanId);
  const vlanIds = new Set(vlanOptions.map(({ id }) => id));
  const removedVlans = taggedIds.filter((id) => !vlanIds.has(id));
  const search = extraVlans.length > 12 ? vlanSearch.trim().toLowerCase() : '';
  const visibleVlans = search ? extraVlans.filter(({ id, name }) => `${id} ${name.toLowerCase()}`.includes(search)) : extraVlans;

  return <>
    {modeLabel && <div className="field">
      <label htmlFor={`${prefix}-mode`}>{modeLabel}</label>
      <select id={`${prefix}-mode`} value={mode} onChange={(event) => {
        setVlanSearch('');
        update({ ...initialMembership, mode: event.target.value === 'trunk' ? 'trunk' : 'access' });
      }}>
        <option value="access">Access</option>
        <option value="trunk">Trunk</option>
      </select>
    </div>}
    {!namedTrunk && <div className="field">
      <label htmlFor={`${prefix}-vlan`}>{labels?.primary ?? (mode === 'access' ? 'VLAN access' : 'Native VLAN')}</label>
      <select id={`${prefix}-vlan`} value={vlanId}
        aria-describedby={primaryHint ? `${prefix}-vlan-hint` : undefined} onChange={(event) => {
        const id = event.target.value;
        update({ ...draft, vlanId: id, taggedIds: taggedIds.filter((selected) => selected !== id) });
      }}>
        <option value="">Chọn VLAN</option>
        {vlanId && !vlanIds.has(vlanId) && <option value={vlanId} disabled>{vlanId} · đã bỏ khỏi thiết kế</option>}
        {vlanOptions.map(({ id, name }) => <option key={id} value={id}>{id} · {name}</option>)}
      </select>
      {primaryHint && <p className="field-hint" id={`${prefix}-vlan-hint`}>{primaryHint}</p>}
    </div>}
    {mode === 'trunk' && format.syntax === 'aos-cx' && <div className="field">
      <label htmlFor={`${prefix}-native-tag`}>{labels?.nativeTag ?? 'Tag của native VLAN'}</label>
      <select id={`${prefix}-native-tag`} value={tagNative ? 'tagged' : 'untagged'}
        onChange={(event) => update({ ...draft, tagNative: event.target.value === 'tagged' })}>
        <option value="untagged">Untagged</option>
        <option value="tagged">Tagged</option>
      </select>
    </div>}
    {mode === 'trunk' && <fieldset className="switch-tagged full-width">
      <legend>{labels?.tagged ?? (namedTrunk ? 'VLAN của trunk' : `VLAN tagged khác${format.needsTaggedVlan ? ' (chọn ít nhất một)' : ''}`)}</legend>
      {extraVlans.length > 12 && <div className="field switch-vlan-search">
        <label htmlFor={`${prefix}-vlan-search`}>Tìm VLAN theo ID hoặc tên</label>
        <input id={`${prefix}-vlan-search`} type="search" value={vlanSearch} onChange={(event) => setVlanSearch(event.target.value)} />
        <p className="field-hint">Đã chọn {taggedIds.length - removedVlans.length} VLAN trong danh sách này.</p>
      </div>}
      {visibleVlans.length ? <div className="switch-vlan-options">
        {visibleVlans.map(({ id, name }) => <label key={id}>
          <input type="checkbox" checked={taggedIds.includes(id)} onChange={(event) => update({
            ...draft, taggedIds: event.target.checked ? [...taggedIds, id] : taggedIds.filter((selected) => selected !== id),
          })} />
          <span>{id} · {name}</span>
        </label>)}
      </div> : <p>{search ? 'Không tìm thấy VLAN phù hợp.'
        : namedTrunk ? 'Thêm VLAN cho trunk.'
        : format.needsTaggedVlan ? 'Thêm ít nhất một VLAN tagged khác native VLAN.' : 'Trunk hiện chỉ có native VLAN.'}</p>}
      {removedVlans.length > 0 && <div className="switch-form-actions">
        <p role="status">VLAN {removedVlans.join(', ')} đã bị bỏ khỏi thiết kế.</p>
        <button className="button secondary" type="button" onClick={() => update({
          ...draft, taggedIds: taggedIds.filter((id) => vlanIds.has(id)),
        })}>Bỏ VLAN đã xóa</button>
      </div>}
    </fieldset>}
  </>;
}
