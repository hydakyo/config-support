import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantNetworkExample as example, assistantNetworkHaExample as haExample, isAssistantNetworkInput, runAssistantNetwork as run, updateAssistantNetwork as update } from '../src/assistantNetwork.ts';
import { createChangeBaseline } from '../src/assistantChangeRegistry.ts';
import { readNetworkIntent } from '../src/assistantNetworkInput.ts';

const core = 'devices/CORE-A/02-interfaces.cli';
const fw = 'devices/FW-A/02-interfaces.cli';
function output(source: string) {
  const result = run(source);
  assert.equal(result.ready, true, result.summary);
  return new Map(result.files.map(file => [file.name, file.text]));
}

test('offline topology compiles the same declared trunk and SVI evidence into vendor-specific files', () => {
  const result = output(example);
  assert.match(result.get(core)!, /interface Gi1\/0\/1\n[^]*?native vlan 90\n[^]*?allowed vlan 20,90/);
  assert.match(result.get(fw)!, /edit "port9"\n[^]*?set ip 198\.51\.100\.1 255\.255\.255\.0/);
  assert.match(result.get(fw)!, /edit "USERS"\n[^]*?set interface "port9"\n[^]*?set vlanid 20\n[^]*?set ip 192\.0\.2\.1/);
  assert.match(result.get('05-Verification.md')!, /CORE-A → FW-A qua L1/);
  assert.match(result.get('06-Rollback.md')!, /backup/);
  const manifest = JSON.parse(result.get('manifest.json')!);
  assert.deepEqual(manifest.devices.map((d: { linkIds: string[] }) => d.linkIds), [['L1'], ['L1']]);
  assert.equal(manifest.devices[1].build, '3704');
  assert.ok(manifest.devices[0].sources.length);
  assert.ok(![...result.keys()].some(k => k.includes('01-baseline.cli')));
  assert.deepEqual(output(JSON.stringify(readNetworkIntent(example))), result);
  assert.deepEqual(output(example.replaceAll(' ', '\t')), result);
});

test('per-host baseline opt-in and management address go through existing generators', () => {
  const result = output(example + '\nBaseline FW-A standard\nIP CORE-A 20 192.0.2.2/24');
  assert.match(result.get('devices/FW-A/01-baseline.cli')!, /set hostname "FW-A"/);
  assert.ok(!result.has('devices/CORE-A/01-baseline.cli'));
  assert.match(result.get(core)!, /interface Vlan20\n[^]*?ip address 192\.0\.2\.2 255\.255\.255\.0/i);
});

test('same VLAN must cross every trunk on the declared multihop path', () => {
  const three = example + '\nNode ACCESS-A C9300-24T 17.15.6\nLink L2 CORE-A Gi1/0/2 ACCESS-A Gi1/0/1 trunk 20,90 90\nPath FW-A ACCESS-A 20';
  assert.match(output(three).get('05-Verification.md')!, /FW-A → ACCESS-A qua L1 → L2/);
  const wrong = run(three.replace('Gi1/0/1 trunk 20,90 90', 'Gi1/0/1 access 90'));
  assert.equal(wrong.ready, false);
  assert.equal(wrong.files.length, 0);
  assert.match(wrong.summary, /chưa đi xuyên suốt/);
});

test('links require unique physical ports and honor catalog, hardware and Forti factory gates', () => {
  const cases = [
    [example.replace('Gi1/0/1', 'Gi1/0/999'), /cổng data/],
    [example.replace('C9300-24T', 'C9300-48UNKNOWN'), /SKU/],
    [example.replace('port9', 'ha'), /cổng data/],
    [example.replace('port9', 'x1'), /FortiLink/],
    [example.replace('3704', '3737'), /SKU/],
    [example + '\nNode ACC C9300-24T 17.15.6\nLink L2 CORE-A GigabitEthernet1/0/1 ACC Gi1/0/1 access 20', /nhiều link/],
    [example + '\nNode X C9300-24T 17.15.6', /không nối/],
    [example.replace('20,90 90', '20,90 30'), /native VLAN/],
    [example.replace('trunk 20,90 90', 'access 20,90'), /access/],
    [example.replace('IP FW-A 90', 'IP XX 90'), /chưa có/],
    [example.replace('198.51.100.1/24', '192.0.2.3/25'), /chồng lấn/],
    [example + '\nIP CORE-A 20 192.0.2.1/24', /bị trùng/],
    [example + '\nIP CORE-A 20 192.0.3.1/24', /hai subnet/],
    [example.replace('VLAN 20 USERS', 'VLAN 20 USERS\nVLAN 30 TEST'), /chưa được gán/],
    [example.replace('VLAN 20 USERS', 'VLAN 20 USERS\nVLAN 20 TEST'), /bị trùng/],
    [example + '\nđổi mật khẩu 77', /đúng cột/],
  ] as const;
  for (const [input, error] of cases) {
    const result = run(input);
    assert.equal(result.ready, false); assert.deepEqual(result.files, []); assert.match(result.summary, error);
  }
});

