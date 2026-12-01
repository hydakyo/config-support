import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDevice } from "../src/deviceIdentity.ts";

const capture = [
  "lab-gaia> show version all", "Product version Check Point Gaia R82", "OS build 222", "OS edition 64-bit",
  "lab-gaia> show asset system", "Platform: Check Point 6400", "lab-gaia>",
].join("\n");

test("Gaia identity matches the onboard appliance profile by model and release and reports the observed OS build", () => {
  for (const model of ["6200", "6400", "6600"]) {
    const result = detectDevice(capture.replace("6400", model).replaceAll("\n", "\r\n"));
    assert.ok("identity" in result);
    assert.deepEqual(result.identity, { os: "Gaia", model, version: "R82", observedOsBuild: "222" });
    assert.deepEqual(result.matches.map(({ vendor, model: target, version }) => [vendor, target, version]), [["checkpoint", model, "R82"]]);
  }
  const result = detectDevice("Platform: Check Point 6600\nProduct version Check Point Gaia R82\nOS build 100");
  assert.ok("identity" in result && result.matches.length === 1);
});

test("Gaia identity rejects incomplete or mixed consoles without falling back to a nearby platform", () => {
  for (const text of [
    capture.replace("OS build 222", ""), capture.replace("Platform: Check Point 6400", "Platform: Check Point 6400\nPlatform: Check Point 6600"),
    capture.replace("lab-gaia> show asset", "other-gw> show asset"), capture.replace("lab-gaia> show asset system", "[Global] lab-gaia> show asset system"),
    capture.replace(/lab-gaia>$/, "other-gw>"),
    capture.replace("show asset system", "show asset all"), capture.replace("OS build 222", "OS build 222\nCLINFR0329 Invalid command"),
  ]) assert.ok("error" in detectDevice(text), text);

  for (const text of [capture.replace("R82", "R82.10"), capture.replace("6400", "6500")]) {
    const result = detectDevice(text);
    assert.ok("identity" in result && result.matches.length === 0);
  }
});
