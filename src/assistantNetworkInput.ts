import { integerInRange, isUnicastIpv4, validHostname } from './validator.ts';
import { network } from './assistantFortiServices.ts';

export interface NetworkNode {
  hostname: string; model: string; version: string; build?: string; hardwareRevision?: string;
  baseline?: string | string[]; overrides?: string; dnsTransport?: 'cleartext' | 'dot' | 'doh'; dnsServerHostnames?: string;
}
export interface NetworkEndpoint { host: string; port: string }
// Member selections follow cable order. A logical link reserves every physical member at both ends.
export interface NetworkLinkEndpoint extends NetworkEndpoint { members?: string[] }
export interface NetworkLink {
  id: string; a: NetworkLinkEndpoint; b: NetworkLinkEndpoint; mode: 'access' | 'trunk'; vlans: number[]; nativeVlan?: number;
}
export interface NetworkHaPair {
  a: string; b: string; groupName: string; groupId: string; heartbeat1: string; heartbeat2: string; sessionPickup: boolean;
  priorityA?: string; priorityB?: string; lacpSecondary?: 'enable' | 'disable';
}
export interface NetworkService {
  firewall: string;
  sourceVlan: number;
  destination: string;
  service: 'HTTPS' | 'HTTP' | 'SSH' | 'DNS' | 'PING';
}
export interface NetworkUplink extends NetworkEndpoint { cidr: string; gateway?: string }
export interface NetworkSdwanFailover {
  host: string; zone: string; members: [string, string]; probes: string[]; routeId: number;
}
export interface NetworkStaticRoute extends NetworkEndpoint { id: number; destination: string; gateway: string }
export interface NetworkEgressPolicy extends NetworkEndpoint {
  id: number; sourceVlan: number; destination: string; service: NetworkService['service'];
  action: 'accept' | 'deny'; nat: boolean;
}
export interface NetworkIntent {
  kind: 'network-topology'; version: 1; project?: string; nodes: NetworkNode[]; links: NetworkLink[];
  vlans: { id: number; name: string }[]; addresses: { host: string; vlan: number; cidr: string }[];
  ha: NetworkHaPair[]; paths: { from: string; to: string; vlan: number }[];
  services?: NetworkService[];
  uplinks?: NetworkUplink[];
  sdwan?: NetworkSdwanFailover[];
  staticRoutes?: NetworkStaticRoute[];
  egressPolicies?: NetworkEgressPolicy[];
  accessPorts?: { host: string; ports: string; vlan: number }[];
}

export const assistantNetworkExample = [
  'Topology', 'Node CORE-A C9300-24T 17.15.6', 'Node FW-A FG-201G 7.6.7 3704',
  'VLAN 20 USERS', 'VLAN 90 NATIVE', 'Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20,90 90',
  'IP FW-A 20 192.0.2.1/24', 'IP FW-A 90 198.51.100.1/24', 'Path CORE-A FW-A 20',
].join('\n');

export const assistantNetworkHaExample = assistantNetworkExample + [
  '', 'Node FW-B FG-201G 7.6.7 3704', 'Link L2 CORE-A Gi1/0/2 FW-B port9 trunk 20,90 90',
  'HA FW-A FW-B EDGE 42 ha port16 on', 'Baseline FW-A standard',
].join('\n');

export const assistantNetworkHaLacpExample = [
  'Tạo topology thiết bị mới',
  'CORE-A là C1000-24T-4G-L 15.2(7)E14', 'FW-A là FG-200F FortiOS 7.6.7', 'FW-B là FG-200F FortiOS 7.6.7',
  'Nối LACP FABRIC cổng port1-2 của FW-A với port-channel 1 cổng Gi1/0/1-2 của CORE-A, trunk VLAN 20-39,90 native VLAN 90',
  'Nối FW-B LACP FABRIC cổng port1 và port2 với CORE-A port-channel 2 cổng Gi1/0/3-4, trunk VLAN 20-39,90 native VLAN 90',
  'VLAN 20-39 tên VLAN-{id}, gateway 10.1.{id}.1/24, riêng VLAN 20 tên USERS IP 10.1.120.1/24 trên FW-A',
  'VLAN 90 tên NATIVE', 'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
  'Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha + port16, session pickup bật, priority 220/120',
  'Dùng baseline khuyến nghị cho FW-A',
].join('.\n') + '.';

