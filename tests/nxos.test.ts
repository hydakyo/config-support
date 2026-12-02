import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { nxos } from "../src/platforms/nxos.ts";

const device = nxos.devices[0];

function input(platform: Record<string, string> = {}, target = device): ProjectInput {
  return { device: { ...target, hostname: "lab-n9k-01" }, profile: "standard", baseline: {}, physical: [],
    aggregates: [], vlans: [], platform };
}

test("NX-OS expands access/trunk ranges per port before staging, capacity and LACP checks", () => {
  const design = { factoryReviewed: "yes", vlans: "20,USERS\n30,NATIVE" };
  const ports = "Ethernet1/1-4,access,20\nEthernet1/50-Ethernet1/54,trunk,20+30,30,Uplink";
  const valid = nxos.generate(input({ ...design, ports }), device);
  assert.deepEqual(valid.issues, []);
  const cli = valid.blocks[1].cli;
  assert.match(cli, /interface Ethernet1\/4\n shutdown\n switchport\n switchport mode access/);
  assert.match(cli, /interface Ethernet1\/54\n shutdown\n description Uplink\n switchport\n switchport mode trunk/);
  assert.doesNotMatch(cli, /^interface Ethernet1\/(?:5|49|55)$/m);
  const conflict = nxos.generate(input({ ...design, ports, lacp: "2,active,Ethernet1/4+Ethernet1/5,access,20" }), device);
  assert.equal(conflict.blocks.length, 1);
  const capacityVlans = Array.from({ length: 500 }, (_, index) => `${index + 2},VLAN${index + 2}`).join("\n");
  const allVlans = Array.from({ length: 500 }, (_, index) => String(index + 2)).join("+");
  const capacity = nxos.generate(input({ ...design, vlans: capacityVlans, ports: `Ethernet1/1-48,trunk,${allVlans},2` }), device);
  assert.equal(capacity.blocks.length, 1);
  assert.ok(capacity.issues.some(({ message }) => /Vượt giới hạn Rapid PVST/.test(message)));
});

test("NX-OS LACP aliases and faceplate ranges produce canonical members and enforce conflicts", () => {
  const render = (members: string, ports = "") => nxos.generate(input({
    factoryReviewed: "yes", vlans: "20,USERS", ports, lacp: "10,active," + members + ",access,20",
  }), device);
  const canonical = render("Ethernet1/1+Ethernet1/2");
  assert.equal(canonical.blocks.length, 2);
  for (const members of ["Eth1/1 + Ethernet 1/2", "1-2"]) {
    const result = render(members);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.blocks, canonical.blocks);
  }
  for (const [members, ports, message] of [
    ["1-2+Eth1/2", "", /Ethernet1\/2 bị lặp/],
    ["54-55", "", /Cổng 55 chưa hỗ trợ/],
    ["48-49", "", /cổng cùng loại/],
    ["1-2", "Ethernet1/2,access,20", /Ethernet1\/2 đã được gán/],
  ] as const) {
    const result = render(members, ports);
    assert.equal(result.blocks.length, 1);
    assert.ok(result.issues.some((issue) => issue.line === 1 && issue.path === "platform.lacp" && message.test(issue.message)));
  }
});

