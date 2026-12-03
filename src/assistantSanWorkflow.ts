import { resolveAssistantRelease } from './assistantIntent.ts';
import type { SanChatDesign, SanChatSlot, SanSide } from './assistantSanIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import { sameDeviceTarget } from './deviceIdentity.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { invalidateLiveInterfaceReviews } from './liveInterfaceDesign.ts';
import type { SanAliasEntry, SanZoneDraft } from './liveSanDesign.ts';
import type { DeviceInput, ProjectInput } from './model.ts';
import { isSanDevice, sanFabricSides, sanFileName, sanReviewFields, sanZoningObservationsForDesign, updateSanPlatform } from './platforms/san.ts';
import { isMds9132t, sanMdsOs } from './platforms/sanMds.ts';

const platformFields = {
  ports: 'Ports', vsan: 'Vsan', zoneset: 'Zoneset', management: 'Mgmt', gateway: 'Gateway', ntp: 'Ntp',
  mode: 'MdsZoningMode', module: 'MdsModule',
} as const;
const fabricSides = ['A', 'B'] as const;

export function sanChatHostnames(design?: SanChatDesign) {
  return fabricSides.flatMap(side => design?.fabrics[side]?.hostname ?? []);
}

export function sanChatDesignFromWorkspace(workspace: WorkspaceDraft): SanChatDesign {
  const { project, values } = workspace;
  const platform = project.platform ?? {};
  const sides = sanFabricSides(platform);
  return {
    model: project.device.model, version: project.device.version, mode: sides.length === 2 ? 'dual' : 'single',
    fabrics: Object.fromEntries(sides.map(side => [side, {
      hostname: side === 'A' ? project.device.hostname : platform.sanHostnameB,
      ...Object.fromEntries(Object.entries(platformFields).map(([key, field]) => [key, platform[`san${field}${side}`]])),
    }])),
    aliases: ((values['san-aliases'] ?? []) as SanAliasEntry[]).filter(({ role, name }) => name && (role === 'initiator' || role === 'target'))
      .map(({ name, role, a, b }) => ({ name, role: role as 'initiator' | 'target', A: a, B: sides.length === 2 ? b : undefined })),
    zones: ((values['san-zone'] ?? []) as SanZoneDraft[]).filter(({ initiator, batch, targets }) => (initiator || batch?.initiators.length) && targets.length)
      .map(({ name, initiator, batch, targets, requestedScope }) => ({ name, initiators: batch?.initiators ?? [initiator], targets,
        scope: sides.length === 2 ? requestedScope : 'A', layout: batch?.layout ?? 'per-initiator' })),
  };
}

type CompiledSanChat = { workspace: WorkspaceDraft; message: string; slot?: never } | { workspace?: never; message: string; slot?: SanChatSlot };

