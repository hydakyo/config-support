import type { DeviceCatalogEntry } from './model.ts';
import { integerInRange, isOnLinkNextHop, isUnicastIpv4, parseCidr, validHostname } from './validator.ts';
import { network } from './assistantFortiServices.ts';
import { containsConfigurationText } from './assistantPlanValidation.ts';

const deviceHeader = 'Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-HQ';
export const fortiSdwanExample = [deviceHeader,
  'SD-WAN zone INTERNET',
  'SD-WAN member 1 port9 192.0.2.2/30 gateway 192.0.2.1',
  'SD-WAN member 2 port10 198.51.100.2/30 gateway 198.51.100.1',
  'SD-WAN address USERS 10.20.0.0/24', 'SD-WAN address ERP 203.0.113.50/32',
  'SD-WAN rule 5 ERP-PRIMARY từ USERS đến ERP ưu tiên 1,2',
].join('\n');
export const fortiVpnExample = [deviceHeader,
  'VPN IKEv2 HQ-BR trên port9 local 192.0.2.2/30 peer 198.51.100.2',
  'Phase1 aes256-sha256 DH 19',
  'Phase2 HQ-BR-APP aes256-sha256 PFS 19 từ 10.20.0.0/24 đến 10.30.0.0/24',
].join('\n');
export const isFortiWanIntent = (text: string) => /(?:^|\n)\s*(?:sd[- ]?wan\s+(?:zone|member|address|rule|underlay|health-check|default-route|failover)|vpn\s+ikev2|phase[12]\s+)\b/iu.test(text);

const guide = 'https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/';
const reference = 'https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/7f08d735-5ac6-11f1-a33a-02356ffb40d9/FortiOS-7.6.7-CLI_Reference.pdf';
const nameOk = (value: string, limit = 30) => value.length <= limit && /^[a-z][a-z0-9_-]*$/i.test(value);
const cleanId = (value: string) => integerInRange(value, 1, 65535);
type Row = { line: number; body: string };
type Prefix = NonNullable<ReturnType<typeof network>>;
const covers = (outer: Prefix, inner: Prefix) => outer.first <= inner.first && outer.last >= inner.last;
const overlaps = (left: Prefix, right: Prefix) => left.first <= right.last && right.first <= left.last;

function invalid(line: number, reason: string): never {
  throw new Error('Dòng ' + line + ' · ' + reason);
}

function usablePort(entry: DeviceCatalogEntry, name: string) {
  return entry.ports.some(port => port.name === name && port.physical && port.vlan && port.cliNameVerified !== false &&
    !/^(?:ha\d*|mgmt\d*)$/i.test(port.name));
}

function validationReport(rows: Row[], sources: string[], scope: string) {
  return ['# Đối chiếu thiết kế', scope,
    ...rows.map(row => '- Dòng ' + row.line + ' · ' + row.body),
    '', ...sources.map(url => '- ' + url)].join('\n');
}

