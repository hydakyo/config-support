import assert from "node:assert/strict";
import { test } from "node:test";
import { readVsfChainProtection, readVsfObservation, readVsfProtection, vsfChainProtectionCommands, vsfObservationMaxLength, vsfStatusCommand } from "../src/vsfObservation.ts";

const expected = { model: "JL668A", version: "10.16.1060" };

// Synthetic two-member capture using the AOS-CX 10.16 guide's show vsf detail layout.
// The guide's 6300 sample shows a chain. These Up peer rows model the documented two-member ring.
const capture = `VSF Stack
MAC Address                  : 02:00:00:00:00:10
Egress Shape                 : Enabled
Egress Shape Rate            : Not Applied
Secondary                    : 2
Topology                     : Ring
Status                       : No Split
Uptime                       : 0d 1h 20m
Split Detection Method       : None
Software Version             : FL.10.16.1060
Force Autojoin               : Disabled
Autojoin Eligibility Status  : Not Eligible
Autojoin Ineligibility Reason: Configuration changes detected
Name                         : lab-vsf
Contact                      :
Location                     :

Member ID                    : 1
MAC Address                  : 02:00:00:00:00:11
Type                         : JL668A
Model                        : Aruba CX 6300F 24G 4SFP56 Switch
Status                       : Conductor
ROM Version                  : FL.01.01.0000
Serial Number                : LAB00TEST01
Uptime                       : 0d 1h 20m
CPU Utilization              : 2%
Memory Utilization           : 10%
VSF link 1                   : Up, connected to peer member 2, link 1
VSF link 2                   : Up, connected to peer member 2, link 2

Member ID                    : 2
MAC Address                  : 02:00:00:00:00:12
Type                         : JL668A
Model                        : Aruba CX 6300F 24G 4SFP56 Switch
Status                       : Standby
ROM Version                  : FL.01.01.0000
Serial Number                : LAB00TEST02
Uptime                       : 0d 1h 18m
CPU Utilization              : 1%
Memory Utilization           : 11%
VSF link 1                   : Up, connected to peer member 1, link 1
VSF link 2                   : Up, connected to peer member 1, link 2`;

function errorFor(text: string, target: Parameters<typeof readVsfObservation>[1] = expected): string {
  const result = readVsfObservation(text, target);
  assert.ok("error" in result);
  assert.doesNotMatch(result.error, /lab00test|02:00:00:/i);
  return result.error;
}

test("VSF reads both logical paths and exact SKU and software on offered pairs", () => {
  for (const [model, prefix] of [
    ["JL724A", "ML"], ["JL725A", "ML"], ["JL726A", "ML"], ["JL727A", "ML"],
    ["JL725B", "ML"], ["JL727B", "ML"], ["JL728A", "ML"], ["JL728B", "ML"], ["R8Q68A", "ML"], ["R8Q70A", "ML"],
    ["JL668A", "FL"], ["JL666A", "FL"], ["JL667A", "FL"], ["JL665A", "FL"],
    ["JL658A", "FL"], ["JL659A", "FL"], ["JL660A", "FL"], ["JL661A", "FL"],
    ["JL662A", "FL"], ["JL663A", "FL"], ["JL664A", "FL"], ["JL762A", "FL"],
  ]) {
    const rolesOnly = { conductor: 1, standby: 2, splitDetection: "none" };
    const sample = capture.replaceAll("JL668A", model).replace("FL.10.16.1060", `${prefix}.10.16.1060`);
    const formatted = prefix === "ML" ? sample.replace(/^Egress Shape.*\n|^Uptime +: 0d 1h 20m\n/gm, "").replace(/^Location *:$/m, "Location") : sample;
    const target = { ...expected, model };
    const command = `lab-vsf(config)# ${vsfStatusCommand}\n${formatted}\n\nlab-vsf(config)#`;
    assert.deepEqual(readVsfObservation(formatted, target), rolesOnly);
    assert.deepEqual(readVsfObservation(command.replaceAll("\n", "\r\n"), target), { ...rolesOnly, consoleHost: "lab-vsf" });
    const wrongPrefix = prefix === "ML" ? "FL" : "ML";
    assert.match(errorFor(formatted.replace(`${prefix}.10.16.1060`, `${wrongPrefix}.10.16.1060`), target), /Software Version/);
  }
});

