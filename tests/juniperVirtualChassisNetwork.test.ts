import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { juniper, renderJuniperVirtualChassis } from "../src/platforms/juniper.ts";

function device(model = "EX4400-24T", version = "25.2R2-S1") {
  const entry = juniper.devices.find((candidate) => candidate.model === model && candidate.version === version);
  assert.ok(entry);
  return entry;
}

function input(target: DeviceCatalogEntry, platform: Record<string, string>): ProjectInput {
  return {
    device: { ...target, hostname: "lab-vc" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform,
  };
}

const vlans = "USERS 20 192.0.2.1/24\nVOICE 30";

test("Juniper VC combines two physical members and touches only selected factory LACP units", () => {
  for (const count of [24, 48]) {
    const target = device(`EX4400-${count}T`);
    const last = count - 1;
    const request = input(target, {
      ntp: "192.0.2.123", vlans,
      lags: `ae4 active 0:${last} GE-1/0/${last}`,
      ports: "0:0-2 + 1:0-2 access USERS\nge-1/0/3-4 trunk USERS,VOICE\nae4 trunk USERS,VOICE",
    });
    const result = renderJuniperVirtualChassis(request, target);
    assert.deepEqual(result.issues, []);
    assert.equal(result.blocks.length, 2);
    const [{ cli: baseline }, { cli: network, file }] = result.blocks;
    assert.equal(file, "02-interfaces.cli");
    assert.equal(baseline, juniper.generate(request, target).blocks[0].cli);
    assert.match(network, /^set chassis aggregated-devices ethernet device-count 5\n/);
    assert.match(network, /set interfaces irb unit 20 family inet address 192\.0\.2\.1\/24\nset vlans USERS l3-interface irb\.20/);
    assert.match(network, /^set interfaces ae4 aggregated-ether-options lacp active$/m);
    assert.deepEqual(network.split("\n").filter((line) => line.startsWith("delete")), [
      `delete interfaces ge-0/0/${last} unit 0`, `delete interfaces ge-1/0/${last} unit 0`,
    ]);
    for (const member of [0, 1]) {
      assert.ok(network.includes(`delete interfaces ge-${member}/0/${last} unit 0\nset interfaces ge-${member}/0/${last} ether-options 802.3ad ae4\n`));
      assert.ok(network.includes(`set interfaces ge-${member}/0/2 unit 0 family ethernet-switching vlan members USERS\n`));
    }
    assert.match(network, /set interfaces ge-1\/0\/4 unit 0 family ethernet-switching interface-mode trunk/);
    assert.match(network, /set interfaces ae4 unit 0 family ethernet-switching vlan members VOICE/);
    assert.doesNotMatch(`${baseline}${network}`, /^(?:commit|configure|request|delete protocols|\w+ virtual-chassis)\b/m);
    assert.ok(result.preflight.includes("show virtual-chassis vc-port"));
    assert.deepEqual(result.switching?.usedPorts, new Set([
      `ge-0/0/${last}`, `ge-1/0/${last}`,
      "ge-0/0/0", "ge-0/0/1", "ge-0/0/2", "ge-1/0/0", "ge-1/0/1", "ge-1/0/2", "ge-1/0/3", "ge-1/0/4",
    ]));
  }
});

test("Juniper VC rejects mixed-member ranges, VCPs and occupied ports on the actual source row", () => {
  const target = device();
  for (const selection of ["1:22-24", "2:0-4", "ge-0/0/3-ge-1/0/3", "vcp-255/1/0", "ge-1/1/3", "1:4+GE-1/0/4", "3-7"]) {
    const result = renderJuniperVirtualChassis(input(target, { vlans, ports: `0:7 access USERS\n\n${selection} trunk USERS,VOICE` }), target);
    assert.equal(result.blocks.length, 1, selection);
    assert.ok(result.issues.some(({ path, line, section }) => path === "platform.ports" && line === 3 && section === "interfaces"), selection);
  }
  const collision = renderJuniperVirtualChassis(input(target, {
    vlans, lags: "ae0 active 0:23+1:23", ports: "ae0 trunk USERS,VOICE\n1:23 access USERS",
  }), target);
  assert.ok(collision.issues.some(({ path, line, message }) => path === "platform.ports" && line === 2 && /ge-1\/0\/23/.test(message)));
  assert.equal(collision.blocks.length, 1);
});

test("Juniper VC enforces EX4400 AE boundaries and supports explicit ranges in groups", () => {
  const target = device("EX4400-48T");
  const good = renderJuniperVirtualChassis(input(target, {
    vlans, lags: "ae127 passive 0:16-23 + 1:16-23", ports: "ae127 access USERS",
  }), target);
  assert.deepEqual(good.issues, []);
  assert.match(good.blocks[1].cli, /^set chassis aggregated-devices ethernet device-count 128\n/);
  assert.equal(good.blocks[1].cli.match(/^delete interfaces ge-[01]\/0\/\d+ unit 0$/gm)?.length, 16);
  assert.equal(good.switching?.lag.maxMembers, 16);
  assert.equal(good.switching?.lag.maxId, 127);
  for (const lags of [
    "ae128 active 0:0 1:0",
    "ae127 active 0:0-8 1:0-7",
    "ae127 active 1:0",
    "ae127 active 0:2 1:0 0:2",
    "ae127 active 0:0 1:48",
    "ae127 active 0:0 vcp-255/1/0",
  ]) {
    const result = renderJuniperVirtualChassis(input(target, { vlans, lags: `\n${lags}`, ports: "ae127 access USERS" }), target);
    assert.ok(result.issues.some(({ path, line }) => path === "platform.lags" && line === 2), lags);
    assert.equal(result.blocks.length, 1, lags);
  }
});

test("Juniper VC validates shared baseline values and exact target without changing standalone rendering", () => {
  const target = device();
  const request = input(target, { vlans, ports: "ge-1/0/2 access USERS", factoryReviewed: "yes" });
  assert.deepEqual(renderJuniperVirtualChassis(request, target).issues, []);
  assert.ok(juniper.generate(request, target).issues.some(({ path }) => path === "platform.ports"));
  const otherModel = device("EX4400-48T");
  const differentSku = renderJuniperVirtualChassis(request, otherModel);
  assert.equal(differentSku.blocks.length, 0);
  assert.equal(differentSku.issues[0].path, "deployment.kind");
  const unsupported = { ...device("QFX5100-24Q", "21.4R3-S10"), version: "21.4R3-S9" };
  assert.equal(renderJuniperVirtualChassis(input(unsupported, { vlans }), unsupported).blocks.length, 0);
  const malformedNtp = renderJuniperVirtualChassis(input(target, { ntp: "192.0.2.20\nset system services telnet", vlans }), target);
  const validVlanOnly = renderJuniperVirtualChassis(input(target, { vlans }), target);
  assert.deepEqual(malformedNtp.blocks, validVlanOnly.blocks.filter(({ file }) => file === "02-interfaces.cli"));
  assert.ok(malformedNtp.blocks[0].cli.includes("set vlans"));
  assert.ok(malformedNtp.issues.some(({ path }) => path === "platform.ntp"));
  assert.ok(malformedNtp.controls?.every(({ status }) => status !== "emit"));
  const malformedHost = renderJuniperVirtualChassis({
    ...request, device: { ...request.device, hostname: "lab-vc\nset system services telnet" },
  }, target);
  assert.ok(malformedHost.issues.some(({ path }) => path === "device.hostname"));
  assert.equal(malformedHost.blocks.length, 0);
});

test("EX4400 VC ranges preserve native fibers and mge interface names without crossing member or speed boundaries in LACP", () => {
  const fiber = device("EX4400-48F");
  const mixedRange = renderJuniperVirtualChassis(input(fiber, {
    vlans, ports: "1:34-37 access USERS\n0:47 trunk USERS,VOICE\nae7 trunk USERS,VOICE",
    lags: "ae7 active 0:40+1:40",
  }), fiber);
  assert.deepEqual(mixedRange.issues, []);
  const network = mixedRange.blocks[1].cli;
  for (const name of ["ge-1/0/34", "ge-1/0/35", "xe-1/0/36", "xe-1/0/37", "xe-0/0/47"]) {
    assert.ok(network.includes(`set interfaces ${name} unit 0 family ethernet-switching interface-mode`));
  }
  assert.deepEqual(network.split("\n").filter((line) => line.startsWith("delete")), [
    "delete interfaces xe-0/0/40 unit 0", "delete interfaces xe-1/0/40 unit 0",
  ]);
  assert.ok(mixedRange.checks.some((line) => line.includes("xe-{member}/0/36–47") && line.includes("show interfaces media")));
  const multigig = device("EX4400-48MP");
  const mp = renderJuniperVirtualChassis(input(multigig, {
    vlans, ports: "1:0-35 access USERS\nae7 trunk USERS,VOICE", lags: "ae7 active mge-0/0/47+1:47",
  }), multigig);
  assert.deepEqual(mp.issues, []);
  assert.match(mp.blocks[1].cli, /delete interfaces mge-1\/0\/47 unit 0\nset interfaces mge-1\/0\/47 ether-options 802\.3ad ae7/);
  for (const [target, platform, path] of [
    [fiber, { lags: "ae7 active 0:35+1:36" }, "lags"],
    [multigig, { lags: "ae7 active 0:35+1:36" }, "lags"],
    [multigig, { ports: "mge-0/0/14-mge-1/0/14 access USERS" }, "ports"],
    [multigig, { ports: "1:47+mge-1/0/47 access USERS" }, "ports"],
    [multigig, { ports: "mge-0/1/0 access USERS" }, "ports"],
  ] as const) {
    const invalid = renderJuniperVirtualChassis(input(target, { vlans, ...platform }), target);
    assert.ok(invalid.issues.some((issue) => issue.path === `platform.${path}`));
    assert.equal(invalid.blocks.length, 1);
  }
});
