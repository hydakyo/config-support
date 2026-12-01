import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { catalogTopologyLabels, supportsCatalogTopology, type CatalogTopology } from "../src/catalogTopology.ts";
import type { DeviceCatalogEntry } from "../src/model.ts";

function entry(model: string, version: string, revision?: string): DeviceCatalogEntry {
  const device = devices.find((item) => item.model === model && item.version === version && item.hardwareRevision === revision);
  assert.ok(device, `${model} ${version} ${revision ?? ""}`);
  return device;
}

test("a topology search distinguishes the switch pairing method and exact OS release", () => {
  const c1000 = entry("C1000-24T-4G-L", "15.2(7)E14");
  assert.ok(supportsCatalogTopology(c1000, "c1000-single-ip"));
  assert.ok(!supportsCatalogTopology(c1000, "cisco-stackwise"));
  assert.ok(!supportsCatalogTopology(entry(c1000.model, "15.2(7)E13"), "c1000-single-ip"));
  assert.ok(!supportsCatalogTopology(entry("C1200-24T-4G", "4.1.9.94"), "c1300-stack"));
  assert.ok(supportsCatalogTopology(entry("C1300-24T-4X", "4.1.9.94"), "c1300-stack"));
  const pa = entry("PA-440", "11.1.16-h5");
  assert.ok(supportsCatalogTopology(pa, "panos-ha"));
  assert.ok(!supportsCatalogTopology(entry(pa.model, "11.1.16-h1"), "panos-ha"));
});

test("FortiLink topology search separates controller hardware, managed pairs, legacy FGCP and revisions", () => {
  const full = entry("FG-201G", "7.6.8");
  const previous = entry(full.model, "7.6.6");
  assert.ok(supportsCatalogTopology(previous, "fortilink-split"));
  assert.ok(!supportsCatalogTopology(previous, "fgcp-fortilink"));
  assert.ok(!supportsCatalogTopology(previous, "fortilink-mclag"));
  assert.ok(supportsCatalogTopology(full, "fgcp-fortilink-mclag"));
  assert.ok(!supportsCatalogTopology({ ...full, build: previous.build }, "fgcp-fortilink-mclag"));
  assert.ok(!supportsCatalogTopology(entry("FS-124F", "7.6.8"), "fortilink-managed"));
  const legacy = entry("FG-1800F", "7.6.6");
  assert.ok(supportsCatalogTopology(legacy, "fortigate-ha"));
  assert.ok(!supportsCatalogTopology(legacy, "fortilink-managed"));
  const fg90 = entry("FG-90G", "7.6.8", "Rev2");
  assert.ok(supportsCatalogTopology({ ...fg90 }, "fortigate-ha"));
  assert.ok(!supportsCatalogTopology({ ...fg90, hardwareRevision: undefined }, "fortigate-ha"));
});

test("the catalog exposes only SAN dual fabrics for Fibre Channel switches and every search option has a target", () => {
  const kinds = Object.keys(catalogTopologyLabels) as CatalogTopology[];
  const fos = entry("G610", "9.2.2c1");
  assert.deepEqual(kinds.filter((kind) => supportsCatalogTopology(fos, kind)), ["san-dual"]);
  assert.ok(!supportsCatalogTopology({ ...fos, version: "unlisted" }, "san-dual"));
  const nexus = entry("N9K-C93180YC-FX3", "10.4(8)M");
  assert.ok(!supportsCatalogTopology(nexus, "san-dual"));
  assert.ok(supportsCatalogTopology(nexus, "nexus-vpc"));
  for (const kind of kinds) {
    assert.ok(devices.some((device) => supportsCatalogTopology(device, kind)), kind);
  }
});
