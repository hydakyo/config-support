import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectInput } from "../src/model.ts";
import { huawei } from "../src/platforms/huawei.ts";

const [compact, compactPoe, large, largePoe] = huawei.devices;
const inputs = (platform: Record<string, string> = {}, selected = compact): ProjectInput => ({
  device: { vendor: selected.vendor, model: selected.model, version: selected.version, build: selected.build, hostname: "lab-vrp" },
  profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform,
});
const render = (platform: Record<string, string> = {}, selected = compact) => huawei.generate(inputs(platform, selected), selected);
const block = (result: ReturnType<typeof render>, file = "02-interfaces.cli") => result.blocks.find((item) => item.file === file)?.cli;
const preview = (result: ReturnType<typeof render>) => result.previewBlocks?.find((item) => item.file === "02-interfaces.cli")?.cli;
const downloadable = (result: ReturnType<typeof render>) => result.files?.find((item) => item.name === "02-interfaces.cli");

test("Huawei supported FW branch, exact CloudEngine SKUs and separate GE/10GE indexes", () => {
  for (const [selected, count, model] of [
    [compact, 24, "S5735-L24T4XE-A-V2"], [compactPoe, 24, "S5735-L24P4XE-A-V2"],
    [large, 48, "S5735-L48T4XE-A-V2"], [largePoe, 48, "S5735-L48P4XE-A-V2"],
  ] as const) {
    assert.equal(selected.model, model);
    assert.equal(selected.version, "V600R024C10");
    assert.equal(selected.ports.length, count + 4);
    assert.equal(selected.ports[count - 1].name, `GE1/0/${count}`);
    assert.equal(selected.ports[count].name, "10GE1/0/1");
    assert.equal(selected.ports.at(-1)?.name, "10GE1/0/4");
    const accepted = render({ ports: `1-${count},access,1` }, selected);
    assert.match(preview(accepted) ?? "", new RegExp(`interface GE1/0/${count}\\n port link-type access`));
    assert.ok(!accepted.issues.some(({ path, pending }) => path === "platform.ports" && !pending));
    for (const invalid of [`1-${count + 1}`, "10GE1/0/5", "GE2/0/1", "12GE1/0/1", "GE1/0/1-10GE1/0/2"]) {
      const rejected = render({ ports: `${invalid},access,1` }, selected);
      assert.ok(rejected.issues.some(({ path }) => path === "platform.ports"), invalid);
      assert.equal(preview(rejected), undefined, invalid);
    }
  }
  assert.equal(huawei.generate(inputs({}, large), compact).blocks.length, 0);
  const wrong = inputs();
  wrong.device.version = "V600R024C00";
  assert.equal(huawei.generate(wrong, compact).blocks.length, 0);
});

test("Huawei baseline uses verified console commands and withholds the baseline for an invalid console timeout", () => {
  assert.equal(block(render(), "01-baseline.cli"),
    "system-view\nsysname lab-vrp\nuser-interface console 0\n idle-timeout 5 0\n quit\nreturn\n");
  assert.equal(preview(render()), undefined);
  const invalid = render({ sessionTimeout: "3\nreset saved-configuration" });
  assert.ok(invalid.issues.some(({ path }) => path === "platform.sessionTimeout"));
  assert.equal(block(invalid, "01-baseline.cli"), undefined);
  assert.ok(render().preflight.every((line) => line.startsWith("display ")));
});

