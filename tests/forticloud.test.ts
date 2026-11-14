import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { generate } from "../src/generate.ts";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";

const cloudDevices = devices.filter(({ vendor, cloudProvider }) => vendor === "fortinet" && cloudProvider);
const releases = ["7.2.13/1762", "7.4.12/2902", "7.6.6/3652", "7.6.7/3704", "7.6.8/3744", "8.0.0/0167"];

function project({ vendor, model, version, build }: DeviceCatalogEntry): ProjectInput {
  return {
    device: { vendor, model, version, build, hostname: "cloud-fw-01" }, profile: "standard",
    baseline: {}, physical: [{ port: "port2", cidr: "", alias: "Inside" }], aggregates: [], vlans: [],
    platform: { virtualPortsReviewed: "yes" },
  };
}

const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;

test("FortiGate public-cloud BYOL resolves exact x86-64 and ARM64 releases and generates alias-only CLI", () => {
  assert.equal(cloudDevices.length, 47);
  for (const [provider, model, arch, checklistText] of [
    ["AWS", "FG-VM64-AWS", "x86-64", /EC2 ENI.*Source\/Destination Check/],
    ["Azure", "FG-VM64-AZURE", "x86-64", /NSG.*effective routes\/UDR/],
    ["GCP", "FG-VM64-GCP", "x86-64", /IP forwarding.*MULTI_IP_SUBNET/],
    ["OCI", "FG-VM64-OPC", "x86-64", /bảng định tuyến VCN.*Source\/Destination Check/],
    ["AWS", "FG-ARM64-AWS", "ARM64", /EC2 ENI.*Source\/Destination Check/],
    ["Azure", "FG-ARM64-AZURE", "ARM64", /NSG.*effective routes\/UDR/],
    ["GCP", "FG-ARM64-GCP", "ARM64", /IP forwarding.*MULTI_IP_SUBNET/],
    ["OCI", "FG-ARM64-OCI", "ARM64", /bảng định tuyến VCN.*Source\/Destination Check/],
  ] as const) {
    const selected = cloudDevices.filter((device) => device.model === model);
    assert.deepEqual(selected.map(({ version, build }) => `${version}/${build}`).sort(), model === "FG-VM64-OPC" ? releases.slice(0, -1) : releases);
    for (const device of selected) {
      assert.equal(device.cloudProvider, provider);
      assert.ok(device.product.endsWith(`${arch} BYOL`));
      assert.deepEqual(device.ports.map(({ name, physical, vlan, lacp }) => [name, physical, vlan, lacp]), [
        ["port1", false, false, false], ["port2", true, false, false],
      ]);
      const input = project(device);
      const result = generate(input);
      assert.deepEqual(result.issues, []);
      assert.match(file(result, "01-baseline.cli") ?? "", /config log memory setting/);
      assert.equal(file(result, "02-interfaces.cli"), 'config system interface\n    edit "port2"\n        set alias "Inside"\n    next\nend\n');
      assert.deepEqual(result.usedPhysicalPorts, ["port2"]);
      const preflight = file(result, "00-preflight-readonly.txt") ?? "";
      assert.match(preflight, /show system interface port1\nshow system interface port2/);
      assert.match(preflight, /diagnose netlink interface list port2\nget router info routing-table all/);
      assert.doesNotMatch(preflight, /fortilink|virtual-switch|dhcp server/);
      const checklist = file(result, "review-checklist.md") ?? "";
      assert.match(checklist, checklistText);
      assert.ok(checklist.includes(`Xác nhận image ${arch}, license BYOL`));
      if (provider === "OCI") assert.match(checklist, /IP\/netmask trên port2.*VNIC thứ hai/);
      const guideVersion = `${device.version.split(".").slice(0, 2).join(".")}.0`;
      assert.ok(checklist.includes(`/fortigate-public-cloud/${guideVersion}/${provider.toLowerCase()}-administration-guide/`));
      assert.doesNotMatch(checklist, /Khi cổng cần dùng đang bị ràng buộc/);
      assert.deepEqual(generate({ ...input, device: { ...input.device, build: "0000" } }).files, []);
    }
  }
});

test("FortiGate public-cloud rejects absent OCI x86 release and unverified PAYG identifiers", () => {
  const device = cloudDevices.find(({ model, version }) => model === "FG-ARM64-OCI" && version === "8.0.0")!;
  const input = project(device);
  for (const model of ["FG-VM64-OPC", "FG-VM64-OCI", "FG-VM64-AZUREONDEMAND"]) {
    assert.deepEqual(generate({ ...input, device: { ...input.device, model } }).files, []);
  }
});

