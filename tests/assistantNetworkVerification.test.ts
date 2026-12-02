import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantNetworkExample, runAssistantNetwork } from '../src/assistantNetwork.ts';
import { prepareNetworkVerification } from '../src/assistantNetworkVerification.ts';
import { branchVerificationTranscript } from './fixtures/fortiBranchVerification.ts';

const topology = [assistantNetworkExample,
  'WAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1', 'WAN FW-A port20 198.18.1.2/29 gateway 198.18.1.1',
  'SD-WAN FW-A INTERNET port19,port20 203.0.113.10,203.0.113.11 70',
  'Egress FW-A 77 20 HTTPS 198.18.3.20/32 INTERNET accept on',
].join('\n');

function branchPlan(source = topology) {
  const output = runAssistantNetwork(source);
  assert.equal(output.ready, true, output.summary);
  const plan = prepareNetworkVerification({ topology: source, files: output.files }, 'fw-a');
  assert.ok(plan);
  return plan;
}

test('post-deployment readback binds configured tables and two observed SD-WAN member states to the current design', async () => {
  const plan = branchPlan();
  assert.ok(plan.commands.every(command => /^(?:get |show full-configuration |diagnose sys sdwan health-check$)/.test(command)));
  const capture = branchVerificationTranscript(plan.commands).replace('Temporary fixture comment', 'Temporary\nFW-OTHER # show unexpected\nfixture comment');
  const report = await plan.verify(capture);
  assert.match(report.summary ?? '', /Thiết kế [a-f\d]{12} · \d+ trường khớp\./, report.error);
  assert.match(report.summary ?? '', /Health-check WAN-PING · port19 alive, port20 alive/);
  assert.doesNotMatch(report.summary ?? '', /FW-OTHER|FG201GLAB|Temporary/);
});

test('reports mismatched next hop, NAT, negated policy matching, extra PBR and observed WAN loss', async () => {
  const plan = branchPlan();
  const capture = branchVerificationTranscript(plan.commands, {
    'show full-configuration router policy': 'config router policy\nedit 15\nset status enable\nnext\nend',
  }).replace('set gateway 203.0.113.1', 'set gateway 203.0.113.3')
    .replace('set name "WAN_P77"', 'set name "WAN_P77"\nset srcaddr-negate enable').replace('set nat enable', 'set nat disable')
    .replace('Seq(1 port19): state(alive)', 'Seq(1 port19): state(dead)');
  const report = await plan.verify(capture);
  const text = report.summary ?? '';
  assert.match(text, /system sdwan \/ members \/ 1 · gateway · Thiết kế 203\.0\.113\.1 · Đọc được 203\.0\.113\.3/, report.error);
  assert.match(text, /firewall policy \/ 77 · nat · Thiết kế enable · Đọc được disable/);
  assert.match(text, /router policy · Có 1 mục hoạt động ngoài thiết kế\. ID 15/);
  assert.match(text, /ngoài thiết kế\. srcaddr-negate/);
  assert.match(text, /Health-check WAN-PING · port19 dead, port20 alive/);
});

