import { parseFortinetIdentity } from './identityFirewalls.ts';
import { fortiConsolePrompt, fortiosStatements } from './fortiShowParser.ts';
import type { DeviceInput, FortiEvidence } from './model.ts';

type Target = Pick<DeviceInput, 'model' | 'version' | 'build' | 'hardwareRevision' | 'hostname'>;
type Identity = { sourceHost: string; sourceSerial: string };
type Capture = { body: string; identity?: Identity } |
  { error: string; changedTarget?: true; checkedPrefix?: { body: string; identity: Identity } };

const systemStatus = 'get system status';
const hardwareStatus = 'get hardware status';
const systemCommand = /^get[ \t]+sys(?:tem)?[ \t]+stat(?:us)?\b/i;
const hardwareCommand = /^get[ \t]+hardware[ \t]+stat(?:us)?\b/i;
const unsafeCapture = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu;
const invalidOutputCharacter = /[\x7f-\x84\x86-\x9f]|\p{Cf}/u;
const cliError = /^(?:command fail|command parse error|unknown action|permission denied|access denied|return code -?\d)/i;
const pasteFromConsole = 'Dán từ dòng get system status có hostname đến kết quả các lệnh kiểm tra trên cùng console. Bỏ lọc và phân trang.';

export function fortiStandaloneIdentityCommands(revision?: string): string[] {
  return revision ? [systemStatus, hardwareStatus] : [systemStatus];
}

function statusValue(lines: readonly string[], field: string): string | undefined {
  let value: string | undefined;
  for (const line of lines) {
    const split = line.indexOf(':');
    if (split < 0 || line.slice(0, split).trim().toLowerCase() !== field) continue;
    if (value !== undefined) return;
    value = line.slice(split + 1).trim();
  }
  return value || undefined;
}

function identityLine(line: string): boolean {
  const command = (fortiConsolePrompt.exec(line)?.[5] ?? line).trim();
  return systemCommand.test(command) || hardwareCommand.test(command) ||
    /^(?:version\s*:\s*Forti(?:Gate|Switch)\b|(?:serial-number|model name|hardware revision|hardware board id|branch point|operation mode|current virtual domain|virtual domains status|virtual domain configuration|current ha mode)\s*:)/i.test(line);
}

