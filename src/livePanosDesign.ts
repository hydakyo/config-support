import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { appendPrefix } from './pasteTable.ts';
import { paloalto, renderPanosInterfaces } from './platforms/paloalto.ts';

export type PanosAddressMode = 'none' | 'static' | 'dhcp' | 'dhcp-default';

interface PanosEntryAddress {
  key: number;
  cidr: string;
  zone: string;
}

export type PanosEntryRow = PanosEntryAddress & (
  | { kind: 'ethernet'; port: string; addressMode: PanosAddressMode }
  | { kind: 'aggregate'; name: string; members: string[]; mode: 'active' | 'passive'; addressMode: 'none' | 'static' }
  | { kind: 'vlan'; parent: string; tag: string }
);

export interface PanosEntryIssue {
  line?: number;
  message: string;
}

const networkFields = { ethernet: 'layer3', aggregate: 'aggregate', vlan: 'subinterfaces' } as const;
type NetworkField = typeof networkFields[keyof typeof networkFields];

export interface LivePanosDesign {
  project: ProjectInput;
  issues: PanosEntryIssue[];
  sourceRows?: Partial<Record<NetworkField, Readonly<Record<number, number>>>>;
}

export function panosNetworkFields(device: DeviceCatalogEntry) {
  const fields = device.os === 'PAN-OS' ? paloalto.fieldsForDevice?.(device) ?? paloalto.fields : [];
  return new Set(fields.filter(({ section }) => section === 'interfaces').map(({ key }) => key));
}

export function panosAddressModes(device: DeviceCatalogEntry): readonly PanosAddressMode[] {
  switch (device.cloudProvider) {
    case 'AWS': return ['static', 'dhcp'];
    case 'Azure': return ['dhcp'];
    case 'GCP': return ['dhcp', 'dhcp-default'];
    case 'OCI': return ['static'];
    default: return ['none', 'static'];
  }
}

function hasEntryValues(row: PanosEntryRow) {
  const fields = row.kind === 'ethernet' ? [row.port] : row.kind === 'vlan' ? [row.parent, row.tag] : [row.name, ...row.members];
  return [row.cidr, row.zone, ...fields].some((value) => value.trim());
}

function lineForEntry(device: DeviceCatalogEntry, row: PanosEntryRow): { text: string } | { error: string } {
  const addressMode = row.kind === 'vlan' ? 'static' : row.addressMode;
  const cidr = row.cidr.trim();
  const zone = row.zone.trim();
  if (row.kind === 'ethernet' && !panosAddressModes(device).includes(addressMode)) {
    return { error: 'Chọn chế độ IPv4 mà profile thiết bị hỗ trợ.' };
  }
  if (addressMode !== 'none' && (!zone || zone === '-' || (addressMode === 'static' && (!cidr || cidr === '-')))) {
    return { error: addressMode === 'static' ? 'Nhập IPv4/CIDR và tên zone Layer 3.' : 'Nhập tên zone Layer 3.' };
  }
  const address = addressMode === 'none' ? ['-', '-'] : [addressMode === 'static' ? cidr : addressMode, zone];
  if (row.kind === 'aggregate' && row.members.some((member) => !member || /[,\s\p{Cc}]/u.test(member))) {
    return { error: 'Chọn từng cổng thành viên từ danh mục.' };
  }
  const portFields = row.kind === 'ethernet' ? [row.port.trim()] : row.kind === 'vlan'
    ? [row.parent.trim(), row.tag.trim()] : [row.name.trim(), row.mode, row.members.join(',')];
  const fields = [...portFields, ...address];
  if (fields.some((value) => /[\s\p{Cc}]/u.test(value))) {
    return { error: 'Nhập một giá trị trong mỗi ô, không có khoảng trắng hoặc ký tự điều khiển.' };
  }
  if (portFields.some((value) => !value)) {
    return { error: row.kind === 'ethernet' ? 'Chọn cổng Ethernet.' : row.kind === 'vlan'
      ? 'Chọn interface cha và nhập VLAN ID.' : 'Nhập tên AE và chọn các cổng thành viên.' };
  }
  return { text: fields.join(' ') };
}

export function planLivePanos(project: ProjectInput, device: DeviceCatalogEntry, rows: readonly PanosEntryRow[]): LivePanosDesign {
  const available = panosNetworkFields(device);
  if (!available.has('layer3')) return { project, issues: [] };

  const issues: PanosEntryIssue[] = [];
  const additions: Partial<Record<NetworkField, { line: number; text: string }[]>> = {};
  rows.forEach((row, index) => {
    if (!hasEntryValues(row)) return;
    const line = index + 1;
    const field = networkFields[row.kind];
    if (!available.has(field)) {
      issues.push({ line, message: 'Kiểu interface này chưa có bộ sinh CLI trên profile đã chọn.' });
      return;
    }
    const prepared = lineForEntry(device, row);
    if ('error' in prepared) issues.push({ line, message: prepared.error });
    else (additions[field] ??= []).push({ line, text: prepared.text });
  });
  if (issues.length || !Object.keys(additions).length) return { project, issues };

  const platform = { ...project.platform };
  const sourceRows: Partial<Record<NetworkField, Record<number, number>>> = {};
  for (const field of Object.keys(additions) as NetworkField[]) {
    const entries = additions[field]!;
    const prefix = appendPrefix((platform[field] ?? '').replace(/\r\n?/g, '\n'));
    const firstAdded = prefix.split('\n').length;
    platform[field] = prefix + entries.map(({ text }) => text).join('\n');
    sourceRows[field] = Object.fromEntries(entries.map(({ line }, index) => [firstAdded + index, line]));
  }

  const candidate = { ...project, platform };
  renderPanosInterfaces(candidate, device, (key, message, line, requiresVerification) => {
    if (requiresVerification) return;
    const sourceLine = line === undefined ? undefined : sourceRows[key as NetworkField]?.[line];
    issues.push(sourceLine === undefined ? { message } : { line: sourceLine, message });
  });
  return issues.length ? { project, issues } : { project: candidate, issues, sourceRows };
}
