import assert from "node:assert/strict";
import { test } from "node:test";
import { aruba } from "../src/platforms/aruba.ts";
import { vsxDataPorts, vsxProfile } from "../src/vsxCatalog.ts";
import { renderVsxDownstream } from "../src/vsxDownstream.ts";

const target = aruba.devices.find(({ model, version }) => model === "JL624A" && version === "10.16.1060")!;
const basic = { vlans: "20 USERS\n30 VOICE", lags: "" };
const gateway = "20 192.0.2.2/24 192.0.2.3/24 192.0.2.1 02:00:00:20:00:01";

test("VSX pairs share VLAN and multi-chassis LAG configuration while mounting peer-specific ports", () => {
  for (const model of ["JL624A", "JL625A"]) {
    const device = aruba.devices.find((entry) => entry.model === model && entry.version === target.version)!;
    const result = renderVsxDownstream(device, {
      ...basic,
      lags: "10 active 1 - 2 1/1/3, 4 trunk 20 tagged 20, 30\r\n11 passive 51+52 51,52 access 1",
      primaryPorts: "10-11 access 30\r\n45 shutdown",
      secondaryPorts: "12 - 13 trunk 20 untagged 20,30",
    });
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.vlans, [{ id: "1", name: "Mặc định" }, { id: "20", name: "USERS" }, { id: "30", name: "VOICE" }]);
    assert.deepEqual(result.lagIds, new Set(["10", "11"]));
    assert.deepEqual(result.usedPrimaryPorts, new Set(["1/1/1", "1/1/2", "1/1/51", "1/1/52", "1/1/10", "1/1/11", "1/1/45"]));
    assert.deepEqual(result.usedSecondaryPorts, new Set(["1/1/3", "1/1/4", "1/1/51", "1/1/52", "1/1/12", "1/1/13"]));
    for (const cli of [result.primary, result.secondary]) {
      assert.match(cli, /^configure terminal\nvlan 20\n name USERS\n exit\nvlan 30\n name VOICE\n exit\n/);
      assert.match(cli, /interface lag 10 multi-chassis\n no routing\n vlan trunk native 20 tag\n vlan trunk allowed 20,30\n lacp mode active\n no shutdown/);
      assert.match(cli, /interface lag 11 multi-chassis\n no routing\n vlan access 1\n lacp mode passive/);
      assert.match(cli, /\nend\n$/);
      assert.doesNotMatch(cli, /^ *(?:interface 1\/1\/(?:41|49|50)$|interface mgmt|interface lag 256\b|vsx\b|vsx-sync|write|copy|reload|profile)/m);
    }
    assert.match(result.primary, /interface 1\/1\/1\n lag 10[\s\S]*interface 1\/1\/45\n shutdown/);
    assert.doesNotMatch(result.primary, /^interface 1\/1\/(?:3|4|12|13)$/m);
    assert.match(result.secondary, /interface 1\/1\/3\n lag 10[\s\S]*interface 1\/1\/13\n no routing\n vlan trunk native 20\n vlan trunk allowed 20,30/);
    assert.doesNotMatch(result.secondary, /^interface 1\/1\/(?:1|2|10|11|45)$/m);
  }
});

