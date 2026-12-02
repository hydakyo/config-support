import type { DeviceCatalogEntry } from './model.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { integerInRange } from './validator.ts';

export interface CatalystPort {
  mode: 'access' | 'trunk';
  access?: string;
  native?: string;
  allowed?: string;
  group?: string;
  lacp?: 'active' | 'passive';
  nonegotiate?: true;
}

export function catalystInterfaceResolver(device: DeviceCatalogEntry) {
  const names = portNameMap(device.ports);
  return (value: string) => {
    const logical = /^(?:po(?:rt-channel)?|vl(?:an)?)(\d+)(?![\s\S])/i.exec(value);
    if (logical && integerInRange(logical[1], 1, 4094)) {
      return (/^po/i.test(value) ? 'Port-channel' : 'Vlan') + logical[1];
    }
    const resolved = resolvePortSelection(value, names, device.os);
    return typeof resolved !== 'string' && resolved.names.length === 1 ? resolved.names[0] : undefined;
  };
}

export function catalystVlanSet(value: string | undefined) {
  if (!value || /[\r\n]/.test(value)) return;
  const text = value.toLowerCase().replace(/[ \t]+/g, '');
  if (text === 'all') return { cli: 'all', includes: (id: number) => id >= 1 && id <= 4094 };
  if (text === 'none') return { cli: 'none', includes: () => false };
  const ranges: [number, number][] = [];
  for (const part of text.split(',')) {
    const match = /^(\d{1,4})(?:-(\d{1,4}))?$(?![\s\S])/.exec(part);
    if (!match || !integerInRange(match[1], 1, 4094) || !integerInRange(match[2] ?? match[1], 1, 4094)) return;
    const first = Number(match[1]), last = Number(match[2] ?? match[1]);
    if (first > last || ranges.length >= 4094) return;
    ranges.push([first, last]);
  }
  const merged: [number, number][] = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1);
    if (previous && start <= previous[1] + 1) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  const cli = merged.length === 1 && merged[0][0] === 1 && merged[0][1] === 4094 ? 'all' :
    merged.map(([start, end]) => start === end ? String(start) : `${start}-${end}`).join(',');
  return { cli, includes: (id: number) => merged.some(([start, end]) => start <= id && id <= end) };
}

type InterfaceResolver = ReturnType<typeof catalystInterfaceResolver>;

export function readCatalystDesign(cli: string, resolve: InterfaceResolver) {
  const vlans = new Map<string, string>(), ports = new Map<string, CatalystPort>(), svis = new Map<string, string>();
  let vlan: string | undefined, port: string | undefined, fields: Partial<CatalystPort> = {};
  function closePort() {
    if (port && !port.startsWith('Vlan')) {
      if (!fields.mode || ports.has(port)) throw Error('CLI Catalyst chưa có mode hoặc lặp interface đã chọn.');
      ports.set(port, { ...fields, mode: fields.mode });
    }
    port = undefined;
    fields = {};
    vlan = undefined;
  }
  for (const raw of cli.split(/\r?\n/)) {
    const line = raw.trim();
    const vlanLine = /^vlan (\d+)$/.exec(line), iface = /^interface (\S+)$/.exec(line);
    if (vlanLine || iface || line === 'exit' || line === 'end') closePort();
    if (vlanLine) vlan = vlanLine[1];
    if (iface) {
      port = resolve(iface[1]);
      if (!port) throw Error('CLI interfaces chứa cổng ngoài phạm vi Catalyst đã chọn.');
    }
    const name = vlan ? /^name (\S+)$/.exec(line)?.[1] : undefined;
    if (vlan && name) vlans.set(vlan, name);
    if (!port) continue;
    const address = port.startsWith('Vlan') ? /^ip address (\S+) \S+$/.exec(line)?.[1] : undefined;
    if (address) svis.set(port, address);
    const mode = /^switchport mode (access|trunk)$/.exec(line)?.[1];
    if (mode === 'access' || mode === 'trunk') fields.mode = mode;
    if (line === 'switchport nonegotiate') fields.nonegotiate = true;
    const access = /^switchport access vlan (\d+)$/.exec(line)?.[1];
    const native = /^switchport trunk native vlan (\d+)$/.exec(line)?.[1];
    const allowed = /^switchport trunk allowed vlan (.+)$/.exec(line)?.[1];
    if (access) fields.access = access;
    if (native) fields.native = native;
    if (allowed) fields.allowed = catalystVlanSet(allowed)?.cli;
    const channel = /^channel-group (\d+) mode (active|passive)$/.exec(line);
    if (channel) { fields.group = channel[1]; fields.lacp = channel[2] as CatalystPort['lacp']; }
  }
  closePort();
  if (!vlans.size || !ports.size || [...ports.values()].some(row => row.mode === 'access' ? !row.access : !row.native || !row.allowed)) {
    throw Error('Cần cấu hình VLAN và interface access hoặc trunk đã kiểm tra trong topology.');
  }
  return { vlans, ports, svis };
}

