import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { generate } from "../src/generate.ts";
import type { DeviceCatalogEntry, Port, ProjectInput } from "../src/model.ts";
import { numberedPortExample, portNameMap, resolvePortSelection } from "../src/portRange.ts";
import { switchInputFormat, switchLagLines, switchPortLine, switchVlanLine } from "../src/switchInput.ts";
import { findAdapter } from "../src/platforms/index.ts";
import { isSanDevice, sanFileName } from "../src/platforms/san.ts";
import { srxInterfacePlan, srxOs } from "../src/platforms/srx.ts";
import { srxFactoryKey } from "../src/srxFactoryObservation.ts";

function project(device: DeviceCatalogEntry, platform: Record<string, string> = {}): ProjectInput {
  const { vendor, model, version, build, hardwareRevision } = device;
  return { device: { vendor, model, version, build, hardwareRevision, hostname: "lab-device-01" }, profile: "standard",
    baseline: {}, physical: [], aggregates: [], vlans: [], platform };
}

const byName = (result: ReturnType<typeof generate>, name: string) => result.files.find((file) => file.name === name)?.text;
const previewByName = (result: ReturnType<typeof generate>, name: string) => result.previewBlocks.find((block) => block.file === name)?.cli;

function serviceField(entry: DeviceCatalogEntry) {
  const adapter = findAdapter(entry);
  assert.ok(adapter, entry.model);
  const fields = adapter.fieldsForDevice?.(entry) ?? adapter.fields;
  const key = ["dns", "dnsPrimary", "ntpPrimary", "timeout", "sessionTimeout"]
    .find((name) => fields.some((field) => field.key === name));
  assert.ok(key, entry.model);
  return { key, corrected: ["timeout", "sessionTimeout"].includes(key) ? "11" : "192.0.2.53" };
}

test("standalone baseline preview and download are restored together when a service field is corrected", () => {
  for (const entry of devices) {
    if (entry.os === "FortiOS" || isSanDevice(entry)) continue;
    const { key, corrected } = serviceField(entry);
    const label = [entry.model, entry.version, entry.build, key].join(" ");
    const input = project(entry, { factoryReviewed: "yes", [key]: "bad!" });
    const invalid = generate(input);
    assert.ok(invalid.issues.some(({ path, severity }) => path === `platform.${key}` && severity === "error"), label);
    assert.equal(byName(invalid, "01-baseline.cli"), undefined, label);
    assert.equal(previewByName(invalid, "01-baseline.cli"), undefined, label);
    assert.ok(invalid.baselineItems.every(({ status }) => status !== "emit"), label);

    const fixed = generate({ ...input, platform: { ...input.platform, [key]: corrected } });
    assert.deepEqual(fixed.issues.filter(({ severity }) => severity === "error"), [], label);
    const cli = byName(fixed, "01-baseline.cli");
    assert.ok(cli?.includes("lab-device-01") && cli.includes(corrected), label);
  }
});

