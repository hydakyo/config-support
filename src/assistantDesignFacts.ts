import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import type { WorkspaceDraft } from './draft.ts';
import { fortiLinkRoleText, isFortiLinkRequest, normalizeRequest } from './assistantIntent.ts';
import { findAssistantModelHints } from './assistantCatalog.ts';
import { managedFortiSwitchOptions, type DeploymentInput } from './deployment.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { readInterfaceEntries, readAssistantSwitchRows } from './interfaceEntryDraft.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import type { DeviceCatalogEntry, DeviceInput } from './model.ts';
import type { SwitchBatchWorkspace } from './switchFleet.ts';
import { parseCidr } from './validator.ts';

const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (pattern: string, flags = 'i') =>
  new RegExp('(?<![a-z0-9_.-])' + pattern + '(?=$|[^a-z0-9_./-]|\\.(?:\\s|$))', flags);
const between = '\\s*(?:–|—|-|\\.{2,3}|\\b(?:den|toi|to|through)\\b)\\s*';
const topologyPort = /^(?:port[AB]?|(?:control|state|wan|lan|sync|fabric|keepalive|vcp|vmHeartbeat|ha1Backup|ha2|vmHa1Backup|vmHa2|fortigate|switch)Port[AB]?|(?:peerLink|isl|svl)[AB][12]|dad[AB]|link[12][12]|madPort[12]|heartbeat[12]|uplink|secondaryUplink|isl|icl2|mainInterface)$/;
const topologyValue = /^(?:peerHostname|groupId|groupName|domainId|clusterId|clusterName|management[AB]|gateway[AB]?|syncAddress[AB]|oobAddress[AB]|vmAddress[AB]|address[AB]|(?:control|state)(?:Address|Standby)|ha1A|ha1BackupA|ha2A|keepalivePrimary|peerAddress|heartbeat[AB]|systemMac|peerLinkId|peerVlanId|islLag|madVlan|madAddress|priority[AB12]|heartbeatPriority[12]|member[012](?:Serial|Mac)|serial|switchId)$/;
const fortiLinkModes = {
  'fortilink-managed': 'direct', 'fortilink-split': 'split', 'fortilink-mclag': 'mclag',
  'fgcp-fortilink': 'fgcp', 'fgcp-fortilink-mclag': 'fgcp-mclag',
} as const;

function sameTarget(change: AssistantWorkspacePatch['device'], previous: DeviceInput) {
  return (['vendor', 'model', 'hardwareRevision', 'version', 'build'] as const).every(
    (key) => change?.[key] === undefined || change[key] === previous[key]);
}

function inHostnameRange(host: string, text: string) {
  const suffix = /^([a-z][a-z\d-]*?)(\d+)$/i.exec(host);
  if (!suffix) return false;
  const prefix = quote(suffix[1]);
  const ranges = word(prefix + '(\\d+)' + between + '(?:' + prefix + ')?(\\d+)', 'gi');
  for (const [, start, end] of text.matchAll(ranges)) {
    const value = Number(suffix[2]);
    const padded = /^0\d/.test(start);
    if (suffix[2] !== (padded ? String(value).padStart(start.length, '0') : String(value))) continue;
    if (padded && end.length !== start.length) continue;
    if (Number(start) <= value && value <= Number(end)) return true;
  }
  return false;
}

function inAddressRange(cidr: string, text: string) {
  const ip = parseCidr(cidr);
  if (!ip) return false;
  const [address, prefix] = cidr.split('/');
  const stem = address.slice(0, address.lastIndexOf('.') + 1);
  const value = Number(address.slice(stem.length));
  const base = quote(stem);
  const ranges = word(base + '(\\d{1,3})(?:/(\\d{1,2}))?' + between +
    '(?:' + base + '|\\.)?(\\d{1,3})(?:/(\\d{1,2}))?', 'gi');
  for (const [, start, firstPrefix, end, lastPrefix] of text.matchAll(ranges)) {
    if ((!firstPrefix && !lastPrefix) || (firstPrefix && firstPrefix !== prefix) || (lastPrefix && lastPrefix !== prefix)) continue;
    const first = parseCidr(stem + start + '/' + prefix);
    const last = parseCidr(stem + end + '/' + prefix);
    if (first?.first === ip.first && last?.first === ip.first && Number(start) <= value && value <= Number(end)) return true;
  }
  return false;
}

