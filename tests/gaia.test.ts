import assert from "node:assert/strict";
import { test } from "node:test";
import { readDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import type { ProjectInput } from "../src/model.ts";
import { gaiaModels, gaiaVersion } from "../src/platforms/gaia.ts";

const plan: ProjectInput = {
  device: { vendor: "checkpoint", model: "6200", version: gaiaVersion, build: "", hostname: "lab-gaia" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [],
};
const network = "02-interfaces.cli";
const baseline = "01-baseline.cli";
const file = (result: ReturnType<typeof generate>, name: string) => result.files.find((entry) => entry.name === name)?.text;
const design = {
  ports: "eth1 192.0.2.1/24",
  lags: "10 eth2-3",
  vlans: "bond10 20 198.51.100.1/24\nbond10 200 203.0.113.1/26\neth4 20 203.0.113.65/26",
};

test("Gaia R82 selects exact supported hardware and emits a hostname-only baseline", () => {
  for (const model of gaiaModels) {
    const result = generate({ ...plan, device: { ...plan.device, model } });
    assert.deepEqual(result.device?.ports.filter(({ physical }) => physical).map(({ name }) => name),
      Array.from({ length: 8 }, (_, index) => `eth${index + 1}`));
    assert.equal(result.device?.ports.some(({ label, physical, lacp }) => label === "Management" && (physical || lacp)), false);
    assert.equal(file(result, baseline), "set hostname lab-gaia\n");
    assert.equal(file(result, network), undefined);
    assert.match(file(result, "00-preflight-readonly.txt") ?? "", /show version all\nshow asset system[\s\S]*show management interface/);
    assert.deepEqual(result.issues, []);
  }
  for (const patch of [{ version: "R82.10" }, { version: "R82.00.00" }, { model: "6500" }, { build: "123" }]) {
    const result = generate({ ...plan, device: { ...plan.device, ...patch } });
    assert.equal(result.device, undefined);
    assert.equal(result.files.length, 0);
  }
});

test("Gaia R82 renders Clish timeout and preferred NTP using the R82 address syntax", () => {
  const result = generate({ ...plan, platform: { inactivityTimeout: "15", ntpPrimary: "192.0.2.123", ntpSecondary: "198.51.100.123" } });
  assert.equal(file(result, baseline), [
    "set hostname lab-gaia", "set inactivity-timeout 15", "add ntp server address 192.0.2.123 type server",
    "add ntp server address 198.51.100.123 type server", "set ntp server preferred 192.0.2.123", "set ntp active on", "",
  ].join("\n"));
  assert.equal(result.baselineItems.filter(({ status }) => status === "emit").length, 3);
  const invalidOptions: Record<string, string>[] = [
    { inactivityTimeout: "721", ntpPrimary: "192.0.2.123", ntpSecondary: "192.0.2.123" },
    { inactivityTimeout: "10\nset expert-password", ntpPrimary: "192.0.2.123\nset hostname replace" },
    { inactivityTimeout: "0", ntpSecondary: "192.0.2.123" },
  ];
  for (const platform of invalidOptions) {
    const invalid = generate({ ...plan, platform });
    assert.ok(invalid.issues.some(({ section }) => section === "baseline"));
    assert.equal(file(invalid, baseline), undefined);
  }
});

test("valid Gaia Ethernet, LACP and VLAN configuration previews before target review", () => {
  const pending = generate({ ...plan, platform: design });
  const cli = pending.previewBlocks.find(({ file }) => file === network)?.cli;
  assert.equal(cli, [
    "set interface eth1 state off", "set interface eth1 ipv4-address 192.0.2.1 subnet-mask 255.255.255.0",
    "add bonding group 10", "set interface eth2 state on", "add bonding group 10 interface eth2",
    "set interface eth3 state on", "add bonding group 10 interface eth3", "set bonding group 10 mode 8023AD",
    "add interface bond10 vlan 20", "set interface bond10.20 state off", "set interface bond10.20 ipv4-address 198.51.100.1 subnet-mask 255.255.255.0",
    "add interface bond10 vlan 200", "set interface bond10.200 state off", "set interface bond10.200 ipv4-address 203.0.113.1 subnet-mask 255.255.255.192",
    "add interface eth4 vlan 20", "set interface eth4.20 state off", "set interface eth4.20 ipv4-address 203.0.113.65 subnet-mask 255.255.255.192", "",
  ].join("\n"));
  assert.equal(file(pending, network), undefined);
  assert.ok(pending.issues.some(({ path, pending }) => path === "platform.factoryReviewed" && pending));
  const confirmed = { ...plan, platform: { ...design, factoryReviewed: "yes" } };
  const approved = generate(confirmed);
  assert.equal(file(approved, network), cli);
  const checklist = file(approved, "review-checklist.md") ?? "";
  assert.match(checklist, /nạp policy đã duyệt[\s\S]*`set interface eth4 state on`\n- \[ \] `set interface eth1 state on`[\s\S]*`set interface eth4\.20 state on`/);
  assert.doesNotMatch(checklist, /set interface bond10 state on/);
  const pendingChecklist = file(pending, "review-checklist.md") ?? "";
  assert.doesNotMatch(pendingChecklist, /`set interface eth4 state on`/);
  assert.doesNotMatch(cli ?? "", /save config|delete |set management interface|set interface bond10 state/);
  const restored = readDraft(serializeDraft(confirmed));
  assert.deepEqual(restored.platform, design);
  assert.equal(file(generate(restored), network), undefined);
  assert.match(pendingChecklist, /Đọc show management interface và show interfaces all. Loại cổng quản trị đang dùng và mọi subnet chồng lấn với IP hoặc alias giữ lại/);
});

test("Gaia accepts routed bonds at the documented ID limits and canonicalizes ranges and port names", () => {
  const result = generate({ ...plan, platform: { lags: "0 ETH8+ETH7 192.0.2.0/31\n1024 4-5" } });
  const cli = result.previewBlocks.find(({ file }) => file === network)?.cli;
  assert.match(cli ?? "", /add bonding group 0 interface eth8[\s\S]*add bonding group 0 interface eth7[\s\S]*set interface bond0 ipv4-address 192\.0\.2\.0 subnet-mask 255\.255\.255\.254/);
  assert.match(cli ?? "", /add bonding group 1024 interface eth4[\s\S]*add bonding group 1024 interface eth5/);
  assert.doesNotMatch(cli ?? "", /set interface bond(?:0|1024) state/);
});

test("invalid Gaia network intent withdraws copy and export without hiding the baseline", () => {
  for (const patch of [
    { ports: "Mgmt 192.0.2.1/24" }, { ports: "Sync 192.0.2.1/24" }, { ports: "eth9 192.0.2.1/24" },
    { ports: "eth1-01 192.0.2.1/24" }, { ports: "eth1 192.0.2.255/24" }, { ports: "eth1 192.0.2.1/1" },
    { ports: "eth1 192.0.2.1/24\nETH1 203.0.113.1/24" }, { ports: "eth1 192.0.2.1/24\nset hostname bad" },
    { lags: "10 eth2+eth2" }, { lags: "10 eth1-3" }, { lags: "10 eth2-3\n20 eth3-4" }, { lags: "10 eth2-3\n10 eth5-6" },
    { lags: "10 eth2-9" }, { lags: "1025 eth2-3" }, { lags: "10 eth2" }, { lags: "10 eth2-3 192.0.2.129/25" },
    { vlans: "bond99 20 198.51.100.1/24" }, { vlans: "eth1 20 198.51.100.1/24" }, { vlans: "eth2 20 198.51.100.1/24" },
    { vlans: "bond10 1 198.51.100.1/24" }, { vlans: "bond10 4095 198.51.100.1/24" },
    { vlans: "bond10 20 198.51.100.1/24\nBOND10 20 203.0.113.1/24" },
    { vlans: "bond10 20 198.51.100.1/24\u202e" }, { vlans: "bond10 20 192.0.2.129/25" },
    { lags: "10 eth2-3 198.51.100.1/24", vlans: "bond10 20 203.0.113.1/24" },
  ]) {
    const result = generate({ ...plan, platform: { ...design, ...patch, factoryReviewed: "yes" } });
    assert.ok(result.issues.some(({ section, line }) => section === "interfaces" && line), JSON.stringify(patch));
    assert.equal(result.previewBlocks.find(({ file }) => file === network), undefined);
    assert.equal(file(result, network), undefined);
    assert.equal(file(result, baseline), "set hostname lab-gaia\n");
  }
});
