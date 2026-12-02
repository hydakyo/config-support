import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantNetworkExample as example, assistantNetworkHaExample as haExample, isAssistantNetworkInput, runAssistantNetwork as run, updateAssistantNetwork as update } from '../src/assistantNetwork.ts';
import { createChangeBaseline } from '../src/assistantChangeRegistry.ts';
import { readNetworkIntent } from '../src/assistantNetworkInput.ts';
import { readBranchCli } from '../src/assistantServiceReadback.ts';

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

test('the topology compiler uses each existing switch adapter for logical LACP membership and cable pairs', () => {
  const samples = [
    ['C9300-24T 17.15.6', 'Po1', 'Gi1/0/1+Gi1/0/2', /channel-group 1 mode active/],
    ['C1000-8T-2G-L 15.2(7)E14', '1', 'Gi1/0/1+Gi1/0/2', /channel-group 1 mode active/],
    ['C1200-24T-4G 4.1.9.94', '1', 'gi1/0/1+gi1/0/2', /channel-group 1 mode auto/],
    ['N9K-C93180YC-FX3 10.4(8)M', '1', 'Ethernet1/1+Ethernet1/2', /channel-group 1 mode active/],
    ['JL724A 10.13.1000', '1', '1/1/1+1/1/2', /interface lag 1\s+lacp mode active/],
    ['JL253A WC.16.11.0027', '1', '1+2', /trunk 1,2 Trk1 lacp/],
    ['JL828A 7.1.070 R6351P02-US', '1', 'GigabitEthernet1/0/1+GigabitEthernet1/0/2', /link-aggregation mode dynamic/],
    ['EX4100-24T 23.4R2-S7', 'ae0', 'ge-0/0/0+ge-0/0/1', /aggregated-ether-options lacp active/],
    ['CCS-720XP-24Y6 4.34.9.2M', 'Port-channel1', 'Ethernet1+Ethernet2', /channel-group 1 mode active/],
    ['FS-124F 7.6.6 1137', 'FABRIC', 'port1+port2', /edit "FABRIC"\s+set mode lacp-active/],
    ['S5735-L24T4XE-A-V2 V600R024C10', '1', 'GE1/0/1+GE1/0/2', /interface Eth-Trunk 1\s+mode lacp-static/],
  ] as const;
  for (const [node, lag, ports, cli] of samples) {
    const allowed = lag === 'ae0' ? '20,90' : '20,90 90';
    const input = `Topology\nNode SW-A ${node}\nNode SW-B ${node}\nVLAN 20 USERS\nVLAN 90 NATIVE\nLACP L1 SW-A ${lag} ${ports} SW-B ${lag} ${ports} trunk ${allowed}\nPath SW-A SW-B 20`;
    const beforeReview = run(input);
    const result = run(input, { input, hosts: beforeReview.factoryReviewHosts });
    assert.equal(result.ready, true, node + ' · ' + result.summary);
    for (const host of ['SW-A', 'SW-B']) assert.match(result.files.find(f => f.name === `devices/${host}/02-interfaces.cli`)?.text ?? '', cli, node);
    for (const [index, member] of ports.split('+').entries()) {
      assert.ok(result.files.find(f => f.name === '02-Cabling.md')?.text.includes(`L1/${index + 1} | SW-A | ${member} | SW-B | ${member}`), node);
    }
    assert.match(result.files.find(f => f.name === '05-Verification.md')!.text, /SW-A → SW-B qua L1/);
  }
});

const haLacp = haExample.replace('Link L1 CORE-A Gi1/0/1 FW-A port9', 'LACP L1 CORE-A Po1 Gi1/0/1-2 FW-A FABRIC port9-10')
  .replace('Link L2 CORE-A Gi1/0/2 FW-B port9', 'LACP L2 CORE-A Po2 Gi1/0/3-4 FW-B FABRIC port9-10');

