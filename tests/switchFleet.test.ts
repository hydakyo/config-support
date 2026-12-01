import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { devices } from '../src/catalog.ts';
import { deviceTarget } from '../src/deviceIdentity.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import type { SwitchDesignRow } from '../src/liveSwitchDesign.ts';
import { switchInputFormat, switchVlanLine } from '../src/switchInput.ts';
import { applyManagementCidr, managementVlans, supportsManagementVlan } from '../src/switchManagement.ts';
import { allocateBatchAddresses, batchDeviceWorkspace, batchSelectionResults, batchSwitchCatalog,
  confirmBatchFactory, effectiveBatchWorkspace, evaluateBatchDevice, newBatchDevice, newSwitchTemplate,
  parseBatchDeviceTable, recordDeviceEdit, type SwitchBatchTemplate, type SwitchBatchWorkspace } from '../src/switchFleet.ts';
import { readSwitchBatchDraft, serializeSwitchBatchDraft } from '../src/switchFleetDraft.ts';
import { exportSwitchBatch } from '../src/switchFleetExport.ts';

function template(model = 'C1000-24T-4G-L') {
  const device = devices.find((entry) => entry.model === model)!;
  assert.ok(device, model);
  const workspace: WorkspaceDraft = { project: { device: { ...deviceTarget(device), hostname: '' }, profile: 'standard',
    baseline: {}, physical: [], aggregates: [], vlans: [], platform: {
      vlans: switchVlanLine(switchInputFormat(device.os)!, { id: '99', name: 'MGMT' }),
    } }, values: {} };
  return { ...newSwitchTemplate(model, workspace), managementVlanId: supportsManagementVlan(workspace) ? '99' : '' };
}
function readyRow(t: SwitchBatchTemplate, hostname = 'sw-01', ip = '192.0.2.10/24') {
  return confirmBatchFactory(t, newBatchDevice(t.id, hostname, t.managementVlanId ? ip : ''));
}
function archiveBatch(): SwitchBatchWorkspace {
  const t = template();
  return { name: 'Switch test', templates: [t], devices: [readyRow(t), readyRow(t, 'sw-02', '192.0.2.11/24')] };
}
function cli(result: ReturnType<typeof evaluateBatchDevice>, file: string) {
  return result.result.files.find(({ name }) => name === file)?.text ?? result.result.previewBlocks.find((block) => block.file === file)?.cli ?? '';
}

test('bulk uses the existing exact standalone renderer and SVI binding for every switch catalog profile', () => {
  assert.ok(batchSwitchCatalog.length > 100);
  const os = new Set<string>();
  for (const device of batchSwitchCatalog) {
    const t = template(device.model);
    t.workspace.project.device = { ...deviceTarget(device), hostname: '' };
    const row = readyRow(t);
    const result = evaluateBatchDevice(t, row);
    const label = `${device.model} ${device.version} ${device.build}`;
    assert.equal(result.ready, true, `${label}: ${JSON.stringify(result.result.issues)}`);
    assert.match(cli(result, '01-baseline.cli'), /sw-01/, label);
    if (t.managementVlanId) {
      assert.match(cli(result, '02-interfaces.cli'), /192\.0\.2\.10/, label);
      assert.equal(managementVlans(result.workspace).find(({ id }) => id === '99')?.cidr, '192.0.2.10/24', label);
    }
    os.add(device.os!);
  }
  assert.equal(os.size, 11);
});

test('management IP is bound to one VLAN and preserves other SVI addresses across vendor syntaxes', () => {
  for (const device of [...new Map(batchSwitchCatalog.map((d) => [d.os, d])).values()]) {
    const t = template(device.model);
    if (!supportsManagementVlan(t.workspace)) continue;
    const format = switchInputFormat(device.os)!;
    t.workspace.project.platform!.vlans += '\n' + switchVlanLine(format, { id: '20', name: 'USERS' });
    const first = applyManagementCidr(t.workspace, '20', '198.51.100.10/24');
    assert.notEqual(typeof first, 'string', device.os);
    const result = applyManagementCidr(first as WorkspaceDraft, '99', '192.0.2.10/24');
    assert.notEqual(typeof result, 'string', device.os);
    assert.deepEqual(managementVlans(result as WorkspaceDraft).map(({ id, cidr }) => [id, cidr]),
      [['20', '198.51.100.10/24'], ['99', '192.0.2.10/24']], device.os);
    assert.match(applyManagementCidr(result as WorkspaceDraft, '40', '192.0.2.12/24') as string, /chưa có/);
  }
});

