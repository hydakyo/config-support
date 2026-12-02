import { findAssistantModelHints } from './assistantCatalog.ts';
import type { AssistantLinkQuotes, AssistantPlan } from './assistantContract.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { fortiVlanPlanReader } from './assistantFortiVlanPlan.ts';
import { supportsFortiServiceDesign } from './assistantFortiServices.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { localClauseReader } from './assistantLocalClauses.ts';
import { reviseNetworkEndpoint } from './assistantNetwork.ts';
import { appendNetworkEgress, appendNetworkEgressDeclaration, assignNetworkEgressIds, networkNatReply, reviseNetworkEgress,
  type EgressPolicyDraft, type NetworkEgressDeclaration } from './assistantNetworkEgress.ts';
import { readNetworkIntent, readNetworkVlanList, type NetworkLink, type NetworkLinkEndpoint, type NetworkIntent, type NetworkNode, type NetworkService } from './assistantNetworkInput.ts';
import { readTopologyIdentityAnswer, readTopologyNode, resolveTopologyNode, type TopologyIdentity, type TopologyIdentityField, type TopologyNodeDraft } from './assistantTopologyNode.ts';
import { readQuotedTopologyEgress } from './assistantTopologyEgress.ts';
import { switchInputFormat } from './switchInput.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { portNameMap } from './portRange.ts';
import { isUnicastIpv4, parseCidr } from './validator.ts';

const preamble = /^(?:(?:hãy|giúp tôi|nhờ bạn)\s+)?(?:tạo|soạn|sinh|lập|cấu hình|thiết kế)\s+(?:topology|sơ đồ đấu nối|mạng chi nhánh)(?:\s+(?:cho )?(?:các )?thiết bị mới)?\s*[:,-]?\s*/iu;
const clauseBoundary = /[.!?](?=\s|$)|[;\r\n]+/;
const haPairClause = new RegExp([
  String.raw`^(?:ghep|tao cum)\s+([a-z0-9-]+)\s+(?:va|\+)\s+([a-z0-9-]+)`,
  String.raw`\s+(?:thanh|lam)\s+(?:cum\s+)?(?:ha|fgcp)\s+(?:a[/-]p|active[ /-]passive)`,
  String.raw`\s*,?\s+(?:group(?: name)?|nhom)\s+([\w.-]+)\s+(?:group\s+)?id\s+(\d+)`,
  String.raw`\s*,?\s+heartbeat\s+([\w.-]+)\s*(?:\sva\s|\+)\s*([\w.-]+)`,
  String.raw`\s*,?\s+session[- ]pickup\s+(bat|tat|on|off|enable|disable)`,
  String.raw`(?:\s*,?\s+priority\s+(\d+)\s*\/\s*(\d+))?`,
  String.raw`(?:\s*,?\s+lacp(?:[- ]ha)?[- ]secondary\s+(enable|disable|bat|tat))?$`,
].join(''), 'd');
const lagType = String.raw`(?:lacp|lcap|lag|aggregate|port[- ]?channel)`;
const memberList = String.raw`[a-z0-9./_-]+(?:\s*(?:\+|\bva\b)\s*[a-z0-9./_-]+)*`;
const lagFirst = new RegExp(String.raw`^${lagType}\s+([a-z0-9_.-]+)\s+(?:cong|ports?|members?)\s+(${memberList})\s+(?:cua|tren|tai|on)\s+([a-z0-9-]+)$`, 'd');
const lagHostFirst = new RegExp(String.raw`^([a-z0-9-]+)\s+${lagType}\s+([a-z0-9_.-]+)\s+(?:cong|ports?|members?)\s+(${memberList})$`, 'd');
const lagMembersFirst = new RegExp(String.raw`^([a-z0-9-]+)\s+(?:lay|dung|chon|gom|gop|su dung)\s+(?:(?:cong|ports?|members?)\s+)?(${memberList})\s+(?:lam|gom thanh|dua vao|vao|thanh)\s+${lagType}\s+([a-z0-9_.-]+)$`, 'd');

