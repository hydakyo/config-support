import assert from "node:assert/strict";
import { test } from "node:test";
import { panosHaObservationMaxLength, panosHaStateCommand, readPanosHaObservation } from "../src/panosHaObservation.ts";

const expected = {
  groupId: "7", model: "PA-1410", version: "11.2.16-h2",
  a: { hostname: "edge-ha-a", management: "192.0.2.11" },
  b: { hostname: "edge-ha-b", management: "192.0.2.12" },
};

// Synthetic outputs using the section structure documented for show high-availability all.
function snapshot(node: "a" | "b", state: "active" | "passive", withPrompts = true) {
  const local = expected[node];
  const peer = expected[node === "a" ? "b" : "a"];
  const prompt = `lab-admin@${local.hostname}(${state})>`;
  return [
    ...(withPrompts ? [`${prompt} ${panosHaStateCommand}`, ""] : []),
    "Group 7: LAB", "  Mode: Active-Passive", "  Local Information:",
    "    Version: 1", "    Mode: Active-Passive", `    State: ${state} (last 1 day, 2 hours)`,
    "    Device Information:", "      Model: PA-1410", `      Management IPv4 Address: ${local.management}/24`,
    "      Management IPv6 Address:", "      Jumbo-Frames disabled; MTU 1500",
    "    HA1 Control Link Information:", "      IP Address: 203.0.113.1/30", "      Link State: Up; Setting: 1Gb/s-full",
    "    Version Information:", "      Build Release: 11.2.16-h2", "      Plugin Information:", "        DLP: Not Installed",
    "    State Synchronization: Complete", "  Peer Information:",
    "    Connection status: up", "    Mode: Active-Passive", `    State: ${state === "active" ? "passive" : "active"} (last 9 seconds)`,
    "    Last suspended state reason: User requested", "    Device Information:", "      Model: PA-1410",
    `      Management IPv4 Address: ${peer.management}`, "    Version Information:", "      Build Release: 11.2.16-h2",
    "  Link Monitoring Information:", "    Enabled: yes", "  Configuration Synchronization:",
    "    Enabled: yes", "    Running Configuration: synchronized", ...(withPrompts ? ["", prompt] : []),
  ].join("\n");
}

const pair = (first = snapshot("a", "active"), second = snapshot("b", "passive")) => `${first}\n\n${second}`;

function expectError(text: string, message: RegExp, target: Parameters<typeof readPanosHaObservation>[1] = expected) {
  const result = readPanosHaObservation(text, target);
  assert.ok("error" in result);
  assert.match(result.error, message);
}

test("PAN-OS HA accepts both CLI prompts, any order and role reversal", () => {
  assert.deepEqual(readPanosHaObservation(pair().replaceAll("\n", "\r\n"), expected), { active: "a" });
  const bActive = snapshot("b", "active");
  const aPassive = snapshot("a", "passive");
  assert.deepEqual(readPanosHaObservation(pair(bActive, aPassive).toUpperCase(), expected), { active: "b" });
});

test("PAN-OS HA accepts both output-only captures and CIDR-form expected management", () => {
  const a = snapshot("a", "active", false).replace("  Mode: Active-Passive\n", "");
  const b = snapshot("b", "passive", false);
  assert.deepEqual(readPanosHaObservation(pair(a, b), { ...expected, a: { ...expected.a, management: "192.0.2.11/24" } }), { active: "a" });
});

test("PAN-OS HA rejects duplicate captures and roles observed across failover", () => {
  expectError(pair(snapshot("a", "active"), snapshot("a", "active")), /node A và một từ node B/);
  expectError(pair(snapshot("a", "active"), snapshot("b", "active")), /vai trò đối ứng/);
  expectError(pair(snapshot("a", "active").replace("State: passive (last 9 seconds)", "State: active (last 9 seconds)")), /một node active và một node passive/);
});

