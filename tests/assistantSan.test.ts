import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { readSanChatTurn, sanZoningExample } from '../src/assistantSanIntent.ts';
import { compileSanChat, sanChatDesignFromWorkspace } from '../src/assistantSanWorkflow.ts';
import { requestedSanReview, reviewSanChat } from '../src/assistantSanReview.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { readWorkspaceDraft, serializeWorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';
import { sanFileName } from '../src/platforms/san.ts';
import { enhancedMdsChat, fosChatEvidence, fosChatRequest, mdsChatActive, mdsChatLicenses } from './fixtures/sanChat.ts';

const workspace = { project: { device: { model: 'FG-201G', vendor: 'fortinet', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard' as const, baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const local = async () => assert.fail('complete, scoped chat should run locally');

function workOrder(...texts: string[]) {
  return { workspace, batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: false },
    text: texts.at(-1)!, turns: texts, localOnly: false, offline: false, hold: 'turn-0',
    requestMessages: texts.map((content, index) => ({ id: `turn-${index}`, role: 'user' as const, content, createdAt: index })) };
}

test('SAN chat asks for just the missing fabric value and compiles two distinct FC designs without a provider', async () => {
  const order = enhancedMdsChat.replace(' VSAN 20', '');
  const first = await runAssistantDesignTurn(workOrder(order), local);
  assert.equal(first.progress.pendingFrom, 'turn-0');
  assert.match(first.message, /Fabric B dùng VSAN/);
  const second = await runAssistantDesignTurn({ ...workOrder(order, '20'), progress: first.progress }, local);
  assert.equal(second.progress.pendingFrom, undefined);
  assert.equal(second.progress.deviceIdentified, true);
  assert.deepEqual(second.progress.sanChat?.design.fabrics.B?.vsan, '20');
  const restored = readWorkspaceDraft(serializeWorkspaceDraft(second.workspace));
  const { result } = evaluateWorkspace(restored);
  const preview = new Map(result.previewBlocks.map(({ file, cli }) => [file, cli]));
  assert.match(preview.get(sanFileName('A', 'zoning'))!, /vsan 10[\s\S]*10:00:00:00:00:00:00:01|10:00:00:00:00:00:00:01[\s\S]*vsan 10/);
  assert.match(preview.get(sanFileName('B', 'zoning'))!, /10:00:00:00:00:00:00:02/);
  assert.doesNotMatch(preview.get(sanFileName('A', 'zoning'))!, /50:00:00:00:00:00:00:12/);
  assert.ok(preview.has(sanFileName('A', 'commit')));
  assert.ok(!preview.has(sanFileName('B', 'commit')));
  assert.ok(!result.files.some(({ name }) => /04-activate|05-enable/.test(name)));

  const ambiguous = sanZoningExample.replace('WWPN A 10:00:00:00:00:00:00:01 B', 'WWPN 10:00:00:00:00:00:00:01 B');
  const incomplete = await runAssistantDesignTurn(workOrder(ambiguous), local);
  assert.match(incomplete.message, /HBA01 thuộc Fabric A hay B/);
  const completed = await runAssistantDesignTurn({ ...workOrder(ambiguous, 'A'), progress: incomplete.progress }, local);
  assert.equal(completed.progress.pendingFrom, undefined);
});

test('SAN scope and provider quotes must cover technical facts without overwriting the accepted workspace', async () => {
  const plan = { message: 'Đã đọc.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { kind: 'san-zoning' as const, evidence: fosChatEvidence } };
  const result = await runAssistantDesignTurn(workOrder(fosChatRequest), async (messages, context) => {
    assert.deepEqual(messages.map(({ content }) => content), [fosChatRequest]);
    assert.equal(Reflect.get(context, 'sanZoning'), true);
    return plan;
  });
  assert.match(result.message, /Brocade G610.*Fabric A.*SAN-A.*Fabric B.*SAN-B/);
  assert.deepEqual(result.workspace.project.platform?.sanPortsB, '2-3');
  assert.match(evaluateWorkspace(result.workspace).result.previewBlocks.find(block => block.file === sanFileName('B', 'zoning'))!.cli, /cfgcreate "PROD_B"/);
  const rejected = await runAssistantDesignTurn(workOrder(fosChatRequest + ' Chỉ tạo zone trên Fabric A.'), async () => plan);
  assert.equal(rejected.workspace, workspace);
  assert.match(rejected.message, /mệnh đề SAN chưa được đối chiếu/);
  const changed = { ...plan, topologyPlan: { ...plan.topologyPlan, evidence: fosChatEvidence.map(clause => clause.replace('2-3', '4-5')) } };
  assert.match((await runAssistantDesignTurn(workOrder(fosChatRequest), async () => changed)).message, /chưa khớp/);
  assert.match((await runAssistantDesignTurn(workOrder(sanZoningExample + '\nNối ISL giữa hai switch.'), local)).message, /fabric độc lập/);
  assert.equal(readSanChatTurn(sanZoningExample.replace('hostname MDS-A', 'DS-C9148T-K9')), undefined, 'a device SKU is not an implicit hostname');
  assert.match(compileSanChat(readSanChatTurn(sanZoningExample.replace('B 10:00:00:00:00:00:00:02', 'B 10:00:00:00:00:00:00:01'))!).message, /WWPN/i);
});

test('SAN model aliases resolve each Fabric OS rebrand through its catalog entry', async () => {
  const order = fosChatEvidence.join('\n');
  for (const [label, release, vendor, model] of [
    ['Dell Connectrix DS-6610B', '9.2.2c1', 'dell', 'DS-6610B'],
    ['HPE SN3600B', '9.2.2c', 'hpe', 'SN3600B'],
    ['IBM SAN24B-6', '9.2.2c1', 'ibm', 'SAN24B-6'],
  ]) {
    const text = order.replace('zoning SAN mới cho hai fabric', 'Tạo SAN cho hai con')
      .replace('Brocade G610 9.2.2c1', `${label} ${release}`);
    const result = await runAssistantDesignTurn(workOrder(text), local);
    assert.equal(result.progress.pendingFrom, undefined, result.message);
    assert.deepEqual([result.workspace.project.device.vendor, result.workspace.project.device.model], [vendor, model]);
    assert.ok(evaluateWorkspace(result.workspace).result.previewBlocks.some(block => block.file === sanFileName('B', 'zoning')));
  }
});

test('SAN chat withholds FC enable per fabric until zoning, licenses and operator check match', () => {
  let design = compileSanChat(readSanChatTurn(enhancedMdsChat)!).workspace!;
  function review(text: string) { return reviewSanChat(design, requestedSanReview(text)!); }
  assert.ok('cli' in review('Kiểm tra fabric A'));
  assert.match(Reflect.get(review('Xác nhận fabric A đã đối chiếu cổng FC'), 'message'), /zoning khớp/);
  design = Reflect.get(review('Xác nhận fabric A đã cô lập'), 'workspace');
  const active = Reflect.get(review('Kiểm tra zoning fabric A'), 'capture');
  assert.equal(active.commands.length, 2);
  assert.match(active.read(mdsChatActive('MDS-B')).error, /hostname MDS-A/);
  assert.match(active.read(mdsChatActive().replace('Full DB Copy size: 0 bytes', 'Full DB Copy size: 16 bytes')).error, /Pending.*0 bytes/);
  const observed = active.read(mdsChatActive());
  assert.match(observed.message, /default deny khớp/);
  design = observed.workspace;
  assert.match(Reflect.get(review('Xác nhận fabric A đã đối chiếu cổng FC'), 'message'), /giấy phép/);
  const license = Reflect.get(review('Kiểm tra giấy phép fabric A'), 'capture');
  design = license.read(mdsChatLicenses('MDS-A', 3)).workspace;
  assert.match(Reflect.get(review('Xác nhận fabric A đã đối chiếu cổng FC'), 'message'), /giấy phép/);
  design = license.read(mdsChatLicenses()).workspace;
  design = Reflect.get(review('Xác nhận fabric A đã đối chiếu cổng FC'), 'workspace');
  const paths = evaluateWorkspace(design).result.files.map(({ name }) => name);
  assert.ok(paths.includes(sanFileName('A', 'enable')));
  assert.ok(!paths.includes(sanFileName('B', 'activate')));

  const conflicted = Reflect.get(review('Kiểm tra zoning fabric A'), 'capture').read(mdsChatActive('MDS-A', 10, 'WRONG'));
  assert.match(conflicted.message, /lệch thiết kế/);
  assert.ok(!evaluateWorkspace(conflicted.workspace).result.files.some(({ name }) => name === sanFileName('A', 'enable')));
  const reviseB = readSanChatTurn('Fabric B cổng fc1/9-12', { design: sanChatDesignFromWorkspace(design) })!;
  const revised = compileSanChat(reviseB, design).workspace!;
  assert.equal(revised.project.platform?.sanIsolatedA, 'yes');
  assert.equal(revised.project.platform?.sanActiveA, 'yes');
  assert.equal(revised.project.platform?.sanPortsB, 'fc1/9-12');
  const changedA = readSanChatTurn('Initiator HBA01 WWPN A 10:00:00:00:00:00:00:07', { design: sanChatDesignFromWorkspace(revised) })!;
  const revoked = compileSanChat(changedA, revised).workspace!;
  assert.equal(revoked.project.platform?.sanIsolatedA, undefined);
  assert.ok(!evaluateWorkspace(revoked).result.files.some(({ name }) => name === sanFileName('A', 'enable')));
});
