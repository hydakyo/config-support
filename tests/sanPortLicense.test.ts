import assert from "node:assert/strict";
import { test } from "node:test";
import { sanMdsDevices } from "../src/platforms/sanMds.ts";
import { readMds9132tExpansion, readMdsMultiserviceLicense, readSanPortLicense, sanPortLicenseCommand } from "../src/sanPortLicense.ts";

const fos = [
  "64 ports are available in this switch",
  "Ports on Demand license is installed",
  "Dynamic POD method is in use",
  "ports assigned to the base switch allowance:",
  "    0*, 2",
  "    48, 50*",
  "ports assigned to the Ports on Demand license:",
  "    51*",
  "ports that are not assigned:",
  "    49, 52",
  "12 license reservations are still available for use by unassigned ports",
  "3 license assignments are held by offline ports (indicated by *)",
].join("\n");
const mds = [
  "Available port activation licenses are 3",
  "-----------------------------------------------",
  "Interface       Cookie    Port Activation License",
  "-----------------------------------------------",
  "fc1/1           16777216        acquired",
  "fc1/2           16781312        eligible",
  "fc1/3           16785408        ineligible",
].join("\n");

test("Fabric OS uses named port assignments including offline holds and reserves unknown indices", () => {
  assert.equal(sanPortLicenseCommand("Fabric OS"), "license --show -port");
  const read = readSanPortLicense(`lab-fc:FID128:admin> license --show -port\n${fos}\nlab-fc:FID128:admin>`, "Fabric OS");
  assert.ok("states" in read);
  assert.deepEqual([...read.states], [
    ["0", "assigned"], ["2", "assigned"], ["48", "assigned"], ["50", "assigned"], ["51", "assigned"],
    ["49", "unassigned"], ["52", "unassigned"],
  ]);
  assert.equal(read.states.has("53"), false);
});

test("Fabric OS keeps SFP-DD port state unknown when output shows only pool capacity for those ports", () => {
  const table = [
    "48 SFP-based ports are available in this switch",
    "16 SFP-DD-based ports are available in this switch",
    "Double Density Ports on Demand license is installed",
    "Dynamic POD method is in use",
    "SFP-based ports assigned to the base switch allowance: 0, 1*",
    "SFP-based ports assigned to the Ports on Demand license: None",
    "SFP-based ports that are not assigned: None",
    "8 license reservations are still available for use by unassigned ports",
  ].join("\n");
  const read = readSanPortLicense(table, "Fabric OS");
  assert.ok("states" in read);
  assert.deepEqual([...read.states], [["0", "assigned"], ["1", "assigned"]]);
  assert.equal(read.states.has("48"), false);
  const explicit = readSanPortLicense(`${table}\nSFP-DD-based ports assigned to the Double Density Ports on Demand license: 48*\nSFP-DD-based ports that are not assigned: 49`, "Fabric OS");
  assert.ok("states" in explicit);
  assert.equal(explicit.states.get("48"), "assigned");
  assert.equal(explicit.states.get("49"), "unassigned");
});

test("Fabric OS accepts explicit Q-Flex assignments and empty POD groups on a G620-style switch", () => {
  const qFlex = [
    "48 SFP-based ports are available in this switch",
    "16 QSFP-based ports are available in this switch",
    "No Ports on Demand license is installed",
    "Q-Flex Ports on Demand license is installed",
    "Dynamic POD method is in use",
    "SFP-based ports assigned to the base switch allowance:",
    "    0*",
    "SFP-based ports assigned to the Ports on Demand license:",
    "    None",
    "SFP-based ports that are not assigned:",
    "    1",
    "QSFP-based ports assigned to the Q-Flex Ports on Demand license:",
    "    48*",
    "QSFP-based ports that are not assigned:",
    "    49, 50",
  ].join("\n");
  const read = readSanPortLicense(qFlex, "Fabric OS");
  assert.ok("states" in read);
  assert.deepEqual([...read.states], [
    ["0", "assigned"], ["1", "unassigned"], ["48", "assigned"], ["49", "unassigned"], ["50", "unassigned"],
  ]);
});

test("Cisco MDS distinguishes acquired, eligible and ineligible names without using availability as proof", () => {
  assert.equal(sanPortLicenseCommand("MDS NX-OS"), "show port-license");
  const capture = ["lab-fc# show port-license", mds, "lab-fc#"].join("\r\n");
  const read = readSanPortLicense(capture, "MDS NX-OS");
  assert.ok("states" in read);
  assert.deepEqual([...read.states], [["fc1/1", "assigned"], ["fc1/2", "unassigned"], ["fc1/3", "ineligible"]]);
  assert.equal(read.states.has("fc1/4"), false);
});

