import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { juniper } from "../src/platforms/juniper.ts";

const version = "25.4R1-S1";
const devices = juniper.devices.filter((entry) => entry.version === version && entry.model.startsWith("EX"));

function project(device: (typeof devices)[number], platform: Record<string, string> = {}): ProjectInput {
  const { vendor, model, version, build } = device;
  return { device: { vendor, model, version, build, hostname: "lab-junos-01" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], platform };
}

const networkFile = (result: ReturnType<typeof generate>) =>
  result.files.find(({ name }) => name === "02-interfaces.cli")?.text;

test("Junos expands access and trunk ranges onto verified Ethernet interfaces and keeps AE rows explicit", () => {
  const device = devices.find(({ model }) => model === "EX4000-12P")!;
  const design = { factoryReviewed: "yes", vlans: "USERS 20\nVOICE 30", lags: "ae0 active ge-0/0/5 ge-0/0/6" };
  const ranged = generate(project(device, { ...design, ports: "ge-0/0/0-2 access USERS\nge-0/0/3-4 trunk USERS,VOICE\nae0 trunk USERS,VOICE" }));
  const explicit = generate(project(device, { ...design, ports:
    "ge-0/0/0 access USERS\nge-0/0/1 access USERS\nge-0/0/2 access USERS\nge-0/0/3 trunk USERS,VOICE\nge-0/0/4 trunk USERS,VOICE\nae0 trunk USERS,VOICE" }));
  assert.deepEqual(ranged.issues, []);
  assert.deepEqual(networkFile(ranged), networkFile(explicit));
  assert.match(networkFile(ranged) ?? "", /set interfaces ge-0\/0\/4 unit 0 family ethernet-switching vlan members VOICE/);

  for (const [ports, problem] of [
    ["ge-0/0/11-12 access USERS\nae0 trunk USERS,VOICE", /ge-0\/0\/12/],
    ["ge-0/0/4-5 access USERS\nae0 trunk USERS,VOICE", /ge-0\/0\/5 đã gán/],
    ["ge-0/0/0-2 access USERS\nge-0/0/2-3 trunk USERS,VOICE\nae0 trunk USERS,VOICE", /ge-0\/0\/2 đã gán/],
    ["ae0-1 trunk USERS,VOICE", /ae/],
  ] as const) {
    const result = generate(project(device, { ...design, ports }));
    assert.equal(networkFile(result), undefined, ports);
    assert.ok(result.issues.some(({ path, message }) => path === "platform.ports" && problem.test(message)), ports);
  }
});

test("Junos rejects a range that crosses its model-specific GE/XE port boundary", () => {
  const device = juniper.devices.find(({ model, version }) => model === "EX4400-48F" && version === "25.2R2-S1")!;
  const design = { factoryReviewed: "yes", vlans: "USERS 20" };
  const result = generate(project(device, { ...design, ports: "ge-0/0/34-36 access USERS" }));
  assert.equal(networkFile(result), undefined);
  assert.ok(result.issues.some(({ path, message }) => path === "platform.ports" && message.includes("ge-0/0/36")));
  assert.match(networkFile(generate(project(device, { ...design, ports: "xe-0/0/36-37 access USERS" }))) ?? "",
    /set interfaces xe-0\/0\/37 unit 0 family ethernet-switching interface-mode access/);
});

test("Junos exposes the verified EX4000 and EX4100-F 25.4R1-S1 combinations", () => {
  assert.deepEqual(devices.map(({ model }) => model), [
    "EX4000-24T", "EX4000-48T", "EX4000-24P", "EX4000-48P", "EX4000-12T", "EX4000-12P", "EX4000-8P",
    "EX4100-F-24T", "EX4100-F-48T", "EX4100-F-24P", "EX4100-F-48P", "EX4100-F-12T", "EX4100-F-12P",
  ]);
  for (const device of devices) {
    assert.equal(device.ports.length, Number(device.model.match(/-(\d+)[TP]$/)?.[1]));
    assert.ok(device.ports.every(({ name, media }, index) => name === `ge-0/0/${index}` && media === "1 GbE RJ45"));
    assert.ok(device.ports.every(({ role }) => role.includes("PoE") === device.model.endsWith("P")));
    assert.equal(device.build, "");
    const input = project(device);
    assert.match(generate(input).files.find(({ name }) => name === "01-baseline.cli")?.text ?? "",
      /^set system host-name lab-junos-01/m);
    for (const patch of [{ version: "25.4R1" }, { model: device.model.replace(/[TP]$/, "MP") }, { build: "25.4R1-S1.1" }]) {
      assert.deepEqual(generate({ ...input, device: { ...input.device, ...patch } }).files, []);
    }
  }
});