// Compare per field and per row. An address on an unrelated VLAN or template is not an inherited fact.
export function checkAssistantDesignFacts(plan: AssistantPlan, turns: readonly string[], workspace: WorkspaceDraft,
  batch: SwitchBatchWorkspace, deviceIdentified: boolean): string | undefined {
  const text = turns.join('\n').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
    .replace(/(\d)\s+(?:cham|dot)\s+(?=\d)/gi, '$1.').replace(/(\d)\s+(?:gach cheo|slash)\s+(?=\d)/gi, '$1/')
    .replace(/(\d)\s*\/\s*(?=\d)/g, '$1/');
  const mentioned = (value: string) => word(quote(value)).test(text);
  const hostKnown = (host?: string, old?: string) => !host || host.toLowerCase() === old?.toLowerCase() || mentioned(host);
  const cidrKnown = (cidr?: string, old?: string) => {
    if (!cidr || cidr === old || mentioned(cidr)) return true;
    const parsed = parseCidr(cidr);
    if (!parsed) return false;
    const address = quote(parsed.address);
    if (word(address + '\\s+(?:(?:subnet\\s+mask|netmask|mask)\\s*[:=]?\\s*)?' + quote(parsed.mask)).test(text)) return true;
    // A request to change only the host IP on this interface keeps its existing prefix.
    return old?.split('/')[1] === cidr.split('/')[1] && mentioned(parsed.address);
  };
  const patch = plan.workspacePatch;
  const prior = deviceIdentified && sameTarget(patch.device, workspace.project.device) ? workspace.project : undefined;
  if (!hostKnown(patch.device?.hostname, prior?.device.hostname)) return 'Bạn muốn đặt hostname nào cho thiết bị?';
  const peer = patch.deployment?.peerHostname;
  const oldDeployment = prior?.deployment;
  const oldPeer = oldDeployment && oldDeployment.kind === patch.deployment?.kind && 'peerHostname' in oldDeployment
    ? oldDeployment.peerHostname : undefined;
  if (typeof peer === 'string' && !hostKnown(peer, oldPeer)) return 'Bạn cho biết hostname của node thứ hai nhé.';

  const baselineFields = { dnsPrimary: 'DNS chính', dnsSecondary: 'DNS phụ', ntpPrimary: 'NTP chính', ntpSecondary: 'NTP phụ',
    syslogServer: 'Syslog', fortianalyzerServer: 'FortiAnalyzer', dnsServerHostnames: 'resolver DNS', adminCertHosts: 'chứng thư quản trị' };
  for (const key of Object.keys(baselineFields) as (keyof typeof baselineFields)[]) {
    const previous = (prior?.baseline[key] ?? '').toLowerCase().split(/[ ,]+/);
    for (const value of (patch.baseline?.[key] ?? '').split(/[ ,]+/).filter(Boolean)) {
      if (!previous.includes(value.toLowerCase()) && !mentioned(value)) return `Bạn cung cấp IP hoặc tên máy chủ cho ${baselineFields[key]} nhé.`;
    }
  }
  let network = prior;
  const editorRows = patch.values?.['fortigate-rows'];
  if (prior && (workspace.values['fortigate-rows'] || workspace.values['fortigate-table']) &&
    (patch.physical || patch.aggregates || patch.vlans || editorRows)) network = evaluateWorkspace(workspace).resolved;
  const checkRow = (kind: 'port' | 'aggregate' | 'vlan', id: string, cidr: string) => {
    const old = kind === 'port' ? network?.physical.find((row) => row.port === id)
      : (kind === 'aggregate' ? network?.aggregates : network?.vlans)?.find((row) => row.name === id);
    return cidrKnown(cidr, old?.cidr) ? undefined : `Bạn cho biết IPv4/CIDR cho ${id} nhé.`;
  };
  for (const row of patch.physical ?? []) { const ask = checkRow('port', row.port, row.cidr); if (ask) return ask; }
  for (const row of patch.aggregates ?? []) { const ask = checkRow('aggregate', row.name, row.cidr); if (ask) return ask; }
  for (const row of patch.vlans ?? []) { const ask = checkRow('vlan', row.name, row.cidr); if (ask) return ask; }
  if (editorRows) for (const { row } of readInterfaceEntries({ 'fortigate-rows': editorRows })['fortigate-rows'] ?? []) {
    const ask = checkRow(row.type, row.type === 'port' ? row.ports : row.name, row.cidr);
    if (ask) return ask;
  }

  const group = plan.switchBatchPatch;
  const templateName = group?.template?.name?.toLowerCase();
  const template = templateName ? batch.templates.find((item) => item.name.toLowerCase() === templateName)
    : batch.templates.length === 1 ? batch.templates[0] : undefined;
  const bound = template && sameTarget(group?.template?.device, template.workspace.project.device);
  if (!hostKnown(group?.template?.device?.hostname, bound ? template.workspace.project.device.hostname : undefined)) {
    return 'Bạn muốn dùng hostname nào cho mẫu switch?';
  }
  for (const row of group?.devices ?? []) {
    const old = bound && batch.devices.find((item) => item.templateId === template.id && item.hostname.toLowerCase() === row.hostname.toLowerCase());
    if (!hostKnown(row.hostname, old ? old.hostname : undefined) && !inHostnameRange(row.hostname, text)) return 'Bạn cho biết các hostname hoặc dải hostname cần tạo nhé.';
    if (!cidrKnown(row.managementCidr, old ? old.managementCidr : undefined) && !inAddressRange(row.managementCidr, text)) {
      return `Bạn cho biết IP/CIDR quản trị của ${row.hostname} hoặc dải IP có prefix nhé.`;
    }
  }
}

