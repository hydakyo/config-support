import { readLocalClauses } from './assistantLocal.ts';
import { looksLikeConfiguration } from './assistantPlanValidation.ts';
import { timezoneOptions } from './profiles.ts';
import { integerInRange, validHostname } from './validator.ts';

type BaselineInput = { kind: 'plain' } | { kind: 'baseline'; text: string } | { kind: 'error'; message: string };
const invalid: BaselineInput = { kind: 'error', message: 'Đoạn baseline chưa được nhập. Dùng một khối config system global cho hostname, admintimeout, timezone hoặc TLS quản trị 1.2/1.3. Bỏ thông tin đăng nhập và các lệnh khác.' };
const marker = /^(?:config\s+(?:system|firewall|router|vpn|vdom|log|user|switch-controller)\b|configure\s+terminal\b|set\s|unset\s|edit\s|delete\s|end$|next$|show\s|system-view$|interface\s+\S+$|snmp-server\s|enable\s+secret\s|username\s+\S+\s+(?:privilege\s+\d+\s+)?(?:password|secret)\b)/i;

function globalSetting(key: string, value: string) {
  const atom = /^(?:"([^"\\]+)"|([^\s"'\\]+))$/u.exec(value);
  const item = atom?.[1] ?? atom?.[2];
  if (key === 'hostname' && item && validHostname(item)) return { field: 'hostname', clause: 'hostname ' + item };
  if (key === 'admintimeout' && item && integerInRange(item, 1, 480)) return { field: 'idleMinutes', clause: 'timeout ' + item + ' phút' };
  if (key === 'timezone' && item) {
    const zone = timezoneOptions.find((entry) => entry.legacy === item || entry.iana === '"' + item + '"');
    if (zone) return { field: 'timezone', clause: zone.value === 'utc' ? 'múi giờ UTC' : 'múi giờ Việt Nam' };
  }
  if (key === 'admin-https-ssl-versions' && /^tlsv1-2\s+tlsv1-3$/i.test(value)) {
    return { field: 'tls', clause: 'TLS quản trị 1.2 và 1.3' };
  }
}

/** Only the normalized design text can enter a conversation. Errors never echo pasted values. */
export function parseAssistantBaselineInput(input: string): BaselineInput {
  const lines = input.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
  const start = lines.findIndex((line) => /^config\s+system\s+global$/i.test(line));
  if (start < 0) {
    return lines.some((line) => marker.test(line)) || /\bconfig\s+system\s+global\b/i.test(input) || looksLikeConfiguration(input)
      ? invalid : { kind: 'plain' };
  }
  if (input.length > 8_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/u.test(input)) return invalid;
  const fenced = start > 0 && /^`{3}(?:fortios|cli|text|plaintext)?$/i.test(lines[start - 1]);
  const prefix = lines.slice(0, fenced ? start - 1 : start).join(' ')
    .replace(/(?:baseline|cấu hình)\s+(?:như sau|sau đây|dưới đây)\s*[:：]?$/iu, 'baseline')
    .replace(/[,;:.\s]+$/u, '');
  const end = lines.length - (fenced ? 2 : 1);
  if (lines[end]?.toLowerCase() !== 'end' || (fenced && lines.at(-1) !== '```') || end <= start + 1) return invalid;
  const design = prefix ? readLocalClauses([prefix]) : undefined;
  if (prefix && (!design || looksLikeConfiguration(prefix))) return invalid;

  const fields = new Set(Object.keys(design?.baseline ?? {}));
  if (design?.hostname) fields.add('hostname');
  const clauses = [prefix || 'baseline'];
  for (const line of lines.slice(start + 1, end)) {
    const command = /^set\s+([\w-]+)\s+(.+)$/i.exec(line);
    if (!command) return invalid;
    const setting = globalSetting(command[1].toLowerCase(), command[2]);
    if (!setting || fields.has(setting.field)) return invalid;
    fields.add(setting.field);
    clauses.push(setting.clause);
  }
  return { kind: 'baseline', text: clauses.join(', ') };
}