export const assistantBranchExample = [
  'Topology', 'Node ACCESS-01 C9300-24T 17.15.6', 'Node FW-BR FG-201G 7.6.7 3704',
  'VLAN 230 CAMERA', 'VLAN 90 SERVERS', 'Link L1 ACCESS-01 Gi1/0/1 FW-BR port9 trunk 230,90 90',
  'IP FW-BR 230 192.0.2.1/24', 'IP FW-BR 90 198.51.100.1/24',
  'Baseline FW-BR standard', 'Path ACCESS-01 FW-BR 230', 'PermitOnly FW-BR 230 HTTPS 198.51.100.25',
  'Access ACCESS-01 Gi1/0/10 230', 'Access ACCESS-01 Gi1/0/11 90',
].join('\n');

export function isAssistantNetworkInput(input: string) {
  const start = input.trimStart();
  return /^topology\s*(?:\r?\n|$)/i.test(start) ||
    (start.startsWith('{') && /"kind"\s*:\s*"network-topology"/.test(start));
}

function fail(message: string): never { throw new Error(message); }

export function readNetworkVlanList(value: string): number[] {
  const ids: number[] = [];
  for (const item of value.split(/[,;+]|\bva\b/i)) {
    const span = /^\s*(\d{1,4})(?:\s*(?:[-–]|den|toi)\s*(\d{1,4}))?\s*$/i.exec(item);
    if (!span) fail('VLAN của link cần ID hoặc dải, ví dụ 20-30,90.');
    const first = vlanId(span[1]), last = vlanId(span[2] ?? span[1]);
    if (first > last || ids.length + last - first + 1 > 256) fail('Dùng dải VLAN tăng dần và tối đa 256 VLAN mỗi link.');
    for (let id = first; id <= last; id++) ids.push(id);
  }
  return ids;
}

