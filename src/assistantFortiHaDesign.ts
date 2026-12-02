import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { foldLocalText, localClauseReader, takeFortiBaselineField } from './assistantLocalClauses.ts';
import { fortiVlanPlanReader } from './assistantFortiVlanPlan.ts';
import { fgcpPriorityDefaults } from './fortigateHa.ts';
import { fgcpSelectedHardware } from './fgcpHardware.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { integerInRange, parseCidr, validHostname } from './validator.ts';

const portLabel = String.raw`(?:[a-z]+\s*\d{1,3}|[a-z]+|\d{1,3})`;
const portPair = String.raw`(${portLabel})\s*(?:\+|va|,|&)\s*(${portLabel})`;
const heartbeatFirst = new RegExp(String.raw`^(?:(?:port|cong)\s+ha\s+(?:la\s+)?|ha\s+(?:dung|su dung)\s+)(?:cong\s+)?${portPair}`, 'i');
const heartbeatLast = new RegExp(String.raw`^(?:(?:cong|port)\s+)?${portPair}\s+lam\s+(?:heartbeat|ha)\b`, 'i');
const wanFirst = new RegExp(String.raw`^(?:port|cong)\s+wan\s+(?:la\s+)?${portPair}`, 'i');
const member = String.raw`(?:(?:[a-z]+\s*)?\d{1,3}|[ab]\b)`;
const memberList = String.raw`${member}(?:\s*[-–]\s*${member})?(?:\s*(?:\+|va|,|&)\s*${member}(?:\s*[-–]\s*${member})?)*`;
const lacpFirst = new RegExp(String.raw`^(?:lacp|lcap)\s+(?:(?:ten|name)\s+)?([a-z0-9_-]+)\s+(?:(?:gom|dung|su dung)\s+)?(?:(?:(\d+)\s+)?members?\s+)?(?:cong\s+)?(${memberList})`, 'id');
const lacpLast = new RegExp(String.raw`^(?:(?:cong|port)\s+)?(${memberList})\s+lam\s+(?:lacp|lcap)\s+(?:(?:ten|name)\s+)?([a-z0-9_-]+)`, 'id');
const networkStart = new RegExp([
  String.raw`\b(?:(?:port|cong)\s+(?:wan|ha)|ha\s+(?:dung|su dung)|(?:lacp|lcap)\s+(?:ten|name))\b`,
  String.raw`\b(?:(?:cong|port)\s+)?${portPair}\s+lam\s+(?:heartbeat|ha)\b`,
  String.raw`\b(?:(?:cong|port)\s+)?${memberList}\s+lam\s+(?:lacp|lcap)\b`,
].join('|'), 'i');

// This grammar consumes the entire network portion. Keep unrelated instructions
// together for the hosted planner instead of silently compiling a partial design.
export function splitFortiHaDesign(first: string) {
  const source = first.normalize('NFC');
  const offset = foldLocalText(source).search(networkStart);
  if (offset < 0) return;
  return { header: source.slice(0, offset).trim(), network: source.slice(offset) };
}

