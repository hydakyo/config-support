import { mlagAddressPair, aristaMlagHardware, aristaMlagSetupFiles, mlagLinks } from './aristaMlag.ts';
import { vsxKeepalivePair, vsxPrimarySetupFilename, vsxSecondarySetupFilename } from './arubaVsx.ts';
import { resolveAssistantRelease } from './assistantIntent.ts';
import { applyAssistantWorkspacePatch, assistantHasBlockingErrors } from './assistantPatch.ts';
import { emptySwitchPair, switchPairName, type SwitchPairDesign, type SwitchPairSlot } from './assistantSwitchPairIntent.ts';
import { supportsCatalogTopology } from './catalogTopology.ts';
import type { AristaMlagInput, DeploymentInput, NexusVpcInput, VsxInput } from './deployment.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { vpcSetupFiles } from './nexusVpc.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { vpcKeepalivePair, vpcLinks } from './vpcCatalog.ts';
import { vsxLinks } from './vsxCatalog.ts';

export type SwitchPairDeployment = NexusVpcInput | VsxInput | AristaMlagInput;
export function isSwitchPairDeployment(topology?: DeploymentInput): topology is SwitchPairDeployment {
  return topology?.kind === 'nexus-vpc' || topology?.kind === 'aruba-vsx' || topology?.kind === 'arista-mlag';
}

export const switchPairSetupFiles = {
  'nexus-vpc': vpcSetupFiles, 'aruba-vsx': [vsxPrimarySetupFilename, vsxSecondarySetupFilename], 'arista-mlag': aristaMlagSetupFiles,
} as const;

function keepalivePair(kind: 'nexus-vpc' | 'aruba-vsx', cidr: string) {
  if (kind === 'nexus-vpc') {
    const pair = vpcKeepalivePair(cidr);
    return pair && { a: pair.address, b: pair.peer };
  }
  const pair = vsxKeepalivePair(cidr);
  return pair && { a: pair.primary, b: pair.secondary };
}

export function switchPairFromWorkspace(workspace: WorkspaceDraft): SwitchPairDesign | undefined {
  const { project } = workspace;
  const d = project.deployment;
  if (!isSwitchPairDeployment(d)) return;
  const design = emptySwitchPair(d.kind);
  design.model = project.device.model;
  design.version = project.device.version;
  design.names = { a: project.device.hostname, b: d.peerHostname };
  design.baseline = { dns: project.platform?.dns, ntp: project.platform?.ntp };
  for (const field of ['vlans', 'lags', 'primaryPorts', 'secondaryPorts'] as const) design.network[field] = d[field].split(/\r?\n/);
  const networkGateways = d.kind === 'nexus-vpc' ? d.gateways : d.kind === 'aruba-vsx' ? d.activeGateways : '';
  if (networkGateways) design.network.gateways = networkGateways.split(/\r?\n/);
  const ports = (first?: string, second?: string) => first && second ? `${first}+${second}` : undefined;
  if (d.kind === 'aruba-vsx') {
    design.systemMac = d.systemMac;
    design.peerLink.id = d.islLag;
    design.peerLink.ports = { a: ports(d.islA1, d.islA2), b: ports(d.islB1, d.islB2) };
  } else {
    design.domain = d.domainId;
    design.peerLink.id = d.peerLinkId;
    design.peerLink.ports = { a: ports(d.peerLinkA1, d.peerLinkA2), b: ports(d.peerLinkB1, d.peerLinkB2) };
  }
  if (d.kind === 'arista-mlag') {
    design.peerLink.vlan = d.peerVlanId;
    design.peerLink.addresses = { a: d.peerAddress };
    design.keepalive = { mode: 'management', ports: {}, addresses: { a: d.heartbeatA, b: d.heartbeatB }, vrf: d.heartbeatVrf };
  } else if (d.keepaliveMode === 'management') {
    design.keepalive = { mode: 'management', ports: {}, addresses: { a: d.oobAddressA, b: d.oobAddressB } };
  } else {
    design.keepalive = { mode: 'direct', ports: { a: d.keepalivePortA, b: d.keepalivePortB }, addresses: { a: d.keepalivePrimary } };
  }
  return design;
}

