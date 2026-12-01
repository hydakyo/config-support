import assert from "node:assert/strict";
import { test } from "node:test";
import { fgcpFortiLinkMembers, fortiLinkAggregateCommand, fortiLinkConnCommand, fortiLinkObservationMaxLength,
  readFgcpFortiLinkAggregate, readFortiLinkPair, readFortiLinkSplitAggregate, validFortiLinkSwitchId } from "../src/fortiLinkObservation.ts";

const hostname = "lab-fgt";
const factoryHostname = "FortiGate-201G";
const switchIdA = "S124FTF000000001";
const switchIdB = "S148FTF000000002";
const pair = { hostname, factoryHostname, switchIdA, switchIdB };
const observed = { switchIdA, switchIdB, switchVersion: "7.6.6", switchBuild: "1137" };
const haTarget = { hostname, switchIdA, switchIdB, haPrimary: true, switchVersion: "7.6.8", switchBuild: "1164",
  expectedManagement: { ipv4: "169.254.1.1", mask: "255.255.255.0" } } as const;

const aggregate = [
  "config system interface",
  '    edit "fortilink"',
  '        set vdom "root"',
  "        set fortilink enable",
  "        set status up",
  "        set type aggregate",
  '        set member "x1" "x2"',
  "        set switch-controller-mgmt-vlan 4094",
  "        config ipv6",
  "            set ip6-address ::/0",
  "            unset ip6-allowaccess",
  "        end",
  "    next",
  "end",
].join("\n");

const first = `${switchIdA}   v7.6.6 (1137) Authorized/Up 2 169.254.1.2 Tue Jun  2 04:38:44 2026 ${switchIdA}`;
const second = `${switchIdB}   v7.6.6 (1137) Authorized/Up 2 169.254.1.3 Tue Jun  2 14:06:11 2026 ${switchIdB}`;
const managed = [
  "Managed-devices in current vdom root:",
  "",
  "FortiLink interface : fortilink",
  "SWITCH-ID             VERSION     STATUS        FLAG  ADDRESS       JOIN-TIME          SERIAL",
  first,
  second,
  "    Flags: C=config sync, E=config sync error, 2=L2, 3=L3",
  "    Managed-Switches: 2 (UP: 2 DOWN: 0 MAX: 64)",
].join("\n");

const haAggregate = aggregate.replace('set member "x1" "x2"', `set member "${fgcpFortiLinkMembers.join('" "')}"`)
  .replace("        config ipv6", [
    "        set mode static", "        set ip 169.254.1.1 255.255.255.0", "        set allowaccess ping fabric",
    "        set fortilink-split-interface enable", "        set fortilink-neighbor-detect fortilink",
    "        set lacp-mode active", "        set min-links 1", "        set auto-auth-extension-device disable", "        config ipv6",
  ].join("\n"));
const haManaged = managed.replaceAll("v7.6.6 (1137)", "v7.6.8 (1164)");
const haStaleSummary = haManaged.replace("UP: 2 DOWN: 0", "UP: 0 DOWN: 2");

function echoAggregate(text: string, source = hostname + "(Primary) (global)") {
  return `${source} # ${fortiLinkAggregateCommand}\n${text}\n${source} #`;
}

function echoPair(text: string, source = hostname + "(Primary)") {
  return `${source} # ${fortiLinkConnCommand}\n${text}\n${source} #`;
}

test("FortiLink split accepts the full existing root aggregate with both members and unset defaults", () => {
  for (const input of [
    aggregate,
    `${fortiLinkAggregateCommand}\n${aggregate}`,
    `${hostname.toUpperCase()} # ${fortiLinkAggregateCommand}\n${aggregate.replace('"x1" "x2"', '"x2" "x1"')}\n${hostname} #`,
    `${factoryHostname} (global) # ${fortiLinkAggregateCommand}\n${aggregate}\n${factoryHostname} (global) #`.replaceAll("\n", "\r\n"),
    `${aggregate}\n${hostname} #`,
  ]) assert.deepEqual(readFortiLinkSplitAggregate(input, hostname, factoryHostname), { verified: true, splitApplied: false });
});

