import type { PanosHaChatDesign, PanosHaChatSlot } from './assistantPanosHaIntent.ts';
import { normalizeRequest, resolveAssistantRelease } from './assistantIntent.ts';
import { applyAssistantWorkspacePatch, assistantHasBlockingErrors } from './assistantPatch.ts';
import type { PanosHaInput } from './deployment.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import type { PanosEntryRow } from './livePanosDesign.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { panosBranchHaPorts, panosHaLinkPair, panosHaPortLabel, panosHaProfile, panosHaSetupFiles, panosHaVersions, supportsPanosHa,
  updatePanosHaEvidence, usesPanosVmHa, usesPanosWebHa } from './panosHa.ts';
import { parseCidr } from './validator.ts';

const baselineFields = ['dnsPrimary', 'dnsSecondary', 'ntpPrimary', 'ntpSecondary', 'idleMinutes'] as const;
const linkFields = { ha1: 'ha1A', 'ha1-backup': 'ha1BackupA', ha2: 'ha2A' } as const;

export function panosHaChatHostnames(design?: PanosHaChatDesign) {
  return [design?.nodes.a?.hostname, design?.nodes.b?.hostname].filter((name): name is string => Boolean(name));
}

export function panosHaChatFromWorkspace(workspace: WorkspaceDraft): PanosHaChatDesign | undefined {
  const { project, values } = workspace;
  const deployment = project.deployment;
  if (deployment?.kind !== 'panos-ha') return;
  const d = deployment;
  const link = (address: string, port?: string) => ({ a: address || undefined, port: port || undefined });
  return {
    model: project.device.model, version: project.device.version, groupId: d.groupId, heartbeatBackup: d.heartbeatBackup,
    nodes: {
      a: { hostname: project.device.hostname, management: d.managementA, gateway: d.gatewayA, priority: d.priorityA },
      b: { hostname: d.peerHostname, management: d.managementB, gateway: d.gatewayB, priority: d.priorityB },
    },
    links: { ha1: link(d.ha1A), 'ha1-backup': link(d.ha1BackupA, d.vmHa1BackupPort ?? d.ha1BackupPort),
      ha2: link(d.ha2A, d.vmHa2Port ?? d.ha2Port) },
    baseline: Object.fromEntries(baselineFields.flatMap(key => project.platform?.[key] ? [[key, project.platform[key]]] : [])),
    rows: (values['panos-rows'] as PanosEntryRow[] | undefined) ?? [],
  };
}

type Result = { workspace: WorkspaceDraft; message: string; slot?: never } | { workspace?: never; message: string; slot?: PanosHaChatSlot };

function networkGateSlot(path: string): PanosHaChatSlot | undefined {
  const field = /^deployment\.(management|gateway|priority)([AB])$/.exec(path);
  if (field) return { field: field[1] as 'management' | 'gateway' | 'priority', side: field[2].toLowerCase() as 'a' | 'b' };
  if (path === 'deployment.peerHostname') return { field: 'hostname', side: 'b' };
  if (path === 'device.hostname') return { field: 'hostname', side: 'a' };
  if (path === 'deployment.groupId') return { field: 'groupId' };
}

export function panosHaWiring(device: DeviceCatalogEntry, settings: PanosHaInput, hostname: string) {
  const profile = panosHaProfile(device, settings);
  return profile.links.map(link => {
    const port = panosHaPortLabel(link.port) || 'TBD';
    const pair = link.addressing === 'pair' ? panosHaLinkPair(settings[link.key]) : undefined;
    const addresses = pair ? ` · ${pair.address}/30 ↔ ${pair.peer}/30`
      : link.addressing === 'mgt' ? ` · ${settings.managementA} ↔ ${settings.managementB}` : '';
    return `${link.name} · ${hostname} ${port} ↔ ${settings.peerHostname} ${port}${addresses} · ${link.cable}`;
  }).join('\n');
}

