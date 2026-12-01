import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aossVsfMadFile, aossVsfNetworkDevice, aossVsfObservationKey, aossVsfProfile, aossVsfSetupFiles,
} from "../src/aossVsf.ts";
import type { AossVsfInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { planLiveInterfaces, resultWithLiveInterfaces } from "../src/liveInterfaceDesign.ts";
import type { SwitchDesignRow } from "../src/liveSwitchDesign.ts";
import type { ProjectInput } from "../src/model.ts";

const current = "WC.16.11.0027";
const previous = "WC.16.11.0024";
const preflight = "00-preflight-readonly.txt";
const checklist = "review-checklist.md";
const baseline = "04-wc-vsf-baseline.cli";
const network = "05-wc-vsf-interfaces.cli";
const design: AossVsfInput = {
  kind: "aoss-vsf", domainId: "500", madVlan: "200", madPort1: "8", madPort2: "8",
  vlans: "20 USERS 192.0.2.2/24\n30 VOICE", ports: "1/1-1/3 access 20", lags: "10 1/7,2/7 trunk 20 30",
};

function project(deployment = design, model = "JL253A", version = current): ProjectInput {
  return {
    device: { vendor: "aruba", model, version, build: "", hostname: "lab-access-vsf" },
    profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], deployment,
  };
}

function cli(result: ReturnType<typeof generate>, name: string) {
  return result.previewBlocks.find(({ file }) => file === name)?.cli;
}

function exportsFor(result: ReturnType<typeof generate>) {
  return result.files.filter(({ name }) => name.endsWith(".cli")).map(({ name }) => name);
}

function observation(input: ProjectInput, settings: AossVsfInput, madUp: boolean): NonNullable<AossVsfInput["observation"]> {
  const { device } = generate(input);
  assert.ok(device);
  return {
    key: aossVsfObservationKey(device, settings), commander: 2, serials: ["LABMEMBER01", "LABMEMBER02"],
    madConfigured: madUp, madUp,
  };
}

test("2930F VSF exposes two dedicated setup previews for each supported SKU and exact firmware", () => {
  for (const [model, first, last, speed, versions] of [
    ["JL253A", 25, 28, "10G", [current, previous]], ["JL254A", 49, 52, "10G", [current, previous]],
    ["JL255A", 25, 28, "10G", [current]], ["JL256A", 49, 52, "10G", [current]],
    ["JL258A", 9, 10, "10G", [current]], ["JL261A", 25, 28, "1G", [current]], ["JL262A", 49, 52, "1G", [current]],
  ] as const) {
    for (const version of versions) {
      const result = generate(project(design, model, version));
      const profile = aossVsfProfile(result.device);
      assert.equal(profile?.speed, speed);
      assert.deepEqual(profile.candidates, Array.from({ length: last - first + 1 }, (_, index) => String(first + index)));
      assert.deepEqual(exportsFor(result), []);
      for (const [index, file] of aossVsfSetupFiles.entries()) {
        const member = index + 1;
        assert.equal(cli(result, file), [
          "configure terminal", "vsf member " + member + " priority " + (index ? 150 : 200),
          "vsf member " + member + " link 1 " + (last - 1) + "," + last, "vsf enable domain 500", "",
        ].join("\n"));
      }
      const notes = result.files.find(({ name }) => name === checklist)?.text ?? "";
      assert.match(notes, speed === "10G" ? /J9281D hoặc J9283D/ : /SFP SX 1G J4858D/);
      assert.match(notes, /Chain Active|Chain.*đang Active/);
    }
  }
  for (const input of [
    project(design, "JL255A", previous), project(design, "JL253A", "WC.16.11.0026"),
    project(design, "JL320A", current), project(design, "JL253A", current.replace("WC", "KB")),
  ]) {
    const result = generate(input);
    assert.equal(exportsFor(result).length, 0);
    assert.ok(aossVsfSetupFiles.every((name) => !cli(result, name)));
  }
});

test("2930F exports setup, VLAN MAD, and shared configuration at the verified stages", () => {
  const initial = generate(project());
  assert.deepEqual(initial.files.map(({ name }) => name), [preflight, checklist]);
  for (const file of [...aossVsfSetupFiles, aossVsfMadFile, baseline, network]) assert.ok(cli(initial, file), file);
  const preparing = generate(project({ ...design, prepReviewed: true }));
  assert.deepEqual(exportsFor(preparing), [...aossVsfSetupFiles]);
  for (const file of aossVsfSetupFiles) assert.equal(preparing.files.find(({ name }) => name === file)?.text, cli(initial, file));

  const chain = observation(project(), design, false);
  const joined = generate(project({ ...design, observation: chain }));
  assert.deepEqual(exportsFor(joined), [aossVsfMadFile]);
  assert.equal(joined.files.find(({ name }) => name === aossVsfMadFile)?.text, cli(initial, aossVsfMadFile));
  assert.match(cli(joined, aossVsfMadFile) ?? "", /vlan 200[\s\S]*untagged 1\/8,2\/8[\s\S]*vsf vlan-mad 200/);
  assert.ok(aossVsfSetupFiles.every((name) => !cli(joined, name)));

  const degraded = generate(project({ ...design, observation: { ...chain, madConfigured: true }, reviewed: true }));
  assert.deepEqual(exportsFor(degraded), []);
  assert.equal(cli(degraded, aossVsfMadFile), undefined);
  const verified = { ...chain, madConfigured: true, madUp: true };
  assert.deepEqual(exportsFor(generate(project({ ...design, observation: verified }))), []);
  const reviewed = generate(project({ ...design, observation: verified, reviewed: true }));
  assert.deepEqual(exportsFor(reviewed), [baseline, network]);
  assert.equal(reviewed.files.find(({ name }) => name === network)?.text, cli(initial, network));
  assert.match(cli(reviewed, network) ?? "", /trunk 1\/7,2\/7 Trk10 lacp[\s\S]*vlan 20 untagged 1\/1-1\/3[\s\S]*vlan 30 tagged Trk10/);
  assert.match(cli(reviewed, baseline) ?? "", /hostname "lab-access-vsf"[\s\S]*no telnet-server/);
  assert.match(reviewed.files.find(({ name }) => name === network)?.detail ?? "", /Commander.*2/);
});

