import {
  directFortiLinkHardware, fortiLinkPairMode, isFgcpFortiLink, managedFortiSwitchOptions,
  type DeploymentInput, type FortiLinkPairInput, type ManagedFortiLinkInput,
} from './deployment.ts';
import { fortiLinkSplitReserved, planFortiLinkSplitNetwork } from './fortiLinkSplit.ts';
import type { LiveSwitchFeedback, SwitchDesignRow } from './liveSwitchDesign.ts';
import { fortilinkSwitchPorts, fortiLinkUsedPorts, planDirectFortiLinkNetwork } from './managedFortiLink.ts';
import type { DeviceCatalogEntry, Port, ProjectInput } from './model.ts';
import { switchBatchMembership, switchBatchVlans } from './switchBatch.ts';
import { newSwitchError, switchInputFormat, switchPortLine, switchVlanLine } from './switchInput.ts';

export type FortiLinkDeployment = ManagedFortiLinkInput | FortiLinkPairInput;

export function isFortiLinkDeployment(settings?: DeploymentInput): settings is FortiLinkDeployment {
  return settings?.kind === 'fortilink-managed' || settings?.kind === 'fortilink-split' ||
    settings?.kind === 'fortilink-mclag' || isFgcpFortiLink(settings);
}

const format = switchInputFormat('FortiSwitchOS')!;
const sides = ['a', 'b'] as const;
const unsafeText = /[\x00-\x1f\x7f\x85\u2028\u2029]/;

function directSwitch(device: DeviceCatalogEntry, settings: ManagedFortiLinkInput) {
  return managedFortiSwitchOptions(device).find(({ model, version, build }) => model === settings.switchModel &&
    version === settings.switchVersion && build === settings.switchBuild);
}

function portOptions(device: DeviceCatalogEntry | undefined, reserved: readonly { port: string }[]): Port[] {
  return device?.ports.filter(({ name, physical, vlan, cliNameVerified }) =>
    physical && vlan && cliNameVerified !== false && reserved.every(({ port }) => name !== port)) ?? [];
}

export function fortiLinkEditorInput(device: DeviceCatalogEntry, settings: FortiLinkDeployment) {
  if (settings.kind === 'fortilink-managed') {
    const model = directSwitch(device, settings);
    const hardware = directFortiLinkHardware(device);
    const portReady = Boolean(model && hardware && fortilinkSwitchPorts(model, hardware.fortiLinkMedium)
      .some(({ name }) => name === settings.switchPort));
    const plan = planDirectFortiLinkNetwork(settings, device, portReady ? model : undefined);
    return { format, vlans: plan.vlans, issues: plan.issues, ports: {
      a: portReady ? portOptions(model, [{ port: settings.switchPort }]) : [], b: [],
    }, usedPorts: { a: fortiLinkUsedPorts(plan.ports), b: new Set<string>() },
    ready: { a: portReady, b: false } };
  }

  const options = managedFortiSwitchOptions(device, fortiLinkPairMode(settings));
  const a = options.find(({ model }) => model === settings.a.model);
  const b = options.find(({ model }) => model === settings.b.model);
  const plan = planFortiLinkSplitNetwork(device, settings);
  return { format, vlans: plan.vlans, issues: plan.issues, ports: {
    a: portOptions(a, fortiLinkSplitReserved(settings.a)), b: portOptions(b, fortiLinkSplitReserved(settings.b)),
  }, usedPorts: {
    a: fortiLinkUsedPorts(plan.assignments.a), b: fortiLinkUsedPorts(plan.assignments.b),
  }, ready: { a: Boolean(a), b: Boolean(b) } };
}

function hasInput(row: SwitchDesignRow) {
  if (row.type === 'vlan') return Boolean(row.id.trim() || row.name.trim());
  return Boolean(row.id.trim() || row.portsA.trim() || row.portsB.trim() || (row.type === 'lacp' && row.lacp === 'passive') || !row.membership ||
    row.membership.mode !== 'access' || row.membership.vlanId || row.membership.taggedIds.length || row.membership.tagNative);
}

type AddedLine = { value: string; sourceRow: number };

function appendLines(previous: string, lines: readonly AddedLine[]) {
  if (!lines.length) return { value: previous, sources: [] as number[], offset: 0 };
  const prefix = previous && !previous.endsWith('\n') ? previous + '\n' : previous;
  return { value: prefix + lines.map(({ value }) => value).join('\n'), sources: lines.map(({ sourceRow }) => sourceRow),
    offset: prefix.split(/\r?\n/).length - 1 };
}

function withSplitPorts<T extends FortiLinkPairInput>(settings: T, vlans: string, a: string, b: string): T {
  return { ...settings, vlans, a: { ...settings.a, ports: a }, b: { ...settings.b, ports: b } };
}