// A fleet template can express one access range as CLI names or several rows.
// Require exact physical-set and VLAN equality before accepting either representation.
function matchesBatchAccessRange(rows: ReturnType<typeof readAssistantSwitchRows>, text: string, device: DeviceCatalogEntry) {
  const ports = rows.filter(row => row.type === 'port');
  if (!ports.length || rows.some(row => row.type === 'lacp') || ports.some(row =>
    row.portsB || row.membership?.mode !== 'access' || row.membership.taggedIds.length || row.membership.tagNative)) return false;
  const range = String.raw`(?:cong|ports?)\s+(\d+)\s*(?:-|–|—|den|toi|to|through)\s*(\d+)`;
  const patterns = [new RegExp('\\b' + range + '\\s+(?:vao\\s+)?access\\s+(?:vlan\\s*)?(\\d+)\\b', 'gi'),
    new RegExp('\\baccess\\s+' + range + '\\s+(?:vao\\s+)?vlan\\s*(\\d+)\\b', 'gi')];
  const selections = patterns.flatMap(pattern => [...text.matchAll(pattern)]);
  if (!selections.length) return false;
  const [, start, end, vlan] = selections[0];
  if (selections.some(match => match[1] !== start || match[2] !== end || match[3] !== vlan) ||
    ports.some(row => row.membership?.vlanId !== vlan)) return false;
  const names = portNameMap(device.ports);
  const expected = resolvePortSelection(start + '-' + end, names, device.os);
  const proposed = resolvePortSelection(ports.map(row => row.portsA).join('+'), names, device.os);
  if (typeof expected === 'string' || typeof proposed === 'string') return false;
  const actual = new Set(proposed.names);
  return expected.names.length === actual.size && expected.names.every(name => actual.has(name));
}

