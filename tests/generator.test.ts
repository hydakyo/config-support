import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generate } from "../src/generate.ts";
import { devices } from "../src/catalog.ts";
import type { FgcpFortiLinkInput, FortiGateHaInput, ManagedFortiLinkInput } from "../src/deployment.ts";
import { readDraft, retargetFirmwareDesign, serializeDraft } from "../src/draft.ts";
import { applyFortiEvidence, invalidateFortiPortRead, resetFortiEvidence } from "../src/fortiEvidence.ts";
import { readFortiDiscovery } from "../src/fortiShowParser.ts";
import { planLiveInterfaces, resultWithLiveInterfaces } from "../src/liveInterfaceDesign.ts";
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
  assert.match(result.files[1].text, /FGT-BL-001 v0\.4 · Khuyến nghị cho thiết bị mới/);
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

test("large VLAN designs show a bounded number of overlapping subnet diagnostics", () => {
  const result = generate(project({ vlans: Array.from({ length: 300 }, (_, index) => ({
    name: `users-${index + 1}`, vlanId: String(index + 1), parent: "port10", alias: "", cidr: "192.0.2.12/24",
  })) }));
  const overlaps = result.issues.filter(({ message, severity }) => severity === "warning" && message.includes("chồng lấn"));
  assert.equal(overlaps.length, 26);
  assert.match(overlaps.at(-1)?.message ?? "", /25 cặp đã liệt kê/);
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
  assert.equal(result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text,
    "get system status\nshow system dns\nshow system ntp\n");
  assert.deepEqual(result.baselineItems.filter(({ id }) => id === "ntp" || id === "dns").map(({ status }) => status), ["emit", "emit"]);
});

test("explicit timezone selections emit native FortiOS syntax across supported releases", () => {
  const targets = new Map(devices.filter(({ os }) => os === "FortiOS").map((device) => [device.version, device]));
  assert.equal(targets.size, 6);
  for (const [version, target] of targets) {
    const { vendor, model, build, hardwareRevision } = target;
    const device = { vendor, model, version, build, hardwareRevision, hostname: "lab-time" };
    for (const [value, legacy, iana] of [["utc", "80", '"UTC"'], ["vietnam", "53", '"Asia/Ho_Chi_Minh"']]) {
      const result = generate(project({ device, baseline: { timezone: value } }));
      const cli = result.files.find(({ name }) => name === "01-baseline.cli")?.text ?? "";
      assert.ok(cli.split("\n").includes(`    set timezone ${version === "7.2.13" ? legacy : iana}`), version);
      assert.equal(result.baselineItems.find(({ id }) => id === "timezone")?.status, "emit", version);
    }
    assert.doesNotMatch(file(project({ device, baseline: { timezone: "manual" } }), "01-baseline.cli") ?? "", /set timezone/);
    assert.equal(file(project({ device, baseline: { timezone: 'utc"\nend' } }), "01-baseline.cli"), undefined);
  }
});

test("optional FortiAnalyzer sends to the explicit on-prem collector with TLS identity verification", () => {
  const matches = new Map(devices.filter(({ os }) => os === "FortiOS").map((device) => [device.version, device]));
  for (const [version, catalog] of matches) {
    const { vendor, model, build, hardwareRevision } = catalog;
    const device = { vendor, model, version, build, hardwareRevision, hostname: "lab-fgt" };
    const baseline = { fortianalyzerServer: "192.0.2.50", fortianalyzerSerial: "FAZ-VM0000000777", ntpPrimary: "192.0.2.123" };
    const result = generate(project({ device, baseline }));
    assert.deepEqual(result.issues, [], version);
    const cli = result.files.find(({ name }) => name === "01-baseline.cli")?.text ?? "";
    assert.match(cli, /config system ntp[\s\S]+config log fortianalyzer setting\n    set status enable\n    set server "192\.0\.2\.50"\n    set serial "FAZ-VM0000000777"\n    set certificate-verification enable\n    set access-config disable\n    set reliable enable\n    set upload-option realtime\n    set ssl-min-proto-version TLSv1-2\n    set enc-algorithm high\nend\n/, version);
    assert.doesNotMatch(cli, /preshared-key|source-ip|set forward-traffic|execute log|certificate-verification disable/, version);
    assert.match(result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "",
      /show log fortianalyzer setting\nshow log fortianalyzer filter\n/, version);
    assert.match(result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "",
      /Authorize FortiGate trong đúng ADOM[\s\S]*execute log fortianalyzer test-connectivity/, version);
    assert.equal(result.baselineItems.find(({ id }) => id === "logging")?.status, "emit", version);
  }
});

