import { catalogNamePrefix } from './assistantCatalog.ts';
import { normalizeRequest, resolveAssistantDevice } from './assistantIntent.ts';
import { validHostname } from './validator.ts';

const baselineId = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}(?:@[a-z0-9_.-]{1,32})?$/iu;
const currentFile = /(?:as[-_ ]?is|running|startup|backup|current|hien[-_ ]?trang)/;
const filler = /^(?:(?:hãy|vui lòng|nhờ bạn|giúp tôi|giúp mình)\s+)+/iu;

function readIdentity(text: string) {
  let rest = text.replace(/^(?:(?:tạo|sinh|chuẩn bị|lập)\s+(?:baseline|cấu hình)|cấu hình|triển khai|kiểm tra|đối chiếu)(?:\s+giúp (?:tôi|mình))?\s+(?:(?:cho|trên)\s+)?/iu,'')
    .replace(/^(?:trên|cho)\s+/iu,'').replace(/^(?:thiết bị|chiếc|con|firewall|switch)\s+/iu,'');
  let mode: 'Brownfield'|'Thiết bị mới'|undefined;
  const scope = /^(mới|đang vận hành)\s+/iu.exec(rest);
  if (scope) { mode = scope[1].toLowerCase() === 'mới' ? 'Thiết bị mới' : 'Brownfield'; rest = rest.slice(scope[0].length); }
  const name = catalogNamePrefix(rest);
  if (!name || !/^\s/.test(rest.slice(name.length))) return;
  rest = rest.slice(name.length).trim();
  const qualifier = /^(mới|đang vận hành)(?:\s+|$)/iu.exec(rest);
  if (qualifier) {
    const secondMode = qualifier[1].toLowerCase() === 'mới' ? 'Thiết bị mới' : 'Brownfield';
    if (mode && mode !== secondMode) return;
    mode = secondMode; rest = rest.slice(qualifier[0].length);
  }
  rest = rest.replace(/^(?:đang\s+)?(?:chạy|dùng)\s+/iu,'');
  const entry = resolveAssistantDevice([name+' '+rest]).entry;
  if (!entry) return;
  for (const option of [entry.os,'phiên bản','firmware','version']) {
    if (option && rest.toLowerCase().startsWith(option.toLowerCase()+' ')) rest=rest.slice(option.length).trim();
  }
  if (!rest.toLowerCase().startsWith(entry.version.toLowerCase())) return;
  rest=rest.slice(entry.version.length).trim();
  if (entry.build && rest.startsWith('build '+entry.build)) rest=rest.slice(('build '+entry.build).length).trim();
  if (entry.hardwareRevision && rest.startsWith(entry.hardwareRevision)) rest=rest.slice(entry.hardwareRevision.length).trim();
  let host = '';
  if (rest) {
    const named = /^(?:có\s+)?(?:hostname(?: hiện tại)?|tên hiện tại|tên thiết bị)\s+(?:là\s+)?(\S+)$/iu.exec(rest);
    if (!named || !validHostname(named[1])) return;
    host=named[1];
  }
  return {name:[entry.model,entry.version,entry.build && 'build '+entry.build,entry.hardwareRevision].filter(Boolean).join(' '),host,mode};
}

