import assert from "node:assert/strict";
import { test } from "node:test";
import { readFortiDiscovery } from "../src/fortiShowParser.ts";
import { clearFactoryDiscovery, factoryForTarget } from "../src/factory.ts";
import { generate } from "../src/generate.ts";
import type { FactoryCleanupInput, ProjectInput } from "../src/model.ts";

test("pasted FortiGate output captures only top-level LAN, FortiLink and DHCP metadata", () => {
  const output = `lab-fgt # show system virtual-switch
config system virtual-switch
    edit "lan"
        set physical-switch "sw0"
        config port
            edit "port3"
            next
            edit "port5"
            next
        end
    next
end
lab-fgt # show system switch-interface
config system switch-interface
    edit "internal"
        set member internal1 "internal2"
    next
end
lab-fgt # show system interface fortilink
config system interface
    edit "fortilink"
        set fortilink enable
        set type aggregate
        set member "x1" "x2" "x3"
    next
end
lab-fgt # show system dhcp server
config system dhcp server
    edit 7
        set interface "lan"
        config ip-range
            edit 99
                set start-ip 192.0.2.2
            next
        end
    next
    edit 13
        set interface "Office LAN"
    next
end
lab-fgt #`;
  assert.deepEqual(readFortiDiscovery(output.replaceAll("\n", "\r\n")), {
    switches: [
      { type: "hardware", name: "lan", members: ["port3", "port5"] },
      { type: "software", name: "internal", members: ["internal1", "internal2"] },
    ],
    fortilink: ["x1", "x2", "x3"], dhcp: [{ id: "7", interface: "lan" }, { id: "13", interface: "Office LAN" }],
    hasHardwareLanOutput: true, hasSoftwareLanOutput: true,
    hasHardwareLanTable: true, hasSoftwareLanTable: true, hasBothLanTables: true, hasLanTable: true,
    fortilinkObject: { members: ["x1", "x2", "x3"], active: true }, hasBoundedFortilinkObject: true, hasDhcpTable: true, interfaceObjects: ["fortilink"],
    physicalInterfaces: [{ name: "fortilink", mode: "other" }],
    sourceHost: "lab-fgt",
  });
});

test("pasted FortiGate output rejects incomplete, repeated, or unsafe structure and ignores quoted command text", () => {
  const config = 'config system interface\n edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "x1" "x2"\n next\nend';
  for (const input of [config.slice(0, -3), `${config}\n${config}`, config.replace('"x2"', '"x1"'),
    config.replace('"x2"', '"x2;"'), config.replace(' next', ' unselect member x2\n next'), `${config}\n--More--`, `${config}\n\x1b[1;0H`, "x".repeat(200001)]) {
    assert.ok(readFortiDiscovery(input).error, input.slice(-150));
  }
  const quoted = 'config system interface\n edit "port1"\n set description "test\\\"\nnext\nend\n' + config.replaceAll('"', '\\"') + '\n"\n next\nend';
  assert.deepEqual(readFortiDiscovery(quoted), {
    switches: [], fortilink: undefined, dhcp: [], interfaceObjects: ["port1"], partialPhysicalInterfaces: [{ name: "port1" }],
  });
  assert.equal(readFortiDiscovery(config.replace(' set type aggregate', ' set vdom "other"\n set type aggregate')).fortilinkObject, undefined);
  assert.equal(readFortiDiscovery(config.replace('fortilink enable', 'fortilink disable')).fortilink, undefined);
  assert.deepEqual(readFortiDiscovery(config.replace('fortilink enable', 'fortilink disable')).fortilinkObject,
    { members: ["x1", "x2"], active: false });
  assert.equal(readFortiDiscovery(config.replace(' set type aggregate', ' set vdom "other"\n set type aggregate')).fortilink, undefined);
  assert.match(readFortiDiscovery(config + '\nconfig system switch-interface\n edit lan\n set member "x1" "port5"\n next\nend').error ?? '', /trùng/);
});