test('SVI binding reuses VLANs entered in live GUI rows or pasted tables without duplicate declarations', () => {
  const t = template();
  t.workspace.project.platform = {};
  const vlan: SwitchDesignRow = { key: 0, type: 'vlan', id: '99', name: 'MGMT', portsA: '', portsB: '', lacp: 'active', membership: null };
  for (const values of [{ 'switch-rows': [vlan] }, { 'switch-table': 'Type\tID\tName\tPorts\tMode\tVLAN\tTagged\tLACP\tNative tagged\nvlan\t99\tMGMT\t\t\t\t\t\t' }]) {
    t.workspace.values = values;
    assert.ok(managementVlans(t.workspace).some(({ id }) => id === '99'));
    const result = evaluateBatchDevice(t, readyRow(t));
    assert.equal(result.ready, true, JSON.stringify(result.result.issues));
    assert.match(cli(result, '02-interfaces.cli'), /192\.0\.2\.10/);
    assert.equal((cli(result, '02-interfaces.cli').match(/^vlan 99$/gm) ?? []).length, 1);
  }
});

test('baseline inherits live, per-field overrides remain local, and resetting uses current template', () => {
  const t = template();
  const row = readyRow(t);
  t.workspace.project.platform!.dns = '192.0.2.53';
  const edited = effectiveBatchWorkspace(t, row);
  edited.project.platform!.dns = '198.51.100.53';
  const own = recordDeviceEdit(t, row, edited);
  assert.deepEqual(own.baselineOverrides, { dns: '198.51.100.53' });
  assert.equal(own.interfacesOverride, undefined);
  t.workspace.project.platform!.dns = '203.0.113.53';
  assert.equal(batchDeviceWorkspace(t, row).project.platform!.dns, '203.0.113.53');
  assert.equal(batchDeviceWorkspace(t, own).project.platform!.dns, '198.51.100.53');
  assert.equal(batchDeviceWorkspace(t, { ...own, baselineOverrides: {} }).project.platform!.dns, '203.0.113.53');
  assert.equal(evaluateBatchDevice(t, own).ready, true);
});

test('Interfaces override is an entire independent design and is resettable to the updated template', () => {
  const t = template();
  const row = readyRow(t);
  const edit = effectiveBatchWorkspace(t, row);
  edit.project.platform!.ports = 'Gi1/0/1-2,access,99';
  const own = recordDeviceEdit(t, row, edit);
  assert.ok(own.interfacesOverride);
  assert.equal(batchDeviceWorkspace(t, own).project.platform!.factoryReviewed, undefined, 'network edit invalidates old confirmation');
  t.workspace.project.platform!.ports = 'Gi1/0/3-4,access,99';
  assert.match(cli(evaluateBatchDevice(t, own), '02-interfaces.cli'), /interface Gi1\/0\/1/);
  assert.doesNotMatch(cli(evaluateBatchDevice(t, own), '02-interfaces.cli'), /interface Gi1\/0\/3/);
  assert.match(cli(evaluateBatchDevice(t, { ...own, interfacesOverride: undefined }), '02-interfaces.cli'), /interface Gi1\/0\/3/);
});

test('per-device confirmation cannot be inherited and becomes stale on target, network, hostname, IP or binding changes', () => {
  const t = template();
  t.workspace.project.platform!.factoryReviewed = 'yes';
  const unreviewed = newBatchDevice(t.id, 'sw-01', '192.0.2.10/24');
  assert.equal(evaluateBatchDevice(t, unreviewed).status, 'pending');
  assert.equal(batchDeviceWorkspace(t, unreviewed).project.platform!.factoryReviewed, undefined);
  const row = confirmBatchFactory(t, unreviewed);
  assert.equal(evaluateBatchDevice(t, row).ready, true);
  for (const changed of [{ ...row, hostname: 'sw-02' }, { ...row, managementCidr: '192.0.2.11/24' }]) {
    assert.equal(batchDeviceWorkspace(t, changed).project.platform!.factoryReviewed, undefined);
  }
  const changedTemplate = structuredClone(t);
  changedTemplate.workspace.project.platform!.ports = 'Gi1/0/1,access,99';
  assert.equal(batchDeviceWorkspace(changedTemplate, row).project.platform!.factoryReviewed, undefined);
  changedTemplate.workspace.project.platform = t.workspace.project.platform;
  changedTemplate.managementVlanId = '20';
  assert.equal(batchDeviceWorkspace(changedTemplate, row).project.platform!.factoryReviewed, undefined);
  const renamed = structuredClone(t); renamed.name = 'New label';
  assert.equal(batchDeviceWorkspace(renamed, row).project.platform!.factoryReviewed, 'yes');
  const baseline = effectiveBatchWorkspace(t, row); baseline.project.platform!.dns = '192.0.2.53';
  assert.equal(evaluateBatchDevice(t, recordDeviceEdit(t, row, baseline)).ready, true);
  const network = effectiveBatchWorkspace(t, row); network.project.platform!.ports = 'Gi1/0/1,access,99';
  const changed = recordDeviceEdit(t, row, network);
  assert.equal(evaluateBatchDevice(t, changed).ready, false);
  const reviewed = effectiveBatchWorkspace(t, changed); reviewed.project.platform!.factoryReviewed = 'yes';
  assert.equal(evaluateBatchDevice(t, recordDeviceEdit(t, changed, reviewed)).ready, true);
});

