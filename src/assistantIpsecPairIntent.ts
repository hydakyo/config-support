import { normalizeRequest } from './assistantIntent.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { looksLikeConfiguration } from './assistantPlanValidation.ts';
import { readTopologyIdentityAnswer, readTopologyNode, type TopologyIdentityField, type TopologyNodeDraft } from './assistantTopologyNode.ts';
import { isUnicastIpv4 } from './validator.ts';

const services = ['HTTPS', 'HTTP', 'SSH', 'DNS', 'PING'] as const;
type IpsecService = typeof services[number];
type SiteLan = { port: string; cidr: string; vlan?: { id: string; name: string } };
type SiteWan = { port: string; cidr: string; gateway?: string };
export type IpsecSite = TopologyNodeDraft & { wan?: SiteWan; lan?: SiteLan };
type Flow = { service: IpsecService; from: string; to: string };
export type IpsecPairDraft = {
  name?: string; hosts?: [string, string]; sites: IpsecSite[]; flows: Flow[];
  greenfield?: boolean; portsReviewed?: boolean;
};
export type IpsecPairQuestion = { host: string; field: TopologyIdentityField | 'wan' | 'lan' | 'gateway' };
export type IpsecPairCheckpoint = { draft: IpsecPairDraft; question?: IpsecPairQuestion };

export const ipsecPairExample = [
  'Tạo VPN IKEv2 HQ-BR giữa FW-HQ và FW-BR.',
  'Thiết bị mới.',
  'FW-HQ là FG-200F FortiOS 7.6.7.',
  'FW-BR là FG-100F FortiOS 7.6.7.',
  'WAN FW-HQ port19 IP 203.0.113.2/29 gateway 203.0.113.1.',
  'WAN FW-BR wan1 IP 198.51.100.2/29 gateway 198.51.100.1.',
  'LAN FW-HQ VLAN 120 tên APPS trên port9 IP 10.20.120.1/24.',
  'LAN FW-BR port9 IP 10.30.20.1/24.',
  'Cho phép HTTPS từ FW-BR tới FW-HQ.',
].join('\n');

export function requestedIpsecPair(text: string) {
  const words = normalizeRequest(text);
  return /\b(?:ipsec|vpn)\b/.test(words) && /\b(?:site[- ]to[- ]site|s2s|giua|between|hai dau)\b/.test(words);
}

export function ipsecPairConfirmation(text: string) {
  return /^(?:toi )?(?:da doi chieu|xac nhan da doi chieu) cong wan\/lan cua hai fortigate[.!]?$/i.test(normalizeRequest(text.trim()));
}

export function ipsecPairSensitive(text: string) {
  return looksLikeConfiguration(text, 1) ||
    /\b(?:psk[-_ ]secret|ike[-_ ]key|khoa (?:vpn|chia se))\s*(?:[:=]\s*|\sla\s+)\S+/.test(normalizeRequest(text));
}

export function isIpsecPairFollowup(text: string) {
  const words = normalizeRequest(text.trim()).replace(/[.!?]+$/, '');
  return ipsecPairConfirmation(text) || /^(?:kiem tra|doi chieu) (?:cau hinh|thiet ke) (?:nay|vpn)$/.test(words) ||
    /^(?:doi|sua|cap nhat) (?:wan|lan|firmware|version|build|model|sku|revision)\b/.test(words) ||
    /^(?:(?:chi|them) )?cho phep (?:https|http|ssh|dns|ping)\b/.test(words);
}