type TopologyDraft = Omit<NetworkIntent, 'nodes' | 'egressPolicies'> & { nodes: TopologyNodeDraft[]; egressPolicies?: EgressPolicyDraft[] };
type TopologyQuestion = { kind: 'identity'; hostname: string; field: TopologyIdentityField } | { kind: 'vlan'; id: number }
  | { kind: 'native'; link: string } | { kind: 'gateway'; hostname: string; vlan: number }
  | { kind: 'wan'; hostname: string; port: string; cidr?: string } | { kind: 'policy-nat'; index: number };
type PendingTopology = { draft: TopologyDraft; slot?: TopologyQuestion };
type TopologyChatResult = { source: string; draft: TopologyDraft } | (PendingTopology & { message: string });
export type NetworkChatCheckpoint = PendingTopology & { anchor: string; through: string };
class InvalidTopologyAnswer extends Error {}
export class TopologyEvidenceError extends Error {}

function matchTopologyEvidence(turns: readonly string[], evidence: readonly string[], distinct = false) {
  try { return matchAssistantEvidence(turns, evidence, distinct); }
  catch (error) { throw new TopologyEvidenceError(error instanceof Error ? error.message : 'Chưa đối chiếu được trích dẫn topology.'); }
}

export function requestedNetworkChat(text: string) {
  const normalized = normalizeRequest(text.trim());
  if (/^(?:(?:hay|giup toi|nho ban)\s+)?(?:tao|soan|sinh|lap|cau hinh|thiet ke)\s+(?:topology|so do dau noi|mang chi nhanh)\b/.test(normalized)) return true;
  if (!/\b(?:access|trunk)\b/.test(normalized)) return false;
  const link = /\b(?:noi|ket noi|dau noi)\s+(?:cong\s+)?[a-z0-9./_-]+\s+(?:cua|tren|tai|on)\s+[a-z0-9-]+\s+(?:voi|den|toi|sang|->|↔)\s+/.test(normalized) ||
    /\b(?:noi|ket noi|dau noi)\s+[^,.!;\r\n]*\b(?:lacp|lcap|lag|aggregate|port[- ]?channel)\b/.test(normalized) ||
    /\b(?:chay|di|keo)\s+tu\b[^.!?]*\b(?:den|toi|sang|qua)\b/.test(normalized);
  if (!link) return false;
  if (findAssistantModelHints(text).exactModels.length > 1) return true;
  // A repeated SKU still describes separate devices when the user assigns two hostnames.
  const hosts = new Set<string>();
  for (const clause of text.split(clauseBoundary)) {
    const node = readTopologyNode(clause.trim().normalize('NFC'), hosts);
    if (node?.update.model) hosts.add(node.hostname.toLowerCase());
    if (hosts.size >= 2) return true;
  }
  return false;
}

export function networkChatScopeIssue(text: string) {
  const words = normalizeRequest(text);
  if (/\b(?:brownfield|running[- ]config|dang van hanh|existing (?:device|system)|production)\b/.test(words)) {
    return 'Với topology đang vận hành, cần port mapping và bản chụp hiện trạng để lập thay đổi theo từng thiết bị.';
  }
  const scope = words.replace(/\b(s?nat|session[- ]pickup|lacp(?:[- ]ha)?[- ]secondary)\s+(?:tat|off|disable)\b/g, '$1')
    .replace(/\b(?:tat|disable)\s+(s?nat)\b/g, '$1');
  if (/(?<![\w.-])(?:khong|bo qua|tru khi|ngoai tru|xoa|huy|tat|remove|delete|disable|unless|except)(?![\w.-])/.test(scope) || /(?:^|\s)(?:đừng|dừng)\s/iu.test(text)) {
    return 'Có điều kiện loại trừ hoặc thao tác gỡ trong yêu cầu. Hãy nêu rõ topology cần tạo hoặc thiết kế hiện tại cần sửa.';
  }
}

function newIntent(): TopologyDraft {
  return { kind: 'network-topology', version: 1, nodes: [], links: [], vlans: [], addresses: [], paths: [], ha: [] };
}

function nodeDraft(intent: TopologyDraft, hostname: string): TopologyNodeDraft {
  const existing = intent.nodes.find(node => node.hostname.toLowerCase() === hostname.toLowerCase());
  if (existing) return existing;
  const node = { hostname };
  intent.nodes.push(node);
  return node;
}

