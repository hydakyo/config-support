import assert from "node:assert/strict";
import { test } from "node:test";
import { readVpcObservation, vpcBriefCommand, vpcObservationMaxLength } from "../src/vpcObservation.ts";

const expected = { hostname: "leaf-a", peerHostname: "leaf-b", domainId: "20", peerLinkId: "100" };
const healthy = { primary: "a", aCount: 0, bCount: 0 };

// Synthetic output based on the Cisco Nexus 9000 vPC best-practices examples.
function brief(role: string, count = 0, activeVlans = "1"): string {
  return [
    "Legend:",
    "  (*) - local vPC is down, forwarding via vPC peer-link",
    "vPC domain id                      : 20",
    "Peer status                        : peer adjacency formed ok",
    "vPC keep-alive status               : peer is alive",
    "Configuration consistency status: success",
    "Per-vlan consistency status        : success",
    "Type-2 consistency status          : success",
    "vPC role                           : " + role,
    "Number of vPCs configured          : " + count,
    "Peer Gateway                       : Disabled",
    "Dual-active excluded VLANs         : -",
    "Graceful Consistency Check         : Enabled",
    "Auto-recovery status               : Disabled",
    "Delay-restore status               : Timer is off. (timeout = 30s)",
    "Delay-restore SVI status           : Timer is off. (timeout = 10s)",
    "Delay-restore Orphan-port status   : Timer is off. (timeout = 0s)",
    "Operational Layer3 Peer-router     : Disabled",
    "Virtual-peerlink\u00a0mode              : Disabled",
    "vPC Peer-link status",
    "---------------------------------------------------------------",
    "id   Port   Status Active vlans",
    "--   ----   ------ -------------------------------------------------",
    "1    Po100  up     " + activeVlans,
  ].join("\n");
}

function vpcTable(...rows: string[]) {
  return [
    "vPC status",
    "------------------------------------------------------------------------",
    "Id   Port   Status   Consistency   Reason      Active vlans",
    "--   ----   ------   -----------   ---------   ------------------------",
    ...rows,
  ].join("\n");
}

const primary = brief("primary");
const secondary = brief("secondary");

function paste(...lines: string[]): string {
  return lines.join("\n");
}

function errorFor(text: string, target = expected): string {
  const result = readVpcObservation(text, target);
  assert.ok("error" in result);
  assert.doesNotMatch(result.error, /leaf-a|leaf-b|foreign/);
  return result.error;
}

test("vPC reads both Nexus outputs with or without optional prompts and command echoes", () => {
  const copies = paste("leaf-a# " + vpcBriefCommand, primary, "leaf-a#", "", "leaf-b# " + vpcBriefCommand, secondary, "leaf-b#");
  const inputs = [
    paste(primary, "", secondary),
    copies,
    copies.replaceAll("\n", "\r\n").replaceAll("   ", "\t"),
    paste("# " + vpcBriefCommand, primary, "# show vpc bri", secondary, "#"),
    paste("leaf-a#", vpcBriefCommand, primary, "leaf-a#", "leaf-b#", "show vpc bri", secondary, "leaf-b#"),
    paste("LEAF-A(config-if)# sh vpc bri", primary, "LEAF-B(config)# show vpc bri", secondary),
    paste(primary, "leaf-a#", secondary, "leaf-b#"),
    paste("leaf-b# show vpc bri", secondary, "leaf-a# " + vpcBriefCommand, primary),
    paste("leaf-a# show vpc bri", primary, secondary),
    paste(primary, secondary, "leaf-b#"),
    paste(primary, vpcBriefCommand, secondary),
  ];
  for (const text of inputs) assert.deepEqual(readVpcObservation(text, expected), healthy, text);
});

