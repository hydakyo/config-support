import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localCatalogBaselinePlan } from '../src/assistantCatalogBaseline.ts';
import { applyAssistantWorkspacePatch } from '../src/assistantPatch.ts';
import { devices } from '../src/catalog.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';

const fresh: WorkspaceDraft = {
  project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
};

test('local Cisco baseline uses the actual switch renderer after a plain firmware and hostname reply', () => {
  const turns = ['Tạo baseline khuyến nghị cho Cisco C1000-24T-4G-L'];
  const first = localCatalogBaselinePlan(turns, fresh, false);
  assert.match(first!.clarifications.join(' '), /phiên bản/);
  assert.deepEqual(first!.workspacePatch, {});
  turns.push('15.2(7)E14');
  const next = localCatalogBaselinePlan(turns, fresh, false);
  assert.match(next!.clarifications.join(' '), /hostname/);
  turns.push('SW-BR01');
  const plan = localCatalogBaselinePlan(turns, fresh, false, next!.clarifications[0]);
  assert.deepEqual(plan!.clarifications, []);
  const result = applyAssistantWorkspacePatch(fresh, plan!.workspacePatch);
  const baseline = evaluateWorkspace(result.workspace).result.files.find(({ name }) => name === '01-baseline.cli');
  assert.match(baseline?.text ?? '', /^hostname SW-BR01$/m);
  assert.match(baseline?.text ?? '', /exec-timeout 5 0/);
});

test('baseline-only requests need an identified target and never drop extra requirements', () => {
  const ask = localCatalogBaselinePlan(['Tạo baseline hostname FW-01'], fresh, false);
  assert.deepEqual(ask?.workspacePatch, {});
  assert.match(ask!.clarifications[0], /model\/SKU/);
  const family = localCatalogBaselinePlan(['Cấu hình baseline cho Cisco C1000, hostname SW-01'], fresh, false);
  assert.deepEqual(family?.workspacePatch, {});
  assert.match(family!.clarifications[0], /SKU/);
  const base = 'Tạo baseline cho FPR-1120, hostname FW-01';
  const known = localCatalogBaselinePlan([base], fresh, false);
  assert.equal(known?.workspacePatch.device?.version, '9.24(10)');
  assert.ok(known?.assumptions.length);
  for (const extra of ['DNS 192.0.2.53', 'và tạo VLAN 20', 'không bật SSH', 'HA', 'baseline công ty ABC', 'firmware 99.1.2']) {
    assert.equal(localCatalogBaselinePlan([base + ', ' + extra], fresh, false), undefined, extra);
  }
  assert.equal(localCatalogBaselinePlan(['Cấu hình baseline cho FortiGate 201G, FortiOS 7.6.7, hostname FW-01'], fresh, false), undefined);
});

test('full marketed product, OS and catalog release are usable for every non-FortiOS baseline', () => {
  for (const entry of devices.filter(({ fortios }) => !fortios)) {
    const build = entry.build ? ' build ' + entry.build : '';
    const query = `Tạo baseline ${entry.product}, ${entry.os} ${entry.version}${build}, hostname NODE01`;
    const plan = localCatalogBaselinePlan([query], fresh, false);
    const target = plan?.workspacePatch.device;
    assert.deepEqual([target?.vendor, target?.model, target?.version, target?.build], [entry.vendor, entry.model, entry.version, entry.build], query);
  }
});