test("MDS 9132T expansion evidence binds chassis, release and all 32 FC rows to the expected console", () => {
  const profile = sanMdsDevices.find(({ model }) => model === "DS-C9132T-K9")!;
  const capture = ["lab-fc# show version", "Cisco Nexus Operating System (NX-OS) Software", "Software", "system: version 9.4(5)",
    "Hardware", "cisco MDS 9132T Fibre Channel Chassis", "lab-fc# show inventory", 'NAME: "Chassis", DESCR: "MDS 9132T Chassis"',
    "PID: DS-C9132T-K9, VID: V00, SN: REDACTED", "lab-fc# show port-license", "Available port activation licenses are 8",
    "Interface Cookie Port Activation License",
    ...Array.from({ length: 32 }, (_, index) => `fc1/${index + 1} ${16777216 + index * 4096} ${index >= 8 && index < 16 ? "eligible" : "acquired"}`),
    "lab-fc#"].join("\n");
  const checked = readMds9132tExpansion(capture, profile, "lab-fc");
  assert.ok("states" in checked);
  assert.equal(checked.verifiedMds9132t, true);
  assert.equal(checked.states.get("fc1/32"), "assigned");
  assert.equal(checked.states.get("fc1/16"), "unassigned");
  for (const invalid of [
    capture.replaceAll("9132T", "9124V"), capture.replace("9.4(5)", "9.4(4)"),
    capture.replace("lab-fc# show inventory", "other-fc# show inventory"),
    capture.replace("show port-license", "show port-license | include acquired"),
    capture.replace(/^fc1\/32 .*\n/m, ""), capture.replace("fc1/32", "fc1/33"),
  ]) assert.ok("error" in readMds9132tExpansion(invalid, profile, "lab-fc"));
});