test('physical loops across independent switch links block the entire package', () => {
  const text = 'Topology\nNode A C9300-24T 17.15.6\nNode B C9300-24T 17.15.6\nVLAN 20 USERS\nLink L1 A Gi1/0/1 B Gi1/0/1 access 20\nLink L2 A Gi1/0/2 B Gi1/0/2 access 20';
  assert.match(run(text).summary, /vòng Layer 2/);
  assert.deepEqual(run(text).files, []);
});

test('hardware gates can only be acknowledged for a matching planning input and an explicitly reviewed hostname', () => {
  const arista = 'Topology\nNode ACC CCS-720XP-24Y6 4.34.9.2M\nNode CORE-A C9300-24T 17.15.6\nVLAN 20 USERS\nLink L1 CORE-A Gi1/0/1 ACC Ethernet1 access 20';
  const blocked = run(arista);
  assert.equal(blocked.ready, false);
  assert.deepEqual(blocked.factoryReviewHosts, ['ACC']);
  assert.deepEqual(blocked.files, []);
  assert.match(blocked.previewFiles?.find(f => f.name === 'devices/ACC/02-interfaces.cli')?.text ?? '', /switchport access vlan 20/);
  assert.match(blocked.stageFiles?.find(f => f.name === '02-Cabling.md')?.text ?? '', /L1 \| CORE-A \| Gi1\/0\/1 \| ACC \| Ethernet1/);
  const intent = readNetworkIntent(arista);
  assert.equal(run(JSON.stringify({ ...intent, factoryReviewed: true })).ready, false);
  assert.equal(run(arista, { input: arista, hosts: ['CORE-A'] }).ready, false);
  assert.equal(run(arista + '\n', { input: arista, hosts: ['ACC'] }).ready, false);
  const released = run(arista, { input: arista, hosts: ['ACC'] });
  assert.equal(released.ready, true, released.summary);
  assert.match(released.files.find(f => f.name === 'devices/ACC/02-interfaces.cli')!.text, /switchport access vlan 20/);
});

test('incremental edit is idempotent and scoped to the requested trunks', () => {
  const before = example + '\nNode ACC C9300-24T 17.15.6\nLink L2 CORE-A Gi1/0/2 ACC Gi1/0/1 trunk 20,90 90';
  const after = update(before, 'Thêm VLAN 200 tên SERVER vào link L1');
  const files = output(after);
  const intent = readNetworkIntent(after);
  assert.deepEqual(intent.links.map(l => l.vlans), [[20, 90, 200], [20, 90]]);
  assert.deepEqual(output(before).get('devices/ACC/02-interfaces.cli'), files.get('devices/ACC/02-interfaces.cli'));
  assert.match(files.get(fw)!, /edit "SERVER"\n[^]*?set vlanid 200/);
  assert.deepEqual(update(after, 'Thêm VLAN 200 tên SERVER vào link L1'), after);
  assert.throws(() => update(before, 'Thêm VLAN 200 tên SERVER vào link XX'), /trunk đã có/);
  assert.throws(() => update(before, 'Thêm VLAN 20 tên SERVER vào link L1'), /đang dùng tên/);
  assert.throws(() => update(before, 'Thêm VLAN 200 tên SERVER vào link L1 và bật OSPF'), /Nêu VLAN/);
});

test('malformed or unsupported manifest values fail closed and never enter native CLI', () => {
  const base = readNetworkIntent(example);
  for (const property of [{ cli: 'reload' }, { deployment: 'ha' }, { addresses: null }, { vlans: [{ id: 20, name: 'X\nshutdown' }] },
    { nodes: [{ ...base.nodes[0], hostname: '../escape' }, base.nodes[1]] },
    { nodes: [{ ...base.nodes[0], approved: true }, base.nodes[1]] }, { links: [{ ...base.links[0], a: { ...base.links[0].a, cli: 'set x' } }] }]) {
    const rejected = run(JSON.stringify({ ...base, ...property }));
    assert.equal(rejected.ready, false); assert.deepEqual(rejected.files, []);
  }
  assert.equal(isAssistantNetworkInput('Topology\nNode X'), true);
  assert.equal(isAssistantNetworkInput('Cấu hình cho core'), false);
  assert.equal(run('{ "kind": "network-topology"').ready, false);
  assert.match(run(JSON.stringify(base).replace('"mode":"trunk"','"mode":"access","mode":"trunk"')).summary, /khóa lặp/);
});

