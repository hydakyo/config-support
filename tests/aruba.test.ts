import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { aruba, renderArubaVsf } from "../src/platforms/aruba.ts";

const target = (model: string, version = "10.16.1060") => {
  const device = aruba.devices.find((entry) => entry.model === model && entry.version === version);
  assert.ok(device, `${model} ${version}`);
  return device;
};
const cx24 = target("JL724A", "10.13.1000");
const cx48 = target("JL726A", "10.13.1000");
const cx6100 = target("JL678A");
const cx6300 = target("JL668A");

function project(platform: ProjectInput["platform"] = {}, device = cx24): ProjectInput {
  return { device: { ...device, hostname: "cx-access-01" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform };
}

test("Aruba CX selects exact SKU with verified physical port bounds", () => {
  assert.equal(cx24.version, "10.13.1000");
  assert.equal(cx24.ports.filter(({ physical }) => physical).length, 28);
  assert.equal(cx48.ports.filter(({ physical }) => physical).length, 52);
  assert.ok(cx24.ports.some(({ name, note }) => name === "1/1/25" && note?.includes("auto-stacking")));
  assert.ok(cx48.ports.some(({ name, note }) => name === "1/1/49" && note?.includes("auto-stacking")));
  for (const patch of [{ version: "10.13.1001" }, { build: "another" }, { model: "JL724B" }, { vendor: "cisco" }, { hostname: "switch\nreload" }]) {
    const input = project();
    const result = aruba.generate({ ...input, device: { ...input.device, ...patch } }, cx24);
    assert.equal(result.blocks.length, 0);
    assert.ok(result.issues.some(({ section }) => section === "device"));
  }
});

test("Aruba CX baseline applies proposed timeout, password length and local accounting without enabling management listeners", () => {
  const result = aruba.generate(project(), cx24);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.issues.length, 0);
  assert.equal(result.blocks[0].cli, [
    "configure terminal", "hostname cx-access-01", "cli-session", " timeout 5", " exit",
    "aaa authentication minimum-password-length 14", "aaa accounting all-mgmt default start-stop local", "end", "",
  ].join("\n"));
  assert.ok(result.preflight.every((command) => command.startsWith("show ")));
  assert.ok(result.controls?.some(({ code, status }) => code === "CX-ADM-03" && status === "manual"));
  assert.doesNotMatch(result.blocks[0].cli, /ssh server|https-server|write memory|password plaintext/);
});

test("Aruba CX optional services select VRF and validate every inserted value", () => {
  const values = {
    serviceVrf: "mgmt", dns: "192.0.2.10, 192.0.2.11", ntp: "ntp.example.test 198.51.100.11",
    syslog: "203.0.113.11", syslogTransport: "tcp", syslogPort: "514", stp: "enable",
  };
  const result = aruba.generate(project(values), cx24);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[0].cli, /spanning-tree mode mstp\nspanning-tree\n/);
  assert.equal(result.blocks[1].cli, [
    "configure terminal", "ip dns server-address 192.0.2.10 vrf mgmt", "ip dns server-address 192.0.2.11 vrf mgmt",
    "ntp vrf mgmt", "ntp server ntp.example.test iburst", "ntp server 198.51.100.11 iburst", "ntp enable",
    "logging 203.0.113.11 tcp 514 severity info vrf mgmt include-auditable-events", "end", "",
  ].join("\n"));
  const invalid = aruba.generate(project({ ...values, dns: "192.0.2.10\nno vlan 1", syslogPort: "0" }), cx24);
  assert.deepEqual(invalid.issues.map(({ path }) => path), ["platform.dns", "platform.ntp", "platform.syslog"]);
  assert.equal(invalid.blocks.length, 0);
});

