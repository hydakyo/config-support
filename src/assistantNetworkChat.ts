import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { normalizeRequest, resolveAssistantDevice } from './assistantIntent.ts';
import { readNetworkIntent, type NetworkEndpoint, type NetworkIntent, type NetworkNode, type NetworkService } from './assistantNetworkInput.ts';

const preamble = /^(?:(?:hãy|giúp tôi|nhờ bạn)\s+)?(?:tạo|soạn|sinh|lập|cấu hình|thiết kế)\s+(?:topology|sơ đồ đấu nối|mạng chi nhánh)(?:\s+(?:cho )?(?:các )?thiết bị mới)?\s*[:,-]?\s*/iu;
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function requestedNetworkChat(text: string) {
  const normalized = normalizeRequest(text.trim());
  if (/^(?:(?:hay|giup toi|nho ban)\s+)?(?:tao|soan|sinh|lap|cau hinh|thiet ke)\s+(?:topology|so do dau noi|mang chi nhanh)\b/.test(normalized)) return true;
  return /\b(?:noi|ket noi|dau noi)\s+(?:cong\s+)?[a-z0-9./_-]+\s+(?:cua|tren|tai|on)\s+[a-z0-9-]+\s+(?:voi|den|toi|sang|->|↔)\s+/.test(normalized) &&
    /\b(?:access|trunk)\b/.test(normalized) &&
    findAssistantModelHints(text).exactModels.length > 1;
}

export function networkChatScopeIssue(text: string) {
  const words = normalizeRequest(text);
  if (/\b(?:brownfield|running[- ]config|dang van hanh|existing (?:device|system)|production)\b/.test(words)) {
    return 'Với topology đang vận hành, cần port mapping và bản chụp hiện trạng để lập thay đổi theo từng thiết bị.';
  }
  if (/\b(?:khong|bo qua|tru khi|ngoai tru|xoa|huy|tat|remove|delete|disable|unless|except)\b/.test(words) || /(?:^|\s)(?:đừng|dừng)\s/iu.test(text)) {
    return 'Có điều kiện loại trừ hoặc thao tác gỡ trong yêu cầu. Hãy nêu rõ topology cần tạo hoặc thiết kế hiện tại cần sửa.';
  }
}

function newIntent(): NetworkIntent {
  return { kind: 'network-topology', version: 1, nodes: [], links: [], vlans: [], addresses: [], paths: [], ha: [] };
}

function readNode(hostname: string, description: string): NetworkNode | undefined {
  const identity = description.replace(/^(?:model|SKU)\s+/iu, '');
  const modelName = catalogNamePrefix(identity);
  if (!modelName) return;
  const resolved = resolveAssistantDevice([identity]);
  const entry = resolved.entry;
  if (!entry) throw Error(hostname + ' · ' + resolved.question);
  const release = normalizeRequest(identity.slice(modelName.length).trim());
  const revision = entry.hardwareRevision?.replace(/\D/g, '');
  const token = ['dang', 'chay', 'dung', 'firmware', 'version', 'phien ban', ...(entry.os ? [quote(normalizeRequest(entry.os))] : [])].join('|');
  const build = entry.build ? `(?:\\s+build\\s+${quote(entry.build)})?` : '';
  const rev = revision ? `(?:\\s+rev(?:ision)?\\s*${quote(revision)})?` : '';
  if (release && !new RegExp(`^(?:(?:${token})\\s+)*v?${quote(entry.version.toLowerCase())}${build}${rev}$`).test(release)) return;
  return { hostname, model: entry.model, version: entry.version, build: entry.build, hardwareRevision: entry.hardwareRevision };
}

