import assert from "node:assert/strict";
import { test } from "node:test";
import { fgcpObservationCommands, fgcpObservationMaxLength, readFgcpObservation } from "../src/fgcpObservation.ts";

const [systemCommand, haCommand] = fgcpObservationCommands;
const target = { hostnameA: "lab-edge-a", hostnameB: "lab-edge-b", model: "FG-1800F",
  version: "7.6.8", build: "3744", groupName: "Lab_Edge", groupId: "42", sessionPickup: true };
const serialA = "FG180FTLAB000001";
const serialB = "FG180FTLAB000002";
const checksum = "c1 42 00 00 00 00 00 00 00 00 00 00 00 00 00 00";

// Synthetic inputs use the 1800F administration guide and newer TAC member layouts.
function output(primary: "a" | "b" = "a", neutralMembers = false) {
  const name = primary === "a" ? target.hostnameA : target.hostnameB;
  const roleSerial = primary === "a" ? serialA : serialB;
  const secondary = primary === "a" ? serialB : serialA;
  const members = neutralMembers ? ["number of member: 2",
    `${target.hostnameA}, ${serialA}, HA cluster index = 1`, `${target.hostnameB} , ${serialB}, HA cluster index = 0`]
    : [`${primary === "a" ? "Primary" : "Secondary"}     : ${target.hostnameA} , ${serialA}, HA cluster index = 1`,
      `${primary === "b" ? "Primary" : "Secondary"}    : ${target.hostnameB}, ${serialB}, HA cluster index = 0`];
  const sys = [
    "Version: FortiGate-1800F v7.6.8,build3744,260710 (GA.M)",
    "Firmware Signature: certified", `Serial-Number: ${roleSerial}`, `Hostname: ${name}`,
    "Operation Mode: NAT", "Current virtual domain: root", "Max number of virtual domains: 10",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Virtual domain configuration: disable",
    "Current HA mode: a-p, primary", "Cluster uptime: 0 days, 1 hours, 5 minutes, 3 seconds", "Release Version Information: GA",
    "Cluster state change time: 2026-11-14 18:15:10",
  ].join("\n");
  const ha = [
    "HA Health Status: OK", "Model: FortiGate-1800F", "Mode: HA A-P", `Group Name: ${target.groupName}`, `Group ID: ${target.groupId}`,
    "Cluster Uptime: 0 days 1:5:3", "Cluster state change time: 2026-11-14 18:15:10", "Primary selected using:",
    `    <2026/11/14 18:15:10> vcluster-1: ${secondary} is selected as the primary because it was the only member in the cluster.`,
    "ses_pickup: enable, ses_pickup_delay=disable", "override: disable", "Configuration Status:",
    `    ${serialA}(updated 4 seconds ago): in-sync`, `    ${serialA} chksum dump: ${checksum}`,
    `    ${serialB} (updated 1 second ago): in-sync`, `    ${serialB} chksum dump: ${checksum}`,
    "System Usage stats:", `    ${serialA}(updated 4 seconds ago):`, "        sessions=0, npu-sessions=0, memory=22%",
    "HBDEV stats:",
    `    ${serialA}(updated 4 seconds ago):`, "        ha2: physical/10000full, up, rx-bytes/packets/dropped/errors=7/6/0/0, tx=4/3/0/0",
    "        ha1: physical/10000full, up, rx-bytes/packets/dropped/errors=10/9/0/0, tx=12/11/0/0",
    `    ${serialB} (updated 1 second ago):`, "        ha1: physical/10000full, up", "        ha2: physical/10000full, up",
    "MONDEV stats:", `    ${serialA}(updated 4 seconds ago):`, "        port1: physical/00, down", "SessionSync dev stats",
    ...members,
    "number of vcluster: 1", "vcluster 1: work 169.254.0.2",
    `Primary: ${roleSerial}, HA operating index = 0`, `Secondary: ${secondary}, HA operating index = 1`,
  ].join("\n");
  return { name, sys, ha };
}

