import type { DeviceInput } from './model.ts';
import { fortiTimezone } from './profiles.ts';
import { changePlatform, parseChangeAsIs, parseChangeTarget, type ChangeCapture, type ChangeKey, type ChangePlatform } from './assistantChangeParser.ts';
import { resolveChangeBaselines, type ChangeBaseline } from './assistantChangeRegistry.ts';

export interface ChangeRequest {
  device: DeviceInput;
  asIs: string;
  source?: { name: string; sha256?: string };
  target: string;
  mode: 'brownfield' | 'compliance';
  baselines?: ChangeBaseline[];
  project?: string;
}
export interface ChangeDifference { field: ChangeKey; before: string; after: string; line: number; source: string }
export interface ChangeResult {
  status: 'blocked' | 'noop' | 'ready' | 'drift';
  changes: ChangeDifference[];
  verification?: ChangeVerification;
  messages: string[];
  files: { name: string; content: string }[];
}

const labels: Record<ChangeKey, string> = { hostname: 'Hostname', idleMinutes: 'Admin timeout', timezone: 'Múi giờ', tls: 'TLS quản trị',
  ntpPrimary: 'NTP slot 1', ntpSecondary: 'NTP slot 2', dnsPrimary: 'DNS chính', dnsSecondary: 'DNS phụ',
  consoleTimeout: 'Timeout console', vtyTimeout: 'Timeout VTY' };

type ChangeSource = NonNullable<ChangeRequest['source']>;
export interface ChangeVerification {
  device: DeviceInput;
  expectedFields?: ChangeDifference[];
  /** Older saved conversations recorded only fields that needed a CLI change. */
  changes?: ChangeDifference[];
  source?: ChangeSource;
}

function sourceDescription(source?: ChangeSource) {
  if (!source) return [];
  const filename = source.name.replace(/[^\p{L}\p{N} ._-]/gu, '_');
  return ['Tệp đối chiếu · ' + filename, ...(/^[a-f0-9]{64}$/i.test(source.sha256 ?? '') ? ['SHA-256 · ' + source.sha256] : [])];
}

export function verifyChangeSnapshot(accepted: ChangeVerification, phase: 'after' | 'rollback', text: string, source: ChangeSource) {
  const { device } = accepted;
  const fields = accepted.expectedFields ?? accepted.changes ?? [];
  const snapshot = parseChangeAsIs(device, text, source.name);
  const expected = phase === 'after' ? 'after' : 'before';
  const expectedHost = fields.find(change => change.field === 'hostname')?.[expected] ?? device.hostname;
  if (!fields.length || snapshot.facts.hostname?.value !== expectedHost || snapshot.guards.has('unreadable:hostname')) {
    throw Error('Cần hostname của đúng thiết bị tại thời điểm đối chiếu: ' + expectedHost + '.');
  }
  const rows: string[] = [];
  let matches = 0;
  for (const change of fields) {
    const fact = snapshot.facts[change.field];
    const uncertain = snapshot.guards.has('unreadable:' + change.field) ||
      (change.field === 'consoleTimeout' && snapshot.guards.has('other-console')) ||
      (change.field === 'vtyTimeout' && snapshot.guards.has('split-vty'));
    const observed = fact && !uncertain ? fact.value : undefined;
    if (observed === change[expected]) matches++;
    const observation = observed === undefined ? 'chưa đọc được giá trị duy nhất' : `quan sát ${observed} (dòng ${fact!.line})`;
    rows.push(`- ${labels[change.field]} · yêu cầu ${change[expected]} · ${observation} · ${change.source}`);
  }
  const expectedSettings = Object.fromEntries(fields.map(change => [change.field, { value: change[expected], source: change.source, locked: false }]));
  let dependencyIssue = '';
  try { checkDependencies(snapshot, expectedSettings); }
  catch (error) { dependencyIssue = error instanceof Error ? error.message : 'Chưa xác minh được các điều kiện phụ thuộc.'; }
  const status = matches === fields.length && !dependencyIssue ? 'ĐẠT' : 'CẦN ĐỐI CHIẾU';
  const summary = (phase === 'after' ? 'Sau thay đổi' : 'Sau rollback') + ` · ${status} · ${matches}/${fields.length} trường khớp trong bản chụp.`;
  const report = ['# Đối chiếu giá trị cấu hình', '', summary, '', [expectedHost, device.model, device.version, device.build].filter(Boolean).join(' · '),
    ...sourceDescription(source), ...(accepted.source ? ['','Nguồn hiện trạng ban đầu', ...sourceDescription(accepted.source)] : []), '', ...rows, ...(dependencyIssue ? ['', dependencyIssue] : []),
    ...(!accepted.expectedFields ? ['Phiên cũ chỉ lưu các trường có delta. Lập lại yêu cầu với bản chụp gốc để đối chiếu toàn bộ baseline.'] : []),
    '', 'Thu bản running-config mới từ đúng thiết bị sau bước cần kiểm chứng. SHA-256 nhận diện nội dung tệp. Đối chiếu riêng thời điểm thu và trạng thái dịch vụ tại thiết bị.'];
  return { summary, files: [{ name: '09-' + phase + '-verification.md', text: report.join('\n') + '\n' }] };
}

