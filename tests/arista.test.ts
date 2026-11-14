import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { arista } from "../src/platforms/arista.ts";

const [small, large, optical24, optical48, qsfp400, osfp400, sr40, sr48, sr48k] = arista.devices;

function generate(platform: Record<string, string>, device = small) {
  const { vendor, model, version, build } = device;
  const input: ProjectInput = {
    device: { vendor, model, version, build, hostname: "lab-arista" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], platform,
  };
  return arista.generate(input, device);
}

const config = {
  factoryReviewed: "yes",
  vlans: "20 USERS 192.0.2.1/24\n30 VOICE",
  ports: "Ethernet3 access 30\nEthernet4 trunk 30 30,20",
  lacp: "10 active Ethernet1,Ethernet2 trunk 20 20,30",
};

test("Arista range input stages only the selected interfaces and retains existing access and trunk output", () => {
  const ranged = generate({ ...config, ports: "Ethernet3-5 access 30\nEthernet6-8 trunk 30 30,20" });
  const explicit = generate({ ...config, ports:
    "Ethernet3 access 30\nEthernet4 access 30\nEthernet5 access 30\nEthernet6 trunk 30 30,20\nEthernet7 trunk 30 30,20\nEthernet8 trunk 30 30,20" });
  assert.deepEqual(ranged.issues, []);
  assert.deepEqual(ranged.blocks, explicit.blocks);
  assert.match(ranged.blocks.at(-1)?.cli ?? "", /interface Ethernet8\n shutdown/);
  assert.doesNotMatch(ranged.blocks.at(-1)?.cli ?? "", /interface Ethernet9\n/);

  for (const [ports, reason] of [
    ["Ethernet23-25 access 20", /Ethernet25/],
    ["Ethernet2-4 access 20", /Ethernet2 đã gán/],
    ["Ethernet3-6 access 20\nEthernet6-8 trunk 30 30,20", /Ethernet6 đã gán/],
  ] as const) {
    const result = generate({ ...config, ports });
    assert.ok(result.issues.some(({ path, message }) => path === "platform.ports" && reason.test(message)));
    assert.ok(result.blocks.every(({ file }) => file !== "02-interfaces.cli"));
  }
});

test("Arista full endpoints select distinct native optical ports without selecting breakout lanes", () => {
  const design = { vlans: "20 USERS", factoryReviewed: "yes" };
  const result = generate({ ...design, ports: "Ethernet1/1-Ethernet4/1 access 20" }, qsfp400);
  assert.deepEqual(result.issues, []);
  const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(cli, /interface Ethernet4\/1\n switchport\n switchport mode access\n switchport access vlan 20/);
  assert.doesNotMatch(cli, /interface Ethernet1\/2\n|interface Ethernet5\/1\n/);
  const invalid = generate({ ...design, ports: "Ethernet1/1-4 access 20" }, qsfp400);
  assert.ok(invalid.issues.some(({ path, message }) => path === "platform.ports" && message.includes("Ethernet1/2")));
  assert.ok(invalid.blocks.every(({ file }) => file !== "02-interfaces.cli"));
});

test("Arista 720XP profiles have the exact software release and SKU-specific copper ports", () => {
  const campusModels = arista.devices.filter(({ model }) => model.startsWith("CCS-720XP-"));
  assert.deepEqual(campusModels.map(({ model, version, build }) => [model, version, build]), [
    ["CCS-720XP-24Y6", "4.34.9.2M", ""],
    ["CCS-720XP-48Y6", "4.34.9.2M", ""],
    ["CCS-720XP-24ZY4", "4.34.9.2M", ""],
    ["CCS-720XP-48ZC2", "4.34.9.2M", ""],
    ["CCS-720XP-48TXH-2C-S", "4.34.9.2M", ""],
  ]);
  assert.deepEqual(campusModels.map(({ ports }) => [ports[0].name, ports.at(-1)?.name, ports.length]), [
    ["Ethernet1", "Ethernet24", 24],
    ["Ethernet1", "Ethernet48", 48],
    ["Ethernet1", "Ethernet24", 24],
    ["Ethernet1", "Ethernet48", 48],
    ["Ethernet1", "Ethernet48", 48],
  ]);
  const request = { ...config, ports: "Ethernet48 access 30" };
  assert.ok(generate(request, small).issues.some(({ path }) => path === "platform.ports"));
  assert.deepEqual(generate(request, large).issues, []);
});

