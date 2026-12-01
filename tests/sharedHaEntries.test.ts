import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDevice } from '../src/catalog.ts';
import { newDeployment } from '../src/deployment.ts';
import { generate } from '../src/generate.ts';
import { planLiveInterfaces } from '../src/liveInterfaceDesign.ts';
import type { ProjectInput } from '../src/model.ts';
import { sharedHaEntries } from '../src/sharedHaEntries.ts';

function project(vendor: ProjectInput['device']['vendor'], model: string, version: string, build: string): ProjectInput {
  return { device: { vendor, model, version, build, hostname: 'lab-fw' }, profile: 'standard',
    baseline: {}, physical: [], aggregates: [], vlans: [] };
}

test('physical FortiGate shares row IDs and pasted entries across HA without duplicating the original inputs', () => {
  const input = project('fortinet', 'FG-201G', '7.6.7', '3704');
  input.physical = [{ port: 'port9', alias: 'Original', cidr: '' }];
  const rows = [{ key: 8, row: { type: 'port', ports: 'port10', alias: 'Direct', cidr: '' } }];
  const table = 'Type\tPorts\tAlias\nport\tport11\tPasted';
  const values = { 'fortigate-rows': rows, 'fortigate-table': table, 'switch-rows': ['unrelated'] };
  const ha = { ...input, deployment: newDeployment('fortigate-ha') };
  const base = generate(ha);
  const shared = sharedHaEntries('standalone', 'fortigate-ha', base.device, values);
  assert.deepEqual(shared, { 'fortigate-rows': rows, 'fortigate-table': table });
  assert.ok(shared);
  const design = planLiveInterfaces(ha, base, shared);
  assert.deepEqual(design.project.physical.map(({ port }) => port), ['port9', 'port10', 'port11']);
  const returned = sharedHaEntries('fortigate-ha', 'standalone', base.device, shared);
  assert.ok(returned);
  assert.deepEqual(planLiveInterfaces(input, generate(input), returned).project.physical, design.project.physical);
  assert.equal(input.physical.length, 1);
  const incomplete = { 'fortigate-rows': [{ key: 14, row: { type: 'aggregate', name: 'lag-a', ports: '', mode: 'active', cidr: '', alias: '' } }] };
  assert.deepEqual(sharedHaEntries('standalone', 'fortigate-ha', base.device, incomplete), incomplete);
});

test('PAN-OS keeps partial rows editable and reevaluates HA port reservations against the destination', () => {
  const input = project('paloalto', 'PA-440', '11.1.16-h5', '');
  input.platform = { layer3: 'ethernet1/3 192.0.2.1/26 local' };
  const row = { kind: 'ethernet', key: 4, port: 'ethernet1/7', addressMode: 'static', cidr: '198.51.100.10/24', zone: 'service' };
  const values = { 'panos-rows': [row] };
  const ha = { ...input, deployment: newDeployment('panos-ha') };
  const base = generate(ha);
  const shared = sharedHaEntries('standalone', 'panos-ha', base.device, { ...values, 'switch-table': 'unrelated' });
  assert.deepEqual(shared, values);
  assert.ok(shared);
  const design = planLiveInterfaces(ha, base, shared);
  assert.equal(design.kind, 'panos');
  assert.match(design.panos.issues[0].message, /ethernet1\/7.*HA1 Backup/);
  const returned = sharedHaEntries('panos-ha', 'standalone', base.device, shared);
  assert.ok(returned);
  assert.equal(planLiveInterfaces(input, generate(input), returned).project.platform?.layer3,
    'ethernet1/3 192.0.2.1/26 local\nethernet1/7 198.51.100.10/24 service');
  const unfinished = { 'panos-rows': [{ ...row, cidr: '198.51.' }] };
  assert.deepEqual(sharedHaEntries('panos-ha', 'standalone', base.device, unfinished), unfinished);
});

test('only compatible topologies share editor overlays and FortiGate-VM uses its native interface arrays', () => {
  const vm = findDevice(project('fortinet', 'FG-VM64', '7.6.8', '3744').device);
  const legacy = findDevice(project('fortinet', 'FG-1800F', '7.6.6', '3652').device);
  const pa = findDevice(project('paloalto', 'PA-440', '11.1.16-h5', '').device);
  assert.ok(vm && legacy && pa);
  const unrelated = { 'fortigate-table': 'physical only', 'switch-rows': ['parked elsewhere'] };
  assert.deepEqual(sharedHaEntries('standalone', 'fortigate-ha', vm, unrelated), {});
  assert.deepEqual(sharedHaEntries('panos-ha', 'standalone', pa, {}), {});
  assert.equal(sharedHaEntries('standalone', 'fortigate-ha', legacy, unrelated), undefined);
  assert.equal(sharedHaEntries('standalone', 'fortigate-ha', pa, unrelated), undefined);
  assert.equal(sharedHaEntries('fortigate-ha', 'fortilink-managed', vm, unrelated), undefined);
});
