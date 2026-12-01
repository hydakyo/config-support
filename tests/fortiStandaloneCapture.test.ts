import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDraft, retargetFirmwareDesign, serializeDraft } from '../src/draft.ts';
import { applyFortiEvidence, applyFortiReferences, fortiReplacementIssue, markFortiTargetChanged, resetFortiEvidence } from '../src/fortiEvidence.ts';
import { fortiRefcountMaxLength, readFortiRefcount } from '../src/fortiRefcount.ts';
import { attemptedFortiPortTables, fortiDiscoveryMaxLength, readFortiDiscovery } from '../src/fortiShowParser.ts';
import { fortiStandaloneIdentityCommands, readFortiStandaloneCapture } from '../src/fortiStandaloneCapture.ts';
import { generate } from '../src/generate.ts';
import type { ProjectInput } from '../src/model.ts';

const serial = 'FG201GTK00000001';
const source = { sourceHost: 'FortiGate-201G', sourceSerial: serial };
const prompt = `${source.sourceHost} #`;
const project: ProjectInput = {
  device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'lab-fw-renamed' },
  profile: 'standard', baseline: {}, physical: [], vlans: [],
  aggregates: [{ name: 'uplink', members: ['port10', 'port11'], mode: 'active', alias: '', cidr: '' }],
};
const status = [
  `${prompt} get system status`, 'Version: FortiGate-201G v7.6.7,build3704,260101 (GA.M)', `Serial-Number: ${serial}`,
  `Hostname: ${source.sourceHost}`, 'Operation Mode: NAT', 'Current virtual domain: root', 'Virtual domain configuration: disable',
  'Virtual domains status: 1 in NAT mode, 0 in TP mode', 'Current HA mode: standalone',
].join('\n');
const nextDevice = { ...project.device, version: '7.6.8', build: '3744' };
const nextStatus = status.replace('v7.6.7,build3704', 'v7.6.8,build3744');
const shows = (path: string, ...rows: string[]) => [`${prompt} show ${path}`, `config ${path}`, ...rows, 'end', prompt].join('\n');
const ntp = shows('system ntp', ' set server-mode disable');
const interfaces = (ip = '') => shows('system interface', ' edit "port10"', '  set type physical', ...(ip ? [`  set ip ${ip}`] : []),
  ' next', ' edit "port11"', '  set type physical', ' next');
const reports = { 'interface/port10': [{ kind: 'other', table: 'router.static', id: '42' }] } as const;

function read(body: string, target = project.device, previous?: ProjectInput['fortiEvidence']) {
  return readFortiStandaloneCapture(body, target, fortiDiscoveryMaxLength, 'show', previous);
}

function readBound(body: string, first = status, target = project.device, previous?: ProjectInput['fortiEvidence']) {
  const capture = read(`${first}\n${body}`, target, previous);
  if ('error' in capture) assert.fail(capture.error);
  assert.deepEqual(capture.identity, source);
  const result = readFortiDiscovery(capture.body, { standaloneHost: capture.identity.sourceHost });
  if (result.error !== undefined) assert.fail(result.error);
  return { ...result, ...capture.identity };
}

function readRaw(body: string) {
  const result = readFortiDiscovery(body);
  if (result.error !== undefined) assert.fail(result.error);
  return result;
}

const hasFile = (input: ProjectInput, name: string) => generate(input).files.some((file) => file.name === name);

test('standalone capture binds exact model, firmware and source serial including factory hostname', () => {
  const quotes = ` set description "Uplink ghi chú\nOTHER-FGT # get system status\ncase with an escaped \\\"quote\\\""`;
  const physical = interfaces().replace('  set type physical', `  set type physical\n${quotes}`);
  const dhcp = shows('system dhcp server', ' edit 7', '  set interface "port10"', ' next');
  const result = readBound([physical, shows('system virtual-switch'), shows('system switch-interface'), dhcp, ntp].join('\n'),
    `\uFEFF\n${status.replace('get system status', 'get sys stat').replaceAll('\n', '\r\n')}`);
  assert.deepEqual(result.dhcp, [{ id: '7', interface: 'port10' }]);
  assert.ok(result.hasBothLanTables && result.hasBoundedInterfaceTable);
  assert.deepEqual(result.physicalInterfaces?.map(({ name }) => name), ['port10', 'port11']);
  assert.notEqual(project.device.hostname, result.sourceHost);
});

