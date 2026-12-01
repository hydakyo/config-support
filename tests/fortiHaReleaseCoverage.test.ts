import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { supportsFortiGateHa, supportsFgcpFortiLink, type FortiGateHaInput } from "../src/deployment.ts";
import { fgcpFortiLinkHardware, fgcpHardware, fgcpHeartbeatOptions } from "../src/fgcpHardware.ts";
import { readFgcpHeartbeatPrep } from "../src/fgcpHeartbeatPrep.ts";
import { readFgcpObservation } from "../src/fgcpObservation.ts";
import { readPrimaryCapture } from "../src/fortiPrimaryCapture.ts";
import { fgcpDataDevice, fgcpNodeFiles, haMonitorPorts } from "../src/fortigateHa.ts";
import { generate } from "../src/generate.ts";
import { parseFortinetIdentity } from "../src/identityFirewalls.ts";
import type { DeviceInput, ProjectInput } from "../src/model.ts";

const deployment: FortiGateHaInput = {
  kind: "fortigate-ha", peerHostname: "lab-fg-b", groupName: "LAB", groupId: "41", sessionPickup: true,
  wanPort: "", lanPort: "",
};
const serialA = "FG200GLAB0000001";
const serialB = "FG200GLAB0000002";
const specialModel = { vendor: "fortinet", model: "FG-200G", version: "7.2.13", build: "6687", hostname: "lab-fg-a" };
const sharedBaseline = "03-ha-cluster-baseline.cli";
const nodeFiles = (result: ReturnType<typeof generate>) =>
  result.files.filter(({ name }) => fgcpNodeFiles.some((file) => file === name));

