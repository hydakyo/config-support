import assert from "node:assert/strict";
import test from "node:test";
import { devices } from "../src/catalog.ts";
import { canRetainDeviceDesign, detectDevice, deviceTarget, sameDeviceHardware, sameDeviceTarget } from "../src/deviceIdentity.ts";
import type { DeviceCatalogEntry } from "../src/model.ts";

const fosType: Record<string, string> = {
  "G610": "170.0", "DS-6610B": "170.0", "G620": "162.5", "DS-6620B": "162.5",
  "G710": "191.0", "DS-7710B": "191.0", "G720": "181.0", "DS-7720B": "181.0",
  "G630": "173.0", "DS-6630B": "173.0", "G730": "189.8", "DS-7730B": "189.8",
  "DS-6620B-V2": "183.5", "DS-6630B-V2": "184.0",
  "SN3600B": "170.1", "SN6600B": "183.0", "SN6650B": "184.0",
  "SN3700B": "191.0", "SN6700B": "181.5", "SN6750B": "189.8",
  "SAN24B-6": "170.0", "SAN64B-6": "183.0", "SAN128B-6": "184.0",
  "SAN24B-7": "191.0", "SAN64B-7": "181.0", "SAN128B-7": "189.3",
};

function vrpIdentity(model: string, version: string) {
  return `<lab-huawei> display version\nHuawei YunShan OS\nVersion 1.24.1.1 (S5700 ${version})\n` +
    `HUAWEI CloudEngine S5735-L-V2 uptime is 0 day, 2 hours, 30 minutes\n` +
    `${model}(Master) 1 : uptime is 0 day, 2 hours, 30 minutes\n3.Board Type : ${model}\n<lab-huawei>`;
}

function identityOutput({ os, model, version, build, hardwareRevision, cloudProvider, hypervisor }: DeviceCatalogEntry): string {
  switch (os) {
    case "FortiOS": {
      const image = model === "FG-VM64-KVM-AHV" ? "FG-VM64-KVM" : model;
      const status = `Version: FortiGate-${image.slice(3)} v${version},build${build},261101 (GA.M)` +
        (version === "7.2.13" && build === "6687" ? "\nBranch point: 1762" : "");
      return hardwareRevision
        ? `${status}\nModel name: FortiGate-${model.slice(3)}\nHardware Revision: ${hardwareRevision}`
        : status;
    }
    case "FortiSwitchOS":
      return `Version: FortiSwitch-${model.slice(3)} v${version},build${build},261101 (GA)`;
    case "PAN-OS": {
      if (model.startsWith("PA-")) return `model: ${model}\nsw-version: ${version}`;
      const modes: Record<string, string> = { ESXi: "VMware ESXi", KVM: "KVM", AWS: "Amazon AWS", Azure: "Microsoft Azure", GCP: "GCE" };
      const platform = cloudProvider ?? hypervisor;
      const mode = (platform && modes[platform]) || "other";
      return `model: PA-VM\nsw-version: ${version}\nvm-license: ${model.split("-").slice(0, 2).join("-")}\nvm-mode: ${mode}\ncloud-mode: ${cloudProvider ? "cloud" : "non-cloud"}`;
    }
    case "IOS":
      return `Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version ${version}, RELEASE SOFTWARE (fc3)\nModel number: ${model}`;
    case "IOS XE":
      return `Cisco IOS XE Software, Version ${version}\nModel Number : ${model}`;
    case "Cisco ASA":
      return `Cisco Adaptive Security Appliance Software Version ${version}\nDevice Manager Version 7.24(10)\nHardware: ${model}, 15000 MB RAM`;
    case "Gaia":
      return `Product version Check Point Gaia ${version}\nOS build 222\nPlatform: Check Point ${model}`;
    case "NX-OS":
      return `NXOS: version ${version}\ncisco Nexus9000 ${model.slice(4)} Chassis`;
    case "MDS NX-OS":
      return `Cisco Nexus Operating System (NX-OS) Software\nsystem: version ${version}\ncisco MDS ${model.slice(4, -3)} FC Chassis\nNAME: "Chassis", DESCR: "FC switch"\nPID: ${model}, VID: V01, SN: REDACTED`;
    case "Fabric OS":
      return `Fabric OS: v${version}\nswitchType: ${fosType[model]}\nswitchMode: Native`;
    case "Catalyst 1200/1300":
      return `Active-image: flash://system/images/running.ros\n  Version: ${version}\nNAME: "1", DESCR: "Switch"\nPID: ${model}, VID: V01, SN: REDACTED`;
    case "AOS-CX":
      return `Product Name : ${model} Switch\nAOS-CX Version : PL.${version}`;
    case "AOS-Switch":
      return `Image stamp: /ws/swbuildm/example\n  ${version}\nBoot Image: Primary\nProduct SKU : ${model}`;
    case "Comware 7": {
      const family = model.startsWith("JL") ? "5140" : model.startsWith("JH") ? "5510" : "5520";
      return `HPE Comware Software, Version ${version}, Release ${build.slice(1)}\nHPE ${family} Switch ${model} uptime is 0 weeks, 0 days`;
    }
    case "VRP":
      return vrpIdentity(model, `${version}${build}`);
    case "Junos OS":
      return `Hostname: sw\nModel: ${model.toLowerCase()}\nJunos: ${version}`;
    case "Junos OS SRX":
      return `Hostname: srx\nModel: ${model.toLowerCase()}\nJunos: ${version}.4`;
    case "EOS":
      return `Arista ${model}\nSoftware image version: ${version}`;
    default:
      throw new Error(`Missing CLI fixture for ${os}`);
  }
}

