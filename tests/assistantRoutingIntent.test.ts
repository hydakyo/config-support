import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routingExamples as example, runRoutingIntent as run } from '../src/assistantRoutingIntent.ts';
import type { WorkspaceDraft } from '../src/draft.ts';

test('routing emits a scoped greenfield OSPFv2 host wildcard or leaves an unqualified request in review', () => {
  const ok = run(example.ospf)!;
  const file = ok.files.find(f => f.name.endsWith('.cli'));
  assert.match(file!.name,/CORE-X/);
  assert.match(file!.text,/interface Vlan100\n ip address 192.0.2.1 255.255.255.0/);
  assert.match(file!.text,/router ospf 2\n router-id 198.51.100.1\n network 192.0.2.1 0.0.0.0 area 0/);
  const hold = run(example.ospf.replace('Thiết bị mới','Trên'))!;
  assert.ok(!hold.files.some(f=>f.name.endsWith('.cli')));
  assert.deepEqual(hold.previewFiles, [file]);
  assert.match(hold.files.find(f=>f.name==='01-Routing-Review.md')!.text,/router ospf 2/);
});
test('direct eBGP peer binds grounded interface, subnet and only IPv4 unicast', () => {
  const ok = run(example.bgp)!;
  const cli = ok.files.find(f => f.name.endsWith('.cli'))!.text;
  assert.match(cli,/set as 64512/); assert.match(cli,/edit "192.0.2.2"/); assert.match(cli,/set interface "port9"/);
  assert.match(cli,/set activate6 disable/); assert.doesNotMatch(cli,/config (?:network|redistribute)/);
  for(const text of [example.bgp.replace('Thiết bị mới ',''), example.bgp.replace(', trên port9 192.0.2.1/24 VRF 0','')]){
    const held=run(text)!;assert.ok(!held.files.some(f=>f.name.endsWith('.cli')));assert.match(held.files[1].text,/config router bgp/);
  }
});
test('eBGP uses one matching connected interface from the exact bound draft', () => {
  const draft: WorkspaceDraft = { project: {
    device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'EDGE-2' },
    profile: 'standard', baseline: {}, physical: [{ port: 'port9', alias: '', cidr: '192.0.2.1/24' }], aggregates: [], vlans: [],
  }, values: {} };
  const prompt = 'FG-201G FortiOS 7.6.7 hostname EDGE-2, tạo BGP local AS 64512 và neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1.';
  const match = run(prompt, draft)!;
  assert.match(match.previewFiles![0].text, /set interface "port9"/);
  assert.match(match.summary, /192\.0\.2\.1\/24.*EDGE-2/);
  assert.ok(!match.files.some(({ name }) => name.endsWith('.cli')));
  assert.equal(run(prompt.replace('EDGE-2', 'EDGE-3'), draft)!.previewFiles, undefined);
});
test('routing rejects conflicting AS, addresses, SKU, extra operations, unsupported VRF or VLAN',()=>{
  for(const text of [example.bgp.replace('64513','64512'),example.bgp.replace('port9','port88'),example.bgp.replace('VRF 0','VRF 4'),example.bgp.replace('192.0.2.2','198.51.100.2'),
    example.bgp.replace('FG-201G','FG-60F'),example.bgp.replace('7.6.7','7.6.6'),example.ospf.replace('VLAN 100 ','VLAN 9999 '),example.ospf.replace('process 2','process 0'),
    example.ospf.replace('192.0.2.1/24','192.0.2.0/24'),example.ospf+' và BGP 65001',example.bgp+'\nset password test',example.ospf.replace('C9300-24T','FG-201G')]) assert.throws(()=>run(text));
  assert.equal(run('Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-A, Syslog và NTP'),undefined);
});
