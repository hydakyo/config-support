import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { appendPrefix } from './pasteTable.ts';
import { gaiaOs } from './platforms/gaia.ts';
import { srxOs } from './platforms/srx.ts';

export type RoutedEntryRow = { key: number; cidr: string; nameif: string; level: string; standby: string } & (
  | { kind: 'ethernet'; port: string }
  | { kind: 'aggregate'; id: string; members: string[] }
  | { kind: 'vlan'; parent: string; tag: string }
);

type NetworkField = 'ports' | 'lags' | 'vlans';
type SourceRows = Partial<Record<NetworkField, Record<number, number>>>;
export interface LiveRoutedDesign {
  project: ProjectInput;
  issues: { line: number; message: string }[];
  sourceRows?: SourceRows;
}

export function supportsRoutedDesign(project: ProjectInput, device: DeviceCatalogEntry) {
  if (device.vendor !== project.device.vendor || device.model !== project.device.model ||
    device.version !== project.device.version || device.build !== project.device.build) return false;
  if (device.os === 'Cisco ASA') return !project.deployment || project.deployment.kind === 'asa-ha';
  return !project.deployment && (device.os === gaiaOs || device.os === srxOs);
}

function encode(row: RoutedEntryRow, device: DeviceCatalogEntry, ha: boolean): { text?: string; error?: string } {
  const portFields = row.kind === 'ethernet' ? [row.port] : row.kind === 'vlan' ? [row.parent, row.tag] : [row.id, ...row.members];
  const cells = [...portFields, row.cidr, row.nameif, row.level, row.standby];
  if (!cells.some(Boolean)) return {};
  if (cells.some((value) => /[\s\p{Cc}\p{Cf}]/u.test(value))) {
    return { error: 'Mỗi ô chỉ nhận một giá trị. Bỏ khoảng trắng hoặc ký tự điều khiển.' };
  }
  const asa = device.os === 'Cisco ASA';
  if (!asa && (row.nameif || row.level)) return { error: 'Nameif và security-level chỉ dùng trên Cisco ASA.' };
  if (!ha && row.standby) return { error: 'Địa chỉ Standby chỉ dùng khi cấu hình ASA HA.' };
  let tokens: string[];
  if (row.kind === 'aggregate') {
    if (!row.id) return { error: 'Nhập ID nhóm LACP.' };
    if (row.members.length < 2) return { error: 'Chọn ít nhất hai cổng thành viên cho nhóm LACP.' };
    // Each checked item names one physical member. An imported array entry
    // must not expand into an unexpected range or list in the native parser.
    const eligible = new Set(device.ports.filter((port) => port.physical && port.lacp && port.cliNameVerified !== false).map((port) => port.name));
    if (row.members.some((name) => !eligible.has(name))) return { error: 'Chọn từng cổng LACP có trong danh mục của model.' };
    tokens = [device.os === srxOs ? 'ae' + row.id : row.id, row.members.join('+')];
    if (!row.cidr && !row.nameif && !row.level && !row.standby) return { text: tokens.join(' ') };
  } else {
    if (!portFields[0]) return { error: row.kind === 'ethernet' ? 'Chọn cổng Layer 3.' : 'Chọn interface cha cho VLAN.' };
    if (row.kind === 'vlan' && !row.tag) return { error: 'Nhập VLAN ID.' };
    tokens = portFields;
  }
  if (asa && (!row.nameif || !row.level)) return { error: 'Nhập nameif và security-level cho địa chỉ ASA.' };
  if (!row.cidr) return { error: 'Nhập địa chỉ IPv4/CIDR.' };
  if (asa) tokens.push(row.nameif, row.level);
  tokens.push(row.cidr);
  if (ha && row.standby) tokens.push(row.standby);
  return { text: tokens.join(' ') };
}

export function planLiveRouted(project: ProjectInput, device: DeviceCatalogEntry, rows: readonly RoutedEntryRow[]): LiveRoutedDesign {
  if (!supportsRoutedDesign(project, device)) return { project, issues: [] };
  const issues: LiveRoutedDesign['issues'] = [];
  const additions: Partial<Record<NetworkField, { line: number; text: string }[]>> = {};
  rows.forEach((row, index) => {
    const { text, error } = encode(row, device, project.deployment?.kind === 'asa-ha');
    const line = index + 1;
    if (error) issues.push({ line, message: error });
    else if (text) {
      const field = row.kind === 'ethernet' ? 'ports' : row.kind === 'aggregate' ? 'lags' : 'vlans';
      (additions[field] ??= []).push({ line, text });
    }
  });
  if (issues.length || !Object.keys(additions).length) return { project, issues };

  const platform = { ...project.platform };
  const sourceRows: SourceRows = {};
  for (const field of ['ports', 'lags', 'vlans'] as const) {
    const entries = additions[field];
    if (!entries) continue;
    const previous = platform[field] ?? '';
    if (/\r(?!\n)/.test(previous)) {
      issues.push({ line: entries[0].line, message: 'Sửa ký tự xuống dòng không hợp lệ trong phần nhập theo dòng.' });
      continue;
    }
    const prefix = appendPrefix(previous);
    const first = prefix.split('\n').length;
    platform[field] = prefix + entries.map(({ text }) => text).join('\n');
    sourceRows[field] = Object.fromEntries(entries.map(({ line }, index) => [first + index, line]));
  }
  return issues.length ? { project, issues } : { project: { ...project, platform }, issues, sourceRows };
}
