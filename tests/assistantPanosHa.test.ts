import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { panosHaChatExample, readPanosHaChat } from '../src/assistantPanosHaIntent.ts';
import { compilePanosHaChat, panosHaChatFromWorkspace } from '../src/assistantPanosHaWorkflow.ts';
import { requestedPanosHaReview, reviewPanosHaChat } from '../src/assistantPanosHaReview.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { readWorkspaceDraft, serializeWorkspaceDraft, type WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';
import { panosHaSetupFiles } from '../src/panosHa.ts';
import { panosHaChatStatus, panosHaEvidence, panosHaHostedOrder, panosVmChatExample, vmHaChatCapture } from './fixtures/panosHaChat.ts';

const start: WorkspaceDraft = { project: { device: { model: 'FG-201G', vendor: 'fortinet', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const offline = async () => assert.fail('supported local turn should not reach DeepSeek');
const networkFile = '06-panos-ha-active-network.cli';
const activeFile = '03-panos-ha-active-baseline.cli';

function turn(...texts: string[]) {
  return { workspace: start, batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: false },
    text: texts.at(-1)!, turns: texts, localOnly: false, offline: false, hold: 'turn-0',
    requestMessages: texts.map((content, index) => ({ id: `turn-${index}`, role: 'user' as const, content, createdAt: index })) };
}

function design(raw = panosHaChatExample) {
  const parsed = readPanosHaChat(raw);
  assert.ok(parsed);
  const checked = compilePanosHaChat(parsed, start);
  assert.ok(checked.workspace, checked.message);
  return checked.workspace;
}

function fileMap(draft: WorkspaceDraft) { return new Map(evaluateWorkspace(draft).result.files.map(file => [file.name, file.text])); }
function review(draft: WorkspaceDraft, text: string) { return reviewPanosHaChat(draft, requestedPanosHaReview(text)!); }
function apply(draft: WorkspaceDraft, text: string) {
  const checked = review(draft, text);
  assert.ok('workspace' in checked && checked.workspace, 'message' in checked ? checked.message : text);
  return checked.workspace;
}

test('PA-440 chat binds both management endpoints and drafts network CLI while export waits', async () => {
  const order = panosHaChatExample.replace(' IP 198.51.100.5/30', '');
  const missing = await runAssistantDesignTurn(turn(order), offline);
  assert.match(missing.message, /HA1 Backup cần IPv4 host \/30/);
  const result = await runAssistantDesignTurn({ ...turn(order, '198.51.100.5/30'), progress: missing.progress }, offline);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const restored = readWorkspaceDraft(serializeWorkspaceDraft(result.workspace));
  const { previewBlocks, files } = evaluateWorkspace(restored).result;
  const cli = new Map(previewBlocks.map(block => [block.file, block.cli]));
  assert.match(cli.get(panosHaSetupFiles[0])!, /hostname PA-A[\s\S]*peer-ip 192\.0\.2\.12/);
  assert.match(cli.get(panosHaSetupFiles[1])!, /hostname PA-B[\s\S]*peer-ip-backup 198\.51\.100\.5/);
  assert.match(cli.get(activeFile)!, /192\.0\.2\.53/);
  assert.match(cli.get(networkFile)!, /ethernet1\/3.*10\.20\.0\.1/);
  assert.deepEqual(files.map(file => file.name).sort(), ['00-preflight-readonly.txt', 'review-checklist.md']);
  const amended = await runAssistantDesignTurn({ ...turn('Node B priority 20'), workspace: restored, progress: result.progress }, offline);
  assert.equal(amended.progress.pendingFrom, undefined, amended.message);
  assert.match(evaluateWorkspace(amended.workspace).result.previewBlocks.find(block => block.file === panosHaSetupFiles[1])!.cli,
    /device-priority 20/);
});

test('Palo Alto chat grounds a hosted order and honors release-specific HA transport', async () => {
  const plan = { message: 'Đã trích.', assumptions: [], clarifications: [], workspacePatch: {},
    topologyPlan: { kind: 'panos-ha' as const, evidence: panosHaEvidence } };
  const hosted = await runAssistantDesignTurn(turn(panosHaHostedOrder), async (messages, context) => {
    assert.equal(Reflect.get(context, 'panosHa'), true);
    assert.deepEqual(messages.map(x => x.content), [panosHaHostedOrder]);
    return plan;
  });
  assert.equal(hosted.progress.pendingFrom, undefined, hosted.message);
  const omission = await runAssistantDesignTurn(turn(panosHaHostedOrder + ' Chỉ nối HA2 qua UDP.'), async () => plan);
  assert.equal(omission.workspace, start);
  assert.match(omission.message, /chưa được đối chiếu/);
  const dedicated = panosHaChatExample.replace('PA-440', 'PA-1410').replace('HA1 qua MGT', 'HA1 cổng HA1-A IP 198.51.100.1/30')
    .replace('ethernet1/7', 'HA1-B').replace('cổng ethernet1/8 Ethernet', 'cổng HSCI UDP IP A 198.51.100.9/30 B 198.51.100.10/30');
  assert.match(evaluateWorkspace(design(dedicated)).result.previewBlocks[0].cli, /state-synchronization transport udp/);
  const mismatched = compilePanosHaChat(readPanosHaChat(dedicated.replace('B 198.51.100.10/30', 'B 198.51.100.14/30'))!, start);
  assert.match(mismatched.message, /node B cần khớp IP còn lại 198\.51\.100\.10/);
  const web = design(panosHaChatExample.replace('PA-440', 'PA-520').replace('11.2.16-h2', '12.1.10-h4').replace(/\nEthernet1\/3.*$/, ''));
  assert.doesNotMatch(evaluateWorkspace(web).result.previewBlocks[0].cli, /high-availability/);
  const table = review(web, 'Xem bảng HA Web UI');
  assert.ok('message' in table && /passive/i.test(table.message));
});

test('Palo Alto chat binds baseline to observed roles and withdraws it if a later capture fails', () => {
  let draft = design();
  draft = apply(draft, 'Xác nhận chuẩn bị HA Palo Alto');
  assert.ok(panosHaSetupFiles.every(name => fileMap(draft).has(name)));
  const pair = review(draft, 'Kiểm tra HA Palo Alto');
  assert.ok('capture' in pair);
  const correct = [panosHaChatStatus('a'), panosHaChatStatus('b')].join('\n\n');
  const reviewedPorts = { ...draft, project: { ...draft.project, platform: { ...draft.project.platform, defaults: 'reviewed' } } };
  const firstRead = review(reviewedPorts, 'Kiểm tra HA Palo Alto');
  assert.ok('capture' in firstRead);
  const firstResult = firstRead.capture.read(correct);
  assert.ok('workspace' in firstResult && firstResult.workspace);
  assert.equal(firstResult.workspace.project.platform?.defaults, 'reviewed');
  const verified = pair.capture.read(correct);
  assert.ok('workspace' in verified && verified.workspace, 'error' in verified ? verified.error : undefined);
  assert.match(verified.message, /Active đang là PA-B/);
  const wrongActive = review(verified.workspace, 'Xác nhận Active PA-A');
  assert.ok('message' in wrongActive && /Active là PA-B/.test(wrongActive.message));
  draft = apply(verified.workspace, 'Xác nhận Active PA-B');
  assert.match(fileMap(draft).get(activeFile)!, /hostname PA-B/);
  assert.equal(fileMap(draft).get(networkFile), undefined);
  draft = apply(draft, 'Xác nhận cổng dữ liệu PA-B đã sẵn sàng');
  assert.match(fileMap(draft).get(networkFile)!, /10\.20\.0\.1/);
  const update = readPanosHaChat('Node B priority 90', { design: panosHaChatFromWorkspace(draft)! });
  assert.ok(update);
  const edited = compilePanosHaChat(update, draft);
  assert.ok(edited.workspace, edited.message);
  assert.equal(fileMap(edited.workspace).get(activeFile), undefined);
  assert.equal(fileMap(edited.workspace).get(networkFile), undefined);
  const reread = review(draft, 'Kiểm tra HA Palo Alto');
  assert.ok('capture' in reread);
  const drift = reread.capture.read(correct.replace('Running Configuration: synchronized', 'Running Configuration: not synchronized'));
  assert.ok('error' in drift && drift.error && drift.workspace);
  assert.equal(fileMap(drift.workspace).get(activeFile), undefined);
  assert.equal(fileMap(drift.workspace).get(networkFile), undefined);
});

test('VM-Series chat checks both selected vNIC maps before exporting and reads both joined consoles', () => {
  let draft = design(panosVmChatExample);
  const pending = review(draft, 'Xác nhận chuẩn bị HA Palo Alto');
  assert.ok('message' in pending && /ánh xạ vNIC/.test(pending.message));
  const prep = review(draft, 'Kiểm tra vNIC HA');
  assert.ok('capture' in prep);
  const nodeB = prep.capture.read(vmHaChatCapture('a'));
  assert.ok('capture' in nodeB);
  const wrong = nodeB.capture.read(vmHaChatCapture('a'));
  assert.ok('error' in wrong && /Serial/.test(wrong.error ?? ''));
  const prepared = nodeB.capture.read(vmHaChatCapture('b'));
  assert.ok('workspace' in prepared && prepared.workspace, 'error' in prepared ? prepared.error : undefined);
  draft = apply(prepared.workspace, 'Xác nhận chuẩn bị HA Palo Alto');
  assert.match(fileMap(draft).get(panosHaSetupFiles[0])!, /ha1-backup port ethernet1\/5/);
  const read = review(draft, 'Kiểm tra HA Palo Alto');
  assert.ok('capture' in read);
  const readB = read.capture.read(vmHaChatCapture('a', true));
  assert.ok('capture' in readB);
  const joined = readB.capture.read(vmHaChatCapture('b', true));
  assert.ok('workspace' in joined && joined.workspace, 'error' in joined ? joined.error : undefined);
  const ready = apply(joined.workspace, 'Xác nhận Active VM-B');
  assert.match(fileMap(ready).get(activeFile)!, /hostname VM-B/);
  assert.doesNotMatch(serializeWorkspaceDraft(ready), /00790000000000|vmPreparation|Running Configuration/);
});