function emit(device: DeviceInput, platform: ChangePlatform, values: { field: ChangeKey; value: string }[]) {
  const lines: string[] = [];
  if (platform === 'ios' || platform === 'nxos') {
    lines.push('configure terminal');
    for (const { field, value } of values) {
      if (field === 'hostname') lines.push((platform === 'ios' ? 'hostname ' : 'switchname ') + value);
      else if (field === 'consoleTimeout' || field === 'vtyTimeout') {
        const role = field === 'consoleTimeout' ? 'console' : 'vty';
        const range = platform === 'ios' ? (role === 'console' ? ' 0' : ' 0 15') : '';
        lines.push('line ' + role + range, ' exec-timeout ' + value + (platform === 'ios' ? ' 0' : ''), ' exit');
      } else throw Error('Adapter không thể biên dịch trường trên nền tảng đã chọn.');
    }
    lines.push('end');
  } else if (platform === 'junos') {
    for (const { field, value } of values) {
      if (field !== 'hostname') throw Error('Adapter Junos chưa hỗ trợ trường này.');
      lines.push('set system host-name ' + value);
    }
  } else {
    const blocks = new Map<string, string[]>();
    for (const { field, value } of values) {
      let path = 'system global', command: string[];
      switch (field) {
        case 'hostname': command = ['set hostname "' + value + '"']; break;
        case 'idleMinutes': command = ['set admintimeout ' + value]; break;
        case 'timezone': command = ['set timezone ' + fortiTimezone(device.version, value)]; break;
        case 'tls': command = ['set admin-https-ssl-versions ' + (value === 'modern' ? 'tlsv1-2 tlsv1-3' : value)]; break;
        case 'dnsPrimary':
        case 'dnsSecondary':
          path = 'system dns'; command = ['set ' + (field === 'dnsPrimary' ? 'primary' : 'secondary') + ' ' + value]; break;
        case 'ntpPrimary':
        case 'ntpSecondary':
          path = 'system ntp'; command = ['config ntpserver', '    edit ' + (field === 'ntpPrimary' ? '1' : '2'),
            '        set server "' + value + '"', '    next', 'end']; break;
        default: throw Error('Adapter FortiOS chưa hỗ trợ trường này.');
      }
      blocks.set(path, [...(blocks.get(path) ?? []), ...command]);
    }
    for (const [path, commands] of blocks) lines.push('config ' + path, ...commands.map(cmd => '    ' + cmd), 'end');
  }
  const output = lines.join('\n') + '\n';
  const roundtrip = Object.entries(parseChangeTarget(device, output));
  if (roundtrip.length !== values.length || !values.every(({field, value}) => roundtrip.some(([name, fact]) => name === field && fact.value === value))) {
    throw Error('Kiểm tra đọc lại CLI không khớp với thay đổi dự kiến.');
  }
  return output;
}

