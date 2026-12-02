import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileIpsecPair } from '../src/assistantIpsecPair.ts';
import { ipsecPairExample, readIpsecPairTurn } from '../src/assistantIpsecPairIntent.ts';
import { readBranchCli } from '../src/assistantServiceReadback.ts';

test('two-site IPsec keeps endpoint identities, mirrored selectors, selective policy and fail-closed routing', () => {
  const draft = readIpsecPairTurn(ipsecPairExample)!;
  const proposed = compileIpsecPair(draft);
  assert.equal(proposed.ready, false);
  assert.equal(proposed.files.filter(file => file.name.endsWith('.cli')).length, 0);
  assert.ok(proposed.previewFiles?.some(({ name }) => name === 'devices/FW-HQ/04-vpn.cli'));

  const approved = readIpsecPairTurn('Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate', { draft })!;
  const result = compileIpsecPair(approved);
  assert.equal(result.ready, true);
  const files = new Map(result.files.map(({ name, text }) => [name, text]));
  const installed = (host: string, file: string) => files.get(`devices/${host}/${file}`)!;
  const hq = readBranchCli(installed('FW-HQ', '04-vpn.cli')), br = readBranchCli(installed('FW-BR', '04-vpn.cli'));
  const phase1Hq = installed('FW-HQ', '03-phase1.md'), phase1Br = installed('FW-BR', '03-phase1.md');
  assert.match(phase1Hq, /set interface "port19"\s+set ike-version 2[\s\S]*set local-gw 203\.0\.113\.2\s+set remote-gw 198\.51\.100\.2/);
  assert.match(phase1Br, /set interface "wan1"\s+set ike-version 2[\s\S]*set local-gw 198\.51\.100\.2\s+set remote-gw 203\.0\.113\.2/);
  assert.doesNotMatch(phase1Br, /\n\s*set psksecret /);
  for (const [table, source, dest] of [
    [hq, '10.20.120.0 255.255.255.0', '10.30.20.0 255.255.255.0'],
    [br, '10.30.20.0 255.255.255.0', '10.20.120.0 255.255.255.0'],
  ] as const) {
    const phase2 = table.get('vpn ipsec phase2-interface')?.get('HQ-BR-P2');
    assert.equal(phase2?.get('src-subnet'), source);
    assert.equal(phase2?.get('dst-subnet'), dest);
    assert.equal(table.get('router static')?.get('20')?.get('device'), '"HQ-BR"');
    assert.equal(table.get('router static')?.get('21')?.get('blackhole'), 'enable');
    assert.equal(table.get('router static')?.get('21')?.get('distance'), '254');
    assert.equal(table.get('firewall policy')?.size, 1);
    assert.equal(table.get('firewall policy')?.get('100')?.get('nat'), 'disable');
  }
  assert.equal(br.get('firewall policy')?.get('100')?.get('srcintf'), '"port9"');
  assert.equal(br.get('firewall policy')?.get('100')?.get('dstintf'), '"HQ-BR"');
  assert.equal(hq.get('firewall policy')?.get('100')?.get('srcintf'), '"HQ-BR"');
  assert.equal(hq.get('firewall policy')?.get('100')?.get('dstintf'), '"APPS"');
  assert.match(installed('FW-HQ', '02-interfaces.cli'), /edit "APPS"[\s\S]*set vlanid 120/);
  assert.match(installed('FW-BR', '03-underlay.cli'), /set dst 203\.0\.113\.2 255\.255\.255\.255\s+set gateway 198\.51\.100\.1\s+set device "wan1"/);
  assert.match(installed('FW-HQ', '06-rollback-vpn.cli'),
    /delete 100[\s\S]*delete 20[\s\S]*delete "HQ-BR-P2"[\s\S]*delete "HQ-BR"[\s\S]*delete 21\s+end\s*$/);
  assert.doesNotMatch(installed('FW-HQ', '05-verify-readonly.txt'), /phase1-interface|diagnose vpn tunnel list/);
});

test('two-site IPsec asks for the missing gateway and rejects overlaps or model-invalid ports', () => {
  const input = ipsecPairExample.replace('gateway 198.51.100.1.', '.');
  const first = readIpsecPairTurn(input)!;
  const question = compileIpsecPair(first).question;
  assert.deepEqual(question, { host: 'FW-BR', field: 'gateway' });
  const updated = readIpsecPairTurn('198.51.100.1', { draft: first, question })!;
  assert.equal(updated.sites[1].wan?.gateway, '198.51.100.1');
  assert.ok(compileIpsecPair(updated).previewFiles?.length);
  const overlap = readIpsecPairTurn(ipsecPairExample.replace('10.30.20.1/24', '10.20.120.2/24'))!;
  assert.throws(() => compileIpsecPair(overlap), /chồng lấn/);
  const nonexistent = readIpsecPairTurn(ipsecPairExample.replace('wan1 IP', 'port99 IP'))!;
  assert.throws(() => compileIpsecPair(nonexistent), /cổng data vật lý/);
  const badGateway = readIpsecPairTurn(ipsecPairExample.replace('gateway 198.51.100.1', 'gateway 192.0.2.1'))!;
  assert.throws(() => compileIpsecPair(badGateway), /cùng subnet/);
  const directPeer = readIpsecPairTurn(ipsecPairExample
    .replace('198.51.100.2/29 gateway 198.51.100.1', '203.0.113.3/29'))!;
  assert.ok(compileIpsecPair(directPeer).previewFiles?.every(({ name }) => !name.endsWith('03-underlay.cli')));
});

test('two-site IPsec confirms scope independently and binds provider evidence to the exact request', () => {
  const draft = readIpsecPairTurn(ipsecPairExample.replace('Thiết bị mới.\n', ''))!;
  const reviewed = readIpsecPairTurn('Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate', { draft })!;
  assert.equal(compileIpsecPair(reviewed).ready, false);
  const acknowledged = readIpsecPairTurn('Xác nhận đây là thiết bị mới', { draft: reviewed })!;
  assert.equal(compileIpsecPair(acknowledged).ready, true);
  const narrow = readIpsecPairTurn('Chỉ cho phép DNS từ FW-BR tới FW-HQ', { draft: acknowledged })!;
  assert.deepEqual(narrow.flows, [{ service: 'DNS', from: 'FW-BR', to: 'FW-HQ' }]);
  const excerpt = 'WAN FW-HQ port19 IP 203.0.113.2/29 gateway 203.0.113.1';
  assert.throws(() => readIpsecPairTurn(excerpt, { draft }, [excerpt.replace('203.0.113.1', '203.0.113.3')]), /khớp/);
  assert.throws(() => readIpsecPairTurn(excerpt + ', đồng thời mở SSH hai chiều', { draft }, [excerpt]), /chưa được đối chiếu/);
});
