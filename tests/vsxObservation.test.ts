import assert from "node:assert/strict";
import { test } from "node:test";
import { readVsxObservation, vsxBriefCommand, vsxBriefPeerCommand, vsxObservationMaxLength } from "../src/vsxObservation.ts";

// Synthetic status adapted from the five-field examples in the AOS-CX 10.16 VSX guide.
function brief(role: "primary" | "secondary", lags: number) {
  return [
    "ISL State                              : In-Sync",
    "Device State                           : Peer-Established",
    "Keepalive State                        : Keepalive-Established",
    `Device Role                            : ${role}`,
    `Number of Multi-chassis LAG interfaces : ${lags}`,
  ].join("\n");
}

const primary = brief("primary", 3);
const secondary = brief("secondary", 2);
const observed = { primaryLags: 3, secondaryLags: 2 };

function errorFor(text: string): string {
  const result = readVsxObservation(text);
  assert.ok("error" in result, text);
  assert.doesNotMatch(result.error, /lab-a|lab-b|foreign/);
  return result.error;
}

test("VSX reads raw and echoed output from both peers", () => {
  const raw = `${primary}\n\n${secondary}`;
  const fromConsole = `lab-a# ${vsxBriefCommand}\n${primary}\n\nlab-a# ${vsxBriefPeerCommand}\n${secondary}\nlab-a#`;
  const separateCopies = `lab-a# ${vsxBriefCommand}\n${primary}\nlab-a#\nlab-a# ${vsxBriefPeerCommand}\n${secondary}\nlab-a#`;
  const fromConfig = `lab-a(config)# ${vsxBriefCommand}\n${primary}\nlab-a(config)# ${vsxBriefPeerCommand}\n${secondary}\nlab-a#`;
  const fromOperator = `lab-a> ${vsxBriefCommand}\n${primary}\nlab-a> ${vsxBriefPeerCommand}\n${secondary}\nlab-a>`;
  for (const text of [raw, fromConsole, separateCopies, fromConfig, fromOperator, fromConsole.replaceAll("\n", "\r\n").replaceAll("  ", "\t")]) {
    assert.deepEqual(readVsxObservation(text), observed);
  }
  assert.deepEqual(readVsxObservation(`${vsxBriefPeerCommand}\n${secondary}\n${vsxBriefCommand}\n${primary}`), observed);
  assert.deepEqual(readVsxObservation(`lab-a# ${vsxBriefCommand}\n${secondary}\nlab-a# ${vsxBriefPeerCommand}\n${primary}`), observed);
});

test("VSX requires In-Sync, Peer-Established and Keepalive-Established on both peers", () => {
  for (const peer of ["primary", "secondary"] as const) {
    const healthy = brief(peer, 0);
    const tail = peer === "primary" ? secondary : primary;
    for (const [key, state, hint] of [
      ["In-Sync", "Out-of-Sync", /ISL/],
      ["Peer-Established", "Sync-Secondary-Linkup-Delay", /Device State/],
      ["Keepalive-Established", "Keepalive-Failed", /Keepalive/],
    ] as const) {
      assert.match(errorFor(`${healthy.replace(key, state)}\n${tail}`), hint);
    }
  }
});

test("VSX requires two distinct roles and a plausible count on each", () => {
  assert.match(errorFor(`${primary}\n${primary}`), /một peer primary và một peer secondary/);
  assert.match(errorFor(`${primary}\n${secondary.replace(": secondary", ": standalone")}`), /Device Role/);
  for (const count of [-1, 1.5, 257, 9999]) assert.match(errorFor(`${primary}\n${brief("secondary", count)}`), /Số nhóm/);
  assert.deepEqual(readVsxObservation(`${brief("primary", 0)}\n${brief("secondary", 0)}`), { primaryLags: 0, secondaryLags: 0 });
});

test("VSX rejects unrelated consoles when echoed prompts are available", () => {
  assert.match(errorFor(`lab-a# ${vsxBriefCommand}\n${primary}\nlab-b# ${vsxBriefPeerCommand}\n${secondary}`), /cùng một phiên console/);
  assert.match(errorFor(`${primary}\nlab-a#\n${secondary}\nlab-b#`), /cùng một phiên console/);
  assert.match(errorFor(`lab-a# ${vsxBriefCommand}\n${primary}\n${vsxBriefPeerCommand}\n${secondary}\nlab-b#`), /cùng một phiên console/);
});

test("VSX binds a captured console hostname and local role to the specified pair", () => {
  const hosts = { primary: "lab-a", secondary: "lab-b" };
  const capture = (host: string, local: string, peer: string) =>
    `${host}# ${vsxBriefPeerCommand}\n${peer}\n${host}# ${vsxBriefCommand}\n${local}\n${host}#`;
  assert.deepEqual(readVsxObservation(capture("LAB-B", secondary, primary), hosts), observed);
  const wrongPair = readVsxObservation(capture("other", primary, secondary), hosts);
  assert.ok("error" in wrongPair && /Hostname/.test(wrongPair.error));
  const wrongRole = readVsxObservation(capture("lab-a", secondary, primary), hosts);
  assert.ok("error" in wrongRole && /Vai trò/.test(wrongRole.error));
  assert.deepEqual(readVsxObservation(`${primary}\n${secondary}`, hosts), observed);
});

test("VSX rejects missing, duplicated and filtered command output", () => {
  for (const text of [
    primary,
    `${primary}\n${secondary}\n${secondary}`,
    `${vsxBriefCommand}\n${primary}\n${secondary}`,
    `${vsxBriefCommand}\n${primary}\n${vsxBriefCommand}\n${secondary}`,
    `${vsxBriefCommand} | include Established\n${primary}\n${vsxBriefPeerCommand}\n${secondary}`,
    `${vsxBriefCommand}\n${primary}\n-- More --\n${vsxBriefPeerCommand}\n${secondary}`,
    `${vsxBriefCommand}\n${primary}\n${vsxBriefPeerCommand}\n${secondary}\nconfigure terminal`,
    `${primary}\n${secondary.replace("LAG interfaces", "lag count")}`,
    `${primary}\r${secondary}`,
  ]) {
    assert.match(errorFor(text), /Dán đủ hai kết quả/);
  }
  assert.match(errorFor(`${primary}\n${" ".repeat(vsxObservationMaxLength)}`), /Kết quả dài hơn/);
});
