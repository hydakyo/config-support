import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDevice } from '../src/catalog.ts';
import { generate } from '../src/generate.ts';
import { planLiveRouted, supportsRoutedDesign, type RoutedEntryRow } from '../src/liveRoutedDesign.ts';
import type { ProjectInput } from '../src/model.ts';
import { gaiaVersion } from '../src/platforms/gaia.ts';
import { srxVersion } from '../src/platforms/srx.ts';

function project(vendor: string, model: string, version: string): ProjectInput {
  return { device: { vendor, model, version, build: '', hostname: 'branch-fw' }, profile: 'standard',
    baseline: {}, physical: [], aggregates: [], vlans: [] };
}
const asa = project('cisco', 'FPR-1010', '9.24(10)');
const ha: ProjectInput = { ...asa, deployment: {
  kind: 'asa-ha', controlPort: 'Ethernet1/7', statePort: 'Ethernet1/8', shareState: false,
  controlAddress: '203.0.113.1/30', controlStandby: '', stateAddress: '203.0.113.4/31', stateStandby: '',
} };
const gaia = project('checkpoint', '6200', gaiaVersion);
const srx = project('juniper', 'SRX300', srxVersion);
const empty = { cidr: '', nameif: '', level: '', standby: '' };
const physical = (port: string, cidr: string): RoutedEntryRow => ({ ...empty, kind: 'ethernet', key: 7, port, cidr });
const group = (id: string, members: string[]): RoutedEntryRow => ({ ...empty, kind: 'aggregate', key: 4, id, members });
const vlan = (parent: string, tag: string, cidr: string): RoutedEntryRow => ({ ...empty, kind: 'vlan', key: 9, parent, tag, cidr });
const data = (input: ProjectInput) => generate(input).previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli;

test('routed rows for ASA, Gaia and SRX produce the same network CLI as the native design', () => {
  for (const [input, parent, members, physicalPort, rawId] of [
    [asa, 'Port-channel2', ['Ethernet1/4', 'Ethernet1/5'], 'Ethernet1/3', '2'],
    [ha, 'Port-channel2', ['Ethernet1/4', 'Ethernet1/5'], 'Ethernet1/3', '2'],
    [gaia, 'bond2', ['eth2', 'eth3'], 'eth1', '2'],
    [srx, 'ae2', ['ge-0/0/3', 'ge-0/0/4'], 'ge-0/0/2', 'ae2'],
  ] as const) {
    const isAsa = input.device.vendor === 'cisco';
    const isHa = input === ha;
    const rows = [
      { ...vlan(parent, '20', '198.51.100.1/24'), nameif: isAsa ? 'storage' : '', level: isAsa ? '40' : '', standby: isHa ? '198.51.100.2' : '' },
      group('2', [...members]),
      { ...physical(physicalPort, '192.0.2.1/31'), nameif: isAsa ? 'dmz' : '', level: isAsa ? '0' : '' },
    ];
    const raw: ProjectInput = { ...input, platform: {
      ports: physicalPort + (isAsa ? ' dmz 0' : '') + ' 192.0.2.1/31',
      lags: rawId + ' ' + members.join('+'),
      vlans: parent + ' 20' + (isAsa ? ' storage 40' : '') + ' 198.51.100.1/24' + (isHa ? ' 198.51.100.2' : ''),
    } };
    const design = planLiveRouted(input, findDevice(input.device)!, rows);
    assert.deepEqual(design.issues, []);
    assert.deepEqual(design.project, raw);
    assert.deepEqual(design.sourceRows, { ports: { 1: 3 }, lags: { 1: 2 }, vlans: { 1: 1 } });
    const cli = data(design.project);
    assert.ok(cli?.includes('198.51.100.1'), input.device.model);
    assert.equal(cli, data(raw));
    const addressed = planLiveRouted(input, findDevice(input.device)!, [
      { ...group('2', [...members]), cidr: '192.0.2.1/24', nameif: isAsa ? 'files' : '', level: isAsa ? '40' : '', standby: isHa ? '192.0.2.2' : '' },
    ]);
    assert.match(data(addressed.project) ?? '', /192\.0\.2\.1/);
  }
});

test('native errors map to the originating form row when mixed with multiline legacy fields', () => {
  const input = { ...ha, platform: { ports: '3 gallery 40 198.51.100.1/31\r\n\r\n', lags: '2 4-5' } };
  const sections: RoutedEntryRow[] = [
    physical('', ''), { ...physical('Ethernet1/3', '192.0.2.1/24'), nameif: 'files', level: '40', standby: '192.0.2.2' },
    group('3', ['Ethernet1/6', 'Ethernet1/7']),
  ];
  const planned = planLiveRouted(input, findDevice(input.device)!, sections);
  assert.deepEqual(planned.issues, []);
  assert.ok(planned.project.platform?.ports.startsWith(input.platform.ports));
  assert.deepEqual(planned.sourceRows, { ports: { 3: 2 }, lags: { 2: 3 } });
  const actual = generate(planned.project);
  assert.ok(actual.issues.some(({ path, line }) => path === 'platform.ports' && line === 3));
  assert.ok(actual.issues.some(({ path, line, message }) => path === 'platform.lags' && line === 2 && message.includes('failover')));
  assert.equal(data(planned.project), undefined);
  const fixes = planLiveRouted(input, findDevice(input.device)!, [
    ...sections.slice(0, 1), { ...sections[1], kind: 'ethernet', port: 'Ethernet1/6' },
  ]);
  assert.match(data(fixes.project) ?? '', /standby 192\.0\.2\.2/);
});

test('cells cannot expand into extra native arguments, rows or unselected aggregate members', () => {
  const device = findDevice(asa.device)!;
  const valid = { ...physical('Ethernet1/3', '192.0.2.1/24'), nameif: 'dmz', level: '50' };
  for (const row of [
    { ...valid, nameif: 'files 20' }, { ...valid, nameif: 'a\u202eb' }, { ...valid, level: '50\n' },
    { ...valid, cidr: '192.0.2.1/24\t192.0.2.2' }, { ...valid, standby: '192.0.2.2' },
    group('2', ['Ethernet1/5+Ethernet1/6', 'Ethernet1/7']), group('2', ['Ethernet1/4-5', 'Ethernet1/7']),
    group('2', ['Management1/1', 'Ethernet1/4']), { ...group('2', ['Ethernet1/4', 'Ethernet1/5']), level: '40' },
  ]) {
    const output = planLiveRouted(asa, device, [valid, row]);
    assert.equal(output.project, asa);
    assert.equal(output.issues[0].line, 2);
  }
  assert.equal(planLiveRouted(gaia, findDevice(gaia.device)!, [{ ...valid, port: 'eth1' } as RoutedEntryRow]).issues[0].line, 1);
  assert.deepEqual(planLiveRouted(asa, device, [physical('', ''), group('', []), vlan('', '', '')]), { project: asa, issues: [] });
  assert.equal(supportsRoutedDesign({ ...gaia, deployment: ha.deployment }, findDevice(gaia.device)!), false);
  assert.equal(supportsRoutedDesign(gaia, device), false);
});
