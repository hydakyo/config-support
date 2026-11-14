import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { draftFilename, draftMaxBytes, readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

function project(model = "FG-201G", version?: string, patch: Partial<ProjectInput> = {}): ProjectInput {
  const entry = devices.find((item) => item.model === model && (version === undefined || item.version === version));
  assert.ok(entry, `${model} ${version ?? ""}`);
  const { vendor, version: firmware, build, hardwareRevision } = entry;
  return {
    device: { vendor, model, version: firmware, build, hostname: "lab-switch", ...(hardwareRevision ? { hardwareRevision } : {}) },
    profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [],
    ...patch,
  };
}

function draftWith(project: unknown) {
  return JSON.stringify({ format: "network-config-support-draft", version: 1, project });
}

const names = (input: ProjectInput) => generate(input).files.map(({ name }) => name);

test("all catalog tuples retain their exact device and profile", () => {
  for (const entry of devices) {
    const { vendor, model, version, build, hardwareRevision } = entry;
    const input = project(model, version, { device: { vendor, model, version, build, hostname: "", ...(hardwareRevision ? { hardwareRevision } : {}) } });
    const restored = readDraft(serializeDraft(input));
    assert.deepEqual(restored.device, input.device);
    assert.equal(restored.profile, input.profile);
    assert.equal(restored.restoreNeedsPortReview, entry.fortios && !entry.cloudProvider && !entry.hypervisor ? true : undefined);
    assert.deepEqual(names(restored), []);
  }
});

test("draft retains incomplete device and network edits for normal validation", () => {
  const baseline = { dnsPrimary: "192.0.2.54", idleMinutes: "invalid", ntpSecondary: "" };
  const physical = [{ port: "", alias: "Mô tả", cidr: "192.0.2.256/24" }];
  const aggregates = [{ name: "", members: ["port9"], mode: "", alias: "", cidr: "" }];
  const vlans = [{ name: "lan20", parent: "missing", vlanId: "", alias: "", cidr: "" }];
  const initial = project("FG-90G", "7.6.6");
  const { hardwareRevision, ...device } = initial.device;
  assert.ok(hardwareRevision);
  const input = project("FG-90G", "7.6.6", { device: { ...device, hostname: "" }, baseline, physical, aggregates, vlans });
  const draft = serializeDraft(input);
  assert.equal(serializeDraft(readDraft(draft)), draft);
  const restored = readDraft(`\uFEFF${draft}`);
  assert.deepEqual(restored, { ...input, restoreNeedsPortReview: true });
  assert.ok(generate(restored).issues.some(({ path }) => path === "device.hardwareRevision"));
  assert.deepEqual(names(restored), []);
  assert.equal(draftFilename(restored), "network-draft.json");
  assert.equal(draftFilename(project()), "lab-switch-draft.json");
  assert.equal(draftFilename({ ...input, device: { ...input.device, hostname: "../lab-switch" } }), "network-draft.json");
});

test("editable switch text round-trips exactly and device confirmations are rebuilt by the renderer", () => {
  const input = project("C1000-24T-4X-L", undefined, {
    platform: { vlans: "20,Users\n30,Native\n", ports: "Gi1/0/1-12,access,20\n", lacp: "2,active,Gi1/0/13+Gi1/0/14,trunk,20+30,30,", ssh: "ready", factoryReviewed: "yes" },
  });
  const restored = readDraft(serializeDraft(input));
  const switching = { vlans: input.platform!.vlans, ports: input.platform!.ports, lacp: input.platform!.lacp };
  assert.deepEqual(restored.platform, switching);
  assert.ok(names(input).includes("02-interfaces.cli"));
  const pending = generate(restored);
  assert.ok(pending.issues.some(({ path }) => path === "platform.factoryReviewed"));
  assert.ok(!pending.files.find(({ name }) => name === "01-baseline.cli")?.text.includes("transport input ssh"));
  assert.ok(!pending.files.some(({ name }) => name === "02-interfaces.cli"));
  assert.ok(names({ ...restored, platform: { ...restored.platform, factoryReviewed: "yes" } }).includes("02-interfaces.cli"));
  const withTypo = { ...input, platform: { ports: "Gi1/0/1-12,accès,20\n" } };
  assert.deepEqual(readDraft(serializeDraft(withTypo)).platform, withTypo.platform);
});

test("imported multiline rows match native textarea line endings before validation", () => {
  const input = project("EX4100-24T", undefined, { platform: { vlans: "USERS 20\rVOICE 30\r\n\rINVALID" } });
  const restored = readDraft(draftWith(input));
  assert.equal(restored.platform?.vlans, "USERS 20\nVOICE 30\n\nINVALID");
  assert.deepEqual(generate(restored).issues.filter(({ path }) => path === "platform.vlans").map(({ line }) => line), [4]);
  assert.throws(() => readDraft(draftWith({ ...input, platform: { vlans: "\r".repeat(8192) } })), /quá dài/);
});

test("imported data cannot assert a review or preserve unsupported platform fields", () => {
  const cases: [string, string | undefined, Record<string, string>, Record<string, string> | undefined][] = [
    ["PA-440", undefined, { auditSyslog: "audit", defaults: "removeFactoryVwire", vwireConfirmed: "yes", layer3: "ethernet1/1 192.0.2.2/24 trust" }, { layer3: "ethernet1/1 192.0.2.2/24 trust" }],
    ["VM-300-Azure", "11.2.16-h2", { azureNicReviewed: "yes", defaults: "reviewed", layer3: "ethernet1/2 dhcp inside" }, { layer3: "ethernet1/2 dhcp inside" }],
    ["EX4100-24T", undefined, { ztp: "off", factoryReviewed: "yes", vlans: "MGMT 20" }, { vlans: "MGMT 20" }],
    ["C1300-24T-4G", undefined, { routingIntent: "enabled", factoryReviewed: "yes", vlans: "20,Users" }, { vlans: "20,Users" }],
    ["J9779A", undefined, { dhcpDownloads: "disable", factoryReviewed: "yes", timeout: "10" }, { timeout: "10" }],
    ["FG-VM64-AWS", undefined, { virtualPortsReviewed: "yes", ports: "unknown" }, undefined],
    ["FS-124F", undefined, { factoryReviewed: "yes", timeout: "10" }, { timeout: "10" }],
  ];
  for (const [model, version, platform, expected] of cases) {
    const input = project(model, version, { platform: { ...platform, password: "ignored-entry" } });
    assert.deepEqual(readDraft(draftWith(input)).platform, expected, model);
    assert.deepEqual(readDraft(serializeDraft(input)).platform, expected, model);
  }
  const azure = readDraft(draftWith(project("VM-300-Azure", "11.2.16-h2", {
    platform: { azureNicReviewed: "yes", defaults: "reviewed", layer3: "ethernet1/2 dhcp inside" },
  })));
  const azureOutput = generate(azure);
  assert.ok(azureOutput.issues.some(({ path }) => path === "platform.defaults"));
  assert.ok(azureOutput.issues.some(({ path }) => path === "platform.azureNicReviewed"));
  assert.ok(!azureOutput.files.some(({ name }) => name === "02-interfaces.cli"));
});

test("manual FortiGate cleanup selectors stay parked and device observations are excluded", () => {
  const initial = project();
  const input = project("FG-201G", undefined, {
    restoredPortReviewKey: "stale-review",
    factory: {
      key: generate(initial).factoryKey, confirmed: true, lanMode: "observed", lanName: "lan", lanMembers: "port1 port2",
      lanType: "software", dhcpIds: "9 25", policyIds: "48", addressNames: "lan", helperIds: "12", clearZtp: true,
      dhcpClientPorts: "none", fromShowDhcp: ["9"], unresolvedLan: true,
      observedLan: [{ type: "hardware", name: "lan", members: ["port1", "port2"] }],
    },
    fortilink: { ports: "x1", mode: "delete", members: "x1", confirmed: true, disableNtp: true, fromShow: true },
  });
  const serialized = serializeDraft(input);
  assert.doesNotMatch(serialized, /observedLan|unresolvedLan|clearZtp|dhcpClientPorts|confirmed|fortilink|restoredPortReviewKey|restoreNeedsPortReview/);
  for (const [text, dhcpIds] of [[serialized, "25"], [draftWith(input), "9 25"]]) {
    const restore = readDraft(text);
    assert.deepEqual(restore.factory, { policyIds: "48", dhcpIds, addressNames: "lan", helperIds: "12", confirmed: false,
      lanMode: "check", lanName: "lan", lanMembers: "", clearZtp: false });
    assert.equal(restore.fortilink, undefined);
    assert.equal(restore.restoredPortReviewKey, undefined);
    const report = generate(restore);
    assert.ok(report.issues.some(({ path }) => path === "factory.confirmed"));
    assert.ok(report.files.some(({ name }) => name === "01-baseline.cli"));
    assert.ok(!report.files.some(({ name }) => name === "00-factory-cleanup.cli" || name === "02-interfaces.cli"));
  }
});

test("restored physical FortiGate design requires a fresh dependency review before export", () => {
  const input = project("FG-201G", undefined, { physical: [{ port: "port9", alias: "Uplink", cidr: "192.0.2.2/24" }] });
  assert.ok(names(input).includes("02-interfaces.cli"));
  const restored = readDraft(draftWith({ ...input, restoreNeedsPortReview: false, restoredPortReviewKey: "imported-review" }));
  const pending = generate(restored);
  assert.ok(pending.restoredPortReview?.pending);
  assert.ok(pending.issues.some(({ path }) => path === "restore.portReview"));
  assert.ok(pending.files.some(({ name }) => name === "01-baseline.cli"));
  assert.ok(!pending.files.some(({ name }) => name === "02-interfaces.cli"));
  const reviewed = { ...restored, restoredPortReviewKey: pending.restoredPortReview.key };
  assert.ok(names(reviewed).includes("02-interfaces.cli"));
  assert.ok(!names(readDraft(serializeDraft(reviewed))).includes("02-interfaces.cli"));
  const changed = { ...reviewed, physical: [{ ...input.physical[0], cidr: "192.0.2.3/24" }] };
  assert.ok(!names(changed).includes("02-interfaces.cli"));
});

test("review of a restored FortiGate design does not override occupied LAN or FortiLink evidence", () => {
  const input = readDraft(serializeDraft(project("FG-201G", "7.6.7", {
    physical: [{ port: "port1", alias: "Uplink", cidr: "192.0.2.10/24" }],
  })));
  const verified = (design: ProjectInput) => {
    const result = generate(design);
    assert.ok(result.restoredPortReview);
    return generate({ ...design, restoredPortReviewKey: result.restoredPortReview.key });
  };
  for (const active of [false, true]) {
    const blocked = verified({ ...input, restoredFortilink: { active, members: ["port1", "x1"] } });
    assert.ok(blocked.issues.some(({ path }) => path === "restore.fortilink"));
    assert.ok(!blocked.files.some(({ name }) => name === "02-interfaces.cli"));
  }
  const withFortilinkPeer = { ...input, physical: [{ ...input.physical[0], port: "x1" }],
    restoredFortilink: { active: true, members: ["x1", "unknown"] },
    fortilink: { ports: "x1", mode: "free" as const, members: "" } };
  assert.ok(verified(withFortilinkPeer).issues.some(({ path }) => path === "restore.fortilink"));
  const occupied = { ...input, restoredLan: [{ type: "hardware" as const, name: "lan" as const, members: ["port1", "port3"] }],
    physical: [...input.physical, { port: "port10", alias: "Extra", cidr: "" }] };
  const stillOccupied = verified(occupied);
  assert.ok(stillOccupied.issues.some(({ path }) => path === "restore.lan"));
  assert.ok(!stillOccupied.files.some(({ name }) => name === "02-interfaces.cli"));
  const permitted = verified({ ...occupied, factory: {
    key: generate(occupied).factoryKey, confirmed: true, lanMode: "observed", observedLan: occupied.restoredLan,
    lanName: "lan", lanMembers: "", dhcpIds: "", policyIds: "", addressNames: "", helperIds: "", clearZtp: false,
  } });
  assert.ok(permitted.files.some(({ name, text }) => name === "00-factory-cleanup.cli" && text.includes('delete "port1"')));
  assert.ok(permitted.files.some(({ name }) => name === "02-interfaces.cli"));
});

test("invalid schema, size and incompatible catalog targets are rejected", () => {
  const input = project();
  for (const malformed of ["{", "null", "[]", "{}", '{"format":"network-config-support-draft","version":2}']) {
    assert.throws(() => readDraft(malformed), Error);
  }
  assert.throws(() => readDraft("ư".repeat(draftMaxBytes / 2 + 1)), /2 MiB/);
  assert.throws(() => readDraft(draftWith({ ...input, device: { ...input.device, build: "3705" } })), /chưa được wizard hỗ trợ/);
  assert.throws(() => readDraft(draftWith({ ...input, device: { ...input.device, hardwareRevision: "wrong" } })), /chưa được wizard hỗ trợ/);
  assert.throws(() => readDraft(draftWith({ ...input, profile: "other" })), /Profile baseline/);
  assert.throws(() => readDraft(draftWith({ ...input, physical: [null] })), /cổng vật lý/);
  assert.throws(() => readDraft(draftWith({ ...input, aggregates: [{ name: "lag", members: [1], mode: "active", alias: "", cidr: "" }] })), /cổng thành viên/);
  assert.throws(() => readDraft(draftWith({ ...input, baseline: { dnsPrimary: { redacted: true } } })), /dnsPrimary/);
  const c1000 = project("C1000-24T-4X-L", undefined, { platform: { ports: "x\n".repeat(8193) } });
  assert.throws(() => serializeDraft(c1000), /quá dài/);
});

test("nested and unknown input keys cannot extend the reconstructed draft", () => {
  const input = project("C1000-24T-4X-L");
  const text = draftWith({ ...input, platform: { vlans: "20,Users", ["__proto__"]: { ports: "unexpected", factoryReviewed: "yes" }, constructor: { prototype: { injected: true } } },
    physical: [{ port: "dropped", alias: "", cidr: "" }], restoreNeedsPortReview: false, restoredPortReviewKey: "tampered", rawShow: "dropped", files: [{ text: "dropped" }] });
  const restored = readDraft(text);
  assert.deepEqual(restored, { ...input, platform: { vlans: "20,Users" } });
  assert.equal(Object.hasOwn(restored.platform!, "__proto__"), false);
  assert.equal(Object.hasOwn(Object.prototype, "injected"), false);
  assert.doesNotMatch(serializeDraft(restored), /rawShow|restoredPortReviewKey|files|tampered/);
});