test("FortiGate OCI stages only the confirmed second VNIC private IPv4 and rejects OCI reserved addresses", () => {
  for (const device of cloudDevices.filter(({ cloudProvider }) => cloudProvider === "OCI")) {
    const input = project(device);
    input.physical = [{ port: "port2", alias: "", cidr: "10.0.4.2/30" }];
    assert.equal(file(generate(input), "02-interfaces.cli"), undefined);
    input.platform = { virtualPortsReviewed: "staticReady" };
    const result = generate(input);
    assert.deepEqual(result.issues, []);
    assert.equal(file(result, "02-interfaces.cli"), 'config system interface\n    edit "port2"\n        set mode static\n        set ip 10.0.4.2 255.255.255.252\n    next\nend\n');
    assert.doesNotMatch(result.files.map(({ text, name }) => name.endsWith(".cli") ? text : "").join("\n"), /edit "port1"|set allowaccess|config router|config firewall/);
    assert.match(file(result, "review-checklist.md") ?? "", /mode static.*VNIC.*default route/);
    assert.equal(file(generate({ ...input, platform: {} }), "02-interfaces.cli"), undefined);
    for (const cidr of ["10.0.4.0/24", "10.0.4.1/24", "10.0.4.255/24", "10.0.4.2/15", "10.0.4.2/31", "10.0.4.2/32", "169.254.1.2/24"]) {
      const denied = generate({ ...input, physical: [{ port: "port2", cidr, alias: "" }] });
      assert.ok(denied.issues.some(({ path, severity }) => path === "physical.0.cidr" && severity === "error"), cidr);
      assert.equal(file(denied, "02-interfaces.cli"), undefined);
    }
  }
  for (const device of cloudDevices.filter(({ cloudProvider }) => cloudProvider !== "OCI")) {
    const input = project(device);
    input.physical[0].cidr = "10.0.4.2/24";
    assert.equal(file(generate(input), "02-interfaces.cli"), undefined, device.model);
  }
});

test("FortiGate ARM64 KVM uses exact FortiOS builds and retains port1 management", () => {
  const devicesArm = devices.filter(({ model }) => model === "FG-ARM64-KVM");
  assert.deepEqual(devicesArm.map(({ version, build }) => `${version}/${build}`).sort(), releases);
  for (const device of devicesArm) {
    const input = project(device);
    input.physical[0].cidr = "192.0.2.2/24";
    const result = generate(input);
    assert.match(file(result, "02-interfaces.cli") ?? "", /edit "port2"[\s\S]*set ip 192\.0\.2\.2/);
    assert.match(file(result, "review-checklist.md") ?? "", /KVM ARM64/);
    input.physical[0].port = "port1";
    assert.equal(file(generate(input), "02-interfaces.cli"), undefined);
  }
});

test("FortiGate public-cloud keeps its baseline and rejects unsupported or unconfirmed network inputs", () => {
  const input = project(cloudDevices[0]);
  const unconfirmed = generate({ ...input, platform: {} });
  assert.deepEqual(unconfirmed.usedPhysicalPorts, ["port2"]);
  assert.ok(unconfirmed.issues.some(({ path }) => path === "platform.virtualPortsReviewed"));
  assert.equal(file(unconfirmed, "02-interfaces.cli"), undefined);

  const denied: [string, Partial<ProjectInput>][] = [
    ["physical.0.port", { physical: [{ ...input.physical[0], port: "port1" }] }],
    ["physical.0.port", { physical: [{ ...input.physical[0], port: "port3" }] }],
    ["physical.0.port", { physical: [{ ...input.physical[0], port: "Port2" }] }],
    ["physical.0.cidr", { physical: [{ ...input.physical[0], cidr: "192.0.2.1/24" }] }],
    ["physical.0.alias", { physical: [{ ...input.physical[0], alias: 'test"\nset allowaccess http' }] }],
    ["physical.0", { physical: JSON.parse('[{"port":"port2","alias":null,"cidr":""}]') }],
    ["physical.1.port", { physical: [input.physical[0], input.physical[0]] }],
    ["aggregates", { aggregates: [{ name: "agg", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }] }],
    ["vlans", { vlans: [{ name: "users", parent: "port2", vlanId: "20", alias: "", cidr: "" }] }],
    ["factory", { factory: { confirmed: true, lanMode: "delete", lanName: "lan", lanMembers: "port2", dhcpIds: "1",
      policyIds: "1", addressNames: "lan", helperIds: "13", clearZtp: true } }],
    ["fortilink", { fortilink: { mode: "delete", ports: "port2", members: "port2", confirmed: true, disableNtp: true } }],
  ];
  for (const [path, patch] of denied) {
    const result = generate({ ...input, ...patch });
    assert.ok(result.issues.some((issue) => issue.path === path && issue.severity === "error"), path);
    assert.ok(file(result, "01-baseline.cli"), path);
    assert.equal(file(result, "02-interfaces.cli"), undefined, path);
    assert.ok(result.files.every(({ name }) => !name.endsWith("cleanup.cli")), path);
  }
});
