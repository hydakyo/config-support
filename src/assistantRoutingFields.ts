import { normalizeRequest } from './assistantIntent.ts';

const labels = {
  localAs: 'AS nội bộ', remoteAs: 'AS của peer', peer: 'IPv4 của neighbor', routerId: 'router-id',
  zone: 'tên zone SD-WAN', member: 'ID member', gateway: 'gateway', port: 'cổng data', cidr: 'IPv4/CIDR local', vrf: 'VRF', process: 'OSPF process', area: 'area', vlan: 'VLAN/SVI',
};
type Field = keyof typeof labels;
export type RoutingFields = Partial<Record<Field, string>>;
export type RoutingProtocol = 'ospf' | 'bgp' | 'sdwan';

const ipv4 = String.raw`\d+(?:\.\d+){3}`;
const assignment = String.raw`\s*(?:[=:]\s*|la\s+|is\s+)?`;
function clause(pattern: string) {
  return new RegExp('^(?:' + pattern + ')(?=$|[\\s,;]|\\.\\s)', 'd');
}
const routerId = clause(String.raw`router[- ]id` + assignment + '(?<routerId>' + ipv4 + ')');
const hostCidr = clause(String.raw`(?:(?:ip(?:v4)?|dia chi)(?:\s+(?:local|noi bo|svi))?\s*[=:]?\s*)?(?<cidr>` + ipv4 + String.raw`/\d+)`);
const vrf = clause(String.raw`vrf` + assignment + '(?<vrf>[a-z0-9_-]+)');
const rules = {
  bgp: [
    clause(String.raw`(?:local[- ]as(?:n)?|as(?:n)?\s+(?:local|noi bo|cuc bo))` + assignment + String.raw`(?<localAs>\d+)`),
    clause(String.raw`(?:remote[- ]as(?:n)?|as(?:n)?\s+(?:remote|(?:cua\s+)?(?:peer|doi tac|phia xa)))` + assignment + String.raw`(?<remoteAs>\d+)`),
    clause(String.raw`(?:(?:den|toi|to)\s+)?(?:neighbor|neighbour|peer)` + assignment + '(?<peer>' + ipv4 + ')' + String.raw`(?:\s+(?:thuoc\s+)?as(?:n)?\s*[=:]?\s*(?<remoteAs>\d+))?`),
    clause(String.raw`(?:(?:tren|qua|on|via)\s+(?:(?:cong|interface)\s+)?|(?:cong|interface)\s+)(?<port>[a-z0-9/-]+)`),
    routerId, hostCidr, vrf,
  ],
  sdwan: [
    clause(String.raw`zone` + assignment + String.raw`(?<zone>[a-z][a-z0-9_-]*)`),
    clause(String.raw`member(?:\s+id)?` + assignment + String.raw`(?<member>\d+)`),
    clause(String.raw`(?:gateway|next[- ]hop)` + assignment + '(?<gateway>' + ipv4 + ')'),
    clause(String.raw`(?:(?:tren|on)\s+)?(?:(?:cong|interface)\s+)?(?<port>(?:port|wan|internal|x)\d+)`),
    hostCidr, vrf,
  ],
  ospf: [
    clause(String.raw`(?:process(?:[- ]id)?|tien trinh)` + assignment + String.raw`(?<process>\d+)`),
    clause(String.raw`(?:area(?:[- ]id)?|vung)` + assignment + String.raw`(?<area>\d+(?:\.\d+){3}|\d+)`),
    clause(String.raw`(?:(?:tren|on)\s+)?(?:svi\s+)?vlan\s*(?<vlan>\d+)`),
    routerId, hostCidr, vrf,
  ],
};

// Consume the whole request using named roles. Unknown operations, negations and
// conflicting repeated facts must not disappear while extracting the supported ones.
export function readRoutingFields(protocol: RoutingProtocol, source: string): RoutingFields {
  const folded = normalizeRequest(source);
  const fields: RoutingFields = {};
  let offset = 0;
  while (offset < folded.length) {
    const remaining = folded.slice(offset);
    const separator = /^(?:[\s,;]+|\.\s+|(?:va|and|voi|with)\s+)/.exec(remaining);
    if (separator) { offset += separator[0].length; continue; }
    const match = rules[protocol].map(rule => rule.exec(remaining)).find(Boolean);
    if (!match?.groups) throw new Error('Có chỉ dẫn routing chưa ánh xạ được. Cần làm rõ toàn bộ yêu cầu trước khi biên dịch.');
    for (const [key, value] of Object.entries(match.groups)) {
      if (!value) continue;
      const field = key as Field;
      const [start, end] = match.indices!.groups![key];
      const original = source.slice(offset + start, offset + end);
      if (original.toLowerCase() !== value) throw new Error('Giá trị ' + labels[field] + ' cần đúng định danh ASCII.');
      const resolved = field === 'zone' ? original : value;
      if (fields[field] !== undefined && fields[field] !== resolved) {
        throw new Error('Hai giá trị ' + labels[field] + ' mâu thuẫn: ' + fields[field] + ' và ' + resolved + '. Xác nhận giá trị cần dùng.');
      }
      fields[field] = resolved;
    }
    offset += match[0].length;
  }
  return fields;
}

export function missingRoutingFields(protocol: RoutingProtocol, fields: RoutingFields) {
  if (protocol === 'sdwan') {
    const required: Field[] = ['zone', 'member', 'port', 'cidr', 'gateway'];
    return required.filter(key => !fields[key]).map(key => labels[key]);
  }
  const required: Field[] = protocol === 'ospf'
    ? ['process', 'area', 'vlan', 'cidr', 'routerId']
    : ['localAs', 'peer', 'remoteAs', 'routerId'];
  if (protocol === 'bgp' && (fields.port || fields.cidr || fields.vrf || required.some(key => !fields[key]))) required.push('port', 'cidr', 'vrf');
  return required.filter(key => !fields[key]).map(key => labels[key]);
}

const fieldNames: Record<Field, string> = {
  localAs: 'local AS', remoteAs: 'remote AS', peer: 'neighbor', routerId: 'router-id',
  zone: 'zone', member: 'member', gateway: 'gateway', port: 'trên', cidr: 'IP local', vrf: 'VRF',
  process: 'process', area: 'area', vlan: 'VLAN',
};

export function writeRoutingFields(fields: RoutingFields) {
  return (Object.keys(fieldNames) as Field[]).filter(key => fields[key] !== undefined)
    .map(key => fieldNames[key] + ' ' + fields[key]).join(', ');
}