test('refuses incomplete or contradictory identity and a different serial with the same prompt', () => {
  for (const badStatus of [
    status.replace('FortiGate-201G v', 'FortiGate-200G v'), status.replace('build3704', 'build3744'), status.replace('GA.M', 'Beta 1.F'),
    status.replace('Operation Mode: NAT', 'Operation Mode: Transparent'), status.replace('configuration: disable', 'configuration: enable'),
    status.replace('Current virtual domain: root', 'Current virtual domain: corp'), status.replace('mode: standalone', 'mode: a-p, primary'),
    status.replace('get system status', 'get system status | grep Version'), status.replace('201G # get', '201G $ get'),
    status.replace('Hostname: FortiGate-201G', 'Hostname: Other'), status.replace(`Serial-Number: ${serial}`, 'Serial-Number: redacted'),
    status.replace(`Serial-Number: ${serial}`, `Serial-Number: ${serial}\nSerial-Number: ${serial}`),
    status.replace('Operation Mode: NAT', 'Operation Mode: NAT\nOperation Mode: NAT'),
    status.replace('Operation Mode: NAT', 'Operation Mode: NAT\n--More--'),
    `get system status\n${status.split('\n').slice(1).join('\n')}`, `Operation Mode: Transparent\nCurrent virtual domain: root`,
  ]) assert.ok('error' in read(`${badStatus}\n${ntp}`), badStatus);
  const wrongSerial = read(`${status.replace(serial, 'FG201GTK00000002')}\n${ntp}`, project.device, source);
  assert.deepEqual('error' in wrongSerial ? wrongSerial.changedTarget : true, undefined);
  assert.match('error' in wrongSerial ? wrongSerial.error : '', /Serial không khớp/);
  assert.ok('error' in read(`${ntp}\n${status}`));
  assert.deepEqual(read(ntp), { body: ntp });
  assert.ok('error' in read(ntp, project.device, source));
});

test('a clipped quoted value retains the verified commands before it without treating quoted lines as commands', () => {
  const clipped = read([status, shows('full-configuration system session-helper').replace('config full-configuration', 'config'),
    `${prompt} show system dhcp server`, 'config system dhcp server', ' edit 7', '  set interface "lan',
    `${prompt} show system ntp`,
  ].join('\n'), project.device, source);
  assert.ok('error' in clipped && clipped.checkedPrefix);
  assert.deepEqual(clipped.checkedPrefix.identity, source);
  assert.deepEqual(attemptedFortiPortTables(clipped.checkedPrefix.body, source.sourceHost), ['dhcp']);
});

test('with the known serial, explicit HA or release change invalidates approvals even without show output', () => {
  const scoped = status.replace(`${prompt} get`, `${source.sourceHost} (Primary) # get`).replace('standalone', 'a-p, primary');
  for (const changed of [scoped, status.replace('build3704', 'build3744'), status.replace('Operation Mode: NAT', 'Operation Mode: Transparent'),
    status.replaceAll(source.sourceHost, 'renamed-at-console')]) {
    const result = read(changed, project.device, source);
    assert.ok('error' in result);
    assert.equal(result.changedTarget, true);
  }
  const clipped = read(status.replace('Current HA mode: standalone', ''), project.device, source);
  assert.equal('error' in clipped && clipped.changedTarget, undefined);
});

test('an unverified special branch on the same serial invalidates stale approvals', () => {
  const target = { ...project.device, version: '7.2.13', build: '6687' };
  const special = status.replace('v7.6.7,build3704', 'v7.2.13,build6687');
  assert.deepEqual(readBound(interfaces(), special + '\nBranch point: 1762', target, source).sourceSerial, serial);
  for (const ending of ['', '\nBranch point: 1763', '\nBranch point: 1762\nBranch point: 1762']) {
    const result = read(`${special}${ending}\n${interfaces()}`, target, source);
    assert.ok('error' in result);
    assert.equal(result.changedTarget, true);
  }
  const fromOtherSerial = read(special.replace(serial, 'FG201GTK00000002'), target, source);
  assert.ok('error' in fromOtherSerial);
  assert.equal(fromOtherSerial.changedTarget, undefined);
});

