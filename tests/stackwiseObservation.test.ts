import assert from "node:assert/strict";
import test from "node:test";
import { readStackwiseObservation, stackwiseObservationMaxLength } from "../src/stackwiseObservation.ts";

// IOS XE 17.18 show switch detail table layout, with synthetic two-member data.
const capture = `Switch/Stack Mac Address : 0200.0000.0001 - Local Mac Address
Mac persistency wait time: Indefinite
                                               H/W   Current
Switch#   Role    Mac Address     Priority Version  State
-------------------------------------------------------------------
*1       Active   0200.0000.0001     15     V03     Ready
 2       Standby  0200.0000.0002     1      P1A     Ready

         Stack Port Status             Neighbors
Switch#  Port 1     Port 2           Port 1   Port 2
--------------------------------------------------------
  1         OK         OK               2        2
  2         OK         OK               1        1`;

function errorFor(paste: string): string {
  const result = readStackwiseObservation(paste);
  assert.ok("error" in result);
  return result.error;
}

test("StackWise reads a two-member ring and returns only observed member roles", () => {
  for (const paste of [capture, `SW-Stack.lab#show switch detail\n${capture}\nSW-Stack.lab#`, capture.replace("P1A", "PP")]) {
    assert.deepEqual(readStackwiseObservation(paste), { activeMember: 1, standbyMember: 2 });
  }
});

test("StackWise supports member 2 as Active and an omitted H/W version", () => {
  const switchover = capture
    .replace(/\*1[^\n]+\n 2[^\n]+/, " 1\tStandby\t0200.0000.0001   15         Ready\n* 2   Active  0200.0000.0002  1   P1A  Ready")
    .replace("Indefinite", "7 mins")
    .replaceAll("\n", "\r\n");
  assert.deepEqual(readStackwiseObservation(`show switch detail\r\n\r\n${switchover}\r\nSW-Stack#\r\n`), {
    activeMember: 2, standbyMember: 1,
  });
});

test("StackWise pinpoints the affected port when the ring is open or the neighbor is wrong", () => {
  const halfRing = capture.replace("1         OK         OK               2        2", "1         OK         DOWN             2        None");
  assert.match(errorFor(halfRing), /1\/2.*neighbor 2/);
  const selfNeighbor = capture.replace("2         OK         OK               1        1", "2         OK         OK               2        1");
  assert.match(errorFor(selfNeighbor), /2\/1.*neighbor 1/);
  const absent = capture.replace("2         OK         OK               1        1", "2         Absent     OK               None     1");
  assert.match(errorFor(absent), /2\/1.*neighbor 1/);
});

test("StackWise requires genuine Ready observations and exactly one Active and one Standby", () => {
  const versionMismatch = capture.replace("P1A     Ready", "P1A     V-Mismatch");
  assert.match(errorFor(versionMismatch), /Member 2 chưa Ready/);
  const provisioned = capture.replace("Standby  0200.0000.0002     1      P1A     Ready", "Member   0000.0000.0000     0              Provisioned");
  assert.match(errorFor(provisioned), /Member 2 chưa Ready/);
  assert.match(errorFor(capture.replace("Standby ", "Active  ")), /member 2.*Active.*Standby/);
  assert.match(errorFor(capture.replace("0200.0000.0002", "0200.0000.0001")), /MAC.*member 2/);
  assert.match(errorFor(capture.replace("0200.0000.0002", "0000.0000.0000")), /MAC.*member 2/);
});

test("StackWise requires exactly members 1 and 2 once in each table", () => {
  const [memberTwo, memberTwoPorts] = capture.split("\n").filter((line) => /^ +2 +/.test(line));
  assert.match(errorFor(capture.replace(memberTwo, `${memberTwo}\n${memberTwo.replace(/^ 2/, " 3")}`)), /Bảng member.*hai member mang số 1 và 2/);
  assert.match(errorFor(capture.replace(memberTwo, "")), /Thiếu member 2 trong bảng member/);
  assert.match(errorFor(capture.replace(memberTwoPorts, "")), /Thiếu member 2 trong bảng cổng StackWise/);
  assert.match(errorFor(`${capture}\n${memberTwoPorts}`), /Member 2 xuất hiện nhiều lần/);
  assert.match(errorFor(capture.replace(memberTwo, `${memberTwo}\n${memberTwo}`)), /Member 2 xuất hiện nhiều lần/);
});

test("StackWise refuses filtered, mixed, paged, and partial console output", () => {
  for (const paste of [
    `Stack#show switch detail | include Ready\n${capture}`,
    `Stack#show switch detail 1\n${capture}`,
    `Stack#show switch detail\n${capture}\nOther-Stack#`,
    `Stack#show switch detail\n${capture}\nStack#show version\nStack#`,
    `${capture}\n${capture}`,
    `${capture}\n% Invalid input detected at '^' marker.`,
    `${capture}\n--More--`,
    `\u001b[0m${capture}`,
    capture.replace(/\n +Stack Port Status[\s\S]+/, ""),
    `${capture}\n${" ".repeat(stackwiseObservationMaxLength)}`,
  ]) {
    assert.match(errorFor(paste), /show switch detail/);
  }
});