function fortiLinkModel(data: unknown, key: 'switchModel' | 'a' | 'b') {
  if (!data || typeof data !== 'object') return;
  const raw = Reflect.get(data, key);
  const model = key !== 'switchModel' && raw && typeof raw === 'object' ? Reflect.get(raw, 'model') : raw;
  if (typeof model === 'string' && model) return model;
}

function checkFortiLinkMembers(deployment: NonNullable<AssistantWorkspacePatch['deployment']>, previous: DeploymentInput | undefined,
  turns: readonly string[], controller: DeviceCatalogEntry | undefined) {
  if (!controller || !Object.hasOwn(fortiLinkModes, deployment.kind)) return;
  const mode = fortiLinkModes[deployment.kind as keyof typeof fortiLinkModes];
  const switchText = turns.map(turn => fortiLinkRoleText(turn, 'switch')).join(' ');
  const hints = findAssistantModelHints(switchText);
  if (hints.unknownModels.length) return 'Catalog chưa có model FortiSwitch ' + hints.unknownModels.join(', ').toUpperCase() + ' đã nêu.';
  const known = new Set(hints.exactModels);
  const chosen = new Set<string>();
  for (const key of mode === 'direct' ? ['switchModel'] as const : ['a', 'b'] as const) {
    const existing = previous?.kind === deployment.kind ? fortiLinkModel(previous, key) : undefined;
    const model = fortiLinkModel(deployment, key) ?? existing;
    if (model && model !== existing && !known.has(model)) return 'Bạn ghi đúng SKU FortiSwitch sẽ nối vào FortiLink nhé.';
    if (model) chosen.add(model);
  }
  if ([...known].some(model => !chosen.has(model))) return 'Thiết kế FortiLink chưa khớp danh sách model FortiSwitch bạn đã nêu.';
  const compatible = managedFortiSwitchOptions(controller, mode).filter(({ model }) => chosen.has(model));
  if (!compatible.length) return;
  const versions = [...switchText.matchAll(/(?<![.\d])v?(\d+\.\d+\.\d+)(?![.\d/])/gi)].map(match => match[1]);
  const builds = [...switchText.matchAll(/\bbuild\s*[:=]?\s*(\d+)\b/gi)].map(match => match[1]);
  if (versions.some(version => !compatible.every(entry => entry.version === version)) || builds.some(build => !compatible.every(entry => entry.build === build))) {
    const releases = [...new Set(compatible.map(entry => `${entry.version} build ${entry.build}`))];
    return `FortiLink trên ${controller.model} ${controller.version} dùng FortiSwitchOS ${releases.join(', ')} cho model đã chọn. Bạn xác nhận firmware của FortiSwitch nhé.`;
  }
}