test("VSF protection verifies the same serials, the four physical endpoints and MGMT Up", () => {
  const prompt = "lab-vsf#";
  const detail = `${prompt} show vsf detail\n${capture}`;
  const initial = readVsfObservation(`${detail}\n${prompt}`, expected, true);
  assert.ok(!("error" in initial));
  const header = ["     Link      Peer    Peer", "Link State     Member  Link   Interfaces", "---- --------- ------- ------ ----------------"];
  const group = [
    detail.replace(/Method\s*:\s*None/, "Method : mgmt"),
    `${prompt} show vsf link`, "VSF Member 1", ...header, "1 up 2 1 1/1/26", "2 up 2 2 1/1/25",
    "VSF Member 2", ...header, "1 up 1 1 2/1/25", "2 up 1 2 2/1/26",
    `${prompt} show vsf split-detection status`, "Split Detection Method : mgmt", "Split Detection Operational Status : Up", prompt,
  ].join("\n");
  const checked = { ...initial, splitDetection: "mgmt" };
  assert.deepEqual(readVsfProtection(group, expected, initial), checked);
  assert.deepEqual(readVsfProtection(group.replaceAll("lab-vsf#", "LAB-VSF(config)#").replaceAll("\n", "\r\n"), expected, initial), checked);
  assert.deepEqual(readVsfProtection(group.replace(`${prompt} show vsf split`, `${prompt}\n${prompt} show vsf split`), expected, initial), checked);
  const cases = [
    [group.replace(initial.memberSerials![1], "ANOTHER00001"), /Serial của hai member khác/],
    [group.replace("2/1/25", "2/1/27"), /bảng đấu dây/],
    [group.replace("1 up 1 1 2/1/25", "1 up 1 2 2/1/25"), /bảng đấu dây/],
    [group.replace("2 up 2 2 1/1/25", "2 down 2 2 1/1/25"), /hai link VSF Up/],
    [group.replace(`${prompt} show vsf split`, "other# show vsf split"), /console khác/],
    [group.replace("Status : Up", "Status : Down"), /Status cần Up/],
    [group.slice(group.indexOf(`${prompt} show vsf link`)), /Dán đủ ba lệnh/],
  ] as const;
  for (const [text, pattern] of cases) {
    const result = readVsfProtection(text, expected, initial);
    assert.ok("error" in result);
    assert.match(result.error, pattern);
  }
});

test("VSF allows role reversal and distinguishes configured management split detection", () => {
  const switched = capture.replace(/: (Conductor|Standby)$/gm, (_, role: string) =>
    role === "Conductor" ? ": Standby" : ": Conductor");
  const sample = switched.replace("Method       : None", "Method       : mgmt");
  assert.deepEqual(readVsfObservation(sample, expected), { conductor: 2, standby: 1, splitDetection: "mgmt" });
  assert.match(errorFor(sample.replace("Method       : mgmt", "Method       : vlan")), /Split Detection Method/);
});

test("VSF checks optional serial bindings independently and keeps identifiers out of result", () => {
  const verified = { conductor: 1, standby: 2, splitDetection: "none" };
  assert.deepEqual(readVsfObservation(capture, { ...expected, member1Serial: " LAB00TEST01 " }), verified);
  assert.deepEqual(readVsfObservation(capture, { ...expected, member2Serial: "LAB00TEST02" }), verified);
  assert.match(errorFor(capture, { ...expected, member2Serial: "LAB00TEST01" }), /member 2.*chưa khớp/);
  assert.match(errorFor(capture, { ...expected, member1Serial: "lab00test01" }), /member 1.*chưa khớp/);
  assert.match(errorFor(capture.replace("LAB00TEST02", "LAB00TEST01")), /serial và địa chỉ MAC khác nhau/);
  assert.match(errorFor(capture.replace("02:00:00:00:00:12", "02:00:00:00:00:11")), /serial và địa chỉ MAC khác nhau/);
  assert.match(errorFor(capture.replace("02:00:00:00:00:12", "ff:ff:ff:ff:ff:ff")), /MAC hợp lệ của member 2/);
  assert.match(errorFor(capture.replace("LAB00TEST02", "N/A")), /serial.*member 2/);
  assert.match(errorFor(capture.replace("LAB00TEST02", "UNKNOWN")), /serial.*member 2/);
  assert.match(errorFor(capture, { ...expected, member1Serial: "LAB00TEST01", member2Serial: "lab00test01" }), /serial hợp lệ và khác nhau/);
});

test("VSF distinguishes reciprocal crossed links from a partial or inconsistent ring", () => {
  const cross = capture.replace(/peer member ([12]), link ([12])/g, (_, member: string, link: string) =>
    `peer member ${member}, link ${3 - Number(link)}`);
  assert.deepEqual(readVsfObservation(cross, expected), { conductor: 1, standby: 2, splitDetection: "none" });
  assert.match(errorFor(capture.replace("member 2, link 1", "member 1, link 1")), /link 1 của member 1/);
  assert.match(errorFor(capture.replace("member 2, link 2", "member 2, link 1")), /cùng trỏ đến một link/);
  assert.match(errorFor(capture.replace(/peer member 1, link ([12])/g, (_, link: string) =>
    `peer member 1, link ${3 - Number(link)}`)), /link hai đầu chưa khớp/);
  assert.match(errorFor(capture.replace("Up, connected to peer member 2, link 2", "Down")), /link 2 của member 1/);
});

