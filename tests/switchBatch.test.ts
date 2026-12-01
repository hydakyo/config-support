import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { comwareIrfNetworkDevice, planComwareIrfNetwork } from "../src/comwareIrf.ts";
import { newDeployment } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";
import { renderCiscoStackwise } from "../src/platforms/cisco.ts";
import { stackPortsResolver, stackwiseDevice } from "../src/stackwiseCatalog.ts";
import { prepareSwitchBatch, switchBatchHeader } from "../src/switchBatch.ts";
import { switchInputFormat } from "../src/switchInput.ts";

type BatchOptions = Parameters<typeof prepareSwitchBatch>[1];
const table = (...rows: string[][]) => [switchBatchHeader, ...rows].map((row) => row.join("\t")).join("\n");

function target(model: string, os?: string): DeviceCatalogEntry {
  const entry = devices.find((device) => device.model === model && (!os || os === device.os));
  assert.ok(entry, model);
  return entry;
}

function project(device: DeviceCatalogEntry, platform: Record<string, string> = {}): ProjectInput {
  const { vendor, model, version, build, hardwareRevision } = device;
  return {
    device: { vendor, model, version, build, hardwareRevision, hostname: "lab-switch" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform,
  };
}

function options(device: DeviceCatalogEntry, input = project(device)): BatchOptions {
  const format = switchInputFormat(device.os);
  const choices = generate(input).switching;
  assert.ok(format);
  assert.ok(choices);
  return {
    format, choices, ports: device.ports, os: device.os,
    lagField: ["aos-cx", "aos-switch", "junos"].includes(format.syntax) ? "lags" : "lacp",
  };
}

test("Ethernet batch refers to later VLAN rows, retains source lines and preserves deployment review", () => {
  const device = target("C1000-24T-4G-L");
  const text = "\uFEFF" + table(
    ["port", "", "", "Gi1/0/1-3", "access", "20"],
    [],
    ["vlan", "20", "USERS"], ["vlan", "30", "VOICE"],
    ["lacp", "2", "", "Gi1/0/23+Gi1/0/24", "trunk", "20", "30", "active"],
  ).replaceAll("\n", "\r\n");
  const draft = prepareSwitchBatch(text, options(device));
  assert.ok(!("error" in draft), "error" in draft ? draft.error : "");
  assert.deepEqual(draft.lines, {
    vlans: "20,USERS\n30,VOICE", ports: "Gi1/0/1-3,access,20", lacp: "2,active,Gi1/0/23+Gi1/0/24,trunk,20+30,20",
  });
  assert.deepEqual(draft.sourceRows, { vlans: [4, 5], ports: [2], lacp: [6] });
  assert.equal(draft.addedPorts, 5);
  const candidate = generate(project(device, draft.lines));
  assert.ok(candidate.switching && draft.matches(candidate.switching));
  assert.ok(candidate.issues.some(({ path }) => path === "platform.factoryReviewed"));
  assert.ok(!candidate.files.some(({ name }) => name === "02-interfaces.cli"));
  const approved = project(device, { ...draft.lines, factoryReviewed: "yes" });
  const exportCli = generate(approved).files.find(({ name }) => name === "02-interfaces.cli")?.text ?? "";
  assert.match(exportCli, /switchport trunk native vlan 20/);
  assert.match(exportCli, /channel-group 2 mode active/);
  const restored = readDraft(serializeDraft(approved));
  assert.deepEqual(restored.platform, draft.lines);
  assert.equal(generate(restored).previewBlocks.find(({ file }) => file === "02-interfaces.cli")?.cli.trim(), exportCli.trim());
});

test("a common batch passes the native VLAN, port and LACP parser for each Ethernet OS", () => {
  const osSeen = new Set<string>();
  for (const device of devices) {
    const format = switchInputFormat(device.os);
    if (!device.os || !format || osSeen.has(device.os)) continue;
    osSeen.add(device.os);
    const { choices, lagField } = options(device);
    const { memberGrouping = "media", minId } = choices.lag;
    const access = device.ports.find(({ vlan, physical, cliNameVerified }) => vlan && physical && cliNameVerified !== false);
    const candidates = device.ports.filter((port) => port !== access && port.physical && port.lacp && port.cliNameVerified !== false);
    const member = candidates.find((port, index) => candidates.some((peer, peerIndex) => peerIndex > index && peer[memberGrouping] === port[memberGrouping]));
    const peer = candidates.find((port) => port !== member && port[memberGrouping] === member?.[memberGrouping]);
    assert.ok(access && member && peer, device.os);
    const fixedMode = format.lag === "csv-auto" || format.lag === "space-dynamic";
    const name = minId === undefined ? "Uplink" : String(minId);
    const text = table(
      ["vlan", "20", "USERS"], ["vlan", "30", "VOICE"],
      ["port", "", "", access.name, "access", "20"],
      ["lacp", name, "", `${member.name}+${peer.name}`, "trunk", format.syntax === "junos" ? "" : "20", "30", fixedMode ? "" : "active"],
    );
    const plan = prepareSwitchBatch(text, { format, choices, ports: device.ports, os: device.os, lagField });
    assert.ok(!("error" in plan), "error" in plan ? `${device.os}: ${plan.error}` : "");
    const candidate = generate(project(device, { ...plan.lines, factoryReviewed: "yes" }));
    assert.ok(candidate.switching && plan.matches(candidate.switching), device.os);
    assert.deepEqual(candidate.issues.filter(({ section, severity }) => section === "interfaces" && severity === "error"), [], device.os);
    assert.ok(candidate.files.some(({ name }) => name === "02-interfaces.cli"), device.os);
  }
  assert.equal(osSeen.size, 11);
});

test("VRP batch accepts a 10GE range and preserves explicitly selected default VLAN", () => {
  const huawei = target("S5735-L24T4XE-A-V2", "VRP");
  const rows = table(
    ["vlan", "20", "USERS"],
    ["port", "", "", "GE1/0/1-3", "access", "20"],
    ["lacp", "0", "", "10ge1/0/1 - 10ge1/0/2", "trunk", "1", "20"],
  );
  const prepared = prepareSwitchBatch(rows, options(huawei));
  assert.ok(!("error" in prepared), "error" in prepared ? prepared.error : "");
  assert.deepEqual(prepared.lines, {
    vlans: "20,USERS", ports: "GE1/0/1-3,access,20", lacp: "0,10GE1/0/1+10GE1/0/2,trunk,1+20,1",
  });
  const pending = generate(project(huawei, prepared.lines));
  assert.ok(pending.switching && prepared.matches(pending.switching));
  const preview = pending.previewBlocks.find(({ file }) => file === "02-interfaces.cli")?.cli;
  assert.ok(preview);
  assert.match(preview, /interface Eth-Trunk 0\n mode lacp-static\n port link-type trunk\n port trunk allow-pass vlan 1 20\n port trunk pvid vlan 1/);
  assert.doesNotMatch(preview, /undo port trunk allow-pass vlan 1/);
  assert.ok(!pending.files.some(({ name }) => name === "02-interfaces.cli"));
  const invalid = prepareSwitchBatch(rows.replace("10ge1/0/2", "10ge1/0/5"), options(huawei));
  assert.ok("error" in invalid);
  assert.match(invalid.error, /^Dòng 4: .*10GE1\/0\/5/);
});

test("Ethernet batch preserves native tagging intent on AOS-CX and guards Junos trunk membership", () => {
  const cx = target("JL678A");
  const trunk = table(["vlan", "20", "USERS"], ["vlan", "30", "VOICE"], ["port", "", "", "1/1/1", "trunk", "20", "30", "", "tagged"]);
  const tagged = prepareSwitchBatch(trunk, options(cx));
  assert.ok(!("error" in tagged));
  const cxCli = generate(project(cx, { ...tagged.lines, factoryReviewed: "yes" })).files.find(({ name }) => name === "02-interfaces.cli")?.text ?? "";
  assert.match(cxCli, /vlan trunk native 20 tag\n vlan trunk allowed 20,30/);
  const pc = target("C9200L-24T-4G");
  const unsupportedTag = prepareSwitchBatch(trunk.replace("1/1/1", "Gi1/0/1"), options(pc));
  assert.ok("error" in unsupportedTag);
  assert.match(unsupportedTag.error, /^Dòng 4:.*Native tagged/);

  const junos = devices.find(({ os }) => os === "Junos OS");
  assert.ok(junos);
  const [first, second] = junos.ports.filter(({ lacp, physical }) => lacp && physical);
  assert.ok(first && second);
  const junosRow = ["lacp", "AE0", "", `${first.name}+${second.name}`, "trunk", "", "20+30", "active"];
  const sample = (row: string[]) => table(["vlan", "20", "USERS"], ["vlan", "30", "VOICE"], row);
  const ae = prepareSwitchBatch(sample(junosRow), options(junos));
  assert.ok(!("error" in ae));
  assert.deepEqual(ae.lines, {
    vlans: "USERS 20\nVOICE 30", lags: `ae0 active ${first.name} ${second.name}`, ports: "ae0 trunk USERS,VOICE",
  });
  assert.deepEqual(ae.sourceRows, { vlans: [2, 3], lags: [4], ports: [4] });
  junosRow[5] = "20";
  const unsupportedNative = prepareSwitchBatch(sample(junosRow), options(junos));
  assert.ok("error" in unsupportedNative);
  assert.match(unsupportedNative.error, /^Dòng 4:.*Junos/);
});

test("Ethernet batch renders shutdown-only rows through AOS-CX and Comware without VLAN membership", () => {
  for (const device of [target("JL678A"), target("JL828A", "Comware 7")]) {
    const port = device.ports.find(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false);
    assert.ok(port);
    const source = table(["port", "", "", port.name, "shutdown"]);
    const batch = prepareSwitchBatch(source, options(device));
    assert.ok(!("error" in batch), "error" in batch ? batch.error : "");
    const output = generate(project(device, { ...batch.lines, factoryReviewed: "yes" }));
    assert.ok(output.switching && batch.matches(output.switching));
    const cli = output.files.find(({ name }) => name === "02-interfaces.cli")?.text ?? "";
    assert.ok(cli.includes(`interface ${port.name}\n shutdown\n`));
    const contradictory = prepareSwitchBatch(source + "\t20", options(device));
    assert.ok("error" in contradictory);
    assert.match(contradictory.error, /^Dòng 2:.*shutdown/);
  }
});

test("logical StackWise uses each member inventory and refuses out-of-range shorthand", () => {
  const device = target("C9300-24T");
  const stack = stackwiseDevice(device);
  assert.ok(stack);
  const batchOptions = { ...options(device), ports: stack.ports, resolveSelection: stackPortsResolver(stack) };
  const sample = (ports: string) => table(["vlan", "20", "USERS"], ["port", "", "", ports, "access", "20"],
    ["lacp", "10", "", "1:11+2:11", "access", "20", "", "active"]);
  const batch = prepareSwitchBatch(sample("1:1-3+2:1-3"), batchOptions);
  assert.ok(!("error" in batch), "error" in batch ? batch.error : "");
  assert.equal(batch.lines.ports, "Gi1/0/1-3+Gi2/0/1-3,access,20");
  const candidate = renderCiscoStackwise(project(device, batch.lines), device);
  assert.deepEqual(candidate.issues, []);
  assert.ok(candidate.switching && batch.matches(candidate.switching));
  const invalid = prepareSwitchBatch(sample("2:24-25"), batchOptions);
  assert.ok("error" in invalid);
  assert.match(invalid.error, /Dòng 3:.*Gi2\/0\/25/);
});

test("Comware IRF batch excludes dedicated ports and preserves model-selected LACP", () => {
  const device = target("JL828A", "Comware 7");
  const deployment = newDeployment("comware-irf");
  assert.equal(deployment.kind, "comware-irf");
  const { choices } = planComwareIrfNetwork(device, deployment);
  const batchOptions = { ...options(device), choices, ports: comwareIrfNetworkDevice(device).ports };
  const sample = (ports: string, mode = "") => table(["vlan", "20", "USERS"], ["port", "", "", ports, "access", "20"],
    ["lacp", "10", "", "GigabitEthernet1/0/3+GigabitEthernet2/0/3", "access", "20", "", mode]);
  const result = prepareSwitchBatch(sample("GigabitEthernet2/0/1-2"), batchOptions);
  assert.ok(!("error" in result), "error" in result ? result.error : "");
  const candidate = planComwareIrfNetwork(device, { ...deployment, ...result.lines });
  assert.deepEqual(candidate.issues, []);
  assert.ok(result.matches(candidate.choices));
  const reserved = prepareSwitchBatch(sample("GigabitEthernet2/0/24"), batchOptions);
  assert.ok("error" in reserved);
  assert.match(reserved.error, /Dòng 3:.*GigabitEthernet2\/0\/24/);
  const wrongMode = prepareSwitchBatch(sample("GigabitEthernet2/0/1-2", "passive"), batchOptions);
  assert.ok("error" in wrongMode);
  assert.match(wrongMode.error, /Dòng 4:.*LACP/);
});

test("batch options stay untouched when any row is invalid and identical VLAN declarations are reusable", () => {
  const device = target("C9200L-24T-4G");
  const input = project(device, { vlans: "20,USERS", ports: "Gi1/0/1,access,20" });
  const batchOptions = options(device, input);
  const saved = {
    vlans: [...batchOptions.choices.vlans],
    ports: [...batchOptions.choices.usedPorts],
    groups: [...batchOptions.choices.lag.groups],
  };
  const exact = prepareSwitchBatch("name\ttype\tid\nUSERS\tvlan\t20", batchOptions);
  assert.ok(!("error" in exact));
  assert.deepEqual(exact.lines, {});
  assert.equal(exact.reusedVlans, 1);
  const cases: [string, RegExp][] = [
    [table(["vlan", "10", "MGMT"], ["port", "", "", "Gi1/0/1-3", "access", "10"]), /^Dòng 3:.*Cổng.*đã gán/],
    [table(["vlan", "20", "OTHER"]), /^Dòng 2:.*đã có tên USERS/],
    [table(["vlan", "30", "VOICE"], ["port", "", "", "Gi1/0/2", "trunk", "20", "30+30"]), /^Dòng 3:.*bị lặp/],
    [table(["port", "", "Extra", "Gi1/0/2", "access", "20"]), /^Dòng 2:.*cột Name/],
    [table(["vlan", "50", "USERS;no shutdown"]), /^Dòng 2:.*ASCII/],
    ["Type\tPorts\tPorts\nport\t1\t2", /^Dòng 1:.*duy nhất/],
    ["Type\tFoobar\nport\tGi1/0/2", /^Dòng 1:.*tiêu đề cột 2/],
  ];
  for (const [raw, expected] of cases) {
    const result = prepareSwitchBatch(raw, batchOptions);
    assert.ok("error" in result);
    assert.match(result.error, expected);
  }
  assert.deepEqual([...batchOptions.choices.vlans], saved.vlans);
  assert.deepEqual([...batchOptions.choices.usedPorts], saved.ports);
  assert.deepEqual([...batchOptions.choices.lag.groups], saved.groups);
});
