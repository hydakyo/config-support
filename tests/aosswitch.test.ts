import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { aosswitch } from "../src/platforms/aosswitch.ts";

const small = aosswitch.devices[0];
const large = aosswitch.devices.find(({ model }) => model === "JL254A")!;
const platform = (values: Record<string, string> = {}, patch: Partial<ProjectInput["device"]> = {}) => aosswitch.generate({
  device: { vendor: "aruba", model: small.model, version: small.version, build: "", hostname: "lab-access-01", ...patch },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform: values,
}, small);

const getBaseline = (output: ReturnType<typeof platform>) =>
  output.blocks.find((block) => !block.file || block.file === "01-baseline.cli")?.cli;
const getNetwork = (output: ReturnType<typeof platform>) =>
  output.blocks.find((block) => block.file === "02-interfaces.cli")?.cli;

test("AOS-Switch catalog uses exact firmware branches and standalone SKU port counts", () => {
  assert.deepEqual([small.ports.length, large.ports.length], [28, 52]);
  assert.deepEqual(aosswitch.devices.map(({ model, version, ports }) => [model, version, ports.length]), [
    ["JL253A", "WC.16.11.0027", 28], ["JL253A", "WC.16.11.0024", 28],
    ["JL254A", "WC.16.11.0027", 52], ["JL254A", "WC.16.11.0024", 52],
    ["J9776A", "YA.16.11.0024", 28], ["J9779A", "YB.16.11.0024", 28],
    ["JL354A", "YC.16.11.0024", 28], ["JL355A", "YC.16.11.0024", 52],
    ["JL356A", "YC.16.11.0024", 28], ["JL357A", "YC.16.11.0024", 52],
    ["JL319A", "WC.16.11.0024", 24], ["JL321A", "WC.16.11.0024", 48],
    ["JL071A", "KB.16.11.0024", 24], ["JL072A", "KB.16.11.0024", 48],
    ["JL073A", "KB.16.11.0024", 24], ["JL074A", "KB.16.11.0024", 48],
    ["JL258A", "WC.16.11.0027", 10], ["JL255A", "WC.16.11.0027", 28], ["JL256A", "WC.16.11.0027", 52],
    ["JL261A", "WC.16.11.0027", 28], ["JL262A", "WC.16.11.0027", 52],
    ["JL320A", "WC.16.11.0027", 24], ["JL322A", "WC.16.11.0027", 48],
  ]);
  for (const device of aosswitch.devices) {
    const result = platform({}, device);
    assert.equal(result.issues.length, 0);
    assert.match(getBaseline(result) ?? "", /hostname "lab-access-01"/);
  }
  assert.equal(platform({}, { version: "WC.16.11.9999" }).blocks.length, 0);
  assert.equal(platform({}, { model: "JL724A" }).blocks.length, 0);
  assert.equal(platform({}, { model: "J9779A", version: "YA.16.11.0024" }).blocks.length, 0);
  assert.equal(platform({}, { model: "JL354A", version: "WC.16.11.0024" }).blocks.length, 0);
  assert.equal(platform({}, { hostname: 'lab"\nwrite memory' }).blocks.length, 0);
});

