import assert from "node:assert/strict";
import { test } from "node:test";
import { planAristaMlagNetwork } from "../src/aristaMlag.ts";
import { updateVsxNetwork } from "../src/arubaVsx.ts";
import { devices } from "../src/catalog.ts";
import { newDeployment } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { pairedSwitchBatchHeader, preparePairedSwitchBatch, type PairedSwitchSettings } from "../src/pairedSwitchBatch.ts";
import { renderVpcDownstream } from "../src/vpcDownstream.ts";
import { renderVsxDownstream } from "../src/vsxDownstream.ts";

const profiles = {
  "nexus-vpc": { model: "N9K-C93180YC-FX3", version: "10.4(8)M", prefix: "Ethernet1/", reserved: "48" },
  "aruba-vsx": { model: "JL624A", version: "10.16.1060", prefix: "1/1/", reserved: "41" },
  "arista-mlag": { model: "DCS-7010TX-48C", version: "4.34.9.2M", prefix: "Ethernet", reserved: "51" },
} as const;

const table = (...rows: string[][]) => [pairedSwitchBatchHeader, ...rows].map((row) => row.join("\t")).join("\n");

function fixture<K extends keyof typeof profiles>(kind: K) {
  const { model, version } = profiles[kind];
  const device = devices.find((entry) => entry.model === model && entry.version === version);
  const deployment = newDeployment(kind);
  assert.ok(device);
  assert.equal(deployment.kind, kind);
  return { device, settings: deployment as Extract<PairedSwitchSettings, { kind: K }> };
}

test("paired rows render native VLAN, one-sided or shared ports, and two-sided LACP on each platform", () => {
  for (const kind of ["nexus-vpc", "aruba-vsx", "arista-mlag"] as const) {
    const { device, settings } = fixture(kind);
    const mode = kind === "nexus-vpc" ? "active/non-nexus" : "active";
    const tagged = kind === "aruba-vsx" ? "tagged" : "";
    const source = table(
      ["port", "", "", "7-8", "7", "access", "20"],
      ["port", "", "", "", "11-12", "trunk", "20", "30", "", tagged],
      ["lacp", "10", "", "1-2", "3-4", "trunk", "20", "30", mode, tagged],
      ["port", "", "", "16", "", "shutdown"],
      ["vlan", "20", "USERS"], ["vlan", "30", "VOICE"],
    );
    const batch = preparePairedSwitchBatch(source, device, settings);
    assert.ok(!("error" in batch), "error" in batch ? `${kind}: ${batch.error}` : "");
    assert.equal(batch.addedVlans, 2);
    assert.equal(batch.addedPrimaryPorts, 5);
    assert.equal(batch.addedSecondaryPorts, 5);
    assert.equal(batch.addedLags, 1);
    const { prefix } = profiles[kind];
    let primary: string;
    let secondary: string;
    if (settings.kind === "nexus-vpc") {
      const native = renderVpcDownstream(device, { ...settings, ...batch.patch });
      assert.deepEqual(native.issues, []);
      ({ primary, secondary } = native);
      assert.match(primary, /interface port-channel 10\n no lacp graceful-convergence\n vpc 10/);
      assert.match(secondary, /channel-group 10 mode active/);
    } else if (settings.kind === "aruba-vsx") {
      const native = renderVsxDownstream(device, updateVsxNetwork(settings, batch.patch));
      assert.deepEqual(native.issues, []);
      ({ primary, secondary } = native);
      assert.match(primary, /interface lag 10 multi-chassis\n no routing\n vlan trunk native 20 tag\n vlan trunk allowed 20,30/);
      assert.match(secondary, /interface 1\/1\/12\n no routing\n vlan trunk native 20 tag/);
    } else {
      const native = planAristaMlagNetwork(device, { ...settings, ...batch.patch });
      assert.deepEqual(native.issues, []);
      primary = native.a.commands.join("\n");
      secondary = native.b.commands.join("\n");
      assert.match(primary, /interface Port-Channel10\n shutdown[\s\S]*? mlag 10/);
      assert.match(secondary, /channel-group 10 mode active/);
      assert.ok(!native.a.enable.includes("Ethernet16"));
    }
    for (const cli of [primary, secondary]) {
      assert.match(cli, /vlan 20\n name USERS\n exit\nvlan 30\n name VOICE/);
      assert.ok(cli.includes(`interface ${prefix}7\n`));
    }
    for (const port of [1, 2, 8, 16]) {
      assert.ok(primary.includes(`interface ${prefix}${port}\n`), kind);
      assert.ok(!secondary.includes(`interface ${prefix}${port}\n`), kind);
    }
    for (const port of [3, 4, 11, 12]) {
      assert.ok(secondary.includes(`interface ${prefix}${port}\n`), kind);
      assert.ok(!primary.includes(`interface ${prefix}${port}\n`), kind);
    }
    assert.ok(primary.includes(`interface ${prefix}16\n shutdown\n exit`), kind);
  }
});

