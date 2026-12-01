import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDevice } from '../src/catalog.ts';
import { applyAssistantSwitchBatchPatch, applyAssistantWorkspacePatch, assistantHasBlockingErrors, assistantHasReviewGates, buildAssistantContext } from '../src/assistantPatch.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { confirmBatchFactory, emptySwitchBatch, evaluateBatchDevice } from '../src/switchFleet.ts';
import { exportSwitchBatch } from '../src/switchFleetExport.ts';

const starting: WorkspaceDraft = {
  project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] },
  values: {},
};

test('assistant maps FortiGate 200F HA, LACP and VLAN into the existing deterministic renderer', () => {
  const applied = applyAssistantWorkspacePatch(starting, {
    device: { vendor: 'fortinet', model: 'FG-200F', version: '7.6.7', build: '3704', hostname: 'FW-A' },
    deployment: { kind: 'fortigate-ha', peerHostname: 'FW-B', groupName: 'DC-HA', groupId: '10',
      heartbeat1: 'ha', heartbeat2: 'port16', lacpSecondary: 'enable' },
    aggregates: [{ name: 'ABCXYZ', members: ['port1', 'port2'], mode: 'active', alias: '', cidr: '' }],
    vlans: [{ name: 'USERS', parent: 'ABCXYZ', vlanId: '20', alias: 'Users', cidr: '10.1.1.1/24' }],
  });
  assert.equal(applied.workspace.project.device.model, 'FG-200F');
  assert.equal(applied.workspace.project.deployment?.kind, 'fortigate-ha');
  assert.equal(applied.workspace.project.deployment?.heartbeat1, 'ha');
  assert.equal(applied.workspace.project.deployment?.heartbeat2, 'port16');
  assert.equal(applied.workspace.project.aggregates[0]?.name, 'ABCXYZ');
  assert.equal(applied.workspace.project.vlans[0]?.cidr, '10.1.1.1/24');

  const result = evaluateWorkspace(applied.workspace).result;
  const previews = new Map(result.previewBlocks.map(({ file, cli }) => [file, cli]));
  assert.match(previews.get('01-ha-node-a.md') ?? '', /set hostname "FW-A"/);
  assert.match(previews.get('02-ha-node-b.md') ?? '', /set hostname "FW-B"/);
  assert.match(previews.get('02-interfaces.cli') ?? '', /ABCXYZ/);
  assert.match(previews.get('02-interfaces.cli') ?? '', /10\.1\.1\.1 255\.255\.255\.0/);
  assert.equal(result.verifiedFortiPrimary, undefined);
  assert.ok(!result.files.some(({ name }) => name === '02-interfaces.cli'), 'shared network export remains gated on Primary verification');
  assert.ok(!assistantHasBlockingErrors(result.issues), 'pending operational review does not disable copy of valid previews');
  assert.ok(result.issues.some(({ pending }) => pending), 'Primary verification remains pending');
  assert.ok(assistantHasReviewGates(result.issues));
});

