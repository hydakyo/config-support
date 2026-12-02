import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import { normalizeRequest, resolveAssistantRelease, type AssistantReleaseSelection } from './assistantIntent.ts';
import type { NetworkNode } from './assistantNetworkInput.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { devices } from './catalog.ts';
import { validHostname } from './validator.ts';

export type TopologyIdentityField = 'model' | 'version' | 'build' | 'revision';
export type TopologyIdentity = AssistantReleaseSelection & { model?: string };
export type TopologyNodeDraft = TopologyIdentity & Pick<NetworkNode, 'hostname' | 'baseline'>;
type NodeResolution = { node: NetworkNode; device: DeviceCatalogEntry; field?: never; question?: never }
  | { node?: never; device?: never; field: TopologyIdentityField; question: string };

const quote = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const osNames = [...new Set(devices.map(({ os }) => os).filter(Boolean))].map(name => quote(normalizeRequest(name!)));
const releasePrefix = new RegExp(`^(?:(?:dang chay|chay|dung|firmware|version|phien ban|${osNames.join('|')})[\\s:=]+)+`);
const knownVersions = new Set(devices.map(({ version }) => version.toLowerCase()));
const nodeLabel = String.raw`(?:switch|firewall|core|thiet bi|node)`;
const fieldLabel = String.raw`firmware|phien ban|version|sku|model|build|rev(?:ision)?`;
const declaration = new RegExp(String.raw`^(?:${nodeLabel}\s+)?([a-z0-9-]+)\s+(?:la|dung|model)\s+(.+)$`, 'd');
const reversed = new RegExp(String.raw`^(?:${nodeLabel}\s+)?(.+)\s+hostname\s+([a-z0-9-]+)$`, 'd');
const qualified = new RegExp(String.raw`^(?:(?:doi|sua|cap nhat)\s+)?(${fieldLabel})\s+(?:(?:cua|tren)\s+)?([a-z0-9-]+)\s*(?:(?:la|thanh|sang)\s+|[:=]\s*)?(.+)$`, 'd');
const hostFirst = /^(?:tren\s+)?([a-z0-9-]+)[\s,:=]+(?:(?:dang\s+chay|chay|dung)\s+)?(.+)$/d;

function releaseFields(value: string): AssistantReleaseSelection | undefined {
  let rest = normalizeRequest(value.trim()).replace(releasePrefix, '');
  const release: AssistantReleaseSelection = {};
  const candidate = /^[a-z0-9][a-z0-9.()/_+-]*(?=\s|,|$)/.exec(rest)?.[0];
  if (candidate && (knownVersions.has(candidate) || /\d+\.\d+|^v\d+r\d+/i.test(candidate))) {
    release.version = knownVersions.has(candidate) ? candidate : candidate.replace(/^v(?=\d+\.)/i, '');
    rest = rest.slice(candidate.length).replace(/^[,\s]+/, '');
  }
  while (rest) {
    const item = /^(build|rev(?:ision)?)\s*[-:=]?\s*(\d{1,8})(?=[,\s]|$)/.exec(rest);
    if (!item) return;
    const key = item[1] === 'build' ? 'build' : 'revision';
    if (release[key] !== undefined) return;
    release[key] = item[2];
    rest = rest.slice(item[0].length).replace(/^[,\s]+/, '');
  }
  return release;
}

function identityFields(raw: string): TopologyIdentity | undefined {
  const identity = raw.trim().replace(/^(?:model|sku)\s*[:=]?\s+/iu, '');
  const first = identity.match(/^[a-z0-9][a-z0-9+_-]*/i)?.[0];
  const model = catalogNamePrefix(identity) ?? (first && findAssistantModelHints(first).unknownModels.length ? first : undefined);
  const release = releaseFields(model ? identity.slice(model.length).replace(/^[,\s]+/, '') : identity);
  if (!release || (!model && !Object.keys(release).length)) return;
  return { ...(model && { model }), ...release };
}

export function readTopologyNode(source: string, knownHosts: ReadonlySet<string>) {
  const words = normalizeRequest(source);
  if (source.length !== words.length) return;
  const literal = (match: RegExpExecArray, group: number) => source.slice(...match.indices![group]);
  const field = qualified.exec(words);
  if (field && knownHosts.has(field[2])) {
    const key: TopologyIdentityField = field[1] === 'sku' || field[1] === 'model' ? 'model' : field[1] === 'build' ? 'build'
      : field[1].startsWith('rev') ? 'revision' : 'version';
    const update = readTopologyIdentityAnswer(literal(field, 3), key);
    if (update) return { hostname: literal(field, 2), update };
  }
  const forward = declaration.exec(words);
  const reverse = forward ? undefined : reversed.exec(words);
  const named = forward || reverse ? undefined : hostFirst.exec(words);
  const match = forward ?? reverse ?? (named && knownHosts.has(named[1]) ? named : undefined);
  if (!match) return;
  const hostname = literal(match, reverse ? 2 : 1);
  const update = identityFields(literal(match, reverse ? 1 : 2));
  if (!validHostname(hostname) || !update || (!update.model && !knownHosts.has(hostname.toLowerCase()))) return;
  return { hostname, update };
}

export function readTopologyIdentityAnswer(raw: string, field: TopologyIdentityField) {
  const value = raw.trim();
  const direct = field === 'revision' || field === 'build';
  const fields = direct && /^\d{1,8}$/.test(value) ? { [field]: value } : identityFields(value);
  if (fields?.[field] && (field === 'model' || !fields.model)) return fields;
}

export function resolveTopologyNode(node: TopologyNodeDraft): NodeResolution {
  const hints = findAssistantModelHints(node.model ?? '');
  if (hints.exactModels.length !== 1 || hints.unknownModels.length) {
    const suggestion = hints.familyModels.slice(0, 4).join(', ');
    const question = node.model ? `Bạn cho SKU chính xác của ${node.hostname} (${node.model}).${suggestion ? ' Catalog có ' + suggestion + '.' : ''}`
      : `${node.hostname} dùng model/SKU nào?`;
    return { field: 'model', question } as const;
  }
  const resolved = resolveAssistantRelease(hints.exactModels[0], node);
  if (!resolved.entry) return { field: resolved.field, question: `${node.hostname} · ${resolved.question}` };
  const { model, version, build, hardwareRevision } = resolved.entry;
  return { device: resolved.entry, node: { hostname: node.hostname, model, version, build, hardwareRevision, ...(node.baseline && { baseline: node.baseline }) } };
}
