import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fortiLinkMclagConsistencyCommand, fortiLinkMclagIclCommand, fortiLinkMclagLagCommand,
  readFortiLinkMclagConsistency, readFortiLinkMclagIcl, readFortiLinkMclagLag,
} from "../src/fortiLinkMclagObservation.ts";

const hostname = "LAB-FW1";
const a = { serial: "S424E00000000001", ports: ["port25", "port26"] } as const;
const b = { serial: "S424E00000000002", ports: ["port26", "port28"] } as const;
const target = { hostname, a, b };
const lagTarget = { hostname, members: ["x1", "x2"] } as const;
const mac = "02:ab:cd:11:22:33";
const match = { verified: true };

function transcript(command: string, rows: readonly string[]) {
  return [`${hostname} (root) # ${command}`, ...rows, `${hostname} (root) # `, ""].join("\r\n");
}

function iclRows(local: typeof a | typeof b, remote: typeof a | typeof b, ports: string) {
  return [
    `Managed Switch : ${local.serial}    0`,
    "_FlInK1_ICL0_",
    `  icl-ports  ${ports}`,
    "  egress-block-ports  22",
    `  local-serial-number  ${local.serial}`,
    `  peer-serial-number  ${remote.serial}`,
    "  Local uptime    1 days 0h:48m: 1s",
    "  Peer uptime     0 days 2h: 4m: 0s",
    `  MCLAG-STP-mac  ${mac}`,
    "  keepalive interval  1",
    "  keepalive timeout  60",
    "  dormant candidate  Peer",
    "  split-brain  Disabled",
    "",
    "Counters",
    "  received keepalive packets  36401",
    "  transmited keepalive packets  36411",
    "  received keepalive drop packets  1",
  ];
}

// The Fortinet managed diagnostic contains one root header and a section per serial.
const icl = transcript(fortiLinkMclagIclCommand, [
  "Vdom: root", "", ...iclRows(a, b, "25-26"), "", ...iclRows(b, a, "26,28"),
]);

function consistencyRows(local: typeof a | typeof b, remote: typeof a | typeof b) {
  return [
    `Managed Switch : ${local.serial}   0  Lab-Switch`,
    '  ** Comparing "switch.global.mclag-split-brain-detect" config ....OK',
    "mclag-trunk-name peer-config lacp-state stp-state local-ports remote-ports",
    "________________ ___________ __________ _________ _____________ _____________",
    "LAB-EDGE     OK    DOWN    OK   port27   port25",
    `_FlInK1_ICL0_*   OK   UP   OK   ${local.ports.join(" ")}   ${remote.ports.join(" ")}`,
  ];
}

const consistency = transcript(fortiLinkMclagConsistencyCommand, [
  "Vdom: root", "", ...consistencyRows(b, a), "", ...consistencyRows(a, b),
]);

function lagMember(name: string, index: number) {
  return [
    `member: ${name}`,
    `  index: ${index}`,
    "  link status: up",
    "  LACP state: established",
    "  LACPDUs RX/TX: 90/102",
    "  actor state: ASAIEE",
    "  actor port number/key/priority: 12 17 255",
    "  partner state: ASAIEE",
    "  partner port number/key/priority: 1 17 255",
    `  partner system: 65535 ${mac}`,
    "  aggregator ID: 1",
    "  speed/duplex: 1000 1",
    "  RX state: CURRENT 6",
    "  MUX state: COLLECTING_DISTRIBUTING 4",
  ];
}

const lag = transcript(fortiLinkMclagLagCommand, [
  "status: up", "ports: 2", "min-links: 1", "ha: master", "LACP mode: active",
  "aggregator ID: 1", "partner key: 17", `partner MAC address: ${mac}`, "",
  ...lagMember("x1", 0), "", ...lagMember("x2", 1),
]);

test("FortiLink ICL accepts reciprocal keepalives and exact native port sets", () => {
  assert.deepEqual(readFortiLinkMclagIcl(icl, target), match);
  assert.deepEqual(readFortiLinkMclagIcl(icl.replaceAll("Disabled", "Normal"), target), match);
  assert.deepEqual(readFortiLinkMclagIcl(icl.replaceAll(" (root)", ""), target), match);
  assert.deepEqual(readFortiLinkMclagIcl(icl, { hostname, a: b, b: a }), match);
});

