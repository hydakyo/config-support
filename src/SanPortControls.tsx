import { useId, useState } from 'react';
import type { DeviceCatalogEntry, Port } from './model';
import { isMds9132t, isMds9132tExpansionPort, isMdsMultiservice } from './platforms/sanMds';
import { compactPortRange, portNameMap, resolvePortSelection } from './portRange';
import ReadonlyCommands from './ReadonlyCommands';
import {
  invalidateMds9132tExpansion, mdsBoundLicenseCommands, mdsLicenseChassisConflictMessage, readMds9132tExpansion, readMdsMultiserviceLicense, readSanPortLicense,
  sanPortLicenseCommand, sanPortLicenseStates, sanPortLicenseTargetKey, type SanPortLicenseObservation,
} from './sanPortLicense';

const licenseLabels = {
  assigned: 'Đã cấp phép cho cổng',
  unassigned: 'Chưa được cấp phép',
  ineligible: 'Cổng không đủ điều kiện cấp phép',
  unknown: 'Chưa thấy trạng thái trong kết quả',
};

function selectedRanges(ports: readonly Port[], selected: ReadonlySet<string>, names: ReadonlyMap<string, string>) {
  const ranges: string[][] = [];
  let current: string[] | undefined;
  for (const { name } of ports) {
    if (!selected.has(name)) {
      current = undefined;
      continue;
    }
    if (!current) {
      current = [];
      ranges.push(current);
    }
    current.push(name);
  }
  return ranges.map((range) => compactPortRange(range, names) ?? range.join('+')).join('+');
}

type LicenseProps = {
  hostname: string;
  summaryId: string;
  observation?: SanPortLicenseObservation;
  chassisConflict: boolean;
  save: (observation?: SanPortLicenseObservation) => void;
  resetReview: () => void;
};

export default function SanPortControls({ device, inventory, value, update, ...license }: {
  device: DeviceCatalogEntry;
  inventory: readonly Port[];
  value: string;
  update?: (value: string) => void;
} & LicenseProps) {
  const names = portNameMap(inventory, false);
  const selection = value.trim() ? resolvePortSelection(value.trim(), names) : undefined;
  const invalid = typeof selection === 'string';
  const selected = typeof selection === 'object' ? selection.names : [];
  const selectedSet = new Set(selected);
  const ports = inventory.filter(({ name }) => names.has(name.toLowerCase()));
  const byMedia = new Map<string, Port[]>();
  for (const port of ports) {
    const group = byMedia.get(port.media) ?? [];
    group.push(port);
    byMedia.set(port.media, group);
  }

  function toggle(name: string, checked: boolean) {
    const next = new Set(selectedSet);
    if (checked) next.add(name);
    else next.delete(name);
    update?.(selectedRanges(ports, next, names));
  }

  return <>
    {update && <details className="catalog san-port-tool">
      <summary>Chọn cổng FC từ danh mục</summary>
      {invalid ? <p className="field-hint">Sửa dải cổng ở trên để chọn tiếp.</p> : <>
        <p className="field-hint" role="status">Đã chọn {selected.length} cổng FC.</p>
        <div className="san-port-groups">
          {[...byMedia].map(([media, group]) => (
            <fieldset key={media} className="switch-tagged">
              <legend>{media}</legend>
              <div className="san-port-options">
                {group.map((port) => <label key={port.name} className="san-port-option">
                  <input type="checkbox" checked={selectedSet.has(port.name)} aria-label={`Cổng FC ${port.name}`}
                    onChange={(event) => toggle(port.name, event.target.checked)} />
                  <span><code>{port.name}</code>
                    {device.os === 'Fabric OS' && port.label !== port.name && <small>{port.label}</small>}</span>
                </label>)}
              </div>
            </fieldset>
          ))}
        </div>
      </>}
    </details>}
    <SanPortLicenseCheck device={device} selected={selected} {...license} />
  </>;
}

