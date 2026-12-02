import { devices } from './catalog.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { compileFortiWan } from './assistantFortiWan.ts';
import { compoundSdwan, readSdwanDesign } from './assistantSdwanIntent.ts';
import { missingRoutingFields, readRoutingFields, RoutingTextError, writeRoutingFields, type RoutingFields, type RoutingProtocol } from './assistantRoutingFields.ts';
import type { DeviceCatalogEntry, DeviceInput, ExportFile } from './model.ts';
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

const references = {
  bgp: 'https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/225427711/config-router-bgp',
  ospf: 'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-15/configuration_guide/rtng/b_1715_rtng_9300_cg/configuring_ospf.html',
};

const ebgpModels = ['FG-100F', 'FG-200F', 'FG-201G'];

export function routingAdapterIssue(protocol: RoutingProtocol, device: DeviceCatalogEntry) {
  const physicalForti = device.fortios && !device.cloudProvider && !device.hypervisor && device.version === '7.6.7' && device.build === '3704';
  if (protocol === 'bgp' && (!physicalForti || !ebgpModels.includes(device.model))) {
    return 'Adapter eBGP IPv4 hiện hỗ trợ ' + ebgpModels.join(', ') + ' chạy FortiOS 7.6.7 build 3704.';
  }
  if (protocol === 'ospf' && (device.model !== 'C9300-24T' || device.version !== '17.15.6')) {
    return 'Adapter OSPFv2 hiện hỗ trợ một SVI trên C9300-24T 17.15.6.';
  }
  if (protocol === 'sdwan' && !physicalForti) return 'Adapter SD-WAN cần FortiGate vật lý 7.6.7 build 3704.';
}

export const routingExamples = {
  ospf: 'Thiết bị mới C9300-24T 17.15.6 hostname CORE-X, cấu hình OSPF process 2 area 0 trên VLAN 100 192.0.2.1/24, router-id 198.51.100.1.',
  bgp: 'Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-2, tạo BGP local AS 64512 và neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1, trên port9 192.0.2.1/24 VRF 0.',
  sdwan: 'Thiết bị mới FG-200F FortiOS 7.6.7 hostname EDGE-DUAL, cấu hình SD-WAN zone INTERNET. Đường chính member 1 port19 IP 192.0.2.2/30 gateway 192.0.2.1. Đường dự phòng member 2 port20 IP 198.51.100.2/30 gateway 198.51.100.1. Đặt IP tĩnh cho các cổng WAN. Kiểm tra cả hai đường bằng ping 203.0.113.10 và 203.0.113.11. Route mặc định 70 qua zone INTERNET.',
};

interface RoutingPackage {
  protocol: 'bgp' | 'ospf';
  values: Record<string,string>;
  needs: string[];
  cli: string[];
  precheck: string[];
  conditions: string[];
  verify: string[];
  expected: string;
  undo: string[];
}
interface RoutingDelivery {
  title: string;
  summary: string;
  files: ExportFile[];
  previewFiles?: ExportFile[];
}

export function routingWorkResult({ orderText, ...delivery }: RoutingDelivery & { orderText: string }) {
  return delivery.files.some(({ name }) => name === '01-Routing-Review.md')
    ? { ...delivery, routingReview: orderText } : { ...delivery, routingOrder: orderText };
}

const header = /^(?:(greenfield|thiet bi moi)\s+)?(?:(?:tao|cau hinh|thiet lap)\s+(?:cho\s+)?)?(?:tren\s+)?(?:(?:cisco\s+)?catalyst\s+|fortinet\s+)?(fortigate\s+\d+[a-z]+|[a-z0-9-]+)[,;]?\s+(?:chay\s+)?(?:(?:fortios|ios xe|firmware)\s+)?(\d+\.\d+\.\d+)(?:\s+build\s+(\d+))?(?:\s+rev(?:ision)?\s*(\d+))?[,;]?\s+(?:hostname|ten may)\s+([a-z0-9-]+)\s*[,;\n]\s*(?:(?:tao|cau hinh|thiet lap|configure)\s+)?(e?bgp|ospf(?:v2)?|sd[- ]?wan)\b\s*([\s\S]*)$/d;
const bareRoutingRequest = /^(?:(greenfield|thiet bi moi)[,\s]+)?(?:(?:tao|cau hinh|thiet lap|configure)\s+)?(e?bgp|ospf(?:v2)?|sd[- ]?wan)\b/;
const newDeviceReply = /^(?:(?:đúng|xác nhận)[, ]+)?(?:đây là )?(?:thiết bị mới|greenfield)\b[., ]*/iu;

