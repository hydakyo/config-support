import assert from "node:assert/strict";
import test from "node:test";
import { fortiRefcountCommands, fortiRefcountMaxLength, readFortiRefcount, type FortiRefTarget } from "../src/fortiRefcount.ts";

const prefix = "diagnose sys cmdb refcnt show";
const lan = `FGT # ${prefix} system.interface.name lan`;
const lanAddress = `FGT # ${prefix} firewall.address:name lan`;
const fortilink = `FGT # ${prefix} system.interface.name fortilink`;
const policy = "entry used in table firewall.policy:policyid '39' entry srcintf:name 'lan' (From VDOM: 'root')";

const parse = (...lines: string[]) => readFortiRefcount(lines.join("\r\n"));

test("suggests canonical read-only commands for selected FortiGate objects", () => {
  assert.deepEqual(fortiRefcountCommands(["interface/lan", "address/lan", "interface/lan", "interface/fortilink"]), [
    `${prefix} system.interface.name lan`,
    `${prefix} firewall.address:name lan`,
    `${prefix} system.interface.name fortilink`,
  ]);
});

test("reads multiple prompt-bounded reports without treating schema suggestions as references", () => {
  const result = parse(
    lan,
    policy,
    "entry used in table firewall.address:name 'lan' entry associated-interface 'lan' (From VDOM: 'root')",
    "entry used by table system.dhcp.server:id '8'",
    "may used by table firewall.policy.srcintf.name",
    "The total reference number is 3",
    lanAddress,
    "entry used by child table srcaddr:name 'lan' of table firewall.policy:policyid '41'",
    "entry used in table firewall.policy:policyid '4294967294' entry dstaddr:name 'lan' (From VDOM: 'root')",
    fortilink,
    "entry used by table system.dhcp.server:id '4294967295'",
    "entry used by child table interface:interface-name 'fortilink' of complex system.ntp:interface.interface-name",
    "fgt #",
  );
  assert.deepEqual(result, { sourceHost: "FGT", reports: {
    "interface/lan": [
      { kind: "policy", id: "39", table: "firewall.policy" },
      { kind: "address", id: "lan", table: "firewall.address" },
      { kind: "dhcp", id: "8", table: "system.dhcp.server" },
    ],
    "address/lan": [
      { kind: "policy", id: "41", table: "firewall.policy" },
      { kind: "policy", id: "4294967294", table: "firewall.policy" },
    ],
    "interface/fortilink": [
      { kind: "dhcp", id: "4294967295", table: "system.dhcp.server" },
      { kind: "ntp", id: "fortilink", table: "system.ntp" },
    ],
  } });
});

test("supports equivalent CLI object paths and exact quoted names", () => {
  const result = parse(
    `FGT (root) # ${prefix} system:interface:name "internal"`,
    "entry used by child table dstintf:name 'internal' of table firewall.policy:policyid '9'",
    "entry used by table firewall.policy:policyid '3'",
    "entry used in table firewall.address:name 'internal' entry interface 'internal' (From VDOM: 'root')",
    `FGT (root) # ${prefix} firewall.address.name 'internal'`,
    "The total reference number is 0",
    "FGT (root) #",
  );
  assert.deepEqual(result, { sourceHost: "FGT", reports: {
    "interface/internal": [
      { kind: "policy", id: "9", table: "firewall.policy" },
      { kind: "policy", id: "3", table: "firewall.policy" },
      { kind: "address", id: "internal", table: "firewall.address" },
    ],
    "address/internal": [],
  } });
});

test("keeps foreign-scope, unsupported and inconsistent references as non-actionable blockers", () => {
  const result = parse(
    `FGT (global) # ${prefix} system.interface.name lan`,
    policy,
    policy.replace("'root'", "'tenant'"),
    policy.replace(" (From VDOM: 'root')", ""),
    policy.replace("'lan'", "'internal'"),
    policy.replace("'39'", "'4294967295'"),
    "entry used in table firewall.address:name 'private-subnet' entry associated-interface 'lan' (From VDOM: 'root')",
    "entry used by child table members:seq-num '2' of complex system.sdwan:members.interface (From 'global')",
    "entry used in table router.static:seq-num '9' entry device 'lan' (From VDOM: 'root')",
    "entry used by table system.virtual-switch:name 'lan' (From 'global')",
    "FGT (global) #",
  );
  assert.deepEqual(result, { sourceHost: "FGT", reports: { "interface/lan": [
    { kind: "policy", id: "39", table: "firewall.policy" },
    ...["firewall.policy", "firewall.policy", "firewall.policy", "firewall.policy", "firewall.address", "system.sdwan",
      "router.static", "system.virtual-switch"].map((table) => ({ kind: "other", id: "", table })),
  ] } });
});

