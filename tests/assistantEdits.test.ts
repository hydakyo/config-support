import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAssistantWorkspacePatch, applyAssistantSwitchBatchPatch } from '../src/assistantPatch.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { emptySwitchBatch, evaluateBatchDevice } from '../src/switchFleet.ts';
import type { WorkspaceDraft } from '../src/draft.ts';

const forti: WorkspaceDraft = {
  project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'FW-A' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
};
const cisco = { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14', build: '', hostname: 'SW-1' };
const sw: WorkspaceDraft = { project: { ...forti.project, device: cisco }, values: {} };
const vlan = (vlanId: string, name: string, cidr = '') => ({ name, parent: 'port3', vlanId, alias: '', cidr });
const swVlan = (id: string, name: string) => ({ type: 'vlan' as const, id, name, portsA: '', portsB: '', lacp: '' });
const swPort = (portsA: string, vlanId: string) => ({ type: 'port' as const, id: '', name: '', portsA, portsB: '', lacp: '',
  membership: { mode: 'access' as const, vlanId, taggedIds: [], tagNative: false } });
const cli = (workspace: WorkspaceDraft) => evaluateWorkspace(workspace).result.previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli ?? '';

test('FortiGate follow-up updates one interface and appends another while preserving committed and wizard entries', () => {
  const previous: WorkspaceDraft = { project: { ...forti.project, vlans: [vlan('10', 'USERS')] },
    values: { 'fortigate-rows': [{ key: 2, row: { type: 'vlan', ...vlan('20', 'VOICE', '192.0.2.1/24') } }] } };
  const edits = { vlans: [vlan('20', 'VOICE', '192.0.2.2/24'), vlan('30', 'GUEST')] };
  const updated = applyAssistantWorkspacePatch(previous, edits);
  assert.equal(updated.rejected, false);
  assert.deepEqual(updated.workspace.project.vlans.map((row) => row.name), ['USERS', 'VOICE', 'GUEST']);
  assert.equal(updated.workspace.values['fortigate-rows'], undefined);
  assert.match(cli(updated.workspace), /edit "VOICE"[\s\S]*192\.0\.2\.2/);
  assert.match(cli(updated.workspace), /edit "GUEST"/);
  assert.deepEqual(applyAssistantWorkspacePatch(updated.workspace, edits).workspace.project.vlans, updated.workspace.project.vlans);
  assert.equal(previous.project.vlans.length, 1);
});

test('switch follow-up with fresh planner row indexes preserves editor keys and recompiles the right port', () => {
  const base: WorkspaceDraft = { ...sw, values: { 'switch-rows': [{ ...swVlan('10', 'OLD'), key: 6, membership: null },
    { ...swPort('1-2', '10'), key: 8 }] } };
  const change = { values: { 'switch-rows': [swVlan('20', 'VOICE'), swPort('1-2', '20'), swPort('3', '10')] } };
  const updated = applyAssistantWorkspacePatch(base, change);
  assert.equal(updated.rejected, false);
  assert.deepEqual((updated.workspace.values['switch-rows'] as { key: number }[]).map(({ key }) => key), [6, 8, 9, 10]);
  assert.match(cli(updated.workspace), /interface Gi1\/0\/1[\s\S]*?switchport access vlan 20/);
  assert.match(cli(updated.workspace), /interface Gi1\/0\/3[\s\S]*?switchport access vlan 10/);
  assert.deepEqual(applyAssistantWorkspacePatch(updated.workspace, change).workspace.values, updated.workspace.values);
});

test('native switch field edits preserve sibling VLANs and do not erase ports or rows on retry', () => {
  const first = applyAssistantWorkspacePatch(sw, { platform: { vlans: '10,DATA\n20,VOICE', ports: '1,access,10\n2,access,20' } });
  const next = applyAssistantWorkspacePatch(first.workspace, { platform: { vlans: '10,USERS\n30,GUEST', ports: '1,access,30' } });
  assert.equal(next.rejected, false);
  assert.equal(next.workspace.project.platform?.vlans, '10,USERS\n20,VOICE\n30,GUEST');
  assert.equal(next.workspace.project.platform?.ports, '1,access,30\n2,access,20');
  assert.match(cli(next.workspace), /interface Gi1\/0\/2[\s\S]*?switchport access vlan 20/);
});

test('ambiguous model change, unsupported fields and observation claims reject the whole turn', () => {
  for (const patch of [
    { device: { model: 'FG-200F', hostname: 'FW-B' } },
    { device: { hostname: 'NEW' }, baseline: { unsupported: 'yes' } },
    { profile: 'bad', physical: [{ port: 'port1', alias: 'WAN', cidr: '' }] },
  ]) {
    const result = applyAssistantWorkspacePatch(forti, patch);
    assert.equal(result.rejected, true);
    assert.equal(result.workspace, forti);
  }
  for (const patch of [
    { baseline: { ntpPrimary: '192.0.2.10' } }, { platform: { ssh: 'yes' } },
    { vlans: [vlan('30', 'WRONG-EDITOR')] }, { values: { 'routed-rows': [{ key: 1, kind: 'ethernet', port: '1',
      cidr: '', level: '', nameif: '', standby: '' }] } },
  ]) {
    const result = applyAssistantWorkspacePatch(sw, patch);
    assert.equal(result.rejected, true);
    assert.equal(result.workspace, sw);
  }
  const changed = applyAssistantWorkspacePatch(forti, { device: { model: 'FG-200F', version: '7.6.7', hardwareRevision: undefined } });
  assert.equal(changed.rejected, false);
  assert.equal(changed.workspace.project.device.hostname, '');
  assert.ok(changed.issues.some((issue) => issue.path === 'device.hostname'));
});

test('batch follow-up updates one template row and never adds devices on an invalid target', () => {
  const first = applyAssistantSwitchBatchPatch(emptySwitchBatch(), sw, { template: { name: 'Access', device: cisco,
    switchRows: [swVlan('10', 'DATA'), swPort('1-2', '10')] }, devices: [{ hostname: 'SW-2', managementCidr: '' }] });
  assert.equal(first.rejected, false);
  const next = applyAssistantSwitchBatchPatch(first.batch, sw, { template: { name: 'Access', switchRows: [swVlan('20', 'VOICE'), swPort('3', '20')] } });
  assert.equal(next.rejected, false);
  const rendered = evaluateBatchDevice(next.batch.templates[0]!, next.batch.devices[0]!).result.previewBlocks.map(({ cli }) => cli).join('\n');
  assert.match(rendered, /interface Gi1\/0\/1[\s\S]*?switchport access vlan 10/);
  assert.match(rendered, /interface Gi1\/0\/3[\s\S]*?switchport access vlan 20/);
  const invalid = applyAssistantSwitchBatchPatch(next.batch, sw, { template: { name: 'Access', device: { model: 'UNKNOWN' } },
    devices: [{ hostname: 'SW-99', managementCidr: '' }] });
  assert.equal(invalid.rejected, true);
  assert.equal(invalid.batch, next.batch);
});