test("EX4000 keeps room for factory VLAN 1 within the 1020 active VLANs", () => {
  const device = devices.find(({ model }) => model === "EX4000-12P")!;
  const vlanRows = Array.from({ length: 1019 }, (_, index) => `V${index + 2} ${index + 2}`).join("\n");
  const ready = { vlans: vlanRows, factoryReviewed: "yes" };
  const valid = generate(project(device, ready));
  assert.deepEqual(valid.issues, []);
  assert.match(networkFile(valid) ?? "", /^set vlans V1020 vlan-id 1020$/m);
  const invalid = generate(project(device, { ...ready, vlans: `${vlanRows}\nV4094 4094` }));
  assert.ok(invalid.issues.some(({ path }) => path === "platform.vlans"));
  assert.equal(networkFile(invalid), undefined);
  assert.match(networkFile(generate(project(device, { ...ready, vlans: "HIGH 4094" }))) ?? "", /^set vlans HIGH vlan-id 4094$/m);
});

test("Junos preserves factory RSTP scope and removes unit 0 only from selected LACP members", () => {
  for (const device of devices) {
    const lastPort = device.ports.at(-1)!.name;
    const design = {
      vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
      ports: "ae0 trunk USERS,VOICE\nge-0/0/1 access USERS",
      lags: `ae0 active ge-0/0/0 ${lastPort}`,
    };
    const unconfirmed = generate(project(device, design));
    assert.equal(networkFile(unconfirmed), undefined);
    assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.factoryReviewed"));
    const result = generate(project(device, { ...design, factoryReviewed: "yes" }));
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.ok(cli.includes("set interfaces irb unit 20 family inet address 192.0.2.1/24"));
    for (const member of ["ge-0/0/0", lastPort]) {
      assert.ok(cli.includes(`delete interfaces ${member} unit 0\nset interfaces ${member} ether-options 802.3ad ae0`));
    }
    assert.doesNotMatch(cli, /delete .*ge-0\/0\/1(?:\s|$)|^(?:commit|delete vlans)\b/m);
    if (device.model.startsWith("EX4000-")) {
      assert.doesNotMatch(cli, /protocols rstp/);
    } else {
      assert.ok(cli.includes("set protocols rstp interface ae0"));
      assert.ok(cli.includes("delete protocols rstp interface ge-0/0/0"));
      assert.ok(cli.includes(`delete protocols rstp interface ${lastPort}`));
    }
    const outsidePorts = generate(project(device, { ...design, lags: `ae0 active ge-0/0/0 ge-0/0/${device.ports.length}`,
      factoryReviewed: "yes" }));
    assert.equal(networkFile(outsidePorts), undefined);
    assert.ok(outsidePorts.issues.some(({ path }) => path === "platform.lags"));
  }
});

