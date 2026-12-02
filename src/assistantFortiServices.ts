import { isUnicastIpv4, integerInRange, parseCidr, validHostname } from './validator.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { forwardingSegments, verifyForwardingPath } from './assistantForwarding.ts';
import type { DeviceCatalogEntry } from './model.ts';
import type { NetworkSdwanFailover, NetworkService } from './assistantNetworkInput.ts';

export const fortiServiceExample = [
  'Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-HQ',
  'Interface port9 192.0.2.2/30',
  'Interface port10 10.20.0.1/24',
  'Static route 10 tới 198.51.100.0/24 qua 192.0.2.1 trên port9',
  'Address USERS 10.20.0.0/24',
  'Address APP 198.51.100.22/32',
  'Policy 100 WEB từ port10 USERS đến port9 APP dịch vụ HTTPS cho phép NAT bật',
].join('\n');

const reference = 'https://docs.fortinet.com/document/fortigate/7.6.7/';
const sources = [
  reference + 'cli-reference/200835411/config-router-static',
  reference + 'cli-reference/306021697/config-firewall-address',
  reference + 'administration-guide/656084/firewall-policy',
  reference + 'administration-guide/139692',
  reference + 'administration-guide/363127/local-in-policy',
];
export function network(value: string) {
  const [address, prefix, extra] = value.split('/');
  if (extra !== undefined || !integerInRange(prefix ?? '', 0, 32) ||
    !(isUnicastIpv4(address) || value === '0.0.0.0/0')) return;
  const num = address.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);
  const size = 2 ** (32 - Number(prefix));
  if (num % size) return;
  const mask = [24, 16, 8, 0].map(shift => ((2 ** 32 - size) >>> shift) & 255).join('.');
  return { cli: address + ' ' + mask, first: num, last: num + size - 1 };
}
type Evidence = { line: number; body: string };
type Address = { cidr: NonNullable<ReturnType<typeof network>>; source: Evidence };
type Policy = { id: string; name: string; src: string; dst: string; from: string; to: string; service: NetworkService['service']; action: 'accept' | 'deny'; nat: 'enable' | 'disable'; source: Evidence };
type Route = { id: string; cidr: NonNullable<ReturnType<typeof network>>; gateway: string; port: string; source: Evidence };
const validName = (value: string) => /^[a-z0-9][a-z0-9_-]{0,30}$/i.test(value);
const quoted = (value: string) => '"' + value + '"';
function section(name: string, objects: string[][]) {
  return objects.length ? ['config ' + name, ...objects.flatMap(lines => lines.map(line => '    ' + line)), 'end', ''].join('\n') : '';
}
export function isFortiServiceIntent(text: string) {
  return /(?:^|\n)\s*(?:static route|route tĩnh|tuyến tĩnh|address\s+\S+\s+\d|policy\s+\d+)\b/iu.test(text);
}

// Amend a single outgoing interface only when the user names the policy and its
// egress explicitly. The resulting order is always recompiled from the beginning.
export function amendPolicyEgress(order: string, request: string) {
  const text = request.trim().normalize('NFC');
  const match = /^(?:(?:doi|sua|cap nhat)\s+)?(?:cong ra (?:cua )?policy (\d+)|policy (\d+) (?:di ra|ra|(?:dung )?cong ra))\s+(?:(?:thanh|sang|la)\s+)?([a-z0-9](?:[a-z0-9_.-]{0,13}[a-z0-9_-])?)[.!]?$/d.exec(normalizeRequest(text));
  if (!match) return;
  const id = match[1] ?? match[2], port = text.slice(...match.indices![3]);
  if (port.toLowerCase() !== match[3]) throw new Error('Dùng đúng tên CLI của interface.');
  const lines = order.split('\n');
  const index = lines.findIndex(line => /^Policy\s+(\d+)\s+/i.exec(line.trim())?.[1] === id);
  if (index < 0) throw new Error('Chưa có policy ' + id + ' trong yêu cầu hiện tại.');
  const old = /^(\s*Policy\s+\d+\s+\S+\s+(?:từ|from)\s+\S+\s+\S+\s+(?:đến|to)\s+)\S+(\s+.+)$/iu.exec(lines[index]);
  if (!old) throw new Error('Chưa xác minh được cổng ra hiện tại của policy ' + id + '.');
  lines[index] = old[1] + port + old[2];
  return lines.join('\n');
}

export function supportsFortiServiceDesign(entry: DeviceCatalogEntry) {
  return entry.fortios && entry.version === '7.6.7' && entry.build === '3704' && !entry.cloudProvider && !entry.hypervisor;
}

