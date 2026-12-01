import assert from "node:assert/strict";
import { test } from "node:test";
import { deviceTarget } from "../src/deviceIdentity.ts";
import { generate } from "../src/generate.ts";
import { portNameMap, resolvePortSelection } from "../src/portRange.ts";
import { sanFileName } from "../src/platforms/san.ts";
import { sanFosDevices } from "../src/platforms/sanFos.ts";

const qsfp = new Set(["G620", "DS-6620B", "DS-6620B-V2", "SN6600B", "SAN64B-6",
  "G630", "DS-6630B", "DS-6630B-V2", "SN6650B", "SAN128B-6"]);
const sfpDd = new Set(["G720", "DS-7720B", "SN6700B", "SAN64B-7", "G730", "DS-7730B", "SN6750B", "SAN128B-7"]);
const dense = new Set(["G630", "DS-6630B", "DS-6630B-V2", "SN6650B", "SAN128B-6",
  "G730", "DS-7730B", "SN6750B", "SAN128B-7"]);
const extended = sanFosDevices.filter(({ model }) => qsfp.has(model) || sfpDd.has(model));

test("Fabric OS layouts expose 64 or 128 FC CLI ports with separate QSFP and SFP-DD connector labels", () => {
  assert.equal(extended.length, 22);
  for (const { model, ports } of extended) {
    const [first, count] = dense.has(model) ? [96, 128] : [48, 64];
    const last = count - 1;
    assert.deepEqual(ports.map(({ name }) => name), Array.from({ length: count }, (_, index) => String(index)), model);
    assert.ok(ports.slice(0, first).every(({ frontPanelNumber, name, media }) =>
      frontPanelNumber === name && media.startsWith("SFP+")), model);
    assert.ok(ports.slice(first).every(({ frontPanelNumber }) => frontPanelNumber === undefined), model);
    if (qsfp.has(model)) {
      assert.equal(ports[first].label, "QSFP 0");
      assert.equal(ports[first + 4].label, "QSFP 1");
      assert.equal(ports[last].label, `QSFP ${(count - first) / 4 - 1}`);
      assert.ok(ports[last].note?.includes(`${last - 3}–${last}`), model);
      assert.match(ports[last].verification, /Q-Flex POD/);
    } else {
      const [lane1, lane2] = dense.has(model) ? ["1", "2"] : ["A", "B"];
      assert.equal(ports[first].label, `Khe ${first}/${first + 1} · kênh ${lane1}`);
      assert.equal(ports[first + 1].label, `Khe ${first}/${first + 1} · kênh ${lane2}`);
      assert.ok(ports[first + 1].note?.includes(`${first}/${first + 1}`), model);
      assert.equal(ports[last - 1].label, `Khe ${last - 1}/${last} · kênh ${lane1}`);
      assert.equal(ports[last].label, `Khe ${last - 1}/${last} · kênh ${lane2}`);
      assert.ok(ports[last].note?.includes(`${last - 1}/${last}`), model);
    }
    const selected = resolvePortSelection(`0+${first}+${last}`, portNameMap(ports, false));
    assert.ok(typeof selected !== "string");
    assert.deepEqual(selected.names, ["0", String(first), String(last)]);
  }
  for (const { ports } of sanFosDevices.filter((device) => !extended.includes(device))) {
    assert.equal(ports.length, 24);
  }
});

test("expanded FOS port ranges preview exact single-port commands and reject ports outside the model", () => {
  for (const entry of extended) {
    const first = dense.has(entry.model) ? 96 : 48;
    const last = entry.ports.length - 1;
    const expected = [first - 1, first, first + 1, first + 2, last];
    const report = (sanPortsA: string) => generate({
      device: { ...deviceTarget(entry), hostname: "san-a" },
      profile: "standard", baseline: {}, physical: [], aggregates: [], vlans: [], platform: { sanPortsA },
    });
    const file = sanFileName("A", "ports");
    const planned = report(`${first - 1}-${first + 2}+${last}`).previewBlocks.find((block) => block.file === file);
    assert.equal(planned?.cli, [
      ...expected.map((port) => `portcfgpersistentdisable ${port}`),
      ...expected.map((port) => `portcfgeport ${port} -p 0`), "",
    ].join("\n"), entry.model);
    const invalid = report(`${last}-${last + 1}`);
    assert.ok(invalid.issues.some(({ path }) => path === "platform.sanPortsA"));
    assert.ok(!invalid.previewBlocks.some((block) => block.file === file));
  }
});
