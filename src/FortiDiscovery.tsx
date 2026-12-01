import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { bulkCleanupOperations, cleanupReferenceTargets, completeSessionHelper, observedDhcpForDeletion, planObservedCleanup,
  type LacpMemberAddressReview, type ObservedPortCleanup } from './factory';
import { conflictingFortiHost, fortiReplacementIssue, type SuccessfulFortiDiscovery, type SuccessfulFortiRefcount } from './fortiEvidence';
import { attemptedFortiRefcountTargets, fortiRefcountCommands, fortiRefcountMaxLength, readFortiRefcount, type FortiRefTarget } from './fortiRefcount';
import { attemptedFortiPortTables, fortiCleanupSessionHelperCommand, fortiCleanupShowCommands, fortiConsolePrompt, fortiDiscoveryMaxLength, fortiManagedSwitchCommand, readFortiDiscovery } from './fortiShowParser';
import { fortiPrimaryIdentityCommand, readPrimaryCapture, type FortiPrimaryTarget } from './fortiPrimaryCapture';
import { fortiStandaloneIdentityCommands, readFortiStandaloneCapture } from './fortiStandaloneCapture';
import type { DeviceInput, FortiEvidence, FortiRecheckTable, ObservedDhcp, ObservedLanSwitch, ObservedSessionHelper, Port } from './model';
import ReadonlyCommands from './ReadonlyCommands';

const helperCommands = [fortiCleanupSessionHelperCommand];
const sessionHelperCapture = /sys(?:tem)?[ \t]+session-helper\b/i;

function bulkConsoleInput(event: ChangeEvent<HTMLTextAreaElement>, previous: string) {
  const { inputType, data } = event.nativeEvent as InputEvent;
  return inputType === 'insertFromPaste' || inputType === 'insertFromDrop' ||
    (inputType === 'insertText' && (Boolean(data?.includes('\n')) || event.target.value.length - previous.length > 1));
}

function endsConsoleBlock(value: string) {
  const text = value.trimEnd();
  const line = text.slice(text.lastIndexOf('\n') + 1).trim();
  const prompt = fortiConsolePrompt.exec(line);
  return line.toLowerCase() === 'end' || Boolean(prompt && !prompt[5]);
}

