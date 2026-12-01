import { useId, useRef, useState } from 'react';
import { detectDevice, deviceTarget, sameDeviceTarget, type DeviceDetection } from './deviceIdentity';
import type { DeviceCatalogEntry, DeviceInput } from './model';
import ReadonlyCommands from './ReadonlyCommands';

const guides = [
  { label: 'Cisco IOS, IOS XE và NX-OS', systems: ['IOS', 'IOS XE', 'NX-OS'], commands: ['show version'] },
  { label: 'Cisco ASA', systems: ['Cisco ASA'], commands: ['show version'],
    note: 'Giữ các dòng Software Version, Device Manager Version và Hardware của console ASA.' },
  { label: 'Cisco Catalyst 1200/1300/1300X', systems: ['Catalyst 1200/1300'], commands: ['show version', 'show inventory'] },
  { label: 'FortiGate', systems: ['FortiOS'], commands: ['get system status'], note: 'Với FG-90G/91G, dán thêm kết quả get hardware status.' },
  { label: 'FortiSwitch', systems: ['FortiSwitchOS'], commands: ['get system status'] },
  { label: 'Palo Alto PAN-OS', systems: ['PAN-OS'], commands: ['show system info'] },
  { label: 'Check Point Gaia', systems: ['Gaia'], commands: ['show version all', 'show asset system'],
    note: 'Dán từ cùng console Gaia Clish. Giữ các dòng Product version, OS build và Platform.' },
  { label: 'Aruba AOS-CX', systems: ['AOS-CX'], commands: ['show system'] },
  { label: 'Aruba AOS-Switch', systems: ['AOS-Switch'], commands: ['show version', 'show system memory'] },
  { label: 'HPE Comware', systems: ['Comware 7'], commands: ['display version'], note: 'Dán thêm display device manuinfo nếu display version thiếu mã SKU.' },
  { label: 'Huawei CloudEngine VRP', systems: ['VRP'], commands: ['display version'],
    note: 'Giữ dòng phiên bản S5700 và dòng uptime của chassis slot 1 để wizard nhận đúng SKU.' },
  { label: 'Juniper Junos và Arista EOS', systems: ['Junos OS', 'EOS'], commands: ['show version'] },
  { label: 'Juniper SRX', systems: ['Junos OS SRX'], commands: ['show version'],
    note: 'Giữ các dòng Model và Junos. Wizard hiển thị số build đọc được trên thiết bị.' },
  { label: 'Cisco MDS NX-OS', systems: ['MDS NX-OS'], commands: ['show version', 'show inventory'],
    note: 'Dán cả hai lệnh để đối chiếu phiên bản đang chạy và PID chassis.' },
  { label: 'Brocade, Dell, HPE và IBM · Fabric OS', systems: ['Fabric OS'], commands: ['version', 'switchshow'],
    note: 'Đối chiếu hãng và model trên nhãn switch. Các bản OEM có thể dùng chung mã switchType.' },
];

type Props = {
  device: DeviceInput;
  os?: string;
} & ({ choose: (entry: DeviceCatalogEntry, onApplied: () => void) => void; fabric?: never } |
  { choose?: never; fabric: 'A' | 'B' });

