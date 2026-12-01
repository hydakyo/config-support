import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { cisco } from "../src/platforms/cisco.ts";

function input(platform: Record<string, string> = {}, device = cisco.devices[0]): ProjectInput {
  return { device: { ...device, hostname: "lab-c9300-01" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform };
}

test("IOS and IOS XE validate the entire access/trunk range against the selected hardware", () => {
  for (const [model, prefix] of [["C1000-24T-4X-L", "Gi"], ["C1000FE-24P-4G-L", "Fa"], ["C9300-24T", "Gi"]]) {
    const target = cisco.devices.find((entry) => entry.model === model)!;
    const design = { vlans: "20,USERS\n30,VOICE", factoryReviewed: "yes" };
    const ports = `${prefix}1/0/1-22,access,20,,Desk\n${prefix}1/0/23-24,trunk,20+30,30,Uplink`;
    const result = cisco.generate(input({ ...design, ports }, target), target);
    assert.deepEqual(result.issues, [], model);
    const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.equal([...network.matchAll(/^interface \w+1\/0\/\d+$/gm)].length, 24, model);
    assert.match(network, new RegExp(`interface ${prefix}1/0/22\\n[^]*?description Desk`));
    assert.match(network, new RegExp(`interface ${prefix}1/0/24\\n[^]*?switchport trunk allowed vlan 20,30[^]*?description Uplink`));
    assert.doesNotMatch(network, /interface .*1\/0\/25/);
    const invalidDesigns: Record<string, string>[] = [
      { ports: `${prefix}1/0/23-25,trunk,20+30,30` },
      { ports: `${ports}\n${prefix}1/0/22-23,access,20` },
      { ports, lacp: `1,active,${prefix}1/0/20+${prefix}1/0/21,access,20` },
    ];
    for (const patch of invalidDesigns) {
      const invalid = cisco.generate(input({ ...design, ...patch }, target), target);
      assert.ok(invalid.issues.some(({ section }) => section === "interfaces"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), [undefined]);
    }
    if (target.os === "IOS") {
      assert.equal(cisco.generate(input({ ...design, ports, factoryReviewed: "" }, target), target).blocks.length, 1);
    }
  }
});

test("Catalyst maps interface aliases to native names and rejects gaps and wrong port types", () => {
  const generate = (model: string, ports: string) => {
    const target = cisco.devices.find((entry) => entry.model === model)!;
    return cisco.generate(input({ vlans: "20,USERS\n30,VOICE", factoryReviewed: "yes", ports }, target), target);
  };
  const fast = generate("C1000FE-24P-4G-L", "FastEthernet 1/0/1 - Fa1/0/2+fa1/0/24,trunk,20+30,30");
  assert.deepEqual(fast.issues, []);
  assert.deepEqual([...fast.switching!.usedPorts], ["Fa1/0/1", "Fa1/0/2", "Fa1/0/24"]);
  const gigabit = generate("C1000-24T-4X-L", "g1/0/1-GigabitEthernet 1/0/2+TenGigabitEthernet 1/0/1-2,access,20");
  assert.deepEqual(gigabit.issues, []);
  assert.deepEqual([...gigabit.switching!.usedPorts], ["Gi1/0/1", "Gi1/0/2", "Te1/0/1", "Te1/0/2"]);
  const multigig = generate("C9300X-24Y", "TwentyFiveGigE 1/0/1-2,access,20");
  assert.deepEqual(multigig.issues, []);
  assert.deepEqual([...multigig.switching!.usedPorts], ["Twe1/0/1", "Twe1/0/2"]);
  const mixedBanks = generate("C9500X-60L4D", "FiftyGigabitEthernet 1/0/29-30+FourHundredGigE 1/0/31-32,trunk,20+30,30");
  assert.deepEqual(mixedBanks.issues, []);
  assert.deepEqual([...mixedBanks.switching!.usedPorts], ["Fif1/0/29", "Fif1/0/30", "Fou1/0/31", "Fou1/0/32"]);
  for (const [model, ports, missing] of [
    ["C1000FE-24P-4G-L", "Gi1/0/1-24,access,20", "Gi1/0/1"],
    ["C1000FE-24P-4G-L", "Fa1/0/23-25,access,20", "Fa1/0/25"],
    ["C9500X-60L4D", "FiftyGigabitEthernet 1/0/30-Fif1/0/35,access,20", "Fif1/0/31"],
    ["C1000-24T-4X-L", "Gi1/0/1-02,access,20", "Gi1/0/02"],
  ]) {
    const rejected = generate(model, ports);
    assert.ok(rejected.issues.some(({ path, message, line }) =>
      path === "platform.ports" && message.includes(`Cổng ${missing} chưa hỗ trợ`) && line === 1), ports);
    assert.deepEqual([...rejected.switching!.usedPorts], []);
    assert.ok(rejected.blocks.every(({ file }) => file !== "02-interfaces.cli"));
  }
});

test("Catalyst access/trunk ranges use verified faceplate numbers across native port banks", () => {
  for (const [model, range, expected] of [
    ["C1000-8T-2G-L", "9-10", ["Gi1/0/9", "Gi1/0/10"]],
    ["C1000-16P-2G-L", "17-18", ["Gi1/0/17", "Gi1/0/18"]],
    ["C1000-24T-4G-L", "25-28", ["Gi1/0/25", "Gi1/0/26", "Gi1/0/27", "Gi1/0/28"]],
    ["C1000-48FP-4G-L", "49-50", ["Gi1/0/49", "Gi1/0/50"]],
    ["C9500-24Y4C", "24-25", ["Twe1/0/24", "Hu1/0/25"]],
    ["C9500X-28C8D", "14-16", ["Hu1/0/14", "Fou1/0/15", "Fou1/0/16"]],
    ["C9500X-60L4D", "30-35", ["Fif1/0/30", "Fou1/0/31", "Fou1/0/32", "Fou1/0/33", "Fou1/0/34", "Fif1/0/35"]],
    ["C1000-24T-4X-L", "1-2", ["Gi1/0/1", "Gi1/0/2"]],
    ["C9200L-24T-4X", "1-2", ["Gi1/0/1", "Gi1/0/2"]],
  ] as const) {
    const target = cisco.devices.find((entry) => entry.model === model)!;
    const result = cisco.generate(input({ factoryReviewed: "yes", vlans: "20,USERS\n30,VOICE",
      ports: range + ",trunk,20+30,30" }, target), target);
    assert.deepEqual(result.issues, [], model);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.deepEqual([...cli.matchAll(/^interface (\S+)$/gm)].map((match) => match[1]), expected, model);
  }
});

test("Catalyst LACP uses the same names and ranges as access/trunk and checks canonical conflicts", () => {
  const target = cisco.devices.find(({ model }) => model === "C1000-24T-4G-L")!;
  const generate = (members: string, ports = "") => cisco.generate(input({
    vlans: "20,USERS", factoryReviewed: "yes", ports, lacp: "1,active," + members + ",access,20",
  }, target), target);
  const canonical = generate("Gi1/0/25+Gi1/0/26");
  assert.equal(canonical.blocks.length, 2);
  for (const members of ["25-26", "g1/0/25 + GigabitEthernet 1/0/26"]) {
    const result = generate(members);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.blocks, canonical.blocks);
  }
  for (const [members, ports, message] of [
    ["25-26+gi1/0/25", "", /Gi1\/0\/25 bị lặp/],
    ["27-29", "", /Cổng 29 chưa hỗ trợ/],
    ["24-25", "", /cổng cùng loại/],
    ["25-26", "Gi1/0/25,access,20", /Gi1\/0\/25 đã được gán/],
  ] as const) {
    const result = generate(members, ports);
    assert.equal(result.blocks.length, 1);
    assert.ok(result.issues.some((issue) => issue.line === 1 && issue.path === "platform.lacp" && message.test(issue.message)));
  }
});

