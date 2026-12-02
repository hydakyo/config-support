import { generate } from './generate.ts';
import { supportsFortiServiceDesign } from './assistantFortiServices.ts';
import { resolveTopologyNode } from './assistantTopologyNode.ts';
import { readBranchCli, requireBranchFields } from './assistantServiceReadback.ts';
import { ipsecReadbackCommands } from './assistantIpsecReadback.ts';
import { isUnicastIpv4, parseCidr } from './validator.ts';
import type { DeviceCatalogEntry, ExportFile, ProjectInput } from './model.ts';
import type { IpsecPairDraft, IpsecPairQuestion, IpsecSite } from './assistantIpsecPairIntent.ts';

const guide = 'https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/913287/basic-site-to-site-vpn-with-pre-shared-key';
const routing = 'https://docs.fortinet.com/document/fortigate/7.6.0/administration-guide/139692/routing-concepts';
const quotes = (name: string) => '"' + name + '"';
const lines = (parts: string[]) => parts.join('\n') + '\n';
type Address = NonNullable<ReturnType<typeof parseCidr>>;
type Ip = Address & { prefix: number };
type Site = { hostname: string; entry: DeviceCatalogEntry; lanPort: string; lanName: string; wanPort: string;
  wan: Ip; lan: Ip; gateway?: string; lanPrefix: string; project: ProjectInput };
type Rows = [object: string, fields: Record<string, string>][];
type PairResult = { title: string; summary: string; files: ExportFile[]; ready: boolean;
  question?: IpsecPairQuestion; previewFiles?: ExportFile[] };

const contains = ({ first, last }: Address, value: Address) => first <= value.first && value.last <= last;
const overlaps = (a: Ip, b: Ip) => a.first <= b.last && b.first <= a.last;
const ipText = (value: number) => [24,16,8,0].map(shift => (value >>> shift) & 255).join('.');
const prefix = (ip: Ip) => ipText(ip.first) + '/' + ip.prefix;
const ipSubnet = (ip: Address) => ipText(ip.first) + ' ' + ip.mask;
function ipField(value: string, label: string) {
  const ip = parseCidr(value);
  const prefixLength = Number(value.split('/')[1]);
  if (!ip || !isUnicastIpv4(ip.address) || prefixLength === 32) throw Error(label + ' cần IPv4/CIDR host hợp lệ.');
  return { ...ip, prefix: prefixLength };
}
function section(table: string, rows: Rows) {
  return ['config ' + table, ...rows.flatMap(([id, fields]) =>
    ['    edit ' + id, ...Object.entries(fields).map(([key, value]) => `        set ${key} ${value}`), '    next']), 'end'];
}
function remove(table: string, ids: readonly string[]) {
  return ids.length ? ['config ' + table, ...ids.map(id => '    delete ' + id), 'end'] : [];
}
function physicalPort(entry: DeviceCatalogEntry, input: string, label: string) {
  const port = entry.ports.find(p => p.name.toLowerCase() === input.toLowerCase());
  if (!port?.physical || port.cliNameVerified === false || /^(?:ha\d*|mgmt\d*|fortilink)$/i.test(port.name))
    throw Error(`${label} cần cổng data vật lý trong catalog của ${entry.model}.`);
  return port.name;
}
function prepareSite(site: IpsecSite, entry: DeviceCatalogEntry, tunnelName: string): Site {
  const hostname = site.hostname;
  const { wan, lan } = site;
  if (!wan || !lan) throw Error('Cần khai báo WAN và LAN cho ' + hostname + '.');
  const wanPort = physicalPort(entry, wan.port, hostname + ' WAN ' + wan.port);
  const lanPort = physicalPort(entry, lan.port, hostname + ' LAN ' + lan.port);
  const wanIp = ipField(wan.cidr, hostname + ' WAN'), lanIp = ipField(lan.cidr, hostname + ' LAN');
  const lanName = lan.vlan?.name ?? lanPort;
  if (wanPort === lanPort || overlaps(wanIp, lanIp) || lanIp.prefix > 30)
    throw Error(hostname + ' cần cổng LAN và WAN khác nhau, hai subnet độc lập và LAN có địa chỉ cho thiết bị đầu cuối.');
  if ([...entry.ports.map(port => port.name), ...entry.reservedNames, lanName].some(name => name.toLowerCase() === tunnelName.toLowerCase()))
    throw Error('Tên tunnel ' + tunnelName + ' trùng interface hoặc tên dành riêng trên ' + hostname + '.');
  if (wan.gateway) {
    const gateway = parseCidr(wan.gateway + '/' + wanIp.prefix);
    if (!gateway || !isUnicastIpv4(wan.gateway) || gateway.first !== wanIp.first || gateway.address === wanIp.address)
      throw Error('Gateway WAN của ' + hostname + ' phải là địa chỉ khác IP cổng và cùng subnet sử dụng được.');
  }
  const project: ProjectInput = {
    device: { hostname, vendor: entry.vendor, model: entry.model, version: entry.version, build: entry.build,
      hardwareRevision: entry.hardwareRevision },
    profile: 'standard', baseline: {}, aggregates: [],
    physical: [{ port: wanPort, cidr: wan.cidr, alias: '' }, ...(!lan.vlan ? [{ port: lanPort, cidr: lan.cidr, alias: '' }] : [])],
    vlans: lan.vlan ? [{ parent: lanPort, vlanId: lan.vlan.id, cidr: lan.cidr, name: lanName, alias: '' }] : [],
  };
  return { hostname, entry, wanPort, lanPort, lanName, wan: wanIp, lan: lanIp, gateway: wan.gateway, lanPrefix: prefix(lanIp), project };
}

