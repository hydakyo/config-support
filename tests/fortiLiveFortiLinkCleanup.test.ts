import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { planObservedCleanup, prepareObservedPortSelections } from "../src/factory.ts";
import { applyFortiEvidence, applyFortiReferences, invalidateFortiPortRead, invalidateFortiReferences } from "../src/fortiEvidence.ts";
import { fortiRefcountMaxLength, readFortiRefcount } from "../src/fortiRefcount.ts";
import { attemptedFortiPortTables, fortiDiscoveryMaxLength, readFortiDiscovery } from "../src/fortiShowParser.ts";
import { readFortiStandaloneCapture } from "../src/fortiStandaloneCapture.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const serial = "FG201GTK00000001";
const host = "lab-console";
const prompt = host + " #";
const project: ProjectInput = {
  device: { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt" },
  profile: "standard", baseline: {}, physical: [], vlans: [],
  aggregates: [{ name: "lag-optic", members: ["x1", "x2"], mode: "active", alias: "", cidr: "" }],
};
const device = findDevice(project.device)!;
const identity = [
  `${prompt} get system status`, "Version: FortiGate-201G v7.6.7,build3704,260101 (GA.M)",
  `Serial-Number: ${serial}`, `Hostname: ${host}`, "Operation Mode: NAT", "Current virtual domain: root",
  "Virtual domain configuration: disable", "Current HA mode: standalone",
].join("\n");
const show = (table: string, ...rows: string[]) => [`${prompt} show ${table}`, `config ${table}`, ...rows, "end"].join("\n");
const interfaceTable = show("system interface",
  ' edit "x1"', "  set type physical", " next",
  ' edit "x2"', "  set type physical", " next",
  ' edit "fortilink"', '  set vdom "root"', "  set fortilink enable",
  '  set type aggregate', '  set member "x1" "x2"', " next");
const dhcpTable = (id = 9) => show("system dhcp server", ` edit ${id}`, '  set interface "fortilink"', " next",
  " edit 10", '  set interface "mgmt"', " next");
const ntpTable = show("system ntp", " set server-mode enable", ' set interface "fortilink"');
const switchTable = "switch-controller managed-switch";
const emptySwitchTable = show(switchTable);
const populatedSwitchTable = show(switchTable, ' edit "S124FTF000000001"', "  set fsw-wan1-admin enable", " next");
const tables = [interfaceTable, dhcpTable(), ntpTable];
const dhcpRef = (id = 9) => `entry used by table system.dhcp.server:id '${id}'`;
const ntpRef = "entry used by child table interface:interface-name 'fortilink' of complex system.ntp:interface.interface-name";
const linkTarget = "interface/fortilink";
const factoryFile = "00-factory-cleanup.cli";
const linkFile = "00-fortilink-cleanup.cli";
const interfacesFile = "02-interfaces.cli";
const exportFiles = [factoryFile, linkFile, interfacesFile];

function readTables(parts: string[], input = project) {
  const transcript = [identity, ...parts, prompt].join("\n");
  const capture = readFortiStandaloneCapture(transcript, input.device, fortiDiscoveryMaxLength, "show", input.fortiEvidence);
  if ("error" in capture) assert.fail(capture.error);
  assert.ok(capture.identity);
  const found = readFortiDiscovery(capture.body, { standaloneHost: capture.identity.sourceHost, allowEmptyFortiLink: "bounded",
    requestedFortiLinkPorts: generate(input).fortilinkPorts });
  if (found.error !== undefined) assert.fail(found.error);
  return applyFortiEvidence(input, { ...found, ...capture.identity }, generate(input).usedPhysicalPorts);
}

function readLinkReferences(input: ProjectInput, ...rows: string[]) {
  const transcript = [identity, `${prompt} diagnose sys cmdb refcnt show system.interface.name fortilink`, ...rows, prompt].join("\n");
  const capture = readFortiStandaloneCapture(transcript, input.device, fortiRefcountMaxLength, "refcnt", input.fortiEvidence);
  if ("error" in capture) assert.fail(capture.error);
  assert.ok(capture.identity);
  const found = readFortiRefcount(capture.body, undefined, [linkTarget], true);
  if (!("reports" in found)) assert.fail(found.error);
  return applyFortiReferences(input, { ...found, ...capture.identity });
}

function stage(input: ProjectInput) {
  const result = generate(input);
  const observed = planObservedCleanup(input.fortiEvidence, result.usedPhysicalPorts, result.lacpMembers ?? [], result.fortilinkPorts,
    device.ports, result.memberAddresses);
  return prepareObservedPortSelections(input, observed, result.factoryKey, result.fortilinkPorts, result.memberAddresses);
}

function confirm(input: ProjectInput): ProjectInput {
  return {
    ...input,
    ...(input.factory ? { factory: { ...input.factory, confirmed: true } } : {}),
    ...(input.fortilink ? { fortilink: { ...input.fortilink, confirmed: true } } : {}),
  };
}

const previews = (input: ProjectInput) => new Map(generate(input).previewBlocks.map((block) => [block.file, block]));
const exportsFor = (input: ProjectInput) => new Map(generate(input).files.map(({ name, text }) => [name, text]));

function assertNoCleanup(input: ProjectInput) {
  assert.equal(previews(input).has(factoryFile), false);
  assert.equal(previews(input).has(linkFile), false);
  for (const name of exportFiles) assert.equal(exportsFor(input).has(name), false, name);
}

test("verified FortiLink DHCP and NTP cleanup is copyable before setting any cleanup confirmation", () => {
  const discovered = readTables([...tables, emptySwitchTable]);
  assert.equal(discovered.fortiEvidence?.sourceSerial, serial);
  assert.equal(discovered.fortiEvidence?.hasManagedFortiSwitches, false);
  assertNoCleanup(discovered);
  assert.equal(previews(discovered).has(interfacesFile), false);

  const input = readLinkReferences(discovered, dhcpRef(), ntpRef);
  const live = previews(input);
  const factory = live.get(factoryFile)?.cli ?? "";
  const fortilink = live.get(linkFile)?.cli ?? "";
  assert.match(factory, /config system dhcp server\n    delete 9\nend/);
  assert.doesNotMatch(factory, /delete 10|purge/);
  assert.match(fortilink, /config system ntp[\s\S]*unset interface[\s\S]*set server-mode disable[\s\S]*delete "fortilink"/);
  assert.match(live.get(interfacesFile)?.cli ?? "", /set member "x1" "x2"/);
  assert.match(live.get(interfacesFile)?.detail ?? "", /00-factory-cleanup\.cli.*00-fortilink-cleanup\.cli/);
  assert.equal(input.fortilink, undefined);
  for (const file of exportFiles) assert.equal(exportsFor(input).has(file), false, file);

  const staged = stage(input);
  assert.equal(staged.fortilink?.mode, "delete");
  assert.equal(staged.fortilink?.confirmed, false);
  for (const file of exportFiles) assert.equal(exportsFor(staged).has(file), false, file);
  const approved = exportsFor(confirm(staged));
  for (const file of exportFiles) assert.equal(approved.get(file), live.get(file)?.cli, file);

  const saved = serializeDraft(input);
  assert.doesNotMatch(saved, /hasManagedFortiSwitches|FG201GTK00000001/);
  const restored = readDraft(saved);
  assert.ok(restored.fortiEvidence?.recheckTables?.includes("managedSwitches"));
  assertNoCleanup(restored);
});

test("a zero refcount allows FortiLink deletion while preserving unrelated DHCP and NTP", () => {
  const input = readLinkReferences(readTables([
    interfaceTable,
    show("system dhcp server", " edit 10", '  set interface "mgmt"', " next"),
    show("system ntp", " set server-mode enable", ' set interface "mgmt"'),
    emptySwitchTable,
  ]), "The total reference number is 0");
  const live = previews(input);
  assert.equal(live.has(factoryFile), false);
  assert.match(live.get(linkFile)?.cli ?? "", /delete "fortilink"/);
  assert.doesNotMatch(live.get(linkFile)?.cli ?? "", /config system ntp|config system dhcp server/);
  assert.match(live.get(interfacesFile)?.detail ?? "", /00-fortilink-cleanup\.cli/);
});

test("partial, filtered, and unbound managed-switch reads cannot establish an empty table", () => {
  for (const body of [
    emptySwitchTable,
    `${emptySwitchTable}\nOTHER #`,
    `${emptySwitchTable.replace(`show ${switchTable}`, `show ${switchTable} | grep example`)}\n${prompt}`,
    `config ${switchTable}\nend\n${prompt}`,
  ]) {
    const parsed = readFortiDiscovery(body);
    assert.notEqual("hasManagedFortiSwitches" in parsed ? parsed.hasManagedFortiSwitches : undefined, false, body);
  }
  const withoutSwitchTable = readLinkReferences(readTables(tables), dhcpRef(), ntpRef);
  assertNoCleanup(withoutSwitchTable);
  assert.equal(previews(withoutSwitchTable).has(interfacesFile), false);
  const withSwitch = readLinkReferences(readTables([...tables, populatedSwitchTable]), dhcpRef(), ntpRef);
  assert.equal(withSwitch.fortiEvidence?.hasManagedFortiSwitches, true);
  assertNoCleanup(withSwitch);
  assert.equal(previews(withSwitch).has(interfacesFile), false);
});

test("an HA managed-switch table must open and close at a Primary # prompt", () => {
  const primary = `${host} (primary) #`;
  const capture = emptySwitchTable.replace(prompt, primary) + "\n" + primary;
  const parsed = readFortiDiscovery(capture, { primaryHost: host });
  assert.ok("hasManagedFortiSwitches" in parsed);
  assert.equal(parsed.hasManagedFortiSwitches, false);
  const readOnly = primary.replace("#", "$");
  for (const body of [
    capture.replace(`${primary} show`, `${readOnly} show`),
    capture.replace(`\n${primary}`, `\n${readOnly}`),
  ]) assert.ok(readFortiDiscovery(body, { primaryHost: host }).error);
});

test("FortiLink preview requires the DHCP and NTP tables to agree with refcnt", () => {
  const discovered = readTables([...tables, emptySwitchTable]);
  for (const rows of [
    [dhcpRef(10), ntpRef],
    [ntpRef],
    [dhcpRef()],
    [dhcpRef(), ntpRef, "entry used by table firewall.policy:policyid '39'"],
  ]) assertNoCleanup(readLinkReferences(discovered, ...rows));
  assertNoCleanup(readLinkReferences(readTables([...tables.slice(0, 2),
    ntpTable.replace('set interface "fortilink"', 'set interface "fortilink" "mgmt"'), emptySwitchTable]), dhcpRef(), ntpRef));
});

test("refreshing a confirmed FortiLink cleanup withdraws stale preview and export", () => {
  const verified = readLinkReferences(readTables([...tables, emptySwitchTable]), dhcpRef(), ntpRef);
  const approved = confirm(stage(verified));
  assert.ok(exportsFor(approved).has(linkFile));
  const attempted = attemptedFortiPortTables(emptySwitchTable.replace(/end$/, ""), host);
  assert.ok(attempted.includes("managedSwitches"));
  for (const stale of [
    invalidateFortiPortRead(approved, serial, attempted),
    invalidateFortiReferences(approved, [linkTarget]),
    readTables([populatedSwitchTable], approved),
    readTables([dhcpTable(12)], approved),
  ]) assertNoCleanup(confirm(stale));

  const changed = readTables([dhcpTable(12)], verified);
  assert.ok(changed.fortiEvidence?.unreadReferences?.includes(linkTarget));
  const refreshed = readLinkReferences(changed, dhcpRef(12), ntpRef);
  assert.match(previews(refreshed).get(factoryFile)?.cli ?? "", /delete 12/);
  assert.match(previews(refreshed).get(linkFile)?.cli ?? "", /delete "fortilink"/);
});

test("completed NTP recheck refreshes staged FortiLink CLI without a new confirmation", () => {
  const verified = readLinkReferences(readTables([...tables, emptySwitchTable]), dhcpRef(), ntpRef);
  const approved = confirm(stage(verified));
  assert.match(exportsFor(approved).get(linkFile) ?? "", /config system ntp/);

  const changed = readTables([show("system ntp", " set server-mode disable")], approved);
  assertNoCleanup(changed);
  assert.equal(previews(changed).has(interfacesFile), false);

  const refreshed = readLinkReferences(changed, dhcpRef());
  const live = previews(refreshed);
  assert.match(live.get(factoryFile)?.cli ?? "", /delete 9/);
  assert.match(live.get(linkFile)?.cli ?? "", /delete "fortilink"/);
  assert.doesNotMatch(live.get(linkFile)?.cli ?? "", /config system ntp/);
  assert.match(live.get(interfacesFile)?.cli ?? "", /set member "x1" "x2"/);
  assert.equal(refreshed.fortilink?.confirmed, false);
  for (const file of exportFiles) assert.equal(exportsFor(refreshed).has(file), false, file);
});

test("custom IPv4 or IPv6 management access blocks automatic FortiLink cleanup", () => {
  const readWithAccess = (...settings: string[]) => readLinkReferences(readTables([
    interfaceTable.replace("set type aggregate", ["set type aggregate", ...settings].join("\n")),
    dhcpTable(), ntpTable, emptySwitchTable,
  ]), dhcpRef(), ntpRef);
  for (const input of [
    readWithAccess(" set allowaccess ping https"),
    readWithAccess(" config ipv6", "  set ip6-allowaccess ssh", " end"),
  ]) {
    assert.equal(input.fortiEvidence?.fortilink?.hasCustomAccess, true);
    assertNoCleanup(input);
    assert.equal(previews(input).has(interfacesFile), false);
  }
  const factory = readWithAccess(" set allowaccess ping fabric", " config ipv6", "  set ip6-allowaccess ping", " end");
  assert.match(previews(factory).get(linkFile)?.cli ?? "", /delete "fortilink"/);
});