function compileSdwan(entry: DeviceCatalogEntry, hostname: string, rows: Row[], cluster?: { a: string; b: string }) {
  let zone = '';
  let configureUnderlay = false;
  let health: { name: string; servers: string[]; line: number } | undefined;
  let defaultRoute: { id: string; zone: string; line: number } | undefined;
  let failover: { id: string; name: string; order: string[]; line: number } | undefined;
  const members = new Map<string, { port: string; gateway: string; ip: NonNullable<ReturnType<typeof parseCidr>> }>();
  const addresses = new Map<string, Prefix>();
  const rules: { id: string; name: string; src: string; dst: string; order: string[]; line: number }[] = [];
  for (const { body, line } of rows) {
    let hit;
    if ((hit = /^sd[- ]?wan zone (\S+)$/i.exec(body))) {
      const name = hit[1];
      if (zone || !nameOk(name, 15) || /^virtual-wan-link$/i.test(hit[1]) ||
          entry.ports.some(p => p.name.toLowerCase() === name.toLowerCase())) invalid(line, 'Cần đúng một tên zone mới, khác tên cổng và zone mặc định.');
      zone = hit[1];
    } else if ((hit = /^sd[- ]?wan member (\d+) (\S+) (\S+) gateway (\S+)$/i.exec(body))) {
      const [, id, port, cidr, gateway] = hit;
      const ip = parseCidr(cidr);
      if (!cleanId(id) || !usablePort(entry, port) || members.has(id) || !ip || !isOnLinkNextHop(ip, gateway)) {
        invalid(line, 'Kiểm tra ID, cổng data, IP host và gateway cùng subnet của member.');
      }
      if ([...members.values()].some(item => item.port === port || (item.ip.first <= ip.last && ip.first <= item.ip.last))) invalid(line, 'Hai member dùng trùng cổng hoặc subnet chồng lấn.');
      members.set(id, { port, gateway, ip });
    } else if (/^sd[- ]?wan underlay static$/i.test(body)) {
      if (configureUnderlay) invalid(line, 'Chỉ khai báo đặt IP underlay một lần.');
      configureUnderlay = true;
    } else if ((hit = /^sd[- ]?wan health-check (\S+) ping (\S+(?:\s+\S+)?)$/i.exec(body))) {
      const servers = hit[2].split(/[\s,]+/);
      if (health || !nameOk(hit[1]) || servers.length > 2 || servers.some(server => !isUnicastIpv4(server)) || new Set(servers).size !== servers.length) {
        invalid(line, 'Dùng một tên health-check và một hoặc hai địa chỉ IPv4 ping riêng biệt.');
      }
      health = { name: hit[1], servers, line };
    } else if ((hit = /^sd[- ]?wan default-route (\d+) (\S+)$/i.exec(body))) {
      if (defaultRoute || !cleanId(hit[1])) invalid(line, 'Dùng một ID default route hợp lệ.');
      defaultRoute = { id: hit[1], zone: hit[2], line };
    } else if ((hit = /^sd[- ]?wan failover (\d+) (\S+) (\d+) (\d+)$/i.exec(body))) {
      if (failover || !cleanId(hit[1]) || !nameOk(hit[2]) || hit[3] === hit[4]) invalid(line, 'Rule failover cần tên, ID và hai member chính/dự phòng khác nhau.');
      failover = { id: hit[1], name: hit[2], order: [hit[3], hit[4]], line };
    } else if ((hit = /^sd[- ]?wan address (\S+) (\S+)$/i.exec(body))) {
      const name = hit[1], prefix = network(hit[2]);
      if (!nameOk(name) || /^(?:all|none)$/i.test(hit[1]) || [...addresses.keys()].some(key => key.toLowerCase() === name.toLowerCase()) ||
          !prefix || hit[2].endsWith('/0')) invalid(line, 'Cần tên address mới và một subnet xác định cho workload.');
      addresses.set(hit[1], prefix);
    } else if ((hit = /^sd[- ]?wan rule (\d+) (\S+) (?:từ|from) (\S+) (?:đến|to) (\S+) (?:ưu tiên|priority) (\d+(?:[, +]+\d+)*)$/iu.exec(body))) {
      const [, id, name, src, dst, priority] = hit;
      if (!cleanId(id) || !nameOk(name) || rules.some(r => r.id === id || r.name.toLowerCase() === name.toLowerCase())) invalid(line, 'Tên hoặc ID rule không hợp lệ hoặc bị trùng.');
      const order = priority.split(/[, +]+/);
      if (new Set(order).size !== order.length) invalid(line, 'Thứ tự ưu tiên chứa member lặp.');
      rules.push({ id, name, src, dst, order, line });
    } else invalid(line, 'Dòng chưa ánh xạ vào thiết kế SD-WAN. Gói đang chờ toàn bộ yêu cầu.');
  }
  if (!zone || !members.size) invalid(1, 'Thiếu zone hoặc member SD-WAN.');
  if (defaultRoute && defaultRoute.zone !== zone) invalid(defaultRoute.line, 'Default route phải đi qua đúng zone ' + zone + '.');
  if (health && health.servers.some(server => {
    const { first } = network(server + '/32')!;
    return [...members.values()].some(({ ip }) => ip.first <= first && first <= ip.last);
  })) {
    invalid(health.line, 'Dùng IP đích ping ngoài subnet underlay để kiểm tra đường truyền qua gateway của các member.');
  }
  if (failover) {
    if (!health || !defaultRoute) invalid(failover.line, 'Rule chính/dự phòng cần health-check ping và default route qua zone.');
    if (members.size !== 2 || failover.order.some(id => !members.has(id))) invalid(failover.line, 'Rule chính/dự phòng phải tham chiếu đúng hai member đã khai báo.');
    if (rules.some(rule => Number(rule.id) >= Number(failover.id) || rule.name.toLowerCase() === failover!.name.toLowerCase())) {
      invalid(failover.line, 'Đặt rule failover tổng quát sau các rule theo luồng, dùng tên riêng và ID lớn hơn.');
    }
  }
  if (addresses.size && !rules.length) invalid(1, 'Đã khai báo address. Cần rule xác định workload và thứ tự member.');
  for (const [index, rule] of rules.entries()) {
    const src = addresses.get(rule.src), dst = addresses.get(rule.dst);
    if (!src || !dst || rule.order.some(id => !members.has(id))) invalid(rule.line, 'Rule phải tham chiếu đúng các address và member đã khai báo.');
    if (rules.slice(0, index).some(r => covers(addresses.get(r.src)!, src) && covers(addresses.get(r.dst)!, dst))) {
      invalid(rule.line, 'Rule bị che bởi rule trước cho cùng luồng.');
    }
  }
  const addressCli = [...addresses].flatMap(([name, prefix]) => ['    edit "' + name + '"', '        set subnet ' + prefix.cli, '    next']);
  const memberCli = [...members].flatMap(([id, m]) => ['        edit ' + id, '            set interface "' + m.port + '"',
    '            set zone "' + zone + '"', '            set gateway ' + m.gateway, '        next']);
  const serviceRules = [...rules, ...(failover ? [{ ...failover, src: 'all', dst: 'all' }] : [])];
  const ruleCli = serviceRules.flatMap(r => ['        edit ' + r.id, '            set name "' + r.name + '"', '            set mode manual',
    ...(failover?.id === r.id ? ['            set load-balance disable'] : []),
    '            set src "' + r.src + '"', '            set dst "' + r.dst + '"', '            set priority-members ' + r.order.join(' '), '        next']);
  const underlayCli = configureUnderlay ? ['config system interface', ...[...members.values()].flatMap(({ port, ip }) => [
    '    edit "' + port + '"', '        set mode static', '        set ip ' + ip.address + ' ' + ip.mask, '    next',
  ]), 'end'] : [];
  const healthCli = health ? ['    config health-check', '        edit "' + health.name + '"',
    '            set protocol ping', '            set detect-mode active', '            set probe-packets enable',
    '            set server ' + health.servers.map(server => '"' + server + '"').join(' '),
    '            set members ' + [...members.keys()].join(' '), '            set update-static-route enable',
    '            set update-cascade-interface disable', '        next', '    end'] : [];
  const routeCli = defaultRoute ? ['config router static', '    edit ' + defaultRoute.id, '        set dst 0.0.0.0 0.0.0.0',
    '        set sdwan-zone "' + zone + '"', '    next', 'end'] : [];
  const config = [...underlayCli, ...(addressCli.length ? ['config firewall address', ...addressCli, 'end'] : []), 'config system sdwan', '    set status enable', '    config zone',
    '        edit "' + zone + '"', '        next', '    end', '    config members', ...memberCli, '    end',
    ...healthCli, ...(ruleCli.length ? ['    config service', ...ruleCli, '    end'] : []), 'end', ...routeCli, ''].join('\n');
  const scope = `FortiOS 7.6.7 · thiết bị vật lý mới · ${cluster ? `FGCP A/P ${cluster.a}/${cluster.b}` : 'standalone'} · root VDOM · IPv4 tĩnh.`;
  const wanSummary = failover ? `Zone ${zone} · chính ${members.get(failover.order[0])!.port}, dự phòng ${members.get(failover.order[1])!.port}. Có ping health-check, default route và rule ưu tiên.`
    : `Đã lập zone ${zone}, ${members.size} member${serviceRules.length ? ` và ${serviceRules.length} rule manual` : ''}${health ? ', có ping health-check' : ''}${defaultRoute ? ' và default route' : ''}.`;
  return {
    title: 'SD-WAN · ' + hostname,
    summary: wanSummary + ' Đối chiếu cổng WAN, bảng định tuyến và policy đi ra zone trước khi nạp.',
    files: [
      { name: '00-Precheck.md', text: [scope, 'Sao lưu cấu hình và giữ đường console. Dừng nếu SD-WAN đang phục vụ traffic, tên/ID đã tồn tại, cổng còn tham chiếu hoặc IP underlay khác thiết kế.',
        ...rows.filter(r => /wan member /i.test(r.body)).map(r => r.body),
        configureUnderlay ? 'CLI đặt IPv4 tĩnh trên các cổng WAN đã khai báo. Đối chiếu membership LAN/FortiLink, DHCP và mọi tham chiếu trước khi nạp.'
          : 'IP cổng là điều kiện đầu vào. Đối chiếu hoặc cấu hình underlay trước khi tạo member.',
        ...(health ? ['Xác nhận mỗi đích ping trả lời qua từng ISP. Để chuyển tuyến theo health-check này, đối chiếu để hai member chỉ tham gia bộ đích ping đã khai báo.',
          'Nếu có health-check khác áp vào cùng member, FortiOS chỉ đánh dấu đường bị mất khi tất cả health-check trên đường đó cùng thất bại.'] : []),
        'Xác nhận các route cạnh tranh và firewall policy dự kiến theo zone. Việc bật SD-WAN thay đổi lựa chọn đường đi.'].join('\n') },
      { name: hostname + '-sdwan.cli', text: config },
      { name: '05-Verification.md', text: [rules.length ? 'Đối chiếu member, gateway, thứ tự rule và đường đi bằng lưu lượng thử nghiệm đã duyệt.' :
        'Đối chiếu đúng zone, từng ID member, interface và gateway với yêu cầu. Kiểm tra underlay và các route đang hoạt động.',
        ...(failover ? ['Thử lưu lượng mới khi cả hai đường hoạt động. Mô phỏng mất ping qua đường chính, kiểm tra phiên mới đi đường dự phòng và thử lại sau khi khôi phục.'] : []),
        '', 'show system sdwan', 'get router info routing-table all', ...(health ? ['diagnose sys sdwan health-check'] : []),
        ...(serviceRules.length ? ['diagnose sys sdwan service4'] : [])].join('\n') },
      { name: '06-Rollback.md', text: ['Dừng luồng thử nghiệm. Khi xác nhận tất cả đối tượng mới, tháo route và policy mới phụ thuộc zone nếu đã tạo ngoài gói, rồi gỡ theo thứ tự dưới đây. Nếu có tham chiếu mới, dừng và đối chiếu backup.',
        ...(defaultRoute ? ['config router static', '    delete ' + defaultRoute.id, 'end'] : []),
        'config system sdwan', ...(serviceRules.length ? ['    config service', ...serviceRules.toReversed().map(r => '        delete ' + r.id), '    end'] : []),
        ...(health ? ['    config health-check', '        delete "' + health.name + '"', '    end'] : []), '    config members',
        ...[...members.keys()].reverse().map(id => '        delete ' + id), '    end', '    config zone', '        delete "' + zone + '"', '    end', 'end',
        ...(addressCli.length ? ['config firewall address', ...[...addresses.keys()].reverse().map(name => '    delete "' + name + '"'), 'end'] : []),
        'Phục hồi trạng thái SD-WAN' + (configureUnderlay ? ' và cấu hình IP cổng' : '') + ' theo backup qua console. Đối chiếu bảng định tuyến và traffic.'].join('\n') },
      { name: '07-Validation.md', text: validationReport(rows, [reference + '#page=1961', guide + '87794', guide + '818746/sd-wan-related-diagnose-commands',
        ...(health ? ['https://docs.fortinet.com/document/fortigate/7.6.6/administration-guide/580649/link-health-monitor'] : [])], scope) },
    ],
  };
}