const scope = /^(?:(?:dung|xac nhan)\s+)?(?:day la )?(?:(?:hai|2)\s+)?(?:thiet bi moi|fortigate moi|greenfield|new devices?)$/i;
const token = String.raw`[a-z0-9][a-z0-9_.\/-]*`;
const hostToken = '[a-z0-9-]+';
const address = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const cidr = String.raw`${address}\/\d{1,2}`;
const head = /^(?:(?:thiet bi moi|greenfield)[, ]+)?(?:(?:tao|cau hinh|thiet lap|configure) )?(?:vpn|ipsec)(?: ipsec)?(?: site[- ]to[- ]site)?(?: ikev2)? (?:ten )?([a-z0-9][a-z0-9_-]*) (?:giua|between) ([a-z0-9-]+) (?:va|voi|and|\+) ([a-z0-9-]+)$/d;
const wanFirst = new RegExp(String.raw`^wan (${hostToken}) (?:cong )?(${token}) (?:ip )?(${cidr})(?: gateway (${address}))?$`, 'd');
const wanLast = new RegExp(String.raw`^(?:cong )?(${token}) (?:cua|tren) (${hostToken}) (?:dung|la|lam|cho) wan (?:ip )?(${cidr})(?: gateway (${address}))?$`, 'd');
const wanAddressFirst = new RegExp(String.raw`^(?:ip )?(${cidr})(?: voi gateway (${address}))? cho wan (${hostToken}) (?:cong )?(${token})$`, 'd');
const lanFirst = new RegExp(String.raw`^lan (${hostToken}) (?:cong )?(${token}) (?:ip )?(${cidr})$`, 'd');
const lanVlan = new RegExp(String.raw`^lan (${hostToken}) vlan (\d{1,4}) (?:ten )?([a-z0-9][a-z0-9_-]{0,14}) tren (?:cong )?(${token}) (?:ip )?(${cidr})$`, 'd');
const flow = /^(?:(?:(?:chi|them) )?cho phep|permit|allow) (https|http|ssh|dns|ping)(?: qua vpn)? (?:(?:tu|from) ([a-z0-9-]+) (?:den|toi|to) ([a-z0-9-]+)|(hai chieu|both ways))$/d;

function requestedSite(draft: IpsecPairDraft, hostname: string) {
  return draft.sites.find(site => site.hostname.toLowerCase() === hostname.toLowerCase());
}

function appendClause(draft: IpsecPairDraft, clause: string) {
  const value = clause.trim().normalize('NFC').replace(/^[,;\s]+|[.!?\s]+$/g, '');
  const words = normalizeRequest(value);
  const literal = (hit: RegExpExecArray, index: number) => hit.indices?.[index] ? value.slice(...hit.indices[index]) : undefined;
  if (scope.test(words)) { draft.greenfield = true; return true; }
  if (ipsecPairConfirmation(value)) { draft.portsReviewed = true; return true; }
  const opening = head.exec(words);
  if (opening) {
    const hosts: [string, string] = [literal(opening, 2)!, literal(opening, 3)!];
    if (hosts[0].toLowerCase() === hosts[1].toLowerCase()) throw Error('Hai đầu VPN cần hostname khác nhau.');
    if (draft.hosts || draft.name) throw Error('Mỗi tác vụ tạo một tunnel cho hai FortiGate.');
    draft.name = literal(opening, 1); draft.hosts = hosts;
    draft.sites = hosts.map(hostname => ({ hostname }));
    if (/^(?:thiet bi moi|greenfield)\b/.test(words)) draft.greenfield = true;
    return true;
  }
  if (!draft.hosts) return false;
  const identity = readTopologyNode(value, new Set(draft.hosts.map(host => host.toLowerCase())));
  if (identity) {
    const site = requestedSite(draft, identity.hostname);
    if (!site) throw Error(identity.hostname + ' không thuộc cặp VPN đã chỉ định.');
    for (const [key, next] of Object.entries(identity.update) as [TopologyIdentityField, string][]) {
      if (site[key] && site[key]!.toLowerCase() !== next.toLowerCase() && !/^(?:doi|sua|cap nhat) /.test(words))
        throw Error(`Có hai giá trị ${key} cho ${site.hostname}. Ghi thao tác đổi rõ ràng.`);
      if (site[key] !== next) draft.portsReviewed = false;
      site[key] = next;
    }
    return true;
  }
  function updatePort(hostname: string, kind: 'wan' | 'lan', row: SiteWan | SiteLan) {
    const site = requestedSite(draft, hostname);
    if (!site) throw Error(hostname + ' không thuộc cặp VPN đã chỉ định.');
    if (site[kind] && JSON.stringify(site[kind]) !== JSON.stringify(row) && !/^(?:doi|sua|cap nhat) /.test(words))
      throw Error(`Có hai khai báo ${kind.toUpperCase()} cho ${site.hostname}. Bắt đầu dòng mới bằng “Đổi” nếu cần thay.`);
    if (JSON.stringify(site[kind]) !== JSON.stringify(row)) draft.portsReviewed = false;
    site[kind] = row;
    return true;
  }
  const portLine = words.replace(/^(?:doi|sua|cap nhat) /, '');
  const wan = wanFirst.exec(portLine) ?? wanLast.exec(portLine) ?? wanAddressFirst.exec(portLine);
  if (wan) {
    const order = wanFirst.test(portLine) ? [1,2,3,4] : wanLast.test(portLine) ? [2,1,3,4] : [3,4,1,2];
    const shift = words.length - portLine.length;
    const [host, port, ip, gateway] = order.map(index => wan.indices?.[index] && value.slice(wan.indices[index][0] + shift, wan.indices[index][1] + shift));
    return updatePort(host!, 'wan', { port: port!, cidr: ip!, ...(gateway && { gateway }) });
  }
  const lan = lanFirst.exec(portLine) ?? lanVlan.exec(portLine);
  if (lan) {
    const shift = words.length - portLine.length;
    const preserve = (index: number) => value.slice(lan.indices![index][0] + shift, lan.indices![index][1] + shift);
    return updatePort(preserve(1), 'lan', lan.length === 4 ? { port: preserve(2), cidr: preserve(3) }
      : { port: preserve(4), cidr: preserve(5), vlan: { id: preserve(2), name: preserve(3) } });
  }
  const permission = flow.exec(words);
  if (permission) {
    if (/^chi cho phep /.test(words)) draft.flows = [];
    const service = services.find(item => item.toLowerCase() === permission[1])!;
    const endpoints = permission[4] ? [draft.hosts, [draft.hosts[1], draft.hosts[0]]] : [[literal(permission, 2)!, literal(permission, 3)!]];
    for (const [a, b] of endpoints) {
      const from = requestedSite(draft, a)?.hostname, to = requestedSite(draft, b)?.hostname;
      if (!from || !to || from === to) throw Error('Chiều policy phải đi giữa hai hostname của tunnel.');
      if (!draft.flows.some(row => row.service === service && row.from === from)) draft.flows.push({ service, from, to });
    }
    return true;
  }
  return false;
}

