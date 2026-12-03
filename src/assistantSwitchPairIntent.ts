import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { matchAssistantEvidence } from './assistantEvidence.ts';
import { normalizeRequest } from './assistantIntent.ts';

export type SwitchPairKind = 'nexus-vpc' | 'aruba-vsx' | 'arista-mlag';
type Side = 'a' | 'b';
type Endpoints = Partial<Record<Side, string>>;
type NetworkField = 'vlans' | 'lags' | 'primaryPorts' | 'secondaryPorts' | 'gateways';
export interface SwitchPairDesign {
  kind: SwitchPairKind;
  model?: string;
  version?: string;
  names: Endpoints;
  domain?: string;
  systemMac?: string;
  peerLink: { id?: string; vlan?: string; ports: Endpoints; addresses: Endpoints };
  keepalive: { mode?: 'direct' | 'management'; vrf?: string; ports: Endpoints; addresses: Endpoints };
  network: Partial<Record<NetworkField, string[]>>;
  baseline: Partial<Record<'dns' | 'ntp', string>>;
}
export type SwitchPairSlot = { field: 'hostname' | 'peer-port' | 'keepalive-port' | 'peer-ip' | 'keepalive-ip'; side: Side }
  | { field: 'firmware' | 'domain' | 'mac' };
export interface SwitchPairCheckpoint { design: SwitchPairDesign; slot?: SwitchPairSlot }

export const switchPairName = { 'nexus-vpc': 'Nexus vPC', 'aruba-vsx': 'Aruba VSX', 'arista-mlag': 'Arista MLAG' } as const;
export const switchPairExamples = {
  'nexus-vpc': [
    'Dựng cặp vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M.', 'Node A NX-A. Node B NX-B. Domain ID 42.',
    'Peer-link 100 cổng Ethernet1/51-52 hai đầu. Keepalive Ethernet1/47 hai đầu IP A 198.51.100.1/31.',
    'VLAN 20 USERS. VLAN 30 VOICE. Cổng A Ethernet1/1-2 access VLAN 20.',
    'LACP 10 A Ethernet1/11 B Ethernet1/12 trunk native 20 allowed 20+30.',
    'HSRP VLAN 20 A 10.20.0.2/24 B 10.20.0.3/24 VIP 10.20.0.1.',
  ].join('\n'),
  'aruba-vsx': [
    'Dựng cặp VSX JL624A AOS-CX 10.16.1060.', 'Node A CX-A. Node B CX-B. System MAC 02:00:00:00:10:20.',
    'ISL LAG 256 cổng 1/1/51-52 hai đầu. Keepalive OOB A 192.0.2.11 B 192.0.2.12.',
    'VLAN 20 USERS. Cổng A 1/1/1-8 access VLAN 20. LACP 10 A 1/1/11-12 B 1/1/13-14 trunk native 20 allowed 20.',
    'Active Gateway VLAN 20 A 10.20.0.2/24 B 10.20.0.3/24 VIP 10.20.0.1 MAC 02:00:00:00:20:01.',
  ].join('\n'),
  'arista-mlag': [
    'Dựng cặp Arista MLAG DCS-7050SX3-48YC8 EOS 4.34.9.2M.', 'Node A EOS-A. Node B EOS-B. Domain ID CAMPUS.',
    'Peer-link 100 cổng Ethernet49/1+Ethernet50/1 hai đầu IP A 198.51.100.5/30. VLAN điều khiển 4094.',
    'Heartbeat OOB A 192.0.2.21 B 192.0.2.22 VRF MGMT.',
    'VLAN 42 STORAGE. Cổng B Ethernet1-4 access VLAN 42. LACP 10 A Ethernet11 B Ethernet12 trunk native 42 allowed 42.',
  ].join('\n'),
} as const;

const pairWords = { vpc: 'nexus-vpc', vsx: 'aruba-vsx', mlag: 'arista-mlag' } as const;
export function requestedSwitchPair(raw: string): SwitchPairKind | undefined {
  const text = normalizeRequest(raw.trim());
  if (/^(?:kiem tra|xac minh|doi chieu|xem|mo|xac nhan|doi|sua|them|cap nhat)\b/.test(text)) return;
  const kinds = [...new Set(text.match(/\b(?:vpc|vsx|mlag)\b/g) ?? [])];
  if (kinds.length !== 1) return;
  if (/\b(?:cap|hai switch|hai con|2 switch|2 con)\b/.test(text) ||
      (/\b(?:node|nut|peer) a\b/.test(text) && /\b(?:node|nut|peer) b\b/.test(text))) return pairWords[kinds[0] as keyof typeof pairWords];
}

