import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aossStackKey, aossStackMac, aossStackObservationMaxLength, readAossStackObservation, type AossStackTarget,
} from "../src/aossStackObservation.ts";

const target: AossStackTarget = {
  model: "JL322A", version: "WC.16.11.0027",
  macs: ["020000-000100", "020000-000200"], priorities: [200, 150],
};
const capture = [
  "switch(config)# show stacking detail",
  "Stack ID         : 01000200-00000100",
  "MAC Address      : 020000-000104",
  "Stack Topology   : Ring",
  "Stack Status     : Active",
  "Split Policy     : One-Fragment-Up",
  "Uptime           : 0d 0h 46m",
  "Software Version : WC.16.11.0027",
  "Name             : Aruba-Stack-2930M",
  "Member ID        : 1",
  "Mac Address      : 020000-000100",
  "Type             : JL322A",
  "Model            : Aruba JL322A 2930M-48G-PoE+ Switch",
  "Priority         : 200",
  "Status           : Commander",
  "ROM Version      : WC.17.01.0001",
  "Serial Number    : LABSTACK01",
  "Stack Ports -",
  "   #1 : Active, Peer member 2",
  "   #2 : Active, Peer member 2",
  "Member ID        : 2",
  "Mac Address      : 020000-000200",
  "Type             : JL322A",
  "Model            : Aruba JL322A 2930M-48G-PoE+ Switch",
  "Priority         : 150",
  "Status           : Standby",
  "ROM Version      : WC.17.01.0001",
  "Serial Number    : LABSTACK02",
  "Stack Ports -",
  "   #1 : Active, Peer member 1",
  "   #2 : Active, Peer member 1",
  "switch(config)# show stacking stack-ports",
  "Member Stacking Port State    Peer Member Peer Port",
  "------ ------------- -------- ----------- ---------",
  "1      1             Up       2           2",
  "1      2             Up       2           1",
  "2      1             Up       1           2",
  "2      2             Up       1           1",
  "switch(config)#",
].join("\n");

test("2930M binds closed console output to an active two-member ring and either valid Commander", () => {
  const expected = { key: aossStackKey(target), commander: 1, serials: ["LABSTACK01", "LABSTACK02"] };
  assert.deepEqual(readAossStackObservation(capture, target), expected);
  const switchover = capture.replace(/Status +: (Commander|Standby)/g, (line, role) =>
    line.replace(role, role === "Commander" ? "Standby" : "Commander"));
  assert.deepEqual(readAossStackObservation(switchover.replaceAll("\n", "\r\n"), target), { ...expected, commander: 2 });
  assert.deepEqual(readAossStackObservation(capture.replaceAll("switch(config)#", "Switch>"), target), expected);
  assert.deepEqual(readAossStackObservation(capture.replace(
    "switch(config)# show stacking stack-ports", "switch#\nswitch(config)# show stacking stack-ports",
  ), target), expected);
});

test("2930M accepts common MAC notation but rejects zero, multicast and malformed addresses", () => {
  for (const value of ["02:00:00:00:01:00", "020000000100", "020000-000100", "02-00-00-00-01-00"]) {
    assert.equal(aossStackMac(value), target.macs[0]);
  }
  assert.equal(aossStackMac(" 02AbCd-0001ef "), "02abcd-0001ef");
  for (const value of ["", "00:00:00:00:00:00", "01:00:00:00:00:01", "ff-ff-ff-ff-ff-ff", "020000-00:0100", "0200-00-000100"]) {
    assert.equal(aossStackMac(value), undefined, value);
  }
  assert.equal(aossStackKey({
    ...target, model: "jl322a", version: "wc.16.11.0027", macs: ["02:00:00:00:01:00", "020000000200"],
  }), aossStackKey(target));
  assert.notEqual(aossStackKey({ ...target, priorities: [200, 151] }), aossStackKey(target));
});