function SanPortLicenseCheck({ device, selected, hostname, summaryId, observation, chassisConflict, save, resetReview }: {
  device: DeviceCatalogEntry;
  selected: string[];
} & LicenseProps) {
  const id = useId();
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string>();
  const expansion = isMds9132t(device) && selected.some(isMds9132tExpansionPort);
  const multiservice = isMdsMultiservice(device);
  const commands = expansion || multiservice ? mdsBoundLicenseCommands : [sanPortLicenseCommand(device.os)];
  const states = !multiservice || observation?.verifiedMdsMultiservice ? sanPortLicenseStates(observation, device, hostname) : undefined;
  const issue = error ?? (chassisConflict ? mdsLicenseChassisConflictMessage : undefined);
  const statuses = new Map<keyof typeof licenseLabels, string[]>();
  if (states) for (const port of selected) {
    const status = states.get(port) ?? 'unknown';
    const group = statuses.get(status) ?? [];
    group.push(port);
    statuses.set(status, group);
  }

  function read(value: string) {
    setRaw(value);
    if (!value.trim()) {
      setError(undefined);
      return;
    }
    const checked = expansion ? readMds9132tExpansion(value, device, hostname)
      : multiservice ? readMdsMultiserviceLicense(value, device, hostname) : readSanPortLicense(value, device.os, hostname);
    const names = portNameMap(device.ports, false);
    const unexpected = 'states' in checked ? [...checked.states.keys()].find((name) => names.get(name) !== name) : undefined;
    if ('error' in checked || unexpected !== undefined) {
      setError('error' in checked ? checked.error
        : `Bảng giấy phép có cổng ${unexpected} ngoài danh mục ${device.model}. Đối chiếu lại console.`);
      if (isMds9132t(device) && observation && states) save(invalidateMds9132tExpansion(observation));
      else if (multiservice && states && observation) {
        // Retain chassis identity to detect a physical replacement on the next valid read.
        save({ targetKey: observation.targetKey, chassisSerial: observation.chassisSerial, states: new Map() });
      }
      else resetReview();
      return;
    }
    save({ ...checked, targetKey: sanPortLicenseTargetKey(device, hostname) });
    setError(undefined);
    setRaw('');
  }

  return <details className="catalog san-port-tool">
    <summary id={summaryId}>Đối chiếu giấy phép cổng</summary>
    <ReadonlyCommands commands={commands} />
    <div className="switch-form">
      <div className="field">
        <label htmlFor={id}>Kết quả lệnh giấy phép FC</label>
        <textarea id={id} className="cli-editor" rows={4} spellCheck={false} autoComplete="off" value={raw}
          aria-invalid={Boolean(error) || undefined} aria-describedby={issue ? `${id}-hint ${id}-issue` : `${id}-hint`}
          onChange={(event) => read(event.target.value)} />
        <p id={`${id}-hint`} className="field-hint">{expansion
          ? 'Dán đủ ba lệnh theo thứ tự từ cùng console sau khi đặt hostname. Có thể che serial. Wizard đối chiếu PID, firmware và bảng giấy phép 32 cổng.'
          : multiservice
            ? `Dán đủ ba lệnh theo thứ tự và giữ dấu nhắc cuối. Wizard tự đối chiếu hostname, PID, firmware và giấy phép của ${device.ports.length} cổng FC. Giữ serial chassis để phát hiện dán nhầm switch giữa hai fabric.`
            : 'Dán kết quả đầy đủ, gồm dòng lệnh và dấu nhắc cuối sau khi đặt hostname của fabric. Wizard so giấy phép theo từng cổng đã chọn.'}</p>
      </div>
      {(states || error) && <div className="switch-form-actions">
        <button type="button" className="button secondary" onClick={() => {
          if (observation) save();
          setError(undefined);
          setRaw('');
        }}>Xóa kết quả</button>
      </div>}
      {issue && <p id={`${id}-issue`} role="alert" className="field-errors">{issue}</p>}
    </div>
    {states && !chassisConflict && <div role="status">
      <p className="field-hint">Theo các kết quả CLI đã đọc cho fabric này</p>
      {selected.length ? <ul className="san-license-list">{[...statuses].map(([status, ports]) => (
        <li key={status} className={status === 'ineligible' || status === 'unassigned' ? 'field-errors' : undefined}>
          <strong>{licenseLabels[status]}</strong> <code>{ports.join(', ')}</code>
        </li>
      ))}</ul> : <p className="field-hint">Đã đọc bảng. Chọn cổng FC để đối chiếu.</p>}
    </div>}
  </details>;
}
