import assert from "node:assert/strict";
import { test } from "node:test";
import { nxos } from "../src/platforms/nxos.ts";
import { vpcModels, vpcVersionsForModel } from "../src/vpcCatalog.ts";
import { renderVpcDownstream } from "../src/vpcDownstream.ts";

const target = nxos.devices.find(({ model, version }) => model === "N9K-C93180YC-FX3" && version === "10.4(8)M")!;
const empty = { vlans: "", lags: "", primaryPorts: "", secondaryPorts: "", gateways: "",
  keepalivePrimary: "198.51.100.4/31", domainId: "50", stpRoot: false };
const basic = { ...empty, vlans: "20,USERS\n30,VOICE\n50,GUEST" };
const gateway = "20,192.0.2.2/24,192.0.2.3/24,192.0.2.1";

test("Nexus vPC mirrors the shared VLAN and each LAG while rendering peer-specific ports", () => {
  for (const model of vpcModels) {
    const allQsfp = model === "N9K-C9336C-FX2";
    const mediaTestA = allQsfp ? 31 : 51;
    const mediaTestB = allQsfp ? 32 : 52;
    const shutdownPort = allQsfp ? 33 : 45;
    const reservedPorts = allQsfp ? "34|35|36" : "48|49|50";
    for (const version of vpcVersionsForModel(model)) {
      const device = nxos.devices.find((entry) => entry.model === model && entry.version === version)!;
      const result = renderVpcDownstream(device, { ...basic, stpRoot: true,
        lags: `10,active/non-nexus,eth1/1-2,3-4,trunk,20+30,30,Access switch\r\n11,passive,${mediaTestA},${mediaTestB},access,20`,
        primaryPorts: `12-14,access,50,,Host room\r\n${shutdownPort},shutdown`,
        secondaryPorts: "15-17,trunk,20+30,20",
      });
      assert.deepEqual(result.issues, []);
      assert.deepEqual(result.vlans, [{ id: "20", name: "USERS" }, { id: "30", name: "VOICE" }, { id: "50", name: "GUEST" }]);
      assert.deepEqual(result.lagIds, new Set(["10", "11"]));
      assert.deepEqual([...result.usedPrimaryPorts], [1, 2, mediaTestA, 12, 13, 14, shutdownPort].map((port) => `Ethernet1/${port}`));
      assert.deepEqual([...result.usedSecondaryPorts], [3, 4, mediaTestB, 15, 16, 17].map((port) => `Ethernet1/${port}`));
      for (const cli of [result.primary, result.secondary]) {
        assert.match(cli, /^configure terminal\nvlan 20\n name USERS\n exit\nvlan 30\n name VOICE\n exit\nvlan 50\n name GUEST\n exit\n/);
        assert.match(cli, /^interface port-channel 100\n switchport trunk allowed vlan add 20,30,50\n exit$/m);
        assert.match(cli, /^interface port-channel 10\n shutdown\n description Access switch\n switchport\n switchport mode trunk\n switchport trunk native vlan 30\n switchport trunk allowed vlan none\n switchport trunk allowed vlan add 20,30\n exit$/m);
        assert.match(cli, /^interface port-channel 11\n shutdown\n switchport\n switchport mode access\n switchport access vlan 20\n exit$/m);
        assert.match(cli, /channel-group 10 mode active\n exit\ninterface port-channel 10\n no lacp graceful-convergence\n vpc 10\n exit/);
        assert.match(cli, /channel-group 11 mode passive\n exit\ninterface port-channel 11\n vpc 11\n exit/);
        assert.equal(cli.split("no lacp graceful-convergence").length, 2);
        assert.match(cli, /\nend\n$/);
        assert.doesNotMatch(cli, new RegExp(`^ *(?:interface Ethernet1/(?:${reservedPorts})$|interface mgmt0\\b|vpc peer-link\\b|feature|copy|reload|peer-switch|spanning-tree port type edge)`, "m"));
      }
      assert.match(result.primary, /^spanning-tree vlan 20,30,50 priority 4096$/m);
      assert.match(result.secondary, /^spanning-tree vlan 20,30,50 priority 8192$/m);
      assert.match(result.primary, /^interface Ethernet1\/1\n shutdown[\s\S]*? channel-group 10 mode active\n exit$/m);
      assert.match(result.primary, new RegExp(`^interface Ethernet1/${mediaTestA}\\n shutdown\\n switchport\\n switchport mode access\\n switchport access vlan 20\\n channel-group 11 mode passive\\n exit$`, "m"));
      assert.match(result.primary, /^interface Ethernet1\/12\n shutdown\n description Host room\n switchport\n switchport mode access\n switchport access vlan 50/m);
      assert.match(result.primary, new RegExp(`^interface Ethernet1/${shutdownPort}\\n shutdown\\n exit$`, "m"));
      assert.doesNotMatch(result.primary, new RegExp(`^interface Ethernet1/(?:3|4|15|16|17|${mediaTestB})$|^interface Ethernet1/${shutdownPort}\\n no shutdown$`, "m"));
      assert.match(result.secondary, /^interface Ethernet1\/17\n shutdown\n switchport\n switchport mode trunk\n switchport trunk native vlan 20/m);
      assert.doesNotMatch(result.secondary, new RegExp(`^interface Ethernet1/(?:1|2|12|13|14|${shutdownPort}|${mediaTestA})$`, "m"));
    }
  }
});