test("Huawei prepares exact access/trunk/LACP ranges and static VLANIF with live preview before confirmation", () => {
  const design = {
    vlans: "20,USERS\n30,MGMT,192.0.2.1/24",
    ports: "GE1/0/3-5,access,20\n10GE1/0/3-4,trunk,20+30,30",
    lacp: "127,10GE1/0/1-2,trunk,20+30,20",
  };
  const pending = render(design);
  assert.equal(downloadable(pending), undefined);
  assert.ok(pending.issues.some(({ path, pending }) => path === "platform.factoryReviewed" && pending));
  const cli = preview(pending);
  assert.ok(cli);
  assert.match(cli, /vlan 20\n name USERS\n quit\nvlan 30\n name MGMT/);
  assert.match(cli, /interface GE1\/0\/3\n port link-type access\n port default vlan 20/);
  assert.match(cli, /interface GE1\/0\/5\n port link-type access/);
  assert.doesNotMatch(cli, /interface GE1\/0\/(?:1|2|6)\n/);
  assert.match(cli, /interface 10GE1\/0\/4\n shutdown\n port link-type trunk\n port trunk allow-pass vlan 20 30\n port trunk pvid vlan 30\n undo port trunk allow-pass vlan 1/);
  assert.match(cli, /interface Eth-Trunk 127\n mode lacp-static[\s\S]*interface 10GE1\/0\/1\n eth-trunk 127\n shutdown[\s\S]*interface 10GE1\/0\/2\n eth-trunk 127\n shutdown/);
  assert.match(cli, /interface Vlanif 30\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  assert.doesNotMatch(cli, /(?:^|\n)\s*(?:undo shutdown|save)\b/);
  const ready = render({ ...design, factoryReviewed: "yes" });
  assert.deepEqual(ready.issues, []);
  assert.equal(downloadable(ready)?.text, cli);
  assert.equal(preview(ready), cli);
  assert.match(downloadable(ready)?.detail ?? "", /Dừng nếu CLI hỏi xóa cấu hình VLAN hiện có/);
  assert.match(downloadable(ready)?.detail ?? "", /undo shutdown/);
});

test("Huawei preserves VLAN 1 only where explicitly selected for access or trunk", () => {
  const result = render({ vlans: "10,DATA", ports: "1,access,1\n2,trunk,1+10,1\n3,trunk,10,10" });
  const cli = preview(result);
  assert.ok(cli);
  assert.match(cli, /interface GE1\/0\/1\n port link-type access\n port default vlan 1/);
  assert.match(cli, /interface GE1\/0\/2\n shutdown\n port link-type trunk\n port trunk allow-pass vlan 1 10\n port trunk pvid vlan 1\n quit/);
  assert.match(cli, /interface GE1\/0\/3\n shutdown\n port link-type trunk\n port trunk allow-pass vlan 10\n port trunk pvid vlan 10\n undo port trunk allow-pass vlan 1/);
  assert.doesNotMatch(cli, /^(?:vlan|undo vlan) 1$/m);
  assert.equal(preview(render({ vlans: "1,NEW,192.0.2.1/24" })), undefined);
  assert.ok(result.switching?.vlans.some(({ id }) => id === "1"));
});

test("Huawei blocks overlapping addresses, missing VLANs and reused or mixed-rate LACP members", () => {
  const design: Record<string, string> = { vlans: "20,USERS\n30,MGMT", factoryReviewed: "yes" };
  for (const [fields, path] of [
    [{ vlans: "20,USERS,192.0.2.1/24\n30,MGMT,192.0.2.129/25" }, "platform.vlans"],
    [{ ports: "1,access,10" }, "platform.ports"],
    [{ ports: "1,trunk,20+30,1" }, "platform.ports"],
    [{ ports: "1,access,20", lacp: "4,1-2,access,20" }, "platform.lacp"],
    [{ lacp: "4,GE1/0/1+10GE1/0/2,access,20" }, "platform.lacp"],
    [{ lacp: "4,GE1/0/1-9,access,20" }, "platform.lacp"],
    [{ lacp: "128,GE1/0/1-2,access,20" }, "platform.lacp"],
  ] as const) {
    const rejected = render({ ...design, ...fields });
    assert.ok(rejected.issues.some((issue) => issue.path === path));
    assert.ok(block(rejected, "01-baseline.cli"));
    assert.equal(downloadable(rejected), undefined);
    assert.equal(preview(rejected), undefined);
  }
});

test("Huawei blocks network CLI when the design exceeds 1,024 VLANIFs", () => {
  const vlans = Array.from({ length: 1025 }, (_, index) => {
    const offset = index * 4 + 1;
    const id = index + 2;
    return `${id},VLAN${id},10.0.${Math.floor(offset / 256)}.${offset % 256}/30`;
  });
  assert.match(preview(render({ vlans: vlans.slice(0, 1024).join("\n") })) ?? "", /interface Vlanif 1025/);
  const rejected = render({ vlans: vlans.join("\n"), factoryReviewed: "yes" });
  assert.ok(rejected.issues.some(({ path, line, message }) => path === "platform.vlans" && line === 1025 && /1024/.test(message)));
  assert.equal(downloadable(rejected), undefined);
  assert.equal(preview(rejected), undefined);
});
