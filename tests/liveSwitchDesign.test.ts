import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devices } from '../src/catalog.ts';
import { newDeployment } from '../src/deployment.ts';
import { generate } from '../src/generate.ts';
import { planLiveSwitch, type SwitchDesignRow } from '../src/liveSwitchDesign.ts';
import type { ProjectInput } from '../src/model.ts';

function projectFor(model: string, version?: string): ProjectInput {
  const device = devices.find((entry) => entry.model === model && (!version || entry.version === version));
  assert.ok(device);
  return { device: { vendor: device.vendor, model, version: device.version, build: device.build, hostname: 'lab-a' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] };
}

function row(key: number, type: SwitchDesignRow['type'], values: Partial<SwitchDesignRow> = {}): SwitchDesignRow {
  return { key, type, name: '', id: '', portsA: '', portsB: '', lacp: 'active',
    membership: { mode: 'access', vlanId: '', taggedIds: [], tagNative: false }, ...values };
}

const access = { mode: 'access', vlanId: '20', taggedIds: [], tagNative: false } as const;

test('reviewed standalone switch network CLI survives unrelated service errors and follows current VLAN and LACP rows', () => {
  const samples = [
    { model: 'C1000-24T-4G-L', mode: 'active', expected: /channel-group 1 mode active/ },
    { model: 'C9300-24T', mode: 'active', expected: /channel-group 1 mode active/ },
    { model: 'C1300-24T-4G', mode: '', expected: /channel-group 1 mode auto/ },
    { model: 'N9K-C93180YC-FX3', mode: 'active', expected: /channel-group 1 mode active/ },
    { model: 'JL828A', mode: '', expected: /link-aggregation mode dynamic/ },
  ];
  for (const { model, mode, expected } of samples) {
    const input = projectFor(model);
    input.platform = { dns: '192.0.2.', factoryReviewed: 'yes' };
    const base = generate(input);
    const vlan = row(0, 'vlan', { id: '20', name: 'USERS' });
    const lag = row(1, 'lacp', { id: '1', portsA: '1-2', lacp: mode, membership: { ...access, taggedIds: [] } });
    const live = planLiveSwitch(input, base, [vlan, lag]);
    assert.equal(live.message, undefined, model);
    const result = generate(live.project);
    assert.ok(result.issues.some(({ path }) => path === 'platform.dns'), model);
    const cli = result.files.find(({ name }) => name === '02-interfaces.cli')?.text ?? '';
    assert.match(cli, expected, model);
    assert.ok(!result.files.some(({ name }) => name === '01-baseline.cli'), model);
    assert.ok(!result.previewBlocks.some(({ file }) => file === '01-baseline.cli'), model);

    const corrected = generate({ ...live.project, platform: { ...live.project.platform, dns: '192.0.2.53' } });
    assert.equal(corrected.files.find(({ name }) => name === '02-interfaces.cli')?.text, cli, model);
    const invalid = generate({ ...live.project, platform: { ...live.project.platform, ports: 'unknown-port' } });
    assert.equal(invalid.previewBlocks.some(({ file }) => file === '02-interfaces.cli'), false, model);
    assert.ok(!invalid.files.some(({ name }) => name === '02-interfaces.cli'), model);
    const changed = planLiveSwitch(input, base, [vlan, { ...lag, id: '2' }]);
    const newCli = generate(changed.project).files.find(({ name }) => name === '02-interfaces.cli')?.text;
    assert.ok(newCli && newCli !== cli, model);
    const hostname = model.startsWith('C') ? '1switch' : 'invalid name';
    const invalidHost = generate({ ...live.project, device: { ...input.device, hostname } });
    assert.deepEqual(invalidHost.previewBlocks, [], model);
    assert.ok(!invalidHost.files.some(({ name }) => name.endsWith('.cli')), model);
  }
});

