import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asaHaObservationKey, asaHaPreparationCommands, asaHaStatusCommands, asaHaStatusCommandsForDevice, readAsaHaPreparation, readAsaHaStatus, type AsaHaLinks,
} from "../src/asaHaObservation.ts";
import { findDevice } from "../src/catalog.ts";

const device = findDevice({ vendor: "cisco", model: "FPR-1120", version: "9.24(10)", build: "" })!;
const device1010 = findDevice({ vendor: "cisco", model: "FPR-1010", version: "9.24(10)", build: "" })!;
const links: AsaHaLinks = {
  control: "Ethernet1/7", state: "Ethernet1/8",
  controlIp: { address: "198.51.100.0", mask: "255.255.255.254", standby: "198.51.100.1" },
  stateIp: { address: "198.51.100.2", mask: "255.255.255.254", standby: "198.51.100.3" },
};
const shared: AsaHaLinks = { control: links.control, state: links.control, controlIp: links.controlIp };
const serialA = "JAD1234ABCD";
const serialB = "JAD4321WXYZ";

// Synthetic transcripts following the Cisco CLI reference and Firepower 1100 defaults.
const identity = (serial = serialA, version = device.version, model = device.model) => [
  `Cisco Adaptive Security Appliance Software Version ${version}`,
  "SSP Operating System Version 2.18(10)",
  "Device Manager Version 7.24(10)",
  `Hardware: ${model}, 14000 MB RAM`,
  `Serial Number: ${serial}`,
].join("\n");

function capture(commands: readonly string[], output: string[], host = "lab-asa") {
  return commands.map((command, i) => `${host}# ${command}\n${output[i]}`).concat(`${host}#`).join("\n");
}

const factoryInterfaces = [
  "interface Management1/1", " management-only", " nameif management", " security-level 100", " ip address dhcp setroute", "!",
  "interface Ethernet1/1", " nameif outside", " security-level 0", " ip address dhcp setroute", "!",
  "interface Ethernet1/2", " nameif inside", " security-level 100", " ip address 192.168.1.1 255.255.255.0", "!",
  "interface Ethernet1/7", " shutdown", " no nameif", " no security-level", " no ip address", "!",
  "interface Ethernet1/8", " shutdown", " no nameif", " no security-level", " no ip address", "!",
].join("\n");

function preparation(interfaces = factoryInterfaces, model = device.model) {
  return capture(asaHaPreparationCommands, [identity(serialA, device.version, model), "Firewall mode: Router", "Security context mode: single",
    "Failover Off\nFailover unit Secondary\nFailover LAN Interface: not Configured", interfaces]);
}

const factory1010SwitchPort = (port: number) => [`interface Ethernet1/${port}`, " no shutdown", " switchport",
  " switchport mode access", " switchport access vlan 1", "!"].join("\n");
const factory1010Interfaces = [
  "interface Vlan1", " nameif inside", " security-level 100", " ip address 192.168.1.1 255.255.255.0", " no shutdown", "!",
  "interface Management1/1", " management-only", " nameif management", " no shutdown", " security-level 100", " ip address 192.168.45.1 255.255.255.0", "!",
  "interface Ethernet1/1", " nameif outside", " ip address dhcp setroute", " no shutdown", "!",
  ...Array.from({ length: 7 }, (_, index) => factory1010SwitchPort(index + 2)),
].join("\n");

function joined1010Interfaces(links: AsaHaLinks) {
  const switchPorts = Array.from({ length: 7 }, (_, index) => {
    const port = `Ethernet1/${index + 2}`;
    if (port === links.control || port === links.state) {
      const role = port === links.control ? port === links.state ? "LAN/STATE" : "LAN" : "STATE";
      return `interface ${port}\n description ${role} Failover Interface\n no shutdown\n!`;
    }
    return factory1010SwitchPort(index + 2).replace(" no shutdown", " shutdown");
  });
  return ["interface Ethernet1/1\n nameif outside\n shutdown\n no ip address\n!", ...switchPorts].join("\n");
}