export function compilePanosHaChat(design: PanosHaChatDesign, current: WorkspaceDraft): Result {
  const { model, version } = design;
  if (!model) return { message: 'Cho biết SKU của hai firewall cùng model. Ví dụ PA-440 hoặc VM-100-ESXi.' };
  if (!version) return { message: `Hai ${model} dùng đúng release PAN-OS nào?`, slot: { field: 'version' } };
  const resolved = resolveAssistantRelease(model, { version });
  if (!resolved.entry) return { message: resolved.question, slot: { field: 'version' } };
  const entry = resolved.entry;
  if (!supportsPanosHa(entry)) {
    const releases = panosHaVersions(entry);
    return { message: releases.length ? `Danh mục HA của ${model} hỗ trợ ${releases.join(', ')}. Nhập release đang triển khai.`
      : `Catalog chưa có profile Palo Alto HA cho ${model}. Nêu SKU hoặc profile VM-Series ESXi/KVM đã hỗ trợ.`,
      ...(releases.length ? { slot: { field: 'version' as const } } : {}) };
  }
  if (!design.groupId) return { message: 'Cặp Palo Alto dùng HA Group ID nào từ 1 đến 63?', slot: { field: 'groupId' } };
  const { a, b } = design.nodes;
  for (const [side, node] of [['a', a], ['b', b]] as const) {
    if (!node?.hostname) return { message: `Hostname node ${side.toUpperCase()} là gì?`, slot: { side, field: 'hostname' } };
    if (!node.management) return { message: `IPv4/CIDR MGT của ${node.hostname} là gì?`, slot: { side, field: 'management' } };
  }
  if (!a?.gateway) return { message: `Gateway MGT của ${a?.hostname} là gì?`, slot: { side: 'a', field: 'gateway' } };
  if (usesPanosWebHa(entry) && design.rows.length) {
    return { message: `${entry.version} cấu hình mạng qua Web UI. Dùng yêu cầu dựng cặp và baseline riêng để lấy candidate quản trị và bảng HA.` };
  }
  const vm = usesPanosVmHa(entry);
  const catalog = panosHaProfile(entry);
  const backup = design.links['ha1-backup']?.port;
  const data = design.links.ha2?.port;
  const selectable = catalog.useManagement;
  const portInputs = selectable && vm ? { vmHa1BackupPort: backup, vmHa2Port: data }
    : selectable ? { ha1BackupPort: backup, ha2Port: data } : {};
  const profile = panosHaProfile(entry, portInputs);
  const linkAddresses: Partial<Record<(typeof linkFields)[keyof typeof linkFields], string>> = {};
  for (const link of profile.links) {
    const name = link.kind;
    const supplied = design.links[name];
    if (!link.port) {
      const ports = vm ? entry.ports.filter(port => port.physical).map(port => port.name) : panosBranchHaPorts(entry);
      return { message: `${link.name} cần cổng hợp lệ của ${model}. Chọn ${ports.join(', ')}.`, slot: { field: 'link-port', link: name } };
    }
    if (supplied?.port && supplied.port !== normalizeRequest(panosHaPortLabel(link.port)).replace(/^mgt$/, 'management')) {
      return { message: `${link.name} trên ${model} dùng cổng ${panosHaPortLabel(link.port)}. Đối chiếu lại cổng đã yêu cầu.`, slot: { field: 'link-port', link: name } };
    }
    if (name === 'ha2' && supplied?.transport && supplied.transport !== profile.transport) {
      return { message: `${model} ${version} dùng ${profile.transport.toUpperCase()} cho HA2. Gửi lại đường HA2 với transport tương ứng.` };
    }
    if (link.addressing === 'pair') {
      const bPair = supplied?.b && panosHaLinkPair(supplied.b);
      const address = supplied?.a || (bPair ? bPair.peer + '/30' : '');
      const pair = panosHaLinkPair(address);
      if (!pair) return { message: `${link.name} cần IPv4 host /30 của node A. Anh dùng địa chỉ nào?`, slot: { field: 'link-address', link: name } };
      if (supplied?.b && (!bPair || bPair.address !== pair.peer)) {
        return { message: `${link.name} của node B cần khớp IP còn lại ${pair.peer}/30. Kiểm tra lại hai đầu.` };
      }
      linkAddresses[linkFields[name]] = address;
    } else if (supplied?.a || supplied?.b) {
      return { message: `${link.name} dùng ${link.addressing === 'mgt' ? 'địa chỉ MGT của hai node' : 'Ethernet Layer 2'} theo profile. Ghi “${link.name} không dùng IP riêng” để cập nhật yêu cầu.` };
    }
  }
  const device = { vendor: entry.vendor, model, version: entry.version, build: entry.build,
    hardwareRevision: entry.hardwareRevision, hostname: a.hostname! };
  const same = sameDeviceTarget(current.project.device, device);
  const changed = applyAssistantWorkspacePatch(current, {
    device, platform: design.baseline, values: { 'panos-rows': design.rows },
    deployment: {
      kind: 'panos-ha', peerHostname: b!.hostname!, groupId: design.groupId,
      managementA: a.management!, managementB: b!.management!, gatewayA: a.gateway, gatewayB: b!.gateway ?? '',
      heartbeatBackup: design.heartbeatBackup ?? false,
      ...(a.priority && { priorityA: a.priority }), ...(b!.priority && { priorityB: b!.priority }),
      ...Object.fromEntries(Object.entries(portInputs).filter(([, port]) => port !== undefined)),
      ha1A: '', ha1BackupA: '', ha2A: '', ...linkAddresses,
    },
  });
  if (changed.rejected || changed.issues.some(issue => assistantHasBlockingErrors([issue]))) {
    return { message: changed.issues.map(({ message }) => message).join('\n') };
  }
  let workspace = changed.workspace;
  const deployment = workspace.project.deployment;
  if (deployment?.kind !== 'panos-ha') return { message: 'Chưa xác định được profile HA Active/Passive trong catalog.' };
  const prior = same ? current.project.deployment : undefined;
  const designChanged = !prior || prior.kind !== 'panos-ha' ||
    JSON.stringify(workspace) !== JSON.stringify(current);
  if (designChanged) workspace = { ...workspace, project: updatePanosHaEvidence(workspace.project, { ...deployment,
    prepReviewed: undefined, observation: undefined, reviewed: undefined, vmPreparation: undefined }) };
  const result = evaluateWorkspace(workspace).result;
  const errors = result.issues.filter(issue => assistantHasBlockingErrors([issue]));
  if (errors.length) return { message: [...new Set(errors.map(({ message }) => message))].slice(0, 4).join('\n'),
    slot: networkGateSlot(errors[0].path) };
  const candidate = result.previewBlocks.some(({ file }) => (panosHaSetupFiles as readonly string[]).includes(file)) || deployment.observation;
  if (!candidate) return { message: 'Chưa có CLI HA theo các thông số đã nhập.' };
  const managementA = parseCidr(a.management!);
  const managementB = parseCidr(b!.management!);
  const sharedGateway = !b!.gateway && managementA?.first === managementB?.first ? ` Hai MGT dùng gateway ${a.gateway}.` : '';
  return { workspace, message: `${model} ${version} · ${a.hostname} và ${b!.hostname}.${sharedGateway} CLI đã có trong khung xem trước. Nhắn “Xem đấu nối Palo Alto” để đối chiếu đường HA.${vm ? ' Nhắn “Kiểm tra vNIC HA” để đọc hai VM trước khi ghép.' : ''}` };
}
