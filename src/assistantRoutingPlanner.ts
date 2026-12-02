import type { AssistantPlan } from './assistantContract.ts';
import { requestedAssistantHostname } from './assistantConversation.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { readRoutingEvidence, routingProtocolPatterns, writeRoutingFields, type RoutingFields, type RoutingProtocol } from './assistantRoutingFields.ts';
import { routingWorkResult, runRoutingIntent } from './assistantRoutingIntent.ts';
import { compoundSdwan } from './assistantSdwanIntent.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import type { WorkspaceDraft } from './draft.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { validHostname } from './validator.ts';

export const routingFeatureLabels: Record<RoutingProtocol, string> = { ospf: 'OSPF', bgp: 'BGP', sdwan: 'SD-WAN' };
export function requestedRoutingProtocol(text: string) {
  const words = normalizeRequest(text);
  const selected = (Object.keys(routingProtocolPatterns) as RoutingProtocol[]).filter(protocol => routingProtocolPatterns[protocol].test(words));
  return selected.length === 1 ? selected[0] : undefined;
}

export function routingLanguageHold(text: string) {
  const words = normalizeRequest(text.trim());
  if (/\b(?:brownfield|running[- ]config|dang van hanh|he thong dang chay|dang chay (?:cau hinh|luu luong)|existing (?:device|system)|production)\b/.test(words) ||
      /^(?:(?:hay|nho ban)\s+)?(?:kiem tra|doi chieu|xac minh|kiem chung|verify)\b/.test(words)) {
    return 'Yêu cầu routing cho thiết bị đang vận hành cần đối chiếu hiện trạng. Bản thiết kế này đang hỗ trợ cấu hình thiết bị mới.';
  }
  const sdwan = requestedRoutingProtocol(words) === 'sdwan';
  if (/\b(?:ibgp|ospfv3|ipv6|area range|virtual link|multi[ -]?hop|prefix[ -]?list|quang ba|advertis\w*|redistribu\w*|route[ -]?map|network statement|timers?|authentication|xac thuc|auth(?:entication)?|md5|bfd|passive[ -]interface|dns|ntp|syslog|baseline|lacp|acl|dhcp|trunk|policy|pptp|nat|ospf network type|xoa|tat|vo hieu hoa|bo qua|remove|delete|disable|except|unless|khong|(?:hai|ba|nhieu|two|multiple)\s+(?:neighbors?|peers?|svi))\b/.test(words) ||
      (!sdwan && /\b(?:sla|(?:hai|ba|nhieu|two|multiple)\s+members?)\b/.test(words)) || /(?:^|\s)(?:đừng|dừng)\s/iu.test(text)) {
    return 'Bộ sinh hỗ trợ một SVI OSPFv2, một neighbor eBGP IPv4 trực tiếp và SD-WAN tĩnh với health-check ping. Nêu riêng phần cần cấu hình và các điều kiện còn lại để rà soát.';
  }
}

function literalInText(value: string, insensitive = false) {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?<![\\w./-])' + literal + '(?=$|[^\\w./-]|\\.(?=\\s|$))', insensitive ? 'gi' : 'g');
}

function removeSpans(source: string, expressions: RegExp[]) {
  const chars = source.split('');
  for (const expression of expressions) {
    for (const match of source.matchAll(expression)) chars.fill(' ', match.index, match.index + match[0].length);
  }
  return chars.join('');
}

