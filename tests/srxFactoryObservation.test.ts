import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceCatalogEntry } from "../src/model.ts";
import { readSrxClusterFactoryObservation, readSrxFactoryObservation, srxClusterFactoryCommands, srxFactoryCommands, srxFactoryKey,
  type SrxFactoryTarget } from "../src/srxFactoryObservation.ts";

const target: SrxFactoryTarget = { hostname: "branch-new", ports: ["ge-0/0/2", "ge-0/0/3"], aggregates: ["ae0"], fingerprint: "design-1" };
const device: DeviceCatalogEntry = {
  vendor: "juniper", os: "Junos OS SRX", model: "SRX320", version: "24.4R2-S5", build: "", product: "SRX320",
  ports: Array.from({ length: 16 }, (_, index) => ({ name: `ge-0/0/${index}`, label: String(index), role: "Data", media: "RJ45", physical: true,
    vlan: true, lacp: true, verification: "test" })), reservedNames: [], sources: [],
};
const member = "set interfaces ge-0/0/2 unit 0 family ethernet-switching vlan members vlan-trust";
const access = "set interfaces ge-0/0/2 unit 0 family ethernet-switching interface-mode access";
const version = "Hostname: factory\nModel: srx320\nJunos: 24.4R2-S5.6";
const standalone = "error: Chassis cluster is not enabled.";
const aeCount = "set chassis aggregated-devices ethernet device-count 10";
const factoryLan = ["set vlans vlan-trust vlan-id 3", "set vlans vlan-trust l3-interface irb.0",
  "set interfaces irb unit 0 family inet address 192.168.1.1/24"].join("\n");

function capture(host = "root@factory", output = [version, standalone, `${member}\n${access}`, "Count: 0 lines", aeCount]) {
  return [...srxFactoryCommands(target).map((command, i) => `${host}> ${command}\n${output[i] ?? (i === 5 ? factoryLan : "Count: 0 lines")}`), `${host}>`].join("\n");
}

test("reads factory access and clean SRX ports and preserves the current AE count", () => {
  const result = readSrxFactoryObservation(capture().replaceAll("\n", "\r\n"), device, target);
  assert.deepEqual(result, { observation: { targetKey: srxFactoryKey(device, target),
    ports: { "ge-0/0/2": "factory-trust", "ge-0/0/3": "empty" }, aeCount: 10 } });
  const clean = capture("root", [version, standalone, "", "Count: 0 lines", ""]);
  assert.deepEqual(readSrxFactoryObservation(clean, device, target).observation?.ports, { "ge-0/0/2": "empty", "ge-0/0/3": "empty" });
  assert.equal(readSrxFactoryObservation(clean, device, target).observation?.aeCount, 0);
});

test("scopes the read-only reference counter to exact relevant names and inherited or inaccessible state", () => {
  const check = srxFactoryCommands(target)[3];
  const filters = Array.from(check.matchAll(/"([^"]+)"/g), ([, expression]) => new RegExp(expression));
  const [allowed, checkReferences] = filters;
  const fails = (line: string) => !allowed.test(line) && checkReferences.test(line);
  for (const line of [
    "set interfaces ge-0/0/2 unit 0 family ethernet-switching vlan members office",
    "set interfaces ge-0/0/3 gigether-options 802.3ad ae1",
    "set security zones security-zone trust interfaces ge-0/0/2.0",
    'set protocols rstp interface "ge-0/0/2.0"',
    "set interfaces ge-0/0/6 gigether-options 802.3ad ae0",
    "deactivate interfaces ge-0/0/2 unit 0 family ethernet-switching vlan members vlan-trust",
    "set interfaces interface-range work member ge-0/0/6",
    "set routing-instances v1 apply-groups shared",
    "set groups interfaces-wide interfaces <*> description unused",
    "set system configuration-database ephemeral instance overlay",
    "deactivate chassis aggregated-devices ethernet",
    "set interfaces ACCESS-DENIED",
  ]) assert.equal(fails(line), true, line);
  for (const line of [member, access, "set protocols rstp interface all", "set security zones security-zone trust interfaces irb.0",
    "set interfaces ge-0/0/20 description out-of-scope", "set interfaces ae01 description out-of-scope"]) assert.equal(fails(line), false, line);
  assert.match(check, /\| count$/);
  assert.deepEqual(srxFactoryCommands({ ...target, ports: ['ge-0/0/2" | show configuration'] }), []);
  assert.deepEqual(srxFactoryCommands({ ...target, aggregates: ["ae01"] }), []);
});

test("requires the default ephemeral database to be empty", () => {
  assert.match(srxFactoryCommands(target).at(-1) ?? "", /^show ephemeral-configuration instance default .*\| count$/);
  for (const ephemeral of ["", "Count: 2 lines", "Count: 0 lines\nCount: 1 line"]) {
    const text = capture("root@factory", [version, standalone, member, "Count: 0 lines", aeCount, factoryLan, ephemeral]);
    assert.match(readSrxFactoryObservation(text, device, target).error ?? "", /ephemeral instance mặc định/);
  }
});

test("requires the model's default VLAN and IRB anchors before allowing factory conversion", () => {
  const withLan = (lan: string) => capture("root@factory", [version, standalone, member, "Count: 0 lines", aeCount, lan]);
  for (const lan of ["", factoryLan.replace("vlan-id 3", "vlan-id 20"), factoryLan.replace("irb.0", "irb.20"),
    factoryLan.replace("192.168.1.1/24", "192.168.2.1/24"), `${factoryLan}\ndeactivate vlans vlan-trust`]) {
    assert.match(readSrxFactoryObservation(withLan(lan), device, target).error ?? "", /vlan-trust ID 3/);
  }
  const largeDevice = { ...device, model: "SRX345" };
  assert.ok(readSrxFactoryObservation(withLan(factoryLan.replace("192.168.1.1/24", "192.168.2.1/24"))
    .replace("Model: srx320", "Model: srx345"), largeDevice, target).observation);
});

