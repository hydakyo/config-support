import type { FortiReadbackNode } from './assistantVerificationCapture.ts';
import type { ExportFile } from './model.ts';
import { integerInRange, isOnLinkNextHop, isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

const fields = {
  'route-next-hop': { table: 'router static', field: 'gateway' },
  'wan-next-hop': { table: 'system sdwan', section: 'members', field: 'gateway' },
  'wan-probes': { table: 'system sdwan', section: 'health-check', field: 'server' },
  'wan-order': { table: 'system sdwan', section: 'service', field: 'priority-members' },
  'policy-nat': { table: 'firewall policy', field: 'nat' },
  'policy-log': { table: 'firewall policy', field: 'logtraffic' },
} as const satisfies Record<string, { table: string; section?: string; field: string }>;

type RepairKind = keyof typeof fields;
type RepairValue = { kind: RepairKind; id: string; before: string };
type ConfigTables = ReadonlyMap<string, FortiReadbackNode>;

export interface ReadbackDifference {
  path: readonly string[];
  field: string;
  observed?: string;
}

export interface NetworkRepairSnapshot {
  hostname: string;
  serial: string;
  designRevision: string;
  capturedAt: number;
  changes: RepairValue[];
  blocked: number;
}

export interface NetworkRepairPackage {
  hostname: string;
  summary: string;
  files: ExportFile[];
}

function location(kind: RepairKind) {
  const spec = fields[kind];
  return { ...spec, section: 'section' in spec ? spec.section : undefined };
}

function object(config: ConfigTables, kind: RepairKind, id: string) {
  const { table, section } = location(kind);
  const block = config.get(table);
  return (section ? block?.tables.get(section) : block)?.entries.get(id);
}

function interfaceAddress(config: ConfigTables, port: string | undefined) {
  if (!port) return;
  const name = port.replace(/^"([^"]+)"$/, '$1');
  const [ip, mask, extra] = config.get('system interface')?.entries.get(name)?.fields.get('ip')?.split(/\s+/) ?? [];
  if (!ip || !mask || extra) return;
  const octets = mask.split('.');
  if (octets.length !== 4 || !octets.every(part => integerInRange(part, 0, 255))) return;
  const bits = octets.map(part => Number(part).toString(2).padStart(8, '0')).join('');
  if (!/^1+0*$/.test(bits)) return;
  return parseCidr(`${ip}/${bits.replace(/0/g, '').length}`);
}

function validateDelta(config: ConfigTables, kind: RepairKind, id: string, before: string) {
  if (typeof id !== 'string' || typeof before !== 'string' || /[\r\n]/.test(before) ||
      !(kind === 'wan-probes' ? /^[a-z0-9][a-z0-9_.-]{0,30}(?![\s\S])/i.test(id) : integerInRange(id, 1, 65535))) return;
  const row = object(config, kind, id);
  const after = row?.fields.get(fields[kind].field);
  if (!row || !after) return;
  let original = before.trim(), planned = after.trim();
  if (kind === 'route-next-hop' || kind === 'wan-next-hop') {
    const local = interfaceAddress(config, row.fields.get(kind === 'route-next-hop' ? 'device' : 'interface'));
    if (!local || !isOnLinkNextHop(local, original) || !isOnLinkNextHop(local, planned)) return;
  } else if (kind === 'wan-order') {
    const previous = original.split(/[ \t]+/), target = planned.split(/[ \t]+/);
    if (previous.length !== 2 || target.length !== 2 || target[0] === target[1] ||
        !previous.every(number => integerInRange(number, 1, 65535)) || [...previous].sort().join() !== [...target].sort().join()) return;
    original = previous.join(' ');
    planned = target.join(' ');
  } else if (kind === 'wan-probes') {
    const probes = (value: string) => value.split(/[ \t]+/).map(ip => ip.replace(/^"([\d.]+)"$/, '$1'));
    const previous = probes(original), target = probes(planned);
    if ([previous, target].some(list => list.length > 2 || new Set(list).size !== list.length || !list.every(isUnicastIpv4))) return;
    original = previous.map(ip => `"${ip}"`).join(' ');
    planned = target.map(ip => `"${ip}"`).join(' ');
  } else if (kind === 'policy-nat') {
    if (row.fields.get('action') !== 'accept' || ![original, planned].every(value => ['enable', 'disable'].includes(value))) return;
  } else if (![original, planned].every(value => ['all', 'utm', 'disable'].includes(value))) return;
  if (original !== planned) return { kind, id, before: original, after: planned };
}

export function captureRepairSnapshot(identity: Pick<NetworkRepairSnapshot, 'hostname' | 'serial' | 'designRevision'>,
  expected: ConfigTables, actual: ConfigTables, differences: readonly ReadbackDifference[], otherFindings: number): NetworkRepairSnapshot {
  const changes: RepairValue[] = [];
  let blocked = otherFindings;
  for (const diff of differences) {
    const kind = (Object.keys(fields) as RepairKind[]).find(key => {
      const { table, section, field } = location(key);
      return diff.path[0] === table && diff.path.length === (section ? 3 : 2) && (!section || diff.path[1] === section) && diff.field === field;
    });
    const id = diff.path.at(-1)!;
    // Enabling policy NAT must use the observed interface address mode rather than a dormant IP pool.
    const natVerified = kind !== 'policy-nat' || object(actual, kind, id)?.fields.get('ippool') === 'disable';
    const delta = kind && natVerified && diff.observed !== undefined ? validateDelta(expected, kind, id, diff.observed) : undefined;
    if (delta) changes.push({ kind: delta.kind, id: delta.id, before: delta.before });
    else blocked++;
  }
  return { ...identity, capturedAt: Date.now(), changes, blocked };
}

