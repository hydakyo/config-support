import { applyNetworkBaseline } from './assistantNetworkBaseline.ts';
import { appendNetworkEgress, assignNetworkEgressIds, EgressEditNeedsAnswer, reopenWanAddressAnswer, reviseNetworkEgress,
  type EgressEditAnswer, type EgressEditContext, type EgressEditQuestion } from './assistantNetworkEgress.ts';
import { normalizeRequest } from './assistantIntent.ts';
import { compileNetworkServices, type NetworkTrafficDesign } from './assistantNetworkService.ts';
import { supportsFortiServiceDesign } from './assistantFortiServices.ts';
import type { ChangeBaseline } from './assistantChangeRegistry.ts';
import { devices } from './catalog.ts';
import { generate } from './generate.ts';
import type { DeviceCatalogEntry, ExportFile, ProjectInput } from './model.ts';
import { findAdapter } from './platforms/index.ts';
import { portNameMap, resolvePortSelection } from './portRange.ts';
import { applyManagementCidr } from './switchManagement.ts';
import { switchInputFormat, switchLagLines, switchPortLine, switchVlanLine } from './switchInput.ts';
import { isOnLinkNextHop, parseCidr } from './validator.ts';
import { readNetworkIntent, type NetworkIntent, type NetworkLink, type NetworkNode } from './assistantNetworkInput.ts';
import { networkHaCapturePlan, prepareNetworkHa, validateHaPairs, type NetworkFactoryReview, type NetworkHaCapture, type NetworkPreviewFile } from './assistantNetworkHa.ts';
export type { NetworkFactoryReview, NetworkHaCapture } from './assistantNetworkHa.ts';
export { assistantNetworkExample, assistantNetworkHaExample, isAssistantNetworkInput } from './assistantNetworkInput.ts';

interface ResolvedNode {
  node: NetworkNode;
  device: DeviceCatalogEntry;
  project: ProjectInput;
  ports: Set<string>;
  vlanIds: Set<number>;
  accessPorts: Map<string, number>;
}

export interface NetworkResult {
  ready: boolean;
  summary: string;
  files: ExportFile[];
  previewFiles?: NetworkPreviewFile[];
  factoryReviewHosts: string[];
  stage?: 'ha-preparation';
  stageFiles?: ExportFile[];
}

export class TopologyAmendmentTextError extends Error {}
export interface PendingTopologyAmendment {
  orders: readonly string[];
  answers: readonly EgressEditAnswer[];
  question: EgressEditQuestion;
  prompt: string;
}
export class TopologyAmendmentNeedsAnswer extends Error {
  readonly amendment: PendingTopologyAmendment;
  constructor(amendment: PendingTopologyAmendment) {
    super(amendment.prompt);
    this.amendment = amendment;
  }
}

class WanGatewayConflict extends Error {
  readonly host: string;
  readonly port: string;
  constructor(host: string, port: string, cidr: string) {
    super(`${host} ${port} · Kiểm tra IP host và gateway cùng subnet ${cidr}.`);
    this.host = host;
    this.port = port;
  }
}

function fail(message: string): never { throw new Error(message); }
function unique(values: (string | number)[], label: string) {
  if (new Set(values).size !== values.length) fail(`${label} bị trùng trong topology.`);
}

function identifyNodes(intent: NetworkIntent) {
  unique(intent.nodes.map(node => node.hostname.toLowerCase()), 'Hostname');
  const result = new Map<string, ResolvedNode>();
  for (const node of intent.nodes) {
    const matches = devices.filter(device => device.model.toLowerCase() === node.model.toLowerCase() &&
      device.version.toLowerCase() === node.version.toLowerCase() && (node.build === undefined || device.build === node.build) &&
      (node.hardwareRevision === undefined || device.hardwareRevision?.toLowerCase() === node.hardwareRevision.toLowerCase()));
    if (matches.length !== 1) fail(`${node.hostname} cần SKU, firmware, build và revision khớp duy nhất một mục catalog.`);
    const device = matches[0];
    if (device.cloudProvider || (!device.fortios && !switchInputFormat(device.os))) {
      fail(`${node.hostname} chưa có adapter cho link Ethernet standalone trong topology.`);
    }
    const { vendor, model, version, build, hardwareRevision } = device;
    const project: ProjectInput = { device: { vendor, model, version, build, hardwareRevision, hostname: node.hostname },
      profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] };
    result.set(node.hostname, { node, device, project, ports: new Set(), vlanIds: new Set(), accessPorts: new Map() });
  }
  return result;
}

export function networkHaConsoleRead(input: string, hostname: string, phase: NetworkHaCapture['phase']) {
  const intent = readNetworkIntent(input);
  const pair = intent.ha.find(({ a, b }) => [a, b].some(host => host.toLowerCase() === hostname.toLowerCase()));
  if (!pair) return;
  const members = [pair.a, pair.b];
  const host = members.find(name => name.toLowerCase() === hostname.toLowerCase())!;
  const device = identifyNodes(intent).get(host)!.device;
  return { host, members, phase, ...networkHaCapturePlan(device, pair, phase) };
}

type Edge = { peer: string; id: string };
function networkGraph(links: NetworkLink[], vlan?: number) {
  const graph = new Map<string, Edge[]>();
  for (const link of links) {
    if (vlan !== undefined && !link.vlans.includes(vlan)) continue;
    for (const [host, peer] of [[link.a.host, link.b.host], [link.b.host, link.a.host]]) {
      const edges = graph.get(host) ?? [];
      edges.push({ peer, id: link.id }); graph.set(host, edges);
    }
  }
  return graph;
}

function pathsFrom(graph: Map<string, Edge[]>, start: string) {
  const paths = new Map<string, string[]>([[start, []]]);
  const queue = [start];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const host = queue[cursor];
    for (const edge of graph.get(host) ?? []) if (!paths.has(edge.peer)) {
      paths.set(edge.peer, [...paths.get(host)!, edge.id]); queue.push(edge.peer);
    }
  }
  return paths;
}

function validateConnectivity(intent: NetworkIntent, nodes: Map<string, ResolvedNode>) {
  const graph = networkGraph(intent.links);
  if (pathsFrom(graph, intent.nodes[0].hostname).size !== nodes.size) fail('Topology có node hoặc nhóm node không nối với phần còn lại. Kiểm tra port mapping.');
  const reports: string[] = [];
  for (const { id } of intent.vlans) {
    const vlanGraph = networkGraph(intent.links, id);
    const first = vlanGraph.keys().next().value;
    if (!first) fail(`VLAN ${id} chưa được gán cho link nào.`);
    if (pathsFrom(vlanGraph, first).size !== vlanGraph.size) fail(`VLAN ${id} bị đứt giữa các nhóm link. Khai báo tất cả trunk cần mang VLAN này.`);
    const count = [...vlanGraph.values()].reduce((sum, edges) => sum + edges.length, 0) / 2;
    if (count >= vlanGraph.size) fail(`VLAN ${id} tạo vòng Layer 2. Cần thiết kế STP/LAG và bằng chứng hội tụ trước khi xuất topology này.`);
  }
  for (const path of intent.paths) {
    if (path.from === path.to || !nodes.has(path.from) || !nodes.has(path.to)) fail('Hai đầu Path cần là hai node khác nhau trong thiết kế.');
    const route = pathsFrom(networkGraph(intent.links, path.vlan), path.from).get(path.to);
    if (!route?.length) fail(`VLAN ${path.vlan} chưa đi xuyên suốt ${path.from} → ${path.to}.`);
    reports.push(`- VLAN ${path.vlan}, ${path.from} → ${path.to} qua ${route.join(' → ')}.`);
  }
  return reports;
}

