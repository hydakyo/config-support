import assert from "node:assert/strict";
import { test } from "node:test";
import { catalystUplinkFields, readCatalystUplinkInventory, requiredCatalystUplinks } from "../src/catalystUplinks.ts";
import { readWorkspaceDraft, serializeWorkspaceDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { switchEditorInput } from "../src/liveSwitchDesign.ts";
import type { ProjectInput } from "../src/model.ts";
import { cisco } from "../src/platforms/cisco.ts";
import { readStackwiseDeploymentObservation } from "../src/stackwiseObservation.ts";

const hostname = "lab-uplink";
const c9300 = "C9300-24T";
const networkName = "02-interfaces.cli";
const stackNetworkName = "02-stack-interfaces.cli";
const target = (model: string) => {
  const device = cisco.devices.find((item) => item.model === model && item.version === "17.18.4");
  assert.ok(device, model);
  return device;
};

function design(model: string, platform: Record<string, string> = {}): ProjectInput {
  return { device: { ...target(model), hostname }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
    platform: { vlans: "20,USERS\n30,VOICE", ...platform } };
}

function inventory(model: string, modules: (string | undefined)[]) {
  const udi = (pid: string, serial: string) => `PID: ${pid}   , VID: V01   , SN: ${serial}`;
  return [`${hostname}#show inventory`, 'NAME: "c93xx Stack", DESCR: "c93xx Stack"', udi(model, "TESTCHASSIS1"),
    ...modules.flatMap((pid, index) => [
      `NAME: "Switch ${index + 1}", DESCR: "${model}"`, udi(model, `TESTCHASSIS${index + 1}`),
      ...(pid ? [`NAME: "Switch ${index + 1} FRU Uplink Module 1", DESCR: "Unknown Uplink Module"`, udi(pid, `TESTMOD${index + 1}`)] : []),
    ]), 'NAME: "Te1/1/1", DESCR: "SFP"', udi("SFP-10G-SR", "TESTOPTIC1"), `${hostname}#`].join("\n");
}

test("standalone module inventory extends only the native uplink range for each compatible PID", () => {
  for (const [model, pid, prefix, count] of [
    ["C9200-24P", "C9200-NM-4G", "Gi", 4], ["C9200-48T", "C9200-NM-4X", "Te", 4],
    [c9300, "C9300-NM-4G", "Gi", 4], [c9300, "C9300-NM-4M", "Te", 4], [c9300, "C9300-NM-8X", "Te", 8],
    [c9300, "C9300-NM-2Y", "Twe", 2], [c9300, "C9300-NM-2Q", "Fo", 2],
    ["C9300X-12Y", "C9300X-NM-2C", "Hu", 2], ["C9300X-24Y", "C9300X-NM-4C", "Hu", 4],
    ["C9300X-24HX", "C9300X-NM-8M", "Te", 8], ["C9300X-48TX", "C9300X-NM-8Y", "Twe", 8],
  ] as const) {
    const project = design(model, { uplinkModule1: pid, ports: `${prefix}1/1/1-${count},trunk,20+30,30` });
    const result = generate(project);
    const preview = result.previewBlocks.find(({ file }) => file === networkName)?.cli ?? "";
    assert.match(preview, new RegExp(`^interface ${prefix}1/1/${count}$`, "m"), pid);
    assert.equal(result.switching?.usedPorts.size, count, pid);
    assert.equal(result.files.some(({ name }) => name === networkName), false, pid);
    const port = `${prefix}1/1/${count + 1}`;
    project.platform!.ports = `${port},access,20`;
    const invalid = generate(project);
    assert.ok(invalid.issues.some(({ path, message }) => path === "platform.ports" && message.includes(port)), pid);
    assert.equal(invalid.previewBlocks.some(({ file }) => file === networkName), false, pid);
  }
  assert.deepEqual(catalystUplinkFields(target("C9200L-24P-4X")), []);
  assert.equal(catalystUplinkFields(target("C9300X-24HX"))[0].options?.some(({ value }) => value === "C9300X-NM-4C"), false);
  assert.equal(catalystUplinkFields(target("C9300X-12Y"))[0].options?.some(({ value }) => value === "C9300X-NM-4C"), false);
});

test("proof requires complete inventory, exact chassis and slot PID and survives neither scope changes nor drafts", () => {
  const pid = "C9300-NM-2Q";
  const project = design(c9300, { uplinkModule1: pid, ports: "FortyGigabitEthernet1/1/1-2,trunk,20+30,30" });
  const required = [{ member: 1 as const, pid, ports: ["Fo1/1/1", "Fo1/1/2"] }];
  const read = (value: string) => readCatalystUplinkInventory(value, project, [...required]);
  const text = inventory(c9300, [pid]);
  for (const candidate of [text.replace(/\n[^\n]+#$/, ""), text.replace("show inventory", "show inventory | include PID"),
    text.replaceAll(hostname, "other-chassis"), inventory("C9300-48T", [pid]), inventory(c9300, [undefined]),
    inventory(c9300, ["C9300-NM-8X"]), inventory(c9300, [pid, undefined]), text.replace("Uplink Module 1", "Uplink Module 2"),
    text.replace('NAME: "Te1/1/1"', 'NAME: "Switch 1 FRU Uplink Module 1"')]) {
    assert.ok("error" in read(candidate), candidate);
  }
  const accepted = read(text);
  assert.ok("observation" in accepted);
  const before = generate(project).previewBlocks.find(({ file }) => file === networkName)?.cli;
  const matched = { ...project, catalystUplinkObservation: accepted.observation };
  assert.ok(generate(matched).issues.some(({ path }) => path === "platform.uplinkNative"));
  assert.equal(generate(matched).files.some(({ name }) => name === networkName), false);
  const reviewed: ProjectInput = { ...matched, catalystUplinkObservation: { ...accepted.observation, nativeReviewKey: "Fo1/1/1, Fo1/1/2" } };
  assert.equal(generate(reviewed).files.find(({ name }) => name === networkName)?.text, before);
  const changed = generate({ ...reviewed, platform: { ...project.platform, ports: "Fo1/1/2,trunk,20+30,30" } });
  assert.ok(changed.issues.some(({ path, message }) => path === "platform.uplinkNative" && message.includes("Fo1/1/2")));
  assert.ok(changed.previewBlocks.some(({ file }) => file === networkName));
  assert.equal(changed.files.some(({ name }) => name === networkName), false);
  assert.equal(generate({ ...reviewed, device: { ...project.device, hostname: "different" } }).files.some(({ name }) => name === networkName), false);
  const draft = serializeWorkspaceDraft({ project: reviewed, values: {} });
  assert.doesNotMatch(draft, /TESTCHASSIS|TESTMOD|catalystUplinkObservation/);
  const reopened = readWorkspaceDraft(draft).project;
  assert.equal(reopened.platform?.uplinkModule1, pid);
  assert.equal(reopened.catalystUplinkObservation, undefined);
  assert.equal(generate(reopened).previewBlocks.find(({ file }) => file === networkName)?.cli, before);
});

test("StackWise checks the members actually used and retains the baseline export", () => {
  const pid = "C9300-NM-8X";
  const alternate = "C9300-NM-4G";
  const project: ProjectInput = { ...design(c9300, { uplinkModule1: pid, uplinkModule2: alternate }),
    deployment: { kind: "cisco-stackwise", vlans: "20,USERS\n30,VOICE", ports: "Te1/1/7-8,trunk,20+30,30", lacp: "",
      reviewed: true, observation: { activeMember: 1, standbyMember: 2, verification: { model: c9300, version: "17.18.4", ringGbps: 480, hostname } } } };
  assert.equal(project.deployment?.kind, "cisco-stackwise");
  const planned = generate(project);
  const network = planned.previewBlocks.find(({ file }) => file === stackNetworkName)?.cli;
  assert.match(network ?? "", /^interface Te1\/1\/8$/m);
  assert.ok(planned.files.some(({ name }) => name === "01-stack-baseline.cli"));
  assert.equal(planned.files.some(({ name }) => name === stackNetworkName), false);
  const editor = switchEditorInput(project, planned.device, "interfaces");
  assert.deepEqual(editor.resolveSelection?.("Te1/1/8+Gi2/1/4"), { names: ["Te1/1/8", "Gi2/1/4"], ranges: [["Te1/1/8"], ["Gi2/1/4"]] });
  assert.match(String(editor.resolveSelection?.("Te2/1/1")), /chưa hỗ trợ/);
  const required = requiredCatalystUplinks(planned.device!, project.platform, true, planned.switching?.usedPorts);
  assert.deepEqual(required, [{ member: 1, pid, ports: ["Te1/1/7", "Te1/1/8"] }]);
  const observed = { ...project.deployment.observation!, uplinkModules: { 1: pid } };
  const verified = { ...project, deployment: { ...project.deployment, observation: observed } };
  assert.equal(generate(verified).files.find(({ name }) => name === stackNetworkName)?.text, network);
  for (const design of [project, verified]) {
    const pending = generate({ ...design, platform: { ...design.platform, dns: "192.0.2." } });
    assert.equal(pending.previewBlocks.find(({ file }) => file === stackNetworkName)?.cli, network);
    assert.equal(pending.files.some(({ name }) => name === "01-stack-baseline.cli"), false);
    assert.equal(pending.files.find(({ name }) => name === stackNetworkName)?.text, design === verified ? network : undefined);
  }
  assert.doesNotMatch(serializeWorkspaceDraft({ project: verified, values: {} }), /uplinkModules|observation/);
  const crossStack = { ...verified, platform: { ...verified.platform, uplinkModule2: pid },
    deployment: { ...verified.deployment, lacp: "10,active,Te1/1/1+Te2/1/1,trunk,20+30,30" } };
  const plannedLag = generate(crossStack);
  assert.match(plannedLag.previewBlocks.find(({ file }) => file === stackNetworkName)?.cli ?? "", /interface Te1\/1\/1[\s\S]*interface Te2\/1\/1[\s\S]*interface Port-channel10/);
  assert.equal(plannedLag.files.some(({ name }) => name === stackNetworkName), false);
  const integratedOnly = generate({ ...project, deployment: { ...project.deployment, ports: "1:1-3,access,20" } });
  assert.ok(integratedOnly.files.some(({ name }) => name === stackNetworkName));
});

test("StackWise verifies module PID from the same full console capture as the ring and SSO", () => {
  const ring = [
    `${hostname}#show switch detail`, "Switch# Role Mac Address Priority Version State",
    "*1 Active 0200.0000.0001 1 V01 Ready", "2 Standby 0200.0000.0002 1 V01 Ready",
    "Stack Port Status Neighbors", "Switch# Port 1 Port 2 Port 1 Port 2", "1 OK OK 2 2", "2 OK OK 1 1",
    `${hostname}#show version`, "Switch Ports Model SW Version SW Image Mode", "------ ----- ----- ---------- -------- ----",
    `* 1 24 ${c9300} 17.18.04 CAT9K_IOSXE INSTALL`, `2 24 ${c9300} 17.18.04 CAT9K_IOSXE INSTALL`,
    `${hostname}#show switch stack-ring speed`, "Stack Ring Speed : 480G", "Stack Ring Configuration: Full", "Stack Ring Protocol : StackWise",
    `${hostname}#show redundancy states`, "my state = 13 -ACTIVE", "peer state = 8 -STANDBY HOT", "Communications = Up",
    "Redundancy Mode (Operational) = sso", "Redundancy Mode (Configured) = sso",
  ].join("\n");
  const complete = `${ring}\n${inventory(c9300, ["C9300-NM-8X", "C9300-NM-4G"])}`;
  const read = (text: string) => readStackwiseDeploymentObservation(text, { model: c9300, hostname, version: "17.18.4", ringGbps: 480 }, true);
  for (const text of [`${ring}\n${hostname}#`, complete.replace(`${hostname}#show inventory`, "other-stack#show inventory"),
    complete.replace(/\n[^\n]+#$/, "")]) assert.ok("error" in read(text));
  const result = read(complete);
  assert.ok(!("error" in result), JSON.stringify(result));
  assert.deepEqual(result.uplinkModules, { 1: "C9300-NM-8X", 2: "C9300-NM-4G" });
});
