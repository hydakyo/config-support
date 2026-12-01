import { runAssistantChange } from '../src/assistantChange.ts';
import { createChangeBaseline } from '../src/assistantChangeRegistry.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceDraft } from '../src/draft.ts';
import { readAssistantAttachment, type AssistantAttachment } from '../src/assistantAttachments.ts';
import { assistantNetworkExample } from '../src/assistantNetwork.ts';
import { runLocalConversationTurn, type LocalWorkResult } from '../src/assistantWorkOrder.ts';

const workspace: WorkspaceDraft = {
  project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'EDGE-1' },
    profile: 'standard', baseline: {}, physical: [], vlans: [], aggregates: [] },
  values: {},
};
const initial = 'Brownfield FG-201G 7.6.7 hostname EDGE-1\nTimeout 14 phút';
const capture = 'config system global\nset hostname "EDGE-1"\nset admintimeout 7\nset timezone "UTC"\nend';
const before = { name: 'running-config.cfg', text: capture };
const after = { name: 'after.cfg', text: capture.replace('timeout 7', 'timeout 14') };
function turn(request: string, files: AssistantAttachment[], previous?: LocalWorkResult) {
  const result = runLocalConversationTurn(request, files, workspace, false, previous);
  assert.ok(result);
  return result;
}

test('post-change and post-rollback compare snapshots against the accepted job and only deliver reports', async () => {
  const source = await readAssistantAttachment(new File([capture], before.name));
  const accepted = turn(initial, [source]);
  assert.match(accepted.files.find(f => f.name.endsWith('Report.md'))!.text, /SHA-256 · [a-f\d]{64}/);
  const observed = await readAssistantAttachment(new File(['\n' + after.text], after.name));
  assert.notEqual(observed.sha256, source.sha256);
  const verified = turn('Kiểm tra sau thay đổi', [source, observed], structuredClone(accepted));
  assert.match(verified.summary, /ĐẠT · 1\/1/);
  assert.deepEqual(verified.files.map(f => f.name), ['09-after-verification.md']);
  assert.ok(verified.files[0].text.includes(observed.sha256!));
  assert.ok(verified.files[0].text.includes(source.sha256!));
  assert.match(verified.files[0].text, /quan sát 14 \(dòng 4\)/);
  const rolledBack = turn('Đối chiếu sau rollback', [observed, { name: 'post-rollback.cfg', text: capture }], verified);
  assert.deepEqual(rolledBack.files.map(f => f.name), ['09-rollback-verification.md']);
  assert.match(rolledBack.summary, /ĐẠT · 1\/1/);
  assert.match(rolledBack.files[0].text, /yêu cầu 7 · quan sát 7/);
});

test('readback covers requested fields that originally matched without adding delta or rollback commands', () => {
  const dns = '\nconfig system dns\nset primary 192.0.2.53\nset secondary 192.0.2.54\nset protocol cleartext\nend';
  const accepted = turn(initial + '\nDNS chính 192.0.2.53', [{ ...before, text: capture + dns }]);
  const cli = accepted.files.filter(file => file.name.endsWith('.cli'));
  assert.equal(cli.length, 2);
  for (const file of cli) assert.doesNotMatch(file.text, /config system dns/);
  const drifted = (after.text + dns).replace('192.0.2.53', '192.0.2.55');
  const report = turn('Kiểm tra sau thay đổi', [{ ...after, text: drifted }], accepted);
  assert.match(report.summary, /CẦN ĐỐI CHIẾU · 1\/2/);
  assert.match(report.files[0].text, /DNS chính · yêu cầu 192\.0\.2\.53 · quan sát 192\.0\.2\.55/);
  const restored = turn('Kiểm tra sau rollback', [{ name: 'post-rollback.cfg', text: capture + dns }], accepted);
  assert.match(restored.summary, /ĐẠT · 2\/2/);
});

test('a verified no-op retains its readback scope and old delta-only sessions remain readable', () => {
  const accepted = turn(initial, [{ ...before, text: after.text }]);
  assert.ok(accepted.files.every(file => !file.name.endsWith('.cli')));
  assert.match(turn('Kiểm tra sau thay đổi', [after], accepted).summary, /ĐẠT · 1\/1/);
  assert.match(turn('Kiểm tra sau thay đổi', [{ ...after, text: capture }], accepted).summary, /CẦN ĐỐI CHIẾU · 0\/1/);
  const oldJob = { ...accepted, verification: { device: workspace.project.device, changes: [
    { field: 'idleMinutes' as const, before: '7', after: '14', line: 3, source: 'Target' },
  ] } };
  const old = turn('Kiểm tra sau thay đổi', [after], oldJob);
  assert.match(old.summary, /ĐẠT · 1\/1/);
  assert.match(old.files[0].text, /Phiên cũ chỉ lưu các trường có delta/);
});

test('readback includes an unchanged field from a locked baseline and reports drift outside the delta', () => {
  const baseline = createChangeBaseline({ id: 'OPS', version: '1', level: 'vendor', device: workspace.project.device,
    target: 'Múi giờ UTC', locked: ['timezone'] });
  const generated = runAssistantChange({ mode: 'brownfield', device: workspace.project.device, asIs: capture,
    target: 'Timeout 14 phút', baselines: [baseline] });
  assert.deepEqual(generated.changes.map(row => row.field), ['idleMinutes']);
  assert.ok(generated.verification);
  const job = { title: '', summary: '', files: [], verification: generated.verification };
  const report = turn('Kiểm tra sau thay đổi', [{ ...after, text: after.text.replace('"UTC"','"Asia/Ho_Chi_Minh"') }], job);
  assert.match(report.summary, /CẦN ĐỐI CHIẾU · 1\/2/);
  assert.match(report.files[0].text, /Múi giờ · yêu cầu utc · quan sát vietnam.*OPS@1/);
});