function resolveLinkEndpoints(intent: NetworkIntent, nodes: Map<string, ResolvedNode>) {
  unique(intent.links.map(link => link.id.toLowerCase()), 'Mã link');
  unique(intent.vlans.map(vlan => vlan.id), 'VLAN ID');
  unique(intent.vlans.map(vlan => vlan.name.toLowerCase()), 'Tên VLAN');
  const known = new Set(intent.vlans.map(vlan => vlan.id));
  const groups = new Map<string, string>();
  for (const link of intent.links) {
    unique(link.vlans, `Danh sách VLAN của ${link.id}`);
    if (link.a.host === link.b.host || link.vlans.some(id => !known.has(id))) fail(`${link.id} cần hai node khác nhau và VLAN đã khai báo.`);
    if (link.mode === 'access' && (link.vlans.length !== 1 || link.nativeVlan !== undefined)) {
      fail(`${link.id} access cần đúng một VLAN, bỏ trường nativeVlan.`);
    }
    if (link.nativeVlan !== undefined && !link.vlans.includes(link.nativeVlan)) fail(`${link.id} thiếu native VLAN trong danh sách VLAN được phép.`);
    for (const end of [link.a, link.b]) {
      const target = nodes.get(end.host);
      if (!target) fail(`${link.id} tham chiếu hostname chưa khai báo.`);
      const { device } = target;
      const selected = resolvePortSelection(end.members?.join('+') ?? end.port, portNameMap(device.ports, !end.members), device.os);
      if (end.members) {
        if (typeof selected === 'string') fail(`${link.id} tại ${end.host}, cổng LACP ${end.members.join(' + ')}. ${selected}`);
        const members = selected.names.map(name => device.ports.find(port => port.name === name));
        if (members.length < 2 || members.length > 64 || members.some(port => !port?.lacp)) {
          fail(`${link.id} tại ${end.host} cần từ hai cổng vật lý hỗ trợ LACP trong catalog của SKU.`);
        }
        if (device.fortios && new Set(members.map(port => port!.media)).size !== 1) {
          fail(`${link.id} tại ${end.host} cần các cổng LACP cùng loại media.`);
        }
        end.members = selected.names;
        if (['IOS', 'IOS XE', 'Catalyst 1200/1300', 'NX-OS', 'EOS'].includes(device.os ?? '')) {
          end.port = end.port.replace(/^(?:po|port-channel)(?=\d+$)/i, '');
        } else if (device.os === 'Junos OS' && /^(?:ae)?\d+$/i.test(end.port)) {
          end.port = 'ae' + end.port.replace(/^ae/i, '');
        }
        const group = end.host + '/' + end.port.toLowerCase();
        const owner = groups.get(group);
        if (owner) fail(`Nhóm LACP ${end.port} trên ${end.host} đã dùng cho link ${owner}. Chọn nhóm riêng cho ${link.id}.`);
        groups.set(group, link.id);
      } else {
        if (typeof selected === 'string' || selected.names.length !== 1) fail(`${link.id} tại ${end.host} cần đúng một cổng data có trong catalog của SKU.`);
        end.port = selected.names[0];
      }
      for (const port of end.members ?? [end.port]) {
        if (target.ports.has(port)) fail(`Cổng ${end.host} ${port} được gán cho nhiều link.`);
        target.ports.add(port);
      }
      for (const id of link.vlans) {
        if (target.device.fortios && target.vlanIds.has(id)) fail(`${end.host} kết cuối VLAN ${id} trên nhiều cổng. Cần thiết kế aggregate hoặc các miền mạng riêng.`);
        target.vlanIds.add(id);
      }
    }
    if (link.a.members?.length !== link.b.members?.length) fail(`${link.id} cần số cổng LACP bằng nhau để ghép từng cáp giữa hai đầu.`);
  }
  for (const access of intent.accessPorts ?? []) {
    const target = nodes.get(access.host);
    if (!target || target.device.fortios || !target.vlanIds.has(access.vlan))
      fail(`Cổng access của ${access.host} cần switch đã khai báo và VLAN ${access.vlan} có đường uplink trong topology.`);
    const selected = resolvePortSelection(access.ports, portNameMap(target.device.ports), target.device.os);
    if (typeof selected === 'string') fail(`Cổng access ${access.host} ${access.ports}: ${selected}`);
    for (const port of selected.names) {
      if (target.ports.has(port)) fail(`Cổng ${access.host} ${port} đã gán cho link hoặc nhóm access khác.`);
      target.ports.add(port);
      target.accessPorts.set(port, access.vlan);
    }
  }
}

function validateAddresses(intent: NetworkIntent, nodes: Map<string, ResolvedNode>) {
  unique(intent.addresses.map(a => a.host + '/' + a.vlan), 'Địa chỉ tại cùng một node/VLAN');
  const ips = intent.addresses.map(item => {
    if (!nodes.get(item.host)?.vlanIds.has(item.vlan)) fail(`IP của ${item.host} gán cho VLAN ${item.vlan} chưa có trên link của node.`);
    const parsed = parseCidr(item.cidr);
    if (!parsed) fail(`IPv4/CIDR chưa hợp lệ tại ${item.host}, VLAN ${item.vlan}.`);
    return { ...parsed, vlan: item.vlan };
  });
  unique(ips.map(ip => ip.address), 'Địa chỉ IPv4');
  for (const [index, a] of ips.entries()) for (const b of ips.slice(index + 1)) {
    if (a.vlan === b.vlan && (a.first !== b.first || a.last !== b.last)) fail(`Các IP trên VLAN ${a.vlan} thuộc hai subnet khác nhau. Kiểm tra IP planning.`);
    if (a.vlan !== b.vlan && a.first <= b.last && b.first <= a.last) fail(`Subnet của VLAN ${a.vlan} và VLAN ${b.vlan} bị chồng lấn trong cùng miền định tuyến.`);
  }
}