test("Syslog TLS exports separately after approval and preserves routing and filters", () => {
  const matches = new Map(devices.filter(({ os }) => os === "FortiOS").map((device) => [device.version, device]));
  for (const [version, catalog] of matches) {
    const device = { ...catalog, hostname: "lab-fgt" };
    const baseline = { syslogServer: "192.0.2.50", syslogReviewed: "yes", syslogFormat: "cef" };
    const result = generate(project({ device, baseline }));
    assert.deepEqual(result.issues, [], version);
    assert.match(result.files.find(({ name }) => name === "03-syslog-tls.cli")?.text ?? "",
      /^config log syslogd setting\n    set status enable\n    set server "192\.0\.2\.50"\n    set mode reliable\n    set port 6514\n    set enc-algorithm high\n    set ssl-min-proto-version TLSv1-2\n    set format cef\nend\n$/);
    assert.doesNotMatch(result.files.find(({ name }) => name === "01-baseline.cli")?.text ?? "", /syslogd/);
    assert.match(result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "", /show full-configuration log syslogd setting\nshow full-configuration log syslogd filter/);
    assert.match(result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "", /03-syslog-tls\.cli.*sẵn sàng/);
    assert.equal(result.baselineItems.find(({ id }) => id === "syslog")?.status, "emit");
    const planned = generate(project({ device, baseline: { ...baseline, syslogReviewed: undefined } }));
    assert.equal(planned.previewBlocks.find(({ file }) => file === "03-syslog-tls.cli")?.cli,
      result.files.find(({ name }) => name === "03-syslog-tls.cli")?.text, version);
    assert.ok(!planned.files.some(({ name }) => name === "03-syslog-tls.cli"), version);
  }
  for (const baseline of [
    { syslogServer: "192.0.2.50" },
    { syslogServer: "syslog.lab.example", syslogReviewed: "yes", dnsPrimary: "192.0.2.53" },
    { syslogServer: '192.0.2.50"\nend', syslogReviewed: "yes" },
    { syslogServer: "192.0.2.50", syslogPort: "65536", syslogReviewed: "yes" },
    { syslogServer: "192.0.2.50", syslogFormat: "json\nend", syslogReviewed: "yes" },
  ]) {
    const result = generate(project({ baseline }));
    assert.equal(result.files.find(({ name }) => name === "01-baseline.cli")?.text, baseline.dnsPrimary ? undefined : fixture("hostname-only"));
    assert.ok(result.issues.some(({ path, severity }) => path.startsWith("baseline.syslog") && severity === "error"));
    assert.ok(!result.files.some(({ name }) => name === "03-syslog-tls.cli"));
  }
});

const adminCertFile = "09-admin-https-cert.cli";
const adminCertName = "Lab GUI-01";
const adminCertHosts = "fg-admin.example.test, 192.0.2.77";
const adminCertInput = { adminCertName, adminCertHosts };
const adminCertCli = `config system global\n    set admin-server-cert "${adminCertName}"\nend\n`;

test("FortiGate admin HTTPS certificate is immediately copyable and exports as a separate file after review", () => {
  const profilesByRelease = new Map(devices.filter(({ os }) => os === "FortiOS").map((device) => [device.version, device]));
  for (const [version, catalog] of profilesByRelease) {
    const device = { ...catalog, hostname: "lab-fgt" };
    const input = project({ device, baseline: adminCertInput });
    const planned = generate(input);
    assert.equal(planned.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli, version);
    assert.equal(planned.files.some(({ name }) => name === adminCertFile), false, version);
    const reviewKey = planned.fortiAdminCert?.reviewKey;
    assert.ok(reviewKey, version);
    const reviewed = { ...input, baseline: { ...input.baseline, adminCertReviewed: reviewKey } };
    const result = generate(reviewed);
    assert.equal(result.files.find(({ name }) => name === adminCertFile)?.text, adminCertCli, version);
    assert.equal(file(reviewed, "01-baseline.cli"), file(project({ device }), "01-baseline.cli"), version);
    assert.equal(result.baselineItems.find(({ id }) => id === "certificate")?.status, "emit", version);
    const preflight = result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "";
    assert.match(preflight, /get vpn certificate local details/, version);
    assert.doesNotMatch(preflight, /show (?:full-configuration )?vpn certificate local|set private-key|execute vpn certificate/, version);
    const checklist = result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "";
    assert.match(checklist, /09-admin-https-cert\.cli/, version);
    assert.match(checklist, /fg-admin\.example\.test/, version);
    assert.match(checklist, /192\.0\.2\.77/, version);
  }
});

