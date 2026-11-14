import { useRef, useState, type KeyboardEvent } from 'react';
import { fortilinkNtpCleanup, guidableLan, observedDhcpForDeletion, observedMembershipBlockers } from './factory';
import type { SuccessfulFortiDiscovery } from './fortiEvidence';
import { fortiDiscoveryMaxLength, readFortiDiscovery } from './fortiShowParser';
import type { FortiEvidence, ObservedDhcp, ObservedLanSwitch, Port } from './model';

const showCommands = [
  'show system interface',
  'show system virtual-switch',
  'show system switch-interface',
  'show system dhcp server',
  'show system ntp',
].join('\n');

function DhcpDependencies({ rows, read }: { rows: ObservedDhcp[]; read: boolean }) {
  if (!read) return null;
  return rows.length > 0
    ? <p>DHCP server cần dọn trước khi xóa interface · <code>{rows.map(({ id }) => id).join(', ')}</code>.</p>
    : <p>Bảng đã đọc không có DHCP server gắn với interface này.</p>;
}

export default function FortiDiscovery({ ports, targets, fortilinkTargets, observed, applyLan, applyFortilink, addDhcp, replaceEvidence }: {
  ports: Port[];
  targets: string[];
  fortilinkTargets: string[];
  observed?: FortiEvidence;
  applyLan: (switches: ObservedLanSwitch[], removeEmptySwitches: boolean) => void;
  applyFortilink: (members: string[], mode: 'release' | 'delete', disableNtp: boolean) => void;
  addDhcp: (id: string) => void;
  replaceEvidence: (result: SuccessfulFortiDiscovery) => void;
}) {
  const [paste, setPaste] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const pasteField = useRef<HTMLTextAreaElement>(null);
  const targetSet = new Set(targets);
  const portMap = new Map(ports.map((port) => [port.name, port]));
  const blockers = observedMembershipBlockers(observed, targets, fortilinkTargets, ports);
  const blockedPorts = new Set(blockers.flatMap(({ members }) => members));
  const unsupportedFortilink = blockers.some(({ name }) => name === 'fortilink');
  const lanPlans = guidableLan(observed, targets).map((entry) => {
    const release = entry.members.filter((port) => targetSet.has(port));
    const retain = entry.members.filter((port) => !targetSet.has(port));
    const verified = entry.members.every((port) => portMap.get(port)?.physical);
    const usedByNtp = !retain.length && (observed?.ntp?.listen.includes(entry.name) || observed?.ntp?.clientEgress.includes(entry.name));
    return { entry, release, retain, verified, usedByNtp };
  });
  const deleteLan = lanPlans.some(({ retain }) => retain.length === 0);
  const hasDhcpTable = observed?.dhcp !== undefined;
  const lanBlockers = lanPlans.some(({ verified, release, usedByNtp }) =>
    usedByNtp || !verified || release.some((port) => blockedPorts.has(port)));
  const canApplyLan = lanPlans.length > 0 && !lanBlockers &&
    (!deleteLan || Boolean(observed?.hasBothLanTables && hasDhcpTable));
  const fortilink = observed?.fortilink;
  const releaseFortilink = fortilink?.members.filter((port) => targetSet.has(port)) ?? [];
  const retainFortilink = fortilink?.members.filter((port) => !targetSet.has(port)) ?? [];
  const hasFortilink = releaseFortilink.length > 0;
  const deleteFortilink = hasFortilink && retainFortilink.length === 0;
  const ntpCleanup = fortilinkNtpCleanup(observed?.ntp);
  const ntpUsesFortilinkForClient = observed?.ntp?.clientEgress.includes('fortilink');
  const ntpAlsoListensElsewhere = observed?.ntp?.listen.includes('fortilink');
  const canApplyFortilink = fortilink?.active && hasFortilink && !releaseFortilink.some((port) => blockedPorts.has(port)) &&
    (!deleteFortilink || (hasDhcpTable && (ntpCleanup === 'none' || ntpCleanup === 'disable')));
  const relatedInterfaces = new Set([...targets, ...lanPlans.map(({ entry }) => entry.name), ...(hasFortilink ? ['fortilink'] : [])]);
  const fullDeletes = new Set<string>([
    ...lanPlans.filter(({ retain }) => !retain.length).map(({ entry }) => entry.name),
    ...(deleteFortilink && !unsupportedFortilink ? ['fortilink'] : []),
  ]);
  const dhcp = observed?.dhcp?.filter((row) => relatedInterfaces.has(row.interface) && !fullDeletes.has(row.interface)) ?? [];

  function readOutput() {
    const result = readFortiDiscovery(paste);
    setPaste('');
    pasteField.current?.focus();
    if (result.error !== undefined) {
      setError(result.error);
      setStatus('');
      return;
    }
    replaceEvidence(result);
    setError('');
    setStatus('Đã đọc và cập nhật các bảng có trong kết quả show.');
  }

  function editPaste(value: string) {
    setStatus('');
    if (value.length > fortiDiscoveryMaxLength) {
      setError(`Kết quả vượt ${fortiDiscoveryMaxLength.toLocaleString('vi-VN')} ký tự. Chỉ dán các lệnh show liên quan.`);
      return;
    }
    setPaste(value);
    setError('');
  }

  function selectCommands(event: KeyboardEvent<HTMLPreElement>) {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return;
    const selection = window.getSelection();
    if (!selection) return;
    event.preventDefault();
    selection.selectAllChildren(event.currentTarget);
  }

  return <details className="catalog forti-discovery">
    <summary>Điền từ kết quả show của FortiGate</summary>
    <p>Chạy các lệnh chỉ đọc qua console của FortiGate đích. Dán từng khối từ <code>config</code> đến <code>end</code>, cùng dòng lệnh <code>show</code> nếu có. Che thông tin nhạy cảm trước khi dán.</p>
    <pre className="discovery-commands" tabIndex={0} aria-label="Lệnh show chỉ đọc" onKeyDown={selectCommands}><code>{showCommands}</code></pre>
    <div className="field">
      <label htmlFor="field-fortiDiscovery">Kết quả show</label>
      <textarea ref={pasteField} id="field-fortiDiscovery" value={paste} rows={5} spellCheck={false} autoComplete="off"
        aria-invalid={Boolean(error)} aria-describedby={error ? 'discovery-read-error' : undefined}
        onChange={(event) => editPaste(event.target.value)} />
    </div>
    <button type="button" className="button secondary add" disabled={!paste.trim()} onClick={readOutput}>Đọc kết quả</button>
    {error && <p className="notice discovery-read-error" id="discovery-read-error" role="alert">{error}</p>}
    {observed && <div className="discovery-results">
      {unsupportedFortilink && <p className="discovery-followup">FortiLink có cổng cần dùng ngoài phạm vi dọn tự động. Xử lý membership qua console rồi dán lại bảng <code>show system interface</code>.</p>}
      {blockers.filter(({ name }) => name !== 'fortilink').map(({ name, members }, index) =>
        <p className="discovery-followup" key={`${name}-${index}`}><code>{name}</code> đang giữ cổng <code>{members.join(', ')}</code> ngoài phạm vi dọn tự động. Xử lý membership qua console rồi dán lại bảng đã đọc.</p>)}
      {lanPlans.map(({ entry, release, retain, verified, usedByNtp }) => <div key={entry.name} className="discovery-operation">
        <h3><code>{entry.name}</code> · {entry.type === 'hardware' ? 'Hardware switch' : 'Software switch'}</h3>
        {retain.length > 0 ? <p>Tháo <code>{release.join(', ')}</code> · giữ <code>{retain.join(', ')}</code>.</p>
          : <><p>Thiết kế dùng hết member <code>{release.join(', ')}</code>. Phương án sẽ xóa cả switch.</p>
            <DhcpDependencies rows={observedDhcpForDeletion(observed, [entry.name])} read={hasDhcpTable} /></>}
        {!verified && <p className="discovery-followup">Có member chưa khớp danh mục model. Đối chiếu danh sách cổng qua console.</p>}
        {usedByNtp && <p className="discovery-followup">
          NTP đang tham chiếu switch này. Xử lý liên kết NTP qua console rồi dán lại <code>show system ntp</code>.</p>}
      </div>)}
      {deleteLan && !observed.hasBothLanTables && <p className="discovery-followup">
        Đọc đủ <code>show system virtual-switch</code> và <code>show system switch-interface</code> để chọn xóa LAN switch.</p>}
      {deleteLan && !hasDhcpTable && <p className="discovery-followup">
        Dán <code>show system dhcp server</code> để xác định các DHCP server gắn với LAN switch sẽ xóa.</p>}
      {canApplyLan && <div><button type="button" className="button secondary" onClick={() => {
        applyLan(lanPlans.map(({ entry }) => entry), deleteLan);
        setStatus(deleteLan ? 'Đã chọn dọn LAN switch theo kết quả show. Rà phụ thuộc và xác nhận trong mục Dọn cấu hình xuất xưởng.'
          : 'Đã điền membership LAN. Kiểm tra các switch và xác nhận trước khi xuất.');
      }}>{deleteLan ? 'Chọn dọn các LAN switch theo kết quả show' : lanPlans.length === 1
        ? `Điền member cho ${lanPlans[0].entry.name}` : 'Điền member cho các LAN switch'}</button></div>}
      {hasFortilink && !unsupportedFortilink && fortilink && <div className="discovery-operation">
        <h3><code>fortilink</code></h3>
        {deleteFortilink ? <>
          <p>Thiết kế dùng hết member <code>{releaseFortilink.join(', ')}</code>. Phương án sẽ xóa interface FortiLink.</p>
          <DhcpDependencies rows={observedDhcpForDeletion(observed, ['fortilink'])} read={hasDhcpTable} />
          {!hasDhcpTable && <p className="discovery-followup">Dán <code>show system dhcp server</code> để xác định DHCP server của FortiLink.</p>}
          {ntpCleanup === 'unknown' && <p className="discovery-followup">Dán <code>show system ntp</code> để kiểm tra phụ thuộc NTP.</p>}
          {ntpCleanup === 'disable' && <p>FortiLink là cổng phục vụ NTP duy nhất. Phương án sẽ gỡ cổng và tắt NTP server.</p>}
          {ntpCleanup === 'manual' && <p className="discovery-followup">
            {ntpUsesFortilinkForClient ? 'NTP client đang dùng FortiLink làm đường ra.'
              : ntpAlsoListensElsewhere ? 'NTP server đang lắng nghe trên FortiLink và các cổng khác.'
                : 'NTP server đang bật, danh sách cổng lắng nghe chưa rõ.'}
            {' '}Xử lý qua console rồi dán lại <code>show system ntp</code>.
          </p>}
        </> : <p>Tháo <code>{releaseFortilink.join(', ')}</code> · giữ <code>{retainFortilink.join(', ')}</code>.</p>}
        {canApplyFortilink && <button type="button" className="button secondary" onClick={() => {
          applyFortilink([...fortilink.members], deleteFortilink ? 'delete' : 'release', deleteFortilink && ntpCleanup === 'disable');
          setStatus(deleteFortilink ? 'Đã chọn dọn FortiLink. Rà phụ thuộc và xác nhận trong mục Giải phóng cổng FortiLink.'
            : 'Đã điền member FortiLink. Xác nhận FortiLink chưa sử dụng trước khi xuất.');
        }}>{deleteFortilink ? 'Chọn dọn FortiLink xuất xưởng' : 'Chọn tháo member FortiLink'}</button>}
      </div>}
      {dhcp.map(({ id, interface: name }) => <div key={id} className="discovery-operation">
        <h3>DHCP server <code>{id}</code> · interface <code>{name}</code></h3>
        {(lanPlans.some(({ entry, retain }) => entry.name === name && retain.length > 0) || (name === 'fortilink' && !deleteFortilink)) &&
          <p>Giữ DHCP nếu các cổng còn lại trên interface vẫn cần cấp IP.</p>}
        <button type="button" className="button secondary" onClick={() => {
          addDhcp(id);
          setStatus(`Đã chọn DHCP server ${id}. Kiểm tra tham chiếu và xác nhận trước khi xuất.`);
        }}>Chọn DHCP server {id} để dọn</button>
      </div>)}
      {!lanPlans.length && !hasFortilink && !blockers.length && !dhcp.length && <p>
        Chưa thấy membership hoặc DHCP liên quan đến cổng đã chọn trong các bảng đã đọc.</p>}
    </div>}
    <p role="status" className="discovery-status">{status}</p>
  </details>;
}
