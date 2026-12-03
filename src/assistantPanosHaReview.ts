import { normalizeRequest } from './assistantIntent.ts';
import { panosHaWiring } from './assistantPanosHaWorkflow.ts';
import { findDevice } from './catalog.ts';
import type { PanosHaInput } from './deployment.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { panosHaSetupFiles, panosWebHaRows, readPanosPhysicalHaPair, readPanosVmHaPair, readPanosVmHaPreparation,
  supportsPanosHa, updatePanosHaEvidence, usesPanosVmHa, usesPanosWebHa } from './panosHa.ts';
import { panosHaObservationMaxLength, panosHaStateCommand } from './panosHaObservation.ts';
import { panosVmHaCommands, panosVmHaObservationMaxLength, readPanosVmHaJoinedCapture, readPanosVmHaObservation } from './panosVmHaObservation.ts';

type ReviewOrder = { kind: 'wiring' | 'web' | 'vm-prep' | 'pair' | 'confirm-prep' } | { kind: 'confirm-active' | 'confirm-network'; hostname: string };
type ReviewResult = { message: string; workspace?: WorkspaceDraft; error?: string };
interface CaptureStep {
  title: string;
  detail: string;
  commands: readonly string[];
  maxLength: number;
  read: (raw: string) => ReviewResult | { capture: CaptureStep };
}

export function requestedPanosHaReview(raw: string): ReviewOrder | undefined {
  const text = normalizeRequest(raw.trim()).replace(/[.!?]+$/, '');
  if (/^(?:xem|kiem tra) (?:dau noi|day ha) (?:palo alto|pan-os)$/.test(text)) return { kind: 'wiring' };
  if (/^xem (?:bang|thong so) ha web ui$/.test(text)) return { kind: 'web' };
  if (/^(?:kiem tra|doi chieu|doc) (?:vnic ha|hai vm truoc khi ghep)$/.test(text)) return { kind: 'vm-prep' };
  if (/^(?:kiem tra|doi chieu|doc|xac minh) (?:trang thai )?ha(?: palo alto| pan-os)?$/.test(text)) return { kind: 'pair' };
  if (/^xac nhan chuan bi ha(?: palo alto| pan-os)?$/.test(text)) return { kind: 'confirm-prep' };
  const active = /^xac nhan active ([a-z0-9-]+)$/.exec(text);
  if (active) return { kind: 'confirm-active', hostname: active[1] };
  const network = /^xac nhan cong du lieu ([a-z0-9-]+) da san sang$/.exec(text);
  if (network) return { kind: 'confirm-network', hostname: network[1] };
}

