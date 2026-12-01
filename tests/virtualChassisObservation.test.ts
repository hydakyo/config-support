import assert from "node:assert/strict";
import { test } from "node:test";
import { pic0VcCapture } from "./fixtures/pic0VirtualChassis.ts";
import {
  readVirtualChassisObservation,
  virtualChassisLinksCommand,
  virtualChassisObservationMaxLength,
  virtualChassisStatusCommand,
} from "../src/virtualChassisObservation.ts";

// Synthetic EX4400 members. Header and rows follow the Junos show virtual-chassis reference.
const expected = { model: "EX4400-24T", member0Serial: "LAB000000001", member1Serial: "LAB000000002" };
const capture = `Preprovisioned Virtual Chassis
Virtual Chassis ID: 0200.0000.abcd
Virtual Chassis Mode: Enabled
                                                 Mstr          Mixed Route Neighbor List
Member ID  Status Serial No     Model            prio Role     Mode  Mode ID  Interface
0 (FPC 0)  Prsnt  LAB000000001   ex4400-24t       129  Master*    N      VC  1  vcp-255/1/0
                                                                             1  vcp-255/1/1
                                                                             1  vcp-255/1/2
                                                                             1  vcp-255/1/3
1 (FPC 1)  Prsnt  LAB000000002   ex4400-24t       129  Backup     N      VC  0  vcp-255/1/0
                                                                             0  vcp-255/1/1
                                                                             0  vcp-255/1/2
                                                                             0  vcp-255/1/3`;

function errorFor(paste: string, design: Parameters<typeof readVirtualChassisObservation>[1] = expected): string {
  const result = readVirtualChassisObservation(paste, design);
  assert.ok("error" in result);
  assert.doesNotMatch(result.error, /LAB00000000[12]|0200\.0000\.abcd/);
  return result.error;
}

test("Virtual Chassis accepts full two-cable data and retains member roles only", () => {
  const cli = `{master:0}\nroot@lab-vc> ${virtualChassisStatusCommand}\n${capture}\n\n{master:0}\nroot@lab-vc>`;
  const withFooter = `${capture}\n\nMember ID for next new member: 2 (FPC 2)\n\n{master:0}`;
  for (const paste of [capture, cli, withFooter, cli.replaceAll("\n", "\r\n")]) {
    assert.deepEqual(readVirtualChassisObservation(paste, expected), { primaryMember: 0, backupMember: 1 });
  }
});

test("Virtual Chassis supports both exact model PIDs, role flips, and a local Backup prompt", () => {
  const switched = capture.replaceAll("ex4400-24t", "ex4400-48t")
    .replace("Master*", "Backup*").replace("Backup     N", "Primary    N")
    .replace("Mstr", "Mastership").replace("prio Role", "priority Role")
    .replace("Prsnt  ", "Prsnt\u00a0 ");
  const paste = `{backup:0}\nadmin@lab-vc> show virtual-chassis\n${switched}\n{backup:0}\nadmin@lab-vc>`;
  assert.deepEqual(readVirtualChassisObservation(paste, { ...expected, model: "EX4400-48T" }), {
    primaryMember: 1, backupMember: 0,
  });
});

test("Virtual Chassis verifies both distinct case-sensitive serials and exact model", () => {
  const wrongModel = capture.replace("ex4400-24t", "ex4400-48t");
  assert.match(errorFor(wrongModel), /Member 0.*EX4400-24T/);
  assert.match(errorFor(capture, { ...expected, member0Serial: expected.member1Serial, member1Serial: expected.member0Serial }), /Serial.*member 0/);
  assert.match(errorFor(capture, { ...expected, member0Serial: expected.member0Serial.toLowerCase() }), /Serial.*member 0/);
  assert.match(errorFor(capture, { ...expected, member1Serial: expected.member0Serial }), /serial chassis khác nhau/);
  assert.match(errorFor(capture, { ...expected, model: "QFX5100-24Q-AA" }), /Chọn model/);
});

