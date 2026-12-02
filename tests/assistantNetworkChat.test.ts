import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantEditQuotes, AssistantEgressQuotes, AssistantLinkQuotes, AssistantPlan } from '../src/assistantContract.ts';
import { interpretTopologyAmendment, runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { runAssistantNetwork } from '../src/assistantNetwork.ts';
import { groundedNetworkChat, requestedNetworkChat } from '../src/assistantNetworkChat.ts';
import { assistantNetworkExample, assistantNetworkHaExample, assistantNetworkHaLacpExample, readNetworkIntent } from '../src/assistantNetworkInput.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';
import { readBranchCli } from '../src/assistantServiceReadback.ts';
import type { AssistantProgress } from '../src/assistantStore.ts';
import { runLocalConversationTurn } from '../src/assistantWorkOrder.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const workspace: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const evidence = [
  'switch CORE-A là C9300-24T 17.15.6', 'firewall FW-A là FG-201G FortiOS 7.6.7',
  'Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk cho VLAN 20,90 native VLAN 90',
  'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE', 'Gateway VLAN 20 trên FW-A là 192.0.2.1/24', 'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
];
const preamble = 'Tạo topology thiết bị mới. ';
const hosted = `${preamble}Giúp tôi chuẩn bị theo các ý sau. ${evidence.join('. ')}.`;
const turn = (turns: string[]) => ({ text: turns.at(-1)!, turns, requestMessages: turns.map((content, index) =>
  ({ role: 'user' as const, id: `r${index}`, content, createdAt: index })), workspace, batch: emptySwitchBatch(),
  target: 'device' as const, progress: { deviceIdentified: false }, hold: 'r0', localOnly: false, offline: false });
const plan = (excerpts: string[]): AssistantPlan => ({ message: 'Đã trích topology.', assumptions: [], clarifications: [],
  workspacePatch: {}, topologyPlan: { evidence: excerpts } });
const freeLink: AssistantLinkQuotes = {
  source: 'Mã link EDGE-A, trunk mang VLAN 20,90 native VLAN 90 chạy từ phía FW-A dùng cổng port9 sang bên CORE-A lấy cổng Gi1/0/1',
  a: 'FW-A dùng cổng port9', b: 'CORE-A lấy cổng Gi1/0/1', traffic: 'trunk mang VLAN 20,90 native VLAN 90', id: 'Mã link EDGE-A',
};
const otherEvidence = evidence.filter((_, index) => index !== 2);
const freeRequest = [...otherEvidence, freeLink.source].join('. ') + '.';
const linkPlan = (links = [freeLink], excerpts = otherEvidence): AssistantPlan => ({ ...plan(excerpts),
  topologyPlan: { evidence: excerpts, links } });

function topologyThread() {
  const turns: string[] = [];
  let progress: AssistantProgress = { deviceIdentified: false };
  return async (text: string, provider?: () => Promise<AssistantPlan>) => {
    turns.push(text);
    const result = await runAssistantDesignTurn({ ...turn(turns), progress, offline: !provider },
      provider ?? (async () => assert.fail('topology clarification should be handled locally')));
    progress = JSON.parse(JSON.stringify(result.progress));
    return result;
  };
}

test('complete natural topology turns compile the named endpoints, tagged VLAN and native VLAN locally', async () => {
  const result = await runAssistantDesignTurn({ ...turn([preamble + evidence.slice(0, 2).join('. '), evidence.slice(2).join('. ')]), offline: true },
    async () => assert.fail('local topology should not call the provider'));
  const delivery = result.progress.delivery;
  assert.ok(delivery?.topology, result.message);
  assert.equal(result.progress.pendingFrom, undefined);
  assert.equal(result.workspace, workspace);
  assert.deepEqual(readNetworkIntent(delivery.topology).links, [{ id: 'L1', a: { host: 'CORE-A', port: 'Gi1/0/1' },
    b: { host: 'FW-A', port: 'port9' }, mode: 'trunk', vlans: [20, 90], nativeVlan: 90 }]);
  const files = new Map(delivery.files.map(({ name, text }) => [name, text]));
  assert.match(files.get('devices/CORE-A/02-interfaces.cli') ?? '', /switchport trunk native vlan 90/);
  assert.match(files.get('devices/FW-A/02-interfaces.cli') ?? '', /set interface "port9"\s+set vlanid 20\s+set mode static\s+set ip 192\.0\.2\.1 /);
  assert.match(files.get('02-Cabling.md') ?? '', /L1 \| CORE-A \| Gi1\/0\/1 \| FW-A \| port9 \| trunk \| 20, 90 \| 90/);
});

test('a natural HA and switch design uses one shared gateway and keeps the requested heartbeat and node priorities', async () => {
  const chat = topologyThread();
  const result = await chat(preamble + [
    ...evidence.map(clause => clause.replace('FG-201G', 'FG-200F')),
    'firewall FW-B là FG-200F FortiOS 7.6.7',
    'Nối cổng Gi1/0/2 của CORE-A với cổng port9 của FW-B, trunk cho VLAN 20,90 native VLAN 90',
    'Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha và port16, session pickup tắt, priority 220/120',
    'Dùng baseline khuyến nghị cho FW-A',
  ].join('. '));
  const delivery = result.progress.delivery;
  assert.ok(delivery?.topology, result.message);
  const design = readNetworkIntent(delivery.topology);
  assert.deepEqual(design.ha, [{ a: 'FW-A', b: 'FW-B', groupName: 'EDGE', groupId: '42', heartbeat1: 'ha', heartbeat2: 'port16',
    sessionPickup: false, priorityA: '220', priorityB: '120' }]);
  assert.ok(design.addresses.every(address => address.host === 'FW-A'));
  assert.deepEqual(design.links.map(link => link.b.host), ['FW-A', 'FW-B']);
  const a = delivery.previewFiles?.find(file => file.name.endsWith('/01-ha-node-a.cli'));
  const b = delivery.previewFiles?.find(file => file.name.endsWith('/02-ha-node-b.cli'));
  assert.match(a?.text ?? '', /set priority 220/);
  assert.match(b?.text ?? '', /set priority 120/);
  assert.match(b?.text ?? '', /set session-pickup disable/);
  assert.ok(delivery.previewFiles?.some(file => file.name.endsWith('03-ha-cluster-baseline.cli')));
  assert.ok(delivery.files.every(file => !file.name.includes('/primary-')));
});

test('hosted topology extraction accepts verbatim evidence and holds inventions or silent omissions', async () => {
  assert.ok(readAssistantPlan(plan(evidence)));
  const scoped = await runAssistantDesignTurn(turn([hosted]), async (messages, context) => {
    assert.equal(messages.at(-1)?.content, hosted);
    assert.equal(context.currentDesign, undefined);
    return plan(evidence);
  });
  assert.ok(scoped.progress.delivery?.topology, scoped.message);

  for (const [excerpts, expected] of [
    [evidence.map(clause => clause.replace('port9', 'port10')), /chưa khớp với cụm từ gốc/],
    [evidence.slice(0, -1), /dữ kiện topology chưa được ánh xạ/],
  ] as const) {
    const result = await runAssistantDesignTurn(turn([hosted]), async () => plan(excerpts));
    assert.match(result.message, expected);
    assert.equal(result.progress.delivery, undefined);
    assert.equal(result.progress.pendingFrom, 'r0');
  }
});

