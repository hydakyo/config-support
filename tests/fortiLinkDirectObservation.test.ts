import assert from "node:assert/strict";
import { test } from "node:test";
import { fortiLinkAggregateCommand, fortiLinkConnCommand, readFortiLinkDirectAggregate,
  readFortiLinkDirectSwitch, readFortiLinkPair, readFortiLinkSplitAggregate } from "../src/fortiLinkObservation.ts";

const hostname = "lab-branch";
const factoryHostname = "FortiGate-60F";
const switchId = "S108FTF000000001";
const otherId = "S108FTF000000002";
const expectedManagement = { ipv4: "169.254.1.1", mask: "255.255.255.0" };
const target = { hostname, factoryHostname, switchId, switchVersion: "7.6.8", switchBuild: "1164", expectedManagement };
const row = `${switchId} v7.6.8 (1164) Authorized/Up 2 169.254.1.2 Tue Jun  2 04:38:44 2026 ${switchId}`;
const single = [
  "Managed-devices in current vdom root:",
  "FortiLink interface : fortilink",
  "SWITCH-ID   VERSION   STATUS   FLAG   ADDRESS   JOIN-TIME   SERIAL",
  row,
  "Flags: C=config sync, E=config sync error, 2=L2, 3=L3",
  "Managed-Switches: 1 (UP: 1 DOWN: 0 MAX: 24)",
].join("\n");
const direct = [
  "config system interface",
  '    edit "fortilink"',
  '        set vdom "root"',
  "        set type aggregate",
  "        set fortilink enable",
  '        set member "a" "b"',
  "        set mode static",
  "        set status up",
  "        set ip 169.254.1.1 255.255.255.0",
  "        set allowaccess ping fabric",
  "        set switch-controller-mgmt-vlan 4094",
  "        set fortilink-split-interface disable",
  "        set auto-auth-extension-device disable",
  "    next",
  "end",
].join("\n");
const read = (config = direct, port = "a", console = hostname) => readFortiLinkDirectAggregate(
  `${console} # ${fortiLinkAggregateCommand}\n${config}\n${console} #`, hostname, factoryHostname, port);

test("direct FortiLink reads static management, selected member and applied controller controls", () => {
  const expected = { verified: true, directApplied: true, hostname, ...expectedManagement };
  assert.deepEqual(read(), expected);
  assert.deepEqual(read(direct.replace("set status up", "set status up\n        set min-links 1")), expected);
  assert.deepEqual(read(direct, "b", `${factoryHostname} (root)`), { ...expected, hostname: factoryHostname.toLowerCase() });
  assert.deepEqual(read(direct.replace('"a" "b"', '"a"').replace("169.254.1.1 255.255.255.0", "169.254.1.1/24")), expected);
  assert.deepEqual(read(direct.replace("169.254.1.1 255.255.255.0", "169.254.1.1/30")), {
    ...expected, mask: "255.255.255.252",
  });
  for (const [from, to] of [
    ["set fortilink-split-interface disable", "set fortilink-split-interface enable"],
    ["set auto-auth-extension-device disable", "set auto-auth-extension-device enable"],
    ["        set auto-auth-extension-device disable\n", ""],
  ]) {
    assert.deepEqual(read(direct.replace(from, to)), { ...expected, directApplied: false });
  }
});

test("direct FortiLink rejects ambiguous, unhealthy or incorrect aggregate evidence", () => {
  for (const [from, to] of [
    ['set member "a" "b"', 'set member "b"'],
    ['set member "a" "b"', 'set member "a" "a"'],
    ["set status up", "set status down"],
    ["set status up", "set status up\n        set min-links 2"],
    ["set mode static", "set mode dhcp"],
    ["set ip 169.254.1.1 255.255.255.0", "set ip 169.254.1.1 255.255.255.254"],
    ["set ip 169.254.1.1 255.255.255.0", "set ip 169.254.1.0 255.255.255.0"],
    ["set ip 169.254.1.1 255.255.255.0", "set ip 169.254.1.1 255.255.0.255"],
    ["set allowaccess ping fabric", "set allowaccess ping"],
    ["set fortilink enable", "set fortilink disable"],
    ["set type aggregate", "set type hard-switch"],
    ["set fortilink-split-interface disable", "set fortilink-split-interface disable\n        set fortilink-split-interface enable"],
  ]) assert.ok(read(direct.replace(from, to)).error, to);
  for (const console of ["", "wrong-fgt", `${hostname}(Primary)`, `${hostname}(Secondary)`, `${hostname} (other-vdom)`]) {
    assert.ok(read(direct, "a", console).error, console);
  }
  for (const port of ["ha", "mgmt1", "a\nx2", "a/b", ""]) assert.ok(read(direct, port).error, port);
  assert.ok(readFortiLinkDirectAggregate(direct, hostname, factoryHostname, "a").error);
});