test("invalid or incomplete management certificate fields withhold only the optional certificate block", () => {
  for (const baseline of [
    { adminCertName },
    { adminCertHosts },
    { ...adminCertInput, adminCertName: 'lab"\nend\nconfig system global' },
    { ...adminCertInput, adminCertName: "a".repeat(36) },
    { ...adminCertInput, adminCertHosts: "https://fg-admin.example.test" },
    { ...adminCertInput, adminCertHosts: "fg-admin.example.test\nend" },
    { ...adminCertInput, adminCertHosts: "192.0.2.256" },
    { ...adminCertInput, adminCertHosts: "fg-admin.example.test, FG-ADMIN.example.test" },
  ]) {
    const result = generate(project({ baseline: { ...baseline, adminCertReviewed: "yes" } }));
    assert.equal(result.files.find(({ name }) => name === "01-baseline.cli")?.text, fixture("hostname-only"));
    assert.equal(result.previewBlocks.some(({ file }) => file === adminCertFile), false);
    assert.equal(result.files.some(({ name }) => name === adminCertFile), false);
    assert.ok(result.issues.some(({ path, severity }) => path.startsWith("baseline.adminCert") && severity === "error"));
    assert.doesNotMatch(result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "", /certificate local details/);
  }
});

test("certificate review is scoped to the design and device and omitted from drafts", () => {
  const input = project({ baseline: adminCertInput });
  const reviewKey = generate(input).fortiAdminCert?.reviewKey;
  assert.ok(reviewKey);
  const reviewed = { ...input, baseline: { ...input.baseline, adminCertReviewed: reviewKey } };
  const serialized = serializeDraft(reviewed);
  assert.doesNotMatch(serialized, /adminCertReviewed/);
  assert.equal(file({ ...input, baseline: { ...adminCertInput, adminCertReviewed: "yes" } }, adminCertFile), undefined);
  const reopened = readDraft(serialized);
  assert.deepEqual(reopened.baseline, adminCertInput);
  const retargeted = retargetFirmwareDesign(reviewed, { ...input.device, version: "7.6.8", build: "3744" });
  assert.deepEqual(retargeted.baseline, adminCertInput);
  for (const unreviewed of [
    reopened,
    retargeted,
    { ...reviewed, device: { ...reviewed.device, hostname: "lab-fgt-02" } },
    { ...reviewed, baseline: { ...reviewed.baseline, adminCertName: "Lab GUI-02" } },
    { ...reviewed, baseline: { ...reviewed.baseline, adminCertHosts: "fg-admin-2.example.test" } },
  ]) {
    const result = generate(unreviewed);
    assert.ok(result.previewBlocks.some(({ file }) => file === adminCertFile));
    assert.equal(result.files.some(({ name }) => name === adminCertFile), false);
  }
});

test("binding then clearing the FortiGate console serial never revives an earlier certificate review", () => {
  const input = project({ baseline: adminCertInput });
  const beforeSerialReview = generate(input).fortiAdminCert?.reviewKey;
  assert.ok(beforeSerialReview);
  const reviewed = { ...input, baseline: { ...input.baseline, adminCertReviewed: beforeSerialReview } };
  assert.equal(file(reviewed, adminCertFile), adminCertCli);

  const hostname = input.device.hostname;
  const discovery = readFortiDiscovery(`${hostname} # show system dhcp server\nconfig system dhcp server\nend\n${hostname} #`,
    { standaloneHost: hostname });
  if (discovery.error !== undefined) assert.fail(discovery.error);
  const sourceSerial = "FG201GTST0000001";
  const identified = applyFortiEvidence(reviewed, { ...discovery, sourceHost: hostname, sourceSerial }, []);
  assert.equal(identified.fortiEvidence?.sourceSerial, sourceSerial);
  assert.equal(identified.baseline.adminCertReviewed, undefined);
  assert.equal(file(identified, adminCertFile), undefined);

  const cleared = resetFortiEvidence(identified, { allowDifferentSource: true });
  assert.equal(cleared.fortiEvidence?.sourceSerial, undefined);
  assert.equal(cleared.baseline.adminCertReviewed, undefined);
  const result = generate(cleared);
  assert.equal(result.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli);
  assert.equal(result.files.some(({ name }) => name === adminCertFile), false);
});

