import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDevice } from '../src/catalog.ts';
import { generate } from '../src/generate.ts';
import { planLivePanos, type PanosEntryRow } from '../src/livePanosDesign.ts';
import type { DeviceCatalogEntry, ProjectInput } from '../src/model.ts';
import { panosHaNetworkDevice } from '../src/panosHa.ts';

function fixture(model: string, version = '11.2.16-h2', platform: ProjectInput['platform'] = {}): [ProjectInput, DeviceCatalogEntry] {
  const device = findDevice({ vendor: 'paloalto', model, version, build: '' });
  assert.ok(device);
  const project: ProjectInput = {
    device: { ...device, hostname: 'lab-panos' }, profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [], platform,
  };
  return [project, device];
}

test('PAN-OS direct Ethernet, AE and VLAN rows share the existing native plan and review gates', () => {
  const [project, device] = fixture('PA-440', undefined, { layer3: 'ethernet1/3 192.0.2.1/27 core\r\n\r\n', virtualRouter: 'edge' });
  const vlan: PanosEntryRow = { kind: 'vlan', key: 0, parent: 'ae1', tag: '100', cidr: '198.51.100.1/27', zone: 'users' };
  const aggregate: PanosEntryRow = { kind: 'aggregate', key: 1, name: 'ae1', members: ['ethernet1/4', 'ethernet1/5'],
    mode: 'active', addressMode: 'none', cidr: '', zone: '' };
  const physical: PanosEntryRow = { kind: 'ethernet', key: 8, port: 'ethernet1/6', addressMode: 'none', cidr: '', zone: '' };
  const rows = [vlan, aggregate, physical];
  const result = planLivePanos(project, device, rows);
  assert.deepEqual(result.issues, []);
  assert.equal(result.project.platform?.layer3, 'ethernet1/3 192.0.2.1/27 core\n\nethernet1/6 - -');
  assert.equal(result.sourceRows?.layer3?.[3], 3);
  assert.equal(result.sourceRows?.aggregate?.[1], 2);
  assert.equal(result.sourceRows?.subinterfaces?.[1], 1);
  assert.equal(project.platform?.aggregate, undefined);
  const generation = generate(result.project);
  const network = generation.previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli ?? '';
  assert.match(network, /set network interface aggregate-ethernet ae1 layer3 lacp mode active\n/);
  assert.match(network, /set network interface ethernet ethernet1\/4 aggregate-group ae1\n/);
  assert.match(network, /set network interface aggregate-ethernet ae1 layer3 units ae1\.100 tag 100\n/);
  assert.match(network, /set network virtual-router edge interface \[ ethernet1\/3 ae1\.100 \]\n/);
  assert.equal(generation.files.some(({ name }) => name === '02-interfaces.cli'), false);
  assert.equal(generate({ ...result.project, platform: { ...result.project.platform, defaults: 'reviewed' } })
    .files.find(({ name }) => name === '02-interfaces.cli')?.text, network);

  const rejected = planLivePanos(project, device, [{ ...vlan, tag: '4095' }, aggregate, physical]);
  assert.equal(rejected.project, project);
  assert.equal(rejected.issues[0].line, 1);
  assert.match(rejected.issues[0].message, /1–4094/);
});

test('direct PAN-OS rows keep HA ports reserved and retain line numbers after a blank row', () => {
  const [project, device] = fixture('PA-440');
  const valid: PanosEntryRow = { kind: 'ethernet', key: 0, port: 'ethernet1/3', addressMode: 'static', cidr: '192.0.2.1/24', zone: 'users' };
  const unavailable = { ...valid, key: 1, port: 'ethernet1/7', cidr: '198.51.100.1/24' };
  const blank = { ...valid, key: 2, port: '', cidr: '', zone: '' };
  assert.deepEqual(planLivePanos(project, device, [valid, unavailable]).issues, []);
  const rejected = planLivePanos(project, panosHaNetworkDevice(device), [valid, blank, unavailable]);
  assert.equal(rejected.project, project);
  assert.equal(rejected.issues[0].line, 3);
  assert.match(rejected.issues[0].message, /ethernet1\/7.*HA1 Backup/);
  assert.equal(planLivePanos(project, device, [{ ...valid, zone: 'two words' }]).project, project);
});

test('PAN-OS direct cloud modes follow profile limits and inactive firmware keeps rows without output', () => {
  const [project, device] = fixture('VM-300-GCP');
  const outside: PanosEntryRow = { kind: 'ethernet', key: 0, port: 'ethernet1/1', addressMode: 'dhcp-default', cidr: '', zone: 'outside' };
  const inside: PanosEntryRow = { ...outside, key: 1, port: 'ethernet1/2', addressMode: 'dhcp', zone: 'inside' };
  const ready = planLivePanos(project, device, [outside, inside]);
  assert.deepEqual(ready.issues, []);
  const cli = generate(ready.project).previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli ?? '';
  assert.match(cli, /ethernet1\/1 layer3 dhcp-client create-default-route yes\n/);
  assert.match(cli, /ethernet1\/2 layer3 dhcp-client create-default-route no\n/);
  const conflict = planLivePanos(project, device, [outside, { ...inside, addressMode: 'dhcp-default' }]);
  assert.equal(conflict.project, project);
  assert.match(conflict.issues[0].message, /Chỉ chọn một cổng tạo default route/);
  const [azure, azureDevice] = fixture('VM-300-Azure');
  assert.match(planLivePanos(azure, azureDevice, [outside]).issues[0].message, /chế độ IPv4/);
  const [baselineOnly, inactiveDevice] = fixture('VM-300-GCP', '12.1.10-h4');
  assert.deepEqual(planLivePanos(baselineOnly, inactiveDevice, [outside, inside]), { project: baselineOnly, issues: [] });
});