function applyIdentity(node: TopologyNodeDraft, update: TopologyIdentity, seen: Map<string, string>) {
  for (const [key, value] of Object.entries(update) as [TopologyIdentityField, string][]) {
    const field = node.hostname.toLowerCase() + '/' + key;
    if (seen.has(field) && seen.get(field) !== value.toLowerCase()) throw Error(`Có hai giá trị ${key} cho ${node.hostname} trong cùng tin nhắn.`);
    seen.set(field, value.toLowerCase());
  }
  if (update.model && node.model && normalizeRequest(update.model) !== normalizeRequest(node.model)) {
    const before = findAssistantModelHints(node.model);
    const after = findAssistantModelHints(update.model);
    const sameModel = after.exactModels.length === 1 && before.exactModels.includes(after.exactModels[0]);
    if (!sameModel && before.exactModels.length && !before.unknownModels.length) {
      node.version = undefined;
      node.build = undefined;
      node.revision = undefined;
    }
  }
  if (update.version && node.version && update.version !== node.version) node.build = undefined;
  Object.assign(node, update);
}

function setNative(intent: TopologyDraft, linkId: string, vlan: number) {
  const link = intent.links.find(row => row.id.toLowerCase() === linkId.toLowerCase());
  if (!link || link.mode !== 'trunk') throw Error(`${linkId} cần là một link trunk đã khai báo.`);
  if (!link.vlans.includes(vlan)) throw new InvalidTopologyAnswer(`Native VLAN của ${link.id} phải thuộc danh sách VLAN ${link.vlans.join(', ')}.`);
  link.nativeVlan = vlan;
}

function setGateway(intent: TopologyDraft, hostname: string, vlan: number, cidr: string) {
  const host = nodeDraft(intent, hostname).hostname;
  const existing = intent.addresses.find(item => item.host === host && item.vlan === vlan);
  if (existing && existing.cidr !== cidr) throw Error(`Gateway VLAN ${vlan} trên ${host} đã là ${existing.cidr}. Hãy kiểm tra lại IP planning.`);
  if (!existing) intent.addresses.push({ host, vlan, cidr });
}

function applyAnswer(intent: TopologyDraft, source: string, slot: TopologyQuestion | undefined, seen: Map<string, string>) {
  if (!slot) return false;
  switch (slot.kind) {
    case 'identity': {
      const update = readTopologyIdentityAnswer(source, slot.field);
      if (!update) return false;
      const node = nodeDraft(intent, slot.hostname);
      if (slot.field === 'model' && node.model && update.model) {
        const known = findAssistantModelHints(node.model);
        const reply = findAssistantModelHints(update.model);
        if (known.familyModels.length && reply.exactModels.length && !reply.exactModels.some(model => known.familyModels.includes(model))) {
          throw new InvalidTopologyAnswer(`SKU ${update.model} khác dòng đã nêu cho ${node.hostname}. Để đổi dòng, ghi rõ ${node.hostname} là ${update.model}.`);
        }
      }
      applyIdentity(node, update, seen);
      return true;
    }
    case 'vlan':
      if (!/^[a-z0-9][a-z0-9_.-]{0,31}$/i.test(source) || /\d+\.\d+/.test(source)) return false;
      intent.vlans.push({ id: slot.id, name: source });
      return true;
    case 'native':
      if (!/^\d{1,4}$/.test(source)) return false;
      setNative(intent, slot.link, Number(source));
      return true;
    case 'gateway':
      if (!/^\d+(?:\.\d+){3}\/\d{1,2}$/.test(source)) return false;
      if (!parseCidr(source)) throw new InvalidTopologyAnswer(`IPv4/CIDR chưa hợp lệ cho VLAN ${slot.vlan} trên ${slot.hostname}.`);
      setGateway(intent, slot.hostname, slot.vlan, source);
      return true;
    case 'wan': {
      const words = normalizeRequest(source);
      const complete = /^(?:ip\s+)?(\d+(?:\.\d+){3}\/\d{1,2}),?\s+(?:gateway|next[- ]hop)\s+(\d+(?:\.\d+){3})$/.exec(words);
      const gateway = complete?.[2] ?? (slot.cidr && /^(?:(?:gateway|next[- ]hop)\s+)?(\d+(?:\.\d+){3})$/.exec(words)?.[1]);
      const cidr = complete?.[1] ?? slot.cidr;
      if (!gateway || !cidr) return false;
      const ip = parseCidr(cidr);
      const gw = parseCidr(gateway + '/' + cidr.split('/')[1]);
      if ((slot.cidr && slot.cidr !== cidr) || !isUnicastIpv4(gateway) || !ip || !gw || gw.first !== ip.first || gateway === ip.address)
        throw new InvalidTopologyAnswer(`${slot.hostname} ${slot.port} cần gateway IPv4 là một host khác trong cùng subnet WAN${slot.cidr ? ' ' + slot.cidr : ''}.`);
      return appendNetworkEgress(intent, `WAN ${slot.hostname} ${slot.port} ${cidr} gateway ${gateway}`);
    }
    case 'policy-nat': {
      const nat = networkNatReply(source);
      const rule = intent.egressPolicies?.[slot.index];
      if (nat === undefined || !rule || rule.nat !== undefined) return false;
      rule.nat = nat;
      return true;
    }
  }
}

