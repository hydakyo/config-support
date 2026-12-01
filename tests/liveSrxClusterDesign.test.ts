import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SrxClusterInput } from '../src/deployment.ts';
import { generate } from '../src/generate.ts';
import { invalidateLiveInterfaceReviews, planLiveInterfaces, resultWithLiveInterfaces } from '../src/liveInterfaceDesign.ts';
import { planLiveSrxCluster, type SrxClusterRow } from '../src/liveSrxClusterDesign.ts';
import type { DeviceCatalogEntry, ProjectInput } from '../src/model.ts';
import { srx } from '../src/platforms/srx.ts';
import { srxClusterFiles, srxClusterHardware, srxClusterPreparationCommands } from '../src/srxCluster.ts';

const setup: SrxClusterInput = {
  kind: 'srx-chassis-cluster', peerHostname: 'lab-ha-b', clusterId: '17', fabricPort: '2', managementA: '192.0.2.10/24',
  managementB: '192.0.2.11/24', priorityA: '200', priorityB: '100', ports: '', vlans: '',
};
const project = (device: DeviceCatalogEntry, deployment = setup): ProjectInput => ({
  device: { hostname: 'lab-ha-a', vendor: device.vendor, model: device.model, version: device.version, build: device.build },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [], deployment,
});
const reth = (id: string, membersA: string[], membersB: string[], cidr = ''): SrxClusterRow =>
  ({ key: 1, kind: 'reth', id, membersA, membersB, cidr });
const vlan: SrxClusterRow = { key: 2, kind: 'vlan', tag: '33', cidr: '198.51.100.1/24', parent: 'reth3' };
const network = (input: ProjectInput) => generate(input).previewBlocks.find((file) => file.file === srxClusterFiles.reth)?.cli;

test('an unfinished VLAN withdraws SRX network CLI without discarding physical preparation until members change', () => {
  const device = srx.devices[0];
  const input = project(device, { ...setup, prepared: true, fabricReviewed: true });
  const base = generate(input);
  const view = (rows: SrxClusterRow[]) => planLiveInterfaces(input, base, { 'srx-cluster-rows': rows });
  const group = reth('3', ['3'], ['4']);
  const original = view([group, vlan]);
  const pending = view([group, { ...vlan, tag: '' }]);
  assert.ok(resultWithLiveInterfaces(input, base, original).previewBlocks.some(({ file }) => file === srxClusterFiles.reth));
  assert.ok(!resultWithLiveInterfaces(input, base, pending).previewBlocks.some(({ file }) => file === srxClusterFiles.reth));
  const preserved = invalidateLiveInterfaceReviews(input, device, original, pending).deployment;
  assert.ok(preserved?.kind === setup.kind && preserved.prepared && !preserved.fabricReviewed);
  const changed = invalidateLiveInterfaceReviews(input, device, pending, view([reth('3', ['5'], ['4']), vlan])).deployment;
  assert.ok(changed?.kind === setup.kind && !changed.prepared);
});

test('guided SRX reth and VLAN rows resolve to each model’s native ports, wire map and CLI', () => {
  for (const device of srx.devices) {
    const base = project(device);
    const plan = planLiveSrxCluster(base, device, [vlan, reth('3', ['3', '5'], ['4', '3'])]);
    assert.deepEqual(plan.issues, []);
    assert.deepEqual(plan.sourceRows, { ports: { 1: 2 }, vlans: { 1: 1 } });
    const native = project(device, { ...setup, ports: 'reth3 3+5 4+3', vlans: 'reth3 33 198.51.100.1/24' });
    assert.equal(network(plan.project), network(native));
    assert.match(network(plan.project) ?? '', /reth3 redundant-ether-options lacp active/);
    assert.ok(network(plan.project)?.includes('set interfaces ge-' + srxClusterHardware(device).nodeBSlot + '/0/4 gigether-options redundant-parent reth3'));
    assert.deepEqual(generate(plan.project).srxRethLinks, generate(native).srxRethLinks);
    assert.deepEqual(generate(plan.project).srxClusterFactoryReview, generate(native).srxClusterFactoryReview);
    const resolved = plan.project.deployment!;
    assert.ok(resolved.kind === setup.kind && native.deployment?.kind === setup.kind);
    assert.deepEqual(srxClusterPreparationCommands(device, resolved), srxClusterPreparationCommands(device, native.deployment));
  }
});

test('SRX rows merge with raw text preserving line numbers for duplicates and subnet errors', () => {
  const device = srx.devices[0];
  const base = project(device, { ...setup, ports: '\r\nreth1 3 3 198.51.100.1/24\r\n' });
  const ok = planLiveSrxCluster(base, device, [reth('2', ['4'], ['4'], '203.0.113.1/24')]);
  assert.match(network(ok.project) ?? '', /reth1 unit 0.*\n[\s\S]*reth2 unit 0/);
  const clash = planLiveSrxCluster(base, device, [reth('2', ['4'], ['3'], '203.0.113.1/24')]);
  assert.equal(clash.sourceRows?.ports?.[3], 1);
  assert.equal(network(clash.project), undefined);
  assert.ok(generate(clash.project).issues.some((issue) => issue.path === 'deployment.ports' && issue.line === 3));
  const overlapping = planLiveSrxCluster(base, device, [reth('2', ['4'], ['4'], '198.51.100.2/24')]);
  assert.equal(network(overlapping.project), undefined);
  assert.deepEqual(planLiveSrxCluster(base, device, [reth('', [], [])]), { project: base, issues: [] });
});

test('SRX row compiler rejects incomplete, foreign and reserved selections or multiline cells', () => {
  const device = srx.devices.find((entry) => entry.model === 'SRX300')!;
  const base = project(device);
  for (const row of [reth('3', [], ['3']), reth('3', ['2'], ['3']), reth('3', ['0'], ['3']), reth('3', ['3'], ['1']),
    reth('3', ['4+5'], ['3']), reth('3', ['4-5'], ['3']), reth('3', ['3'], ['3'], '198.51.100.1/24\nreth4'),
    { ...vlan, tag: '' }, { ...vlan, parent: 'reth3+4' }]) {
    const plan = planLiveSrxCluster(base, device, [row]);
    assert.equal(plan.project, base);
    assert.deepEqual(plan.issues.map(({ line }) => line), [1]);
  }
  for (const target of [{ ...base.device, build: 'other' }, { ...base.device, hardwareRevision: 'other' }]) {
    const mismatched = { ...base, device: target };
    assert.equal(planLiveSrxCluster(mismatched, device, [vlan]).project, mismatched);
  }
});
