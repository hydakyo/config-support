import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantPlan } from '../src/assistantContract.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';
import { routingExamples } from '../src/assistantRoutingIntent.ts';
import { assistantCapabilities } from '../src/assistantCapabilities.ts';
import { devices } from '../src/catalog.ts';
import { runLocalConversationTurn } from '../src/assistantWorkOrder.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const draft: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const ospf = 'Trên C9300-24T 17.15.6 hostname CORE-01, giúp dựng kết nối OSPF cho SVI. Chạy tiến trình số 2 thuộc vùng backbone, SVI của VLAN 100, địa chỉ SVI là 192.0.2.1/24, định danh router là 198.51.100.1.';
const ospfEvidence = ['tiến trình số 2', 'vùng backbone', 'SVI của VLAN 100', 'địa chỉ SVI là 192.0.2.1/24', 'định danh router là 198.51.100.1'];
const bgp = 'FG-201G FortiOS 7.6.7 hostname EDGE-02, cấu hình eBGP AS phía mình là 64512, AS bên đối tác là 64513, IP bên đối tác là 192.0.2.2, định danh router là 192.0.2.1, dùng cổng port9, IP nội bộ là 192.0.2.1/24, VRF 0.';
const bgpEvidence = ['AS phía mình là 64512', 'AS bên đối tác là 64513', 'IP bên đối tác là 192.0.2.2', 'định danh router là 192.0.2.1',
  'dùng cổng port9', 'IP nội bộ là 192.0.2.1/24', 'VRF 0'];
const sdwan = 'Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-03, cấu hình SD-WAN vùng SD-WAN tên WAN, thành viên số 1, dùng cổng port19, IP nội bộ là 192.0.2.2/30, GW là 192.0.2.1.';
const sdwanEvidence = ['vùng SD-WAN tên WAN', 'thành viên số 1', 'dùng cổng port19', 'IP nội bộ là 192.0.2.2/30', 'GW là 192.0.2.1'];
const plan = (protocol: NonNullable<AssistantPlan['routingPlan']>['protocol'], evidence: string[]): AssistantPlan =>
  ({ message: 'Đã trích yêu cầu routing.', assumptions: [], clarifications: [], workspacePatch: {}, routingPlan: { protocol, evidence } });
const turn = (turns: string[]) => ({ text: turns.at(-1)!, turns, requestMessages: turns.map((content, i) => ({ role: 'user' as const, id: 'r' + i, content, createdAt: i })),
  workspace: draft, batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: false }, localOnly: false, offline: false, hold: 'r0' });

test('natural-language OSPF, eBGP and single-member SD-WAN go through the existing compilers', async () => {
  for (const [text, proposal, expected, greenfield] of [
    [ospf, plan('ospf', ospfEvidence), /router ospf 2\s+router-id 198\.51\.100\.1\s+network 192\.0\.2\.1 0\.0\.0\.0 area 0/, false],
    [bgp, plan('bgp', bgpEvidence), /set as 64512[\s\S]*edit "192\.0\.2\.2"\s+set remote-as 64513\s+set interface "port9"/, false],
    [sdwan, plan('sdwan', sdwanEvidence), /edit 1\s+set interface "port19"\s+set zone "WAN"\s+set gateway 192\.0\.2\.1/, true],
  ] as const) {
    assert.ok(readAssistantPlan(proposal));
    const result = await runAssistantDesignTurn(turn([text]), async messages => {
      assert.equal(messages.at(-1)?.content, text);
      return proposal;
    });
    const delivery = result.progress.delivery!;
    assert.ok(delivery, result.message);
    assert.equal(result.workspace, draft);
    const exported = delivery.files.filter(({ name }) => name.endsWith('.cli'));
    assert.equal(exported.length > 0, greenfield);
    assert.match((greenfield ? exported : delivery.previewFiles!).map(({ text }) => text).join('\n'), expected);
    if (!greenfield) {
      const confirmed = runLocalConversationTurn('Xác nhận đây là thiết bị mới.', [], draft, false, delivery)!;
      assert.match(confirmed.files.find(({ name }) => name.endsWith('.cli'))!.text, expected);
    }
  }
});

test('a text-only grammar error can go online while an invalid data value stays on the existing path', () => {
  assert.equal(runLocalConversationTurn(bgp, [], draft, false)?.routingNeedsInterpretation, true);
  const wrongPort = 'FG-201G 7.6.7 hostname EDGE-2, BGP local AS 64512, neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1, trên port999 192.0.2.1/24 VRF 0.';
  assert.equal(runLocalConversationTurn(wrongPort, [], draft, false)?.routingNeedsInterpretation, false);
});

test('a single local dual-WAN request binds the intended underlay and primary/backup roles for common FortiGate models', () => {
  for (const [model, main, standby] of [['FG-100F', 'wan1', 'wan2'], ['FG-200F', 'port19', 'port20']]) {
    const request = routingExamples.sdwan.replace('FG-200F', model).replace('member 1 port19', 'member 1 ' + main)
      .replace('member 2 port20', 'member 2 ' + standby);
    const packageResult = runLocalConversationTurn(request, [], draft, false)!;
    assert.match(packageResult.summary, new RegExp(`chính ${main}, dự phòng ${standby}`));
    assert.match(packageResult.files.find(f => f.name.endsWith('-sdwan.cli'))?.text ?? '', /set priority-members 1 2/);
  }
});