test("partial and failed FortiGate show results provide no complete-table evidence", () => {
  const targetedDhcp = 'FGT (root) # show system dhcp server 7\nconfig system dhcp server\n edit 7\n set interface "lan"\n next\nend';
  assert.deepEqual(readFortiDiscovery(targetedDhcp).dhcp, [{ id: "7", interface: "lan" }]);
  assert.equal(readFortiDiscovery(targetedDhcp).hasDhcpTable, undefined);
  assert.ok(readFortiDiscovery(targetedDhcp.replace("server 7", "server 8")).error);
  assert.equal(readFortiDiscovery(targetedDhcp.replace("server 7", "server")).hasDhcpTable, true);
  const hardware = 'config system virtual-switch\n edit "lan"\n config port\n edit "port1"\n next\n end\n next\nend';
  const targetedHardware = readFortiDiscovery(`FGT # show system virtual-switch lan\n${hardware}`);
  assert.equal(targetedHardware.hasHardwareLanTable, undefined);
  assert.equal(targetedHardware.hasHardwareLanOutput, true);
  assert.deepEqual(targetedHardware.switches, []);
  assert.deepEqual(targetedHardware.otherMembership, [{ source: "hardware", name: "lan", members: ["port1"] }]);
  assert.equal(readFortiDiscovery(hardware).hasHardwareLanTable, true);
  assert.equal(readFortiDiscovery(`FGT # show system virtual-switch | grep -f lan\n${hardware}`).hasLanTable, undefined);
  assert.equal(readFortiDiscovery("# show system switch-interface\nconfig system switch-interface\nend").hasSoftwareLanTable, true);
  for (const invalid of [
    'config system dhcp server\n edit 7\n set status enable\n next\nend',
    'config system dhcp server\n edit -7\n set interface "lan"\n next\nend',
    'config system dhcp server\n edit 7\n set interface lan\n next\n edit 7\n set interface mgmt\n next\nend',
    `${hardware}\nFGT # show system dhcp server\nCommand fail. Return code -61`,
    `${hardware}\nFGT # show system dhcp server\nentry is not found in table`,
    `${hardware}\nFGT # show system dhcp server\ncommand parse error before 'server'`,
    'config system dhcp server\nwhatever\nend',
  ]) assert.ok(readFortiDiscovery(invalid).error, invalid);
  assert.deepEqual(readFortiDiscovery('FGT # show system dhcp server\nconfig system dhcp server\nend').dhcp, []);
  assert.equal(readFortiDiscovery('FGT # show system dhcp server\nconfig system dhcp server\nend').hasDhcpTable, true);
});

test("FortiGate NTP discovery retains top-level listeners and client egress without storing server secrets", () => {
  const ntp = `FGT # show full-configuration system ntp
config system ntp
    set server-mode disable
    set interface "fortilink" "Office LAN"
    set key "synthetic-test-value"
    config ntpserver
        edit 1
            set server ntp.lab.invalid
            set interface "port2"
        next
        edit 2
            set interface "fortilink"
        next
        edit 3
            set interface ""
        next
    end
end`;
  const result = readFortiDiscovery(ntp);
  assert.deepEqual(result.ntp, { listen: ["fortilink", "Office LAN"], clientEgress: ["port2", "fortilink"], serverMode: "disable" });
  assert.doesNotMatch(JSON.stringify(result), /synthetic-test-value|ntp\.lab\.invalid/);
  assert.deepEqual(readFortiDiscovery('config system ntp\nend').ntp, { listen: [], clientEgress: [] });
  assert.deepEqual(readFortiDiscovery('config system ntp\n set server-mode disable\n set interface ""\nend').ntp,
    { listen: [], clientEgress: [], serverMode: "disable" });
  assert.equal(readFortiDiscovery('config system dhcp server\nend').ntp, undefined);
  assert.match(readFortiDiscovery(ntp.replace("system ntp\n", "system ntp | grep -f server-mode\n")).error ?? '', /toàn bộ/);
  assert.ok(readFortiDiscovery(ntp.replace('set server-mode disable', 'set server-mode enabled')).error);
});