function scopedRoutingText(text: string, device?: DeviceInput) {
  const source = text.trim().normalize('NFC');
  const bare = bareRoutingRequest.exec(normalizeRequest(source));
  if (!bare || !device || !validHostname(device.hostname)) return source;
  const deviceText = [device.model, device.version, device.build && 'build ' + device.build, device.hardwareRevision, 'hostname', device.hostname].filter(Boolean).join(' ');
  return (bare[1] ? 'Thiết bị mới ' : '') + deviceText + ', ' + source.slice(bare[0].length - bare[2].length);
}

export function isRoutingOrder(text: string) {
  return header.test(normalizeRequest(text.trim()));
}

function reject(message: string): never { throw new Error(message); }

function isOnLink(cidr: string, peer: string) {
  const local = parseCidr(cidr);
  const remote = parseCidr(peer + '/' + cidr.split('/')[1]);
  return Boolean(local && remote && remote.first === local.first && remote.last === local.last && remote.address !== local.address);
}

function fillFromDraft(protocol: RoutingProtocol, fields: RoutingFields, draft: WorkspaceDraft | undefined,
  device: DeviceCatalogEntry, hostname: string): string | undefined {
  if (!draft || draft.project.deployment || !sameDeviceTarget(draft.project.device, device) ||
    draft.project.device.hostname.toLowerCase() !== hostname.toLowerCase()) return;
  const { resolved, result } = evaluateWorkspace(draft);
  if (result.issues.some(({ severity, pending, section }) => severity === 'error' && !pending && section === 'interfaces')) return;
  if (protocol === 'ospf' && fields.vlan && !fields.cidr) {
    const row = resolved.platform?.vlans?.split(/\r?\n/).map(line => line.split(',').map(part => part.trim()))
      .find(([vlan]) => vlan === fields.vlan);
    if (row?.[2] && parseCidr(row[2])) {
      fields.cidr = row[2];
      return 'Dùng IPv4/CIDR ' + row[2] + ' của SVI VLAN ' + fields.vlan + ' trong bản nháp ' + hostname + '.';
    }
  }
  if (protocol === 'ospf' || (fields.port && fields.cidr && (fields.vrf || protocol === 'sdwan'))) return;
  const peer = protocol === 'bgp' ? fields.peer : fields.gateway;
  if (!peer || !isUnicastIpv4(peer)) return;
  const interfaces = resolved.physical.filter(({ port, cidr }) => cidr && (!fields.port || port.toLowerCase() === fields.port) &&
    (!fields.cidr || fields.cidr === cidr) && isOnLink(cidr, peer));
  if (interfaces.length !== 1) return;
  const [{ port, cidr }] = interfaces;
  fields.port ??= port.toLowerCase();
  fields.cidr ??= cidr;
  fields.vrf ??= '0';
  return 'Dùng ' + port + ' · ' + cidr + ' · VRF ' + fields.vrf + ' theo bản nháp ' + hostname + '.';
}

