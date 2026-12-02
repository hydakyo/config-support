import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';

const request = 'Cấu hình FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, với cấu hình baseline, port wan là 1 và 2 port HA là HA và 16, LACP tên TO-CORE 2 member port 3-4 trong TO-CORE có 6 vlan 10 VLAN10, 20 VLAN20, 30 VLAN30, 40 VLAN40, 50 VLAN50, 60 VLAN60. với ip range mỗi vlan ví dụ 10 là 192.168.10.1/24 tương tự với các vlan 20-60';
const answer = 'Node B FW-LAB-B, group name FG-LAB, group ID 17, LACP active, LACP secondary disable, giữ nguyên WAN';
const start: WorkspaceDraft = {
  project: {
    device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
    baseline: {}, profile: 'standard', physical: [], aggregates: [], vlans: []
  }, values: {}
};
function run(turns: string[], offline = false, workspace = start, bound = false, target: 'device' | 'switch-batch' = 'device') {
  return runAssistantDesignTurn({
    workspace, batch: emptySwitchBatch(), target, progress: { deviceIdentified: bound }, localOnly: false, hold: 'start', offline,
    text: turns.at(-1)!, turns, requestMessages: turns.map((content, i) => ({ id: String(i), role: 'user', createdAt: 0, content }))
  },
    async () => { throw Error('provider invoked'); });
}

test('compound FortiGate design proposes safe new-draft defaults and previews the six VLANs on the first turn', async () => {
  const first = await run([request]);
  assert.equal(first.progress.pendingFrom, undefined, first.message);
  for (const item of ['port1', 'port2', 'port16', 'TO-CORE', 'VLAN60', '192.168.60.1/24', 'node B', 'group ID', 'LACP', 'WAN']) assert.ok(first.message.toLowerCase().includes(item.toLowerCase()), first.message);
  assert.equal(first.workspace.project.deployment?.kind, 'fortigate-ha');
  if (first.workspace.project.deployment?.kind !== 'fortigate-ha') throw Error('expected HA');
  assert.equal(first.workspace.project.deployment.peerHostname, 'FW-LAB-B');
  assert.equal(first.workspace.project.deployment.groupName, 'FW-LAB-HA');
  assert.equal(first.workspace.project.deployment.groupId, '20');
  assert.equal(first.workspace.project.deployment.sessionPickup, true);
  assert.deepEqual(first.workspace.project.physical, []);
  assert.match(first.message, /chưa có IP\/phương thức cấp IP/);
  assert.equal(evaluateWorkspace(first.workspace).result.previewBlocks.length, 4);
  const completed = await run([request, answer]);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  const project = completed.workspace.project;
  assert.equal(project.device.hostname, 'FW-LAB');
  assert.equal(project.deployment?.kind, 'fortigate-ha');
  assert.deepEqual(project.physical, []);
  const result = evaluateWorkspace(completed.workspace).result;
  const previews = new Map(result.previewBlocks.map(b => [b.file, b.cli]));
  assert.match(previews.get('02-ha-node-b.md') ?? '', /set hostname "FW-LAB-B"/);
  const nodeA = previews.get('01-ha-node-a.md') ?? '';
  assert.match(nodeA, /set hbdev "ha" \d+ "port16" \d+/);
  assert.doesNotMatch(nodeA, /"port15"|^\s*set password\s+\S+/m);
  const cli = previews.get('02-interfaces.cli') ?? '';
  assert.match(cli, /set member "port3" "port4"/);
  assert.match(cli, /set lacp-ha-secondary disable/);
  for (const id of [10, 20, 30, 40, 50, 60]) {
    assert.deepEqual(project.vlans.find(v => v.vlanId === String(id)), { name: 'VLAN' + id, vlanId: String(id), parent: 'TO-CORE', cidr: '192.168.' + id + '.1/24', alias: '' });
    assert.ok(cli.includes('set ip 192.168.' + id + '.1 255.255.255.0'));
  }
  assert.ok(!result.files.some(f => f.name === '02-interfaces.cli'));
});