test("Aruba CX builds VLANs, tagged LACP trunk, access and shutdown ports, and optional SVI", () => {
  const result = aruba.generate(project({
    vlans: "20 USERS\r\n30 MGMT",
    ports: "1/1/1 access 20\n1/1/2 shutdown",
    lags: "10 active 1/1/27,1/1/28 trunk 20 tagged 20,30",
    svis: "30 192.0.2.10/24",
  }), cx24);
  assert.deepEqual(result.issues, []);
  assert.equal(result.blocks[1].file, "02-interfaces.cli");
  assert.equal(result.blocks[1].cli, [
    "configure terminal", "vlan 20", " name USERS", " exit", "vlan 30", " name MGMT", " exit",
    "interface lag 10", " lacp mode active", " vlan trunk native 20 tag", " vlan trunk allowed 20,30", " no shutdown", " exit",
    "interface 1/1/27", " lag 10", " no shutdown", " exit",
    "interface 1/1/28", " lag 10", " no shutdown", " exit",
    "interface 1/1/1", " vlan access 20", " no shutdown", " exit",
    "interface 1/1/2", " shutdown", " exit",
    "interface vlan 30", " ip address 192.0.2.10/24", " no shutdown", " exit", "end", "",
  ].join("\n"));
  const reserved = aruba.generate(project({ ports: "1/1/25 access 1" }), cx24);
  assert.equal(reserved.issues[0]?.severity, "warning");
  assert.ok(reserved.blocks.some(({ file }) => file === "02-interfaces.cli"));
  const variant = aruba.generate(project({ ports: "1/1/52 access 1" }, cx48), cx48);
  assert.equal(variant.issues.length, 0);
  assert.match(variant.blocks[1].cli, /interface 1\/1\/52/);
});

test("Aruba CX rejects missing VLANs, overlapping SVIs, port collisions and invalid SKU port names", () => {
  const variants: Record<string, string>[] = [
    { vlans: "20 USERS\n20 SECOND" }, { vlans: "20 USERS\n30 users" }, { vlans: "20 INVALID;NAME" }, { vlans: "20 DEFAULT_VLAN_1" },
    { ports: "1/1/29 access 1" }, { ports: "2/1/1 access 1" }, { ports: "mgmt access 1" },
    { ports: "1/1/1 access 20" }, { ports: "1/1/1 trunk 1 tagged all" },
    { ports: "1/1/1 access 1\n1/1/1 shutdown" }, { ports: "1/1/1 access 1\nreload" },
    { ports: "1/1/1 access 1", lags: "10 active 1/1/1,1/1/2 access 1" },
    { lags: "10 active 1/1/1,1/1/1 access 1" }, { lags: "10 active 1/1/1,1/1/28 access 1" },
    { vlans: "20 USERS\n30 MGMT", svis: "20 192.0.2.10/24\n30 192.0.2.11/24" },
    { svis: "1 192.0.2.10/24" },
  ];
  for (const values of variants) {
    const result = aruba.generate(project(values), cx24);
    assert.ok(result.issues.some(({ section, severity }) => section === "interfaces" && severity === "error"), JSON.stringify(values));
    assert.equal(result.blocks.length, 1, JSON.stringify(values));
  }
});

test("Aruba CX claims LACP ports and IDs only for valid rows", () => {
  const result = aruba.generate(project({
    vlans: "20 USERS",
    ports: "1/1/1 access 20",
    lags: [
      "10 active 1/1/25,1/1/26 access 999",
      "10 active 1/1/25,1/1/27 access 20",
      "11 active 1/1/4,1/1/1,1/1/2 access 20",
      "11 active 1/1/2,1/1/3 access 20",
      "12 active 1/1/5,1/1/28 access 20",
    ].join("\n"),
  }), cx24);
  const issues = result.issues.filter(({ severity }) => severity === "error");
  assert.deepEqual(issues.map(({ path, line }) => [path, line]), [
    ["platform.lags", 1], ["platform.lags", 3], ["platform.lags", 5],
  ]);
  assert.match(issues[0].message, /VLAN phải có/);
  assert.match(issues[1].message, /1\/1\/1 đã được gán/);
  assert.match(issues[2].message, /cùng loại media/);
  assert.deepEqual(result.issues.filter(({ severity }) => severity === "warning").map(({ line }) => line), [2]);
  assert.deepEqual([...result.switching!.usedPorts], ["1/1/1", "1/1/25", "1/1/27", "1/1/2", "1/1/3"]);
  assert.deepEqual([...result.switching!.lag.groups], ["10", "11"]);
  assert.equal(result.blocks.length, 1);
  assert.match(result.blocks[0].cli, /hostname cx-access-01/);
});

