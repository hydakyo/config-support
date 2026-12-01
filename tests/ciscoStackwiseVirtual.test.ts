import assert from "node:assert/strict";
import { test } from "node:test";
import { svlJoinedTarget, svlSetupFiles, updateStackwiseVirtualNetwork } from "../src/ciscoStackwiseVirtual.ts";
import { newDeployment, type StackwiseVirtualInput } from "../src/deployment.ts";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { stackwiseVirtualDevice, stackwiseVirtualPortsResolver, stackwiseVirtualProfile, svlStandalonePorts, svlWiring } from "../src/stackwiseVirtualCatalog.ts";
import { readSvlJoined, readSvlStandalone, svlJoinedCommands, svlPrepCommands, type SvlStandaloneObservation } from "../src/stackwiseVirtualObservation.ts";
import { cisco } from "../src/platforms/cisco.ts";
import { svlxJoined, svlxStandalone } from "./fixtures/ciscoStackwiseVirtual.ts";

const model = "C9500-24Y4C";
const version = "17.18.5";
const baseline = "03-svl-baseline.cli";
const interfaces = "04-svl-interfaces.cli";
const preflight = "00-preflight-readonly.txt";
const checklist = "review-checklist.md";
const domainId = "40";
const serials = { a: "LAB00000001", b: "LAB00000002" };
const device = cisco.devices.find((entry) => entry.model === model && entry.version === version)!;
const settings: StackwiseVirtualInput = { kind: "cisco-stackwise-virtual", domainId, vlans: "20,USERS\n30,VOICE", ports: "2:1-3,access,20",
  lacp: "10,active,1:21+2:21,trunk,20+30,30" };
const project: ProjectInput = { device: { ...device, hostname: "lab-svl" }, profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [] };

function standalone(serial: string): SvlStandaloneObservation {
  return { model, version, hostname: "Switch", serial, bootMode: "INSTALL", sdmTemplate: "advanced" };
}

function output(deployment: StackwiseVirtualInput) {
  const result = generate({ ...project, deployment });
  return { ...result, file: Object.fromEntries(result.files.map(({ name, text }) => [name, text])) };
}

function joined(design: StackwiseVirtualInput = settings): StackwiseVirtualInput {
  const { serials: _serials, bootMode: _bootMode, ...verification } = svlJoinedTarget(device, design);
  return { ...design, joinedSerials: serials, reviewed: true, networkReviewed: true,
    observation: { verification, serials, hostname: "Switch", bootMode: "INSTALL", activeMember: 2, standbyMember: 1 } };
}

test("StackWise Virtual starts as a design with exact native port presets for each supported SKU", () => {
  assert.deepEqual(newDeployment(settings.kind), { kind: settings.kind, domainId: "", vlans: "", ports: "", lacp: "" });
  for (const [count, ports] of [[24, [25, 26, 24]], [48, [49, 50, 48]]] as const) {
    const target = cisco.devices.find((entry) => entry.model === `C9500-${count}Y4C`)!;
    assert.ok(stackwiseVirtualProfile(target));
    assert.equal(stackwiseVirtualProfile({ ...target, version: "17.18.4" }), undefined);
    assert.deepEqual(svlWiring(target, settings).map(({ a, b }) => [a, b]), ports.map((number, index) => {
      const name = `${index === 2 ? "Twe" : "Hu"}1/0/${number}`;
      return [name, name];
    }));
    const inventory = stackwiseVirtualDevice(target, settings)!;
    assert.equal(inventory.ports.length, 2 * (count + 4));
    assert.equal(inventory.ports.filter(({ lacp }) => !lacp).length, 6);
    const resolve = stackwiseVirtualPortsResolver(inventory);
    assert.deepEqual(resolve("2:1-2"), { names: ["Twe2/0/1", "Twe2/0/2"], ranges: [["Twe2/0/1", "Twe2/0/2"]] });
    assert.match(String(resolve(`2:${count - 1}-${count}`)), /dành riêng cho Fast Hello DAD/);
  }
  const other = cisco.devices.find((entry) => entry.model === "C9300X-12Y")!;
  assert.equal(generate({ ...project, device: { ...other, hostname: "lab-svl" }, deployment: settings }).files.length, 0);
  assert.equal(generate({ ...project, platform: { vlans: settings.vlans, ports: "Twe1/0/24,access,20" } }).files
    .some(({ name, text }) => name === "02-interfaces.cli" && text.includes("interface Twe1/0/24")), true);
});