test('the hosted planner routes a free-form link into the topology compiler with or without the topology preamble', async () => {
  const interleaved = { ...freeLink, source: `${freeLink.id}, ${freeLink.a} nối với ${freeLink.b}, ${freeLink.traffic}` };
  const otherOrder = freeRequest.replace(freeLink.source, interleaved.source);
  assert.equal(requestedNetworkChat(otherOrder), false);
  for (const [request, link] of [[freeRequest, freeLink], [preamble + freeRequest, freeLink], [otherOrder, interleaved]] as const) {
    const result = await runAssistantDesignTurn(turn([request]), async (messages, context) => {
      assert.equal(messages.at(-1)?.content, request);
      assert.equal(context.currentDesign, undefined);
      return readAssistantPlan(linkPlan([link]))!;
    });
    const delivery = result.progress.delivery;
    assert.ok(delivery?.topology, result.message);
    assert.deepEqual(readNetworkIntent(delivery.topology).links, [{ id: 'EDGE-A', a: { host: 'FW-A', port: 'port9' },
      b: { host: 'CORE-A', port: 'Gi1/0/1' }, mode: 'trunk', vlans: [20, 90], nativeVlan: 90 }]);
    assert.match(delivery.files.find(f => f.name === 'devices/CORE-A/02-interfaces.cli')?.text ?? '', /interface Gi1\/0\/1[\s\S]*native vlan 90/);
    assert.match(delivery.files.find(f => f.name === 'devices/FW-A/02-interfaces.cli')?.text ?? '', /set interface "port9"\s+set vlanid 20/);
    assert.equal(result.progress.pendingFrom, undefined);
  }
});

test('a grounded link with a missing release is retained across a short offline answer', async () => {
  const chat = topologyThread();
  const missing = otherEvidence.map(part => part.replace(' 17.15.6', ''));
  const initial = await chat([...missing, freeLink.source].join('. '), async () => linkPlan([freeLink], missing));
  assert.match(initial.message, /CORE-A.*phiên bản/);
  assert.equal(initial.progress.networkChat?.draft.links[0]?.id, 'EDGE-A');
  const ready = await chat('17.15.6');
  assert.ok(ready.progress.delivery?.topology, ready.message);
  assert.match(ready.progress.delivery.files.find(f => f.name === '02-Cabling.md')?.text ?? '', /EDGE-A \| FW-A \| port9 \| CORE-A \| Gi1\/0\/1/);
});

test('an unreadable provider link is repaired once using the original public request', async () => {
  const first = { ...plan([...otherEvidence, freeLink.source]), message: 'FIRST_PROPOSAL_ONLY' };
  let calls = 0;
  const result = await runAssistantDesignTurn(turn([freeRequest]), async (messages, context) => {
    calls++;
    assert.deepEqual(messages.map(message => message.content), [freeRequest]);
    assert.doesNotMatch(JSON.stringify(context), /FIRST_PROPOSAL_ONLY/);
    if (calls === 1) return first;
    assert.deepEqual(Reflect.get(context, 'topologyContext'), { retryEvidence: true });
    assert.equal(calls, 2);
    return linkPlan();
  });
  assert.ok(result.progress.delivery?.topology, result.message);
  assert.equal(calls, 2);
  const stale = await runAssistantDesignTurn(turn([freeRequest]), async () => first);
  assert.equal(stale.progress.delivery, undefined);
  assert.match(stale.message, /Chưa ánh xạ đầy đủ/);
});

test('link claims reject invented or relocated fields, omitted qualifiers, overlap and mixed plan shapes', async () => {
  const extraPort = 'FW-A dùng cổng port10';
  const ambiguous = { ...freeLink, source: freeLink.source.replace(' sang bên ', ` và ${extraPort} sang bên `) };
  const unrelated = { ...freeLink, source: [freeLink.traffic, freeLink.a, freeLink.b, freeLink.id].join(', ') };
  const cases = [
    [freeRequest, linkPlan([{ ...freeLink, a: extraPort }]), /chưa khớp với cụm từ gốc/],
    [freeRequest, linkPlan([{ ...freeLink, traffic: 'trunk mang VLAN 20,90' }]), /còn yêu cầu chưa được đọc/],
    [freeRequest, linkPlan([{ ...freeLink, id: undefined }]), /còn yêu cầu chưa được đọc/],
    [freeRequest, linkPlan([{ ...freeLink, a: 'cổng port9' }]), /quan hệ đấu nối|mỗi đầu/],
    [freeRequest, linkPlan([freeLink], [...otherEvidence, freeLink.a]), /dùng chung một phần trích dẫn/],
    [freeRequest, linkPlan([freeLink, freeLink]), /hai cách đọc/],
    [freeRequest.replace(freeLink.source, ambiguous.source), linkPlan([ambiguous]), /còn yêu cầu chưa được đọc/],
    [freeRequest.replace(freeLink.source, unrelated.source), linkPlan([unrelated]), /quan hệ đấu nối/],
    [freeRequest + ' Bật STP.', linkPlan(), /dữ kiện topology chưa được ánh xạ/],
  ] as const;
  for (const [request, response, reason] of cases) {
    let calls = 0;
    const result = await runAssistantDesignTurn(turn([request]), async () => { calls++; return response; });
    assert.match(result.message, reason);
    assert.equal(result.progress.delivery, undefined);
    assert.equal(calls, 2);
  }
  assert.equal(readAssistantPlan({ ...linkPlan(), topologyPlan: { ...linkPlan().topologyPlan, kind: 'fortigate-ha' } }), undefined);
  assert.equal(readAssistantPlan(linkPlan([{ ...freeLink, source: 'x'.repeat(513) }])), undefined);
  assert.equal(readAssistantPlan(linkPlan([{ ...freeLink, b: 'set description\nedit "test"\nnext' }])), undefined);
});

test('the HA LACP chat example expands the VLAN range, preserves an explicit exception and previews both endpoints', async () => {
  const result = await topologyThread()(assistantNetworkHaLacpExample);
  const delivery = result.progress.delivery;
  assert.ok(delivery?.topology, result.message);
  const intent = readNetworkIntent(delivery.topology);
  assert.deepEqual(intent.links.map(({ vlans }) => vlans), Array.from({ length: 2 }, () => [...Array.from({ length: 20 }, (_, i) => i + 20), 90]));
  assert.deepEqual(intent.addresses.find(a => a.vlan === 20), { host: 'FW-A', vlan: 20, cidr: '10.1.120.1/24' });
  assert.equal(intent.addresses.find(a => a.vlan === 39)?.cidr, '10.1.39.1/24');
  const cli = delivery.previewFiles?.find(f => f.name === 'clusters/FW-A--FW-B/02-interfaces.cli')?.text ?? '';
  assert.equal((cli.match(/\bset vlanid\b/g) ?? []).length, 20);
  assert.match(cli, /edit "USERS"[\s\S]*?set interface "FABRIC"\s+set vlanid 20\s+set mode static\s+set ip 10\.1\.120\.1/);
  const switching = delivery.previewFiles?.find(f => f.name === 'devices/CORE-A/02-interfaces.cli')?.text ?? '';
  assert.match(switching, /channel-group 1 mode active/);
  assert.match(switching, /channel-group 2 mode active/);
  assert.match(delivery.files.find(f => f.name === '02-Cabling.md')?.text ?? '', /L2\/2 \| FW-B \| port2 \| CORE-A \| Gi1\/0\/4/);
  assert.ok(!delivery.files.some(f => f.name.endsWith('.cli')));
});

