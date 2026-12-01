import { readFortiBaselineCli, validateChangeValue } from './assistantChangeParser.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { fortiSyslogFilename, fortiSyslogFormats } from './baseline.ts';
import { integerInRange, isFqdn, isUnicastIpv4 } from './validator.ts';
import { profiles } from './profiles.ts';
import type { BaselineOverrides, DeviceInput, ExportFile } from './model.ts';

const labels = {
  idleMinutes: 'timeout quản trị', timezone: 'múi giờ', tls: 'TLS quản trị',
  dnsPrimary: 'DNS chính', dnsSecondary: 'DNS phụ', dnsTransport: 'giao thức DNS',
  ntpPrimary: 'NTP chính', ntpSecondary: 'NTP phụ',
  syslogServer: 'đích Syslog TLS', syslogPort: 'cổng Syslog TLS', syslogFormat: 'định dạng Syslog',
  fortianalyzerServer: 'đích FortiAnalyzer', fortianalyzerSerial: 'serial FortiAnalyzer',
} as const;
type Field = keyof typeof labels;
export type FortiRequirements = Partial<Record<Field, string>>;

// Ground only explicit role/value pairs. In particular a number elsewhere in
// the request cannot justify an admin timeout or change a server's priority.
const assignment = String.raw`(?:\s*[:=]\s*|\s+(?:(?:la|thanh|sang|len|xuong|to|of|is)\s+)?)`;
const endpoint = String.raw`([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?![a-z0-9_/-]|\.[a-z0-9])`;
const role = '(chinh|phu|primary|secondary|du phong|backup)';
const service = '(dns|resolver|ntp)';
const namedEndpoint = new RegExp(String.raw`\b(?:${service}(?:\s+server)?\s+${role}|${role}\s+${service}(?:\s+server)?)${assignment}${endpoint}`, 'g');
const nextRole = new RegExp(String.raw`^\s*(?:,\s*|(?:va|and)\s+)${role}${assignment}${endpoint}`);
const numberedEndpoint = new RegExp(String.raw`\b${service}\s*([12])${assignment}${endpoint}`, 'g');
// A single explicitly named server is the primary; a second server still
// needs its own role. Do not confuse a protocol name or ordinary word for a host.
const singleEndpoint = new RegExp(String.raw`\b${service}(?:\s+server)?${assignment}([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?![a-z0-9_/-]|\.[a-z0-9])`, 'g');
const timeout = new RegExp(String.raw`\b(?:admin(?:istrative)?(?:\s+idle)?[- ]timeout|admintimeout|idle[- ]timeout|timeout(?:\s+(?:quan tri|admin))?|thoi gian cho quan tri)${assignment}(\d+)\s*(?:phut|minutes?|mins?)\b`, 'g');
const zone = new RegExp(String.raw`\b(?:mui gio|timezone|time zone)${assignment}(asia/ho_chi_minh|viet nam|vietnam|utc\+0?7(?::00)?|utc)(?![\w+/-])`, 'g');
const protocol = new RegExp(String.raw`\b(?:dns|resolver)(?:\s+(?:protocol|transport|qua|over))?${assignment}(cleartext|dot|doh|tls|https)\b`, 'g');

