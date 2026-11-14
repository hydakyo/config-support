import type { FactoryCleanupInput, Issue, ObservedDhcp } from './model';

export const initialCleanup: FactoryCleanupInput = {
  confirmed: false,
  lanMode: 'check',
  lanName: 'lan',
  lanMembers: '',
  dhcpIds: '',
  policyIds: '',
  addressNames: '',
  helperIds: '',
  clearZtp: false,
};

const objectFields = [
  { name: 'policyIds', label: 'ID firewall policy', command: 'show firewall policy' },
  { name: 'dhcpIds', label: 'ID DHCP server', command: 'show system dhcp server' },
  { name: 'addressNames', label: 'Tên firewall address (lan hoặc internal)', command: 'show firewall address' },
  { name: 'helperIds', label: 'ID session helper', command: 'show system session-helper' },
] as const;

export default function FactoryCleanup({
  input, lanPorts, ztpPorts, checkDhcpPorts, usedPhysicalPorts, issues, plannedDhcp, update,
}: {
  input: FactoryCleanupInput | undefined;
  lanPorts: string[];
  ztpPorts: string[];
  checkDhcpPorts: string[];
  usedPhysicalPorts: string[];
  issues: Issue[];
  plannedDhcp: ObservedDhcp[];
  update: (input: FactoryCleanupInput | undefined) => void;
}) {
  const value = input ?? initialCleanup;
  const errors = issues.filter(({ path, severity }) =>
    severity === 'error' && (path === 'factory' || path.startsWith('factory.')),
  );
  const showForm = Boolean(input) || lanPorts.length > 0 || ztpPorts.length > 0 || checkDhcpPorts.length > 0;
  const editingLan = value.lanMode === 'release' || value.lanMode === 'delete';
  const checkedDhcp = value.dhcpClientPorts && value.dhcpClientPorts !== 'none' ? value.dhcpClientPorts.split(' ') : [];
  const hasChanges = editingLan || value.lanMode === 'observed' || value.clearZtp || checkedDhcp.length > 0 ||
    objectFields.some(({ name }) => Boolean(value[name].trim()));

  function edit(patch: Partial<FactoryCleanupInput>) {
    update({ ...value, ...patch, confirmed: false });
  }

  function errorAttributes(name: keyof FactoryCleanupInput) {
    return {
      'aria-invalid': errors.some(({ path }) => path === `factory.${name}`),
      'aria-describedby': errors.length ? 'factory-errors' : undefined,
    };
  }

  return (
    <fieldset id="field-factory" tabIndex={-1} className="network-row baseline-services">
      <legend>Dọn cấu hình xuất xưởng</legend>
      {plannedDhcp.length > 0 && <p className="field-hint">
        DHCP server sẽ dọn theo interface sắp xóa · {plannedDhcp.map(({ id, interface: name }) => <span key={id}><code>{id} → {name}</code>{' '}</span>)}
      </p>}
      {lanPorts.length > 0 && (
        <p className="field-hint">
          Cổng cần dùng: <strong>{lanPorts.join(', ')}</strong>. Kiểm tra bằng <code>show system virtual-switch</code> và <code>show system switch-interface</code>.
        </p>
      )}
      {showForm ? (
        <>
          <div className="form-grid">
            <div className="field full-width">
              <label htmlFor="field-factory.lanMode">Xử lý LAN switch mặc định</label>
              <select id="field-factory.lanMode" value={value.lanMode} {...errorAttributes('lanMode')}
                onChange={(event) => edit({ lanMode: event.target.value as FactoryCleanupInput['lanMode'] })}>
                <option value="check">{lanPorts.length ? 'Chưa kiểm tra membership' : 'Giữ LAN switch'}</option>
                {lanPorts.length > 0 && <option value="free">Các cổng cần dùng đã trống</option>}
                {value.observedLan?.length && <option value="observed">{value.removeEmptySwitches ? 'Dọn LAN switch theo kết quả show' : 'Tháo member theo kết quả show'}</option>}
                {usedPhysicalPorts.length > 0 && <option value="release">Chỉ tháo các member cần dùng</option>}
                <option value="delete">Xóa toàn bộ LAN switch đã xác nhận</option>
              </select>
            </div>
            {value.lanMode === 'observed' && value.observedLan?.map(({ name, type, members }) => {
              const keep = members.filter((port) => !usedPhysicalPorts.includes(port));
              return <p className="field-hint full-width" key={name}><strong>{name}</strong> · {type === 'hardware' ? 'Hardware switch' : 'Software switch'}
                {value.removeEmptySwitches && !keep.length ? ` · Xóa switch để giải phóng ${members.join(', ')}.`
                  : ` · Tháo ${members.filter((port) => usedPhysicalPorts.includes(port)).join(', ')} · Giữ ${keep.join(', ')}.`}</p>;
            })}
            {editingLan && (
              <>
                <div className="field full-width">
                  <label htmlFor="field-factory.lanType">Loại LAN switch</label>
                  <select id="field-factory.lanType" value={value.lanType ?? 'hardware'} {...errorAttributes('lanType')}
                    onChange={(event) => edit({ lanType: event.target.value === 'software' ? 'software' : 'hardware' })}>
                    <option value="hardware">Hardware switch · system virtual-switch</option>
                    <option value="software">Software switch · system switch-interface</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="field-factory.lanName">Tên LAN switch</label>
                  <select id="field-factory.lanName" value={value.lanName} {...errorAttributes('lanName')}
                    onChange={(event) => edit({ lanName: event.target.value })}>
                    <option value="lan">lan</option>
                    <option value="internal">internal</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="field-factory.lanMembers">Toàn bộ member hiện tại của LAN switch</label>
                  <input id="field-factory.lanMembers" value={value.lanMembers} {...errorAttributes('lanMembers')}
                    spellCheck={false} autoComplete="off" placeholder="Ví dụ port3 port4 port5"
                    onChange={(event) => edit({ lanMembers: event.target.value })} />
                  <p className="field-hint">
                    Nhập tên cổng từ <code>{value.lanType === 'software' ? 'set member' : 'config port'}</code>, cách nhau bằng khoảng trắng.
                    Khi tháo member, switch giữ lại các cổng ngoài thiết kế.
                  </p>
                </div>
              </>
            )}
            {ztpPorts.length > 0 && (
              <div className="full-width">
                <label>
                  <input id="field-factory.clearZtp" type="checkbox" checked={value.clearZtp} {...errorAttributes('clearZtp')}
                    onChange={(event) => edit({ clearZtp: event.target.checked })} />
                  Bỏ DHCP client xuất xưởng trên {ztpPorts.join(', ')}
                </label>
                <p className="field-hint">Bỏ IP và tuyến học qua DHCP. Dùng console và xác nhận các cổng này không còn là đường quản trị hoặc uplink thiết lập. DHCP server được chọn riêng bên dưới.</p>
              </div>
            )}
            {checkDhcpPorts.length > 0 && (
              <fieldset className="member-picker full-width">
                <legend>Kiểm tra DHCP client trước khi tạo LACP</legend>
                <label>
                  <input id="field-factory.dhcpClientPorts" type="checkbox" checked={Boolean(value.dhcpClientPorts)} {...errorAttributes('dhcpClientPorts')}
                    onChange={(event) => edit({ dhcpClientPorts: event.target.checked ? 'none' : undefined })} />
                  Đã kiểm tra chế độ IP của {checkDhcpPorts.join(', ')}
                </label>
                <p className="field-hint">Dùng <code>show system interface</code>. Đánh dấu từng cổng có <code>set mode dhcp</code> để wizard bỏ DHCP client trước khi tạo LACP.</p>
                {value.dhcpClientPorts && checkDhcpPorts.map((port) => (
                  <label key={port}>
                    <input type="checkbox" checked={checkedDhcp.includes(port)}
                      onChange={(event) => {
                        const ports = event.target.checked ? [...checkedDhcp, port] : checkedDhcp.filter((name) => name !== port);
                        edit({ dhcpClientPorts: ports.join(' ') || 'none' });
                      }} />
                    {port} đang dùng DHCP client
                  </label>
                ))}
              </fieldset>
            )}
            {objectFields.map(({ name, label, command }) => (
              <div className="field" key={name}>
                <label htmlFor={`field-factory.${name}`}>{label}</label>
                <input id={`field-factory.${name}`} value={value[name]} {...errorAttributes(name)}
                  spellCheck={false} autoComplete="off" onChange={(event) => edit({ [name]: event.target.value })} />
                <p className="field-hint"><code>{command}</code></p>
              </div>
            ))}
            <p className="field-hint full-width">Để trống mục muốn giữ. Nhập các ID hoặc tên đã kiểm tra, cách nhau bằng khoảng trắng. Với session helper, đối chiếu cả tên, protocol và port.</p>
            {hasChanges && (
              <div className="full-width">
                <label>
                  <input id="field-factory.confirmed" type="checkbox" checked={value.confirmed} {...errorAttributes('confirmed')}
                    onChange={(event) => update({ ...value, confirmed: event.target.checked })} />
                  Tôi đã xác nhận đây là thiết bị mới, có console và bản sao lưu, và đã kiểm tra đúng đối tượng cùng các tham chiếu.
                </label>
                {(value.lanMode === 'delete' || value.lanMode === 'observed' && value.removeEmptySwitches) && (
                  <p className="field-hint">
                    Xóa switch sẽ giải phóng mọi member và có thể mất truy cập qua LAN.
                    Kiểm tra phụ thuộc bằng <code>diagnose sys cmdb refcnt show system.interface.name {value.lanName}</code>.
                    Nếu FortiGate tự tạo address object theo subnet, kiểm tra tùy chọn này trước khi xóa.
                  </p>
                )}
              </div>
            )}
          </div>
          {input && !value.unresolvedLan && !value.observedLan?.length && !lanPorts.length && !ztpPorts.length && !checkDhcpPorts.length && (
            <button type="button" className="button secondary add" onClick={() => update(undefined)}>Bỏ cấu hình dọn mặc định</button>
          )}
        </>
      ) : (
        <button type="button" className="button secondary" onClick={() => update(initialCleanup)}>Chọn đối tượng cần dọn</button>
      )}
      {errors.length > 0 && (
        <ul className="issues" id="factory-errors" aria-label="Lỗi cấu hình dọn mặc định">
          {errors.map(({ path, message }) => <li className="error" key={`${path}:${message}`}>{message}</li>)}
        </ul>
      )}
    </fieldset>
  );
}
