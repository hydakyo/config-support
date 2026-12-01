import assert from "node:assert/strict";
import test from "node:test";
import {
  catalyst1300Commands, catalyst1300ObservationMaxLength, readCatalyst1300Observation,
} from "../src/catalyst1300Observation.ts";

const target = { model: "C1300-24P-4X", version: "4.1.9.94", hostname: "lab-c1300" };
const host = "switch00a001";
const unit1Mac = "02:00:00:00:a0:01";
const unit2Mac = "02:00:00:00:a0:02";

// Synthetic data following the Cisco Stack Commands and System Management Commands tables.
function capture(options: { hostname?: string; wrapped?: boolean; crossed?: boolean; topology?: string; active?: number } = {}) {
  const { hostname = host, wrapped = false, crossed = false, topology = "Ring", active = 1 } = options;
  const link3 = crossed ? "te4" : "te3";
  const link4 = crossed ? "te3" : "te4";
  const byUnit = (unit: number) => `${active === unit ? "active" : "standby"} gi te`;
  return [
    `${hostname}# ${catalyst1300Commands[0]}`, `Topology is ${topology}`,
    ...(wrapped ? ["Unit Id MAC Address Role Network Uplink", "   Port Port", "   Type Type"]
      : ["Units stack mode: Hybrid", "Unit Id MAC Address Role Network Port Type Uplink Port Type"]),
    "------- ------------------- ---------- ------- ------",
    `1  ${unit1Mac}    ${byUnit(1)}`, `2  ${unit2Mac}    ${byUnit(2)}`,
    "",
    `${hostname}#${catalyst1300Commands[1]}`,
    ...(wrapped ? [`Topology is ${topology}`, "Unit Id Link Status Speed Neighbor Neighbor Neighbor", "Unit Id Link Mac Address"]
      : ["Unit Id Link Status Speed Neighbor Unit Id Neighbor Link Neighbor Mac Address"]),
    "------- ------- ------ ----- -------- -------- -------------------",
    `1 te3 Active 10G 2 ${link3} ${unit2Mac}`,
    `1 te4 Active 10G 2 ${link4} ${unit2Mac}`,
    `2 te3 Active 10G 1 ${link3} ${unit1Mac}`,
    `2 te4 Active 10G 1 ${link4} ${unit1Mac}`,
    ...(wrapped ? [] : [`Topology is ${topology}`]),
    "",
    `${hostname}# ${catalyst1300Commands[2]}`,
    `System Description: ${target.model}`,
    "System Up Time (days,hour:min:sec):   03,02:27:46",
    "System Contact:",
    `System Name: ${hostname}`,
    "System Location:",
    `System MAC Address: ${active === 1 ? unit1Mac : unit2Mac}`,
    "Unit        Type",
    "---- -----------------",
    `1          ${target.model}`,
    `2          ${target.model}`,
    "Unit Fans Status",
    "---- -----------",
    "1       OK",
    "2       OK",
    "",
    `${hostname}# ${catalyst1300Commands[3]}`,
    `Active-image version: ${target.version}`,
    "In-active-image version: 4.1.7.26",
    "Kernel version: Linux 4.x",
    "Unit 1 Bootloader version: U-Boot 2013.01",
    `${hostname}# ${catalyst1300Commands[4]}`,
    `Active-image version: ${target.version}`,
    "In-active-image version: 4.1.7.26",
    "Kernel version: Linux 4.x",
    "Unit 2 Bootloader version: U-Boot 2013.01",
    `${hostname}#`,
  ].join("\r\n");
}

function reject(text: string, reason: RegExp) {
  const result = readCatalyst1300Observation(text, target);
  assert.ok("error" in result);
  assert.match(result.error, reason);
}

test("Catalyst 1300X requires two reciprocal 25G links on the exact supported firmware", () => {
  const x = { ...target, model: "C1300X-24P-4X", version: "4.10.3.26" };
  const captureX = capture().replaceAll(target.model, x.model).replaceAll(target.version, x.version);
  const wrongSpeed = readCatalyst1300Observation(captureX, x);
  assert.ok("error" in wrongSpeed && /Active ở 25G/.test(wrongSpeed.error));
  const verified = readCatalyst1300Observation(captureX.replaceAll("10G", "25G"), x);
  assert.deepEqual(verified, { model: x.model, version: x.version, hostname: host, activeMember: 1, standbyMember: 2 });
  assert.ok("error" in readCatalyst1300Observation(captureX.replaceAll("10G", "25G"), { ...x, version: target.version }));
});

test("Catalyst 1300 verifies same-SKU units and reciprocal 10G links without retaining MACs", () => {
  assert.deepEqual(readCatalyst1300Observation(capture(), target), {
    model: target.model, version: target.version, hostname: host, activeMember: 1, standbyMember: 2,
  });
  assert.deepEqual(readCatalyst1300Observation(capture({
    hostname: "LAB-C1300", wrapped: true, crossed: true, topology: "Chain", active: 2,
  }), target), {
    model: target.model, version: target.version, hostname: target.hostname, activeMember: 2, standbyMember: 1,
  });
});