test("C9500X creates native SVL setup per SKU and protects the selected links when exporting data CLI", () => {
  for (const [sku, count, presets, dadPrefix] of [
    ["C9500X-28C8D", 36, ["Hu1/0/34", "Hu1/0/35", "Hu1/0/36"], "Hu"],
    ["C9500X-60L4D", 64, ["Fou1/0/31", "Fou1/0/34", "Fif1/0/64"], "Fif"],
  ] as const) {
    const target = cisco.devices.find((entry) => entry.model === sku)!;
    const c9500xProject = { ...project, device: { ...target, hostname: "lab-svlx" } };
    const exportDesign = (deployment: StackwiseVirtualInput) => generate({ ...c9500xProject, deployment });
    assert.equal(stackwiseVirtualProfile({ ...target, version: "17.18.4" }), undefined);
    const desired: StackwiseVirtualInput = { ...settings, vlans: "20,USERS\n4094,CORE", ports: "2:1-2,access,4094",
      lacp: "126,active,1:8+2:8,trunk,20+4094,4094" };
    assert.deepEqual(svlWiring(target, desired).map(({ a, b }) => [a, b]), presets.map((name) => [name, name]));
    assert.ok(svlStandalonePorts(target, "dad").every(({ name }) => name.startsWith(dadPrefix)));
    assert.equal(stackwiseVirtualDevice(target, desired)?.ports.length, count * 2);
    const a = readSvlStandalone(svlxStandalone(sku), target);
    const b = readSvlStandalone(svlxStandalone(sku).replace(serials.a, serials.b), target);
    if ("error" in a || "error" in b) assert.fail(JSON.stringify({ a, b }));
    const prepared: StackwiseVirtualInput = { ...desired, preparation: { a, b }, prepReviewed: true };
    const fileMap = (deployment: StackwiseVirtualInput) => Object.fromEntries(exportDesign(deployment).files.map(({ name, text }) => [name, text]));
    const setup = fileMap(prepared);
    const preview = exportDesign(desired);
    assert.deepEqual(preview.files.map(({ name }) => name), [preflight, checklist]);
    assert.deepEqual(Object.keys(setup), [preflight, ...svlSetupFiles, checklist]);
    for (const name of svlSetupFiles) {
      assert.equal(preview.previewBlocks.find(({ file }) => file === name)?.cli, setup[name]);
      assert.ok(presets.every((port) => setup[name].includes(`interface ${port}\n no shutdown\n stackwise-virtual`)));
      assert.doesNotMatch(setup[name], /^(?:reload|write memory|switch )/m);
    }
    assert.match(setup[checklist], /Bắt đầu reload.*Đấu đủ hai SVL và một DAD/);
    assert.doesNotMatch(setup[checklist], /VLAN 4094 không dùng|Dành Port-channel 127/);
    const damaged = { ...prepared, dadA: sku === "C9500X-28C8D" ? "Fou1/0/15" : "Fou1/0/32" };
    assert.equal(fileMap(damaged)[svlSetupFiles[0]], undefined);
    assert.match(fileMap(damaged)[checklist], /Sơ đồ dự kiến[\s\S]*\| Fast Hello DAD \| TBD \| TBD \| TBD \|/);
    assert.doesNotMatch(fileMap(damaged)[checklist], /switch 1 renumber 2|Bắt đầu reload/);
    assert.ok(exportDesign(damaged).issues.some(({ path }) => path === "deployment.dadA"));
    const observation = readSvlJoined(svlxJoined(sku, 2), svlJoinedTarget(target, prepared));
    if ("error" in observation) assert.fail(observation.error);
    const joined: StackwiseVirtualInput = { ...desired, observation, joinedSerials: observation.serials, reviewed: true, networkReviewed: true };
    const ready = fileMap(joined);
    assert.deepEqual(Object.keys(ready), [preflight, baseline, interfaces, checklist]);
    assert.equal(preview.previewBlocks.find(({ file }) => file === interfaces)?.cli, ready[interfaces]);
    assert.match(ready[interfaces], /^vlan 4094$/m);
    assert.match(ready[interfaces], /^interface Port-channel126$/m);
    assert.match(ready[checklist], /Member 2 Active, member 1 Standby\. SVL Up\/Bundled/);
    const invalid = exportDesign({ ...joined, ports: `2:${count},access,20` });
    assert.ok(invalid.issues.some(({ message }) => message.includes("dành riêng cho Fast Hello DAD")));
    assert.ok(!invalid.files.some(({ name }) => name === interfaces));
  }
});

