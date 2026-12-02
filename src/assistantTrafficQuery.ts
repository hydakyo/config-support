import { requestedAssistantHostname } from './assistantConversation.ts';
import { assistantTrafficQuestionLimit, type AssistantTrafficPlan } from './assistantContract.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { compileFortiServices, isFortiServiceIntent } from './assistantFortiServices.ts';
import { ipv4Text, type Ipv4Range } from './assistantForwarding.ts';
import { normalizeRequest, resolveAssistantDevice } from './assistantIntent.ts';
import { inspectNetworkTraffic } from './assistantNetwork.ts';
import type { NetworkService } from './assistantNetworkInput.ts';
import type { NetworkTrafficDesign } from './assistantNetworkService.ts';
import { parseCidr, validHostname } from './validator.ts';

type TrafficOutage = 'primary' | 'backup' | 'both' | { port: string };

export interface TrafficQuery {
  source?: { vlan?: string; ip?: string };
  destination?: string;
  service?: NetworkService['service'];
  host?: string;
  outage?: TrafficOutage;
}

export interface TrafficQuestion {
  query: TrafficQuery;
  field: 'source' | 'destination' | 'service' | 'host';
  hosts?: string[];
}

interface TrafficAnswer {
  summary: string;
  question?: TrafficQuestion;
  query?: TrafficQuery;
  needsInterpretation?: true;
}

interface TrafficTurnState { pending?: TrafficQuestion; previous?: TrafficQuery }

const ipv4 = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const source = String.raw`(?:vlan(?=\s|\d)\s*([a-z0-9][a-z0-9_.-]{0,30})(?:\s+(?:ip(?:v4)?\s+)?(${ipv4}))?|(?:ip(?:v4)?\s+)?(${ipv4}))`;
const from = new RegExp(String.raw`\b(?:tu|from|nguon)\s+${source}(?=\s|[,;]|$)`);
const beforeDestination = new RegExp(String.raw`\b${source}(?=[\s,;]*$)`);
const to = new RegExp(String.raw`(?:\b(?:toi|den|to|dich|truy cap)\s+|(?:->|→)\s*)(?:ip(?:v4)?\s+)?(${ipv4})(?:/32)?(?=\s|[,;]|$)`);
const firewall = /\b(?:qua|via|tren|on|firewall)\s+(?:(?:firewall|fortigate)\s+)?(?!(?:dau|cong|duong|nao|any|thiet ke|cau hinh)\b)([a-z0-9][a-z0-9-]{0,23})(?=\s|[,;]|$)/g;
const services = /(?<![\w.-])(?:https|http|ssh|dns|ping)(?![\w.-])/g;
const extraEndpoint = new RegExp(String.raw`\bvlan(?=\s|\d)\s*[a-z0-9]|${ipv4}`);
const scope = 'Phân tích từ cấu hình thiết kế IPv4 trong VDOM root, VRF 0.';
const requestFields = 'Nêu VLAN hoặc IP nguồn, IPv4 đích, dịch vụ và hostname firewall nếu cần.';
const changeRequest = /(?:^|[;,]|\b(?:roi|sau do|thi)\b)\s*(?:(?:vui long|nho ban|giup toi|please)\s+)*(?:tao|them|doi|sua|chinh|thay|xoa|cap nhat|cau hinh|add|change|configure|delete|remove|update)\b/;
const readIntent = /^(?:(?:vui long|please|giup toi|nho ban)\s+)*(?:kiem tra|phan tich|truy vet|xem|mo phong|giai thich|cho toi biet|check|trace|show|explain)\b/;
const flowIntent = /\b(?:luong|traffic|flow|duong di)\b/;
const questionIntent = /\b(?:duoc khong|co di duoc|co qua duoc|co bi chan|co nhan|di (?:qua )?duong nao|di qua dau|which policy|can .* reach)\b/;