export function describeRepairScope(snapshot: NetworkRepairSnapshot) {
  if (snapshot.blocked) return `Gói sửa đang chờ rà ${snapshot.blocked} mục ngoài phạm vi lệnh sửa có thể đối chiếu.`;
  if (snapshot.changes.length) return `Có ${snapshot.changes.length} trường đủ dữ liệu để tạo gói sửa và rollback. Nhắn “Tạo CLI sửa phần lệch vừa đọc”.`;
  return 'Các trường cấu hình trong phạm vi đã khớp thiết kế.';
}

type ValidatedDelta = NonNullable<ReturnType<typeof validateDelta>>;

function makeCli(changes: readonly ValidatedDelta[], rollback: boolean) {
  const groups = new Map<string, Map<string, Map<string, string[]>>>();
  for (const change of rollback ? changes.toReversed() : changes) {
    const { table, section = '', field } = location(change.kind);
    const sections = groups.get(table) ?? new Map();
    groups.set(table, sections);
    const objects = sections.get(section) ?? new Map();
    sections.set(section, objects);
    const lines = objects.get(change.id) ?? [];
    objects.set(change.id, lines);
    lines.push(`set ${field} ${rollback ? change.before : change.after}`);
  }
  const cli: string[] = [];
  for (const [table, sections] of groups) {
    cli.push(`config ${table}`);
    for (const [section, objects] of sections) {
      const indent = section ? '        ' : '    ';
      if (section) cli.push(`    config ${section}`);
      for (const [id, lines] of objects) {
        cli.push(`${indent}edit ${section === 'health-check' ? '"' + id + '"' : id}`, ...lines.map(line => `${indent}    ${line}`), `${indent}next`);
      }
      if (section) cli.push('    end');
    }
    cli.push('end', '');
  }
  return cli.join('\n');
}

export function networkRepairPackage(expected: ConfigTables, snapshot: NetworkRepairSnapshot, hostname: string,
  designRevision: string, consoleCommands: readonly string[], cluster?: readonly string[]): NetworkRepairPackage {
  if (snapshot.hostname !== hostname || !validHostname(snapshot.hostname) || snapshot.designRevision !== designRevision ||
      !/^[A-Z0-9]{16}(?![\s\S])/.test(snapshot.serial) || !Number.isFinite(snapshot.capturedAt)) throw Error('Cần hậu kiểm lại đúng firewall và phiên bản thiết kế đang mở.');
  if (snapshot.blocked || !Array.isArray(snapshot.changes) || !snapshot.changes.length) throw Error(describeRepairScope(snapshot));
  const changes: ValidatedDelta[] = [];
  const used = new Set<string>();
  for (const change of snapshot.changes) {
    if (!change || !Object.hasOwn(fields, change.kind)) throw Error('Dữ kiện sửa đã lưu cần được đối chiếu lại.');
    const delta = validateDelta(expected, change.kind, change.id, change.before);
    const key = `${change.kind}/${change.id}`;
    if (!delta || used.has(key)) throw Error('Dữ kiện sửa đã lưu cần được đối chiếu lại.');
    used.add(key);
    changes.push(delta);
  }
  const order = Object.keys(fields);
  changes.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const summary = `Gói sửa ${hostname} · ${changes.length} trường · thiết kế ${designRevision.slice(0, 12)}.`;
  const rows = changes.map(change => {
    const { table, section, field } = location(change.kind);
    return `| ${[table, section, change.id, field].filter(Boolean).join(' / ')} | ${change.before} | ${change.after} |`;
  });
  return { hostname, summary, files: [
    { name: '01-sua-lech.cli', title: 'CLI sửa phần lệch', detail: 'Đối chiếu cột Trước trước khi nạp trên đúng console.', text: makeCli(changes, false) },
    { name: '02-rollback.cli', title: 'CLI khôi phục giá trị đã đọc', detail: 'Chỉ dùng khi cần khôi phục các trường đã sửa trong gói.', text: makeCli(changes, true) },
    { name: '00-doi-chieu-truoc-khi-nap.txt', title: 'Lệnh kiểm tra trước khi nạp', text: consoleCommands.join('\n') + '\n' },
    { name: 'review.md', title: 'Phạm vi và giá trị trước, sau', text: [
      '# ' + summary, '', `Console ${hostname} · serial ${snapshot.serial} · dữ liệu đọc lúc ${new Date(snapshot.capturedAt).toISOString()}.`,
      ...(cluster ? [`Cụm ${cluster.join('/')}. Đối chiếu Primary và trạng thái in-sync trước khi nạp.`] : []),
      '', '| Trường | Trước | Thiết kế |', '| --- | --- | --- |', ...rows, '',
      'Sao lưu và đọc lại nhóm lệnh kiểm tra. Đối chiếu serial, bản thiết kế và các giá trị ở cột Trước với console.',
      'Sau khi nạp, chạy lại hậu kiểm. Nếu cần khôi phục, đối chiếu các trường đã sửa và dùng tệp rollback trên cùng mục tiêu.',
    ].join('\n') },
  ] };
}