test("AOS-Switch profile limits Trk IDs and differentiates 2530 uplink media", () => {
  const yb = aosswitch.devices.find(({ model }) => model === "J9779A")!;
  const yc = aosswitch.devices.find(({ model }) => model === "JL354A")!;
  assert.deepEqual(yb.ports.slice(23).map(({ name, media }) => [name, media]), [
    ["24", "100 MbE RJ45 PoE+"], ["25", "1 GbE RJ45"], ["26", "1 GbE RJ45"], ["27", "1 GbE SFP"], ["28", "1 GbE SFP"],
  ]);
  assert.match(aosswitch.fieldsForDevice?.(yb).find(({ key }) => key === "lags")?.hint ?? "", /Trk 1–24/);
  const fields = { factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\n30 VOICE" };
  for (const [device, max] of [[yb, 24], [yc, 26], [small, 60]] as const) {
    const accepted = platform({ ...fields, lags: `${max} 27,28 trunk 20 30` }, device);
    assert.equal(accepted.issues.length, 0);
    assert.match(getNetwork(accepted) ?? "", new RegExp(`trunk 27,28 Trk${max} lacp\\nvlan 20 untagged Trk${max}\\nvlan 30 tagged Trk${max}`));
    assert.equal(getNetwork(platform({ ...fields, lags: `${max + 1} 27,28 trunk 20 30` }, device)), undefined);
  }
  for (const mixed of ["24,25", "26,27"]) {
    const rejected = platform({ ...fields, lags: `10 ${mixed} access 20` }, yb);
    assert.ok(rejected.issues.some(({ path }) => path === "platform.lags"));
    assert.equal(getNetwork(rejected), undefined);
    assert.ok(getBaseline(rejected));
  }
});

test("2930M only generates for numbered chassis ports and checks physical stacking", () => {
  for (const [model, port] of [["JL319A", 24], ["JL321A", 48]] as const) {
    const device = aosswitch.devices.find((entry) => entry.model === model)!;
    assert.match(device.ports.at(-1)?.media ?? "", /dual-personality/);
    const valid = platform({ factoryReviewed: "yes", lags: `10 ${port - 1},${port} access 1` }, device);
    assert.match(getNetwork(valid) ?? "", new RegExp(`trunk ${port - 1},${port} Trk10 lacp`));
    assert.ok(valid.preflight.includes("show stacking"));
    assert.ok(valid.preflight.includes("show oobm"));
    assert.ok(valid.checks.some((line) => line.includes("dual-personality")));
    for (const unavailable of [String(port + 1), "A1", "1/1", "oobm"]) {
      assert.equal(getNetwork(platform({ factoryReviewed: "yes", ports: `${unavailable} access 1` }, device)), undefined);
    }
  }
});

test("2540 PoE+ uses numbered SFP+ uplinks and checks factory ports before LACP", () => {
  for (const [model, copper] of [["JL356A", 24], ["JL357A", 48]] as const) {
    const device = aosswitch.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.map(({ name, media }) => [name, media]), Array.from({ length: copper + 4 }, (_, index) =>
      [String(index + 1), index < copper ? "1 GbE RJ45 PoE+" : "1/10 GbE SFP/SFP+"]));
    const members = `${copper + 1},${copper + 4}`;
    const input = { vlans: "20 USERS\n30 VOICE", lags: `26 ${members} trunk 20 30` };
    const pending = platform(input, device);
    assert.equal(getNetwork(pending), undefined);
    assert.ok(pending.issues.some(({ path }) => path === "platform.factoryReviewed"));
    const result = platform({ ...input, factoryReviewed: "yes" }, device);
    assert.deepEqual(result.issues, []);
    assert.match(getNetwork(result) ?? "", new RegExp(`trunk ${members} Trk26 lacp\\nvlan 20 untagged Trk26\\nvlan 30 tagged Trk26`));
    assert.ok(["show interfaces brief", "show trunks", "show lacp"].every((command) => result.preflight.includes(command)));
    for (const lags of [`27 ${members} access 20`, `26 ${copper},${copper + 1} access 20`, `26 ${copper + 4},${copper + 5} access 20`]) {
      assert.equal(getNetwork(platform({ ...input, factoryReviewed: "yes", lags }, device)), undefined);
    }
  }
});

test("2930F PoE+ profiles distinguish numbered SFP and SFP+ uplinks from copper", () => {
  for (const [model, copperCount, total, uplinkMedia] of [
    ["JL258A", 8, 10, "1/10 GbE SFP/SFP+"], ["JL255A", 24, 28, "1/10 GbE SFP/SFP+"],
    ["JL256A", 48, 52, "1/10 GbE SFP/SFP+"], ["JL261A", 24, 28, "1 GbE SFP"], ["JL262A", 48, 52, "1 GbE SFP"],
  ] as const) {
    const device = aosswitch.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.map(({ name, media }) => [name, media]), Array.from({ length: total }, (_, index) =>
      [String(index + 1), index < copperCount ? "1 GbE RJ45 PoE+" : uplinkMedia]));
    const uplinks = `${total - 1},${total}`;
    const result = platform({ factoryReviewed: "yes", lags: `60 ${uplinks} access 1` }, device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.preflight.includes("show vsf"));
    assert.match(getNetwork(result) ?? "", new RegExp(`trunk ${uplinks} Trk60 lacp`));
    for (const lags of [`61 ${uplinks} access 1`, `60 ${copperCount},${copperCount + 1} access 1`, `60 ${total},${total + 1} access 1`]) {
      assert.equal(getNetwork(platform({ factoryReviewed: "yes", lags }, device)), undefined);
    }
  }
});