test("StackWise Virtual setup requires independent switch evidence and only emits selected wiring", () => {
  const a = standalone(serials.a);
  const b = standalone(serials.b);
  assert.deepEqual(output(settings).file[preflight], `${svlPrepCommands.join("\n")}\n`);
  assert.deepEqual(output({ ...settings, preparation: { a }, prepReviewed: true }).file[svlSetupFiles[0]], undefined);
  assert.equal(svlJoinedTarget(device, { ...settings, preparation: { a } }).serials?.a, serials.a);
  assert.equal(svlJoinedTarget(device, { ...settings, preparation: { a } }).serials?.b, undefined);
  for (const [invalid, error] of [[{ ...b, serial: a.serial }, /cùng serial/], [{ ...b, bootMode: "BUNDLE" as const }, /cùng chế độ boot/],
    [{ ...b, sdmTemplate: "core" }, /cùng SDM/], [{ ...b, model: "C9500-48Y4C" }, /đúng model và firmware/]] as const) {
    const bad = output({ ...settings, preparation: { a, b: invalid }, prepReviewed: true });
    assert.equal(bad.file[svlSetupFiles[0]], undefined);
    assert.ok(bad.issues.some(({ message }) => error.test(message)));
  }
  const prep: StackwiseVirtualInput = { ...settings, svlB1: "Hu1/0/27", dadB: "Twe1/0/23", preparation: { a, b }, prepReviewed: true };
  const ready = output(prep);
  const preview = output({ ...prep, preparation: undefined, prepReviewed: undefined });
  assert.deepEqual(Object.keys(preview.file), [preflight, checklist]);
  for (const name of svlSetupFiles) assert.equal(preview.previewBlocks.find(({ file }) => file === name)?.cli, ready.file[name]);
  assert.deepEqual(Object.keys(ready.file), [preflight, ...svlSetupFiles, checklist]);
  assert.match(ready.file[svlSetupFiles[0]], /domain 40\n exit\ninterface Hu1\/0\/25/);
  assert.match(ready.file[svlSetupFiles[1]], /interface Hu1\/0\/27\n stackwise-virtual link 1[\s\S]*interface Twe1\/0\/23\n stackwise-virtual dual-active-detection/);
  assert.doesNotMatch(ready.file[svlSetupFiles[1]], /^(?:write memory|reload|switch |hostname|interface (?:Twe|Hu)2)/m);
  assert.match(ready.file[checklist], /serial LAB00000002[\s\S]*\| SVL 1 \| Hu1\/0\/25 \| Hu1\/0\/27 \| Hu2\/0\/27 \|/);
  assert.match(ready.file[checklist], /Bắt đầu reload.*Đấu đủ hai SVL.*trong khi cả hai đang khởi động lại/);
  for (const [patch, path] of [
    [{ domainId: "40\nreload" }, "deployment.domainId"], [{ svlA2: "Hu1/0/25" }, "deployment.svlA2"],
    [{ svlB2: "Twe1/0/20" }, "deployment.svlB2"], [{ dadB: "Twe2/0/23" }, "deployment.dadB"],
    [{ priorityA: "16" }, "deployment.priorityA"],
  ] as const) {
    const blocked = output({ ...prep, ...patch });
    assert.ok(blocked.issues.some((issue) => issue.path === path), path);
    assert.equal(blocked.file[svlSetupFiles[0]], undefined, path);
    assert.ok(!blocked.previewBlocks.some(({ file }) => file === svlSetupFiles[0]), path);
  }
});