test("MDS multiservice requires the exact native FC inventory from the expected chassis, release and console", () => {
  for (const [chassis, portCount, defaultLicenses, extraRows] of [
    ["9220I", 12, 4, ["fcip1 167772160 eligible", "IPStorage1/1 33554432 acquired", "IPStorage1/6 33574912 ineligible"]],
    ["9250I", 40, 20, []],
  ] as const) {
    const model = `DS-C${chassis}-K9`;
    const profile = sanMdsDevices.find((entry) => entry.model === model && entry.version === "9.4(5a)")!;
    const port = `fc1/${portCount}`;
    const capture = [
      "lab-fc# show version", "Cisco Nexus Operating System (NX-OS) Software", "Software", "system: version 9.4(5a)",
      "Hardware", `cisco MDS ${chassis} Fibre Channel Chassis`, "Device name: lab-fc",
      "lab-fc# show inventory", `NAME: "Chassis", DESCR: "MDS ${chassis} Chassis"`,
      `PID: ${model} , VID: V00 , SN: fox2100a001`,
      'NAME: "Slot 1", DESCR: "Supervisor"', `PID: ${model}-SUP, VID: V00, SN: FOX2100B002`,
      "lab-fc# show port-license",
      ...(extraRows.length ? ["Available FC port activation licenses are 0", "Available IPS port activation licenses are 2"]
        : ["Available port activation licenses are 20"]),
      "-----------------------------------------------",
      "Interface Cookie Port Activation License",
      "-----------------------------------------------",
      ...Array.from({ length: portCount }, (_, index) => {
        const state = (index > 0 && index < defaultLicenses) || index + 1 === portCount ? "acquired" : "eligible";
        return `fc1/${index + 1} ${16777216 + index * 4096} ${state}`;
      }),
      ...extraRows, "lab-fc#",
    ].join("\r\n");
    const checked = readMdsMultiserviceLicense(capture, profile, "LAB-FC");
    assert.ok("states" in checked, "error" in checked ? checked.error : model);
    assert.equal(checked.verifiedMdsMultiservice, true);
    assert.equal(checked.chassisSerial, "FOX2100A001");
    assert.equal(checked.states.size, portCount);
    assert.equal(checked.states.get(port), "assigned");
    assert.equal(checked.states.get("fc1/1"), "unassigned");
    assert.equal(checked.states.has("fcip1"), false);
    assert.equal(checked.states.has("ipstorage1/1"), false);
    const redacted = readMdsMultiserviceLicense(capture.replace("fox2100a001", "REDACTED"), profile, "lab-fc");
    assert.ok("states" in redacted);
    assert.equal(redacted.chassisSerial, undefined);
    for (const invalid of [
      capture.replace("Device name: lab-fc", "Device name: other-fc"),
      capture.replace("Device name: lab-fc", "Device name: lab-fc\r\nDevice name: lab-fc"),
      capture.replace("Device name: lab-fc", "Device name: lab-fc: another-fc"),
      capture.replace(model, `DS-C${chassis}-K8`),
      capture.replace("9.4(5a)", "9.4(5)"),
      capture.replace("lab-fc# show inventory", "other-fc# show inventory"),
      capture.replace(/lab-fc#$/, "other-fc#"),
      capture.replace(/lab-fc#$/, ""),
      capture.replace("show inventory", "show port-license").replace("show port-license\r\nAvailable", "show inventory\r\nAvailable"),
      capture.replace("show port-license", "show port-license | include acquired"),
      capture.split("\r\n").filter((line) => !line.startsWith(`${port} `)).join("\r\n"),
      capture.replace(port, `fc1/${portCount + 1}`),
      capture.replace(/lab-fc#$/, `fc1/${portCount + 1} 16777216 acquired\r\nlab-fc#`),
    ]) assert.ok("error" in readMdsMultiserviceLicense(invalid, profile, "lab-fc"));
  }
});

test("Fabric-scoped license reads require matching opening and closing console prompts", () => {
  for (const [os, host, command, output] of [
    ["Fabric OS", "lab-fc", "license --show -port", fos],
    ["MDS NX-OS", "lab-fc", "show port-license", mds],
  ]) {
    const prompt = os === "Fabric OS" ? `${host}:FID128:admin>` : `${host}#`;
    const echoed = `${prompt} ${command}\n${output}\n${prompt}`;
    assert.ok("states" in readSanPortLicense(echoed, os, host.toUpperCase()));
    for (const text of [
      output,
      echoed.slice(0, echoed.lastIndexOf("\n")),
      echoed.replaceAll(host, "other-fabric"),
      echoed.replace(prompt, prompt.replace(host, "other-fabric")),
    ]) assert.ok("error" in readSanPortLicense(text, os, host));
    if (os === "Fabric OS") {
      assert.ok("error" in readSanPortLicense(echoed.replaceAll("FID128", "AD10"), os, host));
    }
  }
});

test("Dense chassis license readback preserves the last FC index and recognizes wrapped POD groups", () => {
  const list = (first: number, count: number, starred = "") =>
    Array.from({ length: Math.ceil(count / 10) }, (_, row) =>
      Array.from({ length: Math.min(10, count - row * 10) }, (_, index) => `${first + row * 10 + index}${starred}`).join(", "));
  const capture = [
    "lab-g730:admin> license --show -port", "128 ports are available in this switch",
    "Ports on Demand license is installed", "Dynamic POD method is in use",
    "128 port assignments are provisioned for use in this switch:",
    "48 port assignments are provisioned by the base switch allowance",
    "80 port assignments are provisioned by the Ports on Demand license",
    "128 ports are assigned to the base switch allowance or installed licenses:",
    "48 ports are assigned to the Ports on Demand base switch allowance",
    "80 ports are assigned to the Ports on Demand license",
    "ports assigned to the base switch allowance:", ...list(0, 48),
    "ports assigned to the Ports on Demand license:", ...list(48, 80, "*"),
    "ports that are not assigned: None",
    "0 license reservations are still available for use by unassigned ports",
    "80 license assignments are held by offline ports (indicated by *)", "lab-g730:admin>",
  ].join("\n");
  const fos = readSanPortLicense(capture, "Fabric OS");
  assert.ok("states" in fos);
  assert.equal(fos.states.size, 128);
  assert.equal(fos.states.get("127"), "assigned");
  assert.equal(fos.states.has("128"), false);
  const mds = readSanPortLicense([
    "lab-mds# show port-license", "Available port activation licenses are 0",
    "Interface Cookie Port Activation License",
    ...Array.from({ length: 96 }, (_, index) => `fc1/${index + 1} ${16777216 + index * 4096} acquired`), "lab-mds#",
  ].join("\n"), "MDS NX-OS");
  assert.ok("states" in mds);
  assert.equal(mds.states.size, 96);
  assert.equal(mds.states.get("fc1/96"), "assigned");
});

test("partial, conflicting, filtered or combined license captures do not provide a readback", () => {
  for (const clip of [
    "",
    fos.slice(0, fos.indexOf("ports that are not assigned")),
    fos.replace("    49, 52", "    49,"),
    fos.replace("    49, 52", "    48, 52"),
    fos.replace("    49, 52", "    49-52"),
    fos.replace("    48, 50*", "    --More--"),
    `lab-fc:admin> license --show -port | grep 48\n${fos}`,
    `lab-fc:admin> license --show -port\n${fos}\nother-fc:admin>`,
    `lab-fc:FID128:admin> license --show -port\n${fos}\nlab-fc:FID7:admin>`,
    `${fos}\n${fos}`,
    `${fos}\n${mds}`,
    fos.repeat(100),
  ]) assert.ok("error" in readSanPortLicense(clip, "Fabric OS"), clip.slice(0, 300));
  for (const clip of [
    mds.replace("Interface       Cookie    Port Activation License", "Interface       Cookie    Status"),
    mds.replace("ineligible", "inelig"),
    `lab-fc# show port-license | include fc1/1\n${mds}`,
    `lab-fc# show port-license\n${mds}\nother-fc#`,
    `${mds}\nfc1/1 16777216 eligible`,
    `${mds}\n${mds}`,
    `${mds}\n${fos}`,
    `${mds}\n...`,
    `${mds}\n\u001b[1m`,
  ]) assert.ok("error" in readSanPortLicense(clip, "MDS NX-OS"), clip);
  assert.ok("error" in readSanPortLicense(fos, undefined));
});