function configureWanPorts(intent: NetworkIntent, nodes: Map<string, ResolvedNode>) {
  const uplinks = intent.uplinks ?? [];
  if (!uplinks.length) return;
  const lan = intent.addresses.map(item => parseCidr(item.cidr)!);
  const addresses = new Set(lan.map(ip => ip.address));
  for (const item of uplinks) {
    const target = nodes.get(item.host)!;
    const available = target.device.ports.filter(port => !/^(?:ha\d*|mgmt\d*|fortilink)$/i.test(port.name));
    const selected = resolvePortSelection(item.port, portNameMap(available));
    if (typeof selected === 'string' || selected.names.length !== 1) fail(`WAN ${item.host} cần một cổng data đã xác minh trong catalog.`);
    item.port = selected.names[0];
    const pair = intent.ha.find(cluster => cluster.a === item.host);
    const members = pair ? [target, nodes.get(pair.b)!] : [target];
    if (pair && [pair.heartbeat1, pair.heartbeat2].includes(item.port)) fail(`Cổng WAN ${item.port} đang là heartbeat của ${pair.a}/${pair.b}.`);
    for (const member of members) if (member.ports.has(item.port))
      fail(`Cổng WAN ${member.node.hostname} ${item.port} đã dùng cho link, access hoặc WAN khác.`);
    const ip = parseCidr(item.cidr);
    if (!ip || addresses.has(ip.address)) fail(`Địa chỉ IPv4/CIDR WAN không hợp lệ hoặc bị trùng tại ${item.host} ${item.port}.`);
    if (item.gateway && !isOnLinkNextHop(ip, item.gateway)) throw new WanGatewayConflict(item.host, item.port, item.cidr);
    const overlap = [...lan, ...target.project.physical.map(row => parseCidr(row.cidr)!)];
    if (overlap.some(other => other.first <= ip.last && ip.first <= other.last)) fail(`Subnet WAN ${item.host} ${item.port} chồng lấn với mạng đã khai báo.`);
    addresses.add(ip.address);
    for (const member of members) member.ports.add(item.port);
    target.project.physical.push({ port: item.port, cidr: item.cidr, alias: '' });
  }
}

function configureNode(target: ResolvedNode, intent: NetworkIntent, reviewed: boolean) {
  const { node, device, vlanIds } = target;
  let { project } = target;
  const format = switchInputFormat(device.os);
  const vlans = new Map(intent.vlans.filter(v => vlanIds.has(v.id)).map(v => [v.id, { id: String(v.id), name: v.name }]));
  const cidrs = new Map(intent.addresses.filter(a => a.host === node.hostname).map(a => [a.vlan, a.cidr]));
  const ports: string[] = [], lags: string[] = [];
  for (const link of intent.links) {
    const end = [link.a, link.b].find(end => end.host === node.hostname);
    if (!end) continue;
    const untagged = link.mode === 'access' ? link.vlans[0] : link.nativeVlan;
    if (device.fortios) {
      const nativeCidr = untagged === undefined ? '' : cidrs.get(untagged);
      if (nativeCidr === undefined) fail(`${node.hostname} ${end.port} cần IP/CIDR cho VLAN untagged ${untagged}.`);
      if (end.members) project.aggregates.push({ name: end.port, members: end.members, mode: 'active', cidr: nativeCidr, alias: '' });
      else if (untagged !== undefined) project.physical.push({ port: end.port, cidr: nativeCidr, alias: '' });
      for (const id of link.vlans) {
        if (id !== untagged) project.vlans.push({ name: vlans.get(id)!.name, vlanId: String(id), parent: end.port, cidr: cidrs.get(id) ?? '', alias: '' });
      }
    } else if (format) {
      if (link.mode === 'trunk' && (format.syntax === 'junos' ? untagged !== undefined : untagged === undefined)) {
        fail(`${link.id} cần native/tagging khớp cách adapter ${device.os} cấu hình trunk. ${format.syntax === 'junos' ? 'Adapter Junos chỉ hỗ trợ trunk toàn tagged.' : 'Nêu rõ native VLAN cho trunk.'}`);
      }
      const tagged = link.vlans.filter(id => id !== untagged).map(id => vlans.get(id)!);
      const primary = untagged === undefined ? undefined : vlans.get(untagged);
      if (end.members) {
        const lines = switchLagLines(format, end.port, 'active', end.members, { mode: link.mode, primary, tagged, tagNative: false });
        if (!lines) fail(`${link.id} chưa đủ VLAN để biên dịch LACP cho ${node.hostname}.`);
        lags.push(lines.lag);
        if (lines.port) ports.push(lines.port);
      } else {
        const line = switchPortLine(format, end.port, link.mode, primary, tagged, false);
        if (!line) fail(`${link.id} chưa đủ VLAN để biên dịch cho ${node.hostname}.`);
        ports.push(line);
      }
    }
  }
  if (format && !device.fortios) {
    for (const [port, id] of target.accessPorts) {
      const line = switchPortLine(format, port, 'access', vlans.get(id), [], false);
      if (!line) fail(`Chưa thể tạo cổng access ${node.hostname} ${port} trên VLAN ${id}.`);
      ports.push(line);
    }
    project.platform = { vlans: [...vlans.values()].map(v => switchVlanLine(format, v)).join('\n'), ports: ports.join('\n'),
      ...(reviewed && { factoryReviewed: 'yes' }) };
    if (lags.length) {
      const adapter = findAdapter(device);
      const field = (adapter?.fieldsForDevice?.(device) ?? adapter?.fields)?.find(({ key }) => key === 'lags' || key === 'lacp');
      if (!field) fail(`${node.hostname} chưa có bộ sinh nhóm LACP cho model/firmware này.`);
      project.platform[field.key] = lags.join('\n');
    }
    for (const [vlan, cidr] of cidrs) {
      const assigned = applyManagementCidr({ project, values: {} }, String(vlan), cidr);
      if (typeof assigned === 'string') fail(`${node.hostname}: ${assigned}`);
      project = assigned.project;
    }
  }
  return project;
}

function lineReport(lines: string[]) { return lines.join('\n') + '\n'; }
function linkDescription(link: NetworkLink) {
  const end = ({ host, port, members }: NetworkLink['a']) => `${host} ${port}${members ? ` (${members.join(' + ')})` : ''}`;
  return `${link.id} · ${end(link.a)} ↔ ${end(link.b)} · ${link.a.members ? 'LACP ' : ''}${link.mode} · VLAN ${link.vlans.join(',')}${link.nativeVlan === undefined ? '' : ' · native ' + link.nativeVlan}`;
}

function cablingTable(intent: NetworkIntent): ExportFile {
  const memberLinks = intent.links.filter(link => link.a.members);
  return { name: '02-Cabling.md', text: lineReport(['# Bảng đấu nối Data', '',
    '| Link | Thiết bị A | Cổng A | Thiết bị B | Cổng B | Mode | VLAN | Native VLAN |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...intent.links.map(link => `| ${link.id} | ${link.a.host} | ${link.a.port} | ${link.b.host} | ${link.b.port} | ${link.a.members ? 'LACP ' : ''}${link.mode} | ${link.vlans.join(', ')} | ${link.nativeVlan ?? '—'} |`),
    ...(memberLinks.length ? ['', '## Cáp thành viên LACP', '',
      '| Mã cáp | Thiết bị A | Cổng vật lý A | Thiết bị B | Cổng vật lý B |', '| --- | --- | --- | --- | --- |',
      ...memberLinks.flatMap(({ id, a, b }) => a.members!.map((port, index) =>
        `| ${id}/${index + 1} | ${a.host} | ${port} | ${b.host} | ${b.members![index]} |`)),
    ] : []),
    ...(intent.uplinks?.length ? ['', '## Cổng WAN Layer 3', '',
      '| Thiết bị | Cổng WAN | IPv4/CIDR | Thiết bị phía upstream | Cổng upstream | Phạm vi |', '| --- | --- | --- | --- | --- | --- |',
      ...intent.uplinks.flatMap(({ host, port, cidr }) => {
        const pair = intent.ha.find(cluster => cluster.a === host);
        const scope = pair ? `IP dùng chung ${pair.a}/${pair.b}` : 'Thiết bị độc lập';
        return (pair ? [pair.a, pair.b] : [host]).map(member => `| ${member} | ${port} | ${cidr} | TBD | TBD | ${scope} |`);
      })] : []),
  ]) };
}