test("EX2300 and EX3400 build ELS LACP from the selected factory RJ45 members", () => {
  const classic = juniper.devices.filter(({ model }) => /^EX(?:2300|3400)-/.test(model));
  assert.deepEqual(classic.map(({ model }) => model), [
    "EX2300-24T", "EX2300-48T", "EX2300-24P", "EX2300-48P", "EX2300-C-12T", "EX2300-C-12P",
    "EX3400-24T", "EX3400-48T", "EX3400-24P", "EX3400-48P",
  ]);
  for (const device of classic) {
    const compact = device.model.startsWith("EX2300-C-");
    const count = Number(device.model.slice(-3, -1));
    const last = `ge-0/0/${count - 1}`;
    const downlinks = device.ports.filter(({ vlan }) => vlan);
    assert.equal(device.version, "23.2R2-S7");
    assert.equal(device.build, "");
    assert.equal(downlinks.length, count);
    assert.equal(downlinks.at(-1)?.name, last);
    assert.ok(downlinks.every(({ media }) => media === "1 GbE RJ45"));
    assert.ok(downlinks.every(({ role }) => role.includes("PoE") === device.model.endsWith("P")));
    assert.equal(device.ports.length, count + (compact ? 2 : 0));
    assert.ok(device.ports.slice(count).every(({ cliNameVerified, lacp }) => cliNameVerified === false && !lacp));
    const design = {
      vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
      ports: "ae0 trunk USERS,VOICE\nge-0/0/1 access USERS",
      lags: `ae0 active ge-0/0/0 ${last}`,
      factoryReviewed: "yes",
    };
    const input = project(device, design);
    const result = generate(input);
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    for (const member of ["ge-0/0/0", last]) {
      assert.ok(cli.includes(`delete protocols rstp interface ${member}\ndelete interfaces ${member} unit 0\nset interfaces ${member} ether-options 802.3ad ae0`));
    }
    assert.ok(cli.includes("set protocols rstp interface ae0"));
    assert.ok(cli.includes("set interfaces ae0 unit 0 family ethernet-switching interface-mode trunk"));
    assert.ok(cli.includes("set interfaces ge-0/0/1 unit 0 family ethernet-switching interface-mode access"));
    assert.ok(cli.includes("set vlans USERS l3-interface irb.20"));
    assert.doesNotMatch(cli, /^(?:commit|delete vlans|delete .+ge-0\/0\/1\b|delete .+interface all\b)/m);
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: "23.2R2" } }).files, []);
    for (const outside of [`ge-0/0/${count}`, "ge-0/1/0", "xe-0/1/0", ...(compact ? ["pic1-0"] : [])]) {
      const invalid = generate(project(device, { ...design, lags: `ae0 active ge-0/0/0 ${outside}` }));
      assert.equal(networkFile(invalid), undefined);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.lags"));
    }
  }
});

test("EX2300-C reserves VLAN 1 and enforces its active VLAN and LACP capacity", () => {
  const device = juniper.devices.find(({ model }) => model === "EX2300-C-12T")!;
  const members = device.ports.filter(({ lacp }) => lacp).map(({ name }) => name);
  const vlans = Array.from({ length: 2043 }, (_, index) => `V${index + 2} ${index + 2}`).join("\n");
  const design = { vlans, factoryReviewed: "yes", lags: `ae127 active ${members.slice(0, 8).join(" ")}`, ports: "ae127 access V2044" };
  const cli = networkFile(generate(project(device, design))) ?? "";
  assert.match(cli, /^set chassis aggregated-devices ethernet device-count 128$/m);
  assert.match(cli, /^set vlans V2044 vlan-id 2044$/m);
  for (const patch of [{ vlans: `${vlans}\nEXTRA 4094` }, { lags: `ae127 active ${members.slice(0, 9).join(" ")}` },
    { lags: `ae128 active ${members.slice(0, 2).join(" ")}`, ports: "ae128 access V2044" }, { ports: "pic1-1 access V2044" }]) {
    assert.equal(networkFile(generate(project(device, { ...design, ...patch }))), undefined);
  }
});

test("EX4400 fiber and multigig profiles use exact releases and verified PIC 0 port names", () => {
  for (const [model, count, first, last, media] of [
    ["EX4400-48F", 48, "ge-0/0/0", "xe-0/0/47", "10 GbE SFP+"],
    ["EX4400-24X", 24, "xe-0/0/0", "xe-0/0/23", "10 GbE SFP+"],
    ["EX4400-24MP", 24, "mge-0/0/0", "mge-0/0/23", "0.1/1/2.5/5/10 GbE RJ45"],
    ["EX4400-48MP", 48, "mge-0/0/0", "mge-0/0/47", "0.1/1/2.5/5/10 GbE RJ45"],
  ] as const) {
    const device = juniper.devices.find(({ model: sku, version, build }) => sku === model && version === "25.2R2-S1" && build === "");
    assert.ok(device);
    assert.equal(device.ports.length, count + 2);
    assert.equal(device.ports[0]?.name, first);
    assert.equal(device.ports[count - 1]?.name, last);
    assert.equal(device.ports[count - 1]?.media, media);
    assert.ok(device.ports.slice(count).every(({ cliNameVerified, vlan, lacp }) => cliNameVerified === false && !vlan && !lacp));
    assert.ok(device.sources.some(({ url }) => url.includes("devices-qualified")));
    if (model === "EX4400-48F") {
      assert.equal(device.ports[35]?.name, "ge-0/0/35");
      assert.equal(device.ports[36]?.name, "xe-0/0/36");
    }
    if (model === "EX4400-48MP") {
      assert.equal(device.ports[35]?.media, "0.1/1/2.5 GbE RJ45");
      assert.equal(device.ports[36]?.media, "0.1/1/2.5/5/10 GbE RJ45");
    }
    const members = device.ports.filter(({ lacp }) => lacp).slice(0, 16).map(({ name }) => name);
    const design = { vlans: "USERS 20 192.0.2.1/24", factoryReviewed: "yes",
      lags: `ae127 active ${members.join(" ")}`, ports: `ae127 trunk USERS\n${last} access USERS` };
    const input = project(device, design);
    const result = generate(input);
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.match(cli, /^set chassis aggregated-devices ethernet device-count 128$/m);
    assert.ok(cli.includes(`set interfaces ${last} unit 0 family ethernet-switching interface-mode access`));
    for (const member of members) assert.ok(cli.includes(`delete interfaces ${member} unit 0\nset interfaces ${member} ether-options 802.3ad ae127`));
    assert.doesNotMatch(cli, /protocols rstp|virtual-chassis|^commit\b/m);
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: "25.2R2" } }).files, []);
    for (const patch of [
      { factoryReviewed: "" }, { ports: "ae127 trunk USERS\npic1-0 access USERS" }, { lags: `ae127 active ${first} pic1-1` },
      { lags: `ae127 active ${members.join(" ")} ${device.ports[16].name}` },
      ...(count === 48 ? [{ lags: `ae127 active ${first} ${last}`, ports: "ae127 trunk USERS" }] : []),
    ]) assert.equal(networkFile(generate(project(device, { ...design, ...patch }))), undefined);
  }
});