test("Cisco registers exact releases and fixed port ranges for each Catalyst SKU family", () => {
  assert.deepEqual(cisco.devices.filter(({ os }) => os === "IOS XE").map(({ model, version, build, ports }) =>
    [model, version, build, ports.length, ports.at(-1)?.name]),
    [
      ...["17.15.6", "17.18.4", "17.18.5"].flatMap((version) => [
        ["C9300-24T", version, "", 24, "Gi1/0/24"],
        ["C9300-48T", version, "", 48, "Gi1/0/48"],
        ...(version === "17.18.5" ? [] : [
          ...[24, 48].flatMap((count) => [
            [`C9300L-${count}T-4G`, version, "", count + 4, "Gi1/1/4"],
            [`C9300L-${count}T-4X`, version, "", count + 4, "Te1/1/4"],
            [`C9300L-${count}P-4G`, version, "", count + 4, "Gi1/1/4"],
            [`C9300L-${count}P-4X`, version, "", count + 4, "Te1/1/4"],
          ]),
          ["C9300L-48PF-4G", version, "", 52, "Gi1/1/4"],
          ["C9300L-48PF-4X", version, "", 52, "Te1/1/4"],
          ["C9300X-12Y", version, "", 12, "Twe1/0/12"],
          ["C9300X-24Y", version, "", 24, "Twe1/0/24"],
          ["C9300X-24HX", version, "", 24, "Te1/0/24"],
          ["C9300X-48HX", version, "", 48, "Te1/0/48"],
          ["C9300X-48TX", version, "", 48, "Te1/0/48"],
        ]),
        ...(version === "17.18.5" ? [
          ["C9300L-24T-4X", version, "", 28, "Te1/1/4"],
          ["C9300L-48T-4G", version, "", 52, "Gi1/1/4"],
          ["C9300-24P", version, "", 24, "Gi1/0/24"],
          ["C9300-48P", version, "", 48, "Gi1/0/48"],
          ["C9300-48U", version, "", 48, "Gi1/0/48"],
        ] : []),
      ]),
      ...["17.15.6", "17.18.4", "17.18.5"].flatMap((version) => [
        ...[24, 48].flatMap((count) => [
          [`C9200L-${count}T-4G`, version, "", count + 4, "Gi1/1/4"],
          [`C9200L-${count}T-4X`, version, "", count + 4, "Te1/1/4"],
          [`C9200L-${count}P-4G`, version, "", count + 4, "Gi1/1/4"],
          [`C9200L-${count}P-4X`, version, "", count + 4, "Te1/1/4"],
        ]),
        ...[24, 48].flatMap((count) => [
          [`C9200-${count}T`, version, "", count, `Gi1/0/${count}`],
          [`C9200-${count}P`, version, "", count, `Gi1/0/${count}`],
        ]),
        ...(version === "17.18.5" ? [
          ["C9200CX-8P-2X2G", version, "", 12, "uplink-2-2"],
          ["C9200CX-12P-2X2G", version, "", 16, "uplink-2-2"],
        ] : []),
      ]),
      ["C9500-24Y4C", "17.18.5", "", 28, "Hu1/0/28"],
      ["C9500-48Y4C", "17.18.5", "", 52, "Hu1/0/52"],
      ["C9500X-28C8D", "17.18.5", "", 36, "Hu1/0/36"],
      ["C9500X-60L4D", "17.18.5", "", 64, "Fif1/0/64"],
    ]);
  for (const device of cisco.devices) {
    assert.ok(device.sources[0].label.includes(device.version));
    assert.deepEqual(cisco.generate(input({}, device), device).issues, []);
  }
  const unsupported = { ...cisco.devices[0], version: "17.18.3" };
  assert.equal(cisco.generate(input({}, unsupported), unsupported).blocks.length, 0);
  assert.equal(cisco.generate(input({}, unsupported), cisco.devices[0]).blocks.length, 0);
});

