import { appendClusterRows } from './clusterRowText.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { srxClusterHardware, supportsSrxCluster } from './srxCluster.ts';
import { integerInRange } from './validator.ts';

export type SrxClusterRow = { key: number; cidr: string } & (
  | { kind: 'reth'; id: string; membersA: string[]; membersB: string[] }
  | { kind: 'vlan'; parent: string; tag: string }
);

type Field = 'ports' | 'vlans';
type RowIssue = { line: number; message: string };
type Result = {
  project: ProjectInput;
  issues: RowIssue[];
  sourceRows?: Partial<Record<Field, Record<number, number>>>;
};

function encodeRow(row: SrxClusterRow, ports: ReadonlyMap<string, string>): { text?: string; error?: string } {
  const fields = row.kind === 'reth' ? [row.id, ...row.membersA, ...row.membersB, row.cidr] : [row.parent, row.tag, row.cidr];
  if (!fields.some(Boolean)) return {};
  if (fields.some((field) => /[\s\p{Cc}\p{Cf}]/u.test(field))) {
    return { error: 'Mỗi ô chỉ nhận một giá trị. Bỏ khoảng trắng hoặc ký tự điều khiển.' };
  }
  if (row.kind === 'vlan') {
    if (!row.parent.startsWith('reth') || !integerInRange(row.parent.slice(4), 0, 127)) return { error: 'Chọn reth cha cho VLAN.' };
    if (!row.tag || !row.cidr) return { error: 'Nhập VLAN ID và IPv4/CIDR dùng chung.' };
    return { text: [row.parent, row.tag, row.cidr].join(' ') };
  }
  if (!integerInRange(row.id, 0, 127)) return { error: 'Nhập ID reth từ 0 đến 127.' };
  if (!row.membersA.length || !row.membersB.length) return { error: 'Chọn cổng thành viên trên từng node A và B.' };
  if ([...row.membersA, ...row.membersB].some((member) => !ports.has(member))) {
    return { error: 'Chọn từng cổng dữ liệu trên đúng model. Cổng OOB, control và fabric đã dành riêng.' };
  }
  const cells = ['reth' + row.id, row.membersA.join('+'), row.membersB.join('+')];
  if (row.cidr) cells.push(row.cidr);
  return { text: cells.join(' ') };
}

export function planLiveSrxCluster(project: ProjectInput, device: DeviceCatalogEntry, rows: readonly SrxClusterRow[]): Result {
  if (project.deployment?.kind !== 'srx-chassis-cluster' || !sameDeviceTarget(project.device, device) || !supportsSrxCluster(device)) {
    return { project, issues: [] };
  }
  const deployment = { ...project.deployment };
  const ports = srxClusterHardware(device).portNumbers;
  ports.delete(deployment.fabricPort);
  const additions: Record<Field, { line: number; text: string }[]> = { ports: [], vlans: [] };
  const issues: RowIssue[] = [];
  rows.forEach((row, index) => {
    const line = index + 1;
    const { text, error } = encodeRow(row, ports);
    if (error) issues.push({ line, message: error });
    if (text) additions[row.kind === 'reth' ? 'ports' : 'vlans'].push({ line, text });
  });
  if (issues.length || !(additions.ports.length || additions.vlans.length)) return { project, issues };
  const sourceRows: NonNullable<Result['sourceRows']> = {};
  for (const field of ['ports', 'vlans'] as const) {
    if (!additions[field].length) continue;
    const merged = appendClusterRows(deployment[field], additions[field]);
    if ('error' in merged) issues.push({ line: additions[field][0].line, message: merged.error });
    else {
      deployment[field] = merged.value;
      sourceRows[field] = merged.sourceRows;
    }
  }
  return issues.length ? { project, issues } : { project: { ...project, deployment }, sourceRows, issues };
}