// Use the same port numbers and IP derivation as the generated setup and checklist.
export function switchPairWiring(device: DeviceCatalogEntry, settings: SwitchPairDeployment, hostname: string) {
  let endpoints: readonly [readonly string[], readonly string[]];
  let keepalive: string;
  let id: string;
  if (settings.kind === 'arista-mlag') {
    const links = mlagLinks(settings, aristaMlagHardware(device));
    const subnet = mlagAddressPair(settings.peerAddress);
    endpoints = links.ports;
    id = `${links.iface} · VLAN điều khiển ${links.vlan}${subnet ? ` · ${subnet.a}/30 ↔ ${subnet.b}/30` : ''}`;
    keepalive = `Heartbeat OOB · ${hostname} ${settings.heartbeatA} ↔ ${settings.peerHostname} ${settings.heartbeatB} · VRF ${settings.heartbeatVrf || 'default'}`;
  } else {
    const vpc = settings.kind === 'nexus-vpc' ? vpcLinks(settings, device) : undefined;
    const vsx = settings.kind === 'aruba-vsx' ? vsxLinks(device, settings) : undefined;
    const links = vpc ?? vsx!;
    endpoints = vpc ? [vpc.peers[0].linkPorts, vpc.peers[1].linkPorts] : [vsx!.peers[0].isl, vsx!.peers[1].isl];
    id = vpc ? `Peer-link Po${links.id}` : `ISL LAG ${links.id}`;
    const direct = keepalivePair(settings.kind, settings.keepalivePrimary);
    const first = links.management ? settings.oobAddressA : direct && direct.a + '/31';
    const second = links.management ? settings.oobAddressB : direct && direct.b + '/31';
    keepalive = `Keepalive · ${hostname} ${links.peers[0].keepalivePort} ${first ?? 'TBD'} ↔ ${settings.peerHostname} ${links.peers[1].keepalivePort} ${second ?? 'TBD'} · VRF ${links.vrf}`;
  }
  return [`${switchPairName[settings.kind]} · ${id}`, ...endpoints[0].map((port, index) =>
    `${hostname} ${port} ↔ ${settings.peerHostname} ${endpoints[1][index]}`), keepalive].join('\n');
}

type Result = { workspace: WorkspaceDraft; message: string; slot?: never } | { workspace?: never; message: string; slot?: SwitchPairSlot };

