import assert from "node:assert/strict";
import { test } from "node:test";
import { devices } from "../src/catalog.ts";
import { readDraft, retargetFirmwareDesign, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { isSanDevice, sanFileName, sanMirrorsPortsB, sanPortText, updateSanPlatform } from "../src/platforms/san.ts";
import { invalidateMds9132tExpansion, mergeSanPortLicenseObservation, sanPortLicenseTargetKey, type SanPortLicenseState } from "../src/sanPortLicense.ts";
import { readSanZoning } from "../src/sanZoningObservation.ts";

const endpointA = "ESX_A,initiator,1000000000000001\nARRAY_A,target,50:00:00:00:00:00:00:01";
const endpointB = "ESX_B,initiator,10:00:00:00:00:00:00:02\nARRAY_B,target,50:00:00:00:00:00:00:02";
const designA = { sanEndpointsA: endpointA, sanZonesA: "ZONE_A,esx_a,array_a", sanPortsA: "0-2+23" };
const designB = { sanHostnameB: "san-b", sanPortsB: "1-4",
  sanEndpointsB: endpointB, sanZonesB: "ZONE_B,ESX_B,ARRAY_B" };
const reviewedA = { sanIsolatedA: "yes", sanActiveA: "yes" };
const reviewedB = { sanIsolatedB: "yes", sanActiveB: "yes" };
const filenames = (result: ReturnType<typeof generate>) => result.files.map(({ name }) => name);
const ready = (result: ReturnType<typeof generate>, name: string) => result.files.find((file) => file.name === name)?.text;
const preview = (result: ReturnType<typeof generate>, file: string) => result.previewBlocks.find((block) => block.file === file)?.cli;

function project(platform: Record<string, string>, model = "G610", release?: string): ProjectInput {
  const entry = devices.find((device) => device.model === model && (release === undefined || device.version === release));
  assert.ok(entry, model);
  const { vendor, version, build } = entry;
  return { device: { vendor, model, version, build, hostname: "san-a" }, profile: "standard", baseline: {},
    physical: [], aggregates: [], vlans: [], platform };
}

test("SAN catalog checks first and last FC port of each model/firmware without applying Ethernet CLI", () => {
  const entries = devices.filter(isSanDevice);
  const vendors = [...new Set(entries.map(({ vendor }) => vendor))];
  const modelCounts = Object.fromEntries(vendors.map((vendor) => [vendor,
    new Set(entries.filter((entry) => entry.vendor === vendor).map(({ model }) => model)).size,
  ]));
  assert.deepEqual(modelCounts, { brocade: 6, dell: 8, hpe: 6, ibm: 6, cisco: 10 });
  const mdsProfiles = entries.filter(({ os }) => os === "MDS NX-OS");
  assert.equal(mdsProfiles.length, 20);
  for (const [model, count] of [["DS-C9148S-K9", 48], ["DS-C9220I-K9", 12], ["DS-C9250I-K9", 40], ["DS-C9396S-K9", 96]] as const) {
    const profiles = mdsProfiles.filter((entry) => entry.model === model);
    assert.deepEqual(profiles.map(({ version }) => version), ["9.4(5)", "9.4(5a)"]);
    assert.ok(profiles.every(({ ports }) => ports.length === count && ports.at(-1)?.name === `fc1/${count}`));
  }
  for (const entry of entries) {
    const mds = entry.os === "MDS NX-OS";
    const firstPort = entry.ports[0];
    const lastPort = entry.ports.at(-1)!;
    const first = firstPort.frontPanelNumber ?? firstPort.name;
    const last = lastPort.frontPanelNumber ?? lastPort.name;
    const plan = { ...designA, sanVsanA: "100", sanPortsA: `${first}-${last}`, ...(mds ? { sanMdsZoningModeA: "enhanced" } : {}),
      ...(entry.model === "DS-C9132T-K9" ? { sanMdsModuleA: "M9XT-FC1632" } : {}) };
    const sample = project(plan, entry.model, entry.version);
    const result = generate(sample);
    const name = sanFileName("A", "ports");
    const cli = preview(result, name);
    assert.ok(cli?.endsWith("\n"), entry.model);
    assert.equal(preview(result, sanFileName("A", "mode")), mds ? "configure terminal\nzone mode enhanced vsan 100\n" : undefined);
    for (const port of entry.ports) {
      const line = mds ? `interface ${port.name}` : `portcfgpersistentdisable ${port.name}`;
      assert.ok(cli?.split("\n").includes(line), `${entry.model}: ${port.name}`);
    }
    const invalid = generate(project({ ...plan, sanPortsA: `${first}-${Number(last) + 1}` }, entry.model, entry.version));
    assert.ok(invalid.issues.some(({ path }) => path === "platform.sanPortsA"), entry.model);
    assert.equal(preview(invalid, name), undefined, entry.model);
    assert.equal(filenames(result).includes("02-interfaces.cli"), false, entry.model);
  }
});

test("enhanced MDS staging is copyable in order and requires current readback to open FC ports", () => {
  const model = "DS-C9148T-K9";
  const input = project({ ...designA, ...designB, sanMode: "dual", sanPortsA: "fc1/7", sanPortsB: "fc1/8",
    sanVsanA: "100", sanVsanB: "200", sanMdsZoningModeA: "enhanced", ...reviewedB }, model);
  const planned = generate(input);
  const mode = sanFileName("A", "mode");
  const activation = sanFileName("A", "activate");
  const commit = sanFileName("A", "commit");
  const enable = sanFileName("A", "enable");
  assert.equal(preview(planned, mode), "configure terminal\nzone mode enhanced vsan 100\n");
  assert.match(preview(planned, sanFileName("A", "zoning")) ?? "", /no zone default-zone permit vsan 100[\s\S]*fcalias name ESX_A/);
  assert.doesNotMatch(preview(planned, sanFileName("A", "zoning")) ?? "", /zone commit|zoneset activate/);
  assert.equal(preview(planned, activation), "configure terminal\nzoneset activate name ZSET_san_a vsan 100\n");
  assert.equal(preview(planned, commit), "configure terminal\nzone commit vsan 100\n");
  assert.ok([mode, activation, commit, enable].every((name) => !filenames(planned).includes(name)));
  assert.equal(preview(planned, enable), undefined);
  assert.equal(ready(planned, sanFileName("B", "commit")), undefined);
  assert.ok(ready(planned, sanFileName("B", "enable")));

  const checked = { ...input, platform: { ...input.platform, ...reviewedA } };
  const pending = generate(checked);
  assert.equal(ready(pending, commit), preview(planned, commit));
  assert.equal(ready(pending, enable), undefined);
  assert.ok(pending.issues.some((issue) => issue.path === "platform.sanZoningReadbackA" && issue.pending));
  const readback = ["san-a# show zoneset active vsan 100", "zoneset name ZSET_san_a vsan 100", "zone name ZONE_A vsan 100",
    "pwwn 10:00:00:00:00:00:00:01", "pwwn 50:00:00:00:00:00:00:01", "san-a# show zone status vsan 100",
    "VSAN: 100 default-zone: deny distribute: full Interop: default", "mode: enhanced merge-control: allow", "session: none", "hard-zoning: enabled broadcast: disabled",
    "Active Zoning Database :", "DB size: 64 bytes", "Name: ZSET_san_a Zonesets:1 Zones:1", "Pending (Session) DB size:",
    "Full DB Copy size: 0 bytes", "Active DB Copy size: 0 bytes", "Status: Commit completed at 15:19:49 UTC Jun 11 2015", "san-a#"].join("\n");
  const parsed = readSanZoning(readback, pending.device!, "san-a", "100", "enhanced");
  assert.ok("observation" in parsed, JSON.stringify(parsed));
  assert.ok("error" in readSanZoning(readback, pending.device!, "san-a", "100", "basic"));
  const basicProof = readSanZoning(readback.replace("mode: enhanced", "mode: basic").replace("Commit completed", "Activation completed"),
    pending.device!, "san-a", "100");
  assert.ok("observation" in basicProof);
  assert.equal(ready(generate({ ...checked, sanZoningObservations: { A: basicProof.observation } }), enable), undefined);
  const observed = { ...checked, sanZoningObservations: { A: parsed.observation } };
  assert.match(ready(generate(observed), enable) ?? "", /interface fc1\/7\n no shutdown/);
  const changed = updateSanPlatform(observed.platform, { sanMdsZoningModeA: "basic" });
  assert.equal(changed.sanActiveA, undefined);
  const draft = readDraft(serializeDraft(observed));
  assert.equal(draft.platform?.sanMdsZoningModeA, "enhanced");
  assert.equal(draft.sanZoningObservations, undefined);
  assert.equal(ready(generate(draft), enable), undefined);
});

test("9132T gates selected expansion ports per fabric but previews the selected module immediately", () => {
  const model = "DS-C9132T-K9";
  const design = { ...designA, ...designB, sanMode: "dual", sanMirrorPortsB: "yes", sanPortsA: "fc1/16-17+fc1/32",
    sanMdsModuleA: "M9XT-FC1632", sanVsanA: "100", sanVsanB: "200", ...reviewedA, ...reviewedB };
  const input = project(design, model);
  const before = generate(input);
  const aPorts = sanFileName("A", "ports");
  const bPorts = sanFileName("B", "ports");
  assert.match(preview(before, aPorts) ?? "", /interface fc1\/32\n shutdown/);
  assert.equal(preview(before, bPorts), undefined);
  assert.ok(before.issues.some(({ path }) => path === "platform.sanPortsB"));
  for (const stage of ["ports", "zoning", "activate", "enable"] as const) {
    assert.equal(ready(before, sanFileName("A", stage)), undefined);
  }
  const device = before.device!;
  const scopeA = sanPortLicenseTargetKey(device, input.device.hostname);
  const states = new Map<string, SanPortLicenseState>([["fc1/16", "assigned"], ["fc1/17", "assigned"], ["fc1/32", "unassigned"]]);
  const partial = generate({ ...input, sanPortLicenseObservations: { A: { targetKey: scopeA, states, verifiedMds9132t: true } } });
  assert.ok(partial.issues.some(({ path, message }) => path === "platform.sanPortLicenseA" && message.includes("acquired cho fc1/32")));
  assert.equal(ready(partial, aPorts), undefined);
  const assigned = new Map(states).set("fc1/32", "assigned");
  const unbound = generate({ ...input, sanPortLicenseObservations: { A: { targetKey: scopeA, states: assigned } } });
  assert.equal(ready(unbound, aPorts), undefined);
  const full = { targetKey: scopeA, states: assigned, verifiedMds9132t: true as const };
  const both = { ...input, platform: { ...design, sanMdsModuleB: "M9XT-FC1632" },
    sanPortLicenseObservations: { A: full, B: full } };
  const checked = generate(both);
  assert.equal(ready(checked, aPorts), preview(before, aPorts));
  assert.match(ready(checked, sanFileName("A", "enable")) ?? "", /interface fc1\/32\n no shutdown/);
  assert.match(preview(checked, bPorts) ?? "", /vsan 200 interface fc1\/32/);
  assert.equal(ready(checked, bPorts), undefined);
  assert.equal(ready(checked, sanFileName("B", "enable")), undefined);
  const withdrawn = invalidateMds9132tExpansion(full);
  assert.deepEqual([...withdrawn.states], [["fc1/16", "assigned"]]);
  assert.equal(ready(generate({ ...both, sanPortLicenseObservations: { A: withdrawn } }), aPorts), undefined);
  const draft = readDraft(serializeDraft(both));
  assert.equal(draft.platform?.sanMdsModuleA, "M9XT-FC1632");
  assert.equal(draft.sanPortLicenseObservations, undefined);
  assert.equal(ready(generate(draft), aPorts), undefined);
  const fixed = generate(project({ ...designA, sanVsanA: "100", sanPortsA: "1-16", ...reviewedA }, model));
  assert.match(ready(fixed, aPorts) ?? "", /vsan 100 interface fc1\/16/);
  assert.doesNotMatch(ready(fixed, aPorts) ?? "", /fc1\/17/);
});

test("FOS uses exact copyable blocks and releases activation and enable as separate steps", () => {
  const input = { ...designA, sanMgmtA: "192.0.2.10/24", sanGatewayA: "192.0.2.1", sanNtpA: "192.0.2.5" };
  const planned = generate(project(input));
  assert.equal(ready(planned, sanFileName("A", "baseline")), "switchname san-a\n" +
    "ipaddrset -ipv4 -add -ethip 192.0.2.10 -ethmask 255.255.255.0 -gwyip 192.0.2.1 -dhcp OFF\n" +
    "tsclockserver 192.0.2.5\n");
  assert.equal(preview(planned, sanFileName("A", "zoning")), 'alicreate "ESX_A", "10:00:00:00:00:00:00:01"\n' +
    'alicreate "ARRAY_A", "50:00:00:00:00:00:00:01"\nzonecreate "ZONE_A", "ESX_A;ARRAY_A"\n' +
    'cfgcreate "CFG_san_a", "ZONE_A"\ndefzone --noaccess\n');
  assert.equal(preview(planned, sanFileName("A", "activate")), 'cfgenable "CFG_san_a"\n');
  assert.equal(preview(planned, sanFileName("A", "enable")), undefined);
  assert.ok(!filenames(planned).includes(sanFileName("A", "activate")));
  const isolated = generate(project({ ...input, sanIsolatedA: "yes" }));
  assert.equal(ready(isolated, sanFileName("A", "zoning")), preview(planned, sanFileName("A", "zoning")));
  assert.equal(ready(isolated, sanFileName("A", "activate")), 'cfgenable "CFG_san_a"\n');
  assert.ok(!filenames(isolated).includes(sanFileName("A", "enable")));
  const release = generate(project({ ...input, ...reviewedA }));
  assert.equal(ready(release, sanFileName("A", "enable")),
    "portcfgpersistentenable 0\nportcfgpersistentenable 1\nportcfgpersistentenable 2\nportcfgpersistentenable 23\n");
  assert.deepEqual(release.issues, []);
});

function fosReadback(host: string, members: string[], policy = "No Access") {
  return [
    `${host}:FID128:admin> switchshow`, `switchName: ${host}`, "switchMode: Native",
    "LS Attributes: [FID: 128, Base Switch: No, Default Switch: Yes, Address Mode 0]",
    `${host}:FID128:admin> cfgactvshow`, "Effective configuration:",
    "cfg: CFG_san_a", `zone: ZONE_A ${members[0]}`, ...members.slice(1),
    `${host}:FID128:admin> defzone --show`, "Default Zone Access Mode",
    `committed - ${policy}`, "transaction - No Transaction", `${host}:FID128:admin>`,
  ].join("\n");
}

test("SAN zoning readback blocks only enable on a mismatched fabric and stays outside saved drafts", () => {
  const pair = project({ ...designA, ...designB, ...reviewedA, ...reviewedB, sanMode: "dual" });
  const device = generate(pair).device!;
  const correct = ["10:00:00:00:00:00:00:01", "50:00:00:00:00:00:00:01"];
  const mismatched = readSanZoning(fosReadback("san-a", [
    correct[0], "50:00:00:00:00:00:00:ff",
  ], "All Access"), device, "san-a", "");
  assert.ok("observation" in mismatched, JSON.stringify(mismatched));
  const observed = { ...pair, sanZoningObservations: { A: mismatched.observation } };
  const result = generate(observed);
  assert.deepEqual(result.sanZoningReview?.A?.findings, [
    "Chính sách default zone trong kết quả chưa xác nhận từ chối truy cập.",
    "Zone ZONE_A thiếu WWPN 50:00:00:00:00:00:00:01.",
    "Zone ZONE_A có WWPN ngoài thiết kế 50:00:00:00:00:00:00:ff.",
  ]);
  assert.ok(result.issues.some(({ path }) => path === "platform.sanZoningReadbackA"));
  assert.equal(ready(result, sanFileName("A", "enable")), undefined);
  assert.equal(ready(result, sanFileName("A", "activate")), 'cfgenable "CFG_san_a"\n');
  assert.ok(ready(result, sanFileName("B", "enable")));
  assert.equal(result.sanZoningReview?.B, undefined);

  const matching = readSanZoning(fosReadback("san-a", correct.toReversed()), device, "san-a", "");
  assert.ok("observation" in matching);
  const matched = generate({ ...pair, sanZoningObservations: { A: matching.observation } });
  assert.deepEqual(matched.sanZoningReview?.A?.findings, []);
  assert.ok(ready(matched, sanFileName("A", "enable")));
  const draft = readDraft(serializeDraft(observed));
  assert.equal(draft.sanZoningObservations, undefined);
  assert.ok(!ready(generate(draft), sanFileName("A", "enable")));
});

test("SAN license evidence stops only enable for selected unassigned ports in the matched fabric", () => {
  for (const [model, blocked, unselected, candidate] of [
    ["G730", "127", "100", "126"],
    ["DS-C9396V-K9", "fc1/96", "fc1/92", "fc1/95"],
  ]) {
    const input = project({ ...designA, ...designB, ...reviewedA, ...reviewedB, sanMode: "dual",
      sanVsanA: "100", sanVsanB: "200", sanPortsA: `${candidate}+${blocked}`, sanPortsB: `${candidate}+${blocked}` }, model);
    const device = generate(input).device!;
    const targetKey = sanPortLicenseTargetKey(device, "san-a");
    const failed = { targetKey, states: new Map<string, SanPortLicenseState>([
      [blocked, "unassigned"], [unselected, "ineligible"],
    ]) };
    const partial = mergeSanPortLicenseObservation(failed, { targetKey, states: new Map([[candidate, "assigned"]]) });
    const observed = { ...input, sanPortLicenseObservations: { A: partial, B: failed } };
    const result = generate(observed);
    const issue = result.issues.find(({ path }) => path === "platform.sanPortLicenseA");
    assert.ok(issue?.pending);
    assert.ok(issue.message.includes(blocked));
    assert.ok(!issue.message.includes(unselected));
    assert.equal(ready(result, sanFileName("A", "enable")), undefined);
    assert.equal(preview(result, sanFileName("A", "enable")), undefined);
    assert.ok(ready(result, sanFileName("A", "ports")));
    assert.ok(ready(result, sanFileName("A", "zoning")));
    assert.ok(ready(result, sanFileName("A", "activate")));
    assert.ok(ready(result, sanFileName("B", "enable")));

    const corrected = mergeSanPortLicenseObservation(partial, { targetKey, states: new Map([[blocked, "assigned"]]) });
    const matched = generate({ ...input, sanPortLicenseObservations: { A: corrected } });
    assert.ok(ready(matched, sanFileName("A", "enable")), "Unselected or unobserved ports cannot block enable");
    const draft = serializeDraft(observed);
    assert.doesNotMatch(draft, /sanPortLicenseObservations|unassigned|ineligible/);
    assert.equal(readDraft(draft).sanPortLicenseObservations, undefined);
    assert.equal(retargetFirmwareDesign(observed, { ...input.device, version: "other" }).sanPortLicenseObservations, undefined);
  }
});

test("SAN zoning readback requires the full echoed read from the designated fabric", () => {
  const device = generate(project(designA)).device!;
  const body = fosReadback("san-a", ["10:00:00:00:00:00:00:01", "50:00:00:00:00:00:00:01"]);
  for (const invalid of [
    body.replaceAll("san-a", "san-b"),
    body.replace("FID128:admin> defzone", "FID10:admin> defzone"),
    body.replaceAll("FID128", "FID10"),
    body.replaceAll("FID128", "AD10"),
    body.replace("Default Switch: Yes", "Default Switch: No"),
    body.replace("switchMode: Native", "switchMode: Access Gateway Mode"),
    body.replace("switchName: san-a", "switchName: san-b"),
    body.replace("cfgactvshow", "cfgactvshow | grep ZONE_A"),
    body.slice(0, body.lastIndexOf("\nsan-a:")),
    body.replace("transaction - No Transaction", "transaction - No Access"),
  ]) assert.ok("error" in readSanZoning(invalid, device, "san-a", ""), invalid);
  const newDefault = body.replaceAll("FID128", "FID10").replace("FID: 128", "FID: 10");
  assert.ok("observation" in readSanZoning(newDefault, device, "san-a", ""));
  const nativeWithoutVf = body.replaceAll("FID128:", "")
    .replace("LS Attributes: [FID: 128, Base Switch: No, Default Switch: Yes, Address Mode 0]\n", "");
  assert.ok("observation" in readSanZoning(nativeWithoutVf, device, "san-a", ""));
});

test("Dense Fabric OS zoning readback accepts wrapped non-FICON scope and checks switchType", () => {
  const device = generate(project(designA, "DS-7730B")).device!;
  const readback = fosReadback("san-a", ["10:00:00:00:00:00:00:01", "50:00:00:00:00:00:00:01"])
    .replace("switchMode: Native", "switchType: 189.8\nswitchMode: Native")
    .replace("Default Switch: Yes, Address Mode", "Default Switch: Yes, Ficon Switch: No,\n    Address Mode");
  assert.ok("observation" in readSanZoning(readback, device, "san-a", ""));
  for (const changed of [
    readback.replace("Ficon Switch: No", "Ficon Switch: Yes"),
    readback.replace("189.8", "173.0"),
    readback.replace("189.8", "184.0"),
    readback.replace("switchType: 189.8", "switchType: 189.8\nswitchType: 189.8"),
  ]) assert.ok("error" in readSanZoning(changed, device, "san-a", ""));
});

test("MDS keeps ports shut during VSAN and zoning preparation and shows save after activation and enable", () => {
  const plan = { ...designA, ...reviewedA, sanVsanA: "100", sanPortsA: "fc1/23-24" };
  const result = generate(project(plan, "DS-C9124V-K9"));
  const ports = ready(result, sanFileName("A", "ports"));
  assert.match(ports ?? "", /interface fc1\/24\n shutdown\n switchport mode F[\s\S]+vsan 100 interface fc1\/24/);
  assert.doesNotMatch(ports ?? "", /no shutdown/);
  assert.match(ready(result, sanFileName("A", "zoning")) ?? "", /no zone default-zone permit vsan 100[\s\S]+member fcalias ESX_A/);
  assert.equal(ready(result, sanFileName("A", "activate")), "configure terminal\nzoneset activate name ZSET_san_a vsan 100\n");
  assert.equal(ready(result, sanFileName("A", "save")), "copy running-config startup-config\n");
  assert.deepEqual(filenames(result).filter((name) => name.startsWith("san-")),
    (["baseline", "ports", "zoning", "activate", "enable", "save"] as const).map((stage) => sanFileName("A", stage)));
  const badVsan = generate(project({ ...plan, sanVsanA: "1" }, "DS-C9124V-K9"));
  assert.ok(badVsan.issues.some(({ path }) => path === "platform.sanVsanA"));
  assert.equal(ready(badVsan, sanFileName("A", "ports")), undefined);
});

test("MDS 9220i and 9250i gate FC activation on acquired ports from each fabric", () => {
  for (const [model, last] of [["DS-C9220I-K9", 12], ["DS-C9250I-K9", 40]] as const) {
    const input = project({
      ...designA, ...designB, sanMode: "dual", sanPortsA: `fc1/2+fc1/${last}`, sanMirrorPortsB: "yes",
      sanVsanA: "100", sanVsanB: "200", ...reviewedA, ...reviewedB,
    }, model, "9.4(5a)");
    const result = generate(input);
    assert.ok(result.device);
    for (const side of ["A", "B"] as const) {
      const ports = ready(result, sanFileName(side, "ports")) ?? "";
      assert.ok(ports.includes(`interface fc1/${last}\n shutdown\n`));
      assert.doesNotMatch(ports, /no shutdown|IPStorage|fcip|ethernet/);
      assert.ok(ready(result, sanFileName(side, "zoning")));
      assert.equal(ready(result, sanFileName(side, "enable")), undefined);
      assert.ok(result.issues.some(({ path, pending }) => path === `platform.sanPortLicense${side}` && pending));
    }

    const table = (hostname: string, state: SanPortLicenseState = "assigned") => ({
      states: new Map<string, SanPortLicenseState>([["fc1/2", "assigned"], [`fc1/${last}`, state]]),
      targetKey: sanPortLicenseTargetKey(result.device!, hostname),
      verifiedMdsMultiservice: true as const,
    });
    const a = table("san-a");
    const b = table("san-b", "unassigned");
    const mixed = generate({ ...input, sanPortLicenseObservations: { A: a, B: b } });
    assert.match(ready(mixed, sanFileName("A", "enable")) ?? "", new RegExp(`interface fc1/${last}\n no shutdown`));
    assert.equal(ready(mixed, sanFileName("B", "enable")), undefined);
    assert.ok(mixed.issues.some(({ path, message }) => path === "platform.sanPortLicenseB" && message.includes("chưa được cấp license")));
    const duplicate = { ...input, sanPortLicenseObservations: {
      A: { ...a, chassisSerial: "FOX2100A001" }, B: { ...table("san-b"), chassisSerial: "FOX2100A001" },
    } };
    const blocked = generate(duplicate);
    for (const side of ["A", "B"] as const) {
      assert.equal(ready(blocked, sanFileName(side, "enable")), undefined);
      assert.equal(preview(blocked, sanFileName(side, "enable")), undefined);
      assert.ok(ready(blocked, sanFileName(side, "zoning")));
      assert.ok(blocked.issues.some(({ path, message }) => path === `platform.sanPortLicense${side}` && /cùng serial chassis/.test(message)));
    }
    assert.doesNotMatch(serializeDraft(duplicate), /FOX2100A001|chassisSerial/);
    const masked = mergeSanPortLicenseObservation(duplicate.sanPortLicenseObservations.B, table("san-b"));
    assert.equal(masked.chassisSerial, "FOX2100A001");
    assert.equal(ready(generate({ ...duplicate, sanPortLicenseObservations: { ...duplicate.sanPortLicenseObservations, B: masked } }),
      sanFileName("A", "enable")), undefined);
    const withdrawn = { targetKey: masked.targetKey, chassisSerial: masked.chassisSerial, states: new Map() };
    assert.equal(ready(generate({ ...duplicate, sanPortLicenseObservations: { ...duplicate.sanPortLicenseObservations, B: withdrawn } }),
      sanFileName("A", "enable")), undefined);
    const fixed = generate({ ...duplicate, sanPortLicenseObservations: {
      ...duplicate.sanPortLicenseObservations, B: { ...table("san-b"), chassisSerial: "FOX2100B002" },
    } });
    assert.ok(ready(fixed, sanFileName("A", "enable")));
    assert.ok(ready(fixed, sanFileName("B", "enable")));
    for (const observation of [{ ...a, verifiedMdsMultiservice: undefined }, table("wrong-chassis")]) {
      const untrusted = generate({ ...input, sanPortLicenseObservations: { A: observation } });
      assert.equal(ready(untrusted, sanFileName("A", "enable")), undefined);
    }
    for (const selection of [`fc1/${last + 1}`, "IPStorage1/1", "ethernet1/1", "fcip1"]) {
      const invalid = generate({ ...input, platform: { ...input.platform, sanPortsA: selection } });
      assert.ok(invalid.issues.some(({ path }) => path === "platform.sanPortsA"), selection);
      assert.equal(preview(invalid, sanFileName("A", "ports")), undefined);
      assert.equal(ready(invalid, sanFileName("A", "ports")), undefined);
    }
  }
});

test("A/B plans check duplicate hostnames, management IPs and normalized WWPNs on both sides", () => {
  const pair = { ...designA, ...designB, ...reviewedA, ...reviewedB, sanMode: "dual" };
  const configured = generate(project(pair));
  assert.deepEqual(configured.issues, []);
  assert.doesNotMatch(ready(configured, sanFileName("A", "zoning")) ?? "", /ESX_B|ARRAY_B/);
  assert.doesNotMatch(ready(configured, sanFileName("B", "zoning")) ?? "", /ESX_A|ARRAY_A/);
  const invalid = generate(project({ ...pair, sanMgmtA: "192.0.2.13/24", sanMgmtB: "192.0.2.13/25",
    sanEndpointsB: endpointB.replace("10:00:00:00:00:00:00:02", "10:00:00:00:00:00:00:01") }));
  for (const side of ["A", "B"] as const) {
    assert.ok(invalid.issues.some(({ path }) => path === `platform.sanMgmt${side}`));
    assert.ok(invalid.issues.some(({ path, line }) => path === `platform.sanEndpoints${side}` && line === 1));
    for (const stage of ["baseline", "zoning", "activate", "enable"] as const) {
      assert.equal(ready(invalid, sanFileName(side, stage)), undefined);
      assert.equal(preview(invalid, sanFileName(side, stage)), undefined);
    }
  }
  const duplicateHost = generate(project({ ...pair, sanHostnameB: "SAN-A" }));
  assert.ok(duplicateHost.issues.some(({ path }) => path === "device.hostname"));
  assert.equal(filenames(duplicateHost).some((name) => name.startsWith("san-")), false);
});

test("Fabric B follows the A port range in FOS and MDS while keeping independent design and approvals", () => {
  for (const model of ["G610", "DS-C9124V-K9"]) {
    const mds = model.startsWith("DS-C");
    const first = mds ? "fc1/1-2" : "0-1";
    const manualB = mds ? "fc1/18-19" : "18-19";
    const editedA = mds ? "fc1/3" : "2";
    const badRange = mds ? "fc1/25" : "24";
    const portsLine = mds ? /^interface (fc1\/\d+)$/gm : /^portcfgpersistentdisable (\d+)$/gm;
    const firstPorts = mds ? ["fc1/1", "fc1/2"] : ["0", "1"];
    const manualPortsB = mds ? ["fc1/18", "fc1/19"] : ["18", "19"];
    const selectedPorts = (cli: string | undefined) => [...(cli ?? "").matchAll(portsLine)].map(([, port]) => port);
    const plan = { ...designA, ...designB, ...reviewedA, ...reviewedB, sanMode: "dual",
      sanPortsA: first, sanPortsB: manualB, sanVsanA: "100", sanVsanB: "200" };
    const linked = updateSanPlatform(plan, { sanMirrorPortsB: "yes" });
    assert.ok(sanMirrorsPortsB(linked));
    assert.equal(linked.sanPortsB, manualB);
    assert.equal(sanPortText(linked, "B"), first);
    assert.equal(linked.sanIsolatedA, "yes");
    assert.equal(linked.sanActiveA, "yes");
    assert.equal(linked.sanIsolatedB, undefined);
    assert.equal(linked.sanActiveB, undefined);
    assert.equal(linked.sanHostnameB, plan.sanHostnameB);
    assert.equal(linked.sanEndpointsB, plan.sanEndpointsB);
    assert.equal(linked.sanZonesB, plan.sanZonesB);
    const pending = generate(project(linked, model));
    assert.deepEqual(selectedPorts(preview(pending, sanFileName("B", "ports"))), firstPorts);
    assert.ok(ready(pending, sanFileName("A", "enable")));
    assert.equal(ready(pending, sanFileName("B", "enable")), undefined);
    if (mds) assert.match(preview(pending, sanFileName("B", "ports")) ?? "", /vsan 200 interface fc1\/2/);

    const approved = { ...linked, ...reviewedB };
    const released = generate(project(approved, model));
    assert.ok(ready(released, sanFileName("B", "enable")));
    assert.deepEqual(selectedPorts(ready(released, sanFileName("B", "ports"))), firstPorts);
    const changed = updateSanPlatform(approved, { sanPortsA: editedA });
    assert.equal(changed.sanPortsB, manualB);
    assert.equal(changed.sanIsolatedA, undefined);
    assert.equal(changed.sanActiveA, undefined);
    assert.equal(changed.sanIsolatedB, undefined);
    assert.equal(changed.sanActiveB, undefined);
    assert.deepEqual(selectedPorts(preview(generate(project(changed, model)), sanFileName("B", "ports"))), [editedA]);
    assert.equal(sanPortText(updateSanPlatform(approved, { sanPortsA: "" }), "B"), "");
    const invalid = generate(project(updateSanPlatform(approved, { sanPortsA: badRange }), model));
    for (const side of ["A", "B"] as const) {
      assert.ok(invalid.issues.some(({ path }) => path === `platform.sanPorts${side}`));
      assert.equal(preview(invalid, sanFileName(side, "ports")), undefined);
    }

    const unlinked = updateSanPlatform(approved, { sanMirrorPortsB: "" });
    assert.ok(!sanMirrorsPortsB(unlinked));
    assert.equal(unlinked.sanActiveA, "yes");
    assert.equal(unlinked.sanIsolatedB, undefined);
    assert.equal(unlinked.sanActiveB, undefined);
    assert.deepEqual(selectedPorts(preview(generate(project(unlinked, model)), sanFileName("B", "ports"))), manualPortsB);
    const restored = readDraft(serializeDraft(project(approved, model)));
    assert.ok(sanMirrorsPortsB(restored.platform));
    assert.equal(restored.platform?.sanPortsB, manualB);
    assert.equal(restored.platform?.sanActiveB, undefined);
  }
});

test("unsafe or inconsistent names, port assignments and zone members cannot enter pasteable zoning", () => {
  const invalidInputs: Record<string, string>[] = [
    { sanZonesetA: "FABRIC;cfgclear" }, { sanZonesetA: "d_efault_CFG" },
    { sanZonesA: "ZONE_A,ARRAY_A,ESX_A" }, { sanZonesA: "ZONE_A,ESX_A,ARRAY_A+array_a" },
    { sanEndpointsA: endpointA + "\narray_a,target,5000000000000003" },
    { sanEndpointsA: endpointA.replace("ESX_A", 'ESX_A", "x";cfgclear') },
    { sanPortsA: "0-2+2" }, { sanMgmtA: "192.0.2.15/24", sanGatewayA: "198.51.100.1" },
  ];
  for (const patch of invalidInputs) {
    const invalid = generate(project({ ...designA, ...patch }));
    const file = sanFileName("A", patch.sanGatewayA ? "baseline" : "zoning");
    assert.equal(ready(invalid, file), undefined);
    assert.equal(preview(invalid, file), undefined);
  }
  const input = project(designA);
  const invalid = generate({ ...input, device: { ...input.device, hostname: "1234" } });
  assert.ok(invalid.issues.some(({ path }) => path === "device.hostname"));
  assert.equal(preview(invalid, sanFileName("A", "ports")), undefined);
});

test("editing the design, switching fabric count, changing firmware and opening a draft invalidate relevant reviews", () => {
  const all = { ...designA, ...designB, ...reviewedA, ...reviewedB, sanMode: "dual" };
  const editedB = updateSanPlatform(all, { sanPortsB: "4-5" });
  assert.equal(editedB.sanActiveA, "yes");
  assert.equal(editedB.sanActiveB, undefined);
  assert.equal(editedB.sanIsolatedB, undefined);
  const single = updateSanPlatform(all, { sanMode: "single" });
  assert.equal(single.sanActiveA, undefined);
  assert.equal(single.sanIsolatedB, undefined);
  assert.equal(single.sanHostnameB, "san-b");
  const input = project(all);
  const draft = serializeDraft(input);
  assert.doesNotMatch(draft, /san(?:Isolated|Active)[AB]/);
  const restored = readDraft(draft);
  for (const pending of [restored, retargetFirmwareDesign(input, { ...input.device, version: "9.2.2c" })]) {
    assert.equal(pending.platform?.sanPortsB, "1-4");
    assert.equal(pending.platform?.sanActiveA, undefined);
    assert.equal(ready(generate(pending), sanFileName("A", "activate")), undefined);
  }
});