function parseRows(text: string) {
  let project: string | undefined;
  const nodes: NetworkNode[] = [], vlans: unknown[] = [], links: unknown[] = [], addresses: unknown[] = [], ha: unknown[] = [], paths: unknown[] = [];
  const services = [], accessPorts = [], uplinks = [], sdwan = [], staticRoutes = [], egressPolicies = [];
  for (const [row, line] of text.trim().split(/\r?\n/).entries()) {
    if (!row || !line.trim()) continue;
    const fields = line.includes('\t') ? line.trimEnd().split('\t').map(cell => cell.trim()) : line.trim().split(/\s+/);
    const [type, ...parts] = fields;
    const [one, two, three, four, five, six, seven, eight] = parts;
    switch (type.toLowerCase()) {
      case 'node':
        if (parts.length < 3 || parts.length > 5) break;
        nodes.push({ hostname: one, model: two, version: three, ...(four && { build: four }), ...(five && { hardwareRevision: five }) }); continue;
      case 'project':
        if (!parts.length || project) break;
        project = parts.join(' '); continue;
      case 'baseline':
      case 'override':
      case 'dnstransport': {
        if (parts.length < 2) break;
        const node = nodes.find(item => item.hostname === one);
        if (!node) fail(`Dòng ${row + 1} cần một node đã khai báo.`);
        const value = parts.slice(1).join(' ');
        if (type.toLowerCase() === 'baseline') {
          const previous = node.baseline === undefined ? [] : [node.baseline].flat();
          node.baseline = previous.length ? [...previous, value] : value;
        } else if (type.toLowerCase() === 'override') {
          node.overrides = node.overrides ? node.overrides + '; ' + value : value;
        } else {
          if (node.dnsTransport !== undefined || !['cleartext', 'dot', 'doh'].includes(two)) break;
          node.dnsTransport = two as NetworkNode['dnsTransport'];
          if (parts.length > 2) node.dnsServerHostnames = parts.slice(2).join(' ');
        }
        continue;
      }
      case 'ha':
        if (parts.length < 7 || parts.length > 8 || !['on', 'off'].includes(seven)) break;
        ha.push({ a: one, b: two, groupName: three, groupId: four, heartbeat1: five, heartbeat2: six, sessionPickup: seven === 'on',
          ...(eight !== undefined && { lacpSecondary: eight }) }); continue;
      case 'vlan':
        if (parts.length !== 2) break;
        vlans.push({ id: one, name: two }); continue;
      case 'link':
        if (parts.length < 7 || parts.length > 8) break;
        links.push({ id: one, a: { host: two, port: three }, b: { host: four, port: five },
          mode: six, vlans: readNetworkVlanList(seven), ...(eight && { nativeVlan: eight }) }); continue;
      case 'lacp': {
        if (parts.length < 9 || parts.length > 10) break;
        const [link, a, lagA, membersA, b, lagB, membersB, mode, vlanList, nativeVlan] = parts;
        links.push({ id: link, a: { host: a, port: lagA, members: membersA.split('+') },
          b: { host: b, port: lagB, members: membersB.split('+') }, mode, vlans: readNetworkVlanList(vlanList),
          ...(nativeVlan && { nativeVlan }) }); continue;
      }
      case 'ip':
        if (parts.length !== 3) break;
        addresses.push({ host: one, vlan: two, cidr: three }); continue;
      case 'path':
        if (parts.length !== 3) break;
        paths.push({ from: one, to: two, vlan: three }); continue;
      case 'permitonly':
        if (parts.length !== 4) break;
        services.push({ firewall: one, sourceVlan: two, service: three, destination: four }); continue;
      case 'wan':
        if (parts.length !== 3 && (parts.length !== 5 || four.toLowerCase() !== 'gateway')) break;
        uplinks.push({ host: one, port: two, cidr: three, ...(five && { gateway: five }) }); continue;
      case 'sd-wan':
      case 'sdwan':
        if (parts.length !== 5) break;
        sdwan.push({ host: one, zone: two, members: three.split(','), probes: four.split(','), routeId: five }); continue;
      case 'route':
        if (parts.length !== 5) break;
        staticRoutes.push({ host: one, id: two, destination: three, gateway: four, port: five }); continue;
      case 'egress':
        if (parts.length !== 8 || (eight !== 'on' && eight !== 'off')) break;
        egressPolicies.push({ host: one, id: two, sourceVlan: three, service: four, destination: five, port: six, action: seven, nat: eight === 'on' }); continue;
      case 'access':
        if (parts.length !== 3) break;
        accessPorts.push({ host: one, ports: two, vlan: three }); continue;
    }
    fail(`Dòng ${row + 1} trong bảng topology cần đúng cột cho Node, VLAN, Link, LACP, IP, Path, HA, Baseline, Access, PermitOnly, WAN, SD-WAN, Route hoặc Egress.`);
  }
  return { kind: 'network-topology', version: 1, nodes, vlans, links, addresses, paths, ha, services, accessPorts,
    uplinks, sdwan, staticRoutes, egressPolicies, ...(project && { project }) };
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}(?![\s\S])/;
function string(value: unknown, where: string, max = 96): string {
  if (typeof value !== 'string' || !value || value.length > max || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) || value !== value.trim()) {
    fail(`Giá trị ${where} chưa hợp lệ.`);
  }
  return value;
}

function id(value: unknown, where: string) {
  const selected = string(value, where);
  return identifier.test(selected) ? selected : fail(`Dùng chữ, số, gạch nối, chấm hoặc gạch dưới cho ${where}.`);
}

function host(value: unknown) {
  const selected = string(value, 'hostname');
  return validHostname(selected) ? selected : fail('Hostname chưa hợp lệ trong topology.');
}

function record(value: unknown, keys: string, where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`Thiếu đối tượng ${where}.`);
  if (Object.keys(value).some(key => !keys.split(' ').includes(key))) fail(`Có trường chưa hỗ trợ trong ${where}. Kiểm tra lại phạm vi thiết kế.`);
  return value as Record<string, unknown>;
}

