import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPlanTarget, requestedScope, resolveAssistantDevice } from '../src/assistantIntent.ts';
import { localFortiGatePlan } from '../src/assistantLocal.ts';
import type { AssistantPlan } from '../src/assistantContract.ts';
import type { WorkspaceDraft } from '../src/draft.ts';

const workspace: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'FW-A' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const device = workspace.project.device;
const plan = (): AssistantPlan => ({ message: 'Bản nháp', assumptions: [], clarifications: [], workspacePatch: { device: { hostname: 'FW-A' } } });

test('device resolution uses stated hardware and release, including clarification across turns', () => {
  assert.match(resolveAssistantDevice(['Tạo baseline FortiGate 90G, FortiOS 7.6.7']).question!, /revision/i);
  assert.equal(resolveAssistantDevice(['Tạo baseline FortiGate 90G', '7.6.7', 'Rev2']).entry?.hardwareRevision, 'Rev2');
  assert.equal(resolveAssistantDevice(['FortiGate 200F build 3704', 'đổi sang FortiOS 7.6.8']).entry?.build, '3744');
  assert.ok(resolveAssistantDevice(['đổi sang FG-9999X'], device).question);
  assert.ok(resolveAssistantDevice(['7.6.99'], device).question);
  assert.ok(resolveAssistantDevice(['C1000'], device).question);
  assert.equal(resolveAssistantDevice(['múi giờ Việt Nam'], device).entry?.model, device.model);
  assert.ok(resolveAssistantDevice(['múi giờ Việt Nam']).question);
});

test('a model-invented release or unrelated SKU cannot change an established design', () => {
  const proposed = plan();
  proposed.workspacePatch.device = { model: 'FG-200F', version: '7.6.7' };
  assert.ok(checkPlanTarget(proposed, ['Tạo baseline FortiGate 200F'], device, 'device'));
  assert.ok(checkPlanTarget(proposed, ['Tạo baseline FortiGate 201G firmware 7.6.7'], device, 'device'));
  assert.equal(checkPlanTarget(proposed, ['Tạo baseline FortiGate 200F firmware 7.6.7'], device, 'device'), undefined);
  assert.equal(proposed.workspacePatch.device?.build, '3704');
});

test('two switches can be a single stack or two standalone units, with no target button', () => {
  assert.equal(requestedScope('Tạo hai switch C1000'), 'switch-batch');
  assert.equal(requestedScope('Tạo stack cho hai switch C9300'), 'device');
  assert.ok(checkPlanTarget(plan(), ['Tạo hai switch C1000'], device, 'device'));
});

test('offline parser consumes the complete supported design and declines the entire unsupported request', () => {
  assert.equal(localFortiGatePlan(['FortiGate 201G, FortiOS 7.6.7, hostname FW-A, thêm BGP 65001'], workspace, false), undefined);
  assert.equal(localFortiGatePlan(['Không đổi timeout 10 phút'], workspace, true), undefined);
  assert.equal(localFortiGatePlan(['Đừng đổi timeout 10 phút'], workspace, true), undefined);
  assert.equal(localFortiGatePlan(['Đổi hostname tầng-2'], workspace, true), undefined);
  const result = localFortiGatePlan(['Tạo baseline FortiGate 201G, timeout 12 phút', '7.6.7', 'FW-B'], workspace, false, 'Bạn muốn đặt hostname nào cho FG-201G?');
  assert.deepEqual(result?.workspacePatch.baseline, { idleMinutes: '12' });
  assert.equal(result?.workspacePatch.device?.hostname, 'FW-B');
});
