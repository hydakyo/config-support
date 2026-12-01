import { readWorkspaceDraft, serializeWorkspaceDraft, type WorkspaceDraft } from './draft.ts';
import { checkedText, own, record, rows, readInterfaceEntries } from './interfaceEntryDraft.ts';
import { batchDeviceLimit, batchDraftMaxBytes, batchFields, batchReviewFields, cleanSwitchWorkspace,
  type SwitchBatchDevice, type SwitchBatchWorkspace, type SwitchInterfacesOverride } from './switchFleet.ts';

const format = 'network-switch-batch-draft';

function text(value: unknown, label: string) {
  const result = checkedText(value, label);
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(result)) throw new Error(`Bỏ ký tự điều khiển hoặc xuống dòng trong ${label}.`);
  return result;
}

function checkSize(input: string) {
  if (input.length > batchDraftMaxBytes || new TextEncoder().encode(input).byteLength > batchDraftMaxBytes) {
    throw new Error('Bản nháp hàng loạt vượt quá 10 MiB. Chia thành các đợt nhỏ hơn.');
  }
}

function readFields(value: unknown, workspace: WorkspaceDraft, network: boolean) {
  const source = record(value, 'các trường chỉnh riêng');
  const fields = batchFields(workspace).filter(({ key, section }) => !batchReviewFields.has(key) && (section === 'interfaces') === network);
  const result: Record<string, string> = {};
  for (const [key, data] of Object.entries(source)) {
    const field = fields.find((field) => field.key === key);
    if (!field) throw new Error(`Trường chỉnh riêng ${key} không thuộc biểu mẫu của model này.`);
    result[key] = checkedText(data, field.label, field.multiline);
  }
  return result;
}

export function readSwitchBatchDraft(input: string): SwitchBatchWorkspace {
  checkSize(input);
  let parsed: unknown;
  try { parsed = JSON.parse(input.replace(/^\uFEFF/, '')); } catch { throw new Error('Bản nháp hàng loạt chưa phải JSON hợp lệ.'); }
  const envelope = record(parsed, 'bản nháp hàng loạt');
  if (own(envelope, 'format') !== format || own(envelope, 'version') !== 1) throw new Error('Định dạng hoặc phiên bản bản nháp hàng loạt chưa được hỗ trợ.');
  const data = record(own(envelope, 'batch'), 'đợt cấu hình');
  const templateIds = new Set<string>();
  const templateNames = new Set<string>();
  const templates = rows(own(data, 'templates'), 'mẫu', (value) => {
    const raw = record(value, 'mẫu');
    const id = text(own(raw, 'id'), 'ID mẫu');
    const name = text(own(raw, 'name'), 'tên mẫu');
    if (!id || !name.trim() || templateIds.has(id) || templateNames.has(name.trim().toLowerCase())) throw new Error('Mỗi mẫu cần ID và tên duy nhất.');
    templateIds.add(id); templateNames.add(name.trim().toLowerCase());
    const workspace = cleanSwitchWorkspace(readWorkspaceDraft(JSON.stringify(own(raw, 'workspace'))));
    workspace.project.device.hostname = '';
    return { id, name, workspace, managementVlanId: text(own(raw, 'managementVlanId'), 'VLAN quản trị') };
  });
  const rawDevices = own(data, 'devices');
  if (!Array.isArray(rawDevices) || rawDevices.length > batchDeviceLimit) throw new Error('Một đợt hỗ trợ tối đa 100 switch.');
  const deviceIds = new Set<string>();
  const devices = rawDevices.map((value): SwitchBatchDevice => {
    const raw = record(value, 'switch');
    const id = text(own(raw, 'id'), 'ID switch');
    if (!id || deviceIds.has(id)) throw new Error('ID switch bị thiếu hoặc trùng trong bản nháp.');
    deviceIds.add(id);
    const templateId = text(own(raw, 'templateId'), 'mẫu của switch');
    const template = templates.find(({ id }) => id === templateId);
    if (!template) throw new Error('Có switch đang tham chiếu mẫu chưa tồn tại.');
    const selected = own(raw, 'selected');
    if (typeof selected !== 'boolean') throw new Error('Kiểm tra lựa chọn xuất của switch trong bản nháp.');
    const baselineOverrides = readFields(own(raw, 'baselineOverrides'), template.workspace, false);
    let interfacesOverride: SwitchInterfacesOverride | undefined;
    const network = own(raw, 'interfacesOverride');
    if (network !== undefined) {
      const override = record(network, 'Interfaces chỉnh riêng');
      const values = record(own(override, 'values'), 'bảng Interfaces');
      if (Object.keys(values).some((key) => key !== 'switch-rows' && key !== 'switch-table')) throw new Error('Mẫu hàng loạt chỉ nhận bảng Ethernet standalone.');
      interfacesOverride = { platform: readFields(own(override, 'platform'), template.workspace, true), values: readInterfaceEntries(values) };
    }
    return { id, templateId, selected, baselineOverrides, interfacesOverride,
      hostname: text(own(raw, 'hostname'), 'hostname'), managementCidr: text(own(raw, 'managementCidr'), 'IP quản trị') };
  });
  return { name: text(own(data, 'name'), 'tên đợt'), templates, devices };
}

export function serializeSwitchBatchDraft(batch: SwitchBatchWorkspace) {
  const templates = batch.templates.map((template) => ({ ...template,
    workspace: JSON.parse(serializeWorkspaceDraft(template.workspace)) }));
  const devices = batch.devices.map(({ reviews: _reviews, ...device }) => device);
  const text = JSON.stringify({ format, version: 1, batch: { name: batch.name, templates, devices } }, null, 2) + '\n';
  checkSize(text);
  readSwitchBatchDraft(text);
  return text;
}
