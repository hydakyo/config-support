import { normalizeRequest } from './assistantIntent.ts';
import type { SanSide } from './assistantSanIntent.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { isSanDevice, sanFabricPorts, sanFabricSides, sanFileName, sanMdsZoningModeValue, sanPortText, sanPreflight,
  sanZoningObservationsForDesign, sanZoningReadback, updateSanPlatform } from './platforms/san.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { sanPortLicenseStates } from './sanPortLicense.ts';
import { applySanLicenseObservation, applySanZoningObservation, sanLicenseReview } from './sanReview.ts';
import { readSanZoning, sanActiveZoningCommands } from './sanZoningObservation.ts';

type ReviewKind = 'preflight' | 'zoning' | 'license' | 'ports' | 'isolation' | 'release';
type ReviewOrder = { side: SanSide; kind: ReviewKind };
type ReadOnlyCli = { title: string; commands: readonly string[]; detail: string };
type ReviewResult = { message: string; workspace?: WorkspaceDraft; error?: string };
type ReviewInstruction = ReviewResult | { cli: ReadOnlyCli } | { capture: ReadOnlyCli & {
  maxLength: number; read: (text: string) => ReviewResult;
} };

export function requestedSanReview(raw: string): ReviewOrder | undefined {
  const text = normalizeRequest(raw.trim()).replace(/[.!?]+$/, '');
  const isolation = /^xac nhan fabric ([ab]) (?:da |dang )?co lap$/.exec(text);
  if (isolation) return { side: isolation[1].toUpperCase() as SanSide, kind: 'isolation' };
  const release = /^xac nhan fabric ([ab]) da doi chieu cong fc$/.exec(text);
  if (release) return { side: release[1].toUpperCase() as SanSide, kind: 'release' };
  const check = /^(?:kiem tra|doi chieu|xac minh) (?:(zoning(?: active)?|license|giay phep(?: cong)?|cong(?: fc)?) )?fabric ([ab])$/.exec(text);
  if (!check) return;
  const field = check[1];
  return { side: check[2].toUpperCase() as SanSide,
    kind: !field ? 'preflight' : field.startsWith('zoning') ? 'zoning' : field.startsWith('cong') ? 'ports' : 'license' };
}

