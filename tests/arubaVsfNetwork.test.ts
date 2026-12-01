import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { aruba, renderArubaVsf } from "../src/platforms/aruba.ts";

function target(model = "JL724A", version = "10.16.1060"): DeviceCatalogEntry {
  const device = aruba.devices.find((entry) => entry.model === model && entry.version === version);
  assert.ok(device, `${model} ${version}`);
  return device;
}

function project(device: DeviceCatalogEntry, platform: ProjectInput["platform"] = {}): ProjectInput {
  return { device: { ...device, hostname: "cx-vsf-access" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform };
}

const profiles = [
  ["JL724A", 24, 48],
  ["JL726A", 48, 48],
  ["JL725A", 24, 48],
  ["JL727A", 48, 48],
  ["JL668A", 24, 256],
  ["JL667A", 48, 256],
  ["JL666A", 24, 256],
  ["JL665A", 48, 256],
  ["JL658A", 24, 256], ["JL659A", 48, 256], ["JL660A", 24, 256], ["JL661A", 48, 256],
  ["JL662A", 24, 256], ["JL663A", 48, 256], ["JL664A", 24, 256], ["JL762A", 48, 256],
] as const;

test("AOS-CX VSF stages model-aware ranges, cross-member LACP and SVI on one logical switch", () => {
  for (const [model, copper, lagLimit] of profiles) {
    const device = target(model);
    const uplink = copper + 3;
    const input = project(device, {
      serviceVrf: "mgmt", dns: "192.0.2.53", stp: "enable",
      vlans: "20 USERS\r\n30 VOICE",
      ports: `1:1-3+2/1/1-3 access 20\n2:${copper}-${copper} trunk 20 tagged 20,30\n1:5 shutdown`,
      lags: `10 active 1:${uplink},2/1/${uplink} trunk 20 tagged 20,30`,
      svis: "30 192.0.2.30/24",
    });
    const output = renderArubaVsf(input, device);
    assert.deepEqual(output.issues, [], model);
    assert.deepEqual(output.blocks.slice(0, -1), aruba.generate(input, device).blocks.filter(({ file }) => file !== "02-interfaces.cli"));
    assert.equal(output.switching?.lag.maxGroups, lagLimit);
    assert.equal(output.switching?.lag.maxMembers, 16);
    assert.ok(["show vsf", "show vsf link", "show vsf topology", "show interface mgmt"].every((line) => output.preflight.includes(line)));
    const poe = ["JL725A", "JL727A", "JL666A", "JL665A", "JL659A", "JL660A", "JL661A", "JL662A"].includes(model);
    assert.equal(output.preflight.includes("show power-over-ethernet brief"), poe);
    assert.equal(output.checks.some((line) => line.includes("PoE") && line.includes("từng member")), poe);
    assert.ok(output.checks.some((line) => line.includes("Conductor")));
    assert.ok(output.checks.every((line) => !line.includes("chạy độc lập")));
    const network = output.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    const layer2 = lagLimit === 256 ? "\\n no routing" : "";
    assert.match(network, new RegExp(`interface lag 10${layer2}\\n lacp mode active\\n vlan trunk native 20 tag\\n vlan trunk allowed 20,30`));
    assert.match(network, new RegExp(`interface 1/1/${uplink}\\n lag 10[\\s\\S]*interface 2/1/${uplink}\\n lag 10`));
    for (const member of [1, 2]) {
      for (const port of [1, 2, 3]) assert.match(network, new RegExp(`interface ${member}/1/${port}${layer2}\\n vlan access 20`));
      for (const reserve of [copper + 1, copper + 2]) assert.doesNotMatch(network, new RegExp(`^interface ${member}/1/${reserve}$`, "m"));
    }
    assert.match(network, new RegExp(`interface 2/1/${copper}${layer2}\\n vlan trunk native 20 tag`));
    assert.match(network, /interface 1\/1\/5\n shutdown/);
    assert.match(network, /interface vlan 30\n ip address 192\.0\.2\.30\/24/);
    assert.doesNotMatch(network, /^\s*(?:vsf|reload|write memory|interface mgmt)\b/m);
  }
});

test("AOS-CX VSF blocks ring links, dedicated management and wrong members from every network action", () => {
  for (const [model, copper] of profiles) {
    const device = target(model);
    const invalid = [
      { field: "ports", row: `1:${copper + 1} access 1` },
      { field: "ports", row: `2/1/${copper + 2} shutdown` },
      { field: "ports", row: `2/1/${copper}-${copper + 3} trunk 1 tagged 1` },
      { field: "ports", row: "mgmt shutdown" },
      { field: "ports", row: "1/1/1-2/1/1 access 1" },
      { field: "ports", row: "1-3 access 1" },
      { field: "ports", row: `2:${copper + 5} access 1` },
      { field: "ports", row: "3/1/1 access 1" },
      { field: "lags", row: `10 active 1:${copper + 3},2:${copper + 2} access 1` },
      { field: "lags", row: "10 active 1:1+mgmt access 1" },
      { field: "lags", row: "10 active 1:1+3/1/1 access 1" },
    ];
    for (const { field, row } of invalid) {
      const result = renderArubaVsf(project(device, { [field]: `\r\n${row}` }), device);
      assert.ok(result.issues.some(({ path, line, severity }) => path === `platform.${field}` && severity === "error" && line === 2), `${model} ${row}`);
      assert.equal(result.blocks.length, 1, row);
    }
  }
});

test("AOS-CX VSF validates LACP member ranges, same media and canonical collisions", () => {
  const device = target("JL726A");
  const good = renderArubaVsf(project(device, { lags: "128 active 1:1-8 + 2:1-8 access 1" }), device);
  assert.deepEqual(good.issues, []);
  assert.equal(good.switching?.usedPorts.size, 16);
  assert.match(good.blocks[1].cli, /interface 2\/1\/8\n lag 128/);
  const invalid: Record<string, string>[] = [
    { lags: "128 active 1:1-8+2:1-9 access 1" },
    { lags: "128 active 1:1+1/1/1 access 1" },
    { lags: "128 active 1:1+2:52 access 1" },
    { lags: "128 active 1:1+2:1 access 1\n128 active 1:2+2:2 access 1" },
    { lags: "128 active 1:1+2:1 access 1", ports: "2/1/1 access 1" },
  ];
  for (const values of invalid) {
    const bad = renderArubaVsf(project(device, values), device);
    assert.ok(bad.issues.some(({ path, severity }) => path === "platform.lags" && severity === "error"), JSON.stringify(values));
    assert.equal(bad.blocks.length, 1);
  }
});

test("AOS-CX VSF requires the exact supported tuple and keeps standalone presets isolated", () => {
  for (const device of [target("JL724A", "10.13.1000"), target("JL725A", "10.13.1000"), target("JL725B", "10.13.1000"), target("R8N85A"), target("JL624A")]) {
    const unsupported = renderArubaVsf(project(device), device);
    assert.equal(unsupported.blocks.length, 0);
    assert.ok(unsupported.issues.some(({ path, severity }) => path === "deployment.kind" && severity === "error"));
  }
  const device = target();
  assert.equal(renderArubaVsf(project(device), target("JL667A")).blocks.length, 0);
  const alteredBuild = project(device);
  alteredBuild.device.build = "wrong";
  assert.equal(renderArubaVsf(alteredBuild, device).blocks.length, 0);
  const standalone = aruba.generate(project(device, { ports: "1/1/25 access 1" }), device);
  assert.ok(standalone.issues.every(({ severity }) => severity === "warning"));
  assert.match(standalone.blocks[1].cli, /interface 1\/1\/25\n vlan access 1/);
  const unsupportedStandalone = aruba.generate(project(device, { ports: "2/1/1 access 1" }), device);
  assert.ok(unsupportedStandalone.issues.some(({ severity }) => severity === "error"));
  assert.equal(unsupportedStandalone.blocks.length, 1);
});
