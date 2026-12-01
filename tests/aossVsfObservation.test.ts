import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aossVsfObservationMaxLength, readAossVsfObservation, type AossVsfObservationTarget,
} from "../src/aossVsfObservation.ts";

const target: AossVsfObservationTarget = {
  model: "JL253A", version: "WC.16.11.0027", domainId: "500", speed: "10G",
  links: [["25", "26"], ["27", "28"]], mad: { vlan: "200", ports: ["1/8", "2/8"] },
};
const chain = [
  "lab-2930f# show vsf detail",
  "VSF Domain ID    : 500",
  "MAC Address      : 020000-000105",
  "VSF Topology     : Chain",
  "VSF Status       : Active",
  "Uptime           : 1d 8h 25m",
  "VSF MAD          : None",
  "VSF Port Speed   : 10G",
  "Software Version : WC.16.11.0027",
  "Name             : lab-2930f",
  "Member ID        : 1",
  "MAC Address      : 020000-000100",
  "Type             : JL253A",
  "Model            : Aruba JL253A 2930F-24G-4SFP+ Switch",
  "Priority         : 200",
  "Status           : Commander",
  "Serial Number    : LABVSF001",
  "VSF Links -",
  "#1 : Active, Peer member 2",
  "Member ID        : 2",
  "MAC Address      : 020000-000200",
  "Type             : JL253A",
  "Model            : Aruba JL253A 2930F-24G-4SFP+ Switch",
  "Priority         : 150",
  "Status           : Standby",
  "Serial Number    : LABVSF002",
  "VSF Links -",
  "#1 : Active, Peer member 1",
  "lab-2930f# show vsf link detail",
  "VSF Member: 1    Link: 1",
  "Port  State",
  "----  -----",
  "1/25  Up: Connected to port 2/27",
  "1/26  Up: Connected to port 2/28",
  "VSF Member: 2    Link: 1",
  "Port  State",
  "----  -----",
  "2/27  Up : Connected to 1/25",
  "2/28  Up: Connected to port 1/26",
].join("\n");
const mad = [
  "lab-2930f(config)# show vsf vlan-mad",
  "Multi-Active Detection VLAN status :",
  "VLAN ID                     : 200",
  "VLAN NAME                   : VLAN200",
  "VLAN MAD Connectivity Status : Full",
  "Port  Status  Member State",
  "----  ------  ------------",
  "1/8   Up      Commander",
  "2/8   Up      Standby",
  "lab-2930f(config)#",
].join("\n");
const chainWithMad = chain.replace("VSF MAD          : None", "VSF MAD          : VLAN");
const capture = chainWithMad + "\n" + mad;
const serials: [string, string] = ["LABVSF001", "LABVSF002"];

test("2930F reads both physical paths under Link 1 on each member and verifies MAD independently", () => {
  assert.deepEqual(readAossVsfObservation(chain, target), { commander: 1, serials, madConfigured: false, madUp: false });
  assert.deepEqual(readAossVsfObservation(capture.replaceAll("\n", "\r\n"), target), {
    commander: 1, serials, madConfigured: true, madUp: true,
  });
  assert.deepEqual(readAossVsfObservation(
    chain + "\nlab-2930f# show vsf vlan-mad\nMAD VLAN is not configured\nlab-2930f#", target,
  ), { commander: 1, serials, madConfigured: false, madUp: false });
  const swapped = capture.replace(/^(Status +: |[12]\/8 +Up +)(Commander|Standby)$/gm, (_, prefix, role) =>
    prefix + (role === "Commander" ? "Standby" : "Commander"));
  assert.deepEqual(readAossVsfObservation(swapped, target), { commander: 2, serials, madConfigured: true, madUp: true });
});

test("2930F rejects wrong image, SKU, domain, speed, members, roles, or topology", () => {
  for (const [from, to] of [
    ["WC.16.11.0027", "WC.16.11.0024"], ["Type             : JL253A", "Type             : JL254A"],
    ["VSF Domain ID    : 500", "VSF Domain ID    : 501"], ["VSF Port Speed   : 10G", "VSF Port Speed   : 1G"],
    ["VSF Status       : Active", "VSF Status       : Fragment Active"], ["VSF Topology     : Chain", "VSF Topology     : Ring"],
    ["Member ID        : 2", "Member ID        : 3"], ["Status           : Standby", "Status           : Member"],
    ["LABVSF002", "labvsf001"], ["020000-000200", "02:00:00:00:01:00"],
  ]) assert.ok("error" in readAossVsfObservation(capture.replace(from, to), target), from);
});

