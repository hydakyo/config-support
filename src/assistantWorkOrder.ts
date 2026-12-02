import { ForwardingConflict } from './assistantForwarding.ts';
import { resolveNetworkWorkOrder } from './assistantNetworkRequest.ts';
import { triageAssistantWorkOrder } from './assistantTriage.ts';
import type { AssistantAttachment } from './assistantAttachments.ts';
import { normalizeRequest, requestedScope, resolveAssistantDevice } from './assistantIntent.ts';
import { runAssistantNetwork, isAssistantNetworkInput, TopologyAmendmentNeedsAnswer, TopologyAmendmentTextError, updateAssistantNetwork,
  type PendingTopologyAmendment } from './assistantNetwork.ts';
import { readEgressEditAnswer } from './assistantNetworkEgress.ts';
import { looksLikeConfiguration } from './assistantPlanValidation.ts';
import { requestedNetworkChat } from './assistantNetworkChat.ts';
import { runAssistantChange, verifyChangeSnapshot, type ChangeVerification } from './assistantChange.ts';
import { changePlatform, parseChangeAsIs, parseChangeTarget, type ChangeFacts, type ChangeValues, type ChangeKey } from './assistantChangeParser.ts';
import { createChangeBaseline, listChangeBaselines, resolveChangeBaselines, saveChangeBaseline } from './assistantChangeRegistry.ts';
import type { BaselineLevel } from './assistantChangeRegistry.ts';
import { isRoutingOrder, runRoutingIntent, routingFollowup, routingWorkResult } from './assistantRoutingIntent.ts';
import { RoutingTextError } from './assistantRoutingFields.ts';
import { compileFortiWan, isFortiWanIntent } from './assistantFortiWan.ts';
import { amendPolicyEgress, compileFortiServices, isFortiServiceIntent } from './assistantFortiServices.ts';
import { applyAssistantWorkspacePatch, assistantHasBlockingErrors } from './assistantPatch.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import type { NetworkFactoryReview, NetworkHaCapture, NetworkResult } from './assistantNetwork.ts';
import type { WorkspaceDraft } from './draft.ts';
import type { DeviceInput, ExportFile } from './model.ts';
import { validHostname } from './validator.ts';

export interface LocalWorkResult {
  title: string;
  summary: string;
  files: ExportFile[];
  previewFiles?: NetworkResult['previewFiles'];
  topology?: string;
  continuation?: string;
  previousTarget?: ChangeValues;
  verification?: ChangeVerification;
  routingReview?: string;
  routingOrder?: string;
  routingNeedsInterpretation?: boolean;
  serviceOrder?: string;
  factoryReviewHosts?: string[];
  topologyReviewed?: string[];
  topologyNeedsInterpretation?: boolean;
  topologyAmendment?: PendingTopologyAmendment;
}
const describe = (message: string): LocalWorkResult => ({ title: 'Dữ liệu cho yêu cầu', summary: message, files: [] });
const sourceName = /(?:as[-_ ]?is|running|startup|backup|current|hien[-_ ]?trang)/;
const targetName = /(?:baseline|target|to[-_ ]?be|hardening)/;
export const changeExample = 'Brownfield FG-201G FortiOS 7.6.7 hostname FW-HQ\nĐổi timeout 10 phút';
const reviewOnly = /^(?:(?:tao|sinh|gen|kiem tra|xac minh|ra soat|doi chieu|doc|lap|xuat|phan tich)(?: lai)?\s+)?(?:(?:goi|cau hinh|topology|thiet ke|lld|planning|theo|tu|trong|cac|du lieu|tep|file|bang|dinh kem|nay|mang|cho toi|va|hien tai|dang sua)(?:\s+|(?=[.!]?$)))+[.!]?$/;
const reloadTopology = /^(?:nap lai|tai lai|thay the)\s+(?:topology|thiet ke|cau hinh)(?: hien tai)?\s+(?:tu|bang)\s+(?:cac )?(?:file|tep|bang)(?: (?:planning|dinh kem|goc|moi))*[.!]?$/;
const verificationRequest = /^(?:kiem tra|doi chieu|xac minh|verify)(?: lai)?(?: cau hinh| ket qua)?\s+(?:sau|post)\s+(thay doi|trien khai|khoi phuc|hoan tac|rollback)[.!]?$/;
const observationName = (phase: 'after' | 'rollback', name: string) => (phase === 'after'
  ? /(?:^|[_. -])(?:after|post[-_ ]?change)(?=[_. -]|$)/i
  : /(?:^|[_. -])(?:post[-_ ]?rollback|after[-_ ]?rollback)(?=[_. -]|$)/i).test(name);


