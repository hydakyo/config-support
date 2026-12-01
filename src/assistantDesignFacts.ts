import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { readInterfaceEntries } from './interfaceEntryDraft.ts';
import type { DeviceInput } from './model.ts';
import type { SwitchBatchWorkspace } from './switchFleet.ts';
import { parseCidr } from './validator.ts';

const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (pattern: string, flags = 'i') =>
  new RegExp('(?<![a-z0-9_.-])' + pattern + '(?=$|[^a-z0-9_./-]|\\.(?:\\s|$))', flags);
const between = '\\s*(?:–|—|-|\\.{2,3}|\\b(?:den|toi|to|through)\\b)\\s*';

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
