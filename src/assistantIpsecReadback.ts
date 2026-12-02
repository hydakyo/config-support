import { fortiStandaloneIdentityCommands } from './fortiStandaloneCapture.ts';
import { network } from './assistantFortiServices.ts';
import { isUnicastIpv4 } from './validator.ts';

export const ipsecSummaryCommand = 'get vpn ipsec tunnel summary';
export const ipsecConfigTables = ['vpn ipsec phase2-interface', 'router static', 'router policy', 'firewall address',
  'firewall policy', 'system settings'] as const;

export function ipsecReadbackCommands(peer: string, remoteLan: string, revision?: string) {
  return [...fortiStandaloneIdentityCommands(revision), ipsecSummaryCommand,
    ...ipsecConfigTables.map(table => (table === 'firewall address' ? 'show ' : 'show full-configuration ') + table),
    'get router info routing-table details ' + peer, 'get router info routing-table details ' + remoteLan];
}

const ipv4 = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const portName = '[a-z0-9][a-z0-9_.-]{0,34}';
const summaryRow = new RegExp(String.raw`^(?:'([^']+)'|"([^"]+)"|(\S+))\s+(${ipv4}):\d+\s+selectors\s*\(total,up\):\s*(\d{1,6})/(\d{1,6})\s+rx\s*\(pkt,err\):\s*(\d{1,20})/(\d{1,20})\s+tx\s*\(pkt,err\):\s*(\d{1,20})/(\d{1,20})(?:\s.*)?$`, 'i');
export type IpsecSaReadback = { peer: string; total: number; up: number; rx: string; rxErrors: string; tx: string; txErrors: string };

export function readIpsecSa(lines: readonly string[], tunnel: string): IpsecSaReadback | undefined {
  const prefix = tunnel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^['"]?${prefix}['"]?(?:\\s|$)`, 'i');
  const named = lines.filter(line => pattern.test(line.trim()));
  if (!named.length) return;
  if (named.length !== 1) throw Error('Kết quả summary lặp tên tunnel. Đọc lại đúng một nhóm lệnh.');
  const row = summaryRow.exec(named[0].trim());
  if (!row || !isUnicastIpv4(row[4]) || Number(row[6]) > Number(row[5])) throw Error('Dòng summary của tunnel chưa đọc được đầy đủ.');
  return { peer: row[4], total: Number(row[5]), up: Number(row[6]), rx: row[7], rxErrors: row[8], tx: row[9], txErrors: row[10] };
}

type RouteCandidate = { prefix: string; distance?: number; protocol?: string; best: boolean; paths: string[] };
type RibRoute = { kind: 'missing' | 'unknown' } |
  { kind: 'connected' | 'gateway' | 'tunnel' | 'blackhole'; prefix: string; port: string; protocol: string; distance: number; via?: string };

const connected = new RegExp(String.raw`^(?:is )?directly connected,\s*(${portName})(?:,.*)?$`, 'i');
const tunnelPath = new RegExp(String.raw`^via\s+(${portName})\s+tunnel\s+(${ipv4})(?:\s+vrf 0)?(?:,.*)?$`, 'i');
const gatewayPath = new RegExp(String.raw`^(?:vrf 0 )?(?:via )?(${ipv4})(?:,|\s)\s*(?:via )?(${portName})(?:,.*)?$`, 'i');

// One active RIB choice for the queried IPv4. FortiOS can print inactive and
// fallback candidates before the best entry.
export function readIpsecRib(lines: readonly string[], query: string): RibRoute {
  const headings = lines.filter(line => /^Routing table for VRF=/i.test(line));
  if (headings.some(line => !/^Routing table for VRF=0$/i.test(line))) return { kind: 'unknown' };
  if (lines.some(line => /^(?:%\s*)?network not in table[.!]?$/i.test(line))) {
    return lines.some(line => /^Routing entry for /i.test(line)) ? { kind: 'unknown' } : { kind: 'missing' };
  }
  if (!headings.length) return { kind: 'unknown' };
  const candidates: RouteCandidate[] = [];
  let current: RouteCandidate | undefined;
  for (const line of lines) {
    const entry = /^Routing entry for (\S+)$/i.exec(line);
    if (entry) {
      current = { prefix: entry[1], best: false, paths: [] };
      candidates.push(current);
    } else if (current) {
      const protocol = /^Known via "([a-z0-9_-]+)", distance (\d{1,3}), metric \d+(?:, best)?(?:,.*)?$/i.exec(line);
      if (protocol) {
        if (current.protocol) return { kind: 'unknown' };
        current.protocol = protocol[1].toLowerCase();
        current.distance = Number(protocol[2]);
        current.best = /, best(?:,|$)/i.test(line);
      } else if (/^\*/.test(line)) current.paths.push(line.slice(1).trim());
    }
  }
  const best = candidates.filter(candidate => candidate.best || candidate.paths.length);
  if (best.length !== 1 || best[0].paths.length !== 1 || !best[0].protocol || best[0].distance === undefined) return { kind: 'unknown' };
  const selected = best[0];
  const block = network(selected.prefix), ip = network(query + '/32');
  const path = selected.paths[0];
  if (!block || !ip || ip.first < block.first || ip.last > block.last || /\b(?:inactive|recursive)\b/i.test(path)) return { kind: 'unknown' };
  const base = { prefix: selected.prefix, protocol: selected.protocol!, distance: selected.distance! };
  const direct = connected.exec(path);
  if (direct) return { ...base, kind: /^null(?:0)?$/i.test(direct[1]) ? 'blackhole' : 'connected', port: direct[1] };
  const tunnel = tunnelPath.exec(path);
  if (tunnel && isUnicastIpv4(tunnel[2])) return { ...base, kind: 'tunnel', port: tunnel[1], via: tunnel[2] };
  const gateway = gatewayPath.exec(path);
  if (gateway && isUnicastIpv4(gateway[1])) return { ...base, kind: 'gateway', port: gateway[2], via: gateway[1] };
  return { kind: 'unknown' };
}