export function followNetwork(source: string, instructions: string, review?: NetworkFactoryReview, captures: NetworkHaCapture[] = []): LocalWorkResult {
  const active = instructions ? resolveNetworkWorkOrder(source, instructions) ?? updateAssistantNetwork(source, instructions) : source;
  const result = runAssistantNetwork(active, review, captures);
  const files = result.ready ? result.files : result.stageFiles ?? [];
  const exported = new Set(files.map(file => file.name));
  const topologyReviewed = review?.input === active ? review.hosts.filter(host => !host.startsWith('HA-PORTS:')) : undefined;
  const next = result.factoryReviewHosts.length ? '\nSau khi hoàn tất các mục đang chờ xác nhận, nhắn “Tôi đã đối chiếu điều kiện topology”.'
    : result.stage ? '\nKhi cụm đã đồng bộ, nhắn “Xác minh Primary <hostname>” để xem lệnh đọc và dán kết quả từ Primary.' : '';
  return { title: result.stage ? 'Topology · gói chuẩn bị HA' : 'Topology · gói theo thiết bị', summary: result.summary + next,
    files, previewFiles: result.previewFiles?.filter(file => !exported.has(file.name)), topologyReviewed,
    topology: result.ready || result.stage || result.factoryReviewHosts.length ? active : undefined, factoryReviewHosts: result.factoryReviewHosts };
}

export function holdTopologyAmendment(previous: LocalWorkResult, error: unknown): LocalWorkResult | undefined {
  if (!previous.topology || !(error instanceof TopologyAmendmentNeedsAnswer) ||
      error.amendment.orders.some(order => looksLikeConfiguration(order, 1))) return;
  return { ...previous, title: 'Topology · chờ bổ sung', summary: error.message, files: [], previewFiles: undefined,
    factoryReviewHosts: undefined, topologyNeedsInterpretation: false, topologyAmendment: error.amendment };
}

