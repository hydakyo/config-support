import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAssistantBaselineInput } from '../src/assistantBaselineInput.ts';
import { localFortiGatePlan } from '../src/assistantLocal.ts';
import { applyAssistantWorkspacePatch } from '../src/assistantPatch.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';

const workspace: WorkspaceDraft = { project: {
  device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: { tls: 'default' }, physical: [], aggregates: [], vlans: [],
}, values: {} };

test('a fenced FortiOS baseline is reduced to design facts and round-trips through the local renderer', () => {
  const submitted = [
    'Cấu hình FG-201G FortiOS 7.6.7 với baseline như sau:',
    '```cli', 'config system global', '    set hostname "BR-FW"', '    set admintimeout 9',
    '    set timezone "Asia/Ho_Chi_Minh"', '    set admin-https-ssl-versions tlsv1-2 tlsv1-3', 'end', '```',
  ].join('\r\n');
  const parsed = parseAssistantBaselineInput(submitted);
  assert.equal(parsed.kind, 'baseline');
  if (parsed.kind !== 'baseline') throw new Error('expected a locally normalized baseline');
  assert.doesNotMatch(parsed.text, /config system|set admintimeout|end|```/);
  const plan = localFortiGatePlan([parsed.text], workspace, false);
  assert.ok(plan);
  assert.deepEqual(plan.clarifications, []);
  assert.deepEqual(plan.workspacePatch.baseline, { idleMinutes: '9', timezone: 'vietnam', tls: 'modern' });
  const updated = applyAssistantWorkspacePatch(workspace, plan.workspacePatch);
  assert.equal(updated.rejected, false);
  const cli = evaluateWorkspace(updated.workspace).result.files.find(({ name }) => name === '01-baseline.cli')?.text;
  assert.ok(cli);
  for (const line of ['set hostname "BR-FW"', 'set admintimeout 9', 'set timezone "Asia/Ho_Chi_Minh"',
    'set admin-https-ssl-versions tlsv1-2 tlsv1-3']) assert.ok(cli.includes(line), line);
});

test('a block alone can reuse a confirmed device and represent its legacy timezone code semantically', () => {
  const input = parseAssistantBaselineInput('config system global\n set timezone 80\nend');
  assert.equal(input.kind, 'baseline');
  if (input.kind !== 'baseline') return;
  const bound = { ...workspace, project: { ...workspace.project, device: { ...workspace.project.device, hostname: 'BR-FW' } } };
  assert.equal(localFortiGatePlan([input.text], bound, true)?.workspacePatch.baseline?.timezone, 'utc');
});

test('malformed, mixed, ambiguous and credential-bearing blocks fail as a unit without echoing values', () => {
  const secret = 'private-internal-value';
  const inputs = [
    'config system interface\n edit test\nend',
    'config system global\n set hostname BR-FW',
    'config system global\n end',
    'config system global\n set hostname BR-FW\n end\n set hostname FW-2',
    '```cli\n config system global\n set hostname BR-FW\nend',
    'config system global\n set hostname BR-FW\n set hostname FW-2\n end',
    'hostname FW-2\nconfig system global\n set hostname BR-FW\nend',
    'config system global\n set admintimeout 481\nend',
    'config system global\n set timezone "Europe/London"\nend',
    'config system global\n set admin-https-ssl-versions tlsv1-2\nend',
    'config system global\n set hostname BR-FW\nset admin-ssh-v1 disable\nend',
    'config system global\n set hostname "BR-FW" ; end\nend',
    'config system global\n set hostname BR-FW\n set password ' + secret + '\n end',
    'API key: ' + secret + '\nconfig system global\n set hostname BR-FW\nend',
    'login ' + secret + '\nconfig system global\n set hostname BR-FW\nend',
  ];
  for (const input of inputs) {
    const actual = parseAssistantBaselineInput(input);
    assert.equal(actual.kind, 'error', input);
    assert.equal('text' in actual, false);
    assert.ok(!JSON.stringify(actual).includes(secret));
  }
  assert.deepEqual(parseAssistantBaselineInput('Tạo VLAN 10 trên C9200'), { kind: 'plain' });
});