function renderSide(draft: IpsecPairDraft, local: Site, remote: Site, index: number) {
  const tunnel = draft.name!;
  const side = index ? 'B' : 'A', peerSide = index ? 'A' : 'B';
  const localAddress = `VPN-${tunnel}-${side}`, peerAddress = `VPN-${tunnel}-${peerSide}`;
  const phase2 = quotes(tunnel + '-P2');
  const remoteName = quotes(remote.hostname);
  const deviceDirectory = 'devices/' + local.hostname + '/';
  const title = local.hostname + ' · VPN ' + tunnel;
  const peerIp = parseCidr(remote.wan.address + '/32')!;
  const onLink = contains(local.wan, peerIp);
  const phase1Rows: Rows = [[quotes(tunnel), {
    type: 'static', interface: quotes(local.wanPort), 'ike-version': '2', authmethod: 'psk',
    'local-gw': local.wan.address, 'remote-gw': remote.wan.address, proposal: 'aes256-sha256', dhgrp: '19',
    'add-route': 'disable', nattraversal: 'enable', dpd: 'on-idle',
  }]];
  const phase2Rows: Rows = [[phase2, { phase1name: quotes(tunnel), proposal: 'aes256-sha256', pfs: 'enable', dhgrp: '19',
    'src-subnet': ipSubnet(local.lan), 'dst-subnet': ipSubnet(remote.lan) }]];
  const guard: Rows = [['21', { dst: ipSubnet(remote.lan), distance: '254', blackhole: 'enable' }]];
  const underlay: Rows = onLink ? [] : [['10', { dst: ipSubnet(peerIp), gateway: local.gateway!, device: quotes(local.wanPort), distance: '10' }]];
  const routes: Rows = [['20', { dst: ipSubnet(remote.lan), device: quotes(tunnel), distance: '10' }]];
  const addresses: Rows = [[quotes(localAddress), { subnet: ipSubnet(local.lan) }], [quotes(peerAddress), { subnet: ipSubnet(remote.lan) }]];
  const policies: Rows = draft.flows.map(({ from, service }, i) => {
    const outgoing = from === local.hostname;
    return [String(100 + i), {
      name: quotes(`VPN-${service}-${outgoing ? 'OUT' : 'IN'}`),
      srcintf: quotes(outgoing ? local.lanName : tunnel), dstintf: quotes(outgoing ? tunnel : local.lanName),
      srcaddr: quotes(outgoing ? localAddress : peerAddress), dstaddr: quotes(outgoing ? peerAddress : localAddress),
      action: 'accept', schedule: quotes('always'), service: quotes(service), nat: 'disable', logtraffic: 'all',
    }];
  });
  const phase1Setup = section('vpn ipsec phase1-interface', phase1Rows);
  const cliTables: [string, Rows][] = [
    ['vpn ipsec phase2-interface', phase2Rows],
    ['router static', [...guard, ...routes]],
    ['firewall address', addresses],
    ['firewall policy', policies],
  ];
  const cli = lines(cliTables.flatMap(([table, rows]) => [...section(table, rows), '']));
  const rendered = readBranchCli(cli);
  for (const [table, rows] of cliTables) for (const [key, expected] of rows)
    requireBranchFields(rendered, table, key.replace(/^"|"$/g, ''), expected);
  const undo = lines([
    ...remove('firewall policy', policies.map(([id]) => id).reverse()), '',
    ...remove('router static', [...routes, ...underlay].map(([id]) => id)), '',
    ...remove('firewall address', addresses.map(([address]) => address).reverse()), '',
    ...remove('vpn ipsec phase2-interface', [phase2]), ...remove('vpn ipsec phase1-interface', [quotes(tunnel)]), '',
    ...remove('router static', ['21']),
  ]);
  return [
    ...(underlay.length ? [{ name: deviceDirectory + '03-underlay.cli', title: title + ' · đường đến peer',
      text: lines(section('router static', underlay)), detail: 'Nạp sau interfaces trước khi tạo Phase 1.' }] : []),
    { name: deviceDirectory + '03-phase1.md', title: title + ' · Phase 1', text: lines([
      '# Phase 1 trên ' + local.hostname, '',
      `Kiểm tra đã nạp interfaces. Peer ${remoteName} dùng IP ${remote.wan.address}. Trong phiên console riêng, dán đoạn dưới để mở đối tượng Phase 1.`,
      'Trước khi thoát khỏi edit hiện tại, nhập lệnh set psksecret với khóa chia sẻ đã duyệt. Hai đầu dùng cùng khóa. Hoàn tất bằng next và end rồi mới nạp 04-vpn.cli.',
      '', '```text', ...phase1Setup.slice(0, -2), '```', '',
    ]) },
    { name: deviceDirectory + '04-vpn.cli', title: title + ' · Phase 2, route và policy', text: cli,
      detail: 'Nạp sau khi Phase 1 đã lưu trên ' + local.hostname + '. Route 21 giữ subnet đích trong blackhole khi tunnel mất đường.' },
    { name: deviceDirectory + '05-verify-readonly.txt', title: title + ' · Kiểm chứng',
      text: lines(ipsecReadbackCommands(remote.wan.address, remote.lan.address, local.entry.hardwareRevision)) },
    { name: deviceDirectory + '06-rollback-vpn.cli', title: title + ' · Rollback', text: undo,
      detail: 'Cô lập lưu lượng và đối chiếu đối tượng vừa tạo theo 00-Trinh-tu.md trước khi nạp rollback.' },
  ] satisfies ExportFile[];
}

