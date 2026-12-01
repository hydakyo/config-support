import { catalogNamePrefix } from './assistantCatalog.ts';
import type { AssistantPlan } from './assistantContract.ts';
import { normalizeRequest, resolveAssistantDevice } from './assistantIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import { profiles } from './profiles.ts';

const delimiter = /^(?:[\s,;.!?()·]+|$)/u;
const filler = /^(?:tao|cau hinh|dat|doi|cap nhat|ap dung|dung|cho|tren|voi|va|theo|giup toi|giup minh|thiet bi|switch|firewall|model|sku)\b/i;
const baselineName = /^baseline(?:\s+(?:khuyen nghi|mac dinh|standard))?\b/i;

export function localCatalogBaselinePlan(turns: readonly string[], workspace: WorkspaceDraft, bound: boolean, lastQuestion?: string): AssistantPlan | undefined {
  if (turns.some(turn => /(?:^|\s)(?:đừng|dừng)(?=\s|$)/iu.test(turn.normalize('NFC')))) return;
  const last = turns.at(-1) ?? '';
  const input = lastQuestion?.startsWith('Bạn muốn đặt hostname nào') && /^[a-z][a-z0-9.-]*$/i.test(last)
    ? [...turns.slice(0, -1), 'hostname ' + last] : turns;
  const resolved = resolveAssistantDevice(input, bound ? workspace.project.device : undefined);
  const entry = resolved.entry;
  // The FortiOS planner has its own controls, overrides and baseline standard.
  if (entry?.fortios) return;
  const ask = (question: string): AssistantPlan => ({ message: '', clarifications: [question], assumptions: [], workspacePatch: {} });
  let hostname = '', requested = false, releaseSupplied = false;
  for (const turn of input) {
    let rest = turn.normalize('NFC').trim();
    while (rest) {
      const sep = rest.match(delimiter)?.[0];
      if (sep) { rest = rest.slice(sep.length); continue; }
      const folded = normalizeRequest(rest);
      const host = /^hostname(?:\s*[:=]\s*|\s+)([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)/i.exec(rest);
      const baseline = folded.match(baselineName)?.[0];
      const model = catalogNamePrefix(rest);
      const os = entry?.os && folded.startsWith(entry.os.toLowerCase()) ? entry.os : undefined;
      // Only the matched catalog version may be consumed when generating a design.
      const versionPrefix = folded.match(/^(?:firmware|version|phien ban)\s*[:=]?\s*/)?.[0] ?? '';
      const versionText = folded.slice(versionPrefix.length);
      const spelling = entry && [entry.version, 'v' + entry.version].find((value) => versionText.startsWith(value.toLowerCase()));
      const version = spelling && versionPrefix + spelling;
      const build = entry?.build ? folded.match(/^build\s*[:=]?\s*([a-z0-9.-]*[a-z0-9])/) : undefined;
      const revision = entry?.hardwareRevision ? folded.match(/^rev(?:ision)?\s*[:=]?\s*(\d+)/) : undefined;
      const matched = host?.[0] ?? baseline ?? version ??
        (build?.[1] === entry?.build.toLowerCase() ? build?.[0] : undefined) ??
        (revision?.[1] === entry?.hardwareRevision?.replace(/\D/g, '') ? revision?.[0] : undefined) ??
        // The OS can start with a brand name, for example Cisco ASA.
        os ?? model ?? folded.match(filler)?.[0];
      if (!matched || !delimiter.test(rest.slice(matched.length))) return;
      if (host) hostname = host[1];
      requested ||= Boolean(host || baseline);
      releaseSupplied ||= Boolean(version || build);
      rest = rest.slice(matched.length);
    }
  }
  if (!requested) return;
  if (!entry) return ask(resolved.question!);
  if (!hostname && bound && workspace.project.device.model === entry.model) hostname = workspace.project.device.hostname;
  if (!hostname) return ask(`Bạn muốn đặt hostname nào cho ${entry.model}?`);
  const { vendor, model, version, build, hardwareRevision } = entry;
  const assumeRelease = !releaseSupplied && !(bound && workspace.project.device.model === model && workspace.project.device.version === version);
  return {
    message: `Đã soạn baseline ${model} cho ${hostname} theo bộ sinh ${entry.os} ${version}.`,
    clarifications: [], assumptions: assumeRelease ? [`Dùng bản ${version} cho bản nháp vì catalog chỉ có một phiên bản phù hợp.`] : [],
    workspacePatch: { device: { vendor, model, version, build, hardwareRevision, hostname }, profile: profiles[0].id },
  };
}