function bgpRequest(fields: RoutingFields, device: DeviceCatalogEntry): RoutingPackage {
  const localAs = fields.localAs!, remoteAs = fields.remoteAs!, peer = fields.peer!, routerId = fields.routerId!;
  const { port: suppliedPort, cidr, vrf } = fields;
  const asn = (value:string) => integerInRange(value, 1, 4_294_967_294) && !['23456','65535'].includes(value);
  if (!asn(localAs) || !asn(remoteAs) || localAs === remoteAs) reject('eBGP cần hai ASN hợp lệ khác nhau.');
  if (!isUnicastIpv4(peer) || !isUnicastIpv4(routerId) || routerId === peer) reject('Neighbor và router-id cần hai địa chỉ IPv4 unicast khác nhau.');
  const port = suppliedPort && device.ports.find(p => p.name.toLowerCase() === suppliedPort && p.physical && p.vlan && p.cliNameVerified !== false && !/^(?:mgmt|ha)\d*$/.test(p.name))?.name;
  const address = cidr ? parseCidr(cidr) : undefined;
  if (suppliedPort) {
    if (vrf !== '0' || !port || !address) reject('Cần đúng cổng data theo SKU, địa chỉ host IPv4/CIDR và VRF 0.');
    if (!isOnLink(cidr!, peer)) reject('Neighbor eBGP cần là địa chỉ host riêng trên cùng subnet trực tiếp.');
  }
  const needs = port ? [] : ['Bổ sung cổng, IPv4/CIDR local và VRF. Ví dụ phần cuối là “trên port9 192.0.2.1/24 VRF 0”.'];
  return {
    protocol: 'bgp', needs, values: { localAs, peer, remoteAs, routerId, ...(port && {port, cidr: cidr!, vrf: vrf!}) },
    cli: ['config router bgp', '    set as ' + localAs, '    set router-id ' + routerId, '    config neighbor', '        edit "' + peer + '"',
      '            set remote-as ' + remoteAs, ...(port ? ['            set interface "' + port + '"'] : []),
      '            set activate enable', '            set activate6 disable', '            set activate-evpn disable',
      '            set activate-vpnv4 disable', '            set activate-vpnv6 disable', '        next', '    end', 'end'],
    precheck: ['get system status', 'show router bgp', ...(port ? ['show system interface ' + port] : ['show system interface']), 'get router info routing-table all', 'get router info bgp summary'],
    conditions: [`VDOM root, NAT, standalone, VRF 0. Đối chiếu model và firmware. ${port ? `${port} đã có ${cidr}` : 'Đối chiếu địa chỉ và cổng kết nối trực tiếp'} và route connected tới ${peer}.`,
      `Đối tác xác nhận AS ${remoteAs}, địa chỉ neighbor local và IPv4 unicast. Đối chiếu router-id ${routerId} duy nhất, các prefix cho phép nhận/quảng bá và yêu cầu xác thực của hai phía.`,
      'Sao lưu stanza router bgp. Dừng nếu đã có AS, router-id, neighbor, network, redistribution hoặc chính sách lọc cần giữ; nếu cần prefix-list, MD5, multihop hoặc VRF riêng thì phải thiết kế các phần đó trước khi kích hoạt.'],
    verify: ['get router info bgp summary', 'get router info bgp neighbors ' + peer, 'get router info bgp neighbors ' + peer + ' advertised-routes', 'get router info routing-table all'],
    expected: `Phiên IPv4 với ${peer} thuộc AS ${remoteAs} đạt Established. Đối chiếu số prefix nhận và quảng bá theo danh sách đã duyệt. Gói này không khai báo mạng quảng bá, redistribution hay bộ lọc.`,
    undo: ['Trong VDOM root, đối chiếu bản sao ngay trước thay đổi. Chỉ xóa neighbor vừa thêm sau khi xác nhận không có phụ thuộc mới.',
      'Khôi phục cả stanza router bgp từ backup để trả AS và router-id về giá trị ban đầu. Kiểm tra lại route đã rút và các peer độc lập sau khôi phục.'],
  };
}