test("every switch model and firmware accepts access and trunk ranges using its verified names", () => {
  const design: Record<string, { vlans: string; access: string; trunk: string }> = {
    IOS: { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
    "IOS XE": { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
    "Catalyst 1200/1300": { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
    "NX-OS": { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
    FortiSwitchOS: { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
    "AOS-CX": { vlans: "20 USERS\n30 VOICE", access: " access 20", trunk: " trunk 20 tagged 20,30" },
    "AOS-Switch": { vlans: "20 USERS\n30 VOICE", access: " access 20", trunk: " trunk 20 30" },
    "Comware 7": { vlans: "20 USERS\n30 VOICE", access: " access 20", trunk: " trunk 20 20,30" },
    "Junos OS": { vlans: "USERS 20\nVOICE 30", access: " access USERS", trunk: " trunk USERS,VOICE" },
    EOS: { vlans: "20 USERS\n30 VOICE", access: " access 20", trunk: " trunk 20 20,30" },
    VRP: { vlans: "20,USERS\n30,VOICE", access: ",access,20", trunk: ",trunk,20+30,30" },
  };
  for (const entry of devices) {
    if (entry.os === "FortiOS" || entry.os === "PAN-OS" || entry.os === "Cisco ASA" || entry.os === "Gaia" || entry.os === srxOs || isSanDevice(entry)) continue;
    const sample = design[entry.os ?? ""];
    assert.ok(sample, entry.os);
    const format = switchInputFormat(entry.os);
    assert.ok(format, entry.os);
    const users = { id: "20", name: "USERS" };
    const voice = { id: "30", name: "VOICE" };
    assert.equal([users, voice].map((vlan) => switchVlanLine(format, vlan)).join("\n"), sample.vlans, entry.os);
    const [first, second, third, fourth, fifth] = entry.ports.filter(({ physical, vlan }) => physical && vlan).map(({ name }) => name);
    assert.ok(first && second && third && fourth, entry.model);
    for (const mode of ["access", "trunk"] as const) {
      const base = { factoryReviewed: "yes", vlans: sample.vlans };
      const trunk = mode === "trunk";
      const native = trunk && format.syntax === "csv" ? voice : users;
      const allowed = !trunk ? [] : format.syntax === "junos" ? [users, voice] : native === voice ? [users] : [voice];
      const selection = `${first}-${second}`;
      const label = `${entry.model} ${entry.version} ${mode}`;
      const guidedLine = switchPortLine(format, selection, mode, native, allowed, true);
      assert.equal(guidedLine, `${selection}${sample[mode]}`, label);
      const valid = generate(project(entry, { ...base, ports: guidedLine! }));
      assert.deepEqual(valid.issues.filter(({ severity }) => severity === "error"), [], label);
      assert.ok(byName(valid, "02-interfaces.cli"), label);
      assert.ok(valid.switching, label);
      assert.deepEqual([...valid.switching.usedPorts], [first, second], label);
      assert.deepEqual(valid.switching.vlans.filter(({ id }) => id !== "1"), [users, voice], label);
      const beforeReview = generate(project(entry, { vlans: sample.vlans, ports: guidedLine! }));
      assert.deepEqual(beforeReview.switching, valid.switching, label);
      assert.equal(byName(beforeReview, "02-interfaces.cli") ?? previewByName(beforeReview, "02-interfaces.cli"),
        byName(valid, "02-interfaces.cli"), label);
      if (beforeReview.issues.some(({ path }) => path === "platform.factoryReviewed")) {
        assert.equal(byName(beforeReview, "02-interfaces.cli"), undefined, label);
      }
      const conflict = generate(project(entry, { ...base, ports: `${first}-${second}${sample[mode]}\n${second}${sample[mode]}` }));
      assert.ok(conflict.issues.some(({ path, severity }) => path === "platform.ports" && severity === "error"), label);
      assert.equal(byName(conflict, "02-interfaces.cli"), undefined, label);
      assert.equal(previewByName(conflict, "02-interfaces.cli"), undefined, label);

      const separate = [`${first}-${second}`, fifth ? `${fourth}-${fifth}` : fourth];
      const withSpaces = [`${first} - ${second}`, fifth ? `${fourth} - ${fifth}` : fourth].join(" + ");
      const combined = generate(project(entry, { ...base, ports: withSpaces.toLowerCase() + sample[mode] }));
      const explicit = generate(project(entry, { ...base, ports: separate.map((range) => range + sample[mode]).join("\n") }));
      assert.deepEqual(combined.issues.filter(({ severity }) => severity === "error"), [], label);
      assert.deepEqual([...combined.switching!.usedPorts], [first, second, fourth, fifth].filter(Boolean), label);
      assert.equal(byName(combined, "02-interfaces.cli"), byName(explicit, "02-interfaces.cli"), label);
      const overlap = generate(project(entry, { ...base, ports: `${first}-${second}+${second}${sample[mode]}` }));
      assert.ok(overlap.issues.some(({ path, message, line }) =>
        path === "platform.ports" && message.includes(`Cổng ${second} bị lặp`) && line === 1), label);
      assert.equal(byName(overlap, "02-interfaces.cli"), undefined, label);
    }
  }
});

test("the verified front-panel numbers resolve to the exact access/trunk CLI on each switch profile", () => {
  const users = { id: "20", name: "USERS" };
  const voice = { id: "30", name: "VOICE" };
  for (const entry of devices) {
    const format = switchInputFormat(entry.os);
    if (!format) continue;
    const label = `${entry.model} ${entry.version}`;
    const inventory = portNameMap(entry.ports);
    const sample = numberedPortExample(inventory);
    if (!sample) {
      // This SKU's numbered RJ45 ports are not mapped to verified CLI names yet.
      assert.ok(["C1300X-24NGU-4X", "C1300X-48NGU-4X"].includes(entry.model), label);
      continue;
    }
    const [first, last = first] = sample.split("-").map(Number);
    const expected = Array.from({ length: last - first + 1 }, (_, index) => {
      const port = entry.ports.find((port) => (port.frontPanelNumber ?? port.label) === String(first + index));
      assert.ok(port?.physical && port.vlan && port.cliNameVerified !== false, label);
      return port.name;
    });
    const base = { vlans: [users, voice].map((vlan) => switchVlanLine(format, vlan)).join("\n"), factoryReviewed: "yes" };
    for (const mode of ["access", "trunk"] as const) {
      const tagged = format.syntax === "junos" ? [users, voice] : [voice];
      const line = (selection: string) => switchPortLine(format, selection, mode, users, tagged, false)!;
      const valid = generate(project(entry, { ...base, ports: line(sample) }));
      assert.deepEqual(valid.issues.filter(({ severity }) => severity === "error"), [], `${label} ${mode}`);
      assert.deepEqual([...valid.switching!.usedPorts], expected, label);
      assert.ok(byName(valid, "02-interfaces.cli"), label);

      const invalid = generate(project(entry, { ...base, ports: line(`${first}-${last + 1}`) }));
      assert.ok(invalid.issues.some(({ path, line, message }) =>
        path === "platform.ports" && line === 1 && message.includes(`Cổng ${last + 1} chưa hỗ trợ`)), label);
      assert.equal(byName(invalid, "02-interfaces.cli"), undefined, label);
      assert.ok(byName(invalid, "01-baseline.cli"), label);

      const duplicate = generate(project(entry, { ...base, ports: line(`${sample}+${expected[0]}`) }));
      assert.ok(duplicate.issues.some(({ path, message }) =>
        path === "platform.ports" && message.includes(`Cổng ${expected[0]} bị lặp`)), label);
      assert.equal(byName(duplicate, "02-interfaces.cli"), undefined, label);
    }
  }
});

test("a duplicated panel number cannot resolve even if only one matching port can export CLI", () => {
  const downlink: Port = { name: "Gi1/0/1", label: "1", media: "RJ45", role: "Downlink",
    physical: true, vlan: true, lacp: true, verification: "synthetic" };
  const uplink: Port = { ...downlink, name: "Te1/1/1", label: "SFP+ 1", frontPanelNumber: "1", cliNameVerified: false };
  const inventory = portNameMap([downlink, uplink]);
  assert.match(String(resolvePortSelection("1", inventory)), /Cổng 1 chưa hỗ trợ/);
  assert.deepEqual(resolvePortSelection("Gi1/0/1", inventory), { names: ["Gi1/0/1"], ranges: [["Gi1/0/1"]] });
  assert.match(String(resolvePortSelection("Te1/1/1", inventory)), /Cổng Te1\/1\/1 chưa hỗ trợ/);
});

test("guided LACP accepts model-specific members and VLANs across all switch tuples", () => {
  const users = { id: "20", name: "USERS" };
  const voice = { id: "30", name: "VOICE" };
  for (const entry of devices) {
    const format = switchInputFormat(entry.os);
    if (!format) continue;
    const label = `${entry.model} ${entry.version} ${entry.build}`;
    const vlans = [users, voice].map((vlan) => switchVlanLine(format, vlan)).join("\n");
    const baseline = generate(project(entry, { vlans }));
    const lag = baseline.switching?.lag;
    assert.ok(lag, label);
    const eligible = entry.ports.filter(({ physical, lacp, cliNameVerified }) => physical && lacp && cliNameVerified !== false);
    const grouping = lag.memberGrouping ?? "media";
    const first = eligible[0];
    const second = eligible.find((port) => port !== first && port[grouping] === first[grouping]);
    assert.ok(first && second, label);
    const members = [first.name, second.name];
    const name = format.lag === "junos" ? `ae${lag.minId}` : lag.minId?.toString() ?? "Uplink";
    const key = ["aos-cx", "aos-switch", "junos"].includes(format.syntax) ? "lags" : "lacp";

    for (const mode of ["access", "trunk"] as const) {
      const lines = switchLagLines(format, name, "active", members, {
        mode, primary: users, tagged: format.syntax === "junos" ? [users, voice] : [voice], tagNative: true,
      });
      assert.ok(lines, label);
      const result = generate(project(entry, { factoryReviewed: "yes", vlans, [key]: lines.lag, ports: lines.port ?? "" }));
      assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), [], `${label} ${mode}`);
      assert.ok(byName(result, "02-interfaces.cli"), label);
      assert.deepEqual([...(result.switching?.lag.groups ?? [])], [name.toLowerCase()], label);
      assert.deepEqual([...(result.switching?.usedPorts ?? [])], members, label);
    }
  }
});

test("every supported tuple produces its own baseline and rejects incorrect versions/builds", () => {
  const keys = new Set<string>();
  for (const entry of devices) {
    const input = project(entry);
    const key = Object.values(input.device).join("/");
    assert.equal(keys.has(key), false, key);
    keys.add(key);
    const beforeReview = generate(input);
    if (entry.os === "FortiSwitchOS") input.platform = { factoryReviewed: "yes" };
    const result = generate(input);
    const baselineFilename = isSanDevice(entry) ? sanFileName("A", "baseline") : "01-baseline.cli";
    assert.ok(byName(result, baselineFilename)?.includes("lab-device-01"), key);
    assert.equal(byName(beforeReview, baselineFilename) ?? previewByName(beforeReview, baselineFilename),
      byName(result, baselineFilename), key);
    if (entry.os === "FortiSwitchOS") assert.equal(byName(beforeReview, "01-baseline.cli"), undefined, key);
    assert.ok(byName(result, "review-checklist.md")?.includes(entry.version), key);
    assert.equal(byName(result, "02-interfaces.cli"), undefined, key);
    for (const patch of [{ version: "unknown" }, { build: "unknown" }, { hardwareRevision: "unknown" }]) {
      const mismatched = generate({ ...input, device: { ...input.device, ...patch } });
      assert.deepEqual(mismatched.files, [], key);
      assert.deepEqual(mismatched.previewBlocks, [], key);
    }
  }
});

test("adapter row diagnostics identify the original source line including whitespace and CRLF", () => {
  const raw = "\r\n   \n\r\ninvalid";
  let checked = 0;
  for (const entry of devices) {
    const adapter = findAdapter(entry);
    if (!adapter) continue;
    const fields = adapter.fieldsForDevice?.(entry) ?? adapter.fields;
    for (const { key, multiline, section } of fields) {
      if (!multiline || section !== "interfaces") continue;
      const platform = isSanDevice(entry) ? { sanMode: "dual", sanHostnameB: "lab-device-02", [key]: raw } : { [key]: raw };
      const result = generate(project(entry, platform));
      const label = `${entry.model} ${entry.version} ${entry.build}/${key}`;
      assert.ok(result.issues.some(({ path, line, severity }) =>
        path === `platform.${key}` && line === 4 && severity === "error"), label);
      assert.equal(byName(result, "02-interfaces.cli"), undefined, label);
      checked += 1;
    }
  }
  assert.ok(checked > 0);
});

function checkIndependentNetwork(entry: DeviceCatalogEntry, input: ProjectInput, network: string) {
  const label = [entry.model, entry.version, entry.build].join(" ");
  const { key } = serviceField(entry);
  const platform = { ...input.platform, [key]: "bad!" };
  const result = generate({ ...input, platform });
  assert.equal(byName(result, "02-interfaces.cli"), network, label);
  assert.equal(byName(result, "01-baseline.cli"), undefined, label);
  assert.equal(previewByName(result, "01-baseline.cli"), undefined, label);

  if (input.srxFactoryObservation) {
    const unverified = generate({ ...input, platform, srxFactoryObservation: undefined });
    assert.ok(unverified.issues.some(({ path, pending }) => path === "srxFactory" && pending), label);
    assert.equal(byName(unverified, "02-interfaces.cli"), undefined, label);
    const proposed = previewByName(unverified, "02-interfaces.cli");
    assert.ok(proposed, label);
    assert.doesNotMatch(proposed, /^delete interfaces|^set chassis aggregated-devices/m, label);
  }

  const pending = generate({ ...input, platform: { ...platform, defaults: "", factoryReviewed: "", azureNicReviewed: "" } });
  const adapter = findAdapter(entry)!;
  const fields = adapter.fieldsForDevice?.(entry) ?? adapter.fields;
  const pendingProof = fields.filter(({ key }) => ["defaults", "factoryReviewed", "azureNicReviewed"].includes(key));
  if (pendingProof.length) {
    for (const { key } of pendingProof) assert.ok(pending.issues.some(({ path }) => path === `platform.${key}`), label);
    assert.equal(byName(pending, "02-interfaces.cli"), undefined, label);
    assert.equal(previewByName(pending, "02-interfaces.cli"), network, label);
  } else {
    assert.equal(byName(pending, "02-interfaces.cli"), network, label);
  }
}

test("every tuple with network support exports its native VLAN/LACP configuration from a valid sample", () => {
  const expected: Record<string, RegExp> = {
    FortiOS: /set type aggregate/,
    FortiSwitchOS: /set mode lacp-active/,
    "PAN-OS": /set network interface aggregate-ethernet ae1 layer3 lacp enable yes/,
    "Cisco ASA": /channel-group 2 mode active/,
    Gaia: /set bonding group 10 mode 8023AD/,
    "IOS XE": /channel-group 10 mode active/,
    IOS: /channel-group 1 mode active/,
    "Catalyst 1200/1300": /channel-group 1 mode auto/,
    "NX-OS": /feature lacp/,
    "AOS-CX": /lacp mode active/,
    "AOS-Switch": /Trk10 lacp/,
    "Comware 7": /link-aggregation mode dynamic/,
    "Junos OS": /set interfaces ae0 aggregated-ether-options lacp active/,
    [srxOs]: /set interfaces ae0 aggregated-ether-options lacp active/,
    EOS: /channel-group 10 mode active/,
    VRP: /interface Eth-Trunk 1\n mode lacp-static/,
  };
  for (const entry of devices) {
    if (isSanDevice(entry)) continue;
    if (entry.vendor === "paloalto" && entry.cloudProvider) {
      const azure = entry.cloudProvider === "Azure";
      const gcp = entry.cloudProvider === "GCP";
      const layer3 = azure ? "ethernet1/1 dhcp untrust\nethernet1/2 dhcp trust"
        : gcp ? "ethernet1/1 dhcp-default untrust\nethernet1/2 dhcp trust"
        : "ethernet1/1 192.0.2.10/24 untrust\nethernet1/2 198.51.100.10/24 trust";
      const input = project(entry, { defaults: "reviewed", layer3, ...(azure ? { azureNicReviewed: "yes" } : {}) });
      const result = generate(input);
      assert.equal(byName(result, "00-factory-cleanup.cli"), undefined);
      if (entry.version === "12.1.10-h4") {
        assert.ok(byName(result, "01-baseline.cli"));
        assert.equal(byName(result, "02-interfaces.cli"), undefined);
        continue;
      }
      assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), []);
      assert.match(byName(result, "02-interfaces.cli") ?? "", gcp || azure
        ? /ethernet1\/2 layer3 dhcp-client create-default-route no/ : /ethernet1\/2 layer3 ip 198\.51\.100\.10\/24/);
      checkIndependentNetwork(entry, input, byName(result, "02-interfaces.cli")!);
      continue;
    }
    if (entry.cloudProvider) {
      const input = project(entry, { virtualPortsReviewed: "yes" });
      input.physical = [{ port: "port2", alias: "Inside", cidr: "" }];
      const result = generate(input);
      assert.deepEqual(result.issues, []);
      assert.match(byName(result, "02-interfaces.cli") ?? "", /edit "port2"\n\s+set alias "Inside"/);
      assert.doesNotMatch(byName(result, "02-interfaces.cli") ?? "", /set (?:ip|mode|allowaccess) /);
      assert.equal(byName(result, "00-factory-cleanup.cli"), undefined);
      continue;
    }
    if (entry.hypervisor) {
      const input = project(entry);
      if (entry.vendor === "fortinet") {
        input.physical = [{ port: "port2", cidr: "192.0.2.1/24", alias: "" }];
        if (entry.hypervisor !== "Nutanix AHV") input.vlans = [{ name: "users", parent: "port3", vlanId: "20", cidr: "198.51.100.1/24", alias: "" }];
        input.platform = { virtualPortsReviewed: "yes" };
      } else {
        input.platform = { defaults: "reviewed", layer3: "ethernet1/2 - -",
          subinterfaces: "ethernet1/2 20 192.0.2.1/24 users" };
      }
      const result = generate(input);
      assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), []);
      assert.match(byName(result, "02-interfaces.cli") ?? "", entry.hypervisor === "Nutanix AHV" ? /edit "port2"[\s\S]*set ip 192\.0\.2\.1/ : /(?:set vlanid|tag) 20/);
      assert.equal(byName(result, "00-factory-cleanup.cli"), undefined);
      assert.doesNotMatch(byName(result, "02-interfaces.cli") ?? "", /commit|aggregate|allowaccess/);
      if (entry.os !== "FortiOS") checkIndependentNetwork(entry, input, byName(result, "02-interfaces.cli")!);
      continue;
    }
    if (entry.os === "PAN-OS" && entry.version === "12.1.10-h4") {
      const restricted = generate(project(entry, { defaults: "removeFactoryVwire", layer3: "ethernet1/1 192.0.2.1/24 trust" }));
      assert.ok(byName(restricted, "01-baseline.cli"));
      assert.equal(byName(restricted, "00-factory-cleanup.cli"), undefined);
      assert.equal(byName(restricted, "02-interfaces.cli"), undefined);
      continue;
    }
    const input = project(entry);
    const [first, second] = entry.ports.filter(({ lacp }) => lacp).map(({ name }) => name);
    const os = entry.os ?? "";
    switch (os) {
      case "FortiOS": {
        const candidates = entry.ports.filter(({ lacp, name }) => lacp && !entry.fortios?.ztpPorts.includes(name));
        const ordinaryPorts = candidates.filter(({ name }) => !entry.fortios?.fortilinkCandidates.includes(name));
        const members = (ordinaryPorts.length >= 2 ? ordinaryPorts : candidates).slice(0, 2).map(({ name }) => name);
        const fortilink = members.filter((name) => entry.fortios?.fortilinkCandidates.includes(name));
        if (fortilink.length) input.fortilink = { ports: fortilink.sort().join(","), mode: "free", members: "" };
        input.aggregates = [{ name: "lag-lab", members, mode: "active", alias: "", cidr: "" }];
        input.vlans = [{ name: "users", parent: "lag-lab", vlanId: "20", alias: "", cidr: "192.0.2.1/24" }];
        input.factory = { key: generate(input).factoryKey, lanMode: "free", lanName: "", lanMembers: "", dhcpIds: "",
          policyIds: "", addressNames: "", helperIds: "", clearZtp: false, dhcpClientPorts: "none", confirmed: false };
        break;
      }
      case "PAN-OS": {
        if (!first) {
          const port = entry.ports.find(({ physical, vlan }) => physical && vlan);
          assert.ok(port, entry.model);
          input.platform = { defaults: "reviewed", layer3: `${port.name} - -`,
            subinterfaces: `${port.name} 20 192.0.2.1/24 users` };
          const output = generate(input);
          assert.deepEqual(output.issues.filter(({ severity }) => severity === "error"), [], entry.model);
          assert.match(byName(output, "02-interfaces.cli") ?? "", /set network interface ethernet .*\.20 tag 20/);
          checkIndependentNetwork(entry, input, byName(output, "02-interfaces.cli")!);
          assert.equal(byName(output, "00-factory-cleanup.cli"), undefined);
          continue;
        }
        input.platform = { defaults: "reviewed", aggregate: `ae1 active ${first},${second} - -`,
          subinterfaces: "ae1 20 192.0.2.1/24 users" };
        break;
      }
      case "Cisco ASA":
        input.platform = { factoryReviewed: "yes", lags: `2 ${first}+${second}`, vlans: "Port-channel2 20 users 50 192.0.2.1/24" };
        break;
      case "Gaia":
        input.platform = { factoryReviewed: "yes", lags: `10 ${first}-${second.replace(/^eth/, "")}`, vlans: "bond10 20 192.0.2.1/24" };
        break;
      case srxOs: {
        input.platform = { factoryReviewed: "yes", lags: `ae0 ${first}+${second}`, vlans: "ae0 20 192.0.2.1/24" };
        const { target } = srxInterfacePlan(input, entry);
        assert.ok(target);
        input.srxFactoryObservation = { targetKey: srxFactoryKey(entry, target), ports: { [first]: "empty", [second]: "empty" }, aeCount: 0 };
        break;
      }
      case "FortiSwitchOS":
        input.platform = { factoryReviewed: "yes", vlans: "20,Users\n30,Native",
          lacp: `uplink,active,${first}+${second},trunk,20+30,30` };
        break;
      case "IOS XE":
      case "NX-OS":
        input.platform = { factoryReviewed: "yes", vlans: "20,USERS,192.0.2.1/24\n30,VOICE",
          lacp: `10,active,${first}+${second},trunk,20+30,20,Uplink` };
        break;
      case "IOS":
        input.platform = { factoryReviewed: "yes", vlans: "20,USERS,192.0.2.1/24\n30,VOICE",
          lacp: `1,active,${first}+${second},trunk,20+30,20,Uplink` };
        break;
      case "Catalyst 1200/1300":
      case "VRP":
        input.platform = { factoryReviewed: "yes", vlans: "20,USERS,192.0.2.1/24\n30,VOICE",
          lacp: `1,${first}+${second},trunk,20+30,20` };
        break;
      case "AOS-CX":
        input.platform = { vlans: "20 USERS\n30 VOICE", lags: `10 active ${first},${second} trunk 20 tagged 20,30`,
          svis: "20 192.0.2.1/24" };
        break;
      case "AOS-Switch":
        input.platform = { factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\n30 VOICE", lags: `10 ${first},${second} trunk 20 30` };
        break;
      case "Comware 7":
        input.platform = { factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\n30 VOICE", lacp: `1 ${first},${second} trunk 20 20,30` };
        break;
      case "Junos OS":
        input.platform = { factoryReviewed: "yes", vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
          lags: `ae0 active ${first} ${second}`, ports: "ae0 trunk USERS,VOICE" };
        break;
      case "EOS":
        input.platform = { factoryReviewed: "yes", vlans: "20 USERS 192.0.2.1/24\n30 VOICE",
          lacp: `10 active ${first},${second} trunk 20 20,30` };
        break;
      default: assert.fail(`No sample for ${os}`);
    }
    const result = generate(input);
    const label = `${entry.model} ${entry.version} ${entry.build} ${entry.hardwareRevision ?? ""}`;
    assert.deepEqual(result.issues.filter(({ severity }) => severity === "error"), [], label);
    const cli = byName(result, "02-interfaces.cli") ?? "";
    assert.match(cli, expected[os], label);
    if (os !== "FortiOS") checkIndependentNetwork(entry, input, cli);
    if (switchInputFormat(os)) {
      assert.ok(result.switching, label);
      assert.ok(result.switching.usedPorts.has(first) && result.switching.usedPorts.has(second), label);
      assert.ok(!result.switching.usedPorts.has("ae0"), label);
    }
    assert.doesNotMatch(cli, /^(?:commit|save|write memory|copy running-config|purge)(?:\s|$)/m, label);
  }
});

test("FortiGate-VM requires vNIC review and protects management and factory tables", () => {
  const device = devices.find(({ model, version }) => model === "FG-VM64-KVM" && version === "7.6.8")!;
  const input = project(device);
  input.physical = [{ port: "port2", alias: "Data", cidr: "192.0.2.1/24" }];
  const pending = generate(input);
  assert.ok(byName(pending, "01-baseline.cli"));
  assert.equal(byName(pending, "02-interfaces.cli"), undefined);
  assert.ok(pending.issues.some(({ path }) => path === "platform.virtualPortsReviewed"));
  const ready = { ...input, platform: { virtualPortsReviewed: "yes" } };
  const result = generate(ready);
  assert.match(byName(result, "02-interfaces.cli") ?? "", /edit "port2"/);
  assert.match(byName(result, "00-preflight-readonly.txt") ?? "", /get system interface physical/);
  assert.match(byName(result, "00-preflight-readonly.txt") ?? "", /diagnose netlink interface list port2/);
  assert.doesNotMatch(byName(result, "00-preflight-readonly.txt") ?? "", /virtual-switch/);
  const protectedPort = generate({ ...ready, physical: [{ ...input.physical[0], port: "port1" }] });
  assert.equal(byName(protectedPort, "02-interfaces.cli"), undefined);
  const factory = generate({ ...ready, factory: { key: result.factoryKey, confirmed: true, lanMode: "free",
    lanName: "", lanMembers: "", dhcpIds: "1", policyIds: "1", addressNames: "", helperIds: "", clearZtp: false } });
  assert.equal(byName(factory, "00-factory-cleanup.cli"), undefined);
  const vlan = (name: string) => generate({ ...ready, vlans: [{ name, parent: "port3", vlanId: "20", alias: "", cidr: "" }] });
  assert.match(byName(vlan("users"), "00-preflight-readonly.txt") ?? "", /show system interface users/);
  for (const name of ["ssl.root", "fortilink", "port4", "PoRT24"]) {
    assert.equal(byName(vlan(name), "02-interfaces.cli"), undefined);
  }
});

test("FortiOS 7.2.13 targets the published main and special branch builds", () => {
  const rack = devices.filter(({ os, version, hypervisor, cloudProvider, model }) => os === "FortiOS" && version === "7.2.13" &&
    !hypervisor && !cloudProvider && model !== "FG-40F");
  assert.deepEqual(rack.map(({ model, build }) => [model, build]), [
    ["FG-201G", "6687"], ["FG-200G", "6687"],
    ["FG-120G", "1762"], ["FG-121G", "1762"],
    ["FG-100F", "1762"], ["FG-101F", "1762"], ["FG-400F", "1762"], ["FG-401F", "1762"],
    ["FG-200F", "1762"], ["FG-201F", "1762"],
    ["FG-1000F", "1762"], ["FG-1001F", "1762"],
    ["FG-1800F", "1762"], ["FG-1801F", "1762"],
    ["FG-2600F", "1762"], ["FG-2601F", "1762"],
    ["FG-200E", "1762"], ["FG-201E", "1762"],
  ]);
  const fg101 = rack.find(({ model }) => model === "FG-101F")!;
  const fg401 = rack.find(({ model }) => model === "FG-401F")!;
  assert.equal(fg101.ports.filter(({ name }) => name === "port17").length, 1);
  assert.match(fg101.ports.find(({ name }) => name === "port17")?.media ?? "", /RJ45\/SFP/);
  assert.equal(fg101.ports.find(({ name }) => name === "ha2")?.lacp, false);
  assert.equal(fg401.ports.find(({ name }) => name === "x8")?.lacp, false);
  assert.match(byName(generate(project(fg401)), "01-baseline.cli") ?? "", /config log disk setting/);
  const fg121 = rack.find(({ model }) => model === "FG-121G")!;
  assert.equal(fg121.ports.find(({ name }) => name === "port17")?.media, "1 GbE SFP");
  assert.match(byName(generate(project(fg121)), "01-baseline.cli") ?? "", /config log disk setting/);
});

test("FortiGate 1800F/1801F map the fixed data ranges and reserve HA, MGMT and breakout-capable ports", () => {
  for (const device of devices.filter(({ model }) => /^FG-180[01]F$/.test(model))) {
    assert.equal(device.ports.filter(({ physical, lacp }) => physical && lacp).length, 36);
    assert.match(device.ports.find(({ name }) => name === "port33")?.note ?? "", /port33–port36/);
    assert.equal(device.ports.find(({ name }) => name === "port37")?.lacp, false);
    assert.equal(device.ports.find(({ name }) => name === "ha2")?.physical, false);
    assert.equal(device.ports.find(({ name }) => name === "mgmt2")?.physical, false);
    assert.match(byName(generate(project(device)), "01-baseline.cli") ?? "", device.model === "FG-1801F" ? /log disk setting/ : /log memory setting/);
  }
});

test("FortiGate 2600F/2601F expose their release-specific copper speeds and reserve QSFP/management", () => {
  for (const device of devices.filter(({ model }) => /^FG-260[01]F$/.test(model))) {
    assert.equal(device.ports.filter(({ lacp }) => lacp).length, 32);
    assert.equal(device.ports.find(({ name }) => name === "port16")?.media, device.version === "7.2.13" ? "1/10 GbE RJ45" : "1/2.5/5/10 GbE RJ45");
    assert.equal(device.ports.find(({ name }) => name === "port36")?.physical, false);
    assert.equal(device.ports.find(({ name }) => name === "mgmt2")?.lacp, false);
    assert.match(byName(generate(project(device)), "01-baseline.cli") ?? "", device.model === "FG-2601F" ? /log disk setting/ : /log memory setting/);
  }
});

test("FortiGate 200E/201E distinguish NP6Lite groups and 701G uses disk logging", () => {
  const select = (model: string, version: string) => devices.find((entry) => entry.model === model && entry.version === version)!;
  for (const model of ["FG-200E", "FG-201E"]) {
    const device = select(model, "7.6.8");
    const plan = (members: string[]) => {
      const input = project(device);
      input.aggregates = [{ name: "lag-lab", members, mode: "active", alias: "", cidr: "" }];
      input.factory = { key: generate(input).factoryKey, confirmed: false, lanMode: "free", lanName: "", lanMembers: "",
        dhcpIds: "", policyIds: "", addressNames: "", helperIds: "", clearZtp: false, dhcpClientPorts: "none" };
      input.fortilink = { ports: members.toSorted().join(","), mode: "free", members: "" };
      return generate(input);
    };
    assert.match(byName(generate(project(device)), "01-baseline.cli") ?? "", model === "FG-201E" ? /log disk setting/ : /log memory setting/);
    assert.equal(device.ports.find(({ name }) => name === "port18")?.media, "1 GbE SFP");
    assert.equal(device.ports.find(({ name }) => name === "mgmt")?.physical, false);
    assert.ok(!plan(["port1", "port2"]).issues.some(({ message }) => message.includes("hai NP6Lite")));
    const crossChip = plan(["port1", "port9"]);
    assert.match(byName(crossChip, "02-interfaces.cli") ?? "", /set member "port1" "port9"/);
    assert.ok(crossChip.issues.some(({ severity, message }) => severity === "warning" && message.includes("hai NP6Lite")));
    assert.equal(byName(crossChip, "00-factory-cleanup.cli"), undefined);
  }
  for (const version of ["7.6.8", "8.0.0"]) {
    const device = select("FG-701G", version);
    assert.deepEqual(device.ports, select("FG-700G", version).ports);
    const result = generate(project(device));
    assert.match(byName(result, "01-baseline.cli") ?? "", /log disk setting/);
    assert.match(byName(result, "review-checklist.md") ?? "", /CSB-260817-1/);
  }
});

test("new FortiGate layouts distinguish lan, port and 25G names with exact release support", () => {
  const select = (model: string, version = "7.6.8") => devices.find((entry) => entry.model === model && entry.version === version);
  const plan = (model: string, members: string[]) => generate({ ...project(select(model)!),
    aggregates: [{ name: "lag-lab", members, mode: "active", alias: "", cidr: "" }] });
  assert.equal(select("FG-40F", "7.2.13")?.build, "1762");
  assert.equal(select("FG-30G", "7.6.6"), undefined);
  assert.equal(select("FG-401G", "8.0.0"), undefined);
  assert.deepEqual(plan("FG-31G", ["lan1", "lan2"]).lanPorts, ["lan1", "lan2"]);
  assert.deepEqual(plan("FG-71G", ["port1", "port2"]).checkDhcpPorts, ["port1", "port2"]);
  assert.deepEqual(plan("FG-51G", ["lan1", "a"]).fortilinkPorts, ["a"]);
  assert.deepEqual(plan("FG-401G", ["x5", "x8"]).lanPorts, ["x5", "x8"]);
  assert.deepEqual(plan("FG-700G", ["x3", "x4"]).fortilinkPorts, ["x3", "x4"]);
  assert.deepEqual(plan("FG-401G", ["x3", "x4"]).fortilinkPorts, []);
  assert.ok(plan("FG-700G", ["port1", "port2"]).issues.some(({ path }) => path === "aggregates.0.members"));
  assert.match(byName(generate(project(select("FG-401G")!)), "01-baseline.cli") ?? "", /config log disk setting/);
  assert.match(byName(generate(project(select("FG-700G")!)), "01-baseline.cli") ?? "", /config log memory setting/);
});

test("FortiGate 200F, 600F and 900G use model-specific FortiLink and disk variants", () => {
  const select = (model: string) => devices.find((entry) => entry.model === model && entry.version === "7.6.8")!;
  const plan = (model: string, members: string[]) => generate({
    ...project(select(model)), aggregates: [{ name: "lag-lab", members, mode: "active", alias: "", cidr: "" }],
  });
  assert.deepEqual(plan("FG-200F", ["x1", "x2"]).fortilinkPorts, []);
  assert.deepEqual(plan("FG-201F", ["x3", "x4"]).fortilinkPorts, ["x3", "x4"]);
  for (const [memory, disk] of [["FG-200F", "FG-201F"], ["FG-600F", "FG-601F"], ["FG-900G", "FG-901G"]]) {
    assert.match(byName(generate(project(select(memory))), "01-baseline.cli") ?? "", /config log memory setting/);
    assert.match(byName(generate(project(select(disk))), "01-baseline.cli") ?? "", /config log disk setting/);
    if (memory !== "FG-200F") {
      assert.deepEqual(plan(memory, ["x1", "x2"]).fortilinkPorts, ["x1", "x2"]);
      assert.ok(plan(memory, ["x5", "x6"]).issues.some(({ path }) => path === "aggregates.0.members"));
    }
  }
});

test("FortiGate 90G/91G require a revision and separate data interfaces for each revision", () => {
  const entries = devices.filter(({ model, version }) => model === "FG-91G" && version === "8.0.0");
  assert.deepEqual(entries.map(({ hardwareRevision }) => hardwareRevision), ["Rev1", "Rev2"]);
  const [first, second] = entries;
  const input = project(first);
  assert.deepEqual(generate({ ...input, device: { ...input.device, hardwareRevision: undefined } }).files, []);
  const plan = (entry: DeviceCatalogEntry, members: string[]) => generate({
    ...project(entry), aggregates: [{ name: "lag-lab", members, mode: "active", alias: "", cidr: "" }],
  });
  assert.deepEqual(plan(first, ["a", "b"]).fortilinkPorts, ["a", "b"]);
  assert.deepEqual(plan(second, ["a", "b"]).checkDhcpPorts, ["a", "b"]);
  assert.deepEqual(plan(second, ["x1", "x2"]).fortilinkPorts, ["x1", "x2"]);
  assert.deepEqual(plan(second, ["x1", "x2"]).checkDhcpPorts, ["x2"]);
  assert.ok(plan(first, ["x1", "x2"]).issues.some(({ path }) => path === "aggregates.0.members"));
  assert.match(byName(generate(input), "00-preflight-readonly.txt") ?? "", /get hardware status/);
  assert.match(byName(generate(input), "review-checklist.md") ?? "", /Rev1/);
});

test("FortiOS 8.0 handles observed LAN and DHCP state before allowing LACP", () => {
  const device = devices.find(({ model, version }) => model === "FG-121G" && version === "8.0.0")!;
  const input = project(device);
  input.aggregates = [{ name: "lag-lab", members: ["port1", "port3"], mode: "active", alias: "", cidr: "" }];
  const plan = generate(input);
  assert.deepEqual(plan.checkDhcpPorts, ["port1"]);
  assert.equal(byName(plan, "02-interfaces.cli"), undefined);
  const factory = {
    key: plan.factoryKey, lanMode: "release" as const, lanType: "software" as const, lanName: "internal",
    lanMembers: "port3 port4", dhcpIds: "7", policyIds: "", addressNames: "", helperIds: "",
    clearZtp: false, dhcpClientPorts: "port1", confirmed: true,
  };
  const ready = generate({ ...input, factory });
  assert.equal(device.build, "0167");
  assert.deepEqual(ready.issues.filter(({ severity }) => severity === "error"), []);
  const cleanup = byName(ready, "00-factory-cleanup.cli") ?? "";
  assert.match(cleanup, /config system dhcp server\n    delete 7[\s\S]*config system switch-interface\n    edit "internal"\n        unselect member "port3"[\s\S]*edit "port1"\n        set mode static\n        unset ip/);
  assert.doesNotMatch(cleanup, /port4|system virtual-switch/);
  assert.match(byName(ready, "02-interfaces.cli") ?? "", /set member "port1" "port3"/);
  for (const dhcpClientPorts of ["port4", ",", "port1 port1", "port1\nnext"]) {
    const invalid = generate({ ...input, factory: { ...factory, dhcpClientPorts } });
    assert.equal(byName(invalid, "00-factory-cleanup.cli"), undefined);
    assert.equal(byName(invalid, "02-interfaces.cli"), undefined);
  }
});

test("FortiGate switches log targets by SKU and factory port handling by FortiOS release", () => {
  const fgt = (model: string, version: string) => devices.find((entry) => entry.model === model && entry.version === version)!;
  const new200 = project(fgt("FG-200G", "7.6.7"));
  const old201 = project(fgt("FG-201G", "7.6.6"));
  const baseline = byName(generate(new200), "01-baseline.cli");
  assert.match(baseline ?? "", /config log memory setting/);
  assert.doesNotMatch(baseline ?? "", /config log disk|maximum-log-age/);
  assert.match(byName(generate(old201), "01-baseline.cli") ?? "", /config log disk setting/);
  const aggregates = [{ name: "lag-test", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }];
  const legacy = generate({ ...old201, aggregates });
  const current = generate({ ...new200, aggregates });
  assert.deepEqual(legacy.lanPorts, ["port1", "port2"]);
  assert.deepEqual(legacy.ztpPorts, []);
  assert.deepEqual(current.lanPorts, []);
  assert.deepEqual(current.ztpPorts, ["port1", "port2"]);
});

test("FortiGate 60F/61F use their own CLI port names, FortiLink and storage", () => {
  const entry = devices.find(({ model, version }) => model === "FG-60F" && version === "7.6.7")!;
  const input = project(entry);
  assert.match(byName(generate(input), "01-baseline.cli") ?? "", /config log memory setting/);
  const ethernet = [{ name: "lag-test", members: ["a", "b"], mode: "active", alias: "", cidr: "" }];
  const plan = generate({ ...input, aggregates: ethernet });
  assert.deepEqual(plan.fortilinkPorts, ["a", "b"]);
  assert.equal(byName(plan, "02-interfaces.cli"), undefined);
  const ready = generate({ ...input, aggregates: ethernet, fortilink: {
    ports: "a,b", mode: "delete", members: "a b", targetKey: plan.factoryKey, confirmed: true,
  } });
  assert.match(byName(ready, "02-interfaces.cli") ?? "", /set member "a" "b"/);
  assert.match(byName(ready, "00-fortilink-cleanup.cli") ?? "", /set fortilink disable\s+unset member\s+next\s+delete "fortilink"/);
  const internal = generate({ ...input, aggregates: [{ ...ethernet[0], members: ["internal1", "internal2"] }] });
  assert.deepEqual(internal.lanPorts, ["internal1", "internal2"]);
  assert.deepEqual(internal.ztpPorts, []);
  assert.ok(generate({ ...input, physical: [{ port: "x1", alias: "Lab", cidr: "" }] }).issues.some((issue) => issue.severity === "error"));
});

test("FortiOS 7.4.12 and 7.6.8 apply the same validated blocks with correct build and port families", () => {
  for (const [model, version, build, port, forbiddenPort] of [
    ["FG-71F", "7.4.12", "2902", "internal5", "internal6"],
    ["FG-81F", "7.6.8", "3744", "internal6", "dmz"],
  ] as const) {
    const selected = devices.find((entry) => entry.model === model && entry.version === version)!;
    assert.equal(selected.build, build);
    assert.equal(selected.ports.some(({ name }) => name === forbiddenPort), false);
    const input = project(selected);
    const selection = { ...input, physical: [{ port, alias: "Lab", cidr: "192.0.2.1/24" }] };
    const result = generate(selection);
    assert.deepEqual(result.lanPorts, [port]);
    assert.match(byName(result, "01-baseline.cli") ?? "", /config log disk setting/);
    assert.equal(byName(result, "02-interfaces.cli"), undefined);
    assert.match(byName(result, "review-checklist.md") ?? "", new RegExp(`FortiOS ${version.replaceAll(".", "\\.")} build ${build}`));
  }
  const entry = devices.find(({ model, version }) => model === "FG-200G" && version === "7.6.8")!;
  const result = generate({ ...project(entry), aggregates: [{ name: "agg", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }] });
  assert.deepEqual(result.ztpPorts, ["port1", "port2"]);
});

test("Junos creates IRB and ELS access/trunk, removes only member factory switching before LACP", () => {
  const entry = devices.find(({ model }) => model === "EX4100-24T")!;
  const input = project(entry, {
    ztp: "off", dns: "192.0.2.53", ntp: "192.0.2.123",
    vlans: "USERS 20 192.0.2.1/24\nVOICE 30",
    lags: "ae0 active ge-0/0/1 ge-0/0/2",
    ports: "ge-0/0/0 access USERS\nae0 trunk USERS,VOICE", factoryReviewed: "yes",
  });
  const result = generate(input);
  assert.deepEqual(result.issues, []);
  assert.match(byName(result, "01-baseline.cli") ?? "", /delete chassis auto-image-upgrade/);
  const network = byName(result, "02-interfaces.cli") ?? "";
  assert.match(network, /^set chassis aggregated-devices ethernet device-count 1\n/);
  assert.match(network, /set vlans USERS l3-interface irb.20/);
  assert.match(network, /delete protocols rstp interface ge-0\/0\/1\ndelete interfaces ge-0\/0\/1 unit 0\nset interfaces ge-0\/0\/1 ether-options 802.3ad ae0/);
  assert.match(network, /set protocols rstp interface ae0/);
  assert.match(network, /set interfaces ae0 unit 0 family ethernet-switching vlan members VOICE/);
  assert.doesNotMatch(network, /^commit/m);
  const invalidInputs: Record<string, string>[] = [
    { ports: "ge-0/0/1 access USERS\nae0 trunk USERS" },
    { ports: "ge-0/0/24 access USERS\nae0 trunk USERS" },
    { vlans: "USERS 20\nusers 30" },
    { vlans: "all 20\nUSERS 30", ports: "ae0 trunk all" },
    { vlans: "USERS 20 192.0.2.1/24\nVOICE 30 192.0.2.2/25" },
    { factoryReviewed: "" },
  ];
  for (const patch of invalidInputs) {
    const invalid = generate({ ...input, platform: { ...input.platform, ...patch } });
    assert.equal(byName(invalid, "02-interfaces.cli"), undefined);
    assert.ok(byName(invalid, "01-baseline.cli"));
  }
});
