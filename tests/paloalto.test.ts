import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { paloalto } from "../src/platforms/paloalto.ts";

const device = paloalto.devices[0];
function project(fields: Record<string, string> = {}, hostname = "lab-pan-01") {
  const input: ProjectInput = {
    device: { ...device, hostname }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform: fields,
  };
  return paloalto.generate(input, device);
}

test("PAN-OS exact models use their own dataplane bounds and stage candidate without committing", () => {
  const counts = { "PA-440": 8, "PA-450": 8, "PA-460": 8, "PA-415": 9, "PA-445": 9,
    "PA-410": 7, "PA-415-5G": 9, "PA-455": 8, "PA-455-5G": 8,
    "PA-410R": 6, "PA-410R-5G": 6, "PA-450R": 8, "PA-450R-5G": 8,
    "PA-820": 12, "PA-850": 12, "PA-1410": 22, "PA-1420": 22,
    "PA-3220": 20, "PA-3250": 20, "PA-3260": 24, "PA-3410": 26, "PA-3420": 26, "PA-3430": 28, "PA-3440": 28,
    "PA-5220": 24, "PA-5250": 24, "PA-5260": 24, "PA-5280": 24,
    "PA-5410": 28, "PA-5420": 28, "PA-5430": 28, "PA-5440": 28, "PA-5445": 28 };
  assert.deepEqual(paloalto.devices.filter(({ version, hypervisor, cloudProvider }) => !version.startsWith("12.1.") && !hypervisor && !cloudProvider).map(({ model, version, build, ports }) =>
    [model, version, build, ports.length]), Object.entries(counts).flatMap(([model, count]) => {
    const v11_2 = ["11.2.16-h2", "11.2.15"];
    const v11_1 = ["11.1.16-h5", "11.1.16-h2", "11.1.16-h1"];
    const versions = /^PA-(8|32)/.test(model) ? v11_1 : model.startsWith("PA-52") ? [v11_2[0], v11_1[0], v11_2[1], ...v11_1.slice(1)]
      : model === "PA-455-5G" ? v11_2 : model.includes("R") ? [v11_2[0], v11_1[0]] : [...v11_2, v11_1[0], v11_1[2]];
    return versions.map((version) => [model, version, "", count]);
  }));
  const result = project({
    idleMinutes: "12", timezone: "Asia/Ho_Chi_Minh", dnsPrimary: "192.0.2.53",
    dnsSecondary: "198.51.100.53", ntpPrimary: "ntp.example.test", ntpSecondary: "192.0.2.123",
    auditSyslog: "audit_syslog",
  });
  assert.deepEqual(result.issues, []);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].file, "01-baseline.cli");
  const cli = result.blocks[0].cli;
  assert.match(cli, /^configure\nset deviceconfig system hostname lab-pan-01\n/);
  assert.match(cli, /set deviceconfig setting management idle-timeout 12/);
  assert.match(cli, /set deviceconfig setting management admin-lockout lockout-time 10/);
  assert.match(cli, /set deviceconfig system service disable-http yes/);
  assert.match(cli, /set mgt-config password-complexity minimum-length 14/);
  assert.match(cli, /set deviceconfig system timezone Asia\/Ho_Chi_Minh/);
  assert.match(cli, /set deviceconfig system dns-setting servers secondary 198\.51\.100\.53/);
  assert.match(cli, /set deviceconfig system ntp-servers primary-ntp-server ntp-server-address ntp\.example\.test/);
  assert.match(cli, /set deviceconfig setting management audit-tracking send-syslog audit_syslog/);
  assert.match(cli, /set deviceconfig setting management audit-tracking op-commands yes/);
  assert.match(cli, /\nexit\n$/);
  assert.doesNotMatch(cli, /^(?:commit|delete|set deviceconfig system ip-address)/m);
});