test("FortiLink split preflight refuses a disabled or different aggregate, nonroot, duplicate and partial output", () => {
  for (const input of [
    aggregate.replace('set vdom "root"\n', ""),
    aggregate.replace('set vdom "root"', 'set vdom "branch"'),
    aggregate.replace("set fortilink enable", "set fortilink disable"),
    aggregate.replace("set status up", "set status down"),
    aggregate.replace("set switch-controller-mgmt-vlan 4094", "set switch-controller-mgmt-vlan 333"),
    aggregate.replace("set status up", "set status up\n set allowaccess ping https"),
    aggregate.replace("set status up", "set status up\n set ip 0.0.0.0 0.0.0.0"),
    aggregate.replace("set type aggregate", "set type redundant"),
    aggregate.replace('set member "x1" "x2"', 'set member "x1"'),
    aggregate.replace('"x1" "x2"', '"x1" "x1"'),
    aggregate.replace('"x1" "x2"', '"x1" "x3"'),
    aggregate.replace('"x1" "x2"', '"x1" "x2" "x3"'),
    aggregate.replace('edit "fortilink"', 'edit "FORTILINK"'),
    aggregate.replace('set member "x1" "x2"', 'set member "x1" "x2"\n unset member'),
    aggregate.replace('set vdom "root"', 'set vdom "root"\n set vdom root'),
    aggregate.replace("    next\nend", ""),
    aggregate.replace("    next\nend", '    next\n edit "x3"\n next\nend'),
    `${aggregate}\n${aggregate}`,
    `${aggregate}\nconfig system dhcp server\nend`,
    `${aggregate}\nCommand fail. Return code -61`,
    `${aggregate}\n--More--`,
    `${hostname} # ${fortiLinkAggregateCommand} | grep -f member\n${aggregate}`,
    `${hostname} (Tenant) # ${fortiLinkAggregateCommand}\n${aggregate}`,
  ]) assert.equal(readFortiLinkSplitAggregate(input, hostname, factoryHostname).verified, undefined, input);
});

test("FortiLink marks Split applied only from complete, unambiguous controller readback", () => {
  const split = aggregate.replace("        config ipv6", [
    "        set ip 169.254.1.1 255.255.255.0", "        set allowaccess ping fabric",
    "        set fortilink-split-interface enable", "        set fortilink-neighbor-detect fortilink",
    "        set lacp-mode active", "        set min-links 1", "        set auto-auth-extension-device disable", "        config ipv6",
  ].join("\n"));
  assert.deepEqual(readFortiLinkSplitAggregate(split, hostname), { verified: true, splitApplied: true });
  for (const [before, after] of [["detect fortilink", "detect lldp"], ["mode active", "mode static"], ["links 1", "links 2"],
    ["device disable", "device enable"], ["interface enable", "interface disable"]]) {
    assert.deepEqual(readFortiLinkSplitAggregate(split.replace(before, after), hostname), { verified: true, splitApplied: false });
  }
  const multiline = aggregate.replace("        config ipv6", '        set description "Line 1\nset status down\nunset member\nLine 4"\n        config ipv6');
  assert.equal(readFortiLinkSplitAggregate(multiline, hostname).verified, true);
  assert.ok(readFortiLinkSplitAggregate(split.replace("set min-links 1", "set min-links 1\n set min-links 2"), hostname).error);
});

test("FortiLink evidence checks both echoed prompts, including factory and designed hostnames", () => {
  const readAggregate = (input: string) => readFortiLinkSplitAggregate(input, hostname, factoryHostname);
  const readPair = (input: string) => readFortiLinkPair(input, pair);
  for (const console of ["wrong-fgt", factoryHostname]) {
    const inconsistent = `${hostname} # ${fortiLinkAggregateCommand}\n${aggregate}\n${console} #`;
    assert.match(readAggregate(inconsistent).error ?? "", /hai FortiGate/);
    assert.match(readPair(`${hostname} # ${fortiLinkConnCommand}\n${managed}\n${console} #`).error ?? "", /hai FortiGate/);
    const captured = `${console} # ${fortiLinkAggregateCommand}\n${aggregate}\n${console} #`;
    assert.equal(readAggregate(captured).verified, console === factoryHostname ? true : undefined);
    const status = `${console} (root) # ${fortiLinkConnCommand}\n${managed}\n${console} (root) #`;
    assert.deepEqual(readPair(status).observation, console === factoryHostname ? observed : undefined);
  }
  assert.ok(readFortiLinkSplitAggregate(`${factoryHostname} # ${fortiLinkAggregateCommand}\n${aggregate}`, hostname).error);
  assert.ok(readFortiLinkPair(`${factoryHostname} # ${fortiLinkConnCommand}\n${managed}`, { hostname, switchIdA, switchIdB }).error);
});