const rangeClauses = [
  'Cấu hình FortiGate 200F FortiOS 7.6.7 hostname FW-A', 'Port ha + port16 làm HA', 'Port1-2 làm LCAP tên ABCXYZ',
  'Trong LACP ABCXYZ có 20 VLAN 1-20', 'tên theo mẫu VLAN-{id:02}', 'gateway 10.1.{id}.1/24',
  'VLAN 1 tên VLANA IP 10.1.1.1/24', 'VLAN 20 tên CCTV IP 10.8.20.1/24', 'Dùng baseline khuyến nghị', 'timeout 10 phút',
];

test('FG-200F expands a 20-VLAN range, retains explicit exceptions and previews all HA CLI without WAN', async () => {
  const reply = await run([rangeClauses.join('. ')], true);
  assert.equal(reply.progress.pendingFrom, undefined, reply.message);
  const project = reply.workspace.project;
  assert.equal(project.device.model, 'FG-200F');
  assert.equal(project.baseline.idleMinutes, '10');
  assert.deepEqual(project.physical, []);
  assert.deepEqual(project.aggregates.map(({ name, members }) => ({ name, members })), [{ name: 'ABCXYZ', members: ['port1', 'port2'] }]);
  assert.deepEqual(project.vlans.map(row => [row.vlanId, row.parent, row.name, row.cidr]), Array.from({ length: 20 }, (_, index) => {
    const id = index + 1;
    return [String(id), 'ABCXYZ', id === 1 ? 'VLANA' : id === 20 ? 'CCTV' : 'VLAN-' + String(id).padStart(2, '0'),
      id === 20 ? '10.8.20.1/24' : `10.1.${id}.1/24`];
  }));
  const result = evaluateWorkspace(reply.workspace).result;
  const cli = new Map(result.previewBlocks.map(block => [block.file, block.cli]));
  assert.match(cli.get('01-ha-node-a.md') ?? '', /set hbdev "ha" \d+ "port16" \d+/);
  assert.match(cli.get('02-ha-node-b.md') ?? '', /set hostname "FW-B"/);
  assert.match(cli.get('02-interfaces.cli') ?? '', /set member "port1" "port2"/);
  assert.match(cli.get('02-interfaces.cli') ?? '', /set vlanid 20\s+set mode static\s+set ip 10\.8\.20\.1 255\.255\.255\.0/);
  assert.match(cli.get('03-ha-cluster-baseline.cli') ?? '', /set admintimeout 10/);
  assert.ok(!result.files.some(file => file.name === '02-interfaces.cli'));
});

test('short identity, baseline and gateway replies complete the original compound design without restating ports or VLANs', async () => {
  const request = ['Cấu hình FortiGate 200F', ...rangeClauses.slice(1, 5), 'timeout 10 phút'].join('. ');
  const versionMissing = await run([request], true);
  assert.match(versionMissing.message, /phiên bản/);
  const hostnameMissing = await run([request, '7.6.7'], true);
  assert.match(hostnameMissing.message, /hostname/);
  const withHost = [request, '7.6.7', 'hostname FW-A, timeout 15 phút'];
  const gatewayMissing = await run(withHost, true);
  assert.match(gatewayMissing.message, /Thiếu CIDR gateway/);
  const completed = await run([...withHost, 'gateway 10.1.{id}.1/24'], true);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  assert.equal(completed.workspace.project.vlans.length, 20);
  assert.equal(completed.workspace.project.vlans[19].cidr, '10.1.20.1/24');
  assert.equal(completed.workspace.project.baseline.idleMinutes, '15');
});

