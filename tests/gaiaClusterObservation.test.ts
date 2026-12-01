import assert from "node:assert/strict";
import test from "node:test";
import { gaiaClusterActive, gaiaClusterStatusCommands, gaiaClusterStatusKey, readGaiaClusterStatus,
  type GaiaClusterTarget } from "../src/gaiaClusterObservation.ts";
import { gaia } from "../src/platforms/gaia.ts";

const device = gaia.devices.find(({ model }) => model === "6200")!;
const target: GaiaClusterTarget = {
  clusterName: "edge-ha", failback: "active-up", nameA: "edge-a", nameB: "edge-b", syncPort: "eth8",
  syncA: "198.51.100.1", syncB: "198.51.100.2", addresses: [{ a: "192.0.2.1", b: "192.0.2.2" }],
  fingerprint: "planned-traffic-vip-192.0.2.3",
};

function raw(side: "a" | "b", active: "a" | "b" = "b", pair = target, dataAddresses = false) {
  const [nameA, nameB] = [pair.nameA, pair.nameB];
  const host = side === "a" ? nameA : nameB;
  const local = (candidate: "a" | "b") => side === candidate ? " (local)" : "";
  const state = (candidate: "a" | "b") => active === candidate ? "100%  ACTIVE" : "0%  STANDBY";
  const [addressA, addressB] = dataAddresses && pair.addresses?.[0] ? [pair.addresses[0].a, pair.addresses[0].b] : [pair.syncA, pair.syncB];
  const mode = pair.failback === "active-up" ? "Active Up" : "Primary Up";
  return [
    `${host}> ${gaiaClusterStatusCommands[0]}`,
    "Product version Check Point Gaia R82", "OS build 271", "OS kernel version 4.18.0", "OS edition 64-bit",
    `${host}> ${gaiaClusterStatusCommands[1]}`,
    "Platform: Check Point 6200", `Serial Number: GAIA-6200-${side.toUpperCase()}`, "CPU Frequency: 3000",
    `${host}> ${gaiaClusterStatusCommands[2]}`,
    `Cluster Mode:   High Availability (${mode}) with IGMP Membership`, "",
    "ID  Unique Address  Assigned Load  State  Name",
    `1${local("a")}  ${addressA}  ${state("a")}  ${nameA}`,
    `2${local("b")}  ${addressB}  ${state("b")}  ${nameB}`, "",
    "Active PNOTEs: None", "Last member state change event:", "  Event Code: CLUS-111490",
    `${host}> ${gaiaClusterStatusCommands[3]}`,
    "Delta Sync Statistics", "", "Sync status: OK", "", "Received messages:",
    "Total received updates.......................  3710", "Sync Interface:",
    `Name.........................................  ${pair.syncPort}`, "Link speed...................................  1000Mb/s",
    `${host}>`,
  ].join("\n");
}

test("reads complementary R82 Gaia consoles and recognizes either node as Active", () => {
  const a = readGaiaClusterStatus(raw("a").replaceAll("\n", "\r\n"), device, target).observation;
  const b = readGaiaClusterStatus(raw("b"), device, target).observation;
  assert.deepEqual(a, {
    targetKey: gaiaClusterStatusKey(device, target), serial: "GAIA-6200-A", osBuild: "271",
    localName: "edge-a", peerName: "edge-b", localAddress: "198.51.100.1", peerAddress: "198.51.100.2", active: false,
  });
  assert.equal(gaiaClusterActive(a, b, device, target), "b");
  const primaryUp = { ...target, failback: "primary-up" as const };
  const withoutTitle = raw("a", "a", primaryUp, true).replace("Delta Sync Statistics\n", "");
  assert.equal(gaiaClusterActive(readGaiaClusterStatus(withoutTitle, device, primaryUp).observation,
    readGaiaClusterStatus(raw("b", "a", primaryUp, true), device, primaryUp).observation, device, primaryUp), "a");
});

test("rejects an incomplete, mixed, paginated or gClish transcript", () => {
  for (const input of [
    raw("a").replace(/\nedge-a>$/, ""),
    raw("a").replace("edge-a> show asset system", "edge-b> show asset system"),
    raw("a").replace("edge-a> show asset system", "[Global] edge-a> show asset system"),
    raw("a").replace("CPU Frequency: 3000", "-- More --"),
    raw("a").replace("CPU Frequency: 3000", "CLINFR0329 Invalid command"),
    raw("a").replace("CPU Frequency: 3000", "Error: unavailable"),
    raw("a").replace("show cluster statistics sync", "show cluster statistics sync reset"),
    raw("a") + "\n" + raw("b"),
  ]) assert.ok(readGaiaClusterStatus(input, device, target).error);
});

