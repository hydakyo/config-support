import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { fgcpHeartbeatPrepCommands, fgcpHeartbeatPrepMaxLength, readFgcpHeartbeatPrep, type FgcpHeartbeatPrep } from "../src/fgcpHeartbeatPrep.ts";
import { fortios } from "../src/fortios.ts";
import type { DeviceCatalogEntry } from "../src/model.ts";

const version = "7.6.8";
const build = "3744";
const serial = "FG60FTST00000001";
const host = "FortiGate-60F";
const heartbeat = ["internal4", "internal5"] as const;
const siblings = ["internal1", "internal2", "internal3"];
const zeroReferences = "The total reference number is 0";

function model(model: string, hardwareRevision?: string): DeviceCatalogEntry {
  const found = findDevice({ vendor: "fortinet", model, version, build, hardwareRevision });
  assert.ok(found);
  return found;
}

const branch = model("FG-60F");

function system(hostname = host, modelName = "FortiGate-60F") {
  return [
    `${hostname} # get system status`, `Version: ${modelName} v${version},build${build},261022 (GA.M)`,
    `Serial-Number: ${serial}`, `Hostname: ${hostname}`, "Operation Mode: NAT",
    "Current virtual domain: root", "Virtual domain configuration: disable",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Current HA mode: standalone",
  ].join("\n");
}

function entry(name: string, ...commands: string[]) {
  return [`edit "${name}"`, ...commands, "next"].join("\n");
}

function show(hostname: string, table: string, ...entries: string[]) {
  return [`${hostname} # show ${table}`, `config ${table}`, ...entries, "end"].join("\n");
}

function hardwareSwitch(name: string, members: readonly string[], ...settings: string[]) {
  return entry(name, 'set physical-switch "sw0"', ...settings, "config port", ...members.map((port) => entry(port)), "end");
}

function lanInterfaces(name: string, ports: readonly string[], switchType = "hard-switch") {
  return [...ports.map((port) => entry(port, 'set vdom "root"', "set type physical")),
    entry(name, 'set vdom "root"', `set type ${switchType}`, "set ip 192.0.2.1 255.255.255.0")];
}

function lanReference(lan: string, member: string, table: "virtual-switch" | "switch-interface" = "virtual-switch") {
  const field = table === "virtual-switch" ? "port:name" : "member:name";
  return `entry used in table system.${table}:name '${lan}' entry ${field} '${member}' (From 'global')\nThe total reference number is 1`;
}

function referenceCapture(hostname: string, target: string, body: string) {
  return `${hostname} # diagnose sys cmdb refcnt show system.interface.name ${target}\n${body}`;
}

function transcript({ hostname = host, modelName, hardwareStatus, hardware, software, interfaces, dhcp,
  selected = heartbeat, references = Object.fromEntries(heartbeat.map((port) => [port, lanReference("internal", port)])) }: {
  hostname?: string;
  modelName?: string;
  hardwareStatus?: string;
  hardware?: string[];
  software?: string[];
  interfaces?: string[];
  dhcp?: string[];
  selected?: readonly string[];
  references?: Readonly<Record<string, string>>;
} = {}) {
  const ports = [...siblings, ...heartbeat];
  return [
    system(hostname, modelName),
    ...(hardwareStatus ? [`${hostname} # get hardware status\n${hardwareStatus}`] : []),
    show(hostname, "system virtual-switch", ...hardware ?? [hardwareSwitch("internal", ports)]),
    show(hostname, "system switch-interface", ...software ?? []),
    show(hostname, "system interface", ...interfaces ?? lanInterfaces("internal", ports)),
    show(hostname, "system dhcp server", ...dhcp ?? [entry("1", 'set interface "internal"')]),
    ...selected.filter((port) => !/^ha[12]?$/.test(port)).map((port) => referenceCapture(hostname, port, references[port] ?? zeroReferences)),
    `${hostname} #`,
  ].join("\n");
}

function releaseCli({ lan }: FgcpHeartbeatPrep): string {
  return fortios.factoryCleanup({ policies: [], dhcp: [], addresses: [], helpers: [], lan, lanMembers: [], clearZtp: [] });
}

test("desktop FGCP preparation detaches exactly the selected heartbeat ports and keeps LAN services", () => {
  const raw = transcript().replaceAll("\n", "\r\n");
  const output = readFgcpHeartbeatPrep(raw, branch, heartbeat);
  assert.ok(output.checked, output.error);
  assert.equal(output.checked.serial, serial);
  assert.equal(output.checked.hostname, host);
  assert.equal(output.checked.heartbeatRefsChecked, true);
  assert.deepEqual(output.checked.ports, heartbeat);
  assert.deepEqual(output.checked.lan, [{ type: "hardware", name: "internal", remove: ["internal4", "internal5"], deleteSwitch: false }]);
  assert.match(releaseCli(output.checked), /^config system virtual-switch\n\s+edit "internal"\n\s+config port\n\s+delete "internal4"\n\s+delete "internal5"\n\s+end\n\s+next\nend\n$/);
  assert.doesNotMatch(JSON.stringify(output), /dhcp|set ip|192\.0\.2\.1|internal1|internal2|internal3/i);
});

