import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDraft, serializeDraft } from '../src/draft.ts';
import { applyFortiEvidence, applyFortiReferences, invalidateFortiReferences, invalidateObservedHelpers, resetFortiEvidence } from '../src/fortiEvidence.ts';
import { readFortiRefcount } from '../src/fortiRefcount.ts';
import { readFortiDiscovery } from '../src/fortiShowParser.ts';
import { generate } from '../src/generate.ts';
import type { FactoryCleanupInput, ProjectInput } from '../src/model.ts';

const project: ProjectInput = {
  device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'lab-fgt' },
  profile: 'standard', baseline: {}, physical: [], vlans: [], aggregates: [],
};
const lag = (members: string[], name = 'uplink') => ({ name, members, mode: 'active', alias: '', cidr: '' });
const emptyFactory: FactoryCleanupInput = {
  lanName: 'lan', lanMembers: '', lanMode: 'check', dhcpIds: '', policyIds: '', addressNames: '', helperIds: '', confirmed: false, clearZtp: false,
};
const factoryCli = '00-factory-cleanup.cli';
const fortilinkCli = '00-fortilink-cleanup.cli';
const interfacesCli = '02-interfaces.cli';

function read(input: ProjectInput, output: string): ProjectInput {
  const parsed = readFortiDiscovery(output);
  if (parsed.error !== undefined) assert.fail(parsed.error);
  return applyFortiEvidence(input, parsed, generate(input).usedPhysicalPorts);
}

function table(path: string, ...entries: string[]) {
  return [`config ${path}`, ...entries, 'end'].join('\n');
}

function dhcp(...bindings: [string, string][]) {
  return table('system dhcp server', ...bindings.map(([id, name]) => `edit ${id}\n set interface "${name}"\nnext`));
}

function softwareLan(members: string[]) {
  return table('system switch-interface', `edit internal\n set member ${members.join(' ')}\nnext`);
}

function fortilink(members: string[]) {
  return table('system interface', `edit fortilink\n set fortilink enable\n set type aggregate\n set member ${members.join(' ')}\nnext`);
}

function files(input: ProjectInput) {
  return Object.fromEntries(generate(input).files.map(({ name, text }) => [name, text]));
}

function assertNetworkBlocked(input: ProjectInput) {
  const available = files(input);
  assert.ok(available['01-baseline.cli']);
  for (const name of [factoryCli, fortilinkCli, interfacesCli]) assert.equal(available[name], undefined, name);
}

test('FortiGate exports a selected helper only while its observed tuple matches', () => {
  const helper = (id: number, name: string, protocol: number, port: number) =>
    `edit ${id}\nset name ${name}\nset protocol ${protocol}\nset port ${port}\nnext`;
  const show = (...rows: string[]) =>
    ['FGT # show full-configuration system session-helper', table('system session-helper', ...rows), 'FGT #'].join('\n');
  const sip = helper(24, 'sip', 17, 5060);
  const h323 = helper(2, 'h323', 6, 1720);
  const input = read(project, show(sip, h323));
  const factory = { ...emptyFactory, key: generate(input).factoryKey, helperIds: '24', confirmed: true,
    observedHelpers: [input.fortiEvidence!.sessionHelpers![0]] };
  const chosen = { ...input, factory };
  assert.equal(files(chosen)[factoryCli], 'config system session-helper\n    delete 24\nend\n');
  assert.match(files(chosen)['review-checklist.md'], /ID `24` · `sip` · protocol `17` · port `5060`/);
  assert.match(files(chosen)['review-checklist.md'], /SIP ALG theo chế độ VoIP/);
  assert.equal(files(chosen)[interfacesCli], undefined);
  assert.equal(read(chosen, show(h323, sip)).factory?.confirmed, true);
  assert.equal(read(chosen, show(sip)).factory?.confirmed, true);
  const different = read(chosen, show(helper(24, 'dns-udp', 17, 53), h323));
  assert.equal(different.factory?.confirmed, false);
  assert.equal(different.factory?.helperIds, '');
  assert.equal(files({ ...different, factory })[factoryCli], undefined);
  assertNetworkBlocked({ ...chosen, factory: { ...factory, helperIds: '24 13' } });
  const restored = readDraft(serializeDraft({ ...chosen, factory: { ...factory, helperIds: '24 2' } }));
  assert.equal(restored.factory?.helperIds, '2');
  assert.equal(restored.fortiEvidence, undefined);
  assert.equal(restored.factory?.confirmed, false);
  assert.equal(invalidateObservedHelpers(chosen).factory?.helperIds, '');
  assertNetworkBlocked({ ...invalidateObservedHelpers(chosen), factory: { ...factory, observedHelpers: undefined } });
  const manuallyChosen = { ...project, factory: { ...emptyFactory, key: generate(project).factoryKey, helperIds: '24', confirmed: true } };
  assert.equal(read(manuallyChosen, show(sip)).factory?.confirmed, false);
});

