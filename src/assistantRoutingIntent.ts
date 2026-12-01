import { devices } from './catalog.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { compileFortiWan } from './assistantFortiWan.ts';
import { missingRoutingFields, readRoutingFields, type RoutingFields, type RoutingProtocol } from './assistantRoutingFields.ts';
import type { DeviceCatalogEntry, ExportFile } from './model.ts';
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from './validator.ts';

const references = {
  bgp: 'https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/225427711/config-router-bgp',
  ospf: 'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-15/configuration_guide/rtng/b_1715_rtng_9300_cg/configuring_ospf.html',
};

export const routingExamples = {
  ospf: 'Thiết bị mới C9300-24T 17.15.6 hostname CORE-X, cấu hình OSPF process 2 area 0 trên VLAN 100 192.0.2.1/24, router-id 198.51.100.1.',
  bgp: 'Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-2, tạo BGP local AS 64512 và neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1, trên port9 192.0.2.1/24 VRF 0.',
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
function reject(message: string): never { throw new Error(message); }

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
    const remote = parseCidr(peer + '/' + cidr!.split('/')[1]);
    if (!remote || remote.first !== address.first || remote.last !== address.last || remote.address === address.address) reject('Neighbor eBGP cần là địa chỉ host riêng trên cùng subnet trực tiếp.');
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
  const protocol = /[,;\n]\s*(?:(?:cau hinh|tao|thiet lap|configure)\s+)?(e?bgp|ospf(?:v2)?|sd[- ]?wan)\b/.exec(normalizeRequest(previous))?.[1];
  if (!protocol) return;
  const revision = /^(?:revision|rev)\s*([1-9]\d*)[.!]?$/i.exec(reply.trim());
  if (revision && !/\brev(?:ision)?\s*\d/i.test(previous))
    return previous.replace(/\s+(?=hostname\s|tên máy\s)/iu, ' Rev' + revision[1] + ' ');
  const scope = /^(?:(?:đúng|xác nhận)[, ]+)?(?:đây là )?(?:thiết bị mới|greenfield)\b[., ]*/iu.exec(reply.trim());
  const addition = reply.trim().slice(scope?.[0].length ?? 0).replace(/[.!?]$/, '').trim();
  if (!scope && !addition) return;
  if (addition) {
    try {
      const extra = readRoutingFields(protocolFor(protocol), addition);
      if (!Object.keys(extra).length) return;
    } catch { return; }
  }
  const prefix = scope && !/^(?:thiết bị mới|greenfield)\s/iu.test(previous) ? 'Thiết bị mới ' : '';
  return prefix + previous.trim().replace(/[.!?]$/, '') + (addition ? ', ' + addition : '');
}