test("Aruba VSF keeps ports available when an earlier LACP row has an invalid VLAN", () => {
  const device = target("JL724A");
  const result = renderArubaVsf(project({
    vlans: "20 USERS",
    lags: "10 active 1:1+2:1 access 999\n10 active 1:1+2:2 access 20",
  }, device), device);
  assert.deepEqual(result.issues.map(({ path, line }) => [path, line]), [["platform.lags", 1]]);
  assert.deepEqual([...result.switching!.usedPorts], ["1/1/1", "2/1/2"]);
  assert.deepEqual([...result.switching!.lag.groups], ["10"]);
  assert.equal(result.blocks.some(({ file }) => file === "02-interfaces.cli"), false);
});

test("Aruba CX leaves ports available when the next LAG would exceed the group limit", () => {
  const device = target("R8N87A");
  const lags = Array.from({ length: 9 }, (_, index) =>
    `${index + 1} active 1/1/${2 * index + 1},1/1/${2 * index + 2} access 1`).join("\n");
  const result = aruba.generate(project({ lags }, device), device);
  assert.deepEqual(result.issues.map(({ path, line }) => [path, line]), [["platform.lags", 9]]);
  assert.match(result.issues[0].message, /tối đa 8 nhóm LAG/);
  assert.deepEqual([...result.switching!.lag.groups], ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual([...result.switching!.usedPorts], Array.from({ length: 16 }, (_, index) => `1/1/${index + 1}`));
  assert.equal(result.blocks.length, 1);
});

test("Aruba CX expands validated access and trunk ranges and keeps port-level commands", () => {
  const ports = "1/1/1-3 access 20\n1/1/25-1/1/26 trunk 20 tagged 20,30\n1/1/4-5 shutdown";
  const result = aruba.generate(project({ vlans: "20 USERS\n30 VOICE", ports }), cx24);
  assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), []);
  for (const number of [25, 26]) assert.ok(result.issues.some(({ message }) => message.startsWith(`1/1/${number}:`)));
  const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.deepEqual([...cli.matchAll(/^interface (\S+)$/gm)].map(([, name]) => name), ["1/1/1", "1/1/2", "1/1/3", "1/1/25", "1/1/26", "1/1/4", "1/1/5"]);
  for (const number of [1, 2, 3]) assert.ok(cli.includes(`interface 1/1/${number}\n vlan access 20\n no shutdown\n exit`));
  for (const number of [25, 26]) assert.ok(cli.includes(`interface 1/1/${number}\n vlan trunk native 20 tag\n vlan trunk allowed 20,30\n no shutdown\n exit`));
  for (const number of [4, 5]) assert.ok(cli.includes(`interface 1/1/${number}\n shutdown\n exit`));

  const invalidRows: Record<string, string>[] = [
    { ports: "1/1/28-29 access 1" },
    { ports: "1/1/1-2/1/1 access 1" },
    { ports: "mgmt-2 access 1" },
    { ports: "1/1/1-4 access 1\n1/1/4 shutdown" },
    { ports: "1/1/1-4 access 1", lags: "1 active 1/1/4,1/1/5 access 1" },
  ];
  for (const fields of invalidRows) {
    const blocked = aruba.generate(project(fields), cx24);
    assert.ok(blocked.issues.some(({ section, severity }) => section === "interfaces" && severity === "error"));
    assert.equal(blocked.blocks.length, 1);
  }
});