// Provider fields that designate physical resources must come from this request or
// the same existing row. A catalog match proves existence, not the user's choice.
export function checkAssistantNetworkIntent(plan: AssistantPlan, turns: readonly string[], workspace: WorkspaceDraft, bound: boolean, batch?: SwitchBatchWorkspace, device?: DeviceCatalogEntry) {
  const text = turns.join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd');
  const mentioned = (value: string) => {
    if (word(quote(value)).test(text)) return true;
    if (/^\d+$/.test(value)) return new RegExp('\\bvlan\\s*' + value + '(?![\\d.])', 'i').test(text);
    return false;
  };
  const patch = plan.workspacePatch;
  const prior = bound && sameTarget(patch.device, workspace.project.device) ? workspace.project : undefined;
  const old = prior?.deployment;
  if (patch.deployment === null && old && !/\b(?:standalone|doc lap|(?:go|bo|tat|khong (?:dung|chay|bat)) (?:ha|stack|vsx|vsf|vpc|mlag))\b/i.test(text)) {
    return 'Thiết kế đang có topology. Bạn muốn giữ topology hiện tại hay chuyển sang standalone?';
  }
  if (patch.deployment) {
    if (old?.kind !== patch.deployment.kind && !isFortiLinkRequest(text) && !/\b(?:ha|fgcp|fortilink|active\s*[/-]\s*passive|du phong|failover|cluster(?:xl)?|stack(?:wise)?|svl|virtual chassis|irf|mlag|mclag|vpc|vcp|vsf|vsx|single[ -]ip)\b/i.test(text)) return 'Bạn muốn dùng topology nào cho thiết bị?';
    const fortiLinkQuestion = checkFortiLinkMembers(patch.deployment, old, turns, device);
    if (fortiLinkQuestion) return fortiLinkQuestion;
    const explicitPorts = new Set<string>();
    if (device) {
      const names = portNameMap(device.ports, false);
      const selected = [
        ...text.matchAll(/\b(?:ports?|cong|peer[ -]?link|isl|keepalive|heartbeat)\s*[:=]?\s+([\w/]+(?:\s*[-+]\s*[\w/]+)*)/gi),
        ...text.matchAll(/\b([A-Za-z]+\d+\/\d+(?:\/\d+)*(?:\s*[-+]\s*(?:[A-Za-z]+\d+\/)?\d+(?:\/\d+)*)*)/g),
      ];
      for (const [, range] of selected) {
        const ports = resolvePortSelection(range, names, device.os);
        if (typeof ports !== 'string') for (const port of ports.names) explicitPorts.add(port.toLowerCase());
      }
    }
    function ungrounded(fields: Record<string, unknown>, before: unknown, prefix = ''): string | undefined {
      for (const [key, value] of Object.entries(fields)) {
        const previous = before && typeof before === 'object' ? Reflect.get(before, key) : undefined;
        const path = prefix + key;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const nested = ungrounded(value as Record<string, unknown>, previous, path + '.');
          if (nested) return nested;
        }
        if ((!topologyPort.test(key) && !topologyValue.test(key)) || typeof value !== 'string' || !value) continue;
        if (typeof previous === 'string' && previous.toLowerCase() === value.toLowerCase()) continue;
        if (mentioned(value) || (topologyPort.test(key) && explicitPorts.has(value.toLowerCase()))) continue;
        return path;
      }
    }
    const missing = ungrounded(patch.deployment, old?.kind === patch.deployment.kind ? old : undefined);
    if (missing) return 'Bạn cung cấp giá trị ' + missing + ' cho topology ' + patch.deployment.kind + ' nhé.';
  }
  const check = (values: string[], existing: string[], subject: string) => {
    for (const item of values) if (item && !existing.some(old => old.toLowerCase() === item.toLowerCase()) && !mentioned(item)) {
      return 'Bạn xác nhận ' + subject + ' (' + item + ') cần dùng cho yêu cầu này nhé.';
    }
  };
  for (const row of patch.physical ?? []) {
    const question = check([row.port], prior?.physical.map(before => before.port) ?? [], 'cổng vật lý');
    if (question) return question;
  }
  for (const row of patch.aggregates ?? []) {
    const before = prior?.aggregates.find(item => item.name === row.name);
    const question = check([row.name, ...row.members], before ? [before.name, ...before.members] : [], 'tên và cổng thành viên LACP');
    if (question) return question;
  }
  for (const row of patch.vlans ?? []) {
    const before = prior?.vlans.find(item => item.name === row.name);
    const question = check([row.name, row.parent, row.vlanId], before ? [before.name, before.parent, before.vlanId] : [], 'tên VLAN, VLAN ID và cổng cha');
    if (question) return question;
  }
  for (const [key, value] of Object.entries(patch.platform ?? {})) {
    // Structured adapter strings may contain multiple rows. Ground every IPv4 address
    // against the explicit request or the same field of this device.
    for (const match of value.matchAll(/(?<![.\d])(\d+(?:\.\d+){3})(?:\/(\d+))?(?![.\d/])/g)) {
      const ip = match[0];
      if (!mentioned(ip) && !word(quote(ip)).test(prior?.platform?.[key] ?? '')) return 'Bạn cho biết địa chỉ ' + ip + ' cho trường ' + key + ' nhé.';
    }
  }
  const template = plan.switchBatchPatch?.template;
  const existingTemplate = template?.name ? batch?.templates.find(t => t.name.toLowerCase() === template.name!.toLowerCase())
    : batch?.templates.length === 1 ? batch.templates[0] : undefined;
  const previousWorkspace = template ? existingTemplate?.workspace : prior ? workspace : undefined;
  const switchRows = template?.switchRows ?? patch.values?.['switch-rows'];
  if (switchRows) {
    const before = readInterfaceEntries(previousWorkspace?.values ?? {})['switch-rows'] ?? [];
    const rows = readAssistantSwitchRows(switchRows);
    const equivalentAccessRange = template && device && matchesBatchAccessRange(rows, text, device);
    for (const row of rows) {
      const previous = before.find(oldRow => oldRow.type === row.type && (row.type === 'port'
        ? oldRow.portsA === row.portsA && oldRow.portsB === row.portsB : oldRow.id === row.id));
      if (row.type === 'vlan' && check([row.id, row.name], previous ? [previous.id, previous.name] : [], 'ID và tên VLAN')) return 'Bạn cung cấp rõ VLAN ID và tên VLAN cần tạo nhé.';
      for (const ports of [row.portsA, row.portsB].filter(Boolean)) {
        if (previous && (ports === previous.portsA || ports === previous.portsB)) continue;
        const portPattern = /[a-z]/i.test(ports) ? word(quote(ports))
          : new RegExp('(?:\\b(?:cong|ports?|member[s]?|interface[s]?)\\s*[:=]?\\s*|\\b(?:node|member)\\s+[ab]\\s+)' + quote(ports) + '(?![\\d+./-])', 'i');
        if (!portPattern.test(text) && !(equivalentAccessRange && row.type === 'port')) return 'Bạn cung cấp cổng hoặc dải cổng của dòng switch để xác định port membership nhé.';
      }
      if (row.membership) {
        const previousIds = previous?.membership ? [previous.membership.vlanId, ...previous.membership.taggedIds] : [];
        if (check([row.membership.vlanId, ...row.membership.taggedIds], previousIds, 'VLAN membership')) return 'Bạn xác nhận VLAN access/native/tagged cho cổng hoặc LAG nhé.';
      }
    }
  }
  for (const row of patch.vlans ?? []) {
    const clauses = text.split(/(?=\bvlan\s*\d)|[.;\n]|(?=\b(?:heartbeat|lacp|aggregate)\b)/i);
    for (const clause of clauses.filter(clause => new RegExp('^vlan\\s*' + quote(row.vlanId) + '(?![\\d.])', 'i').test(clause))) {
      const statedParent = /\b(?:tren|parent|on)\s+(?:cong\s+|interface\s+)?([a-z][a-z0-9_./-]*)/i.exec(clause)?.[1];
      if (statedParent && statedParent.toLowerCase() !== row.parent.toLowerCase()) return 'Cổng cha của VLAN ' + row.vlanId + ' trong thiết kế khác cổng đã yêu cầu.';
    }
  }
}

