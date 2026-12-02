import { localCatalogBaselinePlan } from './assistantCatalogBaseline.ts';
import type { AssistantPlan, AssistantSwitchBatchPatch } from './assistantContract.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { localSwitchIntent, readSwitchIntentClauses } from './assistantSwitchIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import { readAssistantSwitchRows, readInterfaceEntries } from './interfaceEntryDraft.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { allocateBatchAddresses, batchDeviceLimit, type SwitchBatchTemplate } from './switchFleet.ts';
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

const delimiter = String.raw`(?=$|[\s,;!?]|\.(?:\s|$))`;
const through = String.raw`\s*(?:[-–—]|\.{2,3}|\b(?:den|toi|to|through)\b)\s*`;
const from = String.raw`\s*[:=]?\s*(?:(?:tu|bat dau tu)\s+)?`;
const address = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const labels = {
  hosts: new RegExp(String.raw`\b(?:hostname(?:s)?|ten (?:switch|thiet bi)|dat ten(?: switch)?)` + from +
    String.raw`([a-z][a-z0-9-]*?)(\d{1,6})` + through + String.raw`(?:([a-z][a-z0-9-]*?))?(\d{1,6})` + delimiter, 'gd'),
  network: new RegExp(String.raw`\b(?:(?:dia chi\s+)?ip(?:v4)?(?:\/cidr)?(?:\s+quan tri)?|dia chi quan tri)(?:\s+tang dan)?` + from +
    `(${address})(?:/(\\d{1,2}))?(?:${through}(${address}|\\.?\\d{1,3})(?:/(\\d{1,2}))?)?` + delimiter, 'gd'),
  managementVlan: new RegExp(String.raw`\bvlan\s+quan tri\s*[:=]?\s*(?:la\s+)?(\d{1,4})(?:\s+(?:ten|name)\s+([a-z0-9_][\w-]*))?` + delimiter, 'gd'),
  excluded: new RegExp(String.raw`\b(?:loai tru|tru|bo qua)\s+ip\s*[:=]?\s*` + `(${address}(?:\\s*(?:,|\\bva\\b)\\s*${address})*)` + delimiter, 'gd'),
  template: new RegExp(String.raw`\b(?:dung\s+)?mau\s+(?:ten\s+)?(?:"([a-z0-9 _.-]+)"|((?!(?:chung|moi)\b)[a-z0-9][a-z0-9_-]*))` + delimiter, 'gd'),
  count: /\b(\d{1,6})\s+(?:con\s+|chiec\s+|thiet bi\s+)?switch\b/gd,
};

interface BatchRange {
  devices: NonNullable<AssistantSwitchBatchPatch['devices']>;
  managementVlanId?: string;
  templateName?: string;
  remainder: string[];
}

export function declaredSwitchBatchCount(turns: readonly string[]) {
  const counts = new Set(turns.flatMap(turn => [...normalizeRequest(turn).matchAll(/\b(?:tao|them|sinh|gen|lap)\s+(?:(?:lo|dot|hang loat)\s+)?(\d{1,6})\s+(?:con\s+|chiec\s+|thiet bi\s+)?switch\b/g)].map(match => Number(match[1]))));
  if (counts.size > 1) throw Error('Bạn xác nhận số switch cần thêm trong lượt này nhé.');
  return counts.values().next().value;
}

function addressNumber(ip: string) {
  return ip.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
}