test('a topology holds separate device identities and fills each missing link and VLAN value from short replies', async () => {
  const chat = topologyThread();
  const incomplete = preamble + [
    'Switch CORE-A là C9300', 'Firewall FW-A là FG-201G',
    'Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20 và 90',
    'VLAN 20 tên USERS', 'Gateway VLAN 20 trên FW-A là 192.0.2.1/24',
  ].join('. ');
  assert.match((await chat(incomplete)).message, /SKU chính xác của CORE-A/);
  assert.match((await chat('C9300-24T')).message, /CORE-A.*phiên bản/);
  const wrong = await chat('7.6.7');
  assert.match(wrong.message, /CORE-A.*Catalog chưa có/);
  assert.equal(wrong.progress.networkChat?.draft.nodes.find(node => node.hostname === 'FW-A')?.version, undefined);
  assert.match((await chat('FW-A dùng FortiOS 7.6.7')).message, /CORE-A.*Catalog chưa có/);
  assert.match((await chat('17.15.6')).message, /VLAN 90 dùng tên/);
  assert.match((await chat('NATIVE')).message, /L1.*native VLAN/);
  assert.match((await chat('100')).message, /danh sách VLAN 20, 90/);
  assert.match((await chat('90')).message, /Gateway IPv4\/CIDR của VLAN 90 trên FW-A/);
  assert.match((await chat('198.51.100.0/24')).message, /IPv4\/CIDR chưa hợp lệ/);
  const ready = await chat('198.51.100.1/24');
  const delivery = ready.progress.delivery;
  assert.ok(delivery?.topology, ready.message);
  const intent = readNetworkIntent(delivery.topology);
  assert.deepEqual(intent.nodes.map(({ hostname, model, version }) => [hostname, model, version]),
    [['CORE-A', 'C9300-24T', '17.15.6'], ['FW-A', 'FG-201G', '7.6.7']]);
  assert.equal(intent.links[0].nativeVlan, 90);
  assert.equal(intent.addresses.find(row => row.vlan === 90)?.cidr, '198.51.100.1/24');
  assert.equal(ready.progress.networkChat, undefined);
  assert.equal(ready.progress.pendingFrom, undefined);
  assert.match(delivery.files.find(file => file.name === 'devices/FW-A/02-interfaces.cli')!.text, /set ip 198\.51\.100\.1 255\.255\.255\.0/);
});

test('build and revision replies are held on the original firewall even when another node is already resolved', async () => {
  const chat = topologyThread();
  const request = preamble + evidence.map(clause => clause.replace('FG-201G FortiOS 7.6.7', 'FG-90G FortiOS 7.6.7 build 3744')
    .replace('port9 của FW-A', 'port5 của FW-A').replace(' native VLAN 90', '')).join('. ');
  const version = await chat(request);
  assert.deepEqual(version.progress.networkChat?.slot, { kind: 'identity', hostname: 'FW-A', field: 'build' });
  const revision = await chat('3704');
  assert.deepEqual(revision.progress.networkChat?.slot, { kind: 'identity', hostname: 'FW-A', field: 'revision' });
  const native = await chat('Rev2');
  assert.deepEqual(native.progress.networkChat?.slot, { kind: 'native', link: 'L1' });
  const firewall = native.progress.networkChat?.draft.nodes.find(item => item.hostname === 'FW-A');
  assert.deepEqual(firewall, { hostname: 'FW-A', model: 'FG-90G', version: '7.6.7', build: '3704', revision: '2' });
  assert.equal(native.progress.networkChat?.draft.nodes.find(item => item.hostname === 'CORE-A')?.version, '17.15.6');
});

test('grounded hosted facts survive a firmware question and later answers require no provider call', async () => {
  const chat = topologyThread();
  const partial = evidence.map(line => line.replace('FG-201G FortiOS 7.6.7', 'FG-201G'));
  let calls = 0;
  const first = await chat(preamble + 'Giúp tôi chuẩn bị theo các ý sau. ' + partial.join('. ') + '.', async () => {
    calls++;
    return { ...plan(partial), clarifications: ['Bổ sung firmware của firewall.'] };
  });
  assert.deepEqual(first.progress.networkChat?.slot, { kind: 'identity', hostname: 'FW-A', field: 'version' });
  assert.equal(first.progress.networkChat?.draft.links[0].a.port, 'Gi1/0/1');
  const compiled = await chat('7.6.7');
  assert.ok(compiled.progress.delivery?.topology, compiled.message);
  assert.equal(calls, 1);
});

test('an out-of-catalog port can be corrected by link in a held design', async () => {
  const chat = topologyThread();
  const rejected = await chat(preamble + evidence.join('. ').replace('port9 của FW-A', 'port999 của FW-A'));
  assert.match(rejected.message, /L1.*đúng một cổng data/);
  assert.deepEqual(rejected.progress.delivery?.files, []);
  assert.ok(rejected.progress.networkChat);
  const repaired = await chat('Đổi cổng của FW-A trên link L1 thành port9');
  assert.ok(repaired.progress.delivery?.topology, repaired.message);
  const link = readNetworkIntent(repaired.progress.delivery.topology).links[0];
  assert.deepEqual(link.a, { host: 'CORE-A', port: 'Gi1/0/1' });
  assert.deepEqual(link.b, { host: 'FW-A', port: 'port9' });
});

test('a new unsupported clause remains pending rather than being dropped on a later short answer', async () => {
  const chat = topologyThread();
  const requested = preamble + evidence.join('. ').replace('FG-201G FortiOS 7.6.7', 'FG-201G');
  const first = await chat(requested);
  const prior = first.progress.networkChat;
  assert.ok(prior);
  const mixed = await chat('7.6.7. Thêm VPN IPsec cho chi nhánh.');
  assert.equal(mixed.progress.delivery, undefined);
  assert.deepEqual(mixed.progress.networkChat, prior);
  const later = await chat('7.6.7');
  assert.equal(later.progress.delivery, undefined);
  assert.deepEqual(later.progress.networkChat, prior);
});

const branchClauses = [...evidence, 'Cổng Gi1/0/10-12 trên CORE-A access VLAN 20', 'Dùng baseline khuyến nghị cho FW-A',
  'WAN fw-a port19 IP 203.0.113.2/29', 'Route mặc định trên FW-A qua 203.0.113.1 cổng port19',
  'Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.1.20 qua port19 NAT bật',
  'Trên FW-A cho phép DNS từ VLAN 20 tới 198.18.1.53 qua port19 NAT bật policy 100',
  'Trên FW-A chặn SSH từ VLAN 20 tới 198.18.1.20 qua port19 NAT tắt'];
const branch = preamble + branchClauses.join('. ') + '.';
const serviceFile = 'devices/FW-A/service/FW-A-services.cli';

const editableBranch = assistantNetworkExample + '\nWAN FW-A port19 203.0.113.2/29\nWAN FW-A port20 203.0.113.10/29' +
  '\nRoute FW-A 1 0.0.0.0/0 203.0.113.1 port19\nEgress FW-A 77 20 HTTPS 198.18.1.20/32 port19 accept on';
const dualFirewall = [
  'Topology', 'Node CORE-A C9300-24T 17.15.6', 'Node FW-A FG-201G 7.6.7 3704', 'Node FW-B FG-201G 7.6.7 3704',
  'VLAN 20 USERS', 'VLAN 30 SERVERS', 'Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20 20', 'Link L2 CORE-A Gi1/0/2 FW-B port9 trunk 30 30',
  'IP FW-A 20 192.0.2.1/24', 'IP FW-B 30 198.51.100.1/24', 'WAN FW-A port19 203.0.113.2/29', 'WAN FW-B port19 203.0.113.10/29',
  'Route FW-A 1 0.0.0.0/0 203.0.113.1 port19', 'Route FW-B 1 0.0.0.0/0 203.0.113.9 port19',
  'Egress FW-A 77 20 HTTPS 198.18.1.20/32 port19 accept on', 'Egress FW-B 77 30 HTTPS 198.18.1.21/32 port19 accept on',
].join('\n');

