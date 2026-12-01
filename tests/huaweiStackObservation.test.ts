import assert from "node:assert/strict";
import { test } from "node:test";
import { huaweiStackDadCommands, huaweiStackKey, huaweiStackObservationMaxLength, readHuaweiStackDadObservation,
  readHuaweiStackObservation } from "../src/huaweiStackObservation.ts";
import { huaweiStackRingCapture } from "./fixtures/huaweiStack.ts";

const target = { model: "S5735-L24T4XE-A-V2", version: "V600R024C10", build: "" };
const host = "<lab-stack>";
const capture = huaweiStackRingCapture(target.model);
// The release guide includes a Speed column. Port aliases and speed values are synthetic.
const speedCapture = capture.replace(/^Stack-Port +Port +Status/m, "Stack-Port Port Speed Status")
  .replace(/^(Stack-Port[12]\/[12] +10GE[12]\/0\/[56]) +up/gm, "$1 12GE up");

test("Huawei VRP binds a closed console capture to its exact two-member ring", () => {
  const expected = { key: huaweiStackKey(target), host: "lab-stack", master: 1, macs: ["0200-1234-abcd", "0200-1234-bcde"] };
  assert.deepEqual(readHuaweiStackObservation(capture, target), { observation: expected });
  const switchedOver = huaweiStackRingCapture(target.model, 2).replaceAll("\n", "\r\n");
  assert.deepEqual(readHuaweiStackObservation(switchedOver, target),
    { observation: { ...expected, master: 2 } });
  assert.deepEqual(readHuaweiStackObservation(capture.replace(
    `${host}display stack topology`, `${host}\n${host} display stack topology`,
  ), target), { observation: expected });
  assert.deepEqual(readHuaweiStackObservation(capture.replace(/10GE([12])\/0\/([56])/g,
    (_, member, port) => `10GE${member}/0/${11 - Number(port)}`), target), { observation: expected });
});

test("Huawei stack requires exact CLI echoes and a complete user-view capture from one console", () => {
  for (const invalid of [
    capture.replace(`${host}display stack\n`, "<other-stack>display stack\n"),
    capture.replace(`${host}display stack\n`, "display stack\n"),
    capture.replace(`${host}display stack\n`, `${host}display version\n`),
    capture.replaceAll(host, "[lab-stack]"),
    capture.slice(0, -(host.length + 1)),
    capture + "\nwrong output after the prompt",
    capture.replace("Version 1.24.1.1", "-- More --\nVersion 1.24.1.1"),
    capture.replace("Version 1.24.1.1", "Version \u001b[1m1.24.1.1"),
    capture + " ".repeat(huaweiStackObservationMaxLength),
  ]) assert.ok(readHuaweiStackObservation(invalid, target).error);
});

test("Huawei stack rejects wrong SKU, package, member IDs, roles and duplicate or invalid MAC addresses", () => {
  const memberLine = `2          Standby   0200-1234-bcde   100      ${target.model}`;
  for (const invalid of [
    capture.replace("V600R024C10)", "V600R024C00)"),
    capture.replace("V600R024C10)", "V600R024C10SPC500)"),
    capture.replace("Huawei YunShan OS", "Huawei YunShan OS\nPatch Version: V600R024HP1501"),
    capture.replace("3.Board Type : S5735-L24T4XE-A-V2", "3.Board Type : S5735-L48T4XE-A-V2"),
    capture.replace("(Standby) 2", "(Standby) 3"),
    capture.replace("(Standby) 2", "(Master) 2"),
    capture.replace("(Standby) 2", "(Master) 1"),
    capture.replace(memberLine, memberLine.replace("Standby", "Master")),
    capture.replace(memberLine, memberLine.replace(target.model, "S5735-L48T4XE-A-V2")),
    capture.replace(memberLine, memberLine + "\n" + memberLine.replace(/^2/, "3")),
    capture.replace(memberLine, memberLine.replace("0200-1234-bcde", "0200-1234-abcd")),
    capture.replace(memberLine, memberLine.replace("0200-1234-bcde", "0000-0000-0000")),
    capture.replace(memberLine, memberLine.replace("0200-1234-bcde", "0100-1234-bcde")),
  ]) assert.ok(readHuaweiStackObservation(invalid, target).error);
});

