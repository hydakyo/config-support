import type { DeviceInput } from './model.ts';
import { assistantStorageName } from './assistantSession.ts';
import { changeKeys, changePlatform, parseChangeTarget, validateChangeValue, type ChangeKey, type ChangeValues } from './assistantChangeParser.ts';

export const baselineLevels = ['vendor', 'personal', 'project', 'device'] as const;
export type BaselineLevel = typeof baselineLevels[number];
export interface ChangeBaseline {
  id: string;
  version: string;
  level: BaselineLevel;
  scope: Omit<DeviceInput, 'hostname'> & { hostname?: string; project?: string };
  values: ChangeValues;
  locked: ChangeKey[];
}
export interface BaselineInput {
  id: string;
  version: string;
  level: BaselineLevel;
  project?: string;
  device: DeviceInput;
  target: string;
  locked?: readonly string[];
}

export function createChangeBaseline(input: BaselineInput): ChangeBaseline {
  const facts = parseChangeTarget(input.device, input.target);
  const { vendor, model, version, build, hardwareRevision, hostname } = input.device;
  return readChangeBaseline({
    id: input.id, version: input.version, level: input.level,
    scope: { vendor, model, version, build, ...(hardwareRevision ? { hardwareRevision } : {}),
      ...(input.project ? { project: input.project } : {}), ...(input.level === 'device' ? { hostname } : {}) },
    values: Object.fromEntries(Object.entries(facts).map(([key, fact]) => [key, fact.value])),
    locked: [...(input.locked ?? [])],
  });
}

const badRecord = () => Error('Baseline lưu trữ có schema, định danh, phạm vi hoặc giá trị không hợp lệ.');
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) && !Array.isArray(value);
const validId = (s: unknown) => typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(s) && s.trim() === s;
export function readChangeBaseline(input: unknown): ChangeBaseline {
  if (!plain(input) || !validId(input.id) || typeof input.version !== 'string' || !/^[\w.-]{1,32}$/.test(input.version) ||
      !baselineLevels.includes(input.level as BaselineLevel) || !plain(input.scope) || !plain(input.values) ||
      !Array.isArray(input.locked) || !Object.keys(input.values).length ||
      Object.keys(input).some(key => !['id','version','level','scope','values','locked'].includes(key))) throw badRecord();
  const { scope } = input;
  if (Object.keys(scope).some(key => !['vendor','model','version','build','hardwareRevision','project','hostname'].includes(key)) ||
      ['vendor','model','version','build'].some(key => typeof scope[key] !== 'string') ||
      (scope.hardwareRevision !== undefined && typeof scope.hardwareRevision !== 'string') ||
      (scope.project !== undefined && !validId(scope.project)) || (input.level === 'project' && !scope.project) ||
      (input.level === 'device' ? !scope.hostname : scope.hostname !== undefined) ||
      ((input.level === 'vendor' || input.level === 'personal') && scope.project !== undefined)) throw badRecord();
  const device = { ...scope, hostname: scope.hostname ?? '' } as DeviceInput;
  const platform = changePlatform(device);
  if (scope.hostname !== undefined && !validateChangeValue(device, platform, 'hostname', device.hostname)) throw badRecord();
  for (const [key, value] of Object.entries(input.values)) {
    if (!changeKeys.includes(key as ChangeKey) || typeof value !== 'string' || !validateChangeValue(device, platform, key as ChangeKey, value)) throw badRecord();
  }
  if (input.locked.some(key => typeof key !== 'string' || !Object.hasOwn(input.values as object, key)) ||
      input.locked.length !== new Set(input.locked).size) throw badRecord();
  return structuredClone(input) as unknown as ChangeBaseline;
}

