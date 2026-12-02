import { supportsFortiGateHa, type FortiGateHaInput } from './deployment.ts';
import { factoryFilename, planObservedCleanup, prepareObservedPortSelections } from './factory.ts';
import { fgcpConsoleCommands, fgcpConsoleMaxLength, readFgcpConsoleImport } from './fgcpConsoleImport.ts';
import { stageFgcpConsoleProject } from './fgcpConsoleProject.ts';
import { fgcpSelectedHardware, usesLegacyFgcpGuide } from './fgcpHardware.ts';
import { fgcpHeartbeatPrepCommands, fgcpHeartbeatPrepMaxLength, readFgcpHeartbeatPrep } from './fgcpHeartbeatPrep.ts';
import { fgcpFortiLinkBaselineFile } from './fgcpFortiLink.ts';
import { fgcpNodeFiles } from './fortigateHa.ts';
import { generate } from './generate.ts';
import type { DeviceCatalogEntry, ExportFile, PreviewBlock, ProjectInput } from './model.ts';
import { cleanupFilename } from './preflight.ts';
import type { NetworkHaPair, NetworkIntent } from './assistantNetworkInput.ts';

export interface NetworkHaCapture { host: string; phase: 'prep' | 'primary'; text: string }
export interface NetworkFactoryReview { input: string; hosts: readonly string[]; captures?: readonly NetworkHaCapture[] }
export type NetworkPreviewFile = ExportFile & Pick<PreviewBlock, 'steps'>;

type Member = { device: DeviceCatalogEntry; ports: Set<string> };
function refuse(message: string): never { throw new Error(message); }

export function validateHaPairs(intent: NetworkIntent, nodes: ReadonlyMap<string, Member>) {
  const used = new Set<string>(), groups = new Set<string>();
  for (const pair of intent.ha) {
    const { a, b } = pair;
    const first = nodes.get(a), second = nodes.get(b);
    if (!first || !second || a === b || used.has(a) || used.has(b)) refuse('Mỗi cặp FGCP cần hai node riêng đã khai báo, thuộc duy nhất một cụm.');
    if (first.device !== second.device || !supportsFortiGateHa(first.device) || first.device.hypervisor || usesLegacyFgcpGuide(first.device)) {
      refuse(`${a}/${b} cần hai FortiGate vật lý cùng SKU, firmware, build và revision có bộ kiểm chứng Primary.`);
    }
    if (groups.has(pair.groupId)) refuse('Các cặp FGCP trong topology dùng trùng group ID. Đối chiếu miền Layer 2.');
    groups.add(pair.groupId); used.add(a); used.add(b);
    const hw = fgcpSelectedHardware(first.device, pair);
    if (!hw || hw.heartbeat.some(port => first.ports.has(port) || second.ports.has(port))) refuse(`Đối chiếu hai cổng heartbeat riêng của ${a}/${b} với cổng data và catalog.`);
    const wiring = (host: string) => intent.links.flatMap(link => {
      const end = [link.a, link.b].find(e => e.host === host);
      if (!end) return [];
      if ((link.a.host === a && link.b.host === b) || (link.a.host === b && link.b.host === a)) refuse('Đường data FGCP phải nối vào mạng đối tác; khai báo heartbeat riêng trên dòng HA.');
      const peer = link.a === end ? link.b : link.a;
      if (end.members && nodes.get(peer.host)?.device.fortios) refuse(`LACP ${end.port} của ${a}/${b} cần hai nhóm riêng trên phía switch.`);
      return [JSON.stringify([end.port, end.members?.slice().sort(), link.mode, link.nativeVlan, [...link.vlans].sort((x, y) => x-y)])];
    }).sort();
    const sides = [wiring(a), wiring(b)];
    if (!sides[0].length || JSON.stringify(sides[0]) !== JSON.stringify(sides[1])) refuse(`Cổng data, nhóm LACP, VLAN và native VLAN của ${a}/${b} cần đối xứng trên hai đường nối thực tế.`);
    const hasLacp = intent.links.some(link => [link.a, link.b].some(end => end.host === a && end.members));
    if (hasLacp) pair.lacpSecondary ??= 'enable';
    else if (pair.lacpSecondary) refuse(`${a}/${b} cần link LACP trước khi chọn cách Secondary đàm phán.`);
    if (intent.addresses.some(address => address.host === b) || intent.nodes.find(node => node.hostname === b)?.baseline) {
      refuse(`Khai báo IP và baseline dùng chung một lần trên dòng thiết kế của ${a}. Primary được xác minh riêng sau khi ghép cụm.`);
    }
  }
}

function sameEvidence(saved: readonly NetworkHaCapture[] | undefined, actual: readonly NetworkHaCapture[]) {
  return saved?.length === actual.length && actual.every(capture => saved.some(value =>
    value.host === capture.host && value.phase === capture.phase && value.text === capture.text));
}

