import { compileFortiServices, network } from './assistantFortiServices.ts';
import { compileFortiWan } from './assistantFortiWan.ts';
import type { NetworkIntent } from './assistantNetworkInput.ts';
import type { DeviceCatalogEntry, ExportFile, ProjectInput } from './model.ts';
import { portNameMap } from './portRange.ts';
import { parseCidr } from './validator.ts';
import { readBranchCli, requireBranchFields } from './assistantServiceReadback.ts';

export interface NetworkTrafficDesign {
  hosts: string[];
  vlans: { id: number; label: string; port: string; parent?: string }[];
  forwarding: ReturnType<typeof compileFortiServices>['forwarding'];
  sdwan?: { zone: string; probes: string[]; members: { port: string; cidr: string; gateway: string }[] };
}

// Work only with gateway addresses in the validated topology. A switch SVI or a
// second router in the same subnet does not prove the actual gateway of an endpoint.
export function compileNetworkServices(intent: NetworkIntent, device: DeviceCatalogEntry, project: ProjectInput, interfaceCli: string,
  primaryHost?: string, inspectTraffic = false) {
  const host = project.device.hostname;
  const requests = intent.services?.filter(item => item.firewall === host) ?? [];
  const routes = intent.staticRoutes?.filter(item => item.host === host) ?? [];
  const egress = intent.egressPolicies?.filter(item => item.host === host) ?? [];
  const uplinks = intent.uplinks?.filter(item => item.host === host) ?? [];
  const [sdwan, duplicate] = intent.sdwan?.filter(item => item.host === host) ?? [];
  if (duplicate) throw Error(`Khai báo một zone SD-WAN chính/dự phòng trên ${host}.`);
  const hasServices = Boolean(requests.length || routes.length || egress.length || sdwan || uplinks.some(item => item.gateway));
  if (!hasServices && !inspectTraffic) return;
  const exportedInterfaces = readBranchCli(interfaceCli);
  const interfaces = new Map<string, string>();
  for (const row of project.physical) if (row.cidr) interfaces.set(row.port, row.cidr);
  for (const row of project.aggregates) {
    if (row.cidr) interfaces.set(row.name, row.cidr);
    requireBranchFields(exportedInterfaces, 'system interface', row.name, {
      type: 'aggregate', member: row.members.slice().sort().map(port => `"${port}"`).join(' '),
    });
  }
  for (const row of project.vlans) if (row.cidr) interfaces.set(row.name, row.cidr);
  const gateways = intent.addresses.filter(a => a.host === host).map(a => {
    const tagged = project.vlans.find(row => Number(row.vlanId) === a.vlan);
    const name = tagged?.name ?? project.physical.find(row => row.cidr === a.cidr)?.port ??
      project.aggregates.find(row => row.cidr === a.cidr)?.name;
    const ip = parseCidr(a.cidr);
    if (!name || !ip || interfaces.get(name) !== a.cidr) throw Error('Planning và interface sinh ra không khớp cho VLAN ' + a.vlan);
    requireBranchFields(exportedInterfaces, 'system interface', name, {
      ip: ip.address + ' ' + ip.mask, mode: 'static',
      ...(tagged && { type: 'vlan', interface: '"' + tagged.parent + '"', vlanid: String(a.vlan) }),
    });
    return { ...a, name, ip, parent: tagged?.parent };
  });
  const lines = [...interfaces].map(([name, cidr]) => 'Interface ' + name + ' ' + cidr);
  const checks: string[] = [];
  const expected: { table: string; object: string; fields: Record<string, string> }[] = [];
  const addressNames = new Set<string>();
  for (const { port, cidr } of uplinks) {
    const ip = parseCidr(cidr)!;
    requireBranchFields(exportedInterfaces, 'system interface', port, { ip: ip.address + ' ' + ip.mask, mode: 'static' });
  }
  const cluster = intent.ha.find(pair => pair.a === host);
  const target = primaryHost ?? host;
  const names = portNameMap(device.ports);
  const canonicalPort = (input: string) => sdwan?.zone.toLowerCase() === input.toLowerCase() ? sdwan.zone
    : [...interfaces.keys()].find(name => name.toLowerCase() === input.toLowerCase()) ?? names.get(input.toLowerCase()) ?? input;
  let sdwanFiles: Map<string, string> | undefined;
  const sdwanUplinks = sdwan?.members.map(port => uplinks.find(item => item.port === names.get(port.toLowerCase()))) ?? [];
  if (sdwan) {
    const usedNames = [...device.reservedNames, ...project.aggregates.map(row => row.name), ...project.vlans.map(row => row.name)];
    if (usedNames.some(name => name.toLowerCase() === sdwan.zone.toLowerCase())) {
      throw Error(`Zone ${sdwan.zone} trên ${host} trùng tên interface hoặc tên dành riêng.`);
    }
    const [main, backup] = sdwanUplinks;
    if (main && main === backup) throw Error(`Cần hai cổng khác nhau cho SD-WAN trên ${host}.`);
    if (!main?.gateway || !backup?.gateway) {
      throw Error(`SD-WAN trên ${host} cần IPv4/CIDR và gateway trong khai báo WAN của ${sdwan.members.join(' và ')}.`);
    }
    sdwan.members = [main.port, backup.port];
    const body = [
      `SD-WAN zone ${sdwan.zone}`,
      `SD-WAN member 1 ${main.port} ${main.cidr} gateway ${main.gateway}`,
      `SD-WAN member 2 ${backup.port} ${backup.cidr} gateway ${backup.gateway}`,
      `SD-WAN health-check WAN-PING ping ${sdwan.probes.join(' ')}`,
      `SD-WAN default-route ${sdwan.routeId} ${sdwan.zone}`,
      'SD-WAN failover 1 WAN-FAILOVER 1 2',
    ].join('\n');
    const result = compileFortiWan(device, target, body, cluster);
    sdwanFiles = new Map(result.files.map(file => [file.name, file.text]));
    const cli = sdwanFiles.get(target + '-sdwan.cli') ?? '';
    const start = cli.lastIndexOf('\nconfig router static\n');
    if (start < 0) throw Error(`CLI SD-WAN của ${host} thiếu default route.`);
    requireBranchFields(readBranchCli(cli.slice(start + 1)), 'router static', String(sdwan.routeId), {
      dst: '0.0.0.0 0.0.0.0', 'sdwan-zone': `"${sdwan.zone}"`,
    });
    checks.push(`- ${host} · ${result.summary}`);
  }
  for (const wan of uplinks) if (wan.gateway && !sdwanUplinks.includes(wan)) {
    throw Error(`Gateway WAN của ${host} ${wan.port} cần đi cùng member SD-WAN. Với WAN riêng, khai gateway trực tiếp trong Route.`);
  }
  for (const route of routes) {
    route.port = canonicalPort(route.port);
    lines.push(`Static route ${route.id} tới ${route.destination} qua ${route.gateway} trên ${route.port}`);
    expected.push({ table: 'router static', object: String(route.id),
      fields: { dst: network(route.destination)!.cli, gateway: route.gateway, device: `"${route.port}"` } });
    checks.push(`- ${host} · route ${route.id} · ${route.destination} qua ${route.gateway} trên ${route.port}.`);
  }
  function sourceGateway(vlan: number) {
    const source = gateways.find(item => item.vlan === vlan);
    if (!source) throw Error(host + ' cần IP gateway và cổng từ planning của VLAN ' + vlan + '.');
    if (source.ip.first === source.ip.last) throw Error('VLAN nguồn có subnet /32 chỉ chứa gateway, cần subnet cho endpoint.');
    return source;
  }
  function addAddress(name: string, cidr: string) {
    if (addressNames.has(name)) return;
    addressNames.add(name);
    lines.push(`Address ${name} ${cidr}`);
    expected.push({ table: 'firewall address', object: name, fields: { subnet: network(cidr)!.cli } });
  }
  function addPolicy(flow: { id: number; name: string; source: ReturnType<typeof sourceGateway>; destination: string; destinationObject: string;
    port: string; service: string; action: 'accept' | 'deny'; nat: boolean }) {
    const { id, name, source, destination, destinationObject, port, service, action, nat } = flow;
    const sourceObject = 'SRC_V' + source.vlan;
    const subnet = [24, 16, 8, 0].map(shift => (source.ip.first >>> shift) & 255).join('.');
    addAddress(sourceObject, subnet + '/' + source.cidr.split('/')[1]);
    addAddress(destinationObject, destination);
    const translation = nat ? 'enable' : 'disable';
    lines.push(`Policy ${id} ${name} từ ${source.name} ${sourceObject} đến ${port} ${destinationObject} dịch vụ ${service} ${action} NAT ${translation}`);
    expected.push({ table: 'firewall policy', object: String(id), fields: { name: `"${name}"`,
      srcintf: `"${source.name}"`, dstintf: `"${port}"`, srcaddr: `"${sourceObject}"`, dstaddr: `"${destinationObject}"`,
      service: `"${service}"`, action, schedule: '"always"', logtraffic: 'all', ...(action === 'accept' && { nat: translation }) } });
  }
  const ids = new Set<number>();
  for (const flow of requests) {
    if (ids.has(flow.sourceVlan)) throw Error('Có hai khai báo chỉ cho phép cho cùng VLAN ' + flow.sourceVlan + ' trên ' + host + '. Ghi một đích và dịch vụ duy nhất.');
    ids.add(flow.sourceVlan);
    const source = sourceGateway(flow.sourceVlan);
    const server = parseCidr(flow.destination + '/32')!;
    const target = gateways.find(a => a.ip.first <= server.first && server.last <= a.ip.last);
    if (!target) throw Error('Chưa có VLAN đích kết nối trực tiếp trên ' + host + ' cho máy chủ ' + flow.destination + '. Cần IP planning của gateway đích.');
    if (source.vlan === target.vlan) throw Error('Máy chủ cùng VLAN nguồn. Traffic nội bộ Layer 2 không đi qua firewall policy này.');
    const prefix = target.cidr.split('/')[1];
    if (!parseCidr(flow.destination + '/' + prefix) || intent.addresses.some(a => a.host === host && a.cidr.split('/')[0] === flow.destination))
      throw Error('Đích phải là IP host dùng được trên VLAN đích. Địa chỉ gateway của firewall thuộc local-in.');
    const id = flow.sourceVlan;
    addPolicy({ id, name: 'ALLOW_V' + id, source, destination: flow.destination + '/32', destinationObject: 'DST_V' + id,
      port: target.name, service: flow.service, action: 'accept', nat: false });
    checks.push('- VLAN ' + id + ' → ' + host + ' (' + source.name + ' → ' + target.name + ') → ' + flow.destination +
      ' · ' + flow.service + ' · policy ' + id + '. Gateway nguồn ' + source.ip.address + ', gateway trả về của VLAN ' + target.vlan + ' là ' + target.ip.address + '.');
  }
  for (const flow of egress) {
    flow.port = canonicalPort(flow.port);
    const uplink = uplinks.find(item => item.port === flow.port);
    const zone = sdwan?.zone === flow.port ? sdwan : undefined;
    if (!zone && !uplink) throw Error(`Policy ${flow.id} trên ${host} cần zone SD-WAN hoặc cổng WAN có IPv4/CIDR đã khai báo cho ${flow.port}.`);
    if (ids.has(flow.sourceVlan)) throw Error(`VLAN ${flow.sourceVlan} trên ${host} đang có điều kiện PermitOnly. Gỡ mâu thuẫn trước khi thêm policy WAN.`);
    const source = sourceGateway(flow.sourceVlan);
    addPolicy({ ...flow, source, name: 'WAN_P' + flow.id, destinationObject: 'DST_P' + flow.id });
    const outgoingIps = zone ? sdwanUplinks.map(wan => `${wan!.port} ${wan!.cidr.split('/')[0]}`).join(' hoặc ') : uplink!.cidr.split('/')[0];
    const natCheck = flow.action === 'deny' ? 'chặn' : flow.nat ? 'SNAT dùng IP ' + outgoingIps : 'NAT tắt, đối chiếu route trả về ở upstream';
    checks.push(`- ${host} · policy ${flow.id} · VLAN ${source.vlan} (${source.name}) → ${flow.port} → ${flow.destination} · ${flow.service} · ${natCheck}.`);
  }
  const result = compileFortiServices(device, target, lines.join('\n'), interfaces,
    cluster && { a: cluster.a, b: cluster.b, primary: primaryHost }, sdwan);
  const exported = readBranchCli(result.files.find(f => f.name === target + '-services.cli')?.text ?? '');
  if ((exported.get('firewall policy')?.size ?? 0) !== requests.length + egress.length || (exported.get('router static')?.size ?? 0) !== routes.length)
    throw Error('Danh sách route hoặc policy trong CLI xuất khác thiết kế.');
  for (const fact of expected) requireBranchFields(exported, fact.table, fact.object, fact.fields);
  const traffic: NetworkTrafficDesign | undefined = inspectTraffic ? {
    hosts: cluster ? [cluster.a, cluster.b] : [host],
    vlans: gateways.map(gateway => ({ id: gateway.vlan, label: intent.vlans.find(vlan => vlan.id === gateway.vlan)!.name,
      port: gateway.name, parent: gateway.parent })),
    forwarding: result.forwarding,
    ...(sdwan && { sdwan: { zone: sdwan.zone, probes: sdwan.probes,
      members: sdwanUplinks.map(wan => ({ port: wan!.port, cidr: wan!.cidr, gateway: wan!.gateway! })) } }),
  } : undefined;
  if (!hasServices) return { files: [], checks, traffic };
  const directory = cluster ? `clusters/${cluster.a}--${cluster.b}/${primaryHost ? 'primary-' + primaryHost + '/' : ''}service/`
    : 'devices/' + host + '/service/';
  const files: ExportFile[] = result.files.map(f => {
    const cli = f.name.endsWith('.cli');
    const wanText = sdwanFiles?.get(cli ? target + '-sdwan.cli' : f.name);
    const text = !wanText ? f.text : cli ? [wanText.trimEnd(), f.text].filter(Boolean).join('\n\n')
      : f.text + '\n\n## SD-WAN\n\n' + wanText;
    return { ...f, text, name: directory + f.name,
      ...(sdwan && cli && { title: 'SD-WAN, route và policy · ' + target }),
      ...(cluster && cli && { detail: primaryHost ? `Dùng một lần trên Primary ${primaryHost} sau khi nạp interfaces và hoàn tất precheck.`
        : `Cấu hình dịch vụ dùng chung của ${cluster.a}/${cluster.b}. Nạp trên Primary sau khi xác minh và áp dụng interfaces.` }) };
  });
  return { files, checks, traffic };
}