function capture(primary: "a" | "b" = "a", neutralMembers = false) {
  const { name, sys, ha } = output(primary, neutralMembers);
  const console = `${name}(Primary) #`;
  return `${console} ${systemCommand}\n${sys}\n\n${console} ${haCommand}\n${ha}\n\n${console}`;
}

test("FGCP identifies physical A or B as the current Primary across both membership formats", () => {
  for (const primary of ["a", "b"] as const) {
    for (const modern of [true, false]) {
      assert.deepEqual(readFgcpObservation(capture(primary, modern), target), { observation: { ...target, primary, serialA, serialB } });
    }
  }
});

test("FGCP accepts raw, exact echoed, legacy prompts, command shorthand and line-ending variations", () => {
  const { name, sys, ha } = output("a", true);
  for (const text of [
    `${sys}\n${ha}`,
    `${systemCommand}\n${sys}\n${haCommand}\n${ha}`,
    `${name} # get sys stat\n${sys}\n${name} # get sys ha stat\n${ha}\n${name} #`,
    `${name.toUpperCase()} (Primary) (root) # ${systemCommand}\n${sys}\n${name} (Primary) (root) # ${haCommand}\n${ha}`.replaceAll("\n", "\r\n"),
    capture().replaceAll("    ", "\t"),
    capture().replaceAll("#", "#\u00a0"),
  ]) assert.deepEqual(readFgcpObservation(text, target).observation, { ...target, primary: "a", serialA, serialB });
});

