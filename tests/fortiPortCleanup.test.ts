import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { bulkCleanupOperations, initialCleanup, prepareObservedPortSelections, planObservedCleanup } from "../src/factory.ts";
import { applyFortiEvidence, applyFortiReferences, invalidateFortiPortRead, invalidateFortiReferences } from "../src/fortiEvidence.ts";
import { attemptedFortiPortTables, readFortiDiscovery } from "../src/fortiShowParser.ts";
import { attemptedFortiRefcountTargets, readFortiRefcount, type FortiRefTarget } from "../src/fortiRefcount.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const device = { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt" };
const target = findDevice(device)!;
const project: ProjectInput = { device, profile: "standard", baseline: {}, physical: [], vlans: [], aggregates: [
  { name: "lag-lan", members: ["port1", "port3", "port4"], mode: "active", alias: "", cidr: "" },
  { name: "lag-optic", members: ["x1", "x2"], mode: "active", alias: "", cidr: "" },
] };

const hardwareLan = `FGT # show system virtual-switch
config system virtual-switch
 edit "lan"
  set physical-switch "sw0"
  config port
   edit "port3"
   next
   edit "port5"
   next
  end
 next
end`;
const softwareLan = `FGT # show system switch-interface
config system switch-interface
 edit "internal"
  set vdom "root"
  set member "port4" "port6"
 next
end`;
const dhcp = `FGT # show system dhcp server
config system dhcp server
 edit 7
  set interface "port4"
 next
 edit 8
  set interface "lan"
 next
 edit 9
  set interface "fortilink"
 next
 edit 10
  set interface "internal"
 next
 edit 11
  set interface "mgmt"
 next
end`;
const interfaces = `FGT # show system interface
config system interface
${["port1", "port3", "port4", "x1", "x2"].map((name) => ` edit "${name}"
  set vdom "root"
  set type physical${name === "port1" ? "\n  set mode dhcp" : ""}
 next`).join("\n")}
 edit "fortilink"
  set vdom "root"
  set fortilink enable
  set type aggregate
  set member "x1" "x2" "x3"
 next
end`;
const capture = [interfaces, hardwareLan, softwareLan, dhcp, "FGT # show system ntp\nconfig system ntp\n set server-mode enable\n set interface fortilink\nend"].join("\n");
const wholeLanCapture = capture
  .replace('  set member "port4" "port6"', '  set member "port4"')
  .replace(' edit "fortilink"', ' edit "lan"\n  set vdom "root"\n  set type hard-switch\n next\n edit "internal"\n  set vdom "root"\n  set type switch\n next\n edit "fortilink"');
const serial = "FG201GTK00000001";
const internalRef = "FGT # diagnose sys cmdb refcnt show system.interface.name internal";
const factoryFile = "00-factory-cleanup.cli";

function readIdentified(text: string, input: ProjectInput = project) {
  const parsed = readFortiDiscovery(`${text}\nFGT #`);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return applyFortiEvidence(input, { ...parsed, sourceSerial: serial }, generate(input).usedPhysicalPorts);
}

function readInternalReferences(input: ProjectInput, ...rows: string[]) {
  const found = readFortiRefcount([internalRef, ...rows, "FGT #"].join("\n"), undefined, ["interface/internal"], true);
  assert.ok("reports" in found);
  return applyFortiReferences(input, { ...found, sourceSerial: serial });
}

function factoryPreview(input: ProjectInput) {
  return generate(input).previewBlocks.find(({ file }) => file === factoryFile)?.cli;
}

function read(input: ProjectInput, text: string, allowEmptyFortiLink: boolean | "bounded" = false) {
  const parsed = readFortiDiscovery(text, { allowEmptyFortiLink });
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return applyFortiEvidence(input, parsed, generate(input).usedPhysicalPorts);
}

function proposal(input: ProjectInput) {
  const current = generate(input);
  return planObservedCleanup(input.fortiEvidence, current.usedPhysicalPorts, current.lacpMembers ?? [], current.fortilinkPorts, target.ports, current.memberAddresses);
}