test("requires a matching closing prompt even for explicit or empty zero-reference output", () => {
  assert.deepEqual(parse(lan, "FGT #"), { sourceHost: "FGT", reports: { "interface/lan": [] } });
  assert.deepEqual(parse(lan, "The total reference number is 0", "FGT #"),
    { sourceHost: "FGT", reports: { "interface/lan": [] } });
  assert.ok("error" in parse(lan, "The total reference number is 0"));
  assert.ok("error" in parse(lan, "Other #"));
  assert.ok("error" in parse(lan, "FGT (root) #"));
  assert.ok("error" in parse(lan, policy, "FGT #", lanAddress));
});

test("rejects missing command context, filtered, failed, duplicated and incomplete evidence", () => {
  for (const sample of [
    "",
    "FGT #",
    policy,
    [lan, policy].join("\n"),
    ["Other #", lan, "FGT #"].join("\n"),
    [lan.replace("FGT #", "FGT (tenant) #"), "FGT (tenant) #"].join("\n"),
    [lanAddress.replace("FGT #", "FGT (global) #"), "FGT (global) #"].join("\n"),
    [lan.replace("FGT #", "FGT (ROOT) #"), "FGT (ROOT) #"].join("\n"),
    [lan + " | grep policy", policy, "FGT #"].join("\n"),
    [lan, "Command fail. Return code -1", "FGT #"].join("\n"),
    [lan, "--More--", policy, "FGT #"].join("\n"),
    [lan, "a wrapped line", "FGT #"].join("\n"),
    [lan, "entry used by table firewall.policy:policyid ...", "FGT #"].join("\n"),
    [lan, policy, "The total reference number is 0", "FGT #"].join("\n"),
    [lan, "The total reference number is 1", "FGT #"].join("\n"),
    [lan, "The total reference number is 0", policy, "FGT #"].join("\n"),
    [lan, policy, lan, "FGT #"].join("\n"),
    [lanAddress.replace(" lan", ""), "may used by table firewall.addrgrp.member.name", "FGT #"].join("\n"),
    [lanAddress, "may used by table firewall.addrgrp.member.name", "FGT #"].join("\n"),
    [fortilink.replace("system.interface.name", "firewall.address:name"), "FGT #"].join("\n"),
    " ".repeat(fortiRefcountMaxLength + 1),
  ]) assert.ok("error" in readFortiRefcount(sample), sample.slice(0, 180));
});

test("generates commands for unique selected physical names and excludes unsafe CLI targets", () => {
  assert.deepEqual(fortiRefcountCommands([
    "interface/x1", "interface/x1", "interface/internal6", "interface/a-1_2.3", "address/internal",
    "interface/", "interface/-x1", "interface/gi1/0/1", "interface/cổng1", "interface/abcdefghijklmnop",
    "interface/x1\nshutdown", "interface/x1\n", "interface/x1 | grep member", "interface/x1;end",
    "address/x1" as FortiRefTarget,
  ]), [
    `${prefix} system.interface.name x1`,
    `${prefix} system.interface.name internal6`,
    `${prefix} system.interface.name a-1_2.3`,
    `${prefix} firewall.address:name internal`,
  ]);
});

test("imports physical interface refcounts only for the exact allowed terminal command target", () => {
  const capture = (kind: string, name: string) => `FGT (root) # ${prefix} ${kind} ${name}\nThe total reference number is 0\nFGT (root) #`;
  const allowed: FortiRefTarget[] = ["interface/x1", "interface/X2", "interface/cổng1", "address/x1" as FortiRefTarget];
  const first = capture("system.interface.name", "x1");
  assert.ok("error" in readFortiRefcount(first));
  assert.deepEqual(readFortiRefcount(first, undefined, allowed), { sourceHost: "FGT", reports: { "interface/x1": [] } });
  assert.ok("error" in readFortiRefcount(first.replace("The total reference number is 0\n", ""), undefined, allowed));
  assert.deepEqual(readFortiRefcount(capture("system:interface:name", '"X2"'), undefined, allowed),
    { sourceHost: "FGT", reports: { "interface/X2": [] } });
  for (const bad of [capture("system.interface:name", "x2"), capture("system.interface.name", "port7"),
    capture("system.interface.name", "'cổng1'"), capture("system.interface.name", "'x1 | grep member'"),
    capture("firewall.address:name", "x1"), capture("firewall.address:name", "lan"), capture("system.interface.name", "lan")]) {
    assert.ok("error" in readFortiRefcount(bad, undefined, allowed), bad);
  }
});