test('reference-assisted LAN cleanup blocks unresolved dependency and exports only the selected objects', () => {
  let input: ProjectInput = { ...project, aggregates: [lag(['port3', 'port4'])] };
  input = read(input, [
    'FGT # show system virtual-switch',
    table('system virtual-switch', 'edit lan\n config port\n edit port3\n next\n edit port4\n next\n end\nnext'),
    'FGT # show system switch-interface', table('system switch-interface'),
    'FGT # show system dhcp server', dhcp(['8', 'lan'], ['10', 'mgmt']),
  ].join('\n'));
  input.factory = { ...emptyFactory, key: generate(input).factoryKey, lanMode: 'observed', observedLan: input.fortiEvidence?.lan,
    fromShowLan: true, removeEmptySwitches: true, confirmed: true };
  const query = 'FGT # diagnose sys cmdb refcnt show';
  const parent = `${query} system.interface.name lan`;
  const address = `${query} firewall.address:name lan`;
  const references = [
    parent,
    "entry used in table firewall.policy:policyid '39' entry srcintf:name 'lan' (From VDOM: 'root')",
    "entry used in table firewall.address:name 'lan' entry associated-interface 'lan' (From VDOM: 'root')",
    "entry used by table system.dhcp.server:id '8'",
  ];
  function install(before: ProjectInput, rows: string[]) {
    const report = readFortiRefcount([...rows, 'FGT #'].join('\n'));
    if ('error' in report) assert.fail(report.error);
    return applyFortiReferences(before, report);
  }
  const withParent = install(input, references);
  assert.equal(withParent.factory?.confirmed, false);
  assertNetworkBlocked(withParent);
  const selected = { ...withParent, factory: { ...withParent.factory!, policyIds: '39', refPolicies: ['39'], addressNames: 'lan',
    refAddresses: ['lan'], confirmed: true } };
  assert.ok(generate(selected).issues.some(({ path, message }) => path === 'fortiReferences' && message.includes('refcnt của address lan')));
  const blocked = install(selected, [address, "entry used in table firewall.addrgrp:name 'restricted' entry member:name 'lan' (From VDOM: 'root')"]);
  assert.ok(generate(blocked).issues.some(({ path, message }) => path === 'fortiReferences' && message.includes('firewall.addrgrp')));
  assertNetworkBlocked({ ...blocked, factory: { ...blocked.factory!, confirmed: true } });
  const updated = install(blocked, [address, "entry used by child table srcaddr:name 'lan' of table firewall.policy:policyid '41'"]);
  assert.equal(updated.factory?.policyIds, '');
  assert.equal(updated.factory?.addressNames, '');
  const final = { ...updated, factory: { ...updated.factory!, policyIds: '39 41', refPolicies: ['39', '41'],
    addressNames: 'lan', refAddresses: ['lan'], confirmed: true } };
  const output = files(final);
  assert.match(output[factoryCli], /^config firewall policy\n    delete 39\n    delete 41\nend[\s\S]*config system dhcp server\n    delete 8\nend[\s\S]*config firewall address\n    delete "lan"\nend[\s\S]*config system virtual-switch\n    delete "lan"/);
  assert.doesNotMatch(output[factoryCli], /delete 10|purge/);
  assert.match(output[interfacesCli], /set member "port3" "port4"/);
  assert.match(output['00-preflight-readonly.txt'], /diagnose sys cmdb refcnt show firewall\.address:name lan/);
  assert.equal(install(final, [...references, address, "entry used by child table srcaddr:name 'lan' of table firewall.policy:policyid '41'"]), final);
  assert.doesNotMatch(serializeDraft(final), /fortiEvidence|refPolicies|refAddresses|"39 41"|"addressNames": "lan"/);

  const invalidated = invalidateFortiReferences(final);
  assert.equal(invalidated.factory?.confirmed, false);
  assert.equal(invalidated.factory?.addressNames, '');
  assertNetworkBlocked({ ...invalidated, factory: { ...invalidated.factory!, confirmed: true } });
  const conflictingDhcp = read(final, dhcp(['8', 'mgmt'], ['10', 'lan']));
  assertNetworkBlocked({ ...conflictingDhcp, factory: { ...conflictingDhcp.factory!, confirmed: true } });
});

