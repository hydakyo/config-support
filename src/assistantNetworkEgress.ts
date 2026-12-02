import type { AssistantEditQuotes } from './assistantContract.ts';
import { normalizeRequest } from './assistantIntent.ts';
import type { NetworkEgressPolicy, NetworkIntent, NetworkSdwanFailover, NetworkService, NetworkStaticRoute, NetworkUplink } from './assistantNetworkInput.ts';
import { isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

export type EgressPolicyDraft = Omit<NetworkEgressPolicy, 'nat'> & { nat?: boolean };
type Egress = Pick<NetworkIntent, 'uplinks' | 'sdwan' | 'staticRoutes' | 'ha'> & { egressPolicies?: EgressPolicyDraft[] };
export type NetworkEgressDeclaration = { kind: 'wan'; row: NetworkUplink } | { kind: 'sdwan'; row: NetworkSdwanFailover }
  | { kind: 'route'; row: NetworkStaticRoute } | { kind: 'policy'; row: EgressPolicyDraft };
type EgressObject = { host: string } & ({ id: number; port?: never } | { port: string; id?: never });
type EgressChoice = EgressObject & { peer?: string };
type EditObject = 'route' | 'policy' | 'wan' | 'sdwan';
type EgressField = 'gateway' | 'destination' | 'port' | 'nat' | 'service' | 'wan-ip' | 'wan-address' | 'probes' | 'primary-member' | 'zone';
export type EgressEditQuestion =
  | { kind: 'target'; key: string; object: EditObject; options: EgressChoice[] }
  | { kind: 'value'; key: string; field: EgressField };
export type EgressEditAnswer =
  | { kind: 'target'; key: string; target: EgressObject }
  | { kind: 'value'; key: string; value: string };
export interface EgressEditContext {
  answers: readonly EgressEditAnswer[];
  targets: Map<string, EgressObject>;
  changes: Map<string, string>;
  resolveWanPort(host: string, port: string): string;
}

export class EgressEditNeedsAnswer extends Error {
  readonly question: EgressEditQuestion;
  constructor(question: EgressEditQuestion, message: string) {
    super(message);
    this.question = question;
  }
}

const ipv4 = String.raw`\d+(?:\.\d+){3}`;
const cidr = String.raw`${ipv4}/\d{1,2}`;
const host = '[a-z0-9-]+';
const port = '[a-z0-9][a-z0-9_.-]*';
const uplink = new RegExp(String.raw`^wan\s+(?:(?:tren|on)\s+)?(${host})\s+(?:cong\s+)?(${port})\s+(?:ip\s+)?(${cidr})(?:,?\s+(?:gateway|next[- ]hop)\s+(${ipv4}))?$`, 'd');
const sdwan = new RegExp([
  String.raw`^(?:tren|on)\s+(${host})\s*,?\s+(?:(?:dung|cau hinh|configure)\s+)?sd[- ]?wan\s+zone\s+(${port})`,
  String.raw`,?\s+(?:uu tien|(?:duong )?chinh|primary)\s+(${port})(?:,\s*|\s+)(?:roi|sau do|(?:duong )?du phong|then|backup)\s+(${port})`,
  String.raw`,?\s+ping\s+(${ipv4})(?:(?:,\s*|\s+(?:va|and)\s+)(${ipv4}))?`,
  String.raw`,?\s+(?:route mac dinh|tuyen mac dinh|default route)(?:\s+(\d+))?$`,
].join(''), 'd');
const nextHop = String.raw`\s+(?:qua|via)\s+(${ipv4})\s+(?:tren(?:\s+cong)?|cong|on)\s+(${port})`;
const route = new RegExp(String.raw`^(?:static route|route tinh|tuyen tinh)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})\s+(?:den|toi|to)\s+(${cidr})${nextHop}$`, 'd');
const defaultRoute = new RegExp(String.raw`^(?:route mac dinh|tuyen mac dinh|default route)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})${nextHop}$`, 'd');
const policy = new RegExp(String.raw`^(?:tren|on)\s+(${host})\s*,?\s+(cho phep|chan|allow|deny)\s+(https|http|ssh|dns|ping)\s+(?:tu|from)\s+vlan\s*(\d+)\s+(?:den|toi|to)\s+(?:(?:may chu|server|host)\s+)?(${ipv4}(?:/\d{1,2})?)\s+(?:qua|via)\s+(?:(?:cong|zone)\s+)?(${port})\s*,?\s+nat\s+(bat|tat|on|off|enable|disable)(?:\s*,?\s+policy\s+(\d+))?$`, 'd');
const edit = String.raw`(?:doi|sua|cap nhat|chinh|thay|chuyen)`;
const field = String.raw`(?<field>gateway|next[- ]hop|ip dich|may chu dich|dich|cong ra|cong|nat|dich vu|service)`;
const object = String.raw`(?<kind>route|tuyen|policy)\s+(?:so\s+)?(?<id>\d+|mac dinh)`;
const onDevice = String.raw`(?:\s+(?:tren|cua|tai|o|on)\s+(?<host>${host}))?`;
const value = String.raw`(?:\s+(?:thanh|sang|qua|la)(?:\s+(?<value>[\w./-]+))?)?`;
const fieldFirstEdit = new RegExp(String.raw`^${edit}\s+${field}\s+(?:cua\s+)?${object}${onDevice}${value}$`);
const objectFirstEdit = new RegExp(String.raw`^${object}${onDevice}\s*,?\s+${edit}\s+${field}${value}$`);
const viaEdit = new RegExp(String.raw`^(?:cho|dat)\s+${object}${onDevice}\s+(?:di qua|qua|dung next[- ]hop)\s+(?<value>${ipv4})$`);
const natEdit = new RegExp(String.raw`^(?<value>bat|tat)\s+(?<field>nat)\s+(?:(?:cua|cho)\s+)?${object}${onDevice}$`);
const wanField = String.raw`(?<field>ip(?:v4|/cidr)?\s*(?:va|\+)\s*gateway|gateway|next[- ]hop|ip(?:v4|/cidr)?)`;
const wanMember = String.raw`(?:duong\s+)?(?:wan|isp)(?:\s+(?:cong\s+)?(?<member>(?:duong )?(?:chinh|du phong|phu)|primary|backup|${port}))?`;
const sdwanField = String.raw`(?<field>dich ping|ping|probes?|health[- ]check|cong chinh|(?:ten )?zone)`;
const sdwanName = String.raw`sd[- ]?wan`;
const newValue = String.raw`(?:\s+(?:thanh|sang|qua|la|ve)(?:\s+(?<value>.+))?)?`;
const wanEdits = [
  new RegExp(String.raw`^${edit}\s+${wanField}\s+(?:cua\s+)?${wanMember}${onDevice}${newValue}$`, 'd'),
  new RegExp(String.raw`^${wanMember}${onDevice}\s*,?\s+${edit}\s+${wanField}${newValue}$`, 'd'),
];
const sdwanEdits = [
  new RegExp(String.raw`^${edit}\s+${sdwanField}\s+(?:cua\s+)?${sdwanName}${onDevice}${newValue}$`, 'd'),
  new RegExp(String.raw`^${sdwanName}${onDevice}\s*,?\s+${edit}\s+${sdwanField}${newValue}$`, 'd'),
  new RegExp(String.raw`^(?:dat|chon|dung|lay)\s+(?:cong\s+)?(?<value>${port})\s+lam\s+(?:duong\s+)?chinh\s+(?:cua\s+)?${sdwanName}${onDevice}$`, 'd'),
];
const portValue = new RegExp('^' + port + '$');
const destinationValue = new RegExp('^' + ipv4 + '(?:/\\d{1,2})?$');
const probeSeparator = /\s*,\s*|\s+(?:va|and)\s+|\s+/;
const wanAddressValue = new RegExp(String.raw`^(?:ip\s+)?(${cidr}),?\s+(?:(?:voi|va)\s+)?(?:gateway|next[- ]hop)\s+(${ipv4})$`);
const asPrefix = (destination: string) => destination.includes('/') ? destination : destination + '/32';
const editFields: Record<string, EgressField> = {
  gateway: 'gateway', 'next-hop': 'gateway', 'next hop': 'gateway',
  dich: 'destination', 'ip dich': 'destination', 'may chu dich': 'destination',
  cong: 'port', 'cong ra': 'port', nat: 'nat', 'dich vu': 'service', service: 'service',
  'ip/cidr': 'wan-ip', ipv4: 'wan-ip', 'dich ping': 'probes', ping: 'probes', probe: 'probes', probes: 'probes',
  'health-check': 'probes', 'health check': 'probes', 'cong chinh': 'primary-member', zone: 'zone', 'ten zone': 'zone',
};
const fieldLabels: Record<EgressField, string> = {
  gateway: 'next-hop IPv4', destination: 'đích IPv4 hoặc CIDR', port: 'cổng ra', nat: 'trạng thái NAT', service: 'dịch vụ',
  'wan-ip': 'IPv4/CIDR WAN', 'wan-address': 'IPv4/CIDR và gateway WAN', probes: 'đích ping', 'primary-member': 'cổng WAN chính', zone: 'tên zone',
};
const editHints: Partial<Record<EgressField, string>> = {
  nat: ' Trả lời “bật” hoặc “tắt”.',
  'wan-address': ' Ví dụ 198.51.100.2/29 gateway 198.51.100.1.',
  probes: ' Gửi một hoặc hai địa chỉ IPv4, ví dụ 203.0.113.10 và 203.0.113.11.',
};

function parseEditValue(field: EgressField, text: string) {
  if (field === 'zone') return /^[a-z][a-z0-9_-]{0,14}$/i.test(text) ? text : undefined;
  text = normalizeRequest(text);
  switch (field) {
    case 'gateway': return isUnicastIpv4(text) ? text : undefined;
    case 'destination': return destinationValue.test(text) ? asPrefix(text) : undefined;
    case 'port': return portValue.test(text) ? text : undefined;
    case 'nat': return /^(?:bat|tat|on|off|enable|disable)$/.test(text) ? (/^(?:bat|on|enable)$/.test(text) ? 'enable' : 'disable') : undefined;
    case 'service': return /^(?:https|http|ssh|dns|ping)$/.test(text) ? text.toUpperCase() : undefined;
    case 'wan-ip': return parseCidr(text) ? text : undefined;
    case 'wan-address': {
      const match = wanAddressValue.exec(text);
      return match && parseCidr(match[1]) && isUnicastIpv4(match[2]) ? `${match[1]} gateway ${match[2]}` : undefined;
    }
    case 'probes': {
      const addresses = text.split(probeSeparator);
      return addresses.length <= 2 && new Set(addresses).size === addresses.length && addresses.every(isUnicastIpv4) ? addresses.join(' ') : undefined;
    }
    case 'primary-member': return portValue.test(text) ? text : undefined;
  }
}

const quotedObjectFields: Record<EditObject, readonly EgressField[]> = {
  route: ['gateway', 'destination', 'port'], policy: ['destination', 'port', 'nat', 'service'],
  wan: ['gateway', 'wan-ip', 'wan-address'], sdwan: ['primary-member', 'probes', 'zone'],
};
const editFieldNames: Record<EgressField, string> = {
  gateway: 'gateway', destination: 'đích', port: 'cổng ra', nat: 'NAT', service: 'dịch vụ',
  'wan-ip': 'IP/CIDR', 'wan-address': 'IP và gateway', 'primary-member': 'cổng chính', probes: 'đích ping', zone: 'tên zone',
};
const quotedWan = new RegExp('^' + wanMember + '$');
const quotedSdwan = new RegExp('^' + sdwanName + '$');

// Fold checked language into an existing edit operation. None of these strings is rendered as CLI.
export function formatQuotedEgressEdit(edit: Omit<AssistantEditQuotes, 'source'>) {
  const objectText = edit.object.trim();
  const words = normalizeRequest(objectText);
  const numbered = /^(route(?: tinh)?|tuyen(?: tinh)?|policy)\s+(?:(?:so|id)\s+)?(mac dinh|\d+)$/.exec(words);
  const physical = /^(?:(?:cong|interface)\s+)?(port\d+)$/.exec(words);
  let kind: EditObject;
  let subject = objectText;
  if (numbered) {
    kind = numbered[1] === 'policy' ? 'policy' : 'route';
    if (kind === 'policy' && numbered[2] === 'mac dinh') return;
    subject = `${kind} ${numbered[2] === 'mac dinh' ? 'mặc định' : numbered[2]}`;
  } else if (physical || quotedWan.test(words)) {
    kind = 'wan';
    if (physical) subject = 'WAN ' + physical[1];
  } else if (quotedSdwan.test(words)) kind = 'sdwan';
  else return;

  const label = normalizeRequest(edit.field.trim());
  let attribute = editFields[label];
  if (/^ip(?:v4|\/cidr)?\s*(?:va|\+)\s*gateway$/.test(label)) attribute = 'wan-address';
  else if (label === 'ip') attribute = 'wan-ip';
  else if (/^(?:(?:lam|di) )?(?:duong )?chinh$/.test(label)) attribute = 'primary-member';
  else if (/^(?:ip|dia chi) ping$/.test(label)) attribute = 'probes';
  if (!quotedObjectFields[kind].includes(attribute)) return;
  const host = edit.device?.trim().replace(/^(?:(?:tr[eê]n|t[aạ]i|[oở]|c[uủ]a|on|ph[ií]a)\s+)?(?:(?:firewall|node)\s+)?/iu, '');
  if (host !== undefined && !validHostname(host)) return;
  const scope = host ? ' trên ' + host : '';

  const action = normalizeRequest(edit.action.trim());
  if (action === 'bat' || action === 'tat') {
    if (attribute !== 'nat' || edit.value !== undefined) return;
    return `${action === 'bat' ? 'Bật' : 'Tắt'} NAT cho ${subject}${scope}`;
  }
  const set = /^(?:dat|cho|dung|gan|de|chon|lay)$/u.test(action);
  if (!(set || /^(?:doi|sua|chinh|thay|chuyen|cap nhat)$/u.test(action))) return;
  if (set && edit.value === undefined && /^(?:cho|de|dung|lay)$/.test(action)) return;
  const literal = edit.value?.trim().replace(/^(?:sang|th[aà]nh|qua|v[eề]|l[aà]|b[aằ]ng)\s+/iu, '');
  const parsed = literal === undefined ? undefined : parseEditValue(attribute, literal);
  if (literal !== undefined && parsed === undefined) return;
  return `Đổi ${editFieldNames[attribute]} của ${subject}${scope}${parsed === undefined ? '' : ' thành ' + parsed}`;
}

// undefined denotes a new instruction. null denotes a short reply that does
// not answer the current question unambiguously.
export function readEgressEditAnswer(question: EgressEditQuestion, text: string): EgressEditAnswer | null | undefined {
  const source = text.trim().normalize('NFC').replace(/[.!?]+$/u, '').replace(/\s+nh[eé]$/iu, '');
  const words = normalizeRequest(source);
  if (question.kind === 'target') {
    if (question.object === 'wan') {
      const member = /^(?:(?:tren|chon|dung|cong)\s+)?([a-z0-9_.-]+)(?:\s*(?:\/\s*|\s+)(?:cong\s+)?([a-z0-9_.-]+))?$/.exec(words);
      if (!member) return;
      const [, reference, requestedPort] = member;
      const matches = question.options.filter(item => item.port !== undefined && (
        [item.host, item.peer].some(name => name?.toLowerCase() === reference) && (!requestedPort || item.port.toLowerCase() === requestedPort) ||
        !requestedPort && item.port.toLowerCase() === reference));
      if (matches.length !== 1) return null;
      const { host, port: selectedPort } = matches[0];
      return { kind: 'target', key: question.key, target: { host, port: selectedPort! } };
    }
    const id = /^(?:(id|so|route|policy)\s+)?(\d+)$/.exec(words);
    const device = /^(?:(?:tren|chon|dung)\s+)?([a-z0-9-]+)(?:\s*(?:\/\s*|\s+(?:(route|policy|id)\s+)?)(\d+))?$/.exec(words);
    if (!id && !device) return;
    const role = id?.[1] ?? device?.[2];
    if ((role === 'route' || role === 'policy') && role !== question.object) return null;
    const options = question.options.filter(option => id ? option.id === Number(id[2])
      : [option.host, option.peer].some(name => name?.toLowerCase() === device![1]) && (!device![3] || option.id === Number(device![3])));
    if (options.length !== 1) return null;
    const { host, id: selectedId } = options[0];
    return selectedId === undefined ? null : { kind: 'target', key: question.key, target: { host, id: selectedId } };
  }
  const prefixed = /^(ip dich|may chu dich|next[- ]hop|gateway|dich vu|dich ping|dich|cong(?: ra| chinh)?|nat|service|ip\/cidr|ipv4|ip|ping|probes?|health[- ]check|ten zone|zone|gia tri)(?:\s+la)?\s+(.+)$/d.exec(words);
  const literal = prefixed?.[2] ?? words;
  const label = prefixed?.[1];
  const compatibleLabel = (label === 'ip' && ['gateway', 'destination', 'wan-ip', 'wan-address'].includes(question.field)) ||
    (label === 'cong' && question.field === 'primary-member') || (label && editFields[label] === question.field);
  if (label && label !== 'gia tri' && !compatibleLabel) return null;
  const span = prefixed?.indices?.[2];
  const value = parseEditValue(question.field, span ? source.slice(...span) : source);
  if (value !== undefined) return { kind: 'value', key: question.key, value };
  if (prefixed || /^[\w./-]+$/.test(literal) || /^\d[\d.,/\s]*(?:(?:va|and|gateway|next[- ]hop)\s+[\d.,/\s]+)*$/.test(literal)) return null;
}

function selectEditObject(kind: EditObject, key: string, label: string, choices: EgressChoice[], context?: EgressEditContext) {
  const binding = context?.answers.find(answer => answer.kind === 'target' && answer.key === key);
  const selected = binding?.kind === 'target'
    ? choices.find(choice => choice.host === binding.target.host && choice.id === binding.target.id && choice.port === binding.target.port)
    : choices.length === 1 ? choices[0] : undefined;
  if (selected) return selected;
  if (!choices.length) throw Error(`Chưa có ${label} trong topology hiện tại.`);
  if (choices.some(choice => choice.id === 0)) throw Error('Ghi ID cho các đối tượng mới trước khi chọn một đối tượng để sửa.');
  const options = choices.map(({ host, peer, id, port }) => `${peer ? host + '/' + peer : host} / ${port ?? id}`).join(', ');
  const detail = kind === 'wan' ? 'cổng WAN' : 'ID';
  const reply = kind === 'wan' && choices.every(option => option.host === choices[0].host)
    ? 'Trả lời cổng WAN.' : `Trả lời hostname hoặc hostname kèm ${detail}.`;
  throw new EgressEditNeedsAnswer({ kind: 'target', key, object: kind, options: choices },
    `Có nhiều ${label}. Chọn ${options}. ${reply}`);
}

function fieldValue(attribute: EgressField, target: string, key: string, input: string | undefined, context?: EgressEditContext) {
  const response = context?.answers.find(answer => answer.kind === 'value' && answer.key === key);
  const entered = input ?? (response?.kind === 'value' ? response.value : undefined);
  const parsed = entered === undefined ? undefined : parseEditValue(attribute, entered);
  if (parsed !== undefined) return parsed;
  if (input !== undefined) throw Error(`Giá trị ${fieldLabels[attribute]} chưa hợp lệ cho ${target}.`);
  throw valueQuestion(attribute, target, key);
}

function valueQuestion(field: EgressField, target: string, key: string) {
  return new EgressEditNeedsAnswer({ kind: 'value', key, field }, `Gửi ${fieldLabels[field]} mới cho ${target}.${editHints[field] ?? ''}`);
}

export function reopenWanAddressAnswer(answers: readonly EgressEditAnswer[], host: string, port: string) {
  const fields = new Map((['gateway', 'wan-ip', 'wan-address'] as const).map(field => [JSON.stringify(['wan', host, port.toLowerCase(), field]), field]));
  const answer = answers.findLast(item => item.kind === 'value' && fields.has(item.key));
  if (!answer) return;
  return valueQuestion(fields.get(answer.key)!, `WAN ${port} trên ${host}`, answer.key);
}

function recordFieldChange(attribute: EgressField, target: string, key: string, value: string, context?: EgressEditContext) {
  const existing = context?.changes.get(key);
  if (existing !== undefined && existing !== value) throw Error(`${target} có hai giá trị ${fieldLabels[attribute]} khác nhau trong cùng yêu cầu.`);
  context?.changes.set(key, value);
}

export function networkEgressId(value?: string) {
  if (value !== undefined && (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535)) throw Error('ID route và policy phải từ 1 đến 65535.');
  return Number(value ?? 0);
}

function sameRow<T extends { host: string; id?: number; routeId?: number }>(current: T, row: T) {
  return Object.entries(row).every(([key, value]) => {
    if ((key === 'id' || key === 'routeId') && value === 0) return true;
    const previous = Reflect.get(current, key);
    if (Array.isArray(value)) return Array.isArray(previous) && previous.length === value.length &&
      value.every((item, index) => String(item).toLowerCase() === String(previous[index]).toLowerCase());
    return ['host', 'port', 'zone'].includes(key) ? String(previous).toLowerCase() === String(value).toLowerCase() : previous === value;
  });
}

function addRow<T extends { host: string; id?: number; routeId?: number }>(rows: T[], row: T) {
  if (!rows.some(current => sameRow(current, row))) rows.push(row);
}

export function networkNatReply(value: string) {
  const words = normalizeRequest(value.trim().replace(/[.!?]$/u, '')).replace(/\s+nhe$/, '');
  const state = /^(?:s?nat\s+)?(bat|tat|on|off|enable|disable|co|khong|yes|no)(?:\s+s?nat)?$/.exec(words)?.[1];
  if (state !== undefined) return ['bat', 'on', 'enable', 'co', 'yes'].includes(state);
}

export function appendNetworkEgressDeclaration(intent: Egress, declaration: NetworkEgressDeclaration) {
  switch (declaration.kind) {
    case 'wan': {
      const { row } = declaration;
      const rows = intent.uplinks ??= [];
      const incomplete = row.gateway && rows.find(item => item.host.toLowerCase() === row.host.toLowerCase() &&
        item.port.toLowerCase() === row.port.toLowerCase() && item.cidr === row.cidr && !item.gateway);
      if (incomplete) incomplete.gateway = row.gateway;
      else addRow(rows, row);
      break;
    }
    case 'sdwan': addRow(intent.sdwan ??= [], declaration.row); break;
    case 'route': addRow(intent.staticRoutes ??= [], declaration.row); break;
    case 'policy': {
      const rows = intent.egressPolicies ??= [];
      const { nat, ...scope } = declaration.row;
      const incomplete = nat === undefined ? undefined : rows.find(item => item.nat === undefined && sameRow(item, scope));
      if (incomplete) incomplete.nat = nat;
      else addRow(rows, declaration.row);
      break;
    }
  }
}

export function appendNetworkEgress(intent: Egress, source: string) {
  const text = source.trim().normalize('NFC');
  const words = normalizeRequest(text);
  if (words.length !== text.length) return false;
  const literal = (match: RegExpExecArray, key: number) => text.slice(...match.indices![key]);
  const wan = uplink.exec(words);
  if (wan) {
    appendNetworkEgressDeclaration(intent, { kind: 'wan', row: { host: literal(wan, 1), port: literal(wan, 2), cidr: wan[3], ...(wan[4] && { gateway: wan[4] }) } });
    return true;
  }
  const failover = sdwan.exec(words);
  if (failover) {
    appendNetworkEgressDeclaration(intent, { kind: 'sdwan', row: { host: literal(failover, 1), zone: literal(failover, 2),
      members: [literal(failover, 3), literal(failover, 4)], probes: [failover[5], ...(failover[6] ? [failover[6]] : [])],
      routeId: networkEgressId(failover[7]) } });
    return true;
  }
  const staticRoute = route.exec(words) ?? defaultRoute.exec(words);
  if (staticRoute) {
    const hasPrefix = staticRoute.length === 6;
    appendNetworkEgressDeclaration(intent, { kind: 'route', row: { host: literal(staticRoute, 2), id: networkEgressId(staticRoute[1]),
      destination: hasPrefix ? staticRoute[3] : '0.0.0.0/0', gateway: staticRoute[hasPrefix ? 4 : 3], port: literal(staticRoute, hasPrefix ? 5 : 4) } });
    return true;
  }
  const egress = policy.exec(words);
  if (!egress) return false;
  appendNetworkEgressDeclaration(intent, { kind: 'policy', row: { host: literal(egress, 1), id: networkEgressId(egress[8]), sourceVlan: Number(egress[4]),
    service: egress[3].toUpperCase() as NetworkService['service'], destination: asPrefix(egress[5]), port: literal(egress, 6),
    action: egress[2] === 'cho phep' || egress[2] === 'allow' ? 'accept' : 'deny', nat: networkNatReply(egress[7])! } });
  return true;
}

// Assign IDs only in a new-device design and persist the result in the manifest.
export function assignNetworkEgressIds(intent: NetworkIntent) {
  function fill(rows: { host: string; id: number }[], reserved: { host: string; id: number }[] = []) {
    const occupied = new Map<string, Set<number>>();
    for (const { host, id } of [...reserved, ...rows]) {
      const key = host.toLowerCase();
      const ids = occupied.get(key) ?? new Set<number>();
      ids.add(id);
      occupied.set(key, ids);
    }
    for (const row of rows) if (!row.id) {
      const ids = occupied.get(row.host.toLowerCase())!;
      let id = 1;
      while (ids.has(id)) id++;
      ids.add(id);
      row.id = id;
    }
  }
  const defaults = (intent.sdwan ?? []).map(({ host, routeId }) => ({ host, id: routeId }));
  fill([...(intent.staticRoutes ?? []), ...defaults]);
  intent.sdwan?.forEach((row, index) => { row.routeId = defaults[index].id; });
  fill(intent.egressPolicies ?? [], intent.services?.map(({ firewall, sourceVlan }) => ({ host: firewall, id: sourceVlan })));
}

function representativeHost(intent: Egress, host: string | undefined) {
  return intent.ha.find(pair => pair.b.toLowerCase() === host)?.a.toLowerCase() ?? host;
}

function peerOf(intent: Egress, host: string) {
  return intent.ha.find(pair => pair.a === host)?.b;
}

function reviseWan(intent: Egress, source: string, words: string, context?: EgressEditContext) {
  const furtherClause = /[.!?](?=\s|$)|[;\r\n]|\s+(?:va|roi|dong thoi|sau do)\s+(?=(?:doi|sua|cap nhat|chinh|thay|chuyen|bo sung|them|gan|dat|chon|dung)\s|(?:bat|tat)\s+nat\b)/;
  if (furtherClause.test(words)) return false;
  const wan = wanEdits.map(pattern => pattern.exec(words)).find(Boolean);
  const match = wan ?? sdwanEdits.map(pattern => pattern.exec(words)).find(Boolean);
  if (!match?.groups) return false;
  const { field, member, host: namedHost } = match.groups;
  const device = representativeHost(intent, namedHost);
  const span = match.indices?.groups?.value;
  const input = span && source.slice(...span);
  const canonical = (host: string, port: string) => (context?.resolveWanPort(host, port) ?? port).toLowerCase();
  const matchesHost = (item: { host: string }) => !device || item.host.toLowerCase() === device;
  if (wan) {
    const addressEdit = /^ip/.test(field) && (/gateway/.test(field) || Boolean(input && wanAddressValue.test(normalizeRequest(input))));
    const attribute = addressEdit ? 'wan-address' : /^ip/.test(field) ? 'wan-ip' : 'gateway';
    const role = /^(?:duong )?(?:chinh|primary)$/.test(member ?? '') ? 0 : /^(?:duong )?(?:du phong|phu|backup)$/.test(member ?? '') ? 1 : undefined;
    const candidates = (intent.uplinks ?? []).filter(row => {
      if (!matchesHost(row)) return false;
      if (!member) return true;
      const group = intent.sdwan?.find(item => item.host === row.host);
      const requested = role === undefined ? member : group?.members[role];
      return requested !== undefined && canonical(row.host, requested) === canonical(row.host, row.port);
    });
    // A role may point to a different physical port after an earlier edit in the same request.
    const choices = candidates.map(row => ({ host: row.host, port: canonical(row.host, row.port), peer: peerOf(intent, row.host) }));
    const selector = JSON.stringify(['wan', role ?? member ?? '', device ?? '', choices.map(({ host, port }) => [host, port])]);
    const label = `WAN${member ? ' ' + (role === 0 ? 'chính' : role === 1 ? 'dự phòng' : member) : ''}${namedHost ? ' trên ' + namedHost : ''}`;
    const target = selectEditObject('wan', selector, label, choices, context);
    const row = candidates.find(row => row.host === target.host && canonical(row.host, row.port) === target.port)!;
    const name = `WAN ${target.port} trên ${row.host}${target.peer ? '/' + target.peer : ''}`;
    if (attribute !== 'wan-ip' && !row.gateway) throw Error(`${name} dùng next-hop trong static route. Nêu ID route cần sửa.`);
    const key = (field: EgressField) => JSON.stringify(['wan', target.host, target.port, field]);
    const value = fieldValue(attribute, name, key(attribute), input, context);
    if (attribute === 'wan-address') {
      const [cidr, , gateway] = value.split(' ');
      recordFieldChange('wan-ip', name, key('wan-ip'), cidr, context);
      recordFieldChange('gateway', name, key('gateway'), gateway, context);
      row.cidr = cidr;
      row.gateway = gateway;
    } else {
      recordFieldChange(attribute, name, key(attribute), value, context);
      if (attribute === 'wan-ip') row.cidr = value;
      else row.gateway = value;
    }
    return true;
  }

  const candidates = (intent.sdwan ?? []).filter(matchesHost);
  const selector = JSON.stringify(['sdwan', device ?? '']);
  const target = selectEditObject('sdwan', selector, `SD-WAN${namedHost ? ' trên ' + namedHost : ''}`, candidates.map(row => ({
    host: row.host, id: row.routeId, peer: peerOf(intent, row.host),
  })), context);
  const row = candidates.find(row => row.host === target.host && row.routeId === target.id)!;
  const name = `SD-WAN trên ${row.host}${target.peer ? '/' + target.peer : ''}`;
  const attribute = field ? editFields[field] : 'primary-member';
  const key = JSON.stringify(['sdwan', row.host, row.routeId, attribute]);
  const value = fieldValue(attribute, name, key, input, context);
  if (attribute === 'primary-member') {
    const port = canonical(row.host, value);
    const preferred = row.members.find(member => canonical(row.host, member) === port);
    const backup = row.members.find(member => canonical(row.host, member) !== port);
    if (!preferred || !backup) throw Error(`${name} dùng hai cổng ${row.members.join(' và ')}. Chọn một trong hai làm WAN chính.`);
    recordFieldChange(attribute, name, key, port, context);
    row.members = [preferred, backup];
  } else if (attribute === 'probes') {
    recordFieldChange(attribute, name, key, value, context);
    row.probes = value.split(' ');
  } else if (attribute === 'zone') {
    recordFieldChange(attribute, name, key, value, context);
    const previousZone = row.zone.toLowerCase();
    row.zone = value;
    for (const policy of intent.egressPolicies ?? []) {
      if (policy.host !== row.host || policy.port.toLowerCase() !== previousZone) continue;
      if (context?.changes.has(JSON.stringify(['policy', policy.host, policy.id, 'port']))) continue;
      policy.port = value;
    }
  }
  return true;
}

export function reviseNetworkEgress(intent: Egress, text: string, editContext?: EgressEditContext) {
  const source = text.normalize('NFC');
  const words = normalizeRequest(source);
  if (words.length === source.length && reviseWan(intent, source, words, editContext)) return true;
  const match = fieldFirstEdit.exec(words) ?? objectFirstEdit.exec(words) ?? viaEdit.exec(words) ?? natEdit.exec(words);
  if (!match?.groups) return false;
  const { kind, id, host: requestedHost, value: requestedValue, field: requestedField = 'gateway' } = match.groups;
  const isPolicy = kind === 'policy';
  const attribute = editFields[requestedField];
  if ((isPolicy && attribute === 'gateway') || (!isPolicy && (attribute === 'nat' || attribute === 'service')))
    throw Error(`Trường ${fieldLabels[attribute]} chưa phù hợp với ${isPolicy ? 'policy WAN' : 'route'}.`);
  const label = (isPolicy ? 'policy WAN ' : 'route ') + (id === 'mac dinh' ? 'mặc định' : id);
  const device = representativeHost(intent, requestedHost);
  const rows = isPolicy ? intent.egressPolicies ?? [] : intent.staticRoutes ?? [];
  const choices = rows.filter(row => (!device || row.host.toLowerCase() === device) &&
    (id === 'mac dinh' ? !isPolicy && row.destination === '0.0.0.0/0' : row.id === Number(id)));
  const selector = JSON.stringify([isPolicy ? 'policy' : 'route', id, device ?? '']);
  const found = (pool: ReadonlyArray<(typeof rows)[number]>, target: EgressObject) =>
    pool.find(row => row.host === target.host && row.id === target.id);
  const assigned = editContext?.targets.get(selector);
  let row = assigned && found(rows, assigned);
  if (!row) {
    const kind = isPolicy ? 'policy' : 'route';
    const target = selectEditObject(kind, selector, label + (requestedHost ? ' trên ' + requestedHost : ''),
      choices.map(({ host, id }) => ({ host, id, peer: peerOf(intent, host) })), editContext);
    row = found(choices, target)!;
  }
  if (row.id) editContext?.targets.set(selector, { host: row.host, id: row.id });
  const target = `${isPolicy ? 'policy WAN' : 'route'} ${row.id} trên ${row.host}`;
  const key = JSON.stringify([isPolicy ? 'policy' : 'route', row.host, row.id, attribute]);
  if (requestedValue === undefined && !row.id) throw Error('Ghi ID và giá trị muốn dùng khi khai báo đối tượng mới.');
  const parsed = fieldValue(attribute, target, key, requestedValue, editContext);
  recordFieldChange(attribute, target, key, parsed, editContext);
  if (attribute === 'gateway' && 'gateway' in row) row.gateway = parsed;
  if (attribute === 'destination') row.destination = parsed;
  if (attribute === 'port') row.port = parsed;
  if (attribute === 'nat' && 'sourceVlan' in row) row.nat = parsed === 'enable';
  if (attribute === 'service' && 'service' in row) row.service = parsed as NetworkService['service'];
  return true;
}