test('a topology edit retains its target and value questions and retries a rejected next-hop without moving the edit to another firewall', () => {
  const original = runLocalConversationTurn(dualFirewall, [], workspace, false)!;
  const edit = (text: string, prior: typeof original) => runLocalConversationTurn(text, [], workspace, false, JSON.parse(JSON.stringify(prior)))!;
  const question = edit('Đổi next-hop của route mặc định. Đồng thời đổi dịch vụ của policy 77 trên FW-B sang DNS.', original);
  assert.equal(question.topologyAmendment?.question.kind, 'target');
  assert.match(question.summary, /FW-A \/ 1, FW-B \/ 1/);
  assert.equal(question.topology, original.topology);
  assert.deepEqual(question.files, []);
  assert.deepEqual(edit('FW-C', question).topologyAmendment, JSON.parse(JSON.stringify(question.topologyAmendment)));
  assert.deepEqual(edit('1', question).files, []);
  assert.match(edit('FW-B policy 1', question).summary, /Câu trả lời chưa khớp/);

  const value = edit('FW-B / 1 nhé', question);
  assert.equal(value.topologyAmendment?.question.kind, 'value');
  assert.match(value.summary, /next-hop IPv4 mới cho route 1 trên FW-B/);
  assert.deepEqual(value.files, []);
  assert.match(edit('Đích 203.0.113.11', value).summary, /Câu trả lời chưa khớp/);
  const rejected = edit('203.0.113.3', value);
  assert.match(rejected.summary, /Gateway phải là host khác trên subnet/);
  assert.equal(rejected.topology, original.topology);
  assert.equal(rejected.topologyAmendment?.question.kind, 'value');
  const accepted = edit('IP 203.0.113.11', rejected);
  const design = readNetworkIntent(accepted.topology!);
  assert.deepEqual(design.staticRoutes?.map(({ host, gateway }) => [host, gateway]), [['FW-A', '203.0.113.1'], ['FW-B', '203.0.113.11']]);
  assert.deepEqual(design.egressPolicies?.map(({ host, service }) => [host, service]), [['FW-A', 'HTTPS'], ['FW-B', 'DNS']]);
  assert.equal(accepted.topologyAmendment, undefined);
  assert.equal(accepted.files.find(file => file.name === serviceFile)?.text, original.files.find(file => file.name === serviceFile)?.text);
  assert.match(accepted.files.find(file => file.name === 'devices/FW-B/service/FW-B-services.cli')?.text ?? '', /set gateway 203\.0\.113\.11/);

  const restored = edit('Kiểm tra cấu hình này', value);
  assert.equal(restored.topologyAmendment, undefined);
  assert.deepEqual(restored.files, original.files);
  assert.equal(edit('Đổi next-hop của route mặc định.\nconfig firewall policy', original).topologyAmendment, undefined);
});

test('a selected route remains the target of subsequent changes even when its prefix changed within the same edit', () => {
  const original = runLocalConversationTurn(dualFirewall, [], workspace, false)!;
  const question = runLocalConversationTurn('Đổi đích của route mặc định sang 198.18.1.0/24. Đổi next-hop của route mặc định sang 203.0.113.11.',
    [], workspace, false, original)!;
  const accepted = runLocalConversationTurn('FW-B', [], workspace, false, question)!;
  const design = readNetworkIntent(accepted.topology!);
  assert.deepEqual(design.staticRoutes?.map(({ host, destination, gateway }) => [host, destination, gateway]), [
    ['FW-A', '0.0.0.0/0', '203.0.113.1'], ['FW-B', '198.18.1.0/24', '203.0.113.11'],
  ]);
  assert.equal(accepted.topologyAmendment, undefined);
  assert.ok(accepted.files.some(file => file.name === 'devices/FW-B/service/FW-B-services.cli'), accepted.summary);
});

test('one topology turn changes a WAN route and its dependent policy before checking the final forwarding path', () => {
  const previous = runLocalConversationTurn(editableBranch, [], workspace, false)!;
  assert.ok(previous.files.some(file => file.name === serviceFile));
  const incomplete = runLocalConversationTurn('Đổi cổng ra của route mặc định trên FW-A sang port20', [], workspace, false, previous)!;
  assert.match(incomplete.summary, /Gateway phải là host khác trên subnet/);
  assert.equal(incomplete.topology, previous.topology);
  const edited = runLocalConversationTurn([
    'Đổi cổng ra của route mặc định trên FW-A sang port20', 'Cho route mặc định của FW-A đi qua 203.0.113.9',
    'Đổi cổng ra policy 77 trên FW-A sang port20', 'Policy 77 đổi máy chủ đích sang 198.18.1.21', 'Tắt NAT cho policy 77 trên FW-A',
  ].join('; '), [], workspace, false, previous)!;
  const exported = readBranchCli(edited.files.find(file => file.name === serviceFile)?.text ?? '');
  assert.equal(exported.get('router static')?.get('1')?.get('gateway'), '203.0.113.9');
  assert.equal(exported.get('router static')?.get('1')?.get('device'), '"port20"');
  assert.equal(exported.get('firewall policy')?.get('77')?.get('dstintf'), '"port20"');
  assert.equal(exported.get('firewall policy')?.get('77')?.get('nat'), 'disable');
  assert.equal(exported.get('firewall address')?.get('DST_P77')?.get('subnet'), '198.18.1.21 255.255.255.255');
  assert.equal(edited.files.find(file => file.name === '02-Cabling.md')?.text, previous.files.find(file => file.name === '02-Cabling.md')?.text);
  assert.deepEqual(readNetworkIntent(edited.topology!).nodes, readNetworkIntent(previous.topology!).nodes);

  const conflict = runLocalConversationTurn('Cho route mặc định đi qua 203.0.113.3 và đổi next-hop của route 1 sang 203.0.113.4', [], workspace, false, previous)!;
  assert.match(conflict.summary, /hai giá trị next-hop/);
  assert.equal(conflict.topology, previous.topology);
  assert.deepEqual(conflict.files, []);
});

test('DeepSeek topology amendments redact prior design and reject omitted, invented and unrecognized clauses', async () => {
  const evidence = [
    'Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3',
    'Policy 77 của FW-A đổi máy chủ đích sang 198.18.1.21',
    'Bổ sung trên FW-A cho phép DNS từ VLAN 20 tới 198.18.1.53 qua port19 NAT bật policy 81',
  ];
  const text = 'Nhờ bạn cập nhật bản nháp này theo các mục sau: ' + evidence.join('. ') + '. Giữ nguyên phần còn lại.';
  const message = { id: 'edit', role: 'user' as const, content: text, createdAt: 0 };
  const privateSource = editableBranch + '\nProject ZZZ-LOCAL-ONLY';
  const edited = readNetworkIntent(await interpretTopologyAmendment(privateSource, message, async (messages, context) => {
    assert.deepEqual(messages, [message]);
    assert.deepEqual(context, { topologyContext: { amendment: true } });
    assert.doesNotMatch(JSON.stringify(context), /ZZZ-LOCAL-ONLY|203\.0\.113\.10|198\.18\.1\.20/);
    return plan(evidence);
  }));
  const original = readNetworkIntent(privateSource);
  assert.deepEqual(edited.links, original.links);
  assert.deepEqual(edited.uplinks, original.uplinks);
  assert.equal(edited.staticRoutes?.[0].gateway, '203.0.113.3');
  assert.deepEqual(edited.egressPolicies?.map(({ id, destination }) => [id, destination]), [[77, '198.18.1.21/32'], [81, '198.18.1.53/32']]);
  await assert.rejects(() => interpretTopologyAmendment(privateSource, message, async () => plan(evidence.slice(0, 2))),
    /chưa được đối chiếu/);
  await assert.rejects(() => interpretTopologyAmendment(privateSource, message, async () => plan(evidence.map(s => s.replace('203.0.113.3', '203.0.113.4')))),
    /chưa khớp với cụm từ gốc/);
  await assert.rejects(() => interpretTopologyAmendment(privateSource, { ...message, content: text + ' Ngoài ra tắt syslog.' }, async () => plan(evidence)),
    /chưa được đối chiếu/);
  await assert.rejects(() => interpretTopologyAmendment(privateSource, { ...message, content: text + '\nconfig firewall policy\nend' },
    async () => assert.fail('raw CLI must stay local')), /giá trị cần sửa/);
});