test("Syslog review stays with the same FortiGate while its CLI remains copyable on a new target", () => {
  const input = project({ baseline: { syslogServer: "192.0.2.50", syslogReviewed: "yes" } });
  const hostname = input.device.hostname;
  const discovery = readFortiDiscovery(`${hostname} # show system dhcp server\nconfig system dhcp server\nend\n${hostname} #`,
    { standaloneHost: hostname });
  if (discovery.error !== undefined) assert.fail(discovery.error);
  const sourceSerial = "FG201GTST0000001";
  const identified = applyFortiEvidence(input, { ...discovery, sourceHost: hostname, sourceSerial }, []);
  const reviewed = { ...identified, baseline: { ...identified.baseline, syslogReviewed: "yes" } };
  const syslog = "03-syslog-tls.cli";
  const cli = file(reviewed, syslog);
  assert.ok(cli);
  assert.equal(file(invalidateFortiPortRead(reviewed, sourceSerial, ["interfaces"]), syslog), cli);
  for (const target of [identified, resetFortiEvidence(reviewed, { allowDifferentSource: true })]) {
    assert.equal(target.baseline.syslogReviewed, undefined);
    assert.equal(file(target, syslog), undefined);
    assert.equal(generate(target).previewBlocks.find(({ file }) => file === syslog)?.cli, cli);
  }
});

test("an invalid live Interfaces row leaves the verified certificate file and its checklist available", () => {
  const input = project({ baseline: adminCertInput });
  const reviewKey = generate(input).fortiAdminCert?.reviewKey;
  assert.ok(reviewKey);
  const reviewed = { ...input, baseline: { ...input.baseline, adminCertReviewed: reviewKey } };
  const base = generate(reviewed);
  const live = planLiveInterfaces(reviewed, base, { "fortigate-rows": [
    { key: 0, row: { type: "port", ports: "port99", alias: "Office", cidr: "" } },
  ] });
  const result = resultWithLiveInterfaces(reviewed, base, live);
  assert.ok(result.issues.some(({ path }) => path === "liveFortiRows.1"));
  assert.equal(result.files.find(({ name }) => name === adminCertFile)?.text, adminCertCli);
  const checklist = result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "";
  assert.match(checklist, /Nạp riêng `09-admin-https-cert\.cli`/);
  assert.match(checklist, /đặt lại giá trị `admin-server-cert`/);
});

test("FortiGate HA previews the admin certificate immediately and requires a review for the current Primary and peer", () => {
  const device = { ...project().device, model: "FG-100F", hostname: "lab-a" };
  const deployment: FortiGateHaInput = {
    kind: "fortigate-ha", peerHostname: "lab-b", groupName: "LAB", groupId: "40", sessionPickup: true,
    heartbeat2: "port12", priorityA: "200", heartbeatPriority2: "80", wanPort: "", lanPort: "", haPrepReviewed: true,
  };
  const input = project({ device, deployment, baseline: adminCertInput });
  const pending = generate(input);
  assert.equal(pending.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli);
  assert.equal(pending.fortiAdminCert?.reviewKey, undefined);
  assert.equal(pending.files.some(({ name }) => name === adminCertFile), false);

  const haObservation = {
    primary: "b" as const, serialA: "FG100FTST0000001", serialB: "FG100FTST0000002", hostnameA: "lab-a", hostnameB: "lab-b",
    model: device.model, version: device.version, build: device.build, groupName: "LAB", groupId: "40", sessionPickup: true,
    heartbeat: ["ha1", "port12"] as const,
  };
  const joined = { ...input, deployment: { ...deployment, haObservation } };
  const reviewKey = generate(joined).fortiAdminCert?.reviewKey;
  assert.ok(reviewKey);
  const reviewed = { ...joined, baseline: { ...joined.baseline, adminCertReviewed: reviewKey } };
  const result = generate(reviewed);
  const exported = result.files.find(({ name }) => name === adminCertFile);
  assert.equal(exported?.text, adminCertCli);
  assert.match(exported?.detail ?? "", /Primary.*lab-b/);
  assert.doesNotMatch(file(reviewed, "03-ha-cluster-baseline.cli") ?? "", /admin-server-cert/);
  for (const changedObservation of [
    { ...haObservation, primary: "a" as const },
    { ...haObservation, serialA: "FG100FTST0000003" },
    undefined,
  ]) {
    const changed = generate({ ...reviewed, deployment: { ...deployment, haObservation: changedObservation } });
    assert.equal(changed.files.some(({ name }) => name === adminCertFile), false);
    assert.equal(changed.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli);
  }
});