test("Arista 720XP multigigabit models validate copper bounds and stage LACP across banks at a common speed", () => {
  for (const [model, count, slowerBank] of [
    ["CCS-720XP-24ZY4", 24, 16], ["CCS-720XP-48ZC2", 48, 40], ["CCS-720XP-48TXH-2C-S", 48, 0],
  ] as const) {
    const device = arista.devices.find((entry) => entry.model === model)!;
    assert.deepEqual(device.ports.map(({ name }) => name), Array.from({ length: count }, (_, index) => `Ethernet${index + 1}`));
    for (const [index, port] of device.ports.entries()) {
      assert.equal(port.media, !slowerBank ? "100M/1/2.5/5/10 GbE RJ45"
        : index < slowerBank ? "100M/1/2.5 GbE RJ45" : "100M/1/2.5/5 GbE RJ45");
      assert.ok(port.lacp && port.vlan);
    }
    const result = generate({ ...config, lacp: `10 active Ethernet1,Ethernet${count} trunk 20 20,30` }, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(cli, new RegExp(`interface Ethernet${count}\\n shutdown`));
    assert.match(cli, new RegExp(`interface Ethernet${count}\\n switchport\\n channel-group 10 mode active`));
    assert.doesNotMatch(cli, /\bno shutdown\b|speed forced|power inline|write memory/);
    assert.ok(result.preflight.includes("show port-channel limits"));
    assert.ok(result.checks.some((line) => line.includes("ngân sách PoE")));
    const invalid = generate({ ...config, ports: `Ethernet${count + 1} access 20` }, device);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
    assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("Arista 7010TX stages copper and native SFP28 LACP on the four exact models", () => {
  const models = arista.devices.filter(({ model }) => model.startsWith("DCS-7010"));
  assert.deepEqual(models.map(({ model, version, build }) => [model, version, build]), [
    ["DCS-7010TX-48", "4.34.9.2M", ""], ["DCS-7010TX-48C", "4.34.9.2M", ""],
    ["DCS-7010TX-48-DC", "4.34.9.2M", ""], ["DCS-7010TX-48C-DC", "4.34.9.2M", ""],
  ]);
  for (const device of models) {
    assert.deepEqual(device.ports.map(({ name }) => name), Array.from({ length: 52 }, (_, index) => `Ethernet${index + 1}`));
    assert.ok(device.ports.slice(0, 48).every(({ media }) => media === "10/100/1000BASE-T RJ45"));
    assert.ok(device.ports.slice(48).every(({ media }) => media === "1/10/25 GbE SFP28"));
    const request = { ...config, ports: "Ethernet48 access 30", lacp: "10 active Ethernet49,Ethernet52 trunk 20 20,30" };
    const result = generate(request, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(cli, /^configure terminal\ninterface Ethernet49\n shutdown\n exit\ninterface Ethernet52\n shutdown/);
    assert.match(cli, /interface Ethernet52\n switchport\n channel-group 10 mode active/);
    assert.match(cli, /interface Port-Channel10\n shutdown\n switchport\n switchport mode trunk/);
    assert.match(cli, /interface Vlan20\n shutdown\n ip address 192\.0\.2\.1\/24/);
    assert.doesNotMatch(cli, /no shutdown|speed forced|power inline|write memory|interface Management/);
    assert.ok(result.preflight.includes("show interfaces transceiver"));
    assert.ok(result.checks.some((check) => check.includes("8 cổng") && check.includes("52 nhóm")));
    assert.ok(result.controls?.some(({ id, url }) => id === "provision" && url?.includes("7010-series")));

    for (const bad of [
      { ports: "Ethernet53 access 30" }, { ports: "Ethernet49/1 access 30" }, { ports: "Management1 access 30" },
      { lacp: "10 active Ethernet1,Ethernet52 access 20" }, { factoryReviewed: "" },
    ]) {
      const invalid = generate({ ...request, ...bad }, device);
      assert.ok(invalid.issues.some(({ section }) => section === "interfaces"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Arista 7010TX enforces documented member and active VLAN capacity", () => {
  const device = arista.devices.find(({ model }) => model === "DCS-7010TX-48")!;
  const request = { ...config, ports: "" };
  const members = Array.from({ length: 9 }, (_, index) => `Ethernet${index + 1}`);
  const valid = generate({ ...request, lacp: `10 active ${members.slice(0, 8).join(",")} access 20` }, device);
  assert.deepEqual(valid.issues, []);
  const tooManyMembers = generate({ ...request, lacp: `10 active ${members.join(",")} access 20` }, device);
  assert.ok(tooManyMembers.issues.some(({ path }) => path === "platform.lacp"));
  const vlans = Array.from({ length: 1024 }, (_, index) => `${index + 2} VLAN_${index + 2}`);
  assert.deepEqual(generate({ ...request, lacp: "", vlans: vlans.slice(0, -1).join("\n") }, device).issues, []);
  const tooManyVlans = generate({ ...request, lacp: "", vlans: vlans.join("\n") }, device);
  assert.ok(tooManyVlans.issues.some(({ path }) => path === "platform.vlans"));
  assert.deepEqual(tooManyVlans.blocks.map(({ file }) => file), ["01-baseline.cli"]);
});

test("Arista 7020TR/TRA use EOS 4.33.11.2M and native 1/10G SFP+ port names", () => {
  const models = arista.devices.filter(({ model }) => model.startsWith("DCS-7020"));
  assert.deepEqual(models.map(({ model, version, build }) => [model, version, build]), [
    ["DCS-7020TR-48", "4.33.11.2M", ""], ["DCS-7020TRA-48", "4.33.11.2M", ""],
  ]);
  for (const device of models) {
    assert.deepEqual(device.ports.map(({ name }) => name), Array.from({ length: 54 }, (_, index) => `Ethernet${index + 1}`));
    assert.ok(device.ports.slice(0, 48).every(({ media }) => media === "100/1000BASE-T RJ45"));
    assert.ok(device.ports.slice(48).every(({ media }) => media === "1/10 GbE SFP/SFP+"));
    const request = { ...config, ports: "Ethernet48 access 30", lacp: "10 active Ethernet49,Ethernet54 trunk 20 20,30" };
    const result = generate(request, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(cli, /interface Ethernet54\n shutdown/);
    assert.match(cli, /interface Ethernet54\n switchport\n channel-group 10 mode active/);
    assert.doesNotMatch(cli, /no shutdown|speed forced|write memory|interface Management/);
    assert.ok(result.preflight.includes("show interfaces transceiver"));
    assert.ok(result.controls?.some(({ id, url }) => id === "provision" && url?.includes("7020-series")));
    const invalid = generate({ ...request, ports: "Ethernet55 access 30" }, device);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
    assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("Arista 7060X4 distinguishes native 400G and independent SFP+ ports", () => {
  for (const [device, model, connector] of [
    [qsfp400, "DCS-7060DX4-32", "QSFP-DD"], [osfp400, "DCS-7060PX4-32", "OSFP"],
  ] as const) {
    assert.deepEqual([device.model, device.version, device.build], [model, "4.34.9.2M", ""]);
    assert.deepEqual(device.ports.map(({ name }) => name), [
      ...Array.from({ length: 32 }, (_, index) => `Ethernet${index + 1}/1`), "Ethernet33", "Ethernet34",
    ]);
    assert.ok(device.ports.slice(0, 32).every(({ media }) => media === `400 GbE ${connector}`));
    assert.ok(device.ports.slice(32).every(({ media }) => media === "1/10 GbE SFP/SFP+"));
    const result = generate({ ...config, ports: "", lacp: "10 active Ethernet31/1,Ethernet32/1 trunk 20 20,30\n11 passive Ethernet33,Ethernet34 access 30" }, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.match(cli, /interface Ethernet32\/1\n switchport\n channel-group 10 mode active/);
    assert.match(cli, /interface Ethernet34\n switchport\n channel-group 11 mode passive/);
    assert.match(cli, /interface Vlan20\n shutdown\n ip address 192\.0\.2\.1\/24/);
    assert.doesNotMatch(cli, /\bno shutdown\b|speed forced|breakout|mlag|write memory/);
    assert.ok(result.preflight.includes("show interfaces transceiver"));
    assert.ok(result.preflight.includes("show port-channel limits"));
    assert.ok(result.controls?.some(({ id, url }) => id === "provision" && url?.includes("7060-series")));

    for (const [lacp, ports] of [
      ["10 active Ethernet1/1,Ethernet1/3 access 20", ""],
      ["10 active Ethernet32/1,Ethernet33 access 20", ""],
      ["", "Ethernet1 access 20"], ["", "Ethernet33/1 access 20"],
    ]) {
      const invalid = generate({ ...config, lacp, ports }, device);
      assert.ok(invalid.issues.some(({ section }) => section === "interfaces"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Arista 7280R3 maps native port IDs and model-specific SFP28 speed ranges", () => {
  for (const [device, model, sfp, qsfp] of [
    [sr40, "DCS-7280SR3-40YC6", 40, 6], [sr48, "DCS-7280SR3-48YC8", 48, 8], [sr48k, "DCS-7280SR3K-48YC8", 48, 8],
  ] as const) {
    assert.deepEqual([device.model, device.version, device.build], [model, "4.34.9.2M", ""]);
    assert.deepEqual(device.ports.map(({ name }) => name), [
      ...Array.from({ length: sfp }, (_, index) => `Ethernet${index + 1}`),
      ...Array.from({ length: qsfp }, (_, index) => `Ethernet${sfp + index + 1}/1`),
    ]);
    assert.ok(device.ports.slice(sfp).every(({ media }) => media === "40/100 GbE QSFP28"));
    assert.equal(device.ports[35].media, "1/10/25 GbE SFP28");
    assert.equal(device.ports[36].media, sfp === 40 ? "10/25 GbE SFP28" : "1/10/25 GbE SFP28");
    assert.equal(device.ports[sfp - 1].media, device.ports[36].media);

    const first = `Ethernet${sfp + 1}/1`;
    const last = `Ethernet${sfp + qsfp}/1`;
    const result = generate({ ...config, ports: "", lacp: `10 active ${first},${last} trunk 20 20,30\n11 passive Ethernet36,Ethernet37 access 30` }, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.ok(cli.includes(`interface ${first}\n switchport\n channel-group 10 mode active`));
    assert.ok(cli.includes(`interface ${last}\n switchport\n channel-group 10 mode active`));
    assert.match(cli, /interface Ethernet37\n switchport\n channel-group 11 mode passive/);
    assert.match(cli, /interface Vlan20\n shutdown\n ip address 192\.0\.2\.1\/24/);
    assert.doesNotMatch(cli, /\bno shutdown\b|speed forced|breakout|mlag|write memory/);
    assert.ok(result.preflight.includes("show interfaces transceiver"));
    assert.ok(result.preflight.includes("show port-channel limits"));
    assert.ok(result.controls?.some(({ id, url }) => id === "provision" && url?.includes("7280r3-series")));
    assert.equal(result.checks.some((line) => line.includes("37–40")), sfp === 40);

    for (const ports of [`Ethernet${sfp + 1} access 20`, `Ethernet${sfp + 1}/2 access 20`, `Ethernet${sfp + qsfp + 1}/1 access 20`]) {
      const invalid = generate({ ...config, ports }, device);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Arista 7050X3 profiles use native optical names and stage QSFP28 LACP", () => {
  for (const [device, model, sfp, qsfp] of [
    [optical24, "DCS-7050SX3-24YC4C-S", 24, 4],
    [optical48, "DCS-7050SX3-48YC8C", 48, 8],
  ] as const) {
    assert.equal(device.model, model);
    assert.equal(device.version, "4.34.9.2M");
    assert.equal(device.build, "");
    assert.equal(device.ports.length, sfp + qsfp);
    assert.equal(device.ports[0].name, "Ethernet1");
    assert.equal(device.ports[sfp - 1].name, `Ethernet${sfp}`);
    assert.equal(device.ports[sfp - 1].media, "1/10/25 GbE SFP28");
    assert.equal(device.ports.at(-1)?.name, `Ethernet${sfp + qsfp}/1`);
    assert.equal(device.ports.at(-1)?.media, "40/100 GbE QSFP28");
    const first = `Ethernet${sfp + 1}/1`;
    const second = `Ethernet${sfp + 2}/1`;
    const valid = generate({ ...config, lacp: `10 active ${first},${second} trunk 20 20,30` }, device);
    assert.deepEqual(valid.issues, []);
    const cli = valid.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.ok(cli.startsWith(`configure terminal\ninterface ${first}\n shutdown\n exit\ninterface ${second}\n shutdown`));
    assert.ok(cli.includes(`interface ${first}\n switchport\n channel-group 10 mode active`));
    assert.doesNotMatch(cli, /\bno shutdown\b|speed forced|breakout|transceiver/);
    assert.ok(valid.preflight.includes("show interfaces hardware"));
    assert.ok(valid.checks.some((line) => line.includes("no shutdown") && line.includes(`${first}, ${second}`)));
    for (const unsupported of [first.replace("/1", ""), first.replace("/1", "/2"), "Ethernet1"]) {
      const invalid = generate({ ...config, lacp: `10 active ${unsupported},${second} access 20` }, device);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.lacp"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Arista 7050X3 48-port variants map copper, SFP+ and SFP28 independently of native QSFP28", () => {
  for (const [model, media, last] of [
    ["DCS-7050SX3-48C8", "1/10 GbE SFP/SFP+", 56], ["DCS-7050SX3-48C8C", "1/10 GbE SFP/SFP+", 56],
    ["DCS-7050SX3-48YC8", "1/10/25 GbE SFP28", 56], ["DCS-7050SX3-48YC12", "1/10/25 GbE SFP28", 60],
    ["DCS-7050TX3-48C8", "1/2.5/5/10 GbE RJ45", 56],
  ] as const) {
    const device = arista.devices.find((entry) => entry.model === model)!;
    assert.deepEqual([device.version, device.build], ["4.34.9.2M", ""]);
    assert.deepEqual(device.ports.map((port) => [port.name, port.media]), [
      ...Array.from({ length: 48 }, (_, index) => [`Ethernet${index + 1}`, media]),
      ...Array.from({ length: last - 48 }, (_, index) => [`Ethernet${49 + index}/1`, "40/100 GbE QSFP28"]),
    ]);
    const lastUplink = `Ethernet${last}/1`;
    const result = generate({ ...config, ports: "Ethernet47 access 30",
      lacp: `10 active Ethernet1,Ethernet48 trunk 20 20,30\n11 passive Ethernet49/1,${lastUplink} access 30` }, device);
    assert.deepEqual(result.issues, []);
    const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
    assert.ok(cli.startsWith("configure terminal\ninterface Ethernet1\n shutdown\n exit\ninterface Ethernet48\n shutdown"));
    assert.match(cli, /interface Ethernet48\n switchport\n channel-group 10 mode active/);
    assert.ok(cli.includes(`interface ${lastUplink}\n switchport\n channel-group 11 mode passive`));
    assert.doesNotMatch(cli, /no shutdown|speed forced|breakout|write memory/);
    assert.ok(result.controls?.some(({ id, url }) => id === "provision" && url?.includes("7050-series")));
    assert.equal(result.checks.some((line) => line.includes("nhóm bốn cổng SFP28")), last === 60);
    if (model.includes("TX3")) {
      assert.ok(result.checks.some((line) => line.includes("tốc độ đã thương lượng của RJ45")));
      assert.ok(result.checks.every((line) => !line.includes("PoE")));
    }
    for (const members of ["Ethernet48,Ethernet49/1", "Ethernet49,Ethernet50/1", "Ethernet49/2,Ethernet50/1", `Ethernet49/1,Ethernet${last + 1}/1`]) {
      const invalid = generate({ ...config, lacp: `10 active ${members} access 20` }, device);
      assert.ok(invalid.issues.some(({ path }) => path === "platform.lacp"));
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Arista shuts down selected physical ports before joining LACP and defers activation", () => {
  const result = generate({ ...config, dns: "192.0.2.53 192.0.2.54", ntp: "192.0.2.123" });
  assert.deepEqual(result.issues, []);
  const baseline = result.blocks.find(({ file }) => file === "01-baseline.cli")?.cli ?? "";
  const network = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(baseline, /^configure terminal\nhostname lab-arista\n/);
  assert.match(baseline, /management telnet\n shutdown\n exit\nmanagement api http-commands\n shutdown/);
  assert.match(baseline, /^logging buffered informational\nno ntp serve all$/m);
  assert.match(baseline, /^ip name-server 192\.0\.2\.53\nip name-server 192\.0\.2\.54\nntp server 192\.0\.2\.123$/m);
  assert.match(network, /^configure terminal\ninterface Ethernet1\n shutdown\n exit\ninterface Ethernet2\n shutdown/);
  assert.match(network, /vlan 20\n name USERS\n exit\nvlan 30\n name VOICE/);
  assert.match(network, /interface Vlan20\n shutdown\n ip address 192\.0\.2\.1\/24/);
  assert.match(network, /interface Port-Channel10\n shutdown\n switchport\n switchport mode trunk\n switchport trunk native vlan 20\n switchport trunk allowed vlan 20,30\n no port-channel lacp fallback\n exit\ninterface Ethernet1\n switchport\n channel-group 10 mode active/);
  assert.match(network, /interface Ethernet3\n switchport\n switchport mode access\n switchport access vlan 30/);
  assert.match(network, /interface Ethernet4\n switchport\n switchport mode trunk\n switchport trunk native vlan 30\n switchport trunk allowed vlan 20,30/);
  assert.doesNotMatch(network, /Ethernet5|Management|\bno shutdown\b|\bip routing\b/);
  assert.doesNotMatch(baseline + network, /^(?:commit|save|write|copy running-config|reload|zerotouch cancel)\b/m);
  assert.ok(result.checks.some((line) => line.includes("no shutdown") && line.includes("Port-Channel10, Vlan20")));
});

test("Arista suppresses the network block when review, ports, VLANs or LACP are invalid", () => {
  const invalid: Record<string, string>[] = [
    { factoryReviewed: "" },
    { ports: "Ethernet1 access 30" },
    { ports: "Management1 access 30" },
    { ports: "Ethernet3 trunk 30 20" },
    { ports: "Ethernet3 trunk 30 20,30,30" },
    { vlans: "20 USERS 192.0.2.1/24\n30 VOICE 192.0.2.2/25" },
    { vlans: "20 USERS\n30 users" },
    { vlans: "1 DEFAULT\n30 VOICE" },
    { vlans: "20 USERS\r30 VOICE" },
    { lacp: "10 on Ethernet1,Ethernet2 access 20" },
    { lacp: "2001 passive Ethernet1,Ethernet2 access 20" },
    { lacp: "10 active Ethernet1,Ethernet1 access 20" },
    { lacp: "10 active Ethernet1,Ethernet2 access 20\n11 active Ethernet2,Ethernet5 access 20" },
  ];
  for (const patch of invalid) {
    const result = generate({ ...config, ...patch });
    assert.ok(result.issues.some(({ section }) => section === "interfaces"), JSON.stringify(patch));
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"], JSON.stringify(patch));
    assert.equal(result.checks.some((line) => line.includes("no shutdown")), false);
  }
});

test("Arista omits malformed optional server addresses from the baseline", () => {
  const result = generate({ dns: "192.0.2.53\nreload", ntp: "224.0.0.1" });
  assert.deepEqual(result.issues.map(({ path }) => path), ["platform.dns", "platform.ntp"]);
  assert.doesNotMatch(result.blocks[0].cli, /reload|ip name-server|^ntp server/m);
});
