import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantPlan } from '../src/assistantContract.ts';
import { interpretTopologyAmendment, runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { runAssistantNetwork } from '../src/assistantNetwork.ts';
import { assistantNetworkExample, readNetworkIntent } from '../src/assistantNetworkInput.ts';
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