function readEndpoint(value: string): NetworkLinkEndpoint | undefined {
  const endpoint = value.trim().normalize('NFC');
  const words = normalizeRequest(endpoint);
  const portFirst = /^(?:(?:cong|port|interface)\s+)?([a-z0-9./_-]+)\s+(?:cua|tren|tai|on)\s+([a-z0-9-]+)$/d.exec(words);
  const hostFirst = /^([a-z0-9-]+)\s+(?:(?:dung|lay|chon|su dung)\s+)?(?:cong|port|interface)\s+([a-z0-9./_-]+)$/d.exec(words);
  const read = (match: RegExpExecArray, key: number) => endpoint.slice(...match.indices![key]);
  const readMembers = (match: RegExpExecArray, key: number) => read(match, key).split(/\s*\+\s*|\s+v[aà]\s+/iu);
  const lag = lagFirst.exec(words);
  if (lag) return { host: read(lag, 3), port: read(lag, 1), members: readMembers(lag, 2) };
  const hostLag = lagHostFirst.exec(words);
  if (hostLag) return { host: read(hostLag, 1), port: read(hostLag, 2), members: readMembers(hostLag, 3) };
  const membersFirst = lagMembersFirst.exec(words);
  if (membersFirst) return { host: read(membersFirst, 1), port: read(membersFirst, 3), members: readMembers(membersFirst, 2) };
  if (portFirst) return { host: read(portFirst, 2), port: read(portFirst, 1) };
  if (hostFirst) return { host: read(hostFirst, 1), port: read(hostFirst, 2) };
}

function readTraffic(value: string): Pick<NetworkLink, 'mode' | 'vlans' | 'nativeVlan'> | undefined {
  const traffic = /^(?:(?:mode|che do)\s+)?(access|trunk)\s+(?:(?:cho phep|mang|cho)\s+)?(?:vlan\s+)?(\d+(?:\s*(?:[,;+–-]|\b(?:va|den|toi)\b)\s*\d+)*)(?:\s*,?\s*\b(?:native|pvid)\s+(?:vlan\s+)?(\d+))?$/.exec(normalizeRequest(value.trim()));
  if (traffic) return { mode: traffic[1] === 'access' ? 'access' : 'trunk', vlans: readNetworkVlanList(traffic[2]),
    ...(traffic[3] && { nativeVlan: Number(traffic[3]) }) };
}

function appendLink(intent: TopologyDraft, link: NetworkLink) {
  for (const end of [link.a, link.b]) end.host = nodeDraft(intent, end.host).hostname;
  intent.links.push(link);
}