export function compileIpsecPair(draft: IpsecPairDraft): PairResult {
  const title = 'VPN IKEv2 · ' + (draft.name ?? 'hai đầu FortiGate');
  const ask = (summary: string, question?: IpsecPairQuestion): PairResult => ({ title, summary, question, files: [], ready: false });
  const { name, hosts, sites } = draft;
  if (!name || !hosts) return ask('Ghi tên tunnel và hai hostname, ví dụ “Tạo VPN IKEv2 HQ-BR giữa FW-HQ và FW-BR”.');
  if (!/^[a-z0-9][a-z0-9_-]{0,14}$/i.test(name)) throw Error('Tên VPN IKEv2 dùng tối đa 15 ký tự CLI hợp lệ.');
  const resolved: Site[] = [];
  for (const hostname of hosts) {
    const node = sites.find(item => item.hostname === hostname)!;
    const identity = resolveTopologyNode(node);
    if (!identity.node) return ask(identity.question, { host: hostname, field: identity.field });
    if (!supportsFortiServiceDesign(identity.device)) throw Error(hostname + ' cần FortiGate vật lý FortiOS 7.6.7 build 3704 để biên dịch gói VPN hai đầu.');
    if (!node.wan) return ask(`WAN của ${hostname} dùng cổng và IPv4/CIDR nào?`, { host: hostname, field: 'wan' });
    if (!node.lan) return ask(`LAN của ${hostname} dùng cổng và IPv4/CIDR nào? Nêu VLAN và parent nếu dùng VLAN tagged.`, { host: hostname, field: 'lan' });
    resolved.push(prepareSite(node, identity.device, name));
  }
  const [a, b] = resolved;
  if (a.wan.address === b.wan.address || overlaps(a.lan, b.lan) || overlaps(a.lan, b.wan) || overlaps(b.lan, a.wan) ||
      (overlaps(a.wan, b.wan) && (a.wan.first !== b.wan.first || a.wan.last !== b.wan.last))) {
    throw Error('Hai đầu VPN cần IP WAN riêng, LAN không chồng lấn và không chứa địa chỉ WAN của đầu còn lại.');
  }
  for (const [local, remote] of [[a,b], [b,a]]) {
    if (!contains(local.wan, parseCidr(remote.wan.address + '/32')!) && !local.gateway)
      return ask(`Gateway WAN của ${local.hostname} ${local.wanPort} (${local.wan.address}/${local.wan.prefix}) là gì?`, { host: local.hostname, field: 'gateway' });
  }
  if (!draft.flows.length) return ask(`VPN ${name} cho phép dịch vụ nào và từ đầu nào khởi tạo? Ví dụ “Cho phép HTTPS từ ${b.hostname} tới ${a.hostname}”.`);
  for (const rule of draft.flows) if (!hosts.includes(rule.from) || !hosts.includes(rule.to) || rule.from === rule.to ||
      !['HTTP','HTTPS','DNS','SSH','PING'].includes(rule.service)) throw Error('Chiều hoặc dịch vụ VPN chưa hợp lệ.');

  let portReview = false;
  const files: ExportFile[] = [];
  for (const [index, local] of resolved.entries()) {
    const initial = generate(local.project);
    const needsLanCheck = initial.issues.some(issue => issue.path === 'factory.lanMode' && issue.pending);
    const needsLinkCheck = initial.fortilinkPorts.length > 0 && !initial.files.some(file => file.name === '02-interfaces.cli');
    const interfaces = needsLanCheck || needsLinkCheck ? generate({ ...local.project,
      ...(needsLanCheck && { factory: { key: initial.factoryKey, confirmed: false, lanMode: 'free', lanName: '', lanMembers: '',
        dhcpIds: '', policyIds: '', addressNames: '', helperIds: '', clearZtp: false } }),
      ...(needsLinkCheck && { fortilink: { ports: initial.fortilinkPorts.join(','), mode: 'free', members: '' } }),
    }) : initial;
    const issue = interfaces.issues.find(item => item.severity === 'error' || item.pending);
    const config = interfaces.files.find(file => file.name === '02-interfaces.cli');
    if (issue || !config) throw Error(local.hostname + ' · ' + (issue?.message ?? 'Chưa có CLI interfaces đủ điều kiện cho hai cổng.'));
    const readback = readBranchCli(config.text);
    for (const [port, address] of [[local.wanPort, local.wan], [local.lanName, local.lan]] as const)
      requireBranchFields(readback, 'system interface', port, { ip: address.address + ' ' + address.mask, mode: 'static' });
    const vlan = local.project.vlans[0];
    if (vlan) requireBranchFields(readback, 'system interface', vlan.name, {
      type: 'vlan', interface: quotes(vlan.parent), vlanid: String(Number(vlan.vlanId)),
    });
    portReview ||= needsLanCheck || needsLinkCheck;
    files.push(...interfaces.files.map(file => ({ ...file, name: 'devices/' + local.hostname + '/' + file.name })));
    files.push(...renderSide(draft, local, resolved[1 - index], index));
  }
  const ready = Boolean(draft.greenfield && (!portReview || draft.portsReviewed));
  const flowChecks = draft.flows.map(({ service, from, to }, i) =>
    `- ${service} do ${from} khởi tạo tới ${to}. Policy ${i + 100} ở cả hai đầu, giữ nguyên IP nguồn. Phiên trả về đi theo trạng thái và route của tunnel.`);
  const report = { name: '00-Trinh-tu.md', text: lines([
    '# VPN IKEv2 ' + name, '',
    ...resolved.map(site => `- ${site.hostname} · ${site.entry.model} ${site.entry.version} build ${site.entry.build} · WAN ${site.wanPort} ${site.wan.address}/${site.wan.prefix} · LAN ${site.lanName} ${site.lanPrefix}.`),
    '', '1. Đối chiếu model, build, cổng, DHCP, LAN switch và FortiLink. Cổng IP phải độc lập, lưu bản sao và giữ console/OOB. Xác nhận các ID route 10, 20, 21, policy và tên object mới chưa được dùng. Phạm vi VDOM root, VRF 0 và bảng policy mới.',
    '2. Nạp baseline và interfaces đúng hostname. Xác minh IP tĩnh, mạng upstream và UDP 500/4500 hoặc ESP cho hai IKE endpoint. Nạp 03-underlay.cli ở đầu có peer ngoài subnet WAN.',
    '3. Tạo Phase 1 theo 03-phase1.md trên hai console. Đưa khóa chia sẻ đã duyệt vào đúng Phase 1 trước khi kết thúc edit. Chỉ nạp 04-vpn.cli sau khi Phase 1 đã lưu.',
    '4. Chạy 05-verify-readonly.txt, đối chiếu IKE/Child SA, selector, next-hop và counter. Thử dịch vụ cho phép, chiều phiên trả về, dịch vụ ngoài phạm vi và mất tunnel trong lần kiểm thử được duyệt.',
    '5. Rollback từ console sau khi cô lập traffic. Đối chiếu đúng đối tượng vừa tạo rồi chạy 06-rollback-vpn.cli. Blackhole được gỡ sau cùng. Khôi phục baseline và interfaces bằng backup của từng hostname.',
    '', '## Các luồng trong thiết kế', '', ...flowChecks,
    '', `[Fortinet · IKEv2 site-to-site](${guide})`, `[Fortinet · Route blackhole](${routing})`,
  ]) };
  const summary = ready ? `Đã tạo gói VPN ${name} cho ${a.hostname} và ${b.hostname}. Xem CLI từng đầu, luồng đã đối chiếu và rollback. Nhập khóa chia sẻ trên console theo Phase 1.`
    : !draft.greenfield ? 'Đã có CLI xem trước hai đầu. Nhắn “Xác nhận đây là thiết bị mới” nếu đúng phạm vi.'
      : 'Đã có CLI xem trước. Đối chiếu cổng WAN và LAN đang ở chế độ cổng độc lập, sau đó nhắn “Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate”.';
  return { title, summary, ready, files: ready ? [report, ...files] : [report],
    ...(!ready && { previewFiles: files.filter(file => /\.(?:cli|md)$/.test(file.name) && !file.name.endsWith('review-checklist.md')) }) };
}
