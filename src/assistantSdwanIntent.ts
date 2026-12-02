import { normalizeRequest } from './assistantIntent.ts';
import { readRoutingFields, RoutingTextError, type RoutingFields } from './assistantRoutingFields.ts';
import { integerInRange } from './validator.ts';

const splitClauses = /[.!?](?=\s|$)|[;\r\n]+/;
const memberSpec = /\b(?:member|thanh vien)(?:\s+(?:id|so))?\s+(\d+)\b/g;
const compoundFeatures = /\b(?:duong (?:chinh|du phong)|health[- ]check|sla|failover|default[- ]route|route mac dinh|underlay|ip tinh cho cac cong wan|giam sat|kiem tra ca hai duong)\b/;

export function compoundSdwan(body: string) {
  const words = normalizeRequest(body);
  return compoundFeatures.test(words) || new Set([...words.matchAll(memberSpec)].map(([, id]) => id)).size > 1;
}

type MemberFields = Pick<RoutingFields, 'port' | 'cidr' | 'gateway'>;

export function readSdwanDesign(body: string) {
  if (!compoundSdwan(body)) return;
  let zone: string | undefined, health: string | undefined, route: { id: string; zone: string } | undefined;
  let failover: { id: string; name: string; primary: string; backup: string } | undefined;
  let primary: string | undefined, backup: string | undefined;
  let underlay = false;
  const members = new Map<string, MemberFields>();
  const rules: string[] = [];
  for (const raw of body.split(splitClauses).map(clause => clause.trim()).filter(Boolean)) {
    const clause = raw.replace(/^sd[- ]?wan\s+/i, '');
    const role = /^duong\s+(chinh|du phong)\s*[:,]?\s+/.exec(normalizeRequest(clause));
    const facts = clause.slice(role?.[0].length ?? 0);
    const words = normalizeRequest(facts);
    if (/^(?:member|thanh vien)\b/.test(words)) {
      const { member, port, cidr, gateway, vrf, zone: memberZone } = readRoutingFields('sdwan', facts);
      if (!member || !integerInRange(member, 1, 65535)) throw Error('Mỗi cụm member cần một ID và các trường cổng, IP hoặc gateway của đúng đường đó.');
      if (vrf && vrf !== '0') throw Error('Luồng SD-WAN IPv4 tĩnh này dùng VRF 0.');
      if (memberZone && zone && memberZone !== zone) throw Error('Hai đường Internet cần zone đã khai báo trong yêu cầu.');
      zone ??= memberZone;
      const previous = members.get(member);
      const fields: MemberFields = { ...(port && { port }), ...(cidr && { cidr }), ...(gateway && { gateway }) };
      for (const key of ['port', 'cidr', 'gateway'] as const) {
        if (previous?.[key] && fields[key] && previous[key] !== fields[key]) throw Error(`Member ${member} có hai giá trị ${key} khác nhau. Xác nhận thông số cần dùng.`);
      }
      members.set(member, { ...previous, ...fields });
      if (role?.[1] === 'chinh') {
        if (primary && primary !== member) throw Error('Có hai member được khai báo làm đường chính.');
        primary = member;
      } else if (role) {
        if (backup && backup !== member) throw Error('Có hai member được khai báo làm đường dự phòng.');
        backup = member;
      }
      continue;
    }
    if (role) throw new RoutingTextError('Ghi ID member cạnh vai trò đường chính hoặc dự phòng.');
    if (/^zone\b/.test(words)) {
      const fields = readRoutingFields('sdwan', facts);
      if (!fields.zone || Object.keys(fields).length !== 1 || (zone && zone !== fields.zone)) throw Error('Xác nhận một tên zone riêng cho thiết kế SD-WAN.');
      zone = fields.zone;
      continue;
    }
    if (/^(?:underlay static|dat ip tinh cho (?:cac )?cong wan)$/.test(words)) {
      underlay = true;
      continue;
    }
    if (words === 'vrf 0' || words === 'vdom root') continue;
    const probe = /^(?:(?:health[- ]check|sla)(?:\s+([a-z0-9_-]+))?\s+ping|(?:kiểm tra|giám sát)\s+cả hai đường(?: truyền)?\s+(?:bằng\s+)?ping)\s+([\d.]+(?:\s*(?:,|\+|và|va|and|\s)\s*[\d.]+)?)$/iu.exec(facts);
    if (probe) {
      const servers = probe[2].split(/\s*(?:,|\+)\s*|\s+(?:v[aà]|and)\s+|\s+/iu).join(' ');
      const row = `SD-WAN health-check ${probe[1] ?? 'WAN-PING'} ping ${servers}`;
      if (health && health !== row) throw Error('Xác nhận một health-check ping cho hai đường WAN.');
      health = row;
      continue;
    }
    const routeMatch = /^(?:default[- ]route|route mặc định|route mac dinh)\s+(?:(?:id\s+)?(\d+)\s+)?(?:(?:qua|via)\s+)?(?:zone\s+)?([a-z0-9_-]+)$/iu.exec(facts);
    if (routeMatch) {
      const [id, name] = [routeMatch[1] ?? '1', routeMatch[2]];
      if (route && (route.id !== id || route.zone !== name)) throw Error('Xác nhận một default route qua đúng zone.');
      route = { id, zone: name };
      continue;
    }
    const order = /^(?:rule\s+)?failover\s+(\d+)\s+([a-z0-9_-]+)\s+(?:(?:ưu tiên|uu tien|priority)\s+)?(?:member\s+)?(\d+)\s*(?:,|\s+(?:rồi|roi|then|backup)\s+|\s+)\s*(?:member\s+)?(\d+)$/iu.exec(facts);
    if (order) {
      if (failover) throw Error('Xác nhận một rule chính/dự phòng.');
      failover = { id: order[1], name: order[2], primary: order[3], backup: order[4] };
      continue;
    }
    if (/^(?:address|rule)\s+/.test(words)) { rules.push('SD-WAN ' + facts); continue; }
    throw new RoutingTextError('Có chỉ dẫn SD-WAN ngoài phần zone, member, health-check ping, default route hoặc rule đã đối chiếu.');
  }
  if (failover && ((primary && primary !== failover.primary) || (backup && backup !== failover.backup))) {
    throw Error('Thứ tự rule failover mâu thuẫn với đường chính hoặc dự phòng đã khai báo.');
  }
  primary = failover?.primary ?? primary;
  backup = failover?.backup ?? backup;
  if (primary && primary === backup) throw Error('Đường chính và dự phòng cần hai member khác nhau.');
  const missing = [...(!zone ? ['tên zone'] : []), ...(!members.size ? ['cổng, IP/CIDR và gateway của member'] : [])];
  for (const [id, member] of members) {
    const fields = [!member.port && 'cổng', !member.cidr && 'IP/CIDR local', !member.gateway && 'gateway'].filter(Boolean);
    if (fields.length) missing.push(`member ${id} cần ${fields.join(', ')}`);
  }
  if (primary || backup) {
    if (!primary || !backup) missing.push(!primary ? 'ID member chính' : 'ID member dự phòng');
    for (const id of [primary, backup]) if (id && !members.has(id)) missing.push(`member ${id} cần cổng, IP/CIDR và gateway`);
    if (!health) missing.push('đích IPv4 ping qua hai ISP');
    if (!route) missing.push('default route qua zone');
  }
  const nextRuleId = Math.max(0, ...rules.map(rule => Number(/^SD-WAN rule (\d+)\s/i.exec(rule)?.[1] ?? 0))) + 1;
  const rows = [zone && `SD-WAN zone ${zone}`,
    ...[...members].map(([id, member]) => `SD-WAN member ${id} ${member.port} ${member.cidr} gateway ${member.gateway}`),
    underlay && 'SD-WAN underlay static', health, route && `SD-WAN default-route ${route.id} ${route.zone}`, ...rules,
    primary && backup && `SD-WAN failover ${failover?.id ?? String(nextRuleId)} ${failover?.name ?? 'WAN-FAILOVER'} ${primary} ${backup}`,
  ].filter(Boolean).join('\n');
  return { rows, missing };
}
