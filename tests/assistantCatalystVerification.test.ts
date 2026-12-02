import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAssistantNetwork } from '../src/assistantNetwork.ts';
import { prepareNetworkVerification } from '../src/assistantNetworkVerification.ts';
import { catalystBranchTopology, catalystBranchTranscript } from './fixtures/catalystBranchVerification.ts';

function planFor(host: 'CORE-A' | 'ACCESS-A', topology = catalystBranchTopology) {
  const compiled = runAssistantNetwork(topology);
  const plan = prepareNetworkVerification({ topology, files: compiled.files, previewFiles: compiled.previewFiles }, host);
  assert.ok(plan, compiled.summary);
  return plan;
}

test('Catalyst postcheck binds C1000, C9200 and C9300 and verifies LACP groups and SVI addresses', async () => {
  for (const host of ['CORE-A', 'ACCESS-A'] as const) {
    const plan = planFor(host);
    const transcript = catalystBranchTranscript(plan.commands, host);
    const report = await plan.verify(transcript);
    assert.ok(report.snapshot, report.error);
    assert.equal(report.snapshot.blocked, 0);
    assert.deepEqual(report.snapshot.changes, []);
    assert.match(report.summary, /2\/2 member bundled/);
    assert.match(report.summary, /đã khớp thiết kế/);
    const changedRole = await plan.verify(transcript.replace('SA bndl', 'SP bndl'));
    assert.ok(changedRole.snapshot, changedRole.error);
    assert.ok(changedRole.snapshot.blocked);
    assert.match(changedRole.summary, /Cần LACP active/);
  }
  const c9200 = planFor('CORE-A', catalystBranchTopology.replace('C9300-24T', 'C9200-24T'));
  const capture = catalystBranchTranscript(c9200.commands, 'CORE-A')
    .replaceAll('C9300-24T', 'C9200-24T').replaceAll('CAT9K_IOSXE', 'CAT9K_LITE_IOSXE');
  const report = await c9200.verify(capture);
  assert.ok(report.snapshot, report.error);
  assert.equal(report.snapshot.blocked, 0);
  assert.match(report.summary, /C9200-24T 17\.15\.6/);
});

test('repairs access and allowed VLANs on the logical Port-channel, then rolls back to the observed constraints', async () => {
  const plan = planFor('ACCESS-A');
  const report = await plan.verify(catalystBranchTranscript(plan.commands, 'ACCESS-A', { access: '30', allowed: '20,90' }));
  assert.ok(report.snapshot, report.error);
  assert.equal(report.snapshot.blocked, 0);
  assert.deepEqual(report.snapshot.changes, [{ port: 'Gi1/0/1', field: 'access', before: '30' }, { port: 'Port-channel5', field: 'allowed', before: '20,90' }]);
  const result = await plan.repair(report.snapshot);
  const [apply, rollback] = result.files;
  assert.equal(apply.text, 'configure terminal\ninterface Gi1/0/1\n switchport access vlan 20\n exit\ninterface Port-channel5\n switchport trunk allowed vlan 20,90,99\n exit\nend\n');
  assert.equal(rollback.text, 'configure terminal\ninterface Port-channel5\n switchport trunk allowed vlan 20,90\n exit\ninterface Gi1/0/1\n switchport access vlan 30\n exit\nend\n');
  await assert.rejects(planFor('ACCESS-A', catalystBranchTopology.replace('VLAN 20 USERS', 'VLAN 20 STAFF')).repair(report.snapshot), /bản thiết kế/);
  const core = planFor('CORE-A');
  const before = await core.verify(catalystBranchTranscript(core.commands, 'CORE-A', { allowed: 'ALL' }));
  assert.ok(before.snapshot, before.error);
  const restore = (await core.repair(before.snapshot)).files[1].text;
  assert.match(restore, /interface Port-channel1\n switchport trunk allowed vlan all/);
});

test('rejects mixed consoles and catches unsafe management removal, member inconsistencies and native drift', async () => {
  const plan = planFor('ACCESS-A');
  const clean = catalystBranchTranscript(plan.commands);
  assert.match((await plan.verify(clean.replace('ACCESS-A# show vlan brief', 'CORE-A# show vlan brief'))).error ?? '', /nguyên nhóm lệnh/);
  assert.match((await plan.verify(clean.replaceAll('15.2(7)E14', '15.2(7)E13'))).error ?? '', /Thiết kế cần/);
  for (const [options, reason] of [
    [{ allowed: 'all', protectedSvi: true }, /SVI IPv4/],
    [{ allowed: '20,90', memberAllowed: '20,99' }, /Allowed VLAN/],
    [{ allowed: '20,90', memberAllowed: '20,90,99' }, /giữa member và Port-channel5/],
    [{ native: '99' }, /Native VLAN/],
  ] as const) {
    const result = await plan.verify(catalystBranchTranscript(plan.commands, 'ACCESS-A', options));
    assert.ok(result.snapshot, result.error);
    assert.match(result.summary, reason);
    await assert.rejects(plan.repair(result.snapshot), /Cần rà/);
  }
});