test("Catalyst 9200CX generates only verified PoE downlinks and uses standalone preflight", () => {
  for (const count of [8, 12]) {
    const device = cisco.devices.find(({ model }) => model === `C9200CX-${count}P-2X2G`)!;
    assert.deepEqual(device.ports.slice(count).map(({ media }) => media), ["1 Gbps RJ45", "1 Gbps RJ45", "10 Gbps SFP+", "10 Gbps SFP+"]);
    assert.ok(device.ports.slice(count).every((port) => port.cliNameVerified === false && !port.physical && !port.lacp && !port.vlan));
    assert.ok(device.ports.slice(0, count).every(({ name, media }, index) =>
      name === `Gi1/0/${index + 1}` && media.includes("PoE+")));
    const platform = { vlans: "20,Users", lacp: `48,active,Gi1/0/1+Gi1/0/${count},access,20` };
    const result = cisco.generate(input(platform, device), device);
    assert.deepEqual(result.issues, []);
    assert.match(result.blocks[1].cli, /channel-group 48 mode active/);
    assert.ok(result.preflight.includes("show interfaces status"));
    assert.ok(!result.preflight.includes("show switch"));
    assert.ok(device.sources.some(({ url }) => url.includes("b-c9200cx-hig")));
    for (const patch of [
      { lacp: platform.lacp.replace("48,", "49,") },
      { lacp: "48,active,Gi1/0/1+uplink-1-1,access,20" },
      { ports: "Te1/1/1,access,20" },
    ]) {
      const bad = cisco.generate(input({ ...platform, ...patch } as Record<string, string>, device), device);
      assert.equal(bad.blocks.length, 1);
      assert.ok(bad.issues.some(({ section }) => section === "interfaces"));
    }
  }
});

test("Catalyst 9200 and 9300 power variants retain the native copper range and family limits", () => {
  for (const [model, count, power, group] of [
    ["C9200-24P", 24, "PoE+", 48], ["C9200-48P", 48, "PoE+", 48],
    ["C9300-24P", 24, "PoE+", 128], ["C9300-48P", 48, "PoE+", 128], ["C9300-48U", 48, "UPOE", 128],
  ] as const) {
    const device = cisco.devices.find((entry) => entry.model === model)!;
    assert.ok(device.ports.every(({ name, media }, index) => name === `Gi1/0/${index + 1}` && media.endsWith(power)));
    const platform = { vlans: "20,Users", lacp: `${group},active,Gi1/0/1+Gi1/0/${count},access,20` };
    const result = cisco.generate(input(platform, device), device);
    assert.deepEqual(result.issues, []);
    assert.match(result.blocks[1].cli, new RegExp(`channel-group ${group} mode active`));
    assert.ok(result.preflight.includes("show switch"));
    const older = { ...device, version: "17.18.4" };
    assert.equal(cisco.generate(input(platform, older), older).blocks.length, model.startsWith("C9200-") ? 2 : 0);
  }
});