export function deliverTopologyAmendment(source: string, previous: LocalWorkResult, attachments: readonly AssistantAttachment[], draft: WorkspaceDraft) {
  const review = source === previous.topology && previous.topologyReviewed?.length
    ? { input: source, hosts: previous.topologyReviewed } : undefined;
  const result = runLocalWorkOrder('Kiểm tra cấu hình này', attachments, draft, false, source, review);
  if (!result || (!result.files.length && !result.previewFiles?.length))
    throw Error(result?.summary ?? 'Chưa biên dịch được topology vừa sửa.');
  return result;
}
function keyParts(spec: string) {
  const match = /^([\p{L}\p{N}][\p{L}\p{N} ._-]{0,63})@([\w.-]{1,32})$/u.exec(spec.trim());
  if (!match) throw new Error('Ghi rõ tên và phiên bản, ví dụ BANK@1.');
  return { id: match[1], version: match[2] };
}
function prepareOrder(text: string, current?: DeviceInput, asIsText?: string) {
  let project: string | undefined, save: string | undefined, level: BaselineLevel = 'personal', header = '', mode = '', locks: string[] = [];
  const selected: string[] = [], desired: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim(), m;
    if (!line) continue;
    if ((m = /^(?:Dự án|Project)\s+(.+)$/iu.exec(line))) { if (project) throw Error('Có hai tên dự án.'); project = m[1]; continue; }
    if ((m = /^(?:Lưu baseline|Save baseline)\s+(.+?)(?:\s+\[(personal|project|device|vendor)\])?$/iu.exec(line))) {
      if (save) throw Error('Mỗi lượt lưu một phiên bản baseline.'); save = m[1]; level = m[2]?.toLowerCase() as BaselineLevel || 'personal'; continue;
    }
    if ((m = /^(?:Dùng baseline|Áp dụng baseline|Use baseline)\s+(.+)$/iu.exec(line))) { selected.push(m[1]); continue; }
    if ((m = /^(?:Khóa|Lock)\s+(.+)$/iu.exec(line))) { locks.push(...m[1].split(/[, ]+/).filter(Boolean)); continue; }
    if ((m = /^(Brownfield|Compliance|Đối chiếu|Thiết bị mới|Greenfield|Migration|Di trú)\b[\s,:-]*/iu.exec(line))) {
      if (mode) throw Error('Chọn một chế độ cho mỗi tác vụ.'); mode = normalizeRequest(m[1]); line = line.slice(m[0].length).trim();
    }
    if (!line) continue;
    // A header has only device identity. Never drop an instruction following hostname.
    const changeOn = /^(.*?(?:timeout|hostname|múi giờ|NTP|DNS|TLS).*?)\s+(?:cho|trên)\s+(.+)$/iu.exec(line);
    if (changeOn) { desired.push(changeOn[1]); line = changeOn[2]; }
    line = line.replace(/\s+(?:theo|từ)\s+(?:file |tệp )?(?:running-config|hiện trạng)(?:\s+đính kèm)?[.!]?$/iu, '').replace(/\s+chạy\s+(?=FortiOS|IOS|Junos|NX-OS)/iu, ' ');
    if (asIsText && !/\bhostname\b/i.test(line)) {
      const maybe = resolveAssistantDevice([line]);
      if (maybe.entry) {
        const hardware = maybe.entry;
        const capture = parseChangeAsIs({ vendor: hardware.vendor, model: hardware.model, version: hardware.version, build: hardware.build, hardwareRevision: hardware.hardwareRevision, hostname: '' }, asIsText);
        const knownHost = capture.facts.hostname?.value;
        if (knownHost) line += ' hostname ' + knownHost;
      }
    }
    const id = /^(.+?)\s*[, ]\s*hostname\s+([A-Za-z0-9-]+)(?=$|[,.]\s|\.$)(.*)$/iu.exec(line);
    if (id && !/^(?:đổi|thay|đặt|rename|change)\s/iu.test(line)) {
      if (header) throw Error('Có nhiều thiết bị. Dùng topology hoặc tách từng bản hiện trạng.');
      header = (id[1] + ' hostname ' + id[2]).trim();
      if (id[3].replace(/^[,. ]+/, '').trim()) desired.push(id[3].replace(/^[,. ]+/, '').trim());
    } else desired.push(line);
  }

  const identified = resolveAssistantDevice(header ? [header] : [], current);
  if (!identified.entry) throw Error(identified.question);
  const entry = identified.entry;
  const identityPrefix = header.split(/\s+hostname\s+/i)[0];
  // Match the entire identity prefix against known catalog spellings and release tokens.
  if (header) {
    const normalize = (s: string) => normalizeRequest(s).replace(/[^a-z0-9]/g, '');
    let rest = normalize(identityPrefix.replace(/^(?:thiết bị|device)\s+/iu, ''));
    const candidates = [entry.product, entry.product.replace(/\s*\([^()]+\)\s*$/u, ''), entry.model, entry.model.replace(/^FG-/, 'FortiGate '), entry.vendor + ' ' + entry.model].map(normalize).sort((a, b) => b.length - a.length);
    const name = candidates.find(n => n && rest.startsWith(n));
    if (!name) throw Error('Dòng thiết bị chỉ gồm model, firmware, build/revision nếu có và hostname. Ghi thay đổi trên dòng riêng.');
    rest = rest.slice(name.length);
    for (const token of [entry.os, 'firmware', 'version', entry.version, entry.build && 'build' + entry.build, entry.hardwareRevision].filter((s): s is string => Boolean(s))) {
      if (rest.startsWith(normalize(token))) rest = rest.slice(normalize(token).length);
    }
    if (rest) throw Error('Dòng nhận diện thiết bị có phần chưa hiểu. Ghi mục tiêu cấu hình trên dòng riêng.');
    if (!normalize(identityPrefix).includes(normalize(entry.version)) && !current) throw Error('Cần firmware trong dòng nhận diện để đối chiếu đúng thiết bị.');
  }
  const hostname = header ? header.match(/\shostname\s+(\S+)$/i)![1] : current?.hostname ?? '';
  if (!validHostname(hostname)) throw Error('Cần hostname hiện tại để gắn dữ liệu với đúng thiết bị.');
  if (locks.length && !save) throw Error('Chỉ gắn khóa khi lưu một phiên bản baseline.');
  const { vendor, model, version, build, hardwareRevision } = entry;
  return { device: { vendor, model, version, build, hardwareRevision, hostname }, entry, mode, locks, selected, level, save, project, desired: desired.join('\n') };
}