test("FortiLink pairs bind exact serials by planned switch role regardless of output row order", () => {
  const expected = { observation: observed };
  assert.deepEqual(readFortiLinkPair(managed, pair), expected);
  const reversed = managed.replace(`${first}\n${second}`, `${second}\n${first}`).replaceAll("   ", "\t");
  assert.deepEqual(readFortiLinkPair(`${hostname} (root) # ${fortiLinkConnCommand}\n${reversed}\n${hostname} #`.replaceAll("\n", "\r\n"), pair), expected);
  assert.deepEqual(readFortiLinkPair(`${fortiLinkConnCommand}\n${managed.replace("ADDRESS", "ADD")}`, pair), expected);
  assert.deepEqual(readFortiLinkPair(managed.replace("    Flags: C=config sync, E=config sync error, 2=L2, 3=L3\n", ""), pair), expected);
});

test("FortiLink pair evidence binds both switches to the planned 7.6.8 release and build", () => {
  const upgrade = { switchVersion: "7.6.8", switchBuild: "1164" };
  const upgraded = managed.replaceAll("v7.6.6 (1137)", "v7.6.8 (1164)");
  const target = { ...pair, ...upgrade };
  assert.deepEqual(readFortiLinkPair(upgraded, target), { observation: { ...observed, ...upgrade } });
  assert.ok(readFortiLinkPair(upgraded, pair).error);
  assert.ok(readFortiLinkPair(upgraded.replace("v7.6.8 (1164)", "v7.6.6 (1137)"), target).error);
  assert.ok(readFortiLinkPair(upgraded.replace("v7.6.8 (1164)", "v7.6.8 (1163)"), target).error);
  assert.ok(readFortiLinkPair(upgraded, { ...target, switchBuild: "1164\n" }).error);
});

test("FortiLink pair evidence rejects incomplete and inconsistent sections or wrong switch identities", () => {
  for (const input of [
    managed.replace("current vdom root", "current vdom other"),
    managed.replace("interface : fortilink", "interface : fortilink2"),
    managed.replace("SERIAL\n", "NAME\n"),
    managed.replace(/Managed-Switches:.*$/, ""),
    managed.replace("UP: 2 DOWN: 0", "UP: 0 DOWN: 2"),
    managed.replace("MAX: 64", "MAX: 1"),
    managed.replace(first, ""),
    managed.replace(first, second),
    managed.replace(first, first.replace(switchIdA, "S124FTF000000003")),
    managed.replace(first, first.replace(switchIdA, "site-switch-a")),
    managed.replace(second, second.replaceAll(switchIdB, "S148FTF000000003")),
    managed.replace(first, `${first}\n${first.replaceAll(switchIdA, "S124FTF000000003")}`),
    `${managed}\nFortiLink interface : other`,
    `${managed}\n${managed}`,
    `${hostname} (global) # ${fortiLinkConnCommand}\n${managed}`,
    `${hostname} # ${fortiLinkConnCommand} | grep Up\n${managed}`,
    `${hostname} # ${fortiLinkConnCommand} ${switchIdA}\n${managed}`,
    `${hostname} # execute switch-controller get-sync-status all\n${managed}`,
    `${managed}\n${hostname} # execute dhcp lease-list fortilink`,
  ]) assert.equal(readFortiLinkPair(input, pair).observation, undefined, input);
});