test("Catalyst 1000 catalogs documented Gigabit SKUs and keeps compact, SFP and SFP+ uplink names distinct", () => {
  const entries = cisco.devices.filter(({ model }) => model.startsWith("C1000-"));
  assert.deepEqual([...new Set(entries.map(({ version }) => version))], ["15.2(7)E14", "15.2(7)E13", "15.2(7)E12"]);
  assert.equal(entries.length, 69);
  for (const [model, uplinks] of [
    ["C1000-8FP-E-2G-L", ["Gi1/0/9", "Gi1/0/10"]],
    ["C1000-16P-2G-L", ["Gi1/0/17", "Gi1/0/18"]],
    ["C1000-24T-4G-L", ["Gi1/0/25", "Gi1/0/26", "Gi1/0/27", "Gi1/0/28"]],
    ["C1000-48FP-4G-L", ["Gi1/0/49", "Gi1/0/50", "Gi1/0/51", "Gi1/0/52"]],
    ["C1000-48P-4X-L", ["Te1/0/1", "Te1/0/2", "Te1/0/3", "Te1/0/4"]],
  ] as const) {
    const device = entries.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.filter(({ role }) => role === "Uplink").map(({ name }) => name), uplinks);
    const baseline = cisco.generate(input({}, device), device);
    assert.match(baseline.blocks[0].cli, /logging buffered 8192\n/);
    assert.ok(baseline.preflight.includes("show switch hstack-ports"));
  }
});

test("Catalyst 1000FE exports on Fast Ethernet downlinks and shows the four unverified uplink names only in the catalog", () => {
  const devices = cisco.devices.filter(({ model }) => model.startsWith("C1000FE-"));
  assert.deepEqual(devices.map(({ model, version }) => [model, version]),
    ["15.2(7)E14", "15.2(7)E13", "15.2(7)E12"].flatMap((version) =>
      [24, 48].flatMap((count) => ["T", "P"].map((suffix) => [`C1000FE-${count}${suffix}-4G-L`, version]))));
  for (const device of devices) {
    const count = device.model.includes("-24") ? 24 : 48;
    assert.ok(device.ports.slice(0, count).every(({ name, media, lacp }, index) =>
      name === `Fa1/0/${index + 1}` && media.includes("PoE+") === device.model.includes("P-") && lacp));
    const uplinks = device.ports.slice(count);
    assert.deepEqual(uplinks.map(({ media }) => media), ["1 Gbps RJ45/SFP combo", "1 Gbps RJ45/SFP combo", "1 Gbps SFP", "1 Gbps SFP"]);
    assert.ok(uplinks.every(({ cliNameVerified, physical, lacp }) => cliNameVerified === false && !physical && !lacp));
    const design = { vlans: "20,Users,192.0.2.1/24", ports: "Fa1/0/3,access,20", factoryReviewed: "yes",
      lacp: `6,active,Fa1/0/1+Fa1/0/${count},access,20` };
    const result = cisco.generate(input(design, device), device);
    assert.deepEqual(result.issues, []);
    assert.match(result.blocks[1].cli, /interface Fa1\/0\/1\n[\s\S]*channel-group 6 mode active/);
    assert.doesNotMatch(result.preflight.join("\n"), /hstack|show switch/);
    for (const patch of [{ factoryReviewed: "" }, { ports: "Gi1/0/1,access,20" }, { vlans: "1200,Extended" }]) {
      const bad = cisco.generate(input({ ...design, ...patch } as Record<string, string>, device), device);
      assert.equal(bad.blocks.length, 1);
      assert.ok(bad.issues.some(({ section }) => section === "interfaces"));
    }
  }
});

test("Catalyst 1000 requires a confirmed standalone switch and enforces its own LACP group and STP limits", () => {
  const device = cisco.devices.find(({ model }) => model === "C1000-24T-4X-L")!;
  const design = { vlans: "20,Users,192.0.2.1/24\n30,Native", lacp: "6,active,Te1/0/1+Te1/0/4,trunk,20+30,30" };
  const output = (overrides: Record<string, string>) => cisco.generate(input({ ...design, factoryReviewed: "yes", ...overrides }, device), device);
  const valid = output({});
  assert.deepEqual(valid.issues, []);
  assert.match(valid.blocks[1].cli, /interface Te1\/0\/4[\s\S]*channel-group 6 mode active\n[\s\S]*interface Port-channel6/);
  assert.match(valid.blocks[1].cli, /switchport trunk allowed vlan 20,30\n switchport mode trunk/);
  for (const overrides of [
    { factoryReviewed: "" },
    { lacp: design.lacp.replace("6,", "7,") },
    { lacp: design.lacp.replace("active", "auto") },
    { lacp: design.lacp.replace("Te1/0/4", "Gi1/0/25") },
    { lacp: design.lacp.replace("Te1/0/4", "Gi1/0/4") },
    { vlans: Array.from({ length: 64 }, (_, index) => `${index + 20},VLAN${index + 20}`).join("\n") },
  ] as Record<string, string>[]) {
    const invalid = output(overrides);
    assert.equal(invalid.blocks.length, 1);
    assert.ok(invalid.issues.some(({ section }) => section === "interfaces"));
  }
});