test("FGCP refuses stale peer sync and heartbeat records even when their last reported states are healthy", () => {
  assert.ok(readFgcpObservation(capture().replace("updated 4 seconds ago", "updated 301 seconds ago"), target).error);
  assert.ok(readFgcpObservation(capture().replace(/(HBDEV stats:\n *[A-Z0-9]{16}\(updated )4/, (_, prefix) => `${prefix}1791031585`), target).error);
});

test("FGCP matches exact selected model, GA version/build and group ID boundaries", () => {
  for (const groupId of ["0", "1023"]) {
    const atEdge = capture().replace("Group ID: 42", `Group ID: ${groupId}`).replaceAll("FortiGate-1800F", "FortiGate-1801F");
    const expected = { ...target, groupId, model: "FG-1801F" };
    assert.deepEqual(readFgcpObservation(atEdge, expected).observation, { ...expected, primary: "a", serialA, serialB });
  }
  for (const options of [{ groupId: "1024" }, { groupId: "-1" }, { groupId: "042" }, { build: "3652" },
    { version: "7.6.6" }, { groupName: "AnotherCluster" }, { hostnameB: target.hostnameA }, { model: "FG-1801F" }]) {
    assert.ok(readFgcpObservation(capture(), { ...target, ...options }).error);
  }
  assert.ok(readFgcpObservation(capture().replace("(GA.M)", "(INTERIM)"), target).error);
});

test("branch FGCP requires the actual copper heartbeat tuple and exact board revision", () => {
  const branchTarget = { ...target, model: "FG-91G", hardwareRevision: "Rev2" };
  const host = `${target.hostnameA}(Primary) #`;
  const hardware = [`${host} get hardware status`, "Model name: FortiGate-91G", "Hardware Board ID: 003"];
  const output = capture().replaceAll("FortiGate-1800F", "FortiGate-91G")
    .replace(`${host} ${haCommand}`, [...hardware, `${host} ${haCommand}`].join("\n"))
    .replaceAll("ha1: physical/10000full", "port5: physical/1000auto")
    .replaceAll("ha2: physical/10000full", "port6: physical/1000full");
  assert.equal(readFgcpObservation(output, branchTarget).observation?.hardwareRevision, "Rev2");
  assert.ok(readFgcpObservation(output.replace("Board ID: 003", "Board ID: 002"), branchTarget).error);
  assert.ok(readFgcpObservation(output.replace("port6: physical/1000full", "port4: physical/1000full"), branchTarget).error);
  assert.ok(readFgcpObservation(output.replace("port5: physical/1000auto", "port5: physical/100full"), branchTarget).error);
  assert.ok(readFgcpObservation(output.replace(hardware.join("\n") + "\n", ""), branchTarget).error);
});

test("200G accepts dedicated HA and multigig heartbeat but rejects speeds outside its hardware profile", () => {
  const target200G = { ...target, model: "FG-200G" };
  const output = capture().replaceAll("FortiGate-1800F", "FortiGate-200G")
    .replaceAll("ha1: physical/10000full", "ha: physical/1000full")
    .replaceAll("ha2: physical/10000full", "port16: physical/5000auto");
  assert.ok(readFgcpObservation(output, target200G).observation);
  assert.ok(readFgcpObservation(output.replace("ha: physical/1000full", "ha: physical/2500full"), target200G).error);
});

test("FGCP matches explicit session pickup intent and disabled override in the HA header", () => {
  const enabled = "ses_pickup: enable, ses_pickup_delay=disable";
  const disabled = capture().replace(enabled, "ses_pickup: disable");
  assert.deepEqual(readFgcpObservation(disabled, { ...target, sessionPickup: false }).observation,
    { ...target, sessionPickup: false, primary: "a", serialA, serialB });
  assert.match(readFgcpObservation(disabled, target).error ?? "", /ses_pickup/);
  assert.match(readFgcpObservation(capture(), { ...target, sessionPickup: false }).error ?? "", /ses_pickup/);
  for (const text of [
    capture().replace(enabled, ""), capture().replace(enabled, `${enabled}\nses_pickup: disable`),
    capture().replace(enabled, "").replace("MONDEV stats:", `MONDEV stats:\n${enabled}`),
  ]) assert.match(readFgcpObservation(text, target).error ?? "", /ses_pickup/);
  for (const text of [
    capture().replace("override: disable", "override: enable"), capture().replace("override: disable", ""),
    capture().replace("override: disable", "override: disable\noverride: disable"),
    capture().replace("override: disable", "").replace("MONDEV stats:", "MONDEV stats:\noverride: disable"),
  ]) assert.match(readFgcpObservation(text, target).error ?? "", /override/);
});

test("FGCP requires NAT and root single VDOM data from the same local Primary console", () => {
  for (const [from, to] of [
    ["Current HA mode: a-p, primary", "Current HA mode: a-p, secondary"],
    ["Current HA mode: a-p, primary", "Current HA mode: standalone"],
    ["Operation Mode: NAT", "Operation Mode: Transparent"],
    ["Current virtual domain: root", "Current virtual domain: other"],
    ["Virtual domain configuration: disable", "Virtual domain configuration: multiple"],
    ["1 in NAT mode, 0 in TP mode", "2 in NAT mode, 0 in TP mode"],
    ["(Primary) #", "(Secondary) #"],
    [`${target.hostnameA}(Primary) # ${haCommand}`, `${target.hostnameB}(Primary) # ${haCommand}`],
    [`Serial-Number: ${serialA}`, `Serial-Number: ${serialB}`],
    [`Hostname: ${target.hostnameA}`, `Hostname: ${target.hostnameB}`],
    ["vcluster 1: work", "vcluster 1: standby"],
    ["Cluster state change time: 2026-11-14 18:15:10", "Cluster state change time: 2026-11-14 17:22:47"],
  ]) assert.ok(readFgcpObservation(capture().replace(from, to), target).error, to);
});

test("FGCP rejects missing, extra, duplicate and contradictory members or vcluster roles", () => {
  for (const [from, to] of [
    ["number of member: 2", "number of member: 1"], ["number of member: 2", "number of member: 3"],
    [`${target.hostnameA}, ${serialA}, HA cluster index = 1`, `${target.hostnameA}, ${serialB}, HA cluster index = 1`],
    [`${target.hostnameB} , ${serialB}, HA cluster index = 0`, `${target.hostnameB} , ${serialB}, HA cluster index = 1`],
    [`${target.hostnameB} , ${serialB}, HA cluster index = 0`, `unplanned , ${serialB}, HA cluster index = 0`],
    ["number of vcluster: 1", "number of vcluster: 2"],
    [`Secondary: ${serialB}, HA operating index = 1`, `Secondary: ${serialA}, HA operating index = 1`],
    [`Primary: ${serialA}, HA operating index = 0`, `Primary: ${serialA}, HA operating index = 1`],
  ]) assert.ok(readFgcpObservation(capture("a", true).replace(from, to), target).error, to);
  const contradicted = capture().replace(`Primary     : ${target.hostnameA}`, `Secondary   : ${target.hostnameA}`);
  assert.ok(readFgcpObservation(contradicted, target).error);
});

test("FGCP requires same scope configuration synchronization and equal nonzero checksums when shown", () => {
  const withoutChecksums = capture().replace(/^ +[A-Z0-9]{16} chksum dump:.*\n/gm, "");
  assert.deepEqual(readFgcpObservation(withoutChecksums, target).observation, { ...target, primary: "a", serialA, serialB });
  for (const [from, to] of [
    ["HA Health Status: OK", "HA Health Status:\n    WARNING: heartbeat link down"],
    ["SessionSync dev stats", "SessionSync dev stats\nHA Health Status: down"],
    ["Configuration Status:", "Configuration Status:\nConfiguration Status:"],
    [`${serialB} (updated 1 second ago): in-sync`, `${serialB} (updated 1 second ago): out-of-sync`],
    [`${serialB} (updated 1 second ago): in-sync`, `${serialA} (updated 1 second ago): in-sync`],
    [`${serialB} chksum dump: ${checksum}`, `${serialB} chksum dump: ${checksum.replace("c1", "c2")}`],
    [`${serialB} chksum dump: ${checksum}`, `${serialB} chksum dump: ${"00 ".repeat(15)}00`],
    [`    ${serialB} chksum dump: ${checksum}\n`, ""],
    [`    ${serialB} (updated 1 second ago): in-sync\n`, ""],
  ]) assert.ok(readFgcpObservation(capture().replace(from, to), target).error, to);
});

test("FGCP validates both 10GbE heartbeat ports of each actual member within HBDEV stats", () => {
  for (const [from, to] of [
    ["HBDEV stats:", "HBDEV stats:\nHBDEV stats:"],
    ["ha2: physical/10000full, up", "ha2: physical/00, down"],
    ["ha2: physical/10000full, up", "ha2: physical/1000full, up"],
    ["ha2: physical/10000full, up", "ha1: physical/10000full, up"],
    [`${serialB} (updated 1 second ago):\n`, `${serialA} (updated 1 second ago):\n`],
    [`${serialB} (updated 1 second ago):\n`, `SessionSync dev stats:\n    ${serialB} (updated 1 second ago):\n`],
  ]) assert.ok(readFgcpObservation(capture().replace(from, to), target).error, to);
});

test("FGCP rejects malformed, filtered, duplicated, wrong-order and paginated command captures", () => {
  const { name, sys, ha } = output();
  const raw = capture();
  for (const text of [
    sys, ha, `${ha}\n${sys}`, `${sys}\n${sys}\n${ha}`, `${raw}\n${raw}`,
    raw.replace(systemCommand, `${systemCommand} | grep Current`), raw.replace(haCommand, `${haCommand} | grep in-sync`),
    raw.replace(haCommand, "diagnose sys ha status"), raw.replace("HBDEV stats:", "--More--\nHBDEV stats:"),
    raw.replace("HBDEV stats:", "Command fail. Return code -61\nHBDEV stats:"),
    raw.replace("HBDEV stats:", "\x1b[2KHBDEV stats:"), raw.replace("HBDEV stats:", "\u202eHBDEV stats:"),
    `${sys}\n${name} # ${haCommand}\n${ha.slice(0, ha.indexOf("number of vcluster"))}`, `${raw}\n${"A".repeat(fgcpObservationMaxLength)}`,
  ]) assert.ok(readFgcpObservation(text, target).error, text.length < 1000 ? text : text.slice(0, 60));
});
