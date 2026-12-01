import assert from "node:assert/strict";
import { test } from "node:test";
import { findDevice } from "../src/catalog.ts";
import { hasStandaloneNetwork, newDeployment } from "../src/deployment.ts";
import type { WorkspaceDraft } from "../src/draft.ts";
import { requiredFortiTables } from "../src/fortiEvidence.ts";
import { switchFortiNetworkScope } from "../src/fortiNetworkScope.ts";
import { generate } from "../src/generate.ts";

const input: WorkspaceDraft = { project: {
  device: { vendor: "fortinet", model: "FG-201G", version: "7.6.8", build: "3744", hostname: "lab-fgt" },
  profile: "standard", baseline: {}, physical: [{ port: "port10", alias: "Branch", cidr: "" }], aggregates: [], vlans: [],
  factory: { confirmed: true, lanName: "lan", lanMembers: "", lanMode: "free", clearZtp: true,
    policyIds: "1", dhcpIds: "2 7", fromShowDhcp: ["7"], addressNames: "", helperIds: "" },
  fortiEvidence: { sourceSerial: "FG201GTST0000001", sourceHost: "lab-fgt", hasDhcpTable: true, dhcp: [{ id: "7", interface: "port10" }] },
  restoredPortReviewKey: "old-review",
}, values: { "fortigate-rows": [{ key: 3, row: { type: "port", ports: "port9", cidr: "192.0.", alias: "Editing" } }],
  "fortigate-table": "Type\tPorts\nport\tport11" } };
const device = findDevice(input.project.device)!;

test("an independent FortiLink topology gets an empty controller network while returning restores editable design and recheck requirements", () => {
  const away = switchFortiNetworkScope(input, device, "standalone", "fortilink-managed");
  assert.ok(away?.parked);
  assert.equal(hasStandaloneNetwork(away.network), false);
  const managed = { ...input.project, ...away.network, deployment: newDeployment("fortilink-managed") };
  assert.equal(generate(managed).issues.some(({ path }) => path === "deployment.kind"), false);
  assert.equal(generate({ ...managed, physical: input.project.physical }).issues.some(({ path }) => path === "deployment.kind"), true);
  const side = { project: managed, values: { "switch-rows": [{ vlan: "40" }] } };
  const other = switchFortiNetworkScope(side, device, "fortilink-managed", "fortilink-split", away.parked)!;
  assert.equal(other.parked, away.parked);
  for (const to of ["standalone", "fortigate-ha"] as const) {
    const back: NonNullable<ReturnType<typeof switchFortiNetworkScope>> =
      switchFortiNetworkScope(side, device, "fortilink-managed", to, other.parked)!;
    assert.deepEqual(back.entries, input.values);
    assert.deepEqual(back.network.physical, input.project.physical);
    assert.equal(back.network.factory?.dhcpIds, "2");
    assert.equal(back.network.factory?.confirmed, false);
    assert.equal(back.network.fortilink, undefined);
    assert.equal(back.network.restoredPortReviewKey, undefined);
    assert.equal(back.network.restoreNeedsPortReview, true);
    assert.equal(back.network.fortiEvidence?.sourceChanged, true);
    assert.equal(back.network.fortiEvidence?.sourceSerial, undefined);
    assert.deepEqual(requiredFortiTables(back.network.fortiEvidence!), ["dhcp"]);
    const result = generate({ ...input.project, ...back.network });
    assert.ok(!result.files.some(({ name }) => name === "00-factory-cleanup.cli" || name === "02-interfaces.cli"));
  }
});

test("a mixed legacy draft can recover standalone fields and an unfinished editor row alone survives a legacy HA round trip", () => {
  const recovered = switchFortiNetworkScope({ ...input, project: { ...input.project, deployment: newDeployment("fortilink-managed") } },
    device, "fortilink-managed", "standalone");
  assert.deepEqual(recovered?.entries, input.values);
  assert.deepEqual(recovered?.network.physical, input.project.physical);
  const legacy = { ...input.project.device, model: "FG-1800F", version: "7.6.6", build: "3652" };
  const project = { device: legacy, physical: [], aggregates: [], vlans: [], baseline: {}, profile: "standard" };
  const values = { "fortigate-rows": input.values["fortigate-rows"] };
  const legacyDevice = findDevice(legacy)!;
  const away = switchFortiNetworkScope({ project, values }, legacyDevice, "standalone", "fortigate-ha");
  assert.ok(away?.parked);
  assert.equal(hasStandaloneNetwork(away.network), false);
  const back = switchFortiNetworkScope({ project, values: {} }, legacyDevice, "fortigate-ha", "standalone", away.parked);
  assert.deepEqual(back?.entries, values);
});