test("adopted FortiLink still allows review and export of the admin certificate without controller bootstrap", () => {
  const device = { ...project().device, version: "7.6.8", build: "3744", hostname: "lab-direct" };
  const switchId = "S124FTTEST000001";
  const deployment: ManagedFortiLinkInput = {
    kind: "fortilink-managed", switchModel: "FS-124F", switchVersion: "7.6.8", switchBuild: "1164",
    fortigatePort: "x1", switchPort: "port25", switchId, vlans: "", ports: "", switchReviewed: true,
    aggregate: { port: "x1", directApplied: true, hostname: device.hostname, ipv4: "169.254.1.1", mask: "255.255.255.0" },
    observation: { switchId, switchVersion: "7.6.8", switchBuild: "1164" },
  };
  const input = project({ device, deployment, baseline: adminCertInput });
  const planned = generate(input);
  assert.equal(planned.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli);
  const reviewKey = planned.fortiAdminCert?.reviewKey;
  assert.ok(reviewKey);
  const reviewed = { ...input, baseline: { ...input.baseline, adminCertReviewed: reviewKey } };
  const result = generate(reviewed);
  assert.equal(result.files.find(({ name }) => name === adminCertFile)?.text, adminCertCli);
  assert.equal(result.files.some(({ name }) => name === "02-fortilink-controller.cli"), false);
  assert.equal(result.files.some(({ name }) => name === "01-fgt-baseline.cli"), false);
});

test("adopted FGCP FortiLink allows a certificate review only for the verified cluster", () => {
  const device = { ...project().device, model: "FG-1801F", version: "7.6.8", build: "3744", hostname: "lab-ha-a" };
  const deployment: FgcpFortiLinkInput = {
    kind: "fgcp-fortilink", peerHostname: "lab-ha-b", groupName: "LAB-HQ", groupId: "54", sessionPickup: true,
    a: { model: "FS-124F", uplink: "port25", secondaryUplink: "port26", isl: "port27", serial: "S124FTTEST000001", ports: "1-24,access,20" },
    b: { model: "FS-148F-POE", uplink: "port49", secondaryUplink: "port50", isl: "port51", serial: "S148FTTEST000002", ports: "1-36,access,30" },
    vlans: "20,USERS\n30,IOT", quarantineVlan: "quarantine", reviewed: true,
    aggregate: { primary: "b", exactMembers: true, splitApplied: true, ipv4: "169.254.1.1", mask: "255.255.255.0", members: ["port25", "port26"] },
    observation: { primary: "b", switchIdA: "S124FTTEST000001", switchIdB: "S148FTTEST000002", switchVersion: "7.6.8", switchBuild: "1164" },
  };
  const pending = project({ device, deployment, baseline: adminCertInput });
  const result = generate(pending);
  assert.equal(result.previewBlocks.find(({ file }) => file === adminCertFile)?.cli, adminCertCli);
  assert.equal(result.fortiAdminCert?.reviewKey, undefined);
  const haObservation = {
    primary: "b" as const, serialA: "FG181FTLAB000001", serialB: "FG181FTLAB000002", hostnameA: device.hostname, hostnameB: deployment.peerHostname,
    model: device.model, version: device.version, build: device.build, groupId: deployment.groupId, groupName: deployment.groupName, sessionPickup: true,
  };
  const adopted = project({ device, deployment: { ...deployment, haObservation }, baseline: adminCertInput });
  const reviewKey = generate(adopted).fortiAdminCert?.reviewKey;
  assert.ok(reviewKey);
  const output = generate({ ...adopted, baseline: { ...adopted.baseline, adminCertReviewed: reviewKey } });
  const certificate = output.files.find(({ name }) => name === adminCertFile);
  assert.equal(certificate?.text, adminCertCli);
  assert.match(certificate?.detail ?? "", /Primary lab-ha-b/);
  assert.equal(output.files.some(({ name }) => name === "03-ha-cluster-baseline.cli"), false);
});