function compileVpn(entry: DeviceCatalogEntry, hostname: string, rows: Row[]) {
  let tunnel: { name: string; port: string; local: string; peer: string } | undefined;
  let phase1: { proposal: string; group: string } | undefined;
  let phase2: { name: string; proposal: string; group: string; src: Prefix; dst: Prefix } | undefined;
  for (const { body, line } of rows) {
    let hit;
    if ((hit = /^vpn ikev2 (\S+) (?:trên|on) (\S+) local (\S+) peer (\S+)$/iu.exec(body))) {
      const [, name, port, cidr, peer] = hit;
      const ip = parseCidr(cidr);
      if (tunnel || !nameOk(name, 15) || entry.ports.some(p => p.name.toLowerCase() === name.toLowerCase()) || !usablePort(entry, port) || !ip || !isUnicastIpv4(peer) || ip.address === peer) invalid(line, 'Kiểm tra tên tunnel mới, cổng underlay, local IP và địa chỉ peer tĩnh.');
      tunnel = { name, port, local: ip.address, peer };
    } else if ((hit = /^phase1 (aes(?:128|256)-sha256) dh (14|19|20)$/i.exec(body))) {
      if (phase1) invalid(line, 'Trùng proposal Phase 1.');
      phase1 = { proposal: hit[1].toLowerCase(), group: hit[2] };
    } else if ((hit = /^phase2 (\S+) (aes(?:128|256)-sha256) pfs (14|19|20) (?:từ|from) (\S+) (?:đến|to) (\S+)$/iu.exec(body))) {
      const src = network(hit[4]), dst = network(hit[5]);
      if (phase2 || !nameOk(hit[1], 15) || !src || !dst || overlaps(src, dst)) invalid(line, 'Cần một Phase 2, tên hợp lệ và hai selector IPv4 tách biệt.');
      phase2 = { name: hit[1], proposal: hit[2].toLowerCase(), group: hit[3], src, dst };
    } else invalid(line, 'Dòng chưa ánh xạ. Cần VPN IKEv2, Phase1 và Phase2 với selector IPv4. Nhập PSK trực tiếp trên thiết bị.');
  }
  if (!tunnel || !phase1 || !phase2) invalid(1, 'Cần khai báo tunnel, proposal/DH Phase 1, proposal/PFS và selector hai phía của Phase 2.');
  const endpoints = [network(tunnel.local + '/32')!, network(tunnel.peer + '/32')!];
  if (endpoints.some(ip => covers(phase2.src, ip) || covers(phase2.dst, ip))) invalid(1, 'Selector bao phủ địa chỉ IKE endpoint. Kiểm tra subnet underlay và traffic selector.');
  const scope = 'FortiGate vật lý mới · standalone · FortiOS 7.6.7 · root VDOM · IPv4 site-to-site route-based · một peer tĩnh · PSK nhập qua console.';
  return {
    title: 'VPN IKEv2 · ' + hostname,
    summary: 'Đã kiểm tra template Phase 1/2 cho ' + tunnel.name + '. Gói review chờ PSK, xác minh peer, routing và policy trên thiết bị.',
    files: [
      { name: '00-Precheck.md', text: [scope, 'Sao lưu cấu hình. Xác nhận tên tunnel và Phase 2 chưa tồn tại, cổng underlay và IP local đúng, đường đến peer đi ngoài tunnel, UDP 500/4500 và ESP theo thiết kế.',
        'Đối chiếu proposal, DH/PFS, lifetime, peer identity, NAT-T và selector đảo chiều với đầu xa. Dừng nếu còn khác biệt. Tuyến tới mạng đích và policy nghiệp vụ phải được duyệt riêng.'].join('\n') },
      { name: hostname + '-ikev2-template.md', text: ['# Template review · ' + tunnel.name,
        'Hoàn thiện mục [PSK] trong phiên console riêng của hai đầu. Không lưu khóa vào ứng dụng hoặc gói bàn giao.',
        '', 'config vpn ipsec phase1-interface', '    edit "' + tunnel.name + '"', '        set interface "' + tunnel.port + '"',
        '        set ike-version 2', '        set local-gw ' + tunnel.local, '        set remote-gw ' + tunnel.peer,
        '        set proposal ' + phase1.proposal, '        set dhgrp ' + phase1.group,
        '        [PSK] Nhập khóa đã duyệt trực tiếp bằng trường psksecret của Phase 1.',
        '    next', 'end', 'config vpn ipsec phase2-interface', '    edit "' + phase2.name + '"',
        '        set phase1name "' + tunnel.name + '"', '        set proposal ' + phase2.proposal, '        set pfs enable',
        '        set dhgrp ' + phase2.group, '        set src-subnet ' + phase2.src.cli, '        set dst-subnet ' + phase2.dst.cli, '    next', 'end'].join('\n') },
      { name: '05-Verification.md', text: 'Sau khi hoàn thiện trên console, kiểm tra trạng thái IKE SA, child SA, selector, packet counter hai chiều và traffic nghiệp vụ.\n\nget vpn ipsec tunnel summary\nget router info routing-table all' },
      { name: '06-Rollback.md', text: 'Dừng lưu lượng thử nghiệm, thu hồi policy và route mới trỏ vào ' + tunnel.name + ' theo hồ sơ triển khai. Gỡ Phase 2 ' + phase2.name + ' trước Phase 1 ' + tunnel.name + ' sau khi kiểm tra tham chiếu. Khôi phục theo backup nếu còn sai lệch. Đối chiếu trạng thái hai phía.' },
      { name: '07-Validation.md', text: validationReport(rows, [reference + '#page=2281', reference + '#page=2332', guide + '913287/basic-site-to-site-vpn-with-pre-shared-key'], scope) },
    ],
  };
}

export function compileFortiWan(entry: DeviceCatalogEntry, hostname: string, body: string, cluster?: { a: string; b: string }) {
  if (!entry.fortios || entry.version !== '7.6.7' || entry.build !== '3704' || entry.cloudProvider || entry.hypervisor || !validHostname(hostname)) throw new Error('Cần hostname hợp lệ và FortiGate vật lý chạy FortiOS 7.6.7 build 3704.');
  if (containsConfigurationText(body) || /(?:psk(?:secret)?|password|mật khẩu|private key)/iu.test(body)) throw new Error('Tệp chứa CLI hoặc thông tin xác thực. Chỉ nhập thông số thiết kế, xử lý PSK riêng trên console.');
  const rows = body.split(/\r?\n/).map((text, index) => ({ body: text.trim(), line: index + 1 })).filter(row => row.body);
  if (rows.some(row => /^sd[- ]?wan\b/i.test(row.body))) return compileSdwan(entry, hostname, rows, cluster);
  if (cluster) throw new Error('Phần WAN dùng chung của topology hỗ trợ SD-WAN.');
  return compileVpn(entry, hostname, rows);
}