class TrafficNeedsInterpretation extends Error {
  readonly partial: TrafficQuery;
  constructor(partial: TrafficQuery) {
    super(requestFields);
    this.partial = partial;
  }
}

function foldedQuestion(raw: string) {
  return normalizeRequest(raw).trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
}

function readSource(match?: RegExpExecArray | null) {
  return match ? { vlan: match[1], ip: match[2] ?? match[3] } : undefined;
}

function flowFields(text: string) {
  const target = to.exec(text);
  const ingress = from.exec(text) ?? (target && beforeDestination.exec(text.slice(0, target.index)));
  const hosts = [...text.matchAll(firewall)];
  const qualifiers = [ingress?.[0], target?.[0], ...hosts.map(match => match[0])];
  const rest = qualifiers.reduce<string>((value, item) => item ? value.replace(item, ' ') : value, text);
  const serviceNames = [...new Set([...rest.matchAll(services)].map(match => match[0]))];
  return { rest, serviceNames, hosts: [...new Set(hosts.map(match => match[1]))], query: {
    source: readSource(ingress), destination: target?.[1], service: serviceNames[0]?.toUpperCase() as TrafficQuery['service'], host: hosts[0]?.[1],
  } };
}

function outageScenario(conditional: string): TrafficOutage | undefined {
  if (/\b(?:khong|not)\s+(?:bi\s+)?(?:mat|rot|hong|down|fail|unavailable)\b/.test(conditional)) return;
  if (!/\b(?:mat|rot|hong|bi loai|down|fail(?:s|ed)?|unavailable)\b/.test(conditional)) return;
  if (/\b(?:ca hai|both)\s+(?:duong|wan|isp|member|uplink)\b/.test(conditional)) return 'both';
  const ports = [...new Set(conditional.match(/\b(?:port|wan|x)\d+\b/g))];
  if (ports.length === 1) return { port: ports[0] };
  if (ports.length > 1) return;
  const primary = /\b(?:duong chinh|wan chinh|isp chinh|primary)\b/.test(conditional);
  const backup = /\b(?:du phong|backup|secondary)\b/.test(conditional);
  if (primary !== backup) return primary ? 'primary' : 'backup';
}

