import { devices, findDevice } from './catalog.ts';
import type { ObservedDevice } from './deviceIdentityTypes.ts';
import { parseCiscoIdentity } from './identityCisco.ts';
import { parseFortinetIdentity, parsePanosIdentity } from './identityFirewalls.ts';
import { parseGaiaIdentity } from './identityGaia.ts';
import { parseSanFosIdentity } from './identitySanFos.ts';
import { parseSwitchIdentity } from './identitySwitches.ts';
import type { DeviceCatalogEntry, DeviceInput, ProjectInput } from './model.ts';

const maxInput = 200_000;

export type DeviceDetection = { error: string } | {
  identity: ObservedDevice;
  matches: DeviceCatalogEntry[];
  reason?: string;
  needsPlatform: boolean;
};

export function detectDevice(text: string): DeviceDetection {
  if (text.length > maxInput) return { error: 'Kết quả vượt quá 200.000 ký tự. Chỉ dán các lệnh nhận diện ở trên.' };
  const normalized = text.replace(/\r\n?/g, '\n');
  if (/--\s*more\s*--|(?:^|\n)\s*(?:%\s*(?:Invalid input|Ambiguous command|Incomplete command)|Command fail|Access denied|syntax error)/i.test(normalized) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]/.test(normalized)) {
    return { error: 'Kết quả có lỗi CLI, phân trang hoặc ký tự điều khiển. Dán lại các dòng nhận diện từ một thiết bị.' };
  }
  const parsed = [parseFortinetIdentity, parsePanosIdentity, parseCiscoIdentity, parseSwitchIdentity, parseSanFosIdentity, parseGaiaIdentity]
    .flatMap((parse) => { const result = parse(normalized); return result === undefined ? [] : [result]; });
  if (parsed.length > 1) return { error: 'Có thông tin của nhiều hệ điều hành. Dán kết quả từ một thiết bị mỗi lần.' };
  const result = parsed[0];
  if (!result) return { error: 'Chưa nhận ra kết quả CLI. Chạy đúng lệnh trong bảng hướng dẫn hoặc chọn thiết bị thủ công.' };
  if ('error' in result) return result;
  const { identity } = result;
  const models = new Set((identity.candidates ?? [identity.model]).map((model) => model.toUpperCase()));
  const modelEntries = devices.filter(({ os, model }) => os === identity.os && models.has(model.toUpperCase()));
  const releaseEntries = modelEntries.filter(({ version, build }) => version === identity.version && build === (identity.build ?? ''));
  const matches = releaseEntries.filter(({ hardwareRevision }) => hardwareRevision === identity.hardwareRevision);
  let reason = identity.scopeIssue;
  if (!reason && !modelEntries.length) reason = 'Model này chưa có trong danh mục.';
  else if (!reason && !releaseEntries.length) reason = 'Danh mục chưa có đúng phiên bản và build vừa đọc.';
  else if (!reason && !matches.length) reason = identity.hardwareRevision
    ? 'Revision phần cứng vừa đọc chưa có trong danh mục cho tổ hợp này.'
    : 'Cần thêm kết quả get hardware status của chính thiết bị để xác định revision.';
  return { identity, matches: reason ? [] : matches, reason, needsPlatform: identity.candidates !== undefined };
}

export function deviceTarget({ vendor, model, version, build, hardwareRevision }: DeviceCatalogEntry): Omit<DeviceInput, 'hostname'> {
  return { vendor, model, version, build, hardwareRevision };
}

type DeviceHardware = Pick<DeviceInput, 'vendor' | 'model' | 'hardwareRevision'>;

export function sameDeviceHardware(left: DeviceHardware, right: DeviceHardware) {
  return left.vendor === right.vendor && left.model === right.model && left.hardwareRevision === right.hardwareRevision;
}

export function sameDeviceTarget(left: Omit<DeviceInput, 'hostname'>, right: Omit<DeviceInput, 'hostname'>) {
  return sameDeviceHardware(left, right) && left.version === right.version && left.build === right.build;
}

export function canRetainDeviceDesign(project: ProjectInput, target: Omit<DeviceInput, 'hostname'>) {
  return sameDeviceHardware(project.device, target) || Boolean(!project.device.hardwareRevision && target.hardwareRevision &&
    sameDeviceTarget(project.device, { ...target, hardwareRevision: undefined }) && findDevice(target));
}

export function hasEnteredDesign(project: ProjectInput) {
  return Boolean(project.profile !== 'standard' || project.physical.length || project.aggregates.length || project.vlans.length ||
    project.deployment || project.factory || project.fortilink || project.fortiEvidence || project.restoreNeedsPortReview ||
    Object.values(project.baseline).some(Boolean) || Object.values(project.platform ?? {}).some(Boolean));
}
