import assert from "node:assert/strict";
import { test } from "node:test";
import { devices, findDevice } from "../src/catalog.ts";
import { directFortiLinkHardware, managedFortiSwitchOptions, newDeployment, standaloneFortiLinkHardware,
  supportsFgcpFortiLink, type FortiGateHaInput } from "../src/deployment.ts";
import type { FgcpHeartbeatPrep } from "../src/fgcpHeartbeatPrep.ts";
import { fgcpHardware, fgcpHeartbeatOptions } from "../src/fgcpHardware.ts";
import { fgcpDataDevice, fgcpNodeFiles, haMonitorPorts, renderFortiGateHa } from "../src/fortigateHa.ts";
import { generate } from "../src/generate.ts";

const nodeA = "lab-fw-a";
const target = { vendor: "fortinet", model: "FG-1800F", version: "7.6.6", build: "3652" };
const device = findDevice(target);
assert.ok(device);
const ha: FortiGateHaInput = {
  kind: "fortigate-ha", peerHostname: "lab-fw-b", groupName: "lab-edge", groupId: "42", sessionPickup: true,
  wanPort: "port5", lanPort: "port25", reviewed: true,
};

test("FGCP stages Syslog separately and missing Syslog review preserves the core baseline", () => {
  const baseline = { syslogServer: "192.0.2.80", syslogPort: "7514", syslogFormat: "rfc5424", syslogReviewed: "yes" };
  const input = { device: { ...target, hostname: nodeA }, deployment: ha, profile: "standard", baseline,
    aggregates: [], physical: [], vlans: [] };
  const ready = generate(input);
  assert.ok(ready.files.some(({ name, text }) => name === "03-syslog-tls.cli" && text.includes("set port 7514\n")));
  assert.ok(ready.files.some(({ name, text }) => name === "03-ha-cluster-baseline.cli" && !text.includes("syslogd")));
  assert.ok(ready.files.some(({ name, text }) => name === "review-checklist.md" && /ha-direct.*chuyển Primary/.test(text)));
  const pending = generate({ ...input, baseline: { ...baseline, syslogReviewed: undefined } });
  assert.ok(pending.files.some(({ name }) => name === "03-ha-cluster-baseline.cli"));
  assert.ok(!pending.files.some(({ name }) => name === "03-syslog-tls.cli"));
  const invalidMain = generate({ ...input, baseline: { ...baseline, idleMinutes: "481" } });
  assert.ok(!invalidMain.files.some(({ name }) => name === "03-ha-cluster-baseline.cli"));
  assert.ok(invalidMain.files.some(({ name }) => name === "03-syslog-tls.cli"));
  assert.ok(invalidMain.files.some(({ name, text }) => name === "review-checklist.md" && /ha-direct.*chuyển Primary/.test(text)));
});

test("FortiGate management and Syslog preview update separately while FortiLink and HA topology parameters are entered", () => {
  const device = { vendor: "fortinet", model: "FG-201G", version: "7.6.8", build: "3744", hostname: nodeA };
  for (const kind of ["fortilink-managed", "fortilink-split", "fortilink-mclag", "fgcp-fortilink", "fgcp-fortilink-mclag", "fortigate-ha"] as const) {
    const input = { device, deployment: newDeployment(kind), profile: "standard", physical: [], aggregates: [], vlans: [] };
    const baseline = { dnsPrimary: "192.0.2.53", dnsSecondary: "198.51.100.53", dnsTransport: "cleartext", syslogServer: "192.0.2.80" };
    const main = kind.startsWith("fortilink") ? "01-fgt-baseline.cli" : "03-ha-cluster-baseline.cli";
    const preview = (overrides: typeof baseline) => generate({ ...input, baseline: overrides }).previewBlocks;
    const valid = preview(baseline);
    assert.match(valid.find(({ file }) => file === main)?.cli ?? "", /set secondary 198\.51\.100\.53/, kind);
    const incomplete = preview({ ...baseline, dnsSecondary: "" });
    assert.ok(incomplete.every(({ file }) => file !== main), kind);
    assert.equal(incomplete.find(({ file }) => file === "03-syslog-tls.cli")?.cli,
      valid.find(({ file }) => file === "03-syslog-tls.cli")!.cli, kind);
    assert.ok(preview({ ...baseline, dnsSecondary: "", syslogServer: "logs.example.test" })
      .every(({ file }) => file !== "03-syslog-tls.cli"), kind);
    assert.deepEqual(preview(baseline), valid, kind);
  }
});