test("identity field fixtures match their exact catalog tuples for supported CLI formats", () => {
  for (const entry of devices) {
    const description = `${entry.os} ${entry.model} ${entry.version} ${entry.build} ${entry.hardwareRevision ?? ""}`;
    const parsed = detectDevice(identityOutput(entry));
    assert.ok("identity" in parsed, description);
    assert.equal(parsed.reason, undefined, description);
    assert.ok(parsed.matches.includes(entry), description);
    assert.equal(parsed.matches.every((match) => match.os === entry.os && match.version === entry.version &&
      match.build === entry.build && match.hardwareRevision === entry.hardwareRevision), true, description);
    assert.ok(parsed.needsPlatform || parsed.matches.length === 1, description);
  }
});

test("Huawei VRP identity rejects mixed chassis, stack members and unlisted software", () => {
  const model = "S5735-L24T4XE-A-V2";
  const fixture = vrpIdentity(model, "V600R024C10");
  const matching = detectDevice(fixture);
  assert.ok("identity" in matching);
  assert.equal(matching.identity.model, model);
  assert.equal(matching.identity.observedOsBuild, "1.24.1.1");
  assert.equal(matching.matches.length, 1);
  const systemView = detectDevice(fixture.replaceAll("<lab-huawei>", "[lab-huawei]"));
  assert.ok("identity" in systemView && systemView.matches.length === 1);
  for (const input of [
    fixture.replace("<lab-huawei> display version", "<other-switch> display version"),
    fixture.replace("<lab-huawei> display version", "[other-switch] display version"),
    fixture.replace("HUAWEI CloudEngine", "[lab-huawei] display version\nHUAWEI CloudEngine"),
    fixture.replace("(Master) 1", "(Master) 2"),
    fixture.replace("3.Board Type", `${model}(Standby) 2 : uptime is 0 day\n3.Board Type`),
    fixture.replace("Type : S5735-L24T4XE-A-V2", "Type : S5735-L48T4XE-A-V2"),
  ]) assert.ok("error" in detectDevice(input));
  for (const input of [fixture.replace("C10)", "C10SPC500)"), fixture.replace("C10)", "C00)"),
    fixture.replace(`${model}(Master)`, `Patch Version: V600R024HP1501\n${model}(Master)`)]) {
    const unmatched = detectDevice(input);
    assert.ok("identity" in unmatched);
    assert.equal(unmatched.matches.length, 0);
  }
});

test("SRX identity displays the observed build and selects only a matching service release", () => {
  const read = (version: string) => detectDevice(`Hostname: branch\nModel: srx345\nJunos: ${version}`);
  const matching = read("24.4R2-S5.4");
  assert.ok("identity" in matching);
  assert.equal(matching.identity.os, "Junos OS SRX");
  assert.equal(matching.identity.observedOsBuild, "4");
  assert.deepEqual(matching.matches.map(({ model, version }) => [model, version]), [["SRX345", "24.4R2-S5"]]);
  const unlisted = read("24.4R2-S4.12");
  assert.ok("identity" in unlisted && unlisted.matches.length === 0);
});