function project(device: DeviceInput, ha = deployment): ProjectInput {
  return { device, deployment: ha, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
}

test("FG-60F to FG-81F and FG-1000F/1001F preview exact heartbeat selections and require preparation on each supported build", () => {
  const desktop = ["FG-60F", "FG-61F", "FG-70F", "FG-71F", "FG-80F", "FG-81F"];
  const releases = [["7.4.12", "2902"], ["7.6.6", "3652"], ["7.6.7", "3704"], ["7.6.8", "3744"], ["8.0.0", "0167"]];
  for (const model of [...desktop, "FG-1000F", "FG-1001F"]) {
    const isDesktop = desktop.includes(model);
    const [first, second] = !isDesktop ? ["ha", "port8"]
      : model.startsWith("FG-8") ? ["internal5", "internal6"] : ["internal4", "internal5"];
    const alternate = isDesktop ? "internal2" : "port7";
    const labels = isDesktop
      ? Array.from({ length: Number(second.at(-1)) }, (_, index) => `internal${index + 1}`)
      : ["ha", ...Array.from({ length: 8 }, (_, index) => `port${index + 1}`)];
    const modelReleases = isDesktop ? releases : [...releases, ["7.2.13", "1762"]];
    for (const [version, build] of modelReleases) {
      const target = { ...specialModel, model, version, build };
      const label = `${model} ${version} build ${build}`;
      const entry = findDevice(target);
      assert.ok(entry, label);
      assert.ok(supportsFortiGateHa(entry), label);
      assert.equal(fgcpHardware({ ...entry, build: "0000" }), undefined, label);
      assert.equal(fgcpHardware({ ...entry, hardwareRevision: "Rev1" }), undefined, label);
      assert.deepEqual(fgcpHardware(entry)?.heartbeat, [first, second], label);
      const candidates = fgcpHeartbeatOptions(entry);
      assert.deepEqual(candidates.map(({ name }) => name).sort(), labels.sort(), label);
      assert.deepEqual(candidates.find(({ name }) => name === alternate)?.mbps, isDesktop ? [1000] : [1000, 2500, 5000, 10000], label);
      assert.equal(supportsFgcpFortiLink(entry), isDesktop && version === "7.6.8", label);

      const selected = { ...deployment, heartbeat2: alternate, haPrepReviewed: true as const };
      const pending = generate(project(target, selected));
      for (const [index, name] of [target.hostname, deployment.peerHostname].entries()) {
        const cli = pending.previewBlocks.find(({ file }) => file === fgcpNodeFiles[index])?.cli ?? "";
        assert.ok(cli.includes(`set hostname "${name}"`) && cli.includes(`set hbdev "${first}" 150 "${alternate}" 100`), label);
      }
      assert.deepEqual(nodeFiles(pending), [], label);
      assert.ok(["a", "b"].every((side) => pending.issues.some(({ path, pending }) => path === `deployment.haNodePrep.${side}` && pending)), label);
      assert.ok(!haMonitorPorts(entry, selected).some(({ name }) => name === alternate), label);
      assert.equal(fgcpDataDevice(entry, selected).ports.find(({ name }) => name === alternate)?.physical, false, label);
      assert.ok(pending.previewBlocks.some(({ file }) => file === sharedBaseline), label);
      assert.ok(!pending.files.some(({ name }) => name === sharedBaseline), label);
    }
  }
});

test("rack FGCP profiles preview the exact release and heartbeat for all 24 new hardware and build combinations", () => {
  const models = [
    ["FG-100F", "ha1", "ha2"], ["FG-101F", "ha1", "ha2"],
    ["FG-200E", "ha", "port14"], ["FG-201E", "ha", "port14"],
    ["FG-200F", "ha", "port16"], ["FG-201F", "ha", "port16"],
    ["FG-200G", "ha", "port16"], ["FG-201G", "ha", "port16"],
  ];
  for (const [model, first, second] of models) {
    const oldBuild = model.endsWith("G") ? "6687" : "1762";
    for (const [version, build] of [["7.2.13", oldBuild], ["7.4.12", "2902"], ["8.0.0", "0167"]]) {
      const target = { ...specialModel, model, version, build };
      const label = `${model} ${version} build ${build}`;
      const device = findDevice(target);
      assert.ok(device, label);
      assert.ok(supportsFortiGateHa(device), label);
      assert.deepEqual(fgcpHardware(device)?.heartbeat, [first, second], label);
      assert.equal(fgcpFortiLinkHardware(device), undefined, label);
      assert.equal(supportsFgcpFortiLink(device), false, label);

      const result = generate(project(target));
      for (const [index, hostname] of [target.hostname, deployment.peerHostname].entries()) {
        const preview = result.previewBlocks.find(({ file }) => file === fgcpNodeFiles[index]);
        assert.ok(preview, label);
        assert.ok(preview.cli.includes(`set hostname "${hostname}"`), label);
        assert.ok(preview.cli.includes(`set hbdev "${first}" 150 "${second}" 100`), label);
        assert.doesNotMatch(preview.cli, /^\s*set password/m, label);
      }
      assert.deepEqual(nodeFiles(result), [], label);
      assert.ok(result.previewBlocks.some(({ file }) => file === sharedBaseline), label);
      assert.ok(!result.files.some(({ name }) => name === sharedBaseline), label);

      const wrongBuild = version === "7.2.13" ? build === "6687" ? "1762" : "6687" : "3744";
      const unsupported = { ...target, build: wrongBuild };
      assert.equal(findDevice(unsupported), undefined, label);
      assert.equal(fgcpHardware(unsupported), undefined, label);
      assert.equal(generate(project(unsupported)).previewBlocks.length, 0, label);
    }
  }
  const supportedFortiLink = findDevice({ ...specialModel, version: "7.6.8", build: "3744" });
  assert.ok(supportedFortiLink);
  assert.deepEqual(fgcpFortiLinkHardware(supportedFortiLink)?.fortiLink, ["x1", "x2"]);
});

test("FG-120G/121G, FG-600F/601F and FG-900G/901G validate the selected data heartbeat on each exact build", () => {
  const releases = [["7.4.12", "2902"], ["7.6.6", "3652"], ["7.6.7", "3704"], ["7.6.8", "3744"], ["8.0.0", "0167"]];
  for (const model of ["FG-120G", "FG-121G", "FG-600F", "FG-601F", "FG-900G", "FG-901G"]) {
    const is120g = model === "FG-120G" || model === "FG-121G";
    const builds = is120g ? [...releases, ["7.2.13", "1762"]] : releases;
    for (const [version, build] of builds) {
      const target = { ...specialModel, model, version, build };
      const label = `${model} ${version} build ${build}`;
      const device = findDevice(target);
      assert.ok(device, label);
      assert.ok(supportsFortiGateHa(device), label);
      assert.deepEqual(fgcpHeartbeatOptions(device).map(({ name }) => name).sort(),
        ["ha", ...Array.from({ length: 16 }, (_, i) => `port${i + 1}`)].sort(), label);
      assert.deepEqual(fgcpHardware(device)?.heartbeatMbps, [model.startsWith("FG-90") ? [1000, 2500] : [1000], [1000]], label);
      assert.equal(supportsFgcpFortiLink(device), version === "7.6.8", label);
      if (version === "7.6.8") assert.deepEqual(fgcpFortiLinkHardware(device)?.fortiLink, ["x1", "x2"], label);

      const result = generate(project(target, { ...deployment, haPrepReviewed: true }));
      assert.equal(result.issues.filter(({ path, pending }) => path.startsWith("deployment.haNodePrep.") && pending).length, 2, label);
      for (const file of fgcpNodeFiles) {
        const preview = result.previewBlocks.find((block) => block.file === file);
        assert.match(preview?.cli ?? "", /set hbdev "ha" 150 "port16" 100/, label);
        assert.doesNotMatch(preview?.cli ?? "", /^\s*set password/m, label);
      }
      assert.deepEqual(nodeFiles(result), [], label);
      assert.ok(result.previewBlocks.some(({ file }) => file === sharedBaseline), label);
      assert.ok(!result.files.some(({ name }) => name === sharedBaseline), label);
      const invalidHeartbeat = generate(project(target, { ...deployment, heartbeat2: "port17" }));
      assert.deepEqual(invalidHeartbeat.previewBlocks.map(({ file }) => file), [sharedBaseline], label);
      assert.ok(!invalidHeartbeat.files.some(({ name }) => name === sharedBaseline), label);
      if (is120g) {
        const oob = { port: "mgmt", addressA: "192.0.2.10/24", addressB: "192.0.2.11/24", gateway: "192.0.2.1" };
        const planned = generate(project(target, { ...deployment, heartbeat2: "port15", oob }));
        for (const [index, file] of fgcpNodeFiles.entries()) {
          const cli = planned.previewBlocks.find((item) => item.file === file)?.cli ?? "";
          assert.match(cli, /set hbdev "ha" 150 "port15" 100[\s\S]*set interface "mgmt"/);
          assert.ok(cli.includes(`set ip 192.0.2.${10 + index} 255.255.255.0`), label);
        }
        assert.deepEqual(nodeFiles(planned), [], label);
        const conflict = generate({ ...project(target, { ...deployment, heartbeat2: "port15" }),
          aggregates: [{ name: "data", members: ["port15", "port16"], mode: "active", alias: "", cidr: "" }] });
        assert.ok(conflict.issues.some(({ path }) => path === "aggregates.0.members"), label);
        assert.ok(!conflict.previewBlocks.some(({ file }) => file === "02-interfaces.cli"), label);
      }
      assert.equal(fgcpHardware({ ...target, build: "0000" }), undefined, label);
    }
    assert.equal(fgcpHardware({ ...specialModel, model }), undefined);
    if (!is120g) assert.equal(fgcpHardware({ ...specialModel, model, build: "1762" }), undefined);
  }
});

function systemStatus(device: DeviceInput, hostname: string, serial: string, haMode: string, branch = "Branch point: 1762") {
  return [
    `Version: FortiGate-${device.model.slice(3)} v${device.version},build${device.build},260101 (GA.M)`,
    `Serial-Number: ${serial}`, `Hostname: ${hostname}`, "Operation Mode: NAT",
    "Current virtual domain: root", "Virtual domains status: 1 in NAT mode, 0 in TP mode",
    "Virtual domain configuration: disable", `Current HA mode: ${haMode}`, branch,
  ].join("\n");
}

function haStatus(device: DeviceInput) {
  return [
    "HA Health Status: OK", `Model: FortiGate-${device.model.slice(3)}`, "Mode: HA A-P",
    `Group Name: ${deployment.groupName}`, `Group ID: ${deployment.groupId}`,
    "ses_pickup: enable", "override: disable", "Configuration Status:",
    `  ${serialA}(updated 1 second ago): in-sync`, `  ${serialB}(updated 1 second ago): in-sync`,
    "HBDEV stats:",
    ...[serialA, serialB].flatMap((serial) => [`  ${serial}(updated 1 second ago):`,
      "    ha: physical/1000full, up", "    port16: physical/5000full, up"]),
    "number of member: 2",
    `${device.hostname}, ${serialA}, HA cluster index = 0`,
    `${deployment.peerHostname}, ${serialB}, HA cluster index = 1`,
    "number of vcluster: 1", "vcluster 1: work 169.254.0.1",
    `Primary: ${serialA}, HA operating index = 0`, `Secondary: ${serialB}, HA operating index = 1`,
  ].join("\n");
}

function readJoined(device: DeviceInput, branch?: string) {
  const prompt = `${device.hostname} (Primary) #`;
  const capture = [`${prompt} get system status`, systemStatus(device, device.hostname, serialA, "a-p, primary", branch),
    `${prompt} get system ha status`, haStatus(device), prompt].join("\n");
  return readFgcpObservation(capture, {
    ...device, hostnameA: device.hostname, hostnameB: deployment.peerHostname,
    groupName: deployment.groupName, groupId: deployment.groupId, sessionPickup: deployment.sessionPickup,
  });
}

test("FG-200G and FG-201G build 6687 require branch point 1762 for identity, joined HA and Primary-bound tables", () => {
  for (const model of ["FG-200G", "FG-201G"]) {
    const device = { ...specialModel, model };
    const primary = { ...device, name: device.hostname, serial: serialA };
    const prompt = `${primary.name} (Primary) #`;
    const table = [`${prompt} show system virtual-switch`, "config system virtual-switch", "end", prompt].join("\n");
    const identityText = systemStatus(device, device.hostname, serialA, "standalone");
    const identity = parseFortinetIdentity(identityText);
    assert.ok(identity && "identity" in identity);
    assert.deepEqual(identity.identity, { os: "FortiOS", model, version: "7.2.13", build: "6687" });
    assert.equal(readJoined(device).observation?.serialA, serialA);
    const capture = (branch?: string) =>
      [`${prompt} get system status`, systemStatus(device, device.hostname, serialA, "a-p, primary", branch), table].join("\n");
    assert.equal(readPrimaryCapture(capture(), primary), table);

    for (const bad of ["", "Branch point: 6687", "Branch point: 1762\nBranch point: 1762"]) {
      const invalid = parseFortinetIdentity(identityText.replace("Branch point: 1762", bad));
      assert.ok(invalid && "error" in invalid);
      assert.match(invalid.error, /Branch point: 1762/);
      assert.match(readJoined(device, bad).error ?? "", /Branch point: 1762/);
      assert.equal(readPrimaryCapture(capture(bad), primary), undefined);
    }
  }
});

test("build 6687 previews before inspection, exports separate guides after checking both nodes and unlocks the shared baseline after join", () => {
  const device = findDevice(specialModel);
  assert.ok(device);
  const prepare = (hostname: string, serial: string, branch?: string) => {
    const prompt = `${hostname} #`;
    const capture = [
      `${prompt} get system status`, systemStatus(specialModel, hostname, serial, "standalone", branch),
      `${prompt} show system virtual-switch`, "config system virtual-switch", "end",
      `${prompt} show system switch-interface`, "config system switch-interface", "end",
      `${prompt} show system interface`, "config system interface",
      'edit "port16"', 'set vdom "root"', "set type physical", "next", "end",
      `${prompt} show system dhcp server`, "config system dhcp server", "end",
      `${prompt} diagnose sys cmdb refcnt show system.interface.name port16`, "The total reference number is 0", prompt,
    ].join("\n");
    return readFgcpHeartbeatPrep(capture, device, ["ha", "port16"]);
  };
  const reviewed = { ...deployment, haPrepReviewed: true as const };
  const planned = generate(project(specialModel, reviewed));
  assert.ok(fgcpNodeFiles.every((name) => planned.previewBlocks.some(({ file }) => file === name)));
  assert.deepEqual(nodeFiles(planned), []);
  assert.match(prepare(specialModel.hostname, serialA, "Branch point: 6687").error ?? "", /Branch point: 1762/);
  const a = prepare(specialModel.hostname, serialA);
  const b = prepare(deployment.peerHostname, serialB);
  assert.ok(a.checked, a.error);
  assert.ok(b.checked, b.error);
  assert.deepEqual(nodeFiles(generate(project(specialModel, { ...reviewed, haNodePrep: { a: a.checked } }))), []);
  const prepared = { ...reviewed, haNodePrep: { a: a.checked, b: b.checked } };
  const beforeJoin = generate(project(specialModel, prepared));
  assert.deepEqual(nodeFiles(beforeJoin).map(({ name }) => name), [...fgcpNodeFiles]);
  assert.ok(nodeFiles(beforeJoin).every(({ text }) => text.includes('set hbdev "ha" 150 "port16" 100')));
  assert.ok(!beforeJoin.files.some(({ name }) => name === sharedBaseline));

  const joined = readJoined(specialModel);
  assert.ok(joined.observation, joined.error);
  const afterJoin = generate(project(specialModel, { ...prepared, haObservation: joined.observation }));
  assert.deepEqual(nodeFiles(afterJoin), []);
  const baseline = afterJoin.files.find(({ name }) => name === sharedBaseline);
  assert.ok(baseline);
  assert.match(baseline.detail ?? "", /Primary lab-fg-a/);
  assert.doesNotMatch(baseline.text, /^\s*set hostname/m);
});