export function readAssistantBatchRange(turns: readonly string[]): BatchRange | undefined {
  const originals = turns.map(turn => turn.normalize('NFC'));
  const folded = originals.map(normalizeRequest);
  if (!folded.some(text => [...text.matchAll(labels.hosts)].length)) return;
  if (folded.some((text, index) => text.length !== originals[index].length)) {
    throw Error('Dùng ký tự ASCII trong dải hostname và địa chỉ IPv4 quản trị.');
  }
  if (folded.some(text => /\b(?:khong tao|khong gan|xoa|thay vi|tru khi|neu)\s/.test(text))) {
    throw Error('Yêu cầu có điều kiện hoặc thao tác xóa. Hãy xác định dải switch cần tạo trước.');
  }
  const remainder = originals.map(source => source.split(''));
  function take(pattern: RegExp, label: string) {
    const values = new Map<string, (string | undefined)[]>();
    for (const [index, chars] of remainder.entries()) {
      const source = normalizeRequest(chars.join(''));
      for (const match of source.matchAll(pattern)) {
        const valuesOfMatch = match.indices!.slice(1).map(range => range && originals[index].slice(...range));
        values.set(JSON.stringify(valuesOfMatch.map(value => value?.toLowerCase())), valuesOfMatch);
        remainder[index].fill(' ', match.index, match.index + match[0].length);
      }
    }
    if (values.size > 1) throw Error('Bạn xác nhận một giá trị cho ' + label + ' của đợt switch này nhé.');
    return values.values().next().value as (string | undefined)[] | undefined;
  }

  const [prefix, first, endPrefix, last] = take(labels.hosts, 'dải hostname')!;
  const hostnameCount = Number(last) - Number(first) + 1;
  const padded = /^0\d/.test(first!);
  if (endPrefix && endPrefix.toLowerCase() !== prefix!.toLowerCase()) throw Error('Hai đầu dải hostname cần cùng tiền tố.');
  if (hostnameCount < 1 || hostnameCount > batchDeviceLimit || (padded && first!.length !== last!.length) || (!padded && /^0\d/.test(last!))) {
    throw Error('Dải hostname cần theo thứ tự tăng, tối đa 100 switch và thống nhất số chữ số đệm.');
  }
  const [count] = take(labels.count, 'số lượng switch') ?? [];
  if (count !== undefined && Number(count) !== hostnameCount) throw Error(`Dải hostname có ${hostnameCount} switch, yêu cầu ghi ${count} switch.`);
  const hostnames = Array.from({ length: hostnameCount }, (_, offset) => {
    const number = String(Number(first) + offset);
    return prefix + (padded ? number.padStart(first!.length, '0') : number);
  });
  if (!hostnames.every(validHostname)) throw Error('Hostname cần từ 1 đến 24 ký tự ASCII và dấu gạch ngang chỉ xuất hiện ở giữa.');

  const [managementVlanId, managementVlanName] = take(labels.managementVlan, 'VLAN quản trị') ?? [];
  if (managementVlanId && !integerInRange(managementVlanId, 1, 4094)) throw Error('VLAN quản trị cần thuộc dải 1–4094.');
  const [quotedName, shortName] = take(labels.template, 'tên mẫu') ?? [];
  const [excludeText] = take(labels.excluded, 'danh sách IP loại trừ') ?? [];
  const [startIp, startPrefix, endIp, endCidrPrefix] = take(labels.network, 'dải IP quản trị') ?? [];
  let addresses: string[] = [];
  if (startIp) {
    const mask = startPrefix ?? endCidrPrefix;
    if (!mask || (startPrefix && endCidrPrefix && startPrefix !== endCidrPrefix)) {
      throw Error('Dải IP quản trị cần một prefix CIDR thống nhất, ví dụ 192.0.2.11/24 đến 192.0.2.110.');
    }
    const start = `${startIp}/${mask}`;
    const subnet = parseCidr(start);
    if (!subnet) throw Error('IP quản trị bắt đầu cần là địa chỉ host IPv4/CIDR hợp lệ.');
    const excluded = [...new Set(excludeText?.match(/\d{1,3}(?:\.\d{1,3}){3}/g) ?? [])];
    if (excluded.some(ip => !isUnicastIpv4(ip) || parseCidr(`${ip}/${mask}`)?.first !== subnet.first)) {
      throw Error('Các IP loại trừ cần là địa chỉ host trong cùng subnet quản trị.');
    }
    if (endIp) {
      const lastAddress = endIp.split('.').length === 4 ? endIp : startIp.replace(/\d+$/, endIp.replace(/^\./, ''));
      const lastHost = parseCidr(`${lastAddress}/${mask}`);
      const firstNumber = addressNumber(startIp);
      const lastNumber = addressNumber(lastAddress);
      if (!lastHost || lastHost.first !== subnet.first || lastNumber < firstNumber) {
        throw Error('Dải IP phải tăng dần và hai đầu phải là địa chỉ host trong cùng subnet.');
      }
      const excludedCount = excluded.filter(ip => addressNumber(ip) >= firstNumber && addressNumber(ip) <= lastNumber).length;
      const addressCount = lastNumber - firstNumber + 1 - excludedCount;
      if (addressCount !== hostnameCount) throw Error(`Dải IP còn ${addressCount} địa chỉ cho ${hostnameCount} switch. Hãy đối chiếu hai dải.`);
    }
    addresses = allocateBatchAddresses(start, hostnameCount, excluded);
  } else if (managementVlanId || excludeText || folded.some(text => /\b(?:ip(?:v4)?|dia chi)\s+quan tri\b/.test(text))) {
    throw Error('Bạn cho biết IP/CIDR bắt đầu của đợt switch nhé.');
  }
  const templateTurns = remainder.map(chars => chars.join('').replace(/(?:^|[\s,;.])(?:thiết bị mới|greenfield|hàng loạt|lô switch|nhiều switch|đợt switch|dùng mẫu chung|thêm)(?=$|[\s,;.])/giu, ' ').trim());
  if (managementVlanName) {
    const declared = readSwitchIntentClauses(templateTurns).rows.find(row => row.type === 'vlan' && row.id === managementVlanId);
    if (declared && declared.name !== managementVlanName) throw Error(`VLAN quản trị ${managementVlanId} đang có hai tên. Hãy chọn tên cần dùng.`);
    if (!declared) templateTurns.push(`VLAN ${managementVlanId} tên ${managementVlanName}`);
  }
  return { devices: hostnames.map((hostname, index) => ({ hostname, managementCidr: addresses[index] ?? '' })),
    managementVlanId, templateName: quotedName ?? shortName, remainder: templateTurns };
}