export function compileSanChat(design: SanChatDesign, current?: WorkspaceDraft): CompiledSanChat {
  const { model, version, fabrics, aliases, zones } = design;
  if (!model) return { message: 'Cho biết SKU switch SAN dùng chung cho thiết kế. Ví dụ Cisco MDS 9148T hoặc Brocade G610.' };
  if (!version) return { message: `Anh dùng ${model} với firmware nào? Nhập release đang chạy.`, slot: { kind: 'firmware' } };
  const resolved = resolveAssistantRelease(model, { version });
  if (!resolved.entry) return { message: resolved.question, slot: { kind: 'firmware' } };
  const entry = resolved.entry;
  if (!isSanDevice(entry)) return { message: 'Chọn model Fibre Channel trong danh mục Cisco MDS hoặc Fabric OS.' };
  const mds = entry.os === sanMdsOs;
  const needsB = Boolean(fabrics.B || aliases.some(alias => alias.B) || zones.some(zone => zone.scope === 'both' || zone.scope === 'B'));
  if (design.mode === 'single' && needsB) return { message: 'Đã chọn một fabric nhưng có dữ liệu Fabric B. Chọn hai fabric hoặc điều chỉnh phạm vi zoning.' };
  const dual = design.mode === 'dual' || needsB;
  const sides = dual ? fabricSides : [fabricSides[0]];
  for (const side of sides) {
    const fabric = fabrics[side];
    if (!fabric?.hostname) return { message: `Hostname của Fabric ${side} là gì?`, slot: { kind: 'fabric', side, field: 'hostname' } };
    if (!mds && (fabric.vsan || fabric.mode || fabric.module)) {
      return { message: `Fabric ${side} chạy Fabric OS. Khai báo cổng FC và zoning config cho ${entry.product}.` };
    }
    if (mds && !fabric.vsan) return { message: `Fabric ${side} dùng VSAN ID mới nào?`, slot: { kind: 'fabric', side, field: 'vsan' } };
    if (fabric.module && !isMds9132t(entry)) return { message: `Module ${fabric.module} nằm ngoài danh mục của ${entry.product}.` };
    if (!fabric.ports && !(side === 'B' && current?.project.platform?.sanMirrorPortsB === 'yes')) return { message: `Chọn dải cổng FC cho Fabric ${side}. Ví dụ ${entry.ports[0]?.name} hoặc dải tương ứng.`,
      slot: { kind: 'fabric', side, field: 'ports' } };
  }
  if (!zones.length) return { message: 'Chỉ định initiator nào được kết nối tới target nào. Ví dụ “Zone HBA01 tới ARRAY01”.', slot: { kind: 'zone' } };
  const unscoped = aliases.find(alias => alias.unscoped);
  if (dual && unscoped) return { message: `WWPN ${unscoped.unscoped} của ${unscoped.name} thuộc Fabric A hay B?`,
    slot: { kind: 'wwpn-fabric', name: unscoped.name } };
  const conflict = aliases.find(alias => alias.A && alias.unscoped && alias.A.toLowerCase() !== alias.unscoped.toLowerCase());
  if (conflict) return { message: `Alias ${conflict.name} có hai WWPN cho Fabric A. Trả lời bằng WWPN A cần dùng.`,
    slot: { kind: 'wwpn', side: 'A', name: conflict.name } };
  const bindings = aliases.map(alias => ({ ...alias, A: alias.unscoped ?? alias.A }));
  const byName = new Map(bindings.map(alias => [alias.name.toLowerCase(), alias]));
  const zoned = new Set<SanSide>();
  for (const zone of zones) {
    const scope = zone.scope ?? (dual ? 'both' : 'A');
    for (const side of scope === 'both' ? sides : [scope]) {
      zoned.add(side);
      for (const [role, names] of [['initiator', zone.initiators], ['target', zone.targets]] as const) {
        for (const name of names) {
          const alias = byName.get(name.toLowerCase());
          if (!alias) return { message: `Khai báo ${role} ${name} và WWPN của cổng đó trên Fabric ${side}.` };
          if (alias.role !== role) return { message: `Alias ${alias.name} đang có vai trò ${alias.role}. Kiểm tra lại chiều initiator tới target.` };
          if (!alias[side]) return { message: `WWPN của ${alias.name} trên Fabric ${side} là gì?`, slot: { kind: 'wwpn', side, name: alias.name } };
        }
      }
    }
  }
  const unzoned = sides.find(side => !zoned.has(side));
  if (unzoned) return { message: `Bổ sung ít nhất một zone cho Fabric ${unzoned}.`, slot: { kind: 'zone' } };
  const emptyAlias = bindings.find(alias => !alias.A && !alias.B);
  if (emptyAlias) return { message: `Bổ sung WWPN theo fabric cho alias ${emptyAlias.name}.` };

  const device: DeviceInput = { vendor: entry.vendor, model, version: entry.version, build: entry.build,
    hardwareRevision: entry.hardwareRevision, hostname: fabrics.A!.hostname! };
  const previous = current && sameDeviceTarget(current.project.device, device) ? current : undefined;
  const patch: Record<string, string> = { sanMode: dual ? 'dual' : 'single' };
  if (dual) patch.sanHostnameB = fabrics.B!.hostname!;
  for (const side of sides) for (const [field, key] of Object.entries(platformFields)) {
    const value = fabrics[side]?.[field as keyof typeof platformFields];
    if (value !== undefined) patch[`san${key}${side}`] = value;
  }
  if (dual && fabrics.B?.ports) patch.sanMirrorPortsB = '';
  const oldPlatform = previous?.project.platform;
  const platform = updateSanPlatform(oldPlatform, patch);
  const identityChanged = previous?.project.device.hostname !== device.hostname;
  if (identityChanged) for (const field of sanReviewFields.filter(key => key.endsWith('A'))) delete platform[field];
  const project: ProjectInput = {
    ...(previous?.project ?? { profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }),
    device, platform,
  };
  project.sanZoningObservations = sanZoningObservationsForDesign(project.sanZoningObservations, oldPlatform, platform);
  if (identityChanged && project.sanZoningObservations) delete project.sanZoningObservations.A;
  if (identityChanged && project.sanPortLicenseObservations) {
    project.sanPortLicenseObservations = { ...project.sanPortLicenseObservations };
    delete project.sanPortLicenseObservations.A;
  }
  const zoneRows: SanZoneDraft[] = zones.map(({ name, initiators, targets, scope, layout }, index) => ({
    id: index + 1, name, initiator: initiators[0], targets, requestedScope: scope ?? (dual ? 'both' : 'A'),
    ...(!name && { batch: { initiators, layout } }),
  }));
  const next: WorkspaceDraft = { project, values: { ...previous?.values,
    'san-aliases': bindings.map(({ name, role, A, B }, index): SanAliasEntry => ({ id: index + 1, name, role, a: A ?? '', b: B ?? '' })),
    'san-zone': zoneRows,
  } };
  let evaluation = evaluateWorkspace(next);
  if (previous) {
    next.project = invalidateLiveInterfaceReviews(next.project, entry, evaluateWorkspace(previous).live, evaluation.live);
    evaluation = evaluateWorkspace(next);
  }
  const blocking = evaluation.result.issues.filter(issue => issue.severity === 'error' && !issue.pending);
  if (blocking.length) return { message: [...new Set(blocking.map(({ path, message }) => {
    const side = /^platform\.san[A-Za-z]+([AB])$/.exec(path)?.[1];
    return side ? `Fabric ${side} · ${message}` : message;
  }))].slice(0, 4).join('\n') };
  const zoning = new Set([...evaluation.result.files.map(({ name }) => name), ...evaluation.result.previewBlocks.map(({ file }) => file)]);
  if (!sides.every(side => zoning.has(sanFileName(side, 'zoning')))) return { message: 'Hoàn tất alias và zone hợp lệ trên mỗi fabric để sinh CLI.' };
  const names = sides.map(side => `Fabric ${side} · ${fabrics[side]?.hostname}`).join(' và ');
  return { workspace: next, message: `${entry.product} ${version} · ${names}. CLI đã có trong khung xem trước. Nhắn “Xem zoning fabric A” để chọn khối. Nhắn “Kiểm tra fabric A” để lấy lệnh kiểm tra trước khi nạp trên console.` };
}