test('guided mixed cleanup retains unused LAN members and removes only DHCP for deleted interfaces', () => {
  const input = { ...project, aggregates: [lag(['port3', 'port4', 'x1', 'x2'])] };
  let chosen = read(input, table('system virtual-switch', 'edit lan\n config port\n edit port3\n next\n edit port5\n next\n end\nnext'));
  chosen = read(chosen, softwareLan(['port4']));
  chosen = read(chosen, fortilink(['x1', 'x2']));
  const observedLan = chosen.fortiEvidence?.lan;
  assert.equal(observedLan?.length, 2);
  const key = generate(chosen).factoryKey;
  const factory = { ...emptyFactory, key, observedLan, lanMode: 'observed' as const, fromShowLan: true as const,
    removeEmptySwitches: true, confirmed: true };
  const link = { mode: 'delete' as const, ports: 'x1,x2', members: 'x1 x2', fromShow: true, disableNtp: true, confirmed: true, targetKey: key };
  assertNetworkBlocked({ ...chosen, factory, fortilink: link });
  chosen = read(chosen, dhcp(['7', 'lan'], ['8', 'internal'], ['9', 'fortilink'], ['10', 'mgmt']));
  assertNetworkBlocked({ ...chosen, factory, fortilink: link });
  chosen = read(chosen, table('system ntp', ' set server-mode enable\n set interface "fortilink"'));
  assertNetworkBlocked({ ...chosen, factory: { ...factory, confirmed: false }, fortilink: link });
  assertNetworkBlocked({ ...chosen, factory, fortilink: { ...link, confirmed: false } });
  chosen = { ...chosen, factory, fortilink: link };
  const output = files(chosen);
  assert.match(output[factoryCli], /config system dhcp server\n    delete 8\n    delete 9\nend\n/);
  assert.match(output[factoryCli], /config system virtual-switch\n    edit "lan"\n        config port\n            delete "port3"/);
  assert.match(output[factoryCli], /config system switch-interface\n    delete "internal"/);
  assert.doesNotMatch(output[factoryCli], /delete (?:7|10|"lan"|"port5")|purge/);
  assert.match(output[fortilinkCli], /^config system ntp\n    unset interface\n    set server-mode disable\nend\n\nconfig system interface[\s\S]*delete "fortilink"/);
  assert.match(output[interfacesCli], /set member "port3" "port4" "x1" "x2"/);
  assert.match(output['review-checklist.md'], /00-factory-cleanup\.cli[\s\S]*00-fortilink-cleanup\.cli[\s\S]*02-interfaces\.cli/);

  const shared = read(chosen, table('system ntp', ' set server-mode enable\n set interface "fortilink" "mgmt"'));
  assert.equal(shared.factory?.confirmed, true);
  assert.equal(shared.fortilink?.confirmed, false);
  assertNetworkBlocked({ ...shared, fortilink: link });
  const related = read(chosen, dhcp(['7', 'lan'], ['8', 'mgmt'], ['9', 'fortilink'], ['11', 'internal']));
  assert.equal(related.factory?.confirmed, false);
  assert.equal(related.fortilink?.confirmed, true);
  const refreshed = files({ ...related, factory: { ...related.factory!, confirmed: true } });
  assert.match(refreshed[factoryCli], /delete 9\n    delete 11/);
  assert.doesNotMatch(refreshed[factoryCli], /delete 8/);

  const draft = serializeDraft(chosen);
  assert.doesNotMatch(draft, /fortiEvidence|fromShowLan|observedLan|removeEmptySwitches|set member|"8"|"9"/);
  assertNetworkBlocked(readDraft(draft));
});