test("VSF rejects incomplete, split, asymmetric, wrong-SKU and wrong-release output", () => {
  for (const [sample, error] of [
    [capture.replace("FL.10.16.1060", "FL.10.16.1060G"), /Software Version/],
    [capture.replace("FL.10.16.1060", "ML.10.16.1060"), /Software Version/],
    [capture.replace("Type                         : JL668A", "Type                         : JL667A"), /SKU JL668A/],
    [capture.replace(": Ring", ": Chain"), /Topology Ring/],
    [capture.replace(": No Split", ": Active Fragment"), /Status No Split/],
    [capture.replace("Secondary                    : 2", "Secondary                    : 1"), /Secondary 2/],
    [capture.replace("Standby", "Member"), /cần ở trạng thái Conductor hoặc Standby/],
    [capture.replace("Standby", "Conductor"), /đúng một Conductor và một Standby/],
    [capture.slice(0, capture.indexOf("Member ID                    : 2")), /đủ member 1 và member 2/],
    [`${capture}\nMember ID : 3`, /đúng member 1 và member 2/],
    [`${capture}\nMember ID : 2`, /Member 2 xuất hiện nhiều lần/],
  ] as const) {
    assert.match(errorFor(sample), error);
  }
  assert.match(errorFor(capture, { ...expected, model: "JL666A" }), /chưa đúng SKU JL666A/);
  assert.match(errorFor(capture, { ...expected, model: "JL624A" }), /Chọn hai switch cùng SKU/);
  assert.match(errorFor(capture, { ...expected, version: "10.16.1000" }), /Chọn hai switch cùng SKU/);
});

test("VSF rejects paged, filtered, mixed, duplicated-field and unrelated output", () => {
  for (const sample of [
    `lab-vsf# ${vsfStatusCommand} | include Ring\n${capture}`,
    `lab-vsf# ${vsfStatusCommand}\n${capture}\nother#`,
    `${capture}\n\n${capture}`,
    `${capture}\n--More--`,
    `${capture}\nSoftware Version : FL.10.16.1060`,
    `${capture}\nVSF link 1 : Up, connected to peer member 1, link 1`,
    `${capture}\nOops : unexpected`,
    `${capture}\n\u001b[0m`,
    `${capture}\n${" ".repeat(vsfObservationMaxLength)}`,
  ]) {
    assert.match(errorFor(sample), /show vsf detail/);
  }
});

function chainCapture(model: string, speed?: string) {
  return capture.replaceAll("JL668A", model).replace("Aruba CX 6300F", "Aruba CX 6100")
    .replace(/^Egress Shape.*\n/gm, "").replace("Topology                     : Ring", "Topology : Chain")
    .replace("FL.10.16.1060", `PL.10.16.1060${speed ? `\nOperational Port Speed : ${speed}` : ""}`)
    .replace(/^VSF link 2.*:.*$/gm, "VSF link 2 : Down");
}

test("CX 6100 chain summary requires an exact SKU, PL firmware, and a reciprocal Link 1", () => {
  for (const [model, speed] of [
    ["JL679A", "1G"], ["JL678A", "10G"], ["JL677A", "10G"], ["JL675A", "10G"], ["JL676A", "10G"], ["R9Y04A", "10G"],
  ]) {
    const target = { ...expected, model };
    const sample = chainCapture(model, speed);
    const roles = { conductor: 1, standby: 2, splitDetection: "none", topology: "chain" };
    assert.deepEqual(readVsfObservation(sample, target), roles);
    assert.deepEqual(readVsfObservation(chainCapture(model).replaceAll("VSF link 2 : Down", "VSF link 2 :"), target), roles);
    assert.match(errorFor(sample.replace("Topology : Chain", "Topology : Ring"), target), /Topology Chain/);
    assert.match(errorFor(sample.replace("member 2, link 1", "member 2, link 2"), target), /link 1 của member 1/);
    assert.match(errorFor(sample.replace("VSF link 2 : Down", "VSF link 2 : Up, connected to peer member 2, link 2"), target), /link 2 để trống hoặc Down/);
    assert.match(errorFor(sample.replace("PL.10.16.1060", "FL.10.16.1060"), target), /Software Version/);
    assert.match(errorFor(sample.replace(`Speed : ${speed}`, `Speed : ${speed === "1G" ? "10G" : "1G"}`), target), /Operational Port Speed/);
    assert.deepEqual(readVsfObservation(sample.replace("Method       : None", "Method : vlan\nSplit Detection VLAN : 207"), target),
      { ...roles, splitDetection: "vlan", madVlan: "207" });
    assert.match(errorFor(sample.replace("Method       : None", "Method : mgmt"), target), /Split Detection Method/);
  }
});

