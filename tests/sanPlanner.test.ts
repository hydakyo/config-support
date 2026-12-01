import assert from "node:assert/strict";
import { test } from "node:test";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { planSanWwpnImport, planSanZone, sanFileName, sanZonePlannerOptions, updateSanPlatform } from "../src/platforms/san.ts";

function project(platform: Record<string, string> = {}, hostname = "lab-san-a"): ProjectInput {
  return {
    device: { vendor: "brocade", model: "G610", version: "9.2.2c1", build: "", hostname },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform,
  };
}

test("Excel WWPN import adds independently supplied A/B addresses and retains existing design text", () => {
  const existing = "ESX01,initiator,10:00:00:00:00:00:00:01\r\n";
  const input = project({ sanMode: "dual", sanEndpointsA: existing, sanZonesA: "ZONE_LATER,ESX01,ARRAY_P1" }, "");
  const text = "\uFEFFAlias\tVai trò\tWWPN A\tWWPN B\r\n" +
    "esx01\tInitiator\t1000000000000001\t1000000000000002\r\n" +
    "\r\nARRAY_P1\ttarget\t50:00:00:00:00:00:00:01\t5000000000000002\r\n" +
    "A_ONLY\ttarget\t5000000000000003\t\r\nB_ONLY\ttarget\t\t5000000000000004";
  const plan = planSanWwpnImport(input, text);
  assert.deepEqual(plan, {
    patch: {
      sanEndpointsA: existing + "ARRAY_P1,target,50:00:00:00:00:00:00:01\nA_ONLY,target,50:00:00:00:00:00:00:03",
      sanEndpointsB: "esx01,initiator,10:00:00:00:00:00:00:02\nARRAY_P1,target,50:00:00:00:00:00:00:02\nB_ONLY,target,50:00:00:00:00:00:00:04",
    },
    added: { A: 2, B: 3 },
  });
  assert.deepEqual(input.platform, { sanMode: "dual", sanEndpointsA: existing, sanZonesA: "ZONE_LATER,ESX01,ARRAY_P1" });
  assert.ok("patch" in plan);
  const updated = { ...input, platform: updateSanPlatform(input.platform, plan.patch) };
  assert.deepEqual(planSanWwpnImport(updated, text), { patch: {}, added: { A: 0, B: 0 } });
});

test("WWPN import blocks the full paste on a row or fabric conflict", () => {
  const input = project({
    sanMode: "dual",
    sanEndpointsA: "Existing,initiator,10:00:00:00:00:00:00:01\r\n\r\n",
    sanEndpointsB: "Array_B,target,50:00:00:00:00:00:00:01",
    sanZonesetA: "CONFIG_A",
  });
  const shared = "Alias\tRole\tWWPN A\tWWPN B\nGOOD\ttarget\t5000000000000004\t5000000000000005\n\n";
  for (const [badRow, error] of [
    ["existing\ttarget\t1000000000000006", /Dòng 4.*Fabric A.*Alias existing/],
    ["DUPLICATE\tinitiator\t1000000000000001", /Dòng 4.*Fabric A.*bị trùng/],
    ["CROSS\ttarget\t5000000000000001", /Dòng 4.*trùng giữa hai fabric/],
    ["BOTH\ttarget\t5000000000000006\t5000000000000006", /Dòng 4.*trùng giữa hai fabric/],
    ["BAD\ttarget\t1.00000E\+14", /Dòng 4.*WWPN/],
    ["CONFIG_A\ttarget\t5000000000000006", /Dòng 4.*tên cấu hình zoning/],
    ["UNSAFE;cfgclear\ttarget\t5000000000000006", /Dòng 4.*Alias/],
  ] as const) {
    const plan = planSanWwpnImport(input, shared + badRow);
    assert.ok("error" in plan, badRow);
    assert.match(plan.error, error);
    assert.equal(Object.hasOwn(plan, "patch"), false);
  }
  assert.deepEqual(planSanWwpnImport(project(), "P1\ttarget\t5000000000000006\t5000000000000007"),
    { error: "Dòng 1 · Chọn triển khai Fabric A/B để nhập WWPN B." });
  const unresolved = project({ sanEndpointsA: "P1,target,invalid" });
  assert.deepEqual(planSanWwpnImport(unresolved, "p1\ttarget\t5000000000000006"),
    { error: "Dòng 1 · Fabric A · Kiểm tra dòng đã khai báo cho alias p1." });
});

