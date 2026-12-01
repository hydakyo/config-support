import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDevice } from "../src/deviceIdentity.ts";
import { parseCiscoIdentity } from "../src/identityCisco.ts";

function versionCapture(model: string, version = "9.24(10)") {
  return [
    "lab-asa# show version",
    `Cisco Adaptive Security Appliance Software Version ${version}`,
    "SSP Operating System Version 2.18(10)",
    "Device Manager Version 7.24(10)",
    'Config file at boot was "startup-config"',
    `Hardware:   ${model}, 14208 MB RAM, CPU Atom C3000 series 2000 MHz`,
    "Serial Number: REDACTED",
    "lab-asa#",
  ].join("\n");
}

test("Cisco ASA show version identifies the Firepower hardware and exact release", () => {
  for (const model of ["FPR-1010", "FPR-1120", "FPR-1140", "FPR-1150"]) {
    const output = versionCapture(model);
    const identity = { os: "Cisco ASA", model, version: "9.24(10)" };
    assert.deepEqual(parseCiscoIdentity(output), { identity });
    assert.deepEqual(parseCiscoIdentity(output.split("\n").slice(1, -1).join("\n")), { identity });

    const result = detectDevice(output);
    assert.ok("identity" in result);
    assert.deepEqual(result.identity, identity);
    assert.deepEqual(result.matches.map(({ model, version, build }) => ({ model, version, build })),
      [{ model, version: "9.24(10)", build: "" }]);
    assert.doesNotMatch(JSON.stringify(result), /REDACTED|lab-asa/);
  }
});

test("Cisco ASA interim releases and unlisted models do not fall back to supported profiles", () => {
  for (const [model, version] of [["FPR-1120", "9.24(10)1"], ["FPR-1120", "9.24(1.155)"], ["FPR-1010E", "9.24(10)"]]) {
    const result = detectDevice(versionCapture(model, version));
    assert.ok("identity" in result);
    assert.deepEqual(result.identity, { os: "Cisco ASA", model, version });
    assert.deepEqual(result.matches, []);
  }
});

test("Cisco ASA rejects FTD diagnostic output, mixed sources, filters and malformed fields", () => {
  const output = versionCapture("FPR-1120");
  const ftd = "Model : Cisco Firepower 1120 Threat Defense (75) Version 10.0.0 (Build 21)";
  for (const [capture, error] of [
    [output.replace("Device Manager Version 7.24(10)", ftd), /Threat Defense/],
    [output.replace("Device Manager Version 7.24(10)\n", ""), /Device Manager Version/],
    [ftd, /Threat Defense/],
    [`${output}\n${versionCapture("FPR-1150")}`, /nhiều thiết bị/],
    [output.replace(/lab-asa#$/, "other#"), /nhiều thiết bị/],
    [output + "\nCisco Nexus Operating System (NX-OS) Software", /nhiều thiết bị/],
    [output.replace("show version", "show version | include Hardware"), /Bỏ tham số lọc/],
    [output.replace("show version", "show inventory"), /các lệnh khác/],
    [output.replace("9.24(10)", "9.24(10)???"), /Software Version/],
    [output.replace("Hardware:", "lab-asa#\nHardware:"), /Hardware/],
  ] as const) {
    const result = detectDevice(capture);
    assert.ok("error" in result, capture);
    assert.match(result.error, error);
  }
});