function runMigration(text: string, attachments: readonly AssistantAttachment[]) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const source = lines[1]?.match(/^(?:Nguồn|Source)\s+(.+)$/iu);
  const destination = lines[2]?.match(/^(?:Đích|Destination)\s+(.+)$/iu);
  const transfer = lines[3]?.match(/^(?:Chuyển|Migrate)\s+(.+)$/iu);
  if (!/^(?:migration|di trú)$/iu.test(lines[0]) || lines.length !== 4 || !source || !destination || !transfer)
    throw Error('Dùng bốn dòng: Migration, Nguồn MODEL VERSION hostname NAME, Đích MODEL VERSION hostname NAME, Chuyển tên các trường. Đính kèm source.cfg và destination.cfg.');
  const old = prepareOrder(source[1]), next = prepareOrder(destination[1]);
  if (old.desired || next.desired || !old.device.hostname || !next.device.hostname) throw Error('Dòng Nguồn và Đích chỉ chứa danh tính thiết bị.');
  const from = attachments.filter(f => /^(?:source|nguon)[._-]/.test(normalizeRequest(f.name)));
  const to = attachments.filter(f => /^(?:destination|dich)[._-]/.test(normalizeRequest(f.name)));
  if (from.length !== 1 || to.length !== 1 || attachments.length !== 2) throw Error('Cần đúng hai bản trích riêng: source.cfg và destination.cfg.');
  const before = parseChangeAsIs(old.device, from[0].text);
  if (before.facts.hostname?.value !== old.device.hostname) throw Error('Hostname trong cấu hình nguồn không khớp thiết bị được giao.');
  const srcPlatform = changePlatform(old.device), dstPlatform = changePlatform(next.device);
  const mapping: Record<string, ChangeKey> = { 'hostname': 'hostname', 'timeout quản trị': 'idleMinutes', 'múi giờ': 'timezone', 'dns chính': 'dnsPrimary', 'dns phụ': 'dnsSecondary', 'ntp chính': 'ntpPrimary', 'ntp phụ': 'ntpSecondary', 'timeout console': 'consoleTimeout', 'timeout vty': 'vtyTimeout' };
  const targets: string[] = [], provenance: string[] = [];
  for (const token of transfer[1].split(',')) {
    const label = token.trim().toLowerCase(), key = mapping[label];
    const fact = key && before.facts[key];
    if (!fact) throw Error('Một trường di trú chưa có adapter hoặc chưa có bằng chứng tại nguồn.');
    const sameConsole = [srcPlatform, dstPlatform].every(p => p === 'ios' || p === 'nxos') && ['consoleTimeout', 'vtyTimeout'].includes(key);
    if (srcPlatform !== dstPlatform && key !== 'hostname' && !sameConsole) throw Error('Chưa xác minh hai nền tảng có cùng ngữ nghĩa cho ' + label + '.');
    const value = key === 'timezone' && fact.value === 'vietnam' ? 'Việt Nam' : fact.value;
    targets.push(label + ' ' + value);
    provenance.push(label + ' · ' + old.device.hostname + ' dòng ' + fact.line + ' → ' + next.device.hostname);
  }
  // Validate source scope/dependencies using the same readback checks as a change on the original system.
  const check = runAssistantChange({ device: old.device, asIs: from[0].text, source: { name: from[0].name, sha256: from[0].sha256 }, target: targets.join('\n'), mode: 'compliance' });
  if (check.status !== 'noop') throw Error(check.messages.join('\n'));
  const result = runAssistantChange({ device: next.device, asIs: to[0].text, source: { name: to[0].name, sha256: to[0].sha256 }, target: targets.join('\n'), mode: 'brownfield' });
  const files = result.files.map(f => ({ name: f.name, text: f.content }));
  if (files.length) files.push({ name: '08-Migration-mapping.md', text: provenance.join('\n') + '\nChỉ các trường được nêu trong yêu cầu thuộc phạm vi di trú. Đối chiếu lại danh tính và hai bản chụp ngay trước khi áp dụng.' });
  return { title: 'Di trú · ' + old.device.hostname + ' → ' + next.device.hostname, summary: result.messages.join('\n'), files };
}

/** Apply a conversational amendment to the last verified local request, then send the whole design through its compiler again. */
export function continueLocalOrder(raw: string, previous?: LocalWorkResult) {
  if (!previous) return raw;
  const routing = previous.routingReview ?? previous.routingOrder;
  if (routing) {
    const amended = routingFollowup(routing, raw);
    if (amended) return amended;
  }
  if (previous.serviceOrder) {
    if (reviewOnly.test(normalizeRequest(raw.trim()))) return previous.serviceOrder;
    const amended = amendPolicyEgress(previous.serviceOrder, raw);
    if (amended) return amended;
    const change = /^(Thêm|Đổi|Cập nhật)\s+((?:Policy|Address|Interface|Static route|SD-WAN (?:member|rule|address))\s+(\S+).*)$/iu.exec(raw.trim());
    if (change) {
      const rows = previous.serviceOrder.split('\n');
      if (normalizeRequest(change[1]) === 'them') return [...rows, change[2]].join('\n');
      const key = /^((?:Policy|Address|Interface|Static route|SD-WAN (?:member|rule|address))\s+\S+)(?:\s|$)/iu.exec(change[2])![1].toLowerCase();
      const index = rows.findIndex(s => (s.toLowerCase() + ' ').startsWith(key + ' '));
      if (index === -1) throw Error('Chưa có đối tượng mang tên/ID đó trong gói hiện tại.');
      rows[index] = change[2];
      return rows.join('\n');
    }
  }
  return raw;
}