// Verify semantic objects from the compiled candidate. A port ID, group ID or IP
// octet cannot satisfy a missing VLAN with the same number.
export function checkCompiledVlanCoverage(turns: readonly string[], workspace: WorkspaceDraft, evaluated?: ReturnType<typeof evaluateWorkspace>): string | undefined {
  const wanted = new Set(turns.flatMap(text => [...text.matchAll(/\bVLAN\s*(\d{1,4})(?![.\d])/gi)].map(hit => hit[1])));
  if (!wanted.size) return;
  const { resolved, result } = evaluated ?? evaluateWorkspace(workspace);
  const present = new Set([...resolved.vlans.map(row => row.vlanId), ...(result.switching?.vlans ?? []).map(row => row.id)]);
  const edits = readInterfaceEntries(workspace.values);
  for (const row of edits['switch-rows'] ?? []) if (row.type === 'vlan') present.add(row.id);
  for (const row of edits['fortigate-rows'] ?? []) if (row.row.type === 'vlan') present.add(row.row.vlanId);
  for (const key of ['panos-rows', 'routed-rows', 'gaia-cluster-rows', 'srx-cluster-rows'] as const) {
    for (const row of edits[key] ?? []) if (row.kind === 'vlan') present.add(row.tag);
  }
  // Several topology compilers emit native VLAN objects without exposing switching.
  const text = [...result.previewBlocks.map(block => block.cli), ...result.files.filter(file => file.name.endsWith('.cli')).map(file => file.text)].join('\n');
  for (const hit of text.matchAll(/^\s*(?:vlan\s+|set vlanid\s+|encapsulation dot1[qQ]\s+|set vlans \S+ vlan-id\s+)(\d+)\s*(?:$|\n)/gim)) present.add(hit[1]);
  for (const id of wanted) if (!present.has(id)) return 'Kế hoạch chưa ánh xạ VLAN ' + id + ' vào cấu hình đã biên dịch. Bạn cho biết tên và cổng hoặc đối tượng cần gán.';
}

