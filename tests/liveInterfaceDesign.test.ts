import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generate } from '../src/generate.ts';
import { monitoringFile } from '../src/fortigateHa.ts';
import { planLiveInterfaces, resultWithLiveInterfaces } from '../src/liveInterfaceDesign.ts';
import type { ProjectInput } from '../src/model.ts';

const standalone: ProjectInput = {
  device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'lab-forti' },
  profile: 'standard', baseline: {}, physical: [{ port: 'port9', alias: 'Existing', cidr: '' }], aggregates: [], vlans: [],
};

test('live FortiGate result replaces or withdraws interface CLI while retaining baseline', () => {
  const base = generate(standalone);
  function edit(ports: string) {
    const live = planLiveInterfaces(standalone, base, { 'fortigate-rows': [
      { key: 0, row: { type: 'port', ports: '', alias: '', cidr: '' } },
      { key: 1, row: { type: 'port', ports, alias: 'Office', cidr: '' } },
    ] });
    return resultWithLiveInterfaces(standalone, base, live);
  }
  const before = edit('port10');
  assert.match(before.files.find(({ name }) => name === '02-interfaces.cli')?.text ?? '', /edit "port10"\n.*"Office"/);
  assert.equal(standalone.physical.length, 1);

  const invalid = edit('port99');
  assert.equal(invalid.issues[0]?.path, 'liveFortiRows.2');
  assert.ok(invalid.files.some(({ name }) => name === '01-baseline.cli'));
  assert.ok(!invalid.files.some(({ name }) => name === '02-interfaces.cli'));
  assert.ok(!invalid.previewBlocks.some(({ file }) => file === '02-interfaces.cli'));
  const checklist = invalid.files.find(({ name }) => name === 'review-checklist.md')?.text ?? '';
  assert.match(checklist, /Dòng đang nhập cần sửa/);
  assert.doesNotMatch(checklist, /02-interfaces\.cli/);

  const corrected = edit('port11');
  const cli = corrected.files.find(({ name }) => name === '02-interfaces.cli')?.text ?? '';
  assert.match(cli, /edit "port11"\n.*"Office"/);
  assert.doesNotMatch(cli, /port10/);
});

test('FGCP live request to reuse a monitored port in LACP withdraws link-monitor CLI', () => {
  const project: ProjectInput = {
    ...standalone, device: { ...standalone.device, model: 'FG-100F' }, physical: [],
    deployment: { kind: 'fortigate-ha', peerHostname: 'lab-peer', groupName: 'LAB', groupId: '40', sessionPickup: true,
      heartbeat2: 'port12', priorityA: '200', heartbeatPriority2: '80', wanPort: 'port1', lanPort: '' },
  };
  const base = generate(project);
  assert.ok(base.previewBlocks.some(({ file }) => file === monitoringFile));
  const live = planLiveInterfaces(project, base, { 'fortigate-rows': [
    { key: 0, row: { type: 'aggregate', name: 'uplink', ports: 'port1+port2', mode: 'active', alias: '', cidr: '' } },
  ] });
  const result = resultWithLiveInterfaces(project, base, live);
  assert.match(result.issues[0]?.message ?? '', /port1.*giám sát HA/);
  assert.ok(!result.previewBlocks.some(({ file }) => file === monitoringFile));
  assert.ok(result.previewBlocks.some(({ file }) => file === '01-ha-node-a.md'));
});