function array(value: unknown, key: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${key} cần từ ${min} đến ${max} mục.`);
  return value;
}

function vlanId(value: unknown) {
  if ((typeof value !== 'string' && typeof value !== 'number') || !integerInRange(String(value), 1, 4094)) fail('VLAN ID phải từ 1 đến 4094.');
  return Number(value);
}

function sequence(value: unknown, label: string) {
  if ((typeof value !== 'string' && typeof value !== 'number') || !integerInRange(String(value), 1, 65535)) fail(`${label} phải từ 1 đến 65535.`);
  return Number(value);
}

function serviceName(value: unknown) {
  const service = string(value, 'dịch vụ').toUpperCase();
  if (service !== 'HTTPS' && service !== 'HTTP' && service !== 'SSH' && service !== 'DNS' && service !== 'PING')
    fail('Dịch vụ hỗ trợ HTTPS, HTTP, SSH, DNS hoặc PING.');
  return service;
}

function endpoint(value: unknown): NetworkLinkEndpoint {
  const e = record(value, 'host port members', 'đầu link');
  return { host: host(e.host), port: e.members === undefined ? string(e.port, 'tên cổng', 64) : id(e.port, 'tên nhóm LACP'),
    ...(e.members !== undefined && { members: array(e.members, 'Cổng LACP', 1, 64).map(member => string(member, 'cổng LACP', 64)) }) };
}

export function readNetworkIntent(text: string): NetworkIntent {
  if (text.length > 512_000) fail('Bảng topology quá lớn. Tách theo phạm vi mạng.');
  if (!isAssistantNetworkInput(text)) fail('Bắt đầu bảng bằng dòng Topology hoặc dùng JSON network-topology phiên bản 1.');
  let source: unknown;
  if (text.trimStart().startsWith('{')) {
    try { source = JSON.parse(text); } catch { fail('JSON topology chưa hợp lệ.'); }
    // Native JSON.parse keeps the last duplicate; the compiler must reject conflicting duplicate declarations.
    const objects: (Set<string> | undefined)[] = [];
    for (const token of text.matchAll(/"(?:\\.|[^"\\])*"(?:\s*:)?|[{}\[\]]/g)) {
      const value = token[0];
      if (value === '{' || value === '[') objects.push(value === '{' ? new Set() : undefined);
      else if (value === '}' || value === ']') objects.pop();
      else if (value.endsWith(':')) {
        const key: string = JSON.parse(value.slice(0,-1));
        const object = objects.at(-1);
        if (object?.has(key)) fail('JSON topology chứa khóa lặp trong cùng một đối tượng.');
        object?.add(key);
      }
    }
  } else source = parseRows(text);
  const obj = record(source, 'kind version project nodes links vlans addresses paths ha services accessPorts uplinks sdwan staticRoutes egressPolicies', 'topology');
  if (obj.version !== 1 || obj.kind !== 'network-topology') fail('Chỉ hỗ trợ manifest network-topology phiên bản 1.');
  const nodes = array(obj.nodes, 'nodes', 2, 64).map((node): NetworkNode => {
    const n = record(node, 'hostname model version build hardwareRevision baseline overrides dnsTransport dnsServerHostnames', 'node');
    const references = n.baseline === undefined ? [] : (Array.isArray(n.baseline) ? array(n.baseline, 'baseline', 1, 8) : [n.baseline]).map(raw => {
      const value = string(raw, 'baseline', 98);
      if (value !== 'standard' && !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}@[\w.-]{1,32}$/u.test(value)) fail('Ghi rõ tên và phiên bản baseline, ví dụ BANK@1.');
      return value;
    });
    if (n.dnsTransport !== undefined && n.dnsTransport !== 'cleartext' && n.dnsTransport !== 'dot' && n.dnsTransport !== 'doh') fail('DNS transport cần là cleartext, dot hoặc doh.');
    if (n.dnsServerHostnames !== undefined && (n.dnsTransport !== 'dot' && n.dnsTransport !== 'doh')) fail('Tên máy chủ xác minh DNS cần transport dot hoặc doh.');
    const baseline = references.length ? references.length === 1 ? references[0] : references :
      n.overrides !== undefined || n.dnsTransport !== undefined ? 'standard' : undefined;
    return { hostname: host(n.hostname), model: string(n.model, 'SKU'), version: string(n.version, 'firmware'),
      ...(n.build !== undefined && { build: n.build === '' ? '' : string(n.build, 'build') }),
      ...(n.hardwareRevision !== undefined && { hardwareRevision: string(n.hardwareRevision, 'revision') }),
      ...(baseline && { baseline }),
      ...(n.overrides !== undefined && { overrides: string(n.overrides, 'override', 1024) }),
      ...(n.dnsTransport && { dnsTransport: n.dnsTransport }),
      ...(n.dnsServerHostnames !== undefined && { dnsServerHostnames: string(n.dnsServerHostnames, 'tên máy chủ DNS') }) };
  });
  const vlans = array(obj.vlans, 'vlans', 1, 256).map(value => {
    const v = record(value, 'id name', 'VLAN'); return { id: vlanId(v.id), name: id(v.name, 'tên VLAN') };
  });
  const links = array(obj.links, 'links', 1, 128).map((value): NetworkLink => {
    const l = record(value, 'id a b mode vlans nativeVlan', 'link');
    if (l.mode !== 'access' && l.mode !== 'trunk') fail('Mỗi link cần mode access hoặc trunk.');
    const a = endpoint(l.a), b = endpoint(l.b);
    if (Boolean(a.members) !== Boolean(b.members)) fail('Khai báo nhóm và cổng vật lý ở cả hai đầu link LACP.');
    return { id: id(l.id, 'link ID'), a, b, mode: l.mode,
      vlans: array(l.vlans, 'VLAN của link', 1, 256).map(vlanId),
      ...(l.nativeVlan !== undefined && { nativeVlan: vlanId(l.nativeVlan) }) };
  });
  const addresses = array(obj.addresses === undefined ? [] : obj.addresses, 'addresses', 0, 512).map(value => {
    const a = record(value, 'host vlan cidr', 'IP'); return { host: host(a.host), vlan: vlanId(a.vlan), cidr: string(a.cidr, 'IP/CIDR') };
  });
  const ha = array(obj.ha === undefined ? [] : obj.ha, 'ha', 0, 16).map((value): NetworkHaPair => {
    const pair = record(value, 'a b groupName groupId heartbeat1 heartbeat2 sessionPickup priorityA priorityB lacpSecondary', 'cặp FGCP HA');
    const number = (value: unknown, max: number) => {
      if ((typeof value !== 'string' && typeof value !== 'number') || !integerInRange(String(value), 0, max)) fail('Group ID hoặc priority FGCP ngoài phạm vi.');
      return String(value);
    };
    if (typeof pair.sessionPickup !== 'boolean') fail('Khai báo bật/tắt sessionPickup cho cặp HA.');
    if (pair.lacpSecondary !== undefined && pair.lacpSecondary !== 'enable' && pair.lacpSecondary !== 'disable') fail('LACP Secondary cần enable hoặc disable.');
    return { a: host(pair.a), b: host(pair.b), groupName: id(pair.groupName, 'tên cụm FGCP'), groupId: number(pair.groupId, 1023),
      heartbeat1: id(pair.heartbeat1, 'heartbeat 1'), heartbeat2: id(pair.heartbeat2, 'heartbeat 2'), sessionPickup: pair.sessionPickup,
      ...(pair.priorityA !== undefined && { priorityA: number(pair.priorityA, 255) }),
      ...(pair.priorityB !== undefined && { priorityB: number(pair.priorityB, 255) }),
      ...(pair.lacpSecondary && { lacpSecondary: pair.lacpSecondary }) };
  });
  const paths = array(obj.paths === undefined ? [] : obj.paths, 'paths', 0, 256).map(value => {
    const p = record(value, 'from to vlan', 'path'); return { from: host(p.from), to: host(p.to), vlan: vlanId(p.vlan) };
  });
  const project = obj.project === undefined ? undefined : string(obj.project, 'tên dự án', 64);
  if (project && !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(project)) fail('Tên dự án chưa hợp lệ.');
  const services = array(obj.services === undefined ? [] : obj.services, 'services', 0, 64).map((value): NetworkService => {
    const s = record(value, 'firewall sourceVlan service destination', 'PermitOnly');
    const destination = string(s.destination, 'máy chủ đích');
    if (!isUnicastIpv4(destination)) fail('Mỗi yêu cầu PermitOnly cần địa chỉ IPv4 unicast của máy chủ đích.');
    return { firewall: host(s.firewall), sourceVlan: vlanId(s.sourceVlan), service: serviceName(s.service), destination };
  });
  const nodeNames = new Map(nodes.map(node => [node.hostname.toLowerCase(), node.hostname]));
  const wanHost = (value: unknown) => {
    const name = host(value);
    return nodeNames.get(name.toLowerCase()) ?? name;
  };
  const uplinks = array(obj.uplinks === undefined ? [] : obj.uplinks, 'WAN', 0, 64).map((value): NetworkUplink => {
    const p = record(value, 'host port cidr gateway', 'WAN');
    const gateway = p.gateway === undefined ? undefined : string(p.gateway, 'gateway WAN');
    if (gateway !== undefined && !isUnicastIpv4(gateway)) fail('Gateway WAN cần IPv4 unicast.');
    return { host: wanHost(p.host), port: id(p.port, 'cổng WAN'), cidr: string(p.cidr, 'IPv4/CIDR WAN'), ...(gateway && { gateway }) };
  });
  const sdwan = array(obj.sdwan === undefined ? [] : obj.sdwan, 'SD-WAN', 0, 32).map((value): NetworkSdwanFailover => {
    const s = record(value, 'host zone members probes routeId', 'SD-WAN');
    const [primary, backup] = array(s.members, 'Cổng chính và dự phòng', 2, 2).map(member => id(member, 'cổng SD-WAN'));
    const probes = array(s.probes, 'Đích ping SD-WAN', 1, 2).map(probe => string(probe, 'địa chỉ ping'));
    if (probes.some(probe => !isUnicastIpv4(probe))) fail('Đích ping SD-WAN cần IPv4 unicast.');
    return { host: wanHost(s.host), zone: id(s.zone, 'zone SD-WAN'), members: [primary, backup], probes, routeId: sequence(s.routeId, 'ID default route SD-WAN') };
  });
  const staticRoutes = array(obj.staticRoutes === undefined ? [] : obj.staticRoutes, 'staticRoutes', 0, 128).map((value): NetworkStaticRoute => {
    const r = record(value, 'host id destination gateway port', 'static route');
    const destination = string(r.destination, 'prefix đích'), gateway = string(r.gateway, 'next-hop');
    if (!network(destination) || !isUnicastIpv4(gateway)) fail('Route cần prefix mạng IPv4 và next-hop unicast.');
    return { host: wanHost(r.host), id: sequence(r.id, 'ID route'), destination, gateway, port: id(r.port, 'interface route') };
  });
  const egressPolicies = array(obj.egressPolicies === undefined ? [] : obj.egressPolicies, 'egressPolicies', 0, 128).map((value): NetworkEgressPolicy => {
    const p = record(value, 'host id sourceVlan service destination port action nat', 'policy WAN');
    const destination = string(p.destination, 'đích policy WAN');
    if (!network(destination) || destination === '0.0.0.0/0') fail('Policy WAN cần IP host /32 hoặc subnet đích cụ thể.');
    if ((p.action !== 'accept' && p.action !== 'deny') || typeof p.nat !== 'boolean' || (p.action === 'deny' && p.nat)) fail('Nêu action và NAT của policy WAN. Dùng NAT tắt với action chặn.');
    return { host: wanHost(p.host), id: sequence(p.id, 'ID policy'), sourceVlan: vlanId(p.sourceVlan), service: serviceName(p.service),
      destination, port: id(p.port, 'cổng ra policy WAN'), action: p.action, nat: p.nat };
  });
  const accessPorts = array(obj.accessPorts === undefined ? [] : obj.accessPorts, 'accessPorts', 0, 256).map(value => {
    const a = record(value, 'host ports vlan', 'cổng access');
    return { host: host(a.host), ports: string(a.ports, 'cổng access', 128), vlan: vlanId(a.vlan) };
  });
  return { kind: 'network-topology', version: 1, nodes, vlans, links, addresses, paths, ha,
    ...(services.length && {services}), ...(accessPorts.length && {accessPorts}), ...(project && {project}),
    ...(uplinks.length && {uplinks}), ...(sdwan.length && {sdwan}), ...(staticRoutes.length && {staticRoutes}), ...(egressPolicies.length && {egressPolicies}) };
}
