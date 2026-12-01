import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantBranchExample, assistantNetworkExample, readNetworkIntent } from '../src/assistantNetworkInput.ts';
import { planningTableText } from '../src/assistantPlanningTable.ts';
import { runAssistantNetwork, updateAssistantNetwork } from '../src/assistantNetwork.ts';

const job = 'Thêm VLAN 230 tên CAMERA từ CORE-A đến FW-A, cổng access Gi1/0/10 trên CORE-A, gateway 10.23.0.1/24 trên FW-A, chỉ cho phép HTTPS tới máy chủ 198.51.100.25';

test('branch design binds switch access, trunk, gateway, no-NAT policy, return gateway and rollback in the same delivery', () => {
  const result = runAssistantNetwork(assistantBranchExample);
  assert.equal(result.ready, true, result.summary);
  const files = new Map(result.files.map(f => [f.name, f.text]));
  const access = files.get('devices/ACCESS-01/02-interfaces.cli')!;
  assert.match(access, /interface Gi1\/0\/10\n switchport\n switchport mode access\n switchport access vlan 230/);
  assert.match(access, /interface Gi1\/0\/11\n switchport\n switchport mode access\n switchport access vlan 90/);
  assert.match(files.get('devices/FW-BR/02-interfaces.cli')!, /set vlanid 230[\s\S]*set ip 192\.0\.2\.1 255\.255\.255\.0/);
  const policy = files.get('devices/FW-BR/service/FW-BR-services.cli')!;
  assert.match(policy, /set subnet 198\.51\.100\.25 255\.255\.255\.255/);
  assert.match(policy, /set srcintf "CAMERA"\s+set dstintf "port9"/);
  assert.match(policy, /set service "HTTPS"\s+set logtraffic all\s+set nat disable/);
  assert.match(files.get('03-Implementation.md')!, /198\.51\.100\.1/);
  assert.match(files.get('devices/FW-BR/service/06-Rollback.md')!, /delete 230/);
  assert.ok(files.get('devices/FW-BR/01-baseline.cli'));
  assert.deepEqual(JSON.parse(files.get('manifest.json')!).services, readNetworkIntent(assistantBranchExample).services);
});

test('one chat amendment is idempotent, and an explicit correction only changes the requested service', () => {
  const first = updateAssistantNetwork(assistantNetworkExample, job);
  assert.equal(updateAssistantNetwork(first, job), first);
  const revised = updateAssistantNetwork(first, 'Đổi policy VLAN 230 thành SSH tới máy chủ 198.51.100.26');
  const old = readNetworkIntent(first), changed = readNetworkIntent(revised);
  assert.deepEqual({...old, services: changed.services}, changed);
  assert.deepEqual(changed.services, [{firewall: 'FW-A', sourceVlan: 230, service: 'SSH', destination: '198.51.100.26'}]);
  assert.throws(() => updateAssistantNetwork(first, 'Chỉ cho phép SSH từ VLAN 230 đến 198.51.100.26'), /hai khai báo/);
  assert.throws(() => updateAssistantNetwork(first, job.replace('10.23.0.1','10.23.0.9')), /mâu thuẫn/);
});

test('overlapping access assignments, ambiguous or off-link endpoints and unsupported scopes withhold the entire package', () => {
  for (const input of [
    assistantBranchExample.replace('Gi1/0/10 230', 'Gi1/0/1 230'),
    assistantBranchExample.replace('Gi1/0/11 90', 'Gi1/0/10 90'),
    assistantBranchExample.replace('Gi1/0/11 90', 'Gi1/0/11 800'),
    assistantBranchExample.replace('198.51.100.25', '198.51.100.255'),
    assistantBranchExample.replace('198.51.100.25', '198.51.100.1'),
    assistantBranchExample.replace('198.51.100.25', '192.0.2.45'),
    assistantBranchExample.replace('198.51.100.25', '203.0.113.25'),
    assistantBranchExample.replace('PermitOnly FW-BR', 'PermitOnly ACCESS-01'),
    assistantBranchExample.replace('PermitOnly FW-BR', 'PermitOnly FW-UNKNOWN'),
    assistantBranchExample.replace('HTTPS', 'ANY'),
    assistantBranchExample + '\nPermitOnly FW-BR 230 SSH 198.51.100.26',
  ]) {
    const result = runAssistantNetwork(input);
    assert.equal(result.ready, false, input);
    assert.deepEqual(result.files, []);
    assert.equal(result.stageFiles, undefined);
  }
});

test('forwarding checks work with source on a native VLAN and destination on a tagged VLAN', () => {
  const input = assistantBranchExample.replace('230 HTTPS 198.51.100.25','90 DNS 192.0.2.40');
  const result = runAssistantNetwork(input);
  assert.equal(result.ready, true, result.summary);
  const cli = result.files.find(f => f.name.endsWith('services.cli'))!.text;
  assert.match(cli, /set srcintf "port9"\s+set dstintf "CAMERA"/);
  assert.match(cli, /set service "DNS"/);
});

test('reordered workbook columns retain device, source VLAN, allowed service and access port bindings', () => {
  const planning = planningTableText([
    ...assistantBranchExample.split('\n').filter(row => !/^(Access|PermitOnly) /.test(row)),
    'Server IPv4\tSource VLAN\tFirewall\tOnly service',
    '198.51.100.25\t230\tFW-BR\tHTTPS',
    'VLAN ID\tCổng access\tHostname', '230\tGi1/0/10\tACCESS-01', '90\tGi1/0/11\tACCESS-01',
  ]);
  assert.deepEqual(runAssistantNetwork(planning).files, runAssistantNetwork(assistantBranchExample).files);
});

test('a second firewall on the source VLAN makes exclusive enforcement ambiguous', () => {
  const dual = assistantBranchExample + [
    '', 'Node FW-OTHER FG-201G 7.6.7 3704', 'Link L2 ACCESS-01 Gi1/0/2 FW-OTHER port9 access 230',
    'IP FW-OTHER 230 192.0.2.254/24',
  ].join('\n');
  const result = runAssistantNetwork(dual);
  assert.equal(result.ready, false);
  assert.match(result.summary, /nhiều firewall/);
  assert.deepEqual(result.files, []);
});