type HaOption = { key: string; value: string | boolean };
type ClauseReader = ReturnType<typeof localClauseReader>;
// A typed, reusable option reader for both a new design and a follow-up edit.
// Shorthand ID is accepted only in HA context after a group name is established.
// Natural-language delegation never supplies missing addresses or observations.
function readHaOption(reader: ClauseReader, groupKnown: boolean): HaOption | undefined {
  const { take } = reader;
  take(/^(?:doi|sua|dat|cap nhat)\b/i);
  let hit: RegExpExecArray | undefined;
  if ((hit = take(/^(?:hostname\s+(?:node\s+)?b|node\s+b|peer\s+hostname)\s*[:=]?\s*(?:thanh\s+|la\s+)?([a-z0-9][a-z0-9-]*)/id,[1]))) return {key:'peerHostname',value:hit[1]};
  if ((hit = take(/^(?:group[- ]id|id\s+ha)\s*[:=]?\s*(?:thanh\s+|la\s+)?(\d+)/i)) ||
      (groupKnown && (hit = take(/^id\s*[:=]?\s*(?:thanh\s+|la\s+)?(\d+)/i)))) return {key:'groupId',value:hit[1]};
  if ((hit = take(/^(?:group[- ]name|ten (?:cum|group)|group(?=\s*(?:la\b|[:=])))\s*[:=]?\s*(?:thanh\s+|la\s+)?([a-z0-9][a-z0-9_.-]*)/id,[1]))) return {key:'groupName',value:hit[1]};
  if ((hit = take(/^(?:lacp(?:[- ]mode)?\s+(?:chay\s+|la\s+|thanh\s+)?|chay\s+)(active|passive)/i))) return {key:'mode',value:hit[1].toLowerCase()};
  if ((hit = take(/^lacp(?:[- ]ha)?[- ]secondary\s*[:=]?\s*(?:la\s+)?(enable|disable|bat|tat)/i))) return {key:'lacpSecondary',value:/enable|bat/i.test(hit[1])?'enable':'disable'};
  if ((hit = take(/^priority\s+(?:node\s+)?([ab])\s*[:=]?\s*(?:thanh\s+|la\s+)?(\d+)/i))) return {key:hit[1].toLowerCase()==='a'?'priorityA':'priorityB',value:hit[2]};
  if ((hit = take(/^heartbeat\s*([12])\s+priority\s*[:=]?\s*(?:thanh\s+|la\s+)?(\d+)/i))) return {key:'heartbeatPriority'+hit[1],value:hit[2]};
  if ((hit = take(/^(?:session[- ]?pickup\s+(enable|disable|bat|tat)|(bat|tat)\s+session[- ]?pickup)/i))) return {key:'sessionPickup',value:/enable|bat/i.test(hit[1]||hit[2])};
  if (take(/^giu\s+nguyen\s+(?:hai\s+)?wan/i)) return {key:'keepWan',value:true};
  // Match entire bounded phrases; never strip unrecognised requirements after them.
  if (take(/^(?:con\s+lai\s+)?(?:cu\s+tao|tu\s+chon|tu\s+quyet\s+dinh|dung\s+mac\s+dinh|tu\s+lam|tiep\s+tuc)(?:\s+(?:chua\s+co\s+toi\s+dien\s+sau|thieu\s+thi\s+de\s+trong|phan\s+thieu\s+toi\s+bo\s+sung\s+sau))?/i) ||
      take(/^(?:chua\s+co\s+toi\s+dien\s+sau|thieu\s+thi\s+de\s+trong)/i)) return {key:'delegate',value:true};
}

// Proposal only, not a reservation or proof of uniqueness. The existing HA
// precheck still requires a unique group ID and VMAC on the actual L2 network.
function suggestedGroupId(hostname: string) {
  let hash = 0;
  for (const char of hostname.toUpperCase()) hash = (hash * 31 + char.charCodeAt(0)) % 255;
  return String(hash + 1);
}
function suggestedPeer(hostname: string) {
  const base = /-A$/i.test(hostname) ? hostname.slice(0, -2) : hostname;
  return base.slice(0, 22).replace(/-+$/, '') + '-B';
}