function readRequest(text: string, { pending, previous }: TrafficTurnState): TrafficQuery | undefined {
  if (changeRequest.test(text)) return;
  const condition = /\b(?:neu|gia su|if|when)\s+(.+)$/.exec(text);
  const outage = condition && outageScenario(condition[1]);
  const restored = condition && /\b(?:tro lai binh thuong|ca hai (?:duong|wan|isp).* hoat dong|both (?:wan|isp|members?).* up)\b/.test(condition[1]);
  const clarifyScenario = 'Nêu kịch bản mất member SD-WAN cần so sánh, ví dụ “nếu đường chính mất”.';
  const words = condition && (outage || restored) ? text.slice(0, condition.index).replace(/[,;]\s*$/, '').trim() : text;
  const fields = flowFields(words), { query, rest, hosts, serviceNames } = fields;
  const endpoint = query.source || query.destination || extraEndpoint.test(words);
  const followUp = /^(?:con |voi )?(https|http|dns|ping|ssh)(?:\s+(?:thi )?(?:sao|duoc khong|co di duoc khong))?$/.exec(words);
  if (previous && followUp && !pending) return { ...previous, service: followUp[1].toUpperCase() as TrafficQuery['service'],
    outage: restored ? undefined : outage || previous.outage };
  if (condition && (outage || restored) && !endpoint && !flowIntent.test(words)) {
    const prior = pending?.query ?? previous;
    if (!prior) throw Error('Hãy kiểm tra một luồng trước khi hỏi kịch bản mất đường WAN.');
    return { ...prior, outage: outage || undefined };
  }
  if (condition && !outage && !restored && previous && /\b(?:wan|sd[- ]?wan|isp|duong chinh|du phong|port\d+)\b/.test(condition[1])) {
    throw Error(clarifyScenario);
  }
  if ((readIntent.test(words) && (flowIntent.test(words) || endpoint)) ||
      ((/^(?:luong|traffic|flow|duong di|ping)\b/.test(words) || questionIntent.test(words) || /(?:->|→)/.test(words)) && endpoint)) {
    if (condition && !outage && !restored) throw Error(clarifyScenario);
    const unknownIps = [...rest.matchAll(new RegExp(ipv4, 'g'))].length;
    const unknownVlans = [...rest.matchAll(/\bvlan(?=\s|\d)\s*[a-z0-9][a-z0-9_.-]*/g)].length;
    if (hosts.length > 1 || serviceNames.length > 1 || unknownVlans > Number(!query.source) ||
        unknownIps > Number(!query.destination) + Number(!query.source && !unknownVlans)) {
      throw Error('Nêu một luồng với duy nhất một nguồn, một IPv4 đích, một dịch vụ và firewall cần xét.');
    }
    if (unknownIps || unknownVlans) throw new TrafficNeedsInterpretation({ ...query, outage: outage || undefined });
    return { ...query, outage: outage || undefined };
  }
  if (!pending) return;
  const reply = text.replace(/\s+(?:nhe|nha|please)$/, '');
  if (pending.field === 'host') {
    const host = reply.replace(/^(?:qua|via|tren|on|firewall)\s+/, '');
    if (pending.hosts?.some(name => name.toLowerCase() === host)) return { ...pending.query, host };
  } else if (pending.field === 'source') {
    const answer = new RegExp('^(?:dung\\s+)?' + source + '$').exec(reply);
    if (answer) return { ...pending.query, source: readSource(answer) };
  } else if (pending.field === 'destination') {
    const answer = new RegExp(String.raw`^(?:(?:dich|den|toi|to)\s+)?(?:ip(?:v4)?\s+)?(${ipv4})(?:/32)?$`).exec(reply);
    if (answer) return { ...pending.query, destination: answer[1] };
  } else {
    const answer = /^(?:(?:dich vu|service|dung)\s+)?(https|http|dns|ping|ssh)$/.exec(reply);
    if (answer) return { ...pending.query, service: answer[1].toUpperCase() as TrafficQuery['service'] };
  }
}

function groundedTrafficRequest(raw: string, plan: AssistantTrafficPlan): TrafficQuery {
  if (plan.kind !== 'flow') throw Error(requestFields);
  const { kind: _, ...quotes } = plan;
  const { remaining } = matchAssistantEvidence([raw], Object.values(quotes), true);
  const rest = foldedQuestion(remaining[0]);
  if (extraEndpoint.test(rest) || [...rest.matchAll(firewall)].length || [...rest.matchAll(services)].length) {
    throw Error('Còn dữ kiện chưa được đối chiếu. ' + requestFields);
  }
  const original = foldedQuestion(raw);
  const condition = /\b(?:neu|gia su|if|when)\s+(.+)$/.exec(original);
  const outage = condition && outageScenario(condition[1]);
  if (changeRequest.test(original) || (condition && !outage)) throw Error(requestFields);
  const sourceText = foldedQuestion(plan.source ?? ''), destinationText = foldedQuestion(plan.destination ?? '');
  const sourceQuote = new RegExp(String.raw`\b${source}(?=[\s,;]|$)`).exec(sourceText);
  const destinationIps = destinationText.match(new RegExp(ipv4, 'g')) ?? [];
  const sourceLabel = /\b(?:tu|from|nguon|client|may khach)\b/;
  const destinationLabel = /\b(?:toi|den|to|dich|destination|server|may chu)\b/;
  const ipCount = [...original.matchAll(new RegExp(ipv4, 'g'))].length;
  if ((plan.source && (!sourceQuote || destinationLabel.test(sourceText) || (!sourceQuote[1] && ipCount > 1 && !sourceLabel.test(sourceText)))) ||
      (plan.destination && (destinationIps.length !== 1 || sourceLabel.test(destinationText) || /\/(?!32(?:\D|$))\d/.test(destinationText) ||
        (ipCount > 1 && !destinationLabel.test(destinationText))))) throw Error('Chưa đối chiếu được vai trò nguồn và đích trong câu hỏi. ' + requestFields);
  const service = foldedQuestion(plan.service ?? '').match(/^(?:(?:dich vu|service)\s+)?(https|http|dns|ping|ssh)$/)?.[1];
  const host = foldedQuestion(plan.firewall ?? '').replace(/^(?:qua|via|tren|on|firewall|fortigate|hostname)\s+/, '');
  if ((plan.service && !service) || (plan.firewall && !validHostname(host))) throw Error(requestFields);
  const query = { source: readSource(sourceQuote), destination: destinationIps[0],
    service: service?.toUpperCase() as TrafficQuery['service'], host: host || undefined, outage: outage || undefined };
  const known = flowFields(original).query;
  if ((known.source && (known.source.vlan !== query.source?.vlan || known.source.ip !== query.source?.ip)) ||
      (known.destination && known.destination !== query.destination) || (known.service && known.service !== query.service) ||
      (known.host && known.host !== query.host)) throw Error('Thông số chưa khớp với vai trò ghi trong câu hỏi. ' + requestFields);
  return query;
}

