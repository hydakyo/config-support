import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { readAssistantBatchRange } from '../src/assistantBatchIntent.ts';
import type { AssistantPlan } from '../src/assistantContract.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { runLocalConversationTurn } from '../src/assistantWorkOrder.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { confirmBatchFactory, emptySwitchBatch, evaluateBatchDevice } from '../src/switchFleet.ts';
import { exportSwitchBatch } from '../src/switchFleetExport.ts';

const workspace: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const order = 'Tạo 100 switch C1000-24T-4G-L 15.2(7)E14, hostname ACC-001 đến ACC-100, IP quản trị 192.0.2.11/24 đến 192.0.2.110/24, VLAN quản trị 99, VLAN 99 MGMT, VLAN 20 USERS, cổng 1-24 access VLAN 20.';
const turn = (...turns: string[]) => ({ text: turns.at(-1)!, turns, requestMessages: turns.map((content, i) => ({ id: 'r' + i, role: 'user' as const, content, createdAt: i })),
  workspace, batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: false }, localOnly: false, offline: false, hold: 'r0' });
const offline = async () => assert.fail('a complete canonical batch must work without a provider');

test('chat builds all 100 switches in order, previews correct management addresses, and exports the reviewed batch', async () => {
  const input = { ...turn(order), offline: true };
  const result = await runAssistantDesignTurn(input, offline);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.target, 'switch-batch');
  assert.equal(result.batch.devices.length, 100);
  const template = result.batch.templates[0];
  assert.equal(template.managementVlanId, '99');
  assert.equal(template.workspace.project.device.hostname, '');
  for (const [index, row] of result.batch.devices.entries()) {
    assert.equal(row.hostname, 'ACC-' + String(index + 1).padStart(3, '0'));
    assert.equal(row.managementCidr, `192.0.2.${11 + index}/24`);
  }
  const first = evaluateBatchDevice(template, result.batch.devices[0]);
  const last = evaluateBatchDevice(template, result.batch.devices[99]);
  assert.equal(first.status, 'pending');
  const cli = first.result.previewBlocks.find(block => block.file === '02-interfaces.cli')!.cli;
  assert.match(cli, /interface Gi1\/0\/1\s+switchport\s+switchport access vlan 20\s+switchport mode access/);
  assert.match(cli, /interface Vlan99\s+ip address 192\.0\.2\.11 255\.255\.255\.0/);
  assert.match(last.result.previewBlocks.find(block => block.file === '02-interfaces.cli')!.cli, /ip address 192\.0\.2\.110 255\.255\.255\.0/);
  await assert.rejects(exportSwitchBatch(result.batch), /100 switch/);
  const ready = { ...result.batch, devices: result.batch.devices.map(row => confirmBatchFactory(template, row)) };
  const retry = await runAssistantDesignTurn({ ...input, batch: ready, target: 'switch-batch' }, offline);
  assert.equal(retry.batch.devices.length, 100, retry.message);
  assert.deepEqual(retry.batch.devices.map(row => row.id), ready.devices.map(row => row.id));
  assert.deepEqual(retry.batch.devices.map(row => row.reviews), ready.devices.map(row => row.reviews));
  const files = unzipSync(await exportSwitchBatch(retry.batch));
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  assert.equal(manifest.devices.length, 100);
  assert.equal(manifest.devices[99].managementCidr, '192.0.2.110/24');
  assert.match(strFromU8(files['devices/ACC-001/02-interfaces.cli']), /ip address 192\.0\.2\.11 255\.255\.255\.0/);
  assert.match(strFromU8(files['devices/ACC-100/02-interfaces.cli']), /ip address 192\.0\.2\.110 255\.255\.255\.0/);
});