test('hosted dual-WAN extraction preserves member ownership across a short IP reply and greenfield confirmation', async () => {
  const evidence = [
    'zone INTERNET', 'Đường dự phòng member 1 port19 gateway 192.0.2.1',
    'Đường chính member 2 port20 IP 198.51.100.2/30 gateway 198.51.100.1',
    'Đặt IP tĩnh cho các cổng WAN', 'SLA WAN-PING ping 203.0.113.10 và 203.0.113.11', 'Route mặc định 70 qua zone INTERNET',
  ];
  const text = 'Nhờ dựng SD-WAN FG-200F FortiOS 7.6.7 hostname EDGE-DUAL. ' + evidence.join('. ');
  const initial = await runAssistantDesignTurn(turn([text]), async () => plan('sdwan', evidence.toReversed()));
  assert.match(initial.message, /member 1 cần IP\/CIDR local/);
  const accepted = initial.progress.delivery!;
  assert.ok(accepted.routingReview);
  const next = runLocalConversationTurn('Member 1 IP local 192.0.2.2/30', [], draft, false, accepted)!;
  assert.equal(next.files.some(f => f.name.endsWith('.cli')), false);
  const preview = next.previewFiles!.find(f => f.name === 'EDGE-DUAL-sdwan.cli')!.text;
  assert.match(preview, /edit "port19"\s+set mode static\s+set ip 192\.0\.2\.2 255\.255\.255\.252/);
  assert.match(preview, /set priority-members 2 1/);
  const confirmed = runLocalConversationTurn('Xác nhận đây là thiết bị mới.', [], draft, false, next)!;
  assert.equal(confirmed.files.find(f => f.name === 'EDGE-DUAL-sdwan.cli')?.text, preview);
  for (const invalid of [evidence.slice(0, -1), evidence.map(part => part.replace('member 1 port19', 'member 1 port20')),
    [...evidence.slice(0, 1), 'member 1 port19 gateway 192.0.2.1', ...evidence.slice(2)]]) {
    const held = await runAssistantDesignTurn(turn([text]), async () => plan('sdwan', invalid));
    assert.equal(held.progress.delivery, undefined);
    assert.match(held.message, /chưa (?:được ánh xạ|khớp)/);
  }
});

test('FortiGate 100F and 200F advertise and compile the same verified eBGP design for their catalog release', async () => {
  for (const model of ['FG-100F', 'FG-200F']) {
    const entry = devices.find(device => device.model === model && device.version === '7.6.7' && device.build === '3704')!;
    assert.ok(assistantCapabilities(entry).workOrders.some(item => item.includes('eBGP IPv4')));
    const text = bgp.replace('FG-201G', model);
    const result = await runAssistantDesignTurn(turn([text]), async () => plan('bgp', bgpEvidence));
    assert.match(result.progress.delivery?.summary ?? result.message, /Đã có CLI xem trước/);
    const confirmed = runLocalConversationTurn('Xác nhận đây là thiết bị mới.', [], draft, false, result.progress.delivery)!;
    assert.match(confirmed.summary, new RegExp(model));
    assert.match(confirmed.files.find(({ name }) => name.endsWith('.cli'))!.text, /set interface "port9"/);
  }
  const held = await runAssistantDesignTurn(turn([bgp.replace('FG-201G', 'FG-60F')]), async () => assert.fail('unsupported catalog target must stay local'));
  assert.match(held.message, /FG-100F, FG-200F, FG-201G/);
});

test('a protocol word inside a hostname does not route a baseline to the provider', async () => {
  const input = turn(['Tạo baseline C9300-24T 17.15.6 hostname OSPF-LAB.']);
  const result = await runAssistantDesignTurn(input, async () => assert.fail('a baseline request should compile locally'));
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.device.hostname, 'OSPF-LAB');
});

test('hosted routing holds fabricated excerpts, contradictory values, unparsed objects and mixed tasks', async () => {
  for (const [text, proposed, expected] of [
    [ospf, plan('ospf', [...ospfEvidence.slice(1), 'tiến trình số 3']), /cụm từ gốc/],
    [ospf, plan('ospf', ospfEvidence.slice(1)), /chưa được ánh xạ/],
    [bgp + ' AS phía mình là 65000.', plan('bgp', [...bgpEvidence, 'AS phía mình là 65000']), /mâu thuẫn/],
    [ospf, plan('bgp', ospfEvidence), /chưa khớp giao thức/],
  ] as const) {
    const result = await runAssistantDesignTurn(turn([text]), async () => proposed);
    assert.equal(result.progress.delivery, undefined);
    assert.match(result.message, expected);
  }
  for (const text of [ospf + ' Thêm DHCP snooping.', bgp + ' Bật redistribute.', sdwan + ' Đây là thiết bị đang vận hành.',
    bgp + ' Không cấu hình neighbor đó.', 'Kiểm tra trạng thái eBGP cho FG-201G FortiOS 7.6.7 hostname EDGE-02.']) {
    const result = await runAssistantDesignTurn(turn([text]), async () => assert.fail('unsupported or brownfield scope must stay local'));
    assert.equal(result.progress.delivery, undefined);
  }
  assert.equal(readAssistantPlan({ ...plan('ospf', ospfEvidence), workspacePatch: { device: { hostname: 'OTHER' } } }), undefined);
  assert.equal(readAssistantPlan(plan('sdwan', ['pre-shared-key EXAMPLE'])), undefined);

  const unconfirmed = await runAssistantDesignTurn(turn([bgp + ' Chưa xác nhận đây là thiết bị mới.']), async () => plan('bgp', bgpEvidence));
  assert.ok(unconfirmed.progress.delivery?.previewFiles?.length, unconfirmed.message);
  assert.ok(!unconfirmed.progress.delivery.files.some(({ name }) => name.endsWith('.cli')));
});