export function planFortiHaDesign(network: string, replies: readonly (string | Record<string, string>)[], device: DeviceCatalogEntry,
  patch: AssistantWorkspacePatch, existing?: ProjectInput): AssistantPlan | undefined {
  const ask = (question: string): AssistantPlan => ({ workspacePatch: {}, clarifications: [question], assumptions: [], message: '' });
  const portNames = portNameMap(device.ports, false);
  const port = (value: string) => {
    const name = value.toLowerCase().replace(/\s/g, '');
    return portNames.get(name) ?? name;
  };
  let wan: string[] = [], heartbeat: string[] = [], members: string[] = [];
  let aggregate = '', mode = '', secondary = '', peer = '', group = '', groupId = '';
  let priorityA = '', priorityB = '', heartbeatPriority1 = '', heartbeatPriority2 = '', sessionPickup: boolean | undefined;
  let keepWan = false;
  const wanIps = new Map<string, string>();
  const vlanInput = fortiVlanPlanReader();
  const baseline = { ...patch.baseline };
  const options: Record<string,string|boolean> = {};
  let vlanList: ReturnType<typeof vlanInput.build>;
  try {
    for (const clause of [network, ...replies]) {
      if (typeof clause !== 'string') { Object.assign(baseline, clause); continue; }
      const reader = localClauseReader(clause);
      const { take } = reader;
      const supplied = new Map<string,string|boolean>();
      while (reader.rest) {
        const wanPort = !wan.length && take(wanFirst);
        if (wanPort) { wan = [port(wanPort[1]), port(wanPort[2])]; continue; }
        const hb = !heartbeat.length && (take(heartbeatFirst) ?? take(heartbeatLast));
        if (hb) { heartbeat = [port(hb[1]), port(hb[2])]; continue; }
        const lacp = !aggregate && take(lacpFirst, [1]);
        const reversed = !aggregate && !lacp ? take(lacpLast, [2]) : undefined;
        if (lacp || reversed) {
          aggregate = lacp ? lacp[1] : reversed![2];
          const ports = (lacp ? lacp[3] : reversed![1]).replace(/\s*(?:\bva\b|[,&])\s*/gi, '+').replace(/–/g, '-');
          const resolved = resolvePortSelection(ports.replace(/([a-z]+)\s+(\d)/gi, '$1$2'), portNames);
          if (typeof resolved === 'string') return ask(resolved);
          members = resolved.names;
          if (members.length < 2 || (lacp && lacp[2] && Number(lacp[2]) !== members.length)) {
            return ask('Đối chiếu số lượng và danh sách cổng member LACP. Cần từ hai cổng trở lên.');
          }
          continue;
        }
        if (vlanInput.read(reader)) continue;
        const wanAddress = take(/^(port\d+|wan\d+)\s+(?:IP\s+)?([\d.]+\/\d+)/i);
        if (wanAddress) {
          const name = port(wanAddress[1]);
          if (wanIps.has(name)) return ask('Khai báo CIDR WAN trùng. Xác nhận lại địa chỉ của ' + name + '.');
          wanIps.set(name, wanAddress[2]);
          continue;
        }
        if (take(/^(?:(?:voi|cau hinh|ap dung|dung)\s+)*baseline(?:\s+(?:khuyen nghi|mac dinh|FGT-BL-001))?\b/i)) continue;
        const setting = takeFortiBaselineField(reader);
        if (setting) {
          if (supplied.has(setting[0]) && supplied.get(setting[0]) !== setting[1]) return ask('Xác nhận giá trị baseline cần dùng cho ' + setting[0] + '.');
          supplied.set(setting[0], setting[1]);
          baseline[setting[0]] = setting[1];
          continue;
        }
        const option = readHaOption(reader, Boolean(options.groupName));
        if (!option) return;
        if (supplied.has(option.key) && supplied.get(option.key) !== option.value) return ask('Có hai giá trị cho ' + option.key + ' trong cùng lượt. Xác nhận lại.');
        supplied.set(option.key, option.value);
        options[option.key] = option.value;
      }
    }
    if (!heartbeat.length) return;
    vlanList = vlanInput.build(aggregate);
  } catch (error) { return ask(error instanceof Error ? error.message : 'Kiểm tra các thông số VLAN.'); }
  const str = (key: string) => typeof options[key] === 'string' ? String(options[key]) : '';
  peer = str('peerHostname'); group = str('groupName'); groupId = str('groupId');
  mode = str('mode'); secondary = str('lacpSecondary');
  priorityA = str('priorityA'); priorityB = str('priorityB');
  heartbeatPriority1 = str('heartbeatPriority1'); heartbeatPriority2 = str('heartbeatPriority2');
  sessionPickup = typeof options.sessionPickup === 'boolean' ? options.sessionPickup : undefined;
  keepWan = options.keepWan === true;
  const hardware = fgcpSelectedHardware(device, { heartbeat1: heartbeat[0], heartbeat2: heartbeat[1] });
  if (!hardware) return ask('Cần xác nhận hai cổng heartbeat của ' + device.model + ': ' + heartbeat.join(', ') + '.');
  const assigned = [...wan, ...heartbeat, ...members];
  const duplicate = assigned.find((name, i) => assigned.indexOf(name) !== i);
  if (duplicate) return ask(duplicate + ' xuất hiện nhiều lần trong phân bổ WAN, heartbeat hoặc LACP. Xác nhận lại cổng đích trước khi tạo cấu hình.');
  const badPort = [...wan, ...members].find(name => !device.ports.some(p => p.name === name && p.physical && p.cliNameVerified !== false && (!members.includes(name) || p.lacp)));
  if (badPort) return ask('Cổng ' + badPort + ' chưa khớp catalog của ' + device.model + '.');
  if ([...wanIps].some(([name, ip]) => !wan.includes(name) || !parseCidr(ip)) || keepWan && wanIps.size) return ask('Xác nhận lại CIDR trên từng cổng WAN hoặc giữ nguyên cả hai WAN.');
  const vlans = vlanList.map(({ id, name, cidr }) => ({
    vlanId: String(id), name, parent: aggregate, cidr, alias: existing?.vlans.find(row => row.name === name)?.alias ?? '',
  }));
  const hostname = patch.device!.hostname!;
  const oldAggregate = existing?.aggregates.find(row => row.name === aggregate);
  const previous = existing?.deployment?.kind === 'fortigate-ha' ? existing.deployment : undefined;
  // Resolve explicit intent > accepted draft > conservative greenfield proposal.
  // Never allocate WAN IPs or fabricate HA observations. New values are proposals,
  // and the normal hardware, reference and Primary export gates remain in force.
  const chosen: string[] = [];
  peer ||= previous?.peerHostname ?? '';
  group ||= previous?.groupName ?? '';
  groupId ||= previous?.groupId ?? '';
  mode ||= oldAggregate?.mode ?? '';
  secondary ||= previous?.lacpSecondary ?? '';
  if (!existing) {
    if (!peer) { peer = suggestedPeer(hostname); if (peer.toLowerCase() === hostname.toLowerCase()) peer = hostname.slice(0, 22).replace(/-+$/, '') + '-A'; chosen.push('hostname node B ' + peer); }
    if (!group) { group = hostname + '-HA'; chosen.push('group name ' + group); }
    if (!groupId) { groupId = suggestedGroupId(hostname); chosen.push('group ID ' + groupId + ' (chưa đặt chỗ; kiểm tra không trùng trong miền L2)'); }
    if (aggregate && !mode) { mode = 'active'; chosen.push('LACP active'); }
    if (aggregate && !secondary) { secondary = 'disable'; chosen.push('lacp-ha-secondary disable (đề xuất bảo thủ khi chưa rõ switch đối tác, kiểm tra khả năng LAG và failover trước khi nạp)'); }
  }
  const pending = [!peer && 'hostname node B', !group && 'group name', !groupId && 'group ID',
    aggregate && !mode && 'LACP active/passive', aggregate && !secondary && 'LACP secondary enable/disable'].filter(Boolean);
  if (pending.length) return ask('Bản thiết kế đã có từ trước còn thiếu ' + pending.join(', ') + '. Không tự thay đổi định danh HA hiện hữu.');
  if (!validHostname(peer) || peer.toLowerCase() === hostname.toLowerCase() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(group) || !integerInRange(groupId, 0, 1023)) return ask('Kiểm tra hostname node B, group name và group ID HA.');
  if (aggregate && (!['active','passive'].includes(mode) || !['enable','disable'].includes(secondary))) return ask('Kiểm tra mode LACP và LACP secondary.');
  if (!aggregate && options.mode) return ask('Nêu tên aggregate và cổng member cần đặt mode LACP.');
  priorityA ||= previous?.priorityA ?? fgcpPriorityDefaults.a;
  priorityB ||= previous?.priorityB ?? fgcpPriorityDefaults.b;
  heartbeatPriority1 ||= previous?.heartbeatPriority1 ?? String(hardware.priorities[0]);
  heartbeatPriority2 ||= previous?.heartbeatPriority2 ?? String(hardware.priorities[1]);
  sessionPickup ??= previous?.sessionPickup ?? true;
  if (![priorityA, priorityB].every(v => integerInRange(v, 0, 255)) || ![heartbeatPriority1, heartbeatPriority2].every(v => integerInRange(v, 0, 512))) return ask('Kiểm tra priority node và priority heartbeat theo dải hỗ trợ.');
  const vlanDetails = vlans.length > 8 ? [`${vlans.length} VLAN`, vlans[0].name + ' ' + vlans[0].cidr,
    vlans[vlans.length - 1].name + ' ' + vlans[vlans.length - 1].cidr] : vlans.map(v => v.name + ' ' + v.cidr);
  const summary = [hostname + ' · ' + device.product + ' ' + device.version, wan.length && 'WAN ' + wan.join(', '), 'heartbeat ' + heartbeat.join(', '),
    aggregate && 'LACP ' + aggregate + ' (' + members.join(', ') + ')', ...vlanDetails].filter(Boolean).join(' · ');
  const pendingWan = wan.filter(name => !wanIps.has(name) && !existing?.physical.some(p => p.port === name && p.cidr));
  const notes = [
    ...(options.delegate ? ['Các dữ kiện còn thiếu sẽ được bổ sung sau; không tự gán IP, route hoặc trạng thái thiết bị.'] : []),
    'FGCP active/passive, priority A/B ' + priorityA + '/' + priorityB + ', heartbeat priority ' + heartbeatPriority1 + '/' + heartbeatPriority2 + ', session pickup ' + (sessionPickup ? 'bật' : 'tắt') + '.',
    ...(chosen.length ? ['Tự chọn cho bản nháp mới: ' + chosen.join('; ') + '.'] : []),
    ...(keepWan ? ['Giữ nguyên cấu hình IP hai cổng WAN.'] : pendingWan.length ? ['WAN ' + pendingWan.join(', ') + ': chưa có IP/phương thức cấp IP; chỉ ghi nhận cổng dự kiến, không sinh lệnh WAN, route hay policy. Có thể bổ sung sau.'] : []),
  ];
  return {
    workspacePatch: {
      ...patch, baseline, deployment: { kind: 'fortigate-ha', peerHostname: peer, groupName: group, groupId,
        heartbeat1: heartbeat[0], heartbeat2: heartbeat[1], ...(secondary && { lacpSecondary: secondary }), priorityA, priorityB, heartbeatPriority1, heartbeatPriority2, sessionPickup },
      ...(aggregate && { aggregates: [{ name: aggregate, members, mode, cidr: oldAggregate?.cidr ?? '', alias: oldAggregate?.alias ?? '' }] }), vlans,
      physical: [...wanIps].map(([name, cidr]) => ({ port: name, cidr, alias: existing?.physical.find(p => p.port === name)?.alias ?? '' })),
    },
    message: summary + '.\nĐã tạo bản xem trước với các giá trị thiết kế có thể tự chọn. Bạn có thể yêu cầu đổi các giá trị này. Đối chiếu group ID, switch đối tác, Primary và membership trước khi xuất phần interface dùng chung.',
    assumptions: notes,
    clarifications: [],
  };
}

