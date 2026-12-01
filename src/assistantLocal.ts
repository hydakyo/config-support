import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import { foldLocalText, localClauseReader } from './assistantLocalClauses.ts';
import { planFortiHaDesign, planFortiHaEdit, splitFortiHaDesign } from './assistantFortiHaDesign.ts';
import { catalogNamePrefix } from './assistantCatalog.ts';
import { resolveAssistantDevice } from './assistantIntent.ts';
import type { WorkspaceDraft } from './draft.ts';

// Every clause must be consumed. Leave free-form designs to the hosted planner as a whole.
export function readLocalClauses(turns: readonly string[]) {
  const text = turns.join(', ').normalize('NFC');
  if (/(?:^|\s)(?:đừng|dừng)(?=\s|$)/iu.test(text) || /\b(?:khong|khong duoc|huy|bo qua)\b/i.test(foldLocalText(text))) return;
  const reader = localClauseReader(text);
  const { take } = reader;
  let recognized = false;
  const baseline: Record<string, string> = {};
  const vlans: NonNullable<AssistantWorkspacePatch['vlans']> = [];
  let hostname: string | undefined;
  while (reader.rest) {
    let m: RegExpExecArray | undefined;
    if (/^(?:FG|FortiGate)[ -](?:VM|ARM)/i.test(reader.rest)) {
      const model = catalogNamePrefix(reader.rest);
      if (!model || !reader.consume(model.length)) return;
      recognized = true;
      continue;
    }
    if (take(/^(?:(?:tao|dung|them|cap nhat|doi|dat|chinh|ap dung|cau hinh|cho|voi|va|sang|thanh|giup toi|giup minh|tren)\b)/i)) continue;
    if (take(/^baseline(?:\s+(?:khuyen nghi|mac dinh|FGT-BL-001))?\b/i)) { recognized = true; continue; }
    if (take(/^(?:FortiGate[ -]*|FG-)[0-9]+[A-Z](?:-[A-Z0-9]+)?\b/i) ||
        take(/^(?:(?:FortiOS|firmware|version|phien ban)\s*[:=]?\s*)?\d+\.\d+\.\d+\b/i) ||
        take(/^build\s*[:=]?\s*\d+\b/i) || take(/^rev(?:ision)?\s*[:=]?\s*\d+\b/i)) { recognized = true; continue; }
    if ((m = take(/^hostname\s*[:=]?\s+([a-z0-9][a-z0-9_.-]*[a-z0-9]|[a-z0-9])/i, [1]))) { hostname = m[1]; recognized = true; continue; }
    if ((m = take(/^(?:idle(?:\s+timeout)?|timeout(?:\s+quan tri)?|admin timeout)\s*[:=]?\s*(\d+)\s*(?:phut|min(?:utes?)?)\b/i))) {
      baseline.idleMinutes = m[1]; recognized = true; continue;
    }
    if ((m = take(/^(?:mui gio|timezone)\s*[:=]?\s*(Viet Nam|Vietnam|UTC\+0?7(?::00)?|UTC)\b/i))) {
      baseline.timezone = m[1].toUpperCase() === 'UTC' ? 'utc' : 'vietnam'; recognized = true; continue;
    }
    if (take(/^TLS quan tri 1\.2 va 1\.3/i)) { baseline.tls = 'modern'; recognized = true; continue; }
    if ((m = take(/^NTP(?:\s+(chinh|phu))?\s*[:=]?\s+([a-z0-9.-]*[a-z0-9])/i, [2]))) {
      baseline[m[1]?.toLowerCase() === 'phu' ? 'ntpSecondary' : 'ntpPrimary'] = m[2]; recognized = true; continue;
    }
    if ((m = take(/^VLAN\s*(\d+)\s+(?:ten\s+)?([A-Za-z0-9_-]+)\s+tren\s+([A-Za-z0-9_.-]+)[,\s]+(?:IP\s+)?(\d+\.\d+\.\d+\.\d+\/\d+)/i, [2, 3]))) {
      vlans.push({ vlanId: m[1], name: m[2], parent: m[3], cidr: m[4], alias: '' }); recognized = true; continue;
    }
    return;
  }
  return recognized ? { baseline, hostname, vlans } : undefined;
}

export function localFortiGatePlan(turns: readonly string[], workspace: WorkspaceDraft, bound: boolean, lastQuestion?: string): AssistantPlan | undefined {
  if (bound) {
    const edit = planFortiHaEdit(turns, workspace.project);
    if (edit) return edit;
  }
  const last = turns.at(-1) ?? '';
  const input = lastQuestion?.startsWith('Bạn muốn đặt hostname nào') && /^[a-z][a-z0-9.-]*$/i.test(last)
    ? [...turns.slice(0, -1), 'hostname ' + last] : turns;
  const topology = splitFortiHaDesign(input[0] ?? '');
  const fields = readLocalClauses(topology ? [topology.header] : input);
  if (!fields) return;
  const selected = resolveAssistantDevice(turns, bound ? workspace.project.device : undefined);
  const ask = (question: string): AssistantPlan => ({ workspacePatch: {}, clarifications: [question], assumptions: [], message: '' });
  if (!selected.entry) return ask(selected.question!);
  if (!selected.entry.fortios) return;
  const { model, vendor, version, build, hardwareRevision } = selected.entry;
  const sameDevice = bound && workspace.project.device.model === model;
  const hostname = fields.hostname ?? (sameDevice ? workspace.project.device.hostname : '');
  if (!hostname) return ask(`Bạn muốn đặt hostname nào cho ${model}?`);
  const patch: AssistantWorkspacePatch = { device: { model, vendor, version, build, hardwareRevision, hostname },
    baseline: fields.baseline, profile: 'standard' };
  if (topology) {
    const prior = workspace.project.device;
    if (fields.vlans.length || (bound && (prior.model !== model || prior.version !== version || prior.build !== build ||
        prior.hardwareRevision !== hardwareRevision || prior.hostname.toLowerCase() !== hostname.toLowerCase() ||
        (workspace.project.deployment && workspace.project.deployment.kind !== 'fortigate-ha')))) return;
    if (bound) patch.profile = workspace.project.profile;
    return planFortiHaDesign(topology.network, input.slice(1), selected.entry, patch, bound ? workspace.project : undefined);
  }
  if (fields.vlans.length) patch.vlans = fields.vlans.map(row => ({ ...row,
    alias: sameDevice ? workspace.project.vlans.find(old => old.name === row.name)?.alias ?? '' : '' }));
  const details = [fields.baseline.timezone && `múi giờ ${fields.baseline.timezone === 'utc' ? 'UTC' : 'Việt Nam'}`,
    fields.baseline.idleMinutes && `timeout ${fields.baseline.idleMinutes} phút`,
    fields.baseline.ntpPrimary && `NTP chính ${fields.baseline.ntpPrimary}`,
    fields.baseline.ntpSecondary && `NTP phụ ${fields.baseline.ntpSecondary}`,
    ...fields.vlans.map(row => `VLAN ${row.vlanId} ${row.name} trên ${row.parent} (${row.cidr})`)].filter(Boolean);
  return { workspacePatch: patch, clarifications: [], assumptions: [],
    message: `Bản nháp ${hostname} dùng baseline FGT-BL-001 cho ${model}, FortiOS ${version} build ${build}.${details.length ? ' Yêu cầu đã ghi nhận gồm ' + details.join(', ') + '.' : ''}` };
}