test('a verified device can use its planned hostname after baseline, with a consistent prompt throughout the paste', () => {
  const bound = applyFortiEvidence(project, readBound(interfaces()), ['port10', 'port11']);
  const host = project.device.hostname;
  const changedStatus = status.replace(`${prompt} get`, `${host} # get`).replace(`Hostname: ${source.sourceHost}`, `Hostname: ${host}`);
  const refcnt = `${host} # diagnose sys cmdb refcnt show system.interface.name port10\nThe total reference number is 0`;
  const wrongClose = readFortiStandaloneCapture(`${changedStatus}\n${refcnt}\nOTHER #`, project.device, fortiRefcountMaxLength, 'refcnt', source);
  assert.ok('error' in wrongClose);
  assert.deepEqual(wrongClose.checkedPrefix, { body: refcnt, identity: { sourceHost: host, sourceSerial: serial } });
  const mixedIdentity = readFortiStandaloneCapture(`${changedStatus.replace(serial, 'FG201GTK00000002')}\n${refcnt}\nOTHER #`,
    project.device, fortiRefcountMaxLength, 'refcnt', source);
  assert.equal('error' in mixedIdentity && mixedIdentity.checkedPrefix, undefined);

  const success = readFortiStandaloneCapture(`${changedStatus}\n${refcnt}\n${host} #`, project.device, fortiRefcountMaxLength, 'refcnt', source);
  assert.ok('body' in success);
  const result = readFortiRefcount(success.body, undefined, ['interface/port10'], true);
  assert.ok('reports' in result);
  const updated = applyFortiReferences(bound, { ...result, ...success.identity });
  assert.equal(updated.fortiEvidence?.sourceHost, host);
  assert.deepEqual(updated.fortiEvidence?.references, { 'interface/port10': [] });
  const oldPrompt = read(`${status}\n${ntp}`, project.device, { sourceHost: host, sourceSerial: serial });
  assert.equal('error' in oldPrompt && oldPrompt.changedTarget, true);
});

test('matches FG-90G revision from the same hardware transcript', () => {
  const target = { ...project.device, model: 'FG-90G', hardwareRevision: 'Rev1' };
  const first = status.replace('Version: FortiGate-201G', 'Version: FortiGate-90G') + `\n${prompt} get hardware status`;
  const hardware = 'Model name: FortiGate-90G\nHardware Revision:Rev1\nHardware Board ID: 002';
  assert.deepEqual(fortiStandaloneIdentityCommands('Rev1'), ['get system status', 'get hardware status']);
  assert.ok('body' in read(`${first}\n${hardware}\n${ntp}`, target));
  assert.ok('error' in read(`${first}\n${hardware}\n${ntp}`, { ...target, hardwareRevision: 'Rev2' }));
  assert.ok('error' in read(`${first}\n${hardware.replace('002', '003')}\n${ntp}`, target));
  const mismatch = hardware.replace('002', '003').replace('Rev1', 'Rev2');
  const foreign = read(`${first}\n${mismatch}\nOTHER #`, target, source);
  assert.equal('error' in foreign && foreign.changedTarget, undefined);
  const changed = read(`${first}\n${mismatch}\n${ntp}`, target, source);
  assert.equal('error' in changed && changed.changedTarget, true);
});