function stage(input: ProjectInput) {
  const current = generate(input);
  return prepareObservedPortSelections(input, proposal(input), current.factoryKey, current.fortilinkPorts, current.memberAddresses);
}

function confirm(input: ProjectInput): ProjectInput {
  return { ...input, ...(input.factory ? { factory: { ...input.factory, confirmed: true } } : {}),
    ...(input.fortilink ? { fortilink: { ...input.fortilink, confirmed: true } } : {}) };
}

function exportsFor(input: ProjectInput) {
  return new Map(generate(input).files.map(({ name, text }) => [name, text]));
}

test("Identified factory membership and DHCP automatically produce the exact cleanup previews", () => {
  const bySerial = (input: ProjectInput) => ({ ...input, fortiEvidence: {
    ...input.fortiEvidence, sourceHost: "FGT", sourceSerial: "FG201GTK00000001",
  } });
  const view = (input: ProjectInput) => new Map(generate(input).previewBlocks.map((block) => [block.file, block]));
  const input = bySerial(read(project, capture));
  const factoryFile = "00-factory-cleanup.cli";
  const linkFile = "00-fortilink-cleanup.cli";
  const previews = view(input);
  const final = exportsFor(confirm(stage(input)));
  assert.ok(!input.factory?.confirmed && input.fortilink === undefined);
  assert.equal(exportsFor(input).has(factoryFile), false);
  assert.equal(exportsFor(input).has(linkFile), false);
  assert.equal(exportsFor(input).has("02-interfaces.cli"), false);
  assert.equal(previews.get(factoryFile)?.cli, final.get(factoryFile));
  assert.equal(previews.get(linkFile)?.cli, final.get(linkFile));
  assert.match(previews.get(factoryFile)!.cli, /delete 7[\s\S]*delete "port3"[\s\S]*unselect member "port4"/);
  assert.doesNotMatch(previews.get(factoryFile)!.cli, /delete (?:8|9|10|11)|delete "lan"|purge/);
  assert.match(previews.get("02-interfaces.cli")!.detail!, /00-factory-cleanup\.cli rồi 00-fortilink-cleanup\.cli/);

  const changed = view({ ...input, aggregates: [{ ...project.aggregates[0], members: ["port1", "port4"] }] });
  assert.match(changed.get(factoryFile)!.cli, /unselect member "port4"/);
  assert.doesNotMatch(changed.get(factoryFile)!.cli, /delete "port3"/);
  assert.equal(changed.has(linkFile), false);

  const blocker: ProjectInput = { ...input, fortiEvidence: { ...input.fortiEvidence, unreadReferences: ["interface/port4"] } };
  const missingTables = { ...input, fortiEvidence: { ...input.fortiEvidence, hasBothLanTables: false } };
  const allMembers = bySerial(read(project, capture.replace('set member "x1" "x2" "x3"', 'set member "x1" "x2"')));
  const stale = { ...input, fortiEvidence: { ...input.fortiEvidence, sourceChanged: true as const } };
  for (const blocked of [blocker, missingTables, allMembers, stale, read(project, capture)]) {
    assert.equal(view(blocked).has(factoryFile), false);
  }
  for (const blocked of [blocker, allMembers, stale, read(project, capture)]) {
    assert.equal(view(blocked).has(linkFile), false);
  }
  const manualPolicy: ProjectInput = { ...input, factory: { ...initialCleanup, key: generate(input).factoryKey, policyIds: "42" } };
  assert.equal(view(manualPolicy).has(factoryFile), false);
  assert.match(view(manualPolicy).get("02-interfaces.cli")?.detail ?? "", /Hoàn tất các phụ thuộc trong Review & Export/);

  const clipped = 'FGT # show system dhcp server\nconfig system dhcp server\n edit 7\n  set interface "lan"';
  const tables = attemptedFortiPortTables(clipped, "FGT");
  assert.deepEqual(tables, ["dhcp"]);
  assert.deepEqual(attemptedFortiPortTables(clipped, "OTHER"), []);
  assert.equal(invalidateFortiPortRead(input, "FG201GTK00000002", tables), input);
  const awaitingRead = invalidateFortiPortRead(input, "FG201GTK00000001", tables);
  assert.equal(view(awaitingRead).has(factoryFile), false);
  assert.equal(view(awaitingRead).has(linkFile), false);
  assert.equal(exportsFor(awaitingRead).has("01-baseline.cli"), true);
  assert.equal(exportsFor(awaitingRead).has("02-interfaces.cli"), false);
});