export function runRoutingIntent(text: string): {title:string;summary:string;files:ExportFile[]}|undefined {
  const source = text.trim().normalize('NFC'), folded = normalizeRequest(source);
  const head = /^(?:(greenfield|thiet bi moi)\s+)?(?:tren\s+)?(?:(?:cisco\s+)?catalyst\s+|fortinet\s+)?(fortigate\s+\d+[a-z]+|[a-z0-9-]+)[,;]?\s+(?:chay\s+)?(?:(?:fortios|ios xe|firmware)\s+)?(\d+\.\d+\.\d+)(?:\s+build\s+(\d+))?(?:\s+rev(?:ision)?\s*(\d+))?[,;]?\s+(?:hostname|ten may)\s+([a-z0-9-]+)\s*[,;\n]\s*(?:(?:tao|cau hinh|thiet lap|configure)\s+)?((?:e?bgp|ospf(?:v2)?|sd[- ]?wan)\b[\s\S]*)$/d.exec(folded);
  if (!head) return;
  const [,day0,model,version,build,revision,host,raw] = head;
  const sku = head.indices![2];
  if (source.slice(...sku).toLowerCase() !== model) reject('Cần nguyên mã SKU trong catalog.');
  const indexes = head.indices![6];
  const hostname = source.slice(...indexes);
  if (folded.length !== source.length || hostname.toLowerCase() !== host || !validHostname(hostname)) reject('Hostname phải đúng định danh ASCII của thiết bị.');
  const protocol = protocolFor(raw);
  // A table entered as one SD-WAN clause per line is owned by the existing WAN compiler.
  if (protocol === 'sdwan' && raw.includes('\n')) return;
  const canonicalModel = model.replace(/^fortigate\s+/, 'fg-');
  const matches = devices.filter(d => d.model.toLowerCase() === canonicalModel && d.version === version &&
    (build === undefined || d.build === build) && (revision === undefined || d.hardwareRevision === 'Rev' + revision));
  if (!matches.length) reject('SKU, firmware, build hoặc revision chưa khớp catalog.');
  if (matches.length > 1) {
    const variants = matches.map(d => [d.hardwareRevision, d.build && 'build ' + d.build].filter(Boolean).join(' '));
    const summary = 'Xác nhận revision/build của ' + hostname + ' theo nhãn thiết bị: ' + variants.join(', ') + '.';
    return {title: 'Nhận diện thiết bị · ' + hostname, summary, files: [{name: '01-Routing-Review.md', text: summary}]};
  }
  const device = matches[0];
  if (protocol === 'bgp' && (device.model !== 'FG-201G' || version !== '7.6.7')) reject('Adapter eBGP IPv4 hiện hỗ trợ FG-201G 7.6.7.');
  if (protocol === 'ospf' && (device.model !== 'C9300-24T' || version !== '17.15.6')) reject('Adapter OSPFv2 hiện hỗ trợ một SVI trên C9300-24T 17.15.6.');
  if (protocol === 'sdwan' && (!device.fortios || device.cloudProvider || device.hypervisor || version !== '7.6.7' || device.build !== '3704')) {
    reject('Adapter SD-WAN cần FortiGate vật lý 7.6.7 build 3704.');
  }
  const body = source.slice(...head.indices![7]).replace(/^(?:e?bgp|ospf(?:v2)?|sd[- ]?wan)\b\s*/i, '').replace(/[.!?]$/, '').trim();
  const fields = readRoutingFields(protocol, body);
  const missing = missingRoutingFields(protocol, fields);
  if (protocol === 'sdwan' && fields.vrf && fields.vrf !== '0') reject('SD-WAN tĩnh hỗ trợ root VDOM, VRF 0.');
  if (missing.length || (protocol === 'sdwan' && !day0)) {
    const title = ({ bgp: 'eBGP IPv4', ospf: 'OSPFv2', sdwan: 'SD-WAN member' })[protocol] + ' · ' + hostname;
    const summary = [missing.length ? 'Bổ sung ' + missing.join(', ') + ' cho ' + hostname + '.' : '',
      day0 ? '' : 'Xác nhận phạm vi thiết bị mới hoặc cung cấp running-config nếu đang vận hành.',
      'Có thể trả lời ngay trong lượt tiếp theo.'].filter(Boolean).join(' ');
    return { title, summary, files: [{ name: '01-Routing-Review.md', text: [title, summary, ...Object.entries(fields).map(([key, value]) => key + ' = ' + value)].join('\n') }] };
  }
  if (protocol === 'sdwan') {
    return compileFortiWan(device, hostname, 'SD-WAN zone ' + fields.zone + '\nSD-WAN member ' + fields.member + ' ' + fields.port + ' ' + fields.cidr + ' gateway ' + fields.gateway);
  }
  const plan = protocol === 'bgp' ? bgpRequest(fields, device) : ospfRequest(fields);
  if (!day0) plan.needs.unshift('Xác định đây là thiết bị mới. Với hệ thống đang vận hành, đối chiếu running-config và các peer hiện có trước khi lập delta.');
  const ready = !plan.needs.length, title = plan.protocol === 'bgp' ? 'eBGP IPv4' : 'OSPFv2';
  const identity = `${hostname} · ${device.model} · ${device.os} ${version}${device.build ? ' build ' + device.build : ''}`;
  const file = (name:string, lines:string[]) => ({name,text:lines.join('\n')+'\n'});
  return {title: title + ' · ' + hostname, summary: ready ? `Đã biên dịch ${title} theo phạm vi thiết bị mới cho ${identity}. Gói gồm precheck, CLI, verification và rollback.` :
    ['Bản thiết kế routing chờ xác nhận trước khi xuất CLI.', ...plan.needs].join('\n'), files:[
      file('00-Precheck.md',['# Precheck '+title,'',identity,'',...plan.conditions.map(c=>'- '+c),'','```text',...plan.precheck,'```']),
      ready ? file('devices/'+hostname+'/01-routing.cli',plan.cli) :
        file('01-Routing-Review.md',['# Dự thảo routing để đối chiếu','',...plan.needs.map(n=>'- '+n),'','```text',...plan.cli,'```']),
      file('05-Verification.md',['# Kiểm chứng '+title,'',plan.expected,'','```text',...plan.verify,'```']),
      file('06-Rollback.md',['# Khôi phục '+title,'',...plan.undo.map(line=>'- '+line)]),
      file('07-Validation-Report.md',['# Phạm vi kiểm tra','',identity,'',...Object.entries(plan.values).map(([key,value])=>'- '+key+' = '+value),
        '',ready?'Đã kiểm tra đầu vào và biên dịch trong phạm vi khai báo greenfield.':'Chờ xác nhận phạm vi và các dữ kiện còn thiếu.','Chưa đối chiếu license, cổng, peer, trạng thái RIB và kết quả hội tụ thực tế.','',references[plan.protocol]]),
    ]};
}