export function compileRoutingPlan(plan: NonNullable<AssistantPlan['routingPlan']>, protocol: RoutingProtocol,
  turns: readonly string[], entry: DeviceCatalogEntry, draft?: WorkspaceDraft) {
  if (plan.protocol !== protocol || !Array.isArray(plan.evidence) || plan.evidence.length > 24) {
    throw Error('Thiết kế routing trả về chưa khớp giao thức được yêu cầu.');
  }
  const known = draft && sameDeviceTarget(draft.project.device, entry) ? draft.project.device : undefined;
  const hostname = requestedAssistantHostname(turns) || known?.hostname;
  if (!hostname || !validHostname(hostname)) throw Error('Bạn muốn cấu hình routing cho hostname nào?');
  const sources = turns.map(turn => turn.normalize('NFC'));
  const groupedSdwan = protocol === 'sdwan' && compoundSdwan(sources.join(' '));
  const coverage: RegExp[] = [];
  const fields: RoutingFields = {};
  const excerpts = groupedSdwan ? matchAssistantEvidence(sources, plan.evidence).excerpts : undefined;
  if (excerpts?.some((excerpt, index) => {
    const prior = excerpts[index - 1];
    return prior && prior.turn === excerpt.turn && prior.offset + prior.literal.length > excerpt.offset;
  })) throw Error('Các cụm SD-WAN chồng lên nhau. Cần giữ trọn thông số của từng đường.');
  for (const evidence of excerpts?.map(excerpt => excerpt.literal) ?? plan.evidence) {
    if (typeof evidence !== 'string' || !evidence.trim() || evidence.length > 160 || /[\r\n]/.test(evidence)) {
      throw Error('Cần trích cụm từ ngắn từ yêu cầu để đối chiếu giá trị routing.');
    }
    const excerpt = evidence.trim().normalize('NFC');
    const expression = literalInText(excerpt);
    if (!sources.some(source => [...source.matchAll(expression)].length)) throw Error('Một thông số routing chưa có cụm từ gốc để đối chiếu.');
    coverage.push(expression);
    if (groupedSdwan) continue;
    let identified: RoutingFields;
    try { identified = readRoutingEvidence(protocol, excerpt); }
    catch { throw Error('Chưa xác định được vai trò routing của cụm “' + excerpt + '”. Hãy nêu rõ vai trò và giá trị tương ứng.'); }
    if (!Object.keys(identified).length) throw Error('Một cụm trích dẫn chưa có thông số routing.');
    for (const [name, value] of Object.entries(identified) as [keyof RoutingFields, string][]) {
      if (fields[name] !== undefined && fields[name] !== value) throw Error('Cụm “' + excerpt + '” mâu thuẫn với giá trị ' + fields[name] + ' đã nêu. Hãy xác nhận giá trị cần dùng.');
      fields[name] = value;
    }
  }

  const identity = [entry.model, entry.product, entry.product.replace(/\s*\([^()]+\)$/, ''), entry.version, hostname,
    entry.build && 'build ' + entry.build, entry.hardwareRevision, entry.model.replace(/^FG-/, 'FortiGate '),
    /^(C\d{4})-/.exec(entry.model)?.[1], entry.model.replace(/^C(\d)/, 'Catalyst $1')];
  const knownSpans = [...coverage, ...identity.filter((name): name is string => Boolean(name)).map(name => literalInText(name, true))];
  const residual = normalizeRequest(sources.map(source => removeSpans(source, knownSpans)).join(' '));
  const uncovered = residual.replace(/\b(?:ospfv2|ipv4|layer[ -]3|l3)\b/g, ' ');
  if (/\d|\b(?:asn?|peer|neighbou?r|router[- ]id|process|tien trinh|area|backbone|vlan|vrf|zone|member|thanh vien|gateway|next[- ]hop|cidr|uplink)\b/.test(uncovered) ||
      (groupedSdwan && /\b(?:ping|sla|underlay|health[- ]check|route mac dinh|default[- ]route|duong chinh|du phong|failover|latency|jitter|packet loss|mat goi|can bang tai)\b/.test(uncovered))) {
    throw Error('Còn thông số routing chưa được ánh xạ. Hãy xác nhận các giá trị, cổng và vai trò cần cấu hình.');
  }

  const day0 = sources.some(source => /^(?:(?:dung|xac nhan)[, ]+)?(?:day la )?(?:thiet bi moi|greenfield|new device)\b(?![^.!?\n]*\b(?:hay cu|hay dang van hanh|chua ro)\b)/.test(normalizeRequest(source.trim())));
  const header = [day0 && 'Thiết bị mới', entry.model, entry.version, entry.build && 'build ' + entry.build,
    entry.hardwareRevision, 'hostname', hostname].filter(Boolean).join(' ');
  const body = excerpts ? excerpts.map(excerpt => excerpt.literal).join('; ') : writeRoutingFields(fields);
  const compiled = runRoutingIntent(header + ', ' + protocol + ' ' + body, draft);
  if (!compiled) throw Error('Chưa có bộ sinh routing khớp thiết bị và yêu cầu đã đối chiếu.');
  return routingWorkResult(compiled);
}