test("guided A/B zones use eligible matching aliases and each fabric's recorded spelling", () => {
  const input = project({
    sanMode: "dual",
    sanEndpointsA: "FRONT_HBA,initiator,1000000000000001\nARRAY_P1,target,5000000000000001\nA_ONLY,target,5000000000000003",
    sanEndpointsB: "front_hba,initiator,1000000000000002\narray_p1,target,5000000000000002\nARRAY_P2,target,5000000000000004",
    sanZonesetA: "z_front_hba",
    sanZonesB: "Z_FRONT_HBA_2,front_hba,array_p1\nZ_FRONT_HBA_3,front_hba,NOT_ADDED",
  }, "");
  assert.deepEqual(sanZonePlannerOptions(input, "both", "front_hba"), {
    initiators: ["FRONT_HBA"], targets: ["ARRAY_P1"], suggestion: "Z_FRONT_HBA_4",
  });
  assert.deepEqual(planSanZone(input, "both", "Z_FRONT_HBA_4", "front_hba", ["ARRAY_P1"]), {
    patch: { sanZonesA: "Z_FRONT_HBA_4,FRONT_HBA,ARRAY_P1",
      sanZonesB: "Z_FRONT_HBA_2,front_hba,array_p1\nZ_FRONT_HBA_3,front_hba,NOT_ADDED\nZ_FRONT_HBA_4,front_hba,array_p1" },
  });
  assert.deepEqual(planSanZone(input, "B", "ZONE_B", "front_hba", ["array_p1", "ARRAY_P2"]),
    { patch: { sanZonesB: "Z_FRONT_HBA_2,front_hba,array_p1\nZ_FRONT_HBA_3,front_hba,NOT_ADDED\nZONE_B,front_hba,array_p1+ARRAY_P2" } });
  assert.ok("error" in planSanZone(input, "both", "ZONE_X", "front_hba", ["array_p1", "ARRAY_P2"]));
  assert.ok("error" in planSanZone(input, "both", "ZONE_X", "front_hba", ["array_p1", "ARRAY_P1"]));
  assert.ok("error" in planSanZone(input, "both", "z_front_hba_2", "front_hba", ["array_p1"]));
});

test("guided zone targets exclude duplicate WWPNs across fabrics and require an explicitly correct role", () => {
  const input = project({
    sanMode: "dual",
    sanEndpointsA: "HOST,initiator,1000000000000001\nTARGET,target,5000000000000001\nOTHER,target,5000000000000002",
    sanEndpointsB: "HOST,initiator,1000000000000002\nTARGET,target,5000000000000001\nOTHER,initiator,1000000000000004",
  });
  assert.deepEqual(sanZonePlannerOptions(input, "both", "HOST").targets, []);
  assert.ok("error" in planSanZone(input, "both", "ZONE_PAIR", "HOST", ["TARGET"]));
  assert.ok("error" in planSanZone(input, "A", "ZONE_A", "OTHER", ["HOST"]));
});

test("guided entries round-trip and invalidate prior approval only for affected fabrics", () => {
  const input = project({
    sanMode: "dual", sanHostnameB: "lab-san-b", sanPortsA: "0-1", sanPortsB: "0-1",
    sanEndpointsA: "HOST,initiator,1000000000000001", sanEndpointsB: "HOST,initiator,1000000000000002\nDISK,target,5000000000000002",
    sanIsolatedA: "yes", sanActiveA: "yes", sanIsolatedB: "yes", sanActiveB: "yes",
  });
  const imported = planSanWwpnImport(input, "DISK\ttarget\t5000000000000001");
  assert.ok("patch" in imported);
  const edited = { ...input, platform: updateSanPlatform(input.platform, imported.patch) };
  assert.equal(edited.platform.sanActiveA, undefined);
  assert.equal(edited.platform.sanIsolatedB, "yes");
  const zoned = planSanZone(edited, "both", "Z_HOST", "HOST", ["DISK"]);
  assert.ok("patch" in zoned);
  const ready = { ...edited, platform: updateSanPlatform(edited.platform, zoned.patch) };
  assert.equal(ready.platform.sanIsolatedB, undefined);
  assert.equal(ready.platform.sanActiveB, undefined);
  const restored = readDraft(serializeDraft(ready));
  assert.deepEqual(restored.platform, ready.platform);
  const result = generate(restored);
  assert.match(result.previewBlocks.find(({ file }) => file === sanFileName("A", "zoning"))?.cli ?? "",
    /alicreate "DISK", "50:00:00:00:00:00:00:01"/);
  assert.match(result.previewBlocks.find(({ file }) => file === sanFileName("B", "zoning"))?.cli ?? "",
    /alicreate "DISK", "50:00:00:00:00:00:00:02"/);
  assert.equal(result.files.some(({ name }) => /-(?:activate|enable-ports)\.cli$/.test(name)), false);
});