export function readCatalystVlans(lines: readonly string[]) {
  if (!lines.some(line => /^VLAN Name +Status +Ports$/i.test(line))) throw Error('Cần bảng show vlan brief đầy đủ.');
  const vlans = new Map<string, { name: string; active: boolean }>();
  for (const line of lines) {
    const row = /^(\d+) (.+?) (active|act\/unsup|suspended|shutdown)(?:\s|$)/i.exec(line);
    if (row) {
      if (vlans.has(row[1])) throw Error('Bảng VLAN có ID bị lặp.');
      vlans.set(row[1], { name: row[2], active: row[3].toLowerCase() === 'active' });
    }
  }
  return vlans;
}

export function readCatalystSwitchports(lines: readonly string[], resolve: InterfaceResolver) {
  const ports = new Map<string, Map<string, string>>();
  let fields: Map<string, string> | undefined, last: string | undefined;
  for (const line of lines) {
    const name = /^Name: (\S+)/i.exec(line)?.[1];
    if (name) {
      const port = resolve(name);
      fields = undefined;
      last = undefined;
      if (port) {
        if (ports.has(port)) throw Error('Kết quả switchport chứa cổng lặp.');
        fields = new Map();
        ports.set(port, fields);
      }
    } else if (fields) {
      const entry = /^([^:]+):\s*(.*)$/.exec(line);
      if (entry) {
        last = entry[1].toLowerCase();
        if (fields.has(last)) throw Error('Kết quả switchport lặp trường trong cùng cổng.');
        fields.set(last, entry[2]);
      } else if (last === 'trunking vlans enabled' && /^[\d, -]+$/.test(line)) {
        const previous = fields.get(last)!;
        fields.set(last, previous + (previous.endsWith(',') ? '' : ',') + line);
      }
    }
  }
  return ports;
}

type Channel = { flags: string; protocol: string; members: Map<string, string> };
export function readCatalystChannels(lines: readonly string[], resolve: InterfaceResolver) {
  const counts = lines.flatMap(line => /^Number of channel-groups in use:\s*(\d+)$/i.exec(line)?.[1] ?? []);
  const groups = new Map<string, Channel>();
  const used = new Set<string>();
  let current: Channel | undefined;
  for (const line of lines) {
    const row = /^(\d+) Po(\d+)\(([a-z]+)\) (\S+)(?: (.+))?$/i.exec(line);
    let members = /^[a-z]+\d+(?:\/\d+)+/i.test(line) ? line : '';
    if (row) {
      const id = row[1];
      if (groups.has(id) || id !== row[2]) throw Error('Kết quả EtherChannel lặp nhóm hoặc số Port-channel không khớp.');
      current = { flags: row[3], protocol: row[4], members: new Map() };
      groups.set(id, current);
      members = row[5] ?? '';
    }
    if (current && members) for (const token of members.split(/\s+/)) {
      const match = /^([a-z][\w/.-]+)\(([a-z]+)\)$/i.exec(token);
      if (!match) throw Error('Kết quả EtherChannel thiếu trạng thái cổng thành viên.');
      const [, name, flags] = match;
      const port = resolve(name) ?? name;
      if (used.has(port)) throw Error('Kết quả EtherChannel lặp cổng thành viên.');
      used.add(port);
      current.members.set(port, flags);
    }
  }
  if (counts.length !== 1 || Number(counts[0]) !== groups.size) throw Error('Cần bảng show etherchannel summary đầy đủ.');
  return groups;
}

export function readCatalystLacp(lines: readonly string[], resolve: InterfaceResolver) {
  const roles = new Map<string, 'active' | 'passive'>();
  let group: string | undefined;
  for (const line of lines) {
    const section = /^Channel group\s+(\d+)\b/i.exec(line)?.[1];
    if (section) { group = section; continue; }
    const entry = group && /^([a-z][\w/.-]+)\s+([SFAP]+)\s+\S+/i.exec(line);
    if (!entry) continue;
    const name = resolve(entry[1]);
    const flags = entry[2].toUpperCase(), active = flags.includes('A'), passive = flags.includes('P');
    if (name && active !== passive) {
      const id = `${group}/${name}`;
      if (roles.has(id)) throw Error('Kết quả LACP chứa cổng lặp trong nhóm.');
      roles.set(id, active ? 'active' : 'passive');
    }
  }
  return roles;
}

export function readCatalystSvis(lines: readonly string[]) {
  if (!lines.some(line => /^Interface IP-Address OK\? Method Status Protocol$/i.test(line))) throw Error('Cần bảng show ip interface brief đầy đủ.');
  const svis = new Map<string, { address: string; status: string }>();
  for (const line of lines) {
    const match = /^Vlan(\d+) (\S+) \S+ \S+ (.+) \S+$/i.exec(line);
    if (match) {
      const name = 'Vlan' + match[1];
      if (svis.has(name)) throw Error('Kết quả IP interface lặp SVI.');
      svis.set(name, { address: match[2], status: match[3] });
    }
  }
  return svis;
}