test("FortiLink pair evidence rejects wrong releases, non-L2, unsettled status and invalid IPs", () => {
  for (const [from, to] of [
    ["v7.6.6", "v7.6.7"],
    ["(1137)", "(1138)"],
    ["Authorized/Up", "Authorized/Down"],
    ["Authorized/Up", "Unauthorized/Up"],
    ["Authorized/Up 2", "Authorized/Up 3"],
    ["Authorized/Up 2", "Authorized/Up 2E"],
    ["Authorized/Up 2", "Authorized/Up 2C"],
    ["Authorized/Up 2", "Authorized/Up 2U"],
    ["Authorized/Up 2", "Authorized/Up 2S"],
    ["Authorized/Up 2", "Authorized/Up 2D"],
    ["169.254.1.2", "0.0.0.0"],
    ["169.254.1.2", "169.254.1.3"],
    ["169.254.1.2", "169.254.1.256"],
    ["169.254.1.2", "127.0.0.1"],
    ["169.254.1.2", "224.0.0.5"],
  ]) assert.ok(readFortiLinkPair(managed.replace(from, to), pair).error, to);
});

test("FortiLink evidence rejects paginated, oversized and terminal-control output and unsafe serials", () => {
  for (const invalid of ["--More--", "\x1b[2K", "\u202e", "\u0085", "A".repeat(fortiLinkObservationMaxLength)]) {
    assert.ok(readFortiLinkSplitAggregate(`${aggregate}\n${invalid}`, hostname).error);
    assert.ok(readFortiLinkPair(`${managed}\n${invalid}`, pair).error);
  }
  assert.equal(validFortiLinkSwitchId(switchIdA), true);
  for (const invalid of [switchIdA.toLowerCase(), `${switchIdA}\n`, `${switchIdA}A`, switchIdA.slice(1), `"${switchIdA}`]) {
    assert.equal(validFortiLinkSwitchId(invalid), false);
    assert.ok(readFortiLinkPair(managed, { ...pair, switchIdA: invalid }).error);
  }
  assert.ok(readFortiLinkPair(managed, { ...pair, switchIdB: switchIdA }).error);
});

test("FGCP FortiLink aggregate is bound to the active console and reads exact members, split settings and IPv4", () => {
  const expected = { verified: true, splitApplied: true, exactMembers: true, members: [...fgcpFortiLinkMembers],
    ipv4: "169.254.1.1", mask: "255.255.255.0" };
  assert.deepEqual(readFgcpFortiLinkAggregate(echoAggregate(haAggregate), hostname), expected);
  assert.deepEqual(readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace("169.254.1.1 255.255.255.0", "169.254.1.1/24"),
    `${hostname} (Primary) (root)`).replaceAll("\n", "\r\n"), hostname), expected);
  assert.deepEqual(readFgcpFortiLinkAggregate(echoAggregate(haAggregate, hostname), hostname), expected);
  assert.deepEqual(readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace('"port25" "port26"', '"port26" "port25"')), hostname),
    { ...expected, members: [...fgcpFortiLinkMembers].reverse() });
  for (const input of [haAggregate, `# ${fortiLinkAggregateCommand}\n${haAggregate}`, echoAggregate(haAggregate, "wrong-fgt(Primary)"),
    echoAggregate(haAggregate, `${hostname}(Secondary)`), echoAggregate(haAggregate, `${hostname}(Primary) (branch)`),
    echoAggregate(haAggregate).replace(/\(Primary\) \(global\) #$/, "(Secondary) (global) #"),
    echoAggregate(haAggregate).replace(fortiLinkAggregateCommand, `${fortiLinkAggregateCommand} | grep -f member`)]) {
    assert.equal(readFgcpFortiLinkAggregate(input, hostname).verified, undefined, input);
  }
});

test("FGCP FortiLink only treats applicable hardware members, including empty existing aggregate, as reconfigurable", () => {
  const exact = 'set member "port25" "port26"';
  for (const [line, members] of [
    ['set member "port23" "port26"', ["port23", "port26"]],
    ['set member "port40"', ["port40"]], ['set member ""', []], ["unset member", []], ["", []],
  ] as const) {
    const result = readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace(exact, line)), hostname);
    assert.deepEqual(result, { verified: true, splitApplied: false, exactMembers: false, members,
      ipv4: "169.254.1.1", mask: "255.255.255.0" });
  }
  for (const line of ['set member "port25" "ha1"', 'set member "port26" "mgmt1"', 'set member "port25" "vlan1"',
    'set member "port38" "port38/1"', 'set member "port25" "port25"', `${exact}\n unset member`]) {
    assert.equal(readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace(exact, line)), hostname).verified, undefined, line);
  }
  assert.match(readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace(exact, 'set member "port37/1"')),
    hostname).error ?? "", /breakout/);
});