export function reviewSanChat(workspace: WorkspaceDraft, { side, kind }: ReviewOrder): ReviewInstruction {
  const evaluation = evaluateWorkspace(workspace);
  const { device } = evaluation.result;
  const { project } = workspace;
  const platform = project.platform ?? {};
  const hostname = side === 'A' ? project.device.hostname : platform.sanHostnameB;
  if (!device || !isSanDevice(device) || !sanFabricSides(platform).some(item => item === side) || !hostname) {
    return { message: `Thiết kế đang mở chưa có Fabric ${side}.` };
  }
  const target = `Fabric ${side} · ${hostname}`;
  if (kind === 'preflight') return { cli: { title: `Kiểm tra switch mới · ${target}`, commands: sanPreflight(device),
    detail: `Chạy trên console của ${hostname}. Đối chiếu model, firmware, trạng thái xuất xưởng, chế độ hoạt động và giữ cáp FC, ISL rời. Khi đã đối chiếu, nhắn “Xác nhận fabric ${side} đã cô lập”.` } };

  const withPlatform = (key: string, value: string): WorkspaceDraft => {
    const updated = updateSanPlatform(platform, { [key]: value });
    return { ...workspace, project: { ...project, platform: updated,
      sanZoningObservations: sanZoningObservationsForDesign(project.sanZoningObservations, platform, updated) } };
  };
  if (kind === 'isolation') {
    const portFile = sanFileName(side, 'ports');
    const prepared = evaluation.result.files.some(file => file.name === portFile) || evaluation.result.previewBlocks.some(block => block.file === portFile);
    if (!prepared) return { message: `Hoàn tất hostname và cổng FC hợp lệ của ${target} trước khi ghi nhận cô lập.` };
    return { workspace: withPlatform(`sanIsolated${side}`, 'yes'),
      message: `Đã ghi nhận ${target} đang cô lập. Xem khối chuẩn bị cổng, khai báo và kích hoạt zoning theo các điều kiện của fabric này.` };
  }
  const vsan = platform[`sanVsan${side}`] ?? '';
  const mode = sanMdsZoningModeValue(platform, side) === 'enhanced' ? 'enhanced' : 'basic';
  const activeCommands = sanActiveZoningCommands(device.os, vsan);
  if (kind === 'ports') return { cli: { title: `Kiểm tra cổng FC · ${target}`,
    commands: sanZoningReadback(device, vsan, mode).filter(command => !activeCommands.includes(command)),
    detail: `Đối chiếu cổng đã chọn ở trạng thái tắt, đúng fabric và cấu hình F-port. Nhắn “Kiểm tra giấy phép fabric ${side}” để Assistant đọc license.` } };

  const activationReady = evaluation.result.files.some(file => file.name === sanFileName(side, 'activate'));
  if (kind === 'zoning') {
    if (!activationReady) return { message: `Hoàn tất kiểm tra switch mới của ${target} trước khi đọc zoning active.` };
    return { capture: { title: `Đọc zoning active · ${target}`, commands: activeCommands, maxLength: 4_194_304,
      detail: 'Chạy nhóm lệnh sau khi kích hoạt zoning. Với Enhanced, đọc sau commit. Giữ cả dòng lệnh và dấu nhắc cuối.',
      read(text) {
        const checked = readSanZoning(text, device, hostname, vsan, mode);
        if ('error' in checked) {
          const locked = withPlatform(`sanActive${side}`, '');
          return { workspace: { ...locked, project: applySanZoningObservation(locked.project, side) }, error: checked.error, message: '' };
        }
        const next = { ...workspace, project: applySanZoningObservation(project, side, checked.observation) };
        const { result } = evaluateWorkspace(next);
        const findings = result.sanZoningReview?.[side]?.findings;
        if (!findings) return { error: 'Kết quả đã đọc chưa gắn được với thiết kế đang mở.', message: '' };
        return { workspace: next, message: findings.length ? `${target} · Zoning active lệch thiết kế.\n${findings.join('\n')}`
          : `${target} · Zoning active, WWPN và default deny khớp. Nhắn “Kiểm tra cổng fabric ${side}” để đối chiếu trạng thái FC.` };
      } } };
  }
  const ports = resolvePortSelection(sanPortText(platform, side), portNameMap(sanFabricPorts(device, platform, side), false));
  if (typeof ports === 'string') return { message: `${target} · ${ports}` };
  if (kind === 'license') {
    const license = sanLicenseReview(device, hostname, ports.names);
    return { capture: { title: `Đọc giấy phép FC · ${target}`, commands: license.commands, maxLength: 32_000,
      detail: 'Giữ dòng lệnh và dấu nhắc cuối trên chính console của fabric này.',
      read(text) {
        const checked = license.read(text);
        if ('error' in checked) {
          const previous = project.sanPortLicenseObservations?.[side];
          const invalid = previous && { targetKey: previous.targetKey, chassisSerial: previous.chassisSerial, states: new Map() };
          return { workspace: { ...workspace, project: applySanLicenseObservation(project, device, side, invalid) }, error: checked.error, message: '' };
        }
        const next = { ...workspace, project: applySanLicenseObservation(project, device, side, checked.observation) };
        const unresolved = ports.names.filter(port => checked.observation.states.get(port) !== 'assigned');
        return { workspace: next, message: unresolved.length
          ? `${target} · Các cổng chưa có bằng chứng đã cấp phép gồm ${unresolved.join(', ')}.`
          : `${target} · Đã đối chiếu giấy phép cho ${ports.names.length} cổng đã chọn.` };
      } } };
  }
  const observations = evaluation.result.sanZoningReview?.[side]?.findings;
  if (!activationReady || !observations || observations.length) return { message: `Cần kết quả zoning khớp thiết kế. Nhắn “Kiểm tra zoning fabric ${side}”.` };
  const licenses = sanPortLicenseStates(project.sanPortLicenseObservations?.[side], device, hostname);
  if (!licenses || ports.names.some(port => licenses.get(port) !== 'assigned')) return { message: `Cần giấy phép của toàn bộ cổng FC đã chọn. Nhắn “Kiểm tra giấy phép fabric ${side}”.` };
  const next = withPlatform(`sanActive${side}`, 'yes');
  const updated = evaluateWorkspace(next).result;
  if (!updated.files.some(file => file.name === sanFileName(side, 'enable'))) {
    return { message: updated.issues.find(issue => issue.severity === 'error' && issue.path.endsWith(side))?.message ??
      `Còn điều kiện cần đối chiếu ở Fabric ${side}.` };
  }
  return { workspace: next, message: `Đã ghi nhận trạng thái cổng của ${target}. Khối mở cổng FC đã sẵn sàng trong ZIP, nhắn “Xuất ZIP” để tải.` };
}