test('one local branch order compiles tagged LAN, WAN, default route, multiple policies and scoped rollback', async () => {
  const result = await runAssistantDesignTurn({ ...turn([branch]), offline: true }, async () => assert.fail('fully specified branch should compile locally'));
  const delivery = result.progress.delivery;
  assert.ok(delivery?.topology, result.message);
  const intent = readNetworkIntent(delivery.topology);
  assert.deepEqual(intent.uplinks, [{ host: 'FW-A', port: 'port19', cidr: '203.0.113.2/29' }]);
  assert.deepEqual(intent.staticRoutes, [{ host: 'FW-A', id: 1, destination: '0.0.0.0/0', gateway: '203.0.113.1', port: 'port19' }]);
  assert.deepEqual(intent.egressPolicies?.map(({ id }) => id), [1, 100, 2]);
  const files = new Map(delivery.files.map(({ name, text }) => [name, text]));
  const firewalls = readBranchCli(files.get('devices/FW-A/02-interfaces.cli')!);
  assert.equal(firewalls.get('system interface')?.get('port19')?.get('ip'), '203.0.113.2 255.255.255.248');
  assert.match(files.get('devices/CORE-A/02-interfaces.cli')!, /interface Gi1\/0\/1[\s\S]*switchport trunk native vlan 90/);
  assert.match(files.get('devices/CORE-A/02-interfaces.cli')!, /Gi1\/0\/10[\s\S]*switchport access vlan 20/);
  assert.match(files.get('devices/FW-A/01-baseline.cli')!, /set hostname "FW-A"/);
  const cli = readBranchCli(files.get(serviceFile)!);
  assert.equal(cli.get('router static')?.get('1')?.get('gateway'), '203.0.113.1');
  assert.equal(cli.get('firewall policy')?.get('1')?.get('dstintf'), '"port19"');
  assert.equal(cli.get('firewall policy')?.get('1')?.get('nat'), 'enable');
  assert.equal(cli.get('firewall policy')?.get('100')?.get('service'), '"DNS"');
  assert.equal(cli.get('firewall policy')?.get('2')?.get('action'), 'deny');
  assert.equal(cli.get('firewall policy')?.get('2')?.get('nat'), undefined);
  assert.match(files.get('02-Cabling.md')!, /FW-A \| port19 \| 203\.0\.113\.2\/29 \| TBD \| TBD/);
  assert.match(files.get('devices/FW-A/service/07-Validation.md')!, /đích DST_P1 → port19 qua route 1/);
  assert.match(files.get('devices/FW-A/service/06-Rollback.md')!, /config firewall policy[\s\S]+delete 100[\s\S]+config router static[\s\S]+delete 1/);

  const amended = runLocalConversationTurn('Đổi gateway route 1 trên FW-A thành 203.0.113.3', [], workspace, false, delivery)!;
  const changed = readNetworkIntent(amended.topology!);
  assert.deepEqual({ ...intent, staticRoutes: changed.staticRoutes }, changed);
  assert.equal(changed.staticRoutes?.[0].gateway, '203.0.113.3');
  assert.equal(amended.files.find(item => item.name === 'devices/CORE-A/02-interfaces.cli')?.text, files.get('devices/CORE-A/02-interfaces.cli'));
  const held = runLocalConversationTurn('Đổi gateway route 1 trên FW-A thành 203.0.114.1', [], workspace, false, amended)!;
  assert.match(held.summary, /Gateway phải là host khác trên subnet/);
  assert.equal(held.topology, amended.topology);
  assert.deepEqual(held.files, []);
});

test('branch WAN withholds CLI on invalid scope, overlapping ports or an actual route choosing another uplink', async () => {
  const invalid = [
    [branch.replace('fw-a port19', 'fw-a port9'), /Cổng WAN.*đã dùng/],
    [branch.replace('203.0.113.2/29', '192.0.2.2/29'), /chồng lấn/],
    [branch.replace('203.0.113.1 cổng', '203.0.114.1 cổng'), /Gateway phải là host khác trên subnet/],
    [branch.replace('FG-201G FortiOS 7.6.7', 'FG-201G FortiOS 7.6.8'), /FortiGate vật lý FortiOS 7\.6\.7/],
    [branch + ' WAN FW-A port20 IP 203.0.113.10/29. Tuyến tĩnh 5 trên FW-A tới 198.18.1.20/32 qua 203.0.113.9 cổng port20.', /chọn route 5 qua port20/],
  ] as const;
  for (const [text, expected] of invalid) {
    const result = await runAssistantDesignTurn({ ...turn([text]), offline: true }, async () => assert.fail('invalid branch should stay local'));
    assert.match(result.message, expected);
    assert.deepEqual(result.progress.delivery?.files, []);
    assert.equal(result.progress.delivery?.topology, undefined);
  }
});

test('topology table WAN records and a route-only package use the same branch validator', () => {
  const table = assistantNetworkExample + '\nWAN FW-A port19 203.0.113.2/29\nRoute FW-A 10 0.0.0.0/0 203.0.113.1 port19';
  const result = runAssistantNetwork(table);
  assert.equal(result.ready, true, result.summary);
  const cli = readBranchCli(result.files.find(file => file.name === serviceFile)!.text);
  assert.equal(cli.get('router static')?.get('10')?.get('device'), '"port19"');
  assert.equal(cli.has('firewall policy'), false);
  const rule = runAssistantNetwork(table + '\nEgress FW-A 100 20 HTTPS 198.18.1.20/32 port19 accept on');
  assert.equal(rule.ready, true, rule.summary);
  assert.match(rule.files.find(file => file.name === serviceFile)!.text, /set nat enable/);
});

test('a WAN follow-up extends an existing topology without changing LAN and can be sent again safely', () => {
  const original = runLocalConversationTurn(assistantNetworkExample, [], workspace, false)!;
  const text = [
    'WAN FW-A port19 IP 203.0.113.2/29',
    'Default route on FW-A via 203.0.113.1 on port19',
    'On FW-A allow HTTPS from VLAN 20 to server 198.18.1.20 via port19 NAT disable',
  ].join('. ');
  const extended = runLocalConversationTurn(text, [], workspace, false, original)!;
  assert.match(extended.files.find(file => file.name === serviceFile)?.text ?? '', /set nat disable/);
  assert.equal(extended.files.find(file => file.name === 'devices/CORE-A/02-interfaces.cli')?.text,
    original.files.find(file => file.name === 'devices/CORE-A/02-interfaces.cli')?.text);
  const repeated = runLocalConversationTurn(text, [], workspace, false, extended)!;
  assert.equal(repeated.topology, extended.topology);
  assert.deepEqual(repeated.files, extended.files);
});

test('DeepSeek evidence for branch routing cannot change NAT, omit a policy or detach its next-hop', async () => {
  const text = preamble + 'Nhờ chuẩn bị lần lượt các phần sau. ' + branchClauses.join('. ') + '.';
  const exact = await runAssistantDesignTurn(turn([text]), async () => plan(branchClauses));
  assert.ok(exact.progress.delivery?.topology, exact.message);
  for (const [excerpts, expected] of [
    [branchClauses.map(clause => clause.replace('203.0.113.1 cổng', '203.0.113.3 cổng')), /chưa khớp với cụm từ gốc/],
    [branchClauses.map(clause => clause.replace('NAT tắt', 'NAT bật')), /chưa khớp với cụm từ gốc/],
    [branchClauses.filter(clause => !clause.includes('DNS')), /dữ kiện topology chưa được ánh xạ/],
  ] as const) {
    const held = await runAssistantDesignTurn(turn([text]), async () => plan(excerpts));
    assert.match(held.message, expected);
    assert.equal(held.progress.delivery, undefined);
  }
});

const branchSdwan = [
  'WAN FW-A port19 IP 203.0.113.2/29 gateway 203.0.113.1',
  'WAN fw-a PORT20 IP 198.18.1.2/29 gateway 198.18.1.1',
  'Trên FW-A dùng SD-WAN zone INTERNET, ưu tiên port19 rồi port20, ping 203.0.113.10 và 203.0.113.11, route mặc định',
  'Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.2.20 qua zone INTERNET NAT bật policy 77',
];