test('hosted template fallback uses the validated allocation and checks explicit port memberships', async () => {
  const input = turn(order + ' Vui lòng trình bày cấu hình dùng chung theo mục đích khu vực người dùng.');
  const proposed: AssistantPlan = { message: 'Đã lập mẫu.', assumptions: [], clarifications: [], workspacePatch: {},
    switchBatchPatch: { template: { managementVlanId: '20', switchRows: [
      { type: 'vlan', id: '99', name: 'MGMT', portsA: '', portsB: '', lacp: '' },
      { type: 'vlan', id: '20', name: 'USERS', portsA: '', portsB: '', lacp: '' },
      { type: 'port', id: '', name: '', portsA: '1-24', portsB: '', lacp: '', membership: { mode: 'access', vlanId: '20', taggedIds: [], tagNative: false } },
    ] }, devices: [{ hostname: 'ACC-001', managementCidr: '192.0.2.110/24' }, { hostname: 'ACC-100', managementCidr: '192.0.2.11/24' }] } };
  const result = await runAssistantDesignTurn(input, async (_messages, context) => {
    assert.equal(context.batchAllocation?.count, 100);
    assert.equal(context.batchAllocation?.managementVlanId, '99');
    return proposed;
  });
  assert.equal(result.batch.devices.length, 100, result.message);
  assert.equal(result.batch.templates[0].managementVlanId, '99');
  assert.equal(result.batch.devices[0].managementCidr, '192.0.2.11/24');
  assert.equal(result.batch.devices.at(-1)?.managementCidr, '192.0.2.110/24');
  proposed.switchBatchPatch!.template!.switchRows![2].membership!.vlanId = '99';
  const rejected = await runAssistantDesignTurn(input, async () => proposed);
  assert.equal(rejected.batch, input.batch);
  assert.match(rejected.message, /chưa khớp cổng 1-24 và VLAN 20/);
});

test('batch allocations skip only explicit exclusions and hold inconsistent host counts or IP subnets', async () => {
  const rows = readAssistantBatchRange(['Tạo 3 switch, hostname LAB-01-LAB-03, IP quản trị từ 192.0.2.10/24 đến .13, loại trừ IP 192.0.2.11, VLAN quản trị 99.']);
  assert.deepEqual(rows?.devices.map(row => row.managementCidr), ['192.0.2.10/24', '192.0.2.12/24', '192.0.2.13/24']);
  for (const [text, error] of [
    [order.replace('100 switch', '99 switch'), /dải hostname có 100/i],
    [order.replace('192.0.2.110/24', '192.0.2.109/24'), /99 địa chỉ cho 100/],
    [order.replace('192.0.2.110/24', '192.0.3.110/24'), /cùng subnet/],
    [order.replace('VLAN quản trị 99, ', ''), /VLAN quản trị nào/],
  ] as const) {
    const input = turn(text);
    const result = await runAssistantDesignTurn(input, offline);
    assert.match(result.message, error);
    assert.equal(result.batch, input.batch);
  }
  const sparse = turn('Tạo 3 switch C1000-24T-4G-L 15.2(7)E14, SW-01 và SW-02.');
  const result = await runAssistantDesignTurn(sparse, async () => ({ message: 'Đã nhận mẫu.', assumptions: [], clarifications: [], workspacePatch: {},
    switchBatchPatch: { devices: [{ hostname: 'SW-01', managementCidr: '' }, { hostname: 'SW-02', managementCidr: '' }] } }));
  assert.match(result.message, /3 switch.*2 hostname/);
  assert.equal(result.batch, sparse.batch);
});

test('a terse management VLAN reply resumes the fleet and one clause can give the VLAN ID and name', async () => {
  const text = order.replace('VLAN quản trị 99, ', '');
  const pending = await runAssistantDesignTurn(turn(text), offline);
  const resumed = await runAssistantDesignTurn({ ...turn(text, '99'), lastQuestion: pending.message }, offline);
  assert.equal(resumed.batch.templates[0]?.managementVlanId, '99', resumed.message);
  assert.equal(resumed.batch.devices.length, 100);
  const combined = 'Thiết bị mới, ' + order.replace('VLAN quản trị 99, VLAN 99 MGMT', 'VLAN quản trị 99 tên MGMT');
  assert.equal(runLocalConversationTurn(combined, [], workspace, false), undefined);
  const single = await runAssistantDesignTurn(turn(combined), offline);
  assert.equal(single.batch.templates[0]?.managementVlanId, '99', single.message);
  assert.equal(single.batch.devices.length, 100);
});