type FortiServiceCluster = { a: string; b: string; primary?: string };

/** Greenfield IPv4 unicast in root VDOM, VRF 0. Parse every source line before emitting any file. */
export function compileFortiServices(entry: DeviceCatalogEntry, hostname: string, input: string, topologyInterfaces?: ReadonlyMap<string, string>,
  cluster?: FortiServiceCluster, sdwan?: NetworkSdwanFailover) {
  if (!validHostname(hostname) || !supportsFortiServiceDesign(entry)) throw new Error('Bộ sinh route và policy này hỗ trợ FortiGate vật lý chạy FortiOS 7.6.7 build 3704.');
  const links = new Map<string, { ip: NonNullable<ReturnType<typeof parseCidr>>, source: Evidence }>();
  const addresses = new Map<string, Address>(), policies: Policy[] = [], routes: Route[] = [];
  const fail = (line: number, reason: string): never => { throw new Error('Dòng ' + line + ' · ' + reason); };
  const rows = input.split(/\r?\n/).map((body, index) => ({ body: body.trim(), line: index + 1 })).filter(row => row.body);
  for (const source of rows) {
    const { line, body } = source;
    let m;
    if ((m = /^(?:Interface|Cổng)\s+(\S+)\s+(\S+)(?:\s+VRF\s+(\d+))?$/iu.exec(body))) {
      const [, port, cidr, vrf] = m, ip = parseCidr(cidr);
      if (vrf !== undefined && vrf !== '0') fail(line, 'Chỉ đối chiếu connected và static route trong VRF 0, VDOM root.');
      const catalogPort = entry.ports.find(p => p.name === port && p.physical && p.cliNameVerified !== false);
      const validPort = topologyInterfaces
        ? topologyInterfaces.get(port) === cidr && /^[a-z0-9][a-z0-9_.-]{0,14}$/i.test(port)
        : catalogPort?.vlan && !/(?:mgmt|^ha\d*$)/i.test(port);
      if (!ip || !validPort || links.has(port)) throw new Error('Dòng ' + line + ' · Kiểm tra cổng data, IP host/CIDR, topology và cổng trùng.');
      if ([...links.values()].some(l => l.ip.first <= ip.last && ip.first <= l.ip.last)) fail(line, 'Hai interface có subnet chồng lấn.');
      links.set(port, { ip, source });
    } else if ((m = /^Address\s+(\S+)\s+(\S+)$/i.exec(body))) {
      const [, name, cidr] = m, range = network(cidr);
      if (!range || !validName(name) || /^all$|^none$/i.test(name) || [...addresses.keys()].some(key => key.toLowerCase() === name.toLowerCase())) throw new Error('Dòng ' + line + ' · Kiểm tra tên address và network/prefix.');
      addresses.set(name, { cidr: range, source });
    } else if ((m = /^(?:Static route|Route tĩnh|Tuyến tĩnh)\s+(\d+)\s+(?:tới|đến|to)\s+(\S+)\s+(?:qua|via)\s+(\S+)\s+(?:trên|on)\s+(\S+)$/iu.exec(body))) {
      const [, id, dst, gateway, port] = m, cidr = network(dst);
      if (!cidr || !integerInRange(id, 1, 65535) || !isUnicastIpv4(gateway) || routes.some(r => r.id === id || r.cidr.cli === cidr.cli)) throw new Error('Dòng ' + line + ' · Kiểm tra ID route, đích, gateway và route trùng.');
      routes.push({ id, cidr, gateway, port, source });
    } else if ((m = /^Policy\s+(\d+)\s+(\S+)\s+(?:từ|from)\s+(\S+)\s+(\S+)\s+(?:đến|to)\s+(\S+)\s+(\S+)\s+(?:dịch vụ|service)\s+(HTTPS|HTTP|DNS|PING|SSH)\s+(cho phép|chặn|accept|deny)\s+NAT\s+(bật|tắt|enable|disable)$/iu.exec(body))) {
      const [, id, name, from, src, to, dst, service, decision, translation] = m;
      const action = /^(cho phép|accept)$/iu.test(decision) ? 'accept' : 'deny';
      const nat = /^(bật|enable)$/iu.test(translation) ? 'enable' : 'disable';
      if (!integerInRange(id, 1, 65535) || !validName(name) || policies.some(p => p.id === id || p.name.toLowerCase() === name.toLowerCase()) || (action === 'deny' && nat === 'enable')) fail(line, 'ID, tên, action hoặc NAT của policy không hợp lệ.');
      policies.push({ id, name, from, to, src, dst, service: service.toUpperCase() as Policy['service'], action, nat, source });
    } else fail(line, 'Yêu cầu chưa được ánh xạ. Dùng mẫu Route và policy, mỗi dòng một đối tượng. Toàn bộ gói đang chờ.');
  }
  if (!topologyInterfaces && !sdwan && !routes.length && !addresses.size && !policies.length) throw new Error('Chưa có route, address hoặc policy trong yêu cầu.');
  if (topologyInterfaces && links.size !== topologyInterfaces.size) throw new Error('Cần toàn bộ interface có CIDR trong topology để đối chiếu đường đi.');
  for (const r of routes) {
    if (sdwan && (Number(r.id) === sdwan.routeId || r.cidr.first === 0 && r.cidr.last === 2 ** 32 - 1)) {
      fail(r.source.line, `Route trùng ID ${sdwan.routeId} hoặc prefix của default route qua zone ${sdwan.zone}.`);
    }
    if (sdwan?.members.includes(r.port)) fail(r.source.line, `Cổng ${r.port} là member SD-WAN. Kiểm tra lại đích route và zone ${sdwan.zone}.`);
    const ip = links.get(r.port)?.ip, gw = network(r.gateway + '/32')!.first;
    if (!ip || r.gateway === ip.address || gw < ip.first || gw > ip.last || (ip.last - ip.first > 1 && (gw === ip.first || gw === ip.last))) fail(r.source.line, 'Gateway phải là host khác trên subnet của interface đã khai báo.');
  }
  const table = forwardingSegments([
    ...[...links].map(([port, { ip }]) => ({ first: ip.first, last: ip.last, port, kind: 'connected' as const, label: 'connected ' + port })),
    ...routes.map(r => ({ ...r.cidr, port: r.port, gateway: r.gateway, kind: 'static' as const, label: 'route ' + r.id })),
    // The topology compiler has already rendered and validated the two real WAN next hops.
    ...(sdwan ? [{ first: 0, last: 2 ** 32 - 1, port: sdwan.zone, kind: 'static' as const, label: 'default route ' + sdwan.routeId }] : []),
  ]);
  const localIps = new Set([...links.values()].map(link => link.ip.address));
  const paths = sdwan?.probes.map(probe => verifyForwardingPath(table, network(probe + '/32')!, sdwan.zone, 'SD-WAN · ping health-check ' + probe)) ?? [];
  for (const [i, p] of policies.entries()) {
    if (sdwan && (sdwan.members.includes(p.from) || sdwan.members.includes(p.to))) fail(p.source.line, `Policy qua SD-WAN phải dùng zone ${sdwan.zone}.`);
    if (p.from === p.to || !links.has(p.from) || !(links.has(p.to) || p.to === sdwan?.zone) || !addresses.has(p.src) || !addresses.has(p.dst)) fail(p.source.line, 'Policy thiếu interface hoặc address đã định nghĩa, hoặc dùng cùng cổng vào và ra.');
    const covers = (a: string, b: string) => addresses.get(a)!.cidr.first <= addresses.get(b)!.cidr.first && addresses.get(a)!.cidr.last >= addresses.get(b)!.cidr.last;
    if (policies.slice(0, i).some(prev => p.from === prev.from && p.to === prev.to && p.service === prev.service && covers(prev.src, p.src) && covers(prev.dst, p.dst))) fail(p.source.line, 'Policy bị che bởi policy trước đó trong cùng yêu cầu.');
    const context = 'Dòng ' + p.source.line + ' · Policy ' + p.id;
    for (const endpoint of [p.src, p.dst]) {
      const range = addresses.get(endpoint)!.cidr;
      if (range.first !== range.last) continue;
      const host = range.cli.split(' ')[0];
      if (localIps.has(host)) fail(p.source.line, 'Policy ' + p.id + ' · ' + endpoint + ' là IP của chính FortiGate. Cần đối chiếu local-in/local-out.');
      const unusable = [...links.values()].some(({ ip }) => ip.last - ip.first > 1 && (range.first === ip.first || range.first === ip.last));
      if (unusable) fail(p.source.line, 'Policy ' + p.id + ' · ' + host + ' là địa chỉ network/broadcast của subnet kết nối trực tiếp.');
    }
    paths.push(verifyForwardingPath(table, addresses.get(p.dst)!.cidr, p.to, context + ' · đích ' + p.dst));
    paths.push(verifyForwardingPath(table, addresses.get(p.src)!.cidr, p.from, context + ' · đường về ' + p.src));
  }
  const sections = [
    section('firewall address', [...addresses].map(([name, addr]) => ['edit ' + quoted(name), '    set subnet ' + addr.cidr.cli, 'next'])),
    section('router static', routes.map(r => ['edit ' + r.id, '    set dst ' + r.cidr.cli, '    set gateway ' + r.gateway, '    set device ' + quoted(r.port), 'next'])),
    section('firewall policy', policies.map(p => ['edit ' + p.id, '    set name ' + quoted(p.name), '    set srcintf ' + quoted(p.from), '    set dstintf ' + quoted(p.to), '    set srcaddr ' + quoted(p.src), '    set dstaddr ' + quoted(p.dst), '    set action ' + p.action, '    set schedule "always"', '    set service ' + quoted(p.service), '    set logtraffic all', ...(p.action === 'accept' ? ['    set nat ' + p.nat] : []), 'next'])),
  ].filter(Boolean);
  const rollback = [
    section('firewall policy', policies.toReversed().map(p => ['delete ' + p.id])),
    section('router static', routes.toReversed().map(r => ['delete ' + r.id])),
    section('firewall address', [...addresses.keys()].reverse().map(name => ['delete ' + quoted(name)])),
  ].join('\n').trim();
  const deployment = cluster ? `Cụm FGCP A/P mới ${cluster.a}/${cluster.b}. Thực hiện trên Primary đã xác minh.` : 'Thiết bị mới, standalone.';
  const primaryCheck = cluster?.primary ? [`Đọc lại trạng thái HA trước khi nạp. Primary phải còn là ${cluster.primary} và hai node in-sync. Nếu đổi vai trò, đọc lại console trong Assistant và xuất gói theo Primary mới.`] : [];
  const clusterCheck = cluster ? ['Kiểm tra hai node in-sync và đối chiếu route, policy, địa chỉ SNAT sau khi chuyển vai trò có kiểm soát.'] : [];
  return {
    title: 'Route và firewall policy · ' + hostname,
    summary: 'Đã kiểm tra ' + routes.length + ' static route, ' + addresses.size + ' address và ' + policies.length + ' policy. Các dòng Interface là điều kiện hiện trạng cần đối chiếu trước khi áp dụng.',
    forwarding: {
      table,
      interfaces: new Map([...links].map(([port, { ip }]) => [port, ip])),
      policies: policies.map(({ id, name, from, to, service, action, nat, src, dst }) => ({ id, name, from, to, service, action, nat,
        source: addresses.get(src)!.cidr, destination: addresses.get(dst)!.cidr })),
    },
    files: [
      { name: '00-Precheck.md', text: ['# ' + hostname + ' · FortiOS ' + entry.version + ' build ' + entry.build, deployment, ...primaryCheck,
        'Xác nhận VDOM root, VRF 0, chế độ NAT/route và central NAT tắt. Đối chiếu connected route sau khi nạp interfaces và xác nhận các route hiện hữu. Dừng nếu có PBR, SD-WAN hay route hiện hữu tác động tới luồng. Sao lưu cấu hình.',
        'Dùng show firewall address, show router static và show firewall policy để xác nhận tên object và ID còn trống. Dừng nếu interface thuộc zone/SD-WAN hoặc policy cũ che rule. So sánh trực tiếp từng IP/cổng với thiết kế.',
        ...[...links.values()].map(l => '- ' + l.source.body), 'Xác nhận chính sách chạy mọi thời điểm và ghi log toàn bộ traffic. Thay đổi route có thể chuyển hướng lưu lượng ngay.'].join('\n') },
      { name: hostname + '-services.cli', text: sections.join('\n') },
      { name: '05-Verification.md', text: ['Kiểm tra trạng thái trên đúng VDOM. Đối chiếu prefix/next-hop và thứ tự policy, kiểm tra log bằng traffic nghiệp vụ được duyệt.', ...clusterCheck,
        'show firewall address', 'show router static', 'get router info routing-table all', 'show firewall policy'].join('\n') },
      { name: '06-Rollback.md', text: [deployment, ...primaryCheck,
        'Chỉ khi pre-check xác nhận các đối tượng mới hoàn toàn, chưa có tham chiếu phát sinh. Gỡ policy trước route và address, sau đó đối chiếu bảng định tuyến với backup.',
        '', '```', rollback, '```'].join('\n') },
      { name: '07-Validation.md', text: ['# Ánh xạ yêu cầu', ...rows.map(r => r.line + ' · ' + r.body), ...paths, 'Đã kiểm tra catalog, ID, subnet, gateway, liên kết đối tượng, policy bị che và đường đi/về theo prefix cụ thể nhất trong mô hình. Trạng thái thiết bị thật cần xác minh theo pre-check.', ...sources].join('\n') },
    ],
  };
}