function joined(side: "primary" | "secondary", active: boolean, plan = links, model = device.model) {
  const peerRole = side === "primary" ? "Secondary" : "Primary";
  const localRole = side === "primary" ? "Primary" : "Secondary";
  const serial = side === "primary" ? serialA : serialB;
  const mate = side === "primary" ? serialB : serialA;
  const localState = active ? "Active" : "Standby Ready";
  const peerState = active ? "Standby Ready" : "Active";
  const stateName = plan.state === plan.control ? "FO_CONTROL" : "FO_STATE";
  const rows = [
    "Failover On", `Failover unit ${localRole}`, `Failover LAN Interface: FO_CONTROL ${plan.control} (up)`,
    `Version: Ours ${device.version}, Mate ${device.version}`, `Serial Number: Ours ${serial}, Mate ${mate}`,
    `        This host: ${localRole} - ${localState}`, `        Other host: ${peerRole} - ${peerState}`,
    ...(plan.state ? ["Stateful Failover Logical Update Statistics", `        Link : ${stateName} ${plan.state} (up)`] : []),
  ];
  const config = [
    "               State          Last Failure Reason      Date/Time",
    `This host  -   ${localRole}`, `               ${localState}         None`,
    `Other host -   ${peerRole}`, `               ${peerState}  Comm Failure  12:53:10 UTC Apr 26 2017`,
    "====Configuration State===", "        Sync Done", "====Communication State===", "        Mac set",
  ];
  const ipLines = [
    `failover interface ip FO_CONTROL ${plan.controlIp!.address} ${plan.controlIp!.mask} standby ${plan.controlIp!.standby}`,
    ...(plan.stateIp ? [`failover interface ip FO_STATE ${plan.stateIp.address} ${plan.stateIp.mask} standby ${plan.stateIp.standby}`] : []),
  ];
  const commands = asaHaStatusCommandsForDevice({ model });
  const interfaces = model === device1010.model ? [joined1010Interfaces(plan)] : [];
  return capture(commands, [identity(serial, device.version, model), rows.join("\n"), config.join("\n"), ipLines.join("\n"),
    "Firewall mode: Router", "Security context mode: single", ...interfaces], "lab-asa/pri/act");
}

test("ASA HA preparation binds identity, unused physical ports and known factory DHCP clients", () => {
  const key = asaHaObservationKey(device, links);
  assert.deepEqual(readAsaHaPreparation(preparation().replaceAll("\n", "\r\n"), device, links), {
    observation: { targetKey: key, serial: serialA, dhcpPorts: ["Management1/1", "Ethernet1/1"] },
  });
  assert.deepEqual(readAsaHaPreparation(preparation(factoryInterfaces.replaceAll("ip address dhcp setroute", "no ip address")), device, links), {
    observation: { targetKey: key, serial: serialA, dhcpPorts: [] },
  });
  assert.notEqual(asaHaObservationKey(device, shared), key);
  assert.notEqual(asaHaObservationKey(device, { ...links, controlIp: { ...links.controlIp!, standby: "198.51.100.9" } }), key);
});

