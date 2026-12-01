import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceDraft } from '../src/draft.ts';
import { devices } from '../src/catalog.ts';
import { compileFortiServices } from '../src/assistantFortiServices.ts';
import { routingFollowup, runRoutingIntent } from '../src/assistantRoutingIntent.ts';
import { continueLocalOrder, runLocalConversationTurn } from '../src/assistantWorkOrder.ts';

const header = 'Thiết bị mới FortiGate 201G, chạy FortiOS 7.6.7, hostname TEST-EDGE, thiết lập eBGP ';
const fields = 'router-id 198.51.100.27, đến peer 192.0.2.11 AS 65231; trên cổng port9 IP local 192.0.2.10/31, VRF 0, AS nội bộ 65230';

test('reordered Vietnamese eBGP facts and exact commercial name bind both ASNs and the local /31 interface', () => {
  const result = runRoutingIntent(header + fields)!;
  const cli = result.files.find(file => file.name.endsWith('.cli'))!.text;
  assert.match(cli, /set as 65230\n/);
  assert.match(cli, /edit "192\.0\.2\.11"\s+set remote-as 65231\s+set interface "port9"/);
});

test('incomplete BGP asks for the missing role and accepts it as a follow-up with all previous facts', () => {
  const first = header + fields.replace(' AS 65231', '');
  const held = runRoutingIntent(first)!;
  assert.match(held.summary, /AS của peer/);
  assert.deepEqual(held.files.map(f => f.name), ['01-Routing-Review.md']);
  const followup = routingFollowup(first, 'AS của đối tác là 65231.');
  assert.ok(followup);
  const dispatched = continueLocalOrder('AS của đối tác là 65231.', { ...held, routingReview: first });
  assert.equal(dispatched, followup);
  assert.match(runRoutingIntent(dispatched)!.files.find(f => f.name.endsWith('.cli'))!.text, /set remote-as 65231/);
});

test('duplicate contrary values, unknown qualifiers, off-link peer and a folded non-ASCII interface are held', () => {
  for (const body of [
    fields + ', local AS 65233', fields + ' và thêm community 100:1',
    fields.replace('192.0.2.11', '192.0.2.12'), fields.replace('port9', 'pórt9'), fields.replace('port9', 'mgmt'),
    fields.replace('192.0.2.11 AS 65231', '192.0.2.11 AS 65231, peer 192.0.2.99'),
  ]) assert.throws(() => runRoutingIntent(header + body));
  assert.equal(routingFollowup(header + fields, 'Thay đổi chính sách mạng khác'), undefined);
});

test('OSPF binds fields in arbitrary order but rejects extra VRFs and contradictory VLAN roles', () => {
  const start = 'Thiết bị mới Cisco Catalyst C9300-24T, chạy IOS XE 17.15.6 hostname SW-LAB, cấu hình OSPFv2 ';
  const body = 'trên SVI VLAN 301 192.0.2.17/28, router-id 198.51.100.27, vùng 0.0.0.0 và tiến trình 9';
  const cli = runRoutingIntent(start + body)!.files.find(f => f.name.endsWith('.cli'))!.text;
  assert.match(cli, /router ospf 9\n router-id 198.51.100.27\n network 192.0.2.17 0.0.0.0 area 0.0.0.0/);
  assert.throws(() => runRoutingIntent(start + body + ', VRF blue'));
  assert.throws(() => runRoutingIntent(start + body + ', VLAN 302'));
});

const device = devices.find(d => d.model === 'FG-201G' && d.version === '7.6.7' && d.build === '3704')!;
const interfaces = ['Interface port9 192.0.2.1/30', 'Interface port10 10.9.0.1/24', 'Interface port11 203.0.113.1/30'];
const selectedPolicy = 'Policy 72 API từ port10 LAN đến port9 APP dịch vụ HTTPS cho phép NAT tắt';
const appRoute = 'Static route 55 tới 198.51.100.0/24 qua 192.0.2.2 trên port9';
const route = (lines: string[], dest = '198.51.100.0/24', source = '10.9.0.0/24') => compileFortiServices(device, 'TEST-EDGE',
  [...interfaces, ...lines, 'Address LAN ' + source, 'Address APP ' + dest, selectedPolicy].join('\n'));