test("PIC 0 VCP proof requires the current Primary and exactly the selected two reciprocal links", () => {
  const target = { ...expected, model: "QFX5120-32C", vcpPortA: "26", vcpPortB: "31", vcpSpeed: "100G" };
  const text = pic0VcCapture(target.model, [26, 31], 100000);
  assert.deepEqual(readVirtualChassisObservation(text, target),
    { primaryMember: 0, backupMember: 1, uplinkPorts: ["26", "31"], linkSpeedMbps: 100000 });
  assert.deepEqual(readVirtualChassisObservation(text.replace("localre:", "local-re:").replace("fpc1:", "member1:")
    .replace("Configured 6 Up", "Auto-Configured 6 Up"), target),
    { primaryMember: 0, backupMember: 1, uplinkPorts: ["26", "31"], linkSpeedMbps: 100000 });
  assert.match(errorFor(text.replace("Master*", "Master").replace("Backup N", "Backup* N"), target), /Primary/);
  assert.match(errorFor(text.replace("{master:0}\nroot@lab-vc> show virtual-chassis vc-port",
    "{backup:0}\nroot@lab-vc> show virtual-chassis vc-port"), target), /console.*Primary/);
  assert.match(errorFor(text.replace("vcp-255/0/26", "vcp-255/1/26"), target), /neighbor VCP/);
  assert.match(errorFor(text.replace("fpc1:", "fpc0:"), target), /vc-port all-members/);
  assert.match(errorFor(text.replace("0/26 Configured 6", "0/26 Configured 7"), target), /cùng nhóm trunk/);
  assert.match(errorFor(text.replace("Up 100000", "Up 40000"), target), /100G Up/);
  assert.match(errorFor(text.replace("fpc1:", "0/27 Configured -1 Down 100000\nfpc1:"), target), /vc-port all-members/);
  assert.match(errorFor(text.replace("0/26 Configured 6 Up 100000 1 vcp-255/0/26",
    "0/26 Configured 6 Up 100000 1 vcp-255/0/31"), target), /Đấu VCP/);
});

test("EX4400-24X verifies exactly two HGoE links at the selected same speed", () => {
  const target = { ...expected, model: "EX4400-24X" };
  const status = `admin@lab-vc> ${virtualChassisStatusCommand}\n${capture
    .replaceAll("ex4400-24t", "ex4400-24x").replace(/^ +[01] +vcp-255\/1\/[23]\n?/gm, "")}\n{master:0}`;
  const header = ["Interface Type Trunk Status Speed Neighbor", "or PIC / Port ID (mbps) ID Interface"];
  const links = [
    `admin@lab-vc> ${virtualChassisLinksCommand}`, "fpc0:", ...header,
    "1/0 Configured 5 Up 100000 1 vcp-255/1/0", "1/1 Configured 5 Up 100000 1 vcp-255/1/1",
    "fpc1:", ...header,
    "1/0 Configured 7 Up 100000 0 vcp-255/1/0", "1/1 Configured 7 Up 100000 0 vcp-255/1/1", "admin@lab-vc>",
  ].join("\n");
  assert.deepEqual(readVirtualChassisObservation(`${status}\n${links}`, target), { primaryMember: 0, backupMember: 1, linkSpeedMbps: 100000 });
  assert.deepEqual(readVirtualChassisObservation(`${status}\n${links.replaceAll("100000", "40000")}`, { ...target, vcpSpeed: "40G" }),
    { primaryMember: 0, backupMember: 1, linkSpeedMbps: 40000 });
  assert.match(errorFor(status, target), /Dán cả hai lệnh/);
  for (const wrong of [links.replace("100000", "40000"), links.replaceAll("100000", "50000"),
    links.replace("1/1 Configured 5 Up", "1/1 Configured 6 Up"), links.replace("admin@lab-vc>", "admin@other>"),
    links.replace(/1\/1 Configured 5 Up[^\n]+\n/, "")]) {
    assert.ok("error" in readVirtualChassisObservation(`${status}\n${wrong}`, target));
  }
  assert.match(errorFor(`${status}\n${links}`, { ...target, vcpSpeed: "40G" }), /QSFP\+ 40G/);
  assert.match(errorFor(`${status}\n${links}`, { ...target, vcpSpeed: "50G" }), /Tốc độ|tốc độ 40G hoặc 100G/);
  assert.match(errorFor(`${status.replace("1  vcp-255/1/1", "1  vcp-255/1/2")}\n${links}`, target), /ngoài profile/);
  assert.match(errorFor(`${status}\n${links.replace("100000 1 vcp-255/1/0", "100000 1 vcp-255/1/1")}`, target), /VCP 0 ↔ 0/);
});

