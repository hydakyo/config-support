import assert from "node:assert/strict";
import { test } from "node:test";
import { fortiReplacementIssue } from "../src/fortiEvidence.ts";
import { fgcpConsoleCommands, fgcpConsoleMaxLength, readFgcpConsoleImport } from "../src/fgcpConsoleImport.ts";
import { fgcpReadCommands, readFgcpObservation } from "../src/fgcpObservation.ts";
import { fortiCleanupSessionHelperCommand, fortiCleanupShowCommands, fortiDiscoveryMaxLength, readFortiDiscovery } from "../src/fortiShowParser.ts";

const target = { hostnameA: "lab-a", hostnameB: "lab-b", model: "FG-1800F", version: "7.6.8", build: "3744",
  groupName: "LabEdge", groupId: "42", sessionPickup: true };
const serial = { a: "FG180FTLAB000001", b: "FG180FTLAB000002" };
const prompt = (side: "a" | "b") => `lab-${side}(Primary) #`;

function status(side: "a" | "b" = "a") {
  const localPrompt = prompt(side);
  return [
    `${localPrompt} get system status`, "Version: FortiGate-1800F v7.6.8,build3744,260710 (GA.M)",
    `Serial-Number: ${serial[side]}`, `Hostname: lab-${side}`, "Operation Mode: NAT",
    "Current virtual domain: root", "Virtual domains status: 1 in NAT mode, 0 in TP mode",
    "Virtual domain configuration: disable", "Current HA mode: a-p, primary",
    `${localPrompt} get system ha status`, "HA Health Status: OK", "Model: FortiGate-1800F",
    "Mode: HA A-P", "Group Name: LabEdge", "Group ID: 42", "ses_pickup: enable", "override: disable",
    "Configuration Status:", `${serial.a}: in-sync`, `${serial.b}: in-sync`,
    "HBDEV stats:", ...Object.values(serial).flatMap((id) => [
      `${id}:`, "ha1: physical/10000full, up", "ha2: physical/10000full, up",
    ]),
    "number of member: 2", `lab-a, ${serial.a}, HA cluster index = 1`, `lab-b, ${serial.b}, HA cluster index = 0`,
    "number of vcluster: 1", "vcluster 1: work 169.254.0.2",
    `Primary: ${serial[side]}, HA operating index = 0`,
    `Secondary: ${serial[side === "a" ? "b" : "a"]}, HA operating index = 1`,
  ].join("\n");
}

const tables = (side: "a" | "b") => [
  `${prompt(side)} show system interface`,
  "config system interface", 'edit "port1"', "set type physical", "set mode dhcp", "next",
  'edit "fortilink"', "set type aggregate", "set fortilink enable", 'set member "x1" "x2"', "next", "end",
  `${prompt(side)} show system virtual-switch`,
  "config system virtual-switch", 'edit "lan"', 'set physical-switch "sw0"',
  'config port', 'edit "port3"', "next", 'edit "port5"', "next", "end", "next", "end",
  `${prompt(side)} show system switch-interface`, "config system switch-interface", "end",
  `${prompt(side)} show system dhcp server`, "config system dhcp server", "edit 7", 'set interface "lan"', "next", "end",
  `${prompt(side)} show system ntp`, "config system ntp", "set server-mode disable", "end",
].join("\n");

const full = (side: "a" | "b" = "a") => [status(side), tables(side), prompt(side)].join("\n");

test("FGCP console command groups retain the existing status commands and optionally add session helpers", () => {
  assert.deepEqual(fgcpConsoleCommands(), [...fgcpReadCommands(), ...fortiCleanupShowCommands]);
  assert.deepEqual(fgcpConsoleCommands("Rev2", true), [
    ...fgcpReadCommands("Rev2"), ...fortiCleanupShowCommands, fortiCleanupSessionHelperCommand,
  ]);
  assert.ok(fgcpConsoleMaxLength > fortiDiscoveryMaxLength);
});

test("FGCP console reader preserves status-only captures and attaches full table evidence to either verified Primary", () => {
  const statusOnly = `${status()}\n${prompt("a")}`;
  assert.deepEqual(readFgcpConsoleImport(statusOnly, target), readFgcpObservation(statusOnly, target));
  const withoutEchoes = status().split("\n").filter((line) => !line.startsWith(prompt("a"))).join("\n");
  assert.deepEqual(readFgcpConsoleImport(withoutEchoes, target), readFgcpObservation(withoutEchoes, target));
  for (const side of ["a", "b"] as const) {
    const result = readFgcpConsoleImport(full(side).replaceAll("\n", "\r\n"), target);
    assert.equal(result.error, undefined);
    assert.equal(result.observation?.primary, side);
    assert.equal(result.evidence?.sourceHost, `lab-${side}`);
    assert.equal(result.evidence?.sourceSerial, serial[side]);
    assert.equal(result.evidence?.hasBoundedInterfaceTable, true);
    assert.equal(result.evidence?.hasBothLanTables, true);
    assert.deepEqual(result.evidence?.switches, [{ name: "lan", type: "hardware", members: ["port3", "port5"] }]);
    assert.deepEqual(result.evidence?.fortilink, ["x1", "x2"]);
    assert.deepEqual(result.evidence?.dhcp, [{ id: "7", interface: "lan" }]);
    assert.deepEqual(result.evidence?.ntp, { listen: [], clientEgress: [], serverMode: "disable" });
  }
});

