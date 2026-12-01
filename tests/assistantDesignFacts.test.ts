import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAssistantDesignFacts } from '../src/assistantDesignFacts.ts';
import type { AssistantPlan, AssistantWorkspacePatch } from '../src/assistantContract.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch, newBatchDevice, type SwitchBatchWorkspace } from '../src/switchFleet.ts';

const draft: WorkspaceDraft = { project: { device: {
  vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'DC-FW',
}, profile: 'standard', baseline: { dnsPrimary: '192.0.2.53' }, physical: [{ port: 'port1', cidr: '10.0.0.1/24', alias: '' }],
aggregates: [], vlans: [] }, values: {} };
const plan = (workspacePatch: AssistantWorkspacePatch): AssistantPlan => ({ workspacePatch, clarifications: [], assumptions: [], message: '' });
const check = (patch: AssistantWorkspacePatch, text: string[], bound = false) =>
  checkAssistantDesignFacts(plan(patch), text, draft, emptySwitchBatch(), bound);
const port = (id: string, cidr: string) => ({ physical: [{ port: id, cidr, alias: '' }] });

test('fresh designs ground hostname and services in user turns, not the startup device or substrings', () => {
  assert.ok(check({ device: { hostname: 'DC-FW' } }, ['baseline FG-201G']));
  assert.ok(check({ device: { hostname: 'FW' } }, ['hostname BR-FW']));
  assert.equal(check({ device: { hostname: 'BR-FW' } }, ['hostname br-fw.']), undefined);
  assert.ok(check({ baseline: { dnsPrimary: '192.0.2.53' } }, ['baseline']));
  assert.ok(check({ baseline: { dnsPrimary: '192.0.2.5' } }, ['DNS 192.0.2.53']));
  assert.equal(check({ baseline: { ntpPrimary: 'time.example.net' } }, ['NTP time.example.net.']), undefined);
  assert.equal(check({ profile: 'standard', baseline: { idleMinutes: '5', timezone: 'vietnam', tls: 'modern' } }, []), undefined);
  assert.equal(check({ device: { hostname: 'DC-FW' }, baseline: { dnsPrimary: '192.0.2.53' } }, [], true), undefined);
  assert.ok(check({ device: { model: 'FG-200F', hostname: 'DC-FW' } }, [], true));
});

test('network CIDRs require a stated prefix, a stated mask or an existing prefix on exactly that row', () => {
  assert.equal(check(port('port1', '10.0.0.1/24'), [], true), undefined);
  assert.ok(check(port('port2', '10.0.0.1/24'), [], true));
  assert.ok(check(port('port2', '10.0.0.1/24'), ['IP 10.0.0.1/25'], true));
  assert.ok(check(port('port2', '10.0.0.1/24'), ['IP 10.0.0.1'], true));
  assert.equal(check(port('port2', '10.0.0.1/24'), ['IP 10 chấm 0 chấm 0 chấm 1 gạch chéo 24']), undefined);
  assert.equal(check(port('port1', '10.0.1.1/24'), ['đổi IP port1 thành 10.0.1.1'], true), undefined);
  assert.equal(check(port('port2', '10.0.2.1/24'), ['10.0.2.1 mask 255.255.255.0']), undefined);
  const rows = [{ key: 0, row: { type: 'port', ports: 'port1', alias: '', cidr: '10.0.0.99/24' } }];
  assert.ok(check({ values: { 'fortigate-rows': rows } }, ['thêm giao diện'], true));
});

test('batch devices require exact individual values or a bounded common-stem hostname and IP interval', () => {
  const template = { id: 'access', name: 'Access', managementVlanId: '20', workspace: draft };
  const batch: SwitchBatchWorkspace = { name: 'Branches', templates: [template], devices: [newBatchDevice('access', 'SW-02', '10.0.0.12/24')] };
  const run = (text: string, hostname = 'SW-03', managementCidr = '10.0.0.13/24', name = 'Access') => {
    const request = { ...plan({}), switchBatchPatch: { template: { name }, devices: [{ hostname, managementCidr }] } };
    return checkAssistantDesignFacts(request, [text], draft, batch, false);
  };
  assert.equal(run('', 'SW-02', '10.0.0.12/24'), undefined);
  assert.ok(run('', 'SW-02', '10.0.0.12/24', 'Other'));
  assert.equal(run('SW-01 đến SW-04, IP 10.0.0.11 đến 10.0.0.14/24'), undefined);
  assert.equal(run('SW-01–04, 10.0.0.11-14/24'), undefined);
  assert.ok(run('SW-01 đến SW-04, 10.0.0.11 và 10.0.0.14/24'));
  assert.ok(run('SW-01 và SW-04, IP 10.0.0.11-14/24'));
  assert.ok(run('SW-01–SW-04, 10.0.0.11/24 đến 10.0.1.14/24'));
  assert.ok(run('SW-01 đến SW-04, 10.0.0.11 đến 10.0.0.14'));
  assert.ok(run('SW-01 đến SW-04, 10.0.0.11/25 đến 10.0.0.14/24'));
  assert.ok(run('SW-01..SW-04, 10.0.0.11..10.0.0.14/24', 'SW-3'));
  assert.ok(run('SW-01 đến SW-04, IP 10.0.0.11-14/24', 'SW-09'));
});