test("Cisco generates a baseline without passwords, keys or a save command", () => {
  const result = cisco.generate(input(), cisco.devices[0]);
  assert.deepEqual(result.issues, []);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].cli, [
    "configure terminal", "hostname lab-c9300-01", "no ip http server", "vtp mode off",
    "service timestamps log datetime msec show-timezone", "logging buffered 102400 informational",
    "line console 0", " exec-timeout 5 0", " exit", "line vty 0 15", " exec-timeout 5 0", " exit", "end", "",
  ].join("\n"));
  assert.equal(result.controls?.find(({ id }) => id === "cisco-ssh")?.status, "manual");
});

test("Cisco configures approved DNS, NTP and SSHv2 only when explicitly requested", () => {
  const result = cisco.generate(input({ dns: "192.0.2.1, 192.0.2.2", ntp: "198.51.100.1", ssh: "ready", timeout: "8" }), cisco.devices[0]);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[0].cli, /ip name-server 192\.0\.2\.1 192\.0\.2\.2\nntp server 198\.51\.100\.1\nip ssh version 2/);
  assert.match(result.blocks[0].cli, /line vty 0 15\n exec-timeout 8 0\n transport input ssh/);
});

test("Cisco emits VLAN definitions before ports, matching LACP members, and optional SVI", () => {
  const platform = {
    vlans: "20,Users,192.0.2.1/24\n30,Untagged",
    ports: "Gi1/0/3,access,20,,Desk",
    lacp: "10,active,Gi1/0/1+Gi1/0/2,trunk,30+20,30,Uplink",
  };
  const result = cisco.generate(input(platform), cisco.devices[0]);
  assert.deepEqual(result.issues, []);
  const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli;
  assert.equal(network, [
    "configure terminal", "vlan 20", " name Users", " exit", "vlan 30", " name Untagged", " exit",
    "interface Gi1/0/3", " switchport", " switchport mode access", " switchport access vlan 20", " switchport nonegotiate", " description Desk", " exit",
    ...["Gi1/0/1", "Gi1/0/2"].flatMap((port) => [
      `interface ${port}`, " switchport", " switchport mode trunk", " switchport trunk native vlan 30",
      " switchport trunk allowed vlan 20,30", " switchport nonegotiate", " channel-group 10 mode active", " exit",
    ]),
    "interface Port-channel10", " switchport", " switchport mode trunk", " switchport trunk native vlan 30",
    " switchport trunk allowed vlan 20,30", " description Uplink", " exit",
    "interface Vlan20", " ip address 192.0.2.1 255.255.255.0", " no shutdown", " exit", "end", "",
  ].join("\n"));
});

test("Cisco holds network output when VLAN, LACP, native tag or port membership is invalid", () => {
  for (const platform of [
    { vlans: "1003,Reserved" },
    { vlans: "20,Users,192.0.2.1/24\n21,Voice,192.0.2.2/25" },
    { vlans: "20,Users\n21,users" },
    { vlans: "20,Users", ports: "Gi1/0/25,access,20" },
    { vlans: "20,Users", ports: "Gi1/0/1,trunk" },
    { vlans: "20,Users", ports: "Gi1/0/1,trunk,20,30" },
    { vlans: "20,Users", lacp: "10,active,Gi1/0/1+Gi1/0/2,trunk" },
    { vlans: "20,Users", lacp: "10,active,Gi1/0/1+Gi1/0/1,access,20" },
    { vlans: "20,Users", ports: "Gi1/0/1,access,20", lacp: "10,active,Gi1/0/1+Gi1/0/2,access,20" },
    { vlans: "20,Users", ports: "Gi1/0/1,access,20,,Desk\nend\nreload" },
  ]) {
    const result = cisco.generate(input(platform as Record<string, string>), cisco.devices[0]);
    assert.ok(result.issues.some(({ section }) => section === "interfaces"), JSON.stringify(platform));
    assert.equal(result.blocks.length, 1);
  }
  const larger = cisco.generate(input({ vlans: "20,Users", ports: "Gi1/0/25,access,20" }, cisco.devices[1]), cisco.devices[1]);
  assert.deepEqual(larger.issues, []);
  assert.match(larger.blocks.find(({ file }) => file === "02-interfaces.cli")!.cli, /interface Gi1\/0\/25/);
});