function readEndpoint(value: string): NetworkEndpoint | undefined {
  const endpoint = value.trim().normalize('NFC');
  const words = normalizeRequest(endpoint);
  const portFirst = /^(?:(?:cong|port|interface)\s+)?([a-z0-9./_-]+)\s+(?:cua|tren|tai|on)\s+([a-z0-9-]+)$/d.exec(words);
  const hostFirst = /^([a-z0-9-]+)\s+(?:cong|port|interface)\s+([a-z0-9./_-]+)$/d.exec(words);
  const read = (match: RegExpExecArray, key: number) => endpoint.slice(...match.indices![key]);
  if (portFirst) return { host: read(portFirst, 2), port: read(portFirst, 1) };
  if (hostFirst) return { host: read(hostFirst, 1), port: read(hostFirst, 2) };
}

function appendClause(intent: NetworkIntent, excerpt: string) {
  const source = excerpt.trim().normalize('NFC').replace(/[.!?]$/, '');
  const words = normalizeRequest(source);
  if (source.length !== words.length) return false;
  const literal = (match: RegExpExecArray, key: number) => source.slice(...match.indices![key]);
  const node = /^(?:(?:switch|firewall|core|thiet bi|node)\s+)?([a-z0-9-]+)\s+(?:la|dung|model)\s+(.+)$/d.exec(words);
  const reverseNode = /^(?:(?:switch|firewall|core|thiet bi|node)\s+)?(.+)\s+hostname\s+([a-z0-9-]+)$/d.exec(words);
  if (node || reverseNode) {
    const identified = node ? readNode(literal(node, 1), literal(node, 2)) : readNode(literal(reverseNode!, 2), literal(reverseNode!, 1));
    if (identified) { intent.nodes.push(identified); return true; }
  }
  const link = /^(?:link\s+([a-z0-9_.-]+)\s*:\s*)?(?:noi|ket noi|dau noi)\s+(.+?)\s+(?:voi|den|toi|sang|->|↔)\s+(.+?)\s*,?\s+(?:(?:mode|che do)\s+)?(access|trunk)\s+(?:(?:cho phep|mang|cho)\s+)?(?:vlan\s+)?(\d+(?:\s*(?:[,;+]|\bva\b)\s*\d+)*)(?:\s*,?\s*\bnative\s+(?:vlan\s+)?(\d+))?$/d.exec(words);
  if (link) {
    const a = readEndpoint(literal(link, 2)), b = readEndpoint(literal(link, 3));
    if (!a || !b) return false;
    intent.links.push({ id: link[1] ? literal(link, 1) : '', a, b, mode: link[4] === 'access' ? 'access' : 'trunk',
      vlans: link[5].split(/\s*(?:[,;+]|\bva\b)\s*/).map(Number), ...(link[6] && { nativeVlan: Number(link[6]) }) });
    return true;
  }
  const vlan = /^(?:tao\s+)?vlan\s*(\d{1,4})\s+(?:ten\s+)?([a-z0-9_][\w.-]*)$/d.exec(words);
  if (vlan) { intent.vlans.push({ id: Number(vlan[1]), name: literal(vlan, 2) }); return true; }
  const address = /^(?:gateway|ip(?:v4)?|dia chi ip)\s+vlan\s*(\d{1,4})\s+(?:tren|tai|cua|on)\s+([a-z0-9-]+)\s*(?:la\s+|[:=]\s*)?(\d+(?:\.\d+){3}\/\d{1,2})$/d.exec(words);
  if (address) {
    intent.addresses.push({ host: literal(address, 2), vlan: Number(address[1]), cidr: literal(address, 3) });
    return true;
  }
  const access = /^(?:gan\s+)?(?:cong|ports?)\s+([a-z0-9./+_-]+)\s+(?:tren|cua|tai)\s+([a-z0-9-]+)\s+access\s+(?:vlan\s*)?(\d{1,4})$/d.exec(words);
  if (access) {
    (intent.accessPorts ??= []).push({ host: literal(access, 2), ports: literal(access, 1), vlan: Number(access[3]) });
    return true;
  }
  const path = /^(?:kiem tra|xac minh)\s+vlan\s*(\d{1,4})\s+(?:di\s+)?tu\s+([a-z0-9-]+)\s+(?:den|toi)\s+([a-z0-9-]+)$/d.exec(words);
  if (path) { intent.paths.push({ from: literal(path, 2), to: literal(path, 3), vlan: Number(path[1]) }); return true; }
  const permit = /^tren\s+([a-z0-9-]+)\s+chi cho phep\s+(https|http|ssh|dns|ping)\s+tu vlan\s*(\d{1,4})\s+(?:den|toi)\s+(\d+(?:\.\d+){3})$/d.exec(words);
  if (permit) {
    (intent.services ??= []).push({ firewall: literal(permit, 1), service: permit[2].toUpperCase() as NetworkService['service'],
      sourceVlan: Number(permit[3]), destination: literal(permit, 4) });
    return true;
  }
  return false;
}

