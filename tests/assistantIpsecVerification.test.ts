import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileIpsecPair } from '../src/assistantIpsecPair.ts';
import { ipsecPairExample, readIpsecPairTurn } from '../src/assistantIpsecPairIntent.ts';
import { ipsecVerificationSummary, prepareIpsecVerification } from '../src/assistantIpsecVerification.ts';
import { readIpsecRib } from '../src/assistantIpsecReadback.ts';
import { ipsecTranscript } from './fixtures/fortiIpsecVerification.ts';

const draft = readIpsecPairTurn(ipsecPairExample)!;
const proposed = compileIpsecPair(draft);
const hq = prepareIpsecVerification(draft, proposed, 'FW-HQ')!;
const br = prepareIpsecVerification(draft, proposed, 'FW-BR')!;

test('IPsec readback joins independently checked FortiGate consoles and preserves no raw transcript', async () => {
  const first = await hq.verify(ipsecTranscript(hq.commands, 'FW-HQ'));
  assert.match(first.summary, /Đã đọc 1\/2.*\n[\s\S]*FW-HQ.*Child SA 1\/1.*RX 341.*TX 290[\s\S]*FW-BR · TBD/);
  const second = await br.verify(ipsecTranscript(br.commands, 'FW-BR'), first.evidence);
  assert.match(second.summary, /^Hai bản đọc ghi nhận Child SA 1\/1 và các trường đối chiếu khớp/);
  assert.equal(second.evidence.sides.length, 2);
  assert.doesNotMatch(JSON.stringify(second.evidence), /LOCAL-IPSEC-CAPTURE-MARKER|FG(?:200|100)FLAB|edit "HQ-BR-P2"/);
  const approved = readIpsecPairTurn('Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate', { draft })!;
  const ready = compileIpsecPair(approved);
  assert.equal(await prepareIpsecVerification(approved, ready, 'FW-HQ')!.revision(), first.evidence.revision);
  assert.equal(ready.files.find(file => file.name === 'devices/FW-HQ/05-verify-readonly.txt')!.text.trim(), hq.commands.join('\n'));
  const edited = readIpsecPairTurn('Chỉ cho phép DNS từ FW-BR tới FW-HQ', { draft: approved })!;
  const changed = await prepareIpsecVerification(edited, compileIpsecPair(edited), 'FW-BR')!.revision();
  assert.match(ipsecVerificationSummary(second.evidence, changed, draft.hosts!), /Đã đọc 0\/2/);
});

test('IPsec readback flags a live Child SA with the wrong active route and drifted policy', async () => {
  const full = ipsecTranscript(hq.commands, 'FW-HQ')
    .replace('* via HQ-BR tunnel 198.51.100.2 vrf 0, tun_id', '* directly connected, Null')
    .replace('distance 10, metric 0, best\n  * directly connected, Null', 'distance 254, metric 0, best\n  * directly connected, Null')
    .replace('set service "HTTPS"', 'set service "SSH"')
    .replace('set nat disable', 'set nat enable');
  const report = await hq.verify(full);
  assert.match(report.summary, /Child SA 1\/1/);
  assert.match(report.summary, /RIB chọn Null cho 10\.30\.20\.0\/24 với distance 254/);
  assert.match(report.summary, /firewall policy \/ 100.*service \(cần "HTTPS"\).*nat \(cần disable\)/);
  const noTunnel = await hq.verify(ipsecTranscript(hq.commands, 'FW-HQ', { 'get vpn ipsec tunnel summary': '' }));
  assert.match(noTunnel.summary, /Child SA TBD[\s\S]*Summary chưa có dòng định danh/);
});

test('IPsec readback rejects wrong consoles, credentials and repeated device identity', async () => {
  const text = ipsecTranscript(hq.commands, 'FW-HQ');
  await assert.rejects(hq.verify(text.replaceAll('FW-HQ #', 'OTHER #')), /cùng console FW-HQ/);
  await assert.rejects(hq.verify(text.replace('build3704', 'build3705')), /model và build/);
  await assert.rejects(hq.verify(text + '\nset psksecret ENC sample'), /trường khóa/);
  const one = await hq.verify(text);
  await assert.rejects(br.verify(ipsecTranscript(br.commands, 'FW-BR').replace('FG100FLAB0000002','FG200FLAB0000001'), one.evidence),
    /cùng trả về một serial/);
  const newDevice = await hq.verify(text.replace('FG200FLAB0000001','FG200FLAB0000003'), one.evidence);
  assert.match(newDevice.summary, /Định danh thiết bị đã thay đổi/);
});

test('the IPsec route reader uses the active fallback and rejects ambiguous or unrelated RIB output', () => {
  const candidates = [
    'Routing table for VRF=0', 'Routing entry for 10.30.20.0/24', 'Known via "static", distance 10, metric 0',
    'via HQ-BR tunnel 198.51.100.2 vrf 0 inactive, tun_id', 'Best selected route:',
    'Routing entry for 0.0.0.0/0', 'Known via "static", distance 10, metric 0, best', '* vrf 0 203.0.113.1, via port19, origin 2',
  ];
  assert.deepEqual(readIpsecRib(candidates, '10.30.20.1'),
    { kind: 'gateway', prefix: '0.0.0.0/0', protocol: 'static', distance: 10, port: 'port19', via: '203.0.113.1' });
  assert.deepEqual(readIpsecRib([...candidates, '* vrf 0 203.0.113.3, via port20'], '10.30.20.1'), { kind: 'unknown' });
  assert.deepEqual(readIpsecRib(['Routing table for VRF=8', ...candidates.slice(1)], '10.30.20.1'), { kind: 'unknown' });
  assert.deepEqual(readIpsecRib(['% Network not in table'], '10.30.20.1'), { kind: 'missing' });
});
