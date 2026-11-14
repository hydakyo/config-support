import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { comware } from "../src/platforms/comware.ts";

const [compact, large, hi] = comware.devices;
const lab = (platform: Record<string, string> = {}, device = compact): ProjectInput => ({
  device: { vendor: device.vendor, model: device.model, version: device.version, build: device.build, hostname: "lab-5140" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform,
});
const find = (result: ReturnType<typeof comware.generate>, file: string) =>
  result.blocks.find((block) => block.file === file)?.cli;

const network = {
  vlans: "20 USERS 192.0.2.1/24\n30 VOICE",
  ports: "GigabitEthernet1/0/3 access 20\nGigabitEthernet1/0/4 shutdown",
  lacp: "1 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30",
  factoryReviewed: "yes",
};

test("Comware uses exact release and SKU-specific Ethernet port numbering", () => {
  assert.equal(compact.model, "JL828A");
  assert.equal(large.model, "JL829A");
  assert.equal(compact.build, "R6351P02-US");
  assert.equal(compact.ports.length, 28);
  assert.equal(large.ports.length, 52);
  assert.equal(compact.ports.at(-1)?.name, "Ten-GigabitEthernet1/0/28");
  assert.equal(large.ports.at(-1)?.name, "Ten-GigabitEthernet1/0/52");
  assert.deepEqual(comware.generate(lab({}, large), large).issues, []);
  const wrong = lab();
  wrong.device.build = "R6351P02";
  assert.equal(comware.generate(wrong, compact).blocks.length, 0);
  assert.equal(comware.generate(lab(), large).blocks.length, 0);
});

test("Comware outputs console-ready baseline with no credentials, save or listener enable", () => {
  const result = comware.generate(lab(), compact);
  assert.deepEqual(result.issues, []);
  assert.equal(find(result, "01-baseline.cli"), [
    "system-view", "sysname lab-5140", "undo telnet server enable", "undo ip http enable",
    "line aux 0", " idle-timeout 5 0", " quit", "line class vty", " idle-timeout 5 0", " quit",
    "info-center enable", "stp global enable", "return", "",
  ].join("\n"));
  assert.ok(result.preflight.every((command) => command.startsWith("display ")));
  assert.equal(find(result, "02-interfaces.cli"), undefined);
});

test("5520 HI R8M25A uses its release-specific REST HTTP syntax and copper interfaces", () => {
  assert.equal(hi.model, "R8M25A");
  assert.equal(hi.version, "7.1.070");
  assert.equal(hi.build, "R6530P03");
  assert.equal(hi.ports.length, 24);
  assert.equal(hi.ports.at(-1)?.name, "GigabitEthernet1/0/24");
  const input = lab({ ...network, dns: "192.0.2.53", sntp: "192.0.2.123" }, hi);
  input.device.hostname = "lab-5520";
  const result = comware.generate(input, hi);
  assert.deepEqual(result.issues, []);
  const baseline = find(result, "01-baseline.cli")!;
  assert.match(baseline, /^sysname lab-5520\nundo telnet server enable\nundo restful http enable$/m);
  assert.doesNotMatch(baseline, /undo ip http enable|^ntp-service enable/m);
  assert.match(baseline, /dns server 192\.0\.2\.53\nclock protocol ntp\nsntp unicast-server 192\.0\.2\.123\nsntp enable/);
  assert.ok(result.preflight.includes("display current-configuration"));
  assert.equal(result.preflight.includes("display ip http"), false);
  assert.ok(result.controls?.every(({ url }) => url?.includes("5520-HI")));
  const interfaces = find(result, "02-interfaces.cli")!;
  assert.match(interfaces, /lacp default-selected-port disable\ninterface bridge-aggregation 1\n link-aggregation mode dynamic/);
  assert.match(interfaces, /interface GigabitEthernet1\/0\/2\n port link-aggregation group 1/);
  assert.match(interfaces, /interface vlan-interface 20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  for (const port of ["GigabitEthernet1/0/25", "GigabitEthernet2/0/1", "Ten-GigabitEthernet1/0/25"]) {
    const invalid = comware.generate(lab({ ...network, ports: `${port} access 20` }, hi), hi);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"), port);
    assert.equal(find(invalid, "02-interfaces.cli"), undefined, port);
  }
  const wrong = { ...input, device: { ...input.device, build: "R6530P03-US" } };
  assert.equal(comware.generate(wrong, hi).blocks.length, 0);
});

test("5520 HI sibling SKUs use their own copper port counts and preserve PoE settings", () => {
  for (const [model, count, poe] of [["R8M26A", 48, false], ["R8M28A", 24, true], ["R8M29A", 48, true]] as const) {
    const selected = comware.devices.find((device) => device.model === model)!;
    assert.equal(selected.version, "7.1.070");
    assert.equal(selected.build, "R6530P03");
    assert.equal(selected.ports.length, count);
    assert.equal(selected.ports.at(-1)?.name, `GigabitEthernet1/0/${count}`);
    assert.equal(selected.ports.at(-1)?.role, poe ? "Data PoE+" : "Data");
    const valid = comware.generate(lab({ ...network, ports: `GigabitEthernet1/0/${count} access 20` }, selected), selected);
    assert.deepEqual(valid.issues, [], model);
    assert.match(find(valid, "01-baseline.cli")!, /undo restful http enable/);
    assert.ok(find(valid, "02-interfaces.cli")?.includes(`interface GigabitEthernet1/0/${count}\n port link-type access`));
    assert.match(find(valid, "02-interfaces.cli")!, /port link-aggregation group 1/);
    assert.doesNotMatch(valid.blocks.map(({ cli }) => cli).join("\n"), /^\s*(?:undo )?poe\b/m);
    assert.ok(valid.checks.some((check) => check.includes(model)));
    const invalid = comware.generate(lab({ ...network, ports: `GigabitEthernet1/0/${count + 1} access 20` }, selected), selected);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
    assert.equal(find(invalid, "02-interfaces.cli"), undefined);
  }
});

test("5510 HI exact US release stages dynamic copper LAGs for verified peer activation", () => {
  for (const [model, count, poe] of [["JH145A", 24, false], ["JH146A", 48, false], ["JH147A", 24, true], ["JH148A", 48, true]] as const) {
    const device = comware.devices.find((entry) => entry.model === model)!;
    assert.equal(device.version, "7.1.070");
    assert.equal(device.build, "R3507P18-US");
    assert.equal(device.ports.length, count);
    assert.equal(device.ports.at(-1)?.name, `GigabitEthernet1/0/${count}`);
    assert.equal(device.ports.at(-1)?.role, poe ? "Data PoE+" : "Data");
    const input = lab({
      ...network,
      ports: `GigabitEthernet1/0/${count} access 20`,
      lacp: "1024 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30",
      dns: "192.0.2.53",
      sntp: "192.0.2.123",
    }, device);
    const result = comware.generate(input, device);
    assert.deepEqual(result.issues, [], model);
    const baseline = find(result, "01-baseline.cli")!;
    assert.match(baseline, /undo telnet server enable\nundo restful http enable/);
    assert.match(baseline, /dns server 192\.0\.2\.53\nclock protocol ntp\nsntp unicast-server 192\.0\.2\.123\nsntp enable/);
    const interfaces = find(result, "02-interfaces.cli")!;
    assert.ok(interfaces.includes(`interface GigabitEthernet1/0/${count}\n port link-type access\n port access vlan 20`));
    assert.match(interfaces, /interface bridge-aggregation 1024\n shutdown\n link-aggregation mode dynamic\n quit\ninterface GigabitEthernet1\/0\/1\n port link-aggregation group 1024/);
    assert.match(interfaces, /interface bridge-aggregation 1024\n port link-type trunk\n port trunk permit vlan 20 30/);
    assert.match(interfaces, /interface vlan-interface 20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
    assert.doesNotMatch(interfaces, /lacp default-selected-port|undo shutdown|^\s*(?:save|reset|reboot|commit|poe)\b/m);
    assert.ok(result.preflight.includes("display irf") && result.preflight.includes("display current-configuration"));
    assert.ok(result.checks.some((item) => item.includes("undo shutdown") && item.includes("Bridge-Aggregation1024")));
    assert.ok(comware.fieldsForDevice?.(device).find((field) => field.key === "lacp")?.hint?.includes("shutdown"));
    assert.equal(result.preflight.includes("display port-configuration-mode status"), count === 48);
    assert.equal(comware.fieldsForDevice?.(device).find((field) => field.key === "factoryReviewed")?.hint?.includes("mode 0 hoặc 1"), count === 48);

    for (const [path, values] of [
      ["ports", { ports: `GigabitEthernet1/0/${count + 1} access 20` }],
      ["ports", { ports: "Ten-GigabitEthernet1/0/1 access 20" }],
      ["lacp", { lacp: "1025 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30" }],
      ["factoryReviewed", { factoryReviewed: "" }],
    ] as const) {
      const invalid = comware.generate(lab({ ...input.platform, ...values }, device), device);
      assert.ok(invalid.issues.some((issue) => issue.path === `platform.${path}`), model);
      assert.equal(find(invalid, "02-interfaces.cli"), undefined);
      assert.equal(invalid.checks.some((item) => item.includes("Bridge-Aggregation1024")), false);
    }
    const wrong = { ...input, device: { ...input.device, build: "R3507P18" } };
    assert.equal(comware.generate(wrong, device).blocks.length, 0);
  }
});

test("Comware generates optional DNS and client-only SNTP from validated addresses", () => {
  const result = comware.generate(lab({ dns: "192.0.2.53,192.0.2.54", sntp: "192.0.2.123", idle: "10" }), compact);
  assert.deepEqual(result.issues, []);
  const cli = find(result, "01-baseline.cli")!;
  assert.match(cli, /idle-timeout 10 0/);
  assert.match(cli, /dns server 192\.0\.2\.53\ndns server 192\.0\.2\.54/);
  assert.match(cli, /clock protocol ntp\nsntp unicast-server 192\.0\.2\.123\nsntp enable/);
  assert.doesNotMatch(cli, /^ntp-service enable/m);
  const invalidInputs: Record<string, string>[] = [
    { dns: "192.0.2.1\nreturn" }, { sntp: "127.0.0.1" }, { dns: "192.0.2.1,192.0.2.1" }, { idle: "0" },
  ];
  for (const platform of invalidInputs) {
    const invalid = comware.generate(lab(platform), compact);
    assert.ok(invalid.issues.length);
    assert.equal(invalid.blocks.length, 0);
  }
});

test("Comware creates VLANs before access ports, LACP before group attributes, and SVI with netmask", () => {
  const result = comware.generate(lab(network), compact);
  assert.deepEqual(result.issues, []);
  const cli = find(result, "02-interfaces.cli")!;
  assert.match(cli, /^system-view\nvlan 20\n name USERS\n quit\nvlan 30/m);
  assert.match(cli, /interface GigabitEthernet1\/0\/3\n port link-type access\n port access vlan 20/);
  assert.match(cli, /interface GigabitEthernet1\/0\/4\n shutdown/);
  assert.match(cli, /lacp default-selected-port disable\ninterface bridge-aggregation 1\n link-aggregation mode dynamic\n quit/);
  assert.match(cli, /interface GigabitEthernet1\/0\/1\n port link-aggregation group 1[\s\S]*interface bridge-aggregation 1\n port link-type trunk\n port trunk permit vlan 20 30\n port trunk pvid vlan 20\n undo port trunk permit vlan 1/);
  assert.match(cli, /interface vlan-interface 20\n ip address 192\.0\.2\.1 255\.255\.255\.0\n quit\nreturn\n$/);
  assert.doesNotMatch(cli, /^\s*(?:save|reset|reboot|commit)\b/m);
});

test("Comware preserves baseline when network confirmation, VLAN, port, or LACP input fails", () => {
  const cases: Record<string, string>[] = [
    { factoryReviewed: "" },
    { ports: "GigabitEthernet1/0/1 access 20" },
    { ports: "Ten-GigabitEthernet1/0/29 access 20" },
    { ports: "GigabitEthernet1/0/3 trunk 20 30" },
    { ports: "GigabitEthernet1/0/3 trunk 20 all" },
    { ports: "GigabitEthernet1/0/3 access 20\nreturn" },
    { lacp: "1 GigabitEthernet1/0/1,Ten-GigabitEthernet1/0/25 access 20" },
    { vlans: "20 USERS 192.0.2.1/24\n30 VOICE 192.0.2.3/24" },
  ];
  for (const change of cases) {
    const result = comware.generate(lab({ ...network, ...change }), compact);
    assert.ok(result.issues.some((issue) => issue.section === "interfaces"));
    assert.equal(find(result, "02-interfaces.cli"), undefined);
    assert.ok(find(result, "01-baseline.cli"));
  }
});

test("Comware expands access and trunk ranges to canonical interfaces for each SKU", () => {
  const fields = { vlans: "20 USERS\n30 VOICE", factoryReviewed: "yes" };
  const ports = "gigabitethernet1/0/1-3 access 20\nTen-GigabitEthernet1/0/25-28 trunk 20 20,30";
  const result = comware.generate(lab({ ...fields, ports }), compact);
  assert.deepEqual(result.issues, []);
  const cli = find(result, "02-interfaces.cli") ?? "";
  assert.deepEqual([...cli.matchAll(/^interface (\S+)$/gm)].map(([, name]) => name), [
    "GigabitEthernet1/0/1", "GigabitEthernet1/0/2", "GigabitEthernet1/0/3",
    "Ten-GigabitEthernet1/0/25", "Ten-GigabitEthernet1/0/26", "Ten-GigabitEthernet1/0/27", "Ten-GigabitEthernet1/0/28",
  ]);
  assert.match(cli, /interface GigabitEthernet1\/0\/3\n port link-type access\n port access vlan 20/);
  assert.match(cli, /interface Ten-GigabitEthernet1\/0\/28\n port link-type trunk\n port trunk permit vlan 20 30\n port trunk pvid vlan 20\n undo port trunk permit vlan 1/);
  assert.equal(find(comware.generate(lab({ ...fields, ports }, hi), hi), "02-interfaces.cli"), undefined);
  const invalidRows: Record<string, string>[] = [
    { ports: "GigabitEthernet1/0/23-25 access 20" },
    { ports: "Ten-GigabitEthernet1/0/28-29 access 20" },
    { ports: "GigabitEthernet1/0/1-3 access 20\nGIGABITETHERNET1/0/3 access 20" },
    { ports: "GigabitEthernet1/0/1-3 access 20", lacp: "1 GigabitEthernet1/0/3,GigabitEthernet1/0/4 access 20" },
    { ports, factoryReviewed: "" },
  ];
  for (const patch of invalidRows) {
    const blocked = comware.generate(lab({ ...fields, ...patch }), compact);
    assert.ok(find(blocked, "01-baseline.cli"));
    assert.equal(find(blocked, "02-interfaces.cli"), undefined);
  }
});