function checkDependencies(asIs: ChangeCapture, settings: ReturnType<typeof resolveChangeBaselines>) {
  if (settings.consoleTimeout && asIs.guards.has('other-console') || settings.vtyTimeout && asIs.guards.has('split-vty')) {
    throw Error('Phạm vi console/VTY không khớp adapter. Cần đối chiếu từng dải line trước khi thay timeout.');
  }
  for (const service of ['dns', 'ntp'] as const) {
    const primary = service === 'dns' ? 'dnsPrimary' : 'ntpPrimary';
    const secondary = service === 'dns' ? 'dnsSecondary' : 'ntpSecondary';
    if (!settings[primary] && !settings[secondary]) continue;
    const current = (key: typeof primary | typeof secondary) => asIs.facts[key]?.value;
    const planned = (key: typeof primary | typeof secondary) => settings[key]?.value ?? current(key);
    if (!current(primary) || !current(secondary) || asIs.guards.has('unreadable:' + primary) || asIs.guards.has('unreadable:' + secondary)) {
      throw Error(`Cần đối chiếu cả hai máy chủ ${service.toUpperCase()} hiện hành để kiểm tra phụ thuộc và hoàn tác.`);
    }
    if (planned(primary)?.toLowerCase() === planned(secondary)?.toLowerCase()) throw Error(`Hai máy chủ ${service.toUpperCase()} sau thay đổi bị trùng.`);
    if (service === 'dns' && asIs.guards.get('system dns/protocol') !== 'cleartext') {
      throw Error('Cần As-is DNS có protocol cleartext. Thay đổi endpoint DoT/DoH cần kiểm tra danh tính chứng thư riêng.');
    }
    if (service === 'ntp' && (asIs.guards.get('system ntp/type') !== 'custom' ||
        asIs.guards.get('system ntp/ntpsync') !== 'enable' || asIs.guards.has('ntp-extra'))) {
      throw Error('Cần cấu hình NTP custom đang bật, slot 1/2 rõ ràng và không có thuộc tính phụ cần đối chiếu.');
    }
  }
}

