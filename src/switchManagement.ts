import { findDevice } from './catalog.ts';
import type { WorkspaceDraft } from './draft.ts';
import type { SwitchDesignRow } from './liveSwitchDesign.ts';
import { parseEthernetBatch } from './switchBatch.ts';
import { switchInputFormat, switchVlanLine } from './switchInput.ts';
import { integerInRange, parseCidr } from './validator.ts';

export interface ManagementVlan { id: string; name: string; cidr: string; }

const csv = new Set(['IOS', 'IOS XE', 'Catalyst 1200/1300', 'NX-OS', 'VRP']);
const supported = new Set([...csv, 'AOS-CX', 'AOS-Switch', 'Comware 7', 'Junos OS', 'EOS']);

export function supportsManagementVlan(workspace: WorkspaceDraft) {
  const device = findDevice(workspace.project.device);
  return Boolean(device?.os && supported.has(device.os));
}

function split(line: string, os: string) {
  return csv.has(os) ? line.split(',').map((part) => part.trim()) : line.trim().split(/\s+/);
}

function vlanRecords(workspace: WorkspaceDraft): ManagementVlan[] {
  const os = findDevice(workspace.project.device)?.os ?? '';
  return (workspace.project.platform?.vlans ?? '').split(/\r?\n/).flatMap((line) => {
    if (!line.trim()) return [];
    const parts = split(line, os);
    const [id, name] = os === 'Junos OS' ? [parts[1], parts[0]] : parts;
    if (!integerInRange(id ?? '', 1, 4094)) return [];
    return [{ id, name: name ?? '', cidr: os === 'AOS-CX' ? '' : parts[2] ?? '' }];
  });
}

export function managementVlans(workspace: WorkspaceDraft): ManagementVlan[] {
  if (!supportsManagementVlan(workspace)) return [];
  const byId = new Map(vlanRecords(workspace).map((vlan) => [vlan.id, vlan]));
  const rows = (workspace.values['switch-rows'] ?? []) as SwitchDesignRow[];
  const add = (id: string, name: string) => {
    if (integerInRange(id, 1, 4094) && name && !byId.has(id)) byId.set(id, { id, name, cidr: '' });
  };
  for (const row of rows) if (row.type === 'vlan') add(row.id, row.name);
  const table = workspace.values['switch-table'];
  if (typeof table === 'string' && table.trim()) {
    const parsed = parseEthernetBatch(table);
    if ('rows' in parsed) for (const row of parsed.rows) if (row.type === 'vlan') add(row.values.ID, row.values.Name);
  }
  if (findDevice(workspace.project.device)?.os === 'AOS-CX') {
    for (const line of (workspace.project.platform?.svis ?? '').split(/\r?\n/)) {
      const [id, cidr = ''] = line.trim().split(/\s+/);
      const vlan = byId.get(id);
      if (vlan) vlan.cidr = cidr;
    }
  }
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

export function applyManagementCidr(workspace: WorkspaceDraft, vlanId: string, cidr: string): WorkspaceDraft | string {
  if (!supportsManagementVlan(workspace)) return 'Model/OS này chưa có ánh xạ IP quản trị qua SVI/IRB.';
  const vlan = managementVlans(workspace).find(({ id }) => id === vlanId);
  if (!vlan) return `VLAN quản trị ${vlanId} chưa có trong thiết kế. Khai báo lại VLAN hoặc chọn VLAN khác trong mẫu.`;
  const device = findDevice(workspace.project.device)!;
  const os = device.os!;
  const format = switchInputFormat(os)!;
  const platform = { ...workspace.project.platform };
  const lines = (platform.vlans ?? '').split(/\r?\n/);
  const matches = lines.flatMap((line, index) => {
    const fields = split(line, os);
    return fields[os === 'Junos OS' ? 1 : 0] === vlanId ? [index] : [];
  });
  if (matches.length > 1) return `VLAN quản trị ${vlanId} xuất hiện nhiều lần trong thiết kế.`;
  if (!matches.length) {
    const line = switchVlanLine(format, vlan);
    lines.push(line);
    matches.push(lines.length - 1);
  }
  if (os === 'AOS-CX') {
    const svis = (platform.svis ?? '').split(/\r?\n/);
    const found = svis.flatMap((line, index) => line.trim().split(/\s+/)[0] === vlanId ? [index] : []);
    if (found.length > 1) return `SVI quản trị ${vlanId} xuất hiện nhiều lần.`;
    if (found.length) svis[found[0]] = cidr ? `${vlanId} ${cidr}` : '';
    else if (cidr) svis.push(`${vlanId} ${cidr}`);
    platform.svis = svis.filter((line) => line.trim()).join('\n');
  } else {
    const index = matches[0];
    const fields = split(lines[index], os);
    if (fields.length > 3) return `Kiểm tra cú pháp dòng VLAN quản trị ${vlanId} trước khi gán IP.`;
    lines[index] = [fields[0], fields[1], ...(cidr ? [cidr] : [])].join(csv.has(os) ? ',' : ' ');
  }
  platform.vlans = lines.filter((line) => line.trim()).join('\n');
  return { ...workspace, project: { ...workspace.project, platform } };
}

export function switchAddresses(workspace: WorkspaceDraft): string[] {
  return managementVlans(workspace).flatMap(({ cidr }) => {
    const address = parseCidr(cidr);
    return address ? [address.address] : [];
  });
}
