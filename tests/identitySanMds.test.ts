import assert from "node:assert/strict";
import test from "node:test";
import { detectDevice } from "../src/deviceIdentity.ts";

function capture(model: string, image: string, version = "9.4(5)", build = "9.4.5") {
  return [
    "lab-fc# show version",
    "Cisco Nexus Operating System (NX-OS) Software",
    "Software", `  kickstart: version ${version}`, `  system: version ${version}`,
    `  kickstart image file is: bootflash:///${image}-kickstart-mz.${build}.bin`,
    `  system image file is: bootflash:///${image}-mz.${build}.bin`,
    "Hardware", `  cisco MDS ${model} Fibre Channel Chassis`,
    "Last reset", "  System version: 9.3(2a)",
    "lab-fc# show inventory", `NAME: "Chassis", DESCR: "MDS ${model} Chassis"`,
    `PID: DS-C${model}-K9, VID: V00, SN: REDACTED`,
    'NAME: "Slot 1", DESCR: "FC Supervisor"',
    `PID: DS-C${model}-K9-SUP, VID: V00, SN: REDACTED`,
    "lab-fc#",
  ].join("\n");
}

test("MDS identity matches catalog FC chassis using the active system release", () => {
  const models = [
    ["9124V", "m9124v-s8ek9"], ["9132T", "m9100-s6ek9"], ["9148S", "m9100-s5ek9"],
    ["9148T", "m9148-s6ek9"], ["9148V", "m9148v-s8ek9"],
    ["9220I", "m9220-s7ek9"], ["9250I", "m9250-s5ek9"],
    ["9396S", "m9300-s1ek9"], ["9396T", "m9300-s2ek9"], ["9396V", "m9396v-s3ek9"],
  ];
  for (const [model, image] of models) {
    for (const [version, build] of [["9.4(5)", "9.4.5"], ["9.4(5a)", "9.4.5a"]]) {
      const result = detectDevice(capture(model, image, version, build));
      assert.ok("identity" in result);
      assert.deepEqual(result.identity, { os: "MDS NX-OS", model: `DS-C${model}-K9`, version });
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].model, `DS-C${model}-K9`);
      assert.equal(result.matches[0].version, version);
      assert.doesNotMatch(JSON.stringify(result), /REDACTED|lab-fc/);
    }
  }
});

function captureMultiservice(model: "9220I" | "9250I", version: string, imageRelease: string) {
  const image = model === "9220I" ? "m9220-s7ek9" : "m9250-s5ek9";
  const hardware = model === "9220I"
    ? "9220i Multiservice Fabric Chassis"
    : '9250i 40 FC 2 IPS 8 FCoE (2 RU) Chassis ("40FC+8FCoE+2IPS Supervisor\n  ")';
  const output = capture(model, image, version, imageRelease)
    .replaceAll(` version ${version}\n`, ` version ${version} [build ${version}]\n`)
    .replace(`cisco MDS ${model} Fibre Channel Chassis`, `cisco MDS ${hardware}`)
    .replace(`PID: DS-C${model}-K9,`, `PID: DS-C${model}-K9        ,`);
  return model === "9220I" ? output.replaceAll("-mz.", "-mz-npe.") : output;
}

test("MDS 9220i and 9250i identify their exact PID and release with a 9250i-style build suffix", () => {
  for (const model of ["9220I", "9250I"] as const) {
    for (const [release, imageRelease] of [["9.4(5)", "9.4.5"], ["9.4(5a)", "9.4.5a"]]) {
      const result = detectDevice(captureMultiservice(model, release, imageRelease));
      assert.ok("identity" in result);
      assert.deepEqual(result.identity, { os: "MDS NX-OS", model: `DS-C${model}-K9`, version: release });
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].model, `DS-C${model}-K9`);
      assert.equal(result.matches[0].version, release);
    }
  }

  const supervisor = detectDevice(captureMultiservice("9250I", "9.4(5)", "9.4.5")
    .replace("PID: DS-C9250I-K9 ", "PID: DS-C9250I-K9-SUP "));
  assert.ok("identity" in supervisor);
  assert.equal(supervisor.matches.length, 0);

  const separateBuild = detectDevice(captureMultiservice("9250I", "9.4(5a)", "9.4.5a")
    .replace("system: version 9.4(5a) [build 9.4(5a)]", "system: version 9.4(5a) [build 9.4(5.281)]"));
  assert.ok("identity" in separateBuild);
  assert.equal(separateBuild.matches[0]?.version, "9.4(5a)");
});

