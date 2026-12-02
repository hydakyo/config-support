import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devices } from '../src/catalog.ts';
import { lookupAssistantCatalog } from '../src/assistantCatalogTool.ts';
import type { AssistantWorkspacePatch } from '../src/assistantContract.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { applyAssistantWorkspacePatch, buildAssistantContext } from '../src/assistantPatch.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const workspace: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const turn = (text: string, current = workspace, bound = false) => ({
  text, turns: [text], requestMessages: [{ role: 'user' as const, id: 'turn', content: text, createdAt: 0 }], workspace: current,
  batch: emptySwitchBatch(), target: 'device' as const, progress: { deviceIdentified: bound }, hold: 'turn', localOnly: false, offline: false,
});
const planner = (workspacePatch: AssistantWorkspacePatch) => async () => ({ message: 'Bản thiết kế đã đọc từ yêu cầu.', assumptions: [], clarifications: [], workspacePatch });

test('Nexus chat previews explicit VLAN–VNI mappings, preserves untouched rows and holds the interfaces file for review', async () => {
  const noProvider = async () => assert.fail('the complete local design must not call the planner');
  const identity = 'N9K-C93180YC-FX3 10.4(3)F hostname LEAF-1';
  const result = await runAssistantDesignTurn({ ...turn(identity + ', cấu hình VLAN 200-202 VNI 10200-10202 cho VXLAN.'), offline: true }, noProvider);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const preview = evaluateWorkspace(result.workspace).result;
  const commands = preview.previewBlocks.find(({ file }) => file === '02-interfaces.cli')!.cli;
  assert.match(commands, /feature nv overlay\s+feature vn-segment-vlan-based/);
  assert.match(commands, /vlan 200\s+vn-segment 10200\s+exit\s+vlan 201\s+vn-segment 10201\s+exit\s+vlan 202\s+vn-segment 10202/);
  assert.doesNotMatch(commands, /interface nve|^\s*name /im);
  assert.ok(!preview.files.some(({ name }) => name === '02-interfaces.cli'));
  const review = structuredClone(result.workspace);
  review.project.platform!.factoryReviewed = 'yes';
  assert.ok(evaluateWorkspace(review).result.files.some(({ name, text }) => name === '02-interfaces.cli' && text === commands));
  const edit = await runAssistantDesignTurn(turn('Đổi VNI của VLAN 201 thành 10501.', review, true), noProvider);
  assert.equal(edit.progress.pendingFrom, undefined, edit.message);
  assert.equal(edit.workspace.project.platform?.vxlanVnis, '200,10200\n201,10501\n202,10202');
  assert.ok(!evaluateWorkspace(edit.workspace).result.files.some(({ name }) => name === '02-interfaces.cli'));
  for (const invalid of ['VLAN 200-202 VNI 10200-10201', 'VLAN 3968 VNI 10200', 'VLAN 200 VNI 10200, VLAN 201 VNI 10200', 'VLAN 200 VNI 10200 với NVE1']) {
    const rejected = await runAssistantDesignTurn(turn(identity + ', cấu hình ' + invalid + '.'), noProvider);
    assert.equal(rejected.workspace, workspace, rejected.message);
    assert.equal(rejected.progress.pendingFrom, 'turn', rejected.message);
  }
  const proposed = await runAssistantDesignTurn(turn(identity + ', cấu hình VLAN 200 VNI 10200 và DNS 192.0.2.53.'), planner({
    device: { model: 'N9K-C93180YC-FX3', version: '10.4(3)F', hostname: 'LEAF-1' },
    platform: { vxlanVnis: '200,10300', dns: '192.0.2.53' },
  }));
  assert.equal(proposed.workspace, workspace);
  assert.match(proposed.message, /VLAN 200.*VNI 10300/);
});