// A short follow-up modifies only a named parameter of the current draft.
// Do not reinterpret an entire prior request or reapply the proposed defaults.
export function planFortiHaEdit(turns: readonly string[], existing: ProjectInput): AssistantPlan | undefined {
  if (turns.length !== 1 || existing.deployment?.kind !== 'fortigate-ha') return;
  const reader = localClauseReader(turns[0]);
  const { take } = reader;
  const deployment: NonNullable<AssistantWorkspacePatch['deployment']> = { kind: 'fortigate-ha' };
  const changed: string[] = [];
  const aggregates: NonNullable<AssistantWorkspacePatch['aggregates']> = [];
  const seen = new Map<string,string|boolean>();
  while (reader.rest) {
    const option = readHaOption(reader, Boolean(deployment.groupName || existing.deployment.groupName));
    if (!option) return;
    const {key,value} = option;
    if (key === 'delegate' || key === 'keepWan') continue;
    if (seen.has(key) && seen.get(key) !== value) return { workspacePatch: {}, assumptions: [], message: '', clarifications: ['Có hai giá trị cho ' + key + '. Xác nhận giá trị cần giữ.'] };
    if (seen.has(key)) continue;
    seen.set(key,value);
    if (key === 'mode') {
      if (existing.aggregates.length !== 1 || typeof value !== 'string') return { workspacePatch: {}, assumptions: [], message: '', clarifications: ['Chỉ rõ tên aggregate cần đổi mode LACP.'] };
      aggregates.push({...existing.aggregates[0],mode:value});
    } else deployment[key] = value;
    changed.push(key + ' = ' + (typeof value === 'boolean' ? (value ? 'enable' : 'disable') : value));
  }
  if (!changed.length) return;
  return { workspacePatch: { deployment, ...(aggregates.length ? {aggregates} : {}) }, message: 'Đã cập nhật bản nháp HA: ' + changed.join('; ') + '. Các thiết lập khác, gồm toàn bộ VLAN và gateway, giữ nguyên; cần đối chiếu lại các điều kiện triển khai.', assumptions: [], clarifications: [] };
}
