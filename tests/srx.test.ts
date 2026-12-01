import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { srxInterfacePlan, srxOs, srxVersion, supportsSrx } from "../src/platforms/srx.ts";
import { srxFactoryCommands, srxFactoryKey, type SrxFactoryObservation } from "../src/srxFactoryObservation.ts";

const base: ProjectInput = {
  device: { vendor: "juniper", model: "SRX300", version: srxVersion, build: "", hostname: "branch-srx" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
};
const network = "02-interfaces.cli";
const baseline = "01-baseline.cli";
const design = {
  ports: "GE-0/0/2 192.0.2.1/24",
  lags: "ae0 ge-0/0/3-4",
  vlans: "ae0 20 198.51.100.1/24\n5 300 203.0.113.1/26",
};
const input: ProjectInput = { ...base, platform: design };
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;
const dataPreview = (result: ReturnType<typeof generate>) => result.previewBlocks.find(({ file }) => file === network);

function observed(aeCount: number): SrxFactoryObservation {
  const { device } = generate(input);
  assert.ok(device);
  const { target } = srxInterfacePlan(input, device);
  assert.ok(target);
  return {
    targetKey: srxFactoryKey(device, target),
    ports: { "ge-0/0/2": "factory-trust", "ge-0/0/3": "empty", "ge-0/0/4": "factory-trust", "ge-0/0/5": "empty" },
    aeCount,
  };
}

test("SRX selects exact Junos profiles and reserves the published WAN and OOB ports", () => {
  for (const [model, links, copper] of [["SRX300", 8, 6], ["SRX320", 8, 6], ["SRX340", 16, 8], ["SRX345", 16, 8]] as const) {
    const result = generate({ ...base, device: { ...base.device, model } });
    const { device } = result;
    assert.ok(device);
    assert.ok(supportsSrx(device));
    assert.equal(device.os, srxOs);
    assert.deepEqual(device.ports.filter(({ vlan }) => vlan).map(({ name }) => name),
      Array.from({ length: links - 2 }, (_, index) => `ge-0/0/${index + 1}`));
    assert.deepEqual(device.ports.filter(({ name }) => name.startsWith("ge-")).map(({ media }) => media),
      Array.from({ length: links }, (_, index) => index < copper ? "RJ45 · 1 GbE" : "SFP · 1 GbE"));
    const management = device.ports.find(({ name }) => name === "fxp0");
    if (links === 16) assert.ok(management && !management.vlan && !management.lacp);
    else assert.equal(management, undefined);
    for (const name of ["ge-0/0/0", `ge-0/0/${links - 1}`]) {
      const wan = device.ports.find((port) => port.name === name);
      assert.ok(wan && !wan.vlan && !wan.lacp);
    }
    assert.deepEqual(result.issues, []);
    assert.equal(file(result, baseline), "set system host-name branch-srx\n");
  }
  for (const patch of [{ version: "24.4R2" }, { version: "24.4R2-S4" }, { version: "24.4R2-S6" }, { model: "SRX380" }, { build: "123" }]) {
    const result = generate({ ...base, device: { ...base.device, ...patch } });
    assert.equal(result.device, undefined);
    assert.deepEqual(result.files, []);
  }
});

test("SRX emits optional validated NTP and DNS without changing factory management", () => {
  const result = generate({ ...base, platform: { ntpPrimary: "192.0.2.123", ntpSecondary: "198.51.100.123", dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53" } });
  assert.equal(file(result, baseline), [
    "set system host-name branch-srx", "set system ntp server 192.0.2.123 prefer", "set system ntp server 198.51.100.123",
    "set system name-server 192.0.2.53", "set system name-server 198.51.100.53", "",
  ].join("\n"));
  assert.equal(result.baselineItems.filter(({ status }) => status === "emit").length, 3);
  assert.deepEqual(result.issues, []);
  const invalid = generate({ ...base, platform: { ntpPrimary: "192.0.2.123\nset system services telnet", dnsSecondary: "192.0.2.53" } });
  assert.ok(invalid.issues.some(({ path }) => path === "platform.ntpPrimary"));
  assert.ok(invalid.issues.some(({ path }) => path === "platform.dnsPrimary"));
  assert.equal(file(invalid, baseline), undefined);
});

test("syntactically valid SRX designs immediately expose a proposed CLI and the exact read-only commands", () => {
  const result = generate(input);
  assert.ok(result.device);
  const { target, selectedPorts, aggregates } = srxInterfacePlan(input, result.device);
  assert.ok(target);
  assert.deepEqual(selectedPorts, ["ge-0/0/2", "ge-0/0/3", "ge-0/0/4", "ge-0/0/5"]);
  assert.deepEqual(aggregates, ["ae0"]);
  const preview = dataPreview(result);
  assert.equal(preview?.cli, [
    "set interfaces ge-0/0/2 unit 0 disable", "set interfaces ge-0/0/2 unit 0 family inet address 192.0.2.1/24",
    "set interfaces ge-0/0/3 gigether-options 802.3ad ae0", "set interfaces ge-0/0/4 gigether-options 802.3ad ae0",
    "set interfaces ae0 aggregated-ether-options lacp active",
    "set interfaces ae0 vlan-tagging", "set interfaces ae0 unit 20 vlan-id 20", "set interfaces ae0 unit 20 disable",
    "set interfaces ae0 unit 20 family inet address 198.51.100.1/24",
    "set interfaces ge-0/0/5 vlan-tagging", "set interfaces ge-0/0/5 unit 300 vlan-id 300", "set interfaces ge-0/0/5 unit 300 disable",
    "set interfaces ge-0/0/5 unit 300 family inet address 203.0.113.1/26", "",
  ].join("\n"));
  assert.match(preview.detail ?? "", /CLI thiết kế để đối chiếu/);
  assert.equal(file(result, network), undefined);
  assert.ok(result.issues.some(({ path, pending }) => path === "srxFactory" && pending));
  assert.ok(file(result, "00-preflight-readonly.txt")?.startsWith(srxFactoryCommands(target).join("\n") + "\n"));
});

test("verified factory cleanup and the required AE increase are in the same copy/export as routed config", () => {
  const srxFactoryObservation = observed(0);
  const verified = generate({ ...input, srxFactoryObservation });
  const cli = dataPreview(verified)?.cli ?? "";
  assert.match(cli, /^delete interfaces ge-0\/0\/2 unit 0\ndelete interfaces ge-0\/0\/4 unit 0\nset chassis aggregated-devices ethernet device-count 1\nset interfaces ge-0\/0\/2 unit 0 disable/);
  assert.equal(cli.match(/^delete /gm)?.length, 2);
  assert.doesNotMatch(cli, /irb\.0|fxp0|system services|security|\bcommit\b/);
  assert.equal(file(verified, network), undefined);
  assert.ok(verified.issues.some(({ path, pending }) => path === "platform.factoryReviewed" && pending));
  const reviewed = generate({ ...input, srxFactoryObservation, platform: { ...design, factoryReviewed: "yes" } });
  assert.equal(file(reviewed, network), cli);
  assert.equal(file(reviewed, "00-factory-cleanup.cli"), undefined);
  assert.equal(reviewed.issues.length, 0);
  assert.match(file(reviewed, "review-checklist.md") ?? "", /nạp thử[\s\S]*commit confirmed comment "SRX stage"[\s\S]*zone, host-inbound[\s\S]*delete interfaces ae0 unit 20 disable/);
  const retained = generate({ ...input, srxFactoryObservation: observed(8) });
  assert.doesNotMatch(dataPreview(retained)?.cli ?? "", /device-count/);
});

test("rejected or stale evidence cannot authorize an SRX cleanup", () => {
  const reviewed: ProjectInput = { ...input, platform: { ...design, factoryReviewed: "yes" }, srxFactoryObservation: observed(0) };
  const contradicted = generate({ ...reviewed, srxFactoryRejected: true });
  assert.equal(dataPreview(contradicted), undefined);
  assert.equal(file(contradicted, network), undefined);
  assert.ok(contradicted.issues.some(({ path, severity, pending }) => path === "srxFactory" && severity === "error" && !pending));
  assert.equal(file(contradicted, baseline), "set system host-name branch-srx\n");
  const changed = generate({ ...reviewed, platform: { ...reviewed.platform, ports: "ge-0/0/2 192.0.2.2/24" } });
  assert.match(dataPreview(changed)?.cli ?? "", /192\.0\.2\.2\/24/);
  assert.doesNotMatch(dataPreview(changed)?.cli ?? "", /delete|device-count/);
  assert.equal(file(changed, network), undefined);
  assert.ok(changed.issues.some(({ path, pending }) => path === "srxFactory" && pending));
});

test("SRX supports a routed AE at the maximum ID and identifies loss of spare factory LAN ports", () => {
  const result = generate({ ...base, platform: {
    ports: "1 192.0.2.1/26\n2 192.0.2.65/26\n5 192.0.2.129/26",
    lags: "AE127 3-4 198.51.100.0/31", vlans: "6 4094 203.0.113.1/24",
  } });
  const preview = dataPreview(result);
  assert.match(preview?.cli ?? "", /set interfaces ge-0\/0\/3 gigether-options 802\.3ad ae127[\s\S]*set interfaces ae127 unit 0 family inet address 198\.51\.100\.0\/31/);
  assert.match(preview?.cli ?? "", /set interfaces ge-0\/0\/6 unit 4094 vlan-id 4094/);
  assert.match(preview?.detail ?? "", /dùng hết cổng LAN\. Chuẩn bị truy cập qua console/);
  assert.equal(file(result, network), undefined);
});

test("malformed SRX designs withdraw the network CLI while preserving the system baseline", () => {
  for (const patch of [
    { ports: "ge-0/0/0 192.0.2.1/24" }, { ports: "ge-0/0/7 192.0.2.1/24" }, { ports: "fxp0 192.0.2.1/24" },
    { ports: "ge-0/0/2 192.168.1.129/25" }, { ports: "ge-0/0/2 192.0.2.255/24" }, { ports: "ge-0/0/2 192.0.2.1/24\nset security log mode event" },
    { lags: "ae0 ge-0/0/5-6" }, { lags: "ae0 ge-0/0/2-3" }, { lags: "ae0 3+3" },
    { lags: "ae0 3-4\nae1 4-5" }, { lags: "ae01 3-4" }, { lags: "ae128 3-4" },
    { vlans: "ae1 20 198.51.100.1/24" }, { vlans: "ge-0/0/2 20 198.51.100.1/24" }, { vlans: "ge-0/0/3 20 198.51.100.1/24" },
    { vlans: "ae0 0 198.51.100.1/24" }, { vlans: "ae0 4095 198.51.100.1/24" }, { vlans: "ae0 20 192.0.2.129/25" },
    { vlans: "ae0 20 198.51.100.1/24\nAE0 20 203.0.113.1/24" }, { vlans: "ae0 20 198.51.100.1/24\u202e" },
  ]) {
    const result = generate({ ...input, platform: { ...design, ...patch, factoryReviewed: "yes" } });
    assert.ok(result.issues.some(({ section, line }) => section === "interfaces" && line), JSON.stringify(patch));
    assert.equal(dataPreview(result), undefined);
    assert.equal(file(result, network), undefined);
    assert.equal(file(result, baseline), "set system host-name branch-srx\n");
  }
  const large = generate({ ...base, device: { ...base.device, model: "SRX345" }, platform: { ports: "ge-0/0/14 192.168.2.129/25" } });
  assert.match(large.issues[0]?.message ?? "", /Subnet chồng lấn/);
});
