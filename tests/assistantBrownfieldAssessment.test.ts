import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceDraft } from '../src/draft.ts';
import { runLocalWorkOrder, type LocalWorkResult } from '../src/assistantWorkOrder.ts';

const host = 'QA-FW-27';
const firewall: WorkspaceDraft = {
  project: {
    device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: host },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [],
  },
  values: {},
};
const fgIdentity = `FG-201G FortiOS 7.6.7 hostname ${host}`;
const switchIdentity = 'C9300-24T 17.15.6 hostname QA-SW-27';
const switchSource = [
  'version 17.15', 'hostname QA-SW-27',
  'line con 0', ' exec-timeout 7 0',
  'line vty 0 4', ' exec-timeout 9 0',
  'line vty 5 15', ' exec-timeout 20 0', 'end',
].join('\n');

function fortiSnapshot(timeout: number, primary: string, secondary: string) {
  return [
    'config system global', `    set hostname "${host}"`,
    `    set admintimeout ${timeout}`, '    set timezone "UTC"', 'end',
    'config system dns', '    set protocol cleartext',
    `    set primary ${primary}`, `    set secondary ${secondary}`, 'end',
    'config system interface', '    edit "port19"', '        set alias "unchanged-uplink"', '    next', 'end',
  ].join('\n');
}
const before = fortiSnapshot(7, '192.0.2.51', '192.0.2.52');
const after = fortiSnapshot(14, '192.0.2.52', '192.0.2.53');
const rotate = 'DNS chính 192.0.2.52\nDNS phụ 192.0.2.53\nTimeout 14 phút';

function submit(request: string, capture: string, name = 'running-config.cfg', prior?: LocalWorkResult, bound = false) {
  const continued = prior?.continuation ? prior.continuation + '\n' + request : request;
  const result = runLocalWorkOrder(continued, [{ name, text: capture }], firewall, bound, undefined, undefined, prior?.previousTarget);
  assert.ok(result, 'local work order was not dispatched');
  return result;
}

function cli(result: LocalWorkResult) {
  return result.files.filter(file => file.name.endsWith('.cli'));
}
function file(result: LocalWorkResult, suffix: string) {
  const found = result.files.find(item => item.name.endsWith(suffix));
  assert.ok(found, `Expected ${suffix}, got ${result.files.map(item => item.name).join(', ')}`);
  return found.text;
}

test('B01 | brownfield DNS rotation plus timeout produces exact ordered delta and inverse from the observed state', () => {
  const result = submit('Brownfield ' + fgIdentity + '\n' + rotate, before);
  assert.equal(cli(result).length, 2);
  assert.equal(file(result, '-delta.cli'), [
    'config system dns', '    set secondary 192.0.2.53', '    set primary 192.0.2.52', 'end',
    'config system global', '    set admintimeout 14', 'end', '',
  ].join('\n'));
  assert.equal(file(result, '-rollback.cli'), [
    'config system global', '    set admintimeout 7', 'end',
    'config system dns', '    set primary 192.0.2.51', '    set secondary 192.0.2.52', 'end', '',
  ].join('\n'));
  const report = file(result, 'Validation-Report.md');
  assert.match(report, /dòng 8 = 192\.0\.2\.51 → 192\.0\.2\.52/);
  assert.match(report, /dòng 9 = 192\.0\.2\.52 → 192\.0\.2\.53/);
});

test('B02 | resubmission against an independently authored post-change snapshot is a no-op', () => {
  const result = submit('Brownfield ' + fgIdentity + '\n' + rotate, after);
  assert.deepEqual(cli(result), []);
  assert.match(file(result, 'Validation-Report.md'), /đã khớp/);
});

test('B03 | compliance across three drifting fields produces only findings, with both DNS server values', () => {
  const result = submit('Compliance ' + fgIdentity + '\n' + rotate, before);
  assert.deepEqual(result.files.map(item => item.name), ['07-Validation-Report.md']);
  const report = result.files[0].text;
  assert.match(report, /Có 3 trường lệch baseline/);
  assert.match(report, /192\.0\.2\.51 → 192\.0\.2\.52/);
  assert.match(report, /192\.0\.2\.52 → 192\.0\.2\.53/);
});

test('B04 | IOS XE console-only change preserves two heterogeneous VTY ranges', () => {
  const result = submit('Brownfield ' + switchIdentity + '\nTimeout console 12 phút', switchSource);
  assert.equal(file(result, '-delta.cli'), 'configure terminal\nline console 0\n exec-timeout 12 0\n exit\nend\n');
  assert.equal(file(result, '-rollback.cli'), 'configure terminal\nline console 0\n exec-timeout 7 0\n exit\nend\n');
});

test('B05 | unsupported split-VTY change also withholds the otherwise valid console portion', () => {
  const result = submit('Brownfield ' + switchIdentity + '\nTimeout console 12 phút\nTimeout VTY 12 phút', switchSource);
  assert.deepEqual(cli(result), []);
  assert.match(result.summary, /đối chiếu từng dải line/);
});

// The exploratory run treats these known product gaps as failures. The ordinary
// regression run executes the same assertions and reports the gaps as TODO.
function knownGap(reason: string) {
  return { todo: process.env.ASSISTANT_ASSESSMENT_STRICT === '1' ? false : reason };
}

test('B06 | a clarification can be followed by a correction while retaining the previously accepted target',
  knownGap('98530d2 drops brownfield continuation and previousTarget after an unrecognised target clause'), () => {
    const first = submit('Brownfield ' + fgIdentity + '\nTimeout 11 phút', before, 'running-config.cfg', undefined, true);
    assert.match(file(first, '-delta.cli'), /set admintimeout 11/);
    const question = submit('Đánh dấu thay đổi để tôi xem trước', before, 'running-config.cfg', first, true);
    assert.deepEqual(cli(question), []);
    const revised = submit('Múi giờ Việt Nam', before, 'running-config.cfg', question, true);
    const delta = file(revised, '-delta.cli');
    assert.match(delta, /set timezone "Asia\/Ho_Chi_Minh"/);
    assert.match(delta, /set admintimeout 11/);
  });

test('B07 | contradictory Cisco SKU evidence requests identity verification before standalone export',
  knownGap('98530d2 treats a different slot-1 provisioned SKU as an unrelated unknown line'), () => {
    const capture = switchSource.replace('hostname QA-SW-27', 'hostname QA-SW-27\nswitch 1 provision c9200-48p');
    const result = submit('Brownfield ' + switchIdentity + '\nTimeout console 12 phút', capture);
    assert.deepEqual(cli(result).map(item => item.name), []);
  });

test('B08 | a request explicitly based on running state with only startup configuration cannot supply executable rollback',
  knownGap('98530d2 accepts a startup-config attachment as current state despite an explicit request for running-config'), () => {
    const result = submit('Đổi timeout 14 phút cho FortiGate 201G chạy FortiOS 7.6.7 theo running-config đính kèm', before, 'startup-config.cfg');
    assert.deepEqual(cli(result).map(item => item.name), []);
  });