function compile(intent: NetworkIntent, review: NetworkFactoryReview | undefined, captures: readonly NetworkHaCapture[], baselines?: readonly ChangeBaseline[],
  observeTraffic?: (design: NetworkTrafficDesign) => void): NetworkResult {
  const nodes = identifyNodes(intent);
  const serviceHosts = new Set([...intent.uplinks ?? [], ...intent.sdwan ?? [], ...intent.staticRoutes ?? [], ...intent.egressPolicies ?? []].map(({ host }) => host));
  for (const flow of intent.services ?? []) serviceHosts.add(flow.firewall);
  for (const host of serviceHosts) {
    const pair = intent.ha.find(cluster => cluster.b === host);
    if (pair) fail(`Khai báo WAN, SD-WAN, route và policy dùng chung của ${pair.a}/${pair.b} một lần trên node đại diện ${pair.a}.`);
    const device = nodes.get(host)?.device;
    if (!device || !supportsFortiServiceDesign(device)) fail(`${host} cần FortiGate vật lý FortiOS 7.6.7 build 3704 để tạo WAN, route hoặc policy.`);
  }
  const policySources = [...(intent.services ?? []), ...(intent.egressPolicies ?? []).map(({ host, sourceVlan }) => ({ firewall: host, sourceVlan }))];
  for (const flow of policySources) {
    if (intent.addresses.some(a => a.vlan === flow.sourceVlan && a.host !== flow.firewall && nodes.get(a.host)?.device.fortios)) {
      fail(`VLAN ${flow.sourceVlan} có địa chỉ trên nhiều firewall. Cần xác minh gateway và đường đi trước khi kết luận chỉ cho phép một dịch vụ.`);
    }
  }
  resolveLinkEndpoints(intent, nodes);
  validateHaPairs(intent, nodes);
  if (captures.some(item => !intent.ha.some(pair => pair.a === item.host || pair.b === item.host))) fail('Có transcript gắn với hostname ngoài các cặp FGCP của topology.');
  validateAddresses(intent, nodes);
  configureWanPorts(intent, nodes);
  const routes = validateConnectivity(intent, nodes);
  const blockers: string[] = [], factoryReviewHosts: string[] = [], files: ExportFile[] = [], warnings: string[] = [];
  const previewFiles: NetworkPreviewFile[] = [];
  const haPending: string[] = [], haReviews: string[] = [];
  const serviceChecks: string[] = [];
  const verifiedPrimaries = new Map<string, string>();
  const baselineSources: Record<string, ReturnType<typeof applyNetworkBaseline>> = Object.create(null);
  let reviewOnly = true;
  function addServices(services: ReturnType<typeof compileNetworkServices>, exportable: boolean) {
    if (!services) return;
    if (services.traffic) observeTraffic?.(services.traffic);
    if (exportable) files.push(...services.files);
    previewFiles.push(...services.files.filter(file => file.name.endsWith('.cli')));
    serviceChecks.push(...services.checks);
  }
  for (const target of nodes.values()) {
    const { node } = target;
    if (intent.ha.some(pair => pair.b === node.hostname)) continue;
    const inspectTraffic = Boolean(observeTraffic && supportsFortiServiceDesign(target.device));
    const pair = intent.ha.find(pair => pair.a === node.hostname);
    const project = configureNode(target, intent, Boolean(review?.hosts.includes(node.hostname)));
    if (node.baseline) baselineSources[node.hostname] = applyNetworkBaseline(project, node, target.device, intent.project, baselines);
    if (pair) {
      const cluster = prepareNetworkHa(project, target.device, pair, Boolean(node.baseline), review, captures);
      files.push(...cluster.files);
      previewFiles.push(...cluster.previewFiles);
      haPending.push(...cluster.pending); haReviews.push(...cluster.reviews);
      if (cluster.deliveryPrimary) verifiedPrimaries.set(node.hostname, cluster.deliveryPrimary);
      if (cluster.interfaces) addServices(compileNetworkServices(intent, target.device, project, cluster.interfaces,
        cluster.deliveryPrimary, inspectTraffic), Boolean(cluster.deliveryPrimary));
      continue;
    }
    const result = generate(project);
    const blocking = result.issues.filter(issue => issue.severity === 'error' || issue.pending);
    if (blocking.some(issue => issue.path !== 'platform.factoryReviewed')) reviewOnly = false;
    if (blocking.some(issue => issue.path === 'platform.factoryReviewed')) factoryReviewHosts.push(node.hostname);
    blockers.push(...blocking.map(issue => node.hostname + ' · ' + issue.message));
    warnings.push(...result.issues.filter(issue => issue.severity === 'warning' && !issue.pending).map(issue => '- ' + node.hostname + ' · ' + issue.message));
    if (!blocking.length && (!result.files.some(f => f.name === '02-interfaces.cli') ||
        result.previewBlocks.some(block => !result.files.some(f => f.name === block.file)))) {
      reviewOnly = false;
      blockers.push(`${node.hostname} còn CLI chờ xác minh tại bộ sinh thiết bị.`);
    }
    const devicePreviews = new Map(result.previewBlocks.filter(block => block.file === '02-interfaces.cli' || (node.baseline && block.file === '01-baseline.cli'))
      .map(block => [block.file, block.cli]));
    for (const { name, text } of result.files) if (name === '02-interfaces.cli' || (node.baseline && name === '01-baseline.cli')) {
      devicePreviews.set(name, text);
    }
    for (const [name, text] of devicePreviews) previewFiles.push({ name: 'devices/' + node.hostname + '/' + name, text });
    for (const file of result.files) if (file.name === '02-interfaces.cli' || (node.baseline && file.name === '01-baseline.cli') ||
      file.name === '00-preflight-readonly.txt' || file.name === 'review-checklist.md') {
      files.push({ name: 'devices/' + node.hostname + '/' + file.name, text: file.text });
    }
    const interfaces = devicePreviews.get('02-interfaces.cli') ?? '';
    if (!blocking.length || (interfaces && blocking.every(issue => issue.path === 'platform.factoryReviewed'))) {
      addServices(compileNetworkServices(intent, target.device, project, interfaces, undefined, inspectTraffic), !blocking.length);
    }
  }
  if (blockers.length) return { ready: false, summary: [...blockers, ...haPending].join('\n'), files: [],
    factoryReviewHosts: reviewOnly ? [...factoryReviewHosts, ...haReviews] : [],
    ...(reviewOnly && { previewFiles, stageFiles: [cablingTable(intent), ...files.filter(file => /\/(?:00-preflight-readonly\.txt|review-checklist\.md|evidence\.md)$/.test(file.name))] }) };
  const links = intent.links.map(l => '- ' + linkDescription(l));
  for (const target of nodes.values()) for (const [port, id] of target.accessPorts)
    links.push(`- ${target.node.hostname} ${port} · access VLAN ${id}.`);
  const addresses = intent.addresses.map(a => `- ${a.host} · VLAN ${a.vlan} · ${a.cidr}.`);
  for (const item of intent.uplinks ?? []) addresses.push(`- ${item.host} · WAN ${item.port} · ${item.cidr}.`);
  const hasClusterWan = intent.uplinks?.some(item => intent.ha.some(pair => pair.a === item.host));
  const hasSdwan = Boolean(intent.sdwan?.length);
  const hasLacp = intent.links.some(link => link.a.members);
  const serviceCli = files.filter(item => item.name.endsWith('-services.cli'));
  const serviceRollback = files.filter(item => item.name.endsWith('/service/06-Rollback.md'));
  const file = (name: string, lines: string[]) => files.push({ name, text: lineReport(lines) });
  files.push(cablingTable(intent));
  file('00-Precheck.md', ['# Kiểm tra trước khi áp dụng', '',
    'Phạm vi thiết bị mới theo topology. Lưu cấu hình đầy đủ của từng node và kiểm tra truy cập console/OOB trước khi chỉnh cổng.',
    'Chạy tệp 00-preflight-readonly.txt trong từng thư mục devices. Đối chiếu SKU, firmware, cổng, transceiver, VLAN và mọi phụ thuộc đang dùng.',
    'Dừng nếu có tải thật, khác port mapping, bất đồng native VLAN hoặc phát hiện thêm link có thể tạo vòng. Kiểm tra cấu hình đang chạy trước khi lập delta brownfield.',
    ...(hasLacp ? ['Đối chiếu từng cáp thành viên trong 02-Cabling.md, gồm module/cáp, tốc độ và duplex. Xác nhận từng nhóm LACP và cổng member còn trống. Giữ cáp data rời khi nạp cấu hình hai đầu.'] : []),
    ...(hasClusterWan ? ['Đối chiếu cổng WAN của cả hai node trong 02-Cabling.md. Hai cổng của mỗi WAN phải nối vào cùng segment Layer 2 tới gateway upstream. Xác nhận các đầu cáp ghi TBD và đường về tại upstream.'] : []),
    ...(serviceChecks.length ? ['Trước khi nối mạng, xác nhận VDOM root, VRF 0, bảng policy dành cho thiết kế mới, không có rule khác cho phép từ VLAN nguồn, PBR, SD-WAN hiện hữu, central NAT hoặc VIP làm thay đổi luồng. Dừng nếu khác điều kiện này.',
      'Đối chiếu ID route, ID policy và tên object trong manifest. Kiểm tra gateway của endpoint, tình trạng cổng WAN và đường về tại upstream.'] : []),
    ...(hasSdwan ? ['Đọc show system sdwan và show router static trước khi nạp. Đối chiếu ID member, rule, tên zone, health-check, route mặc định và đường đi tới probe theo precheck trong thư mục service.'] : []),
    '', ...links, ...addresses]);
  if (hasLacp || serviceChecks.length) {
    const steps = [
      'Hoàn tất 00-Precheck.md và lưu bản sao của từng thiết bị. Giữ các cổng kết nối người dùng cô lập trong khi cấu hình.',
      ...(intent.ha.length ? ['Hoàn tất chuẩn bị và ghép cụm FGCP theo checklist từng cụm. Xác minh Primary trên console trước khi nạp các tệp dùng chung trong thư mục primary-HOST. Nạp các tệp dọn cổng trong gói nếu có, rồi mới nạp interfaces.'] : []),
      'Áp dụng baseline đã yêu cầu và CLI interfaces trên đúng hostname. Xác minh tagging hai đầu và các subnet đã khai báo.',
      ...(hasLacp ? ['Nối cáp theo từng mã trong 02-Cabling.md. Kiểm tra từng member đã gia nhập nhóm đúng và forwarding, sau đó mới kiểm thử VLAN. Với FGCP, đối chiếu port-channel riêng của từng node trước khi thử failover.'] : []),
      ...(serviceChecks.length ? [hasSdwan ? 'Hoàn tất precheck trong thư mục service. Nạp tệp chứa SD-WAN, route và policy theo thứ tự đã sinh, rồi xác minh member, probe và thứ tự rule trước khi đưa cổng người dùng vào hoạt động.'
        : 'Hoàn tất precheck trong thư mục service, nạp tệp route/policy và đối chiếu thứ tự rule. Sau đó mới đưa cổng người dùng vào hoạt động.',
        'Kiểm tra từng luồng cho phép hoặc chặn, địa chỉ nguồn sau SNAT và một dịch vụ ngoài thiết kế. Tra session/log theo policy ID và xác minh implicit deny của bảng policy mới.'] : []),
    ];
    file('03-Implementation.md', ['# Trình tự cấu hình topology', '', ...steps.map((step, index) => `${index + 1}. ${step}`),
      ...(serviceCli.length ? ['', hasSdwan ? '## Tệp SD-WAN, route và policy' : '## Tệp route và policy', '', ...serviceCli.map(item => `- \`${item.name}\``)] : []),
      ...(haPending.length ? ['', 'Tệp dùng chung của cụm đang chờ bằng chứng sẽ xuất theo Primary sau khi xác minh.'] : []),
      ...(serviceChecks.length ? ['', '## Đối chiếu luồng', '', ...serviceChecks] : [])]);
  }
  file('05-Verification.md', ['# Kiểm chứng sau thay đổi', '', 'Đối chiếu từng cặp cổng và VLAN với trạng thái đọc thực tế của thiết bị.',
    'Kiểm tra trạng thái chuyển tiếp ở hai đầu, allowed/native VLAN, bảng MAC và kết nối từ hai đầu từng đường đã nêu. Một số adapter chuẩn bị cổng ở trạng thái shutdown, cần kiểm tra trạng thái vận hành trước khi kiểm thử lưu lượng.',
    ...(hasLacp ? ['Đối chiếu trạng thái actor/partner và member đang chuyển tiếp trên từng LAG. Thử ngắt một member trong phạm vi kiểm thử và đo lưu lượng sau khi phục hồi.'] : []),
    ...intent.ha.filter(pair => pair.lacpSecondary).map(pair => `FGCP ${pair.a}/${pair.b} · lacp-ha-secondary ${pair.lacpSecondary}. Kiểm tra kết quả chuyển tiếp và thời gian hội tụ sau failover.`),
    ...(hasClusterWan ? ['Kiểm tra reachability tới gateway WAN và luồng cho phép/chặn qua Primary. Sau failover có kiểm soát, xác minh vai trò mới, trạng thái in-sync, next-hop, policy và nguồn sau SNAT.'] : []),
    ...(hasSdwan ? ['Kiểm tra health-check và member được chọn cho phiên mới khi đường chính hoạt động, mất probe và phục hồi. Đối chiếu nguồn SNAT của phiên mới theo IP của member đang dùng.'] : []),
    '', ...links, ...addresses, ...routes, ...serviceChecks]);
  file('06-Rollback.md', ['# Khôi phục theo backup', '',
    'Ghi nhận kết quả precheck và lưu backup có thể khôi phục của từng hostname ngay trước khi thay đổi.',
    ...(serviceRollback.length ? ['Cô lập các cổng vừa kích hoạt. Rà lại phụ thuộc và hoàn tác policy, route và object trước khi khôi phục interfaces và baseline.',
      '', ...serviceRollback.map(item => `- \`${item.name}\``), ''] : []),
    'Khi mất đường quản trị, sai VLAN hoặc xuất hiện loop, dừng các bước tiếp theo và cô lập link mới theo sơ đồ cáp. Dùng console/OOB và quy trình restore của đúng nền tảng để khôi phục từng node đã thay đổi, theo thứ tự ngược với nhật ký thực hiện.',
    'Đối chiếu running-config, trạng thái cổng và kết nối với bản ghi precheck trước khi đưa link trở lại. Dùng bản backup thu ở bước precheck để khôi phục interfaces và baseline.']);
  file('07-Validation-Report.md', ['# Kết quả kiểm tra thiết kế', '',
    'Đã kiểm tra catalog, cổng vật lý, VLAN hai đầu, subnet, tính liên thông từng VLAN, vòng Layer 2 trong các link khai báo và các điều kiện xuất của từng bộ sinh.',
    'Đối chiếu trạng thái hiện trường, vai trò Primary, LAG, STP hội tụ và kết quả chuyển tiếp thực tế theo bằng chứng của từng nền tảng.',
    ...intent.ha.map(pair => `- Cụm FGCP A/P ${pair.a}/${pair.b}, group ${pair.groupName}, heartbeat ${pair.heartbeat1}/${pair.heartbeat2}. Hai nhánh data khớp cổng và VLAN.`), ...haPending,
    '', ...[...nodes.values()].map(t => `- ${t.node.hostname} · ${t.device.model} · ${t.device.os} ${t.device.version}${t.device.build ? ' build ' + t.device.build : ''}.`),
    '', ...links, ...addresses, ...routes, ...serviceChecks, ...warnings]);
  file('intent.json', [JSON.stringify(intent, null, 2)]);
  file('manifest.json', [JSON.stringify({ kind: 'network-topology-delivery', version: 1,
    stage: haPending.length ? 'ha-preparation' : 'complete', project: intent.project, baselineSources, pending: haPending,
    clusters: intent.ha.map(pair => ({ ...pair, primary: verifiedPrimaries.get(pair.a),
      files: files.filter(item => item.name.startsWith(`clusters/${pair.a}--${pair.b}/`)).map(item => item.name) })),
    ...(intent.services && { services: intent.services }),
    ...(intent.uplinks && { uplinks: intent.uplinks }), ...(intent.sdwan && { sdwan: intent.sdwan }), ...(intent.staticRoutes && { staticRoutes: intent.staticRoutes }),
    ...(intent.egressPolicies && { egressPolicies: intent.egressPolicies }),
    devices: [...nodes.values()].map(({ node, device, ports, vlanIds }) => ({ hostname: node.hostname, model: device.model,
      firmware: device.version, build: device.build, revision: device.hardwareRevision, baseline: node.baseline,
      linkIds: intent.links.filter(l => l.a.host === node.hostname || l.b.host === node.hostname).map(l => l.id),
      ports: [...ports], vlanIds: [...vlanIds], addresses: intent.addresses.filter(a => a.host === node.hostname),
      files: files.filter(f => f.name.startsWith('devices/' + node.hostname + '/')).map(f => f.name), sources: device.sources })) }, null, 2)]);
  if (haPending.length) return { ready: false, stage: 'ha-preparation', stageFiles: files, files: [], previewFiles, factoryReviewHosts: haReviews,
    summary: ['Gói chuẩn bị HA đã có precheck và cấu hình các node đủ điều kiện. CLI dùng chung của cụm đang chờ bằng chứng.', ...haPending].join('\n') };
  const services = serviceChecks.length ? `Gói có ${hasSdwan ? `${intent.sdwan!.length} zone SD-WAN, ` : ''}${(intent.staticRoutes?.length ?? 0) + (intent.sdwan?.length ?? 0)} static route và ${(intent.services?.length ?? 0) + (intent.egressPolicies?.length ?? 0)} policy kèm kiểm tra đường đi và thứ tự áp dụng. ` : '';
  return { ready: true, summary: `Đã biên dịch và kiểm tra ${nodes.size} thiết bị, ${intent.links.length} link, ${intent.vlans.length} VLAN và ${routes.length} đường truyền yêu cầu. ${services}Gói review có CLI theo hostname, precheck, verification và phương án khôi phục từ backup.`, files, factoryReviewHosts: [] };
}

