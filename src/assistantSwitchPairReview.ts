import { aristaMlagChecks, aristaMlagObservationMaxLength, mlagVerificationCommands, readAristaMlag } from './aristaMlag.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { switchPairName, type SwitchPairKind } from './assistantSwitchPairIntent.ts';
import { isSwitchPairDeployment, switchPairSetupFiles, switchPairWiring, type SwitchPairDeployment } from './assistantSwitchPairWorkflow.ts';
import { findDevice } from './catalog.ts';
import type { WorkspaceDraft } from './draft.ts';
import { evaluateWorkspace } from './evaluateWorkspace.ts';
import { vpcLinkCommands } from './nexusVpc.ts';
import { vpcLinks } from './vpcCatalog.ts';
import { readVpcObservation, vpcBriefCommand, vpcObservationMaxLength } from './vpcObservation.ts';
import { vsxLinks, vsxProfile } from './vsxCatalog.ts';
import { readVsxObservation, vsxBriefCommand, vsxBriefPeerCommand, vsxObservationMaxLength } from './vsxObservation.ts';

type ReviewOrder = { kind: 'wiring' | 'checks' | 'prep' | 'read' | 'release'; expected?: SwitchPairKind };
type ReviewResult = { message: string; workspace?: WorkspaceDraft; error?: string };
type ReadOnlyCli = { title: string; detail: string; commands: readonly string[] };
type Capture = ReadOnlyCli & { maxLength: number; read: (raw: string) => ReviewResult };

const byName = { vpc: 'nexus-vpc', vsx: 'aruba-vsx', mlag: 'arista-mlag' } as const;
export function requestedSwitchPairReview(raw: string): ReviewOrder | undefined {
  const words = normalizeRequest(raw.trim()).replace(/[.!?]+$/, '');
  if (/^xem (?:dau noi|day) cap switch$/.test(words)) return { kind: 'wiring' };
  if (/^xem lenh doi chieu cap switch$/.test(words)) return { kind: 'checks' };
  const match = /^(kiem tra|doc trang thai|xac nhan chuan bi|xac nhan (?:da )?doi chieu) (?:cap )?(vpc|vsx|mlag|switch)$/.exec(words);
  if (!match) return;
  const kind = match[1].startsWith('xac nhan') ? (match[1].includes('chuan bi') ? 'prep' : 'release') : 'read';
  return { kind, expected: match[2] === 'switch' ? undefined : byName[match[2] as keyof typeof byName] };
}