test("ASA HA preparation rejects occupied ports, unexpected DHCP and conflicting or incomplete console output", () => {
  const good = preparation();
  for (const bad of [
    good.replace("Firewall mode: Router", "Firewall mode: Transparent"),
    good.replace("Firewall mode: Router", "Firewall mode: Router\nFirewall mode: Transparent"),
    good.replace("Security context mode: single", "Security context mode: multiple"),
    good.replace("Failover Off", "Failover On"),
    good.replace("Failover Off", "Failover Off\nFailover On\nFailover On"),
    good.replace("Failover LAN Interface: not Configured", "Failover LAN Interface: old-link Ethernet1/7 (down)"),
    good.replace("FPR-1120", "FPR-1140"),
    good.replace("9.24(10)", "9.24(10)1"),
    good.replace("interface Ethernet1/7", "interface Ethernet1/7\n channel-group 20 mode active"),
    good.replace("interface Ethernet1/7", "interface Ethernet1/7.10\n vlan 10\n!\ninterface Ethernet1/7"),
    good.replace("nameif outside", "nameif wan"),
    good.replace("ip address dhcp setroute", "ip address dhcp"),
    good.replace("ip address dhcp setroute", "ip address dhcp setroute\n ipv6 enable"),
    good.replace("ip address 192.168.1.1 255.255.255.0", "ip address dhcp setroute"),
    good.replace("ip address 192.168.1.1 255.255.255.0", "ipv6 address autoconfig"),
    good.replace("show firewall", "show firewall | include Router"),
    good.replace("lab-asa# show firewall", "other# show firewall"),
    good.replace(" no nameif", " --More--"),
    good.replace(/lab-asa#$/, ""),
  ]) assert.ok(readAsaHaPreparation(bad, device, links).error, bad);
  assert.ok(readAsaHaPreparation(good, device, { ...links, state: "Management1/1" }).error);
  assert.ok(readAsaHaPreparation(good, device, { ...links, state: "Ethernet1/15" }).error);
});

test("1010 HA preparation accepts the factory access switch ports and already unused routed ports", () => {
  const expected = { targetKey: asaHaObservationKey(device1010, links), serial: serialA, dhcpPorts: ["Ethernet1/1"] };
  const converted = factory1010Interfaces
    .replace(factory1010SwitchPort(2), "interface Ethernet1/2\n!")
    .replace(factory1010SwitchPort(7), "interface Ethernet1/7\n shutdown\n no switchport\n no nameif\n no security-level\n no ip address\n power inline never\n!")
    .replace("interface Ethernet1/8\n", "interface Ethernet1/8\n speed auto\n duplex auto\n power inline auto\n");
  for (const interfaces of [factory1010Interfaces, converted]) {
    assert.deepEqual(readAsaHaPreparation(preparation(interfaces, device1010.model), device1010, links), { observation: expected });
  }
  assert.ok(readAsaHaPreparation(preparation(factory1010Interfaces), device1010, links).error);
});

test("ASA HA identifies absent DHCP only from captures with the factory interfaces present", () => {
  for (const [target, interfaces, required] of [
    [device1010, factory1010Interfaces, ["Ethernet1/1", "Management1/1", "Vlan1"]],
    [device, factoryInterfaces, ["Ethernet1/1", "Management1/1"]],
  ] as const) {
    for (const port of required) {
      const omitted = interfaces.replace(new RegExp(`^interface ${port}(?:\n [^\n]*)*\n!$`, "m"), "");
      assert.notEqual(omitted, interfaces);
      assert.match(readAsaHaPreparation(preparation(omitted, target.model), target, links).error ?? "", /bảng interface đầy đủ/);
    }
    const noDhcp = interfaces.replaceAll("ip address dhcp setroute", "no ip address");
    assert.deepEqual(readAsaHaPreparation(preparation(noDhcp, target.model), target, links).observation?.dhcpPorts, []);
  }
});

test("1010 HA rejects Management1/1 DHCP because its factory management IP is static", () => {
  const custom = factory1010Interfaces.replace("ip address 192.168.45.1 255.255.255.0", "ip address dhcp setroute");
  assert.match(readAsaHaPreparation(preparation(custom, device1010.model), device1010, links).error ?? "", /DHCP client ngoài cấu hình xuất xưởng/);
});

test("1010 HA preparation rejects an outside port converted to switch mode", () => {
  const custom = factory1010Interfaces.replace("nameif outside\n ip address dhcp setroute", "switchport\n switchport access vlan 1");
  assert.match(readAsaHaPreparation(preparation(custom, device1010.model), device1010, links).error ?? "", /Ethernet1\/1.*firewall interface/);
});

test("1010 HA preparation rejects missing or customized interfaces anywhere on the factory switch", () => {
  const port2 = factory1010SwitchPort(2);
  const port7 = factory1010SwitchPort(7);
  for (const unsafe of [
    factory1010Interfaces.replace(port2, ""),
    factory1010Interfaces.replace(port7, ""),
    factory1010Interfaces.replace(port2, `${port2}\ninterface Ethernet1/2.90\n vlan 90\n!`),
    factory1010Interfaces.replace(port2, port2.replace("switchport mode access", "switchport mode trunk")),
    factory1010Interfaces.replace(port7, port7.replace("switchport access vlan 1", "switchport access vlan 20")),
    factory1010Interfaces.replace(port2, port2.replace("no shutdown", "no shutdown\n switchport protected")),
    factory1010Interfaces.replace(port2, port2.replace("no shutdown", "no shutdown\n shutdown")),
    factory1010Interfaces.replace(port7, port7.replace("no shutdown", "no shutdown\n no switchport")),
    factory1010Interfaces.replace(port7, port7.replace("no shutdown", "no shutdown\n power inline consumption wattage 10000")),
    factory1010Interfaces.replace(port7, port7.replace("no shutdown", "no shutdown\n power inline auto\n power inline never")),
    factory1010Interfaces.replace(port2, port2.replace("no shutdown", "no shutdown\n power inline auto")),
    factory1010Interfaces.replace(port2, port2.replace(" switchport\n", " switchport\n switchport\n")),
    factory1010Interfaces.replace(port2, "interface Ethernet1/2\n no switchport\n nameif server\n ip address 192.0.2.1 255.255.255.0\n!"),
  ]) assert.match(readAsaHaPreparation(preparation(unsafe, device1010.model), device1010, links).error ?? "", /Đọc đủ Ethernet1\/2–8/);
});

test("1010 HA readback accepts only supported physical link ports", () => {
  const verified = readAsaHaStatus(joined("primary", true, links, device1010.model), device1010, links);
  assert.equal(verified.observation?.serial, serialA);
  for (const port of ["Ethernet1/1", "Ethernet1/2", "Ethernet1/9", "Management1/1", "Vlan1"]) {
    const plan = { ...links, state: port };
    assert.match(readAsaHaPreparation(preparation(factory1010Interfaces, device1010.model), device1010, plan).error ?? "", /Chọn cổng/);
    assert.match(readAsaHaStatus(joined("primary", true, plan, device1010.model), device1010, plan).error ?? "", /Chọn cổng/);
  }
});

test("1010 HA joined proof adds full switch isolation without changing the 1100 command group", () => {
  assert.deepEqual(asaHaStatusCommandsForDevice(device), asaHaStatusCommands);
  assert.deepEqual(asaHaStatusCommandsForDevice(device1010), [...asaHaStatusCommands, "show running-config interface"]);
  const good = joined("primary", true, links, device1010.model);
  const explicit = good.replace(" description LAN Failover Interface", " no switchport");
  const routedOther = good.replace(
    factory1010SwitchPort(2).replace(" no shutdown", " shutdown"),
    "interface Ethernet1/2\n nameif uplink\n ip address 192.0.2.1 255.255.255.0 standby 192.0.2.2\n no shutdown\n!",
  );
  for (const output of [good, explicit, routedOther]) {
    const observed = readAsaHaStatus(output, device1010, links);
    assert.equal(observed.observation?.serial, serialA, observed.error);
  }
  const sharedProof = readAsaHaStatus(joined("secondary", false, shared, device1010.model), device1010, shared);
  assert.equal(sharedProof.observation?.serial, serialB, sharedProof.error);
});

test("1010 HA joined proof rejects active or ambiguous switch ports and missing interface evidence", () => {
  const good = joined("primary", true, links, device1010.model);
  const outside = "interface Ethernet1/1\n nameif outside\n shutdown\n no ip address\n!";
  const member = factory1010SwitchPort(2).replace(" no shutdown", " shutdown");
  const selected = "interface Ethernet1/7\n description LAN Failover Interface\n no shutdown\n!";
  for (const bad of [
    good.replace(/lab-asa\/pri\/act# show running-config interface[\s\S]+$/, "lab-asa/pri/act#"),
    good.replace(outside, ""),
    good.replace(outside, "interface Ethernet1/1\n switchport\n no shutdown\n!"),
    good.replace(member, ""),
    good.replace(member, member.replace(" shutdown", " no shutdown")),
    good.replace(member, "interface Ethernet1/2\n no shutdown\n!"),
    good.replace(selected, selected.replace("no shutdown", "shutdown")),
    good.replace(selected, selected.replace(" no shutdown", " switchport access vlan 1\n no shutdown")),
    good.replace(selected, selected.replace("LAN Failover", "STATE Failover")),
    good.replace(selected, `${selected}\ninterface Ethernet1/7.20\n vlan 20\n!`),
  ]) assert.ok(readAsaHaStatus(bad, device1010, links).error, bad);
});

test("ASA HA status handles both active units, shared links and matching skipped sync", () => {
  for (const [plan, side, active] of [[links, "primary", true], [links, "secondary", true], [shared, "secondary", false]] as const) {
    const output = joined(side, active, plan).replace("Sync Done", active ? "Sync Skipped" : "Sync Done - STANDBY");
    assert.deepEqual(readAsaHaStatus(output, device, plan), {
      observation: { targetKey: asaHaObservationKey(device, plan), serial: side === "primary" ? serialA : serialB,
        mateSerial: side === "primary" ? serialB : serialA, unit: side, active },
    });
  }
  const stateless = { control: links.control, controlIp: links.controlIp };
  assert.equal(readAsaHaStatus(joined("primary", true, stateless), device, stateless).observation?.active, true);
});

test("ASA HA status rejects mismatched unit, link, IP, state, or serial proof", () => {
  const good = joined("primary", true);
  for (const bad of [
    good.replace("Failover unit Primary", "Failover unit Secondary"),
    good.replace("Firewall mode: Router", "Firewall mode: Transparent"),
    good.replace("Security context mode: single", "Security context mode: multiple"),
    good.replace("Other host: Secondary - Standby Ready", "Other host: Secondary - Active"),
    good.replace("This host: Primary - Active", "This host: Primary - Active\nThis host: Primary - Failed"),
    good.replace("Other host -   Secondary", "Other host -   Primary"),
    good.replace("Sync Done", "Config Syncing"),
    good.replace("Mac set", "Send MAC"),
    good.replace("FO_CONTROL Ethernet1/7 (up)", "FO_CONTROL Ethernet1/7 (down)"),
    good.replace("FO_STATE Ethernet1/8 (up)", "FO_STATE Ethernet1/8 (down)"),
    good.replace("FO_STATE Ethernet1/8 (up)", "FO_CONTROL Ethernet1/7 (up)"),
    good.replace("FO_STATE Ethernet1/8 (up)", "FO_STATE Ethernet1/8 (up)\nLink : FO_STATE Ethernet1/8 (down)"),
    good.replace("standby 198.51.100.1", "standby 198.51.100.5"),
    good.replace("255.255.255.254", "255.255.255.252"),
    good.replace("Mate 9.24(10)", "Mate 9.24(10)1"),
    good.replace(`Mate ${serialB}`, `Mate ${serialA}`),
    good.replace(`Ours ${serialA}, Mate`, `Ours ${serialB}, Mate`),
    good.replace(asaHaStatusCommands[3], "show running-config failover"),
    good.replace("failover interface ip FO_CONTROL 198.51.100.0", "failover key secret\nfailover interface ip FO_CONTROL 198.51.100.0"),
  ]) assert.ok(readAsaHaStatus(bad, device, links).error, bad);
  assert.ok(readAsaHaStatus(good, device, shared).error);
});