test("FGCP rejects incompatible aggregate config and distinguishes misapplied LACP settings", () => {
  for (const [from, to] of [["set type aggregate", "set type physical"], ["set fortilink enable", "set fortilink disable"],
    ['set vdom "root"', 'set vdom "branch"'], ["set allowaccess ping fabric", "set allowaccess ping"],
    ["set status up", "set status down"], ["set switch-controller-mgmt-vlan 4094", "set switch-controller-mgmt-vlan 200"],
    ["set mode static", "set mode dhcp"], ["set ip 169.254.1.1 255.255.255.0", ""],
    ["255.255.255.0", "255.255.253.0"], ["255.255.255.0", "255.255.255.252"], ["169.254.1.1", "169.254.1.0"],
    ["169.254.1.1", "169.254.1.255"], ["169.254.1.1", "0.0.0.0"]]) {
    assert.equal(readFgcpFortiLinkAggregate(echoAggregate(haAggregate.replace(from, to)), hostname).verified, undefined, to);
  }
  const changed = haAggregate.replace("set lacp-mode active", "set lacp-mode active\n set lacp-ha-secondary disable");
  assert.equal(readFgcpFortiLinkAggregate(echoAggregate(changed), hostname).splitApplied, false);
  assert.equal(readFgcpFortiLinkAggregate(echoAggregate(changed.replace("secondary disable", "secondary enable")), hostname).splitApplied, true);
  const unrelated = haAggregate.replace("set lacp-mode active", "").concat("\nconfig unrelated\nedit example\nset lacp-mode active\nnext\nend");
  assert.ok(readFgcpFortiLinkAggregate(echoAggregate(unrelated), hostname).error);
});