test('host-to-host change follows a unique trunk path and refuses ambiguous, access or missing paths', () => {
  const withAccess = example + '\nNode ACCESS-01 C9300-24T 17.15.6\nLink L2 CORE-A Gi1/0/2 ACCESS-01 Gi1/0/1 trunk 20,90 90';
  assert.deepEqual(readNetworkIntent(update(withAccess, 'Bổ sung VLAN 200 tên SERVER vào link l1, giữ nguyên toàn bộ cấu hình còn lại và cập nhật rollback.')).links[0].vlans,[20,90,200]);
  assert.deepEqual(readNetworkIntent(update(withAccess, 'Thêm VLAN 200 tên SERVER từ FW-A đến ACCESS-01')).links.map(l => l.vlans), [[20,90,200],[20,90,200]]);
  assert.throws(() => update(withAccess.replace('ACCESS-01 Gi1/0/1 trunk 20,90 90', 'ACCESS-01 Gi1/0/1 access 20'), 'Thêm VLAN 200 tên SERVER từ FW-A đến ACCESS-01'), /trunk/);
  const ambiguous = withAccess + '\nVLAN 75 TEST\nLink L3 ACCESS-01 Gi1/0/2 CORE-A Gi1/0/3 access 75';
  assert.throws(() => update(ambiguous, 'Thêm VLAN 200 tên SERVER từ FW-A đến ACCESS-01'), /nhiều đường/);
  assert.throws(() => update(withAccess,'Thêm VLAN 200 tên SERVER từ FW-A đến XX'), /hostname/);
});

test('a coupled FGCP and core plan stages only independently exported files until the Primary is proven', () => {
  const result = run(haExample);
  assert.equal(result.ready, false); assert.deepEqual(result.files, []);
  assert.equal(result.stage, 'ha-preparation');
  assert.deepEqual(result.factoryReviewHosts, ['HA-PREP:FW-A+FW-B']);
  const files = new Map(result.stageFiles!.map(f => [f.name, f.text]));
  assert.match(files.get(core)!, /interface Gi1\/0\/2/);
  assert.match(files.get('devices/FW-B/00-preflight-readonly.txt')!, /get system ha status/);
  assert.ok(![...files.keys()].some(k => k.includes('ha-node') || k.includes('cluster-baseline') || k === fw));
  const reviewed = run(haExample, { input: haExample, hosts: result.factoryReviewHosts });
  assert.equal(reviewed.ready, false);
  assert.match(reviewed.stageFiles!.find(f => f.name === 'devices/FW-B/02-ha-node-b.md')!.text, /set hostname "FW-B"/);
  assert.ok(!reviewed.stageFiles!.some(f => f.name.endsWith('.cli') && !f.name.includes('CORE-A')));
  const updated = readNetworkIntent(update(haExample, 'Thêm VLAN 200 tên SERVER từ CORE-A đến FW-A'));
  assert.deepEqual(updated.links.map(l => l.vlans), [[20,90,200],[20,90,200]]);
  for (const invalid of [haExample.replace('FW-B port9', 'FW-B port10'), haExample.replace('42 ha port16', '42 ha port9'),
    haExample.replace('Node FW-B FG-201G', 'Node FW-B FG-200G'), haExample + '\nIP FW-B 20 192.0.2.2/24']) {
    assert.deepEqual(run(invalid).files, []); assert.equal(run(invalid).stageFiles, undefined);
  }
});

function primaryCapture() {
  const primary = 'FW-B(Primary) #';
  const a = 'FG201GTST0000001', b = 'FG201GTST0000002';
  return [
    primary + ' get system status', 'Version: FortiGate-201G v7.6.7,build3704,260710 (GA.M)',
    'Serial-Number: ' + b, 'Hostname: FW-B', 'Operation Mode: NAT', 'Current virtual domain: root',
    'Virtual domains status: 1 in NAT mode, 0 in TP mode', 'Virtual domain configuration: disable', 'Current HA mode: a-p, primary',
    primary + ' get system ha status', 'HA Health Status: OK', 'Model: FortiGate-201G', 'Mode: HA A-P', 'Group Name: EDGE',
    'Group ID: 42', 'ses_pickup: enable', 'override: disable', 'Configuration Status:', a + ': in-sync', b + ': in-sync', 'HBDEV stats:',
    ...[a,b].flatMap(serial => [serial + ':', 'ha: physical/1000full, up', 'port16: physical/1000full, up']),
    'number of member: 2', 'FW-A, ' + a + ', HA cluster index = 1', 'FW-B, ' + b + ', HA cluster index = 0',
    'number of vcluster: 1', 'vcluster 1: work 169.254.0.2', 'Primary: ' + b + ', HA operating index = 0', 'Secondary: ' + a + ', HA operating index = 1',
    primary + ' show system interface', 'config system interface', 'edit "port9"', 'set type physical', 'next', 'end',
    primary + ' show system virtual-switch', 'config system virtual-switch', 'end',
    primary + ' show system switch-interface', 'config system switch-interface', 'end',
    primary + ' show system dhcp server', 'config system dhcp server', 'end',
    primary + ' show system ntp', 'config system ntp', 'end', primary,
  ].join('\n');
}

