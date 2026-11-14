import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { generate } from "../src/generate.ts";
import type { DeviceCatalogEntry, ProjectInput } from "../src/model.ts";

const releases = ["7.2.13/1762", "7.4.12/2902", "7.6.6/3652", "7.6.7/3704", "7.6.8/3744", "8.0.0/0167"];
const series = devices.filter(({ model }) => model === "FG-1000F" || model === "FG-1001F");
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;

function project({ vendor, model, version, build }: DeviceCatalogEntry): ProjectInput {
  return { device: { vendor, model, version, build, hostname: "rack-lab-01" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [] };
}

test("FortiGate 1000F and 1001F map exact native ports, builds and log storage", () => {
  for (const [model, storage] of [["FG-1000F", "memory"], ["FG-1001F", "disk"]] as const) {
    const profiles = series.filter((device) => device.model === model);
    assert.deepEqual(profiles.map(({ version, build }) => `${version}/${build}`).sort(), releases);
    for (const device of profiles) {
      assert.deepEqual(device.ports.map(({ name }) => name), [
        ...Array.from({ length: 34 }, (_, index) => `port${index + 1}`), "mgmt", "ha",
      ]);
      const media = ["100M/1/2.5/5/10 GbE RJ45", "1/10 GbE SFP/SFP+", "1/10/25 GbE SFP/SFP+/SFP28", "40/100 GbE QSFP+/QSFP28"];
      assert.deepEqual(device.ports.slice(0, 34).map(({ media }) => media), [
        ...Array(8).fill(media[0]), ...Array(16).fill(media[1]), ...Array(8).fill(media[2]), ...Array(2).fill(media[3]),
      ]);
      assert.ok(device.ports.slice(0, 32).every(({ physical, vlan, lacp }) => physical && vlan && lacp));
      assert.ok(device.ports.slice(32).every(({ physical, vlan, lacp }) => !physical && !vlan && !lacp));
      const input = project(device);
      assert.match(file(generate(input), "01-baseline.cli") ?? "", new RegExp(`config log ${storage} setting`));
      assert.deepEqual(generate({ ...input, device: { ...input.device, build: "0000" } }).files, []);
    }
  }
});

test("FortiGate 1000F LACP and VLAN wait for observed LAN, DHCP and FortiLink state", () => {
  const device = series.find(({ model, version }) => model === "FG-1000F" && version === "7.6.8")!;
  const input = project(device);
  input.aggregates = [{ name: "core", members: ["port25", "port26"], mode: "active", alias: "", cidr: "" }];
  input.vlans = [{ name: "users", parent: "core", vlanId: "20", alias: "", cidr: "192.0.2.1/24" }];
  const pending = generate(input);
  for (const candidates of [pending.lanPorts, pending.fortilinkPorts, pending.checkDhcpPorts]) {
    assert.deepEqual(candidates, ["port25", "port26"]);
  }
  assert.deepEqual(pending.ztpPorts, []);
  assert.equal(file(pending, "02-interfaces.cli"), undefined);
  assert.ok(pending.issues.some(({ path }) => path === "factory.lanMode"));
  assert.ok(pending.issues.some(({ path }) => path === "factory.dhcpClientPorts"));
  assert.ok(pending.issues.some(({ path }) => path === "fortilink"));
  assert.match(file(pending, "00-preflight-readonly.txt") ?? "", /show system interface fortilink/);
  input.factory = { key: pending.factoryKey, confirmed: true, lanMode: "release", lanName: "lan", lanMembers: "port24 port25",
    dhcpIds: "", policyIds: "", addressNames: "", helperIds: "", clearZtp: false, dhcpClientPorts: "port26" };
  input.fortilink = { ports: "port25,port26", mode: "free", members: "" };
  const ready = generate(input);
  assert.deepEqual(ready.issues, []);
  const cleanup = file(ready, "00-factory-cleanup.cli") ?? "";
  assert.match(cleanup, /config system virtual-switch[\s\S]*delete "port25"[\s\S]*edit "port26"\n\s+set mode static\n\s+unset ip/);
  assert.doesNotMatch(cleanup, /delete "port24"|purge/);
  assert.equal(file(ready, "00-fortilink-cleanup.cli"), undefined);
  assert.match(file(ready, "02-interfaces.cli") ?? "", /set member "port25" "port26"[\s\S]*set vlanid 20/);

  const fortilink = generate({
    ...input, fortilink: { ports: "port25,port26", mode: "release", members: "port25 port27" },
    factory: { ...input.factory, lanMode: "free", lanMembers: "" },
  });
  assert.deepEqual(fortilink.issues, []);
  assert.match(file(fortilink, "00-fortilink-cleanup.cli") ?? "", /unselect member "port25"/);
  assert.doesNotMatch(file(fortilink, "00-fortilink-cleanup.cli") ?? "", /port26|port27/);
});

test("FortiGate 1001F rejects native QSFP, breakout, HA and management input", () => {
  const device = series.find(({ model, version }) => model === "FG-1001F" && version === "8.0.0")!;
  for (const port of ["port33", "port34", "port33/1", "port34/4", "mgmt", "ha"]) {
    const input = project(device);
    for (const patch of [
      { physical: [{ port, alias: "test", cidr: "" }] },
      { aggregates: [{ name: "core", members: ["port1", port], mode: "active", alias: "", cidr: "" }] },
      { vlans: [{ name: "users", parent: port, vlanId: "20", alias: "", cidr: "" }] },
    ]) {
      const result = generate({ ...input, ...patch });
      assert.ok(result.issues.some(({ severity }) => severity === "error"), port);
      assert.ok(file(result, "01-baseline.cli"), port);
      assert.equal(file(result, "02-interfaces.cli"), undefined, port);
    }
  }
});
