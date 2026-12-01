import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { fortiswitch } from "../src/platforms/fortiswitch.ts";

const [fs124f, fs148f] = fortiswitch.devices;

function project(platform: Record<string, string> = {}, device = fs124f): ProjectInput {
  return { device: { ...device, hostname: "lab-fsw-01" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
    platform: { factoryReviewed: "yes", ...platform } };
}

test("standalone FortiSwitch previews valid VLAN and LACP while the management timeout is invalid", () => {
  const design = { vlans: "20,Users", ports: "port1,access,20", lacp: "uplink,active,port25+port26,access,20" };
  const ready = generate(project(design));
  const network = ready.files.find(({ name }) => name === "02-interfaces.cli")?.text;
  assert.ok(network);
  for (const factoryReviewed of ["yes", ""]) {
    const input = project({ ...design, timeout: "31", factoryReviewed });
    const result = generate(input);
    assert.ok(result.issues.some(({ path }) => path === "platform.timeout"));
    const downloads = result.files.filter(({ name }) => name.endsWith(".cli"));
    assert.deepEqual(downloads.map(({ name }) => name), factoryReviewed ? ["02-interfaces.cli"] : []);
    const preview = result.previewBlocks.find(({ file }) => file === "02-interfaces.cli")?.cli;
    assert.equal(downloads[0]?.text ?? preview, network);
    assert.ok(!result.previewBlocks.some(({ file }) => file === "01-baseline.cli"));

    const invalidPort = generate(project({ ...input.platform, ports: "port29,access,20" }));
    assert.deepEqual(invalidPort.previewBlocks, []);
    assert.ok(!invalidPort.files.some(({ name }) => name.endsWith(".cli")));
    const invalidHost = generate({ ...input, device: { ...input.device, hostname: "" } });
    assert.deepEqual(invalidHost.previewBlocks, []);
    assert.ok(!invalidHost.files.some(({ name }) => name.endsWith(".cli")));
  }
});

test("FortiSwitch expands access and trunk ranges to native/tagged configuration for each eligible port", () => {
  const design = { vlans: "20,Users\n30,Native", lacp: "uplink,active,port27+port28,trunk,20+30,30" };
  const ranged = fortiswitch.generate(project({ ...design, ports: "port1-24,access,20\nport25-26,trunk,20+30,30" }), fs124f);
  const accessRows = Array.from({ length: 24 }, (_, index) => `port${index + 1},access,20`);
  const explicit = fortiswitch.generate(project({ ...design, ports:
    [...accessRows, "port25,trunk,20+30,30", "port26,trunk,20+30,30"].join("\n") }), fs124f);
  assert.deepEqual(ranged.issues, []);
  assert.deepEqual(ranged.blocks, explicit.blocks);
  const cli = ranged.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli ?? "";
  assert.match(cli, /edit "port24"\n        set native-vlan 20\n        unset untagged-vlans\n        unset allowed-vlans/);
  assert.match(cli, /edit "port26"\n        set native-vlan 30\n        unset untagged-vlans\n        set allowed-vlans 20/);

  const large = fortiswitch.generate(project({ ...design, lacp: "", ports: "port49-52,trunk,20+30,30" }, fs148f), fs148f);
  assert.deepEqual(large.issues, []);
  assert.match(large.blocks[1].cli, /edit "port52"\n        set native-vlan 30/);
});

test("FortiSwitch blocks reserved, out-of-model and overlapping range members", () => {
  const design = { vlans: "20,Users", lacp: "uplink,active,port27+port28,access,20" };
  for (const [ports, issueField, reason] of [
    ["port27-29,access,20", "ports", /port29/],
    ["internal-5,access,20", "ports", /./],
    ["port1-6,access,20\nport6-8,access,20", "ports", /port6 đã gán/],
    ["port25-27,access,20", "lacp", /port27 đã gán/],
  ] as const) {
    const result = fortiswitch.generate(project({ ...design, ports }), fs124f);
    assert.ok(result.issues.some(({ path, message }) => path === `platform.${issueField}` && reason.test(message)), ports);
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
});

test("FortiSwitch registers exact standalone builds and adds the 108F family on 7.6.8", () => {
  const existing = ["FS-124F", "FS-148F", "FS-124F-POE", "FS-124F-FPOE", "FS-148F-POE", "FS-148F-FPOE", "FS-124G", "FS-124G-FPOE"];
  const campus = ["FS-224E", "FS-224E-POE", "FS-248E-POE", "FS-248E-FPOE", "FS-424E", "FS-424E-POE", "FS-424E-FPOE",
    "FS-424E-FIBER", "FS-448E", "FS-448E-POE", "FS-448E-FPOE"];
  assert.deepEqual(fortiswitch.devices.map(({ model, version, build, os }) => [model, version, build, os]), [
    ...[...existing, ...campus].map((model) => [model, "7.6.6", "1137", "FortiSwitchOS"]),
    ...[...existing, "FS-108F", "FS-108F-POE", "FS-108F-FPOE", ...campus].map((model) => [model, "7.6.8", "1164", "FortiSwitchOS"]),
  ]);
  for (const [device, copper] of [[fs124f, 24], [fs148f, 48]] as const) {
    assert.equal(device.ports.length, copper + 4);
    assert.ok(device.ports.every(({ name, media, lacp }, index) => name === `port${index + 1}` && lacp &&
      media.endsWith(index < copper ? "RJ45" : "SFP+")));
  }
  assert.equal(fortiswitch.generate(project({}, { ...fs124f, build: "1136" }), fs124f).blocks.length, 0);
  assert.equal(fortiswitch.generate(project({}, fs148f), fs124f).blocks.length, 0);
});

test("FortiSwitch 2xxE and 4xxE keep dedicated management and unlike media out of data LACP", () => {
  for (const [model, accessCount, accessMedia, uplinkMedia] of [
    ["FS-224E-POE", 24, "RJ45", "SFP"], ["FS-248E-FPOE", 48, "RJ45", "SFP"],
    ["FS-424E-FIBER", 24, "SFP", "SFP+"], ["FS-448E-POE", 48, "RJ45", "SFP+"],
  ] as const) {
    const device = fortiswitch.devices.find((entry) => entry.model === model && entry.version === "7.6.8")!;
    const data = device.ports.filter(({ physical }) => physical);
    const max = accessCount + 4;
    assert.equal(data.length, max, model);
    assert.ok(data.every(({ name, media }, index) => name === `port${index + 1}` &&
      media.endsWith(index < accessCount ? accessMedia : uplinkMedia)), model);
    assert.ok(device.ports.some(({ name, physical, vlan, lacp }) => name === "mgmt" && !physical && !vlan && !lacp), model);
    const design = { vlans: "20,USERS", ports: `1-${accessCount},access,20`, lacp: `uplink,active,port${max - 1}+port${max},access,20` };
    const ready = fortiswitch.generate(project(design, device), device);
    const preview = fortiswitch.generate(project({ ...design, factoryReviewed: "" }, device), device);
    assert.deepEqual(ready.issues, [], model);
    assert.equal(preview.previewBlocks?.find(({ file }) => file === "02-interfaces.cli")?.cli,
      ready.blocks.find(({ file }) => file === "02-interfaces.cli")?.cli, model);
    for (const patch of [{ ports: `1-${max + 1},access,20` }, { ports: "mgmt,access,20" },
      { ports: "", lacp: `uplink,active,port${accessCount}+port${max},access,20` }]) {
      const blocked = fortiswitch.generate(project({ ...design, ...patch }, device), device);
      assert.deepEqual(blocked.blocks.map(({ file }) => file), ["01-baseline.cli"], model);
    }
  }
});

test("108F standalone uses its ten verified ports and keeps the 7.6.8 readiness checks", () => {
  const device = fortiswitch.devices.find(({ model }) => model === "FS-108F-POE")!;
  assert.equal(device.ports.length, 10);
  assert.ok(device.ports.every(({ media }, index) => media.endsWith(index < 8 ? "RJ45" : "SFP")));
  const design = { vlans: "20,Users", ports: "1-8,access,20", lacp: "uplink,active,port9+port10,access,20" };
  const result = fortiswitch.generate(project(design, device), device);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[1].cli, /set members "port9" "port10"[\s\S]*edit "port8"/);
  assert.ok(result.checks.some((line) => line.includes("1164")));
  assert.ok(result.checks.some((line) => line.includes("65 W")));
  assert.ok(result.checks.some((line) => line.includes("VLAN 1")));
  const invalid = fortiswitch.generate(project({ ...design, ports: "1-11,access,20" }, device), device);
  assert.deepEqual(invalid.blocks.map(({ file }) => file), ["01-baseline.cli"]);
});

test("FortiSwitch distinguishes PoE ranges from data media and emits valid LACP across power classes", () => {
  for (const [model, copper, uplinks, poe, bt, budget] of [
    ["FS-124F-POE", 24, 4, 12, 0, 185], ["FS-124F-FPOE", 24, 4, 24, 0, 370],
    ["FS-148F-POE", 48, 4, 24, 0, 370], ["FS-148F-FPOE", 48, 4, 48, 0, 740],
    ["FS-124G", 24, 6, 0, 0, 0], ["FS-124G-FPOE", 24, 6, 24, 8, 780],
  ] as const) {
    const device = fortiswitch.devices.find((entry) => entry.model === model)!;
    assert.equal(device.ports.length, copper + uplinks);
    assert.equal(device.ports.filter(({ label }) => label.includes("802.3af/at")).length, poe - bt);
    assert.equal(device.ports.filter(({ label }) => label.includes("802.3bt")).length, bt);
    assert.ok(device.ports.every(({ name, label, media }, index) => name === `port${index + 1}` &&
      label.includes("PoE") === (index < poe) && label.includes("PoE++") === (index < bt) &&
      media.endsWith(index < copper ? "RJ45" : "SFP+") && media.includes("2500") === (model.includes("124G") && index < copper)));

    const design = { vlans: "20,Users\n30,Native", lacp: `uplink,active,port${copper + 1}+port${copper + uplinks},trunk,20+30,30\nedge,passive,port1+port${copper},access,20` };
    const result = fortiswitch.generate(project(design, device), device);
    assert.deepEqual(result.issues, []);
    assert.ok(result.blocks[1].cli.includes(`set members "port${copper + 1}" "port${copper + uplinks}"`));
    assert.ok(result.blocks[1].cli.includes(`set members "port1" "port${copper}"`));
    assert.doesNotMatch(result.blocks.map(({ cli }) => cli).join("\n"), /set poe-/);
    if (budget) assert.ok(result.checks.some((check) => check.includes(`${budget} W`)));

    const invalid = fortiswitch.generate(project({ ...design, ports: `port${copper + uplinks + 1},access,20` }, device), device);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.ports"));
    assert.equal(invalid.blocks.length, 1);
  }
});

test("FortiSwitch requires factory standalone confirmation before changing discovery", () => {
  assert.equal(fortiswitch.generate(project({ factoryReviewed: "" }), fs124f).blocks.length, 0);
  const result = fortiswitch.generate(project({ timeout: "10" }), fs124f);
  assert.deepEqual(result.issues, []);
  const [baseline] = result.blocks;
  assert.equal(baseline.file, "01-baseline.cli");
  assert.match(baseline.cli, /set admintimeout 10\n    set strong-crypto enable/);
  assert.match(baseline.cli, /config switch auto-network\n    set status disable\nend/);
  assert.match(baseline.cli, /config switch global\n    set auto-fortilink-discovery disable\n    set auto-isl disable\nend/);
  assert.match(baseline.cli, /config switch-controller global\n    set ac-discovery-type disable\nend/);
  assert.match(baseline.cli, /config system flan-cloud\n    set status disable\nend/);
  assert.doesNotMatch(baseline.cli, /factoryreset|purge|config system interface|set password/);
});

test("FortiSwitch assigns native/tagged VLANs after preparing LACP and its physical ports", () => {
  const design = { vlans: "20,Users\n30,Native\n100,Transit", ports: "port1,access,20\nport2,trunk,20+100+30,30",
    lacp: "uplink,active,port25+port26,trunk,30+20,30" };
  const result = fortiswitch.generate(project(design), fs124f);
  assert.deepEqual(result.issues, []);
  const [, interfaces] = result.blocks;
  assert.equal(interfaces.file, "02-interfaces.cli");
  const { cli } = interfaces;
  const sections = [...cli.matchAll(/^config (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(sections, ["switch vlan", "switch physical-port", "switch trunk", "switch interface"]);
  assert.match(cli, /edit 20\n        set description "Users"/);
  assert.match(cli, /edit "port25"\n        set lldp-profile default/);
  assert.match(cli, /edit "uplink"\n        set mode lacp-active\n        set member-withdrawal-behavior block\n        set members "port25" "port26"/);
  assert.match(cli, /edit "port1"\n        set native-vlan 20\n        unset untagged-vlans\n        unset allowed-vlans\n        set discard-mode all-tagged/);
  assert.match(cli, /edit "port2"\n        set native-vlan 30\n        unset untagged-vlans\n        set allowed-vlans 20,100/);
  assert.match(cli, /edit "uplink"\n        set native-vlan 30\n        unset untagged-vlans\n        set allowed-vlans 20/);
  assert.doesNotMatch(cli.split("config switch interface")[1], /edit "port25"|edit "port26"/);
});

test("FortiSwitch holds network CLI for reserved VLANs, wrong native VLANs and unsafe LACP rows", () => {
  const base = { vlans: "20,Users\n30,Native" };
  for (const platform of [
    { ...base, vlans: "4093,Quarantine" },
    { ...base, vlans: "20,Users\n20,Duplicate" },
    { ...base, ports: "port1,trunk,20+30,40" },
    { ...base, ports: "port29,access,20" },
    { ...base, lacp: "port1,active,port25+port26,access,20" },
    { ...base, lacp: "Uplink,active,port25+port26,access,20\nuplink,active,port27+port28,access,20" },
    { ...base, lacp: "uplink,active,port25+port24,access,20" },
    { ...base, lacp: "uplink,active,port25+port25,access,20" },
    { ...base, ports: "port25,access,20", lacp: "uplink,active,port25+port26,access,20" },
    { ...base, lacp: "uplink,active,port1+port2+port3+port4+port5+port6+port7+port8+port9,access,20" },
  ]) {
    const result = fortiswitch.generate(project(platform), fs124f);
    assert.ok(result.issues.some(({ section }) => section === "interfaces"));
    assert.deepEqual(result.blocks.map(({ file }) => file), ["01-baseline.cli"]);
  }
  const result = fortiswitch.generate(project({ ...base, lacp: "uplink,passive,port49+port52,access,20" }, fs148f), fs148f);
  assert.deepEqual(result.issues, []);
  assert.match(result.blocks[1].cli, /set mode lacp-passive[\s\S]+set members "port49" "port52"/);
});