test('only matching current Primary evidence plus a separate port review releases a single shared CLI set', () => {
  const text = primaryCapture(), captures = [{ host: 'FW-B', phase: 'primary' as const, text }];
  const pending = run(haExample, undefined, captures);
  assert.equal(pending.stage, 'ha-preparation', pending.summary);
  assert.deepEqual(pending.factoryReviewHosts, ['HA-PORTS:FW-B']);
  const reviewed = { input: haExample, hosts: pending.factoryReviewHosts, captures };
  const ready = run(haExample, reviewed, captures);
  assert.equal(ready.ready, true, ready.summary);
  const shared = ready.files.filter(f => f.name.includes('/primary-FW-B/'));
  assert.deepEqual(shared.map(f => f.name).sort(), ['clusters/FW-A--FW-B/primary-FW-B/02-interfaces.cli', 'clusters/FW-A--FW-B/primary-FW-B/03-ha-cluster-baseline.cli']);
  assert.match(shared.find(f => f.name.endsWith('02-interfaces.cli'))!.text, /set vlanid 20/);
  assert.ok(ready.files.every(file => !file.text.includes('FG201GTST0000002: in-sync')));
  assert.equal(run(haExample, { ...reviewed, captures: [] }, captures).ready, false);
  assert.equal(run(haExample, reviewed, [{ ...captures[0], host: 'FW-A' }]).ready, false);
  for (const malformed of [text.replace('FW-B, FG201GTST0000002', 'FW-X, FG201GTST0000002'), text.replace('in-sync', 'out-of-sync'),
    text.replace('edit "port9"', 'edit "port3"'), text.replace('set type physical','set type vlan'),
    text.replaceAll('show system dhcp server\nconfig system dhcp server\nend\nFW-B(Primary) # ', ''), text.replace('config system virtual-switch', 'config system XXX')]) {
    const result = run(haExample, reviewed, [{ ...captures[0], text: malformed }]);
    assert.equal(result.ready, false); assert.deepEqual(result.files, []); assert.ok(!result.stageFiles, 'Malformed capture: '+malformed.split('\n').filter(line=>!text.split('\n').includes(line)).join(','));
  }
});

test('versioned project baselines reach the real shared HA renderer and keep the project and locked-field boundaries', () => {
  const device = { hostname:'FW-A', vendor:'fortinet', model:'FG-201G', version:'7.6.7', build:'3704' };
  const policy = createChangeBaseline({ id:'BANK', version:'1', project:'BANK-HQ', level:'project', device, target:'timeout quản trị 12 phút\nNTP chính 192.0.2.123', locked:['idleMinutes'] });
  const local = createChangeBaseline({ id:'SITE', version:'2', level:'device', project:'BANK-HQ', device, target:'NTP chính 192.0.2.124' });
  const intent = haExample.replace('Baseline FW-A standard', 'Project BANK-HQ\nBaseline FW-A BANK@1\nBaseline FW-A SITE@2\nOverride FW-A NTP chính 192.0.2.125');
  const captures = [{ host:'FW-B', phase:'primary' as const, text:primaryCapture() }];
  const runWith = (input:string) => run(input, {input,hosts:['HA-PORTS:FW-B'],captures}, captures, [policy,local]);
  const ready=runWith(intent);
  assert.equal(ready.ready, true, ready.summary);
  const cli=ready.files.find(f => f.name.endsWith('03-ha-cluster-baseline.cli'))!.text;
  assert.match(cli,/set admintimeout 12/); assert.match(cli,/set server "192\.0\.2\.125"/);
  const manifest = JSON.parse(ready.files.find(f => f.name === 'manifest.json')!.text);
  assert.equal(manifest.baselineSources['FW-A'].idleMinutes.source,'BANK@1');
  for (const bad of [intent.replace('Override FW-A NTP chính 192.0.2.125','Override FW-A timeout quản trị 30 phút'),
    intent.replace('Project BANK-HQ','Project WRONG'),intent.replace('BANK@1','BANK@2'),intent.replace('Baseline FW-A BANK','Baseline FW-B BANK')]) {
    const rejected=runWith(bad); assert.equal(rejected.ready,false); assert.deepEqual(rejected.files,[]); assert.equal(rejected.stageFiles,undefined);
  }
});
