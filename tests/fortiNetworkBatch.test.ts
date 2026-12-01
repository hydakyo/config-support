import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import type { FortiGateHaInput } from "../src/deployment.ts";
import { fortiNetworkBatchHeader, prepareFortiNetworkRows, readFortiNetworkBatch, type FortiNetworkDraftRow } from "../src/fortiNetworkImport.ts";
import { fgcpDataDevice } from "../src/fortigateHa.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const device = { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt" };
const catalog = findDevice(device)!;
const emptyProject: ProjectInput = { device, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };

function table(...rows: string[][]) {
  return [fortiNetworkBatchHeader, ...rows.map((row) => row.join("\t"))].join("\r\n");
}

test("one FortiGate import appends physical ranges, aggregates and forward VLAN parents", () => {
  const existing = { port: "port8", alias: "Existing", cidr: "" };
  const project = { ...emptyProject, physical: [existing] };
  const result = readFortiNetworkBatch(table(
    ["port", "", "PORT3-4+port6", "", "", "", "Campus"],
    ["vlan", "users", "", "", "UPLINK", "120", "Users", "192.0.2.2/24"],
    ["aggregate", "uplink", "X1-2", "PASSIVE", "", "", "Distribution"],
  ), project, catalog);

  assert.ok("network" in result);
  assert.deepEqual(project.physical, [existing]);
  assert.deepEqual(project.vlans, []);
  assert.equal(result.network.physical[0], existing);
  assert.deepEqual(result.network.physical.slice(1), ["port3", "port4", "port6"].map((port) => ({ port, alias: "Campus", cidr: "" })));
  assert.deepEqual(result.network.aggregates, [{ name: "uplink", mode: "passive", members: ["x1", "x2"], alias: "Distribution", cidr: "" }]);
  assert.deepEqual(result.network.vlans, [{ name: "users", parent: "uplink", vlanId: "120", alias: "Users", cidr: "192.0.2.2/24" }]);

  const preview = generate({ ...project, ...result.network });
  assert.ok(!preview.files.some(({ name }) => name === "02-interfaces.cli"));
  assert.ok(preview.issues.some(({ path }) => path === "fortilink"));
});

test("FortiGate TSV accepts reordered columns and canonicalizes a physical VLAN parent", () => {
  const result = readFortiNetworkBatch("\uFEFFIPv4/CIDR\tParent\tVLAN\tTYPE\tName\t\n\tPORT9\t230\tVLAN\tguest\t", emptyProject, catalog);
  assert.ok("network" in result);
  assert.deepEqual(result.network.vlans, [{ name: "guest", parent: "port9", vlanId: "230", alias: "", cidr: "" }]);
});

test("invalid new rows reject the batch with the original source row numbers", () => {
  const cases = [
    [["port", "", "port4", "", "", "", "Users", "192.0.2.0/24"], /IPv4\/CIDR/],
    [["port", "", "port4-5", "", "", "", "Users", "192.0.2.2/24"], /một dòng riêng/],
    [["port", "", "port4-200", "", "", "", "Users"], /port\d+.*chưa hỗ trợ/],
    [["aggregate", "uplink", "port4", "active"], /2 đến 8 cổng/],
    [["aggregate", "uplink", "port4-5", "static"], /active hoặc passive/],
    [["vlan", "users", "", "", "missing", "120"], /Parent/],
  ] as const;
  for (const [invalid, message] of cases) {
    const result = readFortiNetworkBatch(table(["port", "", "port3", "", "", "", "Valid"], [], [...invalid]), emptyProject, catalog);
    assert.ok("issues" in result);
    assert.equal(result.issues[0].line, 4);
    assert.match(result.issues[0].message, message);
    assert.deepEqual(emptyProject.physical, []);
  }
});

test("a duplicate design row or reused member aborts all FortiGate additions", () => {
  const existing = { port: "port8", alias: "Existing", cidr: "" };
  const project = { ...emptyProject, physical: [existing] };
  const duplicate = readFortiNetworkBatch(table(["port", "", "PORT8", "", "", "", "New alias"]), project, catalog);
  assert.ok("issues" in duplicate);
  assert.ok(duplicate.issues.some(({ line, message }) => line === 2 && message.includes("bị trùng")));
  const member = readFortiNetworkBatch(table(["aggregate", "lag-1", "port8-9"]), project, catalog);
  assert.ok("issues" in member);
  assert.ok(member.issues.some(({ message }) => message.includes("Cổng vật lý 1 trong bản nháp")));
  assert.deepEqual(project.physical, [existing]);
  assert.deepEqual(project.aggregates, []);
});