test("PAN-OS HA matches group, model, exact hotfix and mirrored management addresses", () => {
  const a = snapshot("a", "active");
  expectError(pair(a.replace("Group 7:", "Group 8:")), /Group ID/);
  expectError(pair(a.replace("Model: PA-1410", "Model: PA-1420")), /Model và Build Release/);
  expectError(pair(a.replace("11.2.16-h2", "11.2.16")), /Build Release/);
  expectError(pair(a.replace("Management IPv4 Address: 192.0.2.12", "Management IPv4 Address: 192.0.2.11")), /Management IPv4/);
  expectError(pair(a.replace("Management IPv4 Address: 192.0.2.11/24", "Management IPv4 Address: 192.0.2.11/33")), /Management IPv4/);
  const incorrect = { ...expected, b: { ...expected.b, management: expected.a.management } };
  assert.ok("error" in readPanosHaObservation(pair(), incorrect));
});

test("PAN-OS HA requires active/passive, peer up and committed sync on each node", () => {
  const a = snapshot("a", "active");
  const b = snapshot("b", "passive");
  expectError(pair(a.replace("    Mode: Active-Passive", "    Mode: Active-Active")), /Mode Active-Passive/);
  expectError(pair(a.replace("Connection status: up", "Connection status: down")), /Connection status up/);
  expectError(pair(a, b.replace("Running Configuration: synchronized", "Running Configuration: not synchronized")), /Configuration Synchronization/);
  expectError(pair(a.replace("Configuration Synchronization:\n    Enabled: yes", "Configuration Synchronization:\n    Enabled: no")), /Configuration Synchronization/);
  expectError(pair(a.replace("State: active (last 1 day, 2 hours)", "State: non-functional (last 9 seconds)")), /một node active và một node passive/);
});

test("PAN-OS HA rejects an explicitly down link even if running configuration is synchronized", () => {
  const a = snapshot("a", "active");
  expectError(pair(a.replace("Link State: Up", "Link State: Down")), /HA1 đang báo Down/);
  expectError(pair(a.replace("    Connection status: up", [
    "    Connection status: up",
    "    HA1 Backup Control Link Information:",
    "      Connection down; Reason: Never able to connect to peer",
  ].join("\n"))), /HA1 Backup đang báo Down/);
  expectError(pair(a.replace("    State Synchronization: Complete", [
    "    HA2 Data Link Information:",
    "      Link State: Down; Setting: auto",
    "    State Synchronization: Complete",
  ].join("\n"))), /HA2 đang báo Down/);
});

test("HA2 readback rejects a transport mismatch or incomplete session synchronization", () => {
  for (const [model, version, ha2Transport, incorrect, display] of [
    ["PA-3220", "11.1.16-h5", "ethernet", "udp", "Ethernet"],
    ["PA-3430", "12.1.10-h4", "udp", "ethernet", "UDP"],
  ] as const) {
    const target = { ...expected, model, version, ha2Transport };
    const text = pair().replaceAll("PA-1410", model).replaceAll("11.2.16-h2", version);
    for (const state of ["Complete", `Complete; type: ${ha2Transport}`, ""]) {
      assert.deepEqual(readPanosHaObservation(text.replaceAll("State Synchronization: Complete", `State Synchronization: ${state}`), target), { active: "a" });
    }
    for (const state of [`Complete; type: ${incorrect}`, "Incomplete"]) {
      const result = readPanosHaObservation(text.replace("State Synchronization: Complete", `State Synchronization: ${state}`), target);
      assert.ok("error" in result);
      assert.ok(result.error.includes(display));
    }
  }
});

test("PAN-OS PA-400 HA rejects explicitly reported ports that differ from the chosen HA links", () => {
  const planned = { ...expected, model: "PA-445", branchPorts: { backup: "ethernet1/3", data: "ethernet1/5" } };
  const local = (node: "a" | "b", state: "active" | "passive") => snapshot(node, state).replaceAll("PA-1410", "PA-445")
    .replace("    State Synchronization: Complete", [
      "    HA1 Backup Control Link Information:", "      Interface: ethernet1/3", "      Link State: Up",
      "    HA2 Data Link Information:", "      Interface: ethernet1/5", "      Link State: Up",
      "    State Synchronization: Complete",
    ].join("\n"));
  const a = local("a", "active");
  const b = local("b", "passive");
  assert.deepEqual(readPanosHaObservation(pair(a, b), planned), { active: "a" });
  const mismatch = readPanosHaObservation(pair(a, b.replace("Interface: ethernet1/5", "Interface: ethernet1/4")), planned);
  assert.ok("error" in mismatch);
  assert.match(mismatch.error, /Node B báo cổng HA2 khác thiết kế/);
  const duplicate = readPanosHaObservation(pair(a, b.replace("    State Synchronization: Complete", [
    "    HA2 Data Link Information:", "      Interface: ethernet1/4", "    State Synchronization: Complete",
  ].join("\n"))), planned);
  assert.ok("error" in duplicate);
  assert.match(duplicate.error, /Node B báo cổng HA2 khác thiết kế/);
});