test("FGCP console reader refuses mixed, incomplete or unbound evidence as one import", () => {
  const data = full();
  for (const capture of [
    data.replace(`${prompt("a")} get system ha status`, "get system ha status"),
    data.replace(`${prompt("a")} get system status`, "get system status"),
    data.replace(`Serial-Number: ${serial.a}`, `Serial-Number: ${serial.b}`),
    data.replace(`${prompt("a")} show system dhcp server`, `${prompt("b")} show system dhcp server`),
    data.replace(`${prompt("a")} show system ntp`, "lab-a(Secondary) # show system ntp"),
    data.replace(`\n${prompt("a")} show system interface\n`, "\n# show system interface\n"),
    data.replace(`${prompt("a")} show system ntp`, "lab-a $ show system ntp"),
    data.replace(`${prompt("a")} show system ntp`, `${prompt("a")} show system admin`),
    data.replace("config system ntp", "config system interface"),
    data.replace("config system ntp\nset server-mode disable\nend", "Command fail. Return code -61"),
    data.replace("config system ntp\nset server-mode disable\nend\n", ""),
    data.replace("set server-mode disable\nend", "set server-mode disable"),
    data.replace("\nconfig system ntp\n", "\n--More--\nconfig system ntp\n"),
    data.replace("\nconfig system ntp\n", "\n\u202econfig system ntp\n"),
    data.replace(`\n${prompt("a")} show system ntp`, `\nget system status\n${prompt("a")} show system ntp`),
    data.replace(/lab-a\(Primary\) #$/, prompt("b")),
    data.replace(/lab-a\(Primary\) #$/, "lab-a(Secondary) #"),
    data.slice(0, data.lastIndexOf(prompt("a"))),
  ]) {
    const result = readFgcpConsoleImport(capture, target);
    assert.ok(result.error);
    assert.equal(result.observation, undefined);
    assert.equal(result.evidence, undefined);
  }
});

test("a Primary capture with zero FortiLink members must complete the interface table", () => {
  const onlyInterfaces = tables("a").split(`\n${prompt("a")} show system virtual-switch`)[0]
    .replace('set member "x1" "x2"\n', '');
  const valid = `${onlyInterfaces}\n${prompt("a")}`;
  const combined = readFgcpConsoleImport(`${status()}\n${valid}`, target);
  assert.deepEqual(combined.evidence?.fortilinkObject, { members: [], active: true });
  assert.equal(combined.evidence?.hasBoundedFortilinkObject, true);

  const checkTable = (text: string) => readFortiDiscovery(text, { primaryHost: "lab-a", allowEmptyFortiLink: "bounded" });
  assert.equal(checkTable(valid).error, undefined);
  for (const truncated of [onlyInterfaces, `${onlyInterfaces}\nlab-a(Secondary) #`, `${onlyInterfaces}\nlab-a(Primary) $`]) {
    assert.ok(checkTable(truncated).error);
    assert.ok(readFgcpConsoleImport(`${status()}\n${truncated}`, target).error);
  }
});

test("FGCP console reader retains table coverage for targeted reads and outstanding interface or helper rereads", () => {
  const targeted = [
    status(), `${prompt("a")} show system interface port1`,
    "config system interface", 'edit "port1"', "set type physical", "set mode dhcp", "next", "end", prompt("a"),
  ].join("\n");
  const result = readFgcpConsoleImport(targeted, target);
  assert.ok(result.evidence);
  assert.equal(result.evidence.hasBoundedInterfaceTable, undefined);
  assert.match(fortiReplacementIssue({ sourceChanged: true, recheckTables: ["interfaces", "sessionHelpers"] }, result.evidence) ?? "",
    /show system interface, show full-configuration system session-helper/);

  const helperCapture = [
    status(), tables("a"), `${prompt("a")} ${fortiCleanupSessionHelperCommand}`,
    "config system session-helper", "edit 24", "set name sip", "set protocol 17", "set port 5060", "next", "end", prompt("a"),
  ].join("\n");
  const complete = readFgcpConsoleImport(helperCapture, target);
  assert.ok(complete.evidence);
  assert.deepEqual(complete.evidence.sessionHelpers, [{ id: "24", name: "sip", protocol: "17", port: "5060" }]);
  assert.equal(fortiReplacementIssue({ sourceChanged: true, recheckTables: ["interfaces", "sessionHelpers"] }, complete.evidence), undefined);
});

test("FGCP console import checks hardware revision before it accepts any table and bounds the pasted text", () => {
  const branch = { ...target, model: "FG-91G", hardwareRevision: "Rev2" };
  const transcript = full()
    .replaceAll("FortiGate-1800F", "FortiGate-91G")
    .replaceAll("ha1: physical/10000full", "port5: physical/1000auto")
    .replaceAll("ha2: physical/10000full", "port6: physical/1000full")
    .replace(`${prompt("a")} get system ha status`,
      `${prompt("a")} get hardware status\nModel name: FortiGate-91G\nHardware Board ID: 003\n${prompt("a")} get system ha status`);
  assert.equal(readFgcpConsoleImport(transcript, branch).observation?.hardwareRevision, "Rev2");
  assert.ok(readFgcpConsoleImport(transcript.replace("Board ID: 003", "Board ID: 002"), branch).error);
  assert.ok(readFgcpConsoleImport(transcript.replace(/[^\n]*get hardware status\n[^\n]*\n[^\n]*\n/, ""), branch).error);
  assert.ok(readFgcpConsoleImport(transcript + "x".repeat(fgcpConsoleMaxLength), branch).error);
  assert.ok(readFgcpConsoleImport(transcript + " ".repeat(fortiDiscoveryMaxLength), branch).error);
});
