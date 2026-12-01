import { findDevice } from './catalog.ts';
import type { DeviceInput } from './model.ts';
import { fortiTimezone } from './profiles.ts';
import { integerInRange, isFqdn, isUnicastIpv4, validHostname } from './validator.ts';

export type ChangePlatform = 'fortios' | 'ios' | 'nxos' | 'junos';
export const changeKeys = ['hostname', 'idleMinutes', 'timezone', 'tls', 'dnsPrimary', 'dnsSecondary',
  'ntpPrimary', 'ntpSecondary', 'consoleTimeout', 'vtyTimeout'] as const;
export type ChangeKey = typeof changeKeys[number];
export type ChangeValues = Partial<Record<ChangeKey, string>>;
export type ChangeFacts = Partial<Record<ChangeKey, { value: string; line: number }>>;
export interface ChangeCapture {
  facts: ChangeFacts;
  unknown: number[];
  guards: Map<string, string>;
}

export function changePlatform(device: DeviceInput): ChangePlatform {
  const os = findDevice(device)?.os;
  if (os === 'FortiOS') return 'fortios';
  if (os === 'IOS' || os === 'IOS XE') return 'ios';
  if (os === 'NX-OS') return 'nxos';
  if (os === 'Junos OS' || os === 'Junos OS SRX') return 'junos';
  throw Error('Chưa có adapter đối chiếu hiện trạng cho model, revision và firmware này.');
}

const secret = /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----|(?:^|\s)(?:encrypted-password|plain-text-password|psksecret|private-key|community|password|passwd|secret|key-string|api[-_ ]?key|access[-_ ]?token|auth[-_ ]?key)(?:\s+|[=:])\S|\bENC\s+\S/i;
function checkInput(input: string) {
  if (!input.trim() || input.length > 512_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u2028\u2029]/u.test(input)) {
    throw Error('Dữ liệu trống, quá 512.000 ký tự hoặc có ký tự điều khiển.');
  }
  if (secret.test(input)) throw Error('Phát hiện trường có thể chứa bí mật. Dùng bản trích đã loại bỏ dòng nhạy cảm.');
}

export function validateChangeValue(device: DeviceInput, platform: ChangePlatform, key: ChangeKey, value: string) {
  if (typeof value !== 'string' || value.trim() !== value || !value) return false;
  if (key === 'hostname') return validHostname(value) && (platform !== 'ios' || /^[A-Za-z]/.test(value));
  if (platform === 'ios' || platform === 'nxos') {
    return (key === 'consoleTimeout' || key === 'vtyTimeout') && integerInRange(value, 1, 30);
  }
  if (platform !== 'fortios') return false;
  if (key === 'idleMinutes') return integerInRange(value, 1, 480);
  if (key === 'timezone') return Boolean(fortiTimezone(device.version, value));
  if (key === 'tls') return ['modern', 'tlsv1-2', 'tlsv1-3'].includes(value);
  if (key === 'dnsPrimary' || key === 'dnsSecondary') return isUnicastIpv4(value);
  if (key === 'ntpPrimary' || key === 'ntpSecondary') return isUnicastIpv4(value) || isFqdn(value, 63);
  return false;
}