function ospfRequest(fields: RoutingFields): RoutingPackage {
  const process = fields.process!, area = fields.area!, vlan = fields.vlan!, cidr = fields.cidr!, routerId = fields.routerId!;
  const address = parseCidr(cidr);
  if (fields.vrf && fields.vrf !== 'default') reject('Adapter OSPFv2 này xử lý một SVI trong VRF default.');
  const areaValid = integerInRange(area, 0, 4_294_967_295) ||
    (area.split('.').length === 4 && area.split('.').every(octet => integerInRange(octet,0,255)));
  if (!integerInRange(process,1,65535) || !areaValid || !integerInRange(vlan,2,4094) || (Number(vlan)>=1002 && Number(vlan)<=1005) ||
      !address || !isUnicastIpv4(routerId)) reject('Kiểm tra process-id, area ID, VLAN data, IPv4/CIDR host và router-id.');
  const svi = 'Vlan' + vlan;
  return {
    protocol: 'ospf', needs: [], values: { process,area,vlan,cidr,routerId,vrf:'default' },
    cli: ['configure terminal','ip routing','vlan ' + vlan,' exit','interface ' + svi,' ip address ' + address.address + ' ' + address.mask,
      ' no shutdown',' exit','router ospf ' + process,' router-id ' + routerId,
      ' network ' + address.address + ' 0.0.0.0 area ' + area,' exit','end'],
    precheck: ['show version','show license summary','show vrf','show ip interface brief','show vlan id ' + vlan,'show running-config interface ' + svi,
      'show running-config | section ^router ospf','show ip protocols','show ip route'],
    conditions: [`Đúng switch standalone, VRF default và SVI ${svi}. Xác nhận thiết kế cho phép bật IP routing toàn thiết bị và tạo mới VLAN/SVI. Đối chiếu tác động đến default gateway quản trị, route mặc định và đường console/OOB.`,
      `Xác minh VLAN ${vlan} có đường Layer 2 đi tới peer, địa chỉ SVI ${cidr}, router-id ${routerId} duy nhất, process ${process} chưa tồn tại, peer tương thích area ${area}, xác thực, MTU, timer và loại mạng.`,
      'Kiểm tra license và giới hạn số route. Sao lưu running-config. Dừng nếu VLAN/SVI, IP, process hoặc VRF đã mang cấu hình hoạt động cần giữ.'],
    verify: ['show ip ospf ' + process,'show ip ospf interface ' + svi,'show ip ospf neighbor','show ip route ospf','show ip protocols'],
    expected: `${svi} hoạt động up/up trong area ${area}, đúng process ${process}. Kiểm tra neighbor dự kiến và vai trò DR/BDR trên mạng broadcast, route nhận được và đường quản trị.`,
    undo: [`Nếu đây là thay đổi duy nhất trên process mới, gỡ process ${process} theo snapshot trước khi tạo. Khôi phục cấu hình SVI ${svi} và VLAN ${vlan} theo backup.`,
      'Chỉ gỡ ip routing sau khi xác nhận ban đầu đã tắt và không còn phụ thuộc L3 nào. Kiểm tra bảng route, trạng thái SVI và truy cập quản trị sau khôi phục.'],
  };
}

function protocolFor(name: string): RoutingProtocol {
  if (name.startsWith('ospf')) return 'ospf';
  return name.startsWith('sd') ? 'sdwan' : 'bgp';
}

/** A clarification supplies new named fields to the original bound work order. */
export function routingFollowup(previous: string, reply: string): string | undefined {
  const source = previous.trim().normalize('NFC');
  const head = header.exec(normalizeRequest(source));
  if (!head || isRoutingOrder(reply)) return;
  const identity = /^(build|revision|rev)\s*(\d+)[.!]?$/i.exec(reply.trim());
  if (identity) {
    const [, kind, number] = identity;
    if ((kind.toLowerCase() === 'build' ? head[4] : head[5]) !== undefined) return;
    return source.replace(/[,;]?\s+(?=hostname\s|tên máy\s)/iu, (separator) =>
      (kind.toLowerCase() === 'build' ? ' build ' + number : ' Rev' + number) + separator);
  }
  const scope = newDeviceReply.exec(reply.trim());
  const addition = reply.trim().slice(scope?.[0].length ?? 0).replace(/[.!?]$/, '')
    .replace(/^(?:đổi|sửa|thay|cập nhật|bổ sung)\s+/iu, '').trim();
  if (!scope && !addition) return;
  const prefix = scope && !head[1] ? 'Thiết bị mới ' : '';
  if (!addition) return prefix + source;
  const start = head.indices![8][0];
  const previousBody = source.slice(start).replace(/[.!?]$/, '').trim();
  const protocol = protocolFor(head[7]);
  if (protocol === 'sdwan' && /\n\s*sd[- ]?wan\s+/i.test(previousBody)) return;
  if (protocol === 'sdwan' && compoundSdwan(previousBody)) {
    if (!/^(?:sd[- ]?wan\s+)?(?:member|thanh vien|duong (?:chinh|du phong)|zone|sla|health[- ]check|route mac dinh|default[- ]route|rule|failover|(?:kiem tra|giam sat) ca hai duong|underlay|dat ip tinh)\b/.test(normalizeRequest(addition))) {
      if (scope) throw new RoutingTextError('Nêu rõ thông số bổ sung theo đúng member, health-check hoặc route của thiết kế đang làm.');
      return;
    }
    return prefix + source.replace(/[.!?]$/, '') + '; ' + addition;
  }
  let extra: RoutingFields;
  try { extra = readRoutingFields(protocol, addition); }
  catch (error) {
    if (scope || /^(?:local as|remote as|as\b|area\b|process\b|router[- ]id|vlan\b|vrf\b|neighbor\b|peer\b|gateway\b|zone\b|member\b)/i.test(normalizeRequest(addition))) throw error;
    return;
  }
  if (!Object.keys(extra).length) return;
  const previousFields = readRoutingFields(protocol, previousBody);
  return prefix + source.slice(0, start).trimEnd() + ' ' + writeRoutingFields({ ...previousFields, ...extra });
}