function readQuotedLink(link: AssistantLinkQuotes): NetworkLink {
  const source = link.source.trim().normalize('NFC');
  const fields = [link.a, link.b, link.traffic, ...(link.id === undefined ? [] : [link.id])];
  const { excerpts } = matchTopologyEvidence([source], fields);
  let offset = 0, remaining = '';
  if (excerpts.length !== fields.length) throw new TopologyEvidenceError('Các cụm trích dẫn của link phải tách riêng.');
  for (const evidence of excerpts) {
    if (evidence.offset < offset) throw new TopologyEvidenceError('Các cụm trích dẫn của link đang chồng lên nhau.');
    remaining += source.slice(offset, evidence.offset) + ' ';
    offset = evidence.offset + evidence.literal.length;
  }
  remaining = normalizeRequest(remaining + source.slice(offset));
  const connection = /\b(?:noi|dau|keo|giua|link|uplink|sang|duong truyen)\b|\btu\b.*\b(?:den|toi|qua)\b/.test(remaining);
  const extra = remaining.replace(/[.,;:()!?]/g, ' ').replace(/\b(?:cho|cau hinh|tao|tren|link|uplink|duong truyen|duong|cap|mot|chay|di|tu|den|toi|sang|qua|giua|noi|ket|dau|keo|vao|va|voi|ben|phia|hai dau|truc tiep)\b/g, '').trim();
  if (!connection || extra) throw new TopologyEvidenceError('Chưa đối chiếu được quan hệ đấu nối hoặc còn yêu cầu chưa được đọc trong câu link.');
  const a = readEndpoint(link.a), b = readEndpoint(link.b), traffic = readTraffic(link.traffic);
  const id = link.id === undefined ? '' : /^(?:link|m[ãa] link)\s+([a-z0-9_.-]+)$/iu.exec(link.id.trim().normalize('NFC'))?.[1];
  if (!a || !b || !traffic || id === undefined) throw new TopologyEvidenceError('Cần đối chiếu hostname và cổng ở mỗi đầu, VLAN, native VLAN và mã link đã ghi.');
  return { id, a, b, ...traffic };
}

