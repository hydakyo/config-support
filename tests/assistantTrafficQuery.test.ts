import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingAssistantMessages } from '../src/assistantConversation.ts';
import { fortiServiceExample } from '../src/assistantFortiServices.ts';
import { assistantNetworkExample } from '../src/assistantNetworkInput.ts';
import { runAssistantTrafficTurn as traffic } from '../src/assistantTrafficQuery.ts';

const dualWan = [assistantNetworkExample,
  'WAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1',
  'WAN FW-A port20 198.18.1.2/29 gateway 198.18.1.1',
  'SD-WAN FW-A INTERNET port19,port20 203.0.113.10,203.0.113.11 70',
  'Egress FW-A 99 20 HTTPS 198.18.3.20/32 INTERNET deny off',
  'Egress FW-A 77 20 HTTPS 198.18.3.0/24 INTERNET accept on',
].join('\n');

test('traffic explanation uses the selected route, emitted policy order and SNAT of each eligible member', () => {
  const topology = dualWan;
  const accepted = traffic('HTTPS từ VLAN USERS tới 198.18.3.21 đi qua đâu?', { topology })!;
  assert.match(accepted.summary, /VLAN 20 USERS · 192\.0\.2\.0\/24[\s\S]*gateway 192\.0\.2\.1/);
  assert.match(accepted.summary, /default route 70 0\.0\.0\.0\/0 → zone INTERNET/);
  assert.match(accepted.summary, /Cho phép theo policy 77[\s\S]*port19 qua 203\.0\.113\.1 · SNAT 203\.0\.113\.2[\s\S]*port20 qua 198\.18\.1\.1 · SNAT 198\.18\.1\.2/);
  assert.match(accepted.summary, /Phiên mới.*203\.0\.113\.10, 203\.0\.113\.11/);
  assert.equal(traffic('Xem đường đi HTTPS VLAN20 tới 198.18.3.21 trên thiết kế', { topology })!.summary, accepted.summary);
  const blocked = traffic('Kiểm tra HTTPS từ VLAN 20 tới 198.18.3.20 qua FW-A', { topology })!;
  assert.match(blocked.summary, /Chặn theo policy 99/);
  assert.doesNotMatch(blocked.summary, /SNAT|policy 77/);
  assert.match(traffic('Kiểm tra HTTP từ VLAN 20 tới 198.18.3.20', { topology })!.summary, /implicit deny/);
});

test('connected and missing routes are distinguished from L2, local traffic and subnet boundaries', () => {
  const delivery = { topology: assistantNetworkExample };
  const check = (from: string, to: string) => traffic(`Ping từ ${from} tới ${to}`, delivery)!.summary;
  assert.match(check('VLAN 20', '198.51.100.22'), /connected port9 198\.51\.100\.0\/24[\s\S]*implicit deny/);
  assert.match(check('VLAN 20', '198.18.3.20'), /chưa có route/);
  assert.match(check('VLAN 20', '192.0.2.11'), /đi Layer 2/);
  assert.match(check('VLAN 20', '198.51.100.1'), /local-in/);
  assert.match(check('192.0.2.1', '198.51.100.22'), /local-out/);
  assert.match(check('VLAN 20', '192.0.2.255'), /broadcast/);
  assert.match(check('192.0.2.0', '198.51.100.22'), /network hoặc broadcast/);
  assert.match(check('VLAN 20 IP 198.51.100.20', '198.18.3.20'), /chưa khớp interface/);
});

test('standalone work orders use the longest prefix and do not assign an unmatched source to a policy', () => {
  const delivery = { serviceOrder: fortiServiceExample.replace('Static route 10', 'Static route 5 tới 0.0.0.0/0 qua 192.0.2.1 trên port9\nStatic route 10')
    .replace('Address USERS 10.20.0.0/24', 'Address USERS 10.20.0.0/25') };
  const allowed = traffic('Check HTTPS from 10.20.0.20 to 198.51.100.22 via FW-HQ', delivery)!.summary;
  assert.match(allowed, /route 10 198\.51\.100\.0\/24 → port9 · next-hop 192\.0\.2\.1/);
  assert.match(allowed, /policy 100.*\nSNAT dùng IP cổng ra 192\.0\.2\.2/);
  assert.match(traffic('Check HTTPS from 10.20.0.200 to 198.51.100.22', delivery)!.summary, /implicit deny/);
});

test('an ambiguous source uses the selected firewall after a short answer', () => {
  const topology = [assistantNetworkExample, 'Node FW-C FG-201G 7.6.7 3704',
    'Link L2 CORE-A Gi1/0/2 FW-C port9 trunk 20,90 90', 'IP FW-C 20 192.0.2.3/24', 'IP FW-C 90 198.51.100.3/24'].join('\n');
  const pending = traffic('Kiểm tra đường đi từ VLAN 20 tới 198.51.100.22', { topology })!;
  assert.equal(pending.question?.field, 'service');
  const narrowed = traffic('Dùng HTTPS nhé', { topology }, { pending: pending.question })!;
  assert.equal(narrowed.question?.field, 'host');
  assert.deepEqual(narrowed.question?.hosts, ['FW-A', 'FW-C']);
  assert.match(traffic('FW-C', { topology }, { pending: narrowed.question })!.summary, /qua FW-C[\s\S]*gateway 192\.0\.2\.3/);
});