test("Catalyst 1300 refuses CLI evidence with missing, reordered or mixed console prompts", () => {
  const text = capture();
  reject(text.replace(`${host}# ${catalyst1300Commands[3]}`, `${host}> ${catalyst1300Commands[3]}`), /cùng một console/);
  reject(text.replace(`${host}# ${catalyst1300Commands[3]}`, `switch00a002# ${catalyst1300Commands[3]}`), /cùng một console/);
  reject(text.replace(catalyst1300Commands[3], catalyst1300Commands[4]), /theo thứ tự/);
  reject(text.replace(catalyst1300Commands[3], `${catalyst1300Commands[3]} | include version`), /Bỏ lọc/);
  reject(text.replace("Kernel version: Linux 4.x", "--More--"), /tắt phân trang/);
  reject(text.replace("Kernel version: Linux 4.x", "% Unrecognized command"), /cùng một console/);
  reject(text.replace("System Contact:", "show inventory"), /cùng một console/);
  reject(capture({ hostname: "other-lab" }), /hostname lab-c1300/);
  reject("x".repeat(catalyst1300ObservationMaxLength + 1), /dài hơn/);
});

test("Catalyst 1300 needs two distinct members in Active and Standby roles", () => {
  const text = capture();
  reject(text.replace("standby gi te", "active gi te"), /một unit Active và một unit Standby/);
  reject(text.replace(`2  ${unit2Mac}`, `3  ${unit2Mac}`), /đúng hai unit 1 và 2/);
  reject(text.replace(`2  ${unit2Mac}`, `2  ${unit1Mac}`), /đúng hai unit 1 và 2/);
  reject(text.replace(`2  ${unit2Mac}`, "2  03:00:00:00:a0:02"), /đúng hai unit 1 và 2/);
});

test("Catalyst 1300 refuses inactive or slower links and conflicting endpoint directions", () => {
  const text = capture();
  reject(text.replace(`2 te4 Active 10G 1 te4 ${unit1Mac}`, "2 te4 Down NA NA NA NA"), /te4 của unit 2 cần Active ở 10G/);
  reject(text.replace("2 te4 Active 10G", "2 te4 Active 1G"), /te4 của unit 2 cần Active ở 10G/);
  reject(text.replace("2 te4 Active 10G", "2 te2 Active 10G"), /bốn đầu cáp te3\/te4/);
  reject(text.replace(`2 te4 Active 10G 1 te4 ${unit1Mac}`, `2 te4 Active 10G 1 te3 ${unit1Mac}`), /khớp chiều đi và chiều về/);
  reject(text.replace(`2 te4 Active 10G 1 te4 ${unit1Mac}`, `2 te4 Active 10G 1 te4 ${unit2Mac}`), /MAC đầu đối diện/);
  reject(text.replace(`1 te3 Active 10G 2 te3 ${unit2Mac}`, `1 te3 Active 10G 1 te3 ${unit1Mac}`), /MAC đầu đối diện/);
  reject(text.replace(`${unit1Mac}\r\nTopology is Ring`, `${unit1Mac}\r\nTopology is Chain`), /Topology.*cần khớp/);
});

test("Catalyst 1300 verifies both units have the selected model and running version", () => {
  const text = capture();
  reject(text.replace(`2          ${target.model}`, "2          C1300-24T-4X"), /Unit 2.*đúng model/);
  reject(text.replace(`2          ${target.model}`, `1          ${target.model}`), /đúng hai dòng/);
  reject(text.replace(`2          ${target.model}`, `2          ${target.model}\r\n3          ${target.model}`), /đúng hai dòng/);
  reject(text.replace(`${catalyst1300Commands[4]}\r\nActive-image version: ${target.version}`, `${catalyst1300Commands[4]}\r\nActive-image version: 4.1.7.26`),
    /Unit 2 cần chạy firmware/);
  reject(text.replace(`${catalyst1300Commands[3]}\r\nActive-image version: ${target.version}`, `${catalyst1300Commands[3]}\r\nActive-image version: 4.1.7.26`),
    /Unit 1 cần chạy firmware/);
  reject(text.replace("Unit 2 Bootloader version:", "Unit 1 Bootloader version:"), /mục Active-image version cho unit 2/);
  reject(text.replace("Unit 2 Bootloader version:", "Unit ID: 1\r\nUnit 2 Bootloader version:"), /mục Active-image version cho unit 2/);
  reject(text.replace("Kernel version: Linux 4.x", "Active-image version: 4.1.9.94"), /mục Active-image version cho unit 1/);
});

test("Catalyst 1300 refuses a different image scheduled for the next reboot", () => {
  const text = capture();
  reject(text.replace("In-active-image version: 4.1.7.26", "In-active-image version: 4.1.7.26 (active after reboot)"),
    /Unit 1 đang chọn image khác/);
  assert.ok(!("error" in readCatalyst1300Observation(text.replace(
    "In-active-image version: 4.1.7.26", "In-active-image version: 4.1.9.94 (active after reboot)",
  ), target)));
});