test("FortiGate discovery classifies default switches and incompatible membership by actual shape", () => {
  const result = readFortiDiscovery(`config system virtual-switch
    edit "lan"
        set vlan 0
        config port
            edit "port3"
            next
        end
    next
    edit "Tagged LAN"
        set vlan 90
        config port
            edit "port4"
            next
        end
    next
end
config system switch-interface
    edit "internal"
        set vdom "root"
        set type hub
        set member "port5"
    next
    edit "transit"
        set vdom "Other VDOM"
        set member "port6"  "port7"
    next
end
FGT # show system interface
config system interface
    edit "port8"
        set type physical
        set fortilink disable
        set member ""
    next
    edit "port9"
        set type physical
        set fortilink enable
    next
    edit "other aggregate"
        set type aggregate
        set member "port10" "port11"
        set description "synthetic unrelated test text"
    next
    edit "failover"
        set type redundant
        set member "port12"
    next
end`);
  assert.deepEqual(result.switches, [{ type: "hardware", name: "lan", members: ["port3"] }]);
  assert.deepEqual(result.otherMembership, [
    { source: "hardware", name: "Tagged LAN", members: ["port4"] },
    { source: "software", name: "internal", members: ["port5"] },
    { source: "software", name: "transit", members: ["port6", "port7"] },
    { source: "interface", name: "port9", members: ["port9"] },
    { source: "interface", name: "other aggregate", members: ["port10", "port11"] },
    { source: "interface", name: "failover", members: ["port12"] },
  ]);
  assert.ok(result.hasFullInterfaceTable);
  assert.deepEqual(result.interfaceObjects, ["port8", "port9", "other aggregate", "failover"]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic unrelated test text/);
  for (const stanza of ['set vlan 90', 'set vdom "Other"']) {
    const tagged = `config system virtual-switch\n edit "lan"\n ${stanza}\n config port\n edit "port3"\n next\n end\n next\nend`;
    assert.deepEqual(readFortiDiscovery(tagged).switches, []);
    assert.deepEqual(readFortiDiscovery(tagged).otherMembership, [{ source: "hardware", name: "lan", members: ["port3"] }]);
  }
  const managed = 'config system virtual-switch\n edit "lan"\n config port\n edit "port3"\n next\n end\n next\nend\n' +
    'config system interface\n edit "lan"\n set type hard-switch\n set fortilink enable\n next\nend';
  assert.deepEqual(readFortiDiscovery(managed).switches, []);
  assert.ok(readFortiDiscovery(managed).otherMembership?.some(({ source, members }) => source === "hardware" && members.includes("port3")));
  assert.deepEqual(readFortiDiscovery(managed.slice(managed.indexOf('config system interface'))).nonDefaultInterfaces, ["lan"]);
  assert.deepEqual(readFortiDiscovery('config system interface\n edit "internal"\n set vdom dev\n next\nend').nonDefaultInterfaces, ["internal"]);
});

test("FortiGate interface reads distinguish targeted refresh from partial pipe output", () => {
  const single = 'config system interface\n edit "fortilink"\n set type aggregate\n set fortilink enable\n set member "x1"\n next\nend';
  assert.equal(readFortiDiscovery(single).hasFullInterfaceTable, undefined);
  const targeted = readFortiDiscovery(`FGT # show system interface fortilink\n${single}`);
  assert.deepEqual(targeted.interfaceObjects, ["fortilink"]);
  assert.equal(targeted.hasFullInterfaceTable, undefined);
  assert.ok(readFortiDiscovery(`FGT # show system interface wan1\n${single}`).error);
  assert.ok(readFortiDiscovery('FGT # show system interface fortilink\nconfig system interface\nend').error);
  assert.ok(readFortiDiscovery(`FGT # show system interface fortilink extra\n${single}`).error);
  assert.deepEqual(readFortiDiscovery(`FGT # show system interface "Guest VLAN"\n${single.replace('"fortilink"', '"Guest VLAN"')}`).interfaceObjects,
    ["Guest VLAN"]);
  const filtered = readFortiDiscovery(`FGT # show system interface | grep -f x1\n${single}`);
  assert.equal(filtered.interfaceObjects, undefined);
  assert.equal(filtered.fortilinkObject, undefined);
  assert.deepEqual(filtered.otherMembership, [{ source: "interface", name: "fortilink", members: ["x1"] }]);
  assert.equal(readFortiDiscovery(`FGT # show system interface\n${single}`).hasFullInterfaceTable, true);
  assert.ok(readFortiDiscovery(single.replace(' set member "x1"\n', '')).error);
});