function prefix(ip: Ipv4Range) {
  return ipv4Text(ip.first) + '/' + (32 - Math.log2(ip.last - ip.first + 1));
}

function contains(ip: Ipv4Range, address: number) {
  return ip.first <= address && address <= ip.last;
}

function subnetBoundary(ip: Ipv4Range, address: number) {
  return ip.last - ip.first > 1 && (address === ip.first || address === ip.last);
}

function standaloneTraffic(order: string): NetworkTrafficDesign[] {
  const [header, ...lines] = order.split(/\r?\n/);
  const input = lines.join('\n');
  if (!isFortiServiceIntent(input)) return [];
  const device = resolveAssistantDevice([header]);
  const host = requestedAssistantHostname([header]);
  if (!device.entry || !host) return [];
  return [{ hosts: [host], vlans: [], forwarding: compileFortiServices(device.entry, host, input).forwarding }];
}

function answer(query: TrafficQuery, topology?: string, order?: string): TrafficAnswer {
  if (!topology && !order) return { summary: 'Mở cuộc trò chuyện có topology hoặc gói route và policy FortiGate để phân tích luồng.' };
  const ask = (field: TrafficQuestion['field'], summary: string, hosts?: string[]): TrafficAnswer =>
    ({ summary, question: { query, field, hosts } });
  const sourceIp = query.source?.ip && parseCidr(query.source.ip + '/32');
  if (!query.source || query.source.ip && !sourceIp) return ask('source', 'Nguồn của luồng là VLAN nào hoặc IPv4 nào? Ví dụ “VLAN 20”.');
  const destination = query.destination && parseCidr(query.destination + '/32');
  if (!destination) return ask('destination', 'Bạn muốn kiểm tra tới IPv4 host nào?');
  if (!query.service) return ask('service', 'Luồng dùng dịch vụ nào? Chọn HTTPS, HTTP, DNS, PING hoặc SSH.');

  const designs = topology ? inspectNetworkTraffic(topology) : standaloneTraffic(order!);
  if (!designs.length) return { summary: 'Chưa có gói IPv4 FortiGate vật lý 7.6.7 build 3704 đã qua kiểm tra trong cuộc trò chuyện này.' };
  const available = designs.flatMap(design => design.hosts);
  const selected = designs.filter(design => !query.host || design.hosts.some(host => host.toLowerCase() === query.host));
  if (!selected.length) return ask('host', 'Chọn hostname FortiGate có trong thiết kế. ' + available.join(', ') + '.', available);

  const vlanName = query.source.vlan;
  const candidates = selected.flatMap(design => {
    const vlans = design.vlans.filter(vlan => !vlanName || String(vlan.id) === vlanName || vlan.label.toLowerCase() === vlanName);
    const interfaces = [...design.forwarding.interfaces];
    return interfaces.flatMap(([port, ip]) => {
      const vlan = vlans.find(item => item.port === port);
      if ((vlanName && !vlan) || (sourceIp && !contains(ip, sourceIp.first))) return [];
      return [{ design, vlan, port, ip }];
    });
  });
  if (!candidates.length) return ask('source', `Nguồn ${vlanName ? 'VLAN ' + vlanName.toUpperCase() : query.source.ip} chưa khớp interface IPv4 của firewall được xét. Gửi lại VLAN hoặc IPv4 nguồn.`);
  if (candidates.length > 1) {
    const hosts = [...new Set(candidates.flatMap(candidate => candidate.design.hosts))];
    return ask('host', 'Nguồn khớp trên nhiều firewall. Chọn một hostname trong thiết kế. ' + hosts.join(', ') + '.', hosts);
  }

  const [{ design, port, ip, vlan }] = candidates;
  const path = design.forwarding;
  const origin = [vlan ? `VLAN ${vlan.id} ${vlan.label}` : port, sourceIp ? sourceIp.address : prefix(ip)].join(' · ');
  const heading = `${query.service} · ${origin} → ${destination.address} qua ${design.hosts.join('/')}`;
  const describe = (...details: string[]): TrafficAnswer => ({ summary: [heading, ...details, scope].join('\n'),
    query: { ...query, host: query.host ?? design.hosts[0].toLowerCase() } });
  const ownInterface = [...path.interfaces].find(([, address]) => parseCidr(address.address + '/32')?.first === destination.first);
  if (sourceIp && sourceIp.first === parseCidr(ip.address + '/32')!.first) return describe(`Nguồn là IP của FortiGate trên ${port}. Đây là lưu lượng local-out, cần xét định tuyến và cấu hình dịch vụ của chính firewall.`);
  if (sourceIp && subnetBoundary(ip, sourceIp.first)) return describe(`IPv4 nguồn là địa chỉ network hoặc broadcast của ${prefix(ip)}.`);
  if (ownInterface) return describe(`Đích là IP của FortiGate trên ${ownInterface[0]}. Đây là lưu lượng local-in, cần xét quyền truy cập interface và local-in policy.`);
  if ([...path.interfaces.values()].some(address => subnetBoundary(address, destination.first))) return describe('IPv4 đích là địa chỉ network hoặc broadcast của một subnet kết nối trực tiếp.');
  if (ip.first === ip.last) return describe(`Mạng ${prefix(ip)} chỉ có địa chỉ của FortiGate. Cần IPv4 của endpoint phía nguồn.`);
  if (contains(ip, destination.first)) return describe(`Hai endpoint trong cùng subnet ${prefix(ip)}. Luồng nội bộ đi Layer 2 khi hai endpoint cùng VLAN.`);

  const ingress = `Cổng vào ${port}${vlan?.parent ? ` (tagged trên ${vlan.parent})` : ''} · gateway ${ip.address}.`;
  const route = path.table.find(segment => contains(segment, destination.first))?.route;
  if (!route) return describe(ingress, `Thiết kế chưa có route tới ${destination.address}.`);
  const zone = design.sdwan?.zone === route.port ? design.sdwan : undefined;
  const exit = zone ? 'zone ' + zone.zone : route.port;
  const hop = route.gateway ? ` · next-hop ${route.gateway}` : '';
  const routing = `Định tuyến · ${route.label} ${prefix(route)} → ${exit}${hop}.`;
  const pathDetails = [ingress, routing];
  let members = zone?.members ?? [];
  if (query.outage) {
    if (!zone) return describe(...pathDetails, 'Route này đi ngoài zone SD-WAN. Kịch bản mất member áp dụng cho luồng qua zone.');
    const outage = query.outage;
    const failed = outage === 'both' ? zone.members.map(row => row.port) : [typeof outage === 'object'
      ? outage.port : zone.members[outage === 'primary' ? 0 : 1].port];
    if (failed.some(port => !zone.members.some(row => row.port.toLowerCase() === port.toLowerCase()))) {
      return describe(...pathDetails, `Chọn member của zone ${zone.zone}. ${zone.members.map(row => row.port).join(', ')}.`);
    }
    pathDetails.push(`Kịch bản · ${failed.join(' và ')} mất khả dụng.`);
    members = zone.members.filter(row => !failed.some(port => row.port.toLowerCase() === port.toLowerCase()));
    if (!members.length) return describe(...pathDetails, `Zone ${zone.zone} hết member khả dụng trong thiết kế. Luồng không có đường ra qua zone.`);
  }
  const sourceRange: Ipv4Range = sourceIp || ip;
  const match = path.policies.find(rule => rule.from === port && rule.to === route.port && rule.service === query.service &&
    contains(rule.source, sourceRange.first) && contains(rule.source, sourceRange.last) && contains(rule.destination, destination.first));
  if (!match) return describe(...pathDetails, 'Chặn theo implicit deny. Thiết kế chưa có policy khớp interface, nguồn, đích và dịch vụ.');
  if (match.action === 'deny') return describe(...pathDetails, `Chặn theo policy ${match.id} (${match.name}), rule đầu tiên khớp.`);

  const permitted = [...pathDetails, `Cho phép theo policy ${match.id} (${match.name}), rule đầu tiên khớp.`];
  if (zone) {
    permitted.push(...members.map(({ port, cidr, gateway }, i) =>
      `${query.outage ? 'Phiên mới' : i ? 'Dự phòng' : 'Ưu tiên'} · ${port} qua ${gateway}${match.nat === 'enable' ? ' · SNAT ' + cidr.split('/')[0] : ''}.`));
    permitted.push(query.outage ? `Kết quả áp dụng khi member còn lại có route và vượt kiểm tra ping ${zone.probes.join(', ')}.`
      : `Phiên mới chọn theo thứ tự member còn khả dụng và kết quả ping ${zone.probes.join(', ')}.`);
  } else if (match.nat === 'enable') {
    permitted.push(`SNAT dùng IP cổng ra ${path.interfaces.get(route.port)!.address}.`);
  }
  if (match.nat === 'disable') permitted.push('NAT tắt, giữ IP nguồn. Đường trả về cần định tuyến tới mạng nguồn.');
  return describe(...permitted);
}