test("EX4300 reads both 40G links with unplugged QSFP+ cages present in the table", () => {
  const target = { ...expected, model: "EX4300-48P" };
  const status = `admin@lab-vc> ${virtualChassisStatusCommand}\n${capture
    .replaceAll("ex4400-24t", "ex4300-48p").replace(/^ +[01] +vcp-255\/1\/[23]\n?/gm, "")}\n{master:0}`;
  const header = ["Interface Type Trunk Status Speed Neighbor", "or PIC / Port ID (mbps) ID Interface"];
  const links = [
    `admin@lab-vc> ${virtualChassisLinksCommand}`, "fpc0:", ...header,
    "1/0 Configured 5 Up 40000 1 vcp-255/1/0", "1/1 Configured 5 Up 40000 1 vcp-255/1/1",
    "1/2 Configured Absent", "1/3 Configured Absent",
    "fpc1:", ...header,
    "1/0 Configured 6 Up 40000 0 vcp-255/1/0", "1/1 Configured 6 Up 40000 0 vcp-255/1/1",
    "1/2 Configured -1 Down 0", "1/3 Configured Absent", "{master:0}", "admin@lab-vc>",
  ].join("\n");
  assert.deepEqual(readVirtualChassisObservation(`${status}\n${links}`, target), { primaryMember: 0, backupMember: 1 });
  for (const wrong of [links.replace("40000", "10000"),
    links.replace("1/2 Configured Absent", "1/2 Configured 5 Up 40000 1 vcp-255/1/2"),
    links.replace("1/1 Configured 5 Up 40000 1 vcp-255/1/1", "1/1 Configured Absent"),
    links.replace("1/1 Configured 5 Up", "1/1 Configured -1 Up")]) {
    assert.match(errorFor(`${status}\n${wrong}`, target), /Kiểm tra hai VCP QSFP\+ 40G Up/);
  }
  assert.match(errorFor(`${status}\n${links.replace("40000 1 vcp-255/1/0", "40000 1 vcp-255/1/1")}`, target), /VCP 0 ↔ 0/);
});

test("Virtual Chassis requires all four 50G lanes across two physical QSFP28 cables on both members", () => {
  const oneCable = capture.replace(/^ +[01] +vcp-255\/1\/[23]\n?/gm, "");
  assert.match(errorFor(oneCable), /Member 0 thiếu VCP vcp-255\/1\/2, vcp-255\/1\/3/);
  const missingOnMember1 = capture.replace(/^ +0 +vcp-255\/1\/3$/m, "");
  assert.match(errorFor(missingOnMember1), /Member 1 thiếu VCP vcp-255\/1\/3/);
  const selfNeighbor = capture.replace("1  vcp-255/1/2", "0  vcp-255/1/2");
  assert.match(errorFor(selfNeighbor), /member 0 cần kết nối tới member 1/);
  assert.match(errorFor(capture.replace("1  vcp-255/1/3", "1  vcp-255/1/2")), /VCP vcp-255\/1\/2 bị lặp ở member 0/);
});

test("Virtual Chassis accepts exactly two present, homogeneous, preprovisioned members", () => {
  for (const [input, message] of [
    [capture.replace("1 (FPC 1)  Prsnt", "1 (FPC 1)  NotPrsnt"), /Member 1 chưa Prsnt/],
    [capture.replace("1 (FPC 1)", "1 (FPC 2)"), /đúng số FPC/],
    [capture.replace("Backup", "Linecard"), /vai trò Primary hoặc Backup/],
    [capture.replace("Backup", "Primary"), /đúng một Primary và một Backup/],
    [capture.replace(/Preprovisioned Virtual Chassis\n/, ""), /preprovisioned/],
    [capture.replace("Mode: Enabled", "Mode: Mixed"), /đồng nhất/],
    [capture.replace("N      VC", "Y      VC"), /đồng nhất/],
    [`${capture}\n2 (FPC 2) Prsnt LAB000000003 ex4400-24t 0 Linecard N VC`, /đúng member 0 và 1/],
    [`${capture}\n- Unprvsnd LAB000000003 ex4400-24t`, /sai định dạng/],
    [`${capture}\n1 (FPC 1) Prsnt LAB000000002 ex4400-24t 129 Backup N VC`, /Member 1 bị lặp/],
  ] as const) {
    assert.match(errorFor(input), message);
  }
});