test("CX 6100 verifies four reciprocal bundled ports, same console and serials, and exact MAD Up", () => {
  const target = { ...expected, model: "JL678A" };
  const prompt = "chain#";
  const summary = chainCapture(target.model, "10G");
  const initial = readVsfObservation(`${prompt} show vsf detail\n${summary}\n${prompt}`, target, true);
  assert.ok(!("error" in initial));
  const mad = { vlan: "207", ports: ["1/1/5", "2/1/8"] as const };
  const headings = ["Port State Status Code Peer Interface Peer System MAC Peer Product Type", "------- ------ ----------- -------------- ----------------- -----------"];
  const group = [
    `${prompt} ${vsfChainProtectionCommands[0]}`, summary.replace("Method       : None", "Method : vlan\nSplit Detection VLAN : 207"),
    `${prompt} ${vsfChainProtectionCommands[1]}`,
    "VSF Member: 1", "Link 1", "Description: link 1 connected to member 2", ...headings,
    "1/1/25 up S 2/1/26 02:00:00:00:00:12 JL678A", "1/1/26 up S 2/1/25 02:00:00:00:00:12 JL678A",
    "VSF Member: 2", "Link 1", ...headings,
    "2/1/25 up S 1/1/26 02:00:00:00:00:11 JL678A", "2/1/26 up S 1/1/25 02:00:00:00:00:11 JL678A",
    "Flag abbreviation:", "S - Success", "PSM - Peer with inconsistent speed",
    `${prompt} ${vsfChainProtectionCommands[2]}`, "Split Detection Method : vlan", "Split Detection VLAN : 207",
    "Split Detection VLAN Interfaces : 1/1/5, 2/1/8", "Split Detection Operational status : Up", prompt,
  ].join("\n");
  const verified = { ...initial, splitDetection: "vlan", madVlan: mad.vlan, madPorts: mad.ports };
  assert.deepEqual(readVsfChainProtection(group, target, initial, mad), verified);
  assert.deepEqual(readVsfChainProtection(group.replace("1/1/5, 2/1/8", "2/1/8, 1/1/5").replaceAll("\n", "\r\n"), target, initial, mad), verified);
  assert.deepEqual(readVsfChainProtection(group.replace("Split Detection VLAN : 207\n", ""), target, initial, mad), verified);
  assert.match((readVsfProtection(group, target, initial) as { error: string }).error, /đúng profile/);
  const cases = [
    [group.replace("LAB00TEST02", "NOTSAME02"), /Serial của hai member khác/],
    [group.replace(`${prompt} show vsf link detail`, "other# show vsf link detail"), /console khác/],
    [group.replace("1/1/25 up S 2/1/26", "1/1/25 error PSM 2/1/26"), /Status Code S/],
    [group.replace("1/1/25 up S 2/1/26", "1/1/25 up S 2/1/27"), /bảng đấu dây/],
    [group.replace(/^2\/1\/26 up S.*\n/m, ""), /bảng đấu dây|đầy đủ/],
    [group.replace("VSF Member: 2\nLink 1", "VSF Member: 2\nLink 2"), /đúng VSF Link 1/],
    [group.replace("Flag abbreviation:", "1/1/27 up S 2/1/28 02:00:00:00:00:12 JL678A\nFlag abbreviation:"), /Status Code S/],
    [group.replaceAll("Split Detection VLAN : 207", "Split Detection VLAN : 208"), /Split Detection VLAN chưa khớp/],
    [group.replace("1/1/5, 2/1/8", "1/1/5, 2/1/9"), /Cổng split detection chưa khớp/],
    [group.replace("1/1/5, 2/1/8", "1/1/5, 1/1/5"), /Cổng split detection chưa khớp/],
    [group.replace("status : Up", "status : Down (VLAN not configured)"), /Status cần Up/],
  ] as const;
  for (const [text, pattern] of cases) {
    const result = readVsfChainProtection(text, target, initial, mad);
    assert.ok("error" in result);
    assert.match(result.error, pattern);
  }
  const reserved = readVsfChainProtection(group, target, initial, { ...mad, ports: ["1/1/25", "2/1/8"] });
  assert.ok("error" in reserved);
  assert.match(reserved.error, /ngoài các cổng VSF/);
});
