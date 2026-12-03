import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { devices } from './catalog.ts';
import { isSanDevice, type SanZoneLayout, type SanZoneScope } from './platforms/san.ts';

export type SanSide = 'A' | 'B';
type FabricField = 'hostname' | 'ports' | 'vsan' | 'zoneset' | 'management' | 'gateway' | 'ntp' | 'mode' | 'module';
type Fabric = Partial<Record<FabricField, string>>;
type Alias = { name: string; role: 'initiator' | 'target'; unscoped?: string } & Partial<Record<SanSide, string>>;
type Zone = { name?: string; scope?: SanZoneScope; initiators: string[]; targets: string[]; layout: SanZoneLayout };
export interface SanChatDesign {
  model?: string;
  version?: string;
  mode?: 'single' | 'dual';
  fabrics: Partial<Record<SanSide, Fabric>>;
  aliases: Alias[];
  zones: Zone[];
}

export type SanChatSlot = { kind: 'firmware' | 'zone' } | { kind: 'fabric'; side: SanSide; field: FabricField }
  | { kind: 'wwpn'; side: SanSide; name: string } | { kind: 'wwpn-fabric'; name: string };
export interface SanChatCheckpoint { design: SanChatDesign; slot?: SanChatSlot }

export const sanZoningExample = [
  'Tạo zoning SAN mới cho hai fabric. Cisco MDS 9148T 9.4(5a).',
  'Fabric A hostname MDS-A VSAN 10 zoneset PROD_A cổng fc1/1-4.',
  'Fabric B hostname MDS-B VSAN 20 zoneset PROD_B cổng fc1/1-4.',
  'Initiator HBA01 WWPN A 10:00:00:00:00:00:00:01 B 10:00:00:00:00:00:00:02.',
  'Target ARRAY01 WWPN A 50:00:00:00:00:00:00:11 B 50:00:00:00:00:00:00:12.',
  'Zone HBA01 tới ARRAY01 trên cả hai fabric.',
].join('\n');

const sanModels = new Set(devices.filter(isSanDevice).map(({ model }) => model));
const release = /^\d+\.\d+(?:\.\d+[a-z0-9]*|\(\d+[a-z]?\))(?=$|[\s,])/i;
const name = '[a-z][a-z0-9_-]{0,63}';
const hostname = '[a-z0-9][a-z0-9-]{0,23}';
const wwpn = '(?:(?:[a-f0-9]{2}:){7}[a-f0-9]{2}|[a-f0-9]{16})';
const fcPort = '(?:fc\\d+/)?\\d+';
const fcSelection = `${fcPort}(?:\\s*-\\s*${fcPort})?(?:\\s*\\+\\s*${fcPort}(?:\\s*-\\s*${fcPort})?)*`;
const ipv4 = '(?:[0-9]{1,3}\\.){3}[0-9]{1,3}';
const fields: [FabricField, string, string][] = [
  ['hostname', 'hostname|ten (?:may|switch)', hostname],
  ['ports', 'cong(?: fc)?|fc ports?|ports?', fcSelection],
  ['vsan', 'vsan(?: id)?', '\\d{1,4}'],
  ['zoneset', 'zoneset|zoning config|cau hinh zoning|cfg', name],
  ['management', 'ip quan tri|quan tri|mgmt|management', ipv4 + '/\\d{1,2}'],
  ['gateway', 'gateway(?: quan tri)?', ipv4],
  ['ntp', 'ntp', ipv4],
  ['mode', 'zoning mode|zoning|mode(?: zoning)?|che do(?: zoning)?', '(?:enhanced|basic)(?: zoning)?'],
  ['module', 'module', 'm9xt-fc1632'],
];

export function requestedSanZoning(raw: string) {
  const words = normalizeRequest(raw.trim());
  if (/^(?:ho tro|kiem tra|xac nhan|xem|mo|show|sua|doi|cap nhat)\b/.test(words)) return false;
  return /\b(?:zoning san|san zoning|san switch|switch san)\b/.test(words) ||
    /\b(?:tao|soan|gen|cau hinh) san\b/.test(words) ||
    (/\b(?:mds|brocade|fabric os|connectrix)\b/.test(words) && /\b(?:zoning|wwpn|zoneset|fabric [ab])\b/.test(words));
}