test("One selection stages exact LAN and FortiLink members and both DHCP actions without changing retained interfaces", () => {
  const input = read(project, capture);
  const observed = proposal(input);
  assert.deepEqual(observed.protectedDhcp.map(({ id }) => id), ["8", "9", "10"]);
  assert.deepEqual(observed.lacpDhcpServers, [{ id: "7", interface: "port4" }]);
  const prepared = stage(input);
  assert.equal(prepared.factory?.lanMode, "observed");
  assert.equal(prepared.factory?.dhcpClientPorts, "port1");
  assert.equal(prepared.factory?.dhcpIds, "7");
  assert.deepEqual(prepared.factory?.fromShowDhcp, ["7"]);
  assert.equal(prepared.factory?.confirmed, false);
  assert.equal(prepared.fortilink?.mode, "release");
  assert.equal(prepared.fortilink?.confirmed, false);
  assert.equal(stage(prepared), prepared);
  const pending = generate(prepared);
  assert.deepEqual(pending.issues.filter(({ section, severity }) => section === "interfaces" && severity === "error").map(({ path, pending }) => [path, pending]),
    [["factory.confirmed", true], ["fortilink.confirmed", true]]);
  assert.ok(!exportsFor(prepared).has("00-factory-cleanup.cli"));
  assert.ok(!exportsFor({ ...prepared, factory: { ...prepared.factory!, confirmed: true } }).has("02-interfaces.cli"));
  assert.equal(pending.previewBlocks.some(({ file }) => file === "00-fortilink-cleanup.cli"), false);
  const identified = { ...prepared, fortiEvidence: { ...prepared.fortiEvidence, sourceHost: "FGT", sourceSerial: "FG201GTK00000001" } };
  const identifiedResult = generate(identified);
  assert.equal(identifiedResult.files.some(({ name }) => name === "00-fortilink-cleanup.cli"), false);
  const releasePreview = identifiedResult.previewBlocks.find(({ file }) => file === "00-fortilink-cleanup.cli");

  const ready = confirm(prepared);
  assert.equal(stage(ready), ready);
  const files = exportsFor(ready);
  const cleanup = files.get("00-factory-cleanup.cli")!;
  assert.match(cleanup, /config system dhcp server\n    delete 7\nend\n[\s\S]*delete "port3"[\s\S]*unselect member "port4"[\s\S]*edit "port1"\n        set mode static\n        unset ip/);
  assert.doesNotMatch(cleanup, /delete (?:8|9|10|11|"(?:port5|port6|lan|internal)")|purge|firewall\.policy|system ntp/);
  const link = files.get("00-fortilink-cleanup.cli")!;
  assert.equal(releasePreview?.cli, link);
  assert.match(link, /unselect member "x1"\n        unselect member "x2"/);
  assert.doesNotMatch(link, /unselect member "x3"|unset member|delete "fortilink"|system ntp/);
  assert.match(files.get("02-interfaces.cli")!, /set member "port1" "port3" "port4"[\s\S]*set member "x1" "x2"/);
  const saved = readDraft(serializeDraft(ready));
  assert.deepEqual(saved.fortiEvidence, { sourceChanged: true, networkRecheckOnly: true,
    recheckTables: ["interfaces", "hardwareLan", "softwareLan", "dhcp", "ntp"] });
  assert.equal(saved.factory, undefined);
  assert.equal(saved.fortilink, undefined);
  assert.ok(exportsFor(saved).has("01-baseline.cli"));
  assert.ok(!exportsFor(saved).has("02-interfaces.cli"));
});