test("Cisco rejects invalid hostname and management fields", () => {
  const unsafe = input({ dns: "192.0.2.1\nreload", ntp: "224.0.0.1", ssh: "force", timeout: "0" });
  unsafe.device.hostname = "9invalid";
  const result = cisco.generate(unsafe, cisco.devices[0]);
  assert.equal(result.blocks.length, 0);
  assert.equal(result.issues.length, 5);
});

test("Catalyst 9200L accepts fixed SFP uplinks and applies its distinct EtherChannel and STP limits", () => {
  const device = cisco.devices.find(({ model }) => model === "C9200L-24T-4G")!;
  const data = {
    vlans: "20,Users\n30,Native",
    lacp: "48,active,Gi1/1/1+Gi1/1/4,trunk,20+30,30",
  };
  const output = cisco.generate(input(data, device), device);
  assert.deepEqual(output.issues, []);
  assert.match(output.blocks[1].cli, /interface Gi1\/1\/4[\s\S]*channel-group 48 mode active/);
  assert.ok(output.controls?.every(({ url }) => !url?.includes("catalyst9300")));

  for (const lacp of [
    "49,active,Gi1/1/1+Gi1/1/4,access,20",
    "48,active,Gi1/0/1+Gi1/1/4,access,20",
    "48,active,Gi1/1/1+Gi1/1/5,access,20",
  ]) {
    const bad = cisco.generate(input({ ...data, lacp }, device), device);
    assert.equal(bad.blocks.length, 1);
    assert.ok(bad.issues.some(({ path }) => path === "platform.lacp"));
  }
  const vlans = Array.from({ length: 128 }, (_, index) => `${index + 2},VLAN${index + 2}`).join("\n");
  const exceeded = cisco.generate(input({ vlans }, device), device);
  assert.match(exceeded.issues.find(({ path }) => path === "platform.vlans")!.message, /127 VLAN/);
  const c9300 = cisco.devices.find(({ version }) => version === "17.18.5")!;
  const accepted = cisco.generate(input({ vlans }, c9300), c9300);
  assert.deepEqual(accepted.issues, []);
  assert.equal(accepted.blocks.length, 2);
});

test("Catalyst 9200L distinguishes fixed 4G and 4X uplinks across supported releases", () => {
  const variants = cisco.devices.filter(({ model }) => model.startsWith("C9200L-"));
  assert.equal(variants.length, 24);
  for (const device of variants) {
    const isSfpPlus = device.model.endsWith("4X");
    const isPoe = device.model.includes("P-");
    const lastDownlink = device.model.includes("-24") ? 24 : 48;
    const prefix = isSfpPlus ? "Te1/1/" : "Gi1/1/";
    const media = isSfpPlus ? "1/10 Gbps SFP+" : "1 Gbps SFP";
    assert.deepEqual(device.ports.slice(lastDownlink).map(({ name, role, media: portMedia }) => [name, role, portMedia]),
      [1, 2, 3, 4].map((id) => [`${prefix}${id}`, "Uplink", media]));
    assert.ok(device.ports.slice(0, lastDownlink).every(({ name, media: portMedia }, index) =>
      name === `Gi1/0/${index + 1}` && portMedia.endsWith("PoE+") === isPoe));

    const design = {
      vlans: "20,Users\n30,Native",
      ports: `Gi1/0/${lastDownlink},access,20`,
      lacp: `48,active,${prefix}1+${prefix}4,trunk,20+30,30`,
    };
    const result = cisco.generate(input(design, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`interface ${prefix}4\n switchport\n switchport mode trunk`));
    assert.ok(result.blocks[1].cli.includes(" channel-group 48 mode active"));
    assert.ok(result.preflight.includes("show switch"));
    assert.ok(result.checks.some((check) => check.includes("StackWise-80")));

    const wrongPrefix = isSfpPlus ? "Gi1/1/" : "Te1/1/";
    const invalid = cisco.generate(input({ ...design, lacp: `48,active,${wrongPrefix}1+${wrongPrefix}4,trunk,20+30,30` }, device), device);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.lacp"));
    assert.equal(invalid.blocks.length, 1);
    assert.equal(cisco.generate(input({}, { ...device, version: "17.18.3" }), device).blocks.length, 0);
  }
});

