import { useState } from 'react';
import type { DeviceCatalogEntry } from './model';
import type { SanMdsZoningMode } from './platforms/sanMds';
import ReadonlyCommands from './ReadonlyCommands';
import { readSanZoning, sanActiveZoningCommands, type SanZoningObservation } from './sanZoningObservation';

export default function SanZoningCheck({ device, hostname, vsan, mode, side, findings, save, resetReview }: {
  device: DeviceCatalogEntry;
  hostname: string;
  vsan: string;
  mode: SanMdsZoningMode;
  side: 'A' | 'B';
  findings?: readonly string[];
  save: (observation?: SanZoningObservation) => void;
  resetReview: () => void;
}) {
  const [raw, setRaw] = useState('');
  const [error, setError] = useState('');
  const commands = sanActiveZoningCommands(device.os, vsan);
  const id = `field-platform.sanZoningReadback${side}`;

  function read(value: string) {
    setRaw(value);
    if (!value.trim()) {
      setError('');
      return;
    }
    const result = readSanZoning(value, device, hostname, vsan, mode);
    if ('error' in result) {
      setError(result.error);
      if (mode === 'enhanced') save();
      else resetReview();
      return;
    }
    save(result.observation);
    setRaw('');
    setError('');
  }

  return <details className="catalog san-port-tool">
    <summary>Đối chiếu zoning active fabric {side}</summary>
    <ReadonlyCommands commands={commands} />
    <div className="switch-form">
      <div className="field">
        <label htmlFor={id}>Kết quả zoning active</label>
        <textarea id={id} value={raw} rows={5} className="cli-editor" spellCheck={false}
          aria-invalid={Boolean(error) || undefined} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
          onChange={(event) => read(event.target.value)} />
        <p className="field-hint" id={`${id}-hint`}>
          {mode === 'enhanced' ? 'Dán kết quả sau commit, khi session đã đóng và hai bản sao pending đều bằng 0.'
            : 'Dán kết quả sau khi kích hoạt zoning.'} Giữ nguyên dòng lệnh và dấu nhắc cuối từ console {hostname}.
        </p>
      </div>
      {findings && <div className="switch-form-actions">
        <button className="button secondary" type="button" onClick={() => {
          save();
          setRaw('');
          setError('');
        }}>Xóa kết quả zoning đã đọc</button>
      </div>}
      {error && <p id={`${id}-error`} className="field-errors" role="alert">{error}</p>}
    </div>
    {findings && <div role="status">
      {error && <p className="field-hint">Kết quả từ lần đọc thành công gần nhất</p>}
      {findings.length ? <>
        <p className="field-errors">Kết quả đã đọc lệch thiết kế. Khối mở cổng FC đang chờ xử lý.</p>
        <ul className="field-errors">{findings.map((finding) => <li key={finding}>{finding}</li>)}</ul>
      </> : <p className="field-hint">Zoning active, WWPN và chính sách default zone khớp thiết kế.</p>}
    </div>}
  </details>;
}