test('partial results retain positive membership and unrelated refreshes retain scoped confirmation', () => {
  let input: ProjectInput = { ...project, aggregates: [lag(['port9', 'port10'])] };
  input = read(input, `FGT # show system interface\n${table('system interface', 'edit office\n set type aggregate\n set member port9 port11\nnext')}`);
  assertNetworkBlocked(input);
  const filtered = `FGT # show system interface | grep -f office\n${table('system interface', 'edit office\n set member port11\nnext')}`;
  for (let i = 0; i < 3; i += 1) input = read(input, filtered);
  assert.deepEqual(input.fortiEvidence?.otherMembership?.[0].members, ['port9', 'port11']);
  assert.equal(input.fortiEvidence?.otherMembership?.length, 1);
  assertNetworkBlocked(input);
  const badHost = `other-fgt # show system interface\n${table('system interface', 'edit port9\n set type physical\nnext')}`;
  assert.equal(read(input, badHost), input);
  const reset = resetFortiEvidence({ ...input, factory: { ...emptyFactory, confirmed: true, dhcpIds: '7 12', fromShowDhcp: ['7'] } });
  assert.equal(reset.factory?.dhcpIds, '12');
  assert.deepEqual(reset.aggregates, input.aggregates);
  assertNetworkBlocked(read(reset, badHost));

  let partial: ProjectInput = read({ ...project, aggregates: [lag(['x1', 'x2'])] }, fortilink(['x1', 'x2', 'x3']));
  partial = { ...partial, fortilink: { mode: 'release', fromShow: true, confirmed: true, ports: 'x1,x2', members: 'x1 x2 x3',
    targetKey: generate(partial).factoryKey } };
  const approved = files(partial)[fortilinkCli];
  assert.match(approved, /unselect member "x1"/);
  const unrelated = read(partial, dhcp(['7', 'mgmt']));
  assert.equal(unrelated.fortilink?.confirmed, true);
  assert.equal(files(unrelated)[fortilinkCli], approved);
  const fresh = read(unrelated, `FGT # show system interface\n${table('system interface',
    'edit x1\n set type physical\nnext', 'edit x2\n set type physical\nnext')}\nFGT #`);
  assert.equal(fresh.fortiEvidence?.fortilink, null);
  assert.equal(files(fresh)[fortilinkCli], undefined);
  assert.ok(files(fresh)[interfacesCli]);
  assertNetworkBlocked({ ...fresh, fortilink: partial.fortilink });
});

test('known DHCP, child interfaces, object names and NTP prevent unsafe LACP changes', () => {
  const design: ProjectInput = { ...project, aggregates: [lag(['port9', 'port10'])] };
  const attached = `FGT # show system dhcp server 17\n${dhcp(['17', 'port9'])}`;
  const hasDhcp = read(design, attached);
  assertNetworkBlocked(hasDhcp);
  let confirmed: ProjectInput = { ...hasDhcp, factory: { ...emptyFactory, key: generate(hasDhcp).factoryKey,
    confirmed: true, dhcpIds: '17' } };
  assert.match(files(confirmed)[factoryCli], /delete 17/);
  assert.ok(files(confirmed)[interfacesCli]);
  for (const output of [
    table('system interface', 'edit Users\n set type vlan\n set interface "port9"\nnext'),
    table('system interface', 'edit uplink\n set type aggregate\n set member port11 port12\nnext'),
    table('system ntp', 'config ntpserver\n edit 1\n set interface "port10"\n next\nend'),
  ]) assertNetworkBlocked(read(confirmed, output));
  confirmed = read(confirmed, dhcp(['17', 'mgmt']));
  assert.equal(confirmed.factory?.confirmed, false);
  assert.equal(confirmed.factory?.dhcpIds, '17');
  assertNetworkBlocked(confirmed);
  const absent = read(confirmed, dhcp());
  assertNetworkBlocked({ ...absent, factory: { ...confirmed.factory!, confirmed: true } });
});

test('a manual whole-switch delete must match the currently observed interface and members', () => {
  const projectWithPort: ProjectInput = { ...project, physical: [{ port: 'port9', alias: 'Inside', cidr: '' }] };
  const factory: FactoryCleanupInput = { ...emptyFactory, key: generate(projectWithPort).factoryKey, lanMode: 'delete', lanMembers: 'port4', confirmed: true };
  const tagged = table('system virtual-switch', 'edit lan\n set vlan 10\n config port\n edit port4\n next\n end\nnext');
  const withVlan = read(projectWithPort, tagged);
  assertNetworkBlocked({ ...withVlan, factory });
  const plain = read(projectWithPort, tagged.replace(' set vlan 10\n', ''));
  assertNetworkBlocked({ ...plain, factory: { ...factory, lanMembers: 'port5' } });
  const occupied = read(plain, table('system interface', 'edit Users\n set type vlan\n set interface "lan"\nnext'));
  assertNetworkBlocked({ ...occupied, factory });
  assert.match(files({ ...plain, factory })[factoryCli], /delete "lan"/);
  const conflicting = read(plain, table('system switch-interface', 'edit lan\n set member port5\nnext'));
  assertNetworkBlocked({ ...conflicting, factory });
});