test("NX-OS registers exact models, releases, and model-specific port media", () => {
  const layouts = {
    "N9K-C93180YC-FX3": [54, "SFP28 · 100M/1/10/25 GbE", "QSFP28 · 10/25/40/50/100 GbE"],
    "N9K-C93108TC-FX3": [54, "BASE-T · 100M/1/10 GbE", "QSFP28 · 40/100 GbE"],
    "N9K-C93180YC-FX": [54, "SFP28 · 1/10/25 GbE", "QSFP28 · 40/100 GbE"],
    "N9K-C93180YC-EX": [54, "SFP28 · 1/10/25 GbE", "QSFP28 · 40/100 GbE"],
    "N9K-C93108TC-EX": [54, "BASE-T · 100M/1/10 GbE", "QSFP28 · 40/100 GbE"],
    "N9K-C93240YC-FX2": [60, "SFP28 · 1/10/25 GbE", "QSFP28 · 40/100 GbE"],
    "N9K-C9336C-FX2": [36, undefined, "QSFP28 · 40/100 GbE"],
  } as const;
  const releaseSlugs: Record<string, string> = { "10.3(9)M": "1039", "10.4(3)F": "1043", "10.4(8)M": "1048", "10.6(4)M": "1064M" };
  assert.deepEqual(nxos.devices.map(({ model, version }) => [model, version]), [
    ["N9K-C93180YC-FX3", "10.4(8)M"], ["N9K-C93180YC-FX3", "10.6(4)M"],
    ["N9K-C93180YC-FX3", "10.4(3)F"],
    ["N9K-C93108TC-FX3", "10.4(8)M"], ["N9K-C93108TC-FX3", "10.6(4)M"],
    ["N9K-C93180YC-FX", "10.4(8)M"], ["N9K-C93180YC-FX", "10.6(4)M"],
    ["N9K-C93180YC-EX", "10.3(9)M"],
    ["N9K-C93108TC-EX", "10.3(9)M"],
    ["N9K-C93240YC-FX2", "10.4(8)M"], ["N9K-C93240YC-FX2", "10.6(4)M"],
    ["N9K-C9336C-FX2", "10.4(8)M"], ["N9K-C9336C-FX2", "10.6(4)M"],
  ]);
  for (const target of nxos.devices) {
    const [count, downlink, uplink] = layouts[target.model as keyof typeof layouts];
    assert.equal(target.os, "NX-OS");
    assert.equal(target.build, "");
    assert.equal(target.ports.length, count);
    assert.deepEqual(target.ports.map(({ name }) => name),
      Array.from({ length: count }, (_, index) => `Ethernet1/${index + 1}`));
    const downlinks = downlink ? 48 : 0;
    assert.ok(target.ports.slice(0, downlinks).every(({ media, role }) => media === downlink && role === "Downlink"));
    assert.ok(target.ports.slice(downlinks).every(({ media, role }) => media === uplink && role === "Uplink"));
    assert.ok(target.sources.some(({ url }) => url.includes(`release-notes-${releaseSlugs[target.version]}.html`)));
  }
  const unsupported = input();
  unsupported.device.version = "10.4(5)M";
  assert.equal(nxos.generate(unsupported, device).blocks.length, 0);
  assert.equal(nxos.generate(input(), { ...device, version: "10.4(5)M" }).blocks.length, 0);
  assert.equal(nxos.generate(input(), { ...device, build: "test" }).blocks.length, 0);
  assert.equal(nxos.generate(input(), nxos.devices[1]).blocks.length, 0);
});

test("NX-OS generates new profiles with release-specific references and factory port checks", () => {
  for (const target of nxos.devices) {
    const member = Math.min(target.ports.length, 48);
    const platform = {
      vlans: "20,Users,192.0.2.1/24", lacp: `10,active,Ethernet1/1+Ethernet1/${member},access,20`,
      dns: "192.0.2.53", ntp: "198.51.100.123",
    };
    const unconfirmed = nxos.generate(input(platform, target), target);
    assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.factoryReviewed"));
    assert.equal(unconfirmed.blocks.length, 1);
    const confirmed = nxos.generate(input({ ...platform, factoryReviewed: "yes" }, target), target);
    assert.deepEqual(confirmed.issues, []);
    assert.ok(confirmed.checks.some((check) => check.includes(target.model) && check.includes(target.version)));
    const baselineDocs = confirmed.controls?.filter(({ url }) => url).map(({ url }) => url);
    assert.ok(baselineDocs?.length);
    const train = target.version.startsWith("10.3") ? "103x" : target.version.startsWith("10.4") ? "104x" : "106x";
    assert.ok(baselineDocs.every((url) => url?.includes(train)));
    const network = confirmed.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(network, /interface port-channel 10\n shutdown/);
    assert.match(network, new RegExp(`interface Ethernet1/${member}\n shutdown[^]* channel-group 10 mode active`));
    assert.match(network, new RegExp(`interface vlan 20\n shutdown\n ip address 192\\.0\\.2\\.1/24[^]*interface Ethernet1/${member}\n no shutdown`));
  }
});