export function compileSwitchPairChat(design: SwitchPairDesign, current: WorkspaceDraft): Result {
  const { kind, model, version, names, peerLink, keepalive, network } = design;
  const name = switchPairName[kind];
  if (!model) return { message: `Anh dùng SKU nào cho cả hai switch ${name}?` };
  if (!version) return { message: `Hai ${model} dùng đúng release nào?`, slot: { field: 'firmware' } };
  const resolved = resolveAssistantRelease(model, { version });
  if (!resolved.entry) return { message: resolved.question, slot: { field: 'firmware' } };
  const entry = resolved.entry;
  if (!supportsCatalogTopology(entry, kind)) return { message: `Catalog chưa có ${name} cho ${model} ${version}. Chọn đúng SKU và release của cặp.` };
  for (const side of ['a', 'b'] as const) {
    if (!names[side]) return { message: `Hostname node ${side.toUpperCase()} là gì?`, slot: { field: 'hostname', side } };
  }
  if (kind === 'aruba-vsx' && !design.systemMac) return { message: 'System MAC unicast locally administered của cặp VSX là gì?', slot: { field: 'mac' } };
  if (kind !== 'aruba-vsx' && !design.domain) return { message: `Domain ID của cặp ${name} là gì?`, slot: { field: 'domain' } };
  if ((kind === 'aruba-vsx' && design.domain) || (kind !== 'aruba-vsx' && design.systemMac)) {
    return { message: `Dùng ${kind === 'aruba-vsx' ? 'System MAC' : 'Domain ID'} cho ${name}. Kiểm tra lại định danh của cặp.` };
  }
  if (kind !== 'arista-mlag' && (peerLink.vlan || peerLink.addresses.a || peerLink.addresses.b)) {
    return { message: `Đường ${kind === 'aruba-vsx' ? 'ISL' : 'peer-link'} của ${name} ở Layer 2. Đặt IP trên keepalive riêng.` };
  }
  const patch: Record<string, unknown> = { kind, peerHostname: names.b, ...(kind === 'aruba-vsx'
    ? { systemMac: design.systemMac } : { domainId: design.domain }),
    ...(peerLink.id && { [kind === 'aruba-vsx' ? 'islLag' : 'peerLinkId']: peerLink.id }),
  };
  const knownPorts = portNameMap(entry.ports);
  const peerLabel = kind === 'aruba-vsx' ? 'ISL' : 'Peer-link';
  const sideSelection = [
    { selection: peerLink.ports, count: 2, label: peerLabel, field: 'peer-port', prefix: kind === 'aruba-vsx' ? 'isl' : 'peerLink' },
    ...(kind !== 'arista-mlag' ? [{ selection: keepalive.ports, count: 1, label: 'Keepalive', field: 'keepalive-port', prefix: 'keepalivePort' } as const] : []),
  ] as const;
  for (const group of sideSelection) {
    if (!group.selection.a && !group.selection.b) continue;
    for (const side of ['a', 'b'] as const) {
      const text = group.selection[side];
      const node = side.toUpperCase();
      const slot = { side, field: group.field } as const;
      if (!text) return { message: `${group.label} dùng cổng nào trên node ${node}?`, slot };
      const selected = resolvePortSelection(text, knownPorts, entry.os);
      if (typeof selected === 'string') return { message: `${group.label} node ${node} · ${selected}`, slot };
      if (selected.names.length !== group.count) return { message: `${group.label} cần ${group.count} cổng trên mỗi node. Chọn lại cổng node ${node}.`, slot };
      selected.names.forEach((port, index) => { patch[`${group.prefix}${node}${group.count === 2 ? index + 1 : ''}`] = port; });
    }
  }
  if (kind === 'arista-mlag') {
    const opposite = peerLink.addresses.b && mlagAddressPair(peerLink.addresses.b);
    const address = peerLink.addresses.a || (opposite ? opposite.b + '/30' : '');
    const subnet = mlagAddressPair(address);
    if (!subnet) return { message: 'Nhập IPv4 host /30 của node A trên peer-link MLAG.', slot: { field: 'peer-ip', side: 'a' } };
    if (peerLink.addresses.b && (!opposite || opposite.a !== subnet.b)) return { message: `Đầu B của peer-link phải khớp ${subnet.b}/30. Kiểm tra hai địa chỉ.` };
    patch.peerAddress = address;
    if (peerLink.vlan) patch.peerVlanId = peerLink.vlan;
  }
  if (kind === 'arista-mlag' || keepalive.mode === 'management') {
    if (keepalive.ports.a || keepalive.ports.b) return { message: 'Chế độ OOB dùng địa chỉ quản trị đã cấu hình. Gửi địa chỉ OOB riêng của A và B.' };
    for (const side of ['a', 'b'] as const) {
      if (!keepalive.addresses[side] || keepalive.addresses[side]!.includes('/')) return {
        message: `IPv4 OOB đã cấu hình của node ${side.toUpperCase()} là gì?`, slot: { field: 'keepalive-ip', side },
      };
    }
    if (kind === 'arista-mlag') {
      Object.assign(patch, { heartbeatA: keepalive.addresses.a, heartbeatB: keepalive.addresses.b, heartbeatVrf: keepalive.vrf ?? '' });
    } else {
      const vrf = kind === 'nexus-vpc' ? 'management' : 'mgmt';
      if (keepalive.vrf && keepalive.vrf.toLowerCase() !== vrf) return { message: `Keepalive OOB của ${name} dùng VRF ${vrf}.` };
      Object.assign(patch, { keepaliveMode: 'management', oobAddressA: keepalive.addresses.a, oobAddressB: keepalive.addresses.b, keepalivePrimary: '' });
    }
  } else {
    const b = keepalive.addresses.b && keepalivePair(kind, keepalive.addresses.b);
    const address = keepalive.addresses.a || (b ? b.b + '/31' : '');
    const pair = keepalivePair(kind, address);
    if (!pair) return { message: 'Keepalive nối trực tiếp dùng IPv4 /31 của node A. Anh dùng địa chỉ nào?', slot: { field: 'keepalive-ip', side: 'a' } };
    if (keepalive.addresses.b && (!b || b.a !== pair.b)) return { message: `Keepalive node B phải khớp ${pair.b}/31. Kiểm tra lại hai đầu.` };
    Object.assign(patch, { keepaliveMode: 'direct', keepalivePrimary: address });
  }
  for (const field of ['vlans', 'primaryPorts', 'secondaryPorts', 'lags'] as const) if (network[field]) patch[field] = network[field].join('\n');
  if (network.gateways) patch[kind === 'aruba-vsx' ? 'activeGateways' : 'gateways'] = network.gateways.join('\n');
  const applied = applyAssistantWorkspacePatch(current, { device: { vendor: entry.vendor, model, version: entry.version, build: entry.build,
    hardwareRevision: entry.hardwareRevision, hostname: names.a! }, deployment: { ...patch, kind },
    platform: Object.fromEntries(Object.entries(design.baseline).filter(([, value]) => value !== undefined)) as Record<string, string> });
  if (applied.rejected || assistantHasBlockingErrors(applied.issues)) return { message: applied.issues.map(({ message }) => message).join('\n') };
  const next = applied.workspace;
  const settings = next.project.deployment;
  if (!isSwitchPairDeployment(settings)) return { message: `Chưa xác định được cấu hình cho ${name}.` };
  const changed = JSON.stringify(next) !== JSON.stringify(current);
  const workspace = changed ? { ...next, project: { ...next.project, deployment: { ...settings,
    prepReviewed: undefined, observation: undefined, reviewed: undefined } } } : next;
  const result = evaluateWorkspace(workspace).result;
  const errors = result.issues.filter(issue => assistantHasBlockingErrors([issue]));
  if (errors.length) return { message: [...new Set(errors.map(({ message }) => message))].slice(0, 5).join('\n') };
  if (!result.previewBlocks.length) return { message: 'Chưa có CLI theo dữ kiện đã nhập.' };
  return { workspace, message: `${name} · ${model} ${version} · ${names.a} và ${names.b}. CLI hai node đã có trong khung xem trước. Nhắn “Xem đấu nối cặp switch” để đối chiếu đường nối trước khi xuất.` };
}
