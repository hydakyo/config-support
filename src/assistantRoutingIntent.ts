import { devices } from './catalog.ts';
import { normalizeRequest } from './assistantIntent.ts';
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

function bgpRequest(body: string, device: DeviceCatalogEntry, original: string): RoutingPackage {
  const parsed = /^(?:ebgp|bgp)\s+local\s+as\s+(\d+)\s+(?:(?:va|and)\s+)?(?:neighbor|peer)\s+([\d.]+)\s+remote\s+as\s+(\d+),?\s+router[- ]id\s+([\d.]+)(?:,?\s+(?:tren|on)\s+([a-z\d/-]+)\s+([\d./]+)\s+vrf\s+(\d+))?$/.exec(body);
  if (!parsed) reject('Cần một BGP local AS, một neighbor IPv4, remote AS và router-id. Khai báo riêng cổng data, IPv4/CIDR và VRF 0 để xuất gói greenfield.');
  const [, localAs, peer, remoteAs, routerId, suppliedPort, cidr, vrf] = parsed;
  const asn = (value:string) => integerInRange(value, 1, 4_294_967_294) && !['23456','65535'].includes(value);
  if (!asn(localAs) || !asn(remoteAs) || localAs === remoteAs) reject('eBGP cần hai ASN hợp lệ khác nhau.');
  if (!isUnicastIpv4(peer) || !isUnicastIpv4(routerId) || routerId === peer) reject('Neighbor và router-id cần hai địa chỉ IPv4 unicast khác nhau.');
  const port = suppliedPort && device.ports.find(p => p.name.toLowerCase() === suppliedPort && p.physical && p.cliNameVerified !== false)?.name;
  const address = cidr ? parseCidr(cidr) : undefined;
  if (suppliedPort) {
    if (!original.toLowerCase().split(/[\s,]+/).includes(suppliedPort)) reject('Tên cổng cần dùng đúng định danh CLI của model.');
    if (vrf !== '0' || !port || !address) reject('Cần đúng cổng data theo SKU, địa chỉ host IPv4/CIDR và VRF 0.');
    const remote = parseCidr(peer + '/' + cidr.split('/')[1]);
    if (!remote || remote.first !== address.first || remote.last !== address.last || remote.address === address.address) reject('Neighbor eBGP cần là địa chỉ host riêng trên cùng subnet trực tiếp.');
  }
  const needs = port ? [] : ['Bổ sung cổng, IPv4/CIDR local và VRF. Ví dụ phần cuối là “trên port9 192.0.2.1/24 VRF 0”.'];
  return {
    protocol: 'bgp', needs, values: { localAs, peer, remoteAs, routerId, ...(port && {port,cidr,vrf}) },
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

function ospfRequest(body: string): RoutingPackage {
  const parsed = /^ospf(?:v2)?\s+process\s+(\d+)\s+area\s+([\d.]+)\s+(?:tren|on)\s+(?:svi\s+)?vlan\s*(\d+)\s+([\d./]+),?\s+router[- ]id\s+([\d.]+)(?:,?\s+vrf\s+(default))?$/.exec(body);
  if (!parsed) reject('Cần OSPF process, area, VLAN/SVI, IPv4/CIDR và router-id. Adapter này xử lý một SVI trong VRF default.');
  const [, process, area, vlan, cidr, routerId] = parsed, address = parseCidr(cidr);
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

export function runRoutingIntent(text: string): {title:string;summary:string;files:ExportFile[]}|undefined {
  const source = text.trim().normalize('NFC'), folded = normalizeRequest(source);
  const head = /^(?:(greenfield|thiet bi moi)\s+)?(?:tren\s+)?([a-z0-9-]+)\s+(?:(?:fortios|ios xe|firmware)\s+)?(\d+\.\d+\.\d+)(?:\s+build\s+(\d+))?\s+hostname\s+([a-z0-9-]+)\s*[,\n]\s*(?:(?:tao|cau hinh|configure)\s+)?((?:e?bgp|ospf(?:v2)?)\b[\s\S]*)$/d.exec(folded);
  if (!head) return;
  const [,day0,model,version,build,host,raw] = head;
  const sku = head.indices![2];
  if (source.slice(...sku).toLowerCase() !== model) reject('Cần nguyên mã SKU trong catalog.');
  const indexes = head.indices![5];
  const hostname = source.slice(...indexes);
  if (folded.length !== source.length || hostname.toLowerCase() !== host || !validHostname(hostname)) reject('Hostname phải đúng định danh ASCII của thiết bị.');
  const protocol = raw.startsWith('ospf') ? 'ospf' : 'bgp';
  const device = devices.find(d => d.model.toLowerCase() === model && d.version === version && (build === undefined || d.build === build));
  if (!device || (protocol === 'bgp' ? device.model !== 'FG-201G' || version !== '7.6.7' : device.model !== 'C9300-24T' || version !== '17.15.6')) {
    reject('Adapter routing hiện hỗ trợ một eBGP IPv4 trên FG-201G 7.6.7 hoặc một OSPFv2 SVI trên C9300-24T 17.15.6.');
  }
  const body = raw.replace(/[.!?]$/, '').trim();
  const plan = protocol === 'bgp' ? bgpRequest(body,device,source) : ospfRequest(body);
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
