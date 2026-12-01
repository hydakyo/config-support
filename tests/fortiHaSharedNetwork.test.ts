import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import type { FortiGateHaInput } from "../src/deployment.ts";
import { readDraft, retargetFirmwareDesign, serializeDraft } from "../src/draft.ts";
import { planObservedCleanup, prepareObservedPortSelections } from "../src/factory.ts";
import { fgcpHeartbeatOptions, fgcpSelectedHardware } from "../src/fgcpHardware.ts";
import { stageFgcpConsoleProject } from "../src/fgcpConsoleProject.ts";
import { applyFortiEvidence, applyFortiReferences, resetFortiEvidence } from "../src/fortiEvidence.ts";
import { readPrimaryCapture, type FortiPrimaryTarget } from "../src/fortiPrimaryCapture.ts";
import { readFortiRefcount } from "../src/fortiRefcount.ts";
import { readFortiDiscovery } from "../src/fortiShowParser.ts";
import { fgcpDataDevice, fgcpPrimary } from "../src/fortigateHa.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const model = "FG-100F";
const version = "7.6.7";
const build = "3704";
const serialA = "FG100FTST0000001";
const serialB = "FG100FTST0000002";
const deployment: FortiGateHaInput = {
  kind: "fortigate-ha", peerHostname: "lab-b", groupName: "LAB", groupId: "40", sessionPickup: true,
  heartbeat2: "port12", priorityA: "200", heartbeatPriority2: "80", wanPort: "", lanPort: "",
  haPrepReviewed: true,
};
const input: ProjectInput = {
  device: { vendor: "fortinet", model, version, build, hostname: "lab-a" }, profile: "standard", baseline: {},
  physical: [{ port: "wan2", alias: "Data", cidr: "" }], aggregates: [], vlans: [], deployment,
};
const observation = { primary: "b" as const, serialA, serialB, hostnameA: "lab-a", hostnameB: "lab-b",
  model, version, build, groupName: "LAB", groupId: "40", sessionPickup: true, heartbeat: ["ha1", "port12"] as const };
const joined: ProjectInput = { ...input, deployment: { ...deployment, haObservation: observation } };
const files = (result: ReturnType<typeof generate>) => new Map(result.files.map(({ name, text }) => [name, text]));

test("FortiGate HA baseline updates before the HA group is complete", () => {
  const baselineFile = "03-ha-cluster-baseline.cli";
  const incomplete = { ...input, deployment: { ...deployment, peerHostname: "", groupId: "", groupName: "" } };
  const preview = (result: ReturnType<typeof generate>) => result.previewBlocks.find(({ file }) => file === baselineFile)?.cli;
  const first = generate({ ...incomplete, baseline: { idleMinutes: "4" } });
  assert.match(preview(first) ?? "", /set admintimeout 4\n/);
  assert.doesNotMatch(preview(first)!, /set hostname|config system ha/);
  assert.ok(!first.previewBlocks.some(({ file }) => file === "01-ha-node-a.md" || file === "02-ha-node-b.md"));
  assert.equal(files(first).has(baselineFile), false);
  const edited = generate({ ...incomplete, baseline: { idleMinutes: "3" } });
  assert.match(preview(edited) ?? "", /set admintimeout 3\n/);
  assert.equal(files(edited).has(baselineFile), false);
  assert.equal(preview(generate({ ...incomplete, baseline: { idleMinutes: "481" } })), undefined);
});