export function runAssistantNetwork(input: string, review?: NetworkFactoryReview, captures: readonly NetworkHaCapture[] = [], baselines?: readonly ChangeBaseline[]): NetworkResult {
  try { return compile(readNetworkIntent(input), review?.input === input ? review : undefined, captures, baselines); }
  catch (error) { return { ready: false, files: [], factoryReviewHosts: [], summary: error instanceof Error ? error.message : 'Thiết kế topology chưa hợp lệ.' }; }
}

export function inspectNetworkTraffic(input: string, baselines?: readonly ChangeBaseline[]) {
  const designs: NetworkTrafficDesign[] = [];
  const result = compile(readNetworkIntent(input), undefined, [], baselines, design => designs.push(design));
  if (!result.ready && !result.stage && !result.previewFiles?.length) throw Error(result.summary);
  return designs;
}

function addNetworkVlan(intent: NetworkIntent, instruction: string) {
  // Read literal names/IDs from the original text, using the accent-folded copy only to match instructions.
  const source = instruction.trim().normalize('NFC').replace(/(?:,\s*|\s+)(?:giữ nguyên (?:toàn bộ )?(?:cấu hình|phần) còn lại(?: và cập nhật rollback)?|cập nhật rollback)[.!?]?$/iu, '').replace(/[.!?]$/, '');
  const folded = source.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd');
  const target = /^(?:them|tao|bo sung|add)\s+vlan\s+(\d+)\s+(?:(?:ten|named)\s+)?([a-z0-9_.-]+)\s+(.+)$/id.exec(folded);
  if (!target || folded.length !== source.length) throw new TopologyAmendmentTextError('Nêu ID, tên VLAN và hai đầu đường truyền hoặc mã link.');
  const literal = (span: [number, number]) => {
    if (source.slice(...span) !== folded.slice(...span)) fail('Tên VLAN, hostname và mã link cần dùng nguyên ký tự ASCII.');
  };
  literal(target.indices![2]);
  const id = Number(target[1]), name = target[2], location = target[3], start = target.indices![3][0];
  const linkList = /^(?:vao|tren|to|on)\s+(?:cac\s+)?links?\s+([a-z0-9_.-]+(?:\s*,\s*[a-z0-9_.-]+)*)$/id.exec(location);
  const journey = /^(?:tu|from)\s+([a-z0-9-]+)\s+(?:den|toi|to)\s+([a-z0-9-]+)$/id.exec(location);
  const requested = new Set<string>();
  if (linkList) {
    const [a,b] = linkList.indices![1]; literal([start+a, start+b]);
    for (const key of linkList[1].split(',')) requested.add(key.trim());
  } else if (journey) {
    for (const group of [1,2]) {
      const [a,b] = journey.indices![group]; literal([start+a, start+b]);
    }
    const [from,to] = [journey[1],journey[2]].map(host => intent.nodes.find(n => n.hostname.toLowerCase() === host.toLowerCase())?.hostname);
    if (!from || !to || from === to) fail('Nêu rõ hai hostname khác nhau đã khai báo trong topology.');
    // A firewall can terminate tagged networks but cannot bridge two links as a transit switch.
    const nodes = identifyNodes(intent);
    resolveLinkEndpoints(intent, nodes);
    const candidates = intent.links.filter(l => [l.a.host, l.b.host].every(host => host === from || host === to || !nodes.get(host)?.device.fortios));
    const route = pathsFrom(networkGraph(candidates), from).get(to);
    if (!route?.length) fail('Chưa có đường nối liên tục giữa hai hostname theo port mapping.');
    for (const key of route) {
      if (pathsFrom(networkGraph(candidates.filter(l => l.id !== key)), from).has(to)) {
        fail('Hai đầu có nhiều đường nối. Đối chiếu và nêu mã các trunk cần mang VLAN.');
      }
      requested.add(key);
      const link = candidates.find(l => l.id === key)!;
      for (const end of [link.a, link.b]) {
        const pair = intent.ha.find(p => p.a === end.host || p.b === end.host);
        if (!pair) continue;
        const peer = pair.a === end.host ? pair.b : pair.a;
        const peerLink = intent.links.find(l => [l.a, l.b].some(e => e.host === peer && e.port === end.port));
        if (!peerLink) fail('Cần link đối xứng cho member FGCP còn lại.');
        requested.add(peerLink.id);
      }
    }
  } else throw new TopologyAmendmentTextError('Nêu VLAN, tên và đường truyền. Ví dụ “Thêm VLAN 200 tên SERVER từ CORE-A đến ACCESS-01” hoặc “Thêm VLAN 200 tên SERVER vào link L1, L2”.');
  if (!Number.isInteger(id) || id < 1 || id > 4094) fail('VLAN ID phải từ 1 đến 4094.');
  const existing = intent.vlans.find(v => v.id === id);
  if (existing && existing.name !== name) fail(`VLAN ${id} đang dùng tên ${existing.name}. Xác nhận lại thiết kế.`);
  if (!existing) intent.vlans.push({ id, name });
  for (const key of requested) {
    const link = intent.links.find(l => l.id.toLowerCase() === key.toLowerCase());
    if (!link || link.mode !== 'trunk') fail(`${key} phải là trunk đã có trong port mapping.`);
    if (!link.vlans.includes(id)) link.vlans.push(id);
  }
  return id;
}

