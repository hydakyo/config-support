import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { devices } from './catalog.ts';
import type { PanosEntryRow } from './livePanosDesign.ts';

type Side = 'a' | 'b';
type NodeField = 'hostname' | 'management' | 'gateway' | 'priority';
type Node = Partial<Record<NodeField, string>>;
type LinkName = 'ha1' | 'ha1-backup' | 'ha2';
type Link = { port?: string; a?: string; b?: string; transport?: 'udp' | 'ethernet' };
export interface PanosHaChatDesign {
  model?: string;
  version?: string;
  groupId?: string;
  heartbeatBackup?: boolean;
  nodes: Partial<Record<Side, Node>>;
  links: Partial<Record<LinkName, Link>>;
  baseline: Record<string, string>;
  rows: PanosEntryRow[];
}
export type PanosHaChatSlot = { field: 'version' | 'groupId' }
  | { field: NodeField; side: Side } | { field: 'link-address' | 'link-port'; link: LinkName };
export interface PanosHaChatCheckpoint { design: PanosHaChatDesign; slot?: PanosHaChatSlot }

export const panosHaChatExample = [
  'Cấu hình HA Active/Passive cho hai Palo Alto PA-440 mới PAN-OS 11.2.16-h2. Group ID 7.',
  'Node A PA-A MGT 192.0.2.11/24 gateway 192.0.2.1 priority 100.',
  'Node B PA-B MGT 192.0.2.12/24 priority 110.',
  'HA1 qua MGT. HA1 Backup cổng ethernet1/7 IP 198.51.100.5/30. HA2 cổng ethernet1/8 Ethernet.',
  'DNS 192.0.2.53. NTP 192.0.2.123.',
  'Ethernet1/3 IP 10.20.0.1/24 zone TRUST.',
].join('\n');

const panModels = new Set(devices.filter(({ os }) => os === 'PAN-OS').map(({ model }) => model));
const software = '\\d+\\.\\d+\\.\\d+(?:-h\\d+)?';
const ipv4 = '(?:\\d{1,3}\\.){3}\\d{1,3}';
const cidr = ipv4 + '/\\d{1,2}';
const hostname = '[a-z0-9][a-z0-9-]{0,23}';
const label = '[a-z][a-z0-9_.-]{0,62}';
const ethernet = '(?:(?:ethernet|eth|e))?1/\\d{1,3}';
const haPort = `${ethernet}|management|mgmt|mgt|ha1-a|ha1-b|ha1|ha2|hsci`;
const separator = '(?:\\s*[:=]\\s*|\\s+)';
const boundary = '(?=$|[\\s,])';
const nodeFields = {
  hostname: ['hostname|ten may|ten thiet bi', hostname],
  management: ['mgt|mgmt|management|ip quan tri|quan tri|ip', cidr],
  gateway: ['gateway(?: mgt| quan tri)?', ipv4],
  priority: ['(?:device )?priority|uu tien', '\\d{1,3}'],
} as const;
const linkNames = { ha1: 'HA1', 'ha1-backup': 'HA1 Backup', ha2: 'HA2' } as const;
const trim = (value: string) => value.replace(/^[\s,;]+|[\s,.!?;]+$/gu, '');
const exact = (pattern: string, text: string) => new RegExp(`^(?:${pattern})$`, 'i').test(text);
function eat(source: string, expression: RegExp) {
  const match = expression.exec(normalizeRequest(source));
  return match ? trim(source.slice(match[0].length)) : source;
}

export function requestedPanosHa(raw: string) {
  const text = normalizeRequest(raw.trim());
  if (/^(?:kiem tra|xac minh|xac nhan|doi chieu|xem|mo|show|sua|doi|cap nhat|them|bo|tat)\b/.test(text)) return false;
  return /\b(?:ha|active\s*[-/]\s*(?:passive|active))\b/.test(text) &&
    /\b(?:palo\s*alto|pan-os|pa[- ]?\d{3,4}[a-z0-9-]*|vm-series|vm[- ]?(?:100|300)[a-z0-9-]*)\b/.test(text);
}

export function isPanosHaChatFollowup(raw: string) {
  return /^(?:(?:doi|sua|cap nhat|them)\s+)?(?:node [ab]|nut [ab]|peer [ab]|ha[12]|group(?: id)?|dns|ntp|timeout|(?:cong )?(?:ethernet|eth)1\/|ae\d+|vlan\s+\d+)\b/.test(normalizeRequest(raw.trim()));
}