test("NX-OS keeps legacy EX on its exact train and validates the larger FX2 uplink range", () => {
  for (const target of nxos.devices.filter(({ model }) => model.endsWith("-EX"))) {
    const wrongEx = { ...target, version: "10.4(8)M" };
    assert.equal(nxos.generate(input({}, wrongEx), wrongEx).blocks.length, 0);
  }

  for (const target of nxos.devices.filter(({ model }) => model === "N9K-C93240YC-FX2")) {
    const platform = { vlans: "20,Users", factoryReviewed: "yes",
      lacp: "4096,active,Ethernet1/49+Ethernet1/60,access,20" };
    const good = nxos.generate(input(platform, target), target);
    assert.deepEqual(good.issues, []);
    assert.match(good.blocks[1].cli, /interface Ethernet1\/60\n shutdown[^]*channel-group 4096 mode active/);
    assert.ok(good.checks.some((check) => check.includes("SFP-10G-T-X")));
    const bad = nxos.generate(input({ ...platform, ports: "Ethernet1/61,access,20" }, target), target);
    assert.match(bad.issues.find(({ path }) => path === "platform.ports")!.message, /Ethernet1\/1–60/);
    assert.equal(bad.blocks.length, 1);
  }

  for (const target of nxos.devices.filter(({ model }) => model === "N9K-C9336C-FX2")) {
    const platform = { vlans: "20,Users", factoryReviewed: "yes", ports: "33-36,access,20" };
    const good = nxos.generate(input(platform, target), target);
    assert.deepEqual(good.issues, []);
    assert.match(good.blocks[1].cli, /interface Ethernet1\/36\n shutdown[^]*switchport access vlan 20/);
    assert.doesNotMatch(good.blocks[1].cli, /^interface Ethernet1\/37$/m);
    const bad = nxos.generate(input({ ...platform, ports: "33-37,access,20" }, target), target);
    assert.match(bad.issues.find(({ path }) => path === "platform.ports")!.message, /Ethernet1\/1–36/);
    assert.equal(bad.blocks.length, 1);
  }
});

test("NX-OS applies model-specific SVI scale while reserving the VLAN 1 SVI", () => {
  const fx = nxos.devices.find(({ model }) => model === "N9K-C93180YC-FX")!;
  const tcEx = nxos.devices.find(({ model }) => model === "N9K-C93108TC-EX")!;
  const allQsfp = nxos.devices.find(({ model }) => model === "N9K-C9336C-FX2")!;
  const vlans = Array.from({ length: 1000 }, (_, index) =>
    `${index + 2},VLAN${index + 2},10.${Math.floor(index / 256)}.${index % 256}.1/24`);
  for (const [target, allowed] of [[device, 509], [fx, 999], [tcEx, 999], [allQsfp, 999]] as const) {
    const valid = nxos.generate(input({ factoryReviewed: "yes", vlans: vlans.slice(0, allowed).join("\n") }, target), target);
    assert.deepEqual(valid.issues, []);
    assert.equal(valid.blocks.length, 2);
    const invalid = nxos.generate(input({ factoryReviewed: "yes", vlans: vlans.slice(0, allowed + 1).join("\n") }, target), target);
    assert.match(invalid.issues.find(({ path }) => path === "platform.vlans")!.message, new RegExp(`Tối đa ${allowed} SVI`));
    assert.equal(invalid.blocks.length, 1);
  }
});

test("NX-OS baseline uses NX-OS console and VTY syntax and keeps SSH review manual", () => {
  const result = nxos.generate(input(), device);
  assert.deepEqual(result.issues, []);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].cli, [
    "configure terminal", "switchname lab-n9k-01", "no feature telnet",
    "logging logfile messages 6 size 4194304", "logging timestamp milliseconds",
    "line console", " exec-timeout 5", " exit", "line vty", " exec-timeout 5", " exit", "end", "",
  ].join("\n"));
  assert.equal(result.controls?.find(({ id }) => id === "nx-ssh")?.status, "manual");
});