test("Huawei stack requires complete crossed links, unique endpoints and no known service ports in the ring", () => {
  const detail = "Stack-Port2/2  10GE2/0/6        up     10GE1/0/5      up";
  for (const invalid of [
    capture.replace("Stack Topology Type: Ring", "Stack Topology Type: Chain"),
    capture.replace("1          up       2         up       2", "1          up       2         down     --"),
    capture.replace("2          up       1         up       1", "2          up       1         up       2"),
    capture.replace(detail, detail.replace(/up$/, "down")),
    capture.replace(detail, detail.replace("10GE1/0/5", "10GE1/0/6")),
    capture.replace(detail, detail.replace("10GE2/0/6", "10GE1/0/6")),
    capture.replace(detail, detail.replace("Stack-Port2/2", "Stack-Port2/1")),
    capture.replace(detail, ""),
    capture.replaceAll("10GE1/0/5", "10GE1/0/1"),
    capture.replaceAll("10GE1/0/5", "10GE1/0/7"),
    capture.replaceAll("10GE1/0/5", "GE1/0/24"),
    capture.replace(/10GE2\/0\/([56])/g, (_, port) => `10GE2/0/${11 - Number(port)}`),
  ]) assert.match(readHuaweiStackObservation(invalid, target).error ?? "", /topology/);
});

test("Huawei stack accepts the documented Speed column with a matching speed on each reciprocal link", () => {
  const expected = readHuaweiStackObservation(capture, target);
  assert.deepEqual(readHuaweiStackObservation(speedCapture, target), expected);
  assert.deepEqual(readHuaweiStackObservation(speedCapture.replaceAll("12GE", "10ge"), target), expected);
  for (const invalid of [
    speedCapture.replace("Port Speed Status", "Port Status"),
    speedCapture.replace("12GE up", "up"),
    speedCapture.replace("12GE up", "25GE up"),
    speedCapture.replace("12GE up", "10GE up"),
    capture.replace(/^Stack-Port +Port +Status/m, "Stack-Port Port Speed Status"),
  ]) assert.match(readHuaweiStackObservation(invalid, target).error ?? "", /topology/);
});

const dadPorts = ["GE1/0/24", "GE2/0/23"] as const;
// Synthetic capture using the V600R024C10 Virtualization Configuration Guide display dual-active fields.
const dadOutput = [
  "Stack domainID: 10",
  "Dual-active status: Normal",
  "Dual-active detect mode: Direct",
  "Dual-active direct detect interfaces configured:",
  " GE1/0/24        up  (Physical)  up  (Protocol)  10   (PeerDomain)",
  " GE2/0/23        up  (Physical)  up  (Protocol)  10   (PeerDomain)",
  "Dual-active relay detect interfaces configured:",
  " --",
  "Excluded ports(configurable):",
  " --",
  "Excluded ports(can not be configured):",
  " 10GE1/0/5",
  " 10GE1/0/6",
  " 10GE2/0/5",
  " 10GE2/0/6",
].join("\n");
const dadCapture = `${capture}display dual-active\n${dadOutput}\n${host}`;
const ring = readHuaweiStackObservation(capture, target).observation!;

test("Huawei DAD confirms both dedicated service ports against a fresh capture of the verified ring", () => {
  assert.deepEqual(huaweiStackDadCommands, ["display version", "display stack", "display stack topology", "display dual-active"]);
  for (const input of [dadCapture, dadCapture.replace(capture, speedCapture), dadCapture.replaceAll("\n", "\r\n"), dadCapture.replace(
    /( GE1\/0\/24[^\n]+)\n( GE2\/0\/23[^\n]+)/, "$2\n$1",
  )]) {
    assert.deepEqual(readHuaweiStackDadObservation(input, target, ring, dadPorts), {
      observation: { ring, ports: dadPorts, domain: 10 },
    });
  }
  assert.equal(readHuaweiStackDadObservation(
    dadCapture.replace("Stack domainID: 10", "Stack domainID: 0").replaceAll("10   (PeerDomain)", "0   (PeerDomain)"),
    target, ring, dadPorts,
  ).observation?.domain, 0);
  const renamed = dadCapture.replaceAll(host, "<new-stack>");
  assert.ok(readHuaweiStackDadObservation(renamed, target, ring, dadPorts).error);
  assert.deepEqual(readHuaweiStackDadObservation(renamed, target, ring, dadPorts, "NEW-stack"), {
    observation: { ring: { ...ring, host: "new-stack" }, ports: dadPorts, domain: 10 },
  });
});

