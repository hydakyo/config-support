import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { supportsGaiaCluster } from './gaiaCluster.ts';
import { appendClusterRows } from './clusterRowText.ts';

export type GaiaClusterRow = { key: number; cidr: string; peer: string; vip: string } & (
  | { kind: 'ethernet'; port: string }
  | { kind: 'aggregate'; id: string; members: string[] }
  | { kind: 'vlan'; parent: string; tag: string }
);

type NetworkField = 'ports' | 'lags' | 'vlans';
export interface LiveGaiaClusterDesign {
  project: ProjectInput;
  issues: { line: number; message: string }[];
  sourceRows?: Partial<Record<NetworkField, Record<number, number>>>;
}

function encode(row: GaiaClusterRow, members: ReadonlySet<string>): { text?: string; error?: string } {
  const ports = row.kind === 'ethernet' ? [row.port] : row.kind === 'aggregate' ? [row.id, ...row.members] : [row.parent, row.tag];
  const addresses = [row.cidr, row.peer, row.vip];
  const values = [...ports, ...addresses];
  if (!values.some(Boolean)) return {};
  if (values.some((value) => /[\s\p{Cc}\p{Cf}]/u.test(value))) return { error: 'Mỗi ô chỉ nhận một giá trị. Bỏ khoảng trắng hoặc ký tự điều khiển.' };
  let fields: string[];
  if (row.kind === 'aggregate') {
    if (!row.id) return { error: 'Nhập ID bond.' };
    if (row.members.length < 2) return { error: 'Chọn ít nhất hai cổng thành viên của bond.' };
    if (row.members.some((port) => !members.has(port))) return { error: 'Chọn cổng LACP theo model, khác cổng Sync.' };
    fields = [row.id, row.members.join('+')];
    if (!addresses.some(Boolean)) return { text: fields.join(' ') };
  } else {
    if (!ports[0]) return { error: row.kind === 'ethernet' ? 'Chọn cổng dữ liệu.' : 'Chọn interface cha cho VLAN.' };
    if (row.kind === 'vlan' && !row.tag) return { error: 'Nhập VLAN ID.' };
    fields = ports;
  }
  if (!addresses.every(Boolean)) return { error: 'Nhập đủ IPv4/CIDR node A, IPv4 node B và VIP.' };
  return { text: [...fields, ...addresses].join(' ') };
}

export function planLiveGaiaCluster(project: ProjectInput, device: DeviceCatalogEntry, rows: readonly GaiaClusterRow[]): LiveGaiaClusterDesign {
  const settings = project.deployment;
  if (settings?.kind !== 'gaia-clusterxl' || !supportsGaiaCluster(device) || device.vendor !== project.device.vendor ||
    device.model !== project.device.model || device.version !== project.device.version || device.build !== project.device.build) {
    return { project, issues: [] };
  }
  const members = new Set(device.ports.filter(({ physical, lacp, cliNameVerified, name }) =>
    physical && lacp && cliNameVerified !== false && name !== settings.syncPort).map(({ name }) => name));
  const issues: LiveGaiaClusterDesign['issues'] = [];
  const additions: Partial<Record<NetworkField, { line: number; text: string }[]>> = {};
  rows.forEach((row, index) => {
    const { text, error } = encode(row, members);
    const line = index + 1;
    if (error) issues.push({ line, message: error });
    else if (text) {
      const field = row.kind === 'ethernet' ? 'ports' : row.kind === 'aggregate' ? 'lags' : 'vlans';
      (additions[field] ??= []).push({ line, text });
    }
  });
  if (issues.length || !Object.keys(additions).length) return { project, issues };
  const deployment = { ...settings };
  const sourceRows: LiveGaiaClusterDesign['sourceRows'] = {};
  for (const field of ['ports', 'lags', 'vlans'] as const) {
    const entries = additions[field];
    if (!entries) continue;
    const appended = appendClusterRows(deployment[field], entries);
    if ('error' in appended) issues.push({ line: entries[0].line, message: appended.error });
    else {
      deployment[field] = appended.value;
      sourceRows[field] = appended.sourceRows;
    }
  }
  return issues.length ? { project, issues } : { project: { ...project, deployment }, issues, sourceRows };
}