test("Aruba CX 10.16.1060 profiles reflect all exact SKU port boundaries and OOB support", () => {
  const expected: [string, number, boolean][] = [
    ["JL678A", 28, false], ["JL676A", 52, false], ["JL724A", 28, true],
    ["JL726A", 52, true], ["JL668A", 28, true], ["JL667A", 52, true],
    ["JL624A", 56, true], ["JL625A", 56, true], ["JL626A", 32, true], ["JL627A", 32, true],
    ["R9W94A", 28, true], ["R9W95A", 32, true], ["R9W96A", 52, true], ["R9W97A", 52, true],
    ["JL700C", 36, true], ["JL701C", 36, true], ["JL702C", 18, true], ["JL703C", 18, true],
    ["JL675A", 52, false], ["JL677A", 28, false], ["JL679A", 16, false], ["R9Y04A", 52, false],
    ["R8N85A", 52, false], ["R8N85B", 52, false], ["R8N86A", 52, false], ["R8N86B", 52, false],
    ["R8N87A", 28, false], ["R8N87B", 28, false], ["R8N88A", 28, false], ["R8N88B", 28, false],
    ["R8N89A", 16, false], ["R8N89B", 16, false], ["R9Y03A", 52, false], ["R9Y03B", 52, false],
  ];
  const dataCenterModels = new Set(expected.slice(6, 18).map(([model]) => model));
  expected.push(
    ["JL725A", 28, true], ["JL725B", 28, true],
    ["JL727A", 52, true], ["JL727B", 52, true], ["JL728A", 52, true], ["JL728B", 52, true],
    ["R8Q68A", 28, true], ["R8Q70A", 52, true],
    ["JL666A", 28, true], ["JL665A", 52, true],
    ["JL658A", 28, true], ["JL659A", 52, true], ["JL660A", 28, true], ["JL661A", 52, true],
    ["JL662A", 28, true], ["JL663A", 52, true], ["JL664A", 28, true], ["JL762A", 52, true],
  );
  assert.equal(aruba.devices.filter(({ version }) => version === "10.16.1060").length, expected.length);
  for (const [model, count, mgmt] of expected) {
    const device = target(model);
    assert.equal(device.ports.filter(({ physical }) => physical).length, count);
    assert.equal(device.ports.some(({ name }) => name === "mgmt"), mgmt);
    assert.ok(device.sources.some(({ url }) => url.includes("10-16-1060")));
    const input = project({ ports: `1/1/${count} access 1` }, device);
    const valid = aruba.generate(input, device);
    assert.deepEqual(valid.issues, []);
    const cx6000 = /^R(?:8N8|9Y03)/.test(model);
    assert.equal(valid.preflight.includes("show vsf"), !dataCenterModels.has(model) && !cx6000);
    assert.equal(valid.preflight.includes("show interface mgmt"), mgmt);
    assert.equal(valid.preflight.includes("show vsx status"), dataCenterModels.has(model) || /^JL(?:65[89]|66[0-8]|762)A$/.test(model));
    assert.match(valid.blocks[0].cli, /aaa authentication minimum-password-length 14/);
    assert.ok(valid.blocks.some(({ file }) => file === "02-interfaces.cli"));
    const outOfBounds = aruba.generate(project({ ports: `1/1/${count + 1} access 1` }, device), device);
    assert.ok(outOfBounds.issues.some(({ path }) => path === "platform.ports"));
    assert.ok(!outOfBounds.blocks.some(({ file }) => file === "02-interfaces.cli"));
  }
});

test("CX 6200F/M PoE maps physical ports, reserves VSF uplinks and checks power budget", () => {
  const models = [
    ["JL725A", 24, "370W"], ["JL725B", 24, "370W"], ["JL727A", 48, "370W"], ["JL727B", 48, "370W"],
    ["JL728A", 48, "740W"], ["JL728B", 48, "740W"], ["R8Q68A", 24, "Class 4 PoE"], ["R8Q70A", 48, "Class 4 PoE"],
  ] as const;
  for (const [model, count, powerLabel] of models) {
    for (const version of ["10.13.1000", "10.16.1060"]) {
      const device = target(model, version);
      assert.ok(device.product.includes(powerLabel));
      assert.equal(device.ports.filter(({ role, media }) => role === "Data PoE" && media === "1 GbE RJ45").length, count);
      assert.deepEqual(device.ports.filter(({ role }) => role === "Uplink").map(({ name, media }) => [name, media]),
        [1, 2, 3, 4].map((index) => [`1/1/${count + index}`, "1/10 GbE SFP/SFP+"]));
      assert.deepEqual(device.ports.filter(({ note }) => note?.includes("auto-stacking")).map(({ name }) => name),
        [`1/1/${count + 1}`, `1/1/${count + 2}`]);
      const network = {
        vlans: "20 USERS\n30 MGMT",
        lags: `10 active 1/1/${count + 3},1/1/${count + 4} trunk 20 tagged 20,30`,
        ports: `1/1/${count} access 20`,
        svis: "30 192.0.2.1/24",
      };
      const result = aruba.generate(project(network, device), device);
      assert.deepEqual(result.issues, [], model);
      assert.ok(["show vsf", "show interface mgmt", "show system internal-vlan-range", "show power-over-ethernet brief"]
        .every((command) => result.preflight.includes(command)));
      assert.equal(result.checks.some((check) => check.includes("số bộ nguồn đang lắp")), model.startsWith("R8Q"));
      const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
      assert.match(cli, /interface lag 10\n lacp mode active\n vlan trunk native 20 tag\n vlan trunk allowed 20,30/);
      assert.ok(cli.includes(`interface 1/1/${count + 4}\n lag 10`));
      assert.match(cli, /interface vlan 30\n ip address 192\.0\.2\.1\/24/);
      assert.doesNotMatch(cli, /power-over-ethernet|\bmacsec\b|\bvsf\b|write memory/);

      const invalid = aruba.generate(project({ ...network, lags: `10 active 1/1/${count},1/1/${count + 4} access 20`, ports: "" }, device), device);
      assert.ok(invalid.issues.some(({ path, severity }) => path === "platform.lags" && severity === "error"));
      assert.ok(!invalid.blocks.some(({ file }) => file === "02-interfaces.cli"));
    }
  }
});