test("paired batches fail atomically on member count, reserved peer links and overlapping assignments", () => {
  for (const kind of ["nexus-vpc", "aruba-vsx", "arista-mlag"] as const) {
    const { device, settings } = fixture(kind);
    const unchanged = { ...settings };
    const source = (row: string[]) => table(
      ["vlan", "20", "USERS"],
      ["port", "", "", "7-8", "6-7", "access", "20"],
      row,
    );
    for (const { row, error } of [
      { row: ["lacp", "10", "", "1-2", "3", "access", "20", "", "active"], error: /cùng số lượng/ },
      { row: ["lacp", "10", "", "1", "", "access", "20", "", "active"], error: /cả hai peer/ },
      { row: ["port", "", "", "", profiles[kind].reserved, "access", "20"], error: /keepalive|peer-link/ },
      { row: ["port", "", "", "", "7", "shutdown"], error: /Cổng .* đã gán/ },
    ]) {
      const result = preparePairedSwitchBatch(source(row), device, settings);
      assert.ok("error" in result);
      assert.match(result.error, /^Dòng 4 trong bảng · /);
      assert.match(result.error, error);
      assert.equal("patch" in result, false);
      assert.deepEqual(settings, unchanged);
    }
  }
});

test("paired batches append after raw rows, reuse an exact VLAN, and keep VSX draft and verification boundaries", () => {
  const { device, settings: empty } = fixture("aruba-vsx");
  const activeGateways = "20 192.0.2.2/24 192.0.2.3/24 192.0.2.1 02:00:00:00:00:20";
  const settings = { ...empty, vlans: "\r\n20 USERS\r\n", primaryPorts: "1 access 20\r\n", activeGateways,
    peerHostname: "lab-cx-b", keepalivePrimary: "198.51.100.4/31", systemMac: "02:00:00:00:00:72",
    prepReviewed: true, reviewed: true } as const;
  const batch = preparePairedSwitchBatch(table(
    ["vlan", "20", "USERS"], ["vlan", "30", "VOICE"],
    ["port", "", "", "2-3", "1", "access", "30"],
  ), device, settings);
  assert.ok(!("error" in batch), "error" in batch ? batch.error : "");
  assert.equal(batch.reusedVlans, 1);
  assert.equal(batch.patch.vlans, "\r\n20 USERS\r\n30 VOICE");
  assert.equal(batch.patch.primaryPorts, "1 access 20\r\n1/1/2-3 access 30");
  const deployment = updateVsxNetwork(settings, batch.patch);
  assert.equal(deployment.activeGateways, activeGateways);
  assert.equal(deployment.prepReviewed, true);
  assert.equal(deployment.reviewed, undefined);
  const { vendor, model, version, build } = device;
  const input = {
    device: { vendor, model, version, build, hostname: "lab-cx-a" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], deployment,
  } satisfies ProjectInput;
  const restored = readDraft(serializeDraft(input));
  assert.equal(restored.deployment?.kind, "aruba-vsx");
  assert.equal(restored.deployment.activeGateways, activeGateways);
  assert.equal(restored.deployment.primaryPorts, deployment.primaryPorts.replaceAll("\r\n", "\n"));
  assert.equal(restored.deployment.prepReviewed, undefined);
  assert.equal(restored.deployment.reviewed, undefined);
  assert.ok(!generate(restored).files.some(({ name }) => name.endsWith(".cli")));
});