test('DeepSeek traffic quotes recover reordered roles and reject invented, swapped or omitted evidence', () => {
  const delivery = { topology: dualWan };
  const raw = '198.18.3.21 có nhận HTTPS từ VLAN USERS qua FW-A được không?';
  const plan = { kind: 'flow', destination: '198.18.3.21', source: 'từ VLAN USERS', service: 'HTTPS', firewall: 'qua FW-A' } as const;
  const fallback = traffic(raw, delivery)!;
  assert.equal(fallback.needsInterpretation, true);
  assert.equal(fallback.question?.field, 'destination');
  assert.match(traffic('198.18.3.21', delivery, { pending: fallback.question })!.summary, /Cho phép theo policy 77/);
  assert.match(traffic(raw, delivery, {}, plan)!.summary, /Cho phép theo policy 77/);
  assert.match(traffic(raw, delivery, {}, { ...plan, destination: '198.18.3.22' })!.summary, /chưa khớp/);
  assert.match(traffic(raw, delivery, {}, { ...plan, source: plan.destination, destination: plan.source })!.summary, /nguồn và đích/);
  const { firewall: _, ...missingFirewall } = plan;
  assert.match(traffic(raw, delivery, {}, missingFirewall)!.summary, /chưa được đối chiếu/);

  const twoIps = 'Máy chủ 198.18.3.21 có nhận HTTPS của máy khách 192.0.2.17 qua FW-A được không?';
  assert.match(traffic(twoIps, delivery, {}, { ...plan, source: 'máy khách 192.0.2.17', destination: 'Máy chủ 198.18.3.21' })!.summary,
    /HTTPS · VLAN 20 USERS · 192\.0\.2\.17[\s\S]*Cho phép theo policy 77/);
  assert.match(traffic(twoIps, delivery, {}, { ...plan, source: '198.18.3.21', destination: '192.0.2.17' })!.summary, /nguồn và đích/);
});

test('short traffic follow-ups compare service and SD-WAN outage without assuming a live failover', () => {
  const delivery = { topology: dualWan };
  const initial = traffic('Kiểm tra HTTPS từ VLAN USERS đến 198.18.3.21', delivery)!;
  const switchover = traffic('Nếu đường chính mất thì sao?', delivery, { previous: initial.query })!;
  assert.match(switchover.summary, /port19 mất khả dụng[\s\S]*Phiên mới · port20 qua 198\.18\.1\.1 · SNAT 198\.18\.1\.2/);
  assert.doesNotMatch(switchover.summary, /SNAT 203\.0\.113\.2/);
  assert.match(traffic('DNS thì sao?', delivery, { previous: switchover.query })!.summary, /DNS · VLAN 20 USERS[\s\S]*implicit deny/);
  assert.match(traffic('Nếu cả hai WAN down thì sao?', delivery, { previous: initial.query })!.summary, /hết member khả dụng/);
  assert.match(traffic('Nếu hệ thống trở lại bình thường thì sao?', delivery, { previous: switchover.query })!.summary, /Ưu tiên · port19/);
  assert.match(traffic('Nếu port21 bị loại thì sao?', delivery, { previous: initial.query })!.summary, /Chọn member của zone INTERNET/);
  assert.match(traffic('Nếu WAN chính không mất thì sao?', delivery, { previous: initial.query })!.summary, /Nêu kịch bản/);
  assert.match(traffic('Nếu mất đường chính thì sao?', delivery)!.summary, /kiểm tra một luồng trước/);
});

test('flow questions leave edits and pending design messages out of the read-only exchange', () => {
  const delivery = { topology: dualWan };
  assert.equal(traffic('Thêm policy chặn luồng HTTPS từ VLAN 20 tới 198.18.3.21', delivery), undefined);
  assert.equal(traffic('Xem SD-WAN FW-A', delivery), undefined);
  assert.match(traffic('Kiểm tra HTTPS từ VLAN 20 tới 198.18.3.20 và 198.18.3.21', delivery)!.summary, /duy nhất/);
  assert.match(traffic('Kiểm tra HTTPS từ VLAN 20 và VLAN 90 tới 198.18.3.20', delivery)!.summary, /duy nhất/);
  assert.deepEqual(pendingAssistantMessages([
    { id: 'u', role: 'user', content: 'Tạo topology', createdAt: 0 },
    { id: 'a', role: 'assistant', content: 'Cần NAT', createdAt: 1 },
    { id: 'uq', role: 'user', content: 'Xem luồng', localOnly: true, readOnly: true, createdAt: 2 },
    { id: 'aq', role: 'assistant', content: 'Chưa có topology', localOnly: true, readOnly: true, createdAt: 3 },
  ], 'u').map(message => message.id), ['u', 'a']);
});