export function networkHaCapturePlan(device: DeviceCatalogEntry, pair: NetworkHaPair, phase: NetworkHaCapture['phase']) {
  return phase === 'prep'
    ? { commands: fgcpHeartbeatPrepCommands(device, [pair.heartbeat1, pair.heartbeat2]), maxLength: fgcpHeartbeatPrepMaxLength }
    : { commands: fgcpConsoleCommands(device.hardwareRevision), maxLength: fgcpConsoleMaxLength };
}

export function prepareNetworkHa(project: ProjectInput, device: DeviceCatalogEntry, pair: NetworkHaPair, includeBaseline: boolean,
  review: NetworkFactoryReview | undefined, captures: readonly NetworkHaCapture[]) {
  const guides: ExportFile[] = [], pending: string[] = [], reviews: string[] = [];
  const previewFiles: NetworkPreviewFile[] = [];
  const prepKey = 'HA-PREP:' + pair.a + '+' + pair.b;
  const deployment: FortiGateHaInput = { kind: 'fortigate-ha', peerHostname: pair.b, groupName: pair.groupName, groupId: pair.groupId,
    sessionPickup: pair.sessionPickup, heartbeat1: pair.heartbeat1, heartbeat2: pair.heartbeat2,
    priorityA: pair.priorityA, priorityB: pair.priorityB, wanPort: '', lanPort: '',
    ...(pair.lacpSecondary && { lacpSecondary: pair.lacpSecondary }),
    ...(review?.hosts.includes(prepKey) && { haPrepReviewed: true }) };
  project = { ...project, deployment };
  const inputs = captures.filter(item => item.host === pair.a || item.host === pair.b);
  const primaryCaptures = inputs.filter(item => item.phase === 'primary');
  if (primaryCaptures.length > 1) refuse('Đối chiếu một transcript từ đúng Primary hiện tại của mỗi cụm.');
  const ports: [string,string] = [pair.heartbeat1, pair.heartbeat2];
  for (const [side, host] of [['a', pair.a], ['b', pair.b]] as const) {
    const prep = inputs.filter(item => item.host === host && item.phase === 'prep');
    if (prep.length > 1) refuse(`Có nhiều kết quả chuẩn bị cho ${host}.`);
    if (!prep.length) continue;
    const parsed = readFgcpHeartbeatPrep(prep[0].text, device, ports);
    if (parsed.error !== undefined) refuse(`${host} · ${parsed.error}`);
    if (parsed.checked.hostname.toLowerCase() === (side === 'a' ? pair.b : pair.a).toLowerCase()) refuse(`Transcript ${host} có hostname của node còn lại.`);
    deployment.haNodePrep = { ...deployment.haNodePrep, [side]: parsed.checked };
  }
  const capture = primaryCaptures[0];
  let primaryHost: string | undefined;
  if (capture) {
    const parsed = readFgcpConsoleImport(capture.text, { hostnameA: pair.a, hostnameB: pair.b, model: device.model,
      version: device.version, build: device.build, hardwareRevision: device.hardwareRevision, ...pair });
    if (parsed.error !== undefined) refuse(parsed.error);
    primaryHost = parsed.observation.primary === 'a' ? pair.a : pair.b;
    if (capture.host !== primaryHost) refuse(`Transcript Primary phải được gắn đúng hostname ${primaryHost}.`);
    if (!parsed.evidence) refuse(`Kèm bảng show đầy đủ của ${primaryHost} sau hai lệnh status để kiểm tra cổng dùng chung.`);
    const aggregates = new Set(project.aggregates.map(aggregate => aggregate.name));
    const plannedParents = new Set([...project.physical.map(p => p.port), ...project.vlans.map(v => v.parent)].filter(name => !aggregates.has(name)));
    const members = project.aggregates.flatMap(aggregate => aggregate.members);
    const observed = new Map(parsed.evidence.physicalInterfaces?.map(port => [port.name, port]));
    if (!parsed.evidence.hasBoundedInterfaceTable || !parsed.evidence.hasBothLanTables || !parsed.evidence.hasDhcpTable || !parsed.evidence.ntp ||
      [...plannedParents].some(port => observed.get(port)?.mode !== 'static') || members.some(port => !observed.has(port))) {
      refuse('Đọc đầy đủ interface vật lý, hai bảng LAN switch, DHCP và NTP theo nhóm lệnh của Primary hiện tại.');
    }
    const staged = stageFgcpConsoleProject(project, parsed.observation, parsed.evidence);
    if ('error' in staged) refuse(staged.error);
    project = staged.project;
    const signoff = 'HA-PORTS:' + primaryHost;
    const reviewed = review?.hosts.includes(signoff) && sameEvidence(review.captures, captures);
    if (members.length) {
      const inspected = generate(project);
      const cleanup = planObservedCleanup(project.fortiEvidence, inspected.usedPhysicalPorts, members, inspected.fortilinkPorts,
        device.ports, inspected.memberAddresses);
      const selection = prepareObservedPortSelections(project, cleanup, inspected.factoryKey, inspected.fortilinkPorts,
        inspected.memberAddresses, inspected.verifiedFortiPrimary);
      if (selection !== project) project = reviewed ? { ...selection,
        ...(selection.factory && { factory: { ...selection.factory, confirmed: true } }),
        ...(selection.fortilink && { fortilink: { ...selection.fortilink, confirmed: true } }),
      } : selection;
    }
    if (reviewed) {
      project = { ...project, restoredPortReviewKey: generate(project).restoredPortReview?.key };
    } else reviews.push(signoff);
  }
  const result = generate(project);
  const blocking = result.issues.filter(issue => issue.severity === 'error' || issue.pending);
  const needsMemberEvidence = !primaryHost && project.aggregates.length > 0;
  const awaitingMemberTable = (path: string) => needsMemberEvidence && ['factory.clearZtp', 'factory.dhcpClientPorts'].includes(path);
  const hard = blocking.filter(issue => !issue.pending && !awaitingMemberTable(issue.path));
  if (hard.length) refuse(hard.map(issue => `${pair.a}/${pair.b} · ${issue.message}`).join('\n'));
  if (blocking.some(issue => issue.path === 'deployment.haPrepReviewed')) reviews.push(prepKey);
  pending.push(...blocking.filter(issue => !awaitingMemberTable(issue.path)).map(issue => `${pair.a}/${pair.b} · ${issue.message}`));
  if (blocking.some(issue => awaitingMemberTable(issue.path))) pending.push(`${pair.a}/${pair.b} · Đọc bảng cổng trên Primary để xác định DHCP client của các member LACP.`);
  const shared = result.files.find(f => f.name === '02-interfaces.cli');
  const deliveryPrimary = !blocking.length && primaryHost && result.verifiedFortiPrimary?.name === primaryHost && shared ? primaryHost : undefined;
  if (!deliveryPrimary && !pending.length) pending.push(`${pair.a}/${pair.b} · Chờ đối chiếu cổng và Primary trước khi xuất phần dùng chung.`);
  const readOnly = result.files.find(f => f.name === '00-preflight-readonly.txt');
  const members = [pair.a, pair.b];
  for (const [index, filename] of fgcpNodeFiles.entries()) {
    const host = members[index];
    const file = result.files.find(f => f.name === filename);
    if (file) guides.push({ ...file, name: 'devices/' + host + '/' + filename });
    if (readOnly) guides.push({ ...readOnly, name: 'devices/' + host + '/' + readOnly.name });
    const preview = result.previewBlocks.find(block => block.file === filename);
    if (preview && !primaryHost) {
      const { title, cli, detail, steps } = preview;
      previewFiles.push({ name: 'devices/' + host + '/' + filename.replace(/\.md$/, '.cli'), text: cli, title, detail, steps });
    }
  }
  const folder = 'clusters/' + pair.a + '--' + pair.b + '/';
  const checklist = result.files.find(f => f.name === 'review-checklist.md');
  if (checklist) guides.push({ ...checklist, name: folder + checklist.name });
  guides.push({ name: folder + 'evidence.md', text: [
    '# Bằng chứng FGCP', '', `Hai node ${pair.a} và ${pair.b}, group ${pair.groupName} (${pair.groupId}), heartbeat ${ports.join(', ')}.`,
    'Trước khi ghép, đối chiếu riêng hai thiết bị, chuẩn bị console, backup và giữ cáp rời. Khi bộ sinh yêu cầu transcript theo node, đính kèm HOST.prep.txt với các lệnh sau.', '',
    ...networkHaCapturePlan(device, pair, 'prep').commands, '', 'Sau khi cụm in-sync, đính kèm HOST.primary.txt lấy từ đúng một console Primary theo thứ tự sau.', '',
    ...networkHaCapturePlan(device, pair, 'primary').commands, '', ...(primaryHost ? [`Primary đọc được từ console: ${primaryHost}.`] : []), ...pending, '',
  ].join('\n') });
  const isShared = (file: string) => [factoryFilename, cleanupFilename, '02-interfaces.cli'].includes(file) ||
    (includeBaseline && file === fgcpFortiLinkBaselineFile);
  if (deliveryPrimary) {
    for (const file of result.files.filter(f => isShared(f.name))) {
      const sharedFile = { ...file, name: folder + 'primary-' + deliveryPrimary + '/' + file.name };
      guides.push(sharedFile);
      previewFiles.push(sharedFile);
    }
  } else {
    for (const { file, title, cli, detail } of result.previewBlocks.filter(block => isShared(block.file))) {
      previewFiles.push({ name: folder + file, title, text: cli, detail });
    }
  }
  const interfaces = previewFiles.find(file => file.name.endsWith('/02-interfaces.cli'))?.text;
  return { files: guides, previewFiles, pending, reviews, deliveryPrimary, interfaces };
}