test("2930M PoE+ profiles count each dual-personality connector pair once", () => {
  for (const [model, total] of [["JL320A", 24], ["JL322A", 48]] as const) {
    const device = aosswitch.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.slice(-4).map(({ name, media }) => [name, media]), Array.from({ length: 4 }, (_, index) =>
      [String(total - 3 + index), "RJ45 PoE+ hoặc SFP · dual-personality"]));
    assert.ok(device.ports.slice(0, -4).every(({ media }) => media === "1 GbE RJ45 PoE+"));
    const inputs = { factoryReviewed: "yes", lags: `60 ${total - 1},${total} access 1` };
    const result = platform(inputs, device);
    assert.deepEqual(result.issues, []);
    assert.match(getNetwork(result) ?? "", new RegExp(`trunk ${total - 1},${total} Trk60 lacp`));
    assert.ok(result.preflight.includes("show stacking"));
    assert.ok(result.checks.some((line) => line.includes("dual-personality")));
    for (const port of ["1/1", "A1", "oobm", String(total + 1)]) {
      assert.equal(getNetwork(platform({ ...inputs, ports: `${port} access 1` }, device)), undefined);
    }
  }
});

test("3810M uses fixed RJ45 port numbering and enforces its LACP limits", () => {
  for (const [model, count, poe] of [["JL071A", 24, false], ["JL072A", 48, false],
    ["JL073A", 24, true], ["JL074A", 48, true]] as const) {
    const device = aosswitch.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.map(({ name }) => name), Array.from({ length: count }, (_, index) => String(index + 1)));
    assert.ok(device.ports.every(({ media }) => media === `1 GbE RJ45${poe ? " PoE+" : ""}`));
    assert.match(aosswitch.fieldsForDevice?.(device).find(({ key }) => key === "lags")?.hint ?? "", /Trk 1–144/);
    const input = { factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\n30 VOICE", ports: `${count} access 20` };
    const valid = platform({ ...input, lags: "144 1,2,3,4,5,6,7,8 trunk 20 30" }, device);
    assert.deepEqual(valid.issues, []);
    assert.match(getNetwork(valid) ?? "", /trunk 1,2,3,4,5,6,7,8 Trk144 lacp\nvlan 20 untagged \d+\nvlan 20 untagged Trk144\nvlan 30 tagged Trk144/);
    assert.ok(["show stacking", "show modules", "show oobm"].every((command) => valid.preflight.includes(command)));
    assert.ok(valid.checks.some((line) => line.includes("stacking đã tắt")));
    for (const values of [{ lags: "145 1,2 access 20" }, { lags: "144 1,2,3,4,5,6,7,8,9 access 20" },
      ...[String(count + 1), "A1", "1/1", "oobm"].map((port) => ({ ports: `${port} access 20` }))]) {
      assert.equal(getNetwork(platform({ ...input, ...values }, device)), undefined);
    }
    assert.equal(platform({}, { ...device, version: "WC.16.11.0024" }).blocks.length, 0);
  }
});

test("AOS-Switch review baseline disables cleartext management and sets timeout without saving", () => {
  const result = platform();
  assert.deepEqual(result.issues, []);
  assert.equal(getBaseline(result), [
    "configure terminal", 'hostname "lab-access-01"', "no telnet-server", "no web-management", "console inactivity-timer 5", "end", "",
  ].join("\n"));
  assert.ok(result.preflight.every((line) => line.startsWith("show ")));
  assert.ok(result.checks.some((line) => line.includes("ZTP")));
  assert.doesNotMatch(getBaseline(result) ?? "", /write memory|copy running|password/);
});

test("AOS-Switch optionally builds NTP, DNS, syslog, STP and DHCP download controls", () => {
  const result = platform({
    dns: "192.0.2.53 198.51.100.53", ntp: "192.0.2.123", syslog: "198.51.100.11",
    syslogTransport: "tcp", dhcpDownloads: "disable", stp: "enable",
  });
  assert.deepEqual(result.issues, []);
  const baseline = getBaseline(result) ?? "";
  assert.match(baseline, /no dhcp config-file-update\nno dhcp image-file-update\nspanning-tree/);
  assert.match(baseline, /ip dns server-address priority 1 192\.0\.2\.53\nip dns server-address priority 2 198\.51\.100\.53/);
  assert.match(baseline, /timesync ntp\nntp unicast\nntp server 192\.0\.2\.123 iburst\nntp enable\nlogging 198\.51\.100\.11 tcp/);
  const variants: Record<string, string>[] = [
    { dns: "192.0.2.53\nreload" }, { ntp: "192.0.2.123 192.0.2.123" }, { syslog: "198.51.100.11" },
    { syslogTransport: "tls", syslog: "198.51.100.11" }, { timeout: "2" },
  ];
  for (const values of variants) {
    assert.equal(getBaseline(platform(values)), undefined);
  }
});