test('one short WAN gateway reply completes the SD-WAN, HA, LACP and VLAN design retained in chat', async () => {
  const chat = topologyThread();
  const clauses = branchSdwan.map(clause => clause.replace(' gateway 198.18.1.1', ''));
  const question = await chat(assistantNetworkHaLacpExample + ' ' + clauses.join('. ') + '.');
  assert.match(question.message, /Gateway WAN của FW-A port20 \(198\.18\.1\.2\/29\)/);
  assert.equal(question.progress.delivery, undefined);
  const wrong = await chat('198.18.2.1');
  assert.match(wrong.message, /gateway IPv4 là một host khác trong cùng subnet WAN/);
  const finished = await chat('198.18.1.1');
  const delivery = finished.progress.delivery;
  assert.ok(delivery?.topology, finished.message);
  const intent = readNetworkIntent(delivery.topology);
  assert.equal(intent.vlans.length, 21);
  assert.equal(intent.uplinks?.[1].gateway, '198.18.1.1');
  assert.equal(intent.sdwan?.[0].routeId, 1);
  assert.match(delivery.previewFiles?.find(file => file.name.endsWith('-services.cli'))!.text ?? '', /set priority-members 1 2[\s\S]*set sdwan-zone "INTERNET"[\s\S]*edit 77[\s\S]*set dstintf "INTERNET"/);
  assert.ok(delivery.files.every(file => !file.name.endsWith('-services.cli')));
});

test('hosted topology evidence grounds SD-WAN member order, probe addresses and actual policy egress', async () => {
  const text = preamble + 'Nhờ chuẩn bị theo mô tả dưới đây. ' + freeRequest + ' ' + branchSdwan.join('. ') + '.';
  const exactEvidence = [...otherEvidence, ...branchSdwan];
  const accepted = await runAssistantDesignTurn(turn([text]), async () => linkPlan([freeLink], exactEvidence));
  assert.ok(accepted.progress.delivery?.topology, accepted.message);
  const cli = accepted.progress.delivery?.files.find(file => file.name === serviceFile)?.text ?? '';
  assert.match(cli, /set interface "port19"[\s\S]*set interface "port20"[\s\S]*set priority-members 1 2[\s\S]*set dstintf "INTERNET"/);
  for (const supplied of [
    exactEvidence.filter(clause => !clause.includes('SD-WAN')),
    exactEvidence.map(clause => clause.replace('port19 rồi port20', 'port20 rồi port19')),
    exactEvidence.map(clause => clause.replace('203.0.113.11, route', '203.0.113.12, route')),
  ]) {
    const refused = await runAssistantDesignTurn(turn([text]), async () => linkPlan([freeLink], supplied));
    assert.match(refused.message, /chưa được ánh xạ|chưa khớp với cụm từ gốc/);
    assert.equal(refused.progress.delivery, undefined);
  }
});

const editableSdwanHa = assistantNetworkHaExample +
  '\nWAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1\nWAN FW-A 20 198.18.1.2/29 gateway 198.18.1.1' +
  '\nSD-WAN FW-A INTERNET port19,port20 203.0.113.10,203.0.113.11 70\nEgress FW-A 77 20 HTTPS 198.18.3.20/32 INTERNET accept on';

test('a single HA amendment changes both ISP addressing and the SD-WAN design in the requested order', () => {
  const original = runLocalConversationTurn(editableSdwanHa, [], workspace, false)!;
  const edit = [
    'Đổi IP và gateway WAN dự phòng trên FW-B sang 198.18.2.2/29 gateway 198.18.2.1',
    'Đặt 20 làm đường chính SD-WAN trên FW-B',
    'Đổi gateway WAN dự phòng thành 203.0.113.3',
    'Đổi đích ping SD-WAN trên FW-A thành 203.0.113.12 và 203.0.113.13',
    'Đổi tên zone SD-WAN thành EDGE-INET',
  ].join(', rồi ');
  const amended = runLocalConversationTurn(edit, [], workspace, false, original)!;
  assert.notEqual(amended.topology, original.topology, amended.summary);
  const before = readNetworkIntent(original.topology!), after = readNetworkIntent(amended.topology!);
  assert.deepEqual(after.links, before.links);
  assert.deepEqual(after.ha, before.ha);
  assert.deepEqual(after.uplinks?.map(({ cidr, gateway }) => [cidr, gateway]), [['203.0.113.2/29', '203.0.113.3'], ['198.18.2.2/29', '198.18.2.1']]);
  assert.deepEqual(after.sdwan, [{ host: 'FW-A', zone: 'EDGE-INET', members: ['port20','port19'], probes: ['203.0.113.12','203.0.113.13'], routeId: 70 }]);
  assert.deepEqual(after.egressPolicies, before.egressPolicies?.map(policy => ({ ...policy, port: 'EDGE-INET' })));
  const cli = amended.previewFiles?.find(file => file.name.endsWith('-services.cli'))?.text ?? '';
  assert.match(cli, /edit 1\s+set interface "port20"\s+set zone "EDGE-INET"\s+set gateway 198\.18\.2\.1[\s\S]*edit 2\s+set interface "port19"\s+set zone "EDGE-INET"\s+set gateway 203\.0\.113\.3/);
  assert.match(cli, /set sdwan-zone "EDGE-INET"[\s\S]*edit 77[\s\S]*set dstintf "EDGE-INET"/);
  assert.ok(amended.files.every(file => !file.name.endsWith('-services.cli')));
});

test('short replies bind WAN by host and port and keep a later valid probe answer when an earlier gateway fails', () => {
  const original = runLocalConversationTurn(editableSdwanHa, [], workspace, false)!;
  const edit = (text: string, prior: typeof original) => runLocalConversationTurn(text, [], workspace, false, JSON.parse(JSON.stringify(prior)))!;
  const question = edit('Đổi gateway WAN. Đổi đích ping SD-WAN.', original);
  assert.match(question.summary, /FW-A\/FW-B \/ port19, FW-A\/FW-B \/ port20/);
  assert.match(edit('FW-B', question).summary, /Câu trả lời chưa khớp/);
  const next = edit('FW-B / port20 nhé', question);
  assert.match(next.summary, /next-hop IPv4 mới cho WAN port20 trên FW-A\/FW-B/);
  const probes = edit('198.18.2.1', next);
  assert.match(probes.summary, /đích ping mới/);
  const retry = edit('203.0.113.12 và 203.0.113.13', probes);
  assert.match(retry.summary, /port20.*gateway cùng subnet[\s\S]*next-hop IPv4 mới cho WAN port20/);
  assert.equal(retry.topology, original.topology);
  assert.deepEqual(retry.files, []);
  assert.equal(retry.topologyAmendment?.question.kind, 'value');
  const complete = edit('Gateway 198.18.1.3', retry);
  assert.equal(complete.topologyAmendment, undefined, complete.summary);
  const intent = readNetworkIntent(complete.topology!);
  assert.deepEqual(intent.uplinks?.map(uplink => uplink.gateway), ['203.0.113.1','198.18.1.3']);
  assert.deepEqual(intent.sdwan?.[0].probes, ['203.0.113.12','203.0.113.13']);
});

test('contradictory or out-of-scope SD-WAN edits keep the previous design without releasing edited CLI', () => {
  const original = runLocalConversationTurn(editableSdwanHa, [], workspace, false)!;
  for (const [request, message] of [
    ['Đặt port21 làm đường chính SD-WAN', /dùng hai cổng port19 và port20/],
    ['Đổi tên zone SD-WAN thành lan', /trùng tên interface hoặc tên dành riêng/],
    ['Đổi đích ping SD-WAN thành 192.0.2.20', /ping health-check.*connected USERS qua USERS/],
    ['Đổi gateway WAN dự phòng thành 198.18.1.3. Đổi gateway WAN port20 thành 198.18.1.4.', /hai giá trị next-hop IPv4/],
    ['Đổi cổng ra policy 77 sang INTERNET. Đổi tên zone SD-WAN thành EDGE-INET.', /Policy 77.*cần zone SD-WAN/],
  ] as const) {
    const result = runLocalConversationTurn(request, [], workspace, false, original)!;
    assert.match(result.summary, message);
    assert.equal(result.topology, original.topology);
    assert.deepEqual(result.files, []);
    assert.equal(result.previewFiles, undefined);
  }
});

