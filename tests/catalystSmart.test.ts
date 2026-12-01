import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { catalystSmart } from "../src/platforms/catalystSmart.ts";

const deviceByModel = (model: string) => catalystSmart.devices.find((entry) => entry.model === model)!;
const c1200 = deviceByModel("C1200-24T-4G");
const c1200Large = deviceByModel("C1200-48T-4G");
const c1300 = deviceByModel("C1300-24T-4G");
const c1300Large = deviceByModel("C1300-48T-4G");
const smart1200And1300 = catalystSmart.devices.filter(({ model }) => !model.startsWith("C1300X-"));

function generate(device: DeviceCatalogEntry, platform: Record<string, string> = {}) {
  const input: ProjectInput = { device: { ...device, hostname: "lab-catalyst" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform };
  return catalystSmart.generate(input, device);
}

const design = { factoryReviewed: "yes", vlans: "20,USERS,192.0.2.1/24\n30,VOICE" };
const network = (result: ReturnType<typeof generate>) => result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli;

test("Catalyst 1200/1300 requires the exact firmware and exposes verified model port numbering", () => {
  assert.deepEqual([c1200, c1200Large, c1300, c1300Large].map(({ model, version, os, ports }) => [model, version, os, ports.at(-1)?.name]), [
    ["C1200-24T-4G", "4.1.9.94", "Catalyst 1200/1300", "gi1/0/28"],
    ["C1200-48T-4G", "4.1.9.94", "Catalyst 1200/1300", "gi1/0/52"],
    ["C1300-24T-4G", "4.1.9.94", "Catalyst 1200/1300", "gi1/0/28"],
    ["C1300-48T-4G", "4.1.9.94", "Catalyst 1200/1300", "gi1/0/52"],
  ]);
  for (const device of smart1200And1300) {
    assert.equal(device.version, "4.1.9.94");
    assert.equal(device.os, "Catalyst 1200/1300");
    assert.equal(device.build, "");
    assert.deepEqual(generate(device).issues, []);
    assert.equal(generate({ ...device, version: "4.1.9" }).blocks.length, 0);
    assert.equal(generate({ ...device, build: "94" }).blocks.length, 0);
  }
  for (const device of [c1200, c1300]) {
    assert.ok(device.ports.slice(24).every(({ media }) => media === "1 GbE SFP"));
    assert.ok(network(generate(device, { ...design, ports: "gi1/0/28,access,20" })));
  }
  for (const device of [c1200Large, c1300Large]) {
    assert.ok(device.ports.slice(48).every(({ media }) => media === "1 GbE SFP"));
    assert.ok(network(generate(device, { ...design, ports: "gi1/0/52,access,20" })));
    assert.equal(network(generate(device, { ...design, ports: "gi1/0/53,access,20" })), undefined);
  }
});

test("Catalyst PoE expansion distinguishes Gigabit uplink numbering from 10G uplink numbering", () => {
  assert.equal(smart1200And1300.length, 36);
  assert.equal(new Set(smart1200And1300.map(({ model }) => model)).size, 36);
  for (const [model, copper, uplink, uplinkMedia] of [
    ["C1200-8P-E-2G", 8, 2, "1 GbE RJ45/SFP combo"],
    ["C1300-8FP-2G", 8, 2, "1 GbE RJ45/SFP combo"],
    ["C1200-16P-2G", 16, 2, "1 GbE SFP"],
    ["C1300-16FP-2G", 16, 2, "1 GbE SFP"],
    ["C1200-24FP-4G", 24, 4, "1 GbE SFP"],
    ["C1300-48FP-4G", 48, 4, "1 GbE SFP"],
    ["C1200-48P-4X", 48, 4, "10 GbE SFP+"],
    ["C1300-16P-4X", 16, 4, "10 GbE SFP+"],
  ] as const) {
    const device = deviceByModel(model);
    assert.equal(device.ports.length, copper + uplink);
    assert.ok(device.ports.slice(0, copper).every(({ name, media }, index) =>
      name === `gi1/0/${index + 1}` && media === "10/100/1000 RJ45 · PoE+"));
    assert.ok(device.ports.slice(copper).every(({ media }) => media === uplinkMedia));
    assert.ok(network(generate(device, { ...design, ports: `gi1/0/${copper},access,20` })));
    if (model.endsWith("4X")) {
      const optics = device.ports.slice(copper);
      const opticalLag = generate(device, { ...design, lacp: "1,te1/0/1+te1/0/4,trunk,20+30,30" });
      if (model.startsWith("C1200")) {
        assert.ok(optics.every(({ cliNameVerified }) => cliNameVerified === false));
        assert.equal(network(opticalLag), undefined);
      } else {
        assert.deepEqual(optics.map(({ name }) => name), ["te1/0/1", "te1/0/2", "te1/0/3", "te1/0/4"]);
        assert.match(network(opticalLag) ?? "", /interface te1\/0\/4\n channel-group 1 mode auto/);
      }
      for (const alias of [`te1/0/${copper + 1}`, `gi1/0/${copper + 1}`]) {
        assert.equal(network(generate(device, { ...design, ports: `${alias},access,20` })), undefined);
      }
    } else {
      assert.ok(network(generate(device, { ...design, ports: `gi1/0/${copper + uplink},access,20` })));
    }
  }
});

test("Catalyst 1300 24XS and 24XT use native TenGigabit data ports with shared media and reserved OOB", () => {
  for (const [model, media] of [["C1300-24XS", "10 GbE SFP+"], ["C1300-24XT", "10 GbE RJ45"]]) {
    const device = deviceByModel(model);
    assert.equal(device.ports.length, 25);
    for (const [index, port] of device.ports.slice(0, 24).entries()) {
      assert.equal(port.name, `te1/0/${index + 1}`);
      assert.equal(port.media, index < 20 ? media : "10 GbE RJ45/SFP+ combo");
    }
    assert.equal(device.ports.at(-1)?.name, "oob");
    assert.equal(device.ports.at(-1)?.physical, false);
    const result = generate(device, { ...design, lacp: "8,te1/0/21+te1/0/24,trunk,20+30,30" });
    assert.match(network(result) ?? "", /interface te1\/0\/24\n channel-group 8 mode auto/);
    assert.ok(result.preflight.includes("show stack configuration"));
    assert.ok(result.checks.some((check) => check.includes("Mọi cổng 10 GbE")));
    assert.equal(network(generate(device, { ...design, factoryReviewed: "", ports: "te1/0/20,access,20" })), undefined);
    assert.equal(network(generate(device, { ...design, ports: "oob,access,20" })), undefined);
    assert.equal(network(generate(device, { ...design, lacp: "1,te1/0/20+te1/0/21,access,20" })), undefined);
  }
});

test("Catalyst stages a direct trunk during VLAN changes and flags the exact 48P-4X STP/LAG caveat", () => {
  const target = deviceByModel("C1300-48P-4X");
  const direct = generate(target, { ...design, ports: "gi1/0/5,trunk,20+30,30" });
  assert.match(network(direct) ?? "", /interface gi1\/0\/5\n shutdown\n switchport mode trunk\n switchport trunk native vlan 30\n switchport trunk allowed vlan 20,30\n exit/);
  assert.doesNotMatch(network(direct) ?? "", /no shutdown/);
  assert.ok(direct.checks.some((check) => /trunk gi1\/0\/5 đang shutdown/.test(check)));
  const lag = generate(target, { ...design, lacp: "1,gi1/0/1+gi1/0/2,access,20" });
  assert.ok(network(lag));
  assert.ok(lag.issues.some(({ severity, message }) => severity === "warning" && message.includes("CSCww15606")));
  assert.ok(lag.checks.some((check) => check.includes("CSCww15606")));
  assert.ok(!direct.issues.some(({ message }) => message.includes("CSCww15606")));
});

test("Catalyst accepts an access or trunk range and validates every selected interface", () => {
  for (const model of ["C1200-24T-4X", "C1300-24T-4G", "C1300X-24T-4X"]) {
    const device = deviceByModel(model);
    const access = generate(device, { ...design, ports: "G1/0/1 - 24,access,20" });
    assert.deepEqual(access.issues, []);
    assert.match(network(access) ?? "", /^interface range gi1\/0\/1-24\n switchport mode access\n switchport access vlan 20\n exit$/m);
    assert.ok(access.checks.some((check) => check.includes("Dừng khi có lỗi trên bất kỳ cổng nào")));
    const trunk = generate(device, { ...design, ports: "gi1/0/22-24,trunk,20+30,30" });
    assert.match(network(trunk) ?? "", /^interface range gi1\/0\/22-24\n shutdown\n switchport mode trunk\n switchport trunk native vlan 30\n switchport trunk allowed vlan 20,30\n exit$/m);
    assert.ok(trunk.checks.some((check) => check.includes("gi1/0/22, gi1/0/23, gi1/0/24 đang shutdown")));
    assert.equal(network(generate(device, { ...design, ports: "gi1/0/1-24,access,20", factoryReviewed: "" })), undefined);
  }
  assert.match(network(generate(deviceByModel("C1300-24XT"), { ...design, ports: "Te1/0/20-21,access,20" })) ?? "", /^interface range te1\/0\/20-21$/m);
  assert.match(network(generate(c1200, { ...design, ports: "gi1/0/4-4,access,20" })) ?? "", /^interface gi1\/0\/4$/m);
});

test("Catalyst diagnoses malformed ranges, mode and VLAN separately and blocks overlapping assignments", () => {
  const device = deviceByModel("C1200-24T-4X");
  for (const [ports, message] of [
    ["g1/0/1-24,acces,20", /Nhập đúng mode access hoặc trunk/],
    ["gi1/0/1-2,access,21", /Khai báo VLAN 21/],
    ["gi1/0/1-2,trunk,20\+30,21", /native VLAN thuộc danh sách VLAN trunk/],
    ["gi1/0/24-25,access,20", /Cổng gi1\/0\/25 chưa hỗ trợ/],
    ["te1/0/1-2,access,20", /Cổng te1\/0\/1 chưa hỗ trợ/],
    ["gi1/0/24-2,access,20", /Dải cổng phải tăng dần/],
    ["gi1/0/1-9999999999999999999,access,20", /Dải cổng phải tăng dần/],
    ["gi1/0/1-6,access,20\nG1/0/4-8,access,20", /Dòng 2: cổng gi1\/0\/4 đã được gán/],
  ] as const) {
    const result = generate(device, { ...design, ports });
    assert.equal(network(result), undefined, ports);
    assert.ok(result.blocks.some(({ cli }) => cli.includes("hostname lab-catalyst")));
    assert.ok(result.issues.some((issue) => issue.path === "platform.ports" && message.test(issue.message)), ports);
  }
  const conflict = generate(device, { ...design, ports: "gi1/0/1-12,access,20", lacp: "1,gi1/0/12+gi1/0/13,access,20" });
  assert.equal(network(conflict), undefined);
  assert.ok(conflict.issues.some(({ path, message }) => path === "platform.lacp" && message.includes("cổng gi1/0/12 đã được gán")));
});

test("Catalyst 1200 and 1300 LACP range input uses canonical ports and preserves staged shutdown", () => {
  for (const device of [c1200, deviceByModel("C1300-24T-4X")]) {
    const original = generate(device, { ...design, lacp: "1,gi1/0/1+gi1/0/2,access,20" });
    assert.match(network(original) ?? "", /interface gi1\/0\/1\n shutdown[\s\S]*channel-group 1 mode auto/);
    for (const memberSpec of ["1-2", "GE1/0/1 + GigabitEthernet 1/0/2"]) {
      const result = generate(device, { ...design, lacp: "1," + memberSpec + ",access,20" });
      assert.deepEqual(result.issues, []);
      assert.equal(network(result), network(original));
    }
    const duplicate = generate(device, { ...design, lacp: "1,1-2+gi1/0/2,access,20" });
    assert.equal(network(duplicate), undefined);
    assert.ok(duplicate.issues.some(({ path, line, message }) => path === "platform.lacp" &&
      line === 1 && message.includes("gi1/0/2 bị lặp")));
  }
});

test("Catalyst 1200/1300 uses native baseline, DNS and SNTP and leaves HTTPS alone", () => {
  for (const device of catalystSmart.devices) {
    const result = generate(device, { dns: "192.0.2.53 192.0.2.54", sntp: "198.51.100.123" });
    assert.deepEqual(result.issues, []);
    assert.equal(result.blocks[0].cli, [
      "configure terminal", "hostname lab-catalyst", "no ip http server", "no ip telnet server",
      "logging on", "logging buffered 1000 informational", "ip name-server 192.0.2.53 192.0.2.54",
      "ip domain lookup", "no sntp server", "sntp server 198.51.100.123 poll", "sntp unicast client enable", "clock source sntp", "end", "",
    ].join("\n"));
    assert.equal(result.controls?.find(({ code }) => code === "CAT-ADM-03")?.status, "manual");
    const factory = generate(device);
    assert.doesNotMatch(factory.blocks[0].cli, /sntp/);
    assert.ok(factory.checks.some((line) => line.includes("5 máy chủ SNTP công cộng") && line.includes("show sntp configuration")));
    assert.equal(generate(device, { dns: "192.0.2.1\nreload" }).blocks.length, 0);
  }
});

test("Catalyst 1200/1300 requires factory review and keeps every LACP member shutdown during staging", () => {
  const platform = { ...design, ports: "gi1/0/3,access,20", lacp: "4,gi1/0/1+gi1/0/2,trunk,30+20,30" };
  for (const device of [c1200, c1300]) {
    const unconfirmed = generate(device, { ...platform, factoryReviewed: "" });
    assert.equal(network(unconfirmed), undefined);
    assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.factoryReviewed"));
    const result = generate(device, platform);
    assert.deepEqual(result.issues, []);
    const cli = network(result) ?? "";
    assert.equal(cli, [
      "configure terminal", "vlan database", " vlan 20 name USERS", " vlan 30 name VOICE", " exit",
      "interface gi1/0/3", " switchport mode access", " switchport access vlan 20", " exit",
      "interface gi1/0/1", " shutdown", " exit", "interface gi1/0/2", " shutdown", " exit",
      "interface gi1/0/1", " channel-group 4 mode auto", " exit",
      "interface gi1/0/2", " channel-group 4 mode auto", " exit",
      "interface port-channel 4", " switchport mode trunk", " switchport trunk native vlan 30",
      " switchport trunk allowed vlan 20,30", " exit",
      "interface vlan 20", " ip address 192.0.2.1 255.255.255.0", " exit", "end", "",
    ].join("\n"));
    assert.ok(result.checks.some((line) => line.includes("gi1/0/1, gi1/0/2") && line.includes("LACP PDU")));
    assert.ok(result.checks.some((line) => line.includes("show lacp ethernet <cổng>") && line.includes("khác 0") &&
      line.includes("synchronization, collecting và distributing")));
  }
});

test("Catalyst 1200/1300 applies platform-specific limits and rejects unsafe or conflicting designs", () => {
  const aggregate = { ...design, lacp: "8,gi1/0/1+gi1/0/2,access,20" };
  assert.equal(network(generate(c1200, aggregate)), undefined);
  assert.ok(network(generate(c1300, aggregate)));
  assert.equal(network(generate(c1300, { ...aggregate, lacp: aggregate.lacp.replace("8,", "9,") })), undefined);
  const vlanRows = Array.from({ length: 255 }, (_, index) => `${index + 2},V${index + 2}`).join("\n");
  assert.equal(network(generate(c1200, { ...design, vlans: vlanRows })), undefined);
  assert.ok(network(generate(c1300, { ...design, vlans: vlanRows })));
  const sviRows = Array.from({ length: 16 }, (_, index) => `${index + 2},V${index + 2},192.0.${index}.1/24`).join("\n");
  assert.equal(network(generate(c1200, { ...design, vlans: sviRows, routingIntent: "enabled" })), undefined);
  assert.ok(network(generate(c1300, { ...design, vlans: sviRows, routingIntent: "enabled" })));
  for (const patch of [
    { vlans: "4078,INTERNAL" }, { vlans: "20,USERS,192.0.2.1/31" },
    { vlans: "20,USERS,192.0.2.1/24\n30,VOICE,192.0.2.2/25" },
    { lacp: "1,gi1/0/1+gi1/0/25,access,20" },
    { lacp: "1,gi1/0/1+gi1/0/2,trunk,20,30" },
    { ports: "gi1/0/1,access,20", lacp: "1,gi1/0/1+gi1/0/2,access,20" },
    { ports: "gi1/0/1,access,20\nreload" },
  ]) {
    const result = generate(c1300, { ...design, ...patch } as Record<string, string>);
    assert.equal(network(result), undefined);
    assert.ok(result.issues.some(({ section }) => section === "interfaces"), JSON.stringify(patch));
  }
});

test("Catalyst 1200/1300 requires an explicit routing decision before exporting multiple IPv4 SVIs", () => {
  const vlans = "20,USERS,192.0.2.1/24\n30,VOICE,198.51.100.1/24";
  for (const device of catalystSmart.devices) {
    const missing = generate(device, { ...design, vlans });
    assert.ok(missing.issues.some(({ path }) => path === "platform.routingIntent"));
    assert.equal(network(missing), undefined);
    const approved = generate(device, { ...design, vlans, routingIntent: "enabled" });
    assert.deepEqual(approved.issues, []);
    assert.match(network(approved) ?? "", /interface vlan 30\n ip address 198\.51\.100\.1 255\.255\.255\.0/);
    assert.ok(approved.preflight.includes("show ip route"));
    assert.ok(approved.checks.some((line) => line.includes("IP routing bật mặc định") && line.includes("VLAN quản trị")));
  }
});

test("Catalyst 1300 4X uses the 10 GbE model's IPv4 interface limit", () => {
  const target = deviceByModel("C1300-24P-4X");
  const vlans = Array.from({ length: 256 }, (_, index) => `${index + 2},V${index + 2},10.30.${index}.1/24`);
  const platform = { ...design, routingIntent: "enabled" };
  assert.equal(network(generate(c1300, { ...platform, vlans: vlans.slice(0, 128).join("\n") })), undefined);
  assert.ok(network(generate(target, { ...platform, vlans: vlans.slice(0, 255).join("\n") })));
  const excess = generate(target, { ...platform, vlans: vlans.join("\n") });
  assert.equal(network(excess), undefined);
  assert.ok(excess.issues.some(({ path, message }) => path === "platform.vlans" && message.includes("255 SVI")));
});

test("Catalyst 1300X Gigabit models use their verified firmware, native CLI and 10G uplinks", () => {
  const xSeries = catalystSmart.devices.filter(({ model }) => /^C1300X-(24|48)[TP]-4X$/.test(model));
  assert.deepEqual(xSeries.map(({ model, version }) => [model, version]), [
    ["C1300X-24T-4X", "4.10.3.26"], ["C1300X-24P-4X", "4.10.3.26"],
    ["C1300X-48T-4X", "4.10.3.26"], ["C1300X-48P-4X", "4.10.3.26"],
  ]);
  for (const target of xSeries) {
    const copper = target.model.includes("-24") ? 24 : 48;
    assert.equal(target.ports.length, copper + 4);
    assert.ok(target.ports.slice(0, copper).every((port, index) => port.name === `gi1/0/${index + 1}` && port.lacp));
    assert.ok(target.ports.slice(copper).every((port, index) => port.media === "10 GbE SFP28 · 25 GbE stacking" &&
      port.name === `te1/0/${index + 1}` && port.lacp && port.physical));
    assert.ok(target.sources.some(({ url }) => url.includes("rn-c1300x-4-10-3-26")));
    assert.ok(target.sources.some(({ url }) => url.includes("/c1300x-cli-guide/port-channel-commands")));
    assert.equal(generate({ ...target, version: "4.1.9.94" }).blocks.length, 0);
    assert.equal(generate({ ...target, version: "4.10.0.82" }).blocks.length, 0);
    const platform = { ...design, ports: `gi1/0/${copper},trunk,20+30,30`, lacp: "8,gi1/0/1+gi1/0/2,access,20" };
    const result = generate(target, platform);
    assert.deepEqual(result.issues, []);
    assert.match(result.blocks[0].title, /Catalyst 1300X/);
    assert.ok(result.preflight.includes("show stack configuration"));
    const cli = network(result) ?? "";
    assert.match(cli, /channel-group 8 mode auto/);
    assert.match(cli, /interface port-channel 8\n switchport mode access\n switchport access vlan 20/);
    assert.match(cli, /interface vlan 20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
    assert.equal(network(generate(target, { ...platform, lacp: "9,gi1/0/1+gi1/0/2,access,20" })), undefined);
    assert.equal(network(generate(target, { ...platform, ports: `te1/0/${copper + 1},access,20` })), undefined);
  }
});

test("Catalyst 1300X mGig uses native copper aliases and exact uplink counts", () => {
  for (const [model, copper, prefix, uplinks] of [
    ["C1300X-10NU-2X", 10, "fi", 2],
    ["C1300X-24MU-4X", 24, "tw", 4],
  ] as const) {
    const target = deviceByModel(model);
    assert.equal(target.version, "4.10.3.26");
    assert.equal(target.ports.length, copper + uplinks);
    assert.ok(target.ports.slice(0, copper).every(({ name }, index) => name === `${prefix}1/0/${index + 1}`));
    assert.equal(target.ports.at(-1)?.name, `te1/0/${uplinks}`);
    const lag = `${prefix}1/0/1+${prefix}1/0/${copper}`;
    const result = generate(target, { ...design, lacp: `8,${lag},trunk,20+30,30` });
    assert.match(network(result) ?? "", new RegExp(`interface ${prefix}1/0/${copper}\\n channel-group 8 mode auto`));
    assert.equal(network(generate(target, { ...design, ports: "gi1/0/1,access,20" })), undefined);
    assert.equal(network(generate(target, { ...design, lacp: `8,${prefix}1/0/1+te1/0/1,access,20` })), undefined);
  }
});

test("Catalyst 1300X NGU permits the 10G uplinks and rejects guessed mixed copper aliases", () => {
  for (const count of [24, 48]) {
    const target = deviceByModel(`C1300X-${count}NGU-4X`);
    assert.equal(target.ports.length, count + 4);
    assert.ok(target.ports.slice(0, count).every(({ physical, cliNameVerified }) => !physical && cliNameVerified === false));
    const lag = generate(target, { ...design, lacp: "8,te1/0/1+te1/0/4,trunk,20+30,30" });
    assert.match(network(lag) ?? "", /interface te1\/0\/4\n channel-group 8 mode auto/);
    for (const name of ["rj45-1", "gi1/0/1", "fi1/0/1"]) {
      assert.equal(network(generate(target, { ...design, ports: `${name},access,20` })), undefined);
    }
  }
});
