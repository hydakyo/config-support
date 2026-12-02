import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantPlan } from '../src/assistantContract.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { readNetworkIntent } from '../src/assistantNetworkInput.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';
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