test("identifies exact configured switch and aggregate membership alongside physical DHCP references", () => {
  const lines = [
    `FGT (root) # ${prefix} system.interface.name 'port7'`,
    "entry used in table system.virtual-switch:name 'lan' entry port:name 'port7' (From 'global')",
    "entry used by child table member:interface-name 'port7' of table system.switch-interface:name 'lan'",
    "entry used in table system.interface:name 'FortiLink' entry member:name 'port7' (From VDOM: 'root')",
    "entry used in table system.dhcp.server:id '8' entry interface 'port7' (From VDOM: 'root')",
    "The total reference number is 4",
    "FGT (root) #",
  ];
  assert.deepEqual(readFortiRefcount(lines.join("\n"), undefined, ["interface/port7"]), { sourceHost: "FGT", reports: {
    "interface/port7": [
      { kind: "membership", id: "lan", table: "system.virtual-switch" },
      { kind: "membership", id: "lan", table: "system.switch-interface" },
      { kind: "membership", id: "FortiLink", table: "system.interface" },
      { kind: "dhcp", id: "8", table: "system.dhcp.server" },
    ],
  } });
});

test("keeps ambiguous, mismatched and out-of-scope relationships non-actionable", () => {
  const lines = [
    `FGT (global) # ${prefix} system.interface.name x1`,
    "entry used in table system.virtual-switch:name 'lan' entry port:name 'x2' (From 'global')",
    "entry used in table system.virtual-switch:name 'lan' entry port 'x1' (From 'global')",
    "entry used in table system.virtual-switch:name 'lan' entry port:name 'x1' (From VDOM: 'tenant')",
    "entry used by table system.virtual-switch:name 'lan' (From 'global')",
    "entry used in table system.switch-interface:name 'Secret Project' entry member:interface-name 'x1' (From VDOM: 'root')",
    "entry used in table system.interface:name 'private-vlan' entry interface 'x1' (From VDOM: 'root')",
    "entry used by table system.interface:name 'private-aggregate' (From 'global')",
    "entry used by child table fail-alert-interfaces:name 'x1' of table system.interface:name 'private-aggregate'",
    "entry used by child table member:name 'x1' of table system.interface:name 'x1'",
    "entry used by child table member:name 'x1' of table firewall.addrgrp:name 'private-object' (From VDOM: 'root')",
    "The total reference number is 10",
    "FGT (global) #",
  ];
  assert.deepEqual(readFortiRefcount(lines.join("\n"), undefined, ["interface/x1"]), { sourceHost: "FGT", reports: {
    "interface/x1": ["system.virtual-switch", "system.virtual-switch", "system.virtual-switch", "system.virtual-switch",
      "system.switch-interface", "system.interface", "system.interface", "system.interface", "system.interface", "firewall.addrgrp"]
      .map((table) => ({ kind: "other", id: "", table })),
  } });
  const parentReport = parse(lan, "entry used in table system.interface:name 'fortilink' entry member:name 'lan'", "FGT #");
  assert.deepEqual(parentReport, { sourceHost: "FGT", reports: { "interface/lan": [{ kind: "other", id: "", table: "system.interface" }] } });
});

test("applies existing count and prompt validation to physical-port reports from Primary", () => {
  const open = `FW-A (Primary) # ${prefix} system.interface.name x1`;
  const close = "FW-A (Primary) #";
  const member = "entry used in table system.interface:name 'fortilink' entry member 'x1' (From 'global')";
  const capture = (...lines: string[]) => readFortiRefcount([open, ...lines].join("\n"), "FW-A", ["interface/x1"]);
  assert.deepEqual(capture(member, "The total reference number is 1", close), { sourceHost: "FW-A", reports: {
    "interface/x1": [{ kind: "membership", id: "fortilink", table: "system.interface" }],
  } });
  assert.deepEqual(capture("The total reference number is 0", close), { sourceHost: "FW-A", reports: { "interface/x1": [] } });
  for (const bad of [[close], [member], [member, "The total reference number is 0", close], ["--More--", member, close],
    [member, "FW-B (Primary) #"], [member, "FW-A (global) #"], [member, open, member, close]]) {
    assert.ok("error" in capture(...bad), bad.join("\n"));
  }
});