test('unsupported model and ports do not silently select the nearest catalog entry', () => {
  const model = applyAssistantWorkspacePatch(starting, { device: { vendor: 'fortinet', model: 'FG-200F', version: '9.9.9', build: '1' } });
  assert.equal(model.workspace.project.device.model, 'FG-201G');
  assert.ok(model.issues.some(({ path }) => path === 'device.model'));

  const device = findDevice({ vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704' });
  assert.ok(device);
  const context = buildAssistantContext(starting, emptySwitchBatch(), 'device', 'FortiGate 200F HA');
  const fortiCandidate = context.catalogCandidates.find((candidate) => candidate.model === 'FG-200F');
  assert.ok(fortiCandidate);
  const ha = fortiCandidate.releases.flatMap(({ topologies }) => topologies).find(({ kind }) => kind === 'fortigate-ha');
  assert.ok(ha?.fields.includes('heartbeat1'));
  assert.ok(ha?.fields.includes('peerHostname'));
  assert.ok(context.baselineFields.some(({ key }) => key === 'ntpPrimary'));
  assert.ok(new TextEncoder().encode(JSON.stringify(context)).length < 36 * 1024);

  const family = buildAssistantContext(starting, emptySwitchBatch(), 'device', 'Cisco C1000');
  assert.ok(family.modelHintsMatchedInCatalog.includes('C1000-24T-4G-L'));
  assert.equal(family.candidateListTruncated, true, 'an ambiguous product family must request an exact SKU');
  const exact = buildAssistantContext(starting, emptySwitchBatch(), 'device', 'Cisco Catalyst C1000-24T-4G-L');
  const c1000 = exact.catalogCandidates.find((candidate) => candidate.model === 'C1000-24T-4G-L');
  assert.ok(c1000?.ports.includes('Gi1/0/24'));
  assert.ok(c1000?.fieldDefinitions?.some(({ key }) => key === 'ports'));
});

test('assistant rejects line breaks inside a single identity field', () => {
  const applied = applyAssistantWorkspacePatch(starting, {
    device: { hostname: 'FW-A\nend\nconfig system global' },
  });
  assert.equal(applied.workspace.project.device.hostname, '');
  assert.ok(applied.issues.some(({ path }) => path === 'device.hostname'));
});

test('changing to another model clears incompatible platform and row data before applying the new design', () => {
  const prior = { ...starting, project: { ...starting.project,
    platform: { ports: 'port1-2,access,20' }, physical: [{ port: 'port1', alias: '', cidr: '192.0.2.1/24' }] } };
  const applied = applyAssistantWorkspacePatch(prior, {
    device: { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14', build: '', hostname: 'SW-01' },
  });
  assert.equal(applied.workspace.project.device.model, 'C1000-24T-4G-L');
  assert.equal(applied.workspace.project.platform, undefined);
  assert.deepEqual(applied.workspace.project.physical, []);
  assert.deepEqual(applied.workspace.values, {});
});

test('assistant creates a supported C1000 batch template, copyable CLI preview, and exportable reviewed ZIP', async () => {
  const batch = emptySwitchBatch();
  const result = applyAssistantSwitchBatchPatch(batch, starting, {
    name: 'C1000 Access',
    template: { name: 'Access-24', managementVlanId: '20',
      device: { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14', build: '' },
      platform: { vlans: '20,USERS', ports: '1-24,access,20' } },
    devices: [
      { hostname: 'SW-01', managementCidr: '10.20.0.11/24' },
      { hostname: 'SW-02', managementCidr: '10.20.0.12/24' },
    ],
  });
  assert.equal(result.batch.templates.length, 1);
  assert.equal(result.batch.devices.length, 2);
  assert.equal(result.batch.templates[0]?.workspace.project.device.model, 'C1000-24T-4G-L');
  assert.equal(result.batch.devices[1]?.hostname, 'SW-02');

  const preview = evaluateBatchDevice(result.batch.templates[0]!, result.batch.devices[0]!);
  assert.equal(preview.resolved.device.model, 'C1000-24T-4G-L');
  assert.ok(preview.result.previewBlocks.some(({ file, cli }) => file === '02-interfaces.cli' &&
    cli.includes('interface Gi1/0/1') && cli.includes('interface Gi1/0/24')),
    JSON.stringify({ files: preview.result.previewBlocks.map(({ file, cli }) => ({ file, cli })), issues: preview.result.issues }));
  assert.ok(preview.result.issues.some(({ path }) => path.includes('factoryReviewed') || path === 'platform.factoryReviewed'),
    'factory state stays a human confirmation step');
  assert.equal(preview.ready, false, 'the assistant must not confirm factory state');
  assert.ok(!assistantHasBlockingErrors(preview.result.issues), 'a pending factory confirmation does not disable preview copy');

  const template = result.batch.templates[0]!;
  const reviewed = { ...result.batch, devices: result.batch.devices.map((row) => confirmBatchFactory(template, row)) };
  assert.ok(evaluateBatchDevice(template, reviewed.devices[0]!).ready);
  const archive = await exportSwitchBatch(reviewed);
  assert.equal(String.fromCharCode(archive[0], archive[1]), 'PK');
});

test('assistant asks which template to use when a batch has several and the request omits it', () => {
  const device = { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14', build: '' };
  const first = applyAssistantSwitchBatchPatch(emptySwitchBatch(), starting, {
    template: { name: 'Access', device },
  });
  const second = applyAssistantSwitchBatchPatch(first.batch, starting, {
    template: { name: 'Management', device },
  });
  assert.equal(second.batch.templates.length, 2);
  const ambiguous = applyAssistantSwitchBatchPatch(second.batch, starting, {
    devices: [{ hostname: 'SW-01', managementCidr: '192.0.2.10/24' }],
  });
  assert.equal(ambiguous.batch.devices.length, 0);
  assert.ok(ambiguous.issues.some(({ message }) => message.includes('Nêu rõ tên mẫu')));
});