test('a more-specific host route wholly inside the destination object detects a mismatch independent of input order', () => {
  const interior = 'Static route 56 tới 198.51.100.79/32 qua 203.0.113.2 trên port11';
  for (const lines of [[appRoute, interior], [interior, appRoute]]) {
    assert.throws(() => route(lines), /Policy 72.*198\.51\.100\.79.*route 56.*port11.*port9/);
  }
});

test('split route coverage is checked across both halves; a missing slice requires more evidence', () => {
  const lower = 'Static route 1 tới 198.51.100.0/25 qua 192.0.2.2 trên port9';
  const upper = 'Static route 2 tới 198.51.100.128/25 qua 192.0.2.2 trên port9';
  const wrongParent = 'Static route 3 tới 198.51.100.0/24 qua 203.0.113.2 trên port11';
  assert.throws(() => route([lower]), /Policy 72.*198\.51\.100\.128.*VRF 0/);
  const result = route([lower, wrongParent, upper]);
  const report = result.files.find(f => f.name === '07-Validation.md')!.text;
  assert.match(report, /Policy 72 · đích APP → port9 qua route 1, route 2/);
  assert.match(report, /đường về LAN → port10 qua connected port10/);
});

test('a connected prefix wins an equal-length static route and a wrongly routed source is identified', () => {
  const equal = 'Static route 10 tới 10.9.0.0/24 qua 203.0.113.2 trên port11';
  const result = route([appRoute, equal]);
  assert.match(result.files.find(f => f.name === '07-Validation.md')!.text, /đường về LAN → port10 qua connected port10/);
  assert.throws(() => route([appRoute], undefined, '203.0.113.2/32'), /đường về LAN.*port11.*port10/);
});

test('topology VLAN interfaces require exact CIDR evidence from every supplied interface and VRF zero', () => {
  const input = [
    'Cổng CAMERA 10.23.0.1/24', 'Cổng SERVERS 10.24.0.1/24 VRF 0', 'Address CAM 10.23.0.0/24',
    'Address NVR 10.24.0.50/32', 'Policy 230 NVR từ CAMERA CAM đến SERVERS NVR dịch vụ HTTPS cho phép NAT tắt',
  ].join('\n');
  const scope = new Map([['CAMERA', '10.23.0.1/24'], ['SERVERS', '10.24.0.1/24']]);
  assert.throws(() => compileFortiServices(device, 'FW', input));
  const result = compileFortiServices(device, 'FW', input, scope);
  assert.match(result.files.find(f => f.name.endsWith('.cli'))!.text, /set dstintf "SERVERS"/);
  assert.throws(() => compileFortiServices(device, 'FW', input.replace('10.23.0.1/24', '10.23.0.2/24'), scope));
  assert.throws(() => compileFortiServices(device, 'FW', input.replace('VRF 0', 'VRF 7'), scope), /VRF 0/);
  assert.throws(() => compileFortiServices(device, 'FW', input, new Map([...scope, ['OTHER', '10.25.0.1/24']])));
});

test('forward-policy requests with a firewall IP or directly connected broadcast as the only host are held', () => {
  assert.throws(() => route([appRoute], '192.0.2.1/32'), /local-in/);
  assert.throws(() => route([appRoute], undefined, '10.9.0.255/32'), /broadcast/);
});

test('the next chat turn can fix a held egress disagreement and recheck the repaired design', () => {
  const order = [
    'Thiết bị mới FG-201G FortiOS 7.6.7 hostname TEST-EDGE', ...interfaces, appRoute,
    'Static route 7 tới 198.51.100.79/32 qua 203.0.113.2 trên port11', 'Address LAN 10.9.0.0/24',
    'Address APP 198.51.100.79/32', selectedPolicy,
  ].join('\n');
  const draft: WorkspaceDraft = { project: { profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [],
    device: { vendor: 'fortinet', model: 'FG-201G', hostname: 'TEST-EDGE', version: '7.6.7', build: '3704' } }, values: {} };
  const held = runLocalConversationTurn(order, [], draft, false)!;
  assert.deepEqual(held.files, []);
  assert.match(held.summary, /Policy 72.*route 7.*port11.*port9/);
  const fixed = runLocalConversationTurn('Đổi cổng ra của policy 72 thành port11.', [], draft, false, held)!;
  const cli = fixed.files.find(file => file.name.endsWith('.cli'))!.text;
  assert.match(cli, /edit 72[\s\S]*set dstintf "port11"/);
  const review = runLocalConversationTurn('Kiểm tra cấu hình này', [], draft, false, fixed)!;
  assert.deepEqual(review.files, fixed.files);
});

