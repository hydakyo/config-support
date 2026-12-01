import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAssistantWorkspacePatch, buildAssistantContext, findAssistantModelHints } from '../src/assistantPatch.ts';
import { assistantResponseSchema } from '../src/assistantContract.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';
import { devices } from '../src/catalog.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const draft: WorkspaceDraft = {
  project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
};
const empty = emptySwitchBatch();

test('exact SKUs win over broad families, do not match shorter SKUs, and report several physical targets', () => {
  const last = 'C1300-48FP-4X';
  const query = 'Cấu hình theo baseline Cisco Catalyst ' + last + ', VLAN 440 và TCP 6200.';
  assert.deepEqual(findAssistantModelHints(query).exactModels, [last]);
  const context = buildAssistantContext(draft, empty, 'device', query);
  assert.deepEqual(context.catalogCandidates.map(({ model }) => model), [last]);
  assert.ok(context.catalogCandidates[0].fieldDefinitions?.length);
  assert.equal(context.candidateListTruncated, false);
  assert.deepEqual(findAssistantModelHints('Palo Alto 415-5G và FGT201G').exactModels, ['PA-415-5G', 'FG-201G']);
  assert.deepEqual(findAssistantModelHints('PA-415-UNKNOWN').unknownModels, ['pa-415-unknown']);
  assert.deepEqual(findAssistantModelHints('mở UDP 6200, VLAN 440').exactModels, []);
  assert.deepEqual(findAssistantModelHints('Check Point 6200').exactModels, ['6200']);
});

test('every catalog product label including complete commercial name and SKU resolves to its model', () => {
  for (const entry of devices) {
    const hints = findAssistantModelHints(entry.product);
    assert.deepEqual(hints.exactModels, [entry.model], entry.product);
    assert.deepEqual(hints.unknownModels, [], entry.product);
  }
});

test('family, ambiguous commercial designation and precise part number keep their own level of specificity', () => {
  const family = findAssistantModelHints('Cisco 9200L chạy standalone');
  assert.equal(family.exactModels.length, 0);
  assert.ok(family.familyModels.length > 1 && family.familyModels.every((name) => name.startsWith('C9200L-')));
  const aruba = findAssistantModelHints('Aruba CX 8325-48Y8C');
  assert.deepEqual(aruba.exactModels.sort(), ['JL624A', 'JL625A']);
  assert.deepEqual(findAssistantModelHints('Aruba CX 8325-48Y8C, mã JL625A').exactModels, ['JL625A']);
});

test('a fresh conversation has no implicit FG-201G and short replies use the most recent model named by the user', () => {
  const fresh = buildAssistantContext(draft, empty, 'device', 'Baseline cho chi nhánh', { hasDeviceTarget: false });
  assert.equal(fresh.catalogCandidates.length, 0);
  assert.equal(fresh.currentCatalogDevice, undefined);
  assert.equal(fresh.currentDesign, undefined);
  const history = ['Baseline cho FortiGate 200F', 'đổi thành FortiGate 90G'];
  const next = buildAssistantContext(draft, empty, 'device', 'FortiOS 7.6.7, Rev2', { hasDeviceTarget: false, priorUserMessages: history });
  assert.ok(next.catalogCandidates.length && next.catalogCandidates.every(({ model }) => model === 'FG-90G'));
  assert.equal(next.catalogSource, 'history');
  const unsupported = buildAssistantContext(draft, empty, 'device', 'đổi sang PA-415-XX', { priorUserMessages: history });
  assert.equal(unsupported.catalogCandidates.length, 0);
  assert.ok(unsupported.unrecognizedModelHints.length);
});

test('FortiOS baseline defaults and adapter-specific baseline fields refer to the requested device', () => {
  const forti = buildAssistantContext(draft, empty, 'device', 'FortiGate 200F');
  assert.equal(forti.baselineStandard?.id, 'FGT-BL-001');
  assert.equal(forti.baselineDefaults?.idleMinutes, '5');
  assert.equal(forti.defaultProfile, 'standard');
  const cisco = buildAssistantContext(draft, empty, 'device', 'Cisco C1000-24T-4G-L');
  assert.equal(cisco.baselineStandard, undefined);
  assert.equal(cisco.baselineFields.length, 0);
  const fields = cisco.catalogCandidates[0].fieldDefinitions ?? [];
  assert.ok(fields.some(({ key, section }) => key === 'timeout' && section === 'baseline'));
  assert.ok(!fields.some(({ key }) => key === 'ssh' || key === 'factoryReviewed'));
});

test('FortiGate standard metadata cannot be proposed as writable baseline overrides', () => {
  const context = buildAssistantContext(draft, empty, 'device', 'FortiGate 201G FortiOS 7.6.7, baseline và VLAN 10');
  const plan = { message: 'Áp dụng baseline và VLAN 10.', clarifications: [], assumptions: [] };
  for (const field of ['id', 'version', 'state', 'syslogReviewed', 'unknown']) {
    const metadata = { [field]: field === 'id' ? 'FGT-BL-001' : 'test' };
    assert.equal(readAssistantPlan({ ...plan, workspacePatch: { baseline: metadata } }), undefined);
    assert.equal(readAssistantPlan({ ...plan, workspacePatch: {}, switchBatchPatch: { template: { baseline: metadata } } }), undefined);
  }
  const schema = assistantResponseSchema.properties.workspacePatch.properties.baseline;
  assert.deepEqual(Object.keys(schema.properties).sort(), context.baselineFields.map(({ key }) => key).sort());
  const patch = { device: { hostname: 'FW-LAB' }, profile: context.defaultProfile, baseline: { idleMinutes: '8' } };
  const parsed = readAssistantPlan({ ...plan, workspacePatch: patch });
  assert.ok(parsed);
  const applied = applyAssistantWorkspacePatch(draft, parsed.workspacePatch);
  assert.equal(applied.rejected, false);
  assert.equal(applied.workspace.project.profile, 'standard');
  assert.equal(applied.workspace.project.baseline.idleMinutes, '8');
});

test('large drafts are bounded by UTF-8 size without sending partial interface rows', () => {
  const large = structuredClone(draft);
  large.project.device.hostname = 'FW-01';
  large.project.physical = Array.from({ length: 400 }, (_, index) => ({
    port: 'port' + index, alias: 'Cổng kết nối đường truyền'.repeat(4), cidr: '',
  }));
  const context = buildAssistantContext(large, empty, 'device', 'đổi NTP cho thiết bị này');
  assert.equal(context.currentDesign?.device.hostname, 'FW-01');
  assert.ok(context.contextOmissions.includes('currentDesign.physical'));
  assert.equal(context.currentDesign?.physical, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(context)) <= 30 * 1024);
  assert.equal(large.project.physical.length, 400);
});