test("Bulk action preserves manual destructive choices and excludes unverified whole-interface deletion", () => {
  const input = read(project, capture.replace('  set member "port4" "port6"', '  set member "port4"').replace('  set member "x1" "x2" "x3"', '  set member "x1" "x2"'));
  const bulk = bulkCleanupOperations(proposal(input));
  assert.deepEqual(bulk.lan, []);
  assert.equal(bulk.fortilink, undefined);
  const prepared = stage(input);
  assert.equal(prepared.factory?.lanMode, "check");
  assert.equal(prepared.fortilink, undefined);
  assert.equal(prepared.factory?.dhcpIds, "7");
  assert.ok(!exportsFor(confirm(prepared)).has("02-interfaces.cli"));

  const manual: ProjectInput = { ...input, factory: { ...initialCleanup, key: generate(input).factoryKey, policyIds: "9",
    addressNames: "internal", helperIds: "14", lanMode: "delete", lanName: "internal", lanType: "software", lanMembers: "port4" } };
  const stagedManual = stage(manual);
  assert.equal(stagedManual.factory?.lanMode, "delete");
  assert.equal(stagedManual.factory?.policyIds, "9");
  assert.equal(stagedManual.factory?.addressNames, "internal");
  assert.equal(stagedManual.factory?.helperIds, "14");
});

test("Verified whole LAN cleanup previews only the selected switch and matching DHCP before staging", () => {
  const observed = readIdentified(wholeLanCapture);
  assert.ok(observed.fortiEvidence?.hasFullInterfaceTable);
  assert.ok(observed.fortiEvidence.interfaceNames?.includes("internal"));
  assert.ok(observed.fortiEvidence.hasBothLanTables);
  assert.equal(factoryPreview(observed), undefined);
  const input = readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'");
  const cli = factoryPreview(input) ?? "";
  assert.match(cli, /config system dhcp server\n    delete 7\n    delete 10\nend/);
  assert.match(cli, /config system virtual-switch\n    edit "lan"\n        config port\n            delete "port3"\n[\s\S]*config system switch-interface\n    delete "internal"\nend/);
  assert.doesNotMatch(cli, /delete (?:8|9|11|"port5"|"lan"|"fortilink")|purge|firewall (?:policy|address)|config system ntp/);
  assert.equal(input.factory?.removeEmptySwitches, undefined);
  assert.ok(!exportsFor(input).has(factoryFile));
  assert.ok(!exportsFor(input).has("02-interfaces.cli"));
  assert.match(generate(input).previewBlocks.find(({ file }) => file === "02-interfaces.cli")?.detail ?? "", /00-factory-cleanup\.cli.*00-fortilink-cleanup\.cli/);

  const staged = stage(input);
  assert.equal(staged.factory?.removeEmptySwitches, true);
  assert.equal(staged.factory?.confirmed, false);
  assert.equal(staged.fortilink?.mode, "release");
  assert.equal(factoryPreview(staged), cli);
  assert.ok(!exportsFor(staged).has(factoryFile));
  const approved = confirm(staged);
  const files = exportsFor(approved);
  assert.equal(files.get(factoryFile), cli);
  assert.match(files.get("02-interfaces.cli") ?? "", /set member "port1" "port3" "port4"/);
  assert.match(files.get("00-fortilink-cleanup.cli") ?? "", /unselect member "x1"\n        unselect member "x2"/);
  assert.doesNotMatch(files.get("00-fortilink-cleanup.cli") ?? "", /delete "fortilink"|unselect member "x3"/);
});

test("A complete empty refcount allows whole LAN cleanup without deleting unrelated DHCP", () => {
  const observed = readIdentified(wholeLanCapture.replace(' edit 10\n  set interface "internal"\n next\n', ""));
  const input = readInternalReferences(observed, "The total reference number is 0");
  assert.match(factoryPreview(input) ?? "", /config system switch-interface\n    delete "internal"/);
  assert.match(factoryPreview(input) ?? "", /config system dhcp server\n    delete 7\nend/);
  assert.doesNotMatch(factoryPreview(input) ?? "", /delete (?:8|9|10|11)\b/);
});