const logDestination = new RegExp(String.raw`\b(syslog|fortianalyzer|faz)(?:\s+(?:tls|collector|server))?\s+(?:(?:den|toi|tai|to|at|dia chi|ip)\s+)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?![a-z0-9_/-]|\.[a-z0-9])`, 'g');
const incompleteFields: [Field, RegExp][] = [
  ['tls', /\b(?:tls\s+(?:quan tri|admin)|admin(?:istrative)?\s+tls)\b/],
  ['timezone', /\b(?:mui gio|timezone|time zone)\b/],
  ['idleMinutes', /\b(?:timeout quan tri|admin[- ](?:idle[- ])?timeout|thoi gian cho quan tri|admintimeout)\b/],
  ['dnsPrimary', /\b(?:dns|resolver)\s*(?:1|\s+(?:chinh|primary))\b/],
  ['dnsSecondary', /\b(?:dns|resolver)\s*(?:2|\s+(?:phu|secondary|du phong))\b/],
  ['ntpPrimary', /\bntp\s*(?:1|\s+(?:chinh|primary))\b/],
  ['ntpSecondary', /\bntp\s*(?:2|\s+(?:phu|secondary|du phong))\b/],
];
function validField(device: DeviceInput, key: Field, value: string) {
  switch (key) {
    case 'dnsTransport': return ['doh', 'dot', 'cleartext'].includes(value);
    case 'syslogServer': case 'fortianalyzerServer': return isUnicastIpv4(value) || isFqdn(value, 127);
    case 'syslogPort': return integerInRange(value, 1, 65535);
    case 'syslogFormat': return fortiSyslogFormats.some(format => format.value === value);
    case 'fortianalyzerSerial': return /^(?:FAZ|FLG?)[A-Z0-9-]{5,}[A-Z0-9]$/.test(value) && value.length <= 79;
    default: return validateChangeValue(device, 'fortios', key, value);
  }
}

function endpointKey(serviceName: string, roleName: string): Field {
  const primary = roleName === 'chinh' || roleName === 'primary';
  if (serviceName === 'ntp') return primary ? 'ntpPrimary' : 'ntpSecondary';
  return primary ? 'dnsPrimary' : 'dnsSecondary';
}

