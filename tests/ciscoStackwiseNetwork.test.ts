import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { cisco, renderCiscoStackwise } from "../src/platforms/cisco.ts";
import { supportsStackwise } from "../src/stackwiseCatalog.ts";

function device(model = "C9300-24T", version = "17.18.4") {
  const entry = cisco.devices.find((candidate) => candidate.model === model && candidate.version === version);
  assert.ok(entry);
  return entry;
}

function input(target: DeviceCatalogEntry, platform: Record<string, string>): ProjectInput {
  return { device: { ...target, hostname: "lab-stack-01" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform };
}

const vlans = "20,USERS,192.0.2.1/24\n30,VOICE";

test("StackWise renders one baseline and a cross-stack network using built-in ports of both members", () => {
  for (const count of [24, 48]) {
    for (const version of ["17.18.4", "17.18.5"]) {
      const target = device(`C9300-${count}T`, version);
      const request = input(target, {
        ntp: "192.0.2.123", vlans,
        ports: "1:1-3+2:1-3,access,20,,Desk\nG1/0/4-GigabitEthernet 1/0/5+Gi2/0/4-5,trunk,20+30,30,Uplink",
        lacp: `10,active,1:${count - 1}-${count}+Gi2/0/${count},trunk,20+30,30,To-Core`,
      });
      const result = renderCiscoStackwise(request, target);
      assert.deepEqual(result.issues, []);
      assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
      const [{ cli: baseline }, { cli: network }] = result.blocks;
      assert.equal(baseline, cisco.generate(request, target).blocks[0].cli);
      assert.match(baseline, /^configure terminal\nhostname lab-stack-01\n/);
      assert.doesNotMatch(`${baseline}${network}`, /^(?:reload|switch [12] |write memory|copy running-config)/m);
      assert.match(network, /^configure terminal\nvlan 20\n name USERS\n exit\nvlan 30\n name VOICE\n exit\n/);
      assert.match(network, /^interface Gi2\/0\/3\n switchport\n switchport mode access\n switchport access vlan 20\n/m);
      assert.match(network, /^interface Gi2\/0\/5\n switchport\n switchport mode trunk\n switchport trunk native vlan 30\n switchport trunk allowed vlan 20,30\n/m);
      assert.match(network, new RegExp(`^interface Gi2/0/${count}\\n(?: [^\\n]+\\n)+ channel-group 10 mode active$`, "m"));
      assert.equal([...network.matchAll(/^ channel-group 10 mode active$/gm)].length, 3);
      assert.equal([...network.matchAll(/^interface Port-channel10$/gm)].length, 1);
      assert.match(network, /interface Vlan20\n ip address 192\.0\.2\.1 255\.255\.255\.0\n no shutdown\n exit\nend\n$/);
      assert.deepEqual([...result.switching!.usedPorts], [
        "Gi1/0/1", "Gi1/0/2", "Gi1/0/3", "Gi2/0/1", "Gi2/0/2", "Gi2/0/3",
        "Gi1/0/4", "Gi1/0/5", "Gi2/0/4", "Gi2/0/5", `Gi1/0/${count - 1}`, `Gi1/0/${count}`, `Gi2/0/${count}`,
      ]);
      assert.ok(result.preflight.includes("show switch stack-ports summary"));
      assert.ok(result.preflight.includes("show redundancy"));
    }
  }
});

test("StackWise rejects ambiguous, out-of-model and unsupported paths with physical row numbers", () => {
  for (const [count, selection, diagnostic] of [
    [24, "1-24", /Chỉ rõ member/],
    [24, "2:24-25", /Gi2\/0\/25 chưa hỗ trợ/],
    [48, "2:48-49", /Gi2\/0\/49 chưa hỗ trợ/],
    [24, "3:1-4", /Chỉ rõ member/],
    [24, "Gi2/1/1", /Gi2\/1\/1 chưa hỗ trợ/],
    [24, "Gi1/0/7-Gi2/0/7", /một member/],
  ] as const) {
    const target = device(`C9300-${count}T`);
    const result = renderCiscoStackwise(input(target, { vlans, ports: `1:6,access,20\n\n${selection},access,20` }), target);
    assert.ok(result.issues.some(({ path, line, message }) =>
      path === "platform.ports" && line === 3 && diagnostic.test(message)), selection);
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("StackWise-1T expands shorthand using the native SFP28 or multigigabit port type", () => {
  for (const [model, prefix, count] of [
    ["C9300X-12Y", "Twe", 12],
    ["C9300X-24Y", "Twe", 24],
    ["C9300X-24HX", "Te", 24],
    ["C9300X-48HX", "Te", 48],
    ["C9300X-48TX", "Te", 48],
  ] as const) {
    for (const version of ["17.15.6", "17.18.4"]) {
      const target = device(model, version);
      assert.ok(supportsStackwise(target));
      assert.equal(supportsStackwise({ ...target, version: "17.18.5" }), false);
      const group = `10,active,1:${count}+${prefix}2/0/${count},trunk,20+30,30`;
      const request = input(target, { vlans, ports: "1:1-4+2:1-4,access,20", lacp: group });
      const result = renderCiscoStackwise(request, target);
      assert.deepEqual(result.issues, []);
      assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
      const network = result.blocks[1].cli;
      assert.ok(network.includes(`interface ${prefix}2/0/4\n switchport\n switchport mode access`));
      assert.ok(network.includes(`interface ${prefix}1/0/${count}\n`));
      assert.ok(network.includes(`interface ${prefix}2/0/${count}\n`));
      assert.equal([...network.matchAll(/^ channel-group 10 mode active$/gm)].length, 2);
      assert.doesNotMatch(network, /^interface Gi/m);
      for (const [renderer, ports, diagnostic] of [
        [renderCiscoStackwise, `2:${count + 1},access,20`, `${prefix}2/0/${count + 1}`],
        [renderCiscoStackwise, `${prefix}2/1/1,access,20`, `${prefix}2/1/1`],
        [cisco.generate, `${prefix}2/0/1,access,20`, `${prefix}2/0/1`],
      ] as const) {
        const invalid = input(target, { vlans, ports, lacp: group });
        const invalidResult = renderer(invalid, target);
        assert.ok(invalidResult.issues.some(({ path, message }) => path === "platform.ports" && message.includes(diagnostic)));
        assert.ok(invalidResult.blocks.every(({ file }) => file !== "02-interfaces.cli"));
      }
    }
  }
});

test("StackWise enforces canonical overlaps and Catalyst LACP conditions", () => {
  const target = device();
  for (const [ports, lacp, diagnostic] of [
    ["2:4,access,20", "10,active,1:4+G2/0/4,access,20", /Gi2\/0\/4 đã được gán/],
    ["", "10,active,1:4+Gi1/0/4,access,20", /Gi1\/0\/4 bị lặp/],
    ["", "10,active,1:4-11+2:4,access,20", /2–8 cổng/],
    ["", "10,active,1:4+2:4,trunk,20+30,40", /VLAN đã khai báo/],
    ["", "10,active,1:4+2:25,access,20", /Gi2\/0\/25 chưa hỗ trợ/],
  ] as const) {
    const result = renderCiscoStackwise(input(target, { vlans, ports, lacp: `\n${lacp}` }), target);
    assert.ok(result.issues.some(({ path, line, message }) =>
      path === "platform.lacp" && line === 2 && diagnostic.test(message)), lacp);
    assert.ok(result.blocks.every(({ file }) => file !== "02-interfaces.cli"));
  }
});

test("Only the exact StackWise targets use member 2 and standalone remains isolated", () => {
  const target = device();
  const request = input(target, { vlans, ports: "Gi2/0/1-2,access,20" });
  assert.deepEqual(renderCiscoStackwise(request, target).issues, []);
  const standalone = cisco.generate(request, target);
  assert.ok(standalone.issues.some(({ path, line, message }) =>
    path === "platform.ports" && line === 1 && message.includes("Cổng Gi2/0/1 chưa hỗ trợ")));
  assert.deepEqual(standalone.blocks.map(({ file }) => file), [undefined]);

  for (const entry of [device("C9200CX-8P-2X2G", "17.18.5"), device("C9500-24Y4C", "17.18.5")]) {
    const result = renderCiscoStackwise(input(entry, { vlans }), entry);
    assert.deepEqual(result.issues.map(({ path }) => path), ["deployment.kind"]);
    assert.deepEqual(result.blocks, []);
  }
  assert.deepEqual(renderCiscoStackwise(request, device("C9300-48T")).blocks, []);
});
