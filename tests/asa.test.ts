import assert from "node:assert/strict";
import { test } from "node:test";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { asa, renderAsaPlatform } from "../src/platforms/asa.ts";
import { parseCidr } from "../src/validator.ts";

const plan: ProjectInput = {
  device: { vendor: "cisco", model: "FPR-1150", version: "9.24(10)", build: "", hostname: "lab-asa" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
};
const plan1010: ProjectInput = { ...plan, device: { ...plan.device, model: "FPR-1010" } };
const design = { ports: "3 dmz 50 192.0.2.1/24", lags: "10 4-5", vlans: "Port-channel10 20 storage 50 198.51.100.1/24" };
const network = "02-interfaces.cli";
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;

test("ASA 9.24(10) generates a management baseline and keeps the factory interfaces separate", () => {
  for (const model of ["FPR-1120", "FPR-1140", "FPR-1150"]) {
    const result = generate({ ...plan, device: { ...plan.device, model } });
    assert.deepEqual(result.issues, []);
    assert.equal(result.device?.ports.length, 13);
    assert.deepEqual(result.device?.ports.filter(({ lacp }) => lacp).map(({ name }) => name),
      Array.from({ length: 10 }, (_, index) => `Ethernet1/${index + 3}`));
    assert.equal(file(result, "01-baseline.cli"), "configure terminal\nhostname lab-asa\nconsole timeout 5\nssh timeout 5\nlogging enable\nlogging buffered notifications\nend\n");
    assert.equal(file(result, network), undefined);
    assert.equal(result.device?.ports.filter(({ media }) => media.includes("10 GbE")).length, model === "FPR-1150" ? 2 : 0);
  }
  assert.equal(generate({ ...plan, device: { ...plan.device, version: "9.24(10)2" } }).files.length, 0);
});

test("1010 stages only eligible routed ports, preserves the factory interfaces and disables PoE on LACP members", () => {
  const result = generate({ ...plan1010, platform: {
    ports: "3 dmz 50 192.0.2.1/24", lags: "1 7-8", vlans: "4 20 storage 50 198.51.100.1/24", factoryReviewed: "yes",
  } });
  assert.deepEqual(result.issues, []);
  assert.equal(result.device?.ports.length, 9);
  assert.deepEqual(result.device?.ports.filter(({ vlan }) => vlan).map(({ name }) => name),
    Array.from({ length: 6 }, (_, index) => `Ethernet1/${index + 3}`));
  const cli = file(result, network) ?? "";
  assert.match(cli, /interface Ethernet1\/3\n shutdown\n no switchport\n nameif dmz/);
  assert.match(cli, /interface Ethernet1\/4\n shutdown\n no switchport\n exit/);
  assert.match(cli, /interface Ethernet1\/4\.20\n shutdown\n vlan 20/);
  for (const port of [7, 8]) {
    assert.match(cli, new RegExp(`interface Ethernet1/${port}\\n shutdown\\n no switchport\\n power inline never\\n channel-group 1 mode active`));
  }
  assert.doesNotMatch(cli, /no shutdown|interface Management1\/1|interface Vlan1|interface Ethernet1\/[12]\b/);
});

test("1010 rejects reserved ports, VLAN 1, Port-channel above 8 and overlaps with factory management", () => {
  for (const [field, input] of [
    ["ports", "1 dmz 50 192.0.2.1/24"], ["ports", "2 dmz 50 192.0.2.1/24"], ["ports", "9 dmz 50 192.0.2.1/24"],
    ["ports", "Management1/1 dmz 50 192.0.2.1/24"], ["ports", "3 dmz 50 192.168.45.2/24"],
    ["lags", "9 7-8"], ["vlans", "3 1 dmz 50 192.0.2.1/24"],
  ] as const) {
    const result = generate({ ...plan1010, platform: { [field]: input, factoryReviewed: "yes" } });
    assert.ok(result.issues.some(({ path, pending }) => path === `platform.${field}` && !pending), input);
    assert.equal(result.previewBlocks.some(({ file }) => file === network), false, input);
    assert.equal(file(result, network), undefined, input);
    assert.ok(file(result, "01-baseline.cli"));
  }
});

test("1010 respects the sixty named interfaces limit including three factory interface names", () => {
  const rows = Array.from({ length: 58 }, (_, index) => `3 ${index + 2} tenant-${index + 1} 50 10.${index + 1}.0.1/24`);
  const generateVlanCount = (count: number) => generate({ ...plan1010, platform: {
    vlans: rows.slice(0, count).join("\n"), factoryReviewed: "yes",
  } });
  assert.equal((file(generateVlanCount(57), network) ?? "").match(/^interface Ethernet1\/3\./gm)?.length, 57);
  const overLimit = generateVlanCount(58);
  assert.match(overLimit.issues.find(({ path, line }) => path === "platform.vlans" && line === 58)?.message ?? "", /tối đa 60 interface/);
  assert.equal(file(overLimit, network), undefined);
});

test("ASA rejects a VLAN subinterface tag already used on a different physical or port-channel parent", () => {
  for (const target of [plan, plan1010]) {
    const platform = { factoryReviewed: "yes", lags: "2 5-6", vlans: "3 20 dmz 50 192.0.2.1/24\nPort-channel2 20 storage 50 198.51.100.1/24" };
    const duplicate = generate({ ...target, platform });
    assert.ok(duplicate.issues.some(({ path, line }) => path === "platform.vlans" && line === 2));
    assert.equal(file(duplicate, network), undefined);
    assert.equal(duplicate.previewBlocks.some(({ file }) => file === network), false);
    const unique = generate({ ...target, platform: { ...platform, vlans: platform.vlans.replace("Port-channel2 20", "Port-channel2 21") } });
    assert.match(file(unique, network) ?? "", /interface Ethernet1\/3\.20[\s\S]*interface Port-channel2\.21/);
  }
});

test("ASA network design previews staged interfaces and VLANs before the review for file download", () => {
  const input = { ...plan, platform: design };
  const pending = generate(input);
  const preview = pending.previewBlocks.find(({ file }) => file === network)?.cli;
  assert.match(preview ?? "", /interface Ethernet1\/3\n shutdown\n nameif dmz\n security-level 50\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  assert.match(preview!, /interface Port-channel10\n shutdown[\s\S]*interface Ethernet1\/4\n shutdown\n channel-group 10 mode active[\s\S]*interface Port-channel10\.20\n shutdown\n vlan 20/);
  assert.doesNotMatch(preview!, /no shutdown|interface Management1\/1|^interface Ethernet1\/[12]\n|^\s*(?:route|nat|access-list|ssh) /m);
  assert.equal(file(pending, network), undefined);
  const confirmed = { ...input, platform: { ...design, factoryReviewed: "yes" } };
  assert.equal(file(generate(confirmed), network), preview);
  const restored = readDraft(serializeDraft(confirmed));
  assert.deepEqual(restored.platform, design);
  assert.equal(file(generate(restored), network), undefined);
});

test("invalid ASA network rows withhold every network block and leave the baseline available", () => {
  for (const patch of [
    { ports: "1 outside 0 192.0.2.1/24" }, { ports: "Ethernet1/13 dmz 60 192.0.2.1/24" },
    { ports: "3 inside 100 192.168.1.2/24" }, { ports: "3 dmz 100 192.168.1.2/24" },
    { lags: "10 3-4" }, { lags: "10 5+9" }, { lags: "10 4+4" }, { lags: "49 4-5" },
    { lags: "10 9+10" },
    { vlans: "Port-channel10 20 DMZ 70 198.51.100.1/24" }, { vlans: "Port-channel10 20 storage 50 192.0.2.3/24" },
    { vlans: "4 20 storage 50 198.51.100.1/24" }, { vlans: "Port-channel20 20 storage 50 198.51.100.1/24" },
    { vlans: "Port-channel10 20 storage 50 198.51.100.1/24\nPort-channel10 20 vault 50 203.0.113.1/24" },
    { ports: "3 dmz\u001b 50 192.0.2.1/24" },
  ]) {
    const result = generate({ ...plan, platform: { ...design, ...patch, factoryReviewed: "yes" } });
    assert.ok(result.issues.some(({ section, line }) => section === "interfaces" && line), JSON.stringify(patch));
    assert.equal(result.previewBlocks.some(({ file }) => file === network), false);
    assert.equal(file(result, network), undefined);
    assert.match(file(result, "01-baseline.cli") ?? "", /hostname lab-asa/);
  }
});

test("1150 permits LACP on the two optical ports with the same 1/10 GbE capability", () => {
  const result = generate({ ...plan, platform: { ...design, lags: "10 9+11" } });
  assert.match(result.previewBlocks.find(({ file }) => file === network)?.cli ?? "",
    /interface Ethernet1\/9\n shutdown\n channel-group 10 mode active[\s\S]*interface Ethernet1\/11\n shutdown\n channel-group 10 mode active/);
});

test("ASA optional NTP and console values are validated independently", () => {
  const valid = generate({ ...plan, platform: { consoleTimeout: "10", ntpPrimary: "192.0.2.123", ntpSecondary: "198.51.100.123" } });
  assert.match(file(valid, "01-baseline.cli") ?? "", /console timeout 10[\s\S]*ntp server 192\.0\.2\.123 prefer\nntp server 198\.51\.100\.123/);
  const invalid = generate({ ...plan, platform: { consoleTimeout: "5\nno logging enable", ntpPrimary: "192.0.2.123", ntpSecondary: "192.0.2.123" } });
  assert.deepEqual(invalid.issues.map(({ path }) => path), ["platform.consoleTimeout", "platform.ntpSecondary"]);
  assert.equal(file(invalid, "01-baseline.cli"), undefined);
});

const ha = {
  control: "Ethernet1/7", state: "ethernet1/8",
  linkSubnets: [parseCidr("203.0.113.1/30")!, parseCidr("203.0.113.5/30")!],
};
const asa1150 = asa.devices.find(({ model }) => model === "FPR-1150")!;
const haDesign = { ...design, ports: "3 dmz 50 192.0.2.1/24 192.0.2.2", vlans: "Port-channel10 20 storage 50 198.51.100.1/24 198.51.100.2" };

test("ASA HA previews standby IPs and staged data ports before network approval", () => {
  const input = { ...plan, platform: haDesign };
  const pending = renderAsaPlatform(input, asa1150, ha);
  const preview = pending.previewBlocks?.find(({ file }) => file === network)?.cli ?? "";
  assert.match(preview, /interface Ethernet1\/3\n shutdown\n nameif dmz\n security-level 50\n ip address 192\.0\.2\.1 255\.255\.255\.0 standby 192\.0\.2\.2/);
  assert.match(preview, /interface Port-channel10\.20\n shutdown\n vlan 20\n nameif storage\n security-level 50\n ip address 198\.51\.100\.1 255\.255\.255\.0 standby 198\.51\.100\.2/);
  assert.doesNotMatch(preview, /failover|no shutdown|interface Ethernet1\/[78]\b/);
  assert.equal(pending.blocks.find(({ file }) => file === network), undefined);
  assert.ok(pending.issues.some(({ path, pending }) => path === "platform.factoryReviewed" && pending));

  const confirmed = renderAsaPlatform({ ...input, platform: { ...haDesign, factoryReviewed: "yes" } }, asa1150, ha);
  assert.deepEqual(confirmed.issues, []);
  assert.equal(confirmed.blocks.find(({ file }) => file === network)?.cli, preview);
  const standalone = generate(input);
  assert.ok(standalone.issues.some(({ path }) => path === "platform.ports"));
  assert.equal(standalone.previewBlocks.find(({ file }) => file === network), undefined);
});

test("ASA HA allows /31 point-to-point data without standby and supports standby on routed Port-channel", () => {
  const input = { ...plan, platform: { ports: "3 transit 0 192.0.2.0/31", lags: "10 4-5 storage 50 198.51.100.1/24 198.51.100.2" } };
  const pending = renderAsaPlatform(input, asa1150, ha);
  const preview = pending.previewBlocks?.find(({ file }) => file === network)?.cli ?? "";
  assert.match(preview, /ip address 192\.0\.2\.0 255\.255\.255\.254\n exit/);
  assert.match(preview, /interface Port-channel10\n shutdown\n nameif storage\n security-level 50\n ip address 198\.51\.100\.1 255\.255\.255\.0 standby 198\.51\.100\.2/);
});

test("ASA HA rejects link and reserved name reuse, intersecting subnets, and invalid standby addresses", () => {
  for (const [section, row] of [
    ["ports", "7 dmz 50 192.0.2.1/24 192.0.2.2"],
    ["ports", "Ethernet1/8 dmz 50 192.0.2.1/24 192.0.2.2"],
    ["lags", "10 6-7"],
    ["lags", "10 6+8"],
    ["vlans", "7 20 storage 50 198.51.100.1/24 198.51.100.2"],
    ["vlans", "Ethernet1/8 20 storage 50 198.51.100.1/24 198.51.100.2"],
    ["ports", "3 Fo_Control 50 192.0.2.1/24 192.0.2.2"],
    ["vlans", "Port-channel10 20 FO_STATE 50 198.51.100.1/24 198.51.100.2"],
    ["ports", "3 dmz 50 203.0.113.65/24 203.0.113.66"],
    ["ports", "3 dmz 50 203.0.113.5/30 203.0.113.6"],
    ["ports", "3 dmz 50 192.0.2.1/24"],
    ["ports", "3 dmz 50 192.0.2.1/24 192.0.2.1"],
    ["ports", "3 dmz 50 192.0.2.1/24 192.0.3.2"],
    ["ports", "3 dmz 50 192.0.2.1/24 192.0.2.0"],
    ["ports", "3 dmz 50 192.0.2.1/24 192.0.2.255"],
    ["ports", "3 dmz 50 192.0.2.1/24 192.0.2.2/24"],
    ["ports", "3 dmz 50 192.0.2.0/31 192.0.2.1"],
  ] as const) {
    const output = renderAsaPlatform({ ...plan, platform: { ...haDesign, [section]: row, factoryReviewed: "yes" } }, asa1150, ha);
    assert.ok(output.issues.some(({ path, pending }) => path === `platform.${section}` && !pending), row);
    assert.equal(output.previewBlocks?.find(({ file }) => file === network), undefined, row);
    assert.equal(output.blocks.find(({ file }) => file === network), undefined, row);
    assert.ok(output.blocks.find(({ file }) => file === "01-baseline.cli"));
  }
});
