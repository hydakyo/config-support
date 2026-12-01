import test from 'node:test';
import assert from 'node:assert/strict';
import { runLocalWorkOrder, changeExample } from '../src/assistantWorkOrder.ts';
import { assistantNetworkExample, assistantNetworkHaExample } from '../src/assistantNetwork.ts';
import { fortiServiceExample } from '../src/assistantFortiServices.ts';
import { fortiVpnExample, fortiSdwanExample } from '../src/assistantFortiWan.ts';
import { planningTableText } from '../src/assistantPlanningTable.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
const draft: WorkspaceDraft = {
  project: {
    device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'FW-HQ' },
    baseline: {}, profile: 'standard', physical: [], aggregates: [], vlans: []
  }, values: {}
};
const capture = { name: 'running-config.cfg', text: 'config system global\n    set hostname "FW-HQ"\n    set admintimeout 5\nend' };
const run = (text: string, files: { name: string, text: string }[] = []) => runLocalWorkOrder(text, files, draft, false)!;
test('chat binds device from request and capture and exposes minimal reversible delta', () => {
  const result = run('Đổi timeout 10 phút cho FortiGate 201G chạy FortiOS 7.6.7 theo running-config đính kèm', [capture]);
  assert.match(result.files.find(f => f.name.includes('-delta.cli'))!.text, /set admintimeout 10/);
  assert.match(result.files.find(f => f.name.includes('-rollback.cli'))!.text, /set admintimeout 5/);
  assert.equal(run(changeExample.replace('FW-HQ', 'OTHER'), [capture]).files.length, 0);
  assert.match(run(changeExample.replace('Brownfield', 'Compliance'), [capture]).files[0].name, /\.md$/);
});
test('handles attached baseline + explicit override with source and prevents older design from leaking', () => {
  const baseline = { name: 'baseline.txt', text: 'config system global\nset admintimeout 15\nend' };
  const result = run(changeExample, [capture, baseline]);
  assert.match(result.files.find(f => f.name.endsWith('-delta.cli'))!.text, /set admintimeout 10/);
  const old = structuredClone(draft); old.project.vlans.push({ name: 'OLD-VLAN', parent: 'port9', vlanId: '33', alias: '', cidr: '10.33.0.1/24' });
  const target = runLocalWorkOrder('Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-HQ', [baseline], old, true)!;
  assert.match(target.files.find(f => f.name === '01-baseline.cli')!.text, /set admintimeout 15/);
  assert.ok(target.files.every(f => !f.text.includes('OLD-VLAN')));
});
test('scope-aware routing and policy reject unsupported clauses, missing references, bad next hops and shadowing', () => {
  const out = run(fortiServiceExample);
  const cli = out.files.find(f => f.name.endsWith('services.cli'))!.text;
  assert.match(cli, /config firewall address[\s\S]+config router static[\s\S]+config firewall policy/);
  assert.match(cli, /set nat enable/);
  assert.match(out.files.find(f => f.name.includes('Rollback'))!.text, /delete 100[\s\S]+delete 10[\s\S]+delete "APP"/);
  for (const change of [fortiServiceExample + '\nBGP 65501', fortiServiceExample.replace('192.0.2.1 trên', '203.0.113.254 trên'), fortiServiceExample.replace('port9 APP dịch', 'port9 ABSENT dịch'), fortiServiceExample + '\nPolicy 101 S2 từ port10 USERS đến port9 APP dịch vụ HTTPS chặn NAT tắt']) assert.throws(() => run(change));
  assert.throws(() => run(fortiServiceExample.replace('7.6.7', '7.6.8')));
  assert.ok(run(fortiSdwanExample).files.some(f => f.name.endsWith('.cli')));
  assert.ok(run(fortiVpnExample).files.every(f => !f.name.endsWith('.cli')));
});
test('natural planning tables combine by header; a mixed request never drops unknown work', () => {
  const nodes = { name: 'inventory.tsv', text: planningTableText(['SKU\tFirmware\tHostname', 'C9300-24T\t17.15.6\tCORE-A', 'FG-201G\t7.6.7\tFW-A']) };
  const rest = { name: 'lld.txt', text: assistantNetworkExample.split('\n').filter(l => !l.startsWith('Node ')).join('\n') };
  assert.ok(run('Tạo cấu hình theo file đính kèm', [nodes, rest]).files.some(f => f.name.includes('CORE-A/02-interfaces.cli')));
  assert.throws(() => run('Tạo cấu hình và thêm BGP', [nodes, rest]));
  assert.throws(() => planningTableText(['hostname\tsku\tversion\tlicense']));
  assert.throws(() => run('Tạo cấu hình', [nodes, { name: 'extra.txt', text: 'unknown requirements' }]));
  const ha = run(assistantNetworkHaExample);
  assert.match(ha.title, /chuẩn bị HA/);
  assert.ok(ha.files.length && !ha.files.some(f => f.name.includes('/primary-')));
});
test('migration carries only named fields with an inverse derived from destination', () => {
  const from = { name: 'source.cfg', text: 'hostname OLD\nline console 0\n exec-timeout 15 0\n exit\nend' };
  const to = { name: 'destination.cfg', text: 'hostname NEW\nline console 0\n exec-timeout 5 0\n exit\nend' };
  const text = 'Migration\nNguồn C9300-24T 17.15.6 hostname OLD\nĐích C9300-24T 17.15.6 hostname NEW\nChuyển timeout console';
  const r = run(text, [from, to]);
  assert.match(r.files.find(f => f.name.endsWith('-delta.cli'))!.text, /exec-timeout 15 0/);
  assert.match(r.files.find(f => f.name.endsWith('-rollback.cli'))!.text, /exec-timeout 5 0/);
  assert.ok(r.files.some(f => f.name.includes('mapping')));
  assert.throws(() => run(text + ' và BGP', [from, to]));
});
test('new brownfield requests keep unrelated earlier deltas and still reverse to the original capture', () => {
  const current = { ...capture, text: capture.text.replace('end', 'set timezone "UTC"\nend') };
  const r = run(changeExample, [current]);
  const amendment = runLocalWorkOrder(r.continuation + '\nMúi giờ Việt Nam', [current], draft, false, undefined, undefined, r.previousTarget)!;
  const delta = amendment.files.find(f => f.name.endsWith('-delta.cli'))!.text;
  assert.match(delta, /set timezone "Asia\/Ho_Chi_Minh"/);
  assert.match(delta, /set admintimeout 10/);
  assert.match(amendment.files.find(f => f.name.endsWith('-rollback.cli'))!.text, /set admintimeout 5/);
});

test('a routing review can be completed and a service rule amended directly on the next turn', async () => {
  const { continueLocalOrder } = await import('../src/assistantWorkOrder.ts');
  const review = run('FG-201G FortiOS 7.6.7 hostname EDGE-2, tạo BGP local AS 64512 và neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1.');
  assert.ok(review.files.every(f => !f.name.endsWith('.cli')));
  const ready = run(continueLocalOrder('Thiết bị mới, trên port9 192.0.2.1/24 VRF 0', review));
  assert.match(ready.files.find(f => f.name.endsWith('.cli'))!.text, /set remote-as 64513/);
  const base = run(fortiServiceExample);
  const update = run(continueLocalOrder('Đổi Policy 100 WEB từ port10 USERS đến port9 APP dịch vụ HTTPS cho phép NAT tắt', base));
  assert.match(update.files.find(f => f.name.endsWith('.cli'))!.text, /set nat disable/);
  assert.match(update.files.find(f => f.name.endsWith('.cli'))!.text, /config router static/);
});