test('management mistakes suppress network CLI while retaining valid baseline and raw input', () => {
  const t = template();
  const row = readyRow(t); row.managementCidr = '192.0.2.';
  const result = evaluateBatchDevice(t, row);
  assert.equal(result.ready, false);
  assert.ok(cli(result, '01-baseline.cli'));
  assert.equal(cli(result, '02-interfaces.cli'), '');
  assert.equal(row.managementCidr, '192.0.2.');
});

test('selected devices enforce case-insensitive hostname and address uniqueness, excluding deselected rows', () => {
  const batch = archiveBatch();
  const a = batch.devices[0]; const b = batch.devices[1];
  b.hostname = 'SW-01'; b.managementCidr = a.managementCidr;
  const raw = new Map(batch.devices.map((row) => [row.id, evaluateBatchDevice(batch.templates[0], row)]));
  const checked = batchSelectionResults(batch, raw);
  assert.equal(checked.get(a.id)!.ready, false);
  assert.ok(checked.get(a.id)!.result.issues.some(({ path }) => path === 'batch.hostname'));
  assert.ok(checked.get(a.id)!.result.issues.some(({ path }) => path === 'batch.managementCidr'));
  assert.ok(!checked.get(a.id)!.result.files.some(({ name }) => name.endsWith('.cli')));
  assert.deepEqual(checked.get(a.id)!.result.previewBlocks, []);
  assert.ok(batchSelectionResults(batch, new Map([[a.id, raw.get(a.id)!]])).get(a.id)!.result.issues.some(({ path }) => path === 'batch.managementCidr'), 'collision appears before background validation completes');
  b.selected = false;
  assert.equal(batchSelectionResults(batch, raw).get(a.id)!.ready, true);
  batch.templates[0].name = '';
  assert.equal(batchSelectionResults(batch, raw).get(a.id)!.ready, false);
});

test('allocation is bounded by subnet, excludes used IPs and handles /31, /32 and exhaustion atomically', () => {
  assert.deepEqual(allocateBatchAddresses('192.0.2.250/24', 3, ['192.0.2.251', '192.0.2.252/24']),
    ['192.0.2.250/24', '192.0.2.253/24', '192.0.2.254/24']);
  assert.deepEqual(allocateBatchAddresses('192.0.2.0/31', 2, []), ['192.0.2.0/31', '192.0.2.1/31']);
  assert.deepEqual(allocateBatchAddresses('192.0.2.10/32', 1, []), ['192.0.2.10/32']);
  assert.throws(() => allocateBatchAddresses('192.0.2.254/24', 2, []), /không đủ/);
  assert.throws(() => allocateBatchAddresses('192.0.2.10/32', 2, []), /không đủ/);
  assert.throws(() => allocateBatchAddresses('192.0.2.0/24', 1, []), /hợp lệ/);
  assert.throws(() => allocateBatchAddresses('192.0.2.1/24', 101, []), /100/);
  assert.throws(() => allocateBatchAddresses('126.255.255.254/1', 3, []), /không đủ/);
  assert.throws(() => allocateBatchAddresses('223.255.255.254/1', 3, []), /không đủ/);
});

test('TSV device paste resolves templates exactly, retains invalid editable values and rejects ambiguous tables', () => {
  const t = template(); t.name = 'Access';
  assert.deepEqual(parseBatchDeviceTable('Hostname\tMẫu\tIP/CIDR\nsw-01\tAccess\t192.0.2.1/24\nbad host\tAccess\t192.0.2.', [t]),
    [{ hostname: 'sw-01', templateId: t.id, managementCidr: '192.0.2.1/24' }, { hostname: 'bad host', templateId: t.id, managementCidr: '192.0.2.' }]);
  assert.throws(() => parseBatchDeviceTable('Hostname\tMẫu\nsw-01\tMissing', [t]), /mẫu duy nhất/);
  assert.throws(() => parseBatchDeviceTable('Hostname\tMẫu\nsw-01\tAccess', [t, { ...t, id: 'another' }]), /duy nhất/);
  assert.throws(() => parseBatchDeviceTable('Hostname\tHostname\tMẫu\na\tb\tAccess', [t]), /duy nhất/);
});