test("CX 6000 and 6100 compact SKUs separate PoE, copper uplink and optical ports", () => {
  for (const [model, media, vsf] of [["R8N89A", "1 GbE SFP", false], ["R8N89B", "1 GbE SFP", false],
    ["JL679A", "1/10 GbE SFP/SFP+", true]] as const) {
    const device = target(model);
    assert.equal(device.ports.filter(({ role }) => role === "Data PoE").length, 12);
    for (const number of [13, 14, 15, 16]) {
      const port = device.ports[number - 1];
      assert.equal(port.name, `1/1/${number}`);
      assert.equal(port.role, "Uplink");
      assert.equal(port.media, number <= 14 ? "1 GbE RJ45" : media);
      assert.equal(Boolean(port.note), vsf && number <= 14);
    }
    const values = { dns: "192.0.2.53", vlans: "20 USERS", ports: "1/1/13 access 20", lags: "10 active 1/1/15,1/1/16 trunk 20 tagged 20" };
    const valid = aruba.generate(project(values, device), device);
    assert.ok(valid.issues.every(({ severity }) => severity === "warning"));
    assert.match(valid.blocks[1].cli, /ip dns server-address 192\.0\.2\.53 vrf default/);
    const network = valid.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(network, /interface lag 10\n lacp mode active/);
    assert.match(network, /interface 1\/1\/16\n lag 10/);
    assert.match(network, /interface 1\/1\/13\n vlan access 20/);
    assert.doesNotMatch(network, /no routing|\bvsf\b|write memory/);
    assert.equal(valid.preflight.includes("show vsf"), vsf);
    assert.equal(device.sources.some(({ url }) => url.endsWith("/vsf.pdf")), vsf);
    assert.deepEqual(aruba.fieldsForDevice?.(device).find(({ key }) => key === "serviceVrf")?.options?.map(({ value }) => value), ["default"]);
    const invalid = aruba.generate(project({ ...values, serviceVrf: "mgmt", lags: "10 active 1/1/14,1/1/15 access 20" }, device), device);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.serviceVrf"));
    assert.ok(invalid.issues.some(({ path, severity }) => path === "platform.lags" && severity === "error"));
    assert.equal(invalid.blocks.length, 0);
  }
});

