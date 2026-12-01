import assert from "node:assert/strict";
import { test } from "node:test";
import type { GaiaClusterInput } from "../src/deployment.ts";
import { generate } from "../src/generate.ts";
import { gaiaClusterPlan, gaiaClusterTarget, supportsGaiaCluster } from "../src/gaiaCluster.ts";
import { gaiaClusterStatusKey, type GaiaClusterStatus } from "../src/gaiaClusterObservation.ts";
import type { ProjectInput } from "../src/model.ts";
import { gaia } from "../src/platforms/gaia.ts";

const device = gaia.devices.find(({ model }) => model === "6200")!;
const settings: GaiaClusterInput = { kind: "gaia-clusterxl", clusterName: "lab-ha", peerHostname: "lab-ha-b",
  managementA: "192.0.2.201/29", managementB: "192.0.2.202/29", syncPort: "eth8",
  syncAddressA: "198.51.100.9/30", syncAddressB: "", mainInterface: "bond10.20", failback: "active-up",
  ports: "eth1 192.0.2.9/29 192.0.2.10 192.0.2.11", lags: "10 eth2-3",
  vlans: "bond10 20 203.0.113.9/29 203.0.113.10 203.0.113.11\neth4 30 203.0.113.25/29 203.0.113.26 203.0.113.27" };
const input: ProjectInput = { device: { hostname: "lab-ha-a", vendor: device.vendor, model: device.model, version: device.version, build: device.build },
  profile: "standard", baseline: {}, platform: { inactivityTimeout: "10", ntpPrimary: "192.0.2.123" }, physical: [], aggregates: [], vlans: [],
  deployment: settings };
const networkA = "03-gaia-cluster-network-a.cli";
const networkB = "04-gaia-cluster-network-b.cli";
const activation = "05-gaia-cluster-activate.cli";
const preview = (result: ReturnType<typeof generate>, name: string) => result.previewBlocks.find((block) => block.file === name)?.cli ?? "";
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((item) => item.name === name)?.text;

test("invalid ClusterXL baseline withdraws both node baselines even after review and leaves valid network CLI available", () => {
  for (const [field, value] of [["inactivityTimeout", "721"], ["ntpPrimary", "192.0.2.300"]]) {
    const result = generate({ ...input, platform: { ...input.platform, [field]: value }, deployment: { ...settings, reviewed: true } });
    for (const name of ["01-gaia-cluster-baseline-a.cli", "02-gaia-cluster-baseline-b.cli"]) {
      assert.equal(preview(result, name), "");
      assert.equal(file(result, name), undefined);
    }
    assert.ok(preview(result, networkA));
    assert.ok(file(result, networkB));
  }
});

test("Gaia ClusterXL supports only verified Quantum models and renders per-node baseline before networking", () => {
  for (const entry of gaia.devices) assert.equal(supportsGaiaCluster(entry), true);
  assert.equal(supportsGaiaCluster({ ...device, version: "R82.10" }), false);
  assert.equal(supportsGaiaCluster({ ...device, model: "6500" }), false);
  assert.equal(supportsGaiaCluster({ ...device, build: "222" }), false);
  const partial = generate({ ...input, deployment: { ...settings, ports: "", lags: "", vlans: "", managementA: "", syncAddressA: "" } });
  assert.match(preview(partial, "01-gaia-cluster-baseline-a.cli"), /^set hostname lab-ha-a\nset inactivity-timeout 10/m);
  assert.match(preview(partial, "02-gaia-cluster-baseline-b.cli"), /^set hostname lab-ha-b[\s\S]*add ntp server address 192\.0\.2\.123 type server/m);
  assert.equal(preview(partial, networkA), "");
});