test('a supplied gateway remains assigned when the example cannot determine the range rule', async () => {
  const text = [...rangeClauses.slice(0, 5), 'IP mỗi VLAN, ví dụ VLAN 1 là 10.1.1.1/24, tương tự các VLAN 2-20'].join('. ');
  const reply = await run([text], true);
  assert.match(reply.message, /Thiếu CIDR gateway cho VLAN 2, 3/);
  const completed = await run([text, 'gateway 10.1.{id}.1/24'], true);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  assert.equal(completed.workspace.project.vlans[0].cidr, '10.1.1.1/24');
  assert.equal(completed.workspace.project.vlans[19].cidr, '10.1.20.1/24');
});

test('compound HA accepts explicit per-VLAN names and IPs and detects invalid ranges and shared ports', async () => {
  const custom = await run([[...rangeClauses.slice(0, 3), 'Trong ABCXYZ có 2 VLAN 1-2 với VLAN1 tên USERS IP 10.1.1.1/24',
    'VLAN2 tên CAM gateway 198.51.100.1/24'].join('. ')], true);
  assert.equal(custom.progress.pendingFrom, undefined, custom.message);
  assert.deepEqual(custom.workspace.project.vlans.map(({ name, cidr }) => [name, cidr]), [['USERS', '10.1.1.1/24'], ['CAM', '198.51.100.1/24']]);
  for (const [text, expected] of [
    [rangeClauses.join('. ').replace('20 VLAN 1-20', '20 VLAN 20-1'), /Dải phải tăng dần/],
    [rangeClauses.join('. ').replace('20 VLAN 1-20', '21 VLAN 1-20'), /Kiểm tra số lượng/],
    [rangeClauses.join('. ').replace('Port1-2 làm LCAP', 'Port16-17 làm LCAP'), /port16/],
    [rangeClauses.join('. ').replace('10.1.{id}.1/24', '10.{id}.{id}.1/24'), /đúng một/],
    [rangeClauses.join('. ') + '. VLAN 21 tên OTHER IP 192.0.2.1/24', /ngoài danh sách/],
  ] as const) {
    const held = await run([text], true);
    assert.match(held.message, expected);
    assert.equal(held.progress.pendingFrom, 'start');
    assert.equal(held.workspace, start);
  }
});

test('DeepSeek excerpts use the same deterministic HA compiler and reject altered or omitted values', async () => {
  const text = 'Nhờ lo giùm theo mô tả bên dưới nhé. ' + rangeClauses.join('. ') + '.';
  const input = { workspace: start, batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: false },
    localOnly: false, hold: 'start', offline: false, text, turns: [text],
    requestMessages: [{ id: 'start', role: 'user' as const, createdAt: 0, content: text }] };
  const plan = (evidence: string[]) => ({ message: 'Đã trích yêu cầu HA.', assumptions: [], clarifications: [],
    workspacePatch: {}, topologyPlan: { kind: 'fortigate-ha' as const, evidence } });
  let calls = 0;
  const accepted = await runAssistantDesignTurn(input, async () => {
    calls++;
    assert.ok(readAssistantPlan(plan(rangeClauses)));
    return plan(rangeClauses.toReversed());
  });
  assert.equal(calls, 1);
  assert.equal(accepted.progress.pendingFrom, undefined, accepted.message);
  assert.equal(accepted.workspace.project.vlans.length, 20);
  for (const [evidence, expected] of [
    [rangeClauses.map(clause => clause.replace('port16', 'port15')), /cụm từ gốc/],
    [rangeClauses.filter(clause => !clause.includes('timeout')), /chưa được ánh xạ/],
  ] as const) {
    const held = await runAssistantDesignTurn(input, async () => plan(evidence));
    assert.match(held.message, expected);
    assert.equal(held.workspace, start);
  }
  const partialPatch = await runAssistantDesignTurn(input, async () => ({ message: 'Đã tạo HA', clarifications: [], assumptions: [],
    workspacePatch: { deployment: { kind: 'fortigate-ha' }, vlans: accepted.workspace.project.vlans.slice(0, 1) } }));
  assert.match(partialPatch.message, /toàn bộ dải VLAN/);
  assert.equal(partialPatch.workspace, start);
  const withMode = text + ' Chạy passive.';
  const omittedMode = await runAssistantDesignTurn({ ...input, text: withMode, turns: [withMode],
    requestMessages: [{ ...input.requestMessages[0], content: withMode }] }, async () => plan(rangeClauses));
  assert.match(omittedMode.message, /chưa được ánh xạ/);
  assert.equal(omittedMode.workspace, start);
});