test('status-bound show requires echoed tables and the final same-console prompt', () => {
  assert.ok('error' in read(`${status}\n${ntp.replaceAll(prompt, 'OTHER #')}`));
  assert.ok('error' in read(`${status}\n${ntp.replace(prompt, `${source.sourceHost} (global) #`)}`));
  const options = { standaloneHost: source.sourceHost };
  for (const clipped of [
    ntp.slice(0, -prompt.length), ntp.replace('config system ntp', `${prompt}\nconfig system ntp`),
    [ntp, 'config system dhcp server', 'end', prompt].join('\n'), ntp.replace('end\n', ''),
  ]) assert.ok(readFortiDiscovery(clipped, options).error, clipped);
});

test('legacy tables with blockers and ref targets must be read again before binding a serial', () => {
  const oldInterface = readRaw(interfaces('192.0.2.10 255.255.255.0'));
  const legacy = applyFortiReferences(applyFortiEvidence(project, oldInterface, ['port10', 'port11']), {
    sourceHost: source.sourceHost, reports: { 'interface/port10': [...reports['interface/port10']] },
  });
  const partial = readBound(ntp);
  assert.equal(hasFile(legacy, '02-interfaces.cli'), false);
  assert.match(fortiReplacementIssue(legacy.fortiEvidence, partial) ?? '', /show system interface/);
  assert.strictEqual(applyFortiEvidence(legacy, partial, ['port10', 'port11']), legacy);
  assert.strictEqual(applyFortiReferences(legacy, { ...source, reports: { 'interface/port10': [] } }), legacy);

  const fresh = applyFortiEvidence(legacy, readBound(interfaces()), ['port10', 'port11']);
  assert.equal(fresh.fortiEvidence?.sourceSerial, serial);
  assert.deepEqual(fresh.fortiEvidence?.unreadReferences, ['interface/port10']);
  assert.equal(fresh.fortiEvidence?.references, undefined);
  assert.strictEqual(applyFortiEvidence(fresh, oldInterface, ['port10', 'port11']), fresh);
  assert.strictEqual(applyFortiReferences(fresh, { sourceHost: source.sourceHost, reports: { 'interface/port10': [] } }), fresh);
  assert.equal(generate(fresh).issues.some(({ message }) => message.includes('Đọc lại refcnt của cổng LACP port10')), true);

  const refcnt = [`${prompt} diagnose sys cmdb refcnt show system.interface.name port10`, 'The total reference number is 0', prompt].join('\n');
  const capture = readFortiStandaloneCapture(`${status}\n${refcnt}`, project.device, fortiRefcountMaxLength, 'refcnt', source);
  assert.ok('body' in capture);
  const cleanRefs = readFortiRefcount(capture.body, undefined, ['interface/port10'], true);
  assert.ok('reports' in cleanRefs);
  const checked = applyFortiReferences(fresh, { ...cleanRefs, ...capture.identity });
  assert.equal(checked.fortiEvidence?.unreadReferences, undefined);
  assert.equal(checked.fortiEvidence?.physicalInterfaces?.[0]?.hasIpv4, false);
  assert.equal(generate(checked).restoredPortReview, undefined);
  assert.ok(hasFile(checked, '02-interfaces.cli'));
  assert.match(generate(checked).files.find(({ name }) => name === 'review-checklist.md')?.text ?? '', /Serial-Number.*FG201GTK00000001/);
  assert.equal(readDraft(serializeDraft(checked)).fortiEvidence, undefined);
  assert.doesNotMatch(serializeDraft(checked), new RegExp(serial));
});

test('a known change of device scope blocks CLI until the identified device and its previous tables are read again', () => {
  const blocked = applyFortiEvidence(project, readBound(interfaces('192.0.2.10 255.255.255.0')), ['port10', 'port11']);
  const changed = markFortiTargetChanged(blocked);
  assert.equal(changed.fortiEvidence?.sourceChanged, true);
  assert.equal(hasFile(changed, '02-interfaces.cli'), false);
  assert.equal(hasFile(changed, '01-baseline.cli'), false);
  assert.equal(hasFile(changed, '00-preflight-readonly.txt'), true);
  assert.strictEqual(applyFortiEvidence(changed, readBound(ntp), ['port10', 'port11']), changed);
  assert.strictEqual(applyFortiReferences(changed, { ...source, reports: { 'interface/port10': [] } }), changed);
  const detached = resetFortiEvidence(changed, { allowDifferentSource: true });
  assert.equal(detached.fortiEvidence?.sourceSerial, undefined);
  assert.match(fortiReplacementIssue(detached.fortiEvidence, readBound(ntp)) ?? '', /show system interface/);
  assert.equal(hasFile(detached, '02-interfaces.cli'), false);
  const fresh = applyFortiEvidence(changed, readBound(interfaces()), ['port10', 'port11']);
  assert.equal(fresh.fortiEvidence?.sourceChanged, undefined);
  assert.equal(hasFile(fresh, '01-baseline.cli'), true);
  const reviewKey = generate(fresh).restoredPortReview?.key;
  assert.ok(reviewKey);
  assert.equal(hasFile({ ...fresh, restoredPortReviewKey: reviewKey }, '02-interfaces.cli'), true);
});

test('changing release retains the blocker found in an unbound interface capture', () => {
  const input: ProjectInput = { ...project, aggregates: [], physical: [{ port: 'port9', alias: 'Uplink', cidr: '192.0.2.1/24' }] };
  const aggregate = [' edit "existing-lag"', '  set type aggregate', '  set member "port9" "port10"', ' next'];
  const legacy = applyFortiEvidence(input, readRaw(['config system interface', ...aggregate, 'end'].join('\n')), ['port9']);
  assert.ok(generate(legacy).issues.some(({ message }) => message.includes('existing-lag')));
  const changed = retargetFirmwareDesign(legacy, nextDevice);
  assert.equal(changed.fortiEvidence?.sourceSerial, undefined);
  assert.equal(changed.fortiEvidence?.sourceChanged, true);

  const clearPorts = [' edit "port9"', '  set type physical', ' next', ' edit "port10"', '  set type physical', ' next'];
  const freeInterfaces = shows('system interface', ...clearPorts);
  const previous = changed.fortiEvidence;
  for (const paste of [freeInterfaces, `${status}\n${freeInterfaces}`]) assert.ok('error' in read(paste, nextDevice, previous));
  assert.strictEqual(applyFortiEvidence(changed, readRaw(freeInterfaces), ['port9']), changed);
  const missingTable = readBound(ntp, nextStatus, nextDevice, previous);
  assert.match(fortiReplacementIssue(previous, missingTable) ?? '', /show system interface/);
  assert.strictEqual(applyFortiEvidence(changed, missingTable, ['port9']), changed);

  const pending = generate(changed).restoredPortReview;
  assert.ok(pending?.pending);
  assert.equal(hasFile({ ...changed, restoredPortReviewKey: pending.key }, '02-interfaces.cli'), false);
  const currentTable = readBound(shows('system interface', ...clearPorts, ...aggregate), nextStatus, nextDevice, previous);
  const occupied = applyFortiEvidence(changed, currentTable, ['port9']);
  assert.equal(occupied.fortiEvidence?.sourceChanged, undefined);
  assert.ok(generate(occupied).issues.some(({ message }) => message.includes('existing-lag')));
  const fresh = applyFortiEvidence(occupied, readBound(freeInterfaces, nextStatus, nextDevice, occupied.fortiEvidence), ['port9']);
  const review = generate(fresh).restoredPortReview;
  assert.ok(review?.pending);
  assert.equal(hasFile({ ...fresh, restoredPortReviewKey: review.key }, '02-interfaces.cli'), true);
});

test('release change requires rereading the full session helper table before manual deletion', () => {
  const withHelper: ProjectInput = { ...project, aggregates: [], factory: {
    lanName: 'lan', lanMode: 'check', lanMembers: '', dhcpIds: '', policyIds: '', addressNames: '', helperIds: '13',
    confirmed: true, clearZtp: false,
  } };
  const helperTable = shows('system session-helper', ' edit 2', '  set name "sip"', '  set protocol 17', '  set port 5060', ' next')
    .replace('show system session-helper', 'show full-configuration system session-helper');
  const legacy = applyFortiEvidence(withHelper, readRaw(helperTable), []);
  assert.deepEqual(legacy.fortiEvidence?.sessionHelpers?.map(({ id }) => id), ['2']);
  const changed = retargetFirmwareDesign(legacy, nextDevice);
  const partial = readBound(ntp, nextStatus, nextDevice, changed.fortiEvidence);
  assert.match(fortiReplacementIssue(changed.fortiEvidence, partial) ?? '', /show full-configuration system session-helper/);
  assert.strictEqual(applyFortiEvidence(changed, partial, []), changed);

  const fresh = applyFortiEvidence(changed, readBound(helperTable, nextStatus, nextDevice, changed.fortiEvidence), []);
  assert.equal(fresh.fortiEvidence?.sourceChanged, undefined);
  assert.ok(fresh.factory);
  const reapproved = { ...fresh, factory: { ...fresh.factory, confirmed: true, key: generate(fresh).factoryKey } };
  const review = generate(reapproved).restoredPortReview;
  assert.ok(review);
  const output = generate({ ...reapproved, restoredPortReviewKey: review.key });
  assert.ok(output.issues.some(({ path, message }) => path === 'factory.helperIds' && message.includes('13')));
  assert.ok(!output.files.some(({ name }) => name === '00-factory-cleanup.cli'));
});

test('first serial binding clears manual cleanup approval while retaining explicitly entered policy IDs', () => {
  const manuallyApproved: ProjectInput = { ...project, aggregates: [], factory: {
    lanName: 'lan', lanMode: 'check', lanMembers: '', dhcpIds: '', policyIds: '12', addressNames: '', helperIds: '',
    confirmed: true, clearZtp: false, key: generate({ ...project, aggregates: [] }).factoryKey,
  } };
  assert.ok(hasFile(manuallyApproved, '00-factory-cleanup.cli'));
  const bound = applyFortiEvidence(manuallyApproved, readBound(ntp), []);
  assert.equal(bound.factory?.confirmed, false);
  assert.equal(bound.factory?.policyIds, '12');
  assert.equal(hasFile(bound, '00-factory-cleanup.cli'), false);
});