test("NX-OS configures management services in the explicitly selected built-in VRF", () => {
  const services = { dns: "192.0.2.53 192.0.2.54", ntp: "198.51.100.123", timeout: "9" };
  const management = nxos.generate(input(services), device);
  assert.deepEqual(management.issues, []);
  assert.match(management.blocks[0].cli, /line vty\n exec-timeout 9\n exit/);
  assert.match(management.blocks[0].cli, /vrf context management\n ip name-server 192\.0\.2\.53 192\.0\.2\.54\n exit\nntp server 198\.51\.100\.123 use-vrf management/);
  const routing = nxos.generate(input({ ...services, vrf: "default" }), device);
  assert.match(routing.blocks[0].cli, /\nip name-server 192\.0\.2\.53 192\.0\.2\.54\nntp server 198\.51\.100\.123 use-vrf default/);
  assert.doesNotMatch(routing.blocks[0].cli, /vrf context/);
  const invalid: Record<string, string>[] = [
    { timeout: "0" }, { vrf: "other" }, { dns: "192.0.2.53\nreload" }, { ntp: "224.0.0.1" },
  ];
  for (const values of invalid) {
    const bad = nxos.generate(input(values), device);
    assert.ok(bad.issues.length);
    assert.equal(bad.blocks.length, 0);
  }
});

test("NX-OS renders VLANs, a native VLAN trunk LACP group, access and IPv4 SVI", () => {
  const result = nxos.generate(input({
    vlans: "20,Users,192.0.2.1/24\n30,Native",
    ports: "Ethernet1/3,access,20,,Desk",
    lacp: "10,active,Ethernet1/49+Ethernet1/54,trunk,30+20,30,Uplink",
    factoryReviewed: "yes",
  }), device);
  assert.deepEqual(result.issues, []);
  const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli;
  assert.equal(network, [
    "configure terminal", "vlan 20", " name Users", " exit", "vlan 30", " name Native", " exit", "feature lacp",
    "interface Ethernet1/3", " shutdown", " description Desk", " switchport", " switchport mode access",
    " switchport access vlan 20", " exit",
    "interface port-channel 10", " shutdown", " description Uplink", " switchport", " switchport mode trunk",
    " switchport trunk native vlan 30", " switchport trunk allowed vlan 20,30", " exit",
    ...["Ethernet1/49", "Ethernet1/54"].flatMap((port) => [
      `interface ${port}`, " shutdown", " switchport", " switchport mode trunk", " switchport trunk native vlan 30",
      " switchport trunk allowed vlan 20,30", " channel-group 10 mode active", " exit",
    ]),
    "feature interface-vlan", "interface vlan 20", " shutdown", " ip address 192.0.2.1/24", " exit",
    ...["vlan 20", "port-channel 10", "Ethernet1/3", "Ethernet1/49", "Ethernet1/54"].flatMap((name) =>
      [`interface ${name}`, " no shutdown", " exit"]),
    "end", "",
  ].join("\n"));
});

test("NX-OS keeps baseline separate when network design is invalid", () => {
  const invalid: Record<string, string>[] = [
    { vlans: "3968,Reserved" },
    { vlans: "20,Users\n20,Voice" },
    { vlans: "20,Users,192.0.2.1/24\n30,Voice,192.0.2.2/25" },
    { ports: "Ethernet1/1,trunk" },
    { vlans: "20,Users", ports: "Ethernet1/55,access,20" },
    { vlans: "20,Users", ports: "mgmt0,access,20" },
    { vlans: "20,Users", ports: "Ethernet1/49/1,access,20" },
    { vlans: "20,Users", ports: "Ethernet1/1,access,20,,Desk\nreload" },
    { vlans: "20,Users", lacp: "10,active,Ethernet1/1+Ethernet1/49,access,20" },
    { vlans: "20,Users", lacp: "10,active,Ethernet1/49+Ethernet1/49,access,20" },
    { vlans: "20,Users", lacp: "10,active,Ethernet1/1+Ethernet1/2,trunk,20,30" },
    { vlans: "20,Users", ports: "Ethernet1/1,access,20", lacp: "10,active,Ethernet1/1+Ethernet1/2,access,20" },
  ];
  for (const values of invalid) {
    const result = nxos.generate(input({ factoryReviewed: "yes", ...values }), device);
    assert.ok(result.issues.some(({ section }) => section === "interfaces"), JSON.stringify(values));
    assert.equal(result.blocks.length, 1);
  }
});

test("NX-OS requires confirmation of prepared ports before exporting network CLI", () => {
  const result = nxos.generate(input({ vlans: "20,Users", ports: "Ethernet1/1,access,20" }), device);
  assert.ok(result.issues.some(({ path }) => path === "platform.factoryReviewed"));
  assert.equal(result.blocks.length, 1);
});