// A front-end turn can be a new job, an amendment or a read-only observation.
export function runLocalConversationTurn(raw: string, attachments: readonly AssistantAttachment[], draft: WorkspaceDraft, bound: boolean, previous?: LocalWorkResult): LocalWorkResult | undefined {
  const folded = normalizeRequest(raw.trim());
  const verify = verificationRequest.test(folded);
  const readCurrent = reviewOnly.test(folded);
  const routingScopeReply = (previous?.routingReview || previous?.routingOrder) &&
    /^(?:(?:dung|xac nhan)[, ]+)?(?:day la )?(?:thiet bi moi|greenfield)\b/.test(folded) && !/\b(?:hostname|ten may)\b/.test(folded);
  const fresh = !verify && !readCurrent && !routingScopeReply && ((!attachments.length && requestedNetworkChat(raw)) || isRoutingOrder(raw) ||
    /^(?:brownfield|compliance|doi chieu|greenfield|thiet bi moi|luu baseline|danh sach baseline|topology|migration|di tru)\b/.test(folded) ||
    Boolean(triageAssistantWorkOrder(raw, attachments)));
  const prior = fresh ? undefined : previous;
  const amendment = prior?.topologyAmendment;
  if (prior?.topology && amendment && !readCurrent && !verify) {
    const answer = readEgressEditAnswer(amendment.question, raw);
    if (answer === null) return { ...prior, summary: 'Câu trả lời chưa khớp. ' + amendment.prompt, topologyNeedsInterpretation: false };
    if (answer) {
      const answers = [...amendment.answers.filter(existing => existing.kind !== answer.kind || existing.key !== answer.key), answer];
      try {
        const source = updateAssistantNetwork(prior.topology, amendment.orders, undefined, answers);
        return deliverTopologyAmendment(source, prior, attachments, draft);
      } catch (error) {
        return holdTopologyAmendment(prior, error) ?? { ...prior, topologyNeedsInterpretation: false,
          summary: [error instanceof Error ? error.message : 'Chưa kiểm tra được câu trả lời.', amendment.prompt].join('\n') };
      }
    }
  }
  try {
    if (verify) {
      const result = runLocalWorkOrder(raw, attachments, draft, bound, undefined, undefined, undefined, prior?.verification)!;
      return { ...result, continuation: prior?.continuation, previousTarget: prior?.previousTarget };
    }
    const scoped = prior?.continuation ? prior.continuation + (readCurrent ? '' : '\n' + raw)
      : (readCurrent ? prior?.serviceOrder ?? prior?.routingOrder ?? prior?.routingReview ?? raw : raw);
    const topologyReview = prior?.topology && prior.topologyReviewed?.length
      ? { input: prior.topology, hosts: prior.topologyReviewed } : undefined;
    return runLocalWorkOrder(continueLocalOrder(scoped, prior), attachments, draft, bound, prior?.topology,
      topologyReview, prior?.previousTarget, prior?.verification);
  } catch (error) {
    const held = prior && holdTopologyAmendment(prior, error);
    if (held) return held;
    return { ...prior, title: 'Cần bổ sung dữ liệu', summary: error instanceof Error ? error.message : 'Chưa thể hoàn tất yêu cầu cục bộ.', files: [],
      previewFiles: undefined, factoryReviewHosts: undefined, routingNeedsInterpretation: error instanceof RoutingTextError,
      topologyNeedsInterpretation: Boolean(prior?.topology && error instanceof TopologyAmendmentTextError) };
  }
}