test("FortiGate HA keeps node setup copyable and restores the shared baseline when DNS is complete", () => {
  const baselineFile = "03-ha-cluster-baseline.cli";
  const baseline = { dnsPrimary: "192.0.2.53", dnsTransport: "cleartext", ntpPrimary: "ntp.example.test" };
  const preview = (result: ReturnType<typeof generate>) => result.previewBlocks.find(({ file }) => file === baselineFile)?.cli;

  const incomplete = generate({ ...input, baseline });
  assert.equal(preview(incomplete), undefined);
  assert.ok(incomplete.issues.some(({ path }) => path === "baseline.dnsSecondary"));
  assert.ok(incomplete.previewBlocks.some(({ file }) => file === "01-ha-node-a.md"));

  const validBaseline = { ...baseline, dnsSecondary: "198.51.100.53" };
  const valid = generate({ ...input, baseline: validBaseline });
  assert.match(preview(valid) ?? "", /config system dns[\s\S]*set secondary 198\.51\.100\.53[\s\S]*config system ntp/);
  assert.equal(files(valid).has(baselineFile), false);
  assert.equal(files(generate({ ...joined, baseline })).has(baselineFile), false);
  assert.equal(files(generate({ ...joined, baseline: validBaseline })).get(baselineFile), preview(valid));
  assert.equal(preview(generate({ ...input, baseline: { ...validBaseline, idleMinutes: "481" } })), undefined);

  const encrypted = { ...validBaseline, dnsTransport: "dot", dnsServerHostnames: "dns.example.test" };
  const encryptedPreview = preview(generate({ ...input, baseline: encrypted }));
  assert.match(encryptedPreview ?? "", /set protocol dot\n +set server-hostname "dns\.example\.test"/);
  const encryptedExport = files(generate({ ...joined, baseline: encrypted }));
  assert.equal(encryptedExport.get(baselineFile), encryptedPreview);
  assert.match(encryptedExport.get("review-checklist.md") ?? "", /chuỗi tin cậy trên cả hai node/);
});

test("100/200 FGCP uses a common renderer and exact release, port and speed profiles", () => {
  for (const model of ["FG-100F", "FG-101F", "FG-200E", "FG-201E", "FG-200F", "FG-201F", "FG-200G", "FG-201G"]) {
    for (const [version, build] of [["7.6.6", "3652"], ["7.6.7", "3704"], ["7.6.8", "3744"]]) {
      const device = findDevice({ ...input.device, model, version, build })!;
      const hardware = fgcpSelectedHardware(device, {});
      assert.ok(hardware);
      assert.equal(fgcpSelectedHardware({ ...device, build: "9999" }, {}), undefined);
      assert.ok(hardware.heartbeat.every((name) => device.ports.some((port) => port.name === name)));
      assert.equal(fgcpSelectedHardware(device, { heartbeat2: hardware.heartbeat[0] }), undefined);
      if (model.endsWith("G")) {
        const ports = new Map(fgcpHeartbeatOptions(device).map(({ name, mbps }) => [name, mbps]));
        assert.deepEqual(ports.get("port8"), [1000]);
        assert.deepEqual(ports.get("port9"), [1000, 2500, 5000]);
      }
    }
  }
});