test("QFX5120 registers exact releases and only native et ports for each model", () => {
  const qfx = juniper.devices.filter((entry) => entry.model.startsWith("QFX5120-") && entry.version === version);
  assert.deepEqual(qfx.map(({ model, version, build, ports }) => [model, version, build, ports.length]), [
    ["QFX5120-32C", version, "", 32],
    ["QFX5120-48Y", version, "", 56],
  ]);
  for (const device of qfx) {
    assert.ok(device.ports.every(({ name, media }, index) => name === `et-0/0/${index}` &&
      media === (device.model === "QFX5120-48Y" && index < 48 ? "25 GbE SFP28" : "40/100 GbE QSFP28")));
    assert.ok(device.sources.some(({ url }) => url.includes(`/${device.model}/hwspecs`)));
    const input = project(device);
    assert.match(generate(input).files.find(({ name }) => name === "01-baseline.cli")?.text ?? "", /^set system host-name lab-junos-01/m);
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: "25.4R1" } }).files, []);
  }
});

test("EX4300 P/T profiles preserve factory RSTP and remove selected RJ45 member unit 0", () => {
  const profiles = juniper.devices.filter(({ model }) => model.startsWith("EX4300-"));
  assert.deepEqual(profiles.map(({ model, version, build, ports }) => [model, version, build, ports.length]), [
    ["EX4300-24T", "21.4R3-S11", "", 24], ["EX4300-48T", "21.4R3-S11", "", 48],
    ["EX4300-24P", "21.4R3-S11", "", 24], ["EX4300-48P", "21.4R3-S11", "", 48],
  ]);
  for (const device of profiles) {
    assert.ok(device.ports.every(({ role }) => role.includes("PoE") === device.model.endsWith("P")));
    assert.ok(device.sources.some(({ url }) => url.endsWith("CVE-2025-21590.json")));
    const last = device.ports.at(-1)!.name;
    const members = [...device.ports.slice(0, 15).map(({ name }) => name), last];
    const design = { factoryReviewed: "yes", vlans: "USERS 20 192.0.2.1/24",
      ports: "ae127 trunk USERS\nge-0/0/20 access USERS", lags: `ae127 active ${members.join(" ")}` };
    const input = project(device, design);
    const result = generate(input);
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.match(cli, /^set chassis aggregated-devices ethernet device-count 128$/m);
    assert.ok(cli.includes(`delete interfaces ${last} unit 0\nset interfaces ${last} ether-options 802.3ad ae127`));
    assert.match(cli, /^set interfaces ge-0\/0\/20 unit 0 family ethernet-switching interface-mode access$/m);
    assert.doesNotMatch(cli, /protocols rstp|delete interfaces ge-0\/0\/20/);
    assert.ok(juniper.generate(input, device).preflight.includes("show virtual-chassis status"));
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: "21.4R3-S10" } }).files, []);
    for (const invalid of [`ge-0/0/${device.ports.length}`, "ge-0/2/0", "et-0/1/0"]) {
      const result = generate(project(device, { ...design, lags: `ae127 active ge-0/0/0 ${invalid}` }));
      assert.equal(networkFile(result), undefined);
    }
  }
});