test("Nexus vPC rejects model mismatches, reserved ports, overlapping uses and invalid downstream input", () => {
  for (const device of [
    { ...target, model: "N9K-C93180YC-EX" }, { ...target, version: "10.4(7)M" }, { ...target, build: "dev" },
  ]) {
    const result = renderVpcDownstream(device, basic);
    assert.equal(result.issues[0]?.path, "deployment.kind");
    assert.equal(result.primary + result.secondary, "");
  }
  const failures = [
    { lags: "\n100,active,1,2,access,20", field: "lags", line: 2, message: /dành cho peer-link/ },
    { lags: "10,active,1,49,access,20", field: "lags", line: 1, message: /Peer B.*dành cho peer-link/ },
    { lags: "10,active,eth1/47-49,1-3,access,20", field: "lags", line: 1, message: /Peer A.*dành cho keepalive/ },
    { lags: "10,active,1-2,3,access,20", field: "lags", line: 1, message: /cùng số lượng/ },
    { lags: "10,active,1-17,1-17,access,20", field: "lags", line: 1, message: /1–16/ },
    { lags: "10,active,1,51,access,20", field: "lags", line: 1, message: /cùng loại media/ },
    { lags: "10,active,1+Eth1/1,3-4,access,20", field: "lags", line: 1, message: /bị lặp/ },
    { lags: "10,active,1,2,access,20\n11,active,3,2,access,20", field: "lags", line: 2, message: /Peer B.*đã được gán/ },
    { lags: "10,active,1,2,access,20\n10,active,3,4,access,20", field: "lags", line: 2, message: /bị trùng/ },
    { lags: "10,active,1,2,trunk,20,30", field: "lags", line: 1, message: /native nằm trong allowed/ },
    { lags: "10,active,1,2,trunk,20+20,20", field: "lags", line: 1, message: /native nằm trong allowed/ },
    { lags: "10,active,1,2,access,1", field: "lags", line: 1, message: /VLAN đã khai báo/ },
    { lags: "10,active/other,1,2,access,20", field: "lags", line: 1, message: /active\/non-nexus/ },
    { lags: "10,active,1,2,access,20", secondaryPorts: "2,shutdown", field: "secondaryPorts", line: 1, message: /trong LACP/ },
    { primaryPorts: "10,access,20\n10,trunk,20+30,30", field: "primaryPorts", line: 2, message: /đã được gán/ },
    { primaryPorts: "Eth1/1-55,access,20", field: "primaryPorts", line: 1, message: /chưa hỗ trợ xuất CLI/ },
    { primaryPorts: "Eth1/51/1,access,20", field: "primaryPorts", line: 1, message: /chưa hỗ trợ xuất CLI/ },
    { secondaryPorts: "1,access,20,,safe; rogue", field: "secondaryPorts", line: 1, message: /Chọn access/ },
    { secondaryPorts: "1,access,20\rshow version", field: "secondaryPorts", line: undefined, message: /ký tự ASCII/ },
    { vlans: "3968,RESERVED", field: "vlans", line: 1, message: /2–3967/ },
    { vlans: "20,USERS\n30,users", field: "vlans", line: 2, message: /bị trùng/ },
    { vlans: "20,USERS;reload", field: "vlans", line: 1, message: /ký tự chữ hoặc số/ },
  ];
  for (const { field, line, message, ...patch } of failures) {
    const result = renderVpcDownstream(target, { ...basic, ...patch });
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${field}` && issue.line === line &&
      issue.severity === "error" && message.test(issue.message)), JSON.stringify({ patch, issues: result.issues }));
    assert.equal(result.primary + result.secondary, "");
  }
});

test("Nexus FX2 vPC validates native QSFP28 data-port ranges through port 60", () => {
  const device = nxos.devices.find(({ model, version }) => model === "N9K-C93240YC-FX2" && version === "10.6(4)M")!;
  const design = { ...basic, primaryPorts: "eth1/55-60,trunk,20+30,30", secondaryPorts: "51-54,access,20" };
  const accepted = renderVpcDownstream(device, design);
  assert.deepEqual(accepted.issues, []);
  assert.match(accepted.primary, /^interface Ethernet1\/60\n shutdown\n switchport\n switchport mode trunk$/m);
  for (const selection of ["48-60", "50-60", "55-61"]) {
    const rejected = renderVpcDownstream(device, { ...design, primaryPorts: `${selection},access,20` });
    assert.ok(rejected.issues.some(({ path, line }) => path === "deployment.primaryPorts" && line === 1));
    assert.equal(rejected.primary + rejected.secondary, "");
  }
  const fx = nxos.devices.find(({ model, version }) => model === "N9K-C93180YC-FX" && version === "10.6(4)M")!;
  assert.equal(renderVpcDownstream(fx, design).primary, "");
});

test("9336C-FX2 vPC rejects reserved or out-of-range native ports through ranges and LAGs", () => {
  const device = nxos.devices.find(({ model, version }) => model === "N9K-C9336C-FX2" && version === "10.6(4)M")!;
  const design = { ...basic, primaryPorts: "eth1/30-33,trunk,20+30,30", secondaryPorts: "30-33,access,20" };
  const accepted = renderVpcDownstream(device, design);
  assert.deepEqual(accepted.issues, []);
  assert.match(accepted.primary, /^interface Ethernet1\/33\n shutdown\n switchport\n switchport mode trunk$/m);
  for (const [patch, field, message] of [
    [{ primaryPorts: "32-34,access,20" }, "primaryPorts", /Ethernet1\/34.*keepalive/],
    [{ secondaryPorts: "35-36,access,20" }, "secondaryPorts", /Ethernet1\/35.*peer-link/],
    [{ lags: "10,active,34,36,access,20" }, "lags", /Ethernet1\/34.*keepalive/],
    [{ secondaryPorts: "eth1/37,access,20" }, "secondaryPorts", /chưa hỗ trợ xuất CLI/],
    [{ primaryPorts: "eth1/33/1,access,20" }, "primaryPorts", /chưa hỗ trợ xuất CLI/],
  ] as const) {
    const rejected = renderVpcDownstream(device, { ...design, ...patch });
    assert.ok(rejected.issues.some(({ path, line, message: issue }) => path === `deployment.${field}` && line === 1 && message.test(issue)));
    assert.equal(rejected.primary + rejected.secondary, "");
  }
  const mgmt = renderVpcDownstream(device, { ...design, primaryPorts: "34,access,20", keepaliveMode: "management" });
  assert.deepEqual(mgmt.issues, []);
  assert.match(mgmt.primary, /^interface Ethernet1\/34\n shutdown/m);
});

test("Nexus 9300-EX rejects a 49th downstream vPC on 10.3(9)M", () => {
  for (const model of ["N9K-C93180YC-EX", "N9K-C93108TC-EX"]) {
    const device = nxos.devices.find((entry) => entry.model === model && entry.version === "10.3(9)M")!;
    const ports = [...Array.from({ length: 47 }, (_, index) => index + 1), 51, 52];
    const groups = ports.map((port, index) => `${index + 1},active,${port},${port},access,20`);
    const supported = renderVpcDownstream(device, { ...basic, lags: groups.slice(0, 48).join("\n") });
    assert.deepEqual(supported.issues, []);
    assert.equal(supported.lagIds.size, 48);
    assert.match(supported.primary, /^ vpc 48$/m);
    assert.match(supported.secondary, /^ vpc 48$/m);
    const overflow = renderVpcDownstream(device, { ...basic, lags: groups.join("\n") });
    assert.ok(overflow.issues.some(({ path, line, message }) => path === "deployment.lags" && line === 49 && /48/.test(message)));
    assert.equal(overflow.primary + overflow.secondary, "");
  }
});

test("Nexus vPC adds bounded VLAN ranges to the existing peer-link and leaves empty plans untouched", () => {
  const unused = renderVpcDownstream(target, empty);
  assert.equal(unused.primary + unused.secondary, "");
  const one = renderVpcDownstream(target, { ...empty, primaryPorts: "1,shutdown" });
  assert.equal(one.primary, "configure terminal\ninterface Ethernet1/1\n shutdown\n exit\nend\n");
  assert.equal(one.secondary, "");
  const ids = [2, 3, 4, ...Array.from({ length: 125 }, (_, index) => index * 2 + 1000)];
  const vlans = ids.map((id) => `${id},V${id}`).join("\n");
  const plan = renderVpcDownstream(target, { ...empty, vlans, primaryPorts: `10,trunk,${ids.join("+")},2` });
  assert.deepEqual(plan.issues, []);
  const peerUpdates = plan.secondary.split("\n").filter((line) => line.startsWith(" switchport trunk allowed vlan add "));
  assert.ok(peerUpdates.length > 1);
  const expanded = peerUpdates.flatMap((line) => {
    const parts = line.slice(" switchport trunk allowed vlan add ".length).split(",");
    return parts.flatMap((part) => {
      const [first, last = first] = part.split("-").map(Number);
      return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
    });
  });
  assert.deepEqual(expanded, ids);
  assert.ok(peerUpdates.every((line) => line.length < 256));
  assert.match(plan.primary, /^interface Ethernet1\/10\n shutdown\n switchport\n switchport mode trunk\n switchport trunk native vlan 2\n switchport trunk allowed vlan none\n switchport trunk allowed vlan add 2-4,/m);
  assert.doesNotMatch(plan.secondary, /^interface port-channel 100\n (?:shutdown|switchport trunk allowed vlan none|switchport trunk native)/m);
});

test("Nexus vPC counts peer-link in both Rapid PVST+ scale budgets", () => {
  const ids = Array.from({ length: 1000 }, (_, index) => index + 2);
  const vlans = ids.map((id) => `${id},V${id}`).join("\n");
  const list = ids.join("+");
  const logical = renderVpcDownstream(target, { ...empty, vlans, primaryPorts: `1-21,trunk,${list},2` });
  assert.match(logical.issues[0]?.message ?? "", /Peer A vượt giới hạn Rapid PVST\+/);
  assert.equal(logical.primary + logical.secondary, "");
  const physicalOverage = renderVpcDownstream(target, { ...empty, vlans,
    lags: `10,active,1-16,1-16,trunk,${list},2\n11,active,17-32,17-32,trunk,${list},2\n12,active,33-46,33-46,trunk,${list},2`,
  });
  assert.equal(physicalOverage.issues.filter(({ message }) => message.includes("vượt giới hạn Rapid PVST+")).length, 2);
  assert.equal(physicalOverage.primary + physicalOverage.secondary, "");
  const acceptable = renderVpcDownstream(target, { ...empty, vlans, primaryPorts: `1-20,trunk,${list},2` });
  assert.deepEqual(acceptable.issues, []);
});

test("Nexus vPC renders HSRPv2 with distinct IPv4 addresses and a shared VIP only for planned VLANs", () => {
  const result = renderVpcDownstream(target, { ...basic, gateways: gateway });
  assert.deepEqual(result.issues, []);
  for (const [cli, local, priority] of [[result.primary, 2, 110], [result.secondary, 3, 100]] as const) {
    assert.match(cli, /^feature interface-vlan\nfeature hsrp\nvpc domain 50\n peer-gateway\n ip arp synchronize\n exit$/m);
    assert.match(cli, new RegExp(`^interface vlan 20\n ip address 192\.0\.2\.${local}/24\n no ip redirects\n hsrp version 2\n hsrp 20\n  priority ${priority}\n  ip 192\.0\.2\.1\n  exit\n exit\ninterface vlan 20\n no shutdown\n exit$`, "m"));
    assert.doesNotMatch(cli, /^ *(?:spanning-tree|interface vlan 1\b|interface vlan 30\b|preempt\b|ip route\b|ip router\b|layer3 peer-router|nv overlay|mac-address)/m);
  }
  const invalid = [
    [gateway.replace(/^20,/, "1,"), /VLAN đã khai báo/],
    [gateway.replace(/^20,/, "40,"), /VLAN đã khai báo/],
    [gateway.replace("192.0.2.3/24", "192.0.2.2/24"), /ba địa chỉ host/],
    [gateway.replace("192.0.2.3/24", "192.0.2.3/25"), /cùng subnet/],
    [gateway.replace("192.0.2.1", "192.0.2.255"), /địa chỉ host/],
    [gateway.replace("192.0.2.1", "203.0.113.1"), /cùng subnet/],
    [gateway.replaceAll("/24", "/30"), /\/29/],
    [`${gateway}\n${gateway}`, /VLAN đã khai báo/],
    [`${gateway}\n30,192.0.2.130/25,192.0.2.131/25,192.0.2.129`, /chồng lấn VLAN 20/],
    ["20,198.51.100.2/24,198.51.100.3/24,198.51.100.1", /chồng lấn đường keepalive/],
  ] as const;
  for (const [gateways, message] of invalid) {
    const bad = renderVpcDownstream(target, { ...basic, gateways });
    assert.match(bad.issues.find(({ path }) => path === "deployment.gateways")?.message ?? "", message);
    assert.equal(bad.primary + bad.secondary, "");
  }
  const unsafeDomain = renderVpcDownstream(target, { ...basic, gateways: gateway, domainId: "50\nshow version" });
  assert.equal(unsafeDomain.issues[0]?.path, "deployment.domainId");
  assert.equal(unsafeDomain.primary + unsafeDomain.secondary, "");
});

test("Nexus vPC gateway capacity uses the profile SVI limit and reserves the default SVI", () => {
  const fx2 = nxos.devices.find(({ model, version }) => model === "N9K-C9336C-FX2" && version === "10.6(4)M")!;
  for (const [device, limit] of [[target, 509], [fx2, 999]] as const) {
    const ids = Array.from({ length: limit + 1 }, (_, index) => index + 2);
    const vlans = ids.map((id) => `${id},V${id}`).join("\n");
    const gateways = ids.map((id, index) => {
      const subnet = `10.0.${Math.floor(index / 32)}`;
      const base = (index % 32) * 8;
      return `${id},${subnet}.${base + 2}/29,${subnet}.${base + 3}/29,${subnet}.${base + 1}`;
    });
    const withinLimit = renderVpcDownstream(device, { ...empty, vlans, gateways: gateways.slice(0, limit).join("\n") });
    assert.deepEqual(withinLimit.issues, []);
    assert.equal(withinLimit.primary.match(/^ hsrp \d+$/gm)?.length, limit);
    const overflow = renderVpcDownstream(device, { ...empty, vlans, gateways: gateways.join("\n") });
    assert.match(overflow.issues[0]?.message ?? "", new RegExp(`Dòng ${limit + 1}: Tối đa ${limit} SVI`));
    assert.equal(overflow.primary + overflow.secondary, "");
  }
});