function assignAccess(intent: NetworkIntent, host: string, ports: string, vlan: number) {
  const node = intent.nodes.find(n => n.hostname.toLowerCase() === host.toLowerCase());
  if (!node) fail('Switch ' + host + ' chưa có trong topology.');
  const entries = intent.accessPorts ??= [];
  if (!entries.some(a => a.host === node.hostname && a.ports === ports && a.vlan === vlan))
    entries.push({ host: node.hostname, ports, vlan });
}

export function reviseNetworkEndpoint(intent: Pick<NetworkIntent, 'links'>, text: string) {
  const words = normalizeRequest(text);
  if (text.length !== words.length) return false;
  const change = /^(?:doi|sua|cap nhat|thay)\s+(cong(?:\s+(?:thanh vien|member)(?:\s+lacp)?)?|nhom lacp|port-channel)\s+(?:cua\s+)?([a-z0-9-]+)\s+(?:tren|cua)\s+link\s+([a-z0-9_.-]+)\s+(?:thanh|sang)\s+([a-z0-9./_-]+(?:\s*(?:\+|\bva\b)\s*[a-z0-9./_-]+)*)$/d.exec(words);
  if (!change) return false;
  const [, field, hostname, id] = change;
  const value = text.slice(...change.indices![4]);
  const link = intent.links.find(link => link.id.toLowerCase() === id);
  const end = link && [link.a, link.b].find(end => end.host.toLowerCase() === hostname);
  if (!link || !end) fail(`${text.slice(...change.indices![2])} chưa phải đầu cáp của link ${text.slice(...change.indices![3])}.`);
  if (/^(?:nhom|port-channel)/.test(field)) {
    if (!end.members) fail(`${link.id} tại ${end.host} cần là link LACP để đổi nhóm.`);
    end.port = value;
  } else if (end.members) end.members = value.split(/\s*\+\s*|\s+v[aà]\s+/iu);
  else {
    if (field !== 'cong') fail(`${link.id} tại ${end.host} chưa có cổng thành viên LACP.`);
    end.port = value;
  }
  return true;
}