export function planLiveFortiLink(project: ProjectInput, device: DeviceCatalogEntry,
  rows: readonly SwitchDesignRow[]): { project: ProjectInput } & LiveSwitchFeedback {
  const { deployment } = project;
  if (!isFortiLinkDeployment(deployment)) return { project };

  const entries = rows.flatMap((row, index) => hasInput(row) ? [{ row, sourceRow: index + 1 }] : []);
  if (!entries.length) return { project };

  const fail = (message: string, sourceRow?: number) => ({ project, message, sourceRow });
  for (const { row, sourceRow } of entries) {
    const fields = row.type === 'vlan' ? [row.id, row.name] : [row.id, row.portsA, row.portsB];
    if (fields.some((value) => unsafeText.test(value))) return fail('Mỗi ô chỉ dùng một dòng.', sourceRow);
    if (row.type === 'lacp' && !/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(row.id.trim())) {
      return fail('Nhập tên nhóm LACP từ 1–15 ký tự, bắt đầu bằng chữ, gồm chữ, số, gạch ngang hoặc gạch dưới.', sourceRow);
    }
  }
  const input = fortiLinkEditorInput(device, deployment);
  const vlans = switchBatchVlans(entries.map(({ row, sourceRow }) => ({
    type: row.type, line: sourceRow, values: { ID: row.id.trim(), Name: row.name.trim() },
  })), Array.from(input.vlans, ([id, name]) => ({ id, name })));
  if ('error' in vlans) {
    const parts = /^Dòng (\d+): (.*)$/u.exec(vlans.error);
    return parts ? fail(parts[2], Number(parts[1])) : fail(vlans.error);
  }

  const direct = deployment.kind === 'fortilink-managed';
  const pairedMclag = deployment.kind === 'fortilink-mclag' || deployment.kind === 'fgcp-fortilink-mclag';
  const addedPorts: Record<(typeof sides)[number], AddedLine[]> = { a: [], b: [] };
  for (const { row, sourceRow } of entries) {
    if (row.type === 'vlan') continue;
    if (!row.membership) return fail('Cổng FortiLink managed dùng chế độ Access hoặc Trunk.', sourceRow);
    const selections = { a: row.portsA.trim(), b: row.portsB.trim() };
    if (!selections.a && !selections.b) return fail('Chọn cổng hoặc dải cổng.', sourceRow);
    if (direct && selections.b) return fail('Thiết kế FortiLink trực tiếp chỉ có một switch.', sourceRow);
    const lag = row.type === 'lacp';
    if (lag && row.lacp !== 'active' && row.lacp !== 'passive') return fail('Chọn Active hoặc Passive cho LACP.', sourceRow);
    const scope = row.lagScope ?? (pairedMclag ? 'mclag' : 'a');
    if (lag && scope === 'mclag' && (!pairedMclag || !selections.a || !selections.b)) {
      return fail('Nhóm MCLAG cần topology FortiLink MCLAG và ít nhất một cổng trên mỗi switch.', sourceRow);
    }
    if (lag && scope !== 'mclag' && (!selections[scope] || selections[scope === 'a' ? 'b' : 'a'])) {
      return fail(`Nhóm LACP này dùng riêng cổng trên switch ${scope.toUpperCase()}.`, sourceRow);
    }

    const membership = switchBatchMembership({
      Mode: row.membership.mode, VLAN: row.membership.vlanId, Tagged: row.membership.taggedIds.join('+'),
      'Native tagged': row.membership.tagNative ? 'tagged' : '',
    }, format, vlans.vlanById);
    if (typeof membership === 'string') return fail(membership, sourceRow);

    for (const side of sides) {
      const selection = selections[side];
      if (!selection) continue;
      if (!input.ready[side]) return fail(direct ? 'Chọn đúng model và cổng uplink của FortiSwitch.'
        : `Chọn model FortiSwitch ${side.toUpperCase()} theo danh mục của FortiGate.`, sourceRow);
      const { mode, primary, tagged, tagNative } = membership;
      const value = switchPortLine(format, selection.replaceAll(',', '+'), mode, primary, tagged, tagNative);
      if (!value) return fail('Kiểm tra VLAN và chế độ cổng.', sourceRow);
      addedPorts[side].push({ value: lag ? `${scope === 'mclag' ? 'mclag' : 'lacp'},${row.id.trim()},${row.lacp},${value}` : value, sourceRow });
    }
  }

  const vlanLines = appendLines(deployment.vlans, vlans.addedVlans.map(({ vlan, line }) => ({
    value: switchVlanLine(format, vlan), sourceRow: line,
  })));
  const portsA = appendLines(direct ? deployment.ports : deployment.a.ports, addedPorts.a);
  const portsB = appendLines(direct ? '' : deployment.b.ports, addedPorts.b);
  if (![vlanLines, portsA, portsB].some(({ sources }) => sources.length)) return { project };

  const candidate = direct ? { ...deployment, vlans: vlanLines.value, ports: portsA.value }
    : withSplitPorts(deployment, vlanLines.value, portsA.value, portsB.value);
  const checked = candidate.kind === 'fortilink-managed' ? planDirectFortiLinkNetwork(candidate, device, input.ready.a ? directSwitch(device, candidate) : undefined)
    : planFortiLinkSplitNetwork(device, candidate);
  const issue = newSwitchError(input.issues, checked.issues);
  if (!issue) return { project: { ...project, deployment: candidate } };

  const keys = { 'deployment.vlans': vlanLines, 'deployment.ports': portsA, 'deployment.a.ports': portsA, 'deployment.b.ports': portsB };
  const field = keys[issue.path as keyof typeof keys];
  const sourceRow = field && issue.line !== undefined ? field.sources[issue.line - field.offset - 1] : undefined;
  const sideLabel = issue.path === 'deployment.a.ports' ? 'Switch A · ' : issue.path === 'deployment.b.ports' ? 'Switch B · ' : '';
  return fail(sideLabel + (sourceRow === undefined ? issue.message : issue.message.replace(/^Dòng \d+:\s*/u, '')), sourceRow);
}