test("A confirmed pair exports shared CLI once using actual Active and retains phase when proof is cleared", () => {
  const installed = joined({ ...settings, priorityA: "16", vlans: "20,USERS,192.0.2.1/24\n30,VOICE,198.51.100.1/24" });
  const ready = output(installed);
  assert.deepEqual(ready.issues, []);
  assert.deepEqual(Object.keys(ready.file), [preflight, baseline, interfaces, checklist]);
  assert.match(ready.file[baseline], /^configure terminal\nhostname lab-svl\nno ip http server\nvtp mode off\n/);
  assert.match(ready.files.find(({ name }) => name === baseline)?.detail ?? "", /member 2/);
  assert.match(ready.file[interfaces], /interface Twe2\/0\/3\n switchport\n switchport mode access/);
  assert.match(ready.file[interfaces], /interface Twe1\/0\/21[\s\S]*channel-group 10 mode active[\s\S]*interface Twe2\/0\/21[\s\S]*channel-group 10 mode active[\s\S]*interface Port-channel10/);
  assert.match(ready.file[interfaces], /interface Vlan30\n ip address 198\.51\.100\.1 255\.255\.255\.0/);
  assert.doesNotMatch(ready.file[interfaces], /^ip routing$/m);
  assert.match(ready.file[checklist], /IP routing bật mặc định/);
  assert.doesNotMatch(ready.file[checklist], /## Dựng cặp mới/);
  const badTimeout = { ...project, platform: { timeout: "31" } };
  const pending = generate({ ...badTimeout, deployment: installed });
  assert.equal(pending.previewBlocks.find(({ file }) => file === interfaces)?.cli, ready.file[interfaces]);
  assert.deepEqual(pending.files.filter(({ name }) => name.endsWith(".cli")).map(({ name, text }) => [name, text]),
    [[interfaces, ready.file[interfaces]]]);
  const conflict = generate({ ...badTimeout, deployment: { ...installed, ports: "2:24,access,20" } });
  assert.ok(conflict.issues.some(({ message }) => /dành riêng cho Fast Hello DAD/.test(message)));
  assert.ok(!conflict.previewBlocks.some(({ file }) => file === interfaces));
  assert.equal(ready.file[preflight], `${svlJoinedCommands.join("\n")}\n`);
  for (const stale of [{ ...installed, reviewed: undefined }, { ...installed, observation: undefined },
    { ...installed, domainId: "41" }, { ...installed, dadB: "Twe1/0/23" }, { ...installed, joinedSerials: { ...serials, b: serials.a } }]) {
    const waiting = output(stale);
    assert.deepEqual(Object.keys(waiting.file), [preflight, checklist]);
    assert.equal(waiting.file[preflight], ready.file[preflight]);
  }
  const edited = output(updateStackwiseVirtualNetwork(installed, { ports: "2:1-4,access,20" }));
  assert.deepEqual(Object.keys(edited.file), [preflight, baseline, checklist]);
  assert.ok(edited.issues.some(({ path, pending }) => path === "deployment.reviewed" && pending));
});

test("StackWise Virtual rejects reserved VLAN, Port-channel and hardware links in a batch while retaining the baseline", () => {
  for (const [patch, error] of [
    [{ vlans: `${settings.vlans}\n4094,Reserved` }, /VLAN 4094 dành riêng/],
    [{ lacp: "127,active,1:21+2:21,access,20" }, /1–126/],
    [{ lacp: "128,active,1:21+2:21,access,20" }, /1–126/],
    [{ lacp: "10,active,1:21+2:24,access,20" }, /Twe2\/0\/24 dành riêng/],
    [{ ports: "Twe2/0/23-24,access,20" }, /dành riêng cho Fast Hello DAD/],
    [{ ports: "HundredGigE1/0/25,access,20" }, /dành riêng cho SVL 1/],
    [{ ports: "Twe1/0/2-Twe2/0/2,access,20" }, /một member/],
    [{ ports: "2:27-29,access,20" }, /29 chưa hỗ trợ/],
    [{ ports: "1:20-21,access,20" }, /Twe1\/0\/21 đã được gán/],
  ] as const) {
    const result = output(joined({ ...settings, ...patch }));
    assert.ok(result.issues.some(({ message }) => error.test(message)), JSON.stringify({ patch, issues: result.issues }));
    assert.equal(result.file[interfaces], undefined);
    assert.ok(!result.previewBlocks.some(({ file }) => file === interfaces));
    assert.ok(result.file[baseline]);
  }
  const highest = output(joined({ ...settings, lacp: "126,active,1:21+2:21,access,20" }));
  assert.deepEqual(highest.issues, []);
  assert.match(highest.file[interfaces], /^interface Port-channel126$/m);
});

test("StackWise Virtual draft keeps the wiring and data design but discards evidence and acknowledgements", () => {
  const design = { ...settings, svlB1: "Hu1/0/27", dadB: "Twe1/0/23", priorityB: "12" };
  const text = serializeDraft({ ...project, deployment: { ...joined(design), preparation: { a: standalone(serials.a) }, prepReviewed: true } });
  assert.doesNotMatch(text, /serials|observation|reviewed|prepReviewed|LAB0000000/i);
  const restored = readDraft(text);
  assert.deepEqual(restored.deployment, design);
  assert.deepEqual(generate(restored).files.map(({ name }) => name), [preflight, checklist]);
});