test("AOS-Switch renders VLAN IP and applies tagged/untagged membership to Trk, not its member ports", () => {
  const result = platform({
    factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\r\n30 VOICE",
    ports: "3 access 20\n27 trunk 1 30",
    lags: "10 25,26 trunk 20 30",
  });
  assert.deepEqual(result.issues, []);
  assert.equal(getNetwork(result), [
    "configure terminal",
    "vlan 20", ' name "USERS"', " ip address 192.0.2.1 255.255.255.0", " exit",
    "vlan 30", ' name "VOICE"', " exit",
    "trunk 25,26 Trk10 lacp",
    "vlan 20 untagged 3", "vlan 1 untagged 27", "vlan 20 untagged Trk10",
    "vlan 30 tagged 27", "vlan 30 tagged Trk10", "end", "",
  ].join("\n"));
});

test("AOS-Switch blocks unsafe or inconsistent network rows but keeps baseline", () => {
  const variants: Record<string, string>[] = [
    { factoryReviewed: "", ports: "1 access 20" },
    { ports: "29 access 20" }, { ports: "1/1/1 access 20" }, { ports: "1 access 500" },
    { ports: "1 trunk 20 20,30" }, { ports: "1 trunk 20 all" }, { ports: "1 trunk 20 30,30" },
    { ports: "1 access 20\n1 access 30" }, { ports: "1 access 20", lags: "1 1,2 access 20" },
    { lags: "1 1,1 access 20" }, { lags: "1 1,25 access 20" }, { lags: "1 1,2 access 20\n1 3,4 access 20" },
    { vlans: "20 USERS 192.0.2.1/24\n30 VOICE 192.0.2.2/25" }, { vlans: "20 \"X\"\nwrite memory" },
    { vlans: "20 USERS\r30 VOICE" }, { vlans: "20 USERS\n30 users" }, { vlans: "20 DEFAULT_VLAN" },
  ];
  for (const values of variants) {
    const result = platform({ factoryReviewed: "yes", vlans: "20 USERS\n30 VOICE", ...values });
    assert.ok(getBaseline(result));
    assert.equal(getNetwork(result), undefined, JSON.stringify(values));
    assert.ok(result.issues.some(({ section }) => section === "interfaces"), JSON.stringify(values));
  }
});

test("AOS-Switch leaves ports and trunk IDs available when VLAN membership is invalid", () => {
  const result = platform({
    factoryReviewed: "yes",
    vlans: "20 USERS\n30 VOICE",
    ports: "1-3 trunk 20 999\n2-4 access 20",
    lags: "10 6,7 access 999\n10 7,8 trunk 20 30",
  });
  assert.deepEqual(result.issues.map(({ path, line }) => [path, line]), [
    ["platform.ports", 1], ["platform.lags", 1],
  ]);
  assert.ok(result.issues.every(({ message }) => /VLAN đã khai báo/.test(message)));
  assert.deepEqual([...result.switching!.usedPorts], ["2", "3", "4", "7", "8"]);
  assert.deepEqual([...result.switching!.lag.groups], ["10"]);
  assert.equal(getNetwork(result), undefined);
  assert.ok(getBaseline(result));
});

test("AOS-Switch bounds each port in a range and emits tagged and untagged port lists", () => {
  const design = { vlans: "20 USERS\n30 VOICE", factoryReviewed: "yes" };
  const result = platform({ ...design, ports: "1-24 access 20\n25-28 trunk 20 30" });
  assert.deepEqual(result.issues, []);
  assert.match(getNetwork(result) ?? "", /^vlan 20 untagged 1-24\nvlan 20 untagged 25-28\nvlan 30 tagged 25-28$/m);
  assert.equal(getNetwork(platform({ ...design, ports: "28-29 access 20" })), undefined);
  assert.equal(getNetwork(platform({ ...design, ports: "Trk1-Trk2 access 20" })), undefined);
  assert.equal(getNetwork(platform({ ...design, ports: "1-8 access 20\n8-9 access 20" })), undefined);
  assert.equal(getNetwork(platform({ ...design, ports: "1-8 access 20", lags: "10 8,9 access 20" })), undefined);
  assert.equal(getNetwork(platform({ ...design, ports: "1-24 access 20", factoryReviewed: "" })), undefined);
});