test("blocks selected custom state, stale forwarding references and incomplete counters", () => {
  for (const lines of [
    [version, standalone, access, "Count: 0 lines", aeCount],
    [version, standalone, `${member}\n${member}`, "Count: 0 lines", aeCount],
    [version, standalone, member.replace("vlan-trust", "office"), "Count: 0 lines", aeCount],
    [version, standalone, member.replace("ge-0/0/2", "ge-0/0/5"), "Count: 0 lines", aeCount],
    [version, standalone, member, "Count: 1 line", aeCount],
    [version, standalone, member, "", aeCount],
    [version, standalone, member, "Count: 0 lines\nCount: 1 line", aeCount],
    [version, standalone, member, "Count: 0 lines", aeCount.replace("10", "129")],
    [version, standalone, member, "Count: 0 lines", `${aeCount}\ndeactivate chassis aggregated-devices ethernet device-count`],
  ]) assert.ok(readSrxFactoryObservation(capture("root@factory", lines), device, target).error, lines.join("\n"));
});

test("requires the intended model, service release, healthy readback transcript and standalone mode", () => {
  for (const text of [
    capture().replace("Model: srx320", "Model: srx300"),
    capture().replace("Junos: 24.4R2-S5.6", "Junos: 24.4R2-S4.6"),
    capture().replace("Hostname: factory", "Hostname: other"),
    capture().replace(standalone, "Cluster ID: 1"),
    capture().replace("Count: 0 lines", "---(more)---"),
    capture().replace("Count: 0 lines", "permission denied"),
    capture().replace("root@factory> show chassis", "root@other> show chassis"),
    capture().replace(/\nroot@factory>$/, ""),
    capture().replace("show version | no-more", "show version"),
  ]) assert.ok(readSrxFactoryObservation(text, device, target).error);
  for (const port of ["ge-0/0/0", "ge-0/0/7", "ge-0/0/15", "fxp0"]) {
    assert.ok(readSrxFactoryObservation(capture(), device, { ...target, ports: [port] }).error);
  }
  assert.ok(readSrxFactoryObservation(capture(), { ...device, ports: [] }, target).error);
});

test("binds proof to the model, design and wizard hostname even before renaming the factory device", () => {
  const key = readSrxFactoryObservation(capture(), device, target).observation!.targetKey;
  assert.notEqual(key, srxFactoryKey(device, { ...target, hostname: "other-new" }));
  assert.notEqual(key, srxFactoryKey(device, { ...target, fingerprint: "changed-vlan" }));
  assert.notEqual(key, srxFactoryKey({ ...device, model: "SRX345" }, target));
  assert.equal(key, srxFactoryKey(device, { ...target, ports: [...target.ports].reverse() }));
});

function clusterCapture(chassis: string) {
  const chassisCommand = srxClusterFactoryCommands(target).at(-1);
  return capture().replace(/\nroot@factory>$/, `\nroot@factory> ${chassisCommand}\n${chassis}\nroot@factory>`);
}

test("SRX cluster capture adds chassis serial and complete Junos build without changing the standalone proof", () => {
  const commands = srxClusterFactoryCommands(target);
  assert.deepEqual(commands.slice(0, -1), srxFactoryCommands(target));
  assert.equal(commands.at(-1), 'show chassis hardware | match "^Chassis " | no-more');
  const transcript = clusterCapture("Chassis                                CX0000AB0001      SRX320");
  const standaloneProof = readSrxFactoryObservation(capture(), device, target).observation;
  assert.ok(standaloneProof);
  assert.deepEqual(readSrxClusterFactoryObservation(transcript, device, target), {
    observation: { ...standaloneProof, serial: "CX0000AB0001", junos: "24.4R2-S5.6" },
  });
  assert.equal(readSrxClusterFactoryObservation(
    transcript.replace("Junos: 24.4R2-S5.6", "Junos: 24.4r2-s5.12"), device, target,
  ).observation?.junos, "24.4R2-S5.12");
  assert.ok(readSrxFactoryObservation(transcript, device, target).error);
  assert.ok(readSrxClusterFactoryObservation(capture(), device, target).error);
});

test("SRX cluster capture requires one exact chassis model and serial from the same console", () => {
  const row = "Chassis                                CX0000AB0001      SRX320";
  for (const chassis of ["", row.replace("SRX320", "SRX300"), row.replace("SRX320", "SRX320-POE"),
    row.replace("CX0000AB0001", "UNKNOWN"), row.replace("CX0000AB0001", "123456789012"),
    `${row}\n${row}`, `${row}\n${row.replace("CX0000AB0001", "CX0000AB0002")}`,
    `${row}\nroot@other> show chassis hardware`,
  ]) assert.ok(readSrxClusterFactoryObservation(clusterCapture(chassis), device, target).error, chassis);
  const proof = clusterCapture(row);
  assert.ok(readSrxClusterFactoryObservation(proof.replace("root@factory> show chassis hardware", "root@other> show chassis hardware"), device, target).error);
  assert.ok(readSrxClusterFactoryObservation(proof.replace("Count: 0 lines", "Count: 1 line"), device, target).error);
  assert.deepEqual(srxClusterFactoryCommands({ ...target, ports: [] }), []);
});