// Match only an explicit FortiGate interface/address assignment. A parent
// named inside a VLAN clause is not itself being assigned the VLAN's address.
const rowAddress = String.raw`(\d+(?:\.\d+){3}/\d{1,2})(?![\w/]|\.\d)`;
const addressLabel = String.raw`\s*[,=:]?\s*(?:(?:co|voi|with)\s+)?(?:(?:dia chi(?: ip)?|ip(?:v4)?|gateway|address)\s*)?(?:(?:la|thanh|to|is)\s+|[:=]\s*)?`;
const vlanAddress = new RegExp(String.raw`\bvlan\s*(\d{1,4})\b(?:\s+(?:ten\s+|name\s+)?[\w-]+)?(?:\s+(?:tren|on|parent)\s+(?:cong\s+)?[\w./-]+)?${addressLabel}${rowAddress}`, 'gi');
const physicalAddress = new RegExp(String.raw`\b((?:port|wan|lan|internal)\d+)\b${addressLabel}${rowAddress}`, 'gi');

export function checkFortiRowAssignments(turns: readonly string[], project: WorkspaceDraft['project']) {
  const expected = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const turn of turns) {
    const seen = new Set<string>();
    const record = (key: string, cidr: string) => {
      if (!seen.has(key)) ambiguous.delete(key);
      else if (expected.get(key) !== cidr) ambiguous.add(key);
      expected.set(key, cidr);
      seen.add(key);
    };
    for (const clause of normalizeRequest(turn).split(/[;!?\n]|\.\s+|(?=\bvlan\s*\d)/)) {
      // Remove the matched VLAN phrase before looking for a separate physical assignment.
      const rest = clause.replace(vlanAddress, (_match, id: string, cidr: string) => {
        record('VLAN ' + id, cidr);
        return '';
      });
      for (const match of rest.matchAll(physicalAddress)) record(match[1], match[2]);
    }
  }
  for (const [key, cidr] of expected) {
    if (ambiguous.has(key)) return 'Cần xác nhận một IPv4/CIDR cho ' + key + ' vì yêu cầu nêu nhiều địa chỉ.';
    const actual = key.startsWith('VLAN ')
      ? project.vlans.find(row => row.vlanId === key.slice(5))?.cidr
      : project.physical.find(row => row.port.toLowerCase() === key)?.cidr;
    if (actual !== cidr) return 'Thiết kế chưa khớp IPv4/CIDR ' + cidr + ' được yêu cầu cho ' + key + '. Cần đối chiếu địa chỉ của đúng interface.';
  }
}