function renderSdwanOrder(device: DeviceCatalogEntry, hostname: string, body: string, orderText: string, day0: boolean, fromDraft?: string) {
  const result = compileFortiWan(device, hostname, body);
  const summary = [day0 ? result.summary : 'Đã có CLI xem trước. Xác nhận phạm vi thiết bị mới để đưa CLI vào ZIP.', fromDraft].filter(Boolean).join('\n');
  if (day0) return { ...result, orderText, summary };
  return { ...result, orderText, summary, previewFiles: result.files.filter(file => file.name.endsWith('.cli')),
    files: [{ name: '01-Routing-Review.md', text: summary }, ...result.files.filter(file => !file.name.endsWith('.cli'))] };
}

export function runRoutingIntent(text: string, draft?: WorkspaceDraft): (RoutingDelivery & { orderText: string }) | undefined {
  const source = scopedRoutingText(text, draft?.project.device), folded = normalizeRequest(source);
  const head = header.exec(folded);
  if (!head) return;
  const [, day0, model, version, build, revision, host, name, raw] = head;
  const sku = head.indices![2];
  if (source.slice(...sku).toLowerCase() !== model) reject('Cần nguyên mã SKU trong catalog.');
  const indexes = head.indices![6];
  const hostname = source.slice(...indexes);
  if (folded.length !== source.length || hostname.toLowerCase() !== host || !validHostname(hostname)) reject('Hostname phải đúng định danh ASCII của thiết bị.');
  const protocol = protocolFor(name);
  // A table entered as one SD-WAN clause per line is owned by the existing WAN compiler.
  if (protocol === 'sdwan' && /\n\s*sd[- ]?wan\s+/i.test(raw)) return;
  const canonicalModel = model.replace(/^fortigate\s+/, 'fg-');
  const matches = devices.filter(d => d.model.toLowerCase() === canonicalModel && d.version === version &&
    (build === undefined || d.build === build) && (revision === undefined || d.hardwareRevision === 'Rev' + revision));
  if (!matches.length) reject('SKU, firmware, build hoặc revision chưa khớp catalog.');
  if (matches.length > 1) {
    const variants = matches.map(d => [d.hardwareRevision, d.build && 'build ' + d.build].filter(Boolean).join(' '));
    const summary = 'Xác nhận revision/build của ' + hostname + ' theo nhãn thiết bị: ' + variants.join(', ') + '.';
    return { orderText: source, title: 'Nhận diện thiết bị · ' + hostname, summary, files: [{name: '01-Routing-Review.md', text: summary}]};
  }
  const device = matches[0];
  const unsupported = routingAdapterIssue(protocol, device);
  if (unsupported) reject(unsupported);
  const body = source.slice(...head.indices![8]).replace(/[.!?]$/, '').trim();
  if (protocol === 'sdwan') {
    const design = readSdwanDesign(body);
    if (design) {
      if (!design.missing.length) return renderSdwanOrder(device, hostname, design.rows, source, Boolean(day0));
      const summary = `SD-WAN ${hostname} còn thiếu ${design.missing.join(', ')}. Bổ sung trực tiếp trong chat, ghi ID nếu đang điền thông số member.`;
      return { orderText: source, title: 'SD-WAN · ' + hostname, summary, files: [{ name: '01-Routing-Review.md', text: summary }] };
    }
  }
  const fields = readRoutingFields(protocol, body);
  const fromDraft = fillFromDraft(protocol, fields, draft, device, hostname);
  const missing = missingRoutingFields(protocol, fields);
  if (protocol === 'sdwan' && fields.vrf && fields.vrf !== '0') reject('SD-WAN tĩnh hỗ trợ root VDOM, VRF 0.');
  if (missing.length) {
    const title = ({ bgp: 'eBGP IPv4', ospf: 'OSPFv2', sdwan: 'SD-WAN member' })[protocol] + ' · ' + hostname;
    const summary = [missing.length ? 'Bổ sung ' + missing.join(', ') + ' cho ' + hostname + '.' : '',
      day0 ? '' : 'Xác nhận phạm vi thiết bị mới hoặc cung cấp running-config nếu đang vận hành.', fromDraft,
      'Có thể trả lời ngay trong lượt tiếp theo.'].filter(Boolean).join(' ');
    return { orderText: source, title, summary, files: [{ name: '01-Routing-Review.md', text: [title, summary, ...Object.entries(fields).map(([key, value]) => key + ' = ' + value)].join('\n') }] };
  }
  if (protocol === 'sdwan') {
    return renderSdwanOrder(device, hostname, 'SD-WAN zone ' + fields.zone + '\nSD-WAN member ' + fields.member + ' ' + fields.port + ' ' + fields.cidr + ' gateway ' + fields.gateway,
      source, Boolean(day0), fromDraft);
  }
  const plan = protocol === 'bgp' ? bgpRequest(fields, device) : ospfRequest(fields);
  const hasRoutingData = !plan.needs.length;
  if (!day0) plan.needs.unshift('Xác định đây là thiết bị mới. Với hệ thống đang vận hành, đối chiếu running-config và các peer hiện có trước khi lập delta.');
  const ready = !plan.needs.length, title = plan.protocol === 'bgp' ? 'eBGP IPv4' : 'OSPFv2';
  const identity = `${hostname} · ${device.model} · ${device.os} ${version}${device.build ? ' build ' + device.build : ''}`;
  const file = (name:string, lines:string[]) => ({name,text:lines.join('\n')+'\n'});
  const cli = file('devices/'+hostname+'/01-routing.cli',plan.cli);
  const summary = ready ? `Đã biên dịch ${title} theo phạm vi thiết bị mới cho ${identity}. Gói gồm precheck, CLI, verification và rollback.` :
    [hasRoutingData ? 'Đã có CLI xem trước. Xác nhận phạm vi thiết bị mới để đưa CLI vào ZIP.' : 'Còn thiếu thông số để biên dịch CLI.', ...plan.needs].join('\n');
  return { orderText: source, title: title + ' · ' + hostname, summary: [summary, fromDraft].filter(Boolean).join('\n'),
    ...(hasRoutingData && !ready && { previewFiles: [cli] }), files:[
      file('00-Precheck.md',['# Precheck '+title,'',identity,'',...plan.conditions.map(c=>'- '+c),'','```text',...plan.precheck,'```']),
      ready ? cli :
        file('01-Routing-Review.md',['# Dự thảo routing để đối chiếu','',...plan.needs.map(n=>'- '+n),'','```text',...plan.cli,'```']),
      file('05-Verification.md',['# Kiểm chứng '+title,'',plan.expected,'','```text',...plan.verify,'```']),
      file('06-Rollback.md',['# Khôi phục '+title,'',...plan.undo.map(line=>'- '+line)]),
      file('07-Validation-Report.md',['# Phạm vi kiểm tra','',identity,'',...Object.entries(plan.values).map(([key,value])=>'- '+key+' = '+value),
        '',ready?'Đã kiểm tra đầu vào và biên dịch trong phạm vi khai báo greenfield.':'Chờ xác nhận phạm vi và các dữ kiện còn thiếu.','Chưa đối chiếu license, cổng, peer, trạng thái RIB và kết quả hội tụ thực tế.','',references[plan.protocol]]),
    ]};
}