function applyNetworkUpdate(intent: NetworkIntent, instruction: string, editContext: EgressEditContext) {
  const text = instruction.trim().normalize('NFC').replace(/[,.!?]$/u, '')
    .replace(/^(?:(?:đồng thời|sau đó|tiếp theo|và|hãy|nhờ bạn|giúp tôi|giúp mình|làm ơn)\s*,?\s+)+/iu, '')
    .replace(/(?:,?\s+)(?:nhé|giúp tôi|giúp mình|giữ nguyên (?:các |toàn bộ )?(?:phần|cấu hình) còn lại)$/iu, '');
  if (reviseNetworkEndpoint(intent, text) || reviseNetworkEgress(intent, text, editContext) ||
      appendNetworkEgress(intent, text.replace(/^(?:thêm|bổ sung)\s+/iu, ''))) return;
  const access = /^(?:gán|đặt)\s+cổng\s+(?:access\s+)?(\S+)\s+(?:trên|tại)\s+([\w-]+)\s+(?:vào|thuộc)\s+VLAN\s+(\d+)$/iu.exec(text);
  const replace = /^(?:đổi|thay|cập nhật)\s+(?:policy|dịch vụ)\s+(?:của\s+)?VLAN\s+(\d+)\s+thành\s+(?:chỉ\s+cho\s+phép\s+)?(HTTPS|HTTP|SSH|DNS|PING)\s+(?:tới|đến)\s+(?:(?:máy chủ|server)\s+)?([\d.]+)$/iu.exec(text);
  const flow = /^(?:(.+?)[,;]\s*(?:với\s+)?gateway\s+([\d./]+)\s+(?:trên|tại)\s+([\w-]+)\s*[,;]\s*)?chỉ\s+cho\s+phép\s+(HTTPS|HTTP|SSH|DNS|PING)(?:\s+từ\s+VLAN\s+(\d+))?\s+(?:tới|đến)\s+(?:(?:máy chủ|server)\s+)?([\d.]+)$/iu.exec(text);
  if (replace) {
    const existing = intent.services?.filter(s => s.sourceVlan === Number(replace[1])) ?? [];
    if (existing.length !== 1) fail('Cần đúng một policy đã khai báo cho VLAN ' + replace[1] + ' trong thiết kế hiện tại.');
    existing[0].service = replace[2].toUpperCase() as typeof existing[number]['service'];
    existing[0].destination = replace[3];
  } else if (access) {
    assignAccess(intent, access[2], access[1], Number(access[3]));
  } else if (!flow) {
    if (/chỉ\s+cho\s+phép/iu.test(text)) throw new TopologyAmendmentTextError('Cần dịch vụ, VLAN nguồn và IPv4 máy chủ. Ví dụ “Chỉ cho phép HTTPS từ VLAN 230 tới máy chủ 198.51.100.25”. Với VLAN mới, ghi cả đường trunk và gateway IP/CIDR trên firewall.');
    addNetworkVlan(intent, text);
  } else {
    const [, addition, gateway, specifiedHost, service, vlan, destination] = flow;
    const accessClause = addition && /^(.+)[,;]\s*cổng\s+access\s+(\S+)\s+(?:trên|tại)\s+([\w-]+)$/iu.exec(addition);
    const id = addition ? addNetworkVlan(intent, accessClause ? accessClause[1] : addition) : Number(vlan);
    if (!id || (vlan && Number(vlan) !== id)) fail('Cần xác định một VLAN nguồn nhất quán cho yêu cầu dịch vụ.');
    if (accessClause) assignAccess(intent, accessClause[3], accessClause[2], id);
    const nodes = identifyNodes(intent);
    const firewalls = [...nodes.values()].filter(n => n.device.fortios && (specifiedHost
      ? n.node.hostname.toLowerCase() === specifiedHost.toLowerCase()
      : intent.addresses.some(a => a.host === n.node.hostname && a.vlan === id)));
    if (firewalls.length !== 1) fail('Cần gateway FortiGate duy nhất cho VLAN ' + id + '. Đối chiếu hostname, VLAN và IP gateway trong planning.');
    const firewall = firewalls[0].node.hostname;
    if (gateway) {
      const old = intent.addresses.find(a => a.host === firewall && a.vlan === id);
      if (old && old.cidr !== gateway) fail('Gateway đã khai báo là ' + old.cidr + ' trên ' + firewall + '. Yêu cầu dịch vụ mâu thuẫn với IP planning.');
      if (!old) intent.addresses.push({host: firewall, vlan: id, cidr: gateway});
    }
    const services = intent.services ??= [];
    if (!services.some(s => s.sourceVlan === id && s.firewall === firewall && s.destination === destination && s.service === service.toUpperCase())) {
      // Re-parse JSON below through the same schema and per-platform validations as uploads.
      services.push({ firewall, sourceVlan: id, destination, service: service.toUpperCase() as typeof services[number]['service'] });
    }
  }
}