test("Catalyst 9300L keeps the two fixed uplink types distinct", () => {
  const variants = cisco.devices.filter(({ model }) => model.startsWith("C9300L-"));
  assert.equal(variants.length, 22);
  for (const device of variants) {
    const isSfpPlus = device.model.endsWith("4X");
    const isPoe = /P(?:F)?-/.test(device.model);
    const downlinks = device.model.includes("-24") ? 24 : 48;
    const prefix = isSfpPlus ? "Te1/1/" : "Gi1/1/";
    const media = isSfpPlus ? "1/10 Gbps SFP+" : "1 Gbps SFP";
    assert.deepEqual(device.ports.slice(-4).map((port) => [port.name, port.media, port.role]),
      [1, 2, 3, 4].map((id) => [`${prefix}${id}`, media, "Uplink"]));
    assert.ok(device.ports.slice(0, downlinks).every(({ name, media: downlinkMedia }, index) =>
      name === `Gi1/0/${index + 1}` && downlinkMedia.endsWith("PoE+") === isPoe));
    const platform = { vlans: "20,Users\n30,Native", ports: `Gi1/0/${downlinks},access,20`,
      lacp: `128,active,${prefix}1+${prefix}4,trunk,20+30,30` };
    const result = cisco.generate(input(platform, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`interface ${prefix}4\n switchport\n switchport mode trunk`));
    assert.ok(result.blocks[1].cli.includes(" channel-group 128 mode active"));
    assert.ok(result.preflight.includes("show switch"));
    assert.ok(result.checks.some((check) => check.includes("StackWise-320")));
    for (const lacp of [`128,active,${prefix}1+Gi1/0/1,access,20`,
      `129,active,${prefix}1+${prefix}4,access,20`,
      `128,active,${isSfpPlus ? "Gi1/1/1+Gi1/1/4" : "Te1/1/1+Te1/1/4"},access,20`]) {
      const incompatible = cisco.generate(input({ ...platform, lacp }, device), device);
      assert.ok(incompatible.issues.some(({ path }) => path === "platform.lacp"));
      assert.equal(incompatible.blocks.length, 1);
    }
    assert.equal(cisco.generate(input({}, { ...device, version: "17.18.3" }), device).blocks.length, 0);
  }
});