test('guided DHCP client cleanup requires a current selection and removes only verified members', () => {
  const device = { vendor: 'fortinet', model: 'FG-91G', version: '8.0.0', build: '0167', hardwareRevision: 'Rev2', hostname: 'lab-rev2' };
  const input: ProjectInput = { ...project, device, aggregates: [lag(['a', 'b'])] };
  let state = read(input, `FGT # show system interface\n${table('system interface',
    'edit a\n set type physical\n set mode dhcp\nnext', 'edit b\n set type physical\nnext',
    'edit wan1\n set type physical\n set mode dhcp\nnext')}`);
  const result = generate(state);
  const review = result.memberAddresses!;
  assert.deepEqual(review.observedDhcpPorts, ['a']);
  assert.deepEqual(review.readyPorts, ['b']);
  assert.ok(review.evidenceKey);
  assertNetworkBlocked(state);
  state = { ...state, factory: { ...emptyFactory, key: result.factoryKey, confirmed: true, dhcpClientPorts: 'a' } };
  assertNetworkBlocked(state);
  state = { ...state, factory: { ...state.factory!, dhcpClientEvidenceKey: review.evidenceKey, confirmed: false } };
  assertNetworkBlocked(state);
  state = { ...state, factory: { ...state.factory!, confirmed: true } };
  const approved = files(state);
  assert.match(approved[factoryCli], /edit "a"\n\s+set mode static\n\s+unset ip/);
  assert.doesNotMatch(approved[factoryCli], /edit "b"|edit "wan1"|set allowaccess/);
  assert.match(approved[interfacesCli], /set member "a" "b"/);

  const reloaded = readDraft(serializeDraft(state));
  assert.deepEqual(reloaded.fortiEvidence, { sourceChanged: true, networkRecheckOnly: true, recheckTables: ['interfaces'] });
  assert.equal(reloaded.factory, undefined);
  assertNetworkBlocked(reloaded);

  const stale = read(state, `FGT # show system interface b\n${table('system interface',
    'edit b\n set type physical\n set mode dhcp\nnext')}`);
  assert.equal(stale.factory?.confirmed, false);
  assertNetworkBlocked(stale);
  const alreadyStatic = read(state, `FGT # show system interface a\n${table('system interface', 'edit a\n set type physical\nnext')}`);
  assert.equal(files(alreadyStatic)[factoryCli], undefined);
  assert.ok(files(alreadyStatic)[interfacesCli]);
});

test('a whole interface table missing a selected physical member never proves it ready', () => {
  const design: ProjectInput = { ...project, aggregates: [lag(['port9', 'port10'])] };
  const occupied = read(design, `FGT # show system interface port9\n${table('system interface',
    'edit port9\n set type physical\n set ip 192.0.2.1 255.255.255.0\nnext')}`);
  assertNetworkBlocked(occupied);
  const incomplete = read(occupied, `FGT # show system interface\n${table('system interface', 'edit port10\n set type physical\nnext')}`);
  assertNetworkBlocked(incomplete);
  assert.match(generate(incomplete).issues.find(({ path }) => path === 'fortiDiscovery')?.message ?? '', /port9.*thiếu trong bảng/);
  const refreshed = read(incomplete, `FGT # show system interface port9\n${table('system interface', 'edit port9\n set type physical\nnext')}`);
  assert.ok(files(refreshed)[interfacesCli]);
});

test('guided LACP treats address and relay evidence as blockers apart from DHCP mode', () => {
  const design: ProjectInput = { ...project, aggregates: [lag(['port9', 'port10'])] };
  for (const [setting, reason] of [
    ['set mode dhcp\n set ip 192.0.2.1 255.255.255.0', /IPv4 đã cấu hình/],
    ['set mode pppoe', /PPPoE/],
    ['set dhcp-relay-service enable', /DHCP relay/],
    ['set secondary-IP enable\n config secondaryip\n edit 1\n set ip 192.0.2.1 255.255.255.0\n next\n end', /IPv4 phụ/],
    ['config ipv6\n set ip6-address 2001:db8::1/64\nend', /IPv6/],
  ] as const) {
    const state = read(design, table('system interface', `edit port9\n set type physical\n ${setting}\nnext`));
    assertNetworkBlocked(state);
    assert.match(generate(state).issues.find(({ path }) => path === 'fortiDiscovery')?.message ?? '', reason);
  }
});