export function updateAssistantNetwork(previous: string, instruction: string | readonly string[], baselines?: readonly ChangeBaseline[],
  answers: readonly EgressEditAnswer[] = []): string {
  const intent = readNetworkIntent(previous);
  let portAliases: Map<string, ReadonlyMap<string, string>> | undefined;
  const editContext: EgressEditContext = { answers, targets: new Map(), changes: new Map(),
    resolveWanPort(host, value) {
      portAliases ??= new Map([...identifyNodes(intent)].map(([name, { device }]) => [name, portNameMap(device.ports)]));
      return portAliases.get(host)?.get(value.toLowerCase()) ?? value;
    },
  };
  const orders = typeof instruction === 'string' ? [instruction] : instruction;
  if (!orders.length) throw new TopologyAmendmentTextError('Nêu đối tượng và giá trị cần sửa trong topology.');
  try {
    for (const order of orders) {
      try {
        // One VLAN service order may itself contain commas and semicolons.
        applyNetworkUpdate(intent, order, editContext);
      } catch (error) {
        if (!(error instanceof TopologyAmendmentTextError)) throw error;
        const clauses = order.split(/[.!?](?=\s|$)|[;\r\n]+|(?:,\s*|\s+)(?:và|rồi|đồng thời|sau đó)\s+(?=(?:(?:đổi|sửa|cập nhật|chỉnh|thay|chuyển|bổ sung|thêm|gán|đặt|chọn|dùng|lấy)\s|(?:bật|tắt)\s+nat\b))/iu)
          .map(clause => clause.trim()).filter(Boolean);
        if (clauses.length < 2) {
          if (/\b(?:sd[- ]?wan|isp|wan (?:duong )?(?:chinh|du phong))\b/.test(normalizeRequest(order)))
            throw new TopologyAmendmentTextError('Nêu trường WAN hoặc SD-WAN cần sửa. Ví dụ “Đổi gateway WAN dự phòng”, “Đặt port20 làm đường chính SD-WAN” hoặc “Đổi đích ping SD-WAN”.');
          if (/\b(?:wan|route|tuyen|policy|nat|next[- ]hop)\b/.test(normalizeRequest(order)))
            throw new TopologyAmendmentTextError('Nêu route hoặc policy, trường cần sửa và giá trị mới. Ví dụ “Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3”.');
          throw error;
        }
        for (const clause of clauses) applyNetworkUpdate(intent, clause, editContext);
      }
    }
  } catch (error) {
    if (error instanceof EgressEditNeedsAnswer)
      throw new TopologyAmendmentNeedsAnswer({ orders, answers, question: error.question, prompt: error.message });
    throw error;
  }
  assignNetworkEgressIds(intent);
  try { return validateNetworkUpdate(intent, baselines); }
  catch (error) {
    if (!(error instanceof WanGatewayConflict)) throw error;
    const retry = reopenWanAddressAnswer(answers, error.host, error.port);
    if (!retry) throw error;
    throw new TopologyAmendmentNeedsAnswer({ orders, answers: answers.filter(answer => answer.key !== retry.question.key),
      question: retry.question, prompt: error.message + '\n' + retry.message });
  }
}

function validateNetworkUpdate(intent: NetworkIntent, baselines?: readonly ChangeBaseline[]) {
  // Validate the proposed design before returning a replacement. Pending human reviews may be collected again.
  const canonical = readNetworkIntent(JSON.stringify(intent));
  const next = JSON.stringify(canonical, null, 2);
  const checked = compile(canonical, undefined, [], baselines);
  if (!checked.ready && !checked.stage && !checked.factoryReviewHosts.length) fail(checked.summary);
  return next;
}