export function panosHaChatScopeIssue(raw: string) {
  const text = normalizeRequest(raw);
  if (/\b(?:active\s*[-/]\s*active|panorama|multi[- ]vsys|ha dang van hanh|cau hinh dang van hanh|ha cluster)\b/.test(text)) {
    return 'Luồng chat này dựng cặp Palo Alto mới kiểu Active/Passive, một VSYS và quản lý cục bộ.';
  }
}

function readNode(text: string): Node | undefined {
  const node: Node = {};
  let rest = text;
  while (rest) {
    const words = normalizeRequest(rest);
    const name = (Object.keys(nodeFields) as NodeField[]).find(key => new RegExp(`^(?:${nodeFields[key][0]})\\b`).test(words));
    if (!name) {
      const implicit = new RegExp(`^(${hostname})${boundary}`, 'i').exec(rest);
      if (Object.keys(node).length || !implicit || catalogNamePrefix(implicit[1])) return;
      node.hostname = implicit[1];
      rest = trim(rest.slice(implicit[0].length));
      continue;
    }
    const [key, pattern] = nodeFields[name];
    const match = new RegExp(`^(?:${key})${separator}(${pattern})${boundary}`).exec(words);
    if (!match || node[name] !== undefined) return;
    node[name] = rest.slice(match[0].length - match[1].length, match[0].length);
    rest = trim(rest.slice(match[0].length));
  }
  return Object.keys(node).length ? node : undefined;
}

function canonicalPort(port: string) {
  const value = port.toLowerCase();
  const index = new RegExp(`^${ethernet}$`, 'i').test(value) ? /1\/\d{1,3}$/.exec(value)?.[0] : undefined;
  return index ? `ethernet${index}` : /^(?:mgmt|mgt)$/.test(value) ? 'management' : value;
}

function readLink(text: string): Link | undefined {
  const link: Link = {};
  let rest = text;
  while (rest) {
    const words = normalizeRequest(rest);
    const port = new RegExp(`^(?:(?:cong|port|vnic|qua)${separator})?(${haPort})${boundary}`).exec(words);
    if (port && !link.port) { link.port = canonicalPort(port[1]); rest = trim(rest.slice(port[0].length)); continue; }
    const addr = new RegExp(`^(?:(?:dung(?: ip)?|ipv4|ip)${separator})?(?:(?:node |nut )?([ab])${separator})?(${cidr})${boundary}`).exec(words);
    if (addr) {
      const side = (addr[1] ?? 'a') as Side;
      if (link[side]) return;
      link[side] = addr[2]; rest = trim(rest.slice(addr[0].length)); continue;
    }
    const noAddress = /^(?:khong (?:dung|gan) ip(?: rieng)?|bo ip)\b/.exec(words);
    if (noAddress && link.a === undefined && link.b === undefined) {
      link.a = ''; link.b = ''; rest = trim(rest.slice(noAddress[0].length)); continue;
    }
    const mode = /^(?:transport\s+)?(udp|ethernet|layer ?2|l2)(?=$|[\s,])/.exec(words);
    if (!mode || link.transport) return;
    link.transport = mode[1] === 'udp' ? 'udp' : 'ethernet';
    rest = trim(rest.slice(mode[0].length));
  }
  return Object.keys(link).length ? link : undefined;
}