test('compound FortiGate parser does not drop another requested feature, assume gateway addressing, or share HA and data ports', async () => {
  await assert.rejects(run([request + ', chỉnh policy dịch vụ kế toán']), /provider invoked/);
  const conflict = await run([request.replace('port wan là 1 và 2', 'port wan là 1 và 16')]);
  assert.equal(conflict.progress.pendingFrom, 'start'); assert.match(conflict.message, /port16/);
  const ambiguous = await run([request.replace('192.168.10.1/24', '10.10.10.1/24')]);
  assert.equal(ambiguous.progress.pendingFrom, 'start'); assert.match(ambiguous.message, /CIDR/);
  const conflictCount = await run([request.replace('6 vlan', '5 vlan')]);
  assert.equal(conflictCount.progress.pendingFrom, 'start'); assert.match(conflictCount.message, /VLAN/);
});


test('unbound HA requests start clean while scoped edits preserve WAN state and baseline', async () => {
  const saved: WorkspaceDraft = structuredClone(start);
  saved.project.device.hostname = 'FW-LAB';
  saved.project.baseline.idleMinutes = '19';
  saved.project.physical = [{ port: 'port1', cidr: '192.0.2.14/28', alias: 'ISP-A' }];
  saved.project.aggregates = [{ name:'TO-CORE', members:['port3','port4'], alias:'Core uplink', cidr:'', mode:'active' }];
  saved.project.vlans = [{ name:'VLAN20', vlanId:'20', parent:'TO-CORE', alias:'Existing label', cidr:'192.168.20.9/24' }];
  saved.project.deployment = {
    kind: 'fortigate-ha', peerHostname: 'FW-LAB-B', groupId: '17', groupName: 'FG-LAB',
    sessionPickup: false, wanPort: 'port1', lanPort: '', priorityA: '210', priorityB: '100'
  };
  const fresh = await run([request, answer], false, saved);
  assert.equal(fresh.progress.pendingFrom, undefined, fresh.message);
  assert.deepEqual(fresh.workspace.project.physical, []);
  assert.deepEqual(fresh.workspace.project.baseline, {});
  assert.equal(fresh.workspace.project.deployment?.kind === 'fortigate-ha' && fresh.workspace.project.deployment.wanPort, '');
  const edit = await run([request, answer], false, saved, true);
  assert.equal(edit.progress.pendingFrom, undefined, edit.message);
  assert.deepEqual(edit.workspace.project.physical, saved.project.physical);
  assert.deepEqual(edit.workspace.project.baseline, saved.project.baseline);
  assert.equal(edit.workspace.project.aggregates[0].alias, 'Core uplink');
  assert.equal(edit.workspace.project.vlans.find(v => v.name === 'VLAN20')?.alias, 'Existing label');
  assert.ok(edit.workspace.project.deployment?.kind === 'fortigate-ha');
  assert.equal(edit.workspace.project.deployment.wanPort, 'port1');
  assert.match(edit.message, /priority A\/B 210\/100, heartbeat priority 150\/100, session pickup tắt/);
});

test('static WAN CIDRs survive clarification; another VLAN IP cannot hide a duplicate WAN assignment', async () => {
  const staticAnswer = answer.replace('giữ nguyên WAN', 'port1 192.0.2.2/30, port2 198.51.100.2/30');
  const completed = await run([request, staticAnswer], true);
  assert.equal(completed.progress.pendingFrom, undefined, completed.message);
  assert.deepEqual(completed.workspace.project.physical.map(p => [p.port, p.cidr]), [['port1', '192.0.2.2/30'], ['port2', '198.51.100.2/30']]);
  const duplicate = await run([request, staticAnswer + ', port1 192.0.2.6/30, VLAN 10 IP 192.168.10.1/24']);
  assert.equal(duplicate.progress.pendingFrom, 'start');
  assert.match(duplicate.message, /CIDR WAN trùng/);
});

