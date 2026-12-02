import type { AssistantWorkspacePatch } from './assistantContract.ts';
import { localCatalogBaselinePlan } from './assistantCatalogBaseline.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { localSwitchIntent } from './assistantSwitchIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import { nxosVniMappings } from './platforms/nxos.ts';

const rangeEnd = String.raw`(?:\s*(?:[-–—]|\b(?:den|toi|to)\b)\s*(\d+))?`;
const vlanRange = String.raw`vlan\s*(\d+)` + rangeEnd;
const vniRange = String.raw`(?:l2\s+)?vni\s*(\d+)` + rangeEnd;
const join = String.raw`\s*(?:,\s*|gan\s+|map\s+|anh xa\s+|sang\s+|thanh\s+|voi\s+|to\s+|->\s*|→\s*)?`;
const endOfMapping = String.raw`(?=$|[^\w.-]|\.(?=\s|$))`;
const vlanToVni = new RegExp(String.raw`(?<![\w.-])` + vlanRange + join + vniRange + endOfMapping +
  String.raw`|(?<![\w.-])vni\s+cua\s+` + vlanRange + join + String.raw`(\d+)` + rangeEnd + endOfMapping, 'gi');

export function requestsVni(text: string) {
  return /(?<![\w.-])(?:vxlan|vni)(?=$|[^\w.-]|\.(?=\s|$))/.test(normalizeRequest(text));
}

export function unsupportedVniScope(text: string) {
  const words = normalizeRequest(text);
  return /\b(?:evpn|nve\d*|vtep|underlay|replication|multicast|l3[ -]?vni|peer[ -]?ip)\b/.test(words) ||
    /\b(?:xoa|go|bo|remove|delete|disable)\s+(?:anh xa|mapping|vxlan|vni|vlan)\b/.test(words);
}

export function readAssistantVniRequest(turns: readonly string[]) {
  const bindings = new Map<string, string>();
  const remaining = turns.map(turn => {
    const source = turn.normalize('NFC');
    const text = normalizeRequest(source);
    if (source.length !== text.length) return source;
    const ranges: { start: number; end: number }[] = [];
    const sameTurn = new Map<string, string>();
    for (const match of text.matchAll(vlanToVni)) {
      const [vlan, lastVlan, vni, lastVni] = match[1] ? match.slice(1, 5) : match.slice(5, 9);
      const vlanStart = Number(vlan), vlanEnd = Number(lastVlan ?? vlan);
      const vniStart = Number(vni), vniEnd = Number(lastVni ?? vni);
      if ([vlan, lastVlan, vni, lastVni].some(value => value && /^0\d/.test(value)) ||
        vlanStart < 2 || vlanEnd > 3967 || vniStart < 1 || vniEnd > 16_777_214 || vlanEnd < vlanStart ||
        vlanEnd - vlanStart !== vniEnd - vniStart) {
        throw new Error('Dải VLAN 2–3967 và dải VNI 1–16777214 phải có cùng số mục, theo thứ tự tăng.');
      }
      for (let offset = 0; offset <= vlanEnd - vlanStart; offset++) {
        const id = String(vlanStart + offset), target = String(vniStart + offset);
        if (sameTurn.has(id) && sameTurn.get(id) !== target) throw new Error('VLAN ' + id + ' có hai VNI khác nhau.');
        sameTurn.set(id, target);
      }
      ranges.push({ start: match.index!, end: match.index! + match[0].length });
    }
    for (const [id, target] of sameTurn) bindings.set(id, target);
    if (!ranges.length) return source;
    let remainder = source;
    for (const { start, end } of ranges.reverse()) remainder = remainder.slice(0, start) + ' ' + remainder.slice(end);
    return remainder.replace(/\b(?:cho\s+)?VXLAN\b/giu, ' ')
      .replace(/(^|[;,!.]\s*)(?:thêm|đổi|gán|ánh xạ)(?=\s|[;,!.]|$)/giu, '$1').trim();
  });
  if (!bindings.size) return;
  if (new Set(bindings.values()).size !== bindings.size) throw new Error('Hai VLAN đang dùng cùng một VNI trong yêu cầu.');
  return { bindings, remaining };
}

type VniRequest = ReturnType<typeof readAssistantVniRequest>;

export function localNexusVniPlan(request: NonNullable<VniRequest>, workspace: WorkspaceDraft, bound: boolean, lastQuestion?: string) {
  const base = localSwitchIntent(request.remaining, workspace, bound, lastQuestion) ??
    localCatalogBaselinePlan(['baseline', ...request.remaining], workspace, bound, lastQuestion);
  if (!base || base.clarifications.length) return base;
  const patch = base.workspacePatch;
  const rows = [...request.bindings].map(pair => pair.join(',')).join('\n');
  return { ...base, message: 'Đã tạo ' + request.bindings.size + ' ánh xạ VLAN–VNI Layer 2 cho ' + patch.device?.hostname + '.',
    workspacePatch: { ...patch, ...(bound && workspace.project.device.model === patch.device?.model ? { profile: workspace.project.profile } : {}),
      platform: { ...patch.platform, vxlanVnis: rows } } };
}

export function checkAssistantVniPlan(request: VniRequest, patch: AssistantWorkspacePatch, previous: string | undefined) {
  const current = nxosVniMappings(previous ?? '', () => undefined);
  let problem = '';
  const updates = nxosVniMappings(patch.platform?.vxlanVnis ?? '', (_field, message) => { problem ||= message; });
  if (problem) return problem;
  for (const [vlan, vni] of updates) {
    if (request?.bindings.get(vlan) !== vni && current.get(vlan) !== vni) return 'Chưa có yêu cầu ánh xạ VLAN ' + vlan + ' vào VNI ' + vni + '.';
  }
  for (const [vlan, vni] of request?.bindings ?? []) {
    if ((updates.get(vlan) ?? current.get(vlan)) !== vni) return 'Thiết kế chưa ánh xạ VLAN ' + vlan + ' vào đúng VNI ' + vni + '.';
  }
}