test("switching a physical design to HA retains it and gates its CLI on matched Primary and port review", () => {
  assert.match(files(generate({ ...input, deployment: undefined })).get("02-interfaces.cli")!, /edit "wan2"/);
  const pending = files(generate(input));
  const planning = generate({ ...input, deployment: { ...deployment, haPrepReviewed: undefined } });
  const preview = (name: string) => planning.previewBlocks.find((block) => block.file === name)?.cli;
  assert.match(preview("01-ha-node-a.md") ?? "", /set hostname "lab-a"[\s\S]*set priority 200/);
  assert.match(preview("02-ha-node-b.md") ?? "", /set hostname "lab-b"[\s\S]*set priority 127/);
  assert.deepEqual(planning.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
  assert.match(pending.get("01-ha-node-a.md")!, /set hbdev "ha1" 150 "port12" 80[\s\S]*set priority 200/);
  assert.equal(pending.has("02-interfaces.cli"), false);
  const draft = readDraft(serializeDraft(joined));
  assert.equal(draft.deployment?.kind, "fortigate-ha");
  assert.deepEqual(draft.physical, input.physical);
  assert.equal(draft.deployment?.haObservation, undefined);
  assert.equal(draft.deployment?.heartbeatPriority2, "80");
  assert.equal(files(generate(draft)).has("02-interfaces.cli"), false);

  const reviewKey = generate(joined).restoredPortReview?.key;
  assert.ok(reviewKey);
  const reviewed = { ...joined, restoredPortReviewKey: reviewKey };
  const output = files(generate(reviewed));
  assert.match(output.get("02-interfaces.cli")!, /edit "wan2"[\s\S]*set alias "Data"/);
  assert.doesNotMatch(output.get("03-ha-cluster-baseline.cli")!, /set hostname/);
  assert.equal(preview("02-interfaces.cli"), output.get("02-interfaces.cli"));
  assert.equal(preview("03-ha-cluster-baseline.cli"), output.get("03-ha-cluster-baseline.cli"));
  const checklist = output.get("review-checklist.md")!;
  const dataStep = checklist.indexOf("Nạp \x6002-interfaces.cli");
  assert.ok(dataStep >= 0 && dataStep < checklist.indexOf("5. Nối WAN/LAN"));
  assert.equal(files(generate({ ...reviewed, deployment: { ...deployment, haObservation: { ...observation, primary: "a" } } })).has("02-interfaces.cli"), false);
  assert.equal(files(generate({ ...reviewed, physical: [{ port: "port12", alias: "Collision", cidr: "" }] })).has("02-interfaces.cli"), false);
  assert.equal(files(generate({ ...reviewed, deployment: { ...deployment, heartbeatPriority2: "513", haObservation: observation } })).has("02-interfaces.cli"), false);
});

test("HA cleanup evidence requires the serial and role followed by prompt-bound tables", () => {
  const primary = { name: "lab-b", serial: serialB, model, version, build };
  const output = 'lab-b (Primary) # show system virtual-switch\nconfig system virtual-switch\nend\nlab-b (Primary) #';
  const status = [
    "lab-b (Primary) # get system status", "Version: FortiGate-100F v7.6.7,build3704,261022 (GA.M)",
    "Serial-Number: " + serialB, "Hostname: lab-b", "Current HA mode: a-p, primary",
    "Operation Mode: NAT", "Current virtual domain: root", "Virtual domain configuration: disable", output,
  ].join("\n");
  assert.equal(readPrimaryCapture(status, primary), output);
  assert.equal(readPrimaryCapture(status.replace(serialB, serialA), primary), undefined);
  assert.equal(readPrimaryCapture(status.replace("build3704", "build3744"), primary), undefined);
  assert.equal(readPrimaryCapture(status.replace("a-p, primary", "a-p, secondary"), primary), undefined);
  assert.equal(readFortiDiscovery(output, { primaryHost: "lab-b" }).sourceHost, "lab-b");
  assert.ok(readFortiDiscovery(output.replace(/(lab-b \(Primary\) #)$/, "lab-a #"), { primaryHost: "lab-b" }).error);
  assert.ok(readFortiDiscovery(output.replace('lab-b (Primary) # show system virtual-switch\n', ''), { primaryHost: "lab-b" }).error);
  const refcount = 'lab-b (Primary) # diagnose sys cmdb refcnt show system.interface.name lan';
  assert.ok("error" in readFortiRefcount(refcount + '\nlab-b (Primary) #', "lab-b"));
  assert.ok("reports" in readFortiRefcount(refcount + '\nThe total reference number is 0\nlab-b (Primary) #', "lab-b"));
});

test("HA firmware retarget requires the new Primary to reread the tables that blocked shared Interfaces", () => {
  const before = { name: "lab-b", serial: serialB, model, version, build };
  const after = { name: "lab-a", serial: serialA, model, version: "7.6.8", build: "3744" };
  const table = (primary: FortiPrimaryTarget, path: string, rows: string[]) => {
    const prompt = `${primary.name} (Primary) #`;
    const status = [
      `${prompt} get system status`, `Version: FortiGate-100F v${primary.version},build${primary.build},261022 (GA.M)`,
      `Serial-Number: ${primary.serial}`, `Hostname: ${primary.name}`, "Current HA mode: a-p, primary",
      "Operation Mode: NAT", "Current virtual domain: root", "Virtual domain configuration: disable",
      `${prompt} show ${path}`, `config ${path}`, ...rows, "end", prompt,
    ].join("\n");
    const capture = readPrimaryCapture(status, primary);
    assert.ok(capture);
    const parsed = readFortiDiscovery(capture, { primaryHost: primary.name });
    if (parsed.error !== undefined) assert.fail(parsed.error);
    return { ...parsed, sourceHost: primary.name, sourceSerial: primary.serial };
  };
  const review = (design: ProjectInput) => ({ ...design, restoredPortReviewKey: generate(design).restoredPortReview?.key });
  const occupied = applyFortiEvidence(joined, table(before, "system interface", [
    ' edit "existing-lag"', "  set type aggregate", '  set member "wan2" "port1"', " next",
  ]), ["wan2"]);
  assert.ok(generate(occupied).issues.some(({ message }) => message.includes("existing-lag")));
  assert.equal(files(generate(review(occupied))).has("02-interfaces.cli"), false);

  const next = retargetFirmwareDesign(occupied, { ...input.device, version: after.version, build: after.build });
  assert.equal(next.deployment?.kind, "fortigate-ha");
  assert.equal(next.deployment.haObservation, undefined);
  const reopened = readDraft(serializeDraft(next));
  assert.equal(reopened.deployment?.kind, "fortigate-ha");
  const verified = resetFortiEvidence({ ...reopened, deployment: { ...reopened.deployment, haObservation: {
    ...observation, primary: "a", version: after.version, build: after.build,
  } } });
  assert.equal(verified.fortiEvidence?.sourceChanged, true);
  assert.equal(verified.fortiEvidence?.sourceSerial, undefined);
  assert.equal(files(generate(review(verified))).has("02-interfaces.cli"), false);
  assert.equal(applyFortiEvidence(verified, table(after, "system ntp", [" set server-mode disable"]), ["wan2"]), verified);

  const refreshed = applyFortiEvidence(verified,
    table(after, "system interface", [' edit "wan2"', "  set type physical", " next"]), ["wan2"]);
  assert.equal(refreshed.fortiEvidence?.sourceChanged, undefined);
  assert.equal(refreshed.fortiEvidence?.sourceSerial, after.serial);
  assert.equal(files(generate(refreshed)).has("02-interfaces.cli"), false);
  assert.match(files(generate(review(refreshed))).get("02-interfaces.cli") ?? "", /edit "wan2"/);
});

test("HA LACP requires an explicit Secondary choice and cannot reuse a monitor or heartbeat port", () => {
  const data: ProjectInput = {
    ...joined, physical: [], aggregates: [{ name: "ag-uplink", alias: "", cidr: "", members: ["port1", "port2"], mode: "active" }],
    fortiEvidence: { sourceHost: "lab-b", sourceSerial: serialB, hasBothLanTables: true, hasFullInterfaceTable: true,
      interfaceNames: ["port1", "port2"], lan: [],
      physicalInterfaces: ["port1", "port2"].map((name) => ({ name, mode: "static", hasIpv4: false, hasSecondaryIpv4: false,
        hasDhcpRelay: false, hasIpv6: false })) },
  };
  // Verify unaffected port review and the HA-only LACP decision independently.
  const ready = { ...data, restoredPortReviewKey: generate(data).restoredPortReview?.key };
  assert.ok(generate(ready).issues.some(({ path }) => path === "deployment.lacpSecondary"));
  const ha: FortiGateHaInput = { ...deployment, haObservation: observation, lacpSecondary: "disable" };
  const rendered = generate({ ...ready, deployment: ha });
  assert.deepEqual(rendered.issues, []);
  const output = files(rendered);
  assert.match(output.get("02-interfaces.cli")!, /set lacp-mode active\n\s*set lacp-ha-secondary disable/);
  const monitored = { ...ready, deployment: { ...ha, wanPort: "port1", reviewed: true as const } };
  assert.ok(!files(generate(monitored)).has("02-interfaces.cli") && !files(generate(monitored)).has("04-ha-link-monitor.cli"));
  const collision = { ...ready, deployment: ha, aggregates: [{ ...ready.aggregates[0], members: ["port1", "port12"] }] };
  assert.ok(!files(generate(collision)).has("02-interfaces.cli"));
});

test("one HA cleanup selection stages only observed operations from the current Primary", () => {
  const ha = { ...deployment, haObservation: observation, lacpSecondary: "disable" as const };
  const device = findDevice(input.device)!;
  const primary = fgcpPrimary(ha, device, input.device.hostname)!;
  const evidence: NonNullable<ProjectInput["fortiEvidence"]> = {
    sourceHost: primary.name, sourceSerial: primary.serial, hasBothLanTables: true,
    hasFullInterfaceTable: true, interfaceNames: ["port1", "port2", "port3", "lan"],
    lan: [{ name: "lan", type: "hardware", members: ["port1", "port3"] }],
    physicalInterfaces: ["port1", "port2"].map((name) => ({ name, mode: "static", hasIpv4: false, hasSecondaryIpv4: false,
      hasDhcpRelay: false, hasIpv6: false })),
    hasDhcpTable: true, dhcp: [{ id: "7", interface: "port2" }, { id: "8", interface: "lan" }],
  };
  const connected: ProjectInput = { ...joined, deployment: ha, fortiEvidence: evidence, physical: [],
    aggregates: [{ name: "lag-data", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }] };
  const result = generate(connected);
  const cleanupPreview = result.previewBlocks.find(({ file }) => file === "00-factory-cleanup.cli");
  assert.match(cleanupPreview?.detail ?? "", /Primary lab-b/);
  assert.match(cleanupPreview?.cli ?? "", /delete 7[\s\S]*delete "port1"/);
  assert.match(result.previewBlocks.find(({ file }) => file === "02-interfaces.cli")?.detail ?? "", /Chạy 00-factory-cleanup\.cli/);
  assert.equal(files(result).has("00-factory-cleanup.cli"), false);
  const plan = planObservedCleanup(evidence, result.usedPhysicalPorts, result.lacpMembers ?? [], result.fortilinkPorts,
    fgcpDataDevice(device, ha).ports, result.memberAddresses);
  const prepare = (project: ProjectInput, target: FortiPrimaryTarget | undefined) => prepareObservedPortSelections(
    project, plan, result.factoryKey, result.fortilinkPorts, result.memberAddresses, target);
  assert.equal(prepare(connected, undefined), connected);
  assert.equal(prepare(connected, { ...primary, serial: serialA }), connected);
  assert.equal(prepare(connected, { ...primary, name: "lab-a" }), connected);
  const stale: ProjectInput = { ...connected, fortiEvidence: { ...evidence, sourceChanged: true } };
  assert.equal(prepare(stale, primary), stale);
  const incomplete = prepare({ ...connected, fortiEvidence: { ...evidence, hasBothLanTables: false } }, primary);
  assert.equal(incomplete.factory?.lanMode, "check");
  assert.equal(incomplete.factory?.dhcpIds, "7");

  const staged = prepare(connected, primary);
  assert.equal(staged.factory?.lanMode, "observed");
  assert.equal(staged.factory?.removeEmptySwitches, false);
  assert.equal(staged.factory?.dhcpIds, "7");
  assert.equal(staged.factory?.confirmed, false);
  assert.equal(prepare(staged, primary), staged);
  assert.equal(files(generate(staged)).has("00-factory-cleanup.cli"), false);
  const confirmed: ProjectInput = { ...staged, factory: { ...staged.factory!, confirmed: true } };
  const reviewed = { ...confirmed, restoredPortReviewKey: generate(confirmed).restoredPortReview?.key };
  const cleanup = files(generate(reviewed)).get("00-factory-cleanup.cli") ?? "";
  assert.match(cleanup, /delete 7\b/);
  assert.match(cleanup, /delete "port1"/);
  assert.doesNotMatch(cleanup, /delete 8\b|delete "port3"|delete "lan"/);
  const moved: ProjectInput = { ...reviewed, deployment: { ...ha, haObservation: { ...observation, primary: "a" } } };
  assert.equal(files(generate(moved)).has("00-factory-cleanup.cli"), false);
  assert.equal(generate(moved).previewBlocks.some(({ file }) => file === "00-factory-cleanup.cli"), false);
  assert.equal(generate({ ...connected, deployment: { ...ha, lacpSecondary: undefined } })
    .previewBlocks.some(({ file }) => file === "00-factory-cleanup.cli"), false);
});

test("HA whole hardware switch cleanup uses matching dependency evidence from the current Primary", () => {
  const ha = { ...deployment, haObservation: observation, lacpSecondary: "disable" as const };
  const device = findDevice(input.device)!;
  const primary = fgcpPrimary(ha, device, input.device.hostname)!;
  const evidence: NonNullable<ProjectInput["fortiEvidence"]> = {
    sourceHost: primary.name, sourceSerial: primary.serial, hasBothLanTables: true,
    hasFullInterfaceTable: true, interfaceNames: ["port1", "port2", "lan", "mgmt"], lanInterfaceTypes: { lan: "hardware" },
    lan: [{ name: "lan", type: "hardware", members: ["port1", "port2"] }],
    physicalInterfaces: ["port1", "port2"].map((name) => ({ name, mode: "static", hasIpv4: false, hasSecondaryIpv4: false,
      hasDhcpRelay: false, hasIpv6: false })),
    hasDhcpTable: true, dhcp: [{ id: "7", interface: "mgmt" }, { id: "8", interface: "lan" }],
    ntp: { serverMode: "disable", listen: [], clientEgress: [] },
    references: { "interface/lan": [{ kind: "dhcp", id: "8", table: "system.dhcp.server" }] },
  };
  const connected: ProjectInput = { ...joined, deployment: ha, fortiEvidence: evidence, physical: [],
    aggregates: [{ name: "lag-data", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }] };
  const result = generate(connected);
  const factoryFile = "00-factory-cleanup.cli";
  const preview = result.previewBlocks.find(({ file }) => file === factoryFile);
  assert.match(preview?.detail ?? "", /Primary lab-b/);
  assert.equal(preview?.cli, 'config system dhcp server\n    delete 8\nend\n\nconfig system virtual-switch\n    delete "lan"\nend\n');
  assert.ok(!files(result).has(factoryFile));

  const plan = planObservedCleanup(evidence, result.usedPhysicalPorts, result.lacpMembers ?? [], result.fortilinkPorts,
    fgcpDataDevice(device, ha).ports, result.memberAddresses);
  const staged = prepareObservedPortSelections(connected, plan, result.factoryKey, result.fortilinkPorts, result.memberAddresses, primary);
  assert.equal(staged.factory?.removeEmptySwitches, true);
  assert.ok(!files(generate(staged)).has(factoryFile));
  const confirmed: ProjectInput = { ...staged, factory: { ...staged.factory!, confirmed: true } };
  const reviewed = { ...confirmed, restoredPortReviewKey: generate(confirmed).restoredPortReview?.key };
  assert.equal(files(generate(reviewed)).get(factoryFile), preview?.cli);
  assert.match(files(generate(reviewed)).get("02-interfaces.cli") ?? "", /set member "port1" "port2"/);

  const reassigned = generate({ ...reviewed, deployment: { ...ha, haObservation: { ...observation, primary: "a" } } });
  assert.ok(!files(reassigned).has(factoryFile));
  assert.ok(!reassigned.previewBlocks.some(({ file }) => file === factoryFile));

  const wrongBuild = generate({ ...reviewed, deployment: { ...ha, haNodePrep: {
    b: { model, version, build: "3900", serial: serialB, hostname: "lab-b", ports: ["ha1", "port12"], lan: [] },
  } } });
  assert.ok(wrongBuild.issues.some(({ path }) => path === "deployment.haNodePrep.b"));
  assert.ok(!files(wrongBuild).has(factoryFile));
  assert.ok(!wrongBuild.previewBlocks.some(({ file }) => file === factoryFile));
});

test("HA FortiLink deletion is copyable from verified Primary evidence before export review", () => {
  const ha = { ...deployment, haObservation: observation, lacpSecondary: "disable" as const };
  const project: ProjectInput = { ...joined, deployment: ha, physical: [],
    aggregates: [{ name: "lag-optic", members: ["x1", "x2"], mode: "active", alias: "", cidr: "" }] };
  const primary = generate(project).verifiedFortiPrimary;
  assert.ok(primary);
  assert.equal(primary.serial, serialB);
  const prompt = "lab-b (Primary) #";
  const identity = [
    `${prompt} get system status`, "Version: FortiGate-100F v7.6.7,build3704,261022 (GA.M)", `Serial-Number: ${serialB}`,
    "Hostname: lab-b", "Current HA mode: a-p, primary", "Operation Mode: NAT", "Current virtual domain: root",
    "Virtual domain configuration: disable",
  ];
  const show = (table: string, ...rows: string[]) => [`${prompt} show ${table}`, `config ${table}`, ...rows, "end"];
  const transcript = [
    ...identity,
    ...show("system interface", ' edit "x1"', "  set type physical", " next", ' edit "x2"', "  set type physical", " next",
      ' edit "fortilink"', "  set fortilink enable", "  set type aggregate", '  set member "x1" "x2"', " next"),
    ...show("system virtual-switch"), ...show("system switch-interface"),
    ...show("system dhcp server", " edit 9", '  set interface "fortilink"', " next"),
    ...show("system ntp", " set server-mode enable", ' set interface "fortilink"'),
    ...show("switch-controller managed-switch"), prompt,
  ].join("\n");
  const body = readPrimaryCapture(transcript, primary);
  assert.ok(body);
  assert.equal(readPrimaryCapture(transcript.replace(serialB, serialA), primary), undefined);
  const discovery = readFortiDiscovery(body, { primaryHost: primary.name });
  if (discovery.error !== undefined) assert.fail(discovery.error);
  assert.equal(discovery.hasManagedFortiSwitches, false);
  const source = { sourceHost: primary.name, sourceSerial: primary.serial };
  const observed = applyFortiEvidence(project, { ...discovery, ...source }, ["x1", "x2"]);
  const refBody = readPrimaryCapture([
    ...identity, `${prompt} diagnose sys cmdb refcnt show system.interface.name fortilink`,
    "entry used by table system.dhcp.server:id '9'",
    "entry used by child table interface:interface-name 'fortilink' of complex system.ntp:interface.interface-name",
    prompt,
  ].join("\n"), primary);
  assert.ok(refBody);
  const references = readFortiRefcount(refBody, primary.name, ["interface/fortilink"]);
  assert.ok("reports" in references);
  const verified = applyFortiReferences(observed, { ...references, ...source });
  const result = generate(verified);
  const preview = new Map(result.previewBlocks.map((block) => [block.file, block]));
  const factoryFile = "00-factory-cleanup.cli";
  const linkFile = "00-fortilink-cleanup.cli";
  const interfacesFile = "02-interfaces.cli";
  const networkFiles = [factoryFile, linkFile, interfacesFile];
  assert.match(preview.get(factoryFile)?.cli ?? "", /delete 9\nend/, JSON.stringify(result.issues));
  assert.match(preview.get(linkFile)?.cli ?? "", /config system ntp[\s\S]*delete "fortilink"/);
  assert.match(preview.get(linkFile)?.detail ?? "", /Primary lab-b/);
  assert.match(preview.get(interfacesFile)?.cli ?? "", /set member "x1" "x2"/);
  assert.match(preview.get(interfacesFile)?.detail ?? "", /00-factory-cleanup\.cli.*00-fortilink-cleanup\.cli/);
  assert.equal(verified.fortilink, undefined);
  assert.equal(verified.restoredPortReviewKey, undefined);
  for (const name of networkFiles) assert.equal(files(result).has(name), false, name);

  for (const deployment of [
    { ...ha, haObservation: { ...observation, primary: "a" as const } },
    { ...ha, haObservation: undefined },
  ]) {
    const blocked = generate({ ...verified, deployment });
    assert.ok(!blocked.previewBlocks.some(({ file }) => file === factoryFile || file === linkFile));
    for (const name of networkFiles) assert.equal(files(blocked).has(name), false, name);
  }
});

test("a combined console read commits both FGCP and fresh tables while retaining outstanding dependency checks", () => {
  const occupied: ProjectInput = { ...input, fortiEvidence: {
    sourceChanged: true, recheckTables: ["interfaces", "dhcp"], unreadReferences: ["interface/wan2"],
    otherMembership: [{ source: "interface", name: "lag-old", members: ["wan2"] }],
  }};
  const evidence = { switches: [], dhcp: [], sourceHost: "LAB-B", sourceSerial: serialB, hasDhcpTable: true as const };
  const partial = stageFgcpConsoleProject(occupied, observation, evidence);
  assert.ok("error" in partial && partial.error.includes("show system interface"));
  assert.equal(occupied.deployment?.kind === "fortigate-ha" && occupied.deployment.haObservation, undefined);
  const mismatch = stageFgcpConsoleProject(occupied, observation, { ...evidence, sourceSerial: serialA });
  assert.ok("error" in mismatch);
  const checked = stageFgcpConsoleProject(occupied, observation, { ...evidence,
    hasBoundedInterfaceTable: true, hasFullInterfaceTable: true, interfaceObjects: ["wan2"],
  });
  assert.ok("project" in checked);
  const next = checked.project;
  assert.equal(next.deployment?.kind === "fortigate-ha" && next.deployment.haObservation?.primary, "b");
  assert.equal(next.fortiEvidence?.sourceSerial, serialB);
  assert.deepEqual(next.fortiEvidence?.unreadReferences, ["interface/wan2"]);
  assert.equal(next.restoredPortReviewKey, undefined);
  assert.equal(files(generate(next)).has("02-interfaces.cli"), false);
  assert.doesNotMatch(serializeDraft(next), /sourceSerial|haObservation|lag-old/);
});