test('batch draft roundtrip retains design, overrides, selection and incomplete values but strips runtime evidence', () => {
  const batch = archiveBatch();
  const t = batch.templates[0]; const row = batch.devices[0];
  t.workspace.project.platform!.factoryReviewed = 'yes';
  const edited = effectiveBatchWorkspace(t, row); edited.project.platform!.dns = '192.0.2.';
  batch.devices[0] = recordDeviceEdit(t, row, edited);
  batch.devices[1].selected = false;
  const restored = readSwitchBatchDraft(serializeSwitchBatchDraft(batch));
  assert.equal(restored.devices[0].baselineOverrides.dns, '192.0.2.');
  assert.equal(restored.devices[1].selected, false);
  assert.equal(restored.devices[0].reviews, undefined);
  assert.equal(restored.templates[0].workspace.project.platform!.factoryReviewed, undefined);
  assert.equal(evaluateBatchDevice(restored.templates[0], restored.devices[1]).ready, false);
  assert.deepEqual(restored.templates[0].workspace.values, t.workspace.values);
});

test('batch draft rejects invalid references, unsafe fields, unsupported targets, future versions and oversized input', () => {
  const batch = archiveBatch();
  const raw = JSON.parse(serializeSwitchBatchDraft(batch));
  const invalid = (change: (copy: any) => void) => {
    const copy = structuredClone(raw); change(copy); assert.throws(() => readSwitchBatchDraft(JSON.stringify(copy)));
  };
  invalid((copy) => copy.version = 2);
  invalid((copy) => copy.batch.devices[0].templateId = 'missing');
  invalid((copy) => copy.batch.devices[1].id = copy.batch.devices[0].id);
  invalid((copy) => copy.batch.devices[0].selected = 'yes');
  invalid((copy) => copy.batch.devices[0].hostname = 'sw\nend');
  invalid((copy) => copy.batch.devices[0].baselineOverrides.factoryReviewed = 'yes');
  invalid((copy) => copy.batch.devices[0].baselineOverrides.unknown = 'x');
  invalid((copy) => copy.batch.devices = Array.from({ length: 101 }, () => copy.batch.devices[0]));
  invalid((copy) => copy.batch.templates[0].workspace.project.device.model = 'missing');
  assert.throws(() => readSwitchBatchDraft(' '.repeat(10 * 1024 * 1024 + 1)), /10 MiB/);
  const firewall = devices.find(({ os }) => os === 'FortiOS')!;
  assert.throws(() => newSwitchTemplate('FW', { project: { ...batch.templates[0].workspace.project,
    device: { ...deviceTarget(firewall), hostname: '' } }, values: {} }), /standalone/);
});

test('async ZIP exports selected ready devices with original CLI bytes and explicit manifest, and blocks invalid or canceled work', async () => {
  const batch = archiveBatch(); batch.devices[1].selected = false; batch.devices[1].hostname = '../bad';
  const bytes = await exportSwitchBatch(batch);
  const entries = unzipSync(bytes);
  const first = evaluateBatchDevice(batch.templates[0], batch.devices[0]);
  for (const file of first.result.files) assert.equal(strFromU8(entries[`devices/sw-01/${file.name}`]), file.text);
  assert.deepEqual(Object.keys(entries).filter((name) => !name.startsWith('devices/')).sort(), ['README.md', 'manifest.json']);
  const manifest = JSON.parse(strFromU8(entries['manifest.json']));
  assert.equal(manifest.devices.length, 1);
  assert.equal(manifest.devices[0].hostname, 'sw-01');
  assert.equal(manifest.devices[0].target.model, 'C1000-24T-4G-L');
  assert.ok(Object.keys(entries).every((name) => !name.includes('../')));
  await assert.rejects(exportSwitchBatch({ ...batch, devices: [] }), /Chọn ít nhất/);
  batch.devices[0].reviews = undefined;
  await assert.rejects(exportSwitchBatch(batch), /cần xác nhận/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(exportSwitchBatch(archiveBatch(), controller.signal), { name: 'AbortError' });
  const during = new AbortController();
  await assert.rejects(exportSwitchBatch(archiveBatch(), during.signal, () => during.abort()), { name: 'AbortError' });
});
