import { zip, strToU8 } from 'fflate';
import { batchDeviceLimit, batchSelectionResults, evaluateBatchDevice, type SwitchBatchWorkspace, type BatchDeviceResult } from './switchFleet.ts';
import { validHostname } from './validator.ts';

export interface BatchExportProgress { phase: 'validate' | 'zip'; done: number; total: number; }

function abort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Đã hủy xuất cấu hình.', 'AbortError');
}

export async function exportSwitchBatch(batch: SwitchBatchWorkspace, signal?: AbortSignal,
  progress?: (value: BatchExportProgress) => void): Promise<Uint8Array> {
  const snapshot = structuredClone(batch);
  if (snapshot.devices.length > batchDeviceLimit) throw new Error('Một đợt hỗ trợ tối đa 100 switch.');
  const selected = snapshot.devices.filter(({ selected }) => selected);
  if (!selected.length) throw new Error('Chọn ít nhất một switch để xuất.');
  const results = new Map<string, BatchDeviceResult>();
  for (const [index, row] of selected.entries()) {
    abort(signal);
    const template = snapshot.templates.find(({ id }) => id === row.templateId);
    if (!template) throw new Error('Có switch chưa được gán mẫu hợp lệ.');
    results.set(row.id, evaluateBatchDevice(template, row));
    progress?.({ phase: 'validate', done: index + 1, total: selected.length });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  abort(signal);
  const checked = batchSelectionResults(snapshot, results);
  const blocked = selected.filter(({ id }) => !checked.get(id)?.ready);
  if (blocked.length) throw new Error(`${blocked.length} switch đã chọn còn lỗi hoặc cần xác nhận. Mở trạng thái để xử lý hoặc bỏ chọn các dòng đó.`);
  const entries: Record<string, Uint8Array> = Object.create(null);
  const manifest = [];
  for (const row of selected) {
    if (!validHostname(row.hostname)) throw new Error('Hostname chưa hợp lệ để đặt tên thư mục ZIP.');
    const template = snapshot.templates.find(({ id }) => id === row.templateId)!;
    const result = checked.get(row.id)!.result;
    for (const file of result.files) {
      if (!/^[A-Za-z0-9_.-]+$/.test(file.name) || file.name === '.' || file.name === '..') throw new Error('Tên tệp cấu hình chưa an toàn để đóng gói.');
      entries[`devices/${row.hostname}/${file.name}`] = strToU8(file.text);
    }
    manifest.push({ hostname: row.hostname, templateId: template.id, template: template.name,
      target: checked.get(row.id)!.resolved.device, managementVlanId: template.managementVlanId, managementCidr: row.managementCidr,
      overrides: { baselineFields: Object.keys(row.baselineOverrides), interfaces: Boolean(row.interfacesOverride) },
      files: result.files.map(({ name }) => name), warnings: result.issues.filter(({ severity }) => severity === 'warning').map(({ message }) => message) });
  }
  entries['manifest.json'] = strToU8(JSON.stringify({ version: 1, devices: manifest }, null, 2) + '\n');
  entries['README.md'] = strToU8(['# Gói review cấu hình switch', '',
    `${selected.length} switch đã chọn từ đợt có ${snapshot.devices.length} switch.`, '',
    'Mỗi thư mục devices chứa cấu hình và checklist của một switch. Đối chiếu model, firmware và từng checklist trước khi nạp qua console.',
    'Đọc manifest.json để đối chiếu mẫu, địa chỉ quản trị và danh sách tệp.', '',
    ...selected.map(({ hostname }) => `- devices/${hostname}/`), ''].join('\n'));
  abort(signal);
  progress?.({ phase: 'zip', done: selected.length, total: selected.length });
  return new Promise((resolve, reject) => {
    let terminate: (() => void) | undefined;
    const canceled = () => { terminate?.(); reject(new DOMException('Đã hủy xuất cấu hình.', 'AbortError')); };
    signal?.addEventListener('abort', canceled, { once: true });
    terminate = zip(entries, { level: 6 }, (error, bytes) => {
      signal?.removeEventListener('abort', canceled);
      if (signal?.aborted) return reject(new DOMException('Đã hủy xuất cấu hình.', 'AbortError'));
      if (error) reject(error); else resolve(bytes);
    });
  });
}
