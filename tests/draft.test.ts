import assert from "node:assert/strict";
import { test } from "node:test";
import { devices, findDevice } from "../src/catalog.ts";
import { newDeployment, resetDeploymentReview } from "../src/deployment.ts";
import { draftFilename, draftMaxBytes, inactivePlatformFields, readDraft, readWorkspaceDraft,
  retargetFirmwareDesign, serializeDraft, serializeWorkspaceDraft } from "../src/draft.ts";
import { applyFortiEvidence, applyFortiReferences, fortiReplacementIssue, resetFortiEvidence } from "../src/fortiEvidence.ts";
import { fortiDiscoveryMaxLength, readFortiDiscovery } from "../src/fortiShowParser.ts";
import { readFortiStandaloneCapture } from "../src/fortiStandaloneCapture.ts";
import { generate } from "../src/generate.ts";
import { planLiveInterfaces } from "../src/liveInterfaceDesign.ts";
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

test("drafts retain encrypted DNS fields for editing after reopen", () => {
  const baseline = { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "doh",
    dnsServerHostnames: "dns-a.example.test dns-b.example.test" };
  assert.deepEqual(readDraft(serializeDraft(project("FG-201G", "7.6.7", { baseline }))).baseline, baseline);
});

test("draft retains incomplete device and network edits for normal validation", () => {
  const baseline = { dnsPrimary: "192.0.2.54", idleMinutes: "invalid", ntpSecondary: "", timezone: "vietnam",
    fortianalyzerServer: "faz.lab.example", fortianalyzerSerial: "FAZ-VM0000000777" };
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

test("firmware retarget preserves StackWise port design and requires new release verification", () => {
  const design = { kind: "cisco-stackwise" as const, vlans: "20,USERS\n30,VOICE",
    ports: "1:1-12+2:1-12,access,20", lacp: "10,active,1:24+2:24,trunk,20+30,30" };
  const input = project("C9300-24T", "17.18.4", { deployment: { ...design, reviewed: true, observation: {
    activeMember: 1, standbyMember: 2, verification: { model: "C9300-24T", version: "17.18.4", ringGbps: 480, hostname: "lab-switch" },
  } }, platform: { ntp: "192.0.2.123", ssh: "ready", factoryReviewed: "yes" } });
  assert.ok(names(input).includes("02-stack-interfaces.cli"));
  const device = project("C9300-24T", "17.18.5").device;
  const retargeted = retargetFirmwareDesign(input, device);
  assert.deepEqual(retargeted.device, device);
  assert.deepEqual(retargeted.platform, { ntp: "192.0.2.123" });
  assert.deepEqual(readDraft(serializeDraft(retargeted)).deployment, design);
  const output = generate(retargeted);
  assert.ok(output.issues.some(({ path }) => path === "deployment.observation"));
  assert.ok(output.files.every(({ name }) => !name.endsWith(".cli")));
});

test("resetting Catalyst 1300 stack review clears authorization for inter-SVI routing", () => {
  const design = { kind: "c1300-stack" as const, vlans: "20,USERS,192.0.2.1/24", ports: "1:1-8,access,20", lacp: "" };
  const reset = resetDeploymentReview({ ...design, routingIntent: "enabled", prepReviewed: true, reviewed: true });
  assert.deepEqual(reset, { ...design, routingIntent: undefined, prepReviewed: undefined, observation: undefined, reviewed: undefined });
});

test("FortiGate firmware retarget keeps manual inputs and requires fresh source tables", () => {
  const input = project("FG-201G", "7.6.7", {
    baseline: { syslogServer: "192.0.2.50", syslogReviewed: "yes", dnsPrimary: "192.0.2.53" },
    physical: [{ port: "port9", alias: "Uplink", cidr: "192.0.2.1/24" }],
    aggregates: [{ name: "draft-lag", members: ["port10"], mode: "", alias: "", cidr: "" }],
    vlans: [{ name: "draft-vlan", parent: "draft-lag", vlanId: "", alias: "", cidr: "" }],
    factory: { policyIds: "7 8", dhcpIds: "9 25", addressNames: "lan internal", helperIds: "12 13", confirmed: true,
      lanMode: "observed", lanName: "lan", lanMembers: "port9", clearZtp: true, fromShowDhcp: ["9"], refPolicies: ["7"],
      refAddresses: ["lan"], observedHelpers: [{ id: "12", name: "sip" }] },
    fortilink: { ports: "x1", mode: "release", members: "x1", confirmed: true, fromShow: true },
    fortiEvidence: { sourceSerial: "FG201GTK00000001", sourceHost: "FortiGate-201G", hasFullInterfaceTable: true,
      references: { "interface/port9": [{ kind: "other", table: "router.static", id: "42" }] }, hasDhcpTable: true },
    restoredPortReviewKey: "old-review", restoredFortilink: { active: true, members: ["x1"] },
    restoredLan: [{ name: "lan", type: "hardware", members: ["port9"] }],
  });
  const device = project("FG-201G", "7.6.8").device;
  const retargeted = retargetFirmwareDesign(input, device);
  assert.deepEqual(retargeted.baseline, { syslogServer: "192.0.2.50", dnsPrimary: "192.0.2.53" });
  assert.deepEqual(retargeted.physical, input.physical);
  assert.deepEqual(retargeted.aggregates, input.aggregates);
  assert.deepEqual(retargeted.vlans, input.vlans);
  assert.deepEqual(retargeted.factory, { policyIds: "8", dhcpIds: "25", addressNames: "internal", helperIds: "13",
    confirmed: false, lanMode: "check", lanName: "lan", lanMembers: "", clearZtp: false });
  assert.equal(retargeted.fortilink, undefined);
  assert.equal(retargeted.restoredFortilink, undefined);
  assert.equal(retargeted.restoredLan, undefined);
  assert.equal(retargeted.restoredPortReviewKey, undefined);
  assert.equal(retargeted.restoreNeedsPortReview, true);
  assert.deepEqual(retargeted.fortiEvidence, { ...input.fortiEvidence, sourceChanged: true });
  assert.deepEqual(retargetFirmwareDesign({ ...input, fortiEvidence: { hasDhcpTable: true } }, device).fortiEvidence,
    { hasDhcpTable: true, sourceChanged: true });
  assert.match(fortiReplacementIssue(retargeted.fortiEvidence, {
    sourceSerial: input.fortiEvidence?.sourceSerial, switches: [], dhcp: [], hasBoundedInterfaceTable: true,
  }) ?? "", /show system dhcp server/);
  assert.ok(generate(retargeted).issues.some(({ path }) => path === "fortiDiscovery"));
  assert.ok(names(retargeted).every((name) => !name.endsWith(".cli")));
  const saved = serializeDraft(retargeted);
  assert.doesNotMatch(saved, /sourceChanged|sourceSerial|router\.static/);
  assert.deepEqual(JSON.parse(saved).project.fortiRecheck, { tables: ["interfaces", "dhcp"], references: ["interface/port9"] });
  assert.deepEqual(readDraft(saved).fortiEvidence, { sourceChanged: true, recheckTables: ["interfaces", "dhcp"],
    unreadReferences: ["interface/port9"] });
});

test("firmware selection on a blank FortiGate leaves the initial port workflow available", () => {
  const input = project("FG-201G", "7.6.7");
  const device = project("FG-201G", "7.6.8").device;
  const retargeted = retargetFirmwareDesign(input, device);
  assert.equal(retargeted.restoreNeedsPortReview, undefined);
  assert.ok(names({ ...retargeted, physical: [{ port: "port9", alias: "Uplink", cidr: "192.0.2.1/24" }] }).includes("02-interfaces.cli"));
});

test("changing FortiGate HA firmware keeps prior table requirements for the new Primary", () => {
  const input = project("FG-201G", "7.6.7", {
    deployment: { kind: "fortigate-ha", peerHostname: "lab-fw-b", groupName: "lab-edge", groupId: "13", sessionPickup: true,
      wanPort: "port9", lanPort: "port10", reviewed: true },
    fortiEvidence: { sourceHost: "lab-fw-a", sourceSerial: "FG201GTK00000001", hasDhcpTable: true,
      references: { "interface/port9": [{ kind: "other", table: "router.static", id: "42" }] } },
  });
  const retargeted = retargetFirmwareDesign(input, project("FG-201G", "7.6.8").device);
  const saved = serializeDraft(retargeted);
  assert.doesNotMatch(saved, /lab-fw-a|FG201GTK|router\.static/);
  const reopened = readDraft(saved);
  const stale = reopened.fortiEvidence;
  assert.equal(stale?.sourceChanged, true);
  assert.equal(stale?.sourceHost, undefined);
  assert.equal(stale?.sourceSerial, undefined);
  assert.deepEqual(resetFortiEvidence(reopened).fortiEvidence, stale);
  const newPrimary = { sourceHost: "lab-fw-b", sourceSerial: "FG201GTK00000002" };
  const partial = { ...newPrimary, switches: [], dhcp: [] };
  assert.match(fortiReplacementIssue(stale, partial) ?? "", /show system dhcp server/);
  assert.strictEqual(applyFortiEvidence(reopened, partial, ["port9"]), reopened);
  assert.strictEqual(applyFortiEvidence(reopened, { ...partial, sourceSerial: undefined, hasDhcpTable: true }, ["port9"]), reopened);
  assert.strictEqual(applyFortiReferences(reopened, { ...newPrimary, reports: { "interface/port9": [] } }), reopened);
  const fresh = applyFortiEvidence(reopened, { ...partial, hasDhcpTable: true }, ["port9"]);
  assert.equal(fresh.fortiEvidence?.sourceChanged, undefined);
  assert.equal(fresh.fortiEvidence?.sourceSerial, newPrimary.sourceSerial);
  assert.deepEqual(fresh.fortiEvidence?.unreadReferences, ["interface/port9"]);
});

test("FortiGate draft keeps the interface reread requirement without retaining the old aggregate name", () => {
  const input = project("FG-201G", "7.6.7", { physical: [{ port: "port9", alias: "Uplink", cidr: "192.0.2.1/24" }] });
  const occupied = ["config system interface", ' edit "existing-lag"', "  set type aggregate", '  set member "port9" "port10"', " next", "end"].join("\n");
  const legacyCapture = readFortiDiscovery(occupied);
  if (legacyCapture.error !== undefined) assert.fail(legacyCapture.error);
  const legacy = applyFortiEvidence(input, legacyCapture, ["port9"]);
  assert.ok(generate(legacy).issues.some(({ message }) => message.includes("existing-lag")));
  const device = project("FG-201G", "7.6.8").device;
  const draft = serializeDraft(retargetFirmwareDesign(legacy, device));
  assert.doesNotMatch(draft, /existing-lag|port10|otherMembership/);
  const reopened = readDraft(draft);
  const reviewed = (design: ProjectInput): ProjectInput => ({ ...design, restoredPortReviewKey: generate(design).restoredPortReview?.key });
  assert.deepEqual(reopened.fortiEvidence, { sourceChanged: true, recheckTables: ["interfaces"] });
  assert.ok(!names(reviewed(reopened)).includes("02-interfaces.cli"));

  function current(path: string, rows: string[]) {
    const prompt = "FortiGate-201G #";
    const text = [`${prompt} get system status`, "Version: FortiGate-201G v7.6.8,build3744,261101 (GA.M)",
      "Serial-Number: FG201GTK00000001", "Hostname: FortiGate-201G", "Operation Mode: NAT", "Current virtual domain: root",
      "Virtual domain configuration: disable", "Current HA mode: standalone", `${prompt} show ${path}`, `config ${path}`, ...rows, "end", prompt].join("\n");
    const capture = readFortiStandaloneCapture(text, device, fortiDiscoveryMaxLength, "show", reopened.fortiEvidence);
    assert.ok("body" in capture && capture.identity);
    const parsed = readFortiDiscovery(capture.body, { standaloneHost: capture.identity.sourceHost });
    if (parsed.error !== undefined) assert.fail(parsed.error);
    return { ...parsed, ...capture.identity };
  }
  assert.strictEqual(applyFortiEvidence(reopened, current("system ntp", [" set server-mode disable"]), ["port9"]), reopened);
  const fresh = applyFortiEvidence(reopened, current("system interface", [' edit "port9"', "  set type physical", " next"]), ["port9"]);
  assert.ok(!names(fresh).includes("02-interfaces.cli"));
  assert.ok(names(reviewed(fresh)).includes("02-interfaces.cli"));
});

test("FortiGate drafts scope pending refcnt checks to catalog ports in the design and known cleanup targets", () => {
  const input = project("FG-201G", "7.6.8", { aggregates: [{ name: "uplink", members: ["port10", "port11"], mode: "active", alias: "", cidr: "" }] });
  const captured: ProjectInput = { ...input, fortiEvidence: { sourceHost: "old-console", sourceSerial: "FG201GTK00000001", hasFullInterfaceTable: true,
    unreadReferences: ["interface/port10", "interface/lan", "interface/port9", "interface/custom-lag"],
    references: { "interface/port11": [{ kind: "other", id: "42", table: "router.static" }] } } };
  const saved = serializeDraft(captured);
  assert.doesNotMatch(saved, /old-console|FG201GTK|router\.static|custom-lag|port9/);
  const restored = readDraft(saved);
  assert.deepEqual(restored.fortiEvidence, { sourceChanged: true, recheckTables: ["interfaces"],
    unreadReferences: ["interface/port11", "interface/port10", "interface/lan"] });

  const fresh = applyFortiEvidence(restored, { sourceHost: "new-console", sourceSerial: "FG201GTK00000002", switches: [], dhcp: [],
    hasBoundedInterfaceTable: true, hasFullInterfaceTable: true, interfaceObjects: ["port10", "port11"],
    physicalInterfaces: [{ name: "port10", mode: "static" }, { name: "port11", mode: "static" }] }, ["port10", "port11"]);
  assert.ok(generate(fresh).issues.some(({ path, message }) => path === "fortiReferences" && message.includes("port10")));
  const checked = applyFortiReferences(fresh, { sourceHost: "new-console", sourceSerial: "FG201GTK00000002",
    reports: { "interface/port10": [], "interface/port11": [], "interface/lan": [] } });
  assert.doesNotMatch(serializeDraft(checked), /fortiRecheck/);

  const rawMarker = { tables: ["sessionHelpers", "interfaces", "interfaces"], references: ["interface/port10", "interface/port9", "interface/customer-lag",
    "interface/fortilink", "address/lan", "address/customer", "interface/../../", "interface/port10"], sourceSerial: "ignored", confirmed: true };
  assert.deepEqual(readDraft(draftWith({ ...input, fortiRecheck: rawMarker })).fortiEvidence, {
    sourceChanged: true, recheckTables: ["interfaces", "sessionHelpers"], unreadReferences: ["interface/port10", "interface/fortilink", "address/lan"],
  });
  assert.throws(() => readDraft(draftWith({ ...input, fortiRecheck: { tables: ["not-a-table"] } })), /bảng FortiGate/);
  assert.equal(readDraft(draftWith({ ...project("FG-VM64-AWS"), fortiRecheck: rawMarker })).fortiEvidence, undefined);
  assert.deepEqual(readDraft(serializeDraft({ ...input, fortiEvidence: { sourceChanged: true } })).fortiEvidence,
    { sourceChanged: true, recheckTables: [] });
});

test("inactive PAN-OS network design survives a baseline-only firmware draft roundtrip", () => {
  const network = { virtualRouter: "lab-vr", layer3: "ethernet1/3 192.0.2.2/24 trust", aggregate: "ae1 active ethernet1/4,ethernet1/5 - -",
    subinterfaces: "ae1 100 198.51.100.1/24 app" };
  const input = project("PA-440", "11.2.16-h2", { platform: { ...network, idleMinutes: "12", defaults: "reviewed" } });
  assert.ok(names(input).includes("02-interfaces.cli"));
  const device = project("PA-440", "12.1.10-h4").device;
  const entry = findDevice(device);
  assert.ok(entry);
  const next = retargetFirmwareDesign(input, device);
  const reloaded = readDraft(serializeDraft(next));
  assert.deepEqual(reloaded.platform, { ...network, idleMinutes: "12" });
  assert.deepEqual(inactivePlatformFields(entry, reloaded.platform).map(({ key }) => key).sort(), Object.keys(network).sort());
  const output = generate(reloaded);
  assert.ok(output.files.some(({ name }) => name === "01-baseline.cli"));
  assert.ok(!output.files.some(({ name }) => name === "02-interfaces.cli"));
  assert.ok(Object.keys(network).every((key) => output.issues.some(({ path }) => path === `platform.${key}`)));
  const back = retargetFirmwareDesign(reloaded, input.device);
  assert.ok(names({ ...back, platform: { ...back.platform, defaults: "reviewed" } }).includes("02-interfaces.cli"));

  const cloud = project("VM-300-Azure", "12.1.10-h4", { platform: { ...network, password: "ignored-entry" } });
  const cloudEntry = findDevice(cloud.device);
  assert.ok(cloudEntry);
  const cloudRetained = { virtualRouter: network.virtualRouter, layer3: network.layer3 };
  assert.deepEqual(readDraft(serializeDraft(cloud)).platform, cloudRetained);
  assert.deepEqual(readDraft(draftWith(cloud)).platform, cloudRetained);
  assert.deepEqual(inactivePlatformFields(cloudEntry, cloud.platform).map(({ key }) => key).sort(), Object.keys(cloudRetained).sort());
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

test("workspace reader opens legacy standalone and deployment drafts without form rows", () => {
  const standalone = project();
  const deployment = project("FG-201G", "7.6.7", {
    deployment: { kind: "fortigate-ha", peerHostname: "lab-fw-b", groupName: "lab-edge", groupId: "13", sessionPickup: true,
      wanPort: "port9", lanPort: "port10", reviewed: true },
  });
  for (const input of [standalone, deployment]) {
    const text = serializeDraft(input);
    assert.equal(serializeWorkspaceDraft({ project: input, values: { "fortigate-rows": [] } }), text);
    assert.deepEqual(readWorkspaceDraft(text), { project: readDraft(text), values: {} });
  }
});

test("workspace draft restores incomplete editor input and preserves only base design in project", () => {
  const input = project("C1000-24T-4X-L", undefined, { platform: { vlans: "10,Existing", factoryReviewed: "yes" } });
  const values = { "switch-rows": [
    { key: 2, type: "vlan", id: "20", name: "", portsA: "", portsB: "", lacp: "active",
      membership: { mode: "access", vlanId: "", taggedIds: [], tagNative: false } },
    { key: 3, type: "port", id: "", name: "", portsA: "1-", portsB: "", lacp: "active",
      membership: { mode: "trunk", vlanId: "10", taggedIds: ["20"], tagNative: true } },
  ] };
  const text = serializeWorkspaceDraft({ project: input, values });
  const file = JSON.parse(text);
  assert.equal(file.version, 3);
  assert.deepEqual(file.project.platform, { vlans: "10,Existing" });
  assert.deepEqual(file.interfaceEntries, values);
  assert.deepEqual(readWorkspaceDraft(text).values, values);
  assert.throws(() => readDraft(text), /Phiên bản bản nháp/);
});

test("FortiGate workspace retains stale reference scope from editable ports while other rows are incomplete", () => {
  const input = project("FG-201G", "7.6.8", {
    fortiEvidence: { sourceChanged: true, sourceHost: "old-console", sourceSerial: "FG201GTK00000001", hasDhcpTable: true,
      unreadReferences: ["interface/port9", "interface/port10", "interface/port11", "interface/port14", "address/lan"] },
  });
  const values = { "fortigate-rows": [
    { key: 0, row: { type: "port", ports: "port9+unfinished", alias: "LAN", cidr: "" } },
    { key: 1, row: { type: "aggregate", name: "lag", ports: "PORT10-11", mode: "active", alias: "", cidr: "" } },
    { key: 2, row: { type: "vlan", name: "awaiting-vlan", parent: "lag", vlanId: "", alias: "", cidr: "" } },
  ] };
  const text = serializeWorkspaceDraft({ project: input, values });
  assert.doesNotMatch(text, /old-console|FG201GTK|interface\/port14/);
  const restored = readWorkspaceDraft(text);
  assert.deepEqual(restored.values, values);
  assert.deepEqual(restored.project.aggregates, []);
  assert.equal(restored.project.restoreNeedsPortReview, true);
  assert.deepEqual(restored.project.fortiEvidence, { sourceChanged: true, recheckTables: ["dhcp"],
    unreadReferences: ["interface/port9", "interface/port10", "interface/port11", "address/lan"] });
  const edited = JSON.parse(text);
  edited.project.fortiRecheck.references.push("interface/port13", "interface/customer-lag");
  assert.deepEqual(readWorkspaceDraft(JSON.stringify(edited)).project.fortiEvidence, restored.project.fortiEvidence);
});

test("FortiGate workspace reopens known LACP blockers as scoped rereads while baseline stays available", () => {
  const input = project("FG-201G", "7.6.8", { fortiEvidence: {
    sourceHost: "old-console", sourceSerial: "FG201GTK00000001", hasFullInterfaceTable: true, interfaceNames: ["port9", "port10"],
    otherMembership: [{ source: "interface", name: "existing-lag", members: ["port9"] }],
    references: { "interface/port9": [{ kind: "other", table: "router.static", id: "42" }], "interface/port10": [],
      "interface/port11": [{ kind: "other", table: "router.static", id: "77" }] },
    hasDhcpTable: true, dhcp: [{ id: "71", interface: "port11" }],
  } });
  const values = { "fortigate-rows": [
    { key: 0, row: { type: "aggregate", name: "uplink", ports: "port9+port10", mode: "active", alias: "", cidr: "" } },
  ] };
  const preview = planLiveInterfaces(input, generate(input), values).project;
  assert.ok(generate(preview).issues.some(({ path }) => path === "fortiReferences"));
  assert.ok(!names(preview).includes("02-interfaces.cli"));

  const text = serializeWorkspaceDraft({ project: input, values });
  assert.doesNotMatch(text, /existing-lag|router\.static|old-console|FG201GTK|interface\/port1[01]|dhcp/);
  const reopened = readWorkspaceDraft(text);
  assert.deepEqual(reopened.project.fortiEvidence, { sourceChanged: true, networkRecheckOnly: true,
    recheckTables: ["interfaces"], unreadReferences: ["interface/port9"] });
  assert.deepEqual(readWorkspaceDraft(serializeWorkspaceDraft(reopened)).project.fortiEvidence, reopened.project.fortiEvidence);
  const retargeted = retargetFirmwareDesign(reopened.project, project("FG-201G", "7.6.7").device);
  assert.equal(readWorkspaceDraft(serializeWorkspaceDraft({ project: retargeted, values })).project.fortiEvidence?.networkRecheckOnly, undefined);

  const live = planLiveInterfaces(reopened.project, generate(reopened.project), reopened.values).project;
  const review = (design: ProjectInput) => ({ ...design, restoredPortReviewKey: generate(design).restoredPortReview?.key });
  assert.ok(names(review(live)).includes("01-baseline.cli"));
  assert.ok(!names(review(live)).includes("02-interfaces.cli"));
  const source = { sourceHost: "new-console", sourceSerial: "FG201GTK00000002" };
  assert.strictEqual(applyFortiEvidence(live, { ...source, switches: [], dhcp: [], hasDhcpTable: true }, ["port9", "port10"]), live);
  const fresh = applyFortiEvidence(live, { ...source, switches: [], dhcp: [], hasBoundedInterfaceTable: true,
    hasFullInterfaceTable: true, interfaceObjects: ["port9", "port10"] }, ["port9", "port10"]);
  assert.ok(generate(review(fresh)).issues.some(({ path }) => path === "fortiReferences"));
  assert.ok(!names(review(fresh)).includes("02-interfaces.cli"));
  const confirmed = applyFortiReferences(fresh, { ...source, reports: { "interface/port9": [] } });
  assert.ok(names(review(confirmed)).includes("02-interfaces.cli"));
});

test("legacy FortiGate drafts preserve only relevant known table dependencies", () => {
  const rows = { physical: [{ port: "port9", alias: "Uplink", cidr: "" }], fortiEvidence: {
    lan: [{ type: "hardware" as const, name: "lan" as const, members: ["port9"] }],
    hasSoftwareLanTable: true as const, hasDhcpTable: true as const, dhcp: [{ id: "5", interface: "port11" }],
  } };
  const standalone = project("FG-201G", "7.6.8", rows);
  const cluster = { ...standalone, deployment: { kind: "fortigate-ha" as const, peerHostname: "lab-peer", groupName: "edge",
    groupId: "13", sessionPickup: true, wanPort: "port9", lanPort: "port10" } };
  for (const [input, version] of [[standalone, 1], [cluster, 2]] as const) {
    const saved = serializeDraft(input);
    assert.equal(JSON.parse(saved).version, version);
    assert.deepEqual(readDraft(saved).fortiEvidence, { sourceChanged: true, networkRecheckOnly: true, recheckTables: ["hardwareLan"] });
  }
  const unrelated = { ...standalone, fortiEvidence: { ...rows.fortiEvidence,
    lan: [{ ...rows.fortiEvidence.lan[0], members: ["port10"] }] } };
  assert.equal(readDraft(serializeDraft(unrelated)).fortiEvidence, undefined);
});

test("workspace retains pending PAN-OS and SAN form fields without importing proof fields", () => {
  const panos = project("PA-440", "12.1.10-h4");
  const panosRow = { key: 0, kind: "ethernet", port: "ethernet1/3", addressMode: "static", cidr: "192.0.2.", zone: "" };
  const panosDraft = serializeWorkspaceDraft({ project: panos, values: {
    "panos-rows": [{ ...panosRow, rawOutput: "ignored-observation", approved: true }],
  } });
  assert.doesNotMatch(panosDraft, /ignored-observation|approved/);
  assert.deepEqual(readWorkspaceDraft(panosDraft).values, { "panos-rows": [panosRow] });

  const san = project("G620", undefined, { platform: { sanMode: "dual", sanIsolatedA: "yes", sanActiveA: "yes" } });
  const values = { "san-aliases": [{ id: 3, name: "ServerA", role: "initiator", a: "10:00:", b: "" }],
    "san-zone": [{ id: 8, requestedScope: "both", initiator: "ServerA", targets: [], name: "" }] };
  const sanDraft = readWorkspaceDraft(serializeWorkspaceDraft({ project: san, values }));
  assert.deepEqual(sanDraft.values, values);
  assert.deepEqual(sanDraft.project.platform, { sanMode: "dual" });
});

test("workspace reader rejects malformed form rows before reconstructing their fields", () => {
  const input = project();
  const row = { key: 1, row: { type: "port", ports: "port9", alias: "", cidr: "" } };
  const envelope = JSON.parse(serializeWorkspaceDraft({ project: input, values: { "fortigate-rows": [row] } }));
  for (const entries of [[row, row], [{ ...row, key: -1 }], [null], [{ ...row, row: { ...row.row, type: "unknown" } }],
    [{ ...row, row: { ...row.row, ports: "port9\nport10" } }], [{ ...row, row: { ...row.row, alias: "x".repeat(4097) } }]]) {
    const file = { ...envelope, interfaceEntries: { "fortigate-rows": entries } };
    assert.throws(() => readWorkspaceDraft(JSON.stringify(file)), /Kiểm tra|quá dài/);
  }
});

test("workspace round-trips routed firewall forms alongside raw lines without restoring HA or factory confirmation", () => {
  const common = { cidr: "", nameif: "", level: "", standby: "" };
  for (const [model, port, member1, member2, parent] of [
    ["FPR-1010", "Ethernet1/3", "Ethernet1/4", "Ethernet1/5", "Port-channel2"],
    ["6200", "eth4", "eth2", "eth3", "bond2"],
    ["SRX345", "ge-0/0/2", "ge-0/0/3", "ge-0/0/4", "ae2"],
  ]) {
    const asa = model === "FPR-1010";
    for (const ha of asa ? [false, true] : [false]) {
      const rawPort = asa ? `6 services 70 10.0.0.1/24${ha ? " 10.0.0.2" : ""}`
        : model === "6200" ? "eth5 10.0.0.1/24" : "ge-0/0/5 10.0.0.1/24";
      const input = project(model, undefined, {
        platform: { ports: rawPort, factoryReviewed: "yes" },
        ...(ha ? { deployment: { kind: "asa-ha", controlPort: "Ethernet1/7", controlAddress: "192.0.2.1/30",
          controlStandby: "", statePort: "", stateAddress: "", stateStandby: "", shareState: true,
          prepReviewed: true, joinedNodes: { a: true, b: true } } } : {}),
      });
      const routed = [
        { ...common, key: 1, kind: "ethernet", port, nameif: asa ? "dmz" : "", level: asa ? "50" : "",
          cidr: "198.51.100.1/24", standby: ha ? "198.51.100.2" : "" },
        { ...common, key: 3, kind: "aggregate", id: "2", members: [member1, member2] },
        { ...common, key: 4, kind: "vlan", parent, tag: "20", cidr: "203.0.113." },
      ];
      const bytes = serializeWorkspaceDraft({ project: input, values: {
        "routed-rows": routed.map((row) => ({ ...row, rawConsole: "unretained-console", password: "unretained-field" })),
      } });
      assert.doesNotMatch(bytes, /unretained|factoryReviewed|prepReviewed|joinedNodes/);
      const restored = readWorkspaceDraft(bytes);
      assert.deepEqual(restored.values, { "routed-rows": routed });
      assert.deepEqual(restored.project.platform, { ports: rawPort });
      assert.equal(restored.project.deployment?.kind, ha ? "asa-ha" : undefined);
      assert.equal(serializeWorkspaceDraft(restored), bytes);
    }
  }
});

test("routed draft reader rejects malformed members, control characters and duplicate row identities", () => {
  const input = project("6200");
  const row = { key: 0, kind: "aggregate", id: "2", members: ["eth2"], cidr: "", nameif: "", level: "", standby: "" };
  const file = JSON.parse(serializeWorkspaceDraft({ project: input, values: { "routed-rows": [row] } }));
  for (const bad of [[{ ...row, members: "eth2" }], [{ ...row, members: [null] }], [{ ...row, members: ["eth2\neth3"] }],
    [{ ...row, id: "x".repeat(4097) }], [row, row], [{ ...row, kind: "unknown" }]]) {
    assert.throws(() => readWorkspaceDraft(JSON.stringify({ ...file, interfaceEntries: { "routed-rows": bad } })), /Kiểm tra|quá dài/);
  }
});

test("ClusterXL and SRX cluster drafts retain separate node inputs and unfinished rows alongside native design lines", () => {
  const gaia = newDeployment("gaia-clusterxl");
  const srx = newDeployment("srx-chassis-cluster");
  assert.ok(gaia.kind === "gaia-clusterxl" && srx.kind === "srx-chassis-cluster");
  const fixtures = [
    { model: "6200", deployment: { ...gaia, ports: "eth2 192.0.2.1/24 192.0.2.2 192.0.2.3", reviewed: true as const },
      key: "gaia-cluster-rows", rows: [
        { key: 0, kind: "ethernet", port: "eth1", cidr: "198.51.100.1/24", peer: "198.51.100.2", vip: "198.51.100.254" },
        { key: 1, kind: "aggregate", id: "10", members: ["eth3", "eth4"], cidr: "", peer: "", vip: "" },
        { key: 3, kind: "vlan", parent: "bond10", tag: "20", cidr: "203.0.113.", peer: "", vip: "" },
      ] },
    { model: "SRX345", deployment: { ...srx, ports: "reth0 3 4 192.0.2.1/24", fabricReviewed: true as const },
      key: "srx-cluster-rows", rows: [
        { key: 2, kind: "reth", id: "1", membersA: ["5", "6"], membersB: ["7"], cidr: "" },
        { key: 5, kind: "vlan", parent: "reth1", tag: "", cidr: "203.0.113.1/24" },
      ] },
  ];
  for (const { model, deployment, key, rows } of fixtures) {
    const input = project(model, undefined, { deployment });
    const text = serializeWorkspaceDraft({ project: input, values: { [key]: rows.map((row) =>
      ({ ...row, observation: "not-retained", reviewed: true, consoleText: "not-retained" })) } });
    assert.doesNotMatch(text, /not-retained|"reviewed"|"fabricReviewed"/);
    const restored = readWorkspaceDraft(text);
    assert.deepEqual(restored.values, { [key]: rows });
    assert.equal(JSON.parse(text).version, 4);
    assert.equal(restored.project.deployment?.kind, deployment.kind);
    assert.equal(restored.project.deployment && "ports" in restored.project.deployment && restored.project.deployment.ports, deployment.ports);
    assert.equal(serializeWorkspaceDraft(restored), text);
    const previous = serializeDraft(input);
    assert.equal(JSON.parse(previous).version, 2);
    assert.deepEqual(readWorkspaceDraft(previous).values, {});
  }
});

test("cluster draft readers reject malformed field types, multiline members and excessive or duplicate row IDs", () => {
  const gaia = { key: 1, kind: "aggregate", id: "10", members: ["eth1"], cidr: "", peer: "", vip: "" };
  const srx = { key: 1, kind: "reth", id: "1", membersA: ["3"], membersB: ["4"], cidr: "" };
  const file = JSON.parse(serializeWorkspaceDraft({ project: project("6200"), values: { "gaia-cluster-rows": [gaia] } }));
  for (const [key, bad] of [
    ["gaia-cluster-rows", [{ ...gaia, members: "eth1+eth2" }]],
    ["gaia-cluster-rows", [{ ...gaia, vip: 7 }]],
    ["gaia-cluster-rows", [{ ...gaia, key: Number.MAX_SAFE_INTEGER }]],
    ["srx-cluster-rows", [{ ...srx, membersA: null }]],
    ["srx-cluster-rows", [{ ...srx, membersB: ["4\n5"] }]],
    ["srx-cluster-rows", [{ ...srx, cidr: "x".repeat(4097) }]],
    ["srx-cluster-rows", [srx, srx]],
  ] as const) {
    assert.throws(() => readWorkspaceDraft(JSON.stringify({ ...file, interfaceEntries: { [key]: bad } })), /Kiểm tra|quá dài/);
  }
});