export default function DeviceIdentityForm({ device, os, choose, fabric }: Props) {
  const id = useId();
  const [guideIndex, setGuideIndex] = useState<number>();
  const [raw, setRaw] = useState('');
  const [result, setResult] = useState<DeviceDetection>();
  const [option, setOption] = useState('');
  const [status, setStatus] = useState('');
  const commandIndex = guideIndex ?? Math.max(0, guides.findIndex(({ systems }) => systems.some((system) => system === os)));
  const guide = guides[commandIndex];
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const output = useRef<HTMLTextAreaElement>(null);
  const detection = result && 'identity' in result ? result : undefined;
  const issue = result && 'error' in result ? result.error : detection?.reason;
  const chooseProfile = !!detection && (detection.needsPlatform || detection.matches.length > 1);
  const candidate = detection?.matches[chooseProfile ? (option === '' ? -1 : Number(option)) : 0];
  const target = candidate && deviceTarget(candidate);
  const alreadySelected = !!target && sameDeviceTarget(device, target);

  function read(value: string, pasted = false) {
    const detected = value.trim() ? detectDevice(value) : undefined;
    setResult(detected);
    // Clear a recognized paste immediately. Typed text can still acquire a scope
    // restriction or a different build as the engineer completes the transcript.
    setRaw(pasted && detected && 'identity' in detected && !detected.reason ? '' : value);
    setOption('');
    setStatus('');
  }

  function apply() {
    if (!choose || !candidate) return;
    choose(candidate, () => {
      setRaw('');
      setResult(undefined);
      setOption('');
      setGuideIndex(undefined);
      setStatus(`Đã chọn ${candidate.model} · ${candidate.version}.`);
      if (details.current) details.current.open = false;
      summary.current?.focus();
    });
  }

  return <div className="device-identity">
    <details className="catalog" ref={details}>
      <summary ref={summary}>{fabric ? `Đối chiếu model và firmware fabric ${fabric}` : 'Nhận diện thiết bị từ CLI'}</summary>
      <div className="switch-form">
        {!fabric && <div className="field">
          <label htmlFor={`${id}-commands`}>Lệnh nhận diện theo hệ điều hành</label>
          <select id={`${id}-commands`} value={commandIndex} onChange={(event) => setGuideIndex(Number(event.target.value))}>
            {guides.map(({ label }, index) => <option key={label} value={index}>{label}</option>)}
          </select>
        </div>}
        <ReadonlyCommands commands={guide.commands} />
        {guide.note && <p>{guide.note}</p>}
        <div className="field identity-field">
          <label htmlFor={`${id}-output`}>Kết quả lệnh nhận diện</label>
          <textarea id={`${id}-output`} ref={output} className="cli-editor" rows={4} spellCheck={false} autoComplete="off" value={raw}
            aria-invalid={Boolean(issue) || undefined} aria-describedby={issue ? `${id}-hint ${id}-issue` : `${id}-hint`}
            onChange={(event) => {
              const { inputType } = event.nativeEvent as InputEvent;
              read(event.target.value, inputType === 'insertFromPaste' || inputType === 'insertFromDrop');
            }} onBlur={() => { if (raw && detection && !issue) setRaw(''); }} />
          <p id={`${id}-hint`} className="field-hint">{fabric
            ? `Dán kết quả từ console switch fabric ${fabric}. Có thể bỏ serial, MAC và địa chỉ IP.`
            : 'Dán kết quả từ một thiết bị. Có thể bỏ serial, MAC và địa chỉ IP.'}</p>
        </div>
        {(raw || result) && <div className="discovery-actions">
          <button className="button secondary" type="button" onClick={() => {
            read('');
            output.current?.focus();
          }}>Xóa kết quả đã dán</button>
        </div>}
      </div>
      <div role="status" className="identity-status">
        {detection && <p>
          <strong>{detection.identity.model}</strong> · {detection.identity.os} {detection.identity.version}
          {detection.identity.build && ` · Build ${detection.identity.build}`}
          {detection.identity.observedOsBuild && ` · OS build ${detection.identity.observedOsBuild}`}
          {detection.identity.hardwareRevision && ` · ${detection.identity.hardwareRevision}`}
        </p>}
        {issue && <p id={`${id}-issue`} className="field-errors">{issue}</p>}
        {alreadySelected && <p>{fabric ? `Model và firmware fabric ${fabric} khớp profile đang chọn.` : 'Khớp với thiết bị đang chọn.'}</p>}
        {fabric && candidate && !alreadySelected && <p className="field-errors">
          Fabric {fabric} khác profile {device.model} · {device.version}. Đối chiếu nhãn switch và lựa chọn tại bước Thiết bị.
        </p>}
      </div>
      {chooseProfile && !!detection?.matches.length && <div className="field identity-field">
        <label htmlFor={`${id}-profile`}>Profile khớp trong danh mục</label>
        <select id={`${id}-profile`} value={option} onChange={(event) => setOption(event.target.value)}>
          <option value="">{detection.identity.os === 'Fabric OS' ? 'Chọn model theo nhãn switch' : 'Chọn nền tảng đã đối chiếu'}</option>
          {detection.matches.map(({ model, product }, index) => <option key={model} value={index}>{product} · {model}</option>)}
        </select>
      </div>}
      {choose && candidate && !alreadySelected && <div className="identity-field">
        <button className="button primary" type="button" onClick={apply}>Dùng thiết bị này</button>
      </div>}
    </details>
    <p className="field-hint identity-status" role="status">{status}</p>
  </div>;
}