test("Whole LAN automation stays unavailable when console coverage is missing or references disagree", () => {
  const observed = readIdentified(wholeLanCapture);
  const input = readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'");
  const evidence = input.fortiEvidence!;
  const blockedCases: ProjectInput[] = [
    { ...input, fortiEvidence: { ...evidence, sourceSerial: undefined } },
    { ...input, fortiEvidence: { ...evidence, hasBothLanTables: false } },
    { ...input, fortiEvidence: { ...evidence, hasFullInterfaceTable: undefined } },
    { ...input, fortiEvidence: { ...evidence, interfaceNames: ["lan", "port4"] } },
    { ...input, fortiEvidence: { ...evidence, lanInterfaceTypes: undefined } },
    { ...input, fortiEvidence: { ...evidence, lanInterfaceTypes: { lan: "hardware", internal: "hardware" } } },
    { ...input, fortiEvidence: { ...evidence, hasDhcpTable: undefined } },
    { ...input, fortiEvidence: { ...evidence, ntp: undefined } },
    { ...input, fortiEvidence: { ...evidence, ntp: { listen: ["internal"], clientEgress: [], serverMode: "enable" } } },
    { ...input, fortiEvidence: { ...evidence, interfaceParents: [{ name: "storage", parent: "internal" }] } },
    { ...input, fortiEvidence: { ...evidence, sourceChanged: true } },
    readInternalReferences(observed, "The total reference number is 0"),
    readInternalReferences(observed, "entry used by table system.dhcp.server:id '11'"),
    readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'", "entry used by table firewall.policy:policyid '42'"),
    readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'", "entry used by table firewall.address:name 'internal'"),
    readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'", "entry used by table router.static:seq-num '50'"),
  ];
  for (const blocked of blockedCases) {
    assert.doesNotMatch(factoryPreview(blocked) ?? "", /delete "internal"/);
    assert.notEqual(stage(blocked).factory?.removeEmptySwitches, true);
    assert.ok(!exportsFor(confirm(stage(blocked))).has("02-interfaces.cli"));
    const result = generate(blocked);
    assert.ok(result.files.some(({ name }) => name === "01-baseline.cli") ||
      result.previewBlocks.some(({ file }) => file === "01-baseline.cli"));
  }
});

test("Refreshing the same console with stale LAN deletion evidence withdraws the cleanup export", () => {
  const input = readInternalReferences(readIdentified(wholeLanCapture), "entry used by table system.dhcp.server:id '10'");
  const approved = confirm(stage(input));
  assert.ok(exportsFor(approved).has(factoryFile));
  const unread = invalidateFortiReferences(approved, ["interface/internal"]);
  const replacedDhcp = readIdentified(dhcp.replace('set interface "internal"', 'set interface "mgmt"'), approved);
  for (const [cause, stale] of [
    ["refcnt unread", unread],
    ["DHCP binding changed", replacedDhcp],
    ["interface table unread", invalidateFortiPortRead(approved, serial, ["interfaces"])],
  ] as const) {
    assert.ok(!exportsFor(confirm(stale)).has(factoryFile), cause);
    assert.ok(!exportsFor(confirm(stale)).has("02-interfaces.cli"), cause);
    assert.doesNotMatch(factoryPreview(stale) ?? "", /delete "internal"/, cause);
    assert.ok(exportsFor(stale).has("01-baseline.cli"), cause);
  }
});