test("FortiGate console evidence preserves matching host identity and rejects known other VDOMs", () => {
  const dhcp = 'config system dhcp server\n edit 31\n set interface fortilink\n next\nend';
  const ntp = 'config system ntp\n set server-mode disable\nend';
  const result = readFortiDiscovery(`FGT-01 (root) # show system dhcp server\n${dhcp}\nfgt-01 (global) # show system ntp\n${ntp}`);
  assert.equal(result.sourceHost, "FGT-01");
  assert.equal(result.hasDhcpTable, true);
  assert.ok(result.ntp);
  assert.equal(readFortiDiscovery(`FGT (ntp) # show full-configuration\n${ntp}`).sourceHost, "FGT");
  assert.equal(readFortiDiscovery(`FGT(root) (ntp) # show\n${ntp}`).sourceHost, "FGT");
  assert.equal(readFortiDiscovery(`FGT (global) $ show system ntp\n${ntp}`).sourceHost, "FGT");
  assert.match(readFortiDiscovery(`FGT (interface) # show system ntp\n${ntp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT (ntp) # show system ntp\n${ntp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT (global) # show system dhcp server\n${dhcp}`).error ?? '', /VDOM root/);
  assert.equal(readFortiDiscovery(`(root) # show system ntp\n${ntp}`).sourceHost, undefined);
  assert.equal(readFortiDiscovery(ntp).sourceHost, undefined);
  assert.match(readFortiDiscovery(`FGT-01 # show system dhcp server\n${dhcp}\nFGT-02 # show system ntp\n${ntp}`).error ?? '', /nhiều hostname/);
  for (const context of ["tenant", "vdom DEV", "VDOM: Network Lab", "vdom=other", "vdom"])
    assert.match(readFortiDiscovery(`FGT (${context}) # show system ntp\n${ntp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT (tenant) # show system dhcp server\n${dhcp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT(tenant) # show system dhcp server\n${dhcp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT(tenant) (ntp) # show\n${ntp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`FGT # config vdom\nFGT (vdom) # edit DEV\nFGT (DEV) # show system dhcp server\n${dhcp}`).error ?? '', /VDOM root/);
  assert.match(readFortiDiscovery(`config vdom\n edit "DEV"\n${dhcp}\n next\nend`).error ?? '', /VDOM root/);
  assert.equal(readFortiDiscovery(`FGT (vdom: root) # show system dhcp server\n${dhcp}`).hasDhcpTable, true);
});

test("unrecognized console commands cannot make snippets count as whole tables or exact entries", () => {
  const dhcp = 'config system dhcp server\n edit 31\n set interface fortilink\n next\nend';
  const interfaces = 'config system interface\n edit "fortilink"\n set type aggregate\n set fortilink enable\n set member "x1"\n next\nend';
  for (const cmd of ["sh sys dhcp server 31", "sh sys dhcp server | grep -f fortilink", "show sys dhcp serv 31", "get system dhcp server", "config system dhcp server"]) {
    const result = readFortiDiscovery(`FGT # ${cmd}\n${dhcp}`);
    assert.ok(result.error, cmd);
    assert.equal(result.hasDhcpTable, undefined, cmd);
  }
  assert.ok(readFortiDiscovery(`sh sys dhcp server 31\n${dhcp}`).error);
  assert.ok(readFortiDiscovery(`FGT $ sh sys dhcp server 31\n${dhcp}`).error);
  assert.ok(readFortiDiscovery(`FGT # sh sys int fortilink\n${interfaces}`).error);
  const filtered = readFortiDiscovery(`FGT # show system dhcp server|grep -f fortilink\n${dhcp}`);
  assert.equal(filtered.sourceHost, "FGT");
  assert.equal(filtered.hasDhcpTable, undefined);
  assert.deepEqual(filtered.dhcp, [{ id: "31", interface: "fortilink" }]);
});

test("FortiGate interface discovery retains positive parent dependencies only from direct logical bindings", () => {
  const input = `config system interface
    edit "port1"
        set type physical
        set interface ""
    next
    edit "port2"
        set type physical
        set interface "port3"
    next
    edit "Guest VLAN"
        set vdom "root"
        set interface "lan"
        set vlanid 20
    next
    edit "NTP tunnel"
        set type tunnel
        set interface "fortilink"
        config ipv6
            set interface "nested-ignore"
        end
    next
    edit "uplink.30"
        set type vlan
        set interface "wan1"
        set vlanid 30
    next
end`;
  const result = readFortiDiscovery(input);
  assert.deepEqual(result.interfaceParents, [
    { name: "Guest VLAN", parent: "lan" },
    { name: "NTP tunnel", parent: "fortilink" },
    { name: "uplink.30", parent: "wan1" },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /nested-ignore/);
  const filtered = readFortiDiscovery(`FGT # show system interface|grep -f fortilink\n${input}`);
  assert.deepEqual(filtered.interfaceParents, result.interfaceParents);
  assert.equal(filtered.interfaceObjects, undefined);
  assert.ok(readFortiDiscovery(input.replace('set interface "lan"', 'set interface "lan" "internal"')).error);
  assert.ok(readFortiDiscovery(input.replace('set interface "lan"', 'set interface "lan"\n        set interface "internal"')).error);
});

test("changing targets clears imported factory evidence and preserves manually entered DHCP IDs", () => {
  const input = { key: "old", confirmed: true, lanMode: "release" as const, lanName: "lan", lanMembers: "port3 port4",
    clearZtp: false, policyIds: "", addressNames: "", dhcpIds: "7 8", helperIds: "", fromShowDhcp: ["7"],
    observedLan: [{ type: "hardware" as const, name: "lan" as const, members: ["port3", "port4"] }] };
  assert.equal(factoryForTarget(input, "old"), input);
  const updated = factoryForTarget(input, "new");
  assert.equal(updated?.confirmed, false);
  assert.equal(updated?.lanMode, "check");
  assert.equal(updated?.lanMembers, "");
  assert.equal(updated?.dhcpIds, "8");
  const emptyDhcp = readFortiDiscovery("config system dhcp server\nend");
  assert.deepEqual(emptyDhcp.dhcp, []);
  const refreshed = clearFactoryDiscovery(input, { lan: Boolean(emptyDhcp.hasBothLanTables), dhcp: Boolean(emptyDhcp.hasDhcpTable) });
  assert.deepEqual(refreshed?.observedLan, input.observedLan);
  assert.equal(refreshed?.dhcpIds, "8");
  assert.equal(refreshed?.confirmed, false);
});

test("multi-switch LAN cleanup releases both selected ports and blocks unresolved or stale observations", () => {
  const project: ProjectInput = { device: { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt" },
    profile: "standard", baseline: {}, physical: [], vlans: [], aggregates: [{ name: "lag-lab", members: ["port3", "port4"],
      mode: "active", alias: "", cidr: "" }] };
  const factory: FactoryCleanupInput = { key: generate(project).factoryKey, confirmed: true, lanMode: "observed", lanName: "lan", lanMembers: "",
    clearZtp: false, policyIds: "", addressNames: "", dhcpIds: "7", helperIds: "", observedLan: [
      { type: "hardware", name: "lan", members: ["port3", "port5"] },
      { type: "software", name: "internal", members: ["port4", "port6"] },
    ] };
  const result = generate({ ...project, factory });
  const cleanup = result.files.find(({ name }) => name === "00-factory-cleanup.cli")?.text ?? "";
  assert.match(cleanup, /delete 7[\s\S]*delete "port3"[\s\S]*unselect member "port4"/);
  assert.doesNotMatch(cleanup, /port[56]|delete "(?:lan|internal)"/);
  assert.ok(result.files.some(({ name }) => name === "02-interfaces.cli"));
  for (const patch of [{ confirmed: false }, { key: "other" }, { lanMode: "free" as const },
    { lanMode: "free" as const, observedLan: undefined, unresolvedLan: true },
    { observedLan: [factory.observedLan![0], { ...factory.observedLan![1], members: ["port4"] }] },
    { observedLan: [factory.observedLan![0], { ...factory.observedLan![1], members: ["port4", "port5"] }] }]) {
    assert.ok(generate({ ...project, factory: { ...factory, ...patch } }).files.every(({ name }) =>
      name !== "00-factory-cleanup.cli" && name !== "02-interfaces.cli"));
  }
});
test("reads named session helpers by ID, protocol and port from a top-level FortiGate console", () => {
  const body = [
    "config system session-helper", "edit 24", "set name sip", "set protocol 17", "set port 5060", "next",
    "edit 2", "set name h323", "set protocol 6", "set port 1720", "next",
    "edit 12", "set name sip", "set port 5064", "next", "end",
  ].join("\n");
  const result = readFortiDiscovery(`FGT # show full-configuration system session-helper\n${body}\nFGT #`);
  assert.equal(result.error, undefined);
  assert.equal(result.sourceHost, "FGT");
  assert.deepEqual(result.sessionHelpers, [
    { id: "24", name: "sip", protocol: "17", port: "5060" },
    { id: "2", name: "h323", protocol: "6", port: "1720" },
    { id: "12", name: "sip", protocol: undefined, port: "5064" },
  ]);
  const prefix = "FGT # show system session-helper\n";
  for (const capture of [
    body, prefix + body.replace("edit 2\n", "edit 24\n"), prefix + body.replace("edit 2\n", "edit 0\n"),
    prefix + body.replace("set protocol 17", "set protocol 256"), prefix + body.replace("set port 5060", "set port 65536"),
    prefix + body.replace("set port 5060", "set port 5060\nset port 5061"), prefix + body + "\nOther #",
    prefix + body + "\nFGT (global) #", "FGT (root) # show system session-helper\n" + body,
    "FGT (global) # show system session-helper\n" + body, "FGT # show system session-helper | grep sip\n" + body,
  ]) assert.ok(readFortiDiscovery(capture).error, capture);
});