export function readIpsecPairTurn(text: string, previous?: IpsecPairCheckpoint, evidence?: readonly string[]) {
  const draft: IpsecPairDraft = previous ? structuredClone(previous.draft) : { sites: [], flows: [] };
  const question = previous?.question;
  const compact = text.trim().normalize('NFC').replace(/[.!?]$/, '');
  if (question && !evidence) {
    const site = requestedSite(draft, question.host);
    if (site) {
      if (question.field === 'gateway' && site.wan && isUnicastIpv4(compact)) {
        site.wan.gateway = compact; draft.portsReviewed = false; return draft;
      }
      if ((question.field === 'wan' || question.field === 'lan') && /^(?:vlan \d|\S+\s+(?:ip\s+)?\d)/iu.test(compact) &&
          appendClause(draft, `${question.field.toUpperCase()} ${site.hostname} ${compact}`)) return draft;
      if (!['gateway','wan','lan'].includes(question.field)) {
        const identity = readTopologyIdentityAnswer(compact, question.field as TopologyIdentityField);
        if (identity) { Object.assign(site, identity); draft.portsReviewed = false; return draft; }
      }
    }
  }
  let clauses: string[];
  if (evidence) {
    const { excerpts, remaining } = matchAssistantEvidence([text], evidence, true);
    const extra = normalizeRequest(remaining[0]).replace(/\b(?:nho ban|giup toi|toi muon|hay|xin|cho toi|va|roi|sau do|voi)\b/g, '');
    if (/[^\s,;.!?:]/.test(extra)) throw Error('Còn phần yêu cầu VPN chưa được đối chiếu. Ghi riêng tunnel, WAN, LAN và chiều policy.');
    clauses = excerpts.map(({ literal }) => literal);
  } else {
    clauses = compact.replace(/^(?:nhờ bạn|giúp tôi|tôi muốn|hãy)\s+/iu, '').split(/[;\r\n]+|[.!?](?=\s|$)/u)
      .map(clause => clause.trim()).filter(Boolean);
  }
  const policies = clauses.map(clause => normalizeRequest(clause.trim().replace(/[.!?]$/, ''))).filter(clause => flow.test(clause));
  if (policies.length > 1 && policies.some(clause => clause.startsWith('chi cho phep '))) {
    throw Error('Câu có nhiều policy và điều kiện chỉ cho phép. Nêu lại các luồng được phép trong cùng phạm vi.');
  }
  const opening = clauses.findIndex(clause => head.test(normalizeRequest(clause.trim().replace(/[.!?]$/, ''))));
  if (opening > 0 && !draft.hosts) clauses.unshift(...clauses.splice(opening, 1));
  if (!clauses.length || clauses.some(clause => !appendClause(draft, clause))) return;
  return draft;
}
