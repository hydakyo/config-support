import type { AssistantEgressQuotes } from './assistantContract.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { networkEgressId, networkNatReply, type NetworkEgressDeclaration } from './assistantNetworkEgress.ts';
import type { NetworkService } from './assistantNetworkInput.ts';
import { isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

const ipv4 = String.raw`\d+(?:\.\d+){3}`;
const prefix = String.raw`${ipv4}/\d{1,2}`;
const port = '[a-z0-9][a-z0-9_.-]*';
const name = /^zone\s+(?:ten\s+)?([a-z][a-z0-9_-]*)$/d;
const device = /^(?:(?:tren|tai|o|cua|on|phia)\s+)?(?:(?:firewall|node|cum)\s+)?([a-z0-9-]+)$/d;
const wanPort = new RegExp(String.raw`^(?:(?:cong|port|interface)\s+)?(${port})$`, 'd');
const outgoingPort = new RegExp(String.raw`^(?:(?:di\s+)?qua|ra|via|tren|on)\s+(?:(?:cong|interface|zone)\s+)?(${port})$`, 'd');
const wanAddress = new RegExp(String.raw`^(?:ip(?:v4|/cidr)?|dia chi ip)(?:\s+tinh)?\s+(?:la\s+)?(${prefix})$`, 'd');
const wanAddressFirst = new RegExp(String.raw`^(${prefix})\s+(?:lam|la)\s+(?:ip(?:v4|/cidr)?|dia chi ip)(?:\s+tinh)?$`, 'd');
const gateway = new RegExp(String.raw`^(?:(?:qua|via)\s+)?(?:gateway|next[- ]hop)(?:\s+la)?\s+(${ipv4})$`, 'd');
const dest = new RegExp(String.raw`^(?:den|toi|dich|to|ip dich)\s+(?:(?:may chu|server)\s+)?(${ipv4}(?:/\d{1,2})?)$`, 'd');
const defaultRoute = /^(?:route mac dinh|tuyen mac dinh|default route)(?:\s+(?:(?:so|id)\s+)?(\d+))?$/;
const staticRoute = /^(?:route tinh|tuyen tinh|static route)(?:\s+(?:(?:so|id)\s+)?(\d+))?$/;
const probes = new RegExp(String.raw`^(?:kiem tra(?:\s+bang)?\s+)?ping\s+(${ipv4})(?:(?:\s*,\s*|\s+(?:va|and)\s+)(${ipv4}))?$`);

function matchedRole(label: string, phrase: string, pattern: RegExp) {
  const text = phrase.trim().normalize('NFC');
  const words = normalizeRequest(text);
  const match = pattern.exec(words);
  if (!match?.indices?.[1] || words.length !== text.length) throw Error(`Chưa xác định được ${label} từ cụm nguyên văn.`);
  return text.slice(...match.indices[1]);
}

function memberPort(phrase: string, role: 'chính' | 'dự phòng') {
  const marker = role === 'chính' ? '(?:(?:duong\\s+)?chinh|primary)' : '(?:(?:duong\\s+)?du phong|backup)';
  const labelFirst = new RegExp(String.raw`^${marker}\s+(?:(?:la|dung|chon)\s+)?(?:cong\s+)?(${port})$`, 'd');
  const portFirst = new RegExp(String.raw`^(?:cong\s+)?(${port})\s+(?:lam|la)\s+${marker}$`, 'd');
  return matchedRole(`cổng ${role} SD-WAN`, phrase, labelFirst.test(normalizeRequest(phrase.trim())) ? labelFirst : portFirst);
}

function nextHop(phrase: string) {
  const address = matchedRole('next-hop IPv4', phrase, gateway);
  if (!isUnicastIpv4(address)) throw Error('Gateway WAN hoặc route cần địa chỉ IPv4 unicast.');
  return address;
}

function verifyEgressQuotes(quote: AssistantEgressQuotes) {
  const { source, kind, ...parts } = quote;
  const { remaining } = matchAssistantEvidence([source], Object.values(parts), true);
  let residue = normalizeRequest(remaining[0]);
  if (kind === 'wan' || kind === 'sdwan') {
    const marker = kind === 'wan' ? /\b(?:wan|isp)\b/g : /\bsd[- ]?wan\b/g;
    if (!marker.test(residue)) throw Error(`Thiếu vai trò ${kind === 'wan' ? 'WAN' : 'SD-WAN'} trong câu khai báo.`);
    residue = residue.replace(marker, '');
  }
  if (kind === 'policy') residue = residue.replace(/\b(?:policy|firewall policy)\b/g, '');
  residue = residue.replace(/\b(?:tren|cua|tai|o|voi|phia|on|cho|dung|su dung|cau hinh|dat|gan|lam|la|thi|duoc|hay|nhe|va|and)\b/g, '');
  if (/[^\s,.!?;:()–—-]/u.test(residue)) throw Error('Còn dữ kiện hoặc điều kiện trong câu WAN, route hoặc policy chưa được đối chiếu.');
}

export function readQuotedTopologyEgress(quote: AssistantEgressQuotes): NetworkEgressDeclaration {
  verifyEgressQuotes(quote);
  const host = matchedRole('hostname của thiết bị', quote.device, device);
  if (!validHostname(host)) throw Error('Hostname trong khai báo WAN, route hoặc policy chưa hợp lệ.');
  switch (quote.kind) {
    case 'wan': {
      const wan = matchedRole('cổng WAN', quote.port, wanPort);
      const pattern = wanAddress.test(normalizeRequest(quote.address.trim())) ? wanAddress : wanAddressFirst;
      const cidr = matchedRole('IP/CIDR của cổng WAN', quote.address, pattern);
      if (!parseCidr(cidr)) throw Error('IP/CIDR WAN cần một địa chỉ host IPv4 hợp lệ.');
      return { kind: 'wan', row: { host, port: wan, cidr, ...(quote.gateway !== undefined && { gateway: nextHop(quote.gateway) }) } };
    }
    case 'route': {
      const role = normalizeRequest(quote.route.trim());
      const defaultMatch = defaultRoute.exec(role);
      const match = defaultMatch ?? staticRoute.exec(role);
      if (!match) throw Error('Cần xác định route tĩnh hoặc route mặc định từ yêu cầu.');
      const destination = quote.destination !== undefined ? matchedRole('prefix đích của route', quote.destination, dest) : defaultMatch && '0.0.0.0/0';
      if (!destination || (defaultMatch && destination !== '0.0.0.0/0')) throw Error('Nêu prefix đích cho route tĩnh hoặc 0.0.0.0/0 cho route mặc định.');
      return { kind: 'route', row: { host, id: networkEgressId(match[1]), destination,
        gateway: nextHop(quote.gateway), port: matchedRole('cổng ra của route', quote.port, outgoingPort) } };
    }
    case 'sdwan': {
      const health = probes.exec(normalizeRequest(quote.probes.trim()));
      const route = defaultRoute.exec(normalizeRequest(quote.defaultRoute.trim()));
      if (!health || ![health[1], ...(health[2] ? [health[2]] : [])].every(isUnicastIpv4) || !route)
        throw Error('Cần một hoặc hai địa chỉ ping và khai báo route mặc định cho SD-WAN.');
      return { kind: 'sdwan', row: { host, zone: matchedRole('tên zone SD-WAN', quote.zone, name),
        members: [memberPort(quote.primary, 'chính'), memberPort(quote.backup, 'dự phòng')],
        probes: [health[1], ...(health[2] ? [health[2]] : [])], routeId: networkEgressId(route[1]) } };
    }
    case 'policy': {
      const directive = normalizeRequest(quote.decision.trim());
      if (!/^(?:cho phep|allow|chan|deny)$/.test(directive)) throw Error('Cần ghi rõ cho phép hoặc chặn cho policy WAN.');
      const action = /^(?:cho phep|allow)$/.test(directive) ? 'accept' : 'deny';
      const sourceVlan = Number(matchedRole('VLAN nguồn của policy', quote.vlan, /^(?:(?:tu|from|nguon|source)\s+vlan|vlan\s+nguon)\s+(\d+)$/d));
      const service = matchedRole('dịch vụ của policy', quote.service, /^(?:(?:dich vu|service)\s+)?(https|http|ssh|dns|ping)$/d).toUpperCase() as NetworkService['service'];
      const destination = matchedRole('đích của policy', quote.destination, dest);
      const id = quote.id === undefined ? 0 : networkEgressId(matchedRole('ID policy', quote.id, /^(?:policy|id policy)\s+(\d+)$/d));
      let nat = action === 'deny' ? false : undefined;
      if (quote.nat !== undefined) {
        nat = /\bs?nat\b/.test(normalizeRequest(quote.nat)) ? networkNatReply(quote.nat) : undefined;
        if (nat === undefined || (action === 'deny' && nat)) throw Error('Ghi NAT bật hoặc tắt trong policy. Policy chặn dùng NAT tắt.');
      }
      return { kind: 'policy', row: { host, id, sourceVlan, service, destination: destination.includes('/') ? destination : destination + '/32',
        port: matchedRole('cổng hoặc zone ra của policy', quote.port, outgoingPort), action, ...(nat !== undefined && { nat }) } };
    }
  }
}
