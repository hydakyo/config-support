import { devices } from './catalog.ts';
import { findAssistantModelHints } from './assistantCatalog.ts';
import type { AssistantPlan, AssistantWorkspacePatch } from './assistantContract.ts';
import type { DeviceCatalogEntry, DeviceInput } from './model.ts';

type DevicePatch = NonNullable<AssistantWorkspacePatch['device']>;
type TurnTarget = 'device' | 'switch-batch';

export function normalizeRequest(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

export function isFortiLinkRequest(text: string) {
  const words = normalizeRequest(text);
  return (/(?<![\w.-])fortilink(?![\w.-])/.test(words) && !/\b(?:go|bo|thao|tat|don)\s+fortilink\b/.test(words)) ||
    /\b(?:fortigate\b|fg-?\d)/.test(words) && /\b(?:fortiswitch\b|fs-?\d)/.test(words) && /\b(?:managed|quan ly)\b/.test(words);
}

// Both devices can use the same version number, but their builds describe
// different software. Retain that association while resolving the controller.
export function fortiLinkRoleText(text: string, role: 'controller' | 'switch') {
  const markers = [...text.matchAll(/(?<![\w-])(?:fortigate\b|fortiswitch\b|fgt?-?(?=\d)|fs-?(?=\d))/gi)];
  const sections = role === 'controller' ? [text.slice(0, markers[0]?.index ?? text.length)] : [];
  for (const [index, marker] of markers.entries()) {
    const switchSide = /^(?:fs|fortiswitch)/i.test(marker[0]);
    if (switchSide === (role === 'switch')) sections.push(text.slice(marker.index, markers[index + 1]?.index));
  }
  return sections.join(' ');
}

export function requestedScope(text: string): TurnTarget | undefined {
  const words = normalizeRequest(text);
  if (isFortiLinkRequest(text) || /(?<![\w.-])(?:ha|active\s*[/-]\s*passive|stack|stackwise(?:[ -]virtual)?|svl|mlag|mclag|vpc|vcp|virtual chassis|cluster(?:xl)?|vsf|vsx|irf|single[ -]ip)(?![\w.-])/.test(words)) return 'device';
  if (/\b(?:hang loat|nhieu switch|lo switch|(?:hai|ba|bon|nam|muoi|[2-9]|[1-9]\d+)\s+(?:thiet bi\s+)?switch)\b/.test(words)) return 'switch-batch';
  if (/\b(?:mot thiet bi|mot switch|standalone duy nhat|cau hinh rieng cho)\b/.test(words)) return 'device';
}

function includesToken(text: string, token: string) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^a-z0-9.])' + escaped + '(?=$|[^a-z0-9.]|\\.(?:\\s|$))', 'i').test(text);
}

export type AssistantReleaseSelection = { version?: string; build?: string; revision?: string };
type ReleaseResolution = { entry: DeviceCatalogEntry; question?: never; field?: never }
  | { entry?: never; question: string; field: keyof AssistantReleaseSelection };

export function resolveAssistantRelease(model: string, { version = '', build = '', revision = '' }: AssistantReleaseSelection): ReleaseResolution {
  const entries = devices.filter(entry => entry.model === model);
  const releases = version ? entries.filter(entry => entry.version.toLowerCase() === version.toLowerCase()) : entries;
  const builds = build ? releases.filter(entry => entry.build === build) : releases;
  const matches = revision ? builds.filter(entry => entry.hardwareRevision?.replace(/\D/g, '') === revision) : builds;
  if (!matches.length) {
    const field = !releases.length ? 'version' : !builds.length ? 'build' : 'revision';
    return { field, question: `Catalog chưa có tổ hợp ${model} ${[version, build && 'build ' + build, revision && 'Rev' + revision].filter(Boolean).join(' ')}. Bạn kiểm tra lại model và phiên bản trên thiết bị nhé.` } as const;
  }
  if (matches.length !== 1) {
    const versions = [...new Set(matches.map(entry => entry.version))];
    if (versions.length > 1) return { field: 'version', question: `${model} đang chạy phiên bản nào? Catalog có ${versions.slice(0, 8).join(', ')}.` } as const;
    const revisions = [...new Set(matches.map(entry => entry.hardwareRevision).filter(Boolean))];
    if (revisions.length > 1) return { field: 'revision', question: `Bạn dùng revision nào của ${model} (${revisions.join(', ')})?` } as const;
    return { field: 'build', question: `Bạn cho biết build chính xác của ${model} ${versions[0]} nhé.` } as const;
  }
  return { entry: matches[0] };
}