function complete(intent: NetworkIntent) {
  if (intent.nodes.length < 2) throw Error('Nêu hostname, model/SKU và firmware của từng thiết bị trong topology.');
  if (!intent.links.length) throw Error('Nêu cổng và hostname ở hai đầu mỗi link, cùng mode access hoặc trunk và danh sách VLAN.');
  const ids = new Set(intent.links.map(({ id }) => id.toLowerCase()).filter(Boolean));
  let ordinal = 1;
  for (const link of intent.links) if (!link.id) {
    while (ids.has('l' + ordinal)) ordinal++;
    link.id = 'L' + ordinal++;
  }
  const known = new Set(intent.vlans.map(({ id }) => id));
  const missing = [...new Set(intent.links.flatMap(({ vlans }) => vlans))].filter(id => !known.has(id));
  if (missing.length) throw Error('Nêu tên cho VLAN ' + missing.join(', ') + ' được dùng trên link.');
  return JSON.stringify(readNetworkIntent(JSON.stringify(intent)), null, 2);
}

export function localNetworkChat(turns: readonly string[]) {
  const intent = newIntent();
  const clauses = turns.flatMap(turn => turn.replace(preamble, '').split(/[.!?](?=\s|$)|[;\r\n]+/)).map(clause => clause.trim()).filter(Boolean);
  if (!clauses.length || !clauses.every(clause => appendClause(intent, clause))) return;
  return complete(intent);
}

export function groundedNetworkChat(turns: readonly string[], evidence: readonly string[]) {
  const intent = newIntent();
  if (!Array.isArray(evidence) || !evidence.length || evidence.length > 60) throw Error('Chưa có đủ trích dẫn để đối chiếu topology.');
  const requests = turns.map(turn => turn.normalize('NFC'));
  const uncovered = requests.map(turn => turn.split(''));
  for (const excerpt of new Set(evidence)) {
    if (typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 512 || /[\r\n]/.test(excerpt)) throw Error('Trích dẫn topology cần là một cụm liền mạch trong yêu cầu.');
    const literal = excerpt.trim().normalize('NFC');
    const expression = new RegExp('(?<![\\w./-])' + quote(literal) + '(?=$|[^\\w./-]|\\.(?=\\s|$))', 'g');
    let found = false;
    for (const [index, request] of requests.entries()) for (const match of request.matchAll(expression)) {
      found = true;
      uncovered[index].fill(' ', match.index, match.index + match[0].length);
    }
    if (!found) throw Error('Có thông số topology chưa khớp với cụm từ gốc.');
    if (!appendClause(intent, literal)) throw Error('Chưa ánh xạ được cụm “' + literal + '” vào thiết bị, link, VLAN hoặc IP.');
  }
  const remaining = normalizeRequest(uncovered.map(chars => chars.join('').replace(preamble, '')).join(' '));
  if (/\d|\b(?:vlan|trunk|native|tagged|gateway|ip|hostname|uplink|cong|firmware|baseline|policy|nat|route|lacp|access|bgp|ospf|sdwan|vsx|vpc|ha|dhcp|ntp|syslog)\b/.test(remaining)) {
    throw Error('Còn dữ kiện topology chưa được ánh xạ. Hãy đối chiếu các cổng, VLAN và địa chỉ trong yêu cầu.');
  }
  return complete(intent);
}