test("PA-800, PA-3200 and PA-5200 keep SKU-specific optics, AE limits and exact release bounds", () => {
  for (const [model, last, lastMedia, group, members, version] of [
    ["PA-820", 12, "1 GbE SFP", 6, [11, 12], "11.1.16-h5"],
    ["PA-850", 12, "1/10 GbE SFP/SFP+ · tốc độ theo nhóm 9–12", 6, [11, 12], "11.1.16-h5"],
    ["PA-3220", 20, "1/10 GbE SFP/SFP+", 16, [19, 20], "11.1.16-h5"],
    ["PA-3260", 24, "40 GbE QSFP+", 16, [23, 24], "11.1.16-h5"],
    ["PA-5220", 24, "40 GbE QSFP+", 16, [23, 24], "11.2.16-h2"],
    ["PA-5280", 24, "40/100 GbE QSFP+/QSFP28", 16, [23, 24], "11.2.16-h2"],
  ] as const) {
    const selected = paloalto.devices.find((entry) => entry.model === model && entry.version === version)!;
    assert.equal(selected.ports.at(-1)?.media, lastMedia);
    assert.equal(selected.ports.at(-1)?.name, `ethernet1/${last}`);
    const input: ProjectInput = { device: { ...selected, hostname: "lab-pan" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [] };
    const gen = (id: number, list = members.map((n) => `ethernet1/${n}`).join(",")) => paloalto.generate({ ...input, platform: {
      defaults: "reviewed", aggregate: `ae${id} active ${list} - -`, subinterfaces: `ae${id} 20 192.0.2.1/24 users`,
    } }, selected);
    const valid = gen(group);
    assert.deepEqual(valid.issues, []);
    assert.match(valid.blocks[1].cli, new RegExp(`ethernet1/${last} aggregate-group ae${group}`));
    assert.doesNotMatch(valid.blocks[1].cli, /^(?:commit|delete)|link-speed|breakout/m);
    assert.equal(valid.preflight.includes("show system setting ports-9-12-speed"), model === "PA-850");
    assert.doesNotMatch(valid.blocks.map(({ cli }) => cli).join("\n"), /set system setting ports-9-12-speed|request restart/);
    assert.equal(gen(group + 1).blocks.length, 1);
    assert.equal(gen(group, `ethernet1/${last},ethernet1/${last + 1}`).blocks.length, 1);
  }
});

test("affected PAN-OS versions preserve exact review export and identify the CVE-2026-0331 fix", () => {
  for (const [model, version, fixed] of [
    ["PA-850", "11.1.16-h1", "11.1.16-h5"],
    ["PA-3260", "11.1.16-h2", "11.1.16-h5"],
    ["PA-5220", "11.2.15", "11.2.16-h2"],
  ] as const) {
    const selected = paloalto.devices.find((entry) => entry.model === model && entry.version === version)!;
    const input: ProjectInput = { device: { ...selected, hostname: "lab-pan" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [], platform: { defaults: "reviewed", layer3: "ethernet1/3 192.0.2.1/24 test" } };
    const output = paloalto.generate(input, selected);
    assert.deepEqual(output.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
    assert.equal(output.issues.length, 1);
    assert.equal(output.issues[0].severity, "warning");
    assert.ok(output.issues[0].message.includes(version) && output.issues[0].message.includes(fixed));
    assert.ok(output.checks.some((check) => check.includes("CVE-2026-0331") && check.includes(fixed)));
    assert.ok(selected.sources.some(({ url }) => url === "https://security.paloaltonetworks.com/CVE-2026-0331"));
  }
});

test("native QSFP and lower speed ports cannot share an AE group", () => {
  for (const [model, qsfp, other] of [
    ["PA-3260", 21, 20], ["PA-5220", 21, 20], ["PA-5250", 21, 20], ["PA-5260", 21, 20],
    ["PA-5280", 21, 20], ["PA-3430", 35, 26], ["PA-3440", 35, 26],
  ] as const) {
    const selected = paloalto.devices.find((entry) => entry.model === model)!;
    const input: ProjectInput = { device: { ...selected, hostname: "lab-pan" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [] };
    const generate = (first: number, second: number) => paloalto.generate({ ...input, platform: {
      defaults: "reviewed", aggregate: `ae1 active ethernet1/${first},ethernet1/${second} - -`,
    } }, selected);
    assert.deepEqual(generate(qsfp, qsfp + 1).blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
    assert.deepEqual(generate(other - 1, other).blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
    const mixed = generate(qsfp, other);
    assert.deepEqual(mixed.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    assert.ok(mixed.issues.some(({ path, severity, message }) =>
      path === "platform.aggregate" && severity === "error" && message.includes("không có tốc độ chung")));
  }
});

test("VM-Series cloud profiles stage ENI/VNIC Layer 3, preserve management and reject unsupported changes", () => {
  const entries = paloalto.devices.filter(({ cloudProvider }) => cloudProvider === "AWS" || cloudProvider === "OCI");
  assert.equal(entries.length, 16);
  for (const device of entries) {
    const aws = device.cloudProvider === "AWS";
    assert.deepEqual(entries.filter(({ model }) => model === device.model).map(({ version }) => version),
      aws ? ["11.1.16-h5", "11.1.16-h1"] : ["11.2.16-h2", "11.2.15"]);
    assert.deepEqual(device.ports.map(({ name, physical, vlan, lacp }) => [name, physical, vlan, lacp]), [
      ["management", false, false, false], ["ethernet1/1", true, false, false], ["ethernet1/2", true, false, false],
    ]);
    assert.ok(paloalto.fieldsForDevice!(device).every(({ key }) => !["vwireConfirmed", "aggregate", "subinterfaces"].includes(key)));
    const layer3 = `ethernet1/1 192.0.2.10/24 untrust\nethernet1/2 ${aws ? "dhcp" : "198.51.100.10/24"} trust`;
    const input: ProjectInput = { device: { ...device, hostname: "lab-cloud" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [], platform: { defaults: "reviewed", layer3 } };
    const generate = (fields: Record<string, string> = {}) => paloalto.generate({ ...input, platform: { ...input.platform, ...fields } }, device);
    const result = generate();
    assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), []);
    if (aws) {
      assert.ok(device.sources.some(({ url }) => url.endsWith("/create-custom-ami")));
      assert.equal(result.issues.some(({ message }) => message.includes("CVE-2026-0331")), device.version === "11.1.16-h1");
      if (device.version === "11.1.16-h5") assert.ok(result.checks.some((check) => check.includes("AMI BYOL")));
    }
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
    const cli = result.blocks[1].cli;
    assert.match(cli, /ethernet1\/1 layer3 ip 192\.0\.2\.10\/24/);
    assert.match(cli, /set network virtual-router default interface \[ ethernet1\/1 ethernet1\/2 \]/);
    assert.match(cli, /set zone trust network layer3 \[ ethernet1\/2 \]/);
    assert.match(cli, aws ? /ethernet1\/2 layer3 dhcp-client enable yes\n.* dhcp-client create-default-route no/ : /ethernet1\/2 layer3 ip 198\.51\.100\.10\/24/);
    assert.doesNotMatch(cli, /^(?:commit|delete|set deviceconfig|set rulebase)|dhcp-client create-default-route yes/m);
    assert.ok(result.preflight.includes("debug show vm-series interfaces all"));
    assert.ok(result.preflight.includes("show routing route"));
    assert.deepEqual(result.preflight.slice(-7), ["configure", "show network interface ethernet ethernet1/1",
      "show network interface ethernet ethernet1/2", "show network virtual-wire", "show zone", "show network virtual-router", "exit"]);
    assert.equal(result.preflight.includes("show dhcp client state all"), aws);
    for (const override of [
      { defaults: "" }, { defaults: "removeFactoryVwire", vwireConfirmed: "yes" },
      { defaults: "removeFactoryVwire", layer3: "" }, { vwireConfirmed: "yes" },
      { aggregate: "ae1 active ethernet1/1,ethernet1/2 - -" }, { subinterfaces: "ethernet1/1 20 198.51.100.1/24 app" },
      { layer3: "management 192.0.2.10/24 untrust" }, { layer3: "ethernet1/3 192.0.2.10/24 untrust" },
      { layer3: "ethernet1/1 - -" }, { layer3: "ethernet1/1 dhcp trust\nset admin bad" },
      { layer3: "ethernet1/1 192.0.2.10/24 trust\nethernet1/2 192.0.2.20/24 untrust" },
      ...(!aws ? [{ layer3: "ethernet1/1 dhcp untrust" }] : []),
    ] as Record<string, string>[]) {
      const rejected = generate(override);
      assert.ok(rejected.issues.some(({ severity }) => severity === "error"), JSON.stringify(override));
      assert.deepEqual(rejected.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("GCP accepts one DHCP default route in PAN-OS 11.2 and limits cloud 12.1 to management baseline", () => {
  const entries = paloalto.devices.filter(({ cloudProvider }) => cloudProvider === "GCP");
  assert.equal(entries.length, 12);
  for (const device of entries) {
    const layer3 = "ethernet1/1 dhcp-default untrust\nethernet1/2 dhcp trust";
    const input: ProjectInput = { device: { ...device, hostname: "lab-cloud" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [], platform: { defaults: "reviewed", layer3 } };
    const output = paloalto.generate(input, device);
    if (device.version === "12.1.10-h4") {
      assert.deepEqual(output.blocks.map(({ file }) => file), ["01-baseline.cli"]);
      assert.ok(device.ports.every(({ physical }) => !physical));
      assert.ok(paloalto.fieldsForDevice!(device).every(({ section }) => section !== "interfaces"));
      continue;
    }
    assert.equal(device.cloudProvider, "GCP");
    assert.deepEqual(output.issues.filter(({ severity }) => severity === "error"), []);
    assert.match(output.blocks[1].cli, /ethernet1\/1 layer3 dhcp-client create-default-route yes/);
    assert.match(output.blocks[1].cli, /ethernet1\/2 layer3 dhcp-client create-default-route no/);
    for (const bad of [layer3.replace("dhcp trust", "dhcp-default trust"), layer3.replace("dhcp trust", "192.0.2.10/24 trust")]) {
      const rejected = paloalto.generate({ ...input, platform: { ...input.platform, layer3: bad } }, device);
      assert.ok(rejected.issues.some(({ severity }) => severity === "error"));
      assert.deepEqual(rejected.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("Azure 11.2.16-h2 stages reviewed non-MANA NICs with DHCP and leaves routing policy explicit", () => {
  const entries = paloalto.devices.filter(({ cloudProvider }) => cloudProvider === "Azure");
  assert.deepEqual(entries.map(({ model, version, build }) => [model, version, build]),
    ["VM-100", "VM-300", "VM-500", "VM-700"].flatMap((model) =>
      ["12.1.10-h4", "11.2.16-h2"].map((version) => [`${model}-Azure`, version, ""])));
  for (const device of entries) {
    const ready = { defaults: "reviewed", azureNicReviewed: "yes", layer3: "ethernet1/1 dhcp untrust\nethernet1/2 dhcp trust" };
    const run = (platform: Record<string, string>) => paloalto.generate({
      device: { ...device, hostname: "lab-azure" }, profile: "standard", baseline: {},
      physical: [], aggregates: [], vlans: [], platform,
    }, device);
    const result = run(ready);
    const fields = paloalto.fieldsForDevice!(device);
    if (device.version === "12.1.10-h4") {
      assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
      assert.ok(device.ports.every(({ physical }) => !physical));
      assert.ok(fields.every(({ section }) => section !== "interfaces"));
      continue;
    }
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
    assert.deepEqual(device.ports.map(({ name, physical, vlan, lacp }) => [name, physical, vlan, lacp]), [
      ["management", false, false, false], ["ethernet1/1", true, false, false], ["ethernet1/2", true, false, false],
    ]);
    assert.ok(fields.some(({ key }) => key === "azureNicReviewed"));
    assert.ok(!fields.some(({ key }) => ["aggregate", "subinterfaces", "vwireConfirmed"].includes(key)));
    const cli = result.blocks[1].cli;
    assert.match(cli, /ethernet1\/1 layer3 dhcp-client enable yes\n.*ethernet1\/1 layer3 dhcp-client create-default-route no/);
    assert.match(cli, /ethernet1\/2 layer3 dhcp-client enable yes\n.*ethernet1\/2 layer3 dhcp-client create-default-route no/);
    assert.match(cli, /^set network virtual-router default interface \[ ethernet1\/1 ethernet1\/2 \]$/m);
    assert.match(cli, /^set zone trust network layer3 \[ ethernet1\/2 \]$/m);
    assert.doesNotMatch(cli, /create-default-route yes|management|^delete|^commit|routing-table|rulebase/m);
    assert.ok(result.preflight.includes("debug show vm-series system platform-info"));
    assert.ok(result.preflight.includes("debug show vm-series interfaces all"));
    assert.ok(result.checks.some((check) => check.includes("MANA") && check.includes("12.1.7-h2")));
    assert.ok(device.sources.some(({ url }) => url.endsWith("accelerated-networking-mana-network-virtual-appliance-opt-out")));
    const invalid: Record<string, string>[] = [
      { azureNicReviewed: "" }, { azureNicReviewed: "unknown" }, { defaults: "" },
      { layer3: "ethernet1/1 dhcp-default untrust" }, { layer3: "ethernet1/1 192.0.2.10/24 untrust" },
      { layer3: "management dhcp untrust" }, { layer3: "ethernet1/3 dhcp untrust" },
      { aggregate: "ae1 active ethernet1/1,ethernet1/2 - -" }, { subinterfaces: "ethernet1/1 20 192.0.2.1/24 untrust" },
      { defaults: "removeFactoryVwire", vwireConfirmed: "yes" },
    ];
    for (const override of invalid) {
      const rejected = run({ ...ready, ...override });
      assert.ok(rejected.issues.some(({ severity }) => severity === "error"));
      assert.deepEqual(rejected.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
    assert.deepEqual(run({}).issues, []);
    assert.deepEqual(run({}).blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("VM-Series profiles use hypervisor port bounds and reject cleanup, aggregation or unconfirmed vNICs", () => {
  const vms = paloalto.devices.filter(({ hypervisor }) => hypervisor);
  for (const [model, hypervisor, lastPort] of [["VM-100-ESXi", "ESXi", 9], ["VM-300-KVM", "KVM", 24], ["VM-100-Hyper-V", "Hyper-V", 7]] as const) {
    const entries = vms.filter((entry) => entry.model === model);
    assert.deepEqual(entries.map(({ version }) => version),
      hypervisor === "Hyper-V" ? ["11.2.16-h2", "11.2.15"] : ["11.2.16-h2", "11.2.15", "11.1.16-h5", "11.1.16-h1"]);
    const device = entries.find(({ version }) => version === (hypervisor === "Hyper-V" ? "11.2.16-h2" : "11.1.16-h5"))!;
    if (hypervisor !== "Hyper-V") assert.ok(device.sources.some(({ url }) => url.endsWith("/upgrade/upgrade-pan-os")));
    assert.equal(device.ports.filter(({ physical }) => physical).length, lastPort);
    assert.equal(device.ports.some(({ lacp }) => lacp), false);
    assert.ok(paloalto.fieldsForDevice!(device).every(({ key }) => key !== "vwireConfirmed" && key !== "aggregate"));
    const design = { defaults: "reviewed", layer3: `ethernet1/${lastPort} - -`,
      subinterfaces: `ethernet1/${lastPort} 20 192.0.2.1/24 users` };
    const generate = (fields: Record<string, string>) => paloalto.generate({
      device: { ...device, hostname: "lab-vm-01" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [], platform: { ...design, ...fields },
    }, device);
    const output = generate({});
    assert.deepEqual(output.issues, []);
    if (device.hypervisor === "Hyper-V") {
      assert.ok(output.preflight.includes("show interface all"));
      assert.ok(output.checks.some((check) => check.includes("tắt SR-IOV")));
    } else {
      assert.ok(output.preflight.includes("debug show vm-series interfaces all"));
    }
    assert.match(output.blocks[1].cli, /tag 20/);
    for (const override of [
      { defaults: "" }, { defaults: "removeFactoryVwire", vwireConfirmed: "yes" },
      { layer3: "management 192.0.2.1/24 users" },
      { layer3: `ethernet1/${lastPort + 1} 192.0.2.1/24 users` },
      { aggregate: "ae1 active ethernet1/1,ethernet1/2 - -" },
    ] as Record<string, string>[]) {
      assert.deepEqual(generate(override).blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("PA rugged profiles generate Ethernet L3 and VLAN only on eligible wired ports", () => {
  for (const [model, count, first, last, failOpen, fiber] of [
    ["PA-410R", 6, 3, 6, [1, 2], [5, 6]], ["PA-410R-5G", 6, 3, 6, [1, 2], [5, 6]],
    ["PA-450R", 8, 1, 8, [3, 4], [1, 2]], ["PA-450R-5G", 8, 1, 8, [3, 4], [1, 2]],
  ] as const) {
    const entries = paloalto.devices.filter((entry) => entry.model === model);
    assert.deepEqual(entries.map(({ version }) => version), ["11.2.16-h2", "11.1.16-h5", "12.1.10-h4"]);
    for (const device of entries.filter(({ version }) => !version.startsWith("12.1"))) {
      const firstPort = `ethernet1/${first}`;
      const lastPort = `ethernet1/${last}`;
      assert.equal(device.ports.length, count);
      assert.deepEqual(device.ports.filter(({ media }) => media.includes("SFP")).map(({ name }) => name), fiber.map((number) => `ethernet1/${number}`));
      assert.deepEqual(device.ports.filter(({ physical, vlan }) => !physical && !vlan).map(({ name }) => name),
        failOpen.map((number) => `ethernet1/${number}`));
      assert.ok(device.ports.every(({ lacp }) => !lacp));
      const fields = paloalto.fieldsForDevice!(device);
      assert.ok(!fields.some(({ key }) => ["aggregate", "vwireConfirmed"].includes(key)));
      assert.deepEqual(fields.find(({ key }) => key === "defaults")?.options?.map(({ value }) => value), ["reviewed"]);
      const design = { defaults: "reviewed", layer3: `${firstPort} 192.0.2.1/24 trust\n${lastPort} - -`,
        subinterfaces: `${lastPort} 20 198.51.100.1/24 users` };
      const generate = (overrides: Record<string, string> = {}) => paloalto.generate({
        device: { ...device, hostname: "lab-rugged" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
        platform: { ...design, ...overrides },
      }, device);
      const result = generate();
      assert.deepEqual(result.issues, []);
      assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli", "02-interfaces.cli"]);
      assert.deepEqual(result.preflight.slice(-6),
        ["configure", "show network interface ethernet", "show network virtual-wire", "show zone", "show network virtual-router", "exit"]);
      assert.ok(result.blocks[1].cli.includes(`set network interface ethernet ${lastPort} layer3 units ${lastPort}.20 tag 20`));
      assert.ok(result.checks.some((check) => check.includes("fail-open")));
      const invalidDesigns: Record<string, string>[] = [
        { defaults: "" }, { defaults: "removeFactoryVwire", vwireConfirmed: "yes" },
        { layer3: `ethernet1/${failOpen[0]} - -`, subinterfaces: `ethernet1/${failOpen[0]} 20 198.51.100.1/24 users` },
        { layer3: `ethernet1/${count + 1} 192.0.2.1/24 trust` },
        { aggregate: `ae1 active ${firstPort},${lastPort} - -` },
      ];
      for (const overrides of invalidDesigns) {
        const invalid = generate(overrides);
        assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
        assert.ok(invalid.issues.some(({ severity }) => severity === "error"));
      }
    }
  }
  const entries = paloalto.devices.filter(({ model }) => model === "PA-455R-5G");
  assert.deepEqual(entries.map(({ version }) => version), ["12.1.10-h4"]);
  const [device] = entries;
  assert.equal(device.ports.length, 8);
  assert.deepEqual(device.ports.filter(({ role }) => role.includes("PoE")).map(({ name }) => name),
    ["ethernet1/5", "ethernet1/6", "ethernet1/7", "ethernet1/8"]);
  assert.ok(device.ports.every(({ physical, vlan, lacp }) => !physical && !vlan && !lacp));
  assert.ok(paloalto.fieldsForDevice!(device).every(({ section }) => section !== "interfaces"));
  const result = paloalto.generate({ device: { ...device, hostname: "lab-rugged" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], platform: { layer3: "ethernet1/1 192.0.2.1/24 trust" } }, device);
  assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  assert.ok(result.issues.some(({ severity }) => severity === "error"));
});

test("PA-455-5G uses two combo ports and its documented firmware floor and AE range", () => {
  const entries = paloalto.devices.filter(({ model }) => model === "PA-455-5G");
  assert.deepEqual(entries.map(({ version }) => version), ["11.2.16-h2", "11.2.15", "12.1.10-h4"]);
  const device = entries[0];
  assert.deepEqual(device.ports.filter(({ media }) => media.includes("SFP")).map(({ name }) => name), ["ethernet1/1", "ethernet1/2"]);
  const input: ProjectInput = { device: { ...device, hostname: "lab-pa-455" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], platform: { defaults: "reviewed", aggregate: "ae8 active ethernet1/7,ethernet1/8 - -" } };
  assert.match(paloalto.generate(input, device).blocks[1].cli, /aggregate-group ae8/);
  assert.deepEqual(paloalto.devices.filter(({ model }) => model === "VM-100-Hyper-V").map(({ version }) => version), ["11.2.16-h2", "11.2.15"]);
});

test("PA-5400 fixed-port models support AE8 and keep native and breakout QSFP ports out of generated CLI", () => {
  const device = paloalto.devices.find(({ model, version }) => model === "PA-5445" && version === "11.2.16-h2")!;
  assert.deepEqual(device.ports.slice(-4).map(({ name, physical }) => [name, physical]),
    [41, 42, 43, 44].map((number) => [`ethernet1/${number}`, false]));
  const result = (ports: string) => paloalto.generate({
    device: { ...device, hostname: "lab-pan-54" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
    platform: { defaults: "reviewed", aggregate: `ae8 active ${ports} - -`, subinterfaces: "ae8 20 192.0.2.1/24 users" },
  }, device);
  const valid = result("ethernet1/23,ethernet1/24");
  assert.deepEqual(valid.issues, []);
  assert.match(valid.blocks[1].cli, /ethernet1\/24 aggregate-group ae8/);
  for (const port of ["ethernet1/25", "ethernet1/41"]) {
    assert.deepEqual(result(`ethernet1/23,${port}`).blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("PAN-OS 12.1 renders management baseline and blocks network and cleanup", () => {
  const selected = paloalto.devices.find(({ model, version }) => model === "PA-520" && version === "12.1.10-h4")!;
  assert.equal(selected.ports.length, 8);
  assert.ok(selected.ports.every(({ lacp, vlan, physical }) => !lacp && !vlan && !physical));
  assert.ok(paloalto.fieldsForDevice!(selected).every(({ section }) => section !== "interfaces"));
  const input: ProjectInput = {
    device: { ...selected, hostname: "lab-pan-12" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [],
    platform: { dnsPrimary: "192.0.2.53", defaults: "removeFactoryVwire", layer3: "ethernet1/1 192.0.2.1/24 trust" },
  };
  const result = paloalto.generate(input, selected);
  assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  assert.deepEqual(result.issues.map(({ path }) => path), ["platform.layer3", "platform.defaults"]);
  assert.match(result.blocks[0].cli, /set deviceconfig system dns-setting servers primary 192\.0\.2\.53/);
  assert.doesNotMatch(result.blocks[0].cli, /set network|delete|commit/);
  assert.deepEqual(result.preflight, ["show system info", "show config diff", "show config candidate"]);
  const networkControl = result.controls?.find(({ id }) => id === "pan12Network");
  assert.equal(networkControl?.status, "manual");
  assert.ok(networkControl?.url?.endsWith("/deleted-set-commands-12-1"));
  assert.ok(result.checks.some((check) => check.includes("subinterface 802.1Q") && check.includes("lệnh đã loại")));
  assert.ok(result.checks.some((check) => check.includes("ethernet1/1–2") && check.includes("Web UI")));
  assert.ok(selected.sources.some(({ url }) => url.endsWith("/layer-3-interface")));
  for (const [key, value] of Object.entries({
    aggregate: "ae1 active ethernet1/3,ethernet1/4 - -",
    subinterfaces: "ethernet1/3 20 198.51.100.1/24 users",
    vwireConfirmed: "yes", virtualRouter: "inside-vr",
  })) {
    const stale = paloalto.generate({ ...input, platform: { [key]: value } }, selected);
    assert.deepEqual(stale.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    assert.deepEqual(stale.issues.map(({ path }) => path), [`platform.${key}`]);
  }
});

test("PA-500 catalog matches native copper and optical boundaries without enabling network export", () => {
  const models = { "PA-501": 7, "PA-505": 7, "PA-510": 8, "PA-520": 8, "PA-520-5G": 10, "PA-540": 10,
    "PA-545-POE": 16, "PA-550": 16, "PA-555-POE": 16, "PA-560": 24 };
  for (const [model, count] of Object.entries(models)) {
    const [device, ...otherReleases] = paloalto.devices.filter((entry) => entry.model === model);
    assert.equal(otherReleases.length, 0);
    assert.equal(device.version, "12.1.10-h4");
    assert.equal(device.ports.length, count);
    assert.ok(device.ports.every(({ physical, vlan, lacp }) => !physical && !vlan && !lacp));
  }
  const pa560 = paloalto.devices.find(({ model }) => model === "PA-560")!;
  assert.equal(pa560.ports[15].media, "RJ45 10/100/1000");
  assert.equal(pa560.ports[16].media, "1 GbE SFP");
  assert.equal(pa560.ports[20].media, "1/10 GbE SFP/SFP+");
});

test("PAN-OS factory cleanup is explicit, scoped to the known virtual wire and ordered before network", () => {
  const layer3 = "ethernet1/1 192.0.2.1/24 trust";
  const absent = project({ layer3, defaults: "reviewed" });
  assert.ok(absent.blocks.every(({ file }) => file !== "00-factory-cleanup.cli"));
  const pending = project({ layer3, defaults: "removeFactoryVwire" });
  assert.deepEqual(pending.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  assert.ok(pending.preflight.includes("show rulebase security rules rule1"));
  const result = project({ layer3, defaults: "removeFactoryVwire", vwireConfirmed: "yes" });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.blocks.map(({ file }) => file), ["00-factory-cleanup.cli", "01-baseline.cli", "02-interfaces.cli"]);
  assert.equal(result.blocks[0].cli, [
    "configure", "delete rulebase security rules rule1", "delete network virtual-wire default-vwire",
    "delete zone trust", "delete zone untrust", "delete network interface ethernet ethernet1/1",
    "delete network interface ethernet ethernet1/2", "exit", "",
  ].join("\n"));
  assert.ok(result.preflight.includes("show network virtual-wire default-vwire"));
  for (const vwireConfirmed of ["", "yes"]) {
    const invalidDns = project({ layer3, defaults: "removeFactoryVwire", vwireConfirmed, dnsPrimary: "bad!" });
    assert.ok(invalidDns.issues.some(({ path }) => path === "platform.dnsPrimary"));
    assert.deepEqual(invalidDns.blocks, vwireConfirmed ? result.blocks.filter(({ file }) => file !== "01-baseline.cli") : []);
    assert.equal(invalidDns.previewBlocks?.find(({ file }) => file === "02-interfaces.cli")?.cli, result.blocks[2].cli);
    assert.ok(!invalidDns.previewBlocks?.some(({ file }) => file === "00-factory-cleanup.cli"));
  }
  const invalid = project({ layer3: "ethernet1/100 192.0.2.1/24 trust", defaults: "removeFactoryVwire", vwireConfirmed: "yes" });
  assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
});

test("PA-3400 uses native QSFP ports only on PA-3430 and PA-3440", () => {
  for (const model of ["PA-3410", "PA-3420", "PA-3430", "PA-3440"]) {
    const selected = paloalto.devices.find((entry) => entry.model === model)!;
    const qsfp = model === "PA-3430" || model === "PA-3440";
    assert.equal(selected.ports.some(({ name }) => name === "ethernet1/27"), false);
    assert.equal(selected.ports.some(({ name }) => name === "ethernet1/35"), qsfp);
    const input: ProjectInput = {
      device: { ...selected, hostname: "lab-pan-34" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [],
      platform: { defaults: "reviewed", aggregate: "ae8 active ethernet1/35,ethernet1/36 - -" },
    };
    const result = paloalto.generate(input, selected);
    assert.equal(result.blocks.some(({ file }) => file === "02-interfaces.cli"), qsfp);
    assert.ok(selected.ports.find(({ name }) => name === "ethernet1/26")?.media.includes("SFP28"));
  }
});

test("PAN-OS PA-1400 models allow AE8 and port 22, while PA-415 restricts AE and uses port 9", () => {
  for (const [model, goodAe, badAe, lastPort] of [
    ["PA-1410", "ae8", "ae9", 22], ["PA-1420", "ae8", "ae9", 22], ["PA-415", "ae3", "ae4", 9],
  ] as const) {
    const selected = paloalto.devices.find((entry) => entry.model === model)!;
    const platform = {
      defaults: "reviewed",
      aggregate: `${goodAe} active ethernet1/${lastPort - 1},ethernet1/${lastPort} - -`,
    };
    const input: ProjectInput = {
      device: { ...selected, hostname: "lab-pan-02" }, profile: "standard",
      baseline: {}, physical: [], aggregates: [], vlans: [], platform,
    };
    const valid = paloalto.generate(input, selected);
    assert.deepEqual(valid.issues, []);
    assert.match(valid.blocks[1].cli, new RegExp(`aggregate-ethernet ${goodAe}`));
    for (const aggregate of [
      `${badAe} active ethernet1/${lastPort - 1},ethernet1/${lastPort} - -`,
      `${goodAe} active ethernet1/${lastPort},ethernet1/${lastPort + 1} - -`,
    ]) {
      const invalid = paloalto.generate({ ...input, platform: { ...platform, aggregate } }, selected);
      assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
    }
  }
});

test("PAN-OS L3, LACP and tagged subinterface produce native zones and virtual router", () => {
  const result = project({
    defaults: "reviewed", virtualRouter: "edge-vr", layer3: "ethernet1/3 192.0.2.1/24 trust",
    aggregate: "ae1 active ethernet1/4,ethernet1/5 - -\nae4 passive ethernet1/6,ethernet1/7 203.0.113.1/24 edge",
    subinterfaces: "ae1 100 198.51.100.1/24 app",
  });
  assert.deepEqual(result.issues, []);
  const cli = result.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(cli, /^configure\nset network interface ethernet ethernet1\/3 layer3 ip 192\.0\.2\.1\/24\n/);
  assert.match(cli, /set network interface aggregate-ethernet ae1 layer3 lacp mode active/);
  assert.match(cli, /set network interface ethernet ethernet1\/4 aggregate-group ae1/);
  assert.match(cli, /set network interface aggregate-ethernet ae4 layer3 lacp mode passive/);
  assert.match(cli, /set network interface aggregate-ethernet ae1 layer3 units ae1\.100 tag 100/);
  assert.match(cli, /set network interface aggregate-ethernet ae1 layer3 units ae1\.100 ip 198\.51\.100\.1\/24/);
  assert.match(cli, /set network virtual-router edge-vr interface \[ ethernet1\/3 ae4 ae1\.100 \]/);
  assert.match(cli, /set zone app network layer3 \[ ae1\.100 \]/);
  assert.doesNotMatch(cli, /^(?:commit|delete|set rulebase)/m);
});

test("PAN-OS network errors preserve baseline and reject unsafe or conflicting requests", () => {
  for (const [key, fields] of [
    ["defaults", { defaults: "", layer3: "ethernet1/1 192.0.2.1/24 trust" }],
    ["layer3", { layer3: "ethernet1/9 192.0.2.1/24 trust" }],
    ["layer3", { layer3: "ethernet1/3 192.0.2.1/24 trust\nethernet1/4 192.0.2.2/24 trust" }],
    ["layer3", { layer3: "ethernet1/3 192.0.2.1/24 trust;commit" }],
    ["aggregate", { aggregate: "ae5 active ethernet1/4,ethernet1/5 - -" }],
    ["aggregate", { aggregate: "ae1 active ethernet1/4,ethernet1/4 - -" }],
    ["aggregate", { aggregate: "ae1 active ethernet1/3,ethernet1/4 - -", layer3: "ethernet1/3 192.0.2.1/24 trust" }],
    ["subinterfaces", { subinterfaces: "ae1 100 198.51.100.1/24 app" }],
    ["subinterfaces", { layer3: "ethernet1/3 - -", subinterfaces: "ethernet1/3 4095 198.51.100.1/24 app" }],
  ] as const) {
    const values: Record<string, string> = { defaults: "reviewed" };
    Object.assign(values, fields);
    const result = project(values);
    assert.ok(result.issues.some(({ path }) => path === `platform.${key}`), key);
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("Standalone PAN-OS previews valid network before candidate verification", () => {
  const layer3 = "ethernet1/3 192.0.2.1/24 trust";
  const pending = project({ layer3 });
  assert.ok(pending.issues.some(({ path }) => path === "platform.defaults"));
  assert.deepEqual(pending.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  assert.equal(pending.previewBlocks?.find(({ file }) => file === "02-interfaces.cli")?.cli,
    project({ layer3, defaults: "reviewed" }).blocks.find(({ file }) => file === "02-interfaces.cli")?.cli);
  assert.equal(project({ layer3: "ethernet1/9 192.0.2.1/24 trust" }).previewBlocks, undefined);
});

test("PAN-OS baseline rejects malformed DNS/NTP and hostname without emitting partial CLI", () => {
  for (const [fields, hostname] of [
    [{ dnsPrimary: "999.0.0.1" }, "lab-pan-01"],
    [{ ntpSecondary: "ntp.example.test" }, "lab-pan-01"],
    [{ ntpPrimary: "ntp.example.test\ncommit" }, "lab-pan-01"],
    [{ auditSyslog: "name;commit" }, "lab-pan-01"],
    [{}, "lab-pan-01\ncommit"],
  ] as const) {
    const result = project(fields, hostname);
    assert.ok(result.issues.length);
    assert.deepEqual(result.blocks, []);
  }
});
