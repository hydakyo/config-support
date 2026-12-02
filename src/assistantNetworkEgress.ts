import { normalizeRequest } from './assistantIntent.ts';
import type { NetworkIntent, NetworkService } from './assistantNetworkInput.ts';

type Egress = Pick<NetworkIntent, 'uplinks' | 'staticRoutes' | 'egressPolicies'>;
const ipv4 = String.raw`\d+(?:\.\d+){3}`;
const cidr = String.raw`${ipv4}/\d{1,2}`;
const host = '[a-z0-9-]+';
const port = '[a-z0-9][a-z0-9_.-]*';
const uplink = new RegExp(String.raw`^wan\s+(?:(?:tren|on)\s+)?(${host})\s+(?:cong\s+)?(${port})\s+(?:ip\s+)?(${cidr})$`, 'd');
const nextHop = String.raw`\s+(?:qua|via)\s+(${ipv4})\s+(?:tren(?:\s+cong)?|cong|on)\s+(${port})`;
const route = new RegExp(String.raw`^(?:static route|route tinh|tuyen tinh)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})\s+(?:den|toi|to)\s+(${cidr})${nextHop}$`, 'd');
const defaultRoute = new RegExp(String.raw`^(?:route mac dinh|tuyen mac dinh|default route)(?:\s+(\d+))?\s+(?:tren|on)\s+(${host})${nextHop}$`, 'd');
const policy = new RegExp(String.raw`^(?:tren|on)\s+(${host})\s*,?\s+(cho phep|chan|allow|deny)\s+(https|http|ssh|dns|ping)\s+(?:tu|from)\s+vlan\s*(\d+)\s+(?:den|toi|to)\s+(?:(?:may chu|server|host)\s+)?(${ipv4}(?:/\d{1,2})?)\s+(?:qua|via)\s+(?:cong\s+)?(${port})\s*,?\s+nat\s+(bat|tat|on|off|enable|disable)(?:\s*,?\s+policy\s+(\d+))?$`, 'd');
const changeHop = new RegExp(String.raw`^(?:doi|sua|cap nhat)\s+(?:gateway|next-hop)\s+(?:cua\s+)?route\s+(\d+)\s+tren\s+(${host})\s+(?:thanh|sang|qua)\s+(${ipv4})$`);
const changeDestination = new RegExp(String.raw`^(?:doi|sua|cap nhat)\s+dich\s+(?:cua\s+)?policy\s+(\d+)\s+tren\s+(${host})\s+(?:thanh|sang)\s+(${ipv4}(?:/\d{1,2})?)$`);
const asPrefix = (destination: string) => destination.includes('/') ? destination : destination + '/32';

function requestedId(value?: string) {
  if (value !== undefined && (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535)) throw Error('ID route và policy phải từ 1 đến 65535.');
  return Number(value ?? 0);
}

function addRow<T extends { host: string; id?: number }>(rows: T[], row: T) {
  const alreadyPresent = rows.some(current => Object.entries(row).every(([key, value]) => {
    if (key === 'id' && value === 0) return true;
    const previous = Reflect.get(current, key);
    return key === 'host' || key === 'port' ? String(previous).toLowerCase() === String(value).toLowerCase() : previous === value;
  }));
  if (!alreadyPresent) rows.push(row);
}

export function appendNetworkEgress(intent: Egress, source: string) {
  const text = source.trim().normalize('NFC');
  const words = normalizeRequest(text);
  if (words.length !== text.length) return false;
  const literal = (match: RegExpExecArray, key: number) => text.slice(...match.indices![key]);
  const wan = uplink.exec(words);
  if (wan) {
    addRow(intent.uplinks ??= [], { host: literal(wan, 1), port: literal(wan, 2), cidr: wan[3] });
    return true;
  }
  const staticRoute = route.exec(words) ?? defaultRoute.exec(words);
  if (staticRoute) {
    const hasPrefix = staticRoute.length === 6;
    addRow(intent.staticRoutes ??= [], { host: literal(staticRoute, 2), id: requestedId(staticRoute[1]),
      destination: hasPrefix ? staticRoute[3] : '0.0.0.0/0', gateway: staticRoute[hasPrefix ? 4 : 3], port: literal(staticRoute, hasPrefix ? 5 : 4) });
    return true;
  }
  const egress = policy.exec(words);
  if (!egress) return false;
  addRow(intent.egressPolicies ??= [], { host: literal(egress, 1), id: requestedId(egress[8]), sourceVlan: Number(egress[4]),
    service: egress[3].toUpperCase() as NetworkService['service'], destination: asPrefix(egress[5]), port: literal(egress, 6),
    action: egress[2] === 'cho phep' || egress[2] === 'allow' ? 'accept' : 'deny', nat: ['bat', 'on', 'enable'].includes(egress[7]) });
  return true;
}

// Assign IDs only in a new-device design and persist the result in the manifest.
export function assignNetworkEgressIds(intent: NetworkIntent) {
  function fill(rows: { host: string; id: number }[], reserved: { host: string; id: number }[] = []) {
    const occupied = new Map<string, Set<number>>();
    for (const { host, id } of [...reserved, ...rows]) {
      const key = host.toLowerCase();
      const ids = occupied.get(key) ?? new Set<number>();
      ids.add(id);
      occupied.set(key, ids);
    }
    for (const row of rows) if (!row.id) {
      const ids = occupied.get(row.host.toLowerCase())!;
      let id = 1;
      while (ids.has(id)) id++;
      ids.add(id);
      row.id = id;
    }
  }
  fill(intent.staticRoutes ?? []);
  fill(intent.egressPolicies ?? [], intent.services?.map(({ firewall, sourceVlan }) => ({ host: firewall, id: sourceVlan })));
}

export function reviseNetworkEgress(intent: Egress, text: string) {
  const words = normalizeRequest(text);
  const hop = changeHop.exec(words);
  if (hop) {
    const selected = intent.staticRoutes?.find(item => item.host.toLowerCase() === hop[2] && item.id === Number(hop[1]));
    if (!selected) throw Error(`Chưa có route ${hop[1]} trên ${hop[2]} trong topology hiện tại.`);
    selected.gateway = hop[3];
    return true;
  }
  const target = changeDestination.exec(words);
  if (target) {
    const selected = intent.egressPolicies?.find(item => item.host.toLowerCase() === target[2] && item.id === Number(target[1]));
    if (!selected) throw Error(`Chưa có policy WAN ${target[1]} trên ${target[2]} trong topology hiện tại.`);
    selected.destination = asPrefix(target[3]);
    return true;
  }
  return false;
}

export function editNetworkEgress(intent: NetworkIntent, text: string) {
  if (reviseNetworkEgress(intent, text)) return true;
  const clauses = text.split(/[.!?](?=\s|$)|[;\r\n]+/).map(line => line.trim()).filter(Boolean);
  const additions: Egress = {};
  if (!clauses.length || !clauses.every(line => appendNetworkEgress(additions, line))) return false;
  for (const row of additions.uplinks ?? []) addRow(intent.uplinks ??= [], row);
  for (const row of additions.staticRoutes ?? []) addRow(intent.staticRoutes ??= [], row);
  for (const row of additions.egressPolicies ?? []) addRow(intent.egressPolicies ??= [], row);
  assignNetworkEgressIds(intent);
  return true;
}