export function readFortiStandaloneCapture(text: string, target: Target, maxLength: number, kind: 'show' | 'refcnt',
  previous?: Pick<FortiEvidence, 'sourceHost' | 'sourceSerial' | 'sourceChanged'>): Capture {
  if (text.length > maxLength) return { error: `Kết quả vượt ${maxLength.toLocaleString('vi-VN')} ký tự. Chỉ dán nhóm lệnh đang kiểm tra.` };
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const start = lines.findIndex((line) => line.trim());
  const opening = fortiConsolePrompt.exec(lines[start]?.trim() ?? '');
  const exactStatus = /^get[ \t]+sys(?:tem)?[ \t]+stat(?:us)?$/i;
  if (!opening?.[1] || !exactStatus.test(opening[5])) {
    if (previous?.sourceSerial || previous?.sourceChanged ||
      (kind === 'show' ? fortiosStatements(normalized) ?? lines : lines).some((line) => identityLine(line.trim()))) {
      return { error: pasteFromConsole };
    }
    return { body: text };
  }
  const host = opening[1];
  const sameHost = (prompt: RegExpExecArray) => prompt[1]?.toLowerCase() === host.toLowerCase() && prompt[4] === '#';
  function sameConsole(prompt: RegExpExecArray): boolean {
    const qualifier = prompt[2]?.trim().toLowerCase() ?? '';
    return sameHost(prompt) && (qualifier === '' || qualifier === '(root)');
  }
  const nextPrompt = (after: number) => lines.findIndex((line, i) => i > after && fortiConsolePrompt.test(line.trim()));
  const systemEnd = nextPrompt(start);
  if (!sameHost(opening) || unsafeCapture.test(lines.slice(start, systemEnd < 0 ? undefined : systemEnd).join('\n'))) return { error: pasteFromConsole };
  const systemClosing = systemEnd >= 0 ? fortiConsolePrompt.exec(lines[systemEnd].trim()) : null;
  if (systemClosing && !sameHost(systemClosing)) return { error: pasteFromConsole };
  const status = lines.slice(start + 1, systemEnd < 0 ? undefined : systemEnd).map((line) => line.trim());
  const serial = statusValue(status, 'serial-number');
  if (!serial || !/^[A-Z0-9]{16}$/.test(serial) || statusValue(status, 'hostname')?.toLowerCase() !== host.toLowerCase() ||
      status.some((line) => cliError.test(line) || /^(?:get|show|diagnose|config|execute)\b/i.test(line))) {
    return { error: 'Cần giữ các dòng Serial-Number, Hostname và Version của get system status trên đúng console.' };
  }
  const identity = { sourceHost: host, sourceSerial: serial };
  if (previous?.sourceSerial && previous.sourceSerial !== serial) {
    return { error: 'Serial không khớp FortiGate đã đọc. Chạy lại trên đúng máy hoặc xóa kết quả đã đọc để đổi thiết bị.' };
  }
  if (previous?.sourceSerial && previous.sourceHost && previous.sourceHost.toLowerCase() !== host.toLowerCase() &&
      target.hostname.toLowerCase() !== host.toLowerCase()) {
    return { error: 'Hostname trên cùng serial đã thay đổi. Đổi thiết bị đích hoặc xóa kết quả đã đọc rồi kiểm tra lại.', changedTarget: true };
  }
  const changedTarget = previous?.sourceSerial === serial ? { changedTarget: true as const } : {};
  const parsedStatus = parseFortinetIdentity(status.join('\n'));
  if (parsedStatus && 'error' in parsedStatus) return { error: parsedStatus.error, ...changedTarget };
  const observed = parsedStatus?.identity;
  const scope = [statusValue(status, 'operation mode'), statusValue(status, 'current virtual domain'),
    statusValue(status, 'virtual domain configuration'), statusValue(status, 'current ha mode')];
  if (!observed || !statusValue(status, 'version') || scope.some((value) => !value)) {
    return { error: 'Dán đầy đủ get system status, gồm Version, Operation Mode, trạng thái VDOM và Current HA mode.' };
  }
  if (observed.os !== 'FortiOS' || observed.model !== target.model || observed.version !== target.version || observed.build !== target.build) {
    return { error: `Đã đọc ${observed.model} · ${observed.version} build ${observed.build}. Kiểm tra model và build tại bước Thiết bị.`, ...changedTarget };
  }
  if (observed.scopeIssue || scope.join('/').toLowerCase() !== 'nat/root/disable/standalone') {
    return { error: observed.scopeIssue ?? 'Profile này yêu cầu FortiGate standalone, NAT và VDOM root với VDOM tắt.', ...changedTarget };
  }
  if (systemEnd < 0 || !sameConsole(opening)) return { error: pasteFromConsole };

  let bodyStart = systemEnd;
  let hardware: string[] = [];
  while (bodyStart < lines.length) {
    const line = lines[bodyStart].trim();
    const prompt = fortiConsolePrompt.exec(line);
    if (line && (!prompt || prompt[5])) break;
    if (prompt && !sameConsole(prompt)) return { error: pasteFromConsole };
    bodyStart++;
  }
  const next = fortiConsolePrompt.exec(lines[bodyStart]?.trim() ?? '');
  if (!next || !sameConsole(next)) return { error: pasteFromConsole };
  if (/^get[ \t]+hardware[ \t]+stat(?:us)?$/i.test(next[5])) {
    const hardwareEnd = nextPrompt(bodyStart);
    const closing = hardwareEnd >= 0 ? fortiConsolePrompt.exec(lines[hardwareEnd].trim()) : null;
    if (!closing || !sameConsole(closing)) return { error: pasteFromConsole };
    hardware = lines.slice(bodyStart + 1, hardwareEnd).map((line) => line.trim());
    if (!statusValue(hardware, 'model name') || unsafeCapture.test(hardware.join('\n')) ||
        hardware.some((line) => cliError.test(line) || /^(?:get|show|diagnose|config|execute)\b/i.test(line))) {
      return { error: 'Dán toàn bộ get hardware status cùng kết quả get system status.' };
    }
    bodyStart = hardwareEnd;
  }

  const parsedHardware = hardware.length ? parseFortinetIdentity([...status, ...hardware].join('\n')) : undefined;
  if (parsedHardware && 'error' in parsedHardware) return { error: parsedHardware.error };
  const revision = parsedHardware?.identity.hardwareRevision;
  if (target.hardwareRevision !== revision) {
    return { error: `Dán get hardware status của cùng FortiGate để đối chiếu ${target.hardwareRevision ?? 'revision phần cứng'}.`,
      ...(revision ? changedTarget : {}) };
  }
  const body = lines.slice(bodyStart).join('\n');
  const statements = kind === 'show' ? fortiosStatements(body) : lines.slice(bodyStart);
  const checked = statements ?? fortiosStatements(body, true) ?? [];
  for (const [index, statement] of checked.entries()) {
    const line = statement.trim();
    const prompt = fortiConsolePrompt.exec(line);
    if (identityLine(line) || invalidOutputCharacter.test(line) || (prompt && !sameConsole(prompt))) {
      return { error: pasteFromConsole, checkedPrefix: { body: checked.slice(0, index).join('\n'), identity } };
    }
  }
  if (!statements) return { error: pasteFromConsole, checkedPrefix: { body: checked.join('\n'), identity } };
  return { body, identity };
}