function pa800Capture(model: string, node: "a" | "b", role: "active" | "passive", withPrompts = true) {
  const peer = node === "a" ? "b" : "a";
  const ha1 = { a: "203.0.113.1", b: "203.0.113.2" };
  return snapshot(node, role, withPrompts).replaceAll("PA-1410", model).replaceAll("11.2.16-h2", "11.1.16-h5")
    .replace("      IP Address: 203.0.113.1/30", [
      `      IP Address: ${ha1[node]}/30`,
      "      Interface: dedicated-ha1",
    ].join("\n"))
    .replace("    State Synchronization: Complete", [
      "    HA1 Backup Control Link Information:",
      `      IP Address: ${expected[node].management}/24; Gateway: 192.0.2.1`,
      "      Interface: management", "      Link State: Up; Setting: 1Gb/s-full",
      "    HA2 Data Link Information:", "      Interface: dedicated-ha2", "      Link State: Up",
      "    State Synchronization: Complete; type: ethernet",
    ].join("\n"))
    .replace("    Connection status: up", [
      "    Connection status: up",
      "    HA1 Backup Control Link Information:",
      `      IP Address: ${expected[peer].management}`, "      Connection up",
    ].join("\n"));
}

const pa800Target = (model: string) => ({
  ...expected, model, version: "11.1.16-h5",
  a: { ...expected.a, management: `${expected.a.management}/24` },
  b: { ...expected.b, management: `${expected.b.management}/24` },
  pa800Links: { ha1: { a: "203.0.113.1", b: "203.0.113.2" } },
});

test("PA-800 verifies both dedicated ports and HA1 Backup over the opposite node's MGT", () => {
  for (const model of ["PA-820", "PA-850"]) {
    const a = pa800Capture(model, "a", "passive");
    const b = pa800Capture(model, "b", "active");
    const target = pa800Target(model);
    assert.deepEqual(readPanosHaObservation(pair(b, a), target), { active: "b" });
    const ipOnly = pair(a, b).replaceAll(/(\b(?:192\.0\.2|203\.0\.113)\.\d+)\/(?:24|30)\b/g, "$1");
    assert.deepEqual(readPanosHaObservation(ipOnly, target), { active: "b" });
    expectError(pair(a, b), /HA1/, { ...target, pa800Links: { ha1: { a: "", b: target.pa800Links.ha1.b } } });
  }
});

test("PA-800 requires the opening command prompts of both configured hostnames", () => {
  const target = pa800Target("PA-820");
  const a = pa800Capture(target.model, "a", "active");
  const b = pa800Capture(target.model, "b", "passive");
  expectError(pair(pa800Capture(target.model, "a", "active", false), pa800Capture(target.model, "b", "passive", false)),
    /Giữ dấu nhắc có hostname/, target);
  expectError(pair(a, pa800Capture(target.model, "b", "passive", false)), /kết quả đầy đủ/, target);
  expectError(pair(a, b.replace("edge-ha-b(passive)> ", "wrong-host(passive)> ")), /Hostname hoặc vai trò/, target);
});