test("FGCP MCLAG reads Split and MCLAG states only with explicit secondary LACP on the verified Primary", () => {
  const withSecondary = haAggregate.replace("set lacp-mode active", "set lacp-mode active\n set lacp-ha-secondary enable");
  const mclag = withSecondary.replace("set fortilink-split-interface enable", "set fortilink-split-interface disable");
  const read = (text: string) => readFgcpFortiLinkAggregate(text, hostname, undefined, "mclag");

  assert.equal(read(echoAggregate(withSecondary)).splitApplied, true);
  assert.equal(read(echoAggregate(withSecondary)).splitEnabled, true);
  assert.equal(read(echoAggregate(haAggregate)).splitApplied, false);
  assert.equal(read(echoAggregate(haAggregate)).splitEnabled, true);
  assert.equal(read(echoAggregate(withSecondary.replace("secondary enable", "secondary disable"))).splitApplied, false);
  assert.equal(read(echoAggregate(mclag, hostname)).mclagApplied, true);
  assert.equal(read(echoAggregate(mclag, `${hostname} (root)(primary)`)).mclagApplied, true);
  assert.equal(read(echoAggregate(mclag)).splitApplied, false);
  assert.equal(read(echoAggregate(mclag)).splitEnabled, undefined);
  assert.equal(readFgcpFortiLinkAggregate(echoAggregate(mclag), hostname).mclagApplied, undefined);

  for (const [from, to] of [["set lacp-ha-secondary enable", ""], ["secondary enable", "secondary disable"],
    ["set min-links 1", "set min-links 2"], ["set lacp-mode active", "set lacp-mode passive"],
    ["set fortilink-neighbor-detect fortilink", "set fortilink-neighbor-detect lldp"],
    ["auto-auth-extension-device disable", "auto-auth-extension-device enable"],
    ['"port25" "port26"', '"port23" "port26"']]) {
    const invalid = read(echoAggregate(mclag.replace(from, to)));
    assert.equal(invalid.verified, true, to);
    assert.equal(invalid.mclagApplied, undefined, to);
    assert.equal(invalid.splitEnabled, undefined, to);
  }
  for (const input of [
    echoAggregate(mclag, `${hostname}(Secondary)`),
    echoAggregate(mclag, `${hostname}(Primary)(Primary)`),
    echoAggregate(mclag, `${hostname}(Primary)(branch)`),
    echoAggregate(mclag, "other-fgt(Primary)"),
    echoAggregate(mclag).replace(/\n[^\n]+ #$/, ""),
    echoAggregate(mclag).replace(/\(Primary\) \(global\) #$/, "(Secondary) (global) #"),
    echoAggregate(mclag).replace(/\(Primary\) \(global\) #$/, "(Primary) (root) #"),
  ]) assert.equal(read(input).verified, undefined, input);
});

test("HA FortiLink tolerates the documented stale footer only when both primary-bound switch rows are healthy", () => {
  const expected = { observation: { switchIdA, switchIdB, switchVersion: "7.6.8", switchBuild: "1164" } };
  assert.deepEqual(readFortiLinkPair(echoPair(haManaged), haTarget), expected);
  assert.deepEqual(readFortiLinkPair(echoPair(haStaleSummary, `${hostname}(Primary) (root)`), haTarget), expected);
  assert.deepEqual(readFortiLinkPair(echoPair(haStaleSummary, hostname), haTarget), expected);
  for (const input of [haStaleSummary, echoPair(haStaleSummary, `${hostname}(Secondary)`), echoPair(haStaleSummary, "other(Primary)"),
    echoPair(haStaleSummary, `${hostname}(Primary) (global)`), echoPair(haStaleSummary.replace("Authorized/Up", "Authorized/Down")),
    echoPair(haStaleSummary.replace("Authorized/Up 2", "Authorized/Up 2E")), echoPair(haStaleSummary.replace("(1164)", "(1137)")),
    echoPair(haStaleSummary.replace("UP: 0 DOWN: 2", "UP: 1 DOWN: 1")), echoPair(haStaleSummary.replace("MAX: 64", "MAX: 1")),
    echoPair(haStaleSummary).replace(/\(Primary\) #$/, "(Secondary) #")]) {
    assert.ok(readFortiLinkPair(input, haTarget).error, input);
  }
  assert.ok(readFortiLinkPair(echoPair(haStaleSummary, hostname), { ...haTarget, haPrimary: undefined }).error);
});

test("HA FortiLink checks both switch IPs against the verified aggregate subnet", () => {
  for (const invalid of ["169.254.1.0", "169.254.1.1", "169.254.1.3", "169.254.1.255", "169.254.2.2"]) {
    assert.ok(readFortiLinkPair(echoPair(haManaged.replace("169.254.1.2", invalid)), haTarget).error, invalid);
  }
  assert.ok(readFortiLinkPair(echoPair(haManaged), { ...haTarget, expectedManagement: { ...haTarget.expectedManagement,
    mask: "0.0.0.0" } }).error);
});

test("FGCP MCLAG switch-pair evidence can require both Primary prompts without changing older captures", () => {
  const target = { ...haTarget, requireClosingPrompt: true } as const;
  const expected = { observation: { switchIdA, switchIdB, switchVersion: "7.6.8", switchBuild: "1164" } };
  for (const source of [hostname, `${hostname}(Primary)`, `${hostname}(root) (Primary)`, `${hostname} (Primary)(root)`]) {
    assert.deepEqual(readFortiLinkPair(echoPair(haManaged, source), target), expected, source);
  }
  const missingClosing = echoPair(haManaged).replace(/\n[^\n]+ #$/, "");
  assert.deepEqual(readFortiLinkPair(missingClosing, haTarget), expected);
  for (const input of [missingClosing,
    echoPair(haManaged).replace(/\(Primary\) #$/, "(Secondary) #"),
    echoPair(haManaged).replace(/\n[^\n]+ #$/, "\nwrong(Primary) #"),
    echoPair(haManaged, `${hostname}(Primary)(global)`),
    echoPair(haManaged, `${hostname}(root)(root)`),
  ]) assert.ok(readFortiLinkPair(input, target).error, input);
});