test("FortiLink ICL rejects ambiguous console or peer state, missing keepalives and wrong ICL members", () => {
  for (const output of [
    icl.replace("Vdom: root", "Vdom: DMZ"),
    icl.replace(`peer-serial-number  ${b.serial}`, `peer-serial-number  ${a.serial}`),
    icl.replace("25-26", "25-28"),
    icl.replace("26,28", "26,26"),
    icl.replace("received keepalive packets  36401", "received keepalive packets  0"),
    icl.replace("transmited keepalive packets  36411", "received keepalive packets  36411"),
    icl.replace("0 days 2h: 4m: 0s", "0 days 0h: 0m: 0s"),
    icl.replace("split-brain  Disabled", "split-brain  Dormant"),
    icl.replace("split-brain  Disabled", "split-brain  Normal"),
    icl.replace(mac, "00:00:00:00:00:00"),
    icl.replace(mac, "02:00:00:11:22:33"),
    icl.replace("keepalive interval  1", `  peer-serial-number  ${b.serial}`),
    icl.replace("keepalive interval  1", "  peer software mismatch"),
    icl.replace(`Managed Switch : ${b.serial}`, `Managed Switch : ${a.serial}`),
    icl.replace("Counters", "Managed Switch : INVALID\r\nCounters"),
    icl.replace(`${hostname} (root) # `, "wrong-firewall (root) # "),
    icl.replace(fortiLinkMclagIclCommand, `${fortiLinkMclagIclCommand} | grep icl`),
    icl.replace("Counters", "--More--\r\nCounters"),
    icl.replace(/\r\n[^\r\n]*# \r\n$/, ""),
    icl + icl,
  ]) assert.ok(readFortiLinkMclagIcl(output, target).error, output);
});

test("FortiLink consistency accepts exact ICL members in both directions and tolerates the unplugged uplink", () => {
  assert.deepEqual(readFortiLinkMclagConsistency(consistency, target), match);
  for (const output of [
    consistency.replace("OK   UP   OK", "MISMATCH   UP   OK"),
    consistency.replace("OK   UP   OK", "OK   DOWN   OK"),
    consistency.replace("OK   UP   OK", "OK   UP   BLOCKED"),
    consistency.replace("port26 port28   port25 port26", "port26 port28   port25 port24"),
    consistency.replace("port26 port28   port25 port26", "port26   port25 port26"),
    consistency.replace("Vdom: root", "Vdom: other"),
    consistency.replace("_FlInK1_ICL0_*", "DIST-ICL*"),
    consistency.replace("LAB-EDGE", "DIST-ICL*"),
    consistency.replace("config ....OK", "config ....MISMATCH"),
  ]) assert.ok(readFortiLinkMclagConsistency(output, target).error, output);
});

test("FortiLink LAG accepts only two collecting and distributing members with the same LACP partner", () => {
  assert.deepEqual(readFortiLinkMclagLag(lag, lagTarget), match);
  for (const output of [
    lag.replace("COLLECTING_DISTRIBUTING 4", "WAITING 2"),
    lag.replace("established", "negotiating"),
    lag.replace("actor state: ASAIEE", "actor state: ASAODD"),
    lag.replace("partner state: ASAIEE", "partner state: ASAODD"),
    lag.replace("link status: up", "link status: down"),
    lag.replace("partner port number/key/priority: 1 17 255", "partner port number/key/priority: 1 18 255"),
    lag.replace(`partner system: 65535 ${mac}`, "partner system: 65535 02:00:00:04:05:06"),
    lag.replace("aggregator ID: 1", "aggregator ID: 0"),
    lag.replace("actor state: ASAIEE", "actor state: ASAIEE\r\n actor state: ASAODD"),
    lag.replace("member: x2", "member: x3"),
    lag.replace("index: 0", "index: 0\r\nmember: x1 duplicate"),
    lag.replace("LACP mode: active", "LACP mode: static"),
    lag.replace(`${hostname} (root) # `, `${hostname} (global) # `),
  ]) assert.ok(readFortiLinkMclagLag(output, lagTarget).error, output);
});

test("FGCP ICL, consistency and LACP only accept complete captures from the expected Primary console", () => {
  const cases = [
    { text: icl, read: (input: string) => readFortiLinkMclagIcl(input, { ...target, haPrimary: true }) },
    { text: consistency, read: (input: string) => readFortiLinkMclagConsistency(input, { ...target, haPrimary: true }) },
    { text: lag, read: (input: string) => readFortiLinkMclagLag(input, { ...lagTarget, haPrimary: true }) },
  ];
  for (const { text, read } of cases) {
    for (const prompt of ["", " (root)", "(Primary)", "(Primary) (root)", " (root)(primary)"]) {
      assert.deepEqual(read(text.replaceAll(" (root)", prompt)), match, prompt);
    }
    for (const invalid of [
      ...[" (Secondary)", " (Secondary)(root)", " (Primary)(branch)", " (Primary)(Primary)", " (Primary)(global)"]
        .map((prompt) => text.replaceAll(" (root)", prompt)),
      text.replaceAll(hostname, "other-fgt"),
      text.replace(/ \(root\) # \r\n$/, " (Primary) (root) # \r\n"),
      text.replace(/\r\n[^\r\n]*# \r\n$/, ""),
    ]) assert.ok(read(invalid).error, invalid);
  }
  assert.ok(readFortiLinkMclagIcl(icl.replaceAll(" (root)", "(Primary)"), target).error);
  assert.ok(readFortiLinkMclagConsistency(consistency.replaceAll(" (root)", "(Primary)"), target).error);
  assert.ok(readFortiLinkMclagLag(lag.replaceAll(" (root)", "(Primary)"), lagTarget).error);
});

test("FGCP LACP rejects an explicit secondary, duplicate HA state or disabled secondary negotiation", () => {
  const read = (input: string) => readFortiLinkMclagLag(input, { ...lagTarget, haPrimary: true });
  for (const output of [
    lag.replace("ha: master", "ha: slave"),
    lag.replace("ha: master", "ha: secondary"),
    lag.replace("ha: master", "ha: master\r\nha: primary"),
    lag.replace("ha: master", "ha: master\r\nLACP HA: disable"),
  ]) assert.ok(read(output).error, output);
  assert.deepEqual(read(lag.replace("ha: master", "ha: master\r\nLACP HA: enable")), match);
  assert.ok(read(lag.replace("ha: master\r\n", "")).error);
  assert.deepEqual(read(lag.replace("ha: master\r\n", "").replaceAll(" (root)", "(Primary) (root)")), match);
});