test("PA-800 rejects incomplete or contradictory links even when the running config is synchronized", () => {
  const target = pa800Target("PA-850");
  const a = pa800Capture(target.model, "a", "active");
  const b = pa800Capture(target.model, "b", "passive");
  for (const [from, to, error] of [
    ["      Interface: dedicated-ha2", "      Interface: hsci", /Node B cần cổng dedicated-ha2/],
    ["      Interface: dedicated-ha1", "      Interface: ha1-a", /Node B cần cổng dedicated-ha1/],
    ["      Interface: management", "      Interface: ethernet1/3", /Node B cần cổng management/],
    ["      Interface: dedicated-ha2\n      Link State: Up", "      Interface: dedicated-ha2", /Link State Up/],
    ["      IP Address: 203.0.113.2/30", "      IP Address: 203.0.113.6/30", /IP HA1 khác thiết kế/],
    ["      IP Address: 203.0.113.2/30", "      IP Address: 203.0.113.2/29", /IP HA1 khác thiết kế/],
    ["      Management IPv4 Address: 192.0.2.12/24", "      Management IPv4 Address: 192.0.2.12/25", /Prefix Management IPv4/],
    ["      Management IPv4 Address: 192.0.2.11\n", "      Management IPv4 Address: 192.0.2.11/25\n", /Prefix Management IPv4/],
    ["      IP Address: 192.0.2.12/24;", "      IP Address: 192.0.2.21/24;", /IP HA1 Backup khác thiết kế/],
    ["      IP Address: 192.0.2.12/24;", "      IP Address: 192.0.2.12/25;", /IP HA1 Backup khác thiết kế/],
    ["      IP Address: 192.0.2.11\n", "      IP Address: 192.0.2.31\n", /đúng IP MGT của peer/],
    ["      IP Address: 192.0.2.11\n", "      IP Address: 192.0.2.11/25\n", /đúng IP MGT của peer/],
    ["      Connection up", "      Connection down; Reason: Never able to connect to peer", /HA1 Backup đang báo Down/],
    ["      Connection up", "      Other Details:\n        Connection up", /cần báo Connection up/],
    ["      Interface: dedicated-ha2\n      Link State: Up",
      "      Interface: dedicated-ha2\n      Link State: Up\n      Keep-alive status off", /HA2 keepalive chưa Up/],
    ["      Connection up", "      Connection up\n    HA2 Data Link Information:\n      Keep-alive config log-only; status unknown",
      /HA2 keepalive chưa Up/],
    ["    State Synchronization: Complete; type: ethernet", "    State Synchronization: Complete", /qua Ethernet/],
    ["    State Synchronization: Complete; type: ethernet", "    State Synchronization: Complete; type: udp", /qua Ethernet/],
  ] as const) {
    assert.ok(b.includes(from));
    expectError(pair(a, b.replace(from, to)), error, target);
  }
});

test("PAN-OS HA checks the prompt and refuses filtered, incomplete or mixed captures", () => {
  const a = snapshot("a", "active");
  expectError(pair(a.replaceAll("edge-ha-a(active)", "wrong-host(active)")), /Hostname hoặc vai trò/);
  expectError(pair(a.replaceAll("edge-ha-a(active)", "edge-ha-a(passive)")), /Hostname hoặc vai trò/);
  expectError(pair(a.replace(/edge-ha-a\(active\)>$/, "edge-ha-b(passive)>")), /Hostname hoặc vai trò/);
  expectError(pair(a.replace(panosHaStateCommand, `${panosHaStateCommand} | match synchronized`)), /kết quả đầy đủ/);
  const raw = snapshot("a", "active", false);
  expectError(pair(`${raw}\n  ${panosHaStateCommand} | match synchronized`, snapshot("b", "passive", false)), /kết quả đầy đủ/);
  expectError(pair(a.replace("  Configuration Synchronization:", "  Other Information:")), /kết quả đầy đủ/);
  expectError(pair(a.replace("  Local Information:\n", "  Local Information:\n  Local Information:\n")), /kết quả đầy đủ/);
  expectError(pair(a.replace("    State: active (last 1 day, 2 hours)\n", "").replace("      Link State:", "      State:")), /một node active và một node passive/);
  expectError(pair(snapshot("a", "active", false)), /kết quả đầy đủ/);
  expectError(a, /kết quả đầy đủ/);
  expectError(`${pair()}\n${snapshot("a", "active")}`, /kết quả đầy đủ/);
});

test("PAN-OS HA refuses pager, control sequences, embedded commands and oversized input", () => {
  const a = snapshot("a", "active");
  for (const fragment of ["--More--", "\u001b[1m", "\u202e", "lab-admin@edge-ha-a(active)> commit"]) {
    expectError(pair(a.replace("  Peer Information:", `  ${fragment}\n  Peer Information:`)), /kết quả đầy đủ/);
  }
  expectError(pair() + " ".repeat(panosHaObservationMaxLength), /Output dài hơn/);
});