test("Gaia ClusterXL builds isolated stages for both nodes, SmartConsole VIP mapping, and ordered separate activation", () => {
  const plan = gaiaClusterPlan(input, settings, device);
  assert.deepEqual(plan.issues, []);
  assert.deepEqual(plan.sync, { port: "eth8", a: "198.51.100.9", b: "198.51.100.10", prefix: 30 });
  assert.equal(plan.main?.interface, "bond10.20");
  assert.equal(plan.main?.vip, "203.0.113.11");
  assert.deepEqual(plan.main?.links, ["DATA-A02", "DATA-B02", "DATA-A03", "DATA-B03"]);
  assert.equal(gaiaClusterTarget(input, settings, plan)?.syncB, "198.51.100.10");
  const result = generate(input);
  assert.match(preview(result, networkA), /set interface eth8 ipv4-address 198\.51\.100\.9 subnet-mask 255\.255\.255\.252/);
  assert.match(preview(result, networkB), /set interface eth8 ipv4-address 198\.51\.100\.10 subnet-mask 255\.255\.255\.252/);
  assert.match(preview(result, networkB), /set bonding group 10 mode 8023AD[\s\S]*set interface bond10\.20 ipv4-address 203\.0\.113\.10/);
  for (const name of [networkA, networkB]) {
    assert.doesNotMatch(preview(result, name), /set management interface|save config|192\.0\.2\.20[12]|203\.0\.113\.11|set interface eth8 state on/);
  }
  assert.match(preview(result, activation), /^set interface eth8 state on\nset interface eth4 state on\nset interface eth1 state on[\s\S]*set interface eth4\.30 state on/);
  assert.doesNotMatch(preview(result, activation), /set interface bond10 state on/);
  assert.match(file(result, "review-checklist.md") ?? "", /VIP chính 203\.0\.113\.11 trên bond10\.20/);
  assert.match(file(result, "review-checklist.md") ?? "", /Quản trị Gaia[^\n]*\| Private \| 192\.0\.2\.201\/29 \| 192\.0\.2\.202\/29/);
  assert.match(file(result, "review-checklist.md") ?? "", /eth8 \| Sync[^\n]*SYNC-01[\s\S]*bond10\.20 \| Cluster[^\n]*203\.0\.113\.11\/29/);
  for (const name of [networkA, networkB, activation]) assert.equal(file(result, name), undefined);
});

test("Gaia ClusterXL keeps bootstrap downloads usable before verifying Active/Standby", () => {
  const result = generate({ ...input, deployment: { ...settings, reviewed: true, failback: "primary-up", mainInterface: "" } });
  assert.match(file(result, "review-checklist.md") ?? "", /Switch to higher priority Cluster Member/);
  assert.match(file(result, "review-checklist.md") ?? "", /VIP chính 192\.0\.2\.11 trên eth1/);
  assert.match(file(result, "00-preflight-readonly.txt") ?? "", /show cluster state\nshow cluster statistics sync\nshow cluster members interfaces all/);
  assert.match(file(result, "00-preflight-readonly.txt") ?? "", /^fwaccel stat$/m);
  assert.match(file(result, "review-checklist.md") ?? "", /một nhóm LACP ở phía switch cho mỗi bond của từng node/);
  assert.match(file(result, "review-checklist.md") ?? "", /SecureXL đang bật trên cả hai node[\s\S]*cùng một switch logic/);
  assert.match(file(result, "review-checklist.md") ?? "", /Dùng cổng Management chuyên dụng trên mặt trước/);
  assert.match(file(result, "review-checklist.md") ?? "", /Giữ cổng quản trị, IP\/subnet quản trị và mọi alias giữ lại ngoài cấu hình/);
  for (const name of [networkA, networkB, activation]) assert.equal(file(result, name), preview(result, name));
  assert.equal(result.issues.find(({ path }) => path === "deployment.status.a")?.pending, true);
});