function sameTarget(baseline: ChangeBaseline, device: DeviceInput, project?: string) {
  return (['vendor','model','version','build','hardwareRevision'] as const).every(key => baseline.scope[key] === device[key]) &&
    (!baseline.scope.project || baseline.scope.project === project) && (!baseline.scope.hostname || baseline.scope.hostname === device.hostname);
}
export interface DesiredSetting { value: string; source: string; locked: boolean; lockedBy?: string }
export function resolveChangeBaselines(device: DeviceInput, project: string | undefined, records: readonly ChangeBaseline[], target: string) {
  if (records.length > 64) throw Error('Một lần hợp nhất tối đa 64 phiên bản baseline.');
  const settings: Partial<Record<ChangeKey, DesiredSetting>> = {};
  const ids = new Set<string>();
  const selected = records.map(readChangeBaseline);
  for (const baseline of selected) {
    if (!sameTarget(baseline, device, project)) throw Error(`Baseline ${baseline.id}@${baseline.version} không khớp phạm vi thiết bị hoặc dự án.`);
    if (ids.has(baseline.id)) throw Error(`Hãy chọn một phiên bản duy nhất của baseline ${baseline.id}.`);
    ids.add(baseline.id);
  }
  for (const level of baselineLevels) {
    const assigned = new Map<ChangeKey, string>();
    for (const baseline of selected.filter(record => record.level === level)) {
      for (const [name, value] of Object.entries(baseline.values)) {
        const key = name as ChangeKey, prior = settings[key];
        if ((prior?.locked && prior.value !== value) || (assigned.has(key) && assigned.get(key) !== value)) {
          throw Error(`Xung đột ${key} giữa ${prior!.lockedBy ?? prior!.source} và ${baseline.id}@${baseline.version}. Cần chọn lại baseline hoặc phiên bản đã duyệt.`);
        }
        assigned.set(key, value);
        const source = baseline.id + '@' + baseline.version;
        const lockedBy = prior?.lockedBy ?? (baseline.locked.includes(key) ? source : undefined);
        settings[key] = { value, source, locked:Boolean(lockedBy), lockedBy };
      }
    }
  }
  if (target.trim()) {
    for (const [name, fact] of Object.entries(parseChangeTarget(device, target))) {
      const key = name as ChangeKey, prior = settings[key];
      if (prior?.locked && prior.value !== fact.value) throw Error(`Trường ${key} bị khóa bởi ${prior.lockedBy}. Cần một phiên bản chính sách có ngoại lệ đã duyệt.`);
      settings[key] = { value: fact.value, source: 'Target · mục/dòng ' + fact.line, locked: Boolean(prior?.locked), lockedBy:prior?.lockedBy };
    }
  }
  if (!Object.keys(settings).length) throw Error('Cần cung cấp Target hoặc một baseline đã duyệt.');
  return settings;
}

// One key per immutable payload. Concurrent writes cannot silently replace another author's baseline.
// A read detects colliding versions even if two tabs raced to create them at the same time.
const prefix = () => assistantStorageName('nca-reviewed-baseline-v1') + '/';
const versionPrefix = (id: string, version: string) => prefix() + encodeURIComponent(id) + '/' + encodeURIComponent(version) + '/';
const canonical = (b: ChangeBaseline) => JSON.stringify({ id:b.id, version:b.version, level:b.level,
  scope:Object.fromEntries(Object.entries(b.scope).sort(([a],[z]) => a.localeCompare(z))),
  values:Object.fromEntries(Object.entries(b.values).sort(([a],[z]) => a.localeCompare(z))), locked:[...b.locked].sort() });
function storageKeys(storage: Storage, startsWith: string) {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(startsWith)) keys.push(key);
  }
  return keys;
}
export function listChangeBaselines(storage: Storage = localStorage): ChangeBaseline[] {
  const ids = new Set<string>();
  return storageKeys(storage, prefix()).sort().map(key => {
    const start = key.lastIndexOf('/') + 1;
    const item = readChangeBaseline(JSON.parse(decodeURIComponent(key.slice(start))));
    const identity = versionPrefix(item.id, item.version);
    if (ids.has(identity) || key !== identity + encodeURIComponent(canonical(item))) throw Error('Kho baseline có phiên bản xung đột hoặc dữ liệu không nhất quán.');
    ids.add(identity);
    return item;
  });
}
export function saveChangeBaseline(input: ChangeBaseline, storage: Storage = localStorage) {
  const item = readChangeBaseline(input), identity = versionPrefix(item.id, item.version);
  const key = identity + encodeURIComponent(canonical(item));
  if (storageKeys(storage, identity).some(existing => existing !== key)) throw Error('Phiên bản baseline đã tồn tại với nội dung khác. Hãy tạo phiên bản mới.');
  storage.setItem(key, '1');
  return item;
}
export function removeChangeBaseline(id: string, version: string, storage: Storage = localStorage) {
  for (const key of storageKeys(storage, versionPrefix(id, version))) storage.removeItem(key);
}