test("CX 8100 validates copper and fiber boundaries, VLAN count and the eight-member LAG limit", () => {
  for (const [model, copper, sfp] of [["R9W94A", 0, 24], ["R9W95A", 24, 4], ["R9W96A", 0, 48], ["R9W97A", 40, 8]] as const) {
    const { ports } = target(model);
    const physical = ports.filter(({ physical }) => physical);
    assert.equal(physical.filter(({ media }) => media.includes("RJ45")).length, copper);
    assert.match(physical[copper].media, /SFP\/SFP\+/);
    assert.match(physical[copper + sfp - 1].media, /SFP\/SFP\+/);
    assert.match(physical[copper + sfp].media, /QSFP28/);
  }

  const device = target("R9W95A");
  const values = {
    dns: "192.0.2.53", vlans: "20 USERS\n4040 UPLINK", ports: "1/1/24 access 20",
    lags: "15 active 1/1/29,1/1/30 trunk 4040 tagged 20,4040", svis: "20 192.0.2.10/24",
  };
  const result = aruba.generate(project(values, device), device);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[1].cli, /ip dns server-address 192\.0\.2\.53 vrf mgmt/);
  const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(network, /interface lag 15\n no routing\n lacp mode active\n vlan trunk native 4040 tag/);
  assert.match(network, /interface 1\/1\/29\n lag 15/);
  assert.match(network, /interface 1\/1\/24\n no routing\n vlan access 20/);
  assert.ok(result.preflight.includes("show system internal-vlan-range"));
  assert.ok(!result.preflight.includes("show system interface-group"));
  assert.ok(result.checks.some((line) => line.includes("R9W88A") && line.includes("R9W89A")));

  const manyMembers = Array.from({ length: 9 }, (_, index) => `1/1/${index + 1}`).join(",");
  const manyVlans = Array.from({ length: 1024 }, (_, index) => `${index + 2} VLAN${index + 2}`).join("\n");
  for (const [platform, field] of [
    [{ lags: `1 active ${manyMembers} access 1` }, "lags"],
    [{ lags: "1 active 1/1/24,1/1/25 access 1" }, "lags"],
    [{ vlans: "4041 RESERVED" }, "vlans"],
    [{ vlans: manyVlans }, "vlans"],
  ] as const) {
    const invalid = aruba.generate(project(platform, device), device);
    assert.ok(invalid.issues.some(({ path, severity }) => path === `platform.${field}` && severity === "error"));
    assert.ok(!invalid.blocks.some(({ file }) => file === "02-interfaces.cli"));
  }
});

test("CX 8360 v2 supports native grouped optics and exposes speed-group and VSX checks without emitting those commands", () => {
  const large = target("JL700C");
  const compact = target("JL702C");
  assert.match(large.ports[3].verification, /Group 1 · 10\/25G/);
  assert.match(large.ports[4].verification, /Group 2 · 25G trở xuống/);
  assert.match(large.ports[31].verification, /Group 8/);
  assert.match(compact.ports[15].verification, /Group 4/);
  for (const [device, first, last, chassis] of [[large, 33, 36, "JL717C"], [compact, 17, 18, "JL718C"]] as const) {
    assert.match(device.ports[first - 1].media, /QSFP28/);
    const values = {
      serviceVrf: "default", ntp: "192.0.2.123", vlans: "4094 HIGH",
      lags: `15 passive 1/1/${first},1/1/${last} trunk 4094 tagged 4094`, svis: "4094 192.0.2.10/24",
    };
    const result = aruba.generate(project(values, device), device);
    assert.deepEqual(result.issues, []);
    assert.match(result.blocks[1].cli, /ntp vrf default/);
    const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(network, /interface lag 15\n no routing\n lacp mode passive\n vlan trunk native 4094 tag/);
    assert.match(network, /interface vlan 4094\n ip address 192\.0\.2\.10\/24/);
    assert.doesNotMatch(network, /\bsplit\b|system interface-group|multi-chassis|write memory/);
    assert.ok(result.preflight.includes("show system interface-group"));
    assert.ok(result.preflight.includes("show vsx status"));
    assert.ok(!result.preflight.includes("show system internal-vlan-range"));
    assert.ok(result.checks.some((line) => line.includes(chassis)));
    const fields = aruba.fieldsForDevice?.(device);
    assert.match(fields?.find(({ key }) => key === "ports")?.hint ?? "", /native chưa split/);
    assert.match(fields?.find(({ key }) => key === "vlans")?.hint ?? "", /2–4094/);
  }
  const members = Array.from({ length: 16 }, (_, index) => `1/1/${index + 1}`).join(",");
  const valid = aruba.generate(project({ lags: `1 active ${members} access 1` }, large), large);
  assert.deepEqual(valid.issues, []);
  const unsupported: Record<string, string>[] = [
    { ports: "1/1/33:1 access 1" }, { lags: "1 active 1/1/32,1/1/33 access 1" }, { lags: `1 active ${members},1/1/17 access 1` },
  ];
  for (const fields of unsupported) {
    const invalid = aruba.generate(project(fields, large), large);
    assert.ok(invalid.issues.some(({ section, severity }) => section === "interfaces" && severity === "error"));
    assert.ok(!invalid.blocks.some(({ file }) => file === "02-interfaces.cli"));
  }
});