test('catalog tool resolves every exact release, including numeric Check Point SKUs and Huawei V releases', () => {
  for (const { model, vendor, version, build, hardwareRevision } of devices) {
    const found = lookupAssistantCatalog({ model, vendor, version, ...(build ? { build } : {}), ...(hardwareRevision ? { hardwareRevision } : {}) });
    const id = [vendor, model, version, build, hardwareRevision].filter(Boolean).join(' ');
    assert.equal(found.status, 'exact-release', id);
    assert.equal(found.release?.model, model, id);
    assert.equal(found.release?.version, version, id);
    assert.equal(found.release?.build, build, id);
    assert.equal(found.release?.hardwareRevision, hardwareRevision, id);
  }
  assert.equal(lookupAssistantCatalog({ model: 'C9300' }).status, 'needs-model');
  assert.equal(lookupAssistantCatalog({ model: 'FortiGate 200F' }).status, 'needs-release');
  assert.equal(lookupAssistantCatalog({ model: 'PA-415-UNKNOWN' }).status, 'model-not-listed');
  assert.equal(lookupAssistantCatalog({ model: 'PA-1410', version: '99.99.99' }).status, 'release-not-listed');
  assert.equal(lookupAssistantCatalog({ model: 'N9K-C93180YC-FX3', version: '10.4(8)M', topology: 'aruba-vsx' }).status, 'topology-not-listed');
  assert.equal(lookupAssistantCatalog({ model: 'C9300-24T', command: 'show version' }).status, 'invalid-query');
  const stack = lookupAssistantCatalog({ model: 'C9300-24T', version: '17.15.6', topology: 'cisco-stackwise', port: 'Gi2/0/10' });
  assert.equal(stack.ports?.[0].name, 'Gi2/0/10');
  const pan = lookupAssistantCatalog({ model: 'Palo Alto 1410', version: '11.2.16-h2', topology: 'panos-ha' });
  assert.match(JSON.stringify(pan.topologyFields), /HSCI/i);
});

const vpcQuestion = 'Cấu hình vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M hostname NX-A, peer NX-B, domain ID 42, peer-link Ethernet1/51-52 hai đầu, keepalive Ethernet1/47 hai đầu, IPv4 198.51.100.1/31.';
const vpc: AssistantWorkspacePatch = {
  device: { model: 'N9K-C93180YC-FX3', vendor: 'cisco', version: '10.4(8)M', hostname: 'NX-A', build: '' },
  deployment: { kind: 'nexus-vpc', peerHostname: 'NX-B', domainId: '42', keepalivePrimary: '198.51.100.1/31',
    peerLinkA1: 'Ethernet1/51', peerLinkA2: 'Ethernet1/52', peerLinkB1: 'Ethernet1/51', peerLinkB2: 'Ethernet1/52',
    keepalivePortA: 'Ethernet1/47', keepalivePortB: 'Ethernet1/47' },
};

test('vPC uses explicitly requested peer-link and keepalive on both node previews', async () => {
  const result = await runAssistantDesignTurn(turn(vpcQuestion), planner(vpc));
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  const generated = evaluateWorkspace(result.workspace).result;
  const setup = generated.previewBlocks.filter(block => /vpc-peer-[ab]-setup/.test(block.file));
  assert.equal(setup.length, 2);
  for (const { cli } of setup) {
    assert.match(cli, /interface Ethernet1\/51/m);
    assert.match(cli, /interface Ethernet1\/52/m);
    assert.match(cli, /interface Ethernet1\/47/m);
  }
  assert.ok(generated.files.every(file => !file.name.endsWith('.cli')), 'operator proof remains required to release setup files');
  const latest = await runAssistantDesignTurn(turn('Đổi keepalive node A sang Eth1/46', result.workspace, true),
    planner({ deployment: { kind: 'nexus-vpc', keepalivePortA: 'Ethernet1/46' } }));
  assert.equal(latest.progress.pendingFrom, undefined, latest.message);
  assert.equal(latest.workspace.project.deployment?.kind === 'nexus-vpc' && latest.workspace.project.deployment.keepalivePortB, 'Ethernet1/47');
  assert.equal(latest.workspace.project.deployment?.kind === 'nexus-vpc' && latest.workspace.project.deployment.keepalivePortA, 'Ethernet1/46');
});