test("vPC accepts optional empty tables and recognizable separators from Cisco docs", () => {
  const standaloneLegend = primary.replace("Legend:\n  (*) -", "Legend:(*)\n  -");
  const inlineLegend = secondary.replace("Legend:\n  (*) -", "Legend: (*) -");
  const unicodeSeparator = inlineLegend.replace("----", "————");
  const withEmptyTable = paste(standaloneLegend, vpcTable(), unicodeSeparator, "vPC status", "No vPCs configured.");
  assert.deepEqual(readVpcObservation(withEmptyTable, expected), healthy);

  const withoutLegends = [primary, secondary].map((block) => {
    const [domain, adjacency, ...rest] = block.split("\n").slice(2);
    return paste(adjacency, domain, ...rest);
  });
  assert.deepEqual(readVpcObservation(paste(...withoutLegends), expected), healthy);
});

test("vPC records nonzero counts by target and checks any included member table", () => {
  const nonEmptyA = paste(brief("primary", 1, "1,12-18"), vpcTable("2 Po2 up success success 12-18"));
  const nonEmptyB = paste(brief("secondary", 2, "1,12-18"), vpcTable("2 Po2 up success success 12-18", "3 Po3 down success success -"));
  assert.deepEqual(readVpcObservation(paste("leaf-b# " + vpcBriefCommand, nonEmptyB, "leaf-a# " + vpcBriefCommand, nonEmptyA), expected), {
    primary: "a", aCount: 1, bCount: 2,
  });
  const wrappedVlans = brief("secondary", 2, "1,12-\n  18");
  assert.deepEqual(readVpcObservation(paste(primary, wrappedVlans), expected), { primary: "a", aCount: 0, bCount: 2 });
  const advice = 'Please check "show vpc consistency-parameters vpc " for the\n' +
    "consistency reason of down vpc and for type-2 consistency reasons for\nany vpc.";
  assert.deepEqual(readVpcObservation(paste(nonEmptyA, advice, secondary), expected), { primary: "a", aCount: 1, bCount: 0 });
  assert.match(errorFor(paste(primary, brief("secondary", 2, "10\n  11"))), /thiếu danh sách VLAN/);

  for (const rows of [[], ["2 Po2 up success success 12-18"], ["2 Po2 up success success 12-18", "2 Po3 down success success -"]]) {
    assert.match(errorFor(paste(nonEmptyA, brief("secondary", 2), vpcTable(...rows))), /Bảng vPC status/);
  }
  assert.match(errorFor(paste(nonEmptyA, secondary, vpcTable("2 Po2 up success success 1"))), /Bảng vPC status/);
});

test("vPC records the operational primary only when the role pair agrees", () => {
  const reversal = paste(brief("primary, operational secondary"), brief("secondary, operational primary"));
  assert.deepEqual(readVpcObservation(reversal, expected), { ...healthy, primary: "b" });
  assert.deepEqual(readVpcObservation(paste(secondary, primary), expected), { ...healthy, primary: "b" });
  assert.match(errorFor(paste(primary, primary)), /đúng một peer primary/);
  assert.match(errorFor(paste(brief("primary"), brief("secondary, operational primary"))), /đúng một peer primary/);
  assert.match(errorFor(paste(brief("none established"), secondary)), /Vai trò vPC/);
});