test("Virtual Chassis rejects paged, filtered, mismatched or concatenated outputs", () => {
  for (const paste of [
    `root@lab-vc> show virtual-chassis status | match Prsnt\n${capture}`,
    `root@lab-vc> ${virtualChassisStatusCommand}\n${capture}\nroot@other-vc>`,
    `${capture}\n${capture}`,
    `${capture}\nroot@lab-vc> show version\nroot@lab-vc>`,
    `${capture}\n--More--`,
    `${capture}\n[0m`,
    capture.replace(/Member ID  Status[^\n]+\n/, ""),
    `${capture}\n${" ".repeat(virtualChassisObservationMaxLength)}`,
  ]) {
    assert.match(errorFor(paste), /show virtual-chassis status/);
  }
});

test("EX3400 verifies two reciprocal 40G QSFP+ links and binds both commands to one console", () => {
  const first = `admin@lab-vc> ${virtualChassisStatusCommand}\n${capture
    .replaceAll("ex4400-24t", "ex3400-48p").replace(/^ +[01] +vcp-255\/1\/[23]\n?/gm, "")}\n{master:0}`;
  const links = [
    `admin@lab-vc> ${virtualChassisLinksCommand}`, "fpc0:", "---",
    "Interface Type Trunk Status Speed Neighbor", "or ID (mbps) ID Interface", "PIC / Port",
    "1/0 Configured 5 Up 40000 1 vcp-255/1/1", "1/1 Configured 5 Up 40000 1 vcp-255/1/0",
    "fpc1:", "---", "Interface Type Trunk Status Speed Neighbor", "or ID (mbps) ID Interface", "PIC / Port",
    "1/0 Configured 7 Up 40000 0 vcp-255/1/1", "1/1 Configured 7 Up 40000 0 vcp-255/1/0",
    "{master:0}", "admin@lab-vc>",
  ].join("\n");
  const target = { ...expected, model: "EX3400-48P" };
  const pair = `${first}\n${links}`;
  assert.deepEqual(readVirtualChassisObservation(pair, target), { primaryMember: 0, backupMember: 1 });
  assert.deepEqual(readVirtualChassisObservation(pair.replaceAll("or ID (mbps) ID Interface\nPIC / Port",
    "or PIC / Port ID (mbps) ID Interface"), target), { primaryMember: 0, backupMember: 1 });
  assert.match(errorFor(first, target), /Dán cả hai lệnh/);
  for (const rejected of [
    links.replace("admin@lab-vc>", "admin@other-vc>"),
    links.replace("40000", "10000"),
    links.replace("1/1 Configured 7 Up", "1/1 Configured 7 Down"),
    links.replace("1/1 Configured 7 Up", "1/1 Configured 8 Up"),
    links.replaceAll("Configured 7 Up", "Configured -1 Up"),
    links.replace("1/1 Configured 5 Up 40000 1 vcp-255/1/0", "1/1 Configured 5 Up 40000 1 vcp-255/1/1"),
    links.replace("1/0 Configured 5 Up 40000 1", "1/0 Configured 5 Up 40000 0"),
    links.replace("1/0 Configured 5 Up 40000 1 vcp-255/1/1\n", ""),
    links.replace("fpc1:", "fpc2:"),
  ]) assert.ok("error" in readVirtualChassisObservation(`${first}\n${rejected}`, target));
  const extra = first.replace("{master:0}", "0 vcp-255/1/2\n{master:0}");
  assert.match(errorFor(`${extra}\n${links}`, target), /nằm ngoài profile EX3400/);
});

