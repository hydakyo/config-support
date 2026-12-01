import { normalizeRequest } from './assistantIntent.ts';

const headers: Record<string, string[]> = {
  host: ['host', 'hostname', 'thiết bị', 'tên thiết bị'], model: ['model', 'sku'], firmware: ['firmware', 'version', 'phiên bản'], build: ['build'], revision: ['revision', 'hardware revision'],
  vlan: ['vlan', 'vlan id', 'vlanid'], name: ['name', 'tên', 'tên vlan', 'vlan name'], id: ['link', 'id', 'link id', 'mã link'],
  hostA: ['host a', 'hostname a', 'thiết bị a', 'device a'], hostB: ['host b', 'hostname b', 'thiết bị b', 'device b'],
  portA: ['port a', 'cổng a', 'interface a'], portB: ['port b', 'cổng b', 'interface b'],
  mode: ['mode', 'chế độ'], allowed: ['vlans', 'allowed vlans', 'allowed vlan', 'vlan list', 'vlan cho phép'], native: ['native vlan', 'vlan native'],
  cidr: ['cidr', 'ip/cidr', 'ip/prefix', 'ip address/cidr'], from: ['from', 'nguồn', 'source'], to: ['to', 'đích', 'destination'],
  accessPorts: ['access ports', 'access port', 'cổng access'],
  firewall: ['firewall', 'firewall hostname'], sourceVlan: ['source vlan', 'vlan nguồn'],
  onlyService: ['only service', 'dịch vụ duy nhất'], server: ['server ipv4', 'ipv4 máy chủ'],
};
const keys = new Map(Object.entries(headers).flatMap(([key, aliases]) => aliases.map(a => [normalizeRequest(a), key] as const)));
const layouts = [
  { record: 'Node', columns: ['host', 'model', 'firmware', 'build', 'revision'], required: 3 },
  { record: 'Link', columns: ['id', 'hostA', 'portA', 'hostB', 'portB', 'mode', 'allowed', 'native'], required: 7 },
  { record: 'IP', columns: ['host', 'vlan', 'cidr'], required: 3 }, { record: 'Path', columns: ['from', 'to', 'vlan'], required: 3 },
  { record: 'Access', columns: ['host', 'accessPorts', 'vlan'], required: 3 },
  { record: 'PermitOnly', columns: ['firewall', 'sourceVlan', 'onlyService', 'server'], required: 4 },
  { record: 'VLAN', columns: ['vlan', 'name'], required: 2 },
];
/** Convert familiar planning tables by their column names; no topology inferred from workbook order or filenames. */
export function planningTableText(rows: readonly string[]) {
  let layout: typeof layouts[number] | undefined;
  let indices: number[] = [];
  let headerWidth = 0;
  let planning = false;
  const result: string[] = [];
  for (const [i, raw] of rows.entries()) {
    if (!raw.trim()) continue;
    if (/^topology$/i.test(raw.trim())) { planning = true; layout = undefined; continue; }
    const cells = raw.split('\t').map(cell => cell.trim());
    const names = cells.map(c => keys.get(normalizeRequest(c)));
    const identified = layouts.find(candidate => candidate.columns.slice(0, candidate.required).every(key => names.includes(key)));
    if (identified) {
      if (names.some(n => !n || !identified.columns.includes(n)) || new Set(names).size !== names.length)
        throw Error('Bảng planning dòng ' + (i + 1) + ' có cột trùng hoặc chưa ánh xạ. Giữ các trường thuộc cùng một loại đối tượng.');
      layout = identified; indices = layout.columns.map(key => names.indexOf(key)); headerWidth = cells.length; planning = true; continue;
    }
    if (layout) {
      if (cells.length > headerWidth || indices.slice(0, layout.required).some(index => !cells[index]))
        throw Error('Bảng ' + layout.record + ' dòng ' + (i + 1) + ' thiếu trường hoặc vượt số cột.');
      result.push([layout.record, ...indices.map(index => index < 0 ? '' : cells[index] ?? '')].join('\t').trimEnd());
    } else result.push(raw);
  }
  return (planning ? ['Topology', ...result] : result).join('\n');
}
