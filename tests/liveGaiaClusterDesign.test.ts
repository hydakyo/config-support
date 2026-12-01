import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GaiaClusterInput } from '../src/deployment.ts';
import { gaiaClusterPlan } from '../src/gaiaCluster.ts';
import { generate } from '../src/generate.ts';
import { planLiveGaiaCluster, type GaiaClusterRow } from '../src/liveGaiaClusterDesign.ts';
import type { ProjectInput } from '../src/model.ts';
import { gaia } from '../src/platforms/gaia.ts';

const settings: GaiaClusterInput = { kind: 'gaia-clusterxl', clusterName: 'lab-cluster', peerHostname: 'lab-ha-b',
  managementA: '192.0.2.201/29', managementB: '192.0.2.202/29', syncPort: 'eth8', syncAddressA: '198.51.100.9/30',
  syncAddressB: '', mainInterface: 'bond10.20', failback: 'active-up', ports: 'eth1 192.0.2.9/29 192.0.2.10 192.0.2.11\r\n', lags: '', vlans: '' };
const project = (model: string): ProjectInput => ({ device: { hostname: 'lab-ha-a', vendor: 'checkpoint', model, version: 'R82', build: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [], deployment: settings });
const blank = { cidr: '', peer: '', vip: '' };
const bond = { ...blank, key: 1, kind: 'aggregate', id: '10', members: ['eth2', 'eth3'] } as const;
const vlan = { key: 0, kind: 'vlan', parent: 'bond10', tag: '20', cidr: '203.0.113.9/29', peer: '203.0.113.10', vip: '203.0.113.11' } as const;
const physical = { key: 4, kind: 'ethernet', port: 'eth4', cidr: '203.0.113.25/29', peer: '203.0.113.26', vip: '203.0.113.27' } as const;
const rows: GaiaClusterRow[] = [vlan, { ...bond, members: [...bond.members] }, physical];

test('ClusterXL guided rows match native network and activation CLI, wiring and VIP on all supported Quantum models', () => {
  for (const device of gaia.devices) {
    const input = project(device.model);
    const live = planLiveGaiaCluster(input, device, rows);
    assert.deepEqual(live.issues, []);
    assert.deepEqual(live.sourceRows, { ports: { 2: 3 }, lags: { 1: 2 }, vlans: { 1: 1 } });
    const native = { ...settings, ports: settings.ports + 'eth4 203.0.113.25/29 203.0.113.26 203.0.113.27',
      lags: '10 eth2+eth3', vlans: 'bond10 20 203.0.113.9/29 203.0.113.10 203.0.113.11' };
    const reference = generate({ ...input, deployment: native });
    const actual = generate(live.project);
    assert.deepEqual(actual.previewBlocks, reference.previewBlocks);
    assert.deepEqual(actual.files, reference.files);
    assert.equal(actual.previewBlocks.filter(({ file }) => /cluster-(?:network-[ab]|activate)\.cli$/.test(file)).length, 3);
    const plan = gaiaClusterPlan(live.project, live.project.deployment as GaiaClusterInput, device);
    assert.deepEqual(plan.issues, []);
    assert.equal(plan.main?.vip, vlan.vip);
    assert.equal(plan.main?.links.length, 4);
    assert.equal(input.deployment, settings);
  }
});

test('A partial address triplet or a member containing a range cannot become a native row', () => {
  const device = gaia.devices[0];
  const input = project(device.model);
  const unsafe = [{ ...vlan, vip: '' }, { ...vlan, cidr: '203.0.113.9/29\neth3' },
    { ...bond, members: ['eth2-4', 'eth5'] }, { ...bond, members: ['eth2', settings.syncPort] }];
  for (const row of unsafe) {
    const result = planLiveGaiaCluster(input, device, [physical, row]);
    assert.equal(result.issues[0]?.line, 2);
    assert.equal(result.project, input);
  }
  const noOp = planLiveGaiaCluster(input, device, [{ ...blank, key: 0, kind: 'ethernet', port: '' }]);
  assert.equal(noOp.project, input);
  assert.deepEqual(noOp.issues, []);
});

test('Conflicts between legacy and guided ClusterXL rows map back to the guided row and withdraw network CLI', () => {
  const device = gaia.devices[0];
  const input = project(device.model);
  const live = planLiveGaiaCluster(input, device, [vlan, { ...physical, port: 'eth1' }]);
  const result = generate(live.project);
  const issue = result.issues.find(({ path, line }) => path === 'deployment.ports' && line === 2);
  assert.ok(issue);
  assert.equal(live.sourceRows?.ports?.[issue.line!], 2);
  assert.ok(result.previewBlocks.every(({ file }) => !/cluster-(?:network-[ab]|activate)\.cli$/.test(file)));
  assert.ok(result.previewBlocks.some(({ file }) => file === '01-gaia-cluster-baseline-a.cli'));
  const invalidRaw = { ...input, deployment: { ...settings, vlans: 'bad\r' } };
  assert.match(planLiveGaiaCluster(invalidRaw, device, [vlan]).issues[0].message, /xuống dòng/);
  assert.deepEqual(planLiveGaiaCluster(input, { ...device, build: 'wrong' }, rows), { project: input, issues: [] });
});