test("MDS 9220i and 9250i reject malformed version lines and conflicting release or chassis evidence", () => {
  const input = captureMultiservice("9220I", "9.4(5a)", "9.4.5a");
  for (const [sample, issue] of [
    [input.replace("system: version 9.4(5a) [build 9.4(5a)]", "system: version 9.4(5a) [build 9.4(5a)"), /system: version/],
    [input.replace("kickstart: version 9.4(5a) [build 9.4(5a)]", "kickstart: version 9.4(5a) [build]"), /kickstart: version/],
    [input.replace("kickstart: version 9.4(5a) [build 9.4(5a)]", "kickstart: version 9.4(5) [build 9.4(5)]"), /chênh lệch/],
    [input.replace("-mz-npe.9.4.5a.bin", "-mz-npe.9.4.5.bin"), /chênh lệch/],
    [input.replace("m9220-s7ek9-kickstart", "m9250-s5ek9-kickstart"), /model MDS khác/],
    [input.replace("PID: DS-C9220I-K9 ", "PID: DS-C9250I-K9 "), /PID chassis/],
    [input.replace("lab-fc# show inventory", "different-fc# show inventory"), /nhiều thiết bị/],
    [input.replace("Software\n", "Software\n  system: version 9.4(5) [build\n"), /nhiều thiết bị/],
    [captureMultiservice("9250I", "9.4(5)", "9.4.5").replace("m9250-s5ek9-mz", "m9220-s7ek9-mz"), /model MDS khác/],
  ] as const) {
    const result = detectDevice(sample);
    assert.ok("error" in result, sample);
    assert.match(result.error, issue);
  }
});

test("MDS 9396 validates the running image with the documented NPE suffix", () => {
  const output = capture("9396V", "m9396v-s3ek9").replaceAll("-mz.", "-mz-npe.");
  const matching = detectDevice(output);
  assert.ok("identity" in matching);
  assert.equal(matching.matches[0]?.model, "DS-C9396V-K9");

  const wrongImage = detectDevice(output.replace("m9396v-s3ek9-mz", "m9300-s2ek9-mz"));
  assert.ok("error" in wrongImage);
  assert.match(wrongImage.error, /model MDS khác/);
});

test("MDS reports the running release and requires a chassis PID before offering a profile", () => {
  const result = detectDevice(capture("9148T", "m9148-s6ek9").split("\nlab-fc# show inventory")[0]);
  assert.ok("identity" in result);
  assert.equal(result.identity.version, "9.4(5)");
  assert.equal(result.identity.model, "MDS 9148T");
  assert.equal(result.matches.length, 0);
  assert.match(result.reason ?? "", /PID chassis/);
  const release = detectDevice(capture("9148T", "m9148-s6ek9", "9.4(3b)", "9.4.3b"));
  assert.ok("identity" in release);
  assert.equal(release.matches.length, 0);
  assert.match(release.reason ?? "", /chưa có đúng phiên bản/);
  const bundle = detectDevice(capture("9148T", "m9148-s6ek9").replace("PID: DS-C9148T-K9,", "PID: DS-C9148T-24EK9,"));
  assert.ok("identity" in bundle);
  assert.equal(bundle.identity.model, "DS-C9148T-24EK9");
  assert.equal(bundle.matches.length, 0);
});

test("MDS rejects mixed sources, filtered commands, incomplete fields and conflicting chassis or image", () => {
  const input = capture("9124V", "m9124v-s8ek9");
  for (const [sample, issue] of [
    [input.replace("lab-fc# show inventory", "different-fc# show inventory"), /nhiều thiết bị/],
    [input.replace("show inventory", "show inventory | head lines 2"), /tham số lọc/],
    [input.slice(0, input.indexOf('NAME: "Chassis"')), /PID chassis/],
    [input.replace("show version", "show inventory").replace(/show inventory(?=\nNAME)/, "show version"), /đúng kết quả dưới từng lệnh/],
    [input.replace("show version", "show version image m9124v.bin"), /tham số lọc/],
    [input.replace("  system: version 9.4(5)\n", ""), /system: version/],
    [input.replace("PID: DS-C9124V-K9, ", "PID: DS-C9148V-K9, "), /PID chassis/],
    [input.replace("-mz.9.4.5.bin", "-mz.9.4.5a.bin"), /chênh lệch/],
    [input.replace("m9124v-s8ek9", "m9148v-s8ek9"), /model MDS khác/],
    [input.replace("m9124v-s8ek9", "m9100-s5ek9"), /model MDS khác/],
    [input.replace("m9124v-s8ek9", "m9300-s1ek9"), /model MDS khác/],
    [input.replace("Software\n  kickstart", "Software\n  NXOS: version 9.3(2)\n  kickstart"), /nhiều thiết bị/],
    [`${input}\n${input}`, /nhiều thiết bị/],
  ] as const) {
    const result = detectDevice(sample);
    assert.ok("error" in result, sample);
    assert.match(result.error, issue);
  }
});