test("CX 8325 renders native optical LACP and uses the correct management VRF", () => {
  const device = target("JL624A");
  assert.equal(device.ports[0].media, "1/10/25 GbE SFP/SFP+/SFP28");
  assert.match(device.ports[0].verification, /Group 1 .*25G/);
  assert.match(device.ports[47].verification, /Group 4 .*25G/);
  assert.equal(device.ports[48].media, "40/100 GbE QSFP+/QSFP28");
  const result = aruba.generate(project({ dns: "192.0.2.53", vlans: "20 USERS\n4040 NATIVE",
    ports: "1/1/1 access 20", lags: "10 active 1/1/49,1/1/50 trunk 4040 tagged 20,4040",
    svis: "20 192.0.2.10/24" }, device), device);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[1].cli, /ip dns server-address 192\.0\.2\.53 vrf mgmt/);
  const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(network, /interface lag 10\n no routing\n lacp mode active\n vlan trunk native 4040 tag\n vlan trunk allowed 20,4040/);
  assert.match(network, /interface 1\/1\/49\n lag 10/);
  assert.match(network, /interface 1\/1\/1\n no routing\n vlan access 20/);
  assert.match(network, /interface vlan 20\n ip address 192\.0\.2\.10\/24/);
  assert.doesNotMatch(network, /system interface-group|\bsplit\b|vrf attach|write memory/);
  assert.ok(result.preflight.includes("show system interface-group"));
  assert.ok(result.preflight.includes("show system internal-vlan-range"));
  assert.ok(result.checks.some((line) => line.includes("JL635A")));
});

test("CX 8325 blocks split names, reserved VLANs and incompatible members", () => {
  const mixed = target("JL625A");
  const allQsfp = target("JL627A");
  const variants: [typeof mixed, Record<string, string>, string][] = [
    [mixed, { vlans: "4041 RESERVED" }, "vlans"],
    [mixed, { ports: "1/1/49:1 access 1" }, "ports"],
    [mixed, { lags: "1 active 1/1/48,1/1/49 access 1" }, "lags"],
    [allQsfp, { ports: "1/1/33 access 1" }, "ports"],
  ];
  for (const [device, fields, field] of variants) {
    const result = aruba.generate(project(fields, device), device);
    assert.ok(result.issues.some(({ path, severity }) => path === `platform.${field}` && severity === "error"));
    assert.ok(!result.blocks.some(({ file }) => file === "02-interfaces.cli"));
  }
  assert.ok(allQsfp.ports.filter(({ physical }) => physical).every(({ media }) => media === "40/100 GbE QSFP+/QSFP28"));
  const result = aruba.generate(project({ ntp: "192.0.2.123", serviceVrf: "default" }, allQsfp), allQsfp);
  assert.match(result.blocks[1].cli, /ntp vrf default/);
  assert.ok(!result.preflight.includes("show system interface-group"));
  assert.ok(result.checks.some((line) => line.includes("JL636A")));
});

test("CX 6100 restricts management services to its in-band VRF", () => {
  const serviceOptions = aruba.fieldsForDevice?.(cx6100).find(({ key }) => key === "serviceVrf")?.options;
  assert.deepEqual(serviceOptions?.map(({ value }) => value), ["default"]);
  const values = { dns: "192.0.2.53", ntp: "192.0.2.123", syslog: "192.0.2.11", syslogPort: "514", syslogTransport: "udp" };
  const valid = aruba.generate(project(values, cx6100), cx6100);
  assert.deepEqual(valid.issues, []);
  assert.match(valid.blocks[1].cli, /ip dns server-address 192\.0\.2\.53 vrf default\nntp vrf default/);
  assert.match(valid.blocks[1].cli, /logging 192\.0\.2\.11 udp 514 severity info vrf default include-auditable-events/);
  const invalid = aruba.generate(project({ ...values, serviceVrf: "mgmt" }, cx6100), cx6100);
  assert.equal(invalid.blocks.length, 0);
  assert.ok(invalid.issues.some(({ path }) => path === "platform.serviceVrf"));
  for (const device of [target("JL724A"), cx6300]) {
    assert.ok(aruba.fieldsForDevice?.(device).find(({ key }) => key === "serviceVrf")?.options?.some(({ value }) => value === "mgmt"));
    assert.match(aruba.generate(project(values, device), device).blocks[1].cli, /ntp vrf mgmt/);
  }
});