function appendClause(intent: TopologyDraft, excerpt: string, seen: Map<string, string>) {
  const source = excerpt.trim().normalize('NFC').replace(/[.!?]$/, '');
  if (appendNetworkEgress(intent, source) || reviseNetworkEgress(intent, source)) return true;
  const words = normalizeRequest(source);
  if (source.length !== words.length) return false;
  const literal = (match: RegExpExecArray, key: number) => source.slice(...match.indices![key]);
  const baseline = /^(?:(?:dung|ap dung)\s+)?baseline\s+(standard|mac dinh|khuyen nghi)\s+(?:cho|tren)\s+([a-z0-9-]+)$/d.exec(words);
  if (baseline) {
    nodeDraft(intent, literal(baseline, 2)).baseline = 'standard';
    return true;
  }
  const pair = haPairClause.exec(words);
  if (pair) {
    intent.ha.push({ a: nodeDraft(intent, literal(pair, 1)).hostname, b: nodeDraft(intent, literal(pair, 2)).hostname,
      groupName: literal(pair, 3), groupId: pair[4], heartbeat1: literal(pair, 5), heartbeat2: literal(pair, 6),
      sessionPickup: ['bat', 'on', 'enable'].includes(pair[7]), ...(pair[8] && { priorityA: pair[8], priorityB: pair[9] }),
      ...(pair[10] && { lacpSecondary: ['disable', 'tat'].includes(pair[10]) ? 'disable' : 'enable' }) });
    return true;
  }
  const namedDevice = /^thiet bi\s+([a-z0-9-]+)$/d.exec(words);
  if (namedDevice) { nodeDraft(intent, literal(namedDevice, 1)); return true; }
  const node = readTopologyNode(source, new Set(intent.nodes.map(item => item.hostname.toLowerCase())));
  if (node) {
    applyIdentity(nodeDraft(intent, node.hostname), node.update, seen);
    return true;
  }
  const link = /^(?:link\s+([a-z0-9_.-]+)\s*:\s*)?(?:noi|ket noi|dau noi)\s+(.+?)\s+(?:voi|den|toi|sang|->|↔)\s+(.+?)\s*,?\s+((?:(?:mode|che do)\s+)?(?:access|trunk)\s+.+)$/d.exec(words);
  if (link) {
    const a = readEndpoint(literal(link, 2)), b = readEndpoint(literal(link, 3));
    const traffic = readTraffic(literal(link, 4));
    if (!a || !b || !traffic) return false;
    appendLink(intent, { id: link[1] ? literal(link, 1) : '', a, b, ...traffic });
    return true;
  }
  if (reviseNetworkEndpoint(intent, source)) return true;
  const native = /^native\s+vlan\s*(\d{1,4})\s+(?:tren|cua)\s+link\s+([a-z0-9_.-]+)$/.exec(words);
  if (native) { setNative(intent, native[2], Number(native[1])); return true; }
  const vlanRange = /^(?:tao\s+)?(vlan\s+(?:tu\s+)?\d{1,4}\s*(?:[-–]|den|toi)\s*\d{1,4}\s+.+)\s+(?:tren|tai|on)\s+([a-z0-9-]+)$/d.exec(words);
  if (vlanRange) {
    const clause = localClauseReader(literal(vlanRange, 1));
    const range = fortiVlanPlanReader();
    while (range.read(clause)) { /* Parse all explicitly provided rules and exceptions. */ }
    if (clause.rest) return false;
    const hostname = literal(vlanRange, 2);
    for (const { id, name, cidr } of range.build()) {
      intent.vlans.push({ id, name });
      setGateway(intent, hostname, id, cidr);
    }
    return true;
  }
  const vlan = /^(?:tao\s+)?vlan\s*(\d{1,4})\s+(?:ten\s+)?([a-z0-9_][\w.-]*)$/d.exec(words);
  if (vlan) { intent.vlans.push({ id: Number(vlan[1]), name: literal(vlan, 2) }); return true; }
  const address = /^(?:gateway|ip(?:v4)?|dia chi ip)\s+vlan\s*(\d{1,4})\s+(?:tren|tai|cua|on)\s+([a-z0-9-]+)\s*(?:la\s+|[:=]\s*)?(\d+(?:\.\d+){3}\/\d{1,2})$/d.exec(words);
  if (address) {
    setGateway(intent, literal(address, 2), Number(address[1]), literal(address, 3));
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

function complete(intent: TopologyDraft): TopologyChatResult {
  const ask = (message: string, slot?: TopologyQuestion) => ({ draft: intent, message, slot });
  if (intent.nodes.length > 64 || intent.links.length > 128) throw Error('Topology cần tối đa 64 thiết bị và 128 link.');
  if (!intent.links.length) return ask('Nêu cổng và hostname ở hai đầu mỗi link, cùng mode access hoặc trunk và danh sách VLAN.');
  const nodes: NetworkNode[] = [];
  const catalog = new Map<string, DeviceCatalogEntry>();
  for (const node of intent.nodes) {
    const identified = resolveTopologyNode(node);
    if (!identified.node) return ask(identified.question, { kind: 'identity', hostname: node.hostname, field: identified.field });
    nodes.push(identified.node);
    catalog.set(node.hostname, identified.device);
  }
  const ids = new Set(intent.links.map(({ id }) => id.toLowerCase()).filter(Boolean));
  let ordinal = 1;
  for (const link of intent.links) if (!link.id) {
    while (ids.has('l' + ordinal)) ordinal++;
    link.id = 'L' + ordinal++;
  }
  const known = new Set(intent.vlans.map(({ id }) => id));
  const missing = intent.links.flatMap(({ vlans }) => vlans).find(id => !known.has(id));
  if (missing !== undefined) return ask(`VLAN ${missing} dùng tên gì?`, { kind: 'vlan', id: missing });
  for (const link of intent.links) {
    const interfaces = [link.a, link.b].map(end => switchInputFormat(catalog.get(end.host)?.os)?.syntax);
    if (link.mode === 'trunk' && link.nativeVlan === undefined && !interfaces.includes('junos') && interfaces.some(Boolean)) {
      return ask(`Link ${link.id} giữa ${link.a.host} và ${link.b.host} dùng native VLAN nào? Chọn trong ${link.vlans.join(', ')}.`, { kind: 'native', link: link.id });
    }
    const untagged = link.mode === 'access' ? link.vlans[0] : link.nativeVlan;
    if (untagged !== undefined) for (const end of [link.a, link.b]) {
      const host = intent.ha.find(pair => pair.b === end.host)?.a ?? end.host;
      if (catalog.get(host)?.fortios && !intent.addresses.some(item => item.host === host && item.vlan === untagged)) {
        return ask(`Gateway IPv4/CIDR của VLAN ${untagged} trên ${host} là gì?`, { kind: 'gateway', hostname: host, vlan: untagged });
      }
    }
  }
  for (const flow of [...(intent.services ?? []).map(item => ({ host: item.firewall, sourceVlan: item.sourceVlan })), ...(intent.egressPolicies ?? [])]) {
    const hostname = intent.nodes.find(node => node.hostname.toLowerCase() === flow.host.toLowerCase())?.hostname;
    if (hostname && catalog.get(hostname)?.fortios && intent.links.some(link => link.vlans.includes(flow.sourceVlan) && [link.a.host, link.b.host].includes(hostname)) &&
        !intent.addresses.some(item => item.host === hostname && item.vlan === flow.sourceVlan)) {
      return ask(`Gateway IPv4/CIDR của VLAN ${flow.sourceVlan} trên ${hostname} là gì?`, { kind: 'gateway', hostname, vlan: flow.sourceVlan });
    }
  }
  for (const group of intent.sdwan ?? []) {
    const hostname = nodes.find(node => node.hostname.toLowerCase() === group.host.toLowerCase())?.hostname;
    const device = hostname && catalog.get(hostname);
    if (!hostname || !device || !supportsFortiServiceDesign(device) || intent.ha.some(pair => pair.b === hostname)) continue;
    const ports = portNameMap(device.ports);
    for (const name of group.members) {
      const port = ports.get(name.toLowerCase());
      if (!port || /^(?:ha\d*|mgmt\d*|fortilink)$/i.test(port)) continue;
      const wan = intent.uplinks?.find(item => item.host.toLowerCase() === hostname.toLowerCase() && ports.get(item.port.toLowerCase()) === port);
      if (wan?.gateway) continue;
      const slot = { kind: 'wan' as const, hostname, port: wan?.port ?? port, cidr: wan?.cidr };
      return ask(wan ? `Gateway WAN của ${hostname} ${port} (${wan.cidr}) là gì?` :
        `${hostname} ${port} dùng IP/CIDR và gateway WAN nào? Ví dụ 203.0.113.2/29 gateway 203.0.113.1.`, slot);
    }
  }
  const natIndex = intent.egressPolicies?.findIndex(row => row.nat === undefined) ?? -1;
  if (natIndex >= 0) {
    const row = intent.egressPolicies![natIndex];
    const hostname = nodes.find(node => node.hostname.toLowerCase() === row.host.toLowerCase())?.hostname;
    const device = hostname && catalog.get(hostname);
    if (!device || !supportsFortiServiceDesign(device)) throw Error(`${row.host} cần FortiGate vật lý FortiOS 7.6.7 build 3704 để tạo policy WAN.`);
    const cluster = intent.ha.find(pair => pair.b === hostname);
    if (cluster) throw Error(`Khai báo policy dùng chung của ${cluster.a}/${cluster.b} một lần trên node đại diện ${cluster.a}.`);
    return ask(`${row.host} ${row.id ? `policy ${row.id}` : `policy VLAN ${row.sourceVlan}`} · ${row.service} tới ${row.destination} qua ${row.port}. Bật hay tắt NAT?`,
      { kind: 'policy-nat', index: natIndex });
  }
  const design: NetworkIntent = { ...intent, nodes, egressPolicies: intent.egressPolicies?.map(row => ({ ...row, nat: row.nat! })) };
  assignNetworkEgressIds(design);
  return { source: JSON.stringify(readNetworkIntent(JSON.stringify(design)), null, 2), draft: intent };
}

function parseClauses(clauses: readonly { literal: string; turn: number; link?: NetworkLink; egress?: NetworkEgressDeclaration }[], pending?: PendingTopology) {
  const intent = pending ? structuredClone(pending.draft) : newIntent();
  let current = -1;
  const seen = new Map<string, string>();
  try {
    for (const { literal, turn, link, egress } of clauses) {
      if (turn !== current) { seen.clear(); current = turn; }
      if (link) { appendLink(intent, link); continue; }
      if (egress) { appendNetworkEgressDeclaration(intent, egress); continue; }
      const source = literal.trim().normalize('NFC').replace(/[.!?]$/, '');
      if (!appendClause(intent, source, seen) && !applyAnswer(intent, source, pending?.slot, seen)) return;
    }
  } catch (error) {
    if (pending && clauses.length === 1 && error instanceof InvalidTopologyAnswer) return { ...pending, message: error.message };
    throw error;
  }
  if (clauses.length) return complete(intent);
}

export function localNetworkChat(turns: readonly string[], pending?: PendingTopology) {
  const clauses = turns.flatMap((turn, index) => turn.replace(preamble, '').split(clauseBoundary)
    .map(literal => literal.trim()).filter(Boolean).map(literal => ({ literal, turn: index })));
  return parseClauses(clauses, pending);
}

export function groundedNetworkChat(turns: readonly string[], plan: Pick<NonNullable<AssistantPlan['topologyPlan']>, 'evidence' | 'links' | 'egress'>, pending?: PendingTopology) {
  const links = new Map<string, AssistantLinkQuotes>();
  for (const link of plan.links ?? []) {
    const source = link.source.trim().normalize('NFC');
    if (links.has(source)) throw new TopologyEvidenceError('Có hai cách đọc cùng một câu link.');
    links.set(source, link);
  }
  const egress = new Map((plan.egress ?? []).map(item => [item.source.trim().normalize('NFC'), item]));
  if (egress.size !== (plan.egress?.length ?? 0)) throw new TopologyEvidenceError('Có hai cách đọc cùng một khai báo WAN, route hoặc policy.');
  const grounded = matchTopologyEvidence(turns, [...plan.evidence, ...links.keys(), ...egress.keys()], egress.size > 0);
  const remaining = normalizeRequest(grounded.remaining.map(text => text.replace(preamble, '')).join(' '));
  if (egress.size && /[^\s,.!?:;–—-]/u.test(remaining.replace(
    /\b(?:nho chuan bi chi nhanh theo nhung y duoi day|nho thiet ke chi nhanh|nhung y sau|theo mo ta duoi day|hay|giup toi|minh nhe|nho ban|nhe|va|roi|dong thoi|tiep theo)\b/g, ''))) {
    throw new TopologyEvidenceError('Còn dữ kiện hoặc điều kiện của topology chưa được đối chiếu.');
  }
  if (/\d|\b(?:vlan|trunk|native|pvid|tagged|untagged|gateway|ip|hostname|wan|uplink|cong|firmware|baseline|policy|nat|route|tuyen|dns|https|http|ssh|lacp|lcap|lag|aggregate|port[- ]?channel|members?|secondary|access|bgp|ospf|sd[- ]?wan|zone|failover|probe|health[- ]check|vsx|vpc|ha|fgcp|heartbeat|session[- ]pickup|priority|dhcp|ntp|syslog|stp|spanning[- ]tree|portfast|qos|radius|tacacs|acl)\b/.test(remaining)) {
    throw new TopologyEvidenceError('Còn dữ kiện topology chưa được ánh xạ. Hãy đối chiếu các cổng, VLAN và địa chỉ trong yêu cầu.');
  }
  const clauses = grounded.excerpts.map((excerpt, index) => {
    const previous = grounded.excerpts[index - 1];
    if (links.size && previous && previous.turn === excerpt.turn && previous.offset + previous.literal.length > excerpt.offset) {
      throw new TopologyEvidenceError('Các đoạn mô tả topology đang dùng chung một phần trích dẫn.');
    }
    const link = links.get(excerpt.literal);
    if (link) return { ...excerpt, link: readQuotedLink(link) };
    const routed = egress.get(excerpt.literal);
    if (!routed) return excerpt;
    try { return { ...excerpt, egress: readQuotedTopologyEgress(routed) }; }
    catch (error) { throw new TopologyEvidenceError(error instanceof Error ? error.message : 'Chưa đối chiếu được khai báo WAN, route hoặc policy.'); }
  });
  const parsed = parseClauses(clauses, pending);
  if (!parsed) throw new TopologyEvidenceError('Chưa ánh xạ đầy đủ mô tả vào thiết kế topology.');
  return parsed;
}