test("QFX5100 stages native 10G/40G banks and excludes breakout, VC and conflicting VLAN capacity", () => {
  const profiles = juniper.devices.filter(({ model }) => model.startsWith("QFX5100-"));
  assert.deepEqual(profiles.map(({ model, version, build, ports }) => [model, version, build, ports.length]), [
    ["QFX5100-24Q", "21.4R3-S10", "", 24], ["QFX5100-48S", "21.4R3-S10", "", 54],
    ["QFX5100-48T", "21.4R3-S10", "", 54], ["QFX5100-96S", "21.4R3-S10", "", 104],
  ]);
  for (const device of profiles) {
    const first = device.ports[0].name;
    const last = device.ports.at(-1)!.name;
    const first40G = device.ports.find(({ media }) => media === "40 GbE QSFP+")!.name;
    assert.equal(first, device.model.endsWith("24Q") ? "et-0/0/0" : "xe-0/0/0");
    assert.equal(last, `et-0/0/${device.ports.length - 1}`);
    assert.equal(first40G, `et-0/0/${device.model.endsWith("96S") ? 96 : device.model.endsWith("24Q") ? 0 : 48}`);
    assert.equal(device.ports[0].media, device.model.endsWith("48T") ? "10 GbE RJ45"
      : device.model.endsWith("24Q") ? "40 GbE QSFP+" : "10 GbE SFP+");
    const design = { factoryReviewed: "yes", vlans: "USERS 20 192.0.2.1/24",
      ports: "ae95 trunk USERS", lags: `ae95 active ${first40G} ${last}` };
    const input = project(device, design);
    const result = generate(input);
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.ok(cli.includes(`set interfaces ${last} ether-options 802.3ad ae95`));
    assert.match(cli, /^set chassis aggregated-devices ethernet device-count 96$/m);
    assert.match(cli, /^set protocols rstp interface ae95$/m);
    assert.doesNotMatch(cli, /^delete\b/m);
    assert.ok(juniper.generate(input, device).checks.some((check) => check.includes("family inet/DHCP")));
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: "21.4R3" } }).files, []);
    for (const member of [`${last}:0`, `et-0/0/${device.ports.length}`, "et-0/1/0", ...(first !== first40G ? [first] : [])]) {
      assert.equal(networkFile(generate(project(device, { ...design, lags: `ae95 active ${last} ${member}` }))), undefined);
    }
    assert.equal(networkFile(generate(project(device, { ...design, lags: design.lags.replace("ae95", "ae96"),
      ports: design.ports.replace("ae95", "ae96") }))), undefined);
    assert.equal(networkFile(generate(project(device, { ...design, factoryReviewed: "" }))), undefined);
    assert.equal(networkFile(generate(project(device, { ...design, vlans: "USERS 4093" }))), undefined);
  }
  const device = profiles.find(({ model }) => model === "QFX5100-48S")!;
  const vlans = Array.from({ length: 4089 }, (_, index) => `V${index + 2} ${index + 2}`).join("\n");
  const members = device.ports.slice(0, 32).map(({ name }) => name);
  const capacity = { factoryReviewed: "yes", vlans, ports: "ae0 access V2", lags: `ae0 active ${members.join(" ")}` };
  assert.match(networkFile(generate(project(device, capacity))) ?? "", /^set interfaces xe-0\/0\/31 ether-options 802.3ad ae0$/m);
  assert.equal(networkFile(generate(project(device, { ...capacity, lags: `${capacity.lags} xe-0/0/32` }))), undefined);
  assert.equal(networkFile(generate(project(device, { ...capacity, vlans: `${vlans}\nEXTRA 4094` }))), undefined);
});