export function localBatchRangePlan(range: BatchRange, workspace: WorkspaceDraft, template?: SwitchBatchTemplate): AssistantPlan | undefined {
  const source = template?.workspace ?? workspace;
  const turns = ['hostname ' + range.devices[0].hostname, ...range.remainder];
  const local = localSwitchIntent(turns, source, Boolean(template)) ?? localCatalogBaselinePlan(['baseline', ...turns], source, Boolean(template));
  if (!local || local.clarifications.length) return local;
  const { hostname: _hostname, ...device } = local.workspacePatch.device ?? {};
  const rawRows = local.workspacePatch.values?.['switch-rows'];
  const switchRows = rawRows === undefined ? undefined : readAssistantSwitchRows(rawRows).map(({ key: _key, lagScope: _lagScope, ...row }) => row);
  return { ...local, workspacePatch: {}, switchBatchPatch: { template: { device,
    profile: template?.workspace.project.profile ?? local.workspacePatch.profile,
    switchRows }, devices: range.devices } };
}

export function applyBatchRangeToPlan(plan: AssistantPlan, range: BatchRange, entry: DeviceCatalogEntry, template?: SwitchBatchTemplate): AssistantPlan {
  const patch = plan.switchBatchPatch;
  if (!patch || Object.keys(plan.workspacePatch).length || plan.routingPlan) {
    throw Error('Chưa có mẫu cấu hình cho dải switch. Hãy cung cấp phần VLAN và cổng dùng chung.');
  }
  const managementVlanId = range.managementVlanId ?? template?.managementVlanId;
  if (!managementVlanId && range.devices.some(({ managementCidr }) => managementCidr)) {
    throw Error('Bạn muốn gán dải IP vào VLAN quản trị nào? Ví dụ VLAN quản trị 99.');
  }
  const expectedRows = readSwitchIntentClauses(range.remainder).rows;
  if (expectedRows.length) {
    const knownRows = template && sameDeviceTarget(template.workspace.project.device, entry)
      ? readInterfaceEntries(template.workspace.values)['switch-rows'] ?? [] : [];
    const newRows = patch.template?.switchRows ? readAssistantSwitchRows(patch.template.switchRows) : [];
    const rows = [...knownRows, ...newRows];
    const vlanNames = new Map(rows.filter(row => row.type === 'vlan').map(row => [row.id, row.name]));
    for (const row of expectedRows.filter(({ type }) => type === 'vlan')) {
      if (vlanNames.get(row.id) !== row.name) throw Error(`Mẫu cấu hình chưa khớp VLAN ${row.id} tên ${row.name}.`);
    }
    const catalogPorts = portNameMap(entry.ports);
    const membershipKey = (membership: (typeof expectedRows)[number]['membership']) => membership &&
      JSON.stringify([membership.mode, membership.vlanId, [...membership.taggedIds].sort(), membership.tagNative]);
    const byPort = new Map<string, string | null | undefined>();
    for (const row of rows.filter(({ type }) => type === 'port')) {
      const ports = resolvePortSelection(row.portsA, catalogPorts, entry.os);
      if (typeof ports === 'string') throw Error(ports);
      for (const port of ports.names) byPort.set(port, membershipKey(row.membership));
    }
    for (const row of expectedRows.filter(({ type }) => type === 'port')) {
      const ports = resolvePortSelection(row.portsA, catalogPorts, entry.os);
      if (typeof ports === 'string') throw Error(ports);
      if (ports.names.some(port => byPort.get(port) !== membershipKey(row.membership))) {
        throw Error(`Mẫu cấu hình chưa khớp cổng ${row.portsA} và VLAN ${row.membership?.vlanId} trong yêu cầu.`);
      }
    }
  }
  const first = range.devices[0];
  const last = range.devices.at(-1)!;
  const priorDevice = patch.template?.device ?? {};
  const device = { vendor: entry.vendor, model: entry.model, version: entry.version, build: entry.build, hardwareRevision: entry.hardwareRevision,
    ...priorDevice, hostname: undefined };
  return { ...plan, message: `Đã lập đợt ${range.devices.length} switch theo thứ tự ${first.hostname} đến ${last.hostname}.` +
    (first.managementCidr ? ` VLAN quản trị ${managementVlanId} dùng dải ${first.managementCidr} đến ${last.managementCidr}.` : ''),
    switchBatchPatch: { ...patch, template: { ...patch.template, name: range.templateName ?? template?.name ?? patch.template?.name,
      device, managementVlanId }, devices: range.devices } };
}