export function isSwitchPairFollowup(raw: string) {
  return /^(?:(?:doi|sua|them|cap nhat)\s+)?(?:node [ab]|nut [ab]|peer [ab]|peer-link|isl\b|keepalive\b|heartbeat\b|vlan\b|lacp\b|cong [ab]|domain\b|system mac\b|hsrp\b|active gateway\b|dns\b|ntp\b)/.test(normalizeRequest(raw.trim()));
}

export function switchPairScopeIssue(raw: string) {
  const text = normalizeRequest(raw);
  if (/\b(?:brownfield|dang van hanh|cap hien huu|upgrade (?:eos|nx-os|aos-cx)|in-service|peer-switch migration)\b/.test(text)) {
    return 'Luồng này dựng hai switch mới. Yêu cầu thay đổi cặp đang vận hành cần bản đọc và phạm vi thay đổi riêng.';
  }
}

const hostname = '[a-z0-9][a-z0-9-]{0,23}';
const interfaceName = '[a-z]*\\d+(?:/\\d+){0,2}';
const portRange = `${interfaceName}(?:\\s*-\\s*${interfaceName})?`;
const portList = `${portRange}(?:\\s*[+,]\\s*${portRange})*`;
const ipv4 = '(?:\\d{1,3}\\.){3}\\d{1,3}';
const cidr = ipv4 + '/\\d{1,2}';
const mac = '(?:[a-f0-9]{2}:){5}[a-f0-9]{2}';
const firmware = '\\d+\\.\\d+(?:\\(\\d+[a-z]?\\)[a-z]*|\\.\\d+(?:\\.\\d+)?[a-z]*)';
const asciiLabel = '[a-z][a-z0-9_-]{0,31}';
const domain = '[a-z0-9][a-z0-9_.-]{0,31}';
const end = '(?=$|[\\s,])';
const trim = (value: string) => value.replace(/^[\s,;]+|[\s,.!?;]+$/gu, '');
const exact = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`, 'i').test(value);
const compactPorts = (value: string) => value.replace(/\s+/g, '').replaceAll(',', '+');

function eat(source: string, pattern: RegExp) {
  const result = pattern.exec(normalizeRequest(source));
  return result ? trim(source.slice(result[0].length)) : source;
}

function endpoints(source: string, pattern: string, mirror = false): Endpoints | undefined {
  const words = normalizeRequest(source);
  const either = new RegExp(`^(?:peer |node )?([ab])(?:\\s*[:=]\\s*|\\s+)(${pattern})(?:\\s+(?:va |and )?(?:peer |node )?([ab])(?:\\s*[:=]\\s*|\\s+)(${pattern}))?$`).exec(words);
  if (either) {
    if (either[1] === either[3]) return;
    return { [either[1]]: either[2], ...(either[3] && { [either[3]]: either[4] }) };
  }
  const both = mirror && new RegExp(`^(${pattern})\\s+(?:hai dau|ca hai peer|ca hai node|both)$`).exec(words);
  return both ? { a: both[1], b: both[1] } : undefined;
}

function allowedVlanIds(value: string) {
  const ids = new Set<number>();
  for (const part of value.split(/\s*[+,]\s*/)) {
    const [first, last = first] = part.split('-').map(Number);
    if (first < 1 || last > 4094 || first > last) return;
    for (let id = first; id <= last; id++) ids.add(id);
  }
  return [...ids].map(String);
}

function membership(words: string, kind: SwitchPairKind) {
  const access = /^access (?:vlan )?(\d{1,4})$/.exec(words);
  if (access) return `access ${Number(access[1])}`;
  const trunk = /^trunk (?:native (?:vlan )?)?(\d{1,4})(?: (tagged|untagged))? (?:allowed )?([0-9,+ -]+)$/.exec(words);
  if (!trunk) return;
  const allowed = allowedVlanIds(trunk[3]);
  if (!allowed) return;
  const native = String(Number(trunk[1]));
  if (kind === 'aruba-vsx') return `trunk ${native} ${trunk[2] ?? 'untagged'} ${allowed.join(',')}`;
  if (trunk[2] === 'tagged') throw new Error('Trunk có native tagged thuộc profile VSX trong luồng này. Chọn đúng kiểu trunk của cặp.');
  return kind === 'nexus-vpc' ? `trunk ${allowed.join('+')} ${native}` : `trunk ${native} ${allowed.join(',')}`;
}

const intro = /^(?:(?:bay gio|gio|tiep theo|sau do)[, ]+)?(?:toi (?:can|muon)\s+|hay\s+)*(?:tao|gen|soan|cau hinh|dung|thiet ke|lam)\s+/;
const qualifier = /^(?:cap|vpc|vsx|mlag|nexus|aruba|arista|cisco|nx-os|aos-cx|eos|firmware|release|cho|voi|moi|greenfield|thiet bi moi|hai(?: switch| con)?|2(?: switch| con)?|switch|model)\b/;
const addressMarker = /\s+(?:ipv4|ip(?: peer-link)?)(?:\s*[:=]\s*|\s+)/;

export function emptySwitchPair(kind: SwitchPairKind): SwitchPairDesign {
  return { kind, names: {}, peerLink: { ports: {}, addresses: {} }, keepalive: { ports: {}, addresses: {} }, network: {}, baseline: {} };
}

export function readSwitchPairChat(raw: string, kind: SwitchPairKind, previous?: SwitchPairCheckpoint, evidence?: readonly string[]): SwitchPairDesign | undefined {
  const source = raw.normalize('NFC');
  const state = structuredClone(previous?.design ?? emptySwitchPair(kind));
  const assigned = new Map<string, string>();
  function record(key: string, value: string) {
    const prior = assigned.get(key);
    if (prior !== undefined && prior.toLowerCase() !== value.toLowerCase()) throw new Error(`Có hai giá trị khác nhau cho ${key}. Xác định lại thông số của cặp switch.`);
    assigned.set(key, value);
    return value;
  }
  function setEndpoints(target: Endpoints, patch: Endpoints, label: string, ports = false) {
    for (const side of ['a', 'b'] as const) if (patch[side]) target[side] = record(`${label} ${side.toUpperCase()}`, ports ? compactPorts(patch[side]) : patch[side]);
  }
  function setRow(field: NetworkField, key: string, row: string) {
    const encoded = kind === 'nexus-vpc' ? row.split(/\s+/).join(',') : row;
    record(`${field} ${key}`, encoded);
    const rows = state.network[field] ??= [];
    const fields = kind === 'nexus-vpc' ? /,/ : /\s+/;
    const index = rows.findIndex(existing => existing.trim().split(fields)[0].trim().toLowerCase() === key.toLowerCase());
    if (index < 0) rows.push(encoded);
    else rows[index] = encoded;
  }
  const text = trim(source);
  const slot = previous?.slot;
  if (!evidence && slot) {
    if (slot.field === 'domain' && exact(domain, text)) { state.domain = text; return state; }
    if (slot.field === 'mac' && exact(mac, text)) { state.systemMac = text.toLowerCase(); return state; }
    if ('side' in slot) {
      if (slot.field === 'hostname' && exact(hostname, text) && !catalogNamePrefix(text)) { state.names[slot.side] = text; return state; }
      const link = slot.field.startsWith('peer') ? state.peerLink : state.keepalive;
      if (slot.field.endsWith('port') && exact(portList, text)) { link.ports[slot.side] = compactPorts(text); return state; }
      if (slot.field.endsWith('ip') && exact((state.keepalive.mode === 'management' || kind === 'arista-mlag') && slot.field === 'keepalive-ip' ? ipv4 : cidr, text)) {
        link.addresses[slot.side] = text; return state;
      }
    }
  }
  let clauses: string[];
  if (evidence) {
    const { excerpts, remaining } = matchAssistantEvidence([source], evidence, true);
    if (remaining.some(part => !/^[\s.,;!?·]*(?:(?:toi (?:muon|can)|hay|giup toi|va|cho|voi|thiet bi moi)[\s.,;!?·]+)*$/u.test(normalizeRequest(part)))) {
      throw new Error('Còn dữ kiện của cặp switch chưa được đối chiếu. Tách rõ hai node, mỗi đường HA và từng nhóm VLAN hoặc LACP.');
    }
    clauses = excerpts.map(({ literal }) => literal);
  } else clauses = source.split(/[\r\n;]+|\.(?=\s|$)|,(?=\s*(?:node [ab]|peer [ab]|isl|peer-link|keepalive|heartbeat|vlan|lacp|cong [ab]|domain id|system mac)\b)/iu);

  for (const clause of clauses.map(trim).filter(Boolean)) {
    const body = eat(clause, /^(?:doi|sua|them|cap nhat)\s+/);
    const words = normalizeRequest(body);
    const name = new RegExp(`^(?:node|nut|peer) +([ab])(?:\\s*:\\s*|\\s+)(?:hostname +)?(${hostname})$`, 'i').exec(body);
    if (name) { state.names[name[1].toLowerCase() as Side] = record(`hostname ${name[1].toUpperCase()}`, name[2]); continue; }
    const domainId = new RegExp(`^domain(?: id)?\\s*[:=]?\\s+(${domain})$`, 'i').exec(body);
    if (domainId) { state.domain = record('Domain ID', domainId[1]); continue; }
    const system = new RegExp(`^system[- ]mac\\s*[:=]?\\s+(${mac})$`).exec(words);
    if (system) { state.systemMac = record('System MAC', system[1]); continue; }
    const controlVlan = /^vlan (?:dieu khien|peer-link) (\d{1,4})$/.exec(words);
    if (controlVlan) { state.peerLink.vlan = record('VLAN điều khiển', String(Number(controlVlan[1]))); continue; }
    const link = /^(peer-link|isl)\b(?: (?:lag |port-channel |id )?(\d{1,4})(?=$|\s))?/.exec(words);
    if (link) {
      if ((link[1] === 'isl') !== (kind === 'aruba-vsx')) throw new Error(`Dùng tên đường ${kind === 'aruba-vsx' ? 'ISL' : 'peer-link'} của ${switchPairName[kind]}.`);
      if (link[2]) state.peerLink.id = record(link[1], String(Number(link[2])));
      const remainder = trim(words.slice(link[0].length)).replace(/^cong +/, '');
      const [portsText, ipText] = remainder.startsWith('ip ') ? ['', remainder.slice(3)] : remainder.split(addressMarker);
      if (portsText && portsText !== 'mac dinh') {
        const ports = endpoints(portsText, portList, true);
        if (!ports) return;
        setEndpoints(state.peerLink.ports, ports, link[1], true);
      }
      if (ipText) {
        const ips = endpoints(ipText, cidr) ?? (exact(cidr, ipText) ? { a: ipText } : undefined);
        if (!ips) return;
        setEndpoints(state.peerLink.addresses, ips, 'IP peer-link');
      }
      continue;
    }
    const peerAddress = /^(?:ipv4|ip) peer-link\s+/.exec(words);
    if (peerAddress) {
      const value = words.slice(peerAddress[0].length);
      const ips = endpoints(value, cidr) ?? (exact(cidr, value) ? { a: value } : undefined);
      if (!ips) return;
      setEndpoints(state.peerLink.addresses, ips, 'IP peer-link'); continue;
    }
    const keepalive = /^(keepalive|heartbeat)(?:\s+(oob|mgmt0?|management|direct|noi truc tiep))?\b/.exec(words);
    if (keepalive) {
      if ((keepalive[1] === 'heartbeat') !== (kind === 'arista-mlag')) throw new Error(`Dùng ${kind === 'arista-mlag' ? 'heartbeat' : 'keepalive'} của ${switchPairName[kind]}.`);
      const management = /^(?:oob|mgmt0?|management)$/.test(keepalive[2] ?? '') || kind === 'arista-mlag';
      const mode = management ? 'management' : 'direct';
      record(keepalive[1] + ' mode', mode);
      if (state.keepalive.mode && state.keepalive.mode !== mode) state.keepalive = { ports: {}, addresses: {} };
      state.keepalive.mode = mode;
      const rest = trim(words.slice(keepalive[0].length)).replace(/^cong +/, '');
      if (management) {
        const vrf = /\s+vrf ([a-z][a-z0-9_-]*)$/.exec(rest);
        if (vrf) state.keepalive.vrf = record('VRF', body.slice(-vrf[1].length));
        const ips = endpoints(trim(vrf ? rest.slice(0, vrf.index) : rest).replace(/^ip +/, ''), ipv4);
        if (!ips) return;
        setEndpoints(state.keepalive.addresses, ips, keepalive[1] + ' IP');
      } else {
        const [portsText, ipText] = rest.startsWith('ip ') ? ['', rest.slice(3)] : rest.split(addressMarker);
        if (portsText && portsText !== 'mac dinh') {
          const ports = endpoints(portsText, interfaceName, true);
          if (!ports) return;
          setEndpoints(state.keepalive.ports, ports, 'Keepalive', true);
        }
        if (ipText) {
          const ips = endpoints(ipText, cidr) ?? (exact(cidr, ipText) ? { a: ipText } : undefined);
          if (!ips) return;
          setEndpoints(state.keepalive.addresses, ips, 'Keepalive IP');
        }
      }
      continue;
    }
    const vlan = new RegExp(`^vlan +(\\d{1,4})(?: +ten)? +(${asciiLabel})$`, 'id').exec(words);
    if (vlan?.indices) { const id = String(Number(vlan[1])); setRow('vlans', id, `${id} ${body.slice(...vlan.indices[2])}`); continue; }
    const port = new RegExp(`^(?:cong|ports?) +([ab]) +(${portList}) +(access\\b.*|trunk\\b.*|shutdown)$`).exec(words);
    if (port) {
      const key = compactPorts(port[2]);
      const config = port[3] === 'shutdown' ? 'shutdown' : membership(port[3], kind);
      if (!config) return;
      setRow(port[1] === 'a' ? 'primaryPorts' : 'secondaryPorts', key, `${key} ${config}`); continue;
    }
    const lag = /^(?:lacp|lag) +(\d{1,4})(?: +((?:active|passive)(?:\/non-nexus)?))? +(.*) +(access\b.*|trunk\b.*)$/.exec(words);
    if (lag) {
      const ports = endpoints(lag[3], portList, true);
      const member = membership(lag[4], kind);
      const id = String(Number(lag[1]));
      if (!ports?.a || !ports.b || !member) return;
      if (lag[2]?.endsWith('/non-nexus') && kind !== 'nexus-vpc') return;
      setRow('lags', id, `${id} ${lag[2] ?? 'active'} ${compactPorts(ports.a)} ${compactPorts(ports.b)} ${member}`); continue;
    }
    const gateway = new RegExp(`^(hsrp|active gateway) +vlan +(\\d{1,4}) +a +(${cidr}) +b +(${cidr}) +vip +(${ipv4})(?: +mac +(${mac}))?$`).exec(words);
    if (gateway) {
      if ((gateway[1] === 'hsrp' && (kind !== 'nexus-vpc' || gateway[6])) || (gateway[1] === 'active gateway' && (kind !== 'aruba-vsx' || !gateway[6]))) {
        throw new Error('Dùng HSRP cho vPC hoặc Active Gateway kèm MAC ảo cho VSX theo thiết kế.');
      }
      const id = String(Number(gateway[2]));
      setRow('gateways', id, [id, ...gateway.slice(3).filter(Boolean)].join(' ')); continue;
    }
    const baseline = new RegExp(`^(dns|ntp) +(${ipv4}|[a-z0-9-]+(?:\\.[a-z0-9-]+)+)$`).exec(words);
    if (baseline) { state.baseline[baseline[1] as 'dns' | 'ntp'] = record(baseline[1], baseline[2]); continue; }
    let rest = eat(body, intro);
    while (rest) {
      const known = catalogNamePrefix(rest);
      const hints = known && findAssistantModelHints(known).exactModels;
      if (known && hints && hints.length === 1) { state.model = record('model', hints[0]); rest = trim(rest.slice(known.length)); continue; }
      const release = new RegExp(`^v?(${firmware})${end}`, 'i').exec(rest);
      if (release) { state.version = record('firmware', release[1]); rest = trim(rest.slice(release[0].length)); continue; }
      const next = eat(rest, qualifier);
      if (next === rest) return;
      rest = next;
    }
  }
  if (previous?.design.model && state.model !== previous.design.model && !assigned.has('firmware')) delete state.version;
  return state;
}
