import type { AssistantPlan, AssistantSwitchBatchPatch } from './assistantContract.ts';
import { localCatalogBaselinePlan } from './assistantCatalogBaseline.ts';
import { normalizeRequest, resolveAssistantDevice } from './assistantIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import type { CatalogTopology } from './catalogTopology.ts';
import { switchInputFormat } from './switchInput.ts';
import { findAdapter } from './platforms/index.ts';

type Row = NonNullable<NonNullable<AssistantSwitchBatchPatch['template']>['switchRows']>[number];
const portValue = '[a-z0-9/.\\-]+';
const port = '(' + portValue + '(?:\\s*\\+\\s*' + portValue + '|\\s+(?:va|den|toi)\\s+' + portValue + ')*)';
const access = '(?:vao\\s+)?(?:access\\s+)?(?:vlan\\s*)?(\\d+)';
const trunk = 'trunk\\s+native\\s+(?:vlan\\s*)?(\\d+)\\s+(?:tagged|tag|cho phep)\\s+(?:vlan\\s*)?(\\d+(?:[+ ,]+\\d+)*)';
const membership = (primary: string, tagged?: string): Row['membership'] => ({
  mode: tagged === undefined ? 'access' : 'trunk', vlanId: primary,
  taggedIds: tagged?.trim().split(/[+ ,]+/).filter(id => id !== primary) ?? [], tagNative: false,
});

export function localStackIntent(kind: CatalogTopology | 'standalone' | undefined, turns: readonly string[], workspace: WorkspaceDraft,
  bound: boolean, lastQuestion?: string): AssistantPlan | undefined {
  if (kind !== 'cisco-stackwise' && kind !== 'c1300-stack' && kind !== 'huawei-stack' && kind !== 'c1000-single-ip') return;
  const stackName = kind === 'c1000-single-ip' ? 'single[ -]ip(?: management)?' : 'stack(?:wise)?(?: vật lý)?';
  const clause = new RegExp('(?<![\\w.-])(?:cụm\\s+)?' + stackName + '(?:\\s+(?:2|hai)\\s+(?:switch|members?|thiết bị|con))?(?![\\w.-])', 'giu');
  const clauses = turns.map(turn => turn.replace(clause, ' '));
  if (clauses.every((turn, index) => turn === turns[index])) return;
  const planningWorkspace = { ...workspace, project: { ...workspace.project, deployment: undefined } };
  const plan = localSwitchIntent(clauses, planningWorkspace, bound, lastQuestion) ??
    localCatalogBaselinePlan(clauses, planningWorkspace, bound, lastQuestion);
  if (!plan || plan.clarifications.length) return plan;
  return { ...plan, message: `Đã lập cấu hình cụm cho ${plan.workspacePatch.device?.hostname} theo catalog.`,
    workspacePatch: { ...plan.workspacePatch, ...(bound ? { profile: workspace.project.profile } : {}), deployment: { kind } } };
}

export function readSwitchIntentClauses(turns: readonly string[]) {
  const rows: Row[] = [];
  const selections = [
    { expression: new RegExp('^lacp\\s+(\\S+)\\s+(active|passive)\\s+(?:cong|ports?)\\s+' + port + '\\s+' + trunk, 'i'), lag: true, trunk: true },
    { expression: new RegExp('^lacp\\s+(\\S+)\\s+(active|passive)\\s+(?:cong|ports?)\\s+' + port + '\\s+access\\s+' + access, 'i'), lag: true, trunk: false },
    { expression: new RegExp('^(?:cong|ports?)\\s+' + port + '\\s+' + trunk, 'i'), lag: false, trunk: true },
    { expression: new RegExp('^(?:cong|ports?)\\s+' + port + '\\s+access\\s+' + access, 'i'), lag: false, trunk: false },
    { expression: new RegExp('^access\\s+(?:cong|ports?)\\s+' + port + '\\s+' + access, 'i'), lag: false, trunk: false },
  ];
  const remainder = turns.map(turn => {
    const original = turn.normalize('NFC');
    const folded = normalizeRequest(original);
    if (folded.length !== original.length) return original;
    const chunks: string[] = [];
    let index = 0;
    while (index < folded.length) {
      if (index > 0 && !/[\s,;.!?]/.test(folded[index - 1])) { chunks.push(original[index++]); continue; }
      const text = folded.slice(index);
      let end = 0;
      for (const { expression, lag, trunk: isTrunk } of selections) {
        const match = expression.exec(text);
        if (!match || !/^(?:[\s,;.!?]|$)/.test(text.slice(match[0].length))) continue;
        const start = lag ? 3 : 1;
        // Port names, LAG names and VLAN names are identifiers; use the original spelling.
        const parts = new RegExp(expression.source, 'id').exec(text)!;
        const literal = (group: number) => original.slice(index + parts.indices![group][0], index + parts.indices![group][1]);
        const portsA = literal(start).replace(/\s+(?:và|va)\s+/giu, '+').replace(/\s+(?:đến|den|tới|toi)\s+/giu, '-');
        rows.push({ type: lag ? 'lacp' : 'port', id: lag ? literal(1) : '', name: '', portsA,
          portsB: '', lacp: lag ? match[2] : '', membership: membership(match[start + 1], isTrunk ? match[start + 2] : undefined) });
        end = match[0].length;
        break;
      }
      if (!end) {
        const match = /^vlan\s*(\d+)\s+(?:ten\s+)?([a-z0-9_][\w-]*)/id.exec(text);
        if (match && !['access', 'trunk', 'tren', 'cho', 'va', 'cong', 'tagged', 'native'].includes(match[2]) &&
          /^(?:[\s,;.!?]|$)/.test(text.slice(match[0].length))) {
          const [a, b] = match.indices![2];
          rows.push({ type: 'vlan', id: match[1], name: original.slice(index + a, index + b), portsA: '', portsB: '', lacp: '' });
          end = match[0].length;
        }
      }
      if (end) { index += end; chunks.push(' '); } else chunks.push(original[index++]);
    }
    return chunks.join('').replace(/(?:^|[\s,;.])thêm(?=[\s,;.]|$)/giu, ' ').trim();
  });
  return { rows, remainder };
}

// Consume only complete operations. The unconsumed identity / baseline must pass its
// own parser as a whole, so an unrecognized second request cannot silently disappear.
export function localSwitchIntent(turns: readonly string[], workspace: WorkspaceDraft, bound: boolean, lastQuestion?: string): AssistantPlan | undefined {
  const entry = resolveAssistantDevice(turns, bound ? workspace.project.device : undefined).entry;
  if (entry && !switchInputFormat(entry.os)) return;
  if (entry) {
    const adapter = findAdapter(entry);
    const fields = adapter?.fieldsForDevice?.(entry) ?? adapter?.fields ?? [];
    if (!['vlans', 'ports'].every(key => fields.some(field => field.key === key))) return;
  }
  if (bound && workspace.project.deployment && entry?.model === workspace.project.device.model) return;
  const { rows, remainder } = readSwitchIntentClauses(turns);
  if (!rows.length) return;
  const base = localCatalogBaselinePlan(['baseline', ...remainder], workspace, bound, lastQuestion);
  if (!base || base.clarifications.length) return base;
  if (!entry) return;
  if (entry.os === 'Junos OS' && rows.some(row => row.membership?.mode === 'trunk')) return;
  return { ...base, workspacePatch: { ...base.workspacePatch, values: { 'switch-rows': rows } },
    message: `Đã lập thiết kế ${entry.model} cho ${base.workspacePatch.device?.hostname}, gồm ${rows.length} dòng VLAN, cổng hoặc LACP.` };
}