export function runAssistantTrafficTurn(raw: string, delivery?: { topology?: string; serviceOrder?: string },
  state: TrafficTurnState = {}, proposal?: AssistantTrafficPlan): TrafficAnswer | undefined {
  try {
    let query: TrafficQuery | undefined;
    try { query = readRequest(foldedQuestion(raw), state); }
    catch (error) {
      if (!(error instanceof TrafficNeedsInterpretation)) throw error;
      if ((!delivery?.topology && !delivery?.serviceOrder) || raw.length > assistantTrafficQuestionLimit) return { summary: requestFields };
      const field = error.partial.source ? 'destination' : 'source';
      const question = { field, query: error.partial } as const;
      const summary = field === 'source' ? 'Xác nhận VLAN hoặc IPv4 nguồn của luồng.' : 'Xác nhận IPv4 đích của luồng.';
      if (!proposal) return { summary, question, needsInterpretation: true };
      try { query = groundedTrafficRequest(raw, proposal); }
      catch (groundingError) {
        return { summary: [groundingError instanceof Error ? groundingError.message : requestFields, summary].join('\n'), question };
      }
    }
    return query ? answer(query, delivery?.topology, delivery?.serviceOrder) : undefined;
  } catch (error) {
    return { summary: error instanceof Error ? error.message : 'Chưa đối chiếu được luồng trong thiết kế.' } satisfies TrafficAnswer;
  }
}