test("using the HA data inventory blocks reserved heartbeat across port, aggregate and VLAN parent", () => {
  const deployment: FortiGateHaInput = {
    kind: "fortigate-ha", peerHostname: "lab-fgt-b", groupName: "LAB", groupId: "1", sessionPickup: false, wanPort: "", lanPort: "",
  };
  const dataCatalog = fgcpDataDevice(catalog, deployment);
  const project = { ...emptyProject, deployment };
  for (const row of [
    ["port", "", "port16", "", "", "", "For heartbeat"],
    ["aggregate", "lag-1", "port15-16"],
    ["vlan", "guest", "", "", "port16", "120"],
  ]) {
    const result = readFortiNetworkBatch(table(row), project, dataCatalog);
    assert.ok("issues" in result);
    assert.equal(result.issues[0].line, 2);
    assert.match(result.issues[0].message, /port16|Parent/);
  }
});

test("an HA batch reports a WAN or LAN monitor used as a LACP member on the original line", () => {
  const deployment: FortiGateHaInput = {
    kind: "fortigate-ha", peerHostname: "lab-fgt-b", groupName: "LAB", groupId: "1", sessionPickup: false,
    wanPort: "port10", lanPort: "port12",
  };
  const dataCatalog = fgcpDataDevice(catalog, deployment);
  const project = { ...emptyProject, deployment };
  for (const [ports, monitor] of [["PORT10-11", "port10"], ["port11-12", "port12"]]) {
    const result = readFortiNetworkBatch(table(["port", "", "port9", "", "", "", "Valid"], [], ["aggregate", "lag-1", ports]), project, dataCatalog);
    assert.ok("issues" in result);
    assert.equal(result.issues[0].line, 4);
    assert.match(result.issues[0].message, new RegExp(`${monitor}.*giám sát HA`));
  }
  assert.deepEqual(project.physical, []);
  assert.deepEqual(project.aggregates, []);
  const physical = readFortiNetworkBatch(table(["port", "", "port10+port12", "", "", "", "Monitoring"]), project, dataCatalog);
  assert.ok("network" in physical);
});

test("direct FortiGate rows can be corrected and applied in one append, including a later LACP parent", () => {
  const existing = { port: "port8", alias: "Existing", cidr: "" };
  const project = { ...emptyProject, physical: [existing] };
  const drafts: FortiNetworkDraftRow[] = [
    { type: "port", ports: "PORT9-10", alias: "Office", cidr: "" },
    { type: "vlan", name: "users", parent: "UPLINK", vlanId: "120", alias: "", cidr: "192.0.2.2/24" },
    { type: "aggregate", name: "uplink", ports: "port19-21", mode: "passive", alias: "", cidr: "" },
  ];
  const submit = () => prepareFortiNetworkRows(drafts.map((row, index) => ({ line: index + 1, row })), project, catalog);

  const invalid = submit();
  assert.ok("issues" in invalid);
  assert.equal(invalid.issues[0].line, 3);
  assert.match(invalid.issues[0].message, /port21/);
  assert.deepEqual(project.physical, [existing]);
  assert.deepEqual(project.vlans, []);
  assert.deepEqual(project.aggregates, []);

  drafts[2] = { type: "aggregate", name: "uplink", ports: "port19-20", mode: "passive", alias: "", cidr: "" };
  const fixed = submit();
  assert.ok("network" in fixed);
  assert.equal(fixed.network.physical[0], existing);
  assert.deepEqual(fixed.network.physical.map(({ port }) => port), ["port8", "port9", "port10"]);
  assert.deepEqual(fixed.network.aggregates[0].members, ["port19", "port20"]);
  assert.equal(fixed.network.aggregates[0].mode, "passive");
  assert.equal(fixed.network.vlans[0].parent, "uplink");
});

test("direct VLAN rows cannot assign an LACP member as parent", () => {
  const drafts: FortiNetworkDraftRow[] = [
    { type: "aggregate", name: "uplink", ports: "port9-10", mode: "active", alias: "", cidr: "" },
    { type: "vlan", name: "users", parent: "PORT9", vlanId: "120", alias: "", cidr: "" },
  ];
  const result = prepareFortiNetworkRows(drafts.map((row, index) => ({ line: index + 1, row })), emptyProject, catalog);
  assert.ok("issues" in result);
  assert.ok(result.issues.some(({ line, message }) => line === 2 && /cổng LACP member/.test(message)));
  assert.deepEqual(emptyProject.aggregates, []);
  assert.deepEqual(emptyProject.vlans, []);
});