export function reviewSwitchPairChat(workspace: WorkspaceDraft, order: ReviewOrder): ReviewResult | { cli: ReadOnlyCli } | { capture: Capture } {
  const deployment = workspace.project.deployment;
  const entry = findDevice(workspace.project.device);
  if (!isSwitchPairDeployment(deployment) || !entry) return { message: 'Hoàn tất model, release và thông số của cặp switch trước khi đối chiếu.' };
  const kind = deployment.kind;
  const label = switchPairName[kind];
  if (order.expected && order.expected !== kind) return { message: `Thiết kế đang mở là ${label}. Mở đúng cặp trước khi xác minh.` };
  const host = workspace.project.device.hostname;
  const peer = deployment.peerHostname;
  const withSettings = (settings: SwitchPairDeployment): WorkspaceDraft => ({ ...workspace, project: { ...workspace.project, deployment: settings } });
  const clear = () => withSettings({ ...deployment, prepReviewed: undefined, observation: undefined, reviewed: undefined });
  const resultFiles = (next: WorkspaceDraft) => evaluateWorkspace(next).result.files;
  const status = (settings: SwitchPairDeployment, message: string): ReviewResult => ({ workspace: withSettings(settings), message });
  if (order.kind === 'wiring') return { message: switchPairWiring(entry, deployment, host) };
  if (order.kind === 'prep') {
    const prepared = withSettings({ ...deployment, prepReviewed: true });
    const files = new Set(resultFiles(prepared).map(file => file.name));
    if (!switchPairSetupFiles[kind].every(name => files.has(name))) {
      return { message: deployment.observation ? `Cặp ${label} đã được đọc. Đối chiếu cặp để tải baseline và cấu hình mạng.`
        : 'Kiểm tra lại model, cổng và các điều kiện dựng cặp trong khung rà soát.' };
    }
    return { workspace: prepared, message: `Đã ghi nhận đối chiếu trước ghép ${label}. Setup của ${host} và ${peer} đã sẵn sàng trong ZIP. Sau khi ghép, nhắn “Kiểm tra cặp switch”.` };
  }
  if (order.kind === 'release') {
    if (!deployment.observation) return { message: `Cần kết quả từ cả hai node. Nhắn “Kiểm tra cặp switch” để đọc ${label}.` };
    const reviewed = withSettings({ ...deployment, reviewed: true });
    if (!resultFiles(reviewed).some(file => file.name.endsWith('-baseline.cli'))) {
      return { message: `Còn điều kiện của cặp ${label} cần kiểm tra. Dùng mục Rà soát để xem chi tiết.` };
    }
    return { workspace: reviewed, message: `Đã ghi nhận xác minh ${label}. Baseline và các tệp mạng hợp lệ theo từng node đã sẵn sàng. Nhắn “Xuất ZIP” để tải.` };
  }
  if (order.kind === 'checks') {
    const commands = deployment.kind === 'nexus-vpc' ? vpcLinkCommands(deployment, entry)
      : deployment.kind === 'arista-mlag' ? [...mlagVerificationCommands(deployment), ...aristaMlagChecks]
      : ['show vsx configuration inter-switch-link', 'show vsx configuration inter-switch-link vsx-peer',
        'show vsx configuration keepalive', 'show vsx configuration keepalive vsx-peer', 'show lacp aggregates',
        ...(vsxLinks(entry, deployment).management ? ['show interface mgmt'] : []),
        ...(vsxProfile(entry)?.family === '6300' ? ['show running-config | include ^profile'] : [])];
    return { cli: { title: `Đối chiếu đấu nối · ${label}`, commands,
      detail: `Đối chiếu đúng ${host} và ${peer}, model, firmware, cổng, LACP, peer-link và đường keepalive hoặc heartbeat theo checklist.` } };
  }

  const title = `Đọc trạng thái · ${label} · ${host} / ${peer}`;
  const acknowledge = ' Sau khi đối chiếu cổng, đường dự phòng và cấu hình dữ liệu, nhắn “Xác nhận đã đối chiếu cặp switch”.';
  if (deployment.kind === 'nexus-vpc') return { capture: { title, commands: [vpcBriefCommand], maxLength: vpcObservationMaxLength,
    detail: `Dán kết quả từ console ${host} và ${peer}, giữ dòng lệnh và dấu nhắc của mỗi node.`,
    read(raw) {
      const valid = readVpcObservation(raw, { hostname: host, peerHostname: peer, domainId: deployment.domainId, peerLinkId: vpcLinks(deployment, entry).id });
      if ('error' in valid) return { message: '', error: valid.error, workspace: clear() };
      const primary = valid.primary === 'a' ? host : peer;
      const ready = valid.aCount === 0 && valid.bCount === 0;
      return status({ ...deployment, observation: valid, prepReviewed: undefined, reviewed: undefined },
        `vPC Primary ${primary}. Node A có ${valid.aCount} vPC và node B có ${valid.bCount} vPC.${ready ? acknowledge : ' Luồng dựng cặp mới cần hai node chưa có vPC dữ liệu.'}`);
    },
  } };
  if (deployment.kind === 'aruba-vsx') return { capture: { title, commands: [vsxBriefCommand, vsxBriefPeerCommand], maxLength: vsxObservationMaxLength,
    detail: `Chạy cả hai lệnh từ cùng console Primary ${host}. Giữ dấu nhắc và dòng lệnh để đối chiếu Secondary ${peer}.`,
    read(raw) {
      const valid = readVsxObservation(raw, { primary: host, secondary: peer });
      if ('error' in valid) return { message: '', error: valid.error, workspace: clear() };
      const ready = valid.primaryLags === 0 && valid.secondaryLags === 0;
      return status({ ...deployment, observation: valid, prepReviewed: undefined, reviewed: undefined },
        `Hai peer VSX In-Sync và Keepalive-Established. Node A có ${valid.primaryLags} MC-LAG và node B có ${valid.secondaryLags} MC-LAG.` +
        (ready ? acknowledge : ' Luồng dựng cặp mới cần hai node chưa có MC-LAG dữ liệu.'));
    },
  } };
  if (deployment.prepReviewed !== true) return { message: 'Đối chiếu hai switch và đường OOB, sau đó nhắn “Xác nhận chuẩn bị MLAG” trước khi đọc trạng thái.' };
  return { capture: { title, commands: mlagVerificationCommands(deployment), maxLength: aristaMlagObservationMaxLength,
    detail: 'Chạy hai lệnh trên mỗi peer rồi dán cả hai nhóm kết quả, gồm dòng lệnh và hostname.',
    read(raw) {
      const valid = readAristaMlag(raw, entry, host, deployment);
      if ('error' in valid) return { message: '', error: valid.error, workspace: clear() };
      return status({ ...deployment, observation: valid, reviewed: undefined }, `Hai peer MLAG Active, Connected, heartbeat hoạt động và đúng member peer-link.${acknowledge}`);
    },
  } };
}