test('a valid but unrequested port, a different deployment and a forged proof do not replace the draft', async () => {
  for (const patch of [
    { ...vpc, deployment: { ...vpc.deployment!, kind: 'nexus-vpc' as const, peerLinkA1: 'Ethernet1/53' } },
    { device: vpc.device },
    { ...vpc, deployment: { ...vpc.deployment!, kind: 'nexus-vpc' as const, prepReviewed: true } },
  ]) {
    const rejected = await runAssistantDesignTurn(turn(vpcQuestion), planner(patch));
    assert.equal(rejected.progress.pendingFrom, 'turn');
    assert.equal(rejected.workspace, workspace);
  }
  const unsupported = await runAssistantDesignTurn(turn('Cấu hình stack C1000-24T-4G-L 15.2(7)E14 hostname SW-A'),
    async () => assert.fail('an unavailable stack must be resolved before contacting a planner'));
  assert.match(unsupported.message, /catalog/);
  assert.equal(unsupported.workspace, workspace);
});

test('an ordinary two-member Catalyst StackWise request compiles locally with ports from both members', async () => {
  const request = 'Cấu hình stack 2 switch C9300-24T 17.15.6 hostname SW-STACK, VLAN 20 USERS, cổng Gi1/0/1 access VLAN 20, cổng Gi2/0/1 access VLAN 20.';
  const noProvider = async () => assert.fail('a complete local stack design must not call the planner');
  const result = await runAssistantDesignTurn({ ...turn(request), offline: true }, noProvider);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.deployment?.kind, 'cisco-stackwise');
  const generated = evaluateWorkspace(result.workspace).result;
  const cli = generated.previewBlocks.map(block => block.cli).join('\n');
  assert.match(cli, /interface Gi1\/0\/1/);
  assert.match(cli, /interface Gi2\/0\/1/);
  assert.ok(generated.files.every(file => !file.name.includes('stack-interfaces')));
  const held = await runAssistantDesignTurn(turn(request.replace('2 switch', '3 switch')), noProvider);
  assert.match(held.message, /2 member/);
  assert.equal(held.workspace, workspace);
});

test('VSX and PAN-OS VM HA retain non-default topology ports from a hosted plan', async () => {
  const vsx = await runAssistantDesignTurn(turn('Cấu hình VSX JL624A 10.16.1060 hostname CX-A, peer CX-B, system MAC 02:00:00:00:01:00. ISL cổng 1/1/51 và 1/1/52 hai đầu, keepalive 1/1/40 hai đầu dùng 192.0.2.1/31.'),
    planner({ device: { model: 'JL624A', version: '10.16.1060', hostname: 'CX-A' },
      deployment: { kind: 'aruba-vsx', peerHostname: 'CX-B', systemMac: '02:00:00:00:01:00', keepalivePrimary: '192.0.2.1/31',
        islA1: '1/1/51', islA2: '1/1/52', islB1: '1/1/51', islB2: '1/1/52', keepalivePortA: '1/1/40', keepalivePortB: '1/1/40' } }));
  assert.equal(vsx.progress.pendingFrom, undefined, vsx.message);
  const vsxCli = evaluateWorkspace(vsx.workspace).result.previewBlocks.map(block => block.cli).join('\n');
  assert.match(vsxCli, /interface 1\/1\/51/);
  assert.match(vsxCli, /interface 1\/1\/40/);

  const pan = await runAssistantDesignTurn(turn('Cấu hình HA Palo Alto VM-100-ESXi PAN-OS 11.2.16-h2 hostname PAN-A, peer PAN-B, group ID 7, management 192.0.2.11/24 và 192.0.2.12/24 gateway 192.0.2.1. HA1 backup ethernet1/5 dùng 198.51.100.5/30, HA2 ethernet1/6.'),
    planner({ device: { model: 'VM-100-ESXi', version: '11.2.16-h2', hostname: 'PAN-A' },
      deployment: { kind: 'panos-ha', peerHostname: 'PAN-B', groupId: '7', managementA: '192.0.2.11/24', managementB: '192.0.2.12/24',
        gatewayA: '192.0.2.1', ha1BackupA: '198.51.100.5/30', vmHa1BackupPort: 'ethernet1/5', vmHa2Port: 'ethernet1/6' } }));
  assert.equal(pan.progress.pendingFrom, undefined, pan.message);
  const panCli = evaluateWorkspace(pan.workspace).result.previewBlocks.map(block => block.cli).join('\n');
  assert.match(panCli, /ha1-backup port ethernet1\/5/);
  assert.match(panCli, /ha2 port ethernet1\/6/);
});