test('a hosted SD-WAN amendment grounds role and values without passing the previous topology to DeepSeek', async () => {
  const clauses = ['Đổi gateway WAN dự phòng trên FW-B sang 198.18.1.3', 'Đặt port20 làm đường chính SD-WAN trên FW-B'];
  const content = 'Nhờ bạn cập nhật bản nháp này theo các mục sau: ' + clauses.join('. ') + '.';
  const message = { id: 'sdwan-edit', role: 'user' as const, content, createdAt: 1 };
  const source = editableSdwanHa + '\nProject BRANCH-LOCAL-ONLY';
  const changed = readNetworkIntent(await interpretTopologyAmendment(source, message, async (messages, context) => {
    assert.deepEqual(messages, [message]);
    assert.deepEqual(context, { topologyContext: { amendment: true } });
    return plan(clauses.toReversed());
  }));
  assert.equal(changed.project, 'BRANCH-LOCAL-ONLY');
  assert.equal(changed.uplinks?.[1].gateway, '198.18.1.3');
  assert.deepEqual(changed.sdwan?.[0].members, ['port20','port19']);
  await assert.rejects(interpretTopologyAmendment(source, message, async () => plan(clauses.slice(0, 1))), /chưa được đối chiếu/);
  await assert.rejects(interpretTopologyAmendment(source, message, async () => plan(clauses.map(clause => clause.replace('dự phòng', 'chính')))), /chưa khớp với cụm từ gốc/);
});

const freeEgressEdits: AssistantEditQuotes[] = [
  { source: 'Để 198.18.1.3 làm gateway cho cổng port20 ở FW-B', action: 'Để', field: 'gateway', object: 'cổng port20', device: 'ở FW-B', value: '198.18.1.3' },
  { source: 'Ở FW-B, cho port20 làm đường chính trong SD-WAN', action: 'cho', field: 'làm đường chính', object: 'SD-WAN', device: 'Ở FW-B', value: 'port20' },
  { source: 'Với policy 77, đích đổi thành 198.18.3.21', action: 'đổi', field: 'đích', object: 'policy 77', value: '198.18.3.21' },
];
const quotedEditPlan = (edits: AssistantEditQuotes[], evidence: string[] = []): AssistantPlan => ({
  ...plan(evidence), topologyPlan: { edits, evidence },
});

test('one bounded retry extracts grounded edit components when the first planner quotes use an unrecognized word order', async () => {
  const plain = 'Đổi tên zone SD-WAN thành EDGE-INET';
  const content = [...freeEgressEdits.map(edit => edit.source), plain].join('. ') + '.';
  const message = { id: 'natural-edit', role: 'user' as const, content, createdAt: 0 };
  const seen: object[] = [];
  const edited = await interpretTopologyAmendment(editableSdwanHa + '\nProject PRIVATE-TOPOLOGY', message, async (messages, context) => {
    assert.deepEqual(messages, [message]);
    seen.push(context);
    if (seen.length === 1) return plan([...freeEgressEdits.map(edit => edit.source), plain]);
    return { ...quotedEditPlan(freeEgressEdits.toReversed(), [plain]), clarifications: ['Cần xác định cổng của WAN dự phòng.'] };
  });
  assert.deepEqual(seen, [{ topologyContext: { amendment: true } }, { topologyContext: { amendment: true, retryEvidence: true } }]);
  const active = readNetworkIntent(edited);
  assert.equal(active.project, 'PRIVATE-TOPOLOGY');
  assert.equal(active.uplinks?.[1].gateway, '198.18.1.3');
  assert.deepEqual(active.sdwan?.[0].members, ['port20', 'port19']);
  assert.deepEqual(active.egressPolicies?.[0], { host: 'FW-A', id: 77, sourceVlan: 20, service: 'HTTPS', destination: '198.18.3.21/32', port: 'EDGE-INET', action: 'accept', nat: true });
  assert.match(runAssistantNetwork(edited).previewFiles?.find(file => file.name.endsWith('-services.cli'))?.text ?? '',
    /set interface "port20"\s+set zone "EDGE-INET"\s+set gateway 198\.18\.1\.3[\s\S]*set dstintf "EDGE-INET"/);
});

test('an edit with no new value keeps the matched WAN and asks only for that value', async () => {
  const edit = { source: 'Ở FW-B, gateway của WAN dự phòng sửa giúp tôi', device: 'Ở FW-B', field: 'gateway', object: 'WAN dự phòng', action: 'sửa' };
  const message = { id: 'value-question', role: 'user' as const, content: edit.source, createdAt: 0 };
  let called = 0;
  await assert.rejects(() => interpretTopologyAmendment(editableSdwanHa, message, async () => {
    called++;
    return quotedEditPlan([edit]);
  }), /next-hop IPv4 mới cho WAN port20 trên FW-A\/FW-B/);
  assert.equal(called, 1, 'a real missing value is asked locally without re-planning');
});

test('grounded edit fields keep routing, NAT and service changes bound to the same existing firewall', async () => {
  const edits = [
    { source: 'Trên FW-A, next-hop của route mặc định đổi sang 203.0.113.3', action: 'đổi', field: 'next-hop', object: 'route mặc định', device: 'Trên FW-A', value: '203.0.113.3' },
    { source: 'Với policy 77 ở FW-A, tắt NAT', action: 'tắt', field: 'NAT', object: 'policy 77', device: 'ở FW-A' },
    { source: 'Đặt DNS làm dịch vụ của policy 77 trên FW-A', action: 'Đặt', field: 'dịch vụ', object: 'policy 77', device: 'trên FW-A', value: 'DNS' },
  ];
  const edited = readNetworkIntent(await interpretTopologyAmendment(editableBranch,
    { id: 'route-and-policy-edit', role: 'user', createdAt: 0, content: edits.map(edit => edit.source).join('. ') }, async () => quotedEditPlan(edits)));
  assert.equal(edited.staticRoutes?.[0].gateway, '203.0.113.3');
  assert.equal(edited.egressPolicies?.[0].nat, false);
  assert.equal(edited.egressPolicies?.[0].service, 'DNS');
  assert.equal(edited.egressPolicies?.[0].port, 'port19');
});

test('typed topology edits hold cross-clause values, negated changes, overlapping quotes and old values', async () => {
  const [gateway, priority, policy] = freeEgressEdits;
  const original = freeEgressEdits.map(edit => edit.source).join('. ');
  const old = { source: 'Gateway 198.18.1.1 của WAN dự phòng trên FW-B đổi', device: 'trên FW-B', field: 'Gateway', object: 'WAN dự phòng', action: 'đổi', value: '198.18.1.1' };
  const conditional = { ...priority, source: priority.source + ' nếu ISP 1 mất tín hiệu' };
  const cases: [string, AssistantPlan, RegExp][] = [
    [original, quotedEditPlan([{ ...gateway, value: policy.value }, priority, policy]), /chưa khớp với cụm từ gốc/],
    [original, quotedEditPlan([{ ...gateway, object: 'gateway cho cổng port20' }, priority, policy]), /lặp hoặc chồng/],
    [original, quotedEditPlan([gateway, priority]), /phần yêu cầu sửa chưa được đối chiếu/],
    [priority.source + '. Không ' + policy.source, quotedEditPlan([priority, policy]), /phần yêu cầu sửa chưa được đối chiếu/],
    [conditional.source, quotedEditPlan([conditional]), /dữ kiện hoặc điều kiện/],
    [old.source, quotedEditPlan([old]), /Chưa xác định được giá trị mới/],
    [`${priority.source}. ${priority.source}.`, quotedEditPlan([priority]), /lặp hoặc chồng/],
    [gateway.source, quotedEditPlan([gateway], [gateway.source]), /lặp hoặc chồng/],
  ];
  for (const [content, response, expected] of cases) {
    let calls = 0;
    await assert.rejects(() => interpretTopologyAmendment(editableSdwanHa, { id: 'held', role: 'user', content, createdAt: 0 },
      async () => { calls++; return response; }), expected);
    assert.ok(calls <= 2, 'unusable evidence retries at most once');
  }
});