test("2930F rejects wrong endpoint, missing path, Link 2, duplicates, or a failed connection", () => {
  for (const [from, to] of [
    ["1/25  Up: Connected to port 2/27", "1/25  Up: Connected to port 2/28"],
    ["1/26  Up: Connected to port 2/28", ""],
    ["2/28  Up: Connected to port 1/26", "2/28  Down"],
    ["VSF Member: 2    Link: 1", "VSF Member: 2    Link: 2"],
    ["2/28  Up: Connected to port 1/26", "2/28  Up: Connected to port 1/26\n2/28  Up: Connected to port 1/26"],
  ]) assert.ok("error" in readAossVsfObservation(chain.replace(from, to), target), from);
});

test("2930F rejects mixed command echoes, paging, command repetition, or excessive input", () => {
  for (const bad of [
    capture.replace("lab-2930f# show vsf detail", "show vsf detail"),
    capture.replace("lab-2930f# show vsf link detail", "another-2930f# show vsf link detail"),
    capture.replace("lab-2930f(config)# show vsf vlan-mad", "other(config)# show vsf vlan-mad"),
    capture.replace("VSF Links -", "-- MORE --\nVSF Links -"),
    capture + "\nlab-2930f# show vsf detail\n" + capture,
    capture + " ".repeat(aossVsfObservationMaxLength),
  ]) assert.ok("error" in readAossVsfObservation(bad, target));
});

test("2930F accepts observed but degraded VLAN MAD and rejects missing or contradictory evidence", () => {
  const partial = capture.replace("VLAN MAD Connectivity Status : Full", "VLAN MAD Connectivity Status : Partial")
    .replace("2/8   Up      Standby", "2/8   Down    Standby");
  assert.deepEqual(readAossVsfObservation(partial, target), { commander: 1, serials, madConfigured: true, madUp: false });
  const disconnected = partial.replace("VLAN MAD Connectivity Status : Partial", "VLAN MAD Connectivity Status : None")
    .replace("1/8   Up      Commander", "1/8   Down    Commander");
  assert.deepEqual(readAossVsfObservation(disconnected, target), { commander: 1, serials, madConfigured: true, madUp: false });
  for (const [from, to] of [
    ["2/8   Up      Standby", "2/8   Down    Standby"],
    ["VSF MAD          : VLAN", "VSF MAD          : None"],
    ["VSF MAD          : VLAN", "VSF MAD          : LLDP"],
    ["VSF MAD          : VLAN", ""],
    ["1/8   Up      Commander", "1/8   Up      Standby"],
    ["VLAN MAD Connectivity Status : Full", "VLAN MAD Connectivity Status : Unknown"],
    ["VLAN ID                     : 200", "VLAN ID                     : 201"],
    ["2/8   Up      Standby", "2/9   Up      Standby"],
    ["2/8   Up      Standby", "1/8   Up      Commander\n2/8   Up      Standby"],
  ]) assert.ok("error" in readAossVsfObservation(capture.replace(from, to), target), from);
  assert.ok("error" in readAossVsfObservation(chainWithMad, target));
  assert.ok("error" in readAossVsfObservation(
    chainWithMad + "\nlab-2930f# show vsf vlan-mad\nMAD VLAN is not configured", target,
  ));
});

test("2930F can verify Chain while the MAD design is still empty", () => {
  const chainOnly = { ...target, mad: undefined };
  assert.deepEqual(readAossVsfObservation(chain, chainOnly), { commander: 1, serials, madConfigured: false, madUp: false });
  assert.deepEqual(readAossVsfObservation(
    chain + "\nlab-2930f# show vsf vlan-mad\nMAD VLAN is not configured\nlab-2930f#", chainOnly,
  ), { commander: 1, serials, madConfigured: false, madUp: false });
  assert.ok("error" in readAossVsfObservation(capture, chainOnly));
});
