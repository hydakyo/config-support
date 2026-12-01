import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { foldLocalText, localClauseReader } from './assistantLocalClauses.ts';
import { fgcpPriorityDefaults } from './fortigateHa.ts';
import { fgcpSelectedHardware } from './fgcpHardware.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { integerInRange, parseCidr, validHostname } from './validator.ts';
import { resolveAssistantDevice } from './assistantIntent.ts';

// This grammar consumes the entire network portion. Keep unrelated instructions
// together for the hosted planner instead of silently compiling a partial design.
export function splitFortiHaDesign(first: string) {
  const offset = first.search(/\b(?:(?:port|cổng)\s+(?:WAN|HA)|LACP\s+(?:tên|ten|name))\b/iu);
  if (offset < 0) return;
  return { header: first.slice(0, offset).trim(), network: first.slice(offset) };
}

// An explicitly named complete new-device request is a job boundary, not a
// reply to an earlier unresolved request for a different SKU. Keep all replies
// after that boundary; never drop earlier requirements for the same target.
export function scopeFortiHaTurns(turns: string[]): string[] {
  for (let i = turns.length - 1; i > 0; i--) {
    const split = splitFortiHaDesign(turns[i]);
    if (!split || !/^(?:tao|cau hinh|baseline)\b/i.test(foldLocalText(split.header)) ||
      !/\bhostname\s*[:=]?\s+[a-z0-9][a-z0-9-]*\b/i.test(split.header)) continue;
    const next = resolveAssistantDevice([split.header]).entry;
    const prior = resolveAssistantDevice(turns.slice(0, i)).entry;
    if (next?.fortios && prior && prior.model !== next.model) return turns.slice(i);
  }
  return turns;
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

export function planFortiHaDesign(network: string, replies: readonly string[], device: DeviceCatalogEntry,
  patch: AssistantWorkspacePatch, existing?: ProjectInput): AssistantPlan | undefined {
  const port = (value: string) => /^\d+$/.test(value) ? 'port' + value : value.toLowerCase().replace(/\s+/g, '');
  const ask = (question: string): AssistantPlan => ({ workspacePatch: {}, clarifications: [question], assumptions: [], message: '' });
  let wan: string[] | undefined, heartbeat: string[] | undefined, members: string[] | undefined;
  let aggregate = '', parent = '', vlanCount = 0, mode = '', secondary = '', peer = '', group = '', groupId = '';
  let priorityA = '', priorityB = '', heartbeatPriority1 = '', heartbeatPriority2 = '', sessionPickup: boolean | undefined;
  let sample: { id: number; cidr: string; from: number; to: number } | undefined;
  let keepWan = false;
  const wanIps = new Map<string, string>(), vlanIps = new Map<number, string>();
  const vlanList: { id: number; name: string }[] = [];
  let problem = '';
  const options: Record<string,string|boolean> = {};
  for (const clause of [network, ...replies]) {
    const reader = localClauseReader(clause);
    const { take } = reader;
    const supplied = new Map<string,string|boolean>();
    while (reader.rest) {
    let hit: RegExpExecArray | undefined;
    if (!wan && (hit = take(/^(?:port|cong)\s+wan\s+(?:la\s+)?((?:port\s*)?\d+)\s*(?:va|,|&)\s*((?:port\s*)?\d+)/i))) {
      wan = [port(hit[1]), port(hit[2])];
    } else if (!heartbeat && (hit = take(/^(?:port|cong)\s+ha\s+(?:la\s+)?(ha\d*|(?:port\s*)?\d+)\s*(?:va|,|&)\s*(ha\d*|(?:port\s*)?\d+)/i))) {
      heartbeat = [port(hit[1]), port(hit[2])];
    } else if (!aggregate && (hit = take(/^lacp\s+(?:(?:ten|name)\s+)?([A-Z0-9_-]+)\s+(?:gom\s+)?(?:(\d+)\s+)?members?\s+(?:port\s*)?(\d+)\s*(-|–|va|&)\s*(?:port\s*)?(\d+)/id, [1]))) {
      aggregate = hit[1];
      const first = Number(hit[3]), last = Number(hit[5]);
      if ((/^[-–]$/.test(hit[4]) && last !== first + 1) || (hit[2] && Number(hit[2]) !== 2)) {
        problem = 'Cần đúng hai cổng member LACP. Đối chiếu số lượng và danh sách cổng.';
      }
      members = [port(hit[3]), port(hit[5])];
    } else if (!parent && (hit = take(/^trong\s+([A-Z0-9_-]+)\s+co\s+(\d+)\s+vlan\b/id, [1]))) {
      parent = hit[1]; vlanCount = Number(hit[2]);
      while ((hit = take(/^(\d{1,4})\s+(?:ten\s+)?([A-Z0-9_-]+)/id, [2]))) vlanList.push({ id: Number(hit[1]), name: hit[2] });
    } else if (!sample && (hit = take(/^(?:voi\s+)?(?:ip\s+(?:range\s+)?)?(?:moi\s+)?vlan[\s,]+(?:vi\s+du\s+)?(?:vlan\s*)?(\d+)\s+(?:la\s+)?([\d.]+\/\d+)\s*[,;]?\s*tuong\s+tu\s+(?:voi\s+)?(?:cac\s+)?vlan\s+(\d+)\s*(?:-|–|den)\s*(\d+)/i))) {
      sample = { id: Number(hit[1]), cidr: hit[2], from: Number(hit[3]), to: Number(hit[4]) };
    }
    else if ((hit = take(/^(port\d+)\s+(?:IP\s+)?([\d.]+\/\d+)/i))) {
      if (wanIps.has(port(hit[1]))) problem = 'Khai báo CIDR WAN trùng. Xác nhận lại địa chỉ của ' + port(hit[1]) + '.';
      wanIps.set(port(hit[1]), hit[2]);
    } else if ((hit = take(/^vlan\s*(\d+)\s+IP\s+([\d.]+\/\d+)/i))) {
      if (vlanIps.has(Number(hit[1]))) problem = 'Khai báo CIDR VLAN trùng. Xác nhận lại địa chỉ VLAN ' + hit[1] + '.';
      vlanIps.set(Number(hit[1]), hit[2]);
    } else {
      const option = readHaOption(reader, Boolean(options.groupName));
      if (!option) return;
      if (supplied.has(option.key) && supplied.get(option.key) !== option.value) return ask('Có hai giá trị cho ' + option.key + ' trong cùng lượt. Xác nhận lại.');
      supplied.set(option.key, option.value);
      options[option.key] = option.value;
    }
    }
  }
  const str = (key: string) => typeof options[key] === 'string' ? String(options[key]) : '';
  peer = str('peerHostname'); group = str('groupName'); groupId = str('groupId');
  mode = str('mode'); secondary = str('lacpSecondary');
  priorityA = str('priorityA'); priorityB = str('priorityB');
  heartbeatPriority1 = str('heartbeatPriority1'); heartbeatPriority2 = str('heartbeatPriority2');
  sessionPickup = typeof options.sessionPickup === 'boolean' ? options.sessionPickup : undefined;
  keepWan = options.keepWan === true;
  if (!wan || !heartbeat || !members || !aggregate || !parent) return;
  if (problem) return ask(problem);
  const hardware = fgcpSelectedHardware(device, { heartbeat1: heartbeat[0], heartbeat2: heartbeat[1] });
  if (!hardware) return ask('Cần xác nhận hai cổng heartbeat của ' + device.model + ': ' + heartbeat.join(', ') + '.');
  const assigned = [...wan, ...heartbeat, ...members];
  const duplicate = assigned.find((name, i) => assigned.indexOf(name) !== i);
  if (duplicate) return ask(duplicate + ' xuất hiện nhiều lần trong phân bổ WAN, heartbeat hoặc LACP. Xác nhận lại cổng đích trước khi tạo cấu hình.');
  if (parent !== aggregate || vlanList.length !== vlanCount || !vlanCount || vlanCount > 64 ||
    new Set(vlanList.map(row => row.id)).size !== vlanCount || new Set(vlanList.map(row => row.name.toLowerCase())).size !== vlanCount) {
    return ask('Kiểm tra tên aggregate, số VLAN và danh sách ID/tên VLAN duy nhất trên ' + aggregate + '.');
  }
  const badPort = [...wan, ...members].find(name => !device.ports.some(p => p.name === name && p.physical && p.cliNameVerified !== false && (!members.includes(name) || p.lacp)));
  if (badPort) return ask('Cổng ' + badPort + ' chưa khớp catalog của ' + device.model + '.');
  if ([...wanIps].some(([name, ip]) => !wan!.includes(name) || !parseCidr(ip)) || keepWan && wanIps.size) return ask('Xác nhận lại CIDR trên từng cổng WAN hoặc giữ nguyên cả hai WAN.');
  if ([...vlanIps].some(([id, ip]) => !vlanList.some(row => row.id === id) || !parseCidr(ip))) return ask('Kiểm tra ID VLAN và địa chỉ host/CIDR của từng VLAN.');
  const addresses = new Map(vlanIps);
  if (sample) {
    const parsed = parseCidr(sample.cidr);
    const anchor = sample;
    const octets = parsed?.address.split('.');
    // Only extrapolate an explicitly requested /24 pattern with the VLAN ID
    // unambiguously in the third octet, and only across enumerated VLANs.
    if (parsed && parsed.mask === '255.255.255.0' && octets && octets[2] === String(anchor.id) &&
      octets.filter(n => n === String(anchor.id)).length === 1 && vlanList.some(row => row.id === anchor.id)) {
      for (const { id } of vlanList) {
        if (!addresses.has(id) && id <= 255 && (id === anchor.id || (id >= anchor.from && id <= anchor.to))) {
          addresses.set(id, [octets[0], octets[1], id, octets[3]].join('.') + '/24');
        }
      }
    }
  }
  const withoutIp = vlanList.filter(row => !addresses.has(row.id));
  if (withoutIp.length) return ask('Cần IP/CIDR gateway cho ' + withoutIp.map(row => row.name).join(', ') + '. Ghi “VLAN <ID> IP <địa chỉ/prefix>” cho từng VLAN cần xác nhận.');
  const vlans = vlanList.map(({ id, name }) => ({
    vlanId: String(id), name, parent, cidr: addresses.get(id)!, alias: existing?.vlans.find(row => row.name === name)?.alias ?? '',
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
    if (!mode) { mode = 'active'; chosen.push('LACP active'); }
    if (!secondary) { secondary = 'disable'; chosen.push('lacp-ha-secondary disable (đề xuất bảo thủ khi chưa rõ switch đối tác; kiểm tra khả năng LAG và failover trước khi nạp)'); }
  }
  const pending = [!peer && 'hostname node B', !group && 'group name', !groupId && 'group ID',
    !mode && 'LACP active/passive', !secondary && 'LACP secondary enable/disable'].filter(Boolean);
  if (pending.length) return ask('Bản thiết kế đã có từ trước còn thiếu ' + pending.join(', ') + '. Không tự thay đổi định danh HA hiện hữu.');
  if (!validHostname(peer) || peer.toLowerCase() === hostname.toLowerCase() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(group) || !integerInRange(groupId, 0, 1023)) return ask('Kiểm tra hostname node B, group name và group ID HA.');
  if (!['active','passive'].includes(mode) || !['enable','disable'].includes(secondary)) return ask('Kiểm tra mode LACP và LACP secondary.');
  priorityA ||= previous?.priorityA ?? fgcpPriorityDefaults.a;
  priorityB ||= previous?.priorityB ?? fgcpPriorityDefaults.b;
  heartbeatPriority1 ||= previous?.heartbeatPriority1 ?? String(hardware.priorities[0]);
  heartbeatPriority2 ||= previous?.heartbeatPriority2 ?? String(hardware.priorities[1]);
  sessionPickup ??= previous?.sessionPickup ?? true;
  if (![priorityA, priorityB].every(v => integerInRange(v, 0, 255)) || ![heartbeatPriority1, heartbeatPriority2].every(v => integerInRange(v, 0, 512))) return ask('Kiểm tra priority node và priority heartbeat theo dải hỗ trợ.');
  const summary = [hostname + ' · ' + device.product + ' ' + device.version, 'WAN ' + wan.join(', '), 'heartbeat ' + heartbeat.join(', '),
    'LACP ' + aggregate + ' (' + members.join(', ') + ')', ...vlans.map(v => v.name + ' ' + v.cidr)].join(' · ');
  const pendingWan = wan.filter(name => !wanIps.has(name) && !existing?.physical.some(p => p.port === name && p.cidr));
  const notes = [
    ...(options.delegate ? ['Các dữ kiện còn thiếu sẽ được bổ sung sau; không tự gán IP, route hoặc trạng thái thiết bị.'] : []),
    'FGCP active/passive, priority A/B ' + priorityA + '/' + priorityB + ', heartbeat priority ' + heartbeatPriority1 + '/' + heartbeatPriority2 + ', session pickup ' + (sessionPickup ? 'bật' : 'tắt') + '.',
    ...(chosen.length ? ['Tự chọn cho bản nháp mới: ' + chosen.join('; ') + '.'] : []),
    ...(keepWan ? ['Giữ nguyên cấu hình IP hai cổng WAN.'] : pendingWan.length ? ['WAN ' + pendingWan.join(', ') + ': chưa có IP/phương thức cấp IP; chỉ ghi nhận cổng dự kiến, không sinh lệnh WAN, route hay policy. Có thể bổ sung sau.'] : []),
  ];
  return {
    workspacePatch: {
      ...patch, deployment: { kind: 'fortigate-ha', peerHostname: peer, groupName: group, groupId,
        heartbeat1: heartbeat[0], heartbeat2: heartbeat[1], lacpSecondary: secondary, priorityA, priorityB, heartbeatPriority1, heartbeatPriority2, sessionPickup },
      aggregates: [{ name: aggregate, members, mode, cidr: oldAggregate?.cidr ?? '', alias: oldAggregate?.alias ?? '' }], vlans,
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