test('an edit plan cannot be applied as a topology creation response or combined with topology link quotes', async () => {
  const newRequest = preamble + 'Nhờ chuẩn bị theo mô tả dưới đây. ' + freeRequest;
  const invalid = quotedEditPlan(freeEgressEdits, otherEvidence);
  assert.equal(readAssistantPlan({ ...invalid, topologyPlan: { ...invalid.topologyPlan, links: [freeLink] } }), undefined);
  const held = await runAssistantDesignTurn(turn([newRequest]), async () => invalid);
  assert.match(held.message, /Chưa đối chiếu được thiết bị và link/);
  assert.equal(held.progress.delivery, undefined);
});

const newBranchEgress = [
  { kind: 'wan', source: 'Cổng port19 trên FW-A dùng IP 203.0.113.2/29 cho WAN, gateway 203.0.113.1', device: 'trên FW-A',
    port: 'Cổng port19', address: 'IP 203.0.113.2/29', gateway: 'gateway 203.0.113.1' },
  { kind: 'wan', source: '198.18.1.2/29 làm IP của cổng port20 trên FW-A cho WAN, next-hop 198.18.1.1', device: 'trên FW-A',
    port: 'cổng port20', address: '198.18.1.2/29 làm IP', gateway: 'next-hop 198.18.1.1' },
  { kind: 'sdwan', source: 'Đường dự phòng là port20, port19 làm đường chính cho SD-WAN zone INTERNET trên FW-A. Dùng ping 203.0.113.10 và 203.0.113.11, default route 70',
    device: 'trên FW-A', zone: 'zone INTERNET', primary: 'port19 làm đường chính', backup: 'Đường dự phòng là port20', probes: 'ping 203.0.113.10 và 203.0.113.11', defaultRoute: 'default route 70' },
  { kind: 'route', source: 'Qua cổng port9 và next-hop 198.51.100.2, FW-A dùng route tĩnh 72 tới 198.18.200.0/24', device: 'FW-A',
    route: 'route tĩnh 72', port: 'Qua cổng port9', gateway: 'next-hop 198.51.100.2', destination: 'tới 198.18.200.0/24' },
  { kind: 'policy', source: 'Policy 77, HTTPS tới 198.18.3.20 được cho phép từ VLAN 20 trên FW-A qua zone INTERNET, bật NAT', device: 'trên FW-A',
    id: 'Policy 77', decision: 'cho phép', vlan: 'từ VLAN 20', service: 'HTTPS', destination: 'tới 198.18.3.20', port: 'qua zone INTERNET', nat: 'bật NAT' },
] as const satisfies readonly AssistantEgressQuotes[];

const creationText = (egress: readonly AssistantEgressQuotes[]) => preamble +
  [...otherEvidence, freeLink.source, ...egress.map(item => item.source)].join('. ') + '.';
const creationPlan = (egress: readonly AssistantEgressQuotes[]): AssistantPlan => ({ ...plan(otherEvidence),
  topologyPlan: { evidence: otherEvidence, links: [freeLink], egress: [...egress].reverse() } });

test('one hosted topology turn combines a free-form link, two WANs, named SD-WAN member roles, static route and scoped policy', async () => {
  const text = creationText(newBranchEgress);
  let calls = 0;
  const result = await runAssistantDesignTurn(turn([text]), async (_, context) => {
    calls++;
    if (calls === 1) return linkPlan([freeLink], [...otherEvidence, ...newBranchEgress.map(item => item.source)]);
    assert.equal((context as { topologyContext?: { retryEvidence?: boolean } }).topologyContext?.retryEvidence, true);
    return readAssistantPlan(creationPlan(newBranchEgress))!;
  });
  assert.equal(calls, 2);
  assert.ok(result.progress.delivery?.topology, result.message);
  const intent = readNetworkIntent(result.progress.delivery.topology);
  assert.deepEqual(intent.uplinks?.map(wan => wan.port), ['port19', 'port20']);
  assert.deepEqual(intent.sdwan?.[0].members, ['port19', 'port20']);
  assert.deepEqual(intent.staticRoutes, [{ host: 'FW-A', id: 72, destination: '198.18.200.0/24', gateway: '198.51.100.2', port: 'port9' }]);
  const cli = result.progress.delivery.files.find(file => file.name === serviceFile)?.text ?? '';
  assert.match(cli, /set interface "port19"[\s\S]*set interface "port20"[\s\S]*set sdwan-zone "INTERNET"[\s\S]*edit 72\s+set dst 198\.18\.200\.0 255\.255\.255\.0/);
  assert.match(cli, /edit 77[\s\S]*set dstintf "INTERNET"[\s\S]*set nat enable/);
  assert.match(result.progress.delivery.files.find(file => file.name === 'devices/CORE-A/02-interfaces.cli')?.text ?? '', /interface Gi1\/0\/1[\s\S]*switchport trunk allowed vlan 20,90/);
});

test('missing gateway and NAT in free-form topology are asked in turn and short answers finish the same draft locally', async () => {
  const [wanA, wanB, group, route, policy] = newBranchEgress;
  const egress: AssistantEgressQuotes[] = [wanA,
    { ...wanB, source: wanB.source.replace(', next-hop 198.18.1.1', ''), gateway: undefined },
    group, route, { ...policy, source: policy.source.replace(', bật NAT', ''), nat: undefined }];
  // Wire JSON omits optional properties that the user did not provide.
  const hosted = readAssistantPlan(JSON.parse(JSON.stringify(creationPlan(egress))))!;
  const chat = topologyThread();
  const started = await chat(creationText(egress), async () => hosted);
  assert.match(started.message, /Gateway WAN của FW-A port20/);
  const slot = await chat('198.18.1.1');
  assert.match(slot.message, /FW-A policy 77.*HTTPS.*Bật hay tắt NAT/);
  assert.equal(slot.progress.delivery, undefined);
  const done = await chat('tắt');
  assert.ok(done.progress.delivery?.topology, done.message);
  const intent = readNetworkIntent(done.progress.delivery.topology);
  assert.equal(intent.uplinks?.[1].gateway, '198.18.1.1');
  assert.equal(intent.egressPolicies?.[0].nat, false);
  assert.match(done.progress.delivery.files.find(file => file.name === serviceFile)?.text ?? '', /edit 77[\s\S]*set nat disable/);
});

test('creation quotes cannot swap address roles, guess a NAT setting, omit a condition or reuse a source', () => {
  const [wanA, wanB, group, route, policy] = newBranchEgress;
  const bind = (original: readonly AssistantEgressQuotes[], output: readonly AssistantEgressQuotes[] = original, suffix = '') =>
    () => groundedNetworkChat([creationText(original) + suffix], creationPlan(output).topologyPlan!);
  assert.throws(bind(newBranchEgress, [{ ...wanA, address: wanA.gateway, gateway: wanA.address }, wanB, group, route, policy]), /IP\/CIDR của cổng WAN/);
  assert.throws(bind(newBranchEgress, [wanA, wanB, { ...group, primary: group.backup, backup: group.primary }, route, policy]), /cổng chính SD-WAN/);
  const { nat: _, ...omittedNat } = policy;
  assert.throws(bind(newBranchEgress, [wanA, wanB, group, route, omittedNat]), /Còn dữ kiện hoặc điều kiện/);
  const conditioned = { ...policy, source: policy.source + ' trong giờ hành chính' };
  assert.throws(bind([wanA, wanB, group, route, conditioned]), /Còn dữ kiện hoặc điều kiện/);
  assert.throws(bind(newBranchEgress, newBranchEgress, ' Áp dụng chỉ khi ISP chính mất kết nối.'), /Còn dữ kiện hoặc điều kiện của topology/);
  assert.throws(bind(newBranchEgress, [...newBranchEgress, wanA]), /hai cách đọc cùng một khai báo/);
});