test("direct FortiLink binds the only healthy managed switch to the selected release, identity and subnet", () => {
  const echo = (result = single, console = hostname) => `${console} # ${fortiLinkConnCommand}\n${result}\n${console} #`;
  const expected = { observation: { switchId, switchVersion: "7.6.8", switchBuild: "1164" } };
  assert.deepEqual(readFortiLinkDirectSwitch(echo(), target), expected);
  assert.deepEqual(readFortiLinkDirectSwitch(echo(), { ...target, switchId: "" }), expected);
  assert.deepEqual(readFortiLinkDirectSwitch(echo(single, `${factoryHostname} (root)`).replaceAll("\n", "\r\n"), target), expected);
  const other = echo().replace(row, row.replaceAll(switchId, otherId));
  assert.ok(readFortiLinkDirectSwitch(other, target).error);
  assert.equal(readFortiLinkDirectSwitch(other, { ...target, switchId: "" }).observation?.switchId, otherId);
  for (const invalid of [
    single, echo(single, `${hostname}(Primary)`), echo(single, `${hostname}(Secondary)`),
    echo(single, `${hostname}(global)`), echo(single, "wrong-fgt"),
    echo().replace(fortiLinkConnCommand, `${fortiLinkConnCommand} ${switchId}`),
    echo().replace("v7.6.8 (1164)", "v7.6.6 (1137)"),
    echo().replace("Authorized/Up 2", "Authorized/Down 2"),
    echo().replace("Authorized/Up 2", "Authorized/Up 2E"),
    echo().replace("Authorized/Up 2", "Authorized/Up 3"),
    echo().replace(row, row.replace(switchId, otherId)),
    echo().replace(row, `${row}\n${row.replaceAll(switchId, otherId)}`),
    echo().replace("UP: 1 DOWN: 0", "UP: 0 DOWN: 1"),
    echo().replace("FortiLink interface : fortilink", "FortiLink interface : other"),
    ...["169.254.1.0", "169.254.1.1", "169.254.1.255", "169.254.2.2"].map((ip) => echo().replace("169.254.1.2", ip)),
  ]) {
    assert.ok(readFortiLinkDirectSwitch(invalid, target).error, invalid);
    assert.ok(readFortiLinkDirectSwitch(invalid, { ...target, switchId: "" }).error, invalid);
  }
});

test("standalone split checks selected model members and retains the management subnet to bind both switch rows", () => {
  const split = direct.replace("set fortilink-split-interface disable", [
    "set fortilink-split-interface enable",
    "        set fortilink-neighbor-detect fortilink",
    "        set lacp-mode active",
    "        set min-links 1",
  ].join("\n"));
  for (const members of [["a", "b"], ["x3", "x4"], ["x1", "x2"]] as const) {
    const config = split.replace('"a" "b"', `"${members[1]}" "${members[0]}"`);
    const echo = `${hostname} # ${fortiLinkAggregateCommand}\n${config}`;
    assert.deepEqual(readFortiLinkSplitAggregate(echo, hostname, factoryHostname, members), {
      verified: true, splitApplied: true, management: { ...expectedManagement, hostname },
    });
    assert.ok(readFortiLinkSplitAggregate(config, hostname, factoryHostname, members).error);
    assert.ok(readFortiLinkSplitAggregate(echo.replace("169.254.1.1 255.255.255.0", "169.254.1.1/30"), hostname, factoryHostname, members).error);
    assert.ok(readFortiLinkSplitAggregate(echo.replace(`"${members[0]}"`, '"port21"'), hostname, factoryHostname, members).error);
  }

  const pair = single.replace(row, `${row}\n${row.replaceAll(switchId, otherId).replace("169.254.1.2", "169.254.1.3")}`)
    .replace("Managed-Switches: 1 (UP: 1", "Managed-Switches: 2 (UP: 2");
  const echo = `${hostname} # ${fortiLinkConnCommand}\n${pair}`;
  const pairTarget = { hostname, factoryHostname, switchIdA: switchId, switchIdB: otherId,
    switchVersion: "7.6.8", switchBuild: "1164", expectedManagement };
  assert.ok(readFortiLinkPair(echo, pairTarget).observation);
  assert.ok(readFortiLinkPair(echo.replace("169.254.1.3", "169.254.2.3"), pairTarget).error);
  assert.ok(readFortiLinkPair(pair, pairTarget).error);
});