test("an OEM switchType requires explicit label selection and filters the choices by exact firmware", () => {
  const common = "switchType: 170.0\nswitchMode: Native";
  const patch = detectDevice(`Fabric OS: v9.2.2c1\n${common}`);
  const release = detectDevice(`Fabric OS: v9.2.2c\n${common}`);
  assert.ok("identity" in patch && "identity" in release);
  assert.deepEqual(patch.matches.map(({ model }) => model), ["G610", "DS-6610B", "SAN24B-6"]);
  assert.deepEqual(release.matches.map(({ model }) => model), ["G610", "SN3600B"]);
  assert.equal(patch.needsPlatform && release.needsPlatform, true);
  const releaseOutsideCatalog = detectDevice(`Fabric OS: v9.2.2d2\n${common}`);
  assert.ok("identity" in releaseOutsideCatalog);
  assert.deepEqual(releaseOutsideCatalog.matches, []);
  assert.match(releaseOutsideCatalog.reason ?? "", /đúng phiên bản/);
});

test("identity never substitutes firmware, build or missing hardware revision", () => {
  const cisco = detectDevice("Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version 15.2(7)E11, RELEASE SOFTWARE (fc3)\nModel number: C1000-24T-4X-L");
  assert.ok("identity" in cisco);
  assert.match(cisco.reason ?? "", /đúng phiên bản/);
  assert.deepEqual(cisco.matches, []);
  const version = "Version: FortiGate-91G v8.0.0,build0167,261101 (GA.M)";
  const missing = detectDevice(version);
  assert.ok("identity" in missing);
  assert.match(missing.reason ?? "", /get hardware status/);
  assert.deepEqual(missing.matches, []);
  const selected = detectDevice(`${version}\nModel name: FortiGate-91G\nHardware Board ID: 003`);
  assert.ok("identity" in selected);
  assert.equal(selected.matches.length, 1);
  assert.equal(selected.matches[0].hardwareRevision, "Rev2");
  assert.equal(selected.matches[0].build, "0167");
});

test("identity rejects mixed, partial and paginated CLI", () => {
  const nx = "NXOS: version 10.4(8)M\ncisco Nexus9000 C93180YC-FX3 Chassis";
  for (const clip of [
    `${nx}\nVersion: FortiGate-91G v8.0.0,build0167,261101 (GA.M)`,
    `${nx}\n--More--`,
    `${nx}\r% Invalid input detected at '^' marker.`,
    `${nx}\n\u001b[1m`,
    "show running config only",
  ]) {
    assert.ok("error" in detectDevice(clip), clip);
  }
});

test("retargeting distinguishes firmware from model and revision changes", () => {
  const rev1 = devices.find(({ model, version, hardwareRevision }) => model === "FG-91G" && version === "7.6.7" && hardwareRevision === "Rev1");
  const rev2 = devices.find(({ model, version, hardwareRevision }) => model === "FG-91G" && version === "7.6.7" && hardwareRevision === "Rev2");
  const newerRev1 = devices.find(({ model, version, hardwareRevision }) => model === "FG-91G" && version === "7.6.8" && hardwareRevision === "Rev1");
  assert.ok(rev1 && rev2 && newerRev1);
  const project = { device: { ...deviceTarget(rev1), hostname: "lab-fw" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
  assert.ok(sameDeviceHardware(rev1, newerRev1));
  assert.equal(sameDeviceTarget(rev1, newerRev1), false);
  assert.ok(canRetainDeviceDesign(project, newerRev1));
  assert.equal(canRetainDeviceDesign(project, rev2), false);
  assert.equal(canRetainDeviceDesign(project, { ...deviceTarget(rev1), vendor: "paloalto" }), false);
  assert.equal(canRetainDeviceDesign(project, { ...deviceTarget(rev1), model: "FG-90G" }), false);
  assert.equal(canRetainDeviceDesign(project, { ...deviceTarget(rev1), hardwareRevision: undefined }), false);

  const unspecified = { ...project, device: { ...project.device, hardwareRevision: undefined } };
  assert.ok(canRetainDeviceDesign(unspecified, rev1));
  assert.ok(canRetainDeviceDesign(unspecified, rev2));
  assert.equal(canRetainDeviceDesign(unspecified, newerRev1), false);
  assert.equal(canRetainDeviceDesign(unspecified, { ...deviceTarget(rev1), build: "9999" }), false);
  assert.equal(canRetainDeviceDesign(unspecified, { ...deviceTarget(rev1), hardwareRevision: "Rev3" }), false);
});