test("Huawei DAD rejects a different switch, master or topology even if DAD shows Normal and Direct", () => {
  for (const input of [
    dadCapture.replace("0200-1234-bcde", "0200-1234-afcd"),
    `${huaweiStackRingCapture(target.model, 2)}display dual-active\n${dadOutput}\n${host}`,
    dadCapture.replace("Stack Topology Type: Ring", "Stack Topology Type: Chain"),
    dadCapture.replace("V600R024C10)", "V600R024C00)"),
    dadCapture.replace(`${host}display dual-active`, "<other-stack>display dual-active"),
    dadCapture.slice(0, -(host.length + 1)),
    dadCapture.replace("Stack domainID: 10", "--More--\nStack domainID: 10"),
    dadCapture + " ".repeat(huaweiStackObservationMaxLength),
  ]) assert.ok(readHuaweiStackDadObservation(input, target, ring, dadPorts).error);
  assert.ok(readHuaweiStackDadObservation(dadCapture, target, { ...ring, key: "another-profile" }, dadPorts).error);
});

test("Huawei DAD treats explicit unset domain markers consistently", () => {
  // The guide identifies the default as None. These unset output variants are synthetic.
  for (const unset of ["--", "None", "nOnE"]) {
    const input = dadCapture.replace("Stack domainID: 10", `Stack domainID: ${unset}`)
      .replaceAll("10   (PeerDomain)", `${unset}   (PeerDomain)`);
    assert.equal(readHuaweiStackDadObservation(input, target, ring, dadPorts).observation?.domain, null);
    assert.ok(readHuaweiStackDadObservation(
      input.replace(`${unset}   (PeerDomain)`, "0   (PeerDomain)"), target, ring, dadPorts,
    ).error);
    assert.ok(readHuaweiStackDadObservation(
      input.replace(`${unset}   (PeerDomain)`, "unknown   (PeerDomain)"), target, ring, dadPorts,
    ).error);
  }
  const arbitrary = dadCapture.replace("Stack domainID: 10", "Stack domainID: unknown")
    .replaceAll("10   (PeerDomain)", "unknown   (PeerDomain)");
  assert.ok(readHuaweiStackDadObservation(arbitrary, target, ring, dadPorts).error);
});

test("Huawei DAD requires two unique, healthy peer-domain rows, no relay and no configurable exclusions", () => {
  for (const input of [
    dadCapture.replace("Dual-active status: Normal", "Dual-active status: Recovery"),
    dadCapture.replace("Dual-active detect mode: Direct", "Dual-active detect mode: Relay"),
    dadCapture.replace("up  (Physical)", "down  (Physical)"),
    dadCapture.replace("up  (Protocol)", "down  (Protocol)"),
    dadCapture.replace("10   (PeerDomain)", "20   (PeerDomain)"),
    dadCapture.replace("10   (PeerDomain)", "--   (PeerDomain)"),
    dadCapture.replace(/^ GE2\/0\/23.*$/m, ""),
    dadCapture.replace("GE2/0/23", "GE1/0/24"),
    dadCapture.replace("GE2/0/23", "GE2/0/24"),
    dadCapture.replace(/^ GE2\/0\/23.*$/m, "$&\n$&"),
    dadCapture.replace("Dual-active relay detect interfaces configured:\n --", "Dual-active relay detect interfaces configured:\n Eth-Trunk1"),
    dadCapture.replace("Excluded ports(configurable):\n --", "Excluded ports(configurable):\n GE1/0/1"),
    dadCapture.replace("Excluded ports(can not be configured):\n 10GE1/0/5", "Excluded ports(can not be configured):\n GE1/0/24"),
  ]) assert.ok(readHuaweiStackDadObservation(input, target, ring, dadPorts).error);
  for (const invalid of [["GE1/0/24", "GE1/0/23"], ["10GE1/0/5", "GE2/0/23"]] as const) {
    assert.match(readHuaweiStackDadObservation(dadCapture, target, ring, invalid).error ?? "", /cổng dịch vụ/);
  }
});