test("Catalyst 9500 High Performance uses native port numbers and its own STP limit", () => {
  for (const [model, lastSfp] of [["C9500-24Y4C", 24], ["C9500-48Y4C", 48]] as const) {
    const device = cisco.devices.find((entry) => entry.model === model)!;
    assert.ok(device.ports.slice(0, lastSfp).every(({ name, media }, index) => name === `Twe1/0/${index + 1}` && media === "1/10/25 Gbps SFP28"));
    assert.deepEqual(device.ports.slice(lastSfp).map(({ name, media }) => [name, media]),
      [1, 2, 3, 4].map((offset) => [`Hu1/0/${lastSfp + offset}`, "40/100 Gbps QSFP28"]));
    const first = `Hu1/0/${lastSfp + 1}`;
    const last = `Hu1/0/${lastSfp + 4}`;
    const design = {
      vlans: "20,Users,192.0.2.1/24\n30,Native",
      ports: `Twe1/0/${lastSfp},access,20`,
      lacp: `128,active,${first}+${last},trunk,20+30,30`,
    };
    const result = cisco.generate(input(design, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`interface ${last}\n switchport\n switchport mode trunk`));
    assert.ok(result.blocks[1].cli.includes(" channel-group 128 mode active"));
    assert.match(result.blocks[1].cli, /interface Vlan20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
    assert.ok(result.controls?.some(({ url }) => url?.includes("catalyst9500")));
    for (const lacp of [design.lacp.replace("128", "129"), design.lacp.replace(first, `${first}/1`), design.lacp.replace(first, "Twe1/0/1")]) {
      const bad = cisco.generate(input({ ...design, lacp }, device), device);
      assert.ok(bad.issues.some(({ path }) => path === "platform.lacp"));
      assert.equal(bad.blocks.length, 1);
    }
    const vlans = Array.from({ length: 1000 }, (_, index) => `${index + 2},VLAN${index + 2}`);
    assert.deepEqual(cisco.generate(input({ vlans: vlans.slice(0, 999).join("\n") }, device), device).issues, []);
    assert.match(cisco.generate(input({ vlans: vlans.join("\n") }, device), device).issues[0]?.message ?? "", /999 VLAN/);
  }
});

test("Catalyst 9300X uses the SFP28 downlink names across both releases", () => {
  const variants = cisco.devices.filter(({ model }) => /^C9300X-(?:12|24)Y$/.test(model));
  assert.equal(variants.length, 4);
  for (const device of variants) {
    const count = device.model === "C9300X-12Y" ? 12 : 24;
    assert.deepEqual(device.ports.map(({ name, media, role }) => [name, media, role]),
      Array.from({ length: count }, (_, index) => [`Twe1/0/${index + 1}`, "1/10/25 Gbps SFP28", "Downlink"]));
    const platform = { vlans: "20,Users\n30,Native", ports: "Twe1/0/2,access,20",
      lacp: `128,active,Twe1/0/1+Twe1/0/${count},trunk,20+30,30` };
    const result = cisco.generate(input(platform, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`interface Twe1/0/${count}\n switchport\n switchport mode trunk`));
    assert.ok(result.blocks[1].cli.includes(" channel-group 128 mode active"));
    assert.ok(result.checks.some((check) => check.includes("module uplink") && check.includes("StackWise-1T")));
    for (const port of ["Te1/0/2", "Twe1/1/2", `Twe1/0/${count + 1}`]) {
      const invalid = cisco.generate(input({ ...platform, ports: `${port},access,20` }, device), device);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
      assert.equal(invalid.blocks.length, 1);
    }
    assert.equal(cisco.generate(input({}, { ...device, version: "17.18.5" }), device).blocks.length, 0);
  }
});

test("Catalyst 9300X copper uses the full native Multigigabit downlink range", () => {
  for (const [model, count, power] of [["C9300X-24HX", 24, true], ["C9300X-48HX", 48, true], ["C9300X-48TX", 48, false]] as const) {
    const variants = cisco.devices.filter((entry) => entry.model === model);
    assert.deepEqual(variants.map(({ version }) => version), ["17.15.6", "17.18.4"]);
    for (const device of variants) {
      assert.deepEqual(device.ports.map(({ name }) => name), Array.from({ length: count }, (_, index) => `Te1/0/${index + 1}`));
      assert.ok(device.ports.every(({ media, role, lacp }) => media.includes("RJ45") && media.includes("UPOE+") === power && role === "Downlink" && lacp));
      const design = { vlans: "20,Users\n30,Native", ports: "Te1/0/2,access,20",
        lacp: `128,active,Te1/0/1+Te1/0/${count},trunk,20+30,30` };
      const result = cisco.generate(input(design, device), device);
      assert.deepEqual(result.issues, []);
      assert.ok(result.blocks[1].cli.includes(`interface Te1/0/${count}\n switchport\n switchport mode trunk`));
      assert.ok(result.blocks[1].cli.includes(" channel-group 128 mode active"));
      assert.ok(result.checks.some((check) => check.includes("RJ45 Multigigabit")));
      for (const port of ["Gi1/0/1", "Te1/1/1", `Te1/0/${count + 1}`]) {
        const invalid = cisco.generate(input({ ...design, lacp: design.lacp.replace("Te1/0/1+", `${port}+`) }, device), device);
        assert.ok(invalid.issues.some(({ path }) => path === "platform.lacp"));
        assert.equal(invalid.blocks.length, 1);
      }
    }
  }
});

test("Catalyst 9500X uses the central 400G banks and model-specific preflight", () => {
  for (const [model, prefix, firstUplink, lastUplink, lastPort, media] of [
    ["C9500X-28C8D", "Hu", 15, 22, 36, "40/100 Gbps QSFP28"],
    ["C9500X-60L4D", "Fif", 31, 34, 64, "10/25/50 Gbps SFP56"],
  ] as const) {
    const device = cisco.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.map(({ name, media: actualMedia, role }) => [name, actualMedia, role]),
      Array.from({ length: lastPort }, (_, index) => {
        const port = index + 1;
        return port >= firstUplink && port <= lastUplink
          ? [`Fou1/0/${port}`, "40/100/400 Gbps QSFP-DD", "Uplink"]
          : [`${prefix}1/0/${port}`, media, "Downlink"];
      }));
    const first = `Fou1/0/${firstUplink}`;
    const last = `Fou1/0/${lastUplink}`;
    const design = { vlans: "20,Users\n30,Native", ports: `${prefix}1/0/${lastPort},access,20`,
      lacp: `128,active,${first}+${last},trunk,20+30,30` };
    const result = cisco.generate(input(design, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`interface ${last}\n switchport\n switchport mode trunk`));
    assert.ok(result.blocks[1].cli.includes(" channel-group 128 mode active"));
    assert.equal(result.preflight.includes("show hw-module slot 1 port-group speed"), model === "C9500X-60L4D");
    assert.ok(result.checks.some((check) => check.includes(model === "C9500X-60L4D" ? "optic cùng tốc độ" : "cổng Hu chẵn")));
    for (const lacp of [design.lacp.replace("128", "129"), design.lacp.replace(first, `${first}/1`),
      design.lacp.replace(first, `${prefix}1/0/${firstUplink}`), design.lacp.replace(first, `${prefix}1/0/1`)]) {
      const invalid = cisco.generate(input({ ...design, lacp }, device), device);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.lacp"));
      assert.equal(invalid.blocks.length, 1);
    }
    const vlans = Array.from({ length: 4004 }, (_, index) => index + 2).filter((id) => id < 1002 || id > 1005)
      .map((id) => `${id},VLAN${id}`);
    assert.deepEqual(cisco.generate(input({ vlans: vlans.slice(0, 3999).join("\n") }, device), device).issues, []);
    assert.match(cisco.generate(input({ vlans: vlans.join("\n") }, device), device).issues[0]?.message ?? "", /3999 VLAN/);
  }
});