test("software switch and free ports after release retain exact scope", () => {
  const ports = [...siblings, ...heartbeat];
  const software = readFgcpHeartbeatPrep(transcript({
    hardware: [], software: [entry("internal", `set member ${ports.map((port) => `"${port}"`).join(" ")}`)],
    interfaces: lanInterfaces("internal", ports, "switch"),
    references: { internal4: lanReference("internal", "internal4"), internal5: lanReference("internal", "internal5", "switch-interface") },
  }), branch, heartbeat);
  assert.ok(software.checked, software.error);
  const cli = releaseCli(software.checked);
  assert.match(cli, /^config system switch-interface[\s\S]*unselect member "internal4"\n\s+unselect member "internal5"\n/);
  assert.doesNotMatch(cli, /delete|set member|internal1|internal2|internal3/);

  const alreadyFree = readFgcpHeartbeatPrep(transcript({ hardware: [hardwareSwitch("internal", siblings)], references: {} }), branch, heartbeat);
  assert.ok(alreadyFree.checked, alreadyFree.error);
  assert.deepEqual(alreadyFree.checked.lan, []);
});

test("heartbeat refcnt must match the selected port and observed LAN membership", () => {
  const raw = transcript();
  const first = referenceCapture(host, "internal4", lanReference("internal", "internal4"));
  const second = referenceCapture(host, "internal5", lanReference("internal", "internal5"));
  assert.ok(raw.includes(first) && raw.includes(second));
  const invalidCaptures = [
    raw.replace(`${first}\n`, ""),
    raw.replace(`${first}\n${second}`, `${second}\n${first}`),
    raw.replace(/\nFortiGate-60F #$/, ""),
    raw.replace(first, referenceCapture(host, "internal3", lanReference("internal", "internal3"))),
    raw.replace(first, referenceCapture("other-fg", "internal4", lanReference("internal", "internal4"))),
    raw.replace(first, referenceCapture(host, "internal4", lanReference("internal", "internal5"))),
    raw.replace(first, referenceCapture(host, "internal4", lanReference("different-lan", "internal4"))),
    raw.replace(first, referenceCapture(host, "internal4", zeroReferences)),
    raw.replace(first, referenceCapture(host, "internal4", "may used by table system.virtual-switch")),
    transcript({ hardware: [hardwareSwitch("internal", siblings)] }),
    ...[
      "entry used by child table srcintf:name 'internal4' of table firewall.policy:policyid '7' (From VDOM: 'root')",
      "entry used in table system.interface:name 'uplink' entry member:name 'internal4' (From 'global')",
      "entry used in table router.static:seq-num '5' entry device:name 'internal4' (From VDOM: 'root')",
    ].map((extra) => raw.replace(first, first.replace("The total reference number is 1", `${extra}\nThe total reference number is 2`))),
  ];
  for (const [index, input] of invalidCaptures.entries()) {
    assert.ok(readFgcpHeartbeatPrep(input, branch, heartbeat).error, `invalid reference capture ${index + 1}`);
  }
});

test("unsafe heartbeat reuse requires resolution on the source device", () => {
  const raw = transcript();
  const dataPorts = [...siblings, ...heartbeat];
  const interfaces = lanInterfaces("internal", dataPorts);
  const free = [hardwareSwitch("internal", siblings)];
  const physical = raw.match(/edit "internal4"\nset vdom "root"\nset type physical\nnext/)?.[0];
  assert.ok(physical);
  for (const [input, condition] of [
    [transcript({ hardware: [hardwareSwitch("internal", heartbeat)] }), /ít nhất một member/],
    [transcript({ hardware: [hardwareSwitch("custom", dataPorts)] }), /còn thuộc custom/],
    [transcript({ hardware: [hardwareSwitch("internal", dataPorts, "set vlan 20")] }), /còn thuộc internal/],
    [transcript({ hardware: [], interfaces: [...interfaces, entry("fortilink", "set type aggregate", "set fortilink enable", 'set member "internal4"')] }), /còn thuộc FortiLink/],
    [transcript({ hardware: free, interfaces: [...interfaces, entry("vlan20", 'set interface "internal4"', "set vlanid 20")] }), /interface con/],
    [transcript({ dhcp: [entry("2", 'set interface "internal5"')] }), /DHCP server/],
    [raw.replace(physical, physical.replace("set type physical", "set type physical\nset mode dhcp")), /IP tĩnh/],
    [raw.replace(physical, physical.replace("set type physical", "set type physical\nset ip 192.0.2.20 255.255.255.0")), /IP tĩnh/],
    [raw.replace(physical, physical.replace("set type physical", "set type physical\nset dhcp-relay-service enable")), /DHCP relay/],
    [raw.replace(physical, physical.replace("set type physical", "set type physical\nconfig ipv6\nset ip6-address 2001:db8::1/64\nend")), /IP tĩnh/],
    [raw.replace(physical, physical.replace('set vdom "root"', 'set vdom "test"')), /ở root/],
  ] as const) {
    assert.match(readFgcpHeartbeatPrep(input, branch, heartbeat).error ?? "", condition);
  }
});

test("prep requires complete single-node captures with exact identity", () => {
  const raw = transcript();
  for (const input of [
    raw.replace("3744", "3704"),
    raw.replace("(GA.M)", "(Beta)"),
    raw.replace("(GA.M)", ""),
    raw.replace("Current HA mode: standalone", "Current HA mode: a-p, primary"),
    raw.replace("Operation Mode: NAT", "Operation Mode: Transparent"),
    raw.replace("Virtual domain configuration: disable", "Virtual domain configuration: enable"),
    raw.replace(`Serial-Number: ${serial}`, `Serial-Number: ${serial}\nSerial-Number: FG60FTST00000002`),
    raw.replace(`Hostname: ${host}`, "Hostname: lab-fw"),
    raw.replace(`${host} # show system virtual-switch`, "lab-fw # show system virtual-switch"),
    raw.replace(`${host} # show system switch-interface`, `${host} (sales) # show system switch-interface`),
    raw.replace("show system interface", "show system interface | grep -f internal"),
    raw.replace(`${host} # show system switch-interface\nconfig system switch-interface\nend\n`, ""),
    raw.replace("config system virtual-switch", "config system virtual-switch\n--More--"),
    raw.replace("config system dhcp server", "Command fail. Return code -61\nconfig system dhcp server"),
    raw.replace(`${host} # get system status`, "get system status"),
    "x".repeat(fgcpHeartbeatPrepMaxLength + 1),
  ]) {
    assert.ok(readFgcpHeartbeatPrep(input, branch, heartbeat).error);
  }
  for (const ports of [["internal4", "internal4"], ["internal4", "port5"], ["internal4", "internal5\n"], ["internal4", "mgmt"]] as const) {
    assert.match(readFgcpHeartbeatPrep(raw, branch, ports).error ?? "", /hai cổng heartbeat/);
  }
});

test("90G requires the selected hardware revision on the same console", () => {
  const device = model("FG-90G", "Rev2");
  const ports = ["port5", "port6"] as const;
  const hostname = "FortiGate-90G";
  const all = ["port1", "port2", "port3", "port4", ...ports];
  const raw = transcript({ hostname, modelName: hostname,
    hardwareStatus: `Model name: ${hostname}\nHardware Board ID: 003\nHardware Revision: Rev2`,
    hardware: [hardwareSwitch("lan", all)], interfaces: lanInterfaces("lan", all), dhcp: [entry("1", 'set interface "lan"')],
    selected: ports, references: Object.fromEntries(ports.map((port) => [port, lanReference("lan", port)])),
  });
  assert.equal(fgcpHeartbeatPrepCommands(device, ports)[1], "get hardware status");
  const result = readFgcpHeartbeatPrep(raw, device, ports);
  assert.ok(result.checked, result.error);
  assert.equal(result.checked.hardwareRevision, "Rev2");
  assert.deepEqual(result.checked.lan, [{ type: "hardware", name: "lan", remove: ["port5", "port6"], deleteSwitch: false }]);
  assert.ok(readFgcpHeartbeatPrep(raw, model("FG-90G", "Rev1"), ports).error);
  assert.ok(readFgcpHeartbeatPrep(raw.replace("003", "002"), device, ports).error);
});

test("rack models use minimal evidence for two dedicated ports, or check one data heartbeat", () => {
  const dedicated = ["ha1", "ha2"] as const;
  const target = model("FG-100F");
  assert.deepEqual(fgcpHeartbeatPrepCommands(target, dedicated), ["get system status"]);
  const result = readFgcpHeartbeatPrep(system("FortiGate-100F", "FortiGate-100F"), target, dedicated);
  assert.ok(result.checked, result.error);
  assert.deepEqual(result.checked.lan, []);
  const port16 = entry("port16", 'set vdom "root"', "set type physical");
  const mixed = ["ha", "port16"] as const;
  const hostname = "FortiGate-120G";
  const mixedTarget = model("FG-120G");
  assert.deepEqual(fgcpHeartbeatPrepCommands(mixedTarget, mixed), ["get system status", "show system virtual-switch",
    "show system switch-interface", "show system interface", "show system dhcp server",
    "diagnose sys cmdb refcnt show system.interface.name port16"]);
  const mixedResult = readFgcpHeartbeatPrep(transcript({ hostname, modelName: hostname, hardware: [], interfaces: [port16], dhcp: [], selected: mixed }),
    mixedTarget, mixed);
  assert.ok(mixedResult.checked, mixedResult.error);
  assert.deepEqual(mixedResult.checked.ports, mixed);
  assert.deepEqual(mixedResult.checked.lan, []);
  assert.equal(mixedResult.checked.heartbeatRefsChecked, true);
});