test("EX4650, QFX5110 and QFX5120-48T render verified native xe and et port banks", () => {
  for (const [model, release, count, copper] of [
    ["EX4650-48Y", "24.4R2-S1", 56, false],
    ["QFX5110-48S", "25.2R2-S1", 52, false],
    ["QFX5120-48T", "25.2R2-S1", 54, true],
  ] as const) {
    const device = juniper.devices.find(({ model: sku, version }) => sku === model && version === release);
    assert.ok(device);
    assert.equal(device.ports.length, count);
    assert.ok(device.ports.every(({ name, media }, index) => index < 48
      ? name === `xe-0/0/${index}` && media === (copper ? "1/10 GbE RJ45" : "10 GbE SFP+")
      : name === `et-0/0/${index}` && media === "40/100 GbE QSFP28"));
    const last = `et-0/0/${count - 1}`;
    const design = { vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
      ports: "ae0 trunk USERS,VOICE\nae1 access VOICE\nxe-0/0/2 access USERS",
      lags: `ae0 active et-0/0/48 ${last}\nae1 passive xe-0/0/0 xe-0/0/47` };
    const input = project(device, design);
    assert.equal(networkFile(generate(input)), undefined);
    assert.match(juniper.fieldsForDevice?.(device).find(({ key }) => key === "factoryReviewed")?.hint ?? "", /unit 0 hoặc RSTP/);
    assert.deepEqual(generate({ ...input, device: { ...input.device, version: release.split("-")[0] } }).files, []);
    const result = generate(project(device, { ...design, factoryReviewed: "yes" }));
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.match(cli, /set interfaces ae0 aggregated-ether-options lacp active/);
    assert.match(cli, /set interfaces xe-0\/0\/47 ether-options 802\.3ad ae1/);
    assert.match(cli, /set interfaces xe-0\/0\/2 unit 0 family ethernet-switching interface-mode access/);
    assert.ok(cli.includes(`set interfaces ${last} ether-options 802.3ad ae0`));
    assert.match(cli, /set protocols rstp interface ae0\n/);
    assert.match(cli, /set vlans USERS l3-interface irb\.20/);
    assert.doesNotMatch(cli, /^(?:delete|commit)\b|set chassis fpc/mi);
    const preflight = result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "";
    assert.match(preflight, /show virtual-chassis status/);
    assert.match(preflight, /show configuration interfaces \| display inheritance/);
    for (const outside of ["xe-0/0/48", "ge-0/0/0", "et-0/0/0", `et-0/0/${count}`, `${last}:0`, "xe-1/0/0", "xe-0/0/9"]) {
      const invalid = generate(project(device, { ...design, factoryReviewed: "yes", lags: `ae0 active ${last} ${outside}` }));
      assert.ok(invalid.issues.some(({ path }) => path === "platform.lags"));
      assert.equal(networkFile(invalid), undefined);
    }
  }
});

test("QFX5120 sets RSTP on logical switching interfaces and avoids guessed factory deletes", () => {
  for (const [model, standalone, firstMember, lastMember] of [
    ["QFX5120-32C", "et-0/0/2", "et-0/0/0", "et-0/0/31"],
    ["QFX5120-48Y", "et-0/0/2", "et-0/0/48", "et-0/0/55"],
  ]) {
    const device = juniper.devices.find((entry) => entry.model === model)!;
    const design = {
      vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
      ports: `ae0 trunk USERS,VOICE\n${standalone} access USERS`,
      lags: `ae0 active ${firstMember} ${lastMember}`,
    };
    const unconfirmed = generate(project(device, design));
    assert.equal(networkFile(unconfirmed), undefined);
    assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.factoryReviewed"));
    const result = generate(project(device, { ...design, factoryReviewed: "yes" }));
    assert.deepEqual(result.issues, []);
    const cli = networkFile(result) ?? "";
    assert.doesNotMatch(cli, /^(delete|commit)\b/m);
    assert.ok(cli.includes("set interfaces ae0 aggregated-ether-options lacp active"));
    assert.ok(cli.includes("set interfaces irb unit 20 family inet address 192.0.2.1/24"));
    for (const member of [firstMember, lastMember]) {
      assert.ok(cli.includes(`set interfaces ${member} ether-options 802.3ad ae0`));
      assert.ok(!cli.includes(`set protocols rstp interface ${member}`));
    }
    for (const name of ["ae0", standalone]) assert.ok(cli.includes(`set protocols rstp interface ${name}`));
    for (const member of ["xe-0/0/0", "ge-0/0/0", `${lastMember}:0`, `et-0/0/${device.ports.length}`,
      ...(model === "QFX5120-48Y" ? ["et-0/0/1"] : [])]) {
      const bad = generate(project(device, { ...design, factoryReviewed: "yes", lags: `ae0 active ${firstMember} ${member}` }));
      assert.equal(networkFile(bad), undefined);
      assert.ok(bad.issues.some(({ path }) => path === "platform.lags"));
    }
  }
});
