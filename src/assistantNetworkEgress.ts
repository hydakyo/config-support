import { normalizeRequest } from './assistantIntent.ts';
import type { NetworkIntent, NetworkService } from './assistantNetworkInput.ts';
import { isUnicastIpv4 } from './validator.ts';

type Egress = Pick<NetworkIntent, 'uplinks' | 'staticRoutes' | 'egressPolicies' | 'ha'>;
type EgressObject = { host: string; id: number };
type EgressField = 'gateway' | 'destination' | 'port' | 'nat' | 'service';
export type EgressEditQuestion =
  | { kind: 'target'; key: string; object: 'route' | 'policy'; options: (EgressObject & { peer?: string })[] }
  | { kind: 'value'; key: string; field: EgressField };
export type EgressEditAnswer =
  | { kind: 'target'; key: string; target: EgressObject }
  | { kind: 'value'; key: string; value: string };
export interface EgressEditContext {
  answers: readonly EgressEditAnswer[];
  targets: Map<string, EgressObject>;
  changes: Map<string, string>;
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
const uplink = new RegExp(String.raw`^wan\s+(?:(?:tren|on)\s+)?(${host})\s+(?:cong\s+)?(${port})\s+(?:ip\s+)?(${cidr})$`, 'd');
const nextHop = String.raw`\s+(?:qua|via)\s+(${ipv4})\s+(?:tren(?:\s+cong)?|cong|on)\s+(${port})`;
const route = new RegExp(String.raw`^(?:static route|route tinh|tuyen tinh)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})\s+(?:den|toi|to)\s+(${cidr})${nextHop}$`, 'd');
const defaultRoute = new RegExp(String.raw`^(?:route mac dinh|tuyen mac dinh|default route)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})${nextHop}$`, 'd');
const policy = new RegExp(String.raw`^(?:tren|on)\s+(${host})\s*,?\s+(cho phep|chan|allow|deny)\s+(https|http|ssh|dns|ping)\s+(?:tu|from)\s+vlan\s*(\d+)\s+(?:den|toi|to)\s+(?:(?:may chu|server|host)\s+)?(${ipv4}(?:/\d{1,2})?)\s+(?:qua|via)\s+(?:cong\s+)?(${port})\s*,?\s+nat\s+(bat|tat|on|off|enable|disable)(?:\s*,?\s+policy\s+(\d+))?$`, 'd');
const edit = String.raw`(?:doi|sua|cap nhat|chinh|thay|chuyen)`;
const field = String.raw`(?<field>gateway|next[- ]hop|ip dich|may chu dich|dich|cong ra|cong|nat|dich vu|service)`;
const object = String.raw`(?<kind>route|tuyen|policy)\s+(?:so\s+)?(?<id>\d+|mac dinh)`;
const onDevice = String.raw`(?:\s+(?:tren|cua|tai|on)\s+(?<host>${host}))?`;
const value = String.raw`(?:\s+(?:thanh|sang|qua|la)(?:\s+(?<value>[\w./-]+))?)?`;
const fieldFirstEdit = new RegExp(String.raw`^${edit}\s+${field}\s+(?:cua\s+)?${object}${onDevice}${value}$`);
const objectFirstEdit = new RegExp(String.raw`^${object}${onDevice}\s*,?\s+${edit}\s+${field}${value}$`);
const viaEdit = new RegExp(String.raw`^(?:cho|dat)\s+${object}${onDevice}\s+(?:di qua|qua|dung next[- ]hop)\s+(?<value>${ipv4})$`);
const natEdit = new RegExp(String.raw`^(?<value>bat|tat)\s+(?<field>nat)\s+(?:(?:cua|cho)\s+)?${object}${onDevice}$`);
const portValue = new RegExp('^' + port + '$');
const destinationValue = new RegExp('^' + ipv4 + '(?:/\\d{1,2})?$');
const asPrefix = (destination: string) => destination.includes('/') ? destination : destination + '/32';
const editFields: Record<string, EgressField> = {
  gateway: 'gateway', 'next-hop': 'gateway', 'next hop': 'gateway',
  dich: 'destination', 'ip dich': 'destination', 'may chu dich': 'destination',
  cong: 'port', 'cong ra': 'port', nat: 'nat', 'dich vu': 'service', service: 'service',
};
const fieldLabels: Record<EgressField, string> = {
  gateway: 'next-hop IPv4', destination: 'đích IPv4 hoặc CIDR', port: 'cổng ra', nat: 'trạng thái NAT', service: 'dịch vụ',
};

function parseEditValue(field: EgressField, text: string) {
  switch (field) {
    case 'gateway': return isUnicastIpv4(text) ? text : undefined;
    case 'destination': return destinationValue.test(text) ? asPrefix(text) : undefined;
    case 'port': return portValue.test(text) ? text : undefined;
    case 'nat': return /^(?:bat|tat|on|off|enable|disable)$/.test(text) ? (/^(?:bat|on|enable)$/.test(text) ? 'enable' : 'disable') : undefined;
    case 'service': return /^(?:https|http|ssh|dns|ping)$/.test(text) ? text.toUpperCase() : undefined;
  }
}

// undefined denotes a new instruction. null denotes a short reply that does
// not answer the current question unambiguously.
export function readEgressEditAnswer(question: EgressEditQuestion, text: string): EgressEditAnswer | null | undefined {
  const words = normalizeRequest(text.trim().replace(/[.!?]+$/u, '')).replace(/\s+nhe$/, '');
  if (question.kind === 'target') {
    const id = /^(?:(id|so|route|policy)\s+)?(\d+)$/.exec(words);
    const device = /^(?:(?:tren|chon|dung)\s+)?([a-z0-9-]+)(?:\s*(?:\/\s*|\s+(?:(route|policy|id)\s+)?)(\d+))?$/.exec(words);
    if (!id && !device) return;
    const role = id?.[1] ?? device?.[2];
    if ((role === 'route' || role === 'policy') && role !== question.object) return null;
    const options = question.options.filter(option => id ? option.id === Number(id[2])
      : [option.host, option.peer].some(name => name?.toLowerCase() === device![1]) && (!device![3] || option.id === Number(device![3])));
    if (options.length !== 1) return null;
    const { host, id: selectedId } = options[0];
    return { kind: 'target', key: question.key, target: { host, id: selectedId } };
  }
  const prefixed = /^(ip dich|may chu dich|next[- ]hop|gateway|dich vu|dich|cong(?: ra)?|nat|service|ip|gia tri)(?:\s+la)?\s+(.+)$/.exec(words);
  const literal = prefixed?.[2] ?? words;
  if (!/^[\w./-]+$/.test(literal)) return;
  const label = prefixed?.[1];
  if (label && label !== 'gia tri' && (label === 'ip' ? !['gateway', 'destination'].includes(question.field) : editFields[label] !== question.field)) return null;
  const value = parseEditValue(question.field, literal);
  return value === undefined ? null : { kind: 'value', key: question.key, value };
}

function requestedId(value?: string) {
  if (value !== undefined && (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535)) throw Error('ID route và policy phải từ 1 đến 65535.');
  return Number(value ?? 0);
}

function addRow<T extends { host: string; id?: number }>(rows: T[], row: T) {
  const alreadyPresent = rows.some(current => Object.entries(row).every(([key, value]) => {
    if (key === 'id' && value === 0) return true;
    const previous = Reflect.get(current, key);
    return key === 'host' || key === 'port' ? String(previous).toLowerCase() === String(value).toLowerCase() : previous === value;
  }));
  if (!alreadyPresent) rows.push(row);
}

export function appendNetworkEgress(intent: Egress, source: string) {
  const text = source.trim().normalize('NFC');
  const words = normalizeRequest(text);
  if (words.length !== text.length) return false;
  const literal = (match: RegExpExecArray, key: number) => text.slice(...match.indices![key]);
  const wan = uplink.exec(words);
  if (wan) {
    addRow(intent.uplinks ??= [], { host: literal(wan, 1), port: literal(wan, 2), cidr: wan[3] });
    return true;
  }
  const staticRoute = route.exec(words) ?? defaultRoute.exec(words);
  if (staticRoute) {
    const hasPrefix = staticRoute.length === 6;
    addRow(intent.staticRoutes ??= [], { host: literal(staticRoute, 2), id: requestedId(staticRoute[1]),
      destination: hasPrefix ? staticRoute[3] : '0.0.0.0/0', gateway: staticRoute[hasPrefix ? 4 : 3], port: literal(staticRoute, hasPrefix ? 5 : 4) });
    return true;
  }
  const egress = policy.exec(words);
  if (!egress) return false;
  addRow(intent.egressPolicies ??= [], { host: literal(egress, 1), id: requestedId(egress[8]), sourceVlan: Number(egress[4]),
    service: egress[3].toUpperCase() as NetworkService['service'], destination: asPrefix(egress[5]), port: literal(egress, 6),
    action: egress[2] === 'cho phep' || egress[2] === 'allow' ? 'accept' : 'deny', nat: ['bat', 'on', 'enable'].includes(egress[7]) });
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
  fill(intent.staticRoutes ?? []);
  fill(intent.egressPolicies ?? [], intent.services?.map(({ firewall, sourceVlan }) => ({ host: firewall, id: sourceVlan })));
}

export function reviseNetworkEgress(intent: Egress, text: string, editContext?: EgressEditContext) {
  const words = normalizeRequest(text);
  const match = fieldFirstEdit.exec(words) ?? objectFirstEdit.exec(words) ?? viaEdit.exec(words) ?? natEdit.exec(words);
  if (!match?.groups) return false;
  const { kind, id, host: requestedHost, value: requestedValue, field: requestedField = 'gateway' } = match.groups;
  const isPolicy = kind === 'policy';
  const attribute = editFields[requestedField];
  if ((isPolicy && attribute === 'gateway') || (!isPolicy && (attribute === 'nat' || attribute === 'service')))
    throw Error(`Trường ${fieldLabels[attribute]} chưa phù hợp với ${isPolicy ? 'policy WAN' : 'route'}.`);
  const label = (isPolicy ? 'policy WAN ' : 'route ') + (id === 'mac dinh' ? 'mặc định' : id);
  const device = intent.ha.find(pair => pair.b.toLowerCase() === requestedHost)?.a.toLowerCase() ?? requestedHost;
  const rows = isPolicy ? intent.egressPolicies ?? [] : intent.staticRoutes ?? [];
  const choices = rows.filter(row => (!device || row.host.toLowerCase() === device) &&
    (id === 'mac dinh' ? !isPolicy && row.destination === '0.0.0.0/0' : row.id === Number(id)));
  const selector = JSON.stringify([isPolicy ? 'policy' : 'route', id, device ?? '']);
  const found = (pool: ReadonlyArray<(typeof rows)[number]>, target: EgressObject) =>
    pool.find(row => row.host === target.host && row.id === target.id);
  const assigned = editContext?.targets.get(selector);
  const binding = editContext?.answers.find(answer => answer.kind === 'target' && answer.key === selector);
  let row = assigned && found(rows, assigned);
  if (!row && binding?.kind === 'target') row = found(choices, binding.target);
  if (!row && !binding && choices.length === 1) row = choices[0];
  if (!row) {
    if (!choices.length) throw Error(`Chưa có ${label}${requestedHost ? ' trên ' + requestedHost : ''} trong topology hiện tại.`);
    if (choices.some(choice => !choice.id)) throw Error('Ghi ID cho các đối tượng mới trước khi chọn một đối tượng để sửa.');
    const options = choices.map(({ host, id }) => ({ host, id, peer: intent.ha.find(pair => pair.a === host)?.b }));
    throw new EgressEditNeedsAnswer({ kind: 'target', key: selector, object: isPolicy ? 'policy' : 'route', options },
      `Có nhiều ${label}. Chọn ${options.map(({ host, peer, id }) => `${peer ? host + '/' + peer : host} / ${id}`).join(', ')}. Trả lời hostname hoặc hostname kèm ID để chọn đúng đối tượng.`);
  }
  if (row.id) editContext?.targets.set(selector, { host: row.host, id: row.id });
  const target = `${isPolicy ? 'policy WAN' : 'route'} ${row.id} trên ${row.host}`;
  const key = JSON.stringify([isPolicy ? 'policy' : 'route', row.host, row.id, attribute]);
  const response = editContext?.answers.find(answer => answer.kind === 'value' && answer.key === key);
  const input = requestedValue ?? (response?.kind === 'value' ? response.value.toLowerCase() : undefined);
  const parsed = input === undefined ? undefined : parseEditValue(attribute, input);
  if (parsed === undefined) {
    if (requestedValue !== undefined) throw Error(`Giá trị ${fieldLabels[attribute]} chưa hợp lệ cho ${target}.`);
    if (!row.id) throw Error('Ghi ID và giá trị muốn dùng khi khai báo đối tượng mới.');
    const hint = attribute === 'nat' ? ' Trả lời “bật” hoặc “tắt”.' : '';
    throw new EgressEditNeedsAnswer({ kind: 'value', key, field: attribute }, `Gửi ${fieldLabels[attribute]} mới cho ${target}.${hint}`);
  }
  const existing = editContext?.changes.get(key);
  if (existing !== undefined && existing !== parsed)
    throw Error(`${target} có hai giá trị ${fieldLabels[attribute]} khác nhau trong cùng yêu cầu.`);
  editContext?.changes.set(key, parsed);
  if (attribute === 'gateway' && 'gateway' in row) row.gateway = parsed;
  if (attribute === 'destination') row.destination = parsed;
  if (attribute === 'port') row.port = parsed;
  if (attribute === 'nat' && 'nat' in row) row.nat = parsed === 'enable';
  if (attribute === 'service' && 'service' in row) row.service = parsed as NetworkService['service'];
  return true;
}