export function readFortiRequirements(turns: readonly string[], device: DeviceInput, prior?: BaselineOverrides) {
  const values: FortiRequirements = {};
  // A follow-up can resolve an ambiguous earlier requirement field by field.
  const questions = new Map<Field, string>();
  let wantsSyslog = false, wantsAnalyzer = false;
  for (const turn of turns) {
    const seen = new Map<Field, string>();
    for (const sentence of normalizeRequest(turn).split(/[;!?\n]|\.\s+(?!\d)/)) {
      // A value in a hypothetical, negative or before/after clause is not a
      // positive assignment. Request a target instead of applying the old value.
      const qualified = /\b(?:khong|huy|ngoai tru|tru khi|neu|vi du|hien tai|ban dau|thay vi|hoac|giu nguyen|keep|leave|instead of|currently|formerly|if|unless|not|do not|or)\b/.test(sentence) ||
        /(?:^|\s)(?:đừng|dừng)(?=\s|$)/iu.test(turn) ||
        /\b(?:tu|from)\s+\S+\s+(?:sang|thanh|len|xuong|to)\s/.test(sentence);
      const matched = new Set<Field>();
      function record(key: Field, value: string) {
        matched.add(key);
        const duplicate = seen.has(key);
        if (!duplicate) questions.delete(key);
        if (qualified || (duplicate && seen.get(key) !== value)) {
          questions.set(key, 'Cần xác nhận giá trị đích của ' + labels[key] + ' do câu yêu cầu chứa điều kiện hoặc nhiều giá trị.');
        } else if (!validField(device, key, value)) {
          questions.set(key, 'Giá trị ' + labels[key] + ' chưa hợp lệ với thiết bị này. Bạn xác nhận lại giá trị đích.');
        }
        seen.set(key, value);
        values[key] = value;
      }
      for (const match of sentence.matchAll(namedEndpoint)) {
        const name = match[1] ?? match[4];
        record(endpointKey(name, match[2] ?? match[3]), match[5]);
        const other = nextRole.exec(sentence.slice(match.index + match[0].length));
        if (other) record(endpointKey(name, other[1]), other[2]);
      }
      for (const match of sentence.matchAll(numberedEndpoint)) {
        record(endpointKey(match[1], match[2] === '1' ? 'primary' : 'secondary'), match[3]);
      }
      for (const match of sentence.matchAll(singleEndpoint)) {
        if (!/\b(?:primary|secondary|chinh|phu|backup|du phong)\s+$/.test(sentence.slice(0, match.index))) {
          record(endpointKey(match[1], 'primary'), match[2]);
        }
      }
      for (const match of sentence.matchAll(timeout)) {
        const otherService = /\b(?:vpn|bgp|ospf|tcp|udp|dns|session|ssl|ike|ssh)\s+$/.test(sentence.slice(0, match.index))
          || /^\s+(?:cho|cua|for|of)\s+(?:phien |ket noi )?(?:vpn|bgp|ospf|tcp|udp|dns|session|ssl|ike|ssh)\b/.test(sentence.slice(match.index + match[0].length));
        if (otherService) questions.set('idleMinutes', 'Cần xác nhận timeout quản trị có thuộc phạm vi thay đổi. Timeout của dịch vụ vừa nêu cần cấu hình riêng.');
        else record('idleMinutes', match[1]);
      }
      for (const match of sentence.matchAll(zone)) record('timezone', match[1] === 'utc' ? 'utc' : 'vietnam');
      for (const match of sentence.matchAll(protocol)) {
        record('dnsTransport', match[1] === 'tls' ? 'dot' : match[1] === 'https' ? 'doh' : match[1]);
      }
      for (const match of sentence.matchAll(logDestination)) {
        record(match[1] === 'syslog' ? 'syslogServer' : 'fortianalyzerServer', match[2]);
      }
      if (/\bsyslog\b/.test(sentence)) {
        wantsSyslog = true;
        if (qualified) questions.set('syslogServer', 'Cần xác nhận đích Syslog và việc thay đổi cấu hình theo điều kiện đã nêu.');
        const port = /\b(?:port|cong|tcp)\s*[:=]?\s*(\d+)\b/.exec(sentence);
        if (port && !/\b(?:dns|ntp|fortianalyzer|faz)\b/.test(sentence)) record('syslogPort', port[1]);
        const format = /\b(?:format|dinh dang)\s*[:=]?\s*(cef|rfc\s*5424|default)\b/.exec(sentence);
        if (format) record('syslogFormat', format[1].replace(/\s/g, ''));
        if (/\b(?:udp|cleartext|plain(?:text)?)\b/.test(sentence)) {
          questions.set('syslogServer', 'Syslog cần xác nhận listener TLS và giao thức. Adapter hiện chỉ xuất Syslog TLS.');
        }
      }
      if (/\b(?:fortianalyzer|faz)\b/.test(sentence)) {
        wantsAnalyzer = true;
        if (qualified) questions.set('fortianalyzerServer', 'Cần xác nhận yêu cầu cho FortiAnalyzer trước khi thay đổi.');
        const serial = /\bserial(?:\s+(?:fortianalyzer|faz))?\s*[:=]?\s*((?:faz|flg?)[a-z0-9-]{6,})\b/.exec(sentence);
        if (serial) record('fortianalyzerSerial', serial[1].toUpperCase());
      }
      if (/\btls\s+(?:quan tri|admin)\s+1\.2\s*(?:va|and|\/|\+)\s*1\.3\b/.test(sentence)) record('tls', 'modern');
      // A named but unreadable constraint (including "do not change", a role
      // without a value, or an unsupported TLS version) cannot be marked done.
      for (const [field, marker] of incompleteFields) {
        if (marker.test(sentence) && !matched.has(field)) {
          questions.set(field, 'Cần xác nhận yêu cầu cho ' + labels[field] + ' trước khi xuất cấu hình.');
          seen.set(field, '');
        }
      }
      if (matched.has('tls') && /(?<![\w.])(?:1\.(?![23]\b)\d+|ssl(?:v[23])?|tlsv1-(?![23]\b)\d+)(?![\w.])/.test(sentence)) {
        questions.set('tls', 'Tập phiên bản TLS quản trị chưa khớp baseline. Cần xác nhận TLS 1.2 và 1.3.');
      }
    }
  }
  if (wantsSyslog) {
    for (const key of ['syslogServer', 'syslogPort', 'syslogFormat'] as const) {
      if (!values[key] && prior?.[key]) values[key] = prior[key];
    }
    if (!values.syslogServer) questions.set('syslogServer', questions.get('syslogServer') ??
      'Cần địa chỉ collector Syslog và xác nhận listener TLS để xuất cấu hình.');
  }
  if (wantsAnalyzer) {
    if (!values.fortianalyzerServer && prior?.fortianalyzerServer) values.fortianalyzerServer = prior.fortianalyzerServer;
    if (!values.fortianalyzerServer) {
      questions.set('fortianalyzerServer', 'Cần địa chỉ FortiAnalyzer đích và serial đã đối chiếu.');
    }
    const retargeted = values.fortianalyzerServer && values.fortianalyzerServer !== prior?.fortianalyzerServer;
    if (!values.fortianalyzerSerial && !retargeted && prior?.fortianalyzerSerial) values.fortianalyzerSerial = prior.fortianalyzerSerial;
    if (!values.fortianalyzerSerial) {
      questions.set('fortianalyzerSerial', 'Cần xác nhận serial của FortiAnalyzer đích.');
    }
  }
  return { values, question: questions.values().next().value };
}