export function runLocalWorkOrder(input: string, attachments: readonly AssistantAttachment[], draft: WorkspaceDraft, bound: boolean, previousTopology?: string, review?: NetworkFactoryReview, previousTarget?: ChangeValues, verification?: ChangeVerification): LocalWorkResult | undefined {
  const text = (triageAssistantWorkOrder(input, attachments) ?? input).trim(), folded = normalizeRequest(text);
  const check = verificationRequest.exec(folded);
  if (check) {
    if (!verification) throw Error('Chưa có yêu cầu brownfield đã đối chiếu trong tác vụ này.');
    const phase = ['khoi phuc', 'hoan tac', 'rollback'].includes(check[1]) ? 'rollback' : 'after';
    const sources = attachments.filter(file => observationName(phase, file.name) &&
      (phase === 'rollback' || !observationName('rollback', file.name)));
    if (sources.length !== 1) throw Error('Đính kèm một bản trích running-config vừa thu với tên ' + (phase === 'after' ? 'after.cfg' : 'post-rollback.cfg') + '.');
    const source = sources[0];
    const result = verifyChangeSnapshot(verification, phase, source.text, { name: source.name, sha256: source.sha256 });
    return { title: 'Kiểm chứng · ' + verification.device.hostname, ...result, verification };
  }
  if (attachments.some(file => observationName('after', file.name) || observationName('rollback', file.name))) {
    throw Error('Tệp hậu kiểm đã được đính kèm. Nhắn “Kiểm tra sau thay đổi” hoặc “Kiểm tra sau rollback”. Gỡ tệp hậu kiểm trước khi sửa thiết kế.');
  }
  if (/^(?:migration|di tru)(?:[\s,:]|$)/.test(folded)) return runMigration(text, attachments);
  if (/^(?:danh sach baseline|baseline da luu|liet ke baseline)[.!?]?$/.test(folded)) {
    const rows = listChangeBaselines();
    return describe(rows.length ? rows.map(r => r.id + '@' + r.version + ' · ' + r.level + ' · ' + r.scope.model + ' ' + r.scope.version + (r.scope.project ? ' · ' + r.scope.project : '')).join('\n') : 'Chưa lưu baseline. Dùng “Lưu baseline BANK@1” kèm thiết bị và giá trị mong muốn.');
  }
  const topologyFiles = attachments.filter(f => isAssistantNetworkInput(f.text));
  const captures: NetworkHaCapture[] = [];
  for (const f of attachments.filter(f => !topologyFiles.includes(f))) {
    const name = /^([a-z0-9-]+)\.(prep|primary)\.(?:txt|log)$/i.exec(f.name);
    if (name) captures.push({ host: name[1], phase: name[2].toLowerCase() as 'prep' | 'primary', text: f.text });
  }
  const inlineTopology = isAssistantNetworkInput(text);
  const reload = reloadTopology.test(folded);
  if (inlineTopology || topologyFiles.length || captures.length || previousTopology || reload) {
    if (topologyFiles.length + captures.length !== attachments.length) throw Error('Tệp đi kèm topology chưa được ánh xạ. Dùng bảng IP/Link hoặc HOST.prep.txt/HOST.primary.txt.');
    if (topologyFiles.length > 1 && topologyFiles.some(f => f.text.startsWith('{'))) throw Error('Mỗi lần chỉ đọc một topology JSON. Nhiều bảng văn bản có thể được ghép theo hostname và mã link.');
    if (inlineTopology && topologyFiles.length && review?.input !== text) throw Error('Có hai nguồn topology. Giữ manifest trong chat hoặc trong tệp đính kèm.');
    const supplied = topologyFiles.map((f, i) => i ? f.text.trim().split(/\r?\n/).slice(1).join('\n') : f.text.trim()).join('\n');
    if (reload && !supplied) throw Error('Đính kèm planning muốn dùng để thay thế thiết kế hiện tại.');
    const source = inlineTopology ? text : (reload ? supplied : previousTopology || supplied);
    if (!source) throw Error('Cần bảng topology của cụm để đối chiếu capture.');
    const instructions = inlineTopology || reload || reviewOnly.test(folded) ? '' : text;
    const next = followNetwork(source, instructions, review ? { ...review, captures } : undefined, captures);
    if (!next.topology && previousTopology) next.topology = previousTopology;
    return next;
  }
  if (!attachments.length && !previousTopology && !(bound && draft.project.deployment)) {
    const routing = runRoutingIntent(text, bound ? draft : undefined);
    if (routing) return routingWorkResult(routing);
  }
  if (!attachments.length && /\b(?:brownfield|running[- ]config|thiet bi dang (?:chay|van hanh)|he thong (?:hien tai|dang van hanh)|cau hinh dang van hanh)\b/.test(folded))
    throw Error('Đính kèm running-config của đúng thiết bị để tạo delta và rollback theo hiện trạng.');
  if (!attachments.length && (requestedNetworkChat(text) || requestedScope(text) === 'switch-batch')) return;
  const relevant = attachments.length || /(?:^|\n)(?:brownfield|greenfield|compliance|doi chieu|migration|di tru|luu baseline|dung baseline|ap dung baseline|thiet bi moi)\b/.test(folded) || isFortiServiceIntent(text) || isFortiWanIntent(text);
  if (!relevant) return;
  const currentFile = attachments.find(f => sourceName.test(normalizeRequest(f.name)));
  const order = prepareOrder(text, bound ? draft.project.device : undefined, currentFile?.text);
  if (bound && draft.project.deployment && order.device.hostname === draft.project.device.hostname) throw Error('Thiết bị gắn với thiết kế HA/cluster. Cần đối chiếu đúng node và trạng thái cụm trước khi thay đổi.');
  const { device, entry, project } = order;
  const asIs = attachments.filter(f => sourceName.test(normalizeRequest(f.name)));
  const targets = attachments.filter(f => targetName.test(normalizeRequest(f.name)) && !asIs.includes(f));
  const rest = attachments.filter(f => !asIs.includes(f) && !targets.includes(f));
  const brown = asIs.length > 0 || ['brownfield', 'compliance', 'doi chieu'].includes(order.mode);
  if (rest.length === 1 && brown && !asIs.length) asIs.push(rest[0]);
  else if (rest.length === 1 && !targets.length && (order.save || order.mode === 'greenfield' || order.mode === 'thiet bi moi')) targets.push(rest[0]);
  else if (rest.length) throw Error('Đặt tên nguồn hiện trạng là running-config.txt và đích là baseline.txt, hoặc gửi bảng có dòng đầu Topology.');
  if (asIs.length > 1 || targets.length > 1) throw Error('Cần một nguồn hiện trạng và một đích cho mỗi thiết bị.');
  if (order.mode && brown && ['greenfield', 'thiet bi moi'].includes(order.mode)) throw Error('Có cả hiện trạng và yêu cầu thiết bị mới. Dùng Brownfield để đối chiếu.');
  let target = order.desired || targets[0]?.text || '';
  const baselines = order.selected.flatMap(spec => {
    const saved = listChangeBaselines();
    if (normalizeRequest(spec) === 'du an') {
      if (!project) throw Error('Ghi một dòng “Dự án TÊN” để gắn đúng baseline.');
      const scoped = saved.filter(r => r.scope.model === device.model && r.scope.version === device.version && r.scope.vendor === device.vendor &&
        r.scope.build === device.build && r.scope.hardwareRevision === device.hardwareRevision &&
        (!r.scope.project || r.scope.project === project) && (!r.scope.hostname || r.scope.hostname === device.hostname));
      if (!scoped.some(r => r.scope.project === project)) throw Error('Chưa lưu baseline dự án cho thiết bị và firmware này.');
      return scoped;
    }
    const key = spec.includes('@') ? keyParts(spec) : { id: spec.trim(), version: undefined };
    const matches = saved.filter(r => r.id.toLowerCase() === key.id.toLowerCase() && (!key.version || r.version === key.version));
    if (matches.length !== 1) throw Error(matches.length ? 'Có nhiều phiên bản của ' + key.id + '. Ghi rõ tên@phiên-bản.' : 'Chưa lưu baseline ' + spec + '. Nhắn “Danh sách baseline” để xem các phiên bản.');
    return matches;
  });
  if (order.desired && targets.length) {
    if (order.save) throw Error('Lưu một Target hoàn chỉnh từ tệp hoặc từ chat trong cùng một phiên bản baseline.');
    baselines.push(createChangeBaseline({ id: 'Baseline đính kèm', version: 'input', level: 'device', project, device, target: targets[0].text }));
    target = order.desired;
  }
  if (order.save) {
    if (brown || baselines.length) throw Error('Khi lưu baseline, chỉ cung cấp Target đã duyệt. Chạy đối chiếu ở lượt riêng.');
    const key = keyParts(order.save);
    const baseline = createChangeBaseline({ ...key, device, target, project, level: order.level, locked: order.locks });
    saveChangeBaseline(baseline);
    return describe('Đã lưu ' + order.save + ' cho ' + device.model + ' ' + device.version + ' · ' + Object.keys(baseline.values).join(', ') + '.');
  }
  if (brown) {
    if (!asIs.length) throw Error('Đính kèm running-config có hostname hiện tại và các trường cần đối chiếu. Tệp được xử lý trên máy.');
    const continuation = [order.mode === 'compliance' || order.mode === 'doi chieu' ? 'Compliance' : 'Brownfield',
      device.model, device.version, device.build ? 'build ' + device.build : '', device.hardwareRevision ?? '', 'hostname', device.hostname].filter(Boolean).join(' ') +
      (project ? '\nDự án ' + project : '') + order.selected.map(spec => '\nDùng baseline ' + spec).join('');
    let desired: ChangeValues = { ...previousTarget };
    let facts: ChangeFacts = {};
    try {
      if (target.trim()) facts = parseChangeTarget(device, target);
    } catch (error) {
      return { ...describe(error instanceof Error ? error.message : 'Chưa thể ánh xạ toàn bộ Target.'), continuation, previousTarget, verification };
    }
    desired = { ...desired, ...Object.fromEntries(Object.entries(facts).map(([key, fact]) => [key, fact.value])) };
    if (previousTarget && Object.keys(previousTarget).length) {
      const old = Object.fromEntries(Object.entries(previousTarget).filter(([key]) => !Object.hasOwn(facts, key)));
      if (Object.keys(old).length) {
        // Carry earlier explicit requests at request priority, with the same policy locks as a new turn.
        const labels: Record<ChangeKey, string> = { hostname: 'hostname', idleMinutes: 'timeout quản trị', timezone: 'múi giờ', tls: 'TLS quản trị', dnsPrimary: 'DNS chính', dnsSecondary: 'DNS phụ', ntpPrimary: 'NTP chính', ntpSecondary: 'NTP phụ', consoleTimeout: 'timeout console', vtyTimeout: 'timeout vty' };
        const retained = Object.entries(desired).map(([key, value]) => labels[key as ChangeKey] + ' ' + (key === 'timezone' && value === 'vietnam' ? 'Việt Nam' : key === 'tls' && value === 'modern' ? '1.2 và 1.3' : value));
        target = retained.join('\n');
      }
    }
    const source = { name: asIs[0].name, sha256: asIs[0].sha256 };
    const result = runAssistantChange({ device, asIs: asIs[0].text, source, target,
      mode: order.mode === 'compliance' || order.mode === 'doi chieu' ? 'compliance' : 'brownfield', baselines, project });
    return { title: 'Hiện trạng và thay đổi · ' + device.hostname, summary: result.messages.join('\n'),
      previousTarget: result.status === 'blocked' ? previousTarget : desired, continuation,
      verification: result.verification,
      files: result.files.map(f => ({ name: f.name, text: f.content })) };
  }
  if (isFortiServiceIntent(target) || isFortiWanIntent(target)) {
    if (!['greenfield', 'thiet bi moi'].includes(order.mode) || baselines.length) throw Error('Dùng dòng đầu “Thiết bị mới MODEL FortiOS VERSION hostname NAME” để tạo riêng gói route và policy.');
    const serviceOrder = ['Thiết bị mới ' + entry.model + ' ' + entry.version + ' build ' + entry.build + (entry.hardwareRevision ? ' ' + entry.hardwareRevision : '') + ' hostname ' + device.hostname, target].join('\n');
    try {
      const { title, summary, files } = isFortiWanIntent(target) ? compileFortiWan(entry, device.hostname, target) : compileFortiServices(entry, device.hostname, target);
      return { title, summary, files, serviceOrder };
    } catch (error) {
      if (!(error instanceof ForwardingConflict)) throw error;
      return { title: 'Đối chiếu route và policy · ' + device.hostname, summary: error.message, files: [], serviceOrder };
    }
  }
  const standardOnly = !baselines.length && !targets.length && /^(?:baseline(?: khuyen nghi| mac dinh| standard)?|)$/i.test(normalizeRequest(target)) && ['greenfield', 'thiet bi moi'].includes(order.mode);
  const settings = standardOnly ? {} : resolveChangeBaselines(device, project, baselines, target);
  const baseline: Record<string, string> = {};
  for (const [key, item] of Object.entries(settings)) {
    if (key === 'hostname') {
      if (device.hostname !== item.value) throw Error('Hostname trong baseline khác thiết bị đích. Ghi rõ hostname mong muốn trong Target.');
    } else if (!entry.fortios && (key === 'consoleTimeout' || key === 'vtyTimeout')) {
      if (settings.consoleTimeout?.value !== settings.vtyTimeout?.value) throw Error('Bộ sinh baseline cần cùng timeout cho console và VTY. Dùng Brownfield cho thay đổi từng dải line.');
    }
    else if (['idleMinutes', 'tls', 'timezone', 'dnsPrimary', 'dnsSecondary', 'ntpPrimary', 'ntpSecondary'].includes(key)) Object.assign(baseline, { [key]: item.value });
    else throw Error('Trường baseline nằm ngoài bộ sinh greenfield.');
  }
  const blank: WorkspaceDraft = { project: { device, profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
  const applied = applyAssistantWorkspacePatch(blank, { device, profile: 'standard', baseline, ...(!entry.fortios && settings.consoleTimeout && { platform: { timeout: settings.consoleTimeout.value } }) });
  const generated = evaluateWorkspace(applied.workspace).result;
  if (applied.rejected || assistantHasBlockingErrors([...applied.issues, ...generated.issues])) throw Error('Thiết kế còn điều kiện chặn. ' + [...applied.issues, ...generated.issues].find(i => i.severity === 'error')?.message);
  return {
    title: 'Baseline hiệu lực · ' + device.hostname, summary: 'Đã tạo baseline theo catalog cho ' + device.hostname + '. ' + Object.keys(settings).length + ' trường có nguồn gốc.',
    files: [...generated.files, { name: '07-Baseline-sources.md', text: Object.entries(settings).map(([k, v]) => k + ' = ' + v.value + ' · ' + v.source).join('\n') }]
  };
}