test('a nested OOB design is editable without forwarding live HA observations or configuration evidence', () => {
  const setup = applyAssistantWorkspacePatch(workspace, {
    device: { model: 'FG-200F', version: '7.6.7', build: '3704', hostname: 'FG-A' },
    deployment: { kind: 'fortigate-ha', peerHostname: 'FG-B', groupName: 'LAB-PAIR', groupId: '41',
      oob: { port: 'mgmt', addressA: '192.0.2.11/24', addressB: '192.0.2.12/24', gateway: '192.0.2.1' } },
  });
  assert.equal(setup.rejected, false);
  const current = setup.workspace.project.deployment;
  assert.equal(current?.kind, 'fortigate-ha');
  if (current?.kind !== 'fortigate-ha') return;
  current.haPrepReviewed = true;
  current.oobJoined = true;
  const context = buildAssistantContext(setup.workspace, emptySwitchBatch(), 'device', 'Đổi IP quản trị A');
  assert.deepEqual(context.currentDesign?.deployment?.oob, current.oob);
  assert.ok(!Object.hasOwn(context.currentDesign?.deployment ?? {}, 'haPrepReviewed'));
  assert.ok(!Object.hasOwn(context.currentDesign?.deployment ?? {}, 'oobJoined'));
});

test('a FortiLink work order binds each firmware and build to the correct device', async () => {
  const text = 'Tạo FortiLink FG-201G FortiOS 7.6.8 build 3744 hostname FG-A, quản lý FortiSwitch FS-424E FortiSwitchOS 7.6.8 build 1164. Nối x1 tới port25, VLAN 20 USERS, port1 access VLAN 20.';
  const patch: AssistantWorkspacePatch = { device: { model: 'FG-201G', hostname: 'FG-A' }, deployment: {
    kind: 'fortilink-managed', switchModel: 'FS-424E', switchVersion: '7.6.8', switchBuild: '1164',
    fortigatePort: 'x1', switchPort: 'port25', vlans: '20,USERS', ports: 'port1,access,20',
  } };
  const result = await runAssistantDesignTurn(turn(text), planner(patch));
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.device.build, '3744');
  assert.equal(result.workspace.project.deployment?.kind === 'fortilink-managed' && result.workspace.project.deployment.switchBuild, '1164');
  const generated = evaluateWorkspace(result.workspace).result;
  assert.ok(generated.previewBlocks.some(({ cli }) => /set switch-controller enable/.test(cli)));
  assert.ok(generated.previewBlocks.some(({ cli }) => /edit "USERS"[\s\S]*set vlanid 20/.test(cli)));
  assert.ok(generated.files.every(({ name }) => !name.endsWith('.cli')));

  const badRelease = await runAssistantDesignTurn(turn(text.replace('7.6.8 build 1164', '7.6.6 build 1137')), planner(patch));
  assert.equal(badRelease.workspace, workspace);
  assert.match(badRelease.message, /FortiSwitchOS 7\.6\.8 build 1164/);
  const badModel = await runAssistantDesignTurn(turn(text), planner({ ...patch,
    deployment: { ...patch.deployment!, kind: 'fortilink-managed', switchModel: 'FS-124F' } }));
  assert.equal(badModel.workspace, workspace);
  assert.match(badModel.message, /SKU FortiSwitch/);
});
