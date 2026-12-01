import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDraft, serializeDraft } from '../src/draft.ts';
import { applyFortiEvidence, mergeFortiEvidence, resetFortiEvidence } from '../src/fortiEvidence.ts';
import { readFortiDiscovery } from '../src/fortiShowParser.ts';
import type { FactoryCleanupInput, ProjectInput } from '../src/model.ts';

const project: ProjectInput = {
  device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'lab-fgt' },
  profile: 'standard', baseline: {}, physical: [], vlans: [],
  aggregates: [{ name: 'uplink', members: ['port1', 'port2'], mode: 'active', alias: '', cidr: '' }],
};

function row(name: string, ...settings: string[]): string {
  return ['edit "' + name + '"', ...settings, 'next'].join('\n');
}

function table(...entries: string[]): string {
  return ['config system interface', ...entries, 'end'].join('\n');
}

function parse(text: string) {
  const result = readFortiDiscovery(text);
  assert.equal(result.error, undefined);
  assert.ok(result.switches);
  return result;
}

function defaults(name: string) {
  return { name, mode: 'static', hasIpv4: false, hasSecondaryIpv4: false, hasDhcpRelay: false, hasIpv6: false } as const;
}

test('physical interface observations keep modes and addressing flags without addresses or credentials', () => {
  const command = 'FGT # show full-configuration system interface\n';
  const result = parse(command + table(
    row('port1', 'set type physical', 'set mode dhcp', 'set alias "test-alias"'),
    row('port2', 'set type physical', 'set ip 0.0.0.0 0.0.0.0', 'set secondary-IP disable', 'set dhcp-relay-service disable',
      'set management-ip 0.0.0.0 0.0.0.0', 'set ipunnumbered 0.0.0.0',
      'config ipv6\n set ip6-mode static\n set ip6-address ::/0\n set autoconf disable\nend'),
    row('port3', 'set type physical', 'set mode pppoe', 'set password ENC example-credential'),
    row('port4', 'set type physical', 'set ip 192.0.2.1/24', 'set secondary-IP enable', 'set dhcp-relay-service enable',
      'config secondaryip\n edit 1\n set ip 198.51.100.1 255.255.255.0\n next\n end',
      'config ipv6\n set ip6-address 2001:db8::1/64\n end'),
    row('port5', 'set type physical', 'set secondary-IP disable',
      'config secondaryip\n edit 1\n set ip 198.51.100.2 255.255.255.0\n next\n end'),
    row('port6', 'set type physical', 'set ip-managed-by-fortiipam enable'),
  ));
  assert.equal(result.hasFullInterfaceTable, true);
  assert.deepEqual(result.physicalInterfaces, [
    { ...defaults('port1'), mode: 'dhcp' },
    defaults('port2'),
    { ...defaults('port3'), mode: 'pppoe' },
    { ...defaults('port4'), hasIpv4: true, hasSecondaryIpv4: true, hasDhcpRelay: true, hasIpv6: true },
    defaults('port5'),
    { name: 'port6', mode: 'other' },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /192\.0\.2\.1|198\.51\.100|2001:db8|example-credential|test-alias/);
});

test('named full interface output gives only the specified row and rejects ambiguous or malformed flags', () => {
  const command = 'FGT (root) # show system interface port1\n';
  const set = (name: string, ...settings: string[]) => table(row(name, 'set type physical', ...settings));
  assert.deepEqual(parse(command + set('port1')).physicalInterfaces, [defaults('port1')]);
  assert.equal(parse(command + set('port1')).hasFullInterfaceTable, undefined);
  assert.deepEqual(parse(command + set('port1', 'config ipv6\n set ip6-mode dhcp\n end')).physicalInterfaces,
    [{ ...defaults('port1'), hasIpv6: true }]);
  assert.deepEqual(parse(command + set('port1', 'config ipv6\n config ip6-extra-addr\n edit 2001:db8::5/64\n next\n end\nend')).physicalInterfaces,
    [{ ...defaults('port1'), hasIpv6: true }]);
  assert.deepEqual(parse(command + set('port1', 'set mode negotiated')).physicalInterfaces,
    [{ ...defaults('port1'), mode: 'other' }]);
  assert.deepEqual(parse(command + table(row('port1', 'set type tunnel'))).physicalInterfaces,
    [{ name: 'port1', mode: 'other' }]);
  assert.deepEqual(parse(command + set('port1', 'set vdom "sales"')).physicalInterfaces,
    [{ name: 'port1', mode: 'other' }]);
  assert.deepEqual(parse(command + table(row('port1', 'set mode dhcp'))).partialPhysicalInterfaces,
    [{ name: 'port1', mode: 'dhcp' }]);
  assert.deepEqual(parse(command + set('port1', 'set management-ip 192.0.2.1/24')).physicalInterfaces,
    [{ ...defaults('port1'), hasIpv4: true }]);
  assert.ok(readFortiDiscovery(command.replace(' port1', '') + table()).error);
  assert.ok(readFortiDiscovery(command.replace('\n', ' | grep -f type\n') + set('port2')).error);
  for (const output of [
    set('port2'), table(), set('port1', 'set ip bad-address'),
    set('port1', 'set mode dhcp', 'set mode static'), set('port1', 'set dhcp-relay-service false'),
    set('port1', 'set secondary-IP enable', 'set secondary-IP disable'),
  ]) assert.ok(readFortiDiscovery(command + output).error);
});

test('filtered and untyped interface rows keep previous positive dependencies and revoke ready states', () => {
  const full = 'FGT # show system interface\n';
  const filtered = 'FGT # show system interface | grep -f port\n';
  let evidence = mergeFortiEvidence(undefined, parse(full + table(
    row('port1', 'set type physical', 'set ip 192.0.2.1 255.255.255.0', 'set dhcp-relay-service enable'),
    row('port2', 'set type physical'), row('port3', 'set type physical', 'set mode dhcp'),
  )));
  const partial = parse(filtered + table(
    row('port1', 'set type physical', 'set ip 0.0.0.0 0.0.0.0', 'set dhcp-relay-service disable'),
    row('port2', 'set type physical'), row('port3', 'set mode dhcp'),
  ));
  assert.equal(partial.physicalInterfaces, undefined);
  assert.deepEqual(partial.partialPhysicalInterfaces, [{ name: 'port1' }, { name: 'port2' }, { name: 'port3', mode: 'dhcp' }]);
  evidence = mergeFortiEvidence(evidence, partial);
  assert.deepEqual(evidence.physicalInterfaces, [
    { name: 'port1', hasIpv4: true, hasDhcpRelay: true }, { name: 'port2' }, { name: 'port3', mode: 'dhcp' },
  ]);
  const afterUntyped = mergeFortiEvidence(evidence, parse('FGT # show system interface port1\n' + table(row('port1', 'set alias "changed"'))));
  assert.deepEqual(afterUntyped.physicalInterfaces?.find(({ name }) => name === 'port1'), { name: 'port1', hasIpv4: true, hasDhcpRelay: true });

  const named = 'FGT # show system interface port2\n';
  evidence = mergeFortiEvidence(evidence, parse(named + table(row('port2', 'set type physical'))));
  assert.deepEqual(evidence.physicalInterfaces?.find(({ name }) => name === 'port2'), defaults('port2'));
  evidence = mergeFortiEvidence(evidence, parse(named.replace('\n', ' | grep mode\n') + table()));
  assert.deepEqual(evidence.physicalInterfaces?.find(({ name }) => name === 'port2'), { name: 'port2' });
  evidence = mergeFortiEvidence(evidence, parse(filtered + table(row('port3', 'set mode pppoe'))));
  assert.deepEqual(evidence.physicalInterfaces?.find(({ name }) => name === 'port3'), { name: 'port3', mode: 'other' });

  evidence = mergeFortiEvidence(evidence, parse(full + table(row('port1', 'set type physical'))));
  assert.deepEqual(evidence.physicalInterfaces, [defaults('port1')]);
});

test('a full interface inventory persists through targeted reads and replaces missing rows on refresh', () => {
  const full = 'FGT # show system interface\n';
  const raw = table(row('port1', 'set type physical'));
  const named = 'FGT # show system interface port2\n' + table(row('port2', 'set type physical'));
  const filtered = 'FGT # show system interface | grep -f port1\n' + raw;
  const partial = mergeFortiEvidence(undefined, parse(named));
  assert.equal(partial.hasFullInterfaceTable, undefined);
  assert.deepEqual(partial.interfaceNames, ['port2']);

  const complete = mergeFortiEvidence(partial, parse(full + raw));
  assert.equal(complete.hasFullInterfaceTable, true);
  assert.deepEqual(complete.interfaceNames, ['port1']);
  const later = mergeFortiEvidence(mergeFortiEvidence(complete, parse(filtered)), parse(named));
  assert.equal(later.hasFullInterfaceTable, true);
  assert.deepEqual(later.interfaceNames, ['port1', 'port2']);
});

test('changed address evidence resets restored review and stays outside saved drafts', () => {
  const output = 'FGT # show system interface port1\n' + table(row('port1', 'set mode dhcp', 'set type physical'));
  const parsed = parse(output);
  const observed = applyFortiEvidence({ ...project, restoreNeedsPortReview: true, restoredPortReviewKey: 'earlier' }, parsed, ['port1', 'port2']);
  assert.equal(observed.restoredPortReviewKey, undefined);
  assert.deepEqual(observed.fortiEvidence?.physicalInterfaces, [{ ...defaults('port1'), mode: 'dhcp' }]);
  assert.deepEqual(resetFortiEvidence(observed).fortiEvidence, undefined);
  const draft = serializeDraft(observed);
  assert.doesNotMatch(draft, /physicalInterfaces|hasIpv4|hasIpv6|set mode/);
  assert.deepEqual(readDraft(draft).fortiEvidence, { sourceChanged: true, networkRecheckOnly: true, recheckTables: ['interfaces'] });
});

test('selected member changes invalidate guided and manual DHCP cleanup choices only', () => {
  const selected = ['port1', 'port2'];
  const originalFactory: FactoryCleanupInput = {
    lanMode: 'check', lanName: 'lan', lanMembers: '', policyIds: '13', dhcpIds: '8', addressNames: 'lan', helperIds: '',
    fromShowDhcp: ['8'], confirmed: true, clearZtp: false,
  };
  const first = parse('FGT # show system interface port1\n' + table(row('port1', 'set type physical', 'set mode dhcp')));
  const added = applyFortiEvidence(project, first, selected);
  const unrelated = parse('FGT # show system interface port3\n' + table(row('port3', 'set type physical', 'set mode dhcp')));
  const changed = parse('FGT # show system interface port1\n' + table(row('port1', 'set type physical')));
  for (const choices of [
    { dhcpClientPorts: 'port1', dhcpClientEvidenceKey: 'prior', manualDhcpClientsReviewed: true as const },
    { dhcpClientPorts: 'none' },
    { clearZtp: true },
  ]) {
    const factory = { ...originalFactory, ...choices };
    const staged = { ...added, factory };
    assert.deepEqual(applyFortiEvidence(staged, unrelated, selected).factory, factory);
    assert.deepEqual(applyFortiEvidence(staged, first, selected).factory, factory);
    assert.deepEqual(applyFortiEvidence(staged, changed, selected).factory, {
      ...originalFactory, confirmed: false, dhcpClientPorts: undefined, dhcpClientEvidenceKey: undefined,
      manualDhcpClientsReviewed: undefined,
    });
  }
  assert.deepEqual(applyFortiEvidence({ ...added, factory: originalFactory }, changed, selected).factory, originalFactory);
});
