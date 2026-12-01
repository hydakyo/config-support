import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { directFortiLinkHardware, managedFortiSwitchOptions, supportsFortiGateHa, supportsFgcpFortiLink, type FgcpFortiLinkInput, type FortiGateHaInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { fgcpFortiLinkBaselineFile, fgcpFortiLinkControllerFile, fgcpFortiLinkNetworkFile } from "../src/fgcpFortiLink.ts";
import { fgcpFortiLinkHardware, fgcpHardware } from "../src/fgcpHardware.ts";
import { readFgcpHeartbeatPrep } from "../src/fgcpHeartbeatPrep.ts";
import { haMonitorPorts } from "../src/fortigateHa.ts";
import { fortiLinkAggregateCommand, readFgcpFortiLinkAggregate } from "../src/fortiLinkObservation.ts";
import { generate } from "../src/generate.ts";
import type { DeviceInput, ProjectInput } from "../src/model.ts";

const device: DeviceInput = { vendor: "fortinet", model: "FG-60F", version: "7.6.8", build: "3744", hostname: "branch-a" };
const design = { peerHostname: "branch-b", groupId: "31", groupName: "BRANCH", sessionPickup: true };
const serialA = "FG60FTST00000001";
const serialB = "FG60FTST00000002";
const haObservation = { primary: "b" as const, serialA, serialB, hostnameA: device.hostname, hostnameB: design.peerHostname,
  model: device.model, version: device.version, build: device.build, groupName: design.groupName, groupId: design.groupId, sessionPickup: true };

function project(deployment: FortiGateHaInput | FgcpFortiLinkInput): ProjectInput {
  return { device, deployment, baseline: {}, profile: "standard", physical: [], aggregates: [], vlans: [] };
}

function files(deployment: FortiGateHaInput | FgcpFortiLinkInput) {
  return new Map(generate(project(deployment)).files.map((file) => [file.name, file]));
}

test("exact common FortiOS profiles resolve independent heartbeat and FortiLink assignments", () => {
  const cases = [
    ["FG-60F", undefined, ["internal4", "internal5"], ["a", "b"]],
    ["FG-71F", undefined, ["internal4", "internal5"], ["a", "b"]],
    ["FG-70G", undefined, ["port5", "port6"], ["a", "b"]],
    ["FG-81F", undefined, ["internal5", "internal6"], ["a", "b"]],
    ["FG-90G", "Rev1", ["port5", "port6"], ["a", "b"]],
    ["FG-91G", "Rev2", ["port5", "port6"], ["x1", "x2"]],
    ["FG-100F", undefined, ["ha1", "ha2"], ["x1", "x2"]],
    ["FG-121G", undefined, ["ha", "port16"], ["x1", "x2"]],
    ["FG-201F", undefined, ["ha", "port16"], ["x3", "x4"]],
    ["FG-200G", undefined, ["ha", "port16"], ["x1", "x2"]],
  ] as const;
  for (const [model, hardwareRevision, heartbeat, members] of cases) {
    const entry = findDevice({ ...device, model, hardwareRevision });
    assert.ok(entry);
    assert.ok(supportsFortiGateHa(entry));
    assert.ok(supportsFgcpFortiLink(entry));
    const hardware = fgcpFortiLinkHardware(entry)!;
    assert.deepEqual(hardware.heartbeat, heartbeat, model);
    assert.deepEqual(hardware.fortiLink, members, model);
    assert.ok(heartbeat.every((name) => entry.ports.some((port) => port.name === name)), model);
    assert.ok(members.every((name) => entry.ports.some((port) => port.physical && port.lacp && port.name === name)), model);
    assert.ok(haMonitorPorts(entry).every(({ name }) => !hardware.heartbeat.includes(name)), model);
    assert.equal(managedFortiSwitchOptions(entry, "fgcp").some(({ model }) => model === "FS-108F"), members[0] === "a");
    assert.equal(supportsFgcpFortiLink({ ...entry, build: "0000" }), false);
  }
  const desktop = findDevice(device)!;
  assert.ok(haMonitorPorts(desktop).some(({ name }) => name === "wan1"));
  assert.equal(supportsFortiGateHa({ ...desktop, model: "FG-90G" }), false);
});

function nodePrep(serial: string, memberPorts: string[], target = device) {
  const hostname = target.model.replace(/^FG-/, "FortiGate-");
  const entry = findDevice(target)!;
  const heartbeat = fgcpHardware(entry)!.heartbeat;
  const lan = heartbeat[0] === "lan2" ? "lan" : "internal";
  const echo = (command: string) => `${hostname} # ${command}`;
  const raw = [
    echo("get system status"), `Version: ${hostname} v7.6.8,build3744,261022 (GA.M)`, `Serial-Number: ${serial}`, `Hostname: ${hostname}`,
    "Operation Mode: NAT", "Current virtual domain: root", "Virtual domain configuration: disable",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Current HA mode: standalone",
    echo("show system virtual-switch"), "config system virtual-switch", `edit "${lan}"`, 'set physical-switch "sw0"', "config port",
    ...memberPorts.flatMap((name) => [`edit "${name}"`, "next"]), "end", "next", "end",
    echo("show system switch-interface"), "config system switch-interface", "end",
    echo("show system interface"), "config system interface", `edit "${lan}"`, 'set vdom "root"', "set type hard-switch", "next",
    ...heartbeat.flatMap((name) => [`edit "${name}"`, 'set vdom "root"', "set type physical", "next"]), "end",
    echo("show system dhcp server"), "config system dhcp server", "edit 1", `set interface "${lan}"`, "next", "end",
    ...heartbeat.flatMap((port) => /^ha[12]?$/.test(port) ? [] : [
      echo(`diagnose sys cmdb refcnt show system.interface.name ${port}`),
      ...(memberPorts.includes(port) ? [`entry used in table system.virtual-switch:name '${lan}' entry port:name '${port}' (From 'global')`,
        "The total reference number is 1"] : ["The total reference number is 0"]),
    ]),
    `${hostname} #`,
  ].join("\n");
  const prep = readFgcpHeartbeatPrep(raw, entry, heartbeat);
  assert.ok(prep.checked, prep.error);
  return prep.checked;
}

test("40F and 50G/51G require independent LAN preparation and expose only direct FortiLink", () => {
  for (const model of ["FG-40F", "FG-50G", "FG-51G"]) {
    const target = { ...device, model };
    const entry = findDevice(target)!;
    assert.ok(supportsFortiGateHa(entry));
    assert.equal(supportsFortiGateHa({ ...entry, build: "3704" }), false);
    assert.equal(supportsFgcpFortiLink(entry), false);
    assert.deepEqual(directFortiLinkHardware(entry), { fortiLink: ["a"], fortiLinkMedium: "copper" });
    assert.ok(managedFortiSwitchOptions(entry).some(({ model }) => model === "FS-108F"));
    assert.deepEqual(managedFortiSwitchOptions(entry, "split"), []);
    assert.deepEqual(managedFortiSwitchOptions(entry, "fgcp"), []);
    assert.deepEqual(haMonitorPorts(entry).map(({ name }) => name).sort(), ["a", "wan"]);

    const ha: FortiGateHaInput = { ...design, kind: "fortigate-ha", wanPort: "wan", lanPort: "", haPrepReviewed: true };
    const a = nodePrep("FG40FTST00000001", ["lan1", "lan2", "lan3"], target);
    const b = nodePrep("FG40FTST00000002", ["lan1"], target);
    const render = (deployment: FortiGateHaInput) => generate({ ...project(deployment), device: target });
    const missing = render({ ...ha, haNodePrep: { a } });
    assert.ok(missing.issues.some(({ path }) => path === "deployment.haNodePrep.b"));
    assert.ok(!missing.files.some(({ name }) => name === "01-ha-node-a.md"));
    const prepared = render({ ...ha, haNodePrep: { a, b } });
    const nodeA = prepared.files.find(({ name }) => name === "01-ha-node-a.md")!.text;
    assert.match(nodeA, /edit "lan"[\s\S]*delete "lan2"\n\s*delete "lan3"[\s\S]*set hbdev "lan2" 150 "lan3" 100/);
    assert.doesNotMatch(nodeA, /delete "(?:lan|lan1)"|config system dhcp/);
    assert.doesNotMatch(prepared.files.find(({ name }) => name === "02-ha-node-b.md")!.text, /delete "lan/);
  }
});

test("desktop HA emits separate exact port releases, then shared files only on verified Primary", () => {
  const ha: FortiGateHaInput = { ...design, kind: "fortigate-ha", wanPort: "wan1", lanPort: "", haPrepReviewed: true,
    haNodePrep: { a: nodePrep(serialA, ["internal1", "internal4", "internal5"]), b: nodePrep(serialB, ["internal1"]) } };
  const prep = files(ha);
  assert.match(prep.get("01-ha-node-a.md")!.text, /FG60FTST00000001[\s\S]*delete "internal4"\n\s*delete "internal5"[\s\S]*set hbdev "internal4" 150 "internal5" 100/);
  assert.doesNotMatch(prep.get("01-ha-node-a.md")!.text, /delete "internal"|delete "internal1"|config system dhcp|^\s*set password/m);
  assert.match(prep.get("02-ha-node-b.md")!.text, /FG60FTST00000002[\s\S]*set hbdev "internal4" 150 "internal5" 100/);
  assert.doesNotMatch(prep.get("02-ha-node-b.md")!.text, /delete "internal/);
  assert.ok(!prep.has(fgcpFortiLinkBaselineFile) && !prep.has("04-ha-link-monitor.cli"));
  assert.ok(!files({ ...ha, haNodePrep: { a: ha.haNodePrep!.a, b: ha.haNodePrep!.a } }).has("01-ha-node-a.md"));
  assert.ok(!files({ ...ha, haObservation: { ...haObservation, serialA: serialB } }).has(fgcpFortiLinkBaselineFile));
  assert.ok(!files({ ...ha, haObservation }).has("04-ha-link-monitor.cli"));
  const clustered = files({ ...ha, haObservation, reviewed: true });
  assert.match(clustered.get(fgcpFortiLinkBaselineFile)!.detail!, /Primary branch-b/);
  assert.doesNotMatch(clustered.get(fgcpFortiLinkBaselineFile)!.text, /set hostname/);
  assert.match(clustered.get("04-ha-link-monitor.cli")!.text, /set monitor "wan1"/);
  assert.ok(!files({ ...ha, haObservation, reviewed: true, lanPort: "internal5" }).has("04-ha-link-monitor.cli"));
  const draft = serializeDraft(project({ ...ha, haObservation, reviewed: true }));
  assert.doesNotMatch(draft, /FG60FTST|haNodePrep|haPrepReviewed|haObservation|reviewed/);
  assert.ok(generate(readDraft(draft)).files.every(({ name }) => !name.endsWith(".cli")));
});

test("branch Split uses copper ports and reserves all three per-switch cabling ports", () => {
  const unit = { model: "FS-108F", uplink: "port8", secondaryUplink: "port7", isl: "port6", ports: "1-5,access,20" };
  const a = { ...unit, serial: "S108FTST00000001" };
  const b = { ...unit, serial: "S108FTST00000002" };
  const target = findDevice(device)!;
  const raw = ["branch-b (Primary) # " + fortiLinkAggregateCommand, "config system interface", 'edit "fortilink"', 'set vdom "root"',
    "set fortilink enable", "set type aggregate", 'set member "a" "b"', "set ip 169.254.1.1 255.255.255.0", "set allowaccess ping fabric",
    "set auto-auth-extension-device disable", "set lacp-mode active", "set min-links 1", "set fortilink-neighbor-detect fortilink",
    "set fortilink-split-interface enable", "next", "end"].join("\n");
  const parsed = readFgcpFortiLinkAggregate(raw, "branch-b", target);
  assert.equal(parsed.splitApplied, true);
  assert.equal(readFgcpFortiLinkAggregate(raw.replace('"a" "b"', '"internal4" "b"'), "branch-b", target).verified, undefined);
  assert.equal(readFgcpFortiLinkAggregate(raw.replace('"a" "b"', '"x1" "x2"'), "branch-b", target).verified, undefined);
  assert.ok(parsed.verified);
  const aggregate = { primary: "b" as const, ...parsed };
  const split: FgcpFortiLinkInput = { ...design, kind: "fgcp-fortilink", a, b, haObservation, aggregate, vlans: "20,USERS", quarantineVlan: "" };
  const controller = files({ ...split, aggregate: { ...aggregate, exactMembers: false, splitApplied: false, members: ["a"] }, prepReviewed: true });
  assert.match(controller.get(fgcpFortiLinkControllerFile)!.text, /set member "a" "b"/);
  assert.match(controller.get("review-checklist.md")!.text, /FortiLink và ISL RJ45 1G[\s\S]*FortiGate A a \| Switch A port8[\s\S]*FortiGate B b \| Switch B port7/);
  const online: FgcpFortiLinkInput = { ...split, reviewed: true,
    observation: { primary: "b", switchIdA: a.serial, switchIdB: b.serial, switchVersion: "7.6.8", switchBuild: "1164" } };
  const cli = files(online).get(fgcpFortiLinkNetworkFile)!.text;
  assert.match(cli, /edit "port5"\n\s*set vlan "USERS"/);
  assert.doesNotMatch(cli, /edit "port[678]"/);
  assert.ok(!files({ ...online, a: { ...a, ports: "1-6,access,20" } }).has(fgcpFortiLinkNetworkFile));
  assert.ok(!files({ ...online, a: { ...a, uplink: "port9" } }).has(fgcpFortiLinkNetworkFile));
});
