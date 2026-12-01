import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { managedFortiSwitchOptions, resetDeploymentReview, type FortiLinkSplitInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { fortiLinkSplitControllerFile, fortiLinkSplitNetworkFile, renderFortiLinkSplit } from "../src/fortiLinkSplit.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";

const controller = devices.find(({ model, version, build }) => model === "FG-201G" && version === "7.6.8" && build === "3744")!;
const hostname = "lab-branch-fgt";
const design: FortiLinkSplitInput = {
  kind: "fortilink-split",
  a: { model: "FS-124F", uplink: "port25", isl: "port26", serial: "S124FTTEST000001", ports: "1-20,access,20\n21-24,trunk,20+30,30" },
  b: { model: "FS-148F-POE", uplink: "port49", isl: "port50", serial: "S148FTTEST000002", ports: "1-48,access,30" },
  vlans: "20,USERS\n30,IOT", quarantineVlan: "quarantine",
};
const management = { hostname, ipv4: "169.254.1.1", mask: "255.255.255.0" };
const prep: FortiLinkSplitInput = { ...design, aggregateState: "existing", management, prepReviewed: true };
const observation = { switchIdA: design.a.serial, switchIdB: design.b.serial, switchVersion: "7.6.8", switchBuild: "1164" };
const online: FortiLinkSplitInput = { ...design, aggregateState: "split", management, observation, reviewed: true };

function project(deployment: FortiLinkSplitInput): ProjectInput {
  const { vendor, model, version, build } = controller;
  return { device: { vendor, model, version, build, hostname }, deployment, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };
}

function exports(settings: FortiLinkSplitInput, device = controller) {
  const { files, issues, ready } = renderFortiLinkSplit(settings, device, hostname);
  return { files: Object.fromEntries(files.map(({ name, text }) => [name, text])), issues, ready };
}

test("Optical FortiLink Split offers the same compatible 10G models on both exact firmware pairs", () => {
  const candidates = managedFortiSwitchOptions(controller, "split");
  assert.equal(candidates.length, 15);
  assert.ok(candidates.every(({ model, version, build }) => /^FS-(124F|148F|124G|424E|448E)(?:-|$)/.test(model) && version === "7.6.8" && build === "1164"));
  const previous = { ...controller, model: "FG-200G", version: "7.6.6", build: "3652" };
  const legacy = managedFortiSwitchOptions(previous, "split");
  assert.deepEqual(legacy.map(({ model }) => model), candidates.map(({ model }) => model));
  assert.ok(legacy.every(({ version, build }) => version === "7.6.6" && build === "1137"));
  assert.match(exports(prep, previous).files["review-checklist.md"], /FortiSwitchOS 7\.6\.6 build 1137[\s\S]*lỗi NTPD/);
  for (const unsupported of [{ version: "7.6.7", build: "3704" }, { build: "3652" }, { model: "FG-1800F" }]) {
    assert.deepEqual(managedFortiSwitchOptions({ ...controller, ...unsupported }, "split"), []);
  }
});

test("controller export needs verified existing aggregate and fresh prep review, and preserves its member, IP and services", () => {
  for (const settings of [design, { ...prep, prepReviewed: undefined }, { ...prep, aggregateState: undefined }]) {
    assert.equal(exports(settings).files[fortiLinkSplitControllerFile], undefined);
  }
  const { files, ready } = exports(prep);
  assert.equal(ready, true);
  assert.match(files[fortiLinkSplitControllerFile], /edit "fortilink"[\s\S]*set auto-auth-extension-device disable\n\s+set lacp-mode active\n\s+set min-links 1\n\s+set fortilink-neighbor-detect fortilink\n\s+set fortilink-split-interface enable/);
  assert.doesNotMatch(files[fortiLinkSplitControllerFile], /(?:^|\n)\s*(?:delete|purge|set member|set ip|config system (?:dhcp|ntp)|config switch-controller managed-switch)/);
  assert.equal(files[fortiLinkSplitNetworkFile], undefined);
  assert.match(files["00-preflight-readonly.txt"], /diagnose netlink aggregate name fortilink/);
  assert.match(files["review-checklist.md"], /FortiGate x1 \| A port25[\s\S]*A port26 \| B port50[\s\S]*FortiGate x2 \| B port49/);
  for (const settings of [{ ...prep, a: { ...prep.a, isl: "port25" } }, { ...prep, b: { ...prep.b, uplink: "port25" } },
    { ...prep, b: { ...prep.b, serial: prep.a.serial } }]) {
    assert.equal(exports(settings).files[fortiLinkSplitControllerFile], undefined);
  }
  assert.ok(exports({ ...prep, b: { ...prep.b, serial: "" } }).files[fortiLinkSplitControllerFile]);
  assert.ok(generate(project(prep)).files.some(({ name }) => name === "01-fgt-baseline.cli"));
  assert.ok(generate(project(online)).files.every(({ name }) => name !== "01-fgt-baseline.cli"));
});

test("standalone branch Split uses the revision-specific member pair and copper 108F paths", () => {
  const branch = devices.find(({ model, version, hardwareRevision }) => model === "FG-90G" && version === "7.6.8" && hardwareRevision === "Rev1")!;
  const switchA = { ...prep.a, model: "FS-108F", uplink: "port8", isl: "port7", ports: "1-6,access,20" };
  const switchB = { ...prep.b, model: "FS-108F-POE", uplink: "port8", isl: "port7", ports: "1-6,access,20" };
  const result = exports({ ...prep, a: switchA, b: switchB }, branch);
  assert.match(result.files["review-checklist.md"], /FortiGate a \| A port8[\s\S]*FortiGate b \| B port8[\s\S]*Nối a đến A/);
  assert.match(result.files[fortiLinkSplitControllerFile], /set fortilink-split-interface enable/);
  assert.equal(exports({ ...prep, a: switchA, b: switchB, management: undefined }, branch).ready, false);
  const linked = { ...online, a: switchA, b: switchB };
  assert.ok(exports(linked, branch).files[fortiLinkSplitNetworkFile]);
  assert.equal(exports({ ...linked, a: { ...switchA, ports: "1-7,access,20" } }, branch).files[fortiLinkSplitNetworkFile], undefined);
  assert.equal(exports({ ...linked, b: { ...switchB, uplink: "port9" } }, branch).files[fortiLinkSplitNetworkFile], undefined);
});

test("FortiLink split exports shared VLANs once and per-switch ports by serial after healthy observation and review", () => {
  const { files, issues } = exports(online);
  assert.deepEqual(issues, []);
  const cli = files[fortiLinkSplitNetworkFile];
  assert.equal(cli.match(/edit "USERS"/g)?.length, 1);
  assert.equal(cli.match(/edit "IOT"/g)?.length, 1);
  const [a, b] = cli.split(`    edit "${design.b.serial}"`);
  assert.match(a, /edit "S124FTTEST000001"[\s\S]*edit "port1"\n\s*set vlan "USERS"/);
  assert.match(a, /edit "port24"\n\s*set vlan "IOT"[\s\S]*set allowed-vlans "USERS"/);
  assert.match(b, /edit "port48"\n\s*set vlan "IOT"\n\s*set discard-mode all-tagged/);
  assert.match(b, /set untagged-vlans "quarantine"\n\s*set allowed-vlans "quarantine"/);
  assert.match(a, /set untagged-vlans "quarantine"\n\s*set allowed-vlans "USERS" "quarantine"/);
  assert.doesNotMatch(a, /edit "port(?:25|26)"/);
  assert.doesNotMatch(b, /edit "port(?:49|50)"/);
  assert.equal(files[fortiLinkSplitControllerFile], undefined);
  for (const proof of [{ ...observation, switchIdB: design.a.serial }, { ...observation, switchBuild: "1137" }, undefined]) {
    assert.equal(exports({ ...online, observation: proof }).files[fortiLinkSplitNetworkFile], undefined);
  }
  assert.equal(exports({ ...online, reviewed: undefined }).files[fortiLinkSplitNetworkFile], undefined);
  assert.equal(exports({ ...online, aggregateState: "existing" }).files[fortiLinkSplitNetworkFile], undefined);
});

test("FortiLink split previews the controller and known switch targets while export still needs readback", () => {
  const pending = renderFortiLinkSplit({ ...design, b: { ...design.b, serial: "" } }, controller, hostname);
  const previews = new Map(pending.previewBlocks?.map(({ file, cli }) => [file, cli]));
  assert.equal(previews.get(fortiLinkSplitControllerFile), exports(prep).files[fortiLinkSplitControllerFile]);
  const network = previews.get(fortiLinkSplitNetworkFile) ?? "";
  assert.match(network, /edit "IOT"[\s\S]*edit "S124FTTEST000001"[\s\S]*edit "port24"/);
  assert.doesNotMatch(network, /edit ""|S148FTTEST000002|edit "port48"/);
  assert.ok(pending.files.every(({ name }) => !name.endsWith(".cli")));
  assert.equal(renderFortiLinkSplit(design, controller, hostname).previewBlocks?.find(({ file }) => file === fortiLinkSplitNetworkFile)?.cli,
    exports(online).files[fortiLinkSplitNetworkFile]);
  assert.ok(!renderFortiLinkSplit({ ...design, b: { ...design.b, serial: design.a.serial } }, controller, hostname).previewBlocks?.length);
});

test("FortiLink split retains the baseline preview after adoption with no VLAN design", () => {
  const withoutNetwork = { vlans: "", a: { ...design.a, ports: "" }, b: { ...design.b, ports: "" } };
  const pending = generate(project({ ...design, ...withoutNetwork }));
  const prepared = generate(project({ ...prep, ...withoutNetwork }));
  const adopted = generate(project({ ...online, ...withoutNetwork }));
  const file = "01-fgt-baseline.cli";
  const planned = pending.previewBlocks.find((block) => block.file === file)?.cli;
  assert.match(planned ?? "", /set hostname "lab-branch-fgt"/);
  assert.equal(prepared.files.find(({ name }) => name === file)?.text, planned);
  assert.deepEqual(adopted.previewBlocks.map((block) => [block.file, block.cli]), [[file, planned]]);
  assert.ok(pending.files.every(({ name }) => !name.endsWith(".cli")));
  assert.ok(adopted.files.every(({ name }) => !name.endsWith(".cli")));
});

test("FortiLink split preserves an existing quarantine VLAN selected for the static port set", () => {
  const custom = exports({ ...online, quarantineVlan: "qtn.fortilink" });
  assert.match(custom.files[fortiLinkSplitNetworkFile], /set untagged-vlans "qtn\.fortilink"[\s\S]*set allowed-vlans "USERS" "qtn\.fortilink"/);
  assert.doesNotMatch(custom.files[fortiLinkSplitNetworkFile], /edit "qtn\.fortilink"/);
  const none = exports({ ...online, quarantineVlan: "" });
  assert.match(none.files[fortiLinkSplitNetworkFile], /unset untagged-vlans\n\s*unset allowed-vlans/);
  for (const invalid of ["USERS", "port1", "fortilink", '"\nconfig system global']) {
    const result = exports({ ...online, quarantineVlan: invalid });
    assert.equal(result.files[fortiLinkSplitNetworkFile], undefined);
    assert.ok(result.issues.some(({ path }) => path === "deployment.quarantineVlan"));
  }
});

test("access/trunk ranges cannot cross reserved uplink or ISL, extend past the model, or reuse ports on a switch", () => {
  for (const [side, ports, message] of [
    ["a", "24-25,access,20", /port25.*uplink FortiLink/], ["a", "26,trunk,20+30,20", /port26.*ISL/],
    ["a", "29,access,20", /29/], ["b", "48-50,access,20", /port49.*uplink FortiLink/],
    ["b", "50,trunk,20+30,30", /port50.*ISL/], ["b", "1,access,20\n1-2,access,30", /port1.*đã được gán/],
  ] as const) {
    const result = exports({ ...online, [side]: { ...online[side], ports } });
    assert.equal(result.files[fortiLinkSplitNetworkFile], undefined);
    assert.ok(result.issues.some((issue) => issue.path === `deployment.${side}.ports` && message.test(issue.message)), ports);
  }
  const injection = { ...online, b: { ...online.b, serial: '"\nend\nconfig system interface' } };
  assert.equal(exports(injection).files[fortiLinkSplitNetworkFile], undefined);
});

test("saved drafts keep wiring and port plans and only emit read-only files until evidence is reacquired", () => {
  const loaded = readDraft(serializeDraft(project({ ...prep, ...online })));
  assert.deepEqual(loaded.deployment, design);
  assert.equal(generate(loaded).files.some(({ name }) => name.endsWith(".cli")), false);
  assert.equal(Object.values(resetDeploymentReview({ ...prep, ...online }) ?? {}).includes(observation), false);
  assert.deepEqual(generate({ ...project(prep), physical: [{ port: "x1", alias: "Standalone", cidr: "" }] }).files.map(({ name }) => name),
    ["00-preflight-readonly.txt"]);
});