test('a held verification can resume; wrong phase, startup, duplicate observation, wrong device or missing facts cannot pass', () => {
  const accepted = turn(initial, [before]);
  const waiting = turn('Kiểm tra sau thay đổi', [before], accepted);
  assert.match(waiting.summary, /after\.cfg/);
  assert.deepEqual(waiting.files, []);
  assert.deepEqual(turn('Kiểm tra sau thay đổi', [{ ...after, name: 'after-rollback.cfg' }], waiting).files, []);
  assert.deepEqual(turn('Kiểm tra sau thay đổi', [{ ...after, name: 'after.startup-config.cfg' }], waiting).files, []);
  assert.deepEqual(turn('Kiểm tra sau rollback', [after], waiting).files, []);
  assert.deepEqual(turn('Kiểm tra sau thay đổi', [after, { ...after, name: 'EDGE-1.after.cfg' }], waiting).files, []);
  assert.deepEqual(turn('Kiểm tra sau thay đổi', [{ ...after, text: after.text.replace('EDGE-1', 'EDGE-2') }], waiting).files, []);
  assert.deepEqual(turn('Kiểm tra sau thay đổi', [after]).files, []);
  const incomplete = turn('Xác minh sau thay đổi', [{ ...after, text: after.text.replace('set admintimeout 14\n', '') }], waiting);
  assert.match(incomplete.summary, /CẦN ĐỐI CHIẾU · 0\/1/);
  assert.match(incomplete.files[0].text, /chưa đọc được/);
  const wrongValue = turn('Kiểm tra sau rollback', [{ ...after, name: 'post-rollback.cfg' }], waiting);
  assert.match(wrongValue.summary, /CẦN ĐỐI CHIẾU · 0\/1/);
  const verified = turn('Kiểm tra sau thay đổi', [after], waiting);
  assert.match(verified.summary, /ĐẠT · 1\/1/);
});

test('post-change verification also checks service-mode dependencies before reporting a match', () => {
  const dns = '\nconfig system dns\nset primary 192.0.2.53\nset secondary 192.0.2.54\nset protocol cleartext\nend';
  const accepted = turn(initial.replace('Timeout 14 phút', 'DNS chính 192.0.2.55'), [{ ...before, text: capture + dns }]);
  const observed = { name: 'post-change.cfg', text: (capture + dns).replace('192.0.2.53', '192.0.2.55').replace('cleartext','dot') };
  const result = turn('Kiểm tra sau thay đổi', [observed], accepted);
  assert.match(result.summary, /CẦN ĐỐI CHIẾU/);
  assert.match(result.files[0].text, /protocol cleartext/);
});

test('new job identity drops old targets; a review against a refreshed snapshot recomputes the inverse', () => {
  const accepted = turn(initial, [before]);
  const next = turn('Kiểm tra cấu hình', [{ ...before, text: capture.replace('timeout 7', 'timeout 9') }], accepted);
  assert.match(next.files.find(f => f.name.endsWith('rollback.cli'))!.text, /set admintimeout 9/);
  const other = turn('Brownfield FG-201G 7.6.7 hostname EDGE-2\nMúi giờ Việt Nam', [{ ...before, text: capture.replace('EDGE-1', 'EDGE-2') }], accepted);
  const delta = other.files.find(f => f.name.endsWith('delta.cli'))!.text;
  assert.doesNotMatch(delta, /timeout/);
  assert.match(delta, /Ho_Chi_Minh/);
  const invalid = turn('Brownfield Unknown-Device', [], accepted);
  assert.equal(invalid.continuation, undefined);
  assert.equal(invalid.verification, undefined);
});

test('accepted topology survives a recheck, a failed attachment reload and restart; source replacement is explicit', () => {
  const planning = { name: 'lld.txt', text: assistantNetworkExample };
  const first = turn('Tạo cấu hình theo file đính kèm', [planning]);
  const edited = turn('Thêm VLAN 53 tên VIDEO vào link L1', [planning], first);
  assert.ok(edited.topology?.includes('VIDEO'));
  for (const files of [[planning], []]) {
    const check = turn('Kiểm tra cấu hình', files, structuredClone(edited));
    assert.equal(check.topology, edited.topology);
    assert.deepEqual(check.files, edited.files);
  }
  const invalid = turn('Nạp lại topology từ tệp đính kèm', [{ ...planning, text: planning.text.replace('VLAN 20 USERS','VLAN 100 USERS') }], edited);
  assert.deepEqual(invalid.files, []);
  assert.equal(invalid.topology, edited.topology);
  const reset = turn('Nạp lại topology từ tệp đính kèm', [planning], invalid);
  assert.equal(reset.topology, first.topology);
  assert.deepEqual(reset.files, first.files);
});

test('IOS standalone rejects contradictory provisioning, additional slots including 10, or echoed startup reads', () => {
  const order = 'Brownfield C9300-24T 17.15.6 hostname SW-1\nTimeout console 12 phút';
  const config = 'version 17.15\nhostname SW-1\nswitch 1 provision c9300-24t\nline con 0\n exec-timeout 7 0\nend';
  assert.ok(turn(order, [{ ...before, text: config }]).files.some(f => f.name.endsWith('delta.cli')));
  for (const text of [config.replace('c9300-24t','c9200-48p'), config.replace('switch 1','switch 10'),
    'SW-1#show startup-config\n' + config, '!Command: show startup-config\n' + config]) {
    assert.deepEqual(turn(order, [{ ...before, text }]).files, []);
  }
});