test("the verified Syslog file follows its own inputs and the availability of its selected DNS configuration", () => {
  const baseline = { idleMinutes: "481", dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "cleartext",
    syslogServer: "192.0.2.50", syslogReviewed: "yes" };
  const syslogFile = "03-syslog-tls.cli";
  const ip = project({ baseline });
  const good = project({ baseline: { ...baseline, idleMinutes: "7" } });
  assert.ok(!file(ip, "01-baseline.cli"));
  assert.match(file(good, "01-baseline.cli") ?? "", /set admintimeout 7/);
  assert.match(file(ip, syslogFile) ?? "", /set server "192\.0\.2\.50"/);
  assert.equal(file(ip, syslogFile), file(good, syslogFile));
  const named = project({ baseline: { ...baseline, syslogServer: "collector.example.test" } });
  assert.ok(!file(named, syslogFile));
  assert.ok(!generate(named).previewBlocks.some(({ file }) => file === syslogFile));
  assert.match(file(project({ baseline: { ...named.baseline, idleMinutes: "7" } }), syslogFile) ?? "", /collector\.example\.test/);
});

test("invalid FortiAnalyzer details and unresolved DNS withhold the requested baseline", () => {
  const serial = "FAZ-VM0000000777";
  for (const baseline of [
    { fortianalyzerServer: "192.0.2.50" },
    { fortianalyzerSerial: serial },
    { fortianalyzerServer: "192.0.2.50", fortianalyzerSerial: "FVM000000000001" },
    { fortianalyzerServer: "192.0.2.50", fortianalyzerSerial: `${serial}"\nend` },
    { fortianalyzerServer: "faz.lab.example\n", fortianalyzerSerial: serial },
    { fortianalyzerServer: "faz.lab.example", fortianalyzerSerial: serial, dnsPrimary: "192.0.2.53" },
  ]) {
    const result = generate(project({ baseline }));
    assert.ok(!result.files.some(({ name }) => name === "01-baseline.cli"));
    assert.ok(result.issues.some(({ path, severity }) => path.startsWith("baseline.fortianalyzer") && severity === "error"));
    assert.ok(result.baselineItems.some(({ id, status }) => id === "logging" && status === "missing"));
  }
  const valid = generate(project({
    baseline: { fortianalyzerServer: "faz.lab.example", fortianalyzerSerial: serial,
      dnsPrimary: "192.0.2.53", dnsSecondary: "192.0.2.54", dnsTransport: "cleartext" },
  }));
  assert.match(valid.files[0].text, /config system dns[\s\S]*config log fortianalyzer setting[\s\S]*set server "faz\.lab\.example"/);
  for (const serial of ["FL0000000007777", "FLG000000007777"]) {
    assert.match(file(project({ baseline: { fortianalyzerServer: "192.0.2.50", fortianalyzerSerial: serial } }), "01-baseline.cli") ?? "",
      /set certificate-verification enable/);
  }
});

test("one NTP source generates valid synchronization commands and preserves the NTP server role", () => {
  const result = generate(project({
    baseline: { ntpPrimary: "192.0.2.123" },
    fortiEvidence: { ntp: { listen: ["fortilink"], clientEgress: [], serverMode: "enable" } },
  }));
  const cli = result.files.find(({ name }) => name === "01-baseline.cli")?.text ?? "";
  assert.match(cli, /config system ntp\n    set type custom\n    set ntpsync enable\n    config ntpserver\n        edit 1\n            set server "192\.0\.2\.123"/);
  assert.doesNotMatch(cli, /server-mode|edit 2|undefined/);
  assert.ok(result.issues.some(({ path, severity }) => path === "baseline.ntpPrimary" && severity === "warning"));
  assert.ok(result.baselineItems.some(({ id, status }) => id === "ntp" && status === "emit"));
});