function SessionHelperChoices({ rows, selected, choose, primaryHost, identityCommands }: {
  rows?: ObservedSessionHelper[];
  selected: readonly string[];
  choose: (helper: ObservedSessionHelper, checked: boolean) => void;
  primaryHost?: string;
  identityCommands: readonly string[];
}) {
  return <details className="catalog cleanup-references">
    <summary>Đối chiếu session helper</summary>
    <p>Dùng console cấp ngoài cùng của {primaryHost ? 'Primary ' + primaryHost : 'FortiGate standalone'}. Dán từ dòng lệnh có hostname đến dấu nhắc <code>#</code> cuối vào ô Kết quả show ở trên.</p>
    <ReadonlyCommands label="Lệnh session helper" commands={[...identityCommands, ...helperCommands]} />
    {rows?.length === 0 && <p className="field-hint">Chưa có session helper đủ để đối chiếu trong bảng đã đọc.</p>}
    {!!rows?.length && <div className="catalog-table" tabIndex={0} role="region" aria-label="Bảng session helper đã đọc">
      <table>
        <thead><tr><th scope="col">ID</th><th scope="col">Tên</th><th scope="col">Protocol và port</th><th scope="col">Dọn</th></tr></thead>
        <tbody>{rows.map((row) => {
          const { id, name, protocol, port } = row;
          const protocolLabel = protocol === '6' ? 'TCP (6)' : protocol === '17' ? 'UDP (17)' : protocol;
          return <tr key={id}><th scope="row">{id}</th><td><code>{name}</code></td>
            <td>{completeSessionHelper(row) ? `${protocolLabel} / ${port}` : 'Đọc lại bằng full-configuration'}</td>
            <td><input type="checkbox" aria-label={`Chọn dọn session helper ${id} ${name}`} disabled={!completeSessionHelper(row)}
              checked={selected.includes(id)} onChange={(event) => choose(row, event.target.checked)} /></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {rows?.some(({ name }) => name === 'sip') && <p className="field-hint">Xóa mục <code>sip</code> chỉ gỡ SIP session helper. Kiểm tra SIP ALG theo chế độ VoIP và profile trong policy.</p>}
  </details>;
}

function readDiscoveryCapture(paste: string, device: DeviceInput, maxLength: number,
  evidence: FortiEvidence | undefined, primary: FortiPrimaryTarget | undefined, kind: 'show' | 'refcnt') {
  if (!primary) return readFortiStandaloneCapture(paste, device, maxLength, kind, evidence);
  const body = paste.length <= maxLength ? readPrimaryCapture(paste, primary) : undefined;
  return body === undefined ? { error: `Dán get system status của đúng Primary ngay trước kết quả ${kind}.` }
    : { body, identity: { sourceHost: primary.name, sourceSerial: primary.serial } };
}

function CleanupReferences({ destination, evidence, targets, selected, activeTargets, lacpMembers, onRead, onInvalid, onSelect, onTargetChanged, primary }: {
  destination: DeviceInput;
  evidence?: FortiEvidence;
  targets: FortiRefTarget[];
  selected: { policy: readonly string[]; address: readonly string[] };
  activeTargets: readonly FortiRefTarget[];
  lacpMembers: readonly string[];
  onRead: (report: SuccessfulFortiRefcount) => void;
  onInvalid: (targets?: readonly FortiRefTarget[]) => void;
  onSelect: (kind: 'policy' | 'address', id: string) => void;
  onTargetChanged: () => void;
  primary?: FortiPrimaryTarget;
}) {
  const [paste, setPaste] = useState('');
  const [result, setResult] = useState<{ text: string; error?: true }>();
  const unread = targets.filter((target) => !evidence?.references?.[target]);
  const identityCommands = primary ? [fortiPrimaryIdentityCommand] : evidence?.sourceSerial ? fortiStandaloneIdentityCommands(destination.hardwareRevision) : [];
  const hasObjectTarget = targets.some((target) => !target.startsWith('interface/') || !lacpMembers.includes(target.slice('interface/'.length)));
  const hasMemberTarget = targets.some((target) => target.startsWith('interface/') && lacpMembers.includes(target.slice('interface/'.length)));
  function invalidateAttempted(body: string, host = evidence?.sourceHost) {
    const attempted = attemptedFortiRefcountTargets(body, targets, host);
    const affected = attempted.filter((target) => !evidence?.unreadReferences?.includes(target) || evidence.references?.[target]);
    if (affected.length) onInvalid(affected);
  }
  function read(value: string, finished: boolean) {
    const oversized = value.length > fortiRefcountMaxLength;
    const sizeError = 'Kết quả vượt 48.000 ký tự. Chỉ dán nhóm lệnh refcnt đang kiểm tra.';
    const capture = readDiscoveryCapture(oversized ? value.slice(0, fortiRefcountMaxLength) : value,
      destination, fortiRefcountMaxLength, evidence, primary, 'refcnt');
    if ('error' in capture) {
      if (primary && finished) onInvalid();
      else if ('changedTarget' in capture && capture.changedTarget) onTargetChanged();
      else if ('checkedPrefix' in capture && capture.checkedPrefix && evidence?.sourceSerial === capture.checkedPrefix.identity.sourceSerial) {
        invalidateAttempted(capture.checkedPrefix.body, capture.checkedPrefix.identity.sourceHost);
      }
      if (finished) setResult({ text: oversized ? sizeError : capture.error, error: true });
      return;
    }
    if (oversized) {
      if (primary) onInvalid();
      else if (capture.identity && capture.identity.sourceSerial === evidence?.sourceSerial) {
        invalidateAttempted(capture.body, capture.identity.sourceHost);
      }
      setResult({ text: sizeError, error: true });
      return;
    }
    if (capture.identity && conflictingFortiHost(evidence, capture.identity, primary ? undefined : destination.hostname)) {
      setResult({ text: 'Prompt không khớp với kết quả đã đọc của FortiGate đích.', error: true });
      return;
    }
    if (!primary && capture.identity && (!evidence?.sourceSerial || evidence.sourceChanged)) {
      setResult({ text: 'Đọc nhóm get system status và show để đối chiếu FortiGate trước khi đọc refcnt.', error: true });
      return;
    }
    const report = readFortiRefcount(capture.body, primary?.name, targets, Boolean(capture.identity));
    if ('error' in report) {
      if (primary && finished) onInvalid();
      else if (finished || capture.identity) invalidateAttempted(capture.body, capture.identity?.sourceHost ?? evidence?.sourceHost);
      if (finished) setResult({ text: report.error, error: true });
      return;
    }
    const checked = { ...report, ...capture.identity };
    if (conflictingFortiHost(evidence, checked, primary ? undefined : destination.hostname)) {
      setResult({ text: 'Prompt không khớp với kết quả đã đọc của FortiGate đích.', error: true });
      return;
    }
    if (Object.keys(report.reports).some((target) => !targets.includes(target as FortiRefTarget))) {
      setResult({ text: 'Chỉ dán kết quả refcnt cho các interface và address đang được liệt kê ở đây.', error: true });
      return;
    }
    onRead(checked);
    if (finished) setPaste('');
    setResult({ text: 'Đã đọc kết quả refcnt. Đối chiếu từng đối tượng trước khi chọn dọn.' });
  }
  return <details className="catalog cleanup-references">
    <summary>{hasObjectTarget ? 'Kiểm tra tham chiếu trước khi xóa interface hoặc address' : 'Kiểm tra tham chiếu của cổng LACP'}</summary>
    <p>Chạy refcnt từ cùng console với các lệnh show. Dán từ dòng lệnh có hostname đến prompt sau lệnh cuối.</p>
    {hasMemberTarget && <p>Với cổng LACP, đối chiếu membership, DHCP và các tham chiếu còn lại trước khi áp dụng cấu hình.</p>}
    <ReadonlyCommands label="Lệnh refcnt" commands={[...identityCommands, ...fortiRefcountCommands(unread.length ? unread : targets)]} />
    {unread.length > 0 && unread.length < targets.length && <details className="catalog">
      <summary>Tất cả lệnh refcnt để đối chiếu lại</summary>
      <ReadonlyCommands label="Toàn bộ lệnh refcnt" commands={[...identityCommands, ...fortiRefcountCommands(targets)]} />
    </details>}
    <div className="field">
      <label htmlFor="field-fortiReferences">Kết quả refcnt</label>
      <textarea id="field-fortiReferences" value={paste} rows={4} maxLength={fortiRefcountMaxLength + 1}
        aria-invalid={Boolean(result?.error)} aria-describedby="refcount-status" spellCheck={false}
        onChange={(event) => {
          const value = event.target.value;
          const bulk = value.length > fortiRefcountMaxLength || bulkConsoleInput(event, paste);
          setPaste(bulk ? '' : value);
          setResult(undefined);
          if (value.trim() && (bulk || endsConsoleBlock(value) || (evidence?.sourceSerial && value.includes('\n')))) read(value, bulk);
        }}
        onBlur={() => {
          if (paste.trim() && !result?.error) {
            if (result) setPaste('');
            else read(paste, true);
          }
        }} />
    </div>
    <p id="refcount-status" role="status" className={result?.error ? 'field-errors' : 'discovery-status'}>{result?.text}</p>
    <div className="discovery-results">
      {targets.map((target) => {
        const refs = evidence?.references?.[target];
        if (!refs) return null;
        const [kind, name] = target.split('/');
        const lacpMember = kind === 'interface' && lacpMembers.includes(name);
        const title = lacpMember ? 'Cổng LACP' : kind === 'interface' ? 'Interface' : 'Address';
        return <div className="discovery-operation" key={target}>
          <h3>{title} <code>{name}</code></h3>
          {!refs.length && <p>Không thấy tham chiếu trong kết quả đã dán.</p>}
          {refs.map(({ kind: referenceKind, id, table }, index) => <div className="reference-item" key={`${referenceKind}/${id}/${index}`}>
            <p><code>{table}{id && ` · ${id}`}</code>{referenceKind === 'other' && ' · Xử lý trên thiết bị rồi đọc lại refcnt.'}</p>
            {referenceKind === 'membership' && <p>Cổng thuộc <code>{id}</code>. Đối chiếu với phương án tháo member.</p>}
            {referenceKind === 'policy' && <p>Kiểm tra cả rule bằng <code>show firewall policy {id}</code>, kể cả các interface dùng chung.</p>}
            {referenceKind === 'address' && <p>Đối chiếu address bằng <code>show firewall address {id}</code>.</p>}
            {referenceKind === 'dhcp' && <p>Đối chiếu với bảng <code>show system dhcp server</code>.</p>}
            {referenceKind === 'ntp' && <p>Đối chiếu với <code>show system ntp</code>.</p>}
            {lacpMember && (referenceKind === 'policy' || referenceKind === 'address') &&
              <p>Xử lý tham chiếu của cổng LACP trên thiết bị rồi đọc lại refcnt.</p>}
            {!lacpMember && (referenceKind === 'policy' || referenceKind === 'address') && (selected[referenceKind].includes(id) ? <p>Đã chọn để dọn.</p>
              : !activeTargets.includes(target) ? <p>Chọn phương án xóa {title.toLowerCase()} {name} để thêm đối tượng này vào tệp dọn.</p>
              : referenceKind === 'address' && !evidence?.references?.[`address/${id}` as FortiRefTarget] ? <p>Đọc thêm refcnt của address này.</p>
              : <button type="button" className="button secondary" onClick={() => onSelect(referenceKind, id)}>
                Chọn {referenceKind === 'policy' ? 'policy' : 'address'} {id} để dọn
              </button>)}
          </div>)}
        </div>;
      })}
    </div>
  </details>;
}

function DhcpDependencies({ rows, read }: { rows: ObservedDhcp[]; read: boolean }) {
  if (!read) return null;
  return rows.length > 0
    ? <p>DHCP server cần dọn trước khi xóa interface · <code>{rows.map(({ id }) => id).join(', ')}</code>.</p>
    : <p>Bảng đã đọc không có DHCP server gắn với interface này.</p>;
}

export default function FortiDiscovery({ ports, destination, targets, lacpMembers, fortilinkTargets, observed, memberAddresses, dhcpClientSelected,
  applyLan, applyFortilink, addDhcp, applyDhcpClients, replaceEvidence, resetEvidence, selectedReferences, plannedDeletes, applyReferences, invalidateReferences, selectReference,
  selectedHelpers, chooseHelper, invalidateHelpers, markTargetChanged, primary, applyPortCleanup, isPortCleanupSelected, observedPortCleanup,
  cleanupPreviewAvailable, invalidatePortRead }: {
  ports: Port[];
  destination: DeviceInput;
  targets: string[];
  lacpMembers: string[];
  fortilinkTargets: string[];
  observed?: FortiEvidence;
  memberAddresses: LacpMemberAddressReview | undefined;
  dhcpClientSelected: boolean;
  applyLan: (switches: ObservedLanSwitch[], removeEmptySwitches: boolean) => void;
  applyFortilink: (members: string[], mode: 'release' | 'delete', disableNtp: boolean) => void;
  addDhcp: (id: string) => void;
  applyDhcpClients: () => void;
  applyPortCleanup?: () => void;
  isPortCleanupSelected?: boolean;
  cleanupPreviewAvailable?: boolean;
  observedPortCleanup?: ObservedPortCleanup;
  replaceEvidence: (result: SuccessfulFortiDiscovery) => void;
  resetEvidence: (options?: { allowDifferentSource?: true }) => void;
  selectedReferences: { policy: readonly string[]; address: readonly string[] };
  plannedDeletes: readonly string[];
  applyReferences: (report: SuccessfulFortiRefcount) => void;
  invalidateReferences: (targets?: readonly FortiRefTarget[]) => void;
  selectReference: (kind: 'policy' | 'address', id: string) => void;
  selectedHelpers: readonly string[];
  chooseHelper: (helper: ObservedSessionHelper, checked: boolean) => void;
  invalidateHelpers: () => void;
  invalidatePortRead: (serial: string, tables: readonly FortiRecheckTable[]) => void;
  markTargetChanged: () => void;
  primary?: FortiPrimaryTarget;
}) {
  const [paste, setPaste] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const pasteField = useRef<HTMLTextAreaElement>(null);
  const focusCleanup = useRef(false);
  useLayoutEffect(() => {
    if (!dhcpClientSelected || !focusCleanup.current) return;
    focusCleanup.current = false;
    const nextField = memberAddresses?.unknownDhcpPorts.length ? 'dhcpClientReviewed' : 'confirmed';
    document.getElementById(`field-factory.${nextField}`)?.focus();
  }, [dhcpClientSelected, memberAddresses?.unknownDhcpPorts.length]);
  const identityCommands = primary ? [fortiPrimaryIdentityCommand] : fortiStandaloneIdentityCommands(destination.hardwareRevision);
  const rereadHelpers = observed?.sourceChanged &&
    (observed.sessionHelpers !== undefined || observed.recheckTables?.includes('sessionHelpers'));
  const plan = observedPortCleanup ?? planObservedCleanup(observed, targets, lacpMembers, fortilinkTargets, ports, memberAddresses);
  const { blockers, lan: lanPlans, canApplyLan, fortilink, relatedDhcp, protectedDhcp } = plan;
  const bulk = bulkCleanupOperations(plan, plannedDeletes, !primary || observed?.hasBothLanTables === true);
  const eligibleLan = lanPlans.filter(({ entry }) => bulk.lan.includes(entry));
  const bulkLanDhcp = observedDhcpForDeletion(observed, eligibleLan.filter(({ autoDelete }) => autoDelete).map(({ entry }) => entry.name));
  const showBulk = !!applyPortCleanup && Boolean(eligibleLan.length || bulk.fortilink || bulk.dhcpClients.length || bulk.dhcpServers.length);
  const unsupportedFortilink = blockers.some(({ name }) => name === 'fortilink');
  const deleteLan = lanPlans.some(({ retain }) => retain.length === 0);
  const hasDhcpTable = observed?.hasDhcpTable === true;
  const deleteFortilink = Boolean(fortilink && !fortilink.retain.length);
  const readManagedSwitches = deleteFortilink || observed?.recheckTables?.includes('managedSwitches');
  const bulkLinkDhcp = bulk.fortilink?.autoDelete ? observedDhcpForDeletion(observed, ['fortilink']) : [];
  const ntpUsesFortilinkForClient = observed?.ntp?.clientEgress.includes('fortilink');
  const ntpAlsoListensElsewhere = observed?.ntp?.listen.includes('fortilink');
  const dhcp = primary ? [...relatedDhcp, ...protectedDhcp].sort((a, b) => Number(a.id) - Number(b.id)) : relatedDhcp;
  const bulkDhcpIds = new Set(showBulk ? bulk.dhcpServers.map(({ id }) => id) : []);
  const fullDeletes = new Set<string>([
    ...lanPlans.filter(({ retain }) => !retain.length).map(({ entry }) => entry.name),
    ...(deleteFortilink && !unsupportedFortilink ? ['fortilink'] : []),
  ]);
  const memberRefTargets = observed ? lacpMembers.filter((name) => {
    const target = `interface/${name}` as const;
    return !primary || observed.unreadReferences?.includes(target) || observed.references?.[target] !== undefined;
  }) : [];
  const refTargets = cleanupReferenceTargets([...fullDeletes, ...plannedDeletes], selectedReferences.address, observed, memberRefTargets);
  const activeRefTargets = cleanupReferenceTargets(plannedDeletes, selectedReferences.address, observed, memberRefTargets);

  function invalidateFailedShow(body: string, identity?: { sourceHost: string; sourceSerial: string }) {
    if (identity && observed?.sourceSerial === identity.sourceSerial) {
      const tables = attemptedFortiPortTables(body, identity.sourceHost);
      if (tables.length) {
        if (!observed.sourceChanged || tables.some((table) => !observed.recheckTables?.includes(table))) {
          invalidatePortRead(identity.sourceSerial, tables);
        }
        return;
      }
    }
    if (sessionHelperCapture.test(body)) invalidateHelpers();
  }

  function readOutput(value: string, finished: boolean) {
    const oversized = value.length > fortiDiscoveryMaxLength;
    const sizeError = 'Kết quả vượt 200.000 ký tự. Chỉ dán các lệnh show liên quan.';
    const capture = readDiscoveryCapture(oversized ? value.slice(0, fortiDiscoveryMaxLength) : value,
      destination, fortiDiscoveryMaxLength, observed, primary, 'show');
    if ('error' in capture) {
      if (primary && finished) resetEvidence();
      else if ('changedTarget' in capture && capture.changedTarget) markTargetChanged();
      else if ('checkedPrefix' in capture && capture.checkedPrefix && observed?.sourceSerial === capture.checkedPrefix.identity.sourceSerial) {
        invalidateFailedShow(capture.checkedPrefix.body, capture.checkedPrefix.identity);
      }
      if (finished) setError(oversized ? sizeError : capture.error);
      setStatus('');
      return;
    }
    if (oversized) {
      if (primary) resetEvidence();
      else if (!observed?.sourceSerial || capture.identity?.sourceSerial === observed.sourceSerial) {
        invalidateFailedShow(capture.body, capture.identity);
      }
      setError(sizeError);
      return;
    }
    if (capture.identity && conflictingFortiHost(observed, capture.identity, primary ? undefined : destination.hostname)) {
      setError('Prompt của kết quả vừa dán khác thiết bị đã đọc. Chạy lại trên đúng FortiGate đích rồi dán kết quả.');
      setStatus('');
      return;
    }
    const result = readFortiDiscovery(capture.body, { primaryHost: primary?.name, standaloneHost: primary ? undefined : capture.identity?.sourceHost,
      allowEmptyFortiLink: 'bounded', requestedFortiLinkPorts: fortilinkTargets });
    if (result.error !== undefined) {
      if (finished || capture.identity) invalidateFailedShow(capture.body, capture.identity);
      if (finished) setError(result.error);
      setStatus('');
      return;
    }
    const checked = { ...result, ...capture.identity };
    if (conflictingFortiHost(observed, checked, primary ? undefined : destination.hostname)) {
      setError('Prompt của kết quả vừa dán khác thiết bị đã đọc. Chạy lại trên đúng FortiGate đích rồi dán kết quả.');
      setStatus('');
      return;
    }
    const replacementIssue = (!primary || observed?.sourceChanged) && fortiReplacementIssue(observed, checked);
    if (replacementIssue) {
      setError(replacementIssue);
      setStatus('');
      return;
    }
    replaceEvidence(checked);
    if (finished) setPaste('');
    setError('');
    setStatus('Đã đọc và cập nhật các bảng có trong kết quả show.');
  }

  function editPaste(value: string, bulk: boolean) {
    setStatus('');
    setPaste(bulk ? '' : value);
    setError('');
    if (!value.trim()) return;
    // A prompt can also start the next command while someone is still typing.
    // Keep that text editable and let the parser decide when the capture is valid.
    if (bulk || endsConsoleBlock(value) || (observed?.sourceSerial && value.includes('\n'))) readOutput(value, bulk);
  }

  const clientAction = memberAddresses && !memberAddresses.blockers.length && !memberAddresses.incompleteDhcpPorts.length &&
    memberAddresses.observedDhcpPorts.length > 0 && !dhcpClientSelected && <button type="button" className="button secondary" onClick={() => {
      focusCleanup.current = true;
      applyDhcpClients();
      setStatus('Đã điền các cổng DHCP client vào phần dọn cấu hình xuất xưởng.');
    }}>Chọn dọn DHCP client theo kết quả show</button>;
  const lanAction = canApplyLan && <button type="button" className="button secondary" onClick={() => {
    applyLan(lanPlans.map(({ entry }) => entry), deleteLan);
    setStatus(deleteLan ? 'Đã chọn dọn LAN switch theo kết quả show. Rà phụ thuộc và xác nhận trong mục Dọn cấu hình xuất xưởng.'
      : 'Đã điền membership LAN. Kiểm tra các switch và xác nhận trước khi xuất.');
  }}>{deleteLan ? 'Chọn dọn các LAN switch theo kết quả show' : lanPlans.length === 1
    ? `Điền member cho ${lanPlans[0].entry.name}` : 'Điền member cho các LAN switch'}</button>;
  const linkAction = !unsupportedFortilink && fortilink?.canApply && <button type="button" className="button secondary" onClick={() => {
    applyFortilink([...fortilink.members], deleteFortilink ? 'delete' : 'release', deleteFortilink && fortilink.disableNtp);
    setStatus(deleteFortilink ? 'Đã chọn dọn FortiLink. Rà phụ thuộc và xác nhận trong mục Giải phóng cổng FortiLink.'
      : 'Đã điền member FortiLink. Xác nhận FortiLink chưa sử dụng trước khi xuất.');
  }}>{deleteFortilink ? 'Chọn dọn FortiLink xuất xưởng' : 'Chọn tháo member FortiLink'}</button>;

  function dhcpAction(id: string) {
    return <button key={id} type="button" className="button secondary" onClick={() => {
      addDhcp(id);
      setStatus(`Đã chọn DHCP server ${id}. Kiểm tra tham chiếu và xác nhận trước khi xuất.`);
    }}>Chọn DHCP server {id} để dọn</button>;
  }

  return <details className="catalog forti-discovery" id="forti-discovery">
    <summary>Điền từ kết quả show của FortiGate</summary>
    <p>Chạy nhóm lệnh qua cùng một console. Dán từ dòng lệnh đầu có hostname đến dấu nhắc <code>#</code> sau lệnh cuối. Che thông tin nhạy cảm trước khi dán.</p>
    {!primary && <p>Giữ <code>Version</code>, <code>Hostname</code> và <code>Serial-Number</code> để wizard đối chiếu thiết bị. Nếu lệnh show báo lỗi, giữ nhóm lệnh nhận diện và các khối show chạy thành công. Dán <code>refcnt</code> vào ô riêng.</p>}
    <ReadonlyCommands commands={[...identityCommands, ...fortiCleanupShowCommands,
      ...(readManagedSwitches ? [fortiManagedSwitchCommand] : []), ...(rereadHelpers ? helperCommands : [])]} />
    <div className="field">
      <label htmlFor="field-fortiDiscovery">Kết quả show</label>
      <textarea ref={pasteField} id="field-fortiDiscovery" value={paste} rows={5} spellCheck={false} autoComplete="off"
        aria-invalid={Boolean(error)} aria-describedby={error ? 'discovery-read-error' : undefined}
        onChange={(event) => editPaste(event.target.value, event.target.value.length > fortiDiscoveryMaxLength || bulkConsoleInput(event, paste))}
        onBlur={() => {
          if (paste.trim() && !error) {
            if (status) setPaste('');
            else readOutput(paste, true);
          }
        }} />
    </div>
    <div className="discovery-actions">
      {observed && <button type="button" className="button secondary" onClick={() => {
        resetEvidence({ allowDifferentSource: true });
        setPaste('');
        setError('');
        setStatus(observed.sourceChanged
          ? 'Đã bỏ liên kết với thiết bị trước đó. Dán lại thông tin nhận diện và các bảng show của FortiGate đích.'
          : 'Đã xóa dữ liệu show và đặt lại xác nhận. Dán lại kết quả của FortiGate đích.');
        pasteField.current?.focus();
      }}>Xóa kết quả show đã đọc</button>}
    </div>
    {error && <p className="notice discovery-read-error" id="discovery-read-error" role="alert">{error}</p>}
    <p role="status" className="discovery-status">{status}</p>
    {observed && (!primary || observed.sourceChanged) && <p className="field-hint" role="status">
      {observed.sourceChanged ? 'Dữ liệu thiết bị cần đối chiếu lại. Dán kết quả nhận diện và các bảng show được yêu cầu để cập nhật CLI.'
        : observed.sourceSerial ? <>Khớp dữ liệu CLI · <code>{observed.sourceHost}</code> · Serial <code>{observed.sourceSerial}</code></>
          : 'Chưa đối chiếu serial. Dán get system status cùng kết quả show để gắn dữ liệu với đúng FortiGate.'}
    </p>}
    {observed && !observed.sourceChanged && <div className="discovery-results">
      {showBulk && <section className="discovery-operation discovery-plan" id="forti-port-cleanup" tabIndex={-1} aria-labelledby="forti-port-cleanup-title">
        <h3 id="forti-port-cleanup-title">Thao tác dọn theo cổng đã chọn</h3>
        {primary && <p>Phương án từ Primary <strong>{primary.name}</strong>.</p>}
        {eligibleLan.map(({ entry, release, retain }) => <p key={entry.name}>
          <strong>{entry.name}</strong> {retain.length
            ? <>· Tháo <code>{release.join(', ')}</code> · giữ <code>{retain.join(', ')}</code>.</>
            : <>· Xóa cả switch để giải phóng <code>{release.join(', ')}</code>.</>}
        </p>)}
        {bulk.fortilink && <p><strong>FortiLink</strong> {bulk.fortilink.autoDelete
          ? <>· Xóa FortiLink để giải phóng <code>{bulk.fortilink.release.join(', ')}</code>{bulk.fortilink.disableNtp ? ' và tắt NTP server dành riêng cho FortiLink' : ''}.</>
          : <>· Tháo <code>{bulk.fortilink.release.join(', ')}</code> · giữ <code>{bulk.fortilink.retain.join(', ')}</code>.</>}</p>}
        {bulk.dhcpClients.length > 0 && <p><strong>DHCP client</strong> · Bỏ trên <code>{bulk.dhcpClients.join(', ')}</code>.</p>}
        {(bulk.dhcpServers.length > 0 || bulkLanDhcp.length > 0 || bulkLinkDhcp.length > 0) && <p><strong>DHCP server</strong> · Xóa <code>
          {[...bulk.dhcpServers, ...bulkLanDhcp, ...bulkLinkDhcp].map(({ id, interface: name }) => `${id} → ${name}`).join(', ')}
        </code>.</p>}
        {cleanupPreviewAvailable && <p role="status">CLI dọn mặc định đã cập nhật trong Xem trước. Nạp khối dọn trước CLI Interfaces.</p>}
        {isPortCleanupSelected ? <p>Rà soát các mục đã chọn và xác nhận trước khi tải tệp.</p>
          : <button type="button" className="button secondary" onClick={() => {
            applyPortCleanup?.();
            setStatus('');
          }}>{cleanupPreviewAvailable ? 'Rà soát để tải tệp' : 'Chuẩn bị dọn cho các cổng đã chọn'}</button>}
        {Boolean(eligibleLan.length || bulk.fortilink || bulkDhcpIds.size || (bulk.dhcpClients.length && clientAction)) &&
          <details className="catalog discovery-individual">
            <summary>Chọn từng thao tác dọn</summary>
            <div className="discovery-individual-actions">
              {eligibleLan.length > 0 && lanAction}
              {bulk.fortilink && linkAction}
              {bulk.dhcpClients.length > 0 && clientAction}
              {bulk.dhcpServers.map(({ id }) => dhcpAction(id))}
            </div>
          </details>}
      </section>}
      {!primary && protectedDhcp.length > 0 && <div className="discovery-operation">
        <h3>DHCP trên interface còn dùng</h3>
        <p><code>{protectedDhcp.map(({ id, interface: name }) => `${id} → ${name}`).join(', ')}</code></p>
      </div>}
      {memberAddresses && (memberAddresses.observedDhcpPorts.length > 0 || memberAddresses.readyPorts.length > 0 ||
        memberAddresses.incompleteDhcpPorts.length > 0 || memberAddresses.blockers.length > 0) && <div className="discovery-operation">
        <h3>Chế độ IP của cổng LACP</h3>
        {memberAddresses.observedDhcpPorts.length > 0 && <p><code>{memberAddresses.observedDhcpPorts.join(', ')}</code> · DHCP client cần dọn trước khi tạo LACP.</p>}
        {memberAddresses.readyPorts.length > 0 && <p><code>{memberAddresses.readyPorts.join(', ')}</code> · static, chưa thấy IP hoặc DHCP relay trong kết quả show.</p>}
        {memberAddresses.blockers.map(({ name, reasons }) => <p className="discovery-followup" key={name}>
          <code>{name}</code> · {reasons.join(', ')}. Xử lý qua console rồi đọc lại cổng này.
        </p>)}
        {memberAddresses.incompleteDhcpPorts.length > 0 && <p className="discovery-followup">
          Đọc đầy đủ <code>show system interface</code> hoặc kết quả từng cổng <code>{memberAddresses.incompleteDhcpPorts.join(', ')}</code> để kiểm tra cổng DHCP.
        </p>}
        {memberAddresses.observedDhcpPorts.length > 0 && dhcpClientSelected &&
          <p>Đã chọn xử lý DHCP client theo kết quả show. Rà lại trước khi xác nhận tệp dọn.</p>}
        {(!showBulk || !bulk.dhcpClients.length) && clientAction}
      </div>}
      {unsupportedFortilink && <p className="discovery-followup">FortiLink có cổng cần dùng ngoài phạm vi dọn tự động. Xử lý membership qua console rồi dán lại bảng <code>show system interface</code>.</p>}
      {blockers.filter(({ name }) => name !== 'fortilink').map(({ name, members }, index) =>
        <p className="discovery-followup" key={`${name}-${index}`}><code>{name}</code> đang giữ cổng <code>{members.join(', ')}</code> ngoài phạm vi dọn tự động. Xử lý membership qua console rồi dán lại bảng đã đọc.</p>)}
      {lanPlans.filter(({ entry }) => !showBulk || !bulk.lan.includes(entry)).map(({ entry, release, retain, verified, usedByNtp, children, dhcpRefConflict, typeConflict }) => <div key={`${entry.type}/${entry.name}`} className="discovery-operation">
        <h3><code>{entry.name}</code> · {entry.type === 'hardware' ? 'Hardware switch' : 'Software switch'}</h3>
        {retain.length > 0 ? <p>Tháo <code>{release.join(', ')}</code> · giữ <code>{retain.join(', ')}</code>.</p>
          : <><p>Thiết kế dùng hết member <code>{release.join(', ')}</code>. Phương án sẽ xóa cả switch.</p>
            <DhcpDependencies rows={observedDhcpForDeletion(observed, [entry.name])} read={hasDhcpTable} /></>}
        {!verified && <p className="discovery-followup">Có member chưa khớp danh mục model. Đối chiếu danh sách cổng qua console.</p>}
        {typeConflict && <p className="discovery-followup">Loại interface chưa khớp bảng LAN. Đọc lại <code>show system interface</code> và hai bảng membership.</p>}
        {usedByNtp && <p className="discovery-followup">
          NTP đang tham chiếu switch này. Xử lý liên kết NTP qua console rồi dán lại <code>show system ntp</code>.</p>}
        {dhcpRefConflict && <p className="discovery-followup">Bảng DHCP và <code>refcnt</code> của <code>{entry.name}</code> không khớp. Đọc lại hai kết quả từ cùng console.</p>}
        {children.length > 0 && <p className="discovery-followup">Interface phụ thuộc · <code>{children.join(', ')}</code>.
          Xử lý qua console rồi dán lại <code>show system interface</code>.</p>}
      </div>)}
      {(deleteLan || (primary && lanPlans.length > 0)) && !observed.hasBothLanTables && <p className="discovery-followup">
        Đọc đủ <code>show system virtual-switch</code> và <code>show system switch-interface</code> để đối chiếu membership LAN.</p>}
      {deleteLan && !hasDhcpTable && <p className="discovery-followup">
        Dán <code>show system dhcp server</code> để xác định các DHCP server gắn với LAN switch sẽ xóa.</p>}
      {deleteLan && (!observed.hasFullInterfaceTable || !observed.ntp) && <p className="discovery-followup">
        Đọc đủ <code>show system interface</code> và <code>show system ntp</code> để wizard kiểm tra phụ thuộc trước khi tự sinh CLI xóa switch.</p>}
      {lanPlans.some(({ entry, retain }) => !retain.length && !observed.references?.[`interface/${entry.name}`]) && <p className="discovery-followup">
        Đọc <code>refcnt</code> của switch sẽ xóa trong mục Kiểm tra tham chiếu bên dưới. Wizard tự sinh CLI khi bảng DHCP khớp và các tham chiếu còn lại đã được xử lý.</p>}
      {(!showBulk || !eligibleLan.length) && lanAction && <div>{lanAction}</div>}
      {!unsupportedFortilink && fortilink && (!showBulk || !bulk.fortilink) && <div className="discovery-operation">
        <h3><code>fortilink</code></h3>
        {deleteFortilink ? <>
          <p>Thiết kế dùng hết member <code>{fortilink.release.join(', ')}</code>. Giải phóng các cổng này bằng cách xóa interface FortiLink.</p>
          {observed.hasManagedFortiSwitches === undefined && <p className="discovery-followup">
            Dán toàn bộ <code>{fortiManagedSwitchCommand}</code> để wizard kiểm tra FortiSwitch đã khai báo và tự cập nhật CLI.</p>}
          {fortilink.hasCustomAccess && <p className="discovery-followup">FortiLink đang bật quyền truy cập ngoài mặc định. Kiểm tra đường quản trị rồi đọc lại bảng interface.</p>}
          <DhcpDependencies rows={observedDhcpForDeletion(observed, ['fortilink'])} read={hasDhcpTable} />
          {!hasDhcpTable && <p className="discovery-followup">Dán <code>show system dhcp server</code> để xác định DHCP server của FortiLink.</p>}
          {fortilink.ntpCleanup === 'unknown' && <p className="discovery-followup">Dán <code>show system ntp</code> để kiểm tra phụ thuộc NTP.</p>}
          {fortilink.disableNtp && <p>FortiLink là cổng phục vụ NTP duy nhất. Phương án sẽ gỡ cổng và tắt NTP server.</p>}
          {fortilink.children.length > 0 && <p className="discovery-followup">Interface phụ thuộc · <code>{fortilink.children.join(', ')}</code>.
            Xử lý qua console rồi dán lại <code>show system interface</code>.</p>}
          {fortilink.ntpCleanup === 'manual' && <p className="discovery-followup">
            {ntpUsesFortilinkForClient ? 'NTP client đang dùng FortiLink làm đường ra.'
              : ntpAlsoListensElsewhere ? 'NTP server đang lắng nghe trên FortiLink và các cổng khác.'
                : 'NTP server đang bật, danh sách cổng lắng nghe chưa rõ.'}
            {' '}Xử lý qua console rồi dán lại <code>show system ntp</code>.
          </p>}
        </> : <>
          <p>Tháo <code>{fortilink.release.join(', ')}</code> · giữ <code>{fortilink.retain.join(', ')}</code>.</p>
          {fortilink.minLinks !== undefined && fortilink.retain.length < fortilink.minLinks && <p className="discovery-followup">
            FortiLink cần ít nhất {fortilink.minLinks} member theo <code>min-links</code>. Thiết kế giữ {fortilink.retain.length} member.
            {' '}Giữ thêm cổng hoặc điều chỉnh <code>min-links</code> qua console rồi đọc lại <code>show system interface fortilink</code>.
          </p>}
        </>}
        {observed.hasManagedFortiSwitches === true
          ? <p className="discovery-followup">FortiGate còn FortiSwitch đã khai báo. Giữ FortiLink và chọn cổng khác.</p>
          : linkAction}
      </div>}
      {!primary && lacpMembers.length > 0 && !hasDhcpTable && !deleteLan && !deleteFortilink &&
        <p className="discovery-followup">Dán toàn bộ <code>show system dhcp server</code> để xác định DHCP server gắn với cổng LACP.</p>}
      {dhcp.filter(({ id }) => !bulkDhcpIds.has(id)).map(({ id, interface: name }) => <div key={id} className="discovery-operation">
        <h3>DHCP server <code>{id}</code> · interface <code>{name}</code></h3>
        {(lanPlans.some(({ entry, retain }) => entry.name === name && retain.length > 0) || (name === 'fortilink' && !deleteFortilink)) &&
          <p>Giữ DHCP nếu các cổng còn lại trên interface vẫn cần cấp IP.</p>}
        {hasDhcpTable && dhcpAction(id)}
      </div>)}
      {targets.length > 0 && !lanPlans.length && !fortilink && !blockers.length && !dhcp.length &&
        !memberAddresses?.observedDhcpPorts.length && !memberAddresses?.incompleteDhcpPorts.length && !memberAddresses?.blockers.length &&
        <p>Các bảng đã đọc chưa cho thấy cổng đã chọn thuộc switch, FortiLink hoặc có DHCP server.</p>}
    </div>}
    <SessionHelperChoices rows={observed?.sourceChanged ? undefined : observed?.sessionHelpers} selected={selectedHelpers} choose={chooseHelper} primaryHost={primary?.name}
      identityCommands={identityCommands} />
    {refTargets.length > 0 && !observed?.sourceChanged && <CleanupReferences destination={destination} evidence={observed} targets={refTargets} selected={selectedReferences} primary={primary}
      activeTargets={activeRefTargets} lacpMembers={memberRefTargets} onRead={applyReferences} onInvalid={invalidateReferences} onSelect={selectReference}
      onTargetChanged={markTargetChanged} />}
  </details>;
}