test("2930M rejects evidence for a different target, duplicate chassis, degraded ring or split policy", () => {
  for (const [from, to] of [
    ["Software Version : WC.16.11.0027", "Software Version : WC.16.11.0024"],
    ["Type             : JL322A", "Type             : JL321A"],
    ["Stack Topology   : Ring", "Stack Topology   : Chain"],
    ["Stack Status     : Active", "Stack Status     : Fragment Active"],
    ["Stack ID         : 01000200-00000100", "Stack ID         : NO ID - will merge upon connectivity"],
    ["Split Policy     : One-Fragment-Up", "Split Policy     : All-Fragments-Up"],
    ["Priority         : 150", "Priority         : 151"],
    ["Member ID        : 2", "Member ID        : 3"],
    ["Member ID        : 2", "Member ID        : 1"],
    ["Mac Address      : 020000-000200", "Mac Address      : 020000-000100"],
    ["Mac Address      : 020000-000200", "Mac Address      : 020000-000300"],
    ["Serial Number    : LABSTACK02", "Serial Number    : labstack01"],
    ["Serial Number    : LABSTACK02", "Serial Number    : ff ff ff ff ff ff ff ff ff ff"],
    ["Status           : Standby", "Status           : Standby Booting"],
    ["Status           : Standby", "Status           : Commander"],
    ["Status           : Standby", "Status           : Standby\nStatus           : Commander"],
    ["#2 : Active, Peer member 2", "#2 : Inactive, Peer member 2"],
  ]) assert.ok("error" in readAossStackObservation(capture.replace(from, to), target), from + " → " + to);
  assert.ok("error" in readAossStackObservation(capture, { ...target, macs: [target.macs[1], target.macs[0]] }));
});

test("2930M requires the documented Stack Ports subsection on both member details", () => {
  for (const [from, to] of [
    ["Stack Ports -\n   #1 : Active, Peer member 2\n   #2 : Active, Peer member 2", ""],
    ["Stack Ports -\n   #1 : Active, Peer member 1\n   #2 : Active, Peer member 1", ""],
    ["Stack Ports -\n   #1 : Active, Peer member 2", "   #1 : Active, Peer member 2"],
    ["   #2 : Active, Peer member 1", ""],
    ["   #2 : Active, Peer member 1", "   #2 : Active, Peer member 2"],
    ["   #2 : Active, Peer member 1", "Stack Ports -\n   #2 : Active, Peer member 1"],
  ]) {
    const result = readAossStackObservation(capture.replace(from, to), target);
    assert.ok("error" in result, from + " → " + to);
    assert.match(result.error, /Stack Ports/);
  }
});

test("2930M requires all four crossed reciprocal paths and rejects incomplete or mixed captures", () => {
  for (const [from, to] of [
    ["Member Stacking Port State    Peer Member Peer Port", "Member Stacking Port State    Peer Member"],
    ["1      1             Up       2           2", "1      1             Up       2           1"],
    ["2      2             Up       1           1", "2      2             Down     0           0"],
    ["2      2             Up       1           1", "2      2             Disabled 0           0"],
    ["2      2             Up       1           1", "2      1             Up       1           2"],
    ["2      2             Up       1           1", ""],
    ["2      2             Up       1           1", "2      2 Up 1 1\n3      1 Up 1 2"],
    ["switch(config)# show stacking detail", "show stacking detail"],
    ["switch(config)# show stacking stack-ports", "foreign# show stacking stack-ports"],
    ["switch(config)# show stacking stack-ports", "switch(config)# show stacking detail"],
    ["\nswitch(config)#", "\n-- MORE --\nswitch(config)#"],
  ]) assert.ok("error" in readAossStackObservation(capture.replace(from, to), target), from + " → " + to);
  assert.ok("error" in readAossStackObservation(capture.slice(0, capture.lastIndexOf("\n")), target));
  assert.ok("error" in readAossStackObservation(capture + " ".repeat(aossStackObservationMaxLength), target));
  assert.ok("error" in readAossStackObservation(capture + "\ntrailing output", target));
  assert.ok("error" in readAossStackObservation(capture.replace(/switch\(config\)#$/, "foreign#"), target));
});