const addressAndZone = `(?:ip(?:v4)?${separator})?(${cidr})\\s+zone${separator}(${label})`;
const physicalRow = new RegExp(`^(?:cong +)?(ethernet1/\\d{1,3}|eth1/\\d{1,3}|e1/\\d{1,3})\\s+${addressAndZone}$`, 'id');
const vlanRow = new RegExp(`^vlan${separator}(\\d{1,4})\\s+(?:tren|on|parent)\\s+(${ethernet}|ae\\d{1,2})\\s+${addressAndZone}$`, 'id');
const aggregateRow = new RegExp(`^(?:lacp +)?(ae\\d{1,2})\\s+(?:cong|ports?|members?)${separator}(${ethernet}(?:\\s*\\+\\s*${ethernet})+)(?:\\s+(?:mode )?(active|passive))?(?:\\s+${addressAndZone})?$`, 'id');
function readRow(body: string, key: number): PanosEntryRow | undefined {
  const words = normalizeRequest(body);
  const ethernet = physicalRow.exec(words);
  const vlan = vlanRow.exec(words);
  const aggregate = aggregateRow.exec(words);
  const text = (match: RegExpExecArray, index: number) => match.indices?.[index] ? body.slice(...match.indices[index]) : '';
  if (ethernet) return { key, kind: 'ethernet', port: canonicalPort(ethernet[1]), addressMode: 'static', cidr: ethernet[2], zone: text(ethernet, 3) };
  if (vlan) return { key, kind: 'vlan', tag: vlan[1], parent: canonicalPort(vlan[2]), cidr: vlan[3], zone: text(vlan, 4) };
  if (aggregate) return { key, kind: 'aggregate', name: aggregate[1], members: aggregate[2].split(/\s*\+\s*/).map(canonicalPort),
    mode: aggregate[3] === 'passive' ? 'passive' : 'active', addressMode: aggregate[4] ? 'static' : 'none', cidr: aggregate[4] ?? '', zone: text(aggregate, 5) };
}

const intro = /^(?:(?:bay gio|gio|tiep theo|sau do)[, ]+)?(?:toi (?:can|muon)\s+|hay\s+)*(?:tao|gen|soan|cau hinh|dung|thiet ke)\s+/;
const qualifier = /^(?:ha|active(?:\s*[-/]\s*|\s+)passive|a\s*\/\s*p|palo alto(?: networks)?|pan-os|firmware|release|cho|voi|moi|greenfield|xuat xuong|hai(?: con| thiet bi| firewall)?|2(?: con| thiet bi| firewall)?|firewall|cap|model)\b/;
const baselineValue = new RegExp(`^(dns(?: primary| secondary| chinh| du phong)?|ntp(?: primary| secondary| chinh| du phong)?|timeout|idle timeout)${separator}(${ipv4}|[a-z0-9-]+(?:\\.[a-z0-9-]+)*)(?: +phut)?$`, 'i');
const pairedManagement = new RegExp(`^(?:mgt|mgmt|management|ip quan tri)${separator}(${cidr})\\s+(?:va|and)\\s+(${cidr})(?:\\s+gateway${separator}(${ipv4}))?$`);