const sdwan = 'FG-201G FortiOS 7.6.7 hostname EDGE-2, cấu hình SD-WAN zone WAN, member 1 port19 gateway 192.0.2.1.';
const blank: WorkspaceDraft = { project: { profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [],
  device: { vendor: 'fortinet', model: 'FG-201G', hostname: 'FW', version: '7.6.7', build: '3704' } }, values: {} };

test('the original single-member roadmap prompt collects both missing facts and exports only the requested zone and member', () => {
  const first = runLocalConversationTurn(sdwan, [], blank, false)!;
  assert.match(first.summary, /IPv4\/CIDR local/);
  assert.match(first.summary, /thiết bị mới/);
  assert.ok(!first.files.some(file => file.name.endsWith('.cli')));
  assert.doesNotMatch(first.summary, /member thứ hai|workload|rule/);
  const result = runLocalConversationTurn('Xác nhận thiết bị mới, IP local 192.0.2.2/30.', [], blank, false, first)!;
  const cli = result.files.find(file => file.name.endsWith('.cli'))!.text;
  assert.match(cli, /config zone\s+edit "WAN"/);
  assert.match(cli, /config members\s+edit 1\s+set interface "port19"\s+set zone "WAN"\s+set gateway 192.0.2.1/);
  assert.doesNotMatch(cli, /config (?:service|firewall policy|firewall address|router static|system interface)|edit 2\b/);
  assert.match(result.files.find(file => file.name.includes('Rollback'))!.text, /delete 1[\s\S]+delete "WAN"/);
  const reviewed = runLocalConversationTurn('Kiểm tra cấu hình này', [], blank, false, structuredClone(result));
  assert.deepEqual(reviewed?.files, result.files);
});

test('free-form SD-WAN preserves scope, names and gateway identity through clarification', () => {
  const complete = 'Thiết bị mới ' + sdwan.replace('port19 gateway', 'port19 IP local 192.0.2.2/30 gateway');
  for (const text of [
    complete.replace('port19', 'port199'), complete.replace('gateway 192.0.2.1', 'gateway 192.0.2.2'),
    complete.replace('gateway 192.0.2.1', 'gateway 203.0.113.1'), complete + ' VPN IKEv2 remote',
    complete.replace('gateway 192.0.2.1', 'VRF 12 gateway 192.0.2.1'),
    complete.replace('member 1', 'member 1, member 2'), complete.replace('zone WAN', 'zone WAN, zone Backup'),
  ]) {
    const result = runLocalConversationTurn(text, [], blank, false)!;
    assert.ok(result);
    assert.ok(result.files.every(f => !f.name.endsWith('.cli')), text);
  }
  assert.match(runLocalConversationTurn(complete.replace('zone WAN, ', ''), [], blank, false)!.summary, /tên zone SD-WAN/);
  const noScope = runLocalConversationTurn(complete.replace('Thiết bị mới ', ''), [], blank, false)!;
  assert.match(noScope.summary, /phạm vi thiết bị mới/);
  assert.ok(noScope.files.every(f => !f.name.endsWith('.cli')));
});

test('single-member SD-WAN asks for a catalog revision rather than silently choosing a port inventory', () => {
  const text = 'Thiết bị mới FG-90G FortiOS 7.6.7 hostname EDGE-90, cấu hình SD-WAN zone WAN, member 1 port3 IP local 192.0.2.2/30 gateway 192.0.2.1.';
  const pending = runLocalConversationTurn(text, [], blank, false)!;
  assert.match(pending.summary, /Rev1.*Rev2/);
  assert.ok(!pending.files.some(f => f.name.endsWith('.cli')));
  const fixed = runLocalConversationTurn('Rev2', [], blank, false, pending)!;
  assert.match(fixed.files.find(f => f.name.endsWith('.cli'))?.text ?? '', /set interface "port3"/, fixed.summary);
});
