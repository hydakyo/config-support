import assert from "node:assert/strict";
import test from "node:test";
import { readFosZoning } from "../src/sanFosZoningReadback.ts";

const initiator = "10:00:00:00:00:00:00:21";
const targetA = "50:00:00:00:00:00:AB:01";
const targetB = "50:00:00:00:00:00:AB:02";
const effective = [
  "Effective configuration:", "cfg:    Fabric_A",
  "zone:   Host_A   " + initiator, "                " + targetA,
  "", "zone:\tHost_B", "\t\t" + initiator, "\t\t" + targetB,
];
const committedNoAccess = [
  "Default Zone Access Mode", " committed - No Access", " transaction - No Transaction",
];

function blocks(active = effective, defaults = committedNoAccess) {
  return new Map([["cfgactvshow", active], ["defzone --show", defaults]]);
}

test("FOS cfgactvshow keeps active object names and reads expanded WWPN continuations", () => {
  assert.deepEqual(readFosZoning(blocks()), {
    zoning: {
      zoneset: "Fabric_A", defaultDeny: true,
      zones: [
        { name: "Host_A", wwpns: [initiator, targetA.toLowerCase()] },
        { name: "Host_B", wwpns: [initiator, targetB.toLowerCase()] },
      ],
    },
  });
});

test("FOS no effective configuration stays unnamed, and All Access is explicit", () => {
  assert.deepEqual(readFosZoning(blocks([
    "Effective configuration:", "No Effective configuration: (No Access)",
  ])), { zoning: { zoneset: null, zones: [], defaultDeny: true } });
  const allAccess = ["Default Zone Access Mode", "committed - All Access", "transaction - No Transaction"];
  assert.deepEqual(readFosZoning(blocks([
    "Effective configuration:", "No Effective configuration",
  ], allAccess)), { zoning: { zoneset: null, zones: [], defaultDeny: false } });
  const live = readFosZoning(blocks(effective, allAccess));
  assert.ok("zoning" in live);
  assert.equal(live.zoning.defaultDeny, false);
  assert.ok("error" in readFosZoning(blocks([
    "Effective configuration:", "No Effective configuration: (No Access)",
  ], allAccess)));
});

test("FOS pending, incomplete and repeated default zone blocks cannot become verified deny", () => {
  for (const values of [
    committedNoAccess.slice(0, -1),
    ["Default Zone Access Mode", "committed - All Access", "transaction - No Access"],
    ["Default Zone Access Mode", "committed - No Access", "transaction - All Access"],
    [...committedNoAccess, "committed - All Access"],
  ]) {
    assert.ok("error" in readFosZoning(blocks(effective, values)), values.join("\n"));
  }
  assert.ok("error" in readFosZoning(new Map([["cfgactvshow", effective]])));
});

test("FOS rejects ambiguous, incomplete and non-WWPN effective records", () => {
  const [heading, config] = effective;
  for (const values of [
    [heading],
    [heading, config],
    [heading, config, "zone: Empty"],
    [heading, config, "zone: Peer 00:02:00:00:00:03:00:01", initiator],
    [heading, config, "zone: AliasOnly HBA", targetA],
    [heading, config, "zone: PortPair 12,4", initiator],
    [heading, config, "zone: FFFFFFFF ff:ff:ff:ff:ff:ff:ff:ff", initiator],
    [heading, config, "zone: Repeated " + targetA, targetA.toLowerCase()],
    [heading, config, "zone: Repeated " + initiator, "zone: Repeated " + targetA],
    ["Defined configuration:", ...effective],
    [...effective, heading, config],
  ]) {
    assert.ok("error" in readFosZoning(blocks(values)), values.join("\n"));
  }
});