test('HA LACP reserves member ports, enforces separate groups and matches the shared VLANs across both nodes', () => {
  const pending = run(haLacp);
  assert.equal(pending.stage, 'ha-preparation', pending.summary);
  assert.match(pending.previewFiles?.find(file => file.name === 'clusters/FW-A--FW-B/02-interfaces.cli')?.text ?? '', /set lacp-ha-secondary enable/);
  assert.equal(run(haLacp.replace('ha port16 on', 'ha port16 on disable')).previewFiles?.some(f => f.text.includes('set lacp-ha-secondary disable')), true);
  const changed = readNetworkIntent(update(haLacp, 'Thêm VLAN 200 tên SERVER từ CORE-A đến FW-A'));
  assert.deepEqual(changed.links.map(l => l.vlans), [[20,90,200],[20,90,200]]);
  const rewired = update(haLacp, 'Đổi cổng thành viên LACP của CORE-A trên link L2 thành Gi1/0/5-6. Đổi nhóm LACP của CORE-A trên link L2 thành Po3.');
  const rewiredFiles = new Map(run(rewired).stageFiles?.map(f => [f.name, f.text]));
  assert.match(rewiredFiles.get('02-Cabling.md') ?? '', /L2\/2 \| CORE-A \| Gi1\/0\/6 \| FW-B \| port10/);
  const rewiredCli = run(rewired).previewFiles?.find(f => f.name === core)?.text ?? '';
  assert.match(rewiredCli, /channel-group 1 mode active/);
  assert.match(rewiredCli, /channel-group 3 mode active/);
  assert.doesNotMatch(rewiredCli, /channel-group 2 mode active/);
  const oneSided = readNetworkIntent(haLacp);
  delete oneSided.links[0].b.members;
  const cases = [
    [JSON.stringify(oneSided), /cả hai đầu link LACP/],
    [haLacp.replace('FW-B FABRIC port9-10', 'FW-B FABRIC port9-11'), /số cổng LACP bằng nhau/],
    [haLacp.replace('FW-B FABRIC port9-10', 'FW-B FABRIC port10-11'), /cần đối xứng/],
    [haLacp.replace('Po2 Gi1/0/3-4', '1 Gi1/0/3-4'), /LACP/],
    [haLacp.replace('Gi1/0/1-2', 'Gi1/0/1+Gi1/0/1'), /bị lặp/],
    [haLacp.replaceAll('port9-10', 'port9+ha'), /cổng LACP port9 \+ ha/],
    [haLacp + '\nAccess CORE-A Gi1/0/2 20', /đã gán cho link/],
    [haLacp + '\nWAN FW-A port10 203.0.113.2/29', /đã dùng cho link/],
    [haLacp.replace('ha port16 on', 'ha port10 on'), /hai cổng heartbeat riêng/],
    [haLacp.replace('LACP L2 CORE-A', 'LACP L2 ACC') + '\nNode ACC C9300-24T 17.15.6\nLink UPLINK CORE-A Gi1/0/8 ACC Gi1/0/8 access 90', /VLAN 20 bị đứt giữa các nhóm link/],
  ] as const;
  for (const [ input, rejection ] of cases) {
    const result = run(input);
    assert.equal(result.ready, false);
    assert.match(result.summary, rejection);
    assert.deepEqual(result.files, []);
    assert.equal(result.previewFiles, undefined);
  }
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

test('a coupled FGCP and core plan previews nodes and shared CLI while withholding those files from the preparation ZIP', () => {
  const result = run(haExample);
  assert.equal(result.ready, false); assert.deepEqual(result.files, []);
  assert.equal(result.stage, 'ha-preparation');
  assert.deepEqual(result.factoryReviewHosts, ['HA-PREP:FW-A+FW-B']);
  const files = new Map(result.stageFiles!.map(f => [f.name, f.text]));
  assert.match(files.get(core)!, /interface Gi1\/0\/2/);
  assert.match(files.get('devices/FW-B/00-preflight-readonly.txt')!, /get system ha status/);
  assert.ok(![...files.keys()].some(k => k.includes('ha-node') || k.includes('cluster-baseline') || k === fw));
  const previews = new Map(result.previewFiles?.map(file => [file.name, file]));
  for (const [node, path] of [['FW-A', '01-ha-node-a.cli'], ['FW-B', '02-ha-node-b.cli']]) {
    const preview = previews.get(`devices/${node}/${path}`)!;
    assert.match(preview.steps?.[0]?.cli ?? '', new RegExp(`set hostname "${node}"`));
    assert.match(preview.steps?.[1]?.cli ?? '', /set hbdev "ha" 150 "port16" 100/);
    assert.doesNotMatch(preview.text, /set password/);
  }
  assert.match(previews.get('clusters/FW-A--FW-B/02-interfaces.cli')!.text, /set vlanid 20/);
  assert.match(previews.get('clusters/FW-A--FW-B/03-ha-cluster-baseline.cli')!.text, /set admintimeout 5/);
  assert.doesNotMatch(previews.get('clusters/FW-A--FW-B/03-ha-cluster-baseline.cli')!.text, /set hostname/);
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

function primaryCapture(wanPorts: string[] = [], active: 'FW-A' | 'FW-B' = 'FW-B') {
  const primary = active + '(Primary) #';
  const a = 'FG201GTST0000001', b = 'FG201GTST0000002';
  const first = active === 'FW-A' ? a : b, second = active === 'FW-A' ? b : a;
  return [
    primary + ' get system status', 'Version: FortiGate-201G v7.6.7,build3704,260710 (GA.M)',
    'Serial-Number: ' + first, 'Hostname: ' + active, 'Operation Mode: NAT', 'Current virtual domain: root',
    'Virtual domains status: 1 in NAT mode, 0 in TP mode', 'Virtual domain configuration: disable', 'Current HA mode: a-p, primary',
    primary + ' get system ha status', 'HA Health Status: OK', 'Model: FortiGate-201G', 'Mode: HA A-P', 'Group Name: EDGE',
    'Group ID: 42', 'ses_pickup: enable', 'override: disable', 'Configuration Status:', a + ': in-sync', b + ': in-sync', 'HBDEV stats:',
    ...[a,b].flatMap(serial => [serial + ':', 'ha: physical/1000full, up', 'port16: physical/1000full, up']),
    'number of member: 2', 'FW-A, ' + a + ', HA cluster index = ' + (a === first ? 0 : 1), 'FW-B, ' + b + ', HA cluster index = ' + (b === first ? 0 : 1),
    'number of vcluster: 1', 'vcluster 1: work 169.254.0.2', 'Primary: ' + first + ', HA operating index = 0', 'Secondary: ' + second + ', HA operating index = 1',
    primary + ' show system interface', 'config system interface',
    ...['port9', ...wanPorts].flatMap(port => [`edit "${port}"`, 'set type physical', 'next']), 'end',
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
  assert.ok(!pending.previewFiles?.some(file => /ha-node|primary-FW-B/.test(file.name)));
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

test('HA LACP requires physical member evidence and compiles a policy from the native aggregate address', () => {
  const input = haLacp + '\nPermitOnly FW-A 90 HTTPS 192.0.2.55';
  const captures = [{ host: 'FW-B', phase: 'primary' as const, text: primaryCapture(['port10']) }];
  const pending = run(input, undefined, captures);
  assert.deepEqual(pending.factoryReviewHosts, ['HA-PORTS:FW-B'], pending.summary);
  assert.equal(pending.ready, false);
  const finished = run(input, { input, hosts: pending.factoryReviewHosts, captures }, captures);
  assert.equal(finished.ready, true, finished.summary);
  assert.match(finished.files.find(f => f.name.endsWith('primary-FW-B/service/FW-B-services.cli'))?.text ?? '', /set srcintf "FABRIC"\s+set dstintf "USERS"/);
  const incomplete = run(input, undefined, [{ ...captures[0], text: primaryCapture() }]);
  assert.equal(incomplete.stageFiles, undefined);
  assert.match(incomplete.summary, /Đọc đầy đủ interface vật lý/);
});

const haWan = haExample + '\nWAN FW-A port19 203.0.113.2/29\nRoute FW-A 1 0.0.0.0/0 203.0.113.1 port19' +
  '\nEgress FW-A 77 20 HTTPS 198.18.1.20/32 port19 accept on\nPermitOnly FW-A 90 HTTPS 192.0.2.55';
const clusterDir = 'clusters/FW-A--FW-B/';

test('FGCP WAN is one shared IPv4 design with both cables and services exported only for the reviewed Primary', () => {
  const proposed = run(haWan);
  assert.equal(proposed.stage, 'ha-preparation', proposed.summary);
  const draft = new Map(proposed.previewFiles?.map(file => [file.name, file.text]));
  assert.match(draft.get(clusterDir + '02-interfaces.cli')!, /edit "port19"[\s\S]*set ip 203\.0\.113\.2 255\.255\.255\.248/);
  const proposedPolicy = readBranchCli(draft.get(clusterDir + 'service/FW-A-services.cli')!);
  assert.equal(proposedPolicy.get('router static')?.get('1')?.get('gateway'), '203.0.113.1');
  assert.equal(proposedPolicy.get('firewall policy')?.get('77')?.get('nat'), 'enable');
  assert.equal(proposedPolicy.get('firewall policy')?.get('90')?.get('nat'), 'disable');
  assert.ok(proposed.stageFiles?.every(file => !file.name.includes('/service/')));
  const cabling = proposed.stageFiles?.find(file => file.name === '02-Cabling.md')?.text ?? '';
  for (const host of ['FW-A', 'FW-B']) assert.ok(cabling.includes(`| ${host} | port19 | 203.0.113.2/29 | TBD | TBD | IP dùng chung FW-A/FW-B |`));

  const captures = [{ host: 'FW-B', phase: 'primary' as const, text: primaryCapture(['port19']) }];
  const pending = run(haWan, undefined, captures);
  assert.deepEqual(pending.factoryReviewHosts, ['HA-PORTS:FW-B']);
  assert.ok(pending.stageFiles?.every(file => !file.name.includes('/primary-') && !file.name.includes('/service/')));
  const review = { input: haWan, hosts: pending.factoryReviewHosts, captures };
  const final = run(haWan, review, captures);
  assert.equal(final.ready, true, final.summary);
  const files = new Map(final.files.map(file => [file.name, file.text]));
  const active = clusterDir + 'primary-FW-B/';
  assert.deepEqual([...files.keys()].filter(name => name.endsWith('-services.cli')), [active + 'service/FW-B-services.cli']);
  assert.equal(files.get(active + 'service/FW-B-services.cli'), draft.get(clusterDir + 'service/FW-A-services.cli'));
  assert.match(files.get(active + 'service/00-Precheck.md')!, /Primary phải còn là FW-B/);
  assert.match(files.get(active + 'service/06-Rollback.md')!, /delete 77[\s\S]*config router static[\s\S]*delete 1/);
  assert.ok(files.get('03-Implementation.md')?.includes(active + 'service/FW-B-services.cli'));
  assert.ok(files.get('06-Rollback.md')?.includes(active + 'service/06-Rollback.md'));
  const manifest = JSON.parse(files.get('manifest.json')!);
  assert.equal(manifest.uplinks.length, 1);
  assert.equal(manifest.clusters[0].primary, 'FW-B');
  assert.ok(manifest.devices.filter((node: { hostname: string }) => node.hostname.startsWith('FW-'))
    .every((node: { ports: string[] }) => node.ports.includes('port19')));

  const switched = [{ host: 'FW-A', phase: 'primary' as const, text: primaryCapture(['port19'], 'FW-A') }];
  const switchedDraft = run(haWan, review, switched);
  assert.deepEqual(switchedDraft.factoryReviewHosts, ['HA-PORTS:FW-A']);
  assert.ok(switchedDraft.stageFiles?.every(file => !file.name.includes('/service/')));
  const switchedFinal = run(haWan, { input: haWan, hosts: switchedDraft.factoryReviewHosts, captures: switched }, switched);
  assert.deepEqual(switchedFinal.files.filter(file => file.name.endsWith('-services.cli')).map(file => file.name),
    [clusterDir + 'primary-FW-A/service/FW-A-services.cli']);
});

test('FGCP WAN rejects node-specific edits, reserved links, missing WAN evidence and policy/route conflicts', () => {
  for (const [input, expected] of [
    [haWan.replace('WAN FW-A', 'WAN FW-B'), /node đại diện FW-A/],
    [haWan.replaceAll('port19', 'port16'), /đang là heartbeat/],
    [haWan.replaceAll('port19', 'port9'), /Cổng WAN.*đã dùng/],
    [haWan.replace('203.0.113.1 port19', '203.0.114.1 port19'), /Gateway phải là host khác trên subnet/],
    [haWan + '\nWAN FW-A port20 203.0.113.10/29\nRoute FW-A 5 198.18.1.20/32 203.0.113.9 port20', /chọn route 5 qua port20/],
  ] as const) {
    const result = run(input);
    assert.match(result.summary, expected);
    assert.deepEqual(result.files, []);
    assert.equal(result.previewFiles, undefined);
  }
  const noWan = [{ host: 'FW-B', phase: 'primary' as const, text: primaryCapture() }];
  const missing = run(haWan, { input: haWan, hosts: ['HA-PORTS:FW-B'], captures: noWan }, noWan);
  assert.match(missing.summary, /đầy đủ interface vật lý/);
  assert.deepEqual(missing.files, []);
});

const sdwanRows = '\nWAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1\nWAN FW-A port20 198.18.1.2/29 gateway 198.18.1.1' +
  '\nSD-WAN FW-A INTERNET PORT19,Port20 203.0.113.10,203.0.113.11 70';
const sdwanOrder = haExample + sdwanRows + '\nEgress FW-A 77 20 HTTPS 198.18.2.20/32 internet accept on';

test('FGCP SD-WAN previews both WANs and releases the same zone, route and policy only for the observed Primary', () => {
  const draft = run(sdwanOrder);
  assert.equal(draft.stage, 'ha-preparation', draft.summary);
  assert.ok(draft.stageFiles?.every(file => !file.name.includes('/service/')));
  const preview = draft.previewFiles?.find(file => file.name.endsWith('-services.cli'))!.text ?? '';
  assert.match(preview, /config members\s+edit 1\s+set interface "port19"\s+set zone "INTERNET"\s+set gateway 203\.0\.113\.1[\s\S]*edit 2\s+set interface "port20"\s+set zone "INTERNET"\s+set gateway 198\.18\.1\.1/);
  assert.match(preview, /edit "WAN-PING"[\s\S]*set server "203\.0\.113\.10" "203\.0\.113\.11"\s+set members 1 2[\s\S]*set priority-members 1 2/);
  assert.doesNotMatch(preview, /config system interface/);
  const service = readBranchCli(preview.slice(preview.indexOf('config router static')));
  assert.equal(service.get('router static')?.get('70')?.get('sdwan-zone'), '"INTERNET"');
  assert.equal(service.get('firewall policy')?.get('77')?.get('dstintf'), '"INTERNET"');
  assert.equal(service.get('firewall policy')?.get('77')?.get('nat'), 'enable');

  const captures = [{ host: 'FW-B', phase: 'primary' as const, text: primaryCapture(['port19', 'port20']) }];
  const ready = run(sdwanOrder, { input: sdwanOrder, hosts: ['HA-PORTS:FW-B'], captures }, captures);
  assert.equal(ready.ready, true, ready.summary);
  const files = new Map(ready.files.map(({ name, text }) => [name, text]));
  const primary = clusterDir + 'primary-FW-B/';
  const directory = primary + 'service/';
  assert.deepEqual([...files.keys()].filter(name => name.endsWith('-services.cli')), [directory + 'FW-B-services.cli']);
  assert.equal(files.get(directory + 'FW-B-services.cli'), preview);
  const interfaces = readBranchCli(files.get(primary + '02-interfaces.cli')!).get('system interface');
  assert.equal(interfaces?.get('port19')?.get('ip'), '203.0.113.2 255.255.255.248');
  assert.equal(interfaces?.get('port20')?.get('ip'), '198.18.1.2 255.255.255.248');
  assert.match(files.get(directory + '00-Precheck.md')!, /Primary phải còn là FW-B[\s\S]*FGCP A\/P FW-A\/FW-B/);
  assert.match(files.get(directory + '05-Verification.md')!, /diagnose sys sdwan health-check/);
  assert.match(files.get(directory + '06-Rollback.md')!, /delete 77[\s\S]*delete 70[\s\S]*delete "WAN-PING"[\s\S]*delete "INTERNET"/);
  assert.match(files.get(directory + '07-Validation.md')!, /đích DST_P77 → INTERNET qua default route 70/);
  assert.match(files.get('05-Verification.md')!, /SNAT dùng IP port19 203\.0\.113\.2 hoặc port20 198\.18\.1\.2/);
  const manifest = JSON.parse(files.get('manifest.json')!);
  assert.deepEqual(manifest.sdwan, [{ host: 'FW-A', zone: 'INTERNET', members: ['port19', 'port20'], probes: ['203.0.113.10', '203.0.113.11'], routeId: 70 }]);
  assert.ok(manifest.devices.filter((node: { hostname: string }) => node.hostname.startsWith('FW-'))
    .every((node: { ports: string[] }) => ['port19', 'port20'].every(port => node.ports.includes(port))));

  const missing = [{ ...captures[0], text: primaryCapture(['port19']) }];
  assert.match(run(sdwanOrder, undefined, missing).summary, /đầy đủ interface vật lý/);
});

test('SD-WAN alone on a standalone topology does not grant traffic or add a second underlay block', () => {
  const result = output(example + sdwanRows);
  const cli = result.get('devices/FW-A/service/FW-A-services.cli')!;
  assert.match(cli, /config system sdwan[\s\S]*set sdwan-zone "INTERNET"/);
  assert.doesNotMatch(cli, /config firewall policy|config system interface/);
});

test('topology SD-WAN refuses incomplete gateway, collisions and contradictory forwarding', () => {
  for (const [input, expected] of [
    [sdwanOrder.replace(' gateway 198.18.1.1', ''), /cần IPv4\/CIDR và gateway/],
    [sdwanOrder.replace('gateway 198.18.1.1', 'gateway 198.18.2.1'), /gateway cùng subnet/],
    [sdwanOrder.replace('PORT19,Port20', 'PORT19,port19'), /hai cổng khác nhau/],
    [sdwanOrder.replace('SD-WAN FW-A', 'SD-WAN FW-B'), /node đại diện FW-A/],
    [sdwanOrder.replace('INTERNET PORT19', 'USERS PORT19'), /trùng tên interface/],
    [sdwanOrder.replace('internet accept on', 'port19 accept on'), /Policy qua SD-WAN phải dùng zone INTERNET/],
    [sdwanOrder + '\nRoute FW-A 70 198.18.3.0/24 198.51.100.2 port9', /Route trùng ID 70/],
    [sdwanOrder + '\nRoute FW-A 71 0.0.0.0/0 198.51.100.2 port9', /prefix của default route/],
    [sdwanOrder + '\nRoute FW-A 72 198.18.3.0/24 203.0.113.1 port19', /member SD-WAN/],
    [sdwanOrder + '\nRoute FW-A 73 198.18.2.0/24 198.51.100.2 port9', /DST_P77.*chọn route 73 qua port9/],
    [sdwanOrder + '\nRoute FW-A 74 203.0.113.10/32 198.51.100.2 port9', /ping health-check.*chọn route 74 qua port9/],
  ] as const) {
    const refused = run(input);
    assert.match(refused.summary, expected);
    assert.deepEqual(refused.files, []);
    assert.equal(refused.previewFiles, undefined);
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