test("2930F keeps standalone numbered ports and reserves VSF ports, MAD ports and VID only in a pair", () => {
  const input = project();
  const paired = generate(input);
  assert.ok(paired.device);
  const inventory = aossVsfNetworkDevice(paired.device, design);
  for (const name of ["1/27", "1/28", "2/27", "2/28", "1/8", "2/8"]) {
    const port = inventory.ports.find((item) => item.name === name);
    assert.deepEqual([port?.physical, port?.vlan, port?.lacp], [false, false, false]);
    const access = generate(project({ ...design, ports: name + " access 20" }));
    const trunk = generate(project({ ...design, lags: "10 1/7," + name + " access 20" }));
    assert.equal(cli(access, network), undefined, name);
    assert.equal(cli(trunk, network), undefined, name);
    assert.ok(access.issues.some(({ path }) => path === "platform.ports"), name);
    assert.ok(trunk.issues.some(({ path }) => path === "platform.lags"), name);
  }
  const clash = generate(project({ ...design, vlans: design.vlans + "\n200 CUSTOMERS" }));
  assert.ok(clash.issues.some(({ path }) => path === "platform.vlans"));
  assert.equal(cli(clash, aossVsfMadFile), undefined);
  assert.equal(cli(clash, network), undefined);

  const standalone = generate({
    ...input, deployment: undefined,
    platform: { factoryReviewed: "yes", vlans: "200 CUSTOMERS", ports: "8 access 200", lags: "10 27,28 access 200" },
  });
  assert.deepEqual(standalone.issues, []);
  const standaloneCli = standalone.files.find(({ name }) => name === "02-interfaces.cli")?.text ?? "";
  assert.match(standaloneCli, /trunk 27,28 Trk10 lacp[\s\S]*vlan 200 untagged 8/);
  assert.doesNotMatch(standaloneCli, /(?:1|2)\//);
});

test("2930F rejects ranges across member boundaries in both raw and live entries, and shows the corrected CLI immediately", () => {
  const input = project();
  const rejectedRaw = generate(project({ ...design, ports: "1/4-2/4 access 20" }));
  assert.match(rejectedRaw.issues.find(({ path }) => path === "platform.ports")?.message ?? "", /một member/i);
  assert.equal(cli(rejectedRaw, network), undefined);

  const base = generate(input);
  const row: SwitchDesignRow = {
    key: 1, type: "port", name: "", id: "", portsA: "1/4-2/4", portsB: "", lacp: "active",
    membership: { mode: "access", vlanId: "20", taggedIds: [], tagNative: false },
  };
  const rejected = planLiveInterfaces(input, base, { "switch-rows": [row] });
  const invalidResult = resultWithLiveInterfaces(input, base, rejected);
  assert.equal(cli(invalidResult, network), undefined);
  assert.match(invalidResult.issues.find(({ path }) => path === "liveSwitchRows.1")?.message ?? "", /một member/i);
  const corrected = planLiveInterfaces(input, base, { "switch-rows": [{ ...row, portsA: "1/4-1/5+2/4-2/5" }] });
  const live = resultWithLiveInterfaces(input, base, corrected);
  assert.match(cli(live, network) ?? "", /vlan 20 untagged 1\/4-1\/5\nvlan 20 untagged 2\/4-2\/5/);
  assert.deepEqual(exportsFor(live), []);
});

test("2930F keeps VSF settings in drafts and invalidates stale readback on changes", () => {
  const settings: AossVsfInput = {
    ...design, link11: "25", link12: "26", link21: "27", link22: "28", priority1: "201", priority2: "151",
  };
  const verified: AossVsfInput = {
    ...settings, prepReviewed: true, reviewed: true, observation: observation(project(settings), settings, true),
  };
  assert.deepEqual(exportsFor(generate(project(verified))), [baseline, network]);
  for (const patch of [{ domainId: "501" }, { priority2: "152" }, { madPort2: "6" }, { link21: "26" }]) {
    const changed = generate(project({ ...verified, ...patch }));
    assert.ok(!exportsFor(changed).includes(network));
  }
  for (const patch of [{ domainId: "4294967296" }, { priority1: "256" }, { link12: "25" }, { link21: "8" }]) {
    const invalid = generate(project({ ...verified, ...patch }));
    assert.deepEqual(exportsFor(invalid), []);
    assert.ok(aossVsfSetupFiles.every((name) => !cli(invalid, name)));
  }
  const draft = serializeDraft(project(verified));
  assert.doesNotMatch(draft, /LABMEMBER|prepReviewed|madConfigured|madUp|observation|"reviewed"/);
  const restored = readDraft(draft);
  assert.deepEqual(restored.deployment, settings);
  assert.deepEqual(exportsFor(generate(restored)), []);
  assert.match(cli(generate(restored), aossVsfSetupFiles[0]) ?? "", /priority 201\nvsf member 1 link 1 25,26/);
});