export function reviewPanosHaChat(workspace: WorkspaceDraft, order: ReviewOrder): ReviewResult | { capture: CaptureStep } {
  const project = workspace.project;
  const device = findDevice(project.device);
  const settings = project.deployment;
  if (settings?.kind !== 'panos-ha' || !device || !supportsPanosHa(device)) {
    return { message: 'Hoàn tất thiết kế Palo Alto HA theo model và firmware trước khi đối chiếu.' };
  }
  const hostname = project.device.hostname;
  const vm = usesPanosVmHa(device);
  const patched = (deployment: PanosHaInput): WorkspaceDraft => ({ ...workspace, project: updatePanosHaEvidence(project, deployment) });
  const clearPair = (clearVmMapping = false) => patched({ ...settings, prepReviewed: undefined, observation: undefined, reviewed: undefined,
    ...(clearVmMapping && { vmPreparation: undefined }) });
  const files = (next: WorkspaceDraft) => evaluateWorkspace(next).result.files;
  const activeName = (side: 'a' | 'b') => side === 'a' ? hostname : settings.peerHostname;
  const fromPair = (observation: NonNullable<PanosHaInput['observation']>, vmPreparation = settings.vmPreparation): ReviewResult => {
    const active = activeName(observation.active);
    return { workspace: patched({ ...settings, observation, vmPreparation, prepReviewed: undefined, reviewed: undefined }),
      message: `Active đang là ${active}. Hai node báo đồng bộ. Đối chiếu cả ba đường HA, candidate và snapshot hai node, rồi nhắn “Xác nhận Active ${active}”.` };
  };

  if (order.kind === 'wiring') return { message: panosHaWiring(device, settings, hostname) };
  if (order.kind === 'web') return { message: usesPanosWebHa(device)
    ? ['Mode · A Active/Passive · B Active/Passive', ...panosWebHaRows(device, settings).map(([name, a, b]) => `${name} · A ${a} · B ${b}`)].join('\n')
    : 'Profile này có candidate HA trên CLI. Nhắn “Xem đấu nối Palo Alto” để xem cổng và địa chỉ từng đường.' };
  if (order.kind === 'confirm-prep') {
    const ready = patched({ ...settings, prepReviewed: true });
    const prepared = new Set(files(ready).map(file => file.name));
    if (!panosHaSetupFiles.every(name => prepared.has(name))) {
      return { message: settings.observation ? `Cặp đã ghép. Kiểm tra trạng thái rồi xác nhận node Active trước khi xuất tệp sau ghép.`
        : vm ? 'Cần ánh xạ vNIC hợp lệ của cả hai VM. Nhắn “Kiểm tra vNIC HA”.' : 'Đối chiếu lại model, MGT và các đường HA trong thiết kế.' };
    }
    return { workspace: ready, message: `Đã ghi nhận đối chiếu trước ghép. Hai candidate cho ${hostname} và ${settings.peerHostname} đã sẵn sàng trong ZIP. Sau khi ghép và đồng bộ, nhắn “Kiểm tra HA Palo Alto”.` };
  }
  if ('hostname' in order) {
    const observed = settings.observation;
    if (!observed) return { message: 'Cần đọc trạng thái đồng bộ và vai trò từ hai console. Nhắn “Kiểm tra HA Palo Alto”.' };
    const active = activeName(observed.active);
    if (order.hostname !== active.toLowerCase()) return { message: `Bản đọc xác định Active là ${active}. Xác nhận đúng node này hoặc đọc lại sau khi failover.` };
    if (order.kind === 'confirm-active') {
      const next = patched({ ...settings, reviewed: true });
      if (!files(next).some(file => file.name === '03-panos-ha-active-baseline.cli')) return { message: 'Còn điều kiện của cặp HA cần đối chiếu trước khi tải baseline.' };
      return { workspace: next, message: `Đã ghi nhận đối chiếu Active ${active}. Baseline theo vai trò đã có trong ZIP.${!vm && !usesPanosWebHa(device)
        ? ` Sau khi kiểm tra cổng, zone, virtual wire và phụ thuộc trên ${active}, nhắn “Xác nhận cổng dữ liệu ${active} đã sẵn sàng”.` : ''}` };
    }
    if (!settings.reviewed) return { message: `Nhắn “Xác nhận Active ${active}” sau khi đối chiếu cặp.` };
    if (project.platform?.defaults === 'removeFactoryVwire') return { message: 'Thiết kế đang có bước dọn virtual wire. Mở Rà soát để đối chiếu và lấy đúng tệp dọn theo trình tự.' };
    const next = { ...workspace, project: { ...project, platform: { ...project.platform, defaults: 'reviewed' } } };
    if (!files(next).some(file => file.name === '06-panos-ha-active-network.cli')) return { message: 'Thiết kế hiện chưa có candidate mạng đủ điều kiện xuất CLI.' };
    return { workspace: next, message: `Candidate mạng dùng chung đã sẵn sàng trong ZIP, nạp trên Active ${active} theo checklist.` };
  }

  if (order.kind === 'vm-prep' && !vm) return { message: 'Cặp vật lý dùng sơ đồ theo model. Nhắn “Xem đấu nối Palo Alto” để đối chiếu các đường HA.' };
  if (!vm) return { capture: {
    title: 'Đọc trạng thái Palo Alto HA từ hai console', maxLength: panosHaObservationMaxLength,
    commands: [panosHaStateCommand], detail: `Dán cả hai kết quả từ ${hostname} và ${settings.peerHostname} sau khi cặp đã đồng bộ. Giữ dòng lệnh, hostname, thụt đầu dòng và dấu nhắc cuối.`,
    read(raw) {
      const observed = readPanosPhysicalHaPair(raw, device, settings, hostname);
      if ('error' in observed) return { workspace: clearPair(), message: '', error: observed.error };
      return fromPair(observed);
    },
  } };
  const beforeJoin = order.kind === 'vm-prep';
  const commands = beforeJoin ? panosVmHaCommands : [...panosVmHaCommands, panosHaStateCommand];
  const nodeCapture = (side: 'a' | 'b', first?: string): CaptureStep => ({
    title: `${beforeJoin ? 'Đọc ánh xạ vNIC' : 'Đọc trạng thái HA VM-Series'} · Node ${side.toUpperCase()} · ${activeName(side)}`,
    detail: `Dán nhóm lệnh đầy đủ từ console riêng của node ${side.toUpperCase()}. Giữ dòng lệnh và dấu nhắc cuối.`,
    commands, maxLength: panosVmHaObservationMaxLength,
    read(raw) {
      if (side === 'a') {
        const checked = beforeJoin ? readPanosVmHaObservation(raw, device) : readPanosVmHaJoinedCapture(raw, device);
        if ('error' in checked) return { workspace: clearPair(beforeJoin), message: '', error: checked.error };
        return { capture: nodeCapture('b', raw) };
      }
      const pair = { a: first ?? '', b: raw };
      if (beforeJoin) {
        const checked = readPanosVmHaPreparation(pair, device);
        if ('error' in checked) return { workspace: clearPair(true), message: '', error: checked.error };
        return { workspace: patched({ ...settings, vmPreparation: checked.preparation, prepReviewed: undefined, observation: undefined, reviewed: undefined }),
          message: 'Đã đọc hai VM cùng profile, serial riêng và danh sách vNIC tương ứng. Đối chiếu mapping HA trên hypervisor rồi nhắn “Xác nhận chuẩn bị HA Palo Alto”.' };
      }
      const checked = readPanosVmHaPair(pair, device, settings, hostname);
      if ('error' in checked) return { workspace: clearPair(), message: '', error: checked.error };
      return fromPair(checked.observation, checked.preparation);
    },
  });
  return { capture: nodeCapture('a') };
}
