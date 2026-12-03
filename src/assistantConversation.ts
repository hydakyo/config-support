import { catalogNamePrefix, findAssistantModelHints } from './assistantCatalog.ts';
import type { AssistantMessage } from './assistantContract.ts';
import { fortiLinkRoleText, isFortiLinkRequest, normalizeRequest, requestedScope } from './assistantIntent.ts';
import { requestedNetworkChat } from './assistantNetworkChat.ts';
import { requestedIpsecPair } from './assistantIpsecPairIntent.ts';
import { requestedSanZoning } from './assistantSanIntent.ts';
import { requestedPanosHa } from './assistantPanosHaIntent.ts';
import { requestedSwitchPair } from './assistantSwitchPairIntent.ts';
import type { DeviceInput } from './model.ts';
import { validHostname } from './validator.ts';

type Scope = 'device' | 'switch-batch';
const hostnameAssignment = /(?<![\w.-])(?:hostname|tên máy|ten may)(?:\s*[:=]\s*|\s+)(?:(?:thành|thanh|là|la)\s+)?(?!(?:node|nút|nut|peer)\s+|b\s*[:=])([a-z0-9-]+)(?=$|[\s,;!?]|\.(?:\s|$))/giu;
export const assistantNarrowPrefix = /^(?:chỉ cần|chỉ|chi can|chi|only)\s+/iu;

function hostnameAssignments(text: string) {
  const source = text.normalize('NFC');
  const hosts = new Map<string, string>();
  for (const match of source.matchAll(hostnameAssignment)) {
    const prefix = normalizeRequest(source.slice(0, match.index));
    if (/(?:\bpeer|\b(?:node|nut)\s+b)\s+$/.test(prefix)) continue;
    const host = match[1];
    if (validHostname(host)) hosts.set(host.toLowerCase(), host);
  }
  return [...hosts.values()];
}

export function requestedAssistantHostname(turns: readonly string[]) {
  const latest = turns.map(hostnameAssignments).findLast(hosts => hosts.length > 0);
  return latest?.length === 1 ? latest[0] : undefined;
}

function requestIdentity(text: string) {
  const header = isFortiLinkRequest(text) ? fortiLinkRoleText(text, 'controller') : text;
  const hostname = requestedAssistantHostname([header]);
  const modelText = header.replace(hostnameAssignment, ' ');
  const { exactModels, unknownModels } = findAssistantModelHints(modelText);
  const models = [...exactModels, ...unknownModels];
  return { hostname, model: models.length === 1 ? models[0].toUpperCase() : undefined, scope: requestedScope(text) };
}

function isDeviceOrder(text: string) {
  const order = text.trim().replace(assistantNarrowPrefix, '');
  const words = normalizeRequest(order);
  if (/^(?:sua|doi|thay|chinh|cap nhat|kiem tra|doi chieu|so sanh|compare|rename|cau hinh lai)\b/.test(words)) return false;
  return /^(?:(?:bay gio|gio|tiep theo|sau do)[, ]+)?(?:tao|cau hinh|soan|dung|gen|baseline|thiet bi moi|greenfield|new device)\b/.test(words) ||
    Boolean(catalogNamePrefix(order));
}

// A named device or an explicit switch batch starts its own work order. Short
// replies, firmware corrections and updates to the same hostname stay together.
export function assistantJobBoundary(turns: readonly string[], current?: DeviceInput, target: Scope = 'device', networkHosts: readonly string[] = []) {
  let previous: ReturnType<typeof requestIdentity> = { hostname: current?.hostname, model: current?.model.toUpperCase(), scope: target };
  let previousNetwork = false;
  const known = new Set(networkHosts.map(hostname => hostname.toLowerCase()));
  let boundary: number | undefined;
  for (const [index, turn] of turns.entries()) {
    if (requestedNetworkChat(turn) || requestedIpsecPair(turn) || requestedSanZoning(turn) || requestedPanosHa(turn) || requestedSwitchPair(turn)) {
      if (index || previous.hostname || previous.scope === 'switch-batch') boundary = index;
      previous = { hostname: undefined, model: undefined, scope: 'device' };
      previousNetwork = true;
      continue;
    }
    const next = requestIdentity(turn);
    const attachedDevice = previousNetwork && next.hostname && known.has(next.hostname.toLowerCase()) &&
      !/^(?:tao|cau hinh|soan|gen|baseline|thiet bi moi|greenfield|new device)\b/.test(normalizeRequest(turn.trim()));
    if (attachedDevice) continue;
    const differentTarget = previousNetwork || (previous.hostname && previous.hostname.toLowerCase() !== next.hostname?.toLowerCase()) ||
      (previous.model && previous.model !== next.model) || previous.scope === 'switch-batch';
    const newSingle = next.scope !== 'switch-batch' && next.hostname && differentTarget;
    const newBatch = next.scope === 'switch-batch' && previous.scope === 'device' && (previousNetwork || previous.model || previous.hostname);
    if (next.model && (newSingle || newBatch) && isDeviceOrder(turn)) {
      boundary = index;
      previous = { ...next, scope: next.scope ?? 'device' };
      previousNetwork = false;
    } else {
      previous = { hostname: next.hostname ?? previous.hostname, model: next.model ?? previous.model, scope: next.scope ?? previous.scope };
    }
  }
  return boundary;
}

export function pendingAssistantMessages(messages: readonly AssistantMessage[], pendingFrom?: string) {
  const index = pendingFrom ? messages.findIndex(message => message.id === pendingFrom && message.role === 'user') : -1;
  return index < 0 ? [] : messages.slice(index).filter(message => !message.readOnly);
}

export function assistantMessagesForTurns(messages: readonly AssistantMessage[], turns: readonly string[]) {
  let first = messages.length;
  for (const turn of turns.toReversed()) {
    const index = messages.findLastIndex((message, index) => index < first && message.role === 'user' && message.content === turn);
    if (index < 0) break;
    first = index;
  }
  return messages.slice(first);
}

export function requestedConversationHost(text: string) {
  const match = /^(quay lai|tiep tuc)\s+(?:(?:cau hinh|thiet bi|yeu cau cho)\s+)?([a-z0-9-]+)[.!?]?$/i.exec(normalizeRequest(text.trim()));
  return match && validHostname(match[2]) ? { hostname: match[2], explicit: match[1] === 'quay lai' } : undefined;
}
