import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { localClauseReader } from './assistantLocalClauses.ts';
import { fgcpPriorityDefaults } from './fortigateHa.ts';
import { fgcpSelectedHardware } from './fgcpHardware.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';
import { parseCidr } from './validator.ts';

// This grammar consumes the entire network portion. Keep unrelated instructions
// together for the hosted planner instead of silently compiling a partial design.
export function splitFortiHaDesign(first: string) {
  const offset = first.search(/\b(?:(?:port|cổng)\s+(?:WAN|HA)|LACP\s+(?:tên|ten|name))\b/iu);
  if (offset < 0) return;
  return { header: first.slice(0, offset).trim(), network: first.slice(offset) };
}

export function planFortiHaDesign(network: string, replies: readonly string[], device: DeviceCatalogEntry,
  patch: AssistantWorkspacePatch, existing?: ProjectInput): AssistantPlan | undefined {
  const reader = localClauseReader([network, ...replies].join(', '));
  const { take } = reader;
  const port = (value: string) => /^\d+$/.test(value) ? 'port' + value : value.toLowerCase().replace(/\s+/g, '');
  const ask = (question: string): AssistantPlan => ({ workspacePatch: {}, clarifications: [question], assumptions: [], message: '' });
  let wan: string[] | undefined, heartbeat: string[] | undefined, members: string[] | undefined;
  let aggregate = '', parent = '', vlanCount = 0, mode = '', secondary = '', peer = '', group = '', groupId = '';
  let sample: { id: number; cidr: string; from: number; to: number } | undefined;
  let keepWan = false;
  const wanIps = new Map<string, string>(), vlanIps = new Map<number, string>();
  const vlanList: { id: number; name: string }[] = [];
  let problem = '';
  while (reader.rest) {
    let hit: RegExpExecArray | undefined;
    if (!wan && (hit = take(/^(?:port|cong)\s+wan\s+(?:la\s+)?((?:port\s*)?\d+)\s*(?:va|,|&)\s*((?:port\s*)?\d+)/i))) {
      wan = [port(hit[1]), port(hit[2])];
    } else if (!heartbeat && (hit = take(/^(?:port|cong)\s+ha\s+(?:la\s+)?(ha\d*|(?:port\s*)?\d+)\s*(?:va|,|&)\s*(ha\d*|(?:port\s*)?\d+)/i))) {
      heartbeat = [port(hit[1]), port(hit[2])];
    } else if (!aggregate && (hit = take(/^lacp\s+(?:(?:ten|name)\s+)?([A-Z0-9_-]+)\s+(?:(\d+)\s+)?members?\s+(?:port\s*)?(\d+)\s*(-|–|va|&)\s*(?:port\s*)?(\d+)/id, [1]))) {
      aggregate = hit[1];
      const first = Number(hit[3]), last = Number(hit[5]);
      if ((/^[-–]$/.test(hit[4]) && last !== first + 1) || (hit[2] && Number(hit[2]) !== 2)) {
        problem = 'Cần đúng hai cổng member LACP. Đối chiếu số lượng và danh sách cổng.';
      }
      members = [port(hit[3]), port(hit[5])];
    } else if (!parent && (hit = take(/^trong\s+([A-Z0-9_-]+)\s+co\s+(\d+)\s+vlan\b/id, [1]))) {
      parent = hit[1]; vlanCount = Number(hit[2]);
      while ((hit = take(/^(\d{1,4})\s+(?:ten\s+)?([A-Z0-9_-]+)/id, [2]))) vlanList.push({ id: Number(hit[1]), name: hit[2] });
    } else if (!sample && (hit = take(/^(?:voi\s+)?(?:ip\s+(?:range\s+)?)?(?:moi\s+)?vlan\s+(?:vi\s+du\s+)?(?:vlan\s*)?(\d+)\s+(?:la\s+)?([\d.]+\/\d+)\s+tuong\s+tu\s+(?:voi\s+)?(?:cac\s+)?vlan\s+(\d+)\s*(?:-|–|den)\s*(\d+)/i))) {
      sample = { id: Number(hit[1]), cidr: hit[2], from: Number(hit[3]), to: Number(hit[4]) };
    } else if (!peer && (hit = take(/^(?:hostname\s+(?:node\s+)?b|node\s+b|peer\s+hostname)\s+([a-z0-9-]+)/id, [1]))) peer = hit[1];
    else if (!group && (hit = take(/^(?:group[- ]name|ten (?:cum|group))\s+([a-z0-9_.-]*[a-z0-9_-])/id, [1]))) group = hit[1];
    else if (!groupId && (hit = take(/^group[- ]id\s+(\d+)/i))) groupId = hit[1];
    else if (!mode && (hit = take(/^lacp(?:[- ]mode)?\s+(active|passive)/i))) mode = hit[1].toLowerCase();
    else if (!secondary && (hit = take(/^lacp(?:[- ]ha)?[- ]secondary\s+(enable|disable|bat|tat)/i))) secondary = /enable|bat/i.test(hit[1]) ? 'enable' : 'disable';
    else if (!keepWan && take(/^giu\s+nguyen\s+(?:hai\s+)?wan/i)) keepWan = true;
    else if ((hit = take(/^(port\d+)\s+(?:IP\s+)?([\d.]+\/\d+)/i))) {
      if (wanIps.has(port(hit[1]))) problem = 'Khai báo CIDR WAN trùng. Xác nhận lại địa chỉ của ' + port(hit[1]) + '.';
      wanIps.set(port(hit[1]), hit[2]);
    } else if ((hit = take(/^vlan\s*(\d+)\s+IP\s+([\d.]+\/\d+)/i))) {
      if (vlanIps.has(Number(hit[1]))) problem = 'Khai báo CIDR VLAN trùng. Xác nhận lại địa chỉ VLAN ' + hit[1] + '.';
      vlanIps.set(Number(hit[1]), hit[2]);
    } else return;
  }
  if (!wan || !heartbeat || !members || !aggregate || !parent) return;
  if (problem) return ask(problem);
  if (!fgcpSelectedHardware(device, { heartbeat1: heartbeat[0], heartbeat2: heartbeat[1] })) return ask('Cần xác nhận hai cổng heartbeat của ' + device.model + ': ' + heartbeat.join(', ') + '.');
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
  const pending = [
    !peer && 'hostname node B', !group && 'group name', !groupId && 'group ID',
    !mode && 'LACP active hoặc passive', !secondary && 'LACP secondary enable hoặc disable theo kết nối switch đối tác',
    !keepWan && wanIps.size !== wan.length && 'CIDR tĩnh cho từng WAN (ví dụ “' + wan[0] + ' <IP/prefix>”) hoặc “giữ nguyên WAN”',
  ].filter(Boolean);
  const summary = [patch.device!.hostname + ' · ' + device.product + ' ' + device.version, 'WAN ' + wan.join(', '), 'heartbeat ' + heartbeat.join(', '),
    'LACP ' + aggregate + ' (' + members.join(', ') + ')', ...vlans.map(v => v.name + ' ' + v.cidr)].join(' · ');
  if (pending.length) {
    const example = 'Node B <hostname>, group name <tên>, group ID <số>, LACP <active/passive>, LACP secondary <enable/disable>, giữ nguyên WAN';
    return ask(summary + '.\nĐể tạo bản xem trước cụm FGCP active/passive, bổ sung ' + pending.join(', ') + '.\nMẫu trả lời: ' + example + '.');
  }
  const oldAggregate = existing?.aggregates.find(row => row.name === aggregate);
  const previous = existing?.deployment?.kind === 'fortigate-ha' ? existing.deployment : undefined;
  const priorities = [previous?.priorityA ?? fgcpPriorityDefaults.a, previous?.priorityB ?? fgcpPriorityDefaults.b];
  return {
    workspacePatch: {
      ...patch, deployment: { kind: 'fortigate-ha', peerHostname: peer, groupName: group, groupId,
        heartbeat1: heartbeat[0], heartbeat2: heartbeat[1], lacpSecondary: secondary },
      aggregates: [{ name: aggregate, members, mode, cidr: oldAggregate?.cidr ?? '', alias: oldAggregate?.alias ?? '' }], vlans,
      physical: [...wanIps].map(([name, cidr]) => ({ port: name, cidr, alias: existing?.physical.find(p => p.port === name)?.alias ?? '' })),
    },
    message: summary + '.\nBản xem trước dùng baseline cho hai node. Đối chiếu Primary và membership của các cổng trước khi xuất phần interface dùng chung.',
    assumptions: ['FGCP active/passive, priority A/B ' + priorities.join('/') + ', session pickup ' + (previous?.sessionPickup === false ? 'tắt' : 'bật') + '.',
      ...(keepWan ? ['Giữ nguyên cấu hình IP hai cổng WAN.'] : [])],
    clarifications: [],
  };
}