const globalFields: Record<string, ChangeKey> = { hostname: 'hostname', admintimeout: 'idleMinutes', timezone: 'timezone', 'admin-https-ssl-versions': 'tls' };
function parseSnapshot(device: DeviceInput, text: string, role: 'source' | 'target', exportedLogFields?: ReadonlySet<string>): ChangeCapture {
  checkInput(text);
  const platform = changePlatform(device);
  const state: ChangeCapture = { facts: {}, unknown: [], guards: new Map() };
  const stack: string[] = [];
  let context = '', ended = false;
  const reject = (line: number) => { throw Error(`Dòng ${line} của ${role === 'source' ? 'As-is' : 'Target'} không hợp lệ, mơ hồ hoặc ngoài phạm vi adapter.`); };
  const add = (key: ChangeKey, value: string, line: number) => {
    if (Object.hasOwn(state.facts, key) || !validateChangeValue(device, platform, key, value)) reject(line);
    state.facts[key] = { value, line };
  };
  const guard = (key: string, value: string, line: number) => {
    if (state.guards.has(key)) reject(line);
    state.guards.set(key, value);
  };
  const unknown = (line: number) => {
    if (role === 'target') reject(line);
    state.unknown.push(line);
  };
  for (const [index, raw] of text.split(/\r\n|\r|\n/).entries()) {
    const line = index + 1, cmd = raw.trim();
    if (!cmd) continue;
    if (/(?:--More--|<--- More --->|ACCESS-DENIED|SECRET-DATA|^\.\.\.$)/i.test(cmd)) reject(line);
    if (platform === 'fortios') {
      if (cmd.startsWith('#')) {
        if (/^#config-version=/.test(cmd)) {
          const header = /^#config-version=(?:FGT|FGVM)([^-]+)-(\d+\.\d+\.\d+)-FW-build(\d+)-/i.exec(cmd);
          if (!header || device.model !== 'FG-' + header[1] || device.version !== header[2] || device.build !== header[3]) reject(line);
        }
        continue;
      }
      if (/^config\s+(?:vdom|global)$/.test(cmd)) reject(line);
      const block = /^config ([a-z0-9][a-z0-9 -]*)$/.exec(cmd);
      if (block) {
        const nested = stack.length > 0;
        stack.push(block[1]);
        if (role === 'target' && !(nested ? stack.join('/') === 'system ntp/ntpserver' : ['system global','system dns','system ntp'].includes(block[1]))) reject(line);
        if (role === 'source' && !nested && !['system global','system ntp','system dns','system ha'].includes(block[1])) unknown(line);
        if (!nested && block[1] === 'system ha') state.guards.set('has-ha', 'yes');
        continue;
      }
      if (/^edit (?:[0-9]+|"[^"\\]*"|[\w.-]+)$/.test(cmd)) {
        if (!stack.length || stack.at(-1)?.startsWith('edit ')) reject(line);
        stack.push(cmd);
        if (role === 'target' && !/^system ntp\/ntpserver\/edit [12]$/.test(stack.join('/'))) reject(line);
        continue;
      }
      if (cmd === 'end' || cmd === 'next') {
        if (!stack.length || (cmd === 'next') !== stack.at(-1)!.startsWith('edit ')) reject(line);
        stack.pop();
        continue;
      }
      const field = /^(set|unset) ([\w-]+)(?: (.+))?$/.exec(cmd);
      if (!stack.length || !field) reject(line);
      const [, verb, key, argument = ''] = field!;
      const path = stack.join('/');
      const atom = /^"([^"\\]*)"$/.exec(argument)?.[1] ?? argument;
      if (role === 'source' && path === 'system global' && key === 'vdom-mode' && atom !== 'no-vdom') reject(line);
      let fact: ChangeKey | undefined;
      let value = atom;
      if (path === 'system global' && Object.hasOwn(globalFields, key)) {
        fact = globalFields[key];
        if (key === 'timezone') value = ['utc', 'vietnam'].find(zone => fortiTimezone(device.version, zone) === argument || fortiTimezone(device.version, zone) === '"' + atom + '"') ?? '';
        if (key === 'admin-https-ssl-versions') value = argument.split(/\s+/).sort().join(' ') === 'tlsv1-2 tlsv1-3' ? 'modern' : argument;
      } else if (path === 'system dns' && (key === 'primary' || key === 'secondary')) {
        fact = key === 'primary' ? 'dnsPrimary' : 'dnsSecondary';
      } else if (/^system ntp\/ntpserver\/edit [12]$/.test(path) && key === 'server') {
        fact = path.endsWith('1') ? 'ntpPrimary' : 'ntpSecondary';
      }
      if (fact) {
        // Existing legacy values cannot be round-tripped through this adapter.
        // Keep unrelated settings usable, but forbid changes to the unreadable field.
        if (role === 'source' && (verb !== 'set' || !validateChangeValue(device, platform, fact, value))) {
          guard('unreadable:' + fact, 'yes', line);
          unknown(line);
        } else { if (verb !== 'set') reject(line); add(fact, value, line); }
      } else if (exportedLogFields?.has(path + '/' + key)) {
        guard(path + '/' + key, verb === 'set' ? atom : '', line);
      } else if (role === 'source' && ((path === 'system ntp' && ['type', 'ntpsync'].includes(key)) ||
          (path === 'system dns' && key === 'protocol') || (path === 'system ha' && key === 'mode'))) {
        guard(path + '/' + key, verb === 'set' ? atom : '', line);
      } else {
        if (role === 'source' && /^system ntp\/ntpserver\/edit /.test(path) &&
            (key !== 'authentication' || atom !== 'disable')) state.guards.set('ntp-extra', 'yes');
        unknown(line);
      }
      continue;
    }
    if (platform === 'junos') {
      if (/^##/.test(cmd)) continue;
      if (!/^(?:[^"\\]|\\.|"(?:[^"\\]|\\.)*")*$/.test(cmd)) reject(line);
      if (!/^set /.test(cmd) || /\b(?:apply-groups(?:-except)?|virtual-chassis|chassis cluster|logical-systems)\b/.test(cmd)) reject(line);
      const release = /^set version (\S+)$/.exec(cmd);
      if (release) { if (role !== 'source' || release[1] !== device.version) reject(line); continue; }
      const host = /^set system host-name (\S+)$/.exec(cmd);
      if (host) add('hostname', host[1], line);
      else if (/^set system host-name\b/.test(cmd)) reject(line);
      else unknown(line);
      continue;
    }
    // IOS and NX-OS running configurations distinguish global statements from indented subcommands.
    if (/^!/.test(cmd) || /^(?:Building configuration\.\.\.|Current configuration : \d+ bytes)$/.test(cmd)) continue;
    if (ended) reject(line);
    if (/^(?:banner|macro|certificate|crypto pki|vpc domain|switch virtual domain|stackwise-virtual)\b/i.test(cmd)) reject(line);
    if (/^switch\s+\d+\s+provision\b/i.test(cmd)) {
      const slot = /^switch\s+1\s+provision\s+([a-z\d-]+)$/i.exec(cmd);
      if (platform !== 'ios' || role !== 'source' || !slot) {
        throw Error(`Dòng ${line} có khai báo provision ngoài phạm vi switch standalone. Cần đối chiếu thành viên và SKU với inventory.`);
      }
      if (slot[1].toLowerCase() !== device.model.toLowerCase()) {
        throw Error(`Dòng ${line} provision slot 1 là ${slot[1]}, khác model ${device.model}. Đối chiếu inventory và gửi đúng running-config.`);
      }
      guard('provisioned-model', slot[1], line);
      context = '';
      continue;
    }
    if (cmd === 'configure terminal') { if (role !== 'target' || index !== 0) reject(line); continue; }
    if (cmd === 'end') { ended = true; continue; }
    if (cmd === 'exit') { context = ''; continue; }
    const subcommand = /^\s/.test(raw);
    if (!subcommand) {
      const release = /^version (\S+)(?:\s.*)?$/.exec(cmd);
      if (release) {
        const version = device.version.toLowerCase(), observed = release[1].toLowerCase();
        const partial = platform === 'ios' && (version.startsWith(observed + '.') || version.startsWith(observed + '('));
        if (role !== 'source' || (version !== observed && !partial)) reject(line);
        context = '';
        continue;
      }
      context = cmd;
      const iface = platform === 'ios' ? /^line (console 0|vty 0 15)$/ : /^line (console|vty)$/;
      if (iface.test(cmd)) continue;
      if (/^line (?:vty|con(?:sole)?)\b/.test(cmd)) {
        // "line con 0" is the native abbreviated spelling in IOS running-config.
        if (platform === 'ios' && cmd === 'line con 0') { context = 'line console 0'; continue; }
        state.guards.set(cmd.startsWith('line vty') ? 'split-vty' : 'other-console', 'yes');
      }
      const hostCommand = platform === 'ios' ? 'hostname' : 'switchname';
      const host = new RegExp('^' + hostCommand + ' (\\S+)$').exec(cmd);
      if (host) { add('hostname', host[1], line); continue; }
      if (/^(?:no |default )?(?:hostname|switchname)\b/.test(cmd) || /^exec-timeout\b/.test(cmd)) reject(line);
    } else if (/^(?:no |default )?exec-timeout\b/.test(cmd)) {
      const match = platform === 'ios' ? /^exec-timeout (\d+)(?: 0)?$/.exec(cmd) : /^exec-timeout (\d+)$/.exec(cmd);
      const key = context.startsWith('line console') ? 'consoleTimeout' : context.startsWith('line vty') ? 'vtyTimeout' : undefined;
      if (key && match && !state.guards.has(key === 'consoleTimeout' ? 'other-console' : 'split-vty') &&
          validateChangeValue(device, platform, key, match[1])) {
        add(key, match[1], line); continue;
      }
      if (key) state.guards.set('unreadable:' + key, 'yes');
    }
    unknown(line);
  }
  if (stack.length || (state.guards.has('has-ha') && state.guards.get('system ha/mode') !== 'standalone')) {
    throw Error('As-is thiếu ranh giới khối hoặc có HA chưa xác minh ở chế độ standalone.');
  }
  return state;
}

const exportedLogFields = new Set(['log fortianalyzer setting/server', 'log fortianalyzer setting/serial',
  'log syslogd setting/server', 'log syslogd setting/port', 'log syslogd setting/format', 'log syslogd setting/mode',
  'log syslogd setting/enc-algorithm', 'log syslogd setting/status']);

export function readFortiBaselineCli(device: DeviceInput, cli: string) {
  return parseSnapshot(device, cli, 'source', exportedLogFields);
}

export function parseChangeAsIs(device: DeviceInput, text: string, filename = '') {
  // A saved boot configuration can diverge from running state even on the same hostname.
  const saved = /(?:^|[^a-z0-9])(?:startup(?:[_. -]?config)?|nvram)(?=$|[^a-z0-9])/i.test(filename)
    || /^\s*(?:[\w.-]+[#>]\s*|!\s*Command:\s*)?(?:sh(?:ow)?\s+(?:startup-config|start)|(?:more|show)\s+nvram:startup-config)\s*$|^Using \d+ out of \d+ bytes\s*$/im.test(text);
  if (saved) throw Error('Nguồn được đánh dấu startup-config. Cần bản running-config của đúng thiết bị để đối chiếu hiện trạng.');
  return parseSnapshot(device, text, 'source');
}

export function parseChangeTarget(device: DeviceInput, target: string): ChangeFacts {
  checkInput(target);
  const platform = changePlatform(device);
  if (/^\s*(?:config\s|configure\s|set\s+system\s|switchname\s|line\s)/.test(target) || (platform === 'ios' && /^hostname [^\n]+\n/.test(target))) {
    const parsed = parseSnapshot(device, target, 'target');
    if (!Object.keys(parsed.facts).length) throw Error('Target chưa có trường cấu hình được hỗ trợ.');
    return parsed.facts;
  }
  const facts: ChangeFacts = {};
  for (const [index, clause] of target.normalize('NFC').split(/[,;\n]/).entries()) {
    const body = clause.trim().replace(/^(?:(?:hãy|giúp tôi|đổi|đặt|cập nhật|thay đổi|cấu hình)\s+)+/iu, '');
    const match = /^(hostname|timeout console|timeout vty|timeout(?: quản trị)?|idle timeout|múi giờ|timezone|TLS quản trị|DNS (?:chính|phụ)|NTP (?:chính|phụ))\s*(?:[:=]\s*|(?:thành|sang|là)\s+|\s+)(.+)$/iu.exec(body);
    if (!match) throw Error('Target có yêu cầu chưa được adapter hiểu. Dùng từng trường rõ ràng hoặc đoạn CLI đích được hỗ trợ.');
    const label = match[1].toLowerCase();
    let value = match[2].trim();
    let keys: ChangeKey[];
    if (label === 'hostname') keys = ['hostname'];
    else if (label.includes('timeout')) {
      value = value.replace(/\s+(?:phút|minutes?)$/iu, '');
      keys = label === 'timeout console' ? ['consoleTimeout'] : label === 'timeout vty' ? ['vtyTimeout'] :
        platform === 'fortios' ? ['idleMinutes'] : ['consoleTimeout', 'vtyTimeout'];
    } else if (label === 'múi giờ' || label === 'timezone') {
      keys = ['timezone']; value = /^(?:Việt Nam|vietnam|Asia\/Ho_Chi_Minh)$/iu.test(value) ? 'vietnam' : /^utc$/i.test(value) ? 'utc' : '';
    } else if (label === 'tls quản trị') {
      keys = ['tls']; value = /^1\.2 (?:và|and) 1\.3$/iu.test(value) ? 'modern' : '';
    } else {
      keys = [label === 'dns chính' ? 'dnsPrimary' : label === 'dns phụ' ? 'dnsSecondary' : label === 'ntp chính' ? 'ntpPrimary' : 'ntpSecondary'];
    }
    for (const key of keys) {
      if (facts[key] || !validateChangeValue(device, platform, key, value)) throw Error(`Giá trị ${key} không được hỗ trợ, không hợp lệ hoặc khai báo lặp.`);
      facts[key] = { value, line: index + 1 };
    }
  }
  return facts;
}
