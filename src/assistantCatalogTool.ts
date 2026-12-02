import { assistantCatalogGroups, catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { assistantDeploymentFieldPaths, assistantDeploymentShape } from './assistantDeploymentFields.ts';
import { catalogTopologyLabels, supportsCatalogTopology, type CatalogTopology } from './catalogTopology.ts';
import { fgcpHeartbeatOptions, fgcpHardware } from './fgcpHardware.ts';
import { panosBranchHaPorts, panosHaPortLabel, panosHaProfile } from './panosHa.ts';
import { stackwiseDevice, stackwiseProfile } from './stackwiseCatalog.ts';
import { svlStandalonePorts } from './stackwiseVirtualCatalog.ts';
import { vpcKeepaliveCandidates, vpcLinks, vpcPeerLinkCandidates } from './vpcCatalog.ts';
import { vsxIslCandidates, vsxKeepaliveCandidates, vsxLinks } from './vsxCatalog.ts';
import type { DeviceCatalogEntry, Port } from './model.ts';

export const assistantCatalogTool = {
  type: 'function', name: 'lookup_device_catalog',
  description: 'Tra danh mục của ứng dụng bằng SKU hoặc tên thương mại đầy đủ. Trả danh tính, các firmware hoặc revision cần phân biệt, topology, trường thiết kế và vai trò cổng. Chỉ dùng để tra cứu thiết kế.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['model'],
    properties: {
      model: { type: 'string', description: 'SKU hoặc tên thương mại được nêu trong yêu cầu.' },
      vendor: { type: 'string', description: 'Hãng thiết bị nếu cần phân biệt cùng tên.' },
      version: { type: 'string', description: 'Phiên bản firmware người dùng đã nêu.' },
      build: { type: 'string', description: 'Build firmware người dùng đã nêu.' },
      hardwareRevision: { type: 'string', description: 'Revision phần cứng nếu đã biết.' },
      topology: { type: 'string', description: 'Khóa topology của ứng dụng khi cần tra cổng theo member, ví dụ cisco-stackwise.' },
      port: { type: 'string', description: 'Tên CLI chính xác của một cổng cần đối chiếu, ví dụ Ethernet1/49.' },
    },
  },
} as const;

const fields = Object.keys(assistantCatalogTool.parameters.properties);
const normalizeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const topologies = Object.keys(catalogTopologyLabels) as CatalogTopology[];
const maxChoices = 10;
const maxPorts = 192;

function queryFromArguments(input: unknown) {
  if (typeof input === 'string') {
    if (input.length > 1200) return;
    try { input = JSON.parse(input); } catch { return; }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const query: Partial<Record<keyof typeof assistantCatalogTool.parameters.properties, string>> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!fields.includes(key) || typeof value !== 'string' || value.length > 96 || !/^[A-Za-z0-9./() _+:-]+$/.test(value)) return;
    query[key as keyof typeof query] = value.trim();
  }
  if (query.model) return { ...query, model: query.model };
}

function releaseIdentity({ vendor, model, product, os, version, build, hardwareRevision, hypervisor, cloudProvider }: DeviceCatalogEntry) {
  return { vendor, model, product, os, version, build, hardwareRevision, hypervisor, cloudProvider };
}

function releaseChoices(status: 'needs-release' | 'release-not-listed', entries: readonly DeviceCatalogEntry[]) {
  return { status, matchCount: entries.length, choices: entries.slice(0, maxChoices).map(releaseIdentity) };
}

const portNames = (rows: readonly Port[]) => rows.map(({ name }) => name);

