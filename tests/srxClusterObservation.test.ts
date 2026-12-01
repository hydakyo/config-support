import assert from "node:assert/strict";
import { test } from "node:test";
import { readSrxClusterObservation, srxClusterObservationCommands } from "../src/srxClusterObservation.ts";

// RG table follows the Junos CLI Reference; fxp1 table follows the Juniper SRX course, p. 175.
const status = [
  "Monitor Failure codes:",
  "    CS  Cold Sync monitoring        FL  Fabric Connection monitoring",
  "",
  "Cluster ID: 32",
  "Node   Priority Status         Preempt Manual   Monitor-failures",
  "",
  "Redundancy group: 0 , Failover count: 1",
  "node0  1        primary        no      no       None",
  "node1  1        secondary      no      no       None",
].join("\n");
const interfaces = [
  "Control link status: Up",
  "",
  "Control interfaces:",
  "    Index   Interface   Monitored-Status   Internal-SA   Security",
  "    0       fxp1        Up                 Disabled      Disabled",
  "",
  "Fabric link status: Down",
  "",
  "Fabric interfaces:",
  "    Name    Child-interface    Status                    Security",
  "                               (Physical/Monitored)",
  "    fab0",
  "    fab1",
].join("\n");
const design = { clusterId: 32, key: "model-and-ports" };

function transcript(rg = status, links = interfaces, primary = 0) {
  const prompt = `{primary:node${primary}}\nroot@SRX-branch> `;
  return [
    `${prompt}${srxClusterObservationCommands[0]}`,
    rg,
    `${prompt}${srxClusterObservationCommands[1]}`,
    links,
    prompt.trimEnd(),
  ].join("\n");
}

test("SRX joined readback identifies the captured RG0 primary with only the control link up", () => {
  assert.deepEqual(readSrxClusterObservation(transcript().replaceAll("\n", "\r\n"), design), {
    observation: { ...design, primary: 0 },
  });
  const swapped = status.replace("node0  1        primary", "node0  1        secondary")
    .replace("node1  1        secondary", "node1  1        primary");
  const alternate = "Control link 0 name: fxp1\nControl link status: up\nFabric interfaces:\nfab0\nfab1";
  const onB = transcript(swapped.replace("Redundancy group:", "Redundancy-group:"), alternate, 1).replaceAll("}\nroot@", "} root@");
  assert.deepEqual(readSrxClusterObservation(onB, design), { observation: { ...design, primary: 1 } });
});

test("SRX joined readback fails closed for wrong cluster, duplicate rows and unhealthy RG0", () => {
  for (const rg of [
    status.replace("Cluster ID: 32", "Cluster ID: 1"),
    status.replace("Cluster ID: 32", "Cluster ID: 32\nCluster ID: 32"),
    status.replace("group: 0", "group: 1"),
    status.replace("node1", "node0"),
    status.replace("secondary", "primary"),
    status.replace("secondary", "lost"),
    status.replace("secondary", "unavailable"),
    status.replace("secondary", "ineligible"),
    status.replace("None", "FL"),
    status.replace("no       None", "yes      None"),
    status.replace("no      no", "yes     no"),
    status.replace("node0  1", "node0  0"),
    status.replace("node0  1", "node0  255"),
    status.replace(/\nnode1.*$/, ""),
    status + "\nRedundancy group: 1 , Failover count: 2",
  ]) assert.match(readSrxClusterObservation(transcript(rg), design).error ?? "", /RG0/);
  assert.match(readSrxClusterObservation(transcript(), { ...design, clusterId: 0 }).error ?? "", /Cluster ID/);
});

test("SRX joined readback needs exactly one fxp1 control interface and an up link", () => {
  for (const links of [
    "Fabric link status: Up",
    "Control link status: Up",
    "Control link 0 name: fxp1\nControl link status: Down",
    "Control link 0 name: fxp1\nControl link 1 name: fxp1\nControl link status: Up",
    interfaces.replace("status: Up", "status: Down"),
    interfaces.replace("fxp1        Up", "fxp1        Down"),
    interfaces.replace("Up                 Disabled      Disabled", "Up"),
    interfaces.replace("fxp1", "em0"),
    interfaces.replace("Control link status: Up", "Control link status: Up\nControl link status: Down"),
    interfaces.replace("Fabric link status: Down", "0 fxp1 Down Disabled Disabled\nFabric link status: Down"),
    interfaces.replace("Control interfaces:", "Control interfaces:\nControl interfaces:"),
  ]) assert.match(readSrxClusterObservation(transcript(status, links), design).error ?? "", /fxp1/);
});

test("SRX joined readback needs exact current commands and complete same-primary-console output", () => {
  const good = transcript();
  const final = "{primary:node0}\nroot@SRX-branch>";
  for (const text of [
    good.replace(final, "{secondary:node0}\nroot@SRX-branch>"),
    good.replace(final, "{primary:node1}\nroot@SRX-branch>"),
    good.replace("root@SRX-branch> show chassis cluster interfaces", "root@another-device> show chassis cluster interfaces"),
    good.replaceAll("{primary:node0}\n", ""),
    good.slice(0, -final.length),
    good.replace(" | no-more", " | match primary"),
    good.replace("{primary:node0}", "{primary:node0}[edit]"),
    good.replace("Cluster ID: 32", "Cluster ID: 32\n---(more)---"),
    good.replace("Cluster ID: 32", "error: permission denied"),
    good + "\n" + good,
    good + "\n".repeat(32_000),
  ]) assert.match(readSrxClusterObservation(text, design).error ?? "", /console Primary/);
  assert.match(readSrxClusterObservation(transcript(status, interfaces, 1), design).error ?? "", /RG0/);
});
