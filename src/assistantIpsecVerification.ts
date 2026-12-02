import { ipsecConfigTables, ipsecReadbackCommands, ipsecSummaryCommand, readIpsecRib, readIpsecSa,
  type IpsecSaReadback } from './assistantIpsecReadback.ts';
import { resolveTopologyNode } from './assistantTopologyNode.ts';
import { fortiStandaloneIdentityCommands, readFortiStandaloneCapture } from './fortiStandaloneCapture.ts';
import { networkVerificationMaxLength, networkVerificationRevision, readVerificationCapture, readVerificationConfig,
  type FortiReadbackNode } from './assistantVerificationCapture.ts';
import { parseCidr } from './validator.ts';
import type { IpsecPairDraft } from './assistantIpsecPairIntent.ts';
import type { ExportFile } from './model.ts';

type IpsecSideReadback = { hostname: string; serialHash: string; capturedAt: number; sa?: IpsecSaReadback; findings: string[] };
export type IpsecVerificationEvidence = { revision: string; sides: IpsecSideReadback[] };
type Files = { files: readonly ExportFile[]; previewFiles?: readonly ExportFile[] };
export interface IpsecVerification {
  kind: 'ipsec-verification';
  label: string;
  title: string;
  hostname: string;
  commands: readonly string[];
  maxLength: number;
  revision: () => Promise<string>;
  verify: (text: string, previous?: IpsecVerificationEvidence) => Promise<{ summary: string; evidence: IpsecVerificationEvidence }>;
}

