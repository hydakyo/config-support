import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devices } from '../src/catalog.ts';
import { compileFortiWan, fortiSdwanExample, fortiVpnExample, isFortiWanIntent } from '../src/assistantFortiWan.ts';
const target = devices.find(d => d.model === 'FG-201G' && d.version === '7.6.7')!;
const body = (example: string) => example.split('\n').slice(1).join('\n');
test('FortiGate SD-WAN compiles source-scoped manual rules with member preference, exact inventory and rollback order', () => {
  assert.ok(isFortiWanIntent(fortiSdwanExample));
  const result = compileFortiWan(target, 'FW-HQ', body(fortiSdwanExample));
  const cli = result.files.find(f => f.name.endsWith('.cli'))!.text;
  assert.match(cli, /set interface "port9"\n\s+set zone "INTERNET"\n\s+set gateway 192.0.2.1/);
  assert.match(cli, /set src "USERS"\n\s+set dst "ERP"\n\s+set priority-members 1 2/);
  assert.match(cli, /set subnet 203.0.113.50 255.255.255.255/);
  assert.match(result.files.find(f => f.name.includes('Rollback'))!.text, /delete 5[\s\S]+delete 2[\s\S]+delete "INTERNET"[\s\S]+delete "ERP"/);
  for (const design of [
    body(fortiSdwanExample).replace('192.0.2.1\n', '203.0.113.1\n'),
    body(fortiSdwanExample).replace('member 2', 'member 1'),
    body(fortiSdwanExample).replace('port10', 'port99'),
    body(fortiSdwanExample).replace('1,2', '1,3'),
    body(fortiSdwanExample).replace('đến ERP', 'đến all'),
    body(fortiSdwanExample) + '\nSD-WAN rule 6 ERP-2 từ USERS đến ERP ưu tiên 2',
    body(fortiSdwanExample) + '\nAdd BGP neighbor',
  ]) assert.throws(() => compileFortiWan(target, 'FW-HQ', design), /Dòng/);
});

test('dual-WAN includes explicit underlay, probe, manual priority, zone route and dependency-ordered rollback', () => {
  const design = [body(fortiSdwanExample), 'SD-WAN underlay static', 'SD-WAN health-check WAN-PING ping 203.0.113.10 203.0.113.11',
    'SD-WAN default-route 70 INTERNET', 'SD-WAN failover 9 WAN-FAILOVER 2 1'].join('\n');
  const result = compileFortiWan(target, 'FW-HQ', design);
  const cli = result.files.find(f => f.name.endsWith('.cli'))!.text;
  assert.match(cli, /^config system interface[\s\S]*edit "port10"\s+set mode static\s+set ip 198\.51\.100\.2 255\.255\.255\.252/);
  assert.match(cli, /config health-check\s+edit "WAN-PING"[\s\S]*set server "203\.0\.113\.10" "203\.0\.113\.11"\s+set members 1 2\s+set update-static-route enable/);
  assert.match(cli, /edit 5\s+set name "ERP-PRIMARY"[\s\S]*edit 9\s+set name "WAN-FAILOVER"[\s\S]*set load-balance disable[\s\S]*set priority-members 2 1/);
  assert.match(cli, /config router static\s+edit 70\s+set dst 0\.0\.0\.0 0\.0\.0\.0\s+set sdwan-zone "INTERNET"/);
  assert.match(result.files.find(f => f.name.includes('Verification'))!.text, /diagnose sys sdwan health-check/);
  assert.match(result.files.find(f => f.name.includes('Rollback'))!.text, /config router static\s+delete 70[\s\S]*delete 9[\s\S]*delete "WAN-PING"[\s\S]*delete 2[\s\S]*delete "INTERNET"/);
  for (const rejected of [
    design.replace('default-route 70 INTERNET', 'default-route 70 WRONG'),
    design.replace('ping 203.0.113.10 203.0.113.11', 'ping 192.0.2.1'),
    design.replace('203.0.113.11', '203.0.113.10'),
    design.replace('SD-WAN default-route 70 INTERNET', ''),
    design.replace('SD-WAN health-check WAN-PING ping 203.0.113.10 203.0.113.11', ''),
    design.replace('failover 9 WAN-FAILOVER 2 1', 'failover 9 WAN-FAILOVER 2 3'),
    design.replace('failover 9 WAN-FAILOVER', 'failover 4 WAN-FAILOVER'),
    design + '\nSD-WAN member 3 port19 203.0.113.2/30 gateway 203.0.113.1',
  ]) assert.throws(() => compileFortiWan(target, 'FW-HQ', rejected), /Dòng/);
});
test('route-based VPN is emitted only as a PSK-free review template for explicit phase parameters', () => {
  assert.ok(isFortiWanIntent(fortiVpnExample));
  const result = compileFortiWan(target, 'FW-HQ', body(fortiVpnExample));
  assert.ok(result.files.every(f => f.name.endsWith('.md')));
  const template = result.files.find(f => f.name.includes('template'))!.text;
  assert.match(template, /set ike-version 2/); assert.match(template, /set dhgrp 19/);
  assert.match(template, /set dst-subnet 10.30.0.0 255.255.255.0/); assert.match(template, /\[PSK\]/);
  assert.doesNotMatch(template, /^\s*set psksecret/m);
  for (const design of [
    body(fortiVpnExample).replace('peer 198.51.100.2', 'peer 192.0.2.2'),
    body(fortiVpnExample).replace('10.30.0.0', '10.20.0.0'),
    body(fortiVpnExample).replace('10.30.0.0', '198.51.100.0'),
    body(fortiVpnExample).replace('DH 19', 'DH 2'),
    body(fortiVpnExample) + '\nPSK: SAMPLE',
    body(fortiVpnExample) + '\n' + body(fortiSdwanExample),
  ]) assert.throws(() => compileFortiWan(target, 'FW-HQ', design));
  assert.throws(() => compileFortiWan({ ...target, version: '7.6.8' }, 'FW-HQ', body(fortiVpnExample)), /7.6.7/);
});
