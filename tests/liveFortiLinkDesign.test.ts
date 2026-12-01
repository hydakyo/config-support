import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devices } from '../src/catalog.ts';
import { fgcpFortiLinkNetworkFile } from '../src/fgcpFortiLink.ts';
import { fortiLinkSplitNetworkFile } from '../src/fortiLinkSplit.ts';
import { generate } from '../src/generate.ts';
import { fortiLinkEditorInput, planLiveFortiLink, type FortiLinkDeployment } from '../src/liveFortiLinkDesign.ts';
import type { SwitchDesignRow } from '../src/liveSwitchDesign.ts';
import type { DeviceCatalogEntry, ProjectInput } from '../src/model.ts';

function controller(model: string, version: string) {
  const result = devices.find((entry) => entry.model === model && entry.version === version);
  assert.ok(result);
  return result;
}

function project(device: DeviceCatalogEntry, deployment: FortiLinkDeployment): ProjectInput {
  const { vendor, model, version, build, hardwareRevision } = device;
  return { device: { vendor, model, version, build, hardwareRevision, hostname: 'lab-forti-a' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [], deployment };
}

const direct = {
  kind: 'fortilink-managed', switchModel: 'FS-124F', switchVersion: '7.6.6', switchBuild: '1137',
  fortigatePort: 'x1', switchPort: 'port25', switchId: 'S124FTTEST000001', vlans: '20,USERS\r\n', ports: 'port9,access,20',
} as const;
const split = {
  kind: 'fortilink-split',
  a: { model: 'FS-124F', uplink: 'port25', isl: 'port26', serial: 'S124FTTEST000001', ports: '' },
  b: { model: 'FS-148F-POE', uplink: 'port49', isl: 'port50', serial: 'S148FTTEST000002', ports: '' },
  vlans: '', quarantineVlan: 'quarantine',
} as const;

function row(key: number, type: SwitchDesignRow['type'], fields: Partial<SwitchDesignRow> = {}): SwitchDesignRow {
  return { key, type, id: '', name: '', portsA: '', portsB: '', lacp: 'active',
    membership: { mode: 'access', vlanId: '', taggedIds: [], tagNative: false }, ...fields };
}

const access = { mode: 'access', vlanId: '20', taggedIds: [], tagNative: false } as const;
const preview = (input: ProjectInput, name: string) => generate(input).previewBlocks.find(({ file }) => file === name)?.cli ?? '';

test('live FortiLink Direct appends native port rows and previews the exact eventual approved CLI', () => {
  const device = controller('FG-201G', '7.6.6');
  const original = project(device, direct);
  const planned = planLiveFortiLink(original, device, [row(0, 'vlan', { id: '20', name: 'USERS' }),
    row(1, 'port', { portsA: '1-3+5', membership: { ...access, taggedIds: [] } })]);
  assert.equal(planned.message, undefined);
  assert.ok(planned.project.deployment?.kind === 'fortilink-managed');
  assert.equal(planned.project.deployment.vlans, direct.vlans);
  assert.equal(planned.project.deployment.ports, 'port9,access,20\n1-3+5,access,20');
  assert.equal(original.deployment?.kind === 'fortilink-managed' && original.deployment.ports, direct.ports);

  const name = '03-fortilink-vlans-ports.cli';
  const cli = preview(planned.project, name);
  assert.match(cli, /edit "S124FTTEST000001"[\s\S]*edit "port5"\s+set vlan "USERS"/);
  assert.doesNotMatch(cli, /edit "port25"/);
  assert.ok(!generate(planned.project).files.some((file) => file.name === name));
  const approved = { ...planned.project, deployment: { ...planned.project.deployment, switchReviewed: true as const } };
  assert.equal(generate(approved).files.find((file) => file.name === name)?.text, cli);
});

test('live FortiLink Split uses independent model inventories and one shared VLAN plan', () => {
  const device = controller('FG-201G', '7.6.8');
  const original = project(device, split);
  const rows = [row(0, 'vlan', { id: '20', name: 'USERS' }), row(1, 'vlan', { id: '30', name: 'IOT' }),
    row(2, 'vlan'), row(3, 'port', { portsA: '22-24', portsB: '45-48',
      membership: { mode: 'trunk', vlanId: '20', taggedIds: ['30'], tagNative: false } })];
  const planned = planLiveFortiLink(original, device, rows);
  assert.equal(planned.message, undefined);
  assert.ok(planned.project.deployment?.kind === 'fortilink-split');
  assert.equal(planned.project.deployment.a.ports, '22-24,trunk,20+30,20');
  assert.equal(planned.project.deployment.b.ports, '45-48,trunk,20+30,20');
  const cli = preview(planned.project, fortiLinkSplitNetworkFile);
  const [a, b] = cli.split('edit "S148FTTEST000002"');
  assert.match(a, /edit "S124FTTEST000001"[\s\S]*edit "port24"\s+set vlan "USERS"/);
  assert.match(b, /edit "port48"\s+set vlan "USERS"/);
  assert.doesNotMatch(a, /edit "port(?:25|26|48)"/);
  assert.equal(cli.match(/edit "USERS"/g)?.length, 1);
  assert.ok(!generate(planned.project).files.some(({ name }) => name === fortiLinkSplitNetworkFile));

  const inventory = fortiLinkEditorInput(device, split);
  assert.ok(!inventory.ports.a.some(({ name }) => ['port25', 'port26', 'port48'].includes(name)));
  assert.ok(inventory.ports.b.some(({ name }) => name === 'port48'));
  assert.ok(!inventory.ports.b.some(({ name }) => ['port49', 'port50'].includes(name)));
  for (const portsA of ['48', '24-25', '26']) {
    const invalid = planLiveFortiLink(original, device, [...rows.slice(0, -1), { ...rows[3], portsA }]);
    assert.strictEqual(invalid.project, original);
    assert.equal(invalid.sourceRow, 4);
    assert.match(invalid.message ?? '', /^Switch A ·.*(?:chưa hỗ trợ|dành cho)/);
  }
});

test('live FGCP FortiLink validates both uplinks and ISL without replacing topology evidence', () => {
  const device = controller('FG-1801F', '7.6.8');
  const deployment = { ...split, kind: 'fgcp-fortilink' as const, peerHostname: 'lab-forti-b', groupName: 'LAB-HQ', groupId: '54', sessionPickup: true,
    a: { ...split.a, secondaryUplink: 'port26', isl: 'port27' }, b: { ...split.b, secondaryUplink: 'port50', isl: 'port51' }, reviewed: true as const };
  const original = project(device, deployment);
  const vlan = row(0, 'vlan', { id: '20', name: 'USERS' });
  const port = row(1, 'port', { portsA: '1', portsB: '2-3', membership: { ...access, taggedIds: [] } });
  const planned = planLiveFortiLink(original, device, [vlan, port]);
  assert.equal(planned.message, undefined);
  assert.ok(planned.project.deployment?.kind === 'fgcp-fortilink');
  assert.equal(planned.project.deployment.a.secondaryUplink, 'port26');
  assert.equal(planned.project.deployment.reviewed, true);
  assert.match(preview(planned.project, fgcpFortiLinkNetworkFile), /edit "S148FTTEST000002"[\s\S]*edit "port3"\s+set vlan "USERS"/);
  assert.ok(!generate(planned.project).files.some(({ name }) => name === fgcpFortiLinkNetworkFile));

  for (const portsB of ['49', '50', '51']) {
    const invalid = planLiveFortiLink(original, device, [vlan, { ...port, portsB }]);
    assert.strictEqual(invalid.project, original);
    assert.equal(invalid.sourceRow, 2);
    assert.match(invalid.message ?? '', /^Switch B ·.*dành cho/);
  }
});

test('live FortiLink refuses reserved VLANs and conflicting or unmatched port input', () => {
  const device = controller('FG-201G', '7.6.6');
  const original = project(device, direct);
  for (const [invalid, message] of [
    [row(0, 'vlan', { id: '4094', name: 'BAD' }), /2 đến 4087/],
    [row(0, 'vlan', { id: '23', name: 'quarantine' }), /cấu hình hệ thống/],
    [row(0, 'port', { portsA: '9', membership: { ...access, taggedIds: [] } }), /đã được gán/],
    [row(0, 'port', { portsA: '25', membership: { ...access, taggedIds: [] } }), /dành cho FortiLink/],
    [row(0, 'lacp', { id: '1', portsA: '1+2', membership: { ...access, taggedIds: [] } }), /tên nhóm LACP/],
    [row(0, 'port', { portsA: '1\n2', membership: { ...access, taggedIds: [] } }), /một dòng/],
  ] as const) {
    const result = planLiveFortiLink(original, device, [invalid]);
    assert.strictEqual(result.project, original);
    assert.equal(result.sourceRow, 1);
    assert.match(result.message ?? '', message);
  }
  const unknown = project(device, { ...direct, switchBuild: '1164' });
  const result = planLiveFortiLink(unknown, device, [row(0, 'port', { portsA: '1', membership: { ...access, taggedIds: [] } })]);
  assert.strictEqual(result.project, unknown);
  assert.match(result.message ?? '', /đúng model và cổng uplink/);
});

test('live FortiLink uses dedicated LACP members and preserves the planned preview on export', () => {
  const device = controller('FG-201G', '7.6.6');
  const original = project(device, direct);
  const lag = row(0, 'lacp', { id: 'server-a', portsA: '1-2', lacp: 'passive', membership: { ...access, taggedIds: [] } });
  const accepted = planLiveFortiLink(original, device, [lag]);
  const deployment = accepted.project.deployment;
  assert.ok(deployment?.kind === 'fortilink-managed');
  assert.match(deployment.ports, /lacp,server-a,passive,1-2,access,20/);
  const cli = preview(accepted.project, '03-fortilink-vlans-ports.cli');
  assert.match(cli, /edit "server-a"\s+set type trunk\s+set mode lacp-passive\s+set members "port1" "port2"[\s\S]*set vlan "USERS"/);
  assert.doesNotMatch(cli, /edit "port1"|edit "port2"|set mclag enable|set port-owner/);
  assert.deepEqual([...fortiLinkEditorInput(device, deployment).usedPorts.a], ['port9', 'port1', 'port2']);
  const approved = generate({ ...accepted.project, deployment: { ...deployment, switchReviewed: true } });
  assert.equal(approved.files.find(({ name }) => name === '03-fortilink-vlans-ports.cli')?.text, cli);
  assert.match(approved.files.find(({ name }) => name === '00-preflight-readonly.txt')?.text ?? '', /trunk status S124FTTEST000001 server-a/);
  for (const portsA of ['1', '1-9', '9+10', '24+25', '24+26']) {
    const result = planLiveFortiLink(original, device, [{ ...lag, portsA }]);
    assert.equal(result.sourceRow, 1, portsA);
    assert.strictEqual(result.project, original);
  }
  assert.match(planLiveFortiLink(original, device, [{ ...lag, portsA: '1-8+10' }]).message ?? '', /2–8/);
});

test('an incomplete downstream MCLAG row does not fall back to local LACP', () => {
  const device = controller('FG-201G', '7.6.8');
  const deployment = { ...split, kind: 'fortilink-mclag' as const, vlans: '20,USERS',
    a: { ...split.a, model: 'FS-424E', icl2: 'port27' },
    b: { ...split.b, model: 'FS-424E', uplink: 'port25', isl: 'port26', icl2: 'port28' } };
  const original = project(device, deployment);
  const lag = row(0, 'lacp', { lagScope: 'mclag', id: 'server-a', portsA: '3-4', membership: { ...access, taggedIds: [] } });
  const incomplete = planLiveFortiLink(original, device, [lag]);
  assert.match(incomplete.message ?? '', /ít nhất một cổng trên mỗi switch/);
  assert.equal(incomplete.sourceRow, 1);
  assert.strictEqual(incomplete.project, original);
  const pair = planLiveFortiLink(original, device, [{ ...lag, portsB: '4' }]);
  assert.equal(pair.message, undefined);
  assert.ok(pair.project.deployment?.kind === 'fortilink-mclag');
  assert.equal(pair.project.deployment.a.ports, 'mclag,server-a,active,3-4,access,20');
  assert.equal(pair.project.deployment.b.ports, 'mclag,server-a,active,4,access,20');
  const onlyB = planLiveFortiLink(original, device, [{ ...lag, lagScope: 'b', portsA: '', portsB: '3-4' }]);
  assert.ok(onlyB.project.deployment?.kind === 'fortilink-mclag');
  assert.equal(onlyB.project.deployment.a.ports, '');
  assert.equal(onlyB.project.deployment.b.ports, 'lacp,server-a,active,3-4,access,20');
});