test('switch live rows expose native CLI before factory review and resolve edits against the original design', () => {
  const input = projectFor('C1000-24T-4G-L');
  const base = generate(input);
  const first = row(0, 'port', { portsA: '1-2', membership: { ...access, taggedIds: [] } });
  const blank = row(1, 'lacp');
  const vlan = row(2, 'vlan', { id: '20', name: 'USERS' });
  const live = planLiveSwitch(input, base, [first, blank, vlan]);
  assert.equal(live.message, undefined);
  assert.equal(input.platform, undefined);
  assert.equal(live.project.platform?.ports, 'Gi1/0/1-2,access,20');
  const preview = generate(live.project);
  const previewCli = preview.previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli ?? '';
  assert.match(previewCli, /interface Gi1\/0\/2[\s\S]*?switchport access vlan 20/);
  assert.equal(preview.files.some(({ name }) => name === '02-interfaces.cli'), false);
  const verified = { ...live.project, platform: { ...live.project.platform, factoryReviewed: 'yes' } };
  assert.equal(generate(verified).files.find(({ name }) => name === '02-interfaces.cli')?.text.trim(), previewCli.trim());

  const replacement = planLiveSwitch(input, base, [{ ...first, portsA: '3' }, blank, vlan]);
  assert.equal(replacement.message, undefined);
  assert.equal(replacement.project.platform?.ports, 'Gi1/0/3,access,20');
  assert.equal(planLiveSwitch(input, base, [blank, vlan]).project.platform?.ports, undefined);
});

test('switch live validation counts blank rows in the UI and discards an invalid candidate', () => {
  const input = projectFor('C9300-24T');
  input.deployment = newDeployment('cisco-stackwise');
  const base = generate(input);
  const vlan = row(0, 'vlan', { id: '20', name: 'USERS' });
  const first = row(2, 'port', { portsA: '2:25', membership: { ...access, taggedIds: [] } });
  const invalid = planLiveSwitch(input, base, [vlan, row(1, 'vlan'), first]);
  assert.strictEqual(invalid.project, input);
  assert.equal(invalid.sourceRow, 3);
  assert.match(invalid.message ?? '', /Gi2\/0\/25/);

  const fixed = planLiveSwitch(input, base, [vlan, row(1, 'vlan'), { ...first, portsA: '2:21-22' }]);
  assert.equal(fixed.message, undefined);
  assert.ok(fixed.project.deployment?.kind === 'cisco-stackwise');
  assert.equal(fixed.project.deployment.ports, 'Gi2/0/21-22,access,20');
  assert.ok(generate(fixed.project).previewBlocks.find(({ file }) => file === '02-stack-interfaces.cli')?.cli.includes('Gi2/0/22'));
});

test('paired live switch rows keep each peer assignment and preserve hardware review state for the caller', () => {
  const input = projectFor('N9K-C93180YC-FX3', '10.4(8)M');
  const deployment = newDeployment('nexus-vpc');
  assert.equal(deployment.kind, 'nexus-vpc');
  input.deployment = { ...deployment, peerHostname: 'lab-b', keepalivePrimary: '192.0.2.10/31', reviewed: true };
  const base = generate(input);
  const vlan = row(0, 'vlan', { id: '20', name: 'USERS' });
  const both = row(1, 'port', { portsA: '7-8', portsB: '9', membership: { ...access, taggedIds: [] } });
  const live = planLiveSwitch(input, base, [vlan, both]);
  assert.equal(live.message, undefined);
  assert.ok(live.project.deployment?.kind === 'nexus-vpc');
  assert.equal(live.project.deployment.primaryPorts, 'Ethernet1/7-8,access,20');
  assert.equal(live.project.deployment.secondaryPorts, 'Ethernet1/9,access,20');
  assert.equal(live.project.deployment.reviewed, true);
  const invalid = planLiveSwitch(input, base, [vlan, { ...both, portsB: '48' }]);
  assert.strictEqual(invalid.project, input);
  assert.equal(invalid.sourceRow, 2);
  assert.match(invalid.message ?? '', /keepalive/);
});