test("vPC requires each mandatory health check and validates the expected domain and peer-link", () => {
  const badHealth = [
    ["peer adjacency formed ok", "peer link is down", /Peer adjacency/],
    ["peer is alive", "peer is not reachable through peer-keepalive", /Keepalive/],
    ["Configuration consistency status: success", "Configuration consistency status: failed", /Configuration consistency/],
    ["Per-vlan consistency status        : success", "Per-vlan consistency status : failed", /Per-VLAN consistency/],
    ["Type-2 consistency status          : success", "Type-2 consistency status : not started", /Type-2 consistency/],
    ["Po100  up", "Po100 down", /Peer-link.*chưa up/],
    ["Po100", "Po10", /group 1 và Po100/],
    ["1    Po100", "2    Po100", /group 1 và Po100/],
  ] as const;
  for (const [from, to, hint] of badHealth) {
    assert.match(errorFor(paste(primary.replace(from, to), secondary)), hint);
    assert.match(errorFor(paste(primary, secondary.replace(from, to))), hint);
  }
  const both = paste(primary, secondary);
  assert.match(errorFor(both, { ...expected, domainId: "22" }), /domain ID.*không khớp/);
  assert.match(errorFor(both, { ...expected, peerLinkId: "101" }), /Po101/);
  assert.match(errorFor(both, { ...expected, peerHostname: "LEAF-A" }), /Khai báo hai hostname/);
  assert.match(errorFor(paste(primary, secondary.replace("mode              : Disabled", "mode : Enabled"))), /Virtual-peerlink/);
  assert.match(errorFor(paste(primary, secondary.replace("mode              : Disabled", "mode :"))), /Virtual-peerlink/);
});

test("vPC requires the zero-count bootstrap peer-link to report only VLAN 1 active", () => {
  for (const vlans of ["10", "1-2", "1,10"]) {
    assert.match(errorFor(paste(primary, brief("secondary", 0, vlans))), /duy nhất VLAN 1/);
  }
  for (const vlans of ["-", "1,", "1-4095", "10-1", "1 10", "1-1"]) {
    assert.match(errorFor(paste(primary, brief("secondary", 0, vlans))), /thiếu danh sách VLAN/);
  }
  for (const count of [-1, 1.5, 4097, 999999]) {
    assert.match(errorFor(paste(primary, brief("secondary", count))), /Số nhóm vPC/);
  }
});

test("vPC rejects absent, extra, partial, duplicated, and filtered output", () => {
  const replacement = secondary.split("\n").filter((line) => !line.startsWith("Type-2")).join("\n");
  for (const text of [
    "",
    primary,
    paste(primary, secondary, secondary),
    paste(primary, replacement),
    paste(primary, secondary.split("\n").slice(0, -1).join("\n")),
    paste(primary, secondary.replace("1    Po100", "2    Po200  up     1\n1    Po100")),
    paste(primary, secondary.replace("id   Port   Status Active vlans", "id   Port   Status Active vlans\nid   Port   Status Active vlans")),
    paste(primary, secondary.replace("vPC role", "Peer status : peer adjacency formed ok\nvPC role")),
    paste("leaf-a# terminal length 0", "leaf-a# " + vpcBriefCommand, primary, secondary),
    paste(vpcBriefCommand + " | include status", primary, secondary),
    paste(primary, "--  More  --", secondary),
    paste(primary, "\x1b[36m" + secondary),
    paste(primary, "\u200b" + secondary),
    primary + "\r" + secondary,
    paste("leaf-a# " + vpcBriefCommand, vpcBriefCommand, primary, secondary),
    paste(primary, secondary, "leaf-b# configure terminal"),
    paste(primary, secondary, vpcBriefCommand),
  ]) assert.match(errorFor(text), /Dán hai kết quả|Bảng peer-link|thiếu danh sách VLAN/);
  assert.match(errorFor(" ".repeat(vpcObservationMaxLength + 1)), /Output dài hơn/);
});

test("vPC rejects foreign or conflicting prompts and preserves A/B order when promptless", () => {
  for (const text of [
    paste("foreign# " + vpcBriefCommand, primary, "leaf-b# " + vpcBriefCommand, secondary),
    paste("leaf-a# " + vpcBriefCommand, primary, "leaf-a# " + vpcBriefCommand, secondary),
    paste("leaf-a# " + vpcBriefCommand, primary, "leaf-b#", secondary),
    paste("leaf-b# " + vpcBriefCommand, secondary, primary),
    paste(secondary, primary, "leaf-a#"),
    paste("leaf-a#", "leaf-b# " + vpcBriefCommand, primary, secondary),
  ]) assert.match(errorFor(text), /Hostname/);
});