test("missing, unsafe and duplicate inputs withhold the requested baseline file", () => {
  for (const baseline of [
    { ntpSecondary: "ntp.example.test" },
    { ntpPrimary: "ntp.example.test", ntpSecondary: "NTP.Example.Test" },
    { ntpPrimary: 'ntp.example.test"\nend', ntpSecondary: "192.0.2.123" },
    { ntpPrimary: "192.0.2.123", ntpSecondary: "224.0.0.1" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "dot" },
    { dnsPrimary: "192.0.2.53", dnsTransport: "cleartext" },
    { dnsPrimary: "192.0.2.53", dnsSecondary: "192.0.2.53", dnsTransport: "cleartext" },
  ]) {
    const result = generate(project({ baseline }));
    assert.ok(!result.files.some(({ name }) => name === "01-baseline.cli"));
    assert.ok(result.issues.some(({ severity, section }) => severity === "error" && section === "baseline"));
  }
});

test("NTP by name waits for a requested DNS block, while NTP by IPv4 is independent", () => {
  const dnsPrimary = "192.0.2.53";
  const ntpSecondary = "192.0.2.123";
  const blocked = generate(project({ baseline: { dnsPrimary, ntpPrimary: "ntp.example.test", ntpSecondary } }));
  assert.ok(!blocked.files.some(({ name }) => name === "01-baseline.cli"));
  assert.ok(blocked.issues.some(({ path }) => path === "baseline.ntpPrimary"));
  const independent = generate(project({ baseline: { dnsPrimary, ntpPrimary: "198.51.100.123", ntpSecondary } }));
  assert.ok(!independent.issues.some(({ path }) => path === "baseline.ntpPrimary"));
  assert.ok(!independent.files.some(({ name }) => name === "01-baseline.cli"));
});

test("each catalog FortiOS release renders encrypted system DNS with certificate names", () => {
  const seen = new Set<string>();
  for (const device of devices.filter(({ fortios }) => fortios)) {
    if (seen.has(device.version)) continue;
    seen.add(device.version);
    for (const transport of ["dot", "doh"]) {
      const baseline = { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: transport,
        dnsServerHostnames: "dns-a.example.test dns-b.example.test", ntpPrimary: "time.example.test" };
      const result = generate(project({ device: { ...device, hostname: "lab-fgt-01" }, baseline }));
      assert.deepEqual(result.issues, [], device.version);
      const cli = result.files.find(({ name }) => name === "01-baseline.cli")?.text ?? "";
      assert.ok(cli.includes(`config system dns\n    set primary 192.0.2.53\n    set secondary 198.51.100.53\n    set protocol ${transport}\n    set server-hostname "dns-a.example.test" "dns-b.example.test"\nend\n`), device.version);
      assert.doesNotMatch(cli, /cleartext|config system dns-server|ssl-certificate/);
      assert.ok(cli.indexOf("config system dns\n") < cli.indexOf("config system ntp\n"));
      assert.match(result.files.find(({ name }) => name === "review-checklist.md")?.text ?? "", /diagnose test application dnsproxy 3/);
      assert.match(result.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "", /show full-configuration system dns/);
    }
  }
  assert.deepEqual([...seen].sort(), ["7.2.13", "7.4.12", "7.6.6", "7.6.7", "7.6.8", "8.0.0"]);
});

test("encrypted DNS rejects malformed hostnames and withholds dependent services", () => {
  const baseline = { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "doh", ntpPrimary: "time.example.test" };
  for (const dnsServerHostnames of ["", 'dns.example.test" end', "dns.example.test\n", "https://dns.example.test/dns-query",
    "DNS.example.test dns.example.test", `${"a".repeat(63)}.${"b".repeat(63)}.test`,
    "a.example.test b.example.test c.example.test d.example.test e.example.test"]) {
    const result = generate(project({ baseline: { ...baseline, dnsServerHostnames } }));
    assert.ok(!result.files.some(({ name }) => name === "01-baseline.cli"));
    assert.ok(result.issues.some(({ path }) => path === "baseline.dnsServerHostnames"));
    assert.ok(result.issues.some(({ path }) => path === "baseline.ntpPrimary"));
  }
  const cleartext = generate(project({ baseline: { ...baseline, dnsTransport: "cleartext", dnsServerHostnames: "dns.example.test" } }));
  assert.deepEqual(cleartext.issues, []);
  assert.doesNotMatch(cleartext.files[0].text, /server-hostname/);
});