function topologyHardware(kind: CatalogTopology, device: DeviceCatalogEntry) {
  if (kind === 'fortigate-ha') {
    const hardware = fgcpHardware(device);
    if (hardware) return { defaultHeartbeat: hardware.heartbeat, heartbeatCandidates: fgcpHeartbeatOptions(device) };
  }
  if (kind === 'panos-ha') {
    const profile = panosHaProfile(device);
    return { defaultLinks: profile.links.map(({ name, port, addressing }) => ({ role: name, port: panosHaPortLabel(port), addressing })),
      selectableBranchPorts: panosBranchHaPorts(device), transport: profile.transport };
  }
  if (kind === 'nexus-vpc') return { defaultLinks: vpcLinks({}, device), peerLinkCandidates: portNames(vpcPeerLinkCandidates(device)),
    keepaliveCandidates: portNames(vpcKeepaliveCandidates(device)) };
  if (kind === 'aruba-vsx') return { defaultLinks: vsxLinks(device, {}), islCandidates: portNames(vsxIslCandidates(device)),
    keepaliveCandidates: portNames(vsxKeepaliveCandidates(device)) };
  if (kind === 'cisco-stackwise-virtual') return { svlCandidates: portNames(svlStandalonePorts(device)),
    dadCandidates: portNames(svlStandalonePorts(device, 'dad')) };
  if (kind === 'cisco-stackwise') {
    const profile = stackwiseProfile(device);
    if (profile) return { stackCable: profile.cable, stackKit: profile.kit, ringGbps: profile.ringGbps };
  }
}

export function lookupAssistantCatalog(input: unknown) {
  const query = queryFromArguments(input);
  if (!query) return { status: 'invalid-query' };
  const namedSku = [...assistantCatalogGroups.keys()].find(model => model.toLowerCase() === query.model.toLowerCase());
  const literalSku = namedSku && (!/^\d+$/.test(namedSku) || query.vendor) ? namedSku : undefined;
  if (!literalSku && catalogNamePrefix(query.model) !== query.model) return { status: 'model-not-listed' };
  const { exactModels, familyModels, unknownModels } = literalSku ? { exactModels: [literalSku], familyModels: [], unknownModels: [] }
    : findAssistantModelHints(query.model);
  if (unknownModels.length) return { status: 'model-not-listed' };
  const models = (exactModels.length ? exactModels : familyModels)
    .flatMap(model => assistantCatalogGroups.get(model) ?? [])
    .filter(([entry]) => !query.vendor || normalizeKey(entry.vendor) === normalizeKey(query.vendor));
  if (!models.length) return { status: 'model-not-listed' };
  const distinct = new Map(models.map(([entry]) => [entry.model, { model: entry.model, vendor: entry.vendor, product: entry.product }]));
  if (!exactModels.length || distinct.size > 1) {
    return { status: 'needs-model', matchCount: distinct.size, choices: [...distinct.values()].slice(0, maxChoices) };
  }

  const known = models.flat();
  const version = query.version?.toLowerCase();
  const releases = known.filter(entry => (!version || entry.version.toLowerCase() === version ||
    (/^v\d/.test(version) && entry.version.toLowerCase() === version.slice(1))) &&
    (!query.build || entry.build === query.build) && (!query.hardwareRevision ||
      normalizeKey(entry.hardwareRevision ?? '') === normalizeKey(query.hardwareRevision) ||
      (/^\d+$/.test(query.hardwareRevision) && normalizeKey(entry.hardwareRevision ?? '') === 'rev' + query.hardwareRevision)));
  if (!releases.length) return releaseChoices('release-not-listed', known);
  if (releases.length > 1) return releaseChoices('needs-release', releases);

  const [entry] = releases;
  const supported = topologies.filter(kind => supportsCatalogTopology(entry, kind));
  const availableTopologies = ['standalone', ...supported];
  if (query.topology && !availableTopologies.includes(query.topology)) return {
    status: 'topology-not-listed', release: releaseIdentity(entry), topologies: availableTopologies,
  };
  const inventory = query.topology === 'cisco-stackwise' ? stackwiseDevice(entry)?.ports ?? entry.ports : entry.ports;
  const portName = query.port?.toLowerCase();
  const ports = portName ? inventory.filter(port => port.name.toLowerCase() === portName) : inventory;
  return {
    status: 'exact-release', release: releaseIdentity(entry),
    topologies: availableTopologies,
    topologyFields: supported.filter(kind => !query.topology || kind === query.topology).map(kind => ({ kind,
      fields: kind === 'san-dual' ? ['platform.sanMode'] : assistantDeploymentFieldPaths(assistantDeploymentShape(kind)),
      hardware: topologyHardware(kind, entry),
    })),
    portCount: ports.length, portListTruncated: ports.length > maxPorts,
    ports: ports.slice(0, maxPorts).map(({ name, physical, media, role, vlan, lacp, cliNameVerified }) => ({
      name, physical, media, role, vlan, lacp, cliNameVerified: cliNameVerified !== false,
    })),
    sources: entry.sources.slice(0, 5),
  };
}