test("CX 6100 enforces group, member, VLAN and SVI limits without affecting the baseline", () => {
  const manyLags = Array.from({ length: 9 }, (_, index) =>
    `${index + 1} active 1/1/${2 * index + 1},1/1/${2 * index + 2} access 1`).join("\n");
  const manyMembers = Array.from({ length: 9 }, (_, index) => `1/1/${index + 1}`).join(",");
  const vlans = Array.from({ length: 512 }, (_, index) => `${index + 2} VLAN${index + 2}`).join("\n");
  const svis = Array.from({ length: 16 }, (_, index) => `${index + 2} 192.0.${index}.1/24`).join("\n");
  for (const [platform, field] of [
    [{ lags: manyLags }, "lags"], [{ lags: `1 active ${manyMembers} access 1` }, "lags"],
    [{ vlans }, "vlans"], [{ vlans: vlans.split("\n").slice(0, 16).join("\n"), svis }, "svis"],
  ] as const) {
    const result = aruba.generate(project(platform, cx6100), cx6100);
    assert.equal(result.blocks.length, 1);
    assert.ok(result.issues.some(({ path, severity }) => path === `platform.${field}` && severity === "error"));
  }
  const nextSeries = target("JL724A");
  const nextResult = aruba.generate(project({ lags: `1 active ${manyMembers} access 1` }, nextSeries), nextSeries);
  assert.deepEqual(nextResult.issues, []);
  assert.ok(nextResult.blocks.some(({ file }) => file === "02-interfaces.cli"));
});

test("CX 6300F explicitly sets physical and LACP interfaces to Layer 2", () => {
  const input = project({ vlans: "20 USERS", ports: "1/1/1 access 20", lags: "10 active 1/1/27,1/1/28 trunk 20 tagged 20" }, cx6300);
  const result = aruba.generate(input, cx6300);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[1].cli, /interface lag 10\n no routing\n lacp mode active/);
  assert.match(result.blocks[1].cli, /interface 1\/1\/27\n lag 10/);
  assert.match(result.blocks[1].cli, /interface 1\/1\/1\n no routing\n vlan access 20/);
  assert.equal(cx6300.ports.find(({ name }) => name === "1/1/27")?.media, "1/10/25/50 GbE SFP56");
});

test("CX 6300M exposes model-specific copper, optical and PoE ports in standalone mode", () => {
  for (const [model, downlinks, dataMedia, poe] of [
    ["JL658A", 24, "1/10 GbE SFP/SFP+", false], ["JL659A", 48, "1/2.5/5 GbE Smart Rate RJ45", true],
    ["JL660A", 24, "1/2.5/5 GbE Smart Rate RJ45", true], ["JL661A", 48, "1 GbE RJ45", true],
    ["JL662A", 24, "1 GbE RJ45", true], ["JL663A", 48, "1 GbE RJ45", false],
    ["JL664A", 24, "1 GbE RJ45", false], ["JL762A", 48, "1 GbE RJ45", false],
  ] as const) {
    const device = target(model);
    const data = device.ports.filter(({ physical }) => physical);
    assert.equal(data.length, downlinks + 4, model);
    assert.ok(data.slice(0, downlinks).every(({ media, role }) => media === dataMedia && role === (poe ? "Data PoE" : "Data")), model);
    assert.ok(data.slice(downlinks).every(({ media, role }) => media === "1/10/25/50 GbE SFP56" && role === "Uplink"), model);
    assert.equal(device.ports.at(-1)?.name, "mgmt", model);
    assert.equal(device.ports.at(-1)?.vlan, false, model);
    const uplink = downlinks + 1;
    const result = aruba.generate(project({ vlans: "20 USERS", ports: `1/1/${uplink} access 20` }, device), device);
    assert.ok(result.issues.every(({ severity }) => severity !== "error"), model);
    const network = result.blocks.find(({ file }) => file === "02-interfaces.cli");
    assert.ok(network?.cli.includes(`interface 1/1/${uplink}\n no routing\n vlan access 20`), model);
    assert.equal(result.preflight.includes("show power-over-ethernet brief"), poe, model);
    assert.ok(!aruba.devices.some((entry) => entry.model === model && entry.version !== "10.16.1060"), model);
  }
});