// Only prior, unresolved requests participate. A new SKU starts a new identity scope.
export function resolveAssistantDevice(turns: readonly string[], current?: DeviceInput): ReleaseResolution | { entry?: never; question: string } {
  const fortilink = turns.some(isFortiLinkRequest);
  const switchModels = fortilink && turns.map(turn => findAssistantModelHints(fortiLinkRoleText(turn, 'switch')))
    .flatMap(({ exactModels, unknownModels }) => [...exactModels, ...unknownModels]);
  const targetTurns = switchModels && switchModels.length ? turns.map(turn => fortiLinkRoleText(turn, 'controller')) : turns;
  let model = current?.model;
  let family = false;
  let unknown: string[] = [];
  let first = 0;
  for (const [index, turn] of targetTurns.entries()) {
    const hints = findAssistantModelHints(turn);
    if (hints.unknownModels.length || hints.exactModels.length || hints.familyModels.length) {
      unknown = hints.unknownModels;
      const exact = hints.exactModels.length === 1 ? hints.exactModels[0] : undefined;
      if (!unknown.length && !hints.exactModels.length && model && hints.familyModels.includes(model)) continue;
      if (exact !== model || family) first = index;
      family = !exact;
      model = exact;
    }
  }
  if (unknown.length) return { question: `Catalog chưa có SKU ${unknown.join(', ').toUpperCase()}. Bạn kiểm tra lại mã trên thiết bị nhé.` };
  if (!model) return { question: family ? 'Bạn dùng SKU cụ thể nào? Hãy ghi nguyên mã model trên thiết bị.' : 'Bạn muốn tạo cấu hình cho model/SKU nào?' };
  const entries = devices.filter(entry => entry.model === model);
  const source = targetTurns.slice(first);
  // Resolve the most recent explicit release/build/revision independently.
  let version = '', build = '', revision = '';
  for (const original of source) {
    const text = normalizeRequest(original);
    const versions = [...new Set(entries.map(entry => entry.version))].filter(value => includesToken(text, value));
    const stated = (text.match(/\b(?:fortios|firmware|ios\s*xe|version|phien ban)\s*[:=]?\s*v?(\d[\w.()/-]*)/i)?.[1]
      ?? text.trim().match(/^v?(\d+\.\d+(?:\.[a-z0-9]+)+(?:-?[a-z][a-z0-9.-]*)?)\.?$/i)?.[1])?.replace(/\.$/, '');
    if (versions.length > 1) return { question: `Bạn muốn dùng phiên bản nào cho ${model}?` };
    const givenVersion = versions[0] || stated;
    if (givenVersion && givenVersion !== version) { version = givenVersion; build = ''; }
    build = text.match(/\bbuild\s*[:=]?\s*(\d+)\b/i)?.[1] ?? build;
    revision = text.match(/\brev(?:ision)?\s*[-:=]?\s*(\d+)\b/i)?.[1] ?? revision;
  }
  const sameModel = current?.model === model;
  if (!version && !build && sameModel) version = current.version;
  if (!build && sameModel && version === current.version) build = current.build;
  if (!revision && sameModel && current.hardwareRevision) revision = current.hardwareRevision.replace(/\D/g, '');
  return resolveAssistantRelease(model, { version, build, revision });
}

export function checkPlanTarget(plan: AssistantPlan, turns: readonly string[], currentDevice: DeviceInput | undefined, target: TurnTarget, templateDevice?: DeviceInput) {
  const single = Object.keys(plan.workspacePatch).length > 0;
  if (single && plan.switchBatchPatch) return 'Yêu cầu gồm cả thiết bị riêng và đợt switch. Bạn muốn thực hiện phần nào trước?';
  const batch = plan.switchBatchPatch;
  const scope = turns.map(requestedScope).filter(Boolean).at(-1);
  if (scope === 'switch-batch' && single) return 'Yêu cầu gồm nhiều switch, nhưng bản thiết kế trả về chỉ có một thiết bị. Chưa cập nhật bản nháp. Hãy nhắc lại mẫu và danh sách switch cần tạo.';
  if (scope === 'device' && batch) return 'Yêu cầu cần một thiết kế riêng hoặc một cụm thiết bị. Kết quả trả về dùng mẫu hàng loạt. Bạn xác nhận lại topology cần cấu hình nhé.';
  if (!single && !batch) return;
  const patch = batch ? batch.template?.device : plan.workspacePatch.device;
  const previous = batch ? templateDevice : currentDevice;
  // Adding hosts to a known template does not require restating its SKU.
  if (batch && !batch.template) {
    const hints = findAssistantModelHints(turns.at(-1) ?? '');
    if (!templateDevice || hints.unknownModels.length || hints.familyModels.length || (hints.exactModels.length && !hints.exactModels.includes(templateDevice.model)))
      return 'Bạn muốn gán các switch vào mẫu nào và dùng model nào?';
    return;
  }
  if (!batch && target === 'switch-batch' && !turns.some(turn => findAssistantModelHints(turn).exactModels.length))
    return 'Bạn muốn chỉnh mẫu switch hiện tại hay tạo cấu hình riêng cho một thiết bị? Nếu là thiết bị riêng, cho biết model nhé.';
  const resolved = resolveAssistantDevice(turns, previous);
  if (!resolved.entry) return resolved.question;
  const entry = resolved.entry;
  if ((!patch?.model && entry.model !== previous?.model) ||
    (patch?.model && patch.model !== entry.model) || (patch?.vendor && patch.vendor !== entry.vendor) ||
    (patch?.version && patch.version !== entry.version) || (patch?.build && patch.build !== entry.build) ||
    (patch?.hardwareRevision && patch.hardwareRevision !== entry.hardwareRevision)) {
    return `Thiết kế trả về chưa khớp thiết bị ${entry.model} ${entry.version}. Bạn xác nhận lại model và firmware để tạo đúng bản cấu hình.`;
  }
  // Fill only identities uniquely established by user text and the catalog, including implicit builds.
  const grounded: DevicePatch = { ...patch, vendor: entry.vendor, model: entry.model, version: entry.version,
    build: entry.build, hardwareRevision: entry.hardwareRevision };
  if (!batch) plan.workspacePatch.device = grounded;
  else if (batch.template) batch.template.device = grounded;
}
