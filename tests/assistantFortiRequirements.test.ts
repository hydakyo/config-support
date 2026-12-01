import assert from 'node:assert/strict';
import test from 'node:test';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { readFortiRequirements, verifyFortiBaseline } from '../src/assistantFortiRequirements.ts';
import { checkFortiRowAssignments } from '../src/assistantDesignFacts.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const device = { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'FW-TEST' };
const workspace: WorkspaceDraft = {
  project: { device, profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
};

function send(text: string, baseline: Record<string, string>) {
  return runAssistantDesignTurn({
    text, turns: [text], requestMessages: [{ role: 'user', id: 'turn', content: text, createdAt: 0 }],
    workspace, batch: emptySwitchBatch(), target: 'device', progress: { deviceIdentified: true },
    hold: 'turn', localOnly: false, offline: false,
  }, async () => ({ message: 'Theo phiếu.', assumptions: [], clarifications: [], workspacePatch: { device, baseline } }));
}

test('labels bind both DNS and NTP roles, including shorthand within one pair', () => {
  const { values, question } = readFortiRequirements([
    'Đặt timeout quản trị 28 phút. DNS over TLS, DNS chính 192.0.2.53, phụ 192.0.2.54. ' +
    'Primary NTP time-a.example.net và secondary time-b.example.net. Múi giờ UTC. TLS quản trị 1.2 và 1.3.',
  ], device);
  assert.equal(question, undefined);
  assert.deepEqual(values, { idleMinutes: '28', dnsTransport: 'dot', dnsPrimary: '192.0.2.53', dnsSecondary: '192.0.2.54',
    ntpPrimary: 'time-a.example.net', ntpSecondary: 'time-b.example.net', timezone: 'utc', tls: 'modern' });
});

test('conflicting or negative assignments remain unresolved until an explicit correction for that field', () => {
  const conflict = 'Timeout quản trị 15 phút, timeout quản trị 20 phút. DNS chính 192.0.2.1.';
  assert.match(readFortiRequirements([conflict], device).question!, /xác nhận.*timeout/);
  assert.match(readFortiRequirements([conflict, 'Múi giờ UTC'], device).question!, /timeout/);
  const corrected = readFortiRequirements([conflict, 'Đặt timeout quản trị thành 20 phút'], device);
  assert.equal(corrected.question, undefined);
  assert.equal(corrected.values.idleMinutes, '20');
  assert.match(readFortiRequirements(['Đừng đổi DNS chính thành 192.0.2.99'], device).question!, /xác nhận.*DNS chính/);
});

test('hosted proposal cannot assign an admin timeout derived from another service or an incidental number', async () => {
  const result = await send('Theo phiếu kỹ thuật, session timeout 22 phút.', { idleMinutes: '22' });
  assert.equal(result.workspace, workspace);
  assert.match(result.message, /xác nhận timeout quản trị/);
  assert.equal(result.progress.pendingFrom, 'turn');
});

test('online design corrects omitted and swapped explicit fields, then verifies the actual baseline CLI', async () => {
  const result = await send('Theo phiếu kỹ thuật, DNS cleartext, DNS chính 192.0.2.53, phụ 192.0.2.54. ' +
    'Đặt timeout quản trị 29 phút, NTP chính time-a.example.net và phụ time-b.example.net.', {
    dnsTransport: 'cleartext', dnsPrimary: '192.0.2.54', dnsSecondary: '192.0.2.53',
    ntpPrimary: 'time-b.example.net', ntpSecondary: 'time-a.example.net',
  });
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const files = evaluateWorkspace(result.workspace).result.files;
  const expected = { dnsPrimary: '192.0.2.53', dnsSecondary: '192.0.2.54', idleMinutes: '29',
    ntpPrimary: 'time-a.example.net', ntpSecondary: 'time-b.example.net', dnsTransport: 'cleartext' };
  assert.equal(verifyFortiBaseline(expected, device, files), undefined);
  const wrong = files.map(file => ({ ...file, text: file.text.replace('set secondary 192.0.2.54', 'set secondary 192.0.2.55') }));
  assert.match(verifyFortiBaseline(expected, device, wrong)!, /chưa khớp DNS phụ/);
  assert.match(verifyFortiBaseline(expected, device, files.filter(file => file.name.endsWith('.md')))!, /Chưa có baseline CLI/);
});

test('VLAN gateway assignments stay bound to the stated VLAN IDs; parent ports do not acquire them', () => {
  const vlan = (vlanId: string, name: string, cidr: string) => ({ vlanId, name, cidr, alias: '', parent: 'port19' });
  const turns = ['VLAN 121 tên FIN trên port19 có gateway 10.121.0.1/24. VLAN 142 OPS trên port19, IP 10.142.0.1/24.'];
  const vlans = [vlan('121', 'FIN', '10.121.0.1/24'), vlan('142', 'OPS', '10.142.0.1/24')];
  assert.equal(checkFortiRowAssignments(turns, { ...workspace.project, vlans }), undefined);
  assert.match(checkFortiRowAssignments(turns, { ...workspace.project, vlans: [
    vlan('121', 'FIN', '10.142.0.1/24'), vlan('142', 'OPS', '10.121.0.1/24'),
  ] })!, /10\.121\.0\.1\/24.*VLAN 121/);
});

test('multiple physical port addresses are checked against their own row even when both are present', () => {
  const turns = ['Đặt port17 IP 192.0.2.1/30 và port18 IP 198.51.100.1/30.'];
  const physical = [{ port: 'port17', cidr: '192.0.2.1/30', alias: '' }, { port: 'port18', cidr: '198.51.100.1/30', alias: '' }];
  assert.equal(checkFortiRowAssignments(turns, { ...workspace.project, physical }), undefined);
  assert.match(checkFortiRowAssignments(turns, { ...workspace.project, physical: physical.slice(0, 1) })!, /port18/);
});

test('a provider cannot silently use another service endpoint as a secondary resolver', async () => {
  const held = await send('Theo đề xuất, DNS cleartext, DNS1 192.0.2.53 và NTP time.example.net.', {
    dnsPrimary: '192.0.2.53', dnsSecondary: '192.0.2.99', dnsTransport: 'cleartext', ntpPrimary: 'time.example.net',
  });
  assert.match(held.message, /xác nhận DNS phụ/);
  assert.equal(held.workspace, workspace);
  const roles = readFortiRequirements(['Secondary DNS 192.0.2.99, DNS1 192.0.2.53, NTP time.example.net'], device);
  assert.equal(roles.question, undefined);
  assert.deepEqual(roles.values, { dnsSecondary: '192.0.2.99', dnsPrimary: '192.0.2.53', ntpPrimary: 'time.example.net' });
});

test('a negative role without a value or an unsupported TLS set cannot borrow any valid plan', async () => {
  for (const request of ['Không đổi DNS chính. Theo phiếu đặt timeout quản trị 19 phút.',
    'Theo phiếu, TLS quản trị 1.3.', 'Theo phiếu, TLS quản trị 1.2 và 1.3, 1.0.']) {
    const held = await send(request, { idleMinutes: '19', tls: 'modern' });
    assert.equal(held.workspace, workspace, held.message);
    assert.match(held.message, /xác nhận/);
  }
  const unrelated = await send('Theo phiếu, đặt timeout 18 phút cho TCP.', {});
  assert.equal(unrelated.workspace, workspace);
  assert.match(unrelated.message, /dịch vụ/);
});

test('FAZ server and serial are associated with the logger and verified in its own config table', async () => {
  const result = await send('Theo phiếu, FortiAnalyzer tại 192.0.2.88 serial FAZLAB0012.', {});
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const expected = { fortianalyzerServer: '192.0.2.88', fortianalyzerSerial: 'FAZLAB0012' };
  const files = evaluateWorkspace(result.workspace).result.files;
  assert.equal(verifyFortiBaseline(expected, device, files), undefined);
  const misplaced = files.map(f => ({ ...f, text: f.text.replace('config log fortianalyzer setting', 'config log syslogd setting') }));
  assert.match(verifyFortiBaseline(expected, device, misplaced)!, /khớp đích FortiAnalyzer/);
  const missingSerial = await send('Theo phiếu, FortiAnalyzer tại 192.0.2.88.', {});
  assert.equal(missingSerial.workspace, workspace);
  assert.match(missingSerial.message, /serial/i);
});

test('Syslog TLS checks its downloadable collector, port and format, and never manufactures review evidence', async () => {
  const text = 'Theo phiếu, Syslog TLS đến logs.example.net cổng 6518 định dạng CEF.';
  const expected = { syslogServer: 'logs.example.net', syslogPort: '6518', syslogFormat: 'cef' };
  assert.deepEqual(readFortiRequirements([text], device).values, expected);
  const held = await send(text, {});
  assert.equal(held.workspace, workspace);
  assert.match(held.message, /listener TLS|Syslog/);
  const reviewed: WorkspaceDraft = { ...workspace, project: { ...workspace.project, baseline: { ...expected, syslogReviewed: 'yes' } } };
  const files = evaluateWorkspace(reviewed).result.files;
  assert.equal(verifyFortiBaseline(expected, device, files), undefined);
  const mismatched = files.map(f => ({ ...f, text: f.text.replace('set port 6518', 'set port 6520') }));
  assert.match(verifyFortiBaseline(expected, device, mismatched)!, /cổng Syslog/);
  assert.match(verifyFortiBaseline(expected, device, files.filter(f => !f.name.includes('syslog')))!, /listener TLS/);
});

test('an unbound chat does not export a previously opened same-SKU baseline unless provided', async () => {
  const text = 'FG-201G 7.6.7 hostname NEW-FW. Theo chỉ dẫn, timeout quản trị 25 phút.';
  const dirty: WorkspaceDraft = { ...workspace, project: { ...workspace.project,
    baseline: { ntpPrimary: '192.0.2.81', idleMinutes: '9', syslogReviewed: 'yes' } } };
  const result = await runAssistantDesignTurn({
    text, turns: [text], requestMessages: [{ role: 'user', id: 't', content: text, createdAt: 0 }],
    workspace: dirty, batch: emptySwitchBatch(), target: 'device', progress: { deviceIdentified: false },
    hold: 't', localOnly: false, offline: false,
  }, async () => ({ message: 'Đã dựng.', assumptions: [], clarifications: [], workspacePatch: { device: { ...device, hostname: 'NEW-FW' } } }));
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.deepEqual(result.workspace.project.baseline, { idleMinutes: '25' });
  const cli = evaluateWorkspace(result.workspace).result.files.find(f => f.name === '01-baseline.cli')!.text;
  assert.doesNotMatch(cli, /192\.0\.2\.81/);
});