test("Gaia ClusterXL rejects overlapping subnets, invalid or duplicate VIP and reuse of Sync", () => {
  for (const [patch, path] of [
    [{ managementB: "192.0.2.206/30" }, "managementB"],
    [{ syncAddressA: "192.0.2.201/29", syncAddressB: "192.0.2.203" }, "syncAddressA"],
    [{ ports: "eth1 192.0.2.201/29 192.0.2.202 192.0.2.203" }, "ports"],
    [{ ports: "eth1 192.0.2.9/29 192.0.2.10 192.0.2.10" }, "ports"],
    [{ ports: "eth1 192.0.2.9/29 192.0.2.10 192.0.2.15" }, "ports"],
    [{ ports: "eth1 192.0.2.9/30 192.0.2.10 192.0.2.11" }, "ports"],
    [{ ports: "eth8 192.0.2.9/29 192.0.2.10 192.0.2.11" }, "ports"],
    [{ ports: "eth1 192.0.2.9/29 192.0.2.10 192.0.2.11\neth1 192.0.2.17/29 192.0.2.18 192.0.2.19" }, "ports"],
    [{ lags: "10 eth7-8" }, "lags"],
    [{ vlans: "eth8 20 203.0.113.9/29 203.0.113.10 203.0.113.11" }, "vlans"],
    [{ vlans: "bond10 20 203.0.113.9/29 203.0.113.10 203.0.113.11\u001b" }, "vlans"],
    [{ mainInterface: "eth8" }, "mainInterface"],
  ] as const) {
    const result = generate({ ...input, deployment: { ...settings, ...patch, reviewed: true } });
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${path}` && issue.severity === "error"), JSON.stringify(patch));
    for (const name of [networkA, networkB, activation]) assert.equal(preview(result, name), "");
    assert.notEqual(preview(result, "01-gaia-cluster-baseline-a.cli"), "");
  }
});

test("Gaia ClusterXL calculates a /31 peer and supports an addressed bond as a Cluster interface", () => {
  const patched: GaiaClusterInput = { ...settings, syncAddressA: "198.51.100.127/31", lags: "10 eth2-3 203.0.113.9/29 203.0.113.10 203.0.113.11",
    mainInterface: "bond10", vlans: "eth4 30 203.0.113.25/29 203.0.113.26 203.0.113.27" };
  const plan = gaiaClusterPlan(input, patched, device);
  assert.deepEqual(plan.issues, []);
  assert.equal(plan.sync?.b, "198.51.100.126");
  assert.match(plan.network?.a ?? "", /set interface bond10 ipv4-address 203\.0\.113\.9/);
  assert.doesNotMatch(plan.activation.join("\n"), /set interface bond10 state on/);
  const contradictory = gaiaClusterPlan(input, { ...patched, vlans: settings.vlans }, device);
  assert.ok(contradictory.issues.some(({ path }) => path === "deployment.vlans"));
  assert.equal(contradictory.network, undefined);
});

test("Gaia ClusterXL counts physical and reference ports, bonds and VLANs against the R82 interface limit", () => {
  const lags = "10 eth2-3";
  const maxVlans = 1024 - device.ports.length - 1;
  const vlanLines = Array.from({ length: maxVlans + 1 }, (_, i) => {
    const third = Math.floor(i / 32);
    const fourth = i % 32 * 8;
    return `bond10 ${i + 2} 198.18.${third}.${fourth + 1}/29 198.18.${third}.${fourth + 2} 198.18.${third}.${fourth + 3}`;
  });
  const atLimit = { ...settings, lags, vlans: vlanLines.slice(0, maxVlans).join("\n") };
  assert.ok(gaiaClusterPlan(input, atLimit, device).network);
  const tooMany = { ...atLimit, vlans: vlanLines.join("\n"), reviewed: true as const };
  const result = generate({ ...input, deployment: tooMany });
  assert.ok(result.issues.some(({ path, message }) => path === "deployment.vlans" && message.includes("1025") && message.includes("1024")));
  assert.equal(preview(result, networkA), "");
  assert.equal(file(result, networkA), undefined);
});

test("Gaia ClusterXL records reciprocal role proof only for the exact planned pair", () => {
  const target = gaiaClusterTarget(input, settings, gaiaClusterPlan(input, settings, device))!;
  const targetKey = gaiaClusterStatusKey(device, target);
  const a: GaiaClusterStatus = { targetKey, serial: "NODE-A01", osBuild: "222", localName: target.nameA, peerName: target.nameB,
    localAddress: target.syncA, peerAddress: target.syncB, active: false };
  const b: GaiaClusterStatus = { ...a, serial: "NODE-B01", localName: target.nameB, peerName: target.nameA,
    localAddress: target.syncB, peerAddress: target.syncA, active: true };
  const joined = generate({ ...input, deployment: { ...settings, status: { a, b } } });
  assert.match(file(joined, "review-checklist.md") ?? "", /Node B Active tại thời điểm đọc/);
  assert.equal(joined.issues.some(({ path }) => path.startsWith("deployment.status.")), false);
  const changed = generate({ ...input, deployment: { ...settings, mainInterface: "eth1", status: { a, b } } });
  assert.match(file(changed, "review-checklist.md") ?? "", /Chờ hai kết quả console/);
  assert.equal(changed.issues.filter(({ path }) => path.startsWith("deployment.status.")).length, 2);
});
