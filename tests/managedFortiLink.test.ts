import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { managedFortiSwitchOptions, type ManagedFortiLinkInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { renderManagedFortiLink } from "../src/managedFortiLink.ts";

const controller = devices.find(({ model, version, build }) => model === "FG-201G" && version === "7.6.6" && build === "3652")!;
const settings: ManagedFortiLinkInput = {
  kind: "fortilink-managed",
  switchModel: "FS-124F",
  switchVersion: "7.6.6",
  switchBuild: "1137",
  fortigatePort: "x1",
  switchPort: "port25",
  switchId: "",
  vlans: "",
  ports: "",
  linkReviewed: true,
};

test("managed FortiLink keeps existing membership and services and requires manual authorization", () => {
  const result = renderManagedFortiLink(settings, controller, "lab-fgt-01");
  assert.deepEqual(result.issues, []);
  assert.equal(result.ready, true);
  assert.deepEqual(result.files.map(({ name }) => name),
    ["00-preflight-readonly.txt", "02-fortilink-controller.cli", "review-checklist.md"]);
  assert.equal(result.blocks[0].cli, [
    "config system global", "    set switch-controller enable", "end", "",
    "config system interface", '    edit "fortilink"', "        set auto-auth-extension-device disable",
    "        set fortilink-split-interface disable", "    next", "end", "",
  ].join("\n"));
  assert.match(result.files[0].text, /^show full-configuration system interface fortilink$/m);
  assert.match(result.files[0].text, /^execute switch-controller get-physical-conn standard fortilink$/m);
  assert.doesNotMatch(result.files[0].text, /get-conn-status/);
  assert.match(result.files.at(-1)!.text, /FortiLink trực tiếp \| x1 \| port25/);
  assert.match(result.files.at(-1)!.text, /Authorize đúng switch/);
});

test("VLAN workflow stages existing controller and only assigns verified non-FortiLink ports", () => {
  const design: ManagedFortiLinkInput = {
    ...settings, vlans: "20,USERS\r\n30,SRV\r\n100,TRANSIT",
    ports: "1-3+PORT7, access, 20 \r\nport18-20, trunk, 100 + 30 + 20, 30 ",
    switchId: "S124FTTEST000001", linkReviewed: undefined, switchReviewed: true,
  };
  const result = renderManagedFortiLink(design, controller, "lab-fgt-01");
  assert.deepEqual(result.issues, []);
  assert.equal(result.ready, false, "An online switch must not offer controller bootstrap again.");
  assert.deepEqual(result.files.map(({ name }) => name), ["00-preflight-readonly.txt", "03-fortilink-vlans-ports.cli", "review-checklist.md"]);
  assert.match(result.files[0].text, /^execute switch-controller get-conn-status S124FTTEST000001$/m);
  const cli = result.files.find(({ name }) => name === "03-fortilink-vlans-ports.cli")?.text ?? "";
  assert.ok(cli.indexOf("config system interface") < cli.indexOf("config switch-controller managed-switch"));
  assert.match(cli, /edit "USERS"\n        set vdom "root"\n        set type vlan\n        set interface "fortilink"\n        set vlanid 20/);
  assert.match(cli, /config switch-controller managed-switch\n    edit "S124FTTEST000001"\n        config ports/);
  assert.deepEqual([...cli.matchAll(/edit "(port[\d]+)"/g)].map((match) => match[1]),
    ["port1", "port2", "port3", "port7", "port18", "port19", "port20"]);
  assert.match(cli, /edit "port3"\n\s+set vlan "USERS"\n\s+set discard-mode all-tagged\n\s+set allowed-vlans-all disable\n\s+unset untagged-vlans\n\s+unset allowed-vlans/);
  assert.match(cli, /edit "port20"\n\s+set vlan "SRV"\n\s+set discard-mode none\n\s+set allowed-vlans-all disable\n\s+unset untagged-vlans\n\s+set allowed-vlans "USERS" "TRANSIT"/);
  assert.doesNotMatch(cli, /set ip |set allowaccess|fsw-wan1-admin|config system dhcp server|delete |purge/);

  const reviewNeeded = renderManagedFortiLink({ ...design, linkReviewed: true, switchId: "", switchReviewed: undefined }, controller, "lab-fgt-01");
  assert.ok(reviewNeeded.issues.some(({ path }) => path === "deployment.switchReviewed"));
  assert.deepEqual(reviewNeeded.files.map(({ name }) => name), ["00-preflight-readonly.txt", "02-fortilink-controller.cli", "review-checklist.md"]);

  const inconsistent = renderManagedFortiLink({ ...design, linkReviewed: true }, controller, "lab-fgt-01");
  assert.deepEqual(inconsistent, result);
});

test("managed design rejects reserved VLANs, out-of-model and colliding ranges, and malformed targets", () => {
  const design: ManagedFortiLinkInput = {
    ...settings, switchId: "S124FTTEST000001", switchReviewed: true, vlans: "20,USERS\n30,SRV", ports: "port2,access,20",
  };
  const cases: { patch: Partial<ManagedFortiLinkInput>; field: keyof ManagedFortiLinkInput; line?: number }[] = [
    { patch: { ports: "24-26,access,20" }, field: "ports", line: 1 },
    { patch: { ports: "port25,access,20" }, field: "ports", line: 1 },
    { patch: { ports: "port27-29,access,20" }, field: "ports", line: 1 },
    { patch: { ports: "port5-6,access,20\n\n6,trunk,20+30,30" }, field: "ports", line: 3 },
    { patch: { ports: "port6+6,access,20" }, field: "ports", line: 1 },
    { patch: { ports: "port6,access,20+30" }, field: "ports", line: 1 },
    { patch: { ports: "port1,access,20\nport2,access,30\u001b" }, field: "ports", line: 2 },
    { patch: { ports: "port1,trunk,20+30,40" }, field: "ports", line: 1 },
    { patch: { ports: "port1,trunk,20+30+30,30" }, field: "ports", line: 1 },
    ...["1", "4088", "4092", "4094", "4095"].map((id) => ({
      patch: { vlans: `20,USERS\n${id},DO-NOT-USE` }, field: "vlans" as const, line: 2,
    })),
    { patch: { vlans: "20,USERS\n30,RSPAN" }, field: "vlans", line: 2 },
    { patch: { vlans: "20,USERS\n30,X1" }, field: "vlans", line: 2 },
    { patch: { vlans: "20,USERS\n30,users" }, field: "vlans", line: 2 },
    { patch: { vlans: "20,USERS\n20,SECOND" }, field: "vlans", line: 2 },
    { patch: { switchId: 'S124FTTEST000001"\nend' }, field: "switchId" },
    { patch: { switchId: "S124FTTEST" }, field: "switchId" },
  ];
  for (const { patch, field, line } of cases) {
    const result = renderManagedFortiLink({ ...design, ...patch }, controller, "lab-fgt-01");
    assert.equal(result.ready, false, JSON.stringify(patch));
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${field}` && issue.line === line), JSON.stringify(patch));
    assert.equal(result.files.some(({ name }) => name === "02-fortilink-controller.cli"), false);
    assert.equal(result.files.some(({ name }) => name === "03-fortilink-vlans-ports.cli"), false);
  }
});

test("FortiLink direct shows controller and VLAN CLI before review, appending ports after a valid Switch ID", () => {
  const design = { ...settings, linkReviewed: undefined, vlans: "20,USERS", ports: "1-3,access,20" };
  const preview = renderManagedFortiLink(design, controller, "lab-fgt-01");
  const [prepare, network] = preview.previewBlocks ?? [];
  assert.match(prepare.cli, /set fortilink-split-interface disable/);
  assert.doesNotMatch(prepare.cli, /set member|set ip |purge/);
  assert.match(network.cli, /edit "USERS"[\s\S]*set vlanid 20/);
  assert.doesNotMatch(network.cli, /config switch-controller managed-switch/);
  assert.ok(preview.files.every(({ name }) => !name.endsWith(".cli")));

  const knownSwitch = { ...design, switchId: "S124FTTEST000001" };
  const known = renderManagedFortiLink(knownSwitch, controller, "lab-fgt-01");
  const actual = renderManagedFortiLink({ ...knownSwitch, switchReviewed: true }, controller, "lab-fgt-01");
  const ports = known.previewBlocks?.find(({ file }) => file === "03-fortilink-vlans-ports.cli")?.cli;
  assert.match(ports ?? "", /edit "S124FTTEST000001"[\s\S]*edit "port3"/);
  assert.equal(ports, actual.files.find(({ name }) => name === "03-fortilink-vlans-ports.cli")?.text);
  assert.ok(known.files.every(({ name }) => !name.endsWith(".cli")));
  assert.ok(!renderManagedFortiLink({ ...knownSwitch, ports: "port25,access,20" }, controller, "lab-fgt-01")
    .previewBlocks?.some(({ file }) => file === "03-fortilink-vlans-ports.cli"));
});

test("FortiLink direct retains the baseline preview after adoption with no VLAN design", () => {
  const device = devices.find(({ model, version, build }) => model === "FG-201G" && version === "7.6.8" && build === "3744")!;
  const hostname = "lab-direct";
  const design = { ...settings, switchVersion: "7.6.8", switchBuild: "1164", switchId: "S124FTTEST000001", linkReviewed: undefined };
  const aggregate = { port: design.fortigatePort, directApplied: false, hostname, ipv4: "169.254.1.1", mask: "255.255.255.0" };
  const observation = { switchId: design.switchId, switchVersion: design.switchVersion, switchBuild: design.switchBuild };
  const output = (deployment: ManagedFortiLinkInput) => generate({ device: { ...device, hostname }, deployment,
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] });
  const pending = output(design);
  const prepared = output({ ...design, aggregate, linkReviewed: true });
  const online = output({ ...design, aggregate: { ...aggregate, directApplied: true }, observation, switchReviewed: true });
  const file = "01-fgt-baseline.cli";
  const planned = pending.previewBlocks.find((block) => block.file === file)?.cli;
  assert.match(planned ?? "", /set hostname "lab-direct"/);
  assert.equal(prepared.files.find(({ name }) => name === file)?.text, planned);
  assert.deepEqual(online.previewBlocks.map((block) => [block.file, block.cli]), [[file, planned]]);
  assert.ok(pending.files.every(({ name }) => !name.endsWith(".cli")));
  assert.ok(online.files.every(({ name }) => !name.endsWith(".cli")));
});

test("FortiLink offers 2xxE on copper, 424E Fiber on 10G optical, and neither management port", () => {
  const profile = (name: string) => devices.find(({ model, version }) => model === name && version === "7.6.8")!;
  const selectable = (name: string, mode: "direct" | "split" | "fgcp") =>
    new Set(managedFortiSwitchOptions(profile(name), mode).map(({ model }) => model));
  for (const mode of ["direct", "split", "fgcp"] as const) {
    const copper = selectable("FG-60F", mode);
    const optical = selectable("FG-201G", mode);
    for (const model of ["FS-224E", "FS-224E-POE", "FS-248E-POE", "FS-248E-FPOE"]) {
      assert.ok(copper.has(model), `${mode} ${model}`);
      assert.ok(!optical.has(model), `${mode} ${model}`);
    }
    assert.ok(optical.has("FS-424E-FIBER") && !copper.has("FS-424E-FIBER"), mode);
    for (const model of ["FS-424E", "FS-424E-POE", "FS-424E-FPOE", "FS-448E", "FS-448E-POE", "FS-448E-FPOE"]) {
      assert.ok(copper.has(model) && optical.has(model), `${mode} ${model}`);
    }
  }
  const fiber: ManagedFortiLinkInput = { ...settings, switchModel: "FS-424E-FIBER", switchPort: "port25",
    switchVersion: "7.6.8", switchBuild: "1164", switchId: "S424ETST00000001", vlans: "20,USERS", ports: "1-24,access,20" };
  const generate = (patch: Partial<ManagedFortiLinkInput>) =>
    renderManagedFortiLink({ ...fiber, ...patch }, profile("FG-201G"), "lab-fiber");
  const file = "03-fortilink-vlans-ports.cli";
  const result = generate({});
  assert.match(result.previewBlocks?.find((block) => block.file === file)?.cli ?? "", /edit "port24"/);
  assert.ok(!result.files.some(({ name }) => name === file));
  for (const patch of [{ switchPort: "mgmt" }, { switchPort: "port24" }, { ports: "24-25,access,20" }]) {
    assert.ok(!generate(patch).previewBlocks?.some((block) => block.file === file));
  }
});

test("FortiLink exports no CLI before exact controller, switch build, physical ports and link review are valid", () => {
  const cases: Partial<ManagedFortiLinkInput>[] = [
    { switchModel: "FS-124E" }, { switchVersion: "7.6.5" }, { switchBuild: "1136" },
    { fortigatePort: "ha" }, { fortigatePort: "x3" }, { switchPort: "port29" }, { switchPort: "port1" }, { linkReviewed: undefined },
  ];
  for (const patch of cases) {
    const result = renderManagedFortiLink({ ...settings, ...patch }, controller, "lab-fgt-01");
    assert.equal(result.ready, false, JSON.stringify(patch));
    assert.equal(result.blocks.length, 0);
    assert.ok(result.issues.length);
  }
  assert.equal(renderManagedFortiLink(settings, { ...controller, build: "3744" }, "lab-fgt-01").ready, false);
  assert.equal(renderManagedFortiLink(settings, controller, "bad\nhostname").ready, false);
});

test("60F and 108F direct need a verified aggregate and one matching online switch before VLAN export", () => {
  const branch = devices.find(({ model, version, build }) => model === "FG-60F" && version === "7.6.8" && build === "3744")!;
  const hostname = "branch-fw";
  const design: ManagedFortiLinkInput = { ...settings, fortigatePort: "a", switchModel: "FS-108F", switchPort: "port8",
    switchVersion: "7.6.8", switchBuild: "1164", switchId: "S108FTST00000001", vlans: "20,USERS", ports: "1-7,access,20" };
  const aggregate = { port: "a", directApplied: false, hostname, ipv4: "169.254.1.1", mask: "255.255.255.0" };
  const proof = { switchId: design.switchId, switchVersion: design.switchVersion, switchBuild: design.switchBuild };
  const files = (patch: Partial<ManagedFortiLinkInput> = {}) => Object.fromEntries(renderManagedFortiLink({ ...design, ...patch }, branch, hostname)
    .files.map(({ name, text }) => [name, text]));
  assert.equal(files()["02-fortilink-controller.cli"], undefined);
  assert.match(files({ aggregate })["02-fortilink-controller.cli"], /set fortilink-split-interface disable/);
  assert.doesNotMatch(files({ aggregate })["02-fortilink-controller.cli"], /set member|set ip |config system dhcp|config system ntp/);
  for (const patch of [{ fortigatePort: "b" }, { switchPort: "port9" }, { switchBuild: "1137" }]) {
    assert.equal(files({ aggregate, ...patch })["02-fortilink-controller.cli"], undefined);
  }
  assert.equal(files({ aggregate, observation: proof, switchReviewed: true })["03-fortilink-vlans-ports.cli"], undefined);
  const online: Partial<ManagedFortiLinkInput> = { aggregate: { ...aggregate, directApplied: true }, observation: proof, linkReviewed: undefined, switchReviewed: true };
  const output = files(online);
  assert.match(output["03-fortilink-vlans-ports.cli"], /edit "port7"\n\s*set vlan "USERS"[\s\S]*set untagged-vlans "quarantine"/);
  assert.doesNotMatch(output["03-fortilink-vlans-ports.cli"], /edit "port8"/);
  assert.equal(files({ ...online, ports: "1-8,access,20" })["03-fortilink-vlans-ports.cli"], undefined);
  assert.equal(files({ ...online, observation: { ...proof, switchBuild: "1137" } })["03-fortilink-vlans-ports.cli"], undefined);
  const deployment = { ...design, ...online, quarantineVlan: "quarantine.1" };
  const draft = serializeDraft({ device: { ...branch, hostname }, deployment, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] });
  assert.doesNotMatch(draft, /"aggregate"|"observation"|169\.254|linkReviewed|switchReviewed/);
  assert.equal((readDraft(draft).deployment as ManagedFortiLinkInput).quarantineVlan, "quarantine.1");
});