test("rejects wrong model, firmware, OS build or identity evidence", () => {
  for (const input of [
    raw("a").replace("Platform: Check Point 6200", "Platform: Check Point 6400"),
    raw("a").replace("OS edition 64-bit\nedge-a> show asset system\nPlatform: Check Point 6200", "Platform: Check Point 6200\nedge-a> show asset system\nOS edition 64-bit"),
    raw("a").replace("Gaia R82", "Gaia R82.10"),
    raw("a").replace("OS build 271", "OS build XXX"),
    raw("a").replace("Serial Number: GAIA-6200-A", "Serial Number: REDACTED"),
    raw("a").replace("Serial Number: GAIA-6200-A", "Serial Number: GAIA-6200-A\nSerial Number: GAIA-6200-B"),
  ]) assert.ok(readGaiaClusterStatus(input, device, target).error);
  assert.ok(readGaiaClusterStatus(raw("a"), { ...device, build: "301" }, target).error);
  assert.ok(readGaiaClusterStatus(raw("a"), { ...device, version: "R81.20" }, target).error);
});

test("rejects unsupported modes, unsafe member states and out-of-plan member addresses", () => {
  for (const input of [
    raw("a").replace("High Availability (Active Up)", "Load Sharing (Unicast)"),
    raw("a").replace("High Availability (Active Up)", "High Availability (Primary Up)"),
    raw("a").replace("(Active Up)", "(Active Up, Bridge Mode)"),
    raw("a").replace("0%  STANDBY", "100%  ACTIVE"),
    raw("a").replace("100%  ACTIVE", "100%  ACTIVE(!)"),
    raw("a").replace("100%  ACTIVE", "0%  ACTIVE"),
    raw("a").replace("0%  STANDBY", "0%  DOWN"),
    raw("a").replace("Active PNOTEs: None", "Active PNOTEs: COREXL"),
    raw("a").replace("2  198", "2 (local)  198"),
    raw("a").replace("1 (local)", "1"),
    raw("a").replace("2  198.51.100.2", "2  198.51.100.12"),
    raw("a").replace("2  198.51.100.2", "2  192.0.2.2"),
    raw("a").replace(/(2  198.51.100.2[^\n]+)\n/, "$1\n3  198.51.100.3  0%  STANDBY  edge-c\n"),
    raw("a").replaceAll("edge-a>", "other-gw>"),
  ]) assert.ok(readGaiaClusterStatus(input, device, target).error, input);
});

test("requires healthy Delta Sync on the planned interface", () => {
  for (const input of [
    raw("a").replace("Sync status: OK", "Sync status: Off - Sync interface down"),
    raw("a").replace("Sync status: OK", "Sync status: Fullsync in progress"),
    raw("a").replace("Sync status: OK", "Sync status: Off - Sync interface down\nSync status: OK"),
    raw("a").replace("Name.........................................  eth8", "Name.........................................  eth7"),
    raw("a").replace("Sync Interface:", "Other Interface:"),
  ]) assert.ok(readGaiaClusterStatus(input, device, target).error);
});

test("Primary Up requires A to have the higher configured priority even when B is currently active", () => {
  const primaryUp = { ...target, failback: "primary-up" as const };
  const a = raw("a", "b", primaryUp);
  const b = raw("b", "b", primaryUp);
  assert.equal(gaiaClusterActive(readGaiaClusterStatus(a, device, primaryUp).observation,
    readGaiaClusterStatus(b, device, primaryUp).observation, device, primaryUp), "b");
  const wrongRank = a.replace(/^1(?= \(local\))/m, "3");
  const wrongOrder = b.replace(/^(1 +[^\n]+)\n(2 \(local\)[^\n]+)$/m, "$2\n$1");
  assert.ok(readGaiaClusterStatus(wrongRank, device, primaryUp).error);
  assert.ok(readGaiaClusterStatus(wrongOrder, device, primaryUp).error);
});

test("rejects nonreciprocal, same-serial, different-build and stale plans after parsing", () => {
  const a = readGaiaClusterStatus(raw("a"), device, target).observation!;
  const b = readGaiaClusterStatus(raw("b"), device, target).observation!;
  const differentBuild = readGaiaClusterStatus(raw("b").replace("OS build 271", "OS build 275"), device, target).observation;
  const differentView = readGaiaClusterStatus(raw("b", "a"), device, target).observation;
  const differentAddresses = readGaiaClusterStatus(raw("b", "b", target, true), device, target).observation;
  for (const invalid of [a, undefined, differentBuild, differentView, differentAddresses, { ...b, serial: a.serial }]) {
    assert.equal(gaiaClusterActive(a, invalid, device, target), undefined);
  }
  assert.equal(gaiaClusterActive(a, b, device, { ...target, fingerprint: "revised-vip" }), undefined);
  assert.equal(gaiaClusterActive(a, b, device, { ...target, syncPort: "eth7" }), undefined);
  assert.equal(gaiaClusterActive(b, a, device, target), undefined);
});
