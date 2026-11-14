import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generate } from "../src/generate.ts";
import type { AggregateInput, ProjectInput, VlanInput } from "../src/model.ts";
import { parseCidr, validHostname } from "../src/validator.ts";

function project(patch: Partial<ProjectInput> = {}): ProjectInput {
  return {
    device: { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt-01" },
    profile: "standard",
    baseline: {},
    physical: [],
    aggregates: [],
    vlans: [],
    ...patch,
  };
}

const aggregate: AggregateInput = { name: "lag-lab", members: ["port11", "port10"], mode: "", alias: "Lab trunk", cidr: "" };
const vlan: VlanInput = { name: "lab-vlan100", parent: "lag-lab", vlanId: "100", alias: "Lab VLAN", cidr: "198.51.100.1/24" };
const physical = { port: "port9", alias: "Lab uplink", cidr: "192.0.2.1/24" };
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}.cli`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const file = (input: ProjectInput, name: string) => generate(input).files.find((entry) => entry.name === name)?.text;

test("hostname-only: exact baseline and checklist, with no interface, policy or allowaccess", () => {
  const result = generate(project());
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.files.map(({ name }) => name), ["01-baseline.cli", "review-checklist.md", "00-preflight-readonly.txt"]);
  assert.equal(result.files[0].text, fixture("hostname-only"));
  assert.doesNotMatch(result.files[0].text, /config (?:system interface|firewall)|allowaccess/);
  assert.match(result.files[1].text, /build 3704/);
  assert.match(result.files[1].text, /Interfaces được bỏ qua/);
  assert.doesNotMatch(result.files[1].text, /Khi cổng cần dùng đang bị ràng buộc/);
  assert.equal(result.files[2].text, "get system status\n");
  assert.match(result.files[1].text, /FGT-BL-001 v0\.1/);
  assert.doesNotMatch(result.files[0].text, /config system (?:dns|ntp|admin)\n/);
  assert.equal(new Set(result.baselineItems.map(({ code }) => code)).size, result.baselineItems.length);
  assert.ok(result.baselineItems.every(({ criterion, evidence }) => criterion && evidence));
});

test("physical interface: stable IPv4/CIDR conversion", () => {
  assert.equal(file(project({ physical: [physical] }), "02-interfaces.cli"), fixture("physical"));
});

test("preflight uses read-only commands and checks each validated physical port once", () => {
  const input = project({ physical: [physical], aggregates: [aggregate], vlans: [
    vlan, { ...vlan, name: "lab-vlan200", vlanId: "200", parent: physical.port },
  ] });
  const preflight = file(input, "00-preflight-readonly.txt") ?? "";
  const commands = preflight.trimEnd().split("\n");
  const prefix = "diagnose sys cmdb refcnt show system.interface.name ";
  assert.deepEqual(commands.filter((command) => command.startsWith(prefix)).map((command) => command.slice(prefix.length)),
    ["port10", "port11", "port9"]);
  assert.ok(commands.every((command) => command.startsWith("get ") || command.startsWith("show ") || command.startsWith(prefix)));
  assert.doesNotMatch(preflight, /show firewall policy|show system session-helper|show system dhcp server/);
  const invalid = file(project({ physical: [{ ...physical, port: "port9\nconfig system interface" }] }), "00-preflight-readonly.txt");
  assert.equal(invalid, file(project(), "00-preflight-readonly.txt"));
});

test("LACP plus VLAN: aggregate before VLAN, optional IP, deterministic member ordering", () => {
  const input = project({ aggregates: [aggregate], vlans: [vlan] });
  assert.equal(file(input, "02-interfaces.cli"), fixture("lacp-vlan"));
  assert.deepEqual(generate(input).files, generate({
    ...input, aggregates: [{ ...aggregate, members: [...aggregate.members].reverse() }],
  }).files);
});

test("physical VLAN parent does not require a physical edit", () => {
  const cli = file(project({ vlans: [{ ...vlan, parent: "port9", cidr: "" }] }), "02-interfaces.cli");
  assert.match(cli ?? "", /set interface "port9"/);
  assert.doesNotMatch(cli ?? "", /edit "port9"|set ip /);
});

test("physical selection without settings has no CLI side effects", () => {
  const empty = { port: "port9", alias: "", cidr: "" };
  assert.equal(file(project({ physical: [empty] }), "02-interfaces.cli"), undefined);
  const input = project({ physical: [empty], aggregates: [aggregate] });
  assert.doesNotMatch(file(input, "02-interfaces.cli") ?? "", /edit "port9"/);
  assert.match(file(input, "review-checklist.md") ?? "", /không có alias hoặc IP để cấu hình: `port9`/);
});

const badNetworks: [string, Partial<ProjectInput>, string][] = [
  ["unknown port", { physical: [{ ...physical, port: "port99" }] }, "physical.0.port"],
  ["dedicated MGMT", { physical: [{ ...physical, port: "mgmt" }] }, "physical.0.port"],
  ["HA as member", { aggregates: [{ ...aggregate, members: ["ha", "port9"] }] }, "aggregates.0.members"],
  ["unsupported static LAG", { aggregates: [{ ...aggregate, mode: "static" }] }, "aggregates.0.mode"],
  ["duplicate member", { aggregates: [{ ...aggregate, members: ["port10", "port10"] }] }, "aggregates.0.members"],
  ["reused member", { aggregates: [aggregate, { ...aggregate, name: "lag-2", members: ["port10", "port12"] }] }, "aggregates.1.members"],
  ["member with separate IP", { aggregates: [aggregate], physical: [{ ...physical, port: "port10" }] }, "physical.0.port"],
  ["member as VLAN parent", { aggregates: [aggregate], vlans: [{ ...vlan, parent: "port10" }] }, "vlans.0.parent"],
  ["unknown parent", { vlans: [vlan] }, "vlans.0.parent"],
  ["VLAN on HA", { vlans: [{ ...vlan, parent: "ha" }] }, "vlans.0.parent"],
  ["VLAN out of range", { aggregates: [aggregate], vlans: [{ ...vlan, vlanId: "4095" }] }, "vlans.0.vlanId"],
  ["VLAN ID zero", { aggregates: [aggregate], vlans: [{ ...vlan, vlanId: "0" }] }, "vlans.0.vlanId"],
  ["reused tag on parent", { aggregates: [aggregate], vlans: [vlan, { ...vlan, name: "lab-duplicate" }] }, "vlans.1.vlanId"],
  ["case collision", { aggregates: [aggregate], vlans: [{ ...vlan, name: "LAG-LAB" }] }, "vlans.0.name"],
  ["reserved name", { aggregates: [{ ...aggregate, name: "FortiLink" }] }, "aggregates.0.name"],
  ["IP octet out of range", { physical: [{ ...physical, cidr: "192.0.2.256/24" }] }, "physical.0.cidr"],
  ["newline in alias", { physical: [{ ...physical, alias: "Injected\n" }] }, "physical.0.alias"],
  ["unsafe interface name", { aggregates: [{ ...aggregate, name: 'lag"bad' }] }, "aggregates.0.name"],
  ["control character in numeric tag", { aggregates: [aggregate], vlans: [{ ...vlan, vlanId: "100\r" }] }, "vlans.0.vlanId"],
];

for (const [name, patch, path] of badNetworks) {
  test(`invalid network rejected without blocking baseline: ${name}`, () => {
    const result = generate(project(patch));
    assert.ok(result.issues.some((issue) => issue.severity === "error" && issue.path === path));
    assert.deepEqual(result.files.map(({ name }) => name), ["01-baseline.cli", "review-checklist.md", "00-preflight-readonly.txt"]);
    assert.match(result.files[1].text, /Interfaces chưa xuất/);
    assert.equal(result.files[0].text, fixture("hostname-only"));
  });
}

test("unsupported model, firmware, build or vendor never falls back to another renderer", () => {
  const unsupported = [{ model: "FG-400G" }, { version: "7.6.6" }, { build: "3705" }, { vendor: "paloalto" }];
  for (const patch of unsupported) {
    const input = project({ physical: [physical] });
    const result = generate({ ...input, device: { ...input.device, ...patch } });
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.blocks, []);
    assert.equal(result.issues[0].section, "device");
  }
});

test("overlap and possible FortiLink membership warn without blocking CLI", () => {
  const input = project({ physical: [
    { ...physical, port: "port1" }, { ...physical, port: "x3", cidr: "192.0.2.33/27" },
  ] });
  const result = generate(input);
  const warnings = result.issues.filter(({ severity }) => severity === "warning").map(({ message }) => message).join("\n");
  assert.match(warnings, /chồng lấn/);
  assert.match(warnings, /DHCP client/);
  assert.match(warnings, /FortiLink/);
  assert.ok(result.files.some(({ name }) => name === "02-interfaces.cli"));
});

test("X1/X2 block only network export until confirmed, then render separate FortiLink cleanup", () => {
  const input = project({ aggregates: [{ ...aggregate, members: ["x1", "x2"] }] });
  assert.equal(file(input, "02-interfaces.cli"), undefined);
  assert.ok(file(input, "01-baseline.cli"));
  assert.match(file(input, "00-preflight-readonly.txt") ?? "", /show system interface fortilink/);
  const release = { ports: "x1,x2", mode: "release" as const, members: "x1 x2 x3" };
  const complete = { ...input, fortilink: release };
  assert.equal(file(complete, "00-fortilink-cleanup.cli"),
    'config system interface\n    edit "fortilink"\n        unselect member "x1"\n        unselect member "x2"\n    next\nend\n');
  assert.match(file(complete, "02-interfaces.cli") ?? "", /set member "x1" "x2"/);
  const removeAll = { ...input, fortilink: { ...release, members: "x1 x2" } };
  assert.equal(file(removeAll, "00-fortilink-cleanup.cli"), undefined);
  const removeFortiLink = { ...removeAll, fortilink: { ...removeAll.fortilink, mode: "delete" as const,
    targetKey: generate(input).factoryKey, confirmed: true, disableNtp: true } };
  assert.match(file(removeFortiLink, "00-fortilink-cleanup.cli") ?? "",
    /unset interface\n    set server-mode disable[\s\S]*set fortilink disable\s+unset member\s+next\s+delete "fortilink"/);
  assert.ok(file(removeFortiLink, "02-interfaces.cli"));
  assert.doesNotMatch(file({ ...removeFortiLink, fortilink: { ...removeFortiLink.fortilink, disableNtp: false } },
    "00-fortilink-cleanup.cli") ?? "", /config system ntp/);
  assert.equal(file({ ...removeFortiLink, fortilink: { ...removeFortiLink.fortilink, confirmed: false } }, "02-interfaces.cli"), undefined);
  assert.equal(file({ ...removeFortiLink, device: { ...input.device, hostname: "new-target" } }, "00-fortilink-cleanup.cli"), undefined);
  const partial = { ...input, fortilink: { ...release, members: "x1 x3" } };
  assert.equal(file(partial, "00-fortilink-cleanup.cli"),
    'config system interface\n    edit "fortilink"\n        unselect member "x1"\n    next\nend\n');
  const free = { ...input, fortilink: { ...release, mode: "free" as const } };
  assert.equal(file(free, "00-fortilink-cleanup.cli"), undefined);
  assert.ok(file(free, "02-interfaces.cli"));
  for (const members of ["", "x1 x1", "x1\nx2", "x3 x4", "x1 bogus"]) {
    assert.equal(file({ ...input, fortilink: { ...release, members } }, "02-interfaces.cli"), undefined);
  }
  assert.equal(file({ ...complete, aggregates: [{ ...aggregate, members: ["x1", "port10"] }] }, "02-interfaces.cli"), undefined);
});

test("factory cleanup deletes selected objects before releasing only the LAN ports needed by LACP", () => {
  const input = project({ aggregates: [{ ...aggregate, members: ["port3", "port4"] }] });
  const initial = generate(input);
  assert.equal(file(input, "02-interfaces.cli"), undefined);
  assert.ok(file(input, "01-baseline.cli"));
  assert.match(file(input, "00-preflight-readonly.txt") ?? "", /show system dhcp server/);
  const factory = {
    key: initial.factoryKey, confirmed: true, lanMode: "release" as const, lanName: "lan",
    lanMembers: "port3 port4 port5", dhcpIds: "7", policyIds: "41",
    addressNames: "lan", helperIds: "13", clearZtp: false,
  };
  const cli = file({ ...input, factory }, "00-factory-cleanup.cli") ?? "";
  assert.match(cli, /config firewall policy\n    delete 41\nend\n\nconfig system dhcp server\n    delete 7\nend\n\nconfig firewall address\n    delete "lan"\nend\n\nconfig system virtual-switch/);
  assert.match(cli, /edit "lan"\n        config port\n            delete "port3"\n            delete "port4"/);
  assert.doesNotMatch(cli, /delete "port5"|purge/);
  assert.match(cli, /config system session-helper\n    delete 13/);
  assert.match(file({ ...input, factory }, "02-interfaces.cli") ?? "", /set member "port3" "port4"/);
  assert.match(file({ ...input, factory }, "review-checklist.md") ?? "", /00-factory-cleanup.cli[\s\S]*02-interfaces.cli/);
  for (const changes of [{ dhcpIds: "7\nend" }, { addressNames: "all" }, { confirmed: false }, { lanMembers: "port3 port4" }]) {
    assert.equal(file({ ...input, factory: { ...factory, ...changes } }, "00-factory-cleanup.cli"), undefined);
    assert.equal(file({ ...input, factory: { ...factory, ...changes } }, "02-interfaces.cli"), undefined);
  }
  const changedPorts = { ...input, aggregates: [{ ...aggregate, members: ["port3", "port5"] }], factory };
  assert.equal(file(changedPorts, "00-factory-cleanup.cli"), undefined);
  assert.equal(file(changedPorts, "02-interfaces.cli"), undefined);
  const alreadyFree = { ...input, factory: { ...factory, lanMode: "free" as const, dhcpIds: "", policyIds: "", addressNames: "", helperIds: "", confirmed: false } };
  assert.equal(file(alreadyFree, "00-factory-cleanup.cli"), undefined);
  assert.ok(file(alreadyFree, "02-interfaces.cli"));
});

test("factory cleanup can delete a confirmed switch without network config and clear ZTP only for LACP", () => {
  const initial = project();
  const factory = {
    key: generate(initial).factoryKey, confirmed: true, lanMode: "delete" as const, lanName: "internal",
    lanMembers: "port3 port4", dhcpIds: "7", policyIds: "", addressNames: "", helperIds: "", clearZtp: false,
  };
  assert.match(file({ ...initial, factory }, "00-factory-cleanup.cli") ?? "", /config system virtual-switch\n    delete "internal"/);
  assert.equal(file({ ...initial, factory: { ...factory, lanMembers: "" } }, "00-factory-cleanup.cli"), undefined);
  const ztp = project({ aggregates: [{ ...aggregate, members: ["port1", "port2"] }] });
  assert.equal(file(ztp, "02-interfaces.cli"), undefined);
  const complete = { ...ztp, factory: {
    ...factory, key: generate(ztp).factoryKey, lanMode: "check" as const, clearZtp: true, dhcpIds: "",
  } };
  const cli = file(complete, "00-factory-cleanup.cli") ?? "";
  assert.match(cli, /edit "port1"\n        set mode static\n        unset ip/);
  assert.match(cli, /edit "port2"\n        set mode static\n        unset ip/);
  assert.doesNotMatch(cli, /config system virtual-switch|config system dhcp server/);
  assert.ok(file(complete, "02-interfaces.cli"));
});

test("hostname and IPv4 parser reject controls, malformed addresses and unsafe values", () => {
  for (const value of ["", "host\n", "host\r", "host\u2028", "höst", "bad-host-", "a".repeat(25)]) {
    assert.equal(validHostname(value), false, value);
  }
  for (const value of ["192.0.2.1/24\n", "192.000.2.1/24", "192.0.2.0/24", "192.0.2.255/24", "127.0.0.1/24", "224.0.0.1/24", "192.0.2.1/33"]) {
    assert.equal(parseCidr(value), undefined, value);
  }
  assert.equal(parseCidr("192.0.2.0/31")?.mask, "255.255.255.254");
  assert.equal(parseCidr("192.0.2.1/32")?.mask, "255.255.255.255");
});

test("baseline user overrides preserve provenance and reject invalid settings", () => {
  const input = project({ baseline: { idleMinutes: "12", tls: "default" } });
  const result = generate(input);
  assert.match(result.files[0].text, /set admintimeout 12/);
  assert.doesNotMatch(result.files[0].text, /admin-https-ssl-versions/);
  assert.equal(result.baselineItems.find(({ id }) => id === "idleMinutes")?.source, "Người dùng nhập");
  assert.ok(result.issues.some(({ severity, path }) => severity === "warning" && path === "baseline.idleMinutes"));
  for (const baseline of [{ idleMinutes: "481" }, { idleMinutes: "5\n" }, { tls: "tlsv1-0" }, { timezone: "unknown" }]) {
    assert.equal(file(project({ baseline }), "01-baseline.cli"), undefined);
  }
});

test("optional DNS and NTP render only from explicit validated inputs and in dependency order", () => {
  const baseline = {
    dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "cleartext",
    ntpPrimary: "ntp1.example.test", ntpSecondary: "192.0.2.123",
  };
  const result = generate(project({ baseline }));
  assert.deepEqual(result.issues, []);
  assert.equal(result.files[0].text, fixture("hostname-only") + "\n" + fixture("baseline-services"));
  assert.deepEqual(result.baselineItems.filter(({ id }) => id === "ntp" || id === "dns").map(({ status }) => status), ["emit", "emit"]);
});

test("missing, unsafe and duplicate service inputs keep only the valid core baseline", () => {
  for (const baseline of [
    { ntpPrimary: "ntp.example.test" },
    { ntpPrimary: "ntp.example.test", ntpSecondary: "NTP.Example.Test" },
    { ntpPrimary: 'ntp.example.test"\nend', ntpSecondary: "192.0.2.123" },
    { ntpPrimary: "192.0.2.123", ntpSecondary: "224.0.0.1" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "dot" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "192.0.2.53", dnsTransport: "cleartext" },
  ]) {
    const result = generate(project({ baseline }));
    assert.equal(result.files[0].text, fixture("hostname-only"));
    assert.ok(result.issues.some(({ severity, section }) => severity === "error" && section === "baseline"));
  }
});

test("NTP by name waits for a requested DNS block, while NTP by IPv4 is independent", () => {
  const dnsPrimary = "192.0.2.53";
  const ntpSecondary = "192.0.2.123";
  const blocked = generate(project({ baseline: { dnsPrimary, ntpPrimary: "ntp.example.test", ntpSecondary } }));
  assert.equal(blocked.files[0].text, fixture("hostname-only"));
  const independent = generate(project({ baseline: { dnsPrimary, ntpPrimary: "198.51.100.123", ntpSecondary } }));
  assert.match(independent.files[0].text, /config system ntp/);
});