test("an unsupported FortiLink firmware cannot release independent management CLI from a retained design", () => {
  const result = generate({ device: { vendor: "fortinet", model: "FG-201G", version: "7.6.6", build: "3652", hostname: nodeA },
    deployment: newDeployment("fortilink-mclag"), profile: "standard", physical: [], aggregates: [], vlans: [],
    baseline: { adminCertName: "Lab GUI-01", adminCertHosts: "fg-admin.example.test", syslogServer: "192.0.2.80" } });
  assert.ok(result.issues.some(({ path }) => path === "deployment.kind"));
  assert.deepEqual(result.previewBlocks, []);
  assert.ok(result.files.every(({ name }) => !name.endsWith(".cli")));
});

test("FGCP setup is staged into interactive node files with no copyable HA password or activation file", () => {
  const result = renderFortiGateHa(ha, device, nodeA);
  assert.deepEqual(result.issues, []);
  assert.equal(result.ready, true);
  const files = new Map(result.files.map(({ name, text }) => [name, text]));
  assert.deepEqual([...files.keys()], [
    "00-preflight-readonly.txt", "01-ha-node-a.md", "02-ha-node-b.md", "04-ha-link-monitor.cli", "review-checklist.md",
  ]);
  const passwordText = "tự nhập lệnh `set password`";
  for (const [name, hostname, priority] of [
    ["01-ha-node-a.md", nodeA, 128], ["02-ha-node-b.md", ha.peerHostname, 127],
  ] as const) {
    const text = files.get(name)!;
    assert.ok(text.startsWith(`# FGCP Active/Passive · Node ${priority === 128 ? "A" : "B"} · ${hostname}\n`));
    assert.match(text, new RegExp(`set hostname "${hostname}"`, "m"));
    assert.ok(text.includes(passwordText));
    const steps = [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((match) => match[1]);
    assert.equal(steps.length, 3);
    assert.equal(steps[1].trim(), "config system ha\n       set mode a-p");
    assert.ok(text.indexOf(passwordText) > text.indexOf("set mode a-p"));
    assert.ok(text.indexOf(passwordText) < text.indexOf("set group-id 42"));
    assert.match(steps[2], /set group-id 42\n\s*set group-name "lab-edge"\n\s*set hbdev "ha1" 0 "ha2" 0/);
    assert.match(steps[2], new RegExp(`set priority ${priority}\\b`));
    assert.match(steps[2], /set override disable\n\s*set session-pickup enable\n\s*end/);
    assert.doesNotMatch(steps.join("\n"), /set password|set monitor|set ip /);
    const preview = result.previewBlocks?.find(({ file }) => file === name);
    assert.ok(preview?.steps);
    assert.deepEqual(preview.steps.map(({ cli }) => cli), [
      [steps[0], steps[1]].map((part) => part.replace(/^ {3}/gm, "")).join("\n"),
      steps[2].replace(/^ {3}/gm, ""),
    ]);
  }
  assert.equal(files.get("04-ha-link-monitor.cli"), 'config system ha\n    set monitor "port5" "port25"\nend\n');
  assert.deepEqual(result.blocks.map(({ cli }) => cli), [files.get("04-ha-link-monitor.cli")]);
  const checks = files.get("review-checklist.md")!;
  assert.match(checks, /Heartbeat HA1 \| HA1 \| HA1/);
  assert.match(checks, /Heartbeat HA2 \| HA2 \| HA2/);
  assert.match(checks, /WAN giám sát \| port5 \| port5/);
  assert.match(checks, /LAN giám sát \| port25 \| port25/);
  assert.match(checks, /hai node đều `in-sync`.*`diagnose sys ha checksum cluster`/);
  assert.match(checks, /kiểm tra.+các link được chọn đã lên.+nạp `04-ha-link-monitor\.cli`/i);
  assert.match(checks, /03-ha-cluster-baseline\.cli.+một lần trên primary/);
  assert.match(checks, /cô lập data/);
});

test("Every supported physical FGCP profile previews both nodes before hardware and Primary checks", () => {
  const design = { ...ha, reviewed: undefined, wanPort: "", lanPort: "", priorityA: "200", priorityB: "120" };
  for (const target of devices.filter((entry) => fgcpHardware(entry))) {
    const pending = renderFortiGateHa(design, target, nodeA);
    const profiles = pending.previewBlocks ?? [];
    assert.deepEqual(profiles.map(({ file }) => file), fgcpNodeFiles, target.model);
    const [a, b] = profiles;
    assert.match(a.cli, /set hostname "lab-fw-a"[\s\S]*set group-id 42[\s\S]*set priority 200/);
    assert.match(b.cli, /set hostname "lab-fw-b"[\s\S]*set group-id 42[\s\S]*set priority 120/);
    assert.doesNotMatch(a.cli + b.cli, /set password|config system virtual-switch|\bserial\b/i);
    for (const block of [a, b]) {
      assert.ok(block.steps);
      assert.equal(block.steps.length, 2);
      const [start, finish] = block.steps;
      assert.match(start.cli, /config system ha\n {4}set mode a-p\n$/);
      assert.doesNotMatch(start.cli, /set group-id|set password/);
      assert.match(finish.cli, /^ {4}set group-id 42\n[\s\S]*\nend\n$/);
      assert.match(finish.detail ?? "", /set password .*config system ha.*cùng mật khẩu.*giữ nguyên ngữ cảnh/);
      assert.equal(block.cli, start.cli + finish.cli);
    }
    assert.deepEqual(pending.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"]);
    assert.equal(pending.ready, false);
  }
  assert.equal(renderFortiGateHa({ ...design, groupName: 'bad"\nend' }, device, nodeA).previewBlocks, undefined);
  assert.equal(renderFortiGateHa({ ...design, heartbeat2: "ha1" }, device, nodeA).previewBlocks, undefined);
  assert.ok(!renderFortiGateHa({ ...design, wanPort: "ha1" }, device, nodeA).previewBlocks?.some(({ file }) => file === "04-ha-link-monitor.cli"));
});

test("FGCP previews heartbeat cleanup as soon as that node's references are verified", () => {
  const branch = findDevice({ vendor: "fortinet", model: "FG-40F", version: "7.6.8", build: "3744" });
  assert.ok(branch);
  const a: FgcpHeartbeatPrep = {
    model: branch.model, version: branch.version, build: branch.build, hostname: nodeA,
    serial: "FG40FTLAB0000001", ports: ["lan2", "lan3"], heartbeatRefsChecked: true,
    lan: [{ type: "hardware", name: "lan", remove: ["lan2", "lan3"], deleteSwitch: false }],
  };
  const b: FgcpHeartbeatPrep = { ...a, hostname: ha.peerHostname, serial: "FG40FTLAB0000002", lan: [] };
  const design = { ...ha, reviewed: undefined, wanPort: "", lanPort: "", haNodePrep: { a, b } };
  for (const input of [
    { ...design, haPrepReviewed: true as const, haNodePrep: { a: { ...a, heartbeatRefsChecked: undefined }, b } },
    { ...design, haPrepReviewed: true as const, haNodePrep: { a: { ...a, build: "3652" }, b } },
    { ...design, haPrepReviewed: true as const, haNodePrep: { a, b: { ...b, serial: a.serial } } },
  ]) {
    const pending = renderFortiGateHa(input, branch, nodeA);
    assert.deepEqual(pending.previewBlocks?.map(({ steps }) => steps?.length), [2, 2]);
    assert.doesNotMatch(pending.previewBlocks?.[0].cli ?? "", /delete|serial/);
    assert.ok(pending.files.every(({ name }) => name !== fgcpNodeFiles[0]));
  }
  const firstNode = renderFortiGateHa({ ...design, haNodePrep: { a } }, branch, nodeA);
  assert.deepEqual(firstNode.previewBlocks?.map(({ steps }) => steps?.length), [3, 2]);
  assert.match(firstNode.previewBlocks?.[0].steps?.[0].detail ?? "", /FG40FTLAB0000001/);
  assert.ok(firstNode.files.every(({ name }) => !fgcpNodeFiles.some((file) => name === file)));
  const pending = renderFortiGateHa(design, branch, nodeA);
  assert.deepEqual(pending.previewBlocks?.map(({ steps }) => steps?.length), [3, 2]);
  assert.ok(pending.files.every(({ name }) => !fgcpNodeFiles.some((file) => name === file)));
  const refresh = renderFortiGateHa({ ...design, oobJoined: true, haPrepReviewed: true }, branch, nodeA);
  assert.deepEqual(refresh.previewBlocks?.map(({ steps }) => steps?.length), [2, 2]);
  assert.ok(refresh.files.every(({ name }) => !fgcpNodeFiles.some((file) => name === file)));
  assert.ok(refresh.issues.every(({ path }) => path !== "deployment.haPrepReviewed"));
  const confirmed = renderFortiGateHa({ ...design, haPrepReviewed: true }, branch, nodeA);
  const aPreview = confirmed.previewBlocks?.[0];
  const guide = confirmed.files.find(({ name }) => name === fgcpNodeFiles[0]);
  assert.ok(aPreview?.steps && guide);
  const [cleanup, start, finish] = aPreview.steps;
  assert.equal(aPreview.steps.length, 3);
  assert.equal(confirmed.previewBlocks?.[1].steps?.length, 2);
  const guideCleanup = guide.text.match(/```text\n(config system virtual-switch\n[\s\S]*?)```/)?.[1];
  assert.equal(cleanup.cli, guideCleanup);
  assert.match(cleanup.cli, /delete "lan2"[\s\S]*delete "lan3"/);
  assert.doesNotMatch(cleanup.cli, /delete "lan1"|delete "lan"|config system dhcp|set password|FG40FTLAB/);
  assert.match(cleanup.detail ?? "", /serial FG40FTLAB0000001.*tham chiếu/);
  assert.match(start.detail ?? "", /refcnt bằng 0.*LAN switch vẫn giữ các member còn lại/);
  assert.equal(aPreview.cli, cleanup.cli + start.cli + finish.cli);
});

test("FGCP 400F and 400G use exact copper heartbeat inventory and optical FortiLink on 7.6.8", () => {
  for (const model of ["FG-400F", "FG-401F", "FG-400G", "FG-401G"]) {
    const g = model.endsWith("G");
    const profile = findDevice({ ...target, model, version: "7.6.8", build: "3744" });
    assert.ok(profile, model);
    const backup = g ? "lan6" : "port16";
    assert.deepEqual(fgcpHardware(profile)?.heartbeat, ["ha", backup]);
    const candidates = fgcpHeartbeatOptions(profile);
    assert.equal(candidates.length, g ? 7 : 17);
    assert.ok(candidates.every(({ name }) => profile.ports.some((port) => port.name === name)));
    assert.deepEqual(candidates.find(({ name }) => name === "ha")?.mbps, g ? [1000, 2500] : [1000]);
    assert.deepEqual(candidates.find(({ name }) => name === backup)?.mbps, g ? [1000, 2500, 5000] : [1000]);
    assert.ok(candidates.every(({ name }) => /^(?:ha|lan[1-6]|port(?:[1-9]|1[0-6]))$/.test(name)));
    assert.ok(!haMonitorPorts(profile).some(({ name }) => name === backup || name === "ha"));
    assert.equal(fgcpDataDevice(profile, ha).ports.find(({ name }) => name === backup)?.lacp, false);
    assert.equal(supportsFgcpFortiLink(profile), true);
    for (const mode of ["direct", "split", "mclag", "fgcp", "fgcp-mclag"] as const) {
      const choices = managedFortiSwitchOptions(profile, mode);
      assert.ok(choices.some(({ model }) => model === "FS-424E"));
      assert.ok(!choices.some(({ model }) => model.startsWith("FS-108")));
      assert.ok(choices.every(({ version, build }) => version === "7.6.8" && build === "1164"));
    }
    assert.deepEqual(standaloneFortiLinkHardware(profile)?.fortiLink, ["x1", "x2"]);
    assert.deepEqual(directFortiLinkHardware(profile)?.fortiLink, ["x1", "x2"]);
    assert.equal(fgcpHardware({ ...profile, version: "7.6.7", build: "3704" }), undefined);
    assert.equal(fgcpHardware({ ...profile, build: "6689" }), undefined);
  }
});

test("FGCP 401G keeps CLI live and withholds node guides until both selected heartbeat captures match", () => {
  const rack = findDevice({ ...target, model: "FG-401G", version: "7.6.8", build: "3744" });
  assert.ok(rack);
  const design = { ...ha, haPrepReviewed: true as const, reviewed: undefined, wanPort: "", lanPort: "" };
  const a: FgcpHeartbeatPrep = {
    model: rack.model, version: rack.version, build: rack.build, hostname: nodeA,
    serial: "FG401GST00000001", ports: ["ha", "lan6"], heartbeatRefsChecked: true,
    lan: [{ type: "hardware", name: "lan", remove: ["lan6"], deleteSwitch: false }],
  };
  const b: FgcpHeartbeatPrep = { ...a, hostname: ha.peerHostname, serial: "FG401GST00000002", lan: [] };
  for (const haNodePrep of [{ a }, { a, b: { ...b, ports: ["ha", "lan5"] as const } }]) {
    const pending = renderFortiGateHa({ ...design, haNodePrep }, rack, nodeA);
    assert.match(pending.previewBlocks?.[0].cli ?? "", /set hbdev "ha" 150 "lan6" 100/);
    assert.match(pending.previewBlocks?.[0].detail ?? "", /SMC-DATE.*B0479/);
    assert.equal(pending.files.some(({ name }) => name === fgcpNodeFiles[0]), false);
  }
  const staged = renderFortiGateHa({ ...design, haNodePrep: { a, b } }, rack, nodeA);
  assert.match(staged.files.find(({ name }) => name === fgcpNodeFiles[0])?.text ?? "", /delete "lan6"/);
  assert.doesNotMatch(staged.files.find(({ name }) => name === fgcpNodeFiles[0])?.text ?? "", /delete "lan[1-5]"|config system dhcp/);
  assert.match(staged.files.find(({ name }) => name === "00-preflight-readonly.txt")?.text ?? "", /^diagnose debug SMC-DATE$/m);
  assert.match(staged.files.find(({ name }) => name === "review-checklist.md")?.text ?? "", /CSB-260817-1/);
});

test("FGCP permits explicit session pickup off and independent optional monitor selection", () => {
  for (const monitor of ["", "port5"]) {
    const result = renderFortiGateHa({ ...ha, sessionPickup: false, groupId: "0", wanPort: monitor, lanPort: "" }, device, nodeA);
    assert.equal(result.ready, true);
    assert.ok(result.files.filter(({ name }) => name.endsWith(".md") && name.includes("ha-node")).every(({ text }) =>
      text.includes("set session-pickup disable") && text.includes("set group-id 0")));
    assert.equal(result.files.some(({ name }) => name === "04-ha-link-monitor.cli"), Boolean(monitor));
    assert.equal(result.blocks.length, monitor ? 1 : 0);
  }
});

test("FGCP lets only the exact profile and valid reviewed device/port values reach staged files", () => {
  const variants: { patch: Partial<FortiGateHaInput>; path: string }[] = [
    { patch: { peerHostname: "LAB-FW-A" }, path: "deployment.peerHostname" },
    { patch: { peerHostname: "lab-fw-b\n" }, path: "deployment.peerHostname" },
    { patch: { groupName: 'x"\nend' }, path: "deployment.groupName" },
    { patch: { groupId: "04" }, path: "deployment.groupId" },
    { patch: { groupId: "1024" }, path: "deployment.groupId" },
    { patch: { groupId: "42\n" }, path: "deployment.groupId" },
    { patch: { sessionPickup: "true" as unknown as boolean }, path: "deployment.sessionPickup" },
    { patch: { reviewed: undefined }, path: "deployment.reviewed" },
    { patch: { wanPort: "mgmt1" }, path: "deployment.wanPort" },
    { patch: { wanPort: "ha1" }, path: "deployment.wanPort" },
    { patch: { wanPort: "port5\nend" }, path: "deployment.wanPort" },
    { patch: { lanPort: "port37" }, path: "deployment.lanPort" },
    { patch: { lanPort: "port5" }, path: "deployment.lanPort" },
  ];
  for (const { patch, path } of variants) {
    const result = renderFortiGateHa({ ...ha, ...patch }, device, nodeA);
    assert.equal(result.ready, false, path);
    assert.ok(result.issues.some((issue) => issue.path === path && issue.severity === "error"), path);
    assert.deepEqual(result.files.map(({ name }) => name), ["00-preflight-readonly.txt", "review-checklist.md"], path);
    assert.equal(result.blocks.length, 0, path);
  }
  assert.equal(renderFortiGateHa(ha, device, "lab-fw-a\n").issues[0].path, "device.hostname");
  for (const wrongTarget of [{ ...device, model: "FG-1801F" }, { ...device, build: "3704" }, { ...device, version: "7.6.7" }]) {
    const result = renderFortiGateHa(ha, wrongTarget, nodeA);
    assert.equal(result.ready, false);
    assert.deepEqual(result.files, []);
    assert.equal(result.issues[0].path, "deployment.kind");
  }
  assert.deepEqual(haMonitorPorts(device).map(({ name }) => name), Array.from({ length: 36 }, (_, index) => `port${index + 1}`));
});
