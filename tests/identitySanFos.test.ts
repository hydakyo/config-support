import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSanFosIdentity } from "../src/identitySanFos.ts";
import { sanFosDevices } from "../src/platforms/sanFos.ts";

// Synthetic excerpts following the vendor command reference. No serial, WWN, or customer data.
function capture(type: string, version = "v9.2.2c1", mode = "Native") {
  return [
    "lab-fc:FID128:admin> version",
    "Kernel: 4.1.43",
    `Fabric OS: ${version}`,
    "lab-fc:FID128:admin> switchshow",
    "switchName: lab-fc",
    `switchType: ${type}`,
    "switchState: Offline",
    `switchMode: ${mode}`,
    "lab-fc:FID128:admin>",
  ].join("\r\n");
}

test("Fabric OS identity preserves shared OEM choices for every supported family", () => {
  for (const [type, brocade, dell, hpe, ibm] of [
    ["170.1", "G610", "DS-6610B", "SN3600B", "SAN24B-6"],
    ["162.0", "G620", "DS-6620B", "SN6600B", "SAN64B-6"],
    ["162.5", "G620", "DS-6620B", "SN6600B", "SAN64B-6"],
    ["183.0", "G620", "DS-6620B-V2", "SN6600B", "SAN64B-6"],
    ["183.5", "G620", "DS-6620B-V2", "SN6600B", "SAN64B-6"],
    ["173.0", "G630", "DS-6630B", "SN6650B", "SAN128B-6"],
    ["184.0", "G630", "DS-6630B-V2", "SN6650B", "SAN128B-6"],
    ["191.0", "G710", "DS-7710B", "SN3700B", "SAN24B-7"],
    ["181.0", "G720", "DS-7720B", "SN6700B", "SAN64B-7"],
    ["189.8", "G730", "DS-7730B", "SN6750B", "SAN128B-7"],
  ]) {
    const candidates = [brocade, dell, hpe, ibm];
    for (const release of ["9.2.2c", "9.2.2c1"]) {
      const result = parseSanFosIdentity(capture(type, `v${release}`));
      assert.deepEqual(result, { identity: { os: "Fabric OS", model: candidates.join(" / "), version: release, candidates } });
      assert.deepEqual(sanFosDevices.filter(({ model, version }) => candidates.includes(model) && version === release)
        .map(({ model }) => model), release === "9.2.2c1" ? [brocade, dell, ibm] : [brocade, hpe]);
    }
  }
});

test("Fabric OS identity accepts promptless fields and retains the exact running release", () => {
  assert.deepEqual(parseSanFosIdentity("switchType: 170.0\nSwitchMode: native\nFabric OS: v9.2.2D2"), {
    identity: { os: "Fabric OS", model: "G610 / DS-6610B / SN3600B / SAN24B-6", version: "9.2.2d2",
      candidates: ["G610", "DS-6610B", "SN3600B", "SAN24B-6"] },
  });
  assert.equal(parseSanFosIdentity("NXOS: version 9.4(3)\nModel: MDS-9124V"), undefined);
});

test("Fabric OS identity excludes variant chassis and modes outside the SAN profile", () => {
  for (const type of ["183.99", "175.0", "162.99"]) {
    const result = parseSanFosIdentity(capture(type));
    assert.ok(result && "identity" in result);
    assert.match(result.identity.scopeIssue ?? "", /switchType.*chưa có profile/);
    assert.equal(result.identity.candidates, undefined);
  }
  for (const mode of ["Access Gateway Mode", "Interop"]) {
    const result = parseSanFosIdentity(capture("170.0", "v9.2.2c1", mode));
    assert.ok(result && "identity" in result);
    assert.match(result.identity.scopeIssue ?? "", /switchMode Native/);
  }
});

test("Fabric OS identity rejects mixed contexts, mismatched command blocks, and incomplete fields", () => {
  const sample = capture("181.0");
  for (const input of [
    sample + "\nFabric OS: v9.2.2c1",
    sample + "\nswitchType: 170.0",
    sample + "\nswitchName: another",
    sample.replace("lab-fc:FID128:admin> switchshow", "other:FID128:admin> switchshow"),
    sample.replace("lab-fc:FID128:admin> switchshow", "lab-fc:FID12:admin> switchshow"),
    sample.replace("> version", "> switchshow").replace("> switchshow\r\nswitchName", "> version\r\nswitchName"),
    sample.replace("> switchshow", "> switchshow | grep switchType"),
    sample.replace("switchType: 181.0", "switchType: 181"),
    sample.replace("switchMode: Native", ""),
    "Fabric OS: v9.2.2c1",
  ]) {
    const result = parseSanFosIdentity(input);
    assert.ok(result && "error" in result, input);
  }
});
