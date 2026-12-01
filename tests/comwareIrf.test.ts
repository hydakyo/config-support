import assert from "node:assert/strict";
import { test } from "node:test";
import {
  comwareIrfHardware, comwareIrfMadFile, comwareIrfMadPair, comwareIrfNetworkDevice,
  comwareIrfRenumberFile, comwareIrfSetupFiles, planComwareIrfNetwork, supportsComwareIrf,
} from "../src/comwareIrf.ts";
import { newDeployment } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { comware } from "../src/platforms/comware.ts";

function target(model = "JL828A") {
  const device = comware.devices.find((entry) => entry.model === model);
  assert.ok(device);
  return device;
}

function project(model = "JL828A") {
  const deployment = newDeployment("comware-irf");
  assert.equal(deployment.kind, "comware-irf");
  return {
    device: { ...target(model), hostname: "irf-access" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform: { idle: "7", dns: "192.0.2.53" },
    deployment: { ...deployment, madVlan: "3900", madAddress: "192.0.2.5/30" },
  } satisfies ProjectInput;
}

function mutations(input: ProjectInput) {
  return generate(input).files.filter(({ name }) => name.endsWith(".cli"));
}

test("Comware IRF uses the exact two 5140 EI profiles and per-SKU links", () => {
  for (const [model, copper] of [["JL828A", 24], ["JL829A", 48]] as const) {
    const device = target(model);
    assert.ok(supportsComwareIrf(device));
    assert.equal(supportsComwareIrf({ ...device, build: "R6351P02" }), false);
    assert.equal(supportsComwareIrf({ ...device, version: "7.1.071" }), false);
    assert.deepEqual(comwareIrfHardware(device), {
      ports: [`Ten-GigabitEthernet1/0/${copper + 3}`, `Ten-GigabitEthernet1/0/${copper + 4}`],
      madPort: `GigabitEthernet1/0/${copper}`,
    });
    const networkDevice = comwareIrfNetworkDevice(device);
    assert.equal(networkDevice.ports.length, 2 * (copper + 1));
    assert.ok(networkDevice.ports.some(({ name }) => name === `Ten-GigabitEthernet2/0/${copper + 2}`));
    assert.ok(!networkDevice.ports.some(({ name }) => name === `GigabitEthernet2/0/${copper}`));
  }
  assert.equal(supportsComwareIrf(target("JH145A")), false);
  assert.deepEqual(mutations(project("R8M25A")), []);
});

test("Comware IRF gates renumber, per-chassis link bindings, MAD and shared exports in order", () => {
  for (const [sku, copper] of [["JL828A", 24], ["JL829A", 48]] as const) {
    const input = project(sku);
    const { deployment } = input;
    assert.deepEqual(mutations(input), []);
    const preview = Object.fromEntries(generate(input).previewBlocks.map(({ file, cli }) => [file, cli]));
    const stale = { ...deployment, renumbered: true, formed: true, reviewed: true } as const;
    assert.deepEqual(mutations({ ...input, deployment: stale }), []);
    deployment.prepReviewed = true;
    assert.deepEqual(mutations(input).map(({ name }) => name), [comwareIrfRenumberFile]);
    assert.equal(mutations(input)[0].text, "system-view\nirf member 1 renumber 2\n");
    deployment.renumbered = true;
    const setups = mutations(input);
    assert.deepEqual(setups.map(({ name }) => name), comwareIrfSetupFiles);
    for (const index of [0, 1]) {
      const id = index + 1;
      const port = `Ten-GigabitEthernet ${id}/0/${copper + 3}`;
      const cmd = setups[index].text;
      assert.ok(cmd.includes(`irf member ${id} priority ${id === 1 ? 32 : 1}`));
      assert.ok(cmd.includes(`interface ${port}\n shutdown\n quit`));
      assert.ok(cmd.includes(`irf-port ${id}/1\n port group interface ${port}\n quit`));
      assert.ok(cmd.includes(`irf-port ${id}/2\n port group interface Ten-GigabitEthernet ${id}/0/${copper + 4}`));
      assert.ok(cmd.includes(`interface ${port}\n undo shutdown\n quit`));
      assert.doesNotMatch(cmd, /^\s*(?:reboot|save|irf-port-configuration active)$/m);
    }
    deployment.formed = true;
    const mad = mutations(input);
    assert.deepEqual(mad.map(({ name }) => name), [comwareIrfMadFile]);
    for (const member of [1, 2]) {
      assert.ok(mad[0].text.includes(`interface GigabitEthernet ${member}/0/${copper}\n port link-type access\n port access vlan 3900\n undo stp enable`));
    }
    assert.match(mad[0].text, /interface vlan-interface 3900\n mad bfd enable\n mad ip address 192\.0\.2\.5 30 member 1\n mad ip address 192\.0\.2\.6 30 member 2/);
    assert.doesNotMatch(mad[0].text, /^\s*ip address /m);
    deployment.reviewed = true;
    const baseline = mutations(input);
    assert.deepEqual(baseline.map(({ name }) => name), ["05-irf-baseline.cli"]);
    assert.deepEqual(preview, {
      [comwareIrfRenumberFile]: "system-view\nirf member 1 renumber 2\n",
      ...Object.fromEntries([...setups, ...mad, ...baseline].map(({ name, text }) => [name, text])),
    });
    assert.match(baseline[0].text, /sysname irf-access[\s\S]*idle-timeout 7 0[\s\S]*dns server 192\.0\.2\.53/);
    assert.match(generate(input).files.find(({ name }) => name === "review-checklist.md")?.text ?? "",
      new RegExp(`Ten-GigabitEthernet1/0/${copper + 3} \\| Ten-GigabitEthernet2/0/${copper + 4}`));
  }
});

test("Comware IRF generates a single network file with cross-member access/trunk and LACP", () => {
  const input = project();
  const { deployment } = input;
  Object.assign(deployment, {
    prepReviewed: true, renumbered: true, formed: true, reviewed: true,
    vlans: "20 USERS\n30 VOICE 198.51.100.1/24",
    ports: "GigabitEthernet1/0/1-3+GigabitEthernet2/0/1-3 access 20\nTen-GigabitEthernet2/0/25-26 trunk 20 20,30",
    lacp: "10 GigabitEthernet1/0/10,GigabitEthernet2/0/10 trunk 20 20,30",
  });
  const output = generate(input);
  assert.deepEqual(output.issues, []);
  const cli = output.files.find(({ name }) => name === "06-irf-interfaces.cli")?.text ?? "";
  const invalidBaseline = generate({ ...input, platform: { ...input.platform, dns: "invalid" } });
  assert.ok(invalidBaseline.issues.some(({ path }) => path === "platform.dns"));
  assert.ok(!invalidBaseline.files.some(({ name }) => name.includes("baseline")));
  assert.ok(!invalidBaseline.previewBlocks.some(({ file }) => file.includes("baseline")));
  assert.equal(invalidBaseline.files.find(({ name }) => name === "06-irf-interfaces.cli")?.text, cli);
  assert.equal(invalidBaseline.previewBlocks.find(({ file }) => file === "06-irf-interfaces.cli")?.cli, cli);
  const pending = generate({ ...input, deployment: { ...deployment, prepReviewed: undefined, renumbered: undefined, formed: undefined, reviewed: undefined } });
  assert.ok(!pending.files.some(({ name }) => name.endsWith(".cli")));
  assert.equal(pending.previewBlocks.find(({ file }) => file === "06-irf-interfaces.cli")?.cli, cli);
  for (const member of [1, 2]) {
    for (const port of [1, 2, 3]) {
      assert.ok(cli.includes(`interface GigabitEthernet${member}/0/${port}\n port link-type access\n port access vlan 20`));
    }
    assert.ok(cli.includes(`interface GigabitEthernet${member}/0/10\n port link-aggregation group 10`));
  }
  assert.match(cli, /lacp default-selected-port disable\ninterface bridge-aggregation 10\n link-aggregation mode dynamic/);
  assert.match(cli, /interface Ten-GigabitEthernet2\/0\/26\n port link-type trunk\n port trunk permit vlan 20 30/);
  assert.match(cli, /interface vlan-interface 30\n ip address 198\.51\.100\.1 255\.255\.255\.0/);
  assert.doesNotMatch(cli, /3900|irf-port|mad bfd enable/);
  assert.deepEqual(output.switching?.vlans.map(({ id }) => id), ["1", "20", "30"]);
  assert.ok(output.switching?.usedPorts.has("GigabitEthernet2/0/10"));
  assert.ok(output.switching?.lag.groups.has("10"));
});

test("Comware IRF blocks all network output for reserved ports, wrong members, reused ports and MAD overlap", () => {
  const input = project();
  const base = { ...input.deployment, prepReviewed: true, renumbered: true, formed: true, reviewed: true, vlans: "20 USERS" } as const;
  const cases = [
    { ports: "GigabitEthernet2/0/23-24 access 20" },
    { ports: "Ten-GigabitEthernet1/0/27 access 20" },
    { ports: "GigabitEthernet3/0/1 access 20" },
    { ports: "1-5 access 20" },
    { ports: "GigabitEthernet1/0/1 trunk 20 20,3900" },
    { lacp: "10 Ten-GigabitEthernet1/0/25,Ten-GigabitEthernet2/0/28 access 20" },
    { ports: "GigabitEthernet2/0/1 access 20", lacp: "10 GigabitEthernet1/0/1,GigabitEthernet2/0/1 access 20" },
    { vlans: "3900 USER" },
    { vlans: "20 USERS 192.0.2.33/24" },
  ];
  for (const patch of cases) {
    const deployment = { ...base, ...patch };
    const projectInput = { ...input, deployment };
    assert.ok(planComwareIrfNetwork(input.device, deployment).issues.length > 0, JSON.stringify(patch));
    assert.deepEqual(mutations(projectInput).map(({ name }) => name), ["05-irf-baseline.cli"]);
    assert.ok(!generate(projectInput).previewBlocks.some(({ file }) => file === "06-irf-interfaces.cli"));
  }
  for (const patch of [{ madVlan: "1" }, { madVlan: "3900\nquit" }, { madAddress: "192.0.2.5/30\nquit" },
    { madAddress: "192.0.2.4/30" }, { madAddress: "192.0.2.7/30" }, { madAddress: "169.254.0.1/30" },
    { madAddress: "192.0.2.5/24" }]) {
    assert.deepEqual(mutations({ ...input, deployment: { ...base, ...patch } }), [], JSON.stringify(patch));
  }
  assert.equal(comwareIrfMadPair("192.0.2.6/30")?.b, "192.0.2.5");
});

test("Comware IRF accounts for the reserved BFD MAD SVI and 5140 EI local LAG capacity", () => {
  const input = project("JL829A");
  const { deployment } = input;
  const svis = Array.from({ length: 32 }, (_, index) => `${index + 2} VLAN${index + 2} 198.18.${index}.1/24`);
  const local = Array.from({ length: 15 }, (_, index) => {
    const first = 2 * index + 1;
    return `${index + 1} GigabitEthernet2/0/${first},GigabitEthernet2/0/${first + 1} access 1`;
  });
  const plan = planComwareIrfNetwork(input.device, { ...deployment, vlans: svis.join("\n"), lacp: local.join("\n") });
  assert.deepEqual(plan.issues.map(({ path, line }) => [path, line]), [["deployment.vlans", 32], ["deployment.lacp", 15]]);
  assert.equal(plan.choices.lag.groups.size, 14);
});

test("Comware IRF draft saves the design and requires fresh console checks after restoration", () => {
  const input = project();
  Object.assign(input.deployment, { prepReviewed: true, renumbered: true, formed: true, reviewed: true,
    vlans: "20 USERS", ports: "GigabitEthernet2/0/1-2 access 20" });
  const text = serializeDraft(input);
  assert.doesNotMatch(text, /prepReviewed|renumbered|formed|reviewed/);
  const restored = readDraft(text);
  assert.equal(restored.deployment?.kind, "comware-irf");
  assert.equal(restored.deployment.madAddress, "192.0.2.5/30");
  assert.equal(restored.deployment.ports, "GigabitEthernet2/0/1-2 access 20");
  assert.deepEqual(mutations(restored), []);
});