// Moving a primary server onto the old secondary endpoint requires changing the secondary first.
// The exact reverse of a valid sequence is also valid for rollback.
function orderEndpointChanges(asIs: ChangeCapture, differences: ChangeDifference[]) {
  const ordered = [...differences];
  for (const [primary, secondary] of [['dnsPrimary', 'dnsSecondary'], ['ntpPrimary', 'ntpSecondary']] as const) {
    const first = ordered.find(change => change.field === primary);
    const second = ordered.find(change => change.field === secondary);
    if (!first || !second) continue;
    const moveFirstLast = first.after.toLowerCase() === asIs.facts[secondary]!.value.toLowerCase();
    const moveSecondLast = second.after.toLowerCase() === asIs.facts[primary]!.value.toLowerCase();
    if (moveFirstLast && moveSecondLast) throw Error('Hai endpoint đổi chỗ lẫn nhau. Cần phương án trung gian đã duyệt để giữ khả dụng.');
    if ((moveFirstLast && ordered.indexOf(first) < ordered.indexOf(second)) ||
        (moveSecondLast && ordered.indexOf(second) < ordered.indexOf(first))) {
      const i = ordered.indexOf(first), j = ordered.indexOf(second);
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
  }
  return ordered;
}

function captureCommands(platform: ChangePlatform, fields: ChangeKey[]) {
  if (platform === 'fortios') return ['show full-configuration system global',
    ...(fields.some(f => f.startsWith('dns')) ? ['show full-configuration system dns'] : []),
    ...(fields.some(f => f.startsWith('ntp')) ? ['show full-configuration system ntp'] : [])];
  if (platform === 'junos') return ['show configuration | display set'];
  return ['show running-config'];
}

export function runAssistantChange(request: ChangeRequest): ChangeResult {
  try {
    const { device, mode } = request;
    if (mode !== 'brownfield' && mode !== 'compliance') throw Error('Chế độ xử lý chưa được hỗ trợ.');
    const platform = changePlatform(device);
    const asIs = parseChangeAsIs(device, request.asIs, request.source?.name);
    if (asIs.facts.hostname?.value !== device.hostname || !device.hostname || asIs.guards.has('unreadable:hostname')) {
      throw Error('Hostname As-is phải có một giá trị rõ ràng, trùng chính xác hostname thiết bị hiện hành.');
    }
    const settings = resolveChangeBaselines(device, request.project, request.baselines ?? [], request.target);
    checkDependencies(asIs, settings);
    const expectedFields: ChangeDifference[] = [];
    const audit: string[] = [];
    const fields = Object.keys(settings) as ChangeKey[];
    for (const field of fields) {
      const current = asIs.facts[field], desired = settings[field]!;
      if (!current || asIs.guards.has('unreadable:' + field)) throw Error(`Chưa đọc được giá trị As-is duy nhất của ${labels[field]}. Cần capture rõ trường này để so sánh và hoàn tác.`);
      audit.push(`- ${labels[field]} · As-is dòng ${current.line} = ${current.value} → ${desired.value} (${desired.source})${desired.lockedBy ? ' · khóa bởi ' + desired.lockedBy : ''}`);
      expectedFields.push({ field, before: current.value, after: desired.value, line: current.line, source: desired.source });
    }
    const changes = expectedFields.filter(field => field.before !== field.after);
    const warnings = asIs.unknown.length ? [`As-is có ${asIs.unknown.length} dòng ngoài phạm vi đối chiếu, gồm dòng ${asIs.unknown.slice(0, 20).join(', ')}${asIs.unknown.length > 20 ? '…' : ''}. Các dòng này không tham gia sinh CLI.`] : [];
    const outcome = !changes.length ? 'Các trường yêu cầu đã khớp.' :
      mode === 'compliance' ? `Có ${changes.length} trường lệch baseline.` : `Đã tạo delta và rollback cho ${changes.length} trường thay đổi.`;
    const messages = [outcome, ...warnings];
    const descriptor = [device.hostname, device.model, device.version, device.build, device.hardwareRevision].filter(Boolean).join(' · ');
    const report = ['# Kết quả đối chiếu', '', descriptor, ...sourceDescription(request.source), '', outcome, ...audit, '', ...warnings,
      'Kết quả áp dụng cho các trường có trong Target và baseline đã chọn. Model và phiên bản lấy từ thiết bị đã chọn, hostname đối chiếu với As-is.'].join('\n') + '\n';
    const files = [{ name: '07-Validation-Report.md', content: report }];
    if (mode === 'brownfield' && changes.length) {
      const commands = captureCommands(platform, fields).map(value => '- ' + value);
      const ordered = orderEndpointChanges(asIs, changes);
      const forward = emit(device, platform, ordered.map(({field, after}) => ({field, value: after})));
      const rollback = emit(device, platform, [...ordered].reverse().map(({field, before}) => ({field, value: before})));
      files.unshift({name:'00-Precheck.md',content:['# Trước thay đổi','',descriptor,
        'Xác nhận đúng thiết bị standalone, model/build, sao lưu running-config và kiểm tra quyền truy cập console/OOB.',
        'Thu lại cấu hình ngay trước thay đổi, đối chiếu từng giá trị As-is trong báo cáo. Dừng nếu khác hoặc còn candidate/chỉnh sửa đồng thời.', ...commands,
        ...(platform === 'junos' ? ['Kiểm tra candidate sạch tại [edit] trước khi nạp delta hoặc rollback.'] : [])].join('\n') + '\n'},
      {name:'01-' + device.hostname + '-delta.cli',content:forward},
      {name:'05-Verification.md',content:['# Xác minh sau thay đổi','',...commands,'',
        'Đối chiếu từng giá trị Target trong báo cáo, kiểm tra lại truy cập quản trị và dịch vụ liên quan.',
        ...(fields.some(f => f.startsWith('dns')) ? ['Xác nhận phân giải các tên cần dùng qua resolver mới từ chính thiết bị.'] : []),
        ...(fields.some(f => f.startsWith('ntp')) ? ['Đối chiếu trạng thái đồng bộ và nguồn thời gian thực tế.'] : []),
        ...(platform === 'junos' ? ['Trong chế độ cấu hình tại [edit], rà show | compare và commit check trước khi quyết định commit theo quy trình vận hành.'] : []),
        'Để đối chiếu trên Assistant, đính kèm bản trích running-config sau thay đổi đặt tên after.cfg rồi nhắn “Kiểm tra sau thay đổi”. Sau khi rollback, dùng post-rollback.cfg và nhắn “Kiểm tra sau rollback”.',
        'Nếu xác minh thất bại, dừng. Chỉ dùng rollback khi các trường hiện hành vẫn khớp Target vừa áp dụng, rồi đối chiếu giá trị As-is.'].join('\n') + '\n'},
      {name:'06-' + device.hostname + '-rollback.cli',content:rollback});
    }
    return { status: !changes.length ? 'noop' : mode === 'compliance' ? 'drift' : 'ready', messages, changes, files,
      ...(mode === 'brownfield' && { verification: { device, expectedFields, source: request.source } }) };
  } catch (error) {
    return {status:'blocked',messages:[error instanceof Error ? error.message : 'Dữ liệu thay đổi không hợp lệ.'],changes:[],files:[]};
  }
}