test('requires complete unfiltered console output, matching scope and device identity', async () => {
  const plan = branchPlan();
  const capture = branchVerificationTranscript(plan.commands);
  assert.match((await plan.verify(capture.replace('FW-A # show full-configuration router static', 'FW-Z # show full-configuration router static'))).error ?? '', /cùng console FW-A/);
  assert.match((await plan.verify(capture.replace(/\nFW-A #$/, ''))).error ?? '', /prompt cuối/);
  assert.match((await plan.verify(capture.replace('build3704', 'build3705'))).error ?? '', /build 3705/);
  assert.match((await plan.verify(capture.replace('Current virtual domain: root', 'Current virtual domain: prod'))).error ?? '', /root|VDOM/);
  assert.match((await plan.verify(capture.replace('show full-configuration firewall policy', 'show full-configuration firewall policy | grep 77'))).error ?? '', /Đang chờ show full-configuration firewall policy/);
  assert.match((await plan.verify(capture.replace('set dst 0.0.0.0 0.0.0.0', 'set dst 0.0.0.0 0.0.0.0\nset dst 198.18.3.20 255.255.255.255'))).error ?? '', /bị lặp/);
});

test('reports reordered policies and unknown enabled rules without treating disabled rows as active', async () => {
  const plan = branchPlan(topology + '\nEgress FW-A 78 20 DNS 198.18.3.20/32 INTERNET accept off');
  const capture = branchVerificationTranscript(plan.commands)
    .replace('edit "DST_P77"', 'edit "DST_P78"\nset subnet 198.18.3.20 255.255.255.255\nnext\nedit "DST_P77"')
    .replace('edit 77', `edit 78
set status enable
set name "WAN_P78"
set srcintf "USERS"
set dstintf "INTERNET"
set srcaddr "SRC_V20"
set dstaddr "DST_P78"
set action accept
set schedule "always"
set service "DNS"
set logtraffic all
set nat disable
next
edit 100
set status disable
next
edit 101
set status enable
next
edit 77`);
  const report = await plan.verify(capture);
  assert.match(report.summary ?? '', /Thứ tự ghi nhận 78, 77 · Thiết kế 77, 78/, report.error);
  assert.match(report.summary ?? '', /firewall policy · Có 1 mục hoạt động ngoài thiết kế\. ID 101/);
});

test('repairs confirmed settings in dependency order and rolls back only the observed values', async () => {
  const plan = branchPlan();
  const transcript = branchVerificationTranscript(plan.commands)
    .replace('set gateway 203.0.113.1', 'set gateway 203.0.113.3')
    .replace('set server "203.0.113.10" "203.0.113.11"', 'set server "203.0.113.12" "203.0.113.13"')
    .replace('set priority-members 1 2', 'set priority-members 2 1')
    .replace('set nat enable', 'set nat disable').replace('set logtraffic all', 'set logtraffic utm');
  const report = await plan.verify(transcript);
  assert.ok(report.snapshot, report.error);
  assert.equal(report.snapshot.blocked, 0);
  assert.equal(report.snapshot.changes.length, 5);
  assert.match(report.summary, /5 trường đủ dữ liệu/);
  const repair = await plan.repair(report.snapshot);
  const [apply, rollback, preflight, review] = repair.files;
  assert.match(apply.text, /^config system sdwan\n[\s\S]*set gateway 203\.0\.113\.1[\s\S]*set server "203\.0\.113\.10" "203\.0\.113\.11"[\s\S]*set priority-members 1 2[\s\S]*config firewall policy\n    edit 77\n        set nat enable\n        set logtraffic all/);
  assert.match(rollback.text, /^config firewall policy\n    edit 77\n        set logtraffic utm\n        set nat disable[\s\S]*config system sdwan[\s\S]*set priority-members 2 1[\s\S]*set server "203\.0\.113\.12" "203\.0\.113\.13"[\s\S]*set gateway 203\.0\.113\.3/);
  assert.doesNotMatch(apply.text + rollback.text, /\b(?:delete|purge|rename|set ippool|config system interface)\b/);
  assert.equal(preflight.text, plan.commands.join('\n') + '\n');
  assert.match(review.text, /serial FG201GLAB0000001[\s\S]*\| firewall policy \/ 77 \/ nat \| disable \| enable \|/);
  const postcheck = await plan.verify(branchVerificationTranscript(plan.commands));
  assert.ok(postcheck.snapshot, postcheck.error);
  assert.deepEqual(postcheck.snapshot.changes, []);
  await assert.rejects(plan.repair(postcheck.snapshot), /đã khớp thiết kế/);
});

test('repair respects the on-link gateway of an existing static route', async () => {
  const source = [assistantNetworkExample, 'WAN FW-A port19 203.0.113.2/29',
    'Route FW-A 70 0.0.0.0/0 203.0.113.1 port19', 'Egress FW-A 77 20 HTTPS 198.18.3.20/32 port19 accept on'].join('\n');
  const plan = branchPlan(source);
  const input = branchVerificationTranscript(plan.commands, {
    'show full-configuration router static': 'config router static\nedit 70\nset status enable\nset dst 0.0.0.0 0.0.0.0\nset gateway 203.0.113.3\nset device "port19"\nnext\nend',
  }).replace('set dstintf "INTERNET"', 'set dstintf "port19"');
  const report = await plan.verify(input);
  assert.ok(report.snapshot, report.error);
  assert.deepEqual(report.snapshot.changes, [{ kind: 'route-next-hop', id: '70', before: '203.0.113.3' }]);
  const [apply, rollback] = (await plan.repair(report.snapshot)).files;
  assert.equal(apply.text, 'config router static\n    edit 70\n        set gateway 203.0.113.1\n    next\nend\n');
  assert.equal(rollback.text, apply.text.replace('203.0.113.1', '203.0.113.3'));
});

test('holds repair when evidence is stale, incomplete, off-link or outside the current configuration scope', async () => {
  const plan = branchPlan();
  const base = branchVerificationTranscript(plan.commands);
  const good = await plan.verify(base.replace('set nat enable', 'set nat disable'));
  assert.ok(good.snapshot, good.error);
  const changedPlan = branchPlan(topology.replace('198.18.3.20/32', '198.18.3.21/32'));
  await assert.rejects(changedPlan.repair(good.snapshot), /phiên bản thiết kế/);
  await assert.rejects(plan.repair({ ...good.snapshot, changes: [{ kind: 'policy-nat', id: '77', before: 'disable\u000a' }] }), /đối chiếu lại/);
  for (const text of [base.replace('set nat enable', 'set nat disable').replace('        set ippool disable\n', ''),
    base.replace('set gateway 203.0.113.1', 'set gateway 192.0.2.20'),
    base.replace('set nat enable', 'set nat disable').replace('set srcintf "USERS"', 'set srcintf "port9"'),
    base.replace('set priority-members 1 2', 'set priority-members 1 3')]) {
    const report = await plan.verify(text);
    assert.ok(report.snapshot, report.error);
    assert.ok(report.snapshot.blocked);
    await assert.rejects(plan.repair(report.snapshot), /đang chờ rà/);
  }
});