/** Recognize complete, one-message baseline jobs. Unconsumed terms keep their original route. */
export function triageAssistantWorkOrder(input: string, files: readonly {name:string}[] = []): string | undefined {
  let text = input.normalize('NFC').trim().replace(/[.!]$/u,'').replace(filler,'');
  if (!text || text.length > 8000 || /[\r\n`\u0000-\u001f]/u.test(text)) return;
  // Negative or qualified intent must be processed as a whole, never reduced to its positive subset.
  if (/\b(?:khong|dung sua|tru khi|ngoai tru|neu|huy|bo qua)\b/i.test(normalizeRequest(text)) || /(?:^|\s)(?:đừng|dừng)\b/iu.test(text)) return;
  let mode: 'Thiết bị mới'|'Brownfield'|'Compliance'|undefined;
  let fileSource = false;
  if (/^(?:kiểm tra tuân thủ|đánh giá tuân thủ|đối chiếu)\s+/iu.test(text)) {
    mode='Compliance'; text=text.replace(/^(?:kiểm tra tuân thủ|đánh giá tuân thủ|đối chiếu)\s+/iu,'');
  }
  let identity: ReturnType<typeof readIdentity>;
  let hostname = '', saved = '', project = '';
  const targets: string[] = [];
  const pieces = text.split(/\s*[,;]\s*|\s+và\s+(?=(?:đặt|dùng|áp dụng|đổi|thay|cập nhật|cấu hình|DNS |NTP |timeout |múi giờ |timezone ))/iu);
  for (const part of pieces) {
    const clause=part.trim().replace(filler,'');
    if (/^(?:(?:dựa trên|theo|từ)\s+)?(?:tệp |file )?(?:running[- ]config|cấu hình hiện tại|hiện trạng)\s+đính kèm$/iu.test(clause)) {
      if (fileSource) return;
      fileSource=true; continue;
    }
    const device = readIdentity(clause);
    if (device) {
      if (identity || (device.mode && mode && mode !== device.mode && !(mode === 'Compliance' && device.mode === 'Brownfield'))) return;
      identity=device; mode??=device.mode; continue;
    }
    const naming = /^(?:đặt tên(?: thiết bị)?|hostname hiện tại|tên hiện tại|hostname|tên thiết bị)\s+(?:là\s+)?(\S+)$/iu.exec(clause);
    if (naming) {
      if (hostname || !validHostname(naming[1])) return;
      // A rename on an existing box is an explicit Target, distinct from the captured hostname.
      if (/^đặt tên/iu.test(clause)) targets.push('hostname '+naming[1]);
      else hostname=naming[1];
      continue;
    }
    const baseline=/^(?:dùng|áp dụng|theo)\s+baseline\s+(.+)$/iu.exec(clause);
    if (baseline) {if (saved || !baselineId.test(baseline[1])) return; saved=baseline[1];continue;}
    const site=/^(?:thuộc\s+)?dự án\s+(.+)$/iu.exec(clause);
    if (site) {if (project || !baselineId.test(site[1]) || site[1].includes('@')) return; project=site[1];continue;}
    const scalar=/^(?:(?:đổi|đặt|cập nhật|chỉnh|thay)\s+)?(timeout(?: quản trị| console| vty)?|idle timeout|múi giờ|timezone|NTP (?:chính|phụ)|DNS (?:chính|phụ)|TLS quản trị|hostname)\s+(?:(?:lên|xuống|sang|thành|là|về)\s+)?(.+)$/iu.exec(clause);
    if (!scalar) return;
    targets.push(scalar[1]+' '+scalar[2]); // The existing change parser validates the whole value.
  }
  if (!identity) return;
  const hasSourceFile=files.some(f=>currentFile.test(normalizeRequest(f.name)));
  if ((hasSourceFile || fileSource) && mode === 'Thiết bị mới') return;
  mode??=(hasSourceFile || fileSource) ? 'Brownfield' : undefined;
  if (!mode || (hostname && identity.host && hostname!==identity.host)) return;
  let host=hostname || identity.host;
  if (mode==='Thiết bị mới' && !host) {
    const names=targets.filter(t=>t.startsWith('hostname '));
    if (names.length!==1) return;
    host=names[0].slice('hostname '.length); targets.splice(targets.indexOf(names[0]),1);
  }
  if (!host && !hasSourceFile) return;
  if (mode === 'Thiết bị mới' && targets.some(t => t.startsWith('hostname ') && t !== 'hostname '+host)) return;
  const standard = /^(?:mặc định|khuyến nghị|standard)$/iu.test(saved);
  if (standard && mode !== 'Thiết bị mới') return;
  const reuse=saved && !standard ? 'Dùng baseline '+saved : '';
  return [mode+' '+identity.name+(host?' hostname '+host:''), project&&'Dự án '+project, reuse, ...targets].filter(Boolean).join('\n');
}