test("A named interface refresh withdraws an automatic LAN deletion when the interface type changes", () => {
  const verified = readInternalReferences(readIdentified(wholeLanCapture), "entry used by table system.dhcp.server:id '10'");
  const approved = confirm(stage(verified));
  assert.ok(exportsFor(approved).has(factoryFile));
  for (const [type, lines] of [
    ["aggregate", [' set member "port7" "port8"']],
    ["loopback", [' set ip 198.51.100.1 255.255.255.255']],
  ] as const) {
    const capture = ["FGT # show system interface internal", "config system interface", ' edit "internal"',
      ' set vdom "root"', ` set type ${type}`, ...lines, " next", "end"].join("\n");
    const changed = readIdentified(capture, approved);
    assert.notEqual(changed.factory?.confirmed, true, type);
    assert.doesNotMatch(factoryPreview(changed) ?? "", /delete "internal"/, type);
    assert.ok(!exportsFor(confirm(changed)).has(factoryFile), type);
    assert.ok(!exportsFor(confirm(changed)).has("02-interfaces.cli"), type);
  }
});

test("A LAN membership or DHCP ID change requires fresh refcounts before a new full selection", () => {
  const verified = readInternalReferences(readIdentified(wholeLanCapture), "entry used by table system.dhcp.server:id '10'");
  const approved = confirm(stage(verified));
  assert.ok(exportsFor(approved).has(factoryFile));
  const allPorts: ProjectInput = { ...approved, aggregates: [
    { ...approved.aggregates[0], members: [...approved.aggregates[0].members, "port6"] },
    approved.aggregates[1],
  ] };
  const changedSwitch = wholeLanCapture.replace(' set member "port4"\n', ' set member "port4" "port6"\n')
    .replace(' edit "lan"', ' edit "port6"\n  set type physical\n next\n edit "lan"');
  const changedMembership = readIdentified(changedSwitch, allPorts);
  const changedDhcp = readIdentified(dhcp.replace(" edit 10", " edit 12"), approved);
  for (const [changed, id] of [[changedMembership, "10"], [changedDhcp, "12"]] as const) {
    assert.equal(changed.fortiEvidence?.references?.["interface/internal"], undefined);
    assert.ok(changed.fortiEvidence?.unreadReferences?.includes("interface/internal"));
    assert.doesNotMatch(factoryPreview(changed) ?? "", /delete "internal"/);
    assert.ok(!exportsFor(confirm(changed)).has(factoryFile));
    const refreshed = readInternalReferences(changed, `entry used by table system.dhcp.server:id '${id}'`);
    assert.match(factoryPreview(refreshed) ?? "", /delete "internal"/);
  }
});

test("Explicit observed LAN deletion rejects an empty refcount that contradicts the DHCP table", () => {
  const observed = readIdentified(wholeLanCapture);
  const staged = stage(readInternalReferences(observed, "entry used by table system.dhcp.server:id '10'"));
  assert.ok(staged.factory);
  const manual: ProjectInput = { ...staged, factory: { ...staged.factory, autoLanDelete: undefined } };
  assert.ok(exportsFor(confirm(manual)).has(factoryFile));
  const contradictory = confirm(readInternalReferences(manual, "The total reference number is 0"));
  assert.ok(!exportsFor(contradictory).has(factoryFile));
  assert.ok(!exportsFor(contradictory).has("02-interfaces.cli"));
});

test("Changing DHCP bindings, membership, or selected ports invalidates the matching imported actions", () => {
  const initial = confirm(stage(read(project, capture)));
  assert.ok(exportsFor(initial).has("02-interfaces.cli"));
  const changed = read(initial, dhcp.replace('set interface "port4"', 'set interface "port6"'));
  assert.equal(changed.factory?.dhcpIds, "");
  assert.equal(changed.factory?.confirmed, false);
  assert.ok(!exportsFor(changed).has("00-factory-cleanup.cli"));
  const wrongState = read(initial, interfaces.replace('set member "x1" "x2" "x3"', 'set member "x1" "x2" "x4"'));
  assert.equal(wrongState.fortilink, undefined);
  assert.ok(!exportsFor(wrongState).has("00-fortilink-cleanup.cli"));
  const newPorts = { ...initial, aggregates: [{ ...initial.aggregates[0], members: ["port1", "port3", "port9"] }, initial.aggregates[1]] };
  assert.ok(!exportsFor(newPorts).has("02-interfaces.cli"));
  assert.equal(stage(newPorts).factory?.dhcpIds, "");
});