test("EX4100 requires the matched front-panel 25G links from the same console", () => {
  const target = { ...expected, model: "EX4100-48P" };
  const status = `admin@lab-vc> ${virtualChassisStatusCommand}\n${capture
    .replaceAll("ex4400-24t", "ex4100-48p").replace(/^ +[01] +vcp-255\/1\/[23]\n?/gm, "")}\n{master:0}`;
  const header = ["Interface Type Trunk Status Speed Neighbor", "or ID (mbps) ID Interface", "PIC / Port"];
  const links = [
    `admin@lab-vc> ${virtualChassisLinksCommand}`, "fpc0:", ...header,
    "1/0 Configured 5 Up 25000 1 vcp-255/1/0", "1/1 Configured 5 Up 25000 1 vcp-255/1/1",
    "1/2 -1 Down 25000", "1/3 Configured -1 Down 0",
    "fpc1:", ...header,
    "1/0 Configured 7 Up 25000 0 vcp-255/1/0", "1/1 Configured 7 Up 25000 0 vcp-255/1/1",
    "1/2 -1 Down 25000", "1/3 -1 Down 25000",
    "{master:0}", "admin@lab-vc>",
  ].join("\n");
  assert.deepEqual(readVirtualChassisObservation(`${status}\n${links}`, target), { primaryMember: 0, backupMember: 1 });
  assert.match(errorFor(status, target), /Dán cả hai lệnh/);
  for (const badLinks of [
    links.replace("Up 25000", "Up 10000"),
    links.replace("1/1 Configured 5 Up 25000 1 vcp-255/1/1", "1/1 -1 Down 25000"),
    links.replace("1/2 -1 Down 25000", "1/2 Configured 5 Up 25000 1 vcp-255/1/2"),
    links.replace("1/1 Configured 5 Up 25000 1 vcp-255/1/1", "1/1 Configured 5 Up 25000 1 vcp-255/1/0"),
    links.replace("1/2 -1 Down 25000", "1/2 -1 Down 25000\n1/2 -1 Down 0"),
    links.replace("admin@lab-vc>", "admin@other-vc>"),
  ]) assert.ok("error" in readVirtualChassisObservation(`${status}\n${badLinks}`, target));
});

test("EX2300 verifies the selected 10G uplink pair, including unused PIC 1 ports and wrong cabling", () => {
  const target = { ...expected, model: "EX2300-48P", vcpPortA: "1", vcpPortB: "3" };
  const status = `admin@lab-vc> ${virtualChassisStatusCommand}\n${capture
    .replaceAll("ex4400-24t", "ex2300-48p").replace(/^ +[01] +vcp-255\/1\/[12]\n?/gm, "")
    .replaceAll("vcp-255/1/0", "vcp-255/1/1")}\n{master:0}`;
  const header = ["Interface Type Trunk Status Speed Neighbor", "or ID (mbps) ID Interface", "PIC / Port"];
  const links = [
    `admin@lab-vc> ${virtualChassisLinksCommand}`, "fpc0:", ...header,
    "1/0 -1 Down 1000", "1/1 Configured 5 Up 10000 1 vcp-255/1/1", "1/2 -1 Down 1000", "1/3 Configured 5 Up 10000 1 vcp-255/1/3",
    "fpc1:", ...header,
    "1/1 Configured 7 Up 10000 0 vcp-255/1/1", "1/3 Configured 7 Up 10000 0 vcp-255/1/3",
    "{master:0}", "admin@lab-vc>",
  ].join("\n");
  const cli = `${status}\n${links}`;
  assert.deepEqual(readVirtualChassisObservation(cli, target), { primaryMember: 0, backupMember: 1, uplinkPorts: ["1", "3"] });
  assert.match(errorFor(cli, { ...target, vcpPortA: "0" }), /ngoài profile/);
  assert.match(errorFor(cli, { ...target, vcpPortB: "4" }), /hai uplink PIC 1 khác nhau/);
  assert.match(errorFor(`${status}\n${links.replace("1/1 Configured 5 Up 10000 1 vcp-255/1/1", "1/1 Configured 5 Up 10000 1 vcp-255/1/3")}`, target), /VCP 1 ↔ 1 và VCP 3 ↔ 3/);
  for (const wrong of [links.replace("Up 10000", "Up 1000"), links.replace("Configured 5", "Dedicated 5"),
    links.replace("1/3 Configured 7", "1/3 Configured 8"), links.replace("admin@lab-vc>", "admin@other-vc>")]) {
    assert.ok("error" in readVirtualChassisObservation(`${status}\n${wrong}`, target));
  }
  const compact = cli.replace(/1\/[02] -1 Down 1000\n/g, "").replaceAll("ex2300-48p", "ex2300-c-12p")
    .replaceAll("1/1", "1/0").replaceAll("1/3", "1/1");
  assert.deepEqual(readVirtualChassisObservation(compact, { ...expected, model: "EX2300-C-12P" }),
    { primaryMember: 0, backupMember: 1, uplinkPorts: ["0", "1"] });
});