test("VSX rejects reserved, repeated, split, oversized and mixed-media ports without emitting either file", () => {
  const invalid = [
    { lags: "\n256 active 1 2 access 20", path: "lags", line: 2, error: /ISL/ },
    { lags: "10 active 1 49 access 20", path: "lags", line: 1, error: /Secondary.*ISL/ },
    { lags: "10 active 39-42 1-4 access 20", path: "lags", line: 1, error: /Primary.*keepalive/ },
    { lags: "10 active 1-2 2 access 20", path: "lags", line: 1, error: /cùng số lượng/ },
    { lags: "10 active 1-5 6-10 access 20", path: "lags", line: 1, error: /1–4/ },
    { lags: "10 active 1 51 access 20", path: "lags", line: 1, error: /cùng loại media/ },
    { lags: "10 active 1+1/1/1 1-2 access 20", path: "lags", line: 1, error: /bị lặp/ },
    { lags: "10 active 1 2 access 20\n11 active 3 2 access 30", path: "lags", line: 2, error: /Secondary.*đã được chọn/ },
    { lags: "10 active 1 2 access 20\n10 active 3 4 access 30", path: "lags", line: 2, error: /bị trùng/ },
    { lags: "10 active 1 2 trunk 30 untagged 20", path: "lags", line: 1, error: /native VLAN/ },
    { lags: "10 active 1 2 trunk 30 untagged 20,30,30", path: "lags", line: 1, error: /chỉ xuất hiện một lần/ },
    { lags: "10 active 1 2 access 40", path: "lags", line: 1, error: /VLAN có trong thiết kế/ },
    { lags: "10 active 1 2 access 20", primaryPorts: "1/1/1-2 access 20", path: "primaryPorts", line: 1, error: /trong LACP/ },
    { secondaryPorts: "\n40-42 shutdown", path: "secondaryPorts", line: 2, error: /keepalive/ },
    { primaryPorts: "1/1/48-51 access 20", path: "primaryPorts", line: 1, error: /ISL/ },
    { primaryPorts: "mgmt shutdown", path: "primaryPorts", line: 1, error: /cổng hoặc dải/ },
    { secondaryPorts: "1/1/51:1 access 20", path: "secondaryPorts", line: 1, error: /cổng hoặc dải/ },
    { secondaryPorts: "1/1/51\rshutdown", path: "secondaryPorts", line: 1, error: /ký tự ASCII/ },
    { vlans: "4041 RESERVED", path: "vlans", line: 1, error: /2–4040/ },
    { vlans: "\n20 USERS\n30 users", path: "vlans", line: 3, error: /bị trùng/ },
    { vlans: "20 USERS ; shutdown", path: "vlans", line: 1, error: /ký tự ASCII/ },
  ];
  for (const { path, line, error, ...patch } of invalid) {
    const result = renderVsxDownstream(target, { ...basic, ...patch });
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${path}` && issue.line === line &&
      issue.severity === "error" && error.test(issue.message)), JSON.stringify({ path, patch, issues: result.issues }));
    assert.equal(result.primary, "");
    assert.equal(result.secondary, "");
  }
});

test("VSX counts the ISL against total LAG capacity and leaves untouched peers without CLI", () => {
  const ports = Array.from({ length: 56 }, (_, index) => index + 1).filter((port) => ![41, 49, 50].includes(port));
  assert.equal(ports.length, vsxProfile(target)?.maxDownstreamLags);
  const lags = ports.map((port, index) => `${index + 1} active ${port} ${port} access 1`).join("\n");
  const full = renderVsxDownstream(target, { vlans: "", lags });
  assert.deepEqual(full.issues, []);
  assert.equal(full.lagIds.size, vsxProfile(target)?.maxDownstreamLags);
  const unused = renderVsxDownstream(target, { vlans: "", lags: "" });
  assert.equal(unused.primary, "");
  assert.equal(unused.secondary, "");
  const one = renderVsxDownstream(target, { vlans: "", lags: "", primaryPorts: "1 shutdown" });
  assert.equal(one.primary, "configure terminal\ninterface 1/1/1\n shutdown\n exit\nend\n");
  assert.equal(one.secondary, "");
  for (const device of [
    { ...target, model: "JL724A" },
    { ...target, version: "10.16.1061" },
    { ...target, build: "dev" },
  ]) {
    const result = renderVsxDownstream(device, basic);
    assert.equal(result.issues[0]?.path, "deployment.kind");
    assert.equal(result.primary, "");
    assert.equal(result.secondary, "");
  }
});

test("CX 8100 VSX reserves one LAG for ISL and counts the default VLAN toward capacity", () => {
  const device = aruba.devices.find(({ model }) => model === "R9W96A")!;
  const settings = { ...basic, keepaliveMode: "management" as const };
  const ports = vsxDataPorts(device, settings, 0);
  assert.equal(ports.length, 50);
  const lags = ports.map(({ name }, index) => `${index + 1} active ${name} ${name} access 1`);
  const within = renderVsxDownstream(device, { ...settings, lags: lags.slice(0, 49).join("\n") });
  assert.deepEqual(within.issues, []);
  const extraLag = renderVsxDownstream(device, { ...settings, lags: lags.join("\n") });
  assert.match(extraLag.issues[0]?.message, /Tối đa 49 nhóm/);
  assert.equal(extraLag.primary, "");
  const tooManyVlans = Array.from({ length: 1024 }, (_, index) => `${index + 2} VLAN_${index + 2}`).join("\n");
  const extraVlan = renderVsxDownstream(device, { ...settings, vlans: tooManyVlans });
  assert.match(extraVlan.issues[0]?.message, /1024 VLAN tính cả VLAN 1/);
  assert.equal(extraVlan.secondary, "");
});

test("VSX Active Gateway uses different local addresses and the same explicit virtual IP and MAC", () => {
  const result = renderVsxDownstream(target, {
    ...basic, activeGateways: `${gateway}\n30 198.51.100.2/24 198.51.100.3/24 198.51.100.1 02:00:00:20:00:01`,
    systemMac: "02:11:22:33:44:55", keepalivePrimary: "192.0.2.16/31",
  });
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].severity, "warning");
  assert.equal(result.issues[0].line, 1);
  for (const [cli, local] of [[result.primary, 2], [result.secondary, 3]]) {
    assert.match(String(cli), new RegExp(`interface vlan 20\\n ip address 192\\.0\\.2\\.${local}/24\\n active-gateway ip 192\\.0\\.2\\.1 mac 02:00:00:20:00:01\\n no shutdown`));
    assert.match(String(cli), new RegExp(`interface vlan 30\\n ip address 198\\.51\\.100\\.${local}/24\\n active-gateway ip 198\\.51\\.100\\.1 mac 02:00:00:20:00:01`));
    assert.doesNotMatch(String(cli), /vsx-sync|active-forwarding|vrrp/);
  }
});

test("VSX Active Gateway validates declared VLANs, host address boundaries, subnet collisions and MAC limits", () => {
  const invalid = [
    [gateway.replace(/^20 /, "1 "), /VLAN đã khai báo/],
    [gateway.replace(/^20 /, "40 "), /VLAN đã khai báo/],
    [gateway.replace("192.0.2.3/24", "192.0.2.2/24"), /ba địa chỉ host khác nhau/],
    [gateway.replace("192.0.2.3/24", "192.0.2.3/25"), /cùng subnet/],
    [gateway.replace("192.0.2.3/24", "192.0.2.0/24"), /địa chỉ host/],
    [gateway.replace("192.0.2.1 ", "192.0.2.255 "), /địa chỉ host/],
    [gateway.replace("192.0.2.1 ", "198.51.100.1 "), /cùng subnet/],
    [gateway.replaceAll("/24", "/30"), /\/29/],
    [gateway.replace("02:00:00:20:00:01", "00:11:22:33:44:55"), /quản trị cục bộ/],
    [gateway.replace("02:00:00:20:00:01", "02:11:22:33:44:55"), /khác system MAC/],
    [`${gateway}\n${gateway}`, /một dòng/],
    [`${gateway}\n30 192.0.2.130/25 192.0.2.131/25 192.0.2.129 02:00:00:30:00:01`, /chồng lấn VLAN 20/],
  ] as const;
  for (const [activeGateways, message] of invalid) {
    const result = renderVsxDownstream(target, { ...basic, activeGateways, systemMac: "02:11:22:33:44:55" });
    assert.match(result.issues.find(({ path }) => path === "deployment.activeGateways")?.message ?? "", message);
    assert.equal(result.primary, "");
    assert.equal(result.secondary, "");
  }
  const vlans = Array.from({ length: 17 }, (_, index) => `${index + 2} VLAN_${index}`).join("\n");
  const gateways = Array.from({ length: 17 }, (_, index) => {
    const macId = index.toString(16).padStart(2, "0");
    return `${index + 2} 10.0.${index}.2/24 10.0.${index}.3/24 10.0.${index}.1 02:00:00:00:00:${macId}`;
  });
  const maximum = renderVsxDownstream(target, { vlans, lags: "", activeGateways: gateways.slice(0, 16).join("\n") });
  assert.deepEqual(maximum.issues, []);
  const overflow = renderVsxDownstream(target, { vlans, lags: "", activeGateways: gateways.join("\n") });
  assert.match(overflow.issues[0]?.message ?? "", /Dòng 17: Tối đa 16 MAC/);
  assert.equal(overflow.primary, "");
  assert.equal(overflow.secondary, "");
});