test('natural-language punctuation and member wording compile the same six VLANs without the hosted planner', async () => {
  const natural = request.replace('2 member port 3-4 trong', 'gồm 2 member port 3-4. Trong')
    .replace('6 vlan 10', '6 VLAN: 10').replace('với ip range mỗi vlan ví dụ 10 là', 'IP mỗi VLAN, ví dụ VLAN 10 là')
    .replace('/24 tương tự', '/24, tương tự');
  const result = await run([natural], true);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.vlans.length, 6);
  assert.equal(evaluateWorkspace(result.workspace).result.previewBlocks.length, 4);
  assert.ok(!evaluateWorkspace(result.workspace).result.files.some(f => f.name.endsWith('.cli')));
});

test('explicit HA options take precedence over automatic proposals', async () => {
  const result = await run([request, 'Node B FW-B, group name SITE-HA, group ID 17, LACP passive, LACP secondary enable, priority A 200, priority B 100, session pickup disable, port1 192.0.2.2/30, port2 198.51.100.2/30']);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const project = result.workspace.project;
  assert.equal(project.deployment?.kind, 'fortigate-ha');
  if (project.deployment?.kind !== 'fortigate-ha') throw Error('expected HA');
  assert.equal(project.deployment.peerHostname, 'FW-B');
  assert.equal(project.deployment.groupId, '17');
  assert.equal(project.deployment.priorityA, '200');
  assert.equal(project.deployment.priorityB, '100');
  assert.equal(project.deployment.sessionPickup, false);
  assert.equal(project.deployment.lacpSecondary, 'enable');
  assert.equal(project.aggregates[0].mode, 'passive');
  assert.deepEqual(project.physical.map(p => p.cidr), ['192.0.2.2/30', '198.51.100.2/30']);
});

test('short HA edits preserve the accepted draft and reject invalid overrides', async () => {
  const first = await run([request], true);
  const updated = await run(['Đổi group ID thành 17, priority node A 200, tắt session pickup'], true, first.workspace, true);
  assert.equal(updated.progress.pendingFrom, undefined, updated.message);
  assert.equal(updated.workspace.project.deployment?.kind, 'fortigate-ha');
  if (updated.workspace.project.deployment?.kind !== 'fortigate-ha') throw Error('expected HA');
  assert.equal(updated.workspace.project.deployment.groupId, '17');
  assert.equal(updated.workspace.project.deployment.priorityA, '200');
  assert.equal(updated.workspace.project.deployment.sessionPickup, false);
  assert.deepEqual(updated.workspace.project.vlans, first.workspace.project.vlans);
  assert.deepEqual(updated.workspace.project.aggregates, first.workspace.project.aggregates);
  assert.ok(!evaluateWorkspace(updated.workspace).result.files.some(f => f.name.endsWith('.cli')));
  const invalid = await run(['Đổi group ID thành 1024'], true, updated.workspace, true);
  assert.equal(invalid.progress.pendingFrom, 'start');
  assert.deepEqual(invalid.workspace, updated.workspace);
});

