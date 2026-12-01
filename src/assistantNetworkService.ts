import { compileFortiServices } from './assistantFortiServices.ts';
import type { NetworkIntent, NetworkService } from './assistantNetworkInput.ts';
import type { DeviceCatalogEntry, ExportFile, ProjectInput } from './model.ts';
import { parseCidr } from './validator.ts';
import { readBranchCli, requireBranchFields } from './assistantServiceReadback.ts';

// Work only with gateway addresses in the validated topology. A switch SVI or a
// second router in the same subnet does not prove the actual gateway of an endpoint.
export function compileNetworkServices(intent: NetworkIntent, device: DeviceCatalogEntry, project: ProjectInput,
  requests: readonly NetworkService[], interfaceCli: string) {
  const host = project.device.hostname;
  const exportedInterfaces = readBranchCli(interfaceCli);
  const interfaces = new Map<string, string>();
  for (const row of project.physical) if (row.cidr) interfaces.set(row.port, row.cidr);
  for (const row of project.vlans) if (row.cidr) interfaces.set(row.name, row.cidr);
  const gateways = intent.addresses.filter(a => a.host === host).map(a => {
    const tagged = project.vlans.find(row => Number(row.vlanId) === a.vlan);
    const name = tagged?.name ?? project.physical.find(row => row.cidr === a.cidr)?.port;
    const ip = parseCidr(a.cidr);
    if (!name || !ip || interfaces.get(name) !== a.cidr) throw Error('Planning và interface sinh ra không khớp cho VLAN ' + a.vlan);
    requireBranchFields(exportedInterfaces, 'system interface', name, {
      ip: ip.address + ' ' + ip.mask, mode: 'static',
      ...(tagged && { type: 'vlan', interface: '"' + tagged.parent + '"', vlanid: String(a.vlan) }),
    });
    return { ...a, name, ip };
  });
  const lines = [...interfaces].map(([name, cidr]) => 'Interface ' + name + ' ' + cidr);
  const checks: string[] = [];
  const expected: { table: string; object: string; fields: Record<string, string> }[] = [];
  const ids = new Set<number>();
  for (const flow of requests) {
    if (ids.has(flow.sourceVlan)) throw Error('Có hai khai báo chỉ cho phép cho cùng VLAN ' + flow.sourceVlan + ' trên ' + host + '. Ghi một đích và dịch vụ duy nhất.');
    ids.add(flow.sourceVlan);
    const source = gateways.find(a => a.vlan === flow.sourceVlan);
    if (!source) throw Error(host + ' cần IP gateway và cổng từ planning của VLAN ' + flow.sourceVlan + '.');
    if (source.ip.first === source.ip.last) throw Error('VLAN nguồn có subnet /32 chỉ chứa gateway, cần subnet cho endpoint.');
    const server = parseCidr(flow.destination + '/32')!;
    const target = gateways.find(a => a.ip.first <= server.first && server.last <= a.ip.last);
    if (!target) throw Error('Chưa có VLAN đích kết nối trực tiếp trên ' + host + ' cho máy chủ ' + flow.destination + '. Cần IP planning của gateway đích.');
    if (source.vlan === target.vlan) throw Error('Máy chủ cùng VLAN nguồn. Traffic nội bộ Layer 2 không đi qua firewall policy này.');
    const prefix = target.cidr.split('/')[1];
    if (!parseCidr(flow.destination + '/' + prefix) || intent.addresses.some(a => a.host === host && a.cidr.split('/')[0] === flow.destination))
      throw Error('Đích phải là IP host dùng được trên VLAN đích. Địa chỉ gateway của firewall thuộc local-in.');
    const id = flow.sourceVlan;
    const net = [24, 16, 8, 0].map(shift => (source.ip.first >>> shift) & 255).join('.');
    lines.push('Address SRC_V' + id + ' ' + net + '/' + source.cidr.split('/')[1],
      'Address DST_V' + id + ' ' + flow.destination + '/32',
      'Policy ' + id + ' ALLOW_V' + id + ' từ ' + source.name + ' SRC_V' + id + ' đến ' + target.name + ' DST_V' + id + ' dịch vụ ' + flow.service + ' cho phép NAT tắt');
    expected.push(
      {table: 'firewall address', object: 'SRC_V' + id, fields: {subnet: net + ' ' + source.ip.mask}},
      {table: 'firewall address', object: 'DST_V' + id, fields: {subnet: flow.destination + ' 255.255.255.255'}},
      {table: 'firewall policy', object: String(id), fields: {srcintf: '"' + source.name + '"', dstintf: '"' + target.name + '"',
        srcaddr: '"SRC_V' + id + '"', dstaddr: '"DST_V' + id + '"', service: '"' + flow.service + '"',
        action: 'accept', schedule: '"always"', nat: 'disable', logtraffic: 'all'}},
    );
    checks.push('- VLAN ' + id + ' → ' + host + ' (' + source.name + ' → ' + target.name + ') → ' + flow.destination +
      ' · ' + flow.service + ' · policy ' + id + '. Gateway nguồn ' + source.ip.address + ', gateway trả về của VLAN ' + target.vlan + ' là ' + target.ip.address + '.');
  }
  const result = compileFortiServices(device, host, lines.join('\n'), interfaces);
  const exported = readBranchCli(result.files.find(f => f.name === host + '-services.cli')?.text ?? '');
  if (exported.get('firewall policy')?.size !== requests.length) throw Error('Danh sách policy trong CLI xuất khác thiết kế.');
  for (const fact of expected) requireBranchFields(exported, fact.table, fact.object, fact.fields);
  const directory = 'devices/' + host + '/service/';
  const files: ExportFile[] = result.files.map(f => ({ name: directory + f.name, text: f.text }));
  return { files, checks };
}
