import assert from "node:assert/strict";
import { test } from "node:test";
import { readMdsZoning } from "../src/sanMdsZoningReadback.ts";

// Synthetic examples following the Cisco MDS 9.x fabric guide and
// corresponding 9.4(x) NX-API documentation's CLI output.
const vsan = 100;
const activeCommand = `show zoneset active vsan ${vsan}`;
const statusCommand = `show zone status vsan ${vsan}`;
const active = [
  "zoneset name ZSET_A vsan 100",
  "  zone name Host_01 vsan 100",
  "    pwwn 10:00:00:00:00:00:00:01",
  "    pwwn 50:00:00:00:00:00:00:A1 [Storage_01]",
  "",
  "  zone name Host_02 vsan 100",
  "    * fcid 0xef0001 [pwwn 10:00:00:00:00:00:00:02]",
  "    pwwn 50:00:00:00:00:00:00:a1",
];
const status = [
  "VSAN: 100 default-zone: deny distribute: active only Interop: default",
  "    mode: basic merge-control: allow",
  "    session: none",
  "    hard-zoning: enabled broadcast: disabled",
  "    smart-zoning: disabled",
  "    rscn-format: fabric-address",
  "    activation overwrite control:disabled",
  "Default zone:",
  "    qos: none broadcast: disabled ronly: disabled",
  "Full Zoning Database :",
  "    DB size: 214 bytes",
  "    Zonesets:1 Zones:3 Aliases: 2",
  "Active Zoning Database :",
  "    DB size: 146 bytes",
  "    Name: ZSET_A Zonesets:1 Zones:2",
  "Current Total Zone DB Usage: 360 / 2097152 bytes (0 % used)",
  "Pending (Session) DB size:",
  "    Full DB Copy size: n/a",
  "    Active DB Copy size: n/a",
  "Status: Activation completed at 01:02:03 UTC Jan 02 2020",
];

function read(zones: string[], zoneStatus: string[], mode: "basic" | "enhanced" = "basic") {
  return readMdsZoning(new Map([[activeCommand, zones], [statusCommand, zoneStatus]]), vsan, mode);
}

function changeLine(lines: string[], text: RegExp, replacement: string) {
  return lines.map((line) => (text.test(line) ? replacement : line));
}

test("MDS reads exact active zones, canonicalizes WWPN hex and uses the active rather than full database", () => {
  assert.deepEqual(read(active, status), {
    zoning: {
      zoneset: "ZSET_A",
      zones: [
        { name: "Host_01", wwpns: ["10:00:00:00:00:00:00:01", "50:00:00:00:00:00:00:a1"] },
        { name: "Host_02", wwpns: ["10:00:00:00:00:00:00:02", "50:00:00:00:00:00:00:a1"] },
      ],
      defaultDeny: true,
    },
  });
});

test("MDS reports explicit permit and the absence of an active zoneset without mistaking either for a match", () => {
  const permit = read(active, changeLine(status, /default-zone:/, "VSAN: 100 default-zone: permit distribute: full Interop: default"));
  assert.ok("zoning" in permit);
  assert.equal(permit.zoning.defaultDeny, false);
  const noActive = status.slice(0, status.indexOf("Active Zoning Database :") + 1)
    .concat("    Database Not Available", "Status:");
  assert.deepEqual(read(["Zoneset not present"], noActive), { zoning: { zoneset: null, zones: [], defaultDeny: true } });
  assert.ok("error" in read(["Zoneset not present"], status));
  assert.ok("error" in read(active, noActive));
});

test("enhanced readback requires the selected mode, closed session and empty pending DB after commit", () => {
  const enhanced = status.map((line) => line.replace("mode: basic", "mode: enhanced")
    .replace("distribute: active only", "distribute: full").replace(/Copy size: n\/a/, "Copy size: 0 bytes")
    .replace("Activation completed", "Commit completed"));
  assert.deepEqual(read(active, enhanced, "enhanced"), read(active, status));
  assert.ok("zoning" in read(active, changeLine(enhanced, /^Status:/, "Status:"), "enhanced"));
  for (const bad of [
    status,
    changeLine(enhanced, /session:/, "session: cli [admin]"),
    changeLine(enhanced, /hard-zoning:/, "hard-zoning: disabled broadcast: disabled"),
    enhanced.filter((line) => !/hard-zoning:/.test(line)),
    changeLine(enhanced, /Full DB Copy size/, "Full DB Copy size: 48 bytes"),
    changeLine(enhanced, /Active DB Copy size/, "Active DB Copy size: 48 bytes"),
    changeLine(enhanced, /^Status:/, "Status: Commit in progress"),
    enhanced.filter((line) => !/^Status:/.test(line)),
    enhanced.filter((line) => !/Full DB Copy size/.test(line)),
    enhanced.map((line) => line.replace(" Interop: default", "")),
  ]) assert.ok("error" in read(active, bad, "enhanced"), bad.join("\n"));
});

test("MDS fails closed on unsupported or ambiguous policy, sessions, VSANs and database summaries", () => {
  const variants = [
    changeLine(status, /VSAN:/, "VSAN: 101 default-zone: deny distribute: active only Interop: default"),
    changeLine(status, /VSAN:/, "VSAN: 100 default-zone: deny distribute: active only Interop: 2"),
    changeLine(status, /mode:/, "    mode: enhanced merge-control: allow"),
    changeLine(status, /session:/, "    session: cli [admin]"),
    changeLine(status, /Status:/, "Status: Activation in progress"),
    changeLine(status, /Status:/, "Status: Zoneset distribution failed"),
    changeLine(status, /Name:/, "    Name: ZSET_B Zonesets:1 Zones:2"),
    changeLine(status, /Name:/, "    Name: ZSET_A Zonesets:1 Zones:3"),
    status.concat("    Name: ZSET_B Zonesets:1 Zones:2"),
    status.concat("VSAN: 102 default-zone: deny"),
    status.slice(0, status.indexOf("Active Zoning Database :")),
  ];
  for (const clip of variants) assert.ok("error" in read(active, clip), clip.join("\n"));
});

test("MDS rejects incomplete zones, unexpanded or duplicate members and foreign VSAN entries", () => {
  const variants = [
    active.slice(0, 1),
    active.slice(0, 6),
    active.slice(0, 4),
    changeLine(active, /name Host_02/, "  zone name host_01 vsan 100"),
    changeLine(active, /name Host_02/, "  zone name Host_02 vsan 101"),
    changeLine(active, /00:01$/, "    fcalias Host_01"),
    changeLine(active, /00:01$/, "    pwwn 00:00:00:00:00:00:00:00"),
    changeLine(active, /00:01$/, "    pwwn 50:00:00:00:00:00:00:a1"),
    changeLine(active, /fcid/, "    fcid 0xef0001"),
    active.concat("zoneset name ZSET_B vsan 100"),
    active.concat("..."),
  ];
  for (const clip of variants) assert.ok("error" in read(clip, status), clip.join("\n"));
});