test("Converting the same physical ports from LACP to independent interfaces drops DHCP cleanup", () => {
  const input = { ...project, aggregates: [{ ...project.aggregates[0], members: ["port9", "port10"] }] };
  const prepared = confirm(stage(read(input, 'config system dhcp server\n edit 17\n set interface "port9"\n next\nend')));
  assert.match(exportsFor(prepared).get("00-factory-cleanup.cli")!, /delete 17/);
  const physicalOnly = { ...prepared, aggregates: [], physical: ["port9", "port10"].map((port) => ({ port, alias: "Independent", cidr: "" })) };
  assert.deepEqual(generate(prepared).usedPhysicalPorts, generate(physicalOnly).usedPhysicalPorts);
  assert.ok(!exportsFor(physicalOnly).has("00-factory-cleanup.cli"));
});

test("A partial DHCP refresh requires a new complete table before deleting imported IDs", () => {
  const selected = confirm(stage(read(project, capture)));
  const partial = read(selected, 'FGT # show system dhcp server | grep -f port4\nconfig system dhcp server\n edit 18\n set interface "port4"\n next\nend');
  assert.ok(!partial.fortiEvidence?.hasDhcpTable);
  const manual = confirm({ ...partial, factory: { ...partial.factory!, dhcpIds: "7 18" } });
  assert.ok(generate(manual).issues.some(({ message }) => /toàn bộ show system dhcp server/.test(message)));
  assert.ok(!exportsFor(manual).has("00-factory-cleanup.cli"));
  const full = read(partial, dhcp.replace(" edit 7", " edit 18"));
  const ready = confirm(stage(full));
  assert.match(exportsFor(ready).get("00-factory-cleanup.cli")!, /delete 18/);
  assert.doesNotMatch(exportsFor(ready).get("00-factory-cleanup.cli")!, /delete 7/);
});

test("A FortiLink plan respects configured min-links and treats an explicitly observed empty aggregate as free", () => {
  const modified = capture.replace('  set member "x1" "x2" "x3"', '  set member "x1" "x2" "x3"\n  set min-links 2');
  const input = read(project, modified);
  assert.equal(input.fortiEvidence?.fortilink?.minLinks, 2);
  assert.equal(proposal(input).fortilink?.canApply, false);
  const staged = stage(input);
  assert.equal(staged.fortilink, undefined);
  const manual = confirm({ ...staged, fortilink: { ports: "x1,x2", mode: "release", members: "x1 x2 x3", targetKey: generate(staged).factoryKey } });
  assert.ok(generate(manual).issues.some(({ message }) => /min-links 2/.test(message)));
  assert.ok(!exportsFor(manual).has("00-fortilink-cleanup.cli"));
  assert.ok(readFortiDiscovery(modified.replace("set min-links 2", "set min-links 0")).error);
  const unboundedRefresh = read(input, interfaces.slice(interfaces.indexOf("config system interface")));
  assert.equal(unboundedRefresh.fortiEvidence?.fortilink?.minLinks, 2);
  const incompleteLink = read(input, interfaces.replace('set member "x1" "x2" "x3"', 'set member "x3"'));
  assert.deepEqual(incompleteLink.fortiEvidence?.fortilink?.members, ["x1", "x2", "x3"]);
  assert.ok(!exportsFor(incompleteLink).has("02-interfaces.cli"));
  const boundedRefresh = read(input, `${interfaces}\nFGT #`);
  assert.equal(boundedRefresh.fortiEvidence?.fortilink?.minLinks, undefined);
  const emptyCapture = capture.replace('  set member "x1" "x2" "x3"\n', '');
  const emptyUnbounded = interfaces.slice(interfaces.indexOf("config system interface")).replace('  set member "x1" "x2" "x3"\n', '');
  assert.ok(readFortiDiscovery(emptyUnbounded, { allowEmptyFortiLink: "bounded" }).error);
  assert.ok(readFortiDiscovery(interfaces.replace('  set member "x1" "x2" "x3"\n', ''), { allowEmptyFortiLink: "bounded" }).error);
  const ambiguous = 'config system interface\n edit "fortilink"\n next\nend';
  assert.ok(readFortiDiscovery(ambiguous, { allowEmptyFortiLink: "bounded" }).error);
  assert.deepEqual(read(input, ambiguous).fortiEvidence?.fortilink, input.fortiEvidence?.fortilink);
  const withoutLink = interfaces.slice(0, interfaces.indexOf(' edit "fortilink"')) + "end";
  assert.ok(readFortiDiscovery(withoutLink, { allowEmptyFortiLink: "bounded", requestedFortiLinkPorts: ["x1"] }).error);
  assert.deepEqual(read(input, withoutLink).fortiEvidence?.fortilink, input.fortiEvidence?.fortilink);
  assert.equal(read(input, `${withoutLink}\nFGT #`).fortiEvidence?.fortilink, null);
  const empty = confirm(stage(read(project, emptyCapture, "bounded")));
  assert.deepEqual(empty.fortiEvidence?.fortilink, { active: true, members: [] });
  assert.ok(exportsFor(empty).has("02-interfaces.cli"));
  assert.ok(!exportsFor(empty).has("00-fortilink-cleanup.cli"));
});