export function isSanZoningFollowup(raw: string) {
  return /^(?:(?:doi|sua|cap nhat|them|tao)\s+)?(?:fabric [ab]\b|(?:alias )?(?:initiator|target)\b|zone\b)/.test(normalizeRequest(raw.trim()));
}

export function sanScopeIssue(raw: string) {
  const words = normalizeRequest(raw).replace(/\b(?:khong|no) (?:dung |noi |use )?isl\b/g, '');
  if (/\b(?:isl|fcip|ivr|npv|ficon|autozone|smart zoning|existing fabric|fabric hien huu|fabric dang hoat dong|switch dang van hanh)\b/.test(words)) {
    return 'Luồng SAN qua chat áp dụng cho switch mới và fabric độc lập. Yêu cầu này có thao tác trên fabric đang vận hành hoặc tính năng ngoài phạm vi đó.';
  }
  if (/\b(?:[3-9]|\d{2,}|ba|bon|nam)\s+(?:san\s+)?(?:fabric|switch)\b/.test(words)) {
    return 'Một thiết kế SAN hiện hỗ trợ một switch mỗi fabric, tối đa hai fabric độc lập A và B.';
  }
}

const trim = (value: string) => value.replace(/^[\s,;]+|[\s,.!?;]+$/gu, '');
const separator = '(?:\\s*[:=]\\s*|\\s+)';
const finish = '(?=$|[\\s,])';
const only = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`, 'i').test(value);

function consume(source: string, pattern: RegExp) {
  const match = pattern.exec(normalizeRequest(source));
  return match ? trim(source.slice(match[0].length)) : source;
}

function readFabric(source: string): Fabric | undefined {
  const result: Fabric = {};
  let rest = source;
  while (rest) {
    const words = normalizeRequest(rest);
    const field = fields.find(([, label]) => new RegExp(`^(?:${label})\\b`).test(words));
    if (!field) {
      const host = new RegExp(`^(${hostname})${finish}`, 'i').exec(rest);
      if (Object.keys(result).length || !host || !/[a-z]/i.test(host[1]) || catalogNamePrefix(host[1])) return;
      result.hostname = host[1];
      rest = trim(rest.slice(host[0].length));
      continue;
    }
    const [key, label, pattern] = field;
    const match = new RegExp(`^(?:${label})${separator}(${pattern})${finish}`).exec(words);
    if (!match || result[key] !== undefined) return;
    const value = rest.slice(match[0].length - match[1].length, match[0].length);
    result[key] = key === 'mode' ? match[1].split(' ')[0] : value;
    rest = trim(rest.slice(match[0].length));
  }
  return Object.keys(result).length ? result : undefined;
}

function readAlias(source: string): Alias | undefined {
  const header = new RegExp(`^(?:alias +)?(initiator|target) +(${name})${finish}`, 'i').exec(source);
  if (!header) return;
  const alias: Alias = { name: header[2], role: header[1].toLowerCase() as Alias['role'] };
  let rest = trim(source.slice(header[0].length));
  while (rest) {
    const match = new RegExp(`^(?:wwpn${separator})?(?:([ab])${separator})?(${wwpn})${finish}`, 'i').exec(rest);
    if (!match) return;
    const side = match[1] ? match[1].toUpperCase() as SanSide : 'unscoped';
    if (alias[side]) return;
    alias[side] = match[2];
    rest = trim(rest.slice(match[0].length));
  }
  return alias;
}

function readZone(source: string, short = false): Zone | undefined {
  const remove = /^(?:(?:tao|them)\s+)?zone\s+/;
  const body = consume(source, remove);
  if (!short && body === source) return;
  const members = `${name}(?:\\s*\\+\\s*${name})*`;
  const match = new RegExp(`^(?:(${name})\\s*:\\s*)?(?:tu +)?(${members})\\s+(?:toi|den|to|->)\\s+(${members})(?:\\s+(.*))?$`, 'd').exec(normalizeRequest(body));
  if (!match?.indices) return;
  const tail = match[4] ?? '';
  const suffix = /^(?:(?:tren|cho|on)\s+)?(?:(ca hai fabric|both fabrics?|fabric a\s*\/\s*b)|(fabric [ab]))?(?:\s*(?:theo|per) (cap|pair|initiator))?$/.exec(tail);
  if (!suffix) return;
  const initiators = body.slice(...match.indices[2]).split(/\s*\+\s*/);
  const targets = body.slice(...match.indices[3]).split(/\s*\+\s*/);
  const layout = suffix[3] === 'initiator' ? 'per-initiator' : 'per-pair';
  const zoneName = match[1] ? body.slice(0, match[1].length) : undefined;
  if (zoneName && (initiators.length !== 1 || (targets.length !== 1 && layout === 'per-pair'))) {
    throw new Error('Một tên zone dùng cho một initiator. Với nhiều target trong zone đó, ghi “theo initiator”.');
  }
  return { name: zoneName, scope: suffix[1] ? 'both' : suffix[2]?.at(-1)?.toUpperCase() as SanSide | undefined, initiators, targets, layout };
}

const requestHead = /^(?:(?:toi (?:muon|can)|hay|giup toi)\s+)*(?:(?:tao|soan|gen|thiet ke)\s+)?(?:cau hinh\s+)?(?:zoning san|san zoning|san switch|switch san|san)\b/;
const dual = /^(?:hai|2|dual)\s+(?:(?:con |chiec )?switch(?: san)?|fabrics?|con|chiec)(?:\s+a\s*\/\s*b)?\b|^fabric a\s*(?:\/|va\s+(?:fabric\s+)?)\s*b\b/;
const single = /^(?:mot|1|single)\s+(?:(?:con |chiec )?switch(?: san)?|fabrics?|con|chiec)(?:\s+a)?\b|^standalone\b/;
const filler = /^(?:moi|doc lap|thiet bi (?:moi|xuat xuong)|greenfield|cho|dung|su dung|voi|tren|model|switch|firmware|release|chay|nx-os|fabric os)\b/;

function readIdentity(source: string, design: SanChatDesign, assign: (key: string, value: string) => void) {
  let rest = consume(source, requestHead);
  while (rest) {
    const words = normalizeRequest(rest);
    const count = dual.test(words) ? 'dual' : single.test(words) ? 'single' : undefined;
    if (count) {
      assign('mode', count);
      design.mode = count;
      rest = consume(rest, count === 'dual' ? dual : single);
      continue;
    }
    const known = catalogNamePrefix(rest);
    if (known) {
      const model = findAssistantModelHints(known).exactModels.filter(value => sanModels.has(value));
      if (model.length === 1) {
        assign('model', model[0]);
        design.model = model[0];
        rest = trim(rest.slice(known.length));
        continue;
      }
    }
    if (release.test(rest)) {
      const version = release.exec(rest)![0];
      assign('firmware', version);
      design.version = version;
      rest = trim(rest.slice(version.length));
      continue;
    }
    const next = consume(rest, filler);
    if (next === rest) return false;
    rest = next;
  }
  return true;
}

export function readSanChatTurn(raw: string, previous?: SanChatCheckpoint, evidence?: readonly string[]): SanChatDesign | undefined {
  const source = raw.normalize('NFC');
  const design: SanChatDesign = structuredClone(previous?.design ?? { fabrics: {}, aliases: [], zones: [] });
  const slot = previous?.slot;
  const text = trim(source);
  const seen = new Map<string, string>();
  function assign(key: string, value: string) {
    const saved = seen.get(key);
    if (saved !== undefined && saved.toLowerCase() !== value.toLowerCase()) throw new Error('Có thông số SAN được khai báo hai lần với giá trị khác nhau. Tách rõ giá trị cho từng fabric.');
    seen.set(key, value);
  }
  function setFabric(side: SanSide, patch: Fabric) {
    for (const [key, value] of Object.entries(patch)) assign(`Fabric ${side} ${key}`, value);
    design.fabrics[side] = { ...design.fabrics[side], ...patch };
  }
  function setAlias(alias: Alias) {
    const key = alias.name.toLowerCase();
    assign(`${key} role`, alias.role);
    for (const side of ['A', 'B'] as const) if (alias[side]) assign(`${key} ${side}`, alias[side]);
    if (alias.unscoped) assign(`${key} WWPN`, alias.unscoped);
    const index = design.aliases.findIndex(row => row.name.toLowerCase() === key);
    if (index < 0) design.aliases.push(alias);
    else {
      const merged = { ...design.aliases[index], ...alias };
      if (!alias.unscoped && (alias.A === merged.unscoped || alias.B === merged.unscoped || (alias.A && alias.B))) delete merged.unscoped;
      design.aliases[index] = merged;
    }
  }
  function setZone(zone: Zone) {
    const key = (item: Zone) => [item.scope, item.name?.toLowerCase() ?? item.initiators.map(v => v.toLowerCase()).join('+'),
      item.name ? '' : item.targets.map(v => v.toLowerCase()).join('+')].join('/');
    const identity = key(zone);
    assign(`zone ${identity}`, JSON.stringify(zone));
    const index = design.zones.findIndex(row => key(row) === identity);
    if (index < 0) design.zones.push(zone);
    else design.zones[index] = zone;
  }
  if (!evidence && slot?.kind === 'wwpn' && only(wwpn, text)) {
    const alias = design.aliases.find(item => item.name === slot.name);
    if (alias) { setAlias({ ...alias, [slot.side]: text, unscoped: undefined }); return design; }
  }
  if (!evidence && slot?.kind === 'wwpn-fabric') {
    const side = /^(?:fabric )?([ab])$/i.exec(text)?.[1].toUpperCase() as SanSide | undefined;
    const alias = design.aliases.find(item => item.name === slot.name);
    if (side && alias?.unscoped) {
      setAlias({ ...alias, [side]: alias.unscoped, unscoped: undefined });
      return design;
    }
  }
  if (!evidence && slot?.kind === 'fabric') {
    const field = fields.find(([key]) => key === slot.field)!;
    if (only(field[2], text) && (slot.field !== 'hostname' || !catalogNamePrefix(text))) {
      const value = slot.field === 'mode' ? normalizeRequest(text).split(' ')[0] : text;
      setFabric(slot.side, { [slot.field]: value });
      return design;
    }
  }
  if (!evidence && slot?.kind === 'zone') {
    const zone = readZone(text, true);
    if (zone) { setZone(zone); return design; }
  }

  let clauses: string[];
  if (evidence) {
    const { excerpts, remaining } = matchAssistantEvidence([source], evidence, true);
    if (remaining.some(value => !/^[\s.,;!?·]*(?:(?:toi (?:muon|can)|hay|giup toi|voi|va|cho|dung|su dung|thiet bi moi|moi)[\s.,;!?·]+)*$/u.test(normalizeRequest(value)))) {
      throw new Error('Còn mệnh đề SAN chưa được đối chiếu. Chia riêng dòng model, từng fabric, alias WWPN và quan hệ zone.');
    }
    clauses = excerpts.map(({ literal }) => literal);
  } else {
    clauses = source.split(/[\r\n;]+|\.(?=\s|$)|,(?=\s*(?:fabric [ab]|initiator|target|zone)\b)/iu);
  }
  for (const clause of clauses.map(trim).filter(Boolean)) {
    const body = consume(clause, /^(?:doi|sua|cap nhat)\s+/);
    const side = /^fabric\s+([ab])\s+/i.exec(body);
    if (side && !dual.test(normalizeRequest(body))) {
      const values = readFabric(trim(body.slice(side[0].length)));
      if (!values) return;
      setFabric(side[1].toUpperCase() as SanSide, values);
      continue;
    }
    const alias = readAlias(consume(body, /^(?:tao|them)\s+/));
    if (alias) { setAlias(alias); continue; }
    const zone = readZone(body);
    if (zone) { setZone(zone); continue; }
    if (!readIdentity(body, design, assign)) return;
  }
  if (previous?.design.model && design.model !== previous.design.model && !seen.has('firmware')) delete design.version;
  return design;
}