const unordered = new Set(['srcintf', 'dstintf', 'srcaddr', 'dstaddr', 'service', 'proposal']);
const entries = (table?: FortiReadbackNode) => [...table?.entries ?? []];
const list = (value: string) => (value.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(token => token.replace(/^['"]|['"]$/g, ''));
const cleanId = (value: string) => /^[a-z0-9_.-]{1,35}$/i.test(value) ? value : 'ngoài mẫu';
const trustedValue = (value: string) => /^(?:[a-z0-9_.\/-]+|"(?:[a-z0-9_.\/-]+)")(?:\s+(?:[a-z0-9_.\/-]+|"(?:[a-z0-9_.\/-]+)"))*$/i.test(value);
const lengthOf = (ip: NonNullable<ReturnType<typeof parseCidr>>) => 32 - Math.log2(ip.last - ip.first + 1);
const ipv4 = (value: number) => [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join('.');
const prefix = (ip: NonNullable<ReturnType<typeof parseCidr>>) => ipv4(ip.first) + '/' + lengthOf(ip);
const unsafeCapture = /(?:^|\n)\s*(?:config vpn ipsec phase1-interface|set\s+(?:psksecret(?:-remote)?|authpasswd|password|passwd|secret|ppk-secret|private-key)\b)|\b(?:SK_[ae][ir]|key\s*=\s*[a-f0-9]{12,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu;

function same(field: string, value: string, want: string) {
  const actual = list(value), expected = list(want);
  if (unordered.has(field)) { actual.sort(); expected.sort(); }
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

function compareTables(expected: Map<string, FortiReadbackNode>, actual: Map<string, FortiReadbackNode>, tunnel: string) {
  const findings: string[] = [];
  for (const [table, intended] of expected) {
    const observed = actual.get(table);
    for (const [id, row] of entries(intended)) {
      const location = `${table} / ${cleanId(id)}`;
      const fields = observed?.entries.get(id)?.fields;
      if (!fields) { findings.push(location + ' · Thiếu đối tượng.'); continue; }
      const scope = ['router static', 'firewall policy'].includes(table) ? [...row.fields, ['status', 'enable'] as const] : [...row.fields];
      const changed = scope.filter(([field, value]) => !same(field, fields.get(field) ?? '', value));
      if (changed.length) findings.push(location + ' · Khác thiết kế ở ' + changed.map(([field, value]) =>
        trustedValue(value) ? `${field} (cần ${value})` : field).join(', ') + '.');
      if (table === 'vpn ipsec phase2-interface' &&
          ['src-addr-type', 'dst-addr-type'].some(field => fields.has(field) && fields.get(field) !== 'subnet')) {
        findings.push(location + ' · Selector đang dùng loại địa chỉ khác subnet.');
      }
      if (table === 'firewall address' && fields.has('type') && fields.get('type') !== 'ipmask') {
        findings.push(location + ' · Đối tượng địa chỉ đang dùng loại khác ipmask.');
      }
      if (table === 'firewall policy') {
        const modifiers = ['internet-service', 'internet-service-src', 'srcaddr-negate', 'dstaddr-negate', 'service-negate'];
        const enabled = modifiers.filter(field => fields.get(field) === 'enable');
        if (enabled.length) findings.push(location + ' · Điều kiện match bổ sung ' + enabled.join(', ') + '.');
      }
    }
  }
  const phase2 = entries(actual.get('vpn ipsec phase2-interface')).filter(([id, row]) =>
    !expected.get('vpn ipsec phase2-interface')?.entries.has(id) && list(row.fields.get('phase1name') ?? '').includes(tunnel));
  if (phase2.length) findings.push('Phase 2 · Có selector ngoài thiết kế ' + phase2.map(([id]) => cleanId(id)).join(', ') + '.');
  const policyFields = actual.get('firewall policy');
  const extraPolicies = entries(policyFields).filter(([id, row]) => !expected.get('firewall policy')?.entries.has(id) &&
    row.fields.get('status') !== 'disable' && ['srcintf', 'dstintf'].some(field =>
      list(row.fields.get(field) ?? '').some(value => value === 'any' || value === tunnel)));
  if (extraPolicies.length) findings.push('Policy · Có mục còn bật liên quan tunnel hoặc interface any. ID ' +
    extraPolicies.slice(0, 8).map(([id]) => cleanId(id)).join(', ') + '.');
  const policyRoutes = entries(actual.get('router policy')).filter(([, row]) => row.fields.get('status') !== 'disable');
  if (policyRoutes.length) findings.push('PBR · Có route theo policy đang bật. Đối chiếu tác động lên luồng VPN.');
  const settings = actual.get('system settings')?.fields;
  if (settings?.get('central-nat') !== 'disable') findings.push('NAT · Cần central-nat disable để kiểm tra theo policy.');
  if (settings?.get('ngfw-mode') !== 'profile-based') findings.push('Policy · Cần chế độ profile-based để đối chiếu theo thiết kế.');
  return findings;
}

export function updateIpsecEvidence(previous: IpsecVerificationEvidence | undefined, revision: string, reading: IpsecSideReadback) {
  const sides = previous?.revision === revision ? previous.sides : [];
  if (sides.some(side => side.hostname !== reading.hostname && side.serialHash === reading.serialHash)) {
    throw Error('Hai hostname trong VPN cùng trả về một serial. Đọc lại trên console riêng của từng thiết bị.');
  }
  const last = sides.find(side => side.hostname === reading.hostname);
  if (last && last.serialHash !== reading.serialHash) {
    reading = { ...reading, findings: ['Định danh thiết bị đã thay đổi từ lần đọc trước. Đối chiếu lại inventory.', ...reading.findings] };
  }
  return { revision, sides: [...sides.filter(side => side.hostname !== reading.hostname), reading] };
}

export function ipsecVerificationSummary(evidence: IpsecVerificationEvidence | undefined, revision: string, hosts: readonly string[]) {
  const groups = evidence?.revision === revision ? evidence.sides : [];
  const order = hosts.map(host => groups.find(row => row.hostname === host));
  const time = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'medium' });
  const checked = order.filter(side => side !== undefined);
  const headline = checked.length < hosts.length ? `Đã đọc ${checked.length}/${hosts.length} đầu của VPN.`
    : checked.every(side => side.findings.length === 0) ? 'Hai bản đọc ghi nhận Child SA 1/1 và các trường đối chiếu khớp thiết kế.'
      : 'Hậu kiểm ghi nhận các điểm cần xử lý ở VPN.';
  const summary = order.map((side, index) => {
    if (!side) return `${hosts[index]} · TBD. Nhắn “Kiểm tra VPN ${hosts[index]}” để lấy nhóm lệnh.`;
    const state = side.sa ? `Child SA ${side.sa.up}/${side.sa.total} · RX ${side.sa.rx} gói, ${side.sa.rxErrors} lỗi · TX ${side.sa.tx} gói, ${side.sa.txErrors} lỗi` : 'Child SA TBD';
    return `${side.hostname} · ${time.format(side.capturedAt)} · ${state}.\n${side.findings.length
      ? side.findings.map(finding => '- ' + finding).join('\n')
      : 'Các trường đối chiếu khớp thiết kế. Kiểm thử đúng chiều khởi tạo và luồng trả về của phiên.'}`;
  });
  return [headline, ...summary].join('\n\n');
}

export function prepareIpsecVerification(draft: IpsecPairDraft | undefined, source: Files | undefined, hostname: string): IpsecVerification | undefined {
  const hosts = draft?.hosts, tunnel = draft?.name;
  if (!draft || !hosts || !tunnel || !source) return;
  const selected = hosts.find(item => item.toLowerCase() === hostname.toLowerCase());
  if (!selected) throw Error(`${hostname} không thuộc cặp VPN đang mở.`);
  const files = [...source.files, ...source.previewFiles ?? []];
  const at = (host: string, file: string) => files.find(item => item.name === `devices/${host}/${file}`)?.text;
  const local = draft.sites.find(site => site.hostname === selected);
  const remote = draft.sites.find(site => hosts.includes(site.hostname) && site.hostname !== selected);
  const cfg = at(selected, '04-vpn.cli');
  if (!local?.wan || !remote?.wan || !remote.lan || !hosts.every(host => at(host, '04-vpn.cli')) || !cfg) return;
  const identity = resolveTopologyNode(local);
  if (!identity.node) throw Error(identity.question);
  const wan = parseCidr(local.wan.cidr), peer = parseCidr(remote.wan.cidr), lan = parseCidr(remote.lan.cidr);
  if (!wan || !peer || !lan) throw Error('Cần bản thiết kế VPN có IP WAN và LAN đã kiểm tra.');
  const wanPort = identity.device.ports.find(port => port.name.toLowerCase() === local.wan!.port.toLowerCase())?.name;
  if (!wanPort) throw Error('Cần cổng WAN đã được đối chiếu theo model.');
  const underlay = at(selected, '03-underlay.cli');
  const expected = readVerificationConfig((cfg + '\n' + (underlay ?? '')).split(/\r?\n/), true);
  if (!expected.get('vpn ipsec phase2-interface')?.entries.has(tunnel + '-P2')) throw Error('Cần CLI của đúng tunnel trong bản thiết kế.');
  const identityCommands = fortiStandaloneIdentityCommands(identity.device.hardwareRevision);
  const commands = ipsecReadbackCommands(peer.address, lan.address, identity.device.hardwareRevision);
  const parts = hosts.map(host => [
    draft.sites.find(site => site.hostname === host), at(host, '02-interfaces.cli'), at(host, '03-underlay.cli'), at(host, '04-vpn.cli'),
  ]);
  const revision = () => networkVerificationRevision(hosts.join('/'), tunnel, JSON.stringify(parts));
  return {
    kind: 'ipsec-verification', hostname: selected, title: `Lệnh đọc VPN ${tunnel} · ${selected}`,
    label: `Kết quả VPN ${tunnel} · ${selected}`, commands, maxLength: networkVerificationMaxLength,
    revision,
    async verify(text, previous) {
      if (unsafeCapture.test(text)) throw Error('Transcript có bảng Phase 1 hoặc trường khóa. Chỉ dán nhóm lệnh đọc VPN đang hiển thị.');
      const { sections } = readVerificationCapture(text, selected, commands, [ipsecSummaryCommand]);
      const identification = [...sections.slice(0, identityCommands.length).flatMap(section => [section.prompt, ...section.body]),
        sections[identityCommands.length].prompt].join('\n');
      const check = readFortiStandaloneCapture(identification, { ...identity.device, hostname: selected }, networkVerificationMaxLength, 'show');
      if ('error' in check) throw Error(check.error);
      if (!check.identity) throw Error('Thiếu định danh FortiGate từ get system status.');
      const sa = readIpsecSa(sections[identityCommands.length].body, tunnel);
      const tables = new Map<string, FortiReadbackNode>();
      for (const [index, table] of ipsecConfigTables.entries()) {
        const read = readVerificationConfig(sections[identityCommands.length + 1 + index].body);
        if (read.size !== 1 || !read.has(table)) throw Error('Kết quả đọc cần đúng bảng ' + table + '.');
        tables.set(table, read.get(table)!);
      }
      const peerRib = readIpsecRib(sections.at(-2)!.body, peer.address);
      const remoteRib = readIpsecRib(sections.at(-1)!.body, lan.address);
      const findings: string[] = [];
      const peerOk = underlay
        ? peerRib.kind === 'gateway' && peerRib.prefix === peer.address + '/32' &&
          peerRib.port === wanPort && peerRib.via === local.wan!.gateway && peerRib.protocol === 'static' && peerRib.distance === 10
        : peerRib.kind === 'connected' && peerRib.prefix === prefix(wan) && peerRib.port === wanPort && peerRib.protocol === 'connected';
      if (!peerOk) findings.push(`Đường tới peer ${peer.address} · Cần route qua ${wanPort}${local.wan!.gateway && underlay ? ' với next-hop ' + local.wan!.gateway : ''}.` +
        ('port' in peerRib ? ` RIB chọn ${peerRib.prefix} qua ${peerRib.port}${peerRib.via ? ' (' + peerRib.via + ')' : ''}.`
          : peerRib.kind === 'missing' ? ' RIB báo thiếu route.' : ' Đường đang chọn là TBD.'));
      if (!sa) findings.push(`Tunnel ${tunnel} · Summary chưa có dòng định danh. Đối chiếu tên Phase 1 và trạng thái IKE trên hai đầu.`);
      else if (sa.peer !== peer.address) findings.push(`Peer trong summary là ${sa.peer}. Thiết kế dùng ${peer.address}.`);
      if (sa && (sa.up !== 1 || sa.total !== 1)) findings.push('Child SA · Cần 1/1 selector. Kiểm tra IKE, đường tới peer và proposal/selector hai đầu.');
      if (remoteRib.kind === 'blackhole' && remoteRib.prefix === prefix(lan)) {
        findings.push(`RIB chọn Null cho ${prefix(lan)} với distance ${remoteRib.distance}. Kiểm tra Child SA và route hoạt động qua tunnel.`);
      } else if (!('port' in remoteRib) || !['tunnel', 'connected'].includes(remoteRib.kind) ||
          remoteRib.prefix !== prefix(lan) || remoteRib.port !== tunnel || remoteRib.protocol !== 'static' || remoteRib.distance !== 10 ||
          (remoteRib.kind === 'tunnel' && remoteRib.via !== peer.address)) {
        findings.push(`Đường tới LAN ${prefix(lan)} · Cần route qua ${tunnel}.` +
          ('port' in remoteRib ? ` RIB chọn ${remoteRib.prefix} qua ${remoteRib.port}.`
            : remoteRib.kind === 'missing' ? ' RIB báo thiếu route.' : ' Đường đang chọn là TBD.'));
      }
      findings.push(...compareTables(expected, tables, tunnel));
      const fingerprint = await networkVerificationRevision('ipsec-device', check.identity.sourceSerial, '');
      const current = await revision();
      const evidence = updateIpsecEvidence(previous, current, { hostname: selected, serialHash: fingerprint,
        capturedAt: Date.now(), sa, findings });
      return { summary: ipsecVerificationSummary(evidence, current, hosts), evidence };
    },
  };
}