export function readPanosHaChat(raw: string, previous?: PanosHaChatCheckpoint, evidence?: readonly string[]): PanosHaChatDesign | undefined {
  const source = raw.normalize('NFC');
  const design: PanosHaChatDesign = structuredClone(previous?.design ?? { nodes: {}, links: {}, baseline: {}, rows: [] });
  const slot = previous?.slot;
  const assigned = new Map<string, string>();
  function record(key: string, value: string) {
    const old = assigned.get(key);
    if (old !== undefined && old.toLowerCase() !== value.toLowerCase()) throw new Error(`Có hai giá trị khác nhau cho ${key}. Xác định lại dữ kiện của cặp HA.`);
    assigned.set(key, value);
  }
  function edit<T extends Partial<Record<string, string>>>(target: T, patch: T, label: string): T {
    for (const key of Object.keys(patch) as (keyof T)[]) {
      const value = patch[key];
      if (typeof value === 'string') { record(`${label} ${String(key)}`, value); target[key] = value; }
    }
    return target;
  }
  function node(side: Side, patch: Node) { design.nodes[side] = edit({ ...design.nodes[side] }, patch, `node ${side.toUpperCase()}`); }
  function link(name: LinkName, patch: Link) { design.links[name] = edit({ ...design.links[name] }, patch, linkNames[name]); }
  const full = trim(source);
  if (!evidence && slot && 'side' in slot && exact(nodeFields[slot.field][1], full)) {
    if (slot.field !== 'hostname' || !catalogNamePrefix(full)) { node(slot.side, { [slot.field]: full }); return design; }
  }
  if (!evidence && slot && 'link' in slot && exact(slot.field === 'link-address' ? cidr : haPort, full)) {
    link(slot.link, slot.field === 'link-address' ? { a: full } : { port: canonicalPort(full) }); return design;
  }
  if (!evidence && slot?.field === 'groupId' && /^\d{1,3}$/.test(full)) { design.groupId = full; return design; }

  let clauses: string[];
  if (evidence) {
    const { excerpts, remaining } = matchAssistantEvidence([source], evidence, true);
    const allowed = /^[\s.,;!?·]*(?:(?:toi (?:muon|can)|hay|giup toi|cho|va|voi|thiet bi moi)[\s.,;!?·]+)*$/u;
    if (remaining.some(text => !allowed.test(normalizeRequest(text)))) throw new Error('Còn điều kiện về Palo Alto HA chưa được đối chiếu. Tách model, hai node và từng đường HA.');
    clauses = excerpts.map(({ literal }) => literal);
  } else clauses = source.split(/[\r\n;]+|\.(?=\s|$)|,(?=\s*(?:node [ab]|peer|management|mgt|ha[12]|group id|dns|ntp|vlan [0-9])\b)/iu);

  for (const clause of clauses.map(trim).filter(Boolean)) {
    const body = eat(clause, /^(?:doi|sua|cap nhat|them)\s+/);
    const words = normalizeRequest(body);
    const side = /^(?:node|nut|peer)\s+([ab])(?:\s*:\s*|\s+)/.exec(words);
    if (side) {
      const parsed = readNode(trim(body.slice(side[0].length)));
      if (!parsed) return;
      node(side[1] as Side, parsed); continue;
    }
    const peer = new RegExp(`^peer(?: hostname)?${separator}(${hostname})$`, 'i').exec(body);
    if (peer) { node('b', { hostname: peer[1] }); continue; }
    const management = pairedManagement.exec(words);
    if (management) {
      node('a', { management: management[1], gateway: management[3] });
      node('b', { management: management[2] }); continue;
    }
    const heartbeat = /^(bat|tat|enable|disable) heartbeat backup(?: qua mgt)?$/.exec(words);
    if (heartbeat) { record('heartbeat backup', heartbeat[1]); design.heartbeatBackup = /^(?:bat|enable)$/.test(heartbeat[1]); continue; }
    const path = /^(ha1(?:[- ]backup)?|ha2)\b(?:\s*:\s*|\s+)/.exec(words);
    if (path) {
      const name = path[1].replace(' ', '-') as LinkName;
      const parsed = readLink(trim(body.slice(path[0].length)));
      if (!parsed) return;
      link(name, parsed); continue;
    }
    const group = /^(?:ha )?group(?: id)?\s*[:=]?\s*(\d{1,3})$/.exec(words);
    if (group) { record('Group ID', group[1]); design.groupId = group[1]; continue; }
    const setting = baselineValue.exec(words);
    if (setting) {
      const kind = setting[1];
      const member = /secondary|du phong/.test(kind) ? 'Secondary' : 'Primary';
      const key = kind.endsWith('timeout') ? 'idleMinutes' : kind.split(' ')[0] + member;
      record(key, setting[2]); design.baseline[key] = setting[2]; continue;
    }
    const row = readRow(body, Math.max(0, ...design.rows.map(({ key }) => key)) + 1);
    if (row) {
      const identity = (value: PanosEntryRow) => value.kind === 'ethernet' ? value.port : value.kind === 'aggregate' ? value.name : `${value.parent}.${value.tag}`;
      const name = identity(row);
      record(name, JSON.stringify({ ...row, key: 0 }));
      const index = design.rows.findIndex(item => identity(item) === name);
      if (index < 0) design.rows.push(row); else design.rows[index] = { ...row, key: design.rows[index].key };
      continue;
    }
    let rest = eat(body, intro);
    while (rest) {
      const host = new RegExp(`^hostname${separator}(${hostname})${boundary}`, 'i').exec(rest);
      if (host) { node('a', { hostname: host[1] }); rest = trim(rest.slice(host[0].length)); continue; }
      const known = catalogNamePrefix(rest);
      const models = known ? findAssistantModelHints(known).exactModels.filter(model => panModels.has(model)) : [];
      if (known && models.length === 1) {
        record('model', models[0]); design.model = models[0]; rest = trim(rest.slice(known.length)); continue;
      }
      const version = new RegExp(`^v?(${software})${boundary}`, 'i').exec(rest);
      if (version) { record('firmware', version[1]); design.version = version[1]; rest = trim(rest.slice(version[0].length)); continue; }
      const next = eat(rest, qualifier);
      if (next === rest) return;
      rest = next;
    }
  }
  if (previous?.design.model && design.model !== previous.design.model && !assigned.has('firmware')) delete design.version;
  return design;
}