const naturalReply = 'hostname node B là FW-LAB-B\nGroup là HA , id là 10\nchạy Active còn lại cứ tạo chưa có tôi điền sau';
const priorSwitch = 'Tạo hai switch C1000-24T-4G-L 15.2(7)E14, VLAN 20 USERS, cổng 1-12 access VLAN 20. SW-01 192.0.2.11/24, SW-02 192.0.2.12/24.';
function assertRecovered(result: Awaited<ReturnType<typeof run>>, groupId = '10') {
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.ok(result.steps.includes('generate_configuration'));
  const project = result.workspace.project;
  assert.equal(project.deployment?.kind, 'fortigate-ha');
  if (project.deployment?.kind !== 'fortigate-ha') throw Error('expected HA');
  assert.equal(project.device.hostname, 'FW-LAB');
  assert.equal(project.deployment.peerHostname, 'FW-LAB-B');
  assert.equal(project.deployment.groupName, 'HA');
  assert.equal(project.deployment.groupId, groupId);
  assert.equal(project.aggregates[0].mode, 'active');
  assert.deepEqual(project.physical, []);
  assert.deepEqual(project.vlans.map(v => [v.vlanId,v.cidr]), [10,20,30,40,50,60].map(id=>[String(id),'192.168.'+id+'.1/24']));
  const output = evaluateWorkspace(result.workspace).result;
  assert.equal(output.previewBlocks.length,4);
  assert.ok(!output.files.some(f => f.name.endsWith('.cli')));
  const cli = output.previewBlocks.map(b=>b.cli).join('\n');
  assert.match(cli,/set hbdev "ha" 150 "port16" 100/);
  assert.match(cli,new RegExp('set group-id '+groupId+'\\b'));
  assert.match(cli,/set group-name "HA"/);
  for(const v of project.vlans) assert.ok(cli.includes('set ip '+v.cidr.split('/')[0]+' 255.255.255.0'));
}
test('the exact natural-language reply from production recovers an unfinished HA design', async () => {
  assertRecovered(await run([request,naturalReply]));
});
test('a complete HA work order isolates an unrelated pending switch request and can resume after reload', async () => {
  assertRecovered(await run([priorSwitch,request,naturalReply],false,start,false,'switch-batch'));
  assertRecovered(await run([priorSwitch,request,naturalReply,'Tiếp tục'],false,start,false,'switch-batch'));
});
test('the same follow-up updates an accepted design without repeating the original request', async () => {
  const first = await run([request]);
  assertRecovered(await run([naturalReply],false,first.workspace,true));
});
test('HA field assignments accept natural variants and explicit later corrections', async () => {
  assertRecovered(await run([request,'Peer hostname: FW-LAB-B\nGroup name: HA\nGroup ID: 10\nLACP chạy active\nCòn lại tự quyết định, thiếu thì để trống']));
  assertRecovered(await run([request,naturalReply,'Đổi group ID thành 17']),'17');
});
test('delegation does not override conflicting assignments or ambiguous address plans', async () => {
  const conflict = await run([request,'Group ID 10, group ID 17']);
  assert.equal(conflict.progress.pendingFrom,'start');
  assert.match(conflict.message,/hai giá trị/);
  const ambiguous = await run([request.replace('192.168.10.1/24','10.10.10.1/24'),naturalReply]);
  assert.equal(ambiguous.progress.pendingFrom,'start');
  assert.match(ambiguous.message,/CIDR/);
});
test('an abbreviated LACP edit must not select arbitrarily between multiple aggregates',async()=>{
  const first = await run([request]);
  const existing = structuredClone(first.workspace);
  existing.project.aggregates.push({name:'TO-OTHER',members:['port5','port6'],mode:'active',alias:'',cidr:''});
  const result = await run([naturalReply],false,existing,true);
  assert.equal(result.progress.pendingFrom,'start');
  assert.match(result.message,/aggregate/);
  assert.deepEqual(result.workspace,existing);
});
test('permission to choose defaults does not silently discard an unsupported extra feature',async()=>{
  try {
    const result=await run([request,naturalReply+' và tạo BGP 65000']);
    assert.equal(result.progress.pendingFrom,'start');
    assert.match(result.message,/BGP/i);
    assert.ok(!result.steps.includes('generate_configuration'));
  } catch(error) {
    if (!(error instanceof Error) || error.message!=='provider invoked') throw error;
  }
});