// A valid scalar in the catalog is not evidence the user selected it. An
// unchanged inherited setting or a new-device profile default is still valid.
export function checkFortiBaselineProposal(values: FortiRequirements, proposed: Record<string, string> | undefined,
  previous: BaselineOverrides | undefined, profile: string) {
  const defaults = profiles.find(item => item.id === profile);
  for (const key of Object.keys(labels) as Field[]) {
    const value = proposed?.[key];
    if (value === undefined || values[key] !== undefined) continue;
    const existing = previous?.[key] || (key === 'timezone' || key === 'tls' || key === 'idleMinutes' ? defaults?.[key] : undefined);
    if (value !== (existing ?? '')) return 'Cần xác nhận ' + labels[key] + ' trước khi ' +
      (value ? 'áp dụng giá trị ' + value : 'xóa giá trị hiện tại') + ' trong baseline.';
  }
}

export function describeFortiRequirements(values: FortiRequirements) {
  return (Object.keys(values) as Field[]).map(key => labels[key]).join(', ');
}

// Read the exact downloadable baseline. A workspace value or text in a
// checklist cannot prove that the CLI actually implements the request.
export function verifyFortiBaseline(values: FortiRequirements, device: DeviceInput, files: readonly ExportFile[]) {
  const fields = Object.keys(values) as Field[];
  if (!fields.length) return;
  const file = files.find(item => item.name === '01-baseline.cli' || item.name === '03-ha-cluster-baseline.cli');
  if (!file) return 'Chưa có baseline CLI để đối chiếu ' + fields.map(key => labels[key]).join(', ') + '. Cần hoàn tất điều kiện xuất của thiết bị.';
  const syslogFile = files.find(item => item.name === fortiSyslogFilename);
  let capture;
  try { capture = readFortiBaselineCli(device, [file.text, syslogFile?.text].filter(Boolean).join('\n')); }
  catch { return 'Chưa đọc lại được gói baseline CLI để xác minh ' + fields.map(key => labels[key]).join(', ') + '.'; }
  for (const key of fields) {
    let actual: string | undefined;
    switch (key) {
      case 'dnsTransport': actual = capture.guards.get('system dns/protocol'); break;
      case 'syslogPort': case 'syslogFormat': case 'syslogServer':
        if (!syslogFile || capture.guards.get('log syslogd setting/mode') !== 'reliable' ||
            capture.guards.get('log syslogd setting/enc-algorithm') !== 'high' || capture.guards.get('log syslogd setting/status') !== 'enable') {
          return 'Chưa có CLI Syslog TLS đã đối chiếu. Cần xác nhận listener TLS, CA và bộ lọc log trước khi xuất.';
        }
        actual = capture.guards.get('log syslogd setting/' + ({ syslogServer: 'server', syslogPort: 'port', syslogFormat: 'format' }[key]));
        break;
      case 'fortianalyzerServer': case 'fortianalyzerSerial':
        actual = capture.guards.get('log fortianalyzer setting/' + (key === 'fortianalyzerSerial' ? 'serial' : 'server')); break;
      default: actual = capture.facts[key]?.value;
    }
    if (actual?.toLowerCase() !== values[key]?.toLowerCase()) {
      return 'Baseline CLI chưa khớp ' + labels[key] + ' đã yêu cầu. Cần đối chiếu trước khi xuất.';
    }
  }
}
