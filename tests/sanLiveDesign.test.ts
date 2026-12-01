import assert from "node:assert/strict";
import { test } from "node:test";
import { readWorkspaceDraft, serializeWorkspaceDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { invalidateLiveInterfaceReviews, planLiveInterfaces, resultWithLiveInterfaces } from "../src/liveInterfaceDesign.ts";
import { planLiveSan, type SanAliasEntry, type SanZoneDraft } from "../src/liveSanDesign.ts";
import type { ProjectInput } from "../src/model.ts";
import { sanFileName } from "../src/platforms/san.ts";
import { readSanZoning, sanZoningTargetKey } from "../src/sanZoningObservation.ts";

const input: ProjectInput = {
  device: { vendor: "brocade", model: "G610", version: "9.2.2c1", build: "", hostname: "lab-san-a" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
  platform: { sanMode: "dual", sanHostnameB: "lab-san-b", sanPortsA: "0-1", sanPortsB: "0-1" },
};

const aliases: SanAliasEntry[] = [
  { id: 0, name: "HOST", role: "initiator", a: "1000000000000001", b: "1000000000000002" },
  { id: 1, name: "DISK", role: "target", a: "5000000000000001", b: "5000000000000002" },
];
const zone: SanZoneDraft = { id: 2, requestedScope: "both", initiator: "host", targets: ["disk"] };

test("an invalid enhanced zone edit withdraws A evidence and commit CLI without affecting B", () => {
  const project: ProjectInput = { ...input, device: { ...input.device, vendor: "cisco", model: "DS-C9124V-K9", version: "9.4(5)" },
    platform: { ...input.platform, sanPortsA: "1", sanPortsB: "2", sanVsanA: "100", sanVsanB: "200",
      sanMdsZoningModeA: "enhanced ", sanMdsZoningModeB: "enhanced", sanIsolatedA: "yes", sanIsolatedB: "yes", sanActiveA: "yes", sanActiveB: "yes" } };
  const device = generate(project).device!;
  const observation = (hostname: string, vsan: string, zoneset: string, suffix: string) => ({
    targetKey: sanZoningTargetKey(device, hostname, vsan, "enhanced"),
    zoning: { zoneset, defaultDeny: true, zones: [{ name: "Z_HOST", wwpns: [`10:00:00:00:00:00:00:${suffix}`, `50:00:00:00:00:00:00:${suffix}`] }] },
  });
  project.sanZoningObservations = {
    A: observation("lab-san-a", "100", "ZSET_lab_san_a", "01"), B: observation("lab-san-b", "200", "ZSET_lab_san_b", "02"),
  };
  const base = generate(project);
  const zoneA = { ...zone, requestedScope: "A" as const };
  const zoneB = { ...zone, requestedScope: "B" as const, id: 3 };
  const valid = { "san-aliases": aliases, "san-zone": [zoneA, zoneB] };
  const before = planLiveInterfaces(project, base, valid);
  assert.ok(resultWithLiveInterfaces(project, base, before).files.some(({ name }) => name === sanFileName("A", "enable")));
  const broken = planLiveInterfaces(project, base, { ...valid, "san-zone": [{ ...zoneA, targets: ["missing"] }, zoneB] });
  const result = resultWithLiveInterfaces(project, base, broken);
  assert.ok(!result.files.some(({ name }) => name === sanFileName("A", "commit")));
  assert.ok(!result.previewBlocks.some(({ file }) => file === sanFileName("A", "commit")));
  assert.ok(result.files.some(({ name }) => name === sanFileName("B", "enable")));
  const edited = invalidateLiveInterfaceReviews(project, device, before, broken);
  assert.equal(edited.sanZoningObservations?.A, undefined);
  assert.equal(edited.sanZoningObservations?.B, project.sanZoningObservations.B);
  assert.equal(edited.platform?.sanActiveA, undefined);
  assert.equal(edited.platform?.sanActiveB, "yes");
});

test("live zone output uses edited WWPNs and keeps each row's suggested name independent of its own output", () => {
  const emptyZone: SanZoneDraft = { id: 0, requestedScope: "both", initiator: "", targets: [] };
  const zones = [emptyZone, zone, { ...zone, id: 3 }];
  const first = planLiveSan(input, aliases, zones);
  assert.equal(first.zoneOptions[2].suggestion, "Z_HOST");
  assert.equal(first.zoneOptions[3].suggestion, "Z_HOST_2");
  assert.deepEqual(first.zoneMessages, {});
  assert.equal(first.project.platform?.sanZonesA, "Z_HOST,HOST,DISK\nZ_HOST_2,HOST,DISK");
  assert.equal(first.project.platform?.sanZonesB, first.project.platform?.sanZonesA);
  assert.equal(input.platform?.sanEndpointsA, undefined);

  const next = planLiveSan(input, aliases.map((alias) => alias.id === 1 ? { ...alias, b: "5000000000000003" } : alias), zones);
  const result = generate(next.project);
  assert.match(result.previewBlocks.find(({ file }) => file === sanFileName("A", "zoning"))?.cli ?? "", /50:00:00:00:00:00:00:01/);
  const b = result.previewBlocks.find(({ file }) => file === sanFileName("B", "zoning"))?.cli ?? "";
  assert.match(b, /50:00:00:00:00:00:00:03/);
  assert.doesNotMatch(b, /50:00:00:00:00:00:00:02/);
  assert.equal(next.zoneOptions[2].suggestion, first.zoneOptions[2].suggestion);
  assert.equal(result.files.some(({ name }) => name === sanFileName("A", "activate")), false);
});

test("invalid live aliases block their affected fabric and cross-fabric duplicates block both", () => {
  const badB = aliases.map((alias) => alias.id === 1 ? { ...alias, b: "bad" } : alias);
  const onlyA = planLiveSan(input, badB, [{ ...zone, requestedScope: "A" }]);
  assert.match(onlyA.aliasMessage ?? "", /Dòng 2.*Fabric B.*WWPN/);
  assert.deepEqual(onlyA.blockedSides, ["B"]);
  assert.equal(onlyA.project.platform?.sanZonesA, "Z_HOST,HOST,DISK");
  assert.equal(onlyA.project.platform?.sanEndpointsB, undefined);

  const duplicate = aliases.map((alias) => alias.id === 1 ? { ...alias, b: alias.a } : alias);
  const cross = planLiveSan(input, duplicate, []);
  assert.match(cross.aliasMessage ?? "", /trùng giữa hai fabric/);
  assert.deepEqual(cross.blockedSides, ["A", "B"]);
  assert.equal(cross.project, input);
});

test("removing a live target or breaking a zone name marks only the zone's fabric and excludes the invalid row", () => {
  const manualB = { ...zone, id: 3, name: "NAME_B", requestedScope: "B" as const };
  const plan = planLiveSan(input, aliases, [
    { ...zone, requestedScope: "A", targets: [] },
    manualB,
  ]);
  assert.deepEqual(plan.blockedSides, ["A"]);
  assert.match(plan.zoneMessages[zone.id], /Chọn ít nhất một alias target/);
  assert.equal(plan.project.platform?.sanZonesA, undefined);
  assert.equal(plan.project.platform?.sanZonesB, "NAME_B,HOST,DISK");

  const corrected = planLiveSan(input, aliases, [{ ...zone, requestedScope: "A", name: "bad;zone" }, manualB]);
  assert.deepEqual(corrected.blockedSides, ["A"]);
  assert.match(corrected.zoneMessages[zone.id], /tên zone riêng/);
  assert.equal(corrected.project.platform?.sanZonesA, undefined);
  assert.equal(corrected.project.platform?.sanZonesB, plan.project.platform?.sanZonesB);
});

const extraAliases: SanAliasEntry[] = [
  { id: 5, name: "HOST_2", role: "initiator", a: "1000000000000003", b: "1000000000000004" },
  { id: 6, name: "DISK_2", role: "target", a: "5000000000000003", b: "5000000000000004" },
];
const batch: SanZoneDraft = { id: 4, requestedScope: "both", initiator: "", targets: ["disk_2", "disk"],
  batch: { initiators: ["host_2", "host"], layout: "per-pair" } };

test("selecting a SAN group generates independent live CLI across FOS and MDS before export confirmation", () => {
  const configurations: ProjectInput[] = [
    input,
    { ...input, device: { ...input.device, vendor: "dell", model: "DS-6610B" } },
    { ...input, device: { ...input.device, vendor: "cisco", model: "DS-C9124V-K9", version: "9.4(5)" },
      platform: { ...input.platform, sanPortsA: "fc1/1", sanPortsB: "fc1/2", sanVsanA: "10", sanVsanB: "20" } },
  ];
  const expected = [
    "Z_HOST_DISK,HOST,DISK", "Z_HOST_DISK_2,HOST,DISK_2",
    "Z_HOST_2_DISK,HOST_2,DISK", "Z_HOST_2_DISK_2,HOST_2,DISK_2",
  ].join("\n");
  for (const project of configurations) {
    const base = generate(project);
    const values = { "san-aliases": [...aliases, ...extraAliases], "san-zone": [batch] };
    const live = planLiveInterfaces(project, base, values);
    assert.equal(live.kind, "san");
    assert.equal(live.san.zoneCounts[4], 4);
    assert.equal(live.project.platform?.sanZonesA, expected);
    assert.equal(live.project.platform?.sanZonesB, expected);
    const result = resultWithLiveInterfaces(project, base, live);
    const a = result.previewBlocks.find(({ file }) => file === sanFileName("A", "zoning"))?.cli ?? "";
    const b = result.previewBlocks.find(({ file }) => file === sanFileName("B", "zoning"))?.cli ?? "";
    assert.match(a, /50:00:00:00:00:00:00:03/);
    assert.doesNotMatch(a, /50:00:00:00:00:00:00:04/);
    assert.match(b, /50:00:00:00:00:00:00:04/);
    assert.doesNotMatch(b, /50:00:00:00:00:00:00:03/);
    assert.equal(result.files.some(({ name }) => name === sanFileName("A", "zoning")), false);
    for (const side of ["A", "B"] as const) {
      const activation = sanFileName(side, "activate");
      const cli = result.previewBlocks.find(({ file }) => file === activation)?.cli ?? "";
      assert.match(cli, project.device.vendor === "cisco" ? /^zoneset activate name /m : /^cfgenable /m);
      assert.equal(result.files.some(({ name }) => name === activation), false);
      assert.equal(result.previewBlocks.some(({ file }) => file === sanFileName(side, "enable")), false);
    }
    if (project.device.vendor === "cisco") {
      assert.match(a, /zone name Z_HOST_DISK_2 vsan 10\n\s*member fcalias HOST\n\s*member fcalias DISK_2/);
      assert.match(b, /zone name Z_HOST_DISK_2 vsan 20/);
    }
  }
  assert.deepEqual(readWorkspaceDraft(serializeWorkspaceDraft({
    project: input, values: { "san-zone": [batch] },
  })).values["san-zone"], [batch]);
});

test("an incomplete group suppresses copyable zoning only for the affected fabric and recovering restores it", () => {
  const base = generate(input);
  function preview(targets: string[]) {
    const live = planLiveInterfaces(input, base, {
      "san-aliases": [...aliases, extraAliases[0], { ...extraAliases[1], b: "" }],
      "san-zone": [{ ...zone, requestedScope: "B" }, { ...batch, requestedScope: "A", targets }],
    });
    return resultWithLiveInterfaces(input, base, live).previewBlocks.map(({ file }) => file);
  }
  assert.ok(preview(batch.targets).includes(sanFileName("A", "zoning")));
  const invalid = preview(["alias_removed"]);
  assert.ok(!invalid.includes(sanFileName("A", "zoning")));
  assert.ok(!invalid.includes(sanFileName("A", "activate")));
  assert.ok(invalid.includes(sanFileName("B", "zoning")));
  assert.ok(invalid.includes(sanFileName("B", "activate")));
  assert.ok(invalid.includes(sanFileName("A", "ports")));
  assert.ok(preview(["disk"]).includes(sanFileName("A", "zoning")));
});

test("large FOS zones preserve all group members across bounded CLI lines", () => {
  const targets = Array.from({ length: 10 }, (_, index) => ({
    id: index + 10, role: "target", name: `T_${"X".repeat(59)}_${index}`, b: "",
    a: `5${(100 + index).toString(16).padStart(15, "0")}`,
  }));
  const group: SanZoneDraft = { ...batch, requestedScope: "A", targets: targets.map(({ name }) => name.toLowerCase()),
    batch: { initiators: ["host"], layout: "per-initiator" } };
  const live = planLiveSan(input, [aliases[0], ...targets], [group]);
  const result = generate(live.project);
  assert.deepEqual(live.zoneMessages, {});
  const zoning = result.previewBlocks.find(({ file }) => file === sanFileName("A", "zoning"));
  assert.ok(zoning);
  const commands = zoning.cli.split("\n").filter((line) => /^zone(?:create|add) /.test(line));
  assert.equal(commands.length, 2);
  assert.ok(commands.every((line) => line.length <= 512));
  assert.match(commands[0], /^zonecreate "Z_HOST"/);
  assert.match(commands[1], /^zoneadd "Z_HOST"/);
  assert.deepEqual(commands.flatMap((line) => line.match(/, "(.+)"$/)?.[1].split(";") ?? []),
    ["HOST", ...targets.map(({ name }) => name)]);
});

test("FOS readback accepts a complete active capture larger than the old 160K limit", () => {
  const device = generate(input).device;
  assert.ok(device);
  const zones = Array.from({ length: 3000 }, (_, index) => `zone: Host_${index} 10:00:00:00:00:00:00:01\n  50:00:00:00:00:00:00:01`);
  const prompt = "lab-san-a:admin>";
  const capture = [
    `${prompt} switchshow`, "switchName: lab-san-a", "switchMode: Native",
    `${prompt} cfgactvshow`, "Effective configuration:", "cfg: Fabric_A", ...zones,
    `${prompt} defzone --show`, "Default Zone Access Mode", "committed - No Access", "transaction - No Transaction", prompt,
  ].join("\n");
  assert.ok(capture.length > 160_000);
  const parsed = readSanZoning(capture, device, "lab-san-a", "");
  assert.ok("observation" in parsed);
  assert.equal(parsed.observation.zoning.zones.length, zones.length);
  const oversized = readSanZoning(" ".repeat(4 * 1024 * 1024) + capture, device, "lab-san-a", "");
  assert.ok("error" in oversized);
  assert.match(oversized.error, /vượt giới hạn/);
});