test("Per-port refcount checks discharge exact staged dependencies and preserve blockers across invalidation", () => {
  const selected: FortiRefTarget[] = ["interface/port3", "interface/port4", "interface/x1"];
  const command = "FGT # diagnose sys cmdb refcnt show system.interface.name";
  const lines = [
    `${command} port3`, "entry used in table system.virtual-switch:name 'lan' entry port:name 'port3' (From 'global')",
    `${command} port4`, "entry used by table system.dhcp.server:id '7'",
    `${command} x1`, "entry used in table system.interface:name 'fortilink' entry member:name 'x1' (From 'global')", "FGT #",
  ];
  const reports = (input: ProjectInput, transcript: string[]) => {
    const found = readFortiRefcount(transcript.join("\n"), undefined, selected);
    assert.ok("reports" in found);
    return applyFortiReferences(input, found);
  };
  const withRefs = reports(read(project, capture), lines);
  assert.ok(!exportsFor(withRefs).has("02-interfaces.cli"));
  const prepared = stage(withRefs);
  assert.deepEqual(generate(prepared).issues.filter(({ path }) => path === "fortiReferences"), []);
  const approved = confirm(prepared);
  assert.ok(exportsFor(approved).has("02-interfaces.cli"));
  const clipped = `${command} port3\nentry used by table router.static:seq-num '42'`;
  assert.ok("error" in readFortiRefcount(clipped, undefined, selected));
  assert.deepEqual(attemptedFortiRefcountTargets(clipped.replace("FGT #", "OTHER #"), selected, "FGT"), []);
  const staleOne = invalidateFortiReferences(approved, attemptedFortiRefcountTargets(clipped, selected, "FGT"));
  assert.equal(staleOne.fortiEvidence?.references?.["interface/port3"], undefined);
  assert.ok(staleOne.fortiEvidence?.references?.["interface/port4"]?.length);
  assert.ok(!exportsFor(confirm(staleOne)).has("02-interfaces.cli"));
  const extra = [...lines];
  extra.splice(2, 0, "entry used in table router.static:seq-num '42' entry device 'port3' (From VDOM: 'root')");
  const blocked = confirm(reports(approved, extra));
  assert.ok(generate(blocked).issues.some(({ path, message }) => path === "fortiReferences" && /port3.*router.static/.test(message)));
  assert.ok(!exportsFor(blocked).has("02-interfaces.cli"));
  const mustRead = confirm(invalidateFortiReferences(blocked));
  assert.ok(generate(mustRead).issues.some(({ path, message }) => path === "fortiReferences" && /Đọc lại refcnt.*port3/.test(message)));
  assert.ok(!exportsFor(mustRead).has("02-interfaces.cli"));
  assert.ok(exportsFor(confirm(reports(mustRead, lines))).has("02-interfaces.cli"));
});