test("EX4000 and EX4100-F require exact 10G PIC 1 peers, including 2/3 on EX4000-8P", () => {
  for (const model of ["EX4000-8P", "EX4000-48T", "EX4100-F-12P"]) {
    const isEightPort = model === "EX4000-8P";
    const ports = isEightPort ? ["2", "3"] : ["0", "1"];
    const target = { ...expected, model };
    const knownName = model.startsWith("EX4000") ? (id: number) => id : () => 255;
    const status = [
      `admin@lab-vc> ${virtualChassisStatusCommand}`, "Preprovisioned Virtual Chassis", "Virtual Chassis ID: 0200.0000.abcd",
      "Virtual Chassis Mode: Enabled", "Mstr Mixed Route Neighbor List", "Member ID Status Serial No Model prio Role Mode Mode ID Interface",
      ...[0, 1].flatMap((id) => [
        `${id} (FPC ${id}) Prsnt ${id === 0 ? target.member0Serial : target.member1Serial} ${model.toLowerCase()} 129 ${id === 0 ? "Master*" : "Backup"} N VC ${1 - id} vcp-${knownName(id)}/1/${ports[0]}`,
        `    ${1 - id} vcp-${knownName(id)}/1/${ports[1]}`,
      ]),
    ].join("\n");
    const links = [
      `admin@lab-vc> ${virtualChassisLinksCommand}`,
      ...[0, 1].flatMap((id) => [
        `fpc${id}:`, "Interface Type Trunk Status Speed Neighbor", "or PIC / Port ID (mbps) ID Interface",
        ...ports.map((port) => `1/${port} Configured 5 Up 10000 ${1 - id} vcp-${knownName(1 - id)}/1/${port}`),
      ]), "admin@lab-vc>",
    ].join("\n");
    const verified = { primaryMember: 0, backupMember: 1, ...(isEightPort ? { uplinkPorts: ports } : {}) };
    assert.deepEqual(readVirtualChassisObservation(`${status}\n${links}`, target), verified);
    assert.deepEqual(readVirtualChassisObservation(`${status}\n${links}`.replace(/vcp-[01]\//g, "vcp-255/"), target), verified);
    if (model.startsWith("EX4000")) {
      const extendedLinks = links.replace(/^1\/([0-3])( Configured 5 Up 10000 )([01]) /gm,
        (_, port, linkState, peer) => `vcp-${1 - Number(peer)}/1/${port}${linkState}${peer} `);
      assert.deepEqual(readVirtualChassisObservation(`${status.replaceAll(" N VC ", " NA VC ")}\n${extendedLinks}`, target), verified);
      assert.ok("error" in readVirtualChassisObservation(`${status}\n${extendedLinks.replace(/^vcp-1\/1\//m, "vcp-0/1/")}`, target));
    }
    assert.ok("error" in readVirtualChassisObservation(`${status}\n${links.replace("10000", "25000")}`, target));
    assert.ok("error" in readVirtualChassisObservation(`${status}\n${links.replace(`Up 10000 1 vcp-${knownName(1)}`, "Up 10000 1 vcp-0")}`, target));
    assert.ok("error" in readVirtualChassisObservation(`${status}\n${links}`.replace(`1/${ports[1]} Configured 5 Up`, `1/${ports[1]} Configured 5 Down`), target));
    const wrongPort = isEightPort ? "0" : "2";
    assert.match(errorFor(`${status}\n${links}`.replace(`/1/${ports[0]}`, `/1/${wrongPort}`), target), /ngoài profile/);
  }
});
