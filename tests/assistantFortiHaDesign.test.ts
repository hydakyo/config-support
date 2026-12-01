import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';
import type { WorkspaceDraft } from '../src/draft.ts';

const request = 'Cấu hình FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, với cấu hình baseline, port wan là 1 và 2 port HA là HA và 16, LACP tên TO-CORE 2 member port 3-4 trong TO-CORE có 6 vlan 10 VLAN10, 20 VLAN20, 30 VLAN30, 40 VLAN40, 50 VLAN50, 60 VLAN60. với ip range mỗi vlan ví dụ 10 là 192.168.10.1/24 tương tự với các vlan 20-60';
const answer = 'Node B FW-LAB-B, group name FG-LAB, group ID 17, LACP active, LACP secondary disable, giữ nguyên WAN';
const start: WorkspaceDraft = {
  project: {
    device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
    baseline: {}, profile: 'standard', physical: [], aggregates: [], vlans: []
  }, values: {}
};
function run(turns: string[], offline = false, workspace = start, bound = false) {
  return runAssistantDesignTurn({
    workspace, batch: emptySwitchBatch(), target: 'device', progress: { deviceIdentified: bound }, localOnly: false, hold: 'start', offline,
    text: turns.at(-1)!, turns, requestMessages: turns.map((content, i) => ({ id: String(i), role: 'user', createdAt: 0, content }))
  },
    async () => { throw Error('provider invoked'); });
}

test('compound FortiGate design keeps the six named VLANs, numbered ports and node identity across clarification', async () => {
  const first = await run([request]);
  assert.equal(first.progress.pendingFrom, 'start');
  for (const item of ['port1', 'port2', 'port16', 'TO-CORE', 'VLAN60', '192.168.60.1/24', 'node B', 'group ID', 'LACP', 'WAN']) assert.ok(first.message.toLowerCase().includes(item.toLowerCase()), first.message);
  assert.equal(first.workspace, start);
  const completed = await run([request, answer]);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  const project = completed.workspace.project;
  assert.equal(project.device.hostname, 'FW-LAB');
  assert.equal(project.deployment?.kind, 'fortigate-ha');
  assert.deepEqual(project.physical, []);
  const result = evaluateWorkspace(completed.workspace).result;
  const previews = new Map(result.previewBlocks.map(b => [b.file, b.cli]));
  assert.match(previews.get('02-ha-node-b.md') ?? '', /set hostname "FW-LAB-B"/);
  const nodeA = previews.get('01-ha-node-a.md') ?? '';
  assert.match(nodeA, /set hbdev "ha" \d+ "port16" \d+/);
  assert.doesNotMatch(nodeA, /"port15"|^\s*set password\s+\S+/m);
  const cli = previews.get('02-interfaces.cli') ?? '';
  assert.match(cli, /set member "port3" "port4"/);
  assert.match(cli, /set lacp-ha-secondary disable/);
  for (const id of [10, 20, 30, 40, 50, 60]) {
    assert.deepEqual(project.vlans.find(v => v.vlanId === String(id)), { name: 'VLAN' + id, vlanId: String(id), parent: 'TO-CORE', cidr: '192.168.' + id + '.1/24', alias: '' });
    assert.ok(cli.includes('set ip 192.168.' + id + '.1 255.255.255.0'));
  }
  assert.ok(!result.files.some(f => f.name === '02-interfaces.cli'));
});

test('compound FortiGate parser does not drop another requested feature, assume gateway addressing, or share HA and data ports', async () => {
  await assert.rejects(run([request + ', chỉnh policy dịch vụ kế toán']), /provider invoked/);
  const conflict = await run([request.replace('port wan là 1 và 2', 'port wan là 1 và 16')]);
  assert.equal(conflict.progress.pendingFrom, 'start'); assert.match(conflict.message, /port16/);
  const ambiguous = await run([request.replace('192.168.10.1/24', '10.10.10.1/24')]);
  assert.equal(ambiguous.progress.pendingFrom, 'start'); assert.match(ambiguous.message, /CIDR/);
  const conflictCount = await run([request.replace('6 vlan', '5 vlan')]);
  assert.equal(conflictCount.progress.pendingFrom, 'start'); assert.match(conflictCount.message, /VLAN/);
});


test('unbound HA requests start clean while scoped edits preserve WAN state and baseline', async () => {
  const saved: WorkspaceDraft = structuredClone(start);
  saved.project.device.hostname = 'FW-LAB';
  saved.project.baseline.idleMinutes = '19';
  saved.project.physical = [{ port: 'port1', cidr: '192.0.2.14/28', alias: 'ISP-A' }];
  saved.project.aggregates = [{ name:'TO-CORE', members:['port3','port4'], alias:'Core uplink', cidr:'', mode:'active' }];
  saved.project.vlans = [{ name:'VLAN20', vlanId:'20', parent:'TO-CORE', alias:'Existing label', cidr:'192.168.20.9/24' }];
  saved.project.deployment = {
    kind: 'fortigate-ha', peerHostname: 'FW-LAB-B', groupId: '17', groupName: 'FG-LAB',
    sessionPickup: false, wanPort: 'port1', lanPort: '', priorityA: '210', priorityB: '100'
  };
  const fresh = await run([request, answer], false, saved);
  assert.equal(fresh.progress.pendingFrom, undefined, fresh.message);
  assert.deepEqual(fresh.workspace.project.physical, []);
  assert.deepEqual(fresh.workspace.project.baseline, {});
  assert.equal(fresh.workspace.project.deployment?.kind === 'fortigate-ha' && fresh.workspace.project.deployment.wanPort, '');
  const edit = await run([request, answer], false, saved, true);
  assert.equal(edit.progress.pendingFrom, undefined, edit.message);
  assert.deepEqual(edit.workspace.project.physical, saved.project.physical);
  assert.deepEqual(edit.workspace.project.baseline, saved.project.baseline);
  assert.equal(edit.workspace.project.aggregates[0].alias, 'Core uplink');
  assert.equal(edit.workspace.project.vlans.find(v => v.name === 'VLAN20')?.alias, 'Existing label');
  assert.ok(edit.workspace.project.deployment?.kind === 'fortigate-ha');
  assert.equal(edit.workspace.project.deployment.wanPort, 'port1');
  assert.match(edit.message, /priority A\/B 210\/100, session pickup tắt/);
});

test('static WAN CIDRs survive clarification; another VLAN IP cannot hide a duplicate WAN assignment', async () => {
  const staticAnswer = answer.replace('giữ nguyên WAN', 'port1 192.0.2.2/30, port2 198.51.100.2/30');
  const completed = await run([request, staticAnswer], true);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  assert.deepEqual(completed.workspace.project.physical.map(p => [p.port, p.cidr]), [['port1', '192.0.2.2/30'], ['port2', '198.51.100.2/30']]);
  const duplicate = await run([request, staticAnswer + ', port1 192.0.2.6/30, VLAN 10 IP 192.168.10.1/24']);
  assert.equal(duplicate.progress.pendingFrom, 'start');
  assert.match(duplicate.message, /CIDR WAN trùng/);
});
