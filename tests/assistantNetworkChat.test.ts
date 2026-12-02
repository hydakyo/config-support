import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantPlan } from '../src/assistantContract.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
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
    [branch.replace('FG-201G FortiOS 7.6.7', 'FG-201G FortiOS 7.6.8'), /FortiGate vật lý standalone FortiOS 7\.6\.7/],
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
