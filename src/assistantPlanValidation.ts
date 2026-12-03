import { assistantResponseSchema, assistantTrafficResponseSchema, type AssistantPlan, type AssistantTrafficPlan } from './assistantContract.ts';
import { readAssistantSwitchRows, readInterfaceEntries } from './interfaceEntryDraft.ts';

const commandLine = /^\s*(?:config(?:ure)?\s|show\s|set\s|unset\s|edit\s|delete\s|next\s*$|end\s*$|interface\s+[\w/.-]+\s*$|router\s|vlan\s+[\d,-]+\s*$|system-view\s*$|undo\s|commit\s*$|ip address\s)/i;
const namedCredential = /(?:\b(?:psk(?:secret)?|pre[- ]shared[- ]key|api[-_ ]key|client[-_ ]secret|private[-_ ]key|auth[-_ ]token|bearer)\b(?:\s*[:=]\s*|\s+)["']?[^\s,;"']+|\b(?:password|passwd|secret|community)\s+["']?[^\s,;"']+|(?:mật khẩu|khóa bí mật|khoá bí mật)\s*(?::|=|là)\s*\S+)/i;
const credentialKey = /^(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|psk(?:secret)?|community)$/i;
const credentialText = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:set\s+(?:admin-)?(?:password|passwd|secret|token|community|psksecret)|(?:password|passwd|secret|token|api[_ -]?key|private[_ -]?key|community)\s*[:=]|snmp-server\s+community|enable\s+secret|username\s+\S+\s+(?:privilege\s+\d+\s+)?(?:password|secret))\s*["']?[^\s"']+/i;

export function looksLikeConfiguration(text: string, minimumCommandLines = 3) {
  if (credentialText.test(text) || namedCredential.test(text)) return true;
  return text.split(/\r?\n/).filter((line) => commandLine.test(line)).length >= minimumCommandLines;
}

export function looksLikeSanConsole(text: string) {
  return looksLikeConfiguration(text, 1) || /^\s*[\w.-]+(?:#|:(?:(?:FID|AD)\d+:)?[\w.-]+[>#])/im.test(text);
}

export function looksLikePanosConsole(text: string) {
  return looksLikeConfiguration(text, 1) || /^\s*(?:[\w.-]+@[\w.-]+(?:\([\w-]+\))?[>#]|(?:Local|Peer) Information:)/im.test(text);
}

// Check free-text fields in drafts as well as the chat, including multiline adapter values.
export function containsConfigurationText(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string' && looksLikeConfiguration(item)) return true;
    if (item && typeof item === 'object') {
      for (const [key, nested] of Object.entries(item)) {
        if (credentialKey.test(key) && nested !== null && nested !== '') return true;
        pending.push(nested);
      }
    }
  }
  return false;
}

// Use the same schema sent to the provider so new patch fields cannot bypass shape checks here.
interface PlanSchema {
  type?: string;
  enum?: readonly string[];
  anyOf?: readonly PlanSchema[];
  items?: PlanSchema;
  required?: readonly string[];
  properties?: Readonly<Record<string, PlanSchema>>;
  additionalProperties?: boolean | PlanSchema;
}

function matchesSchema(value: unknown, schema: PlanSchema): boolean {
  if (schema.anyOf) return schema.anyOf.some((option) => matchesSchema(value, option));
  if (schema.enum && !schema.enum.some((choice) => choice === value)) return false;
  switch (schema.type) {
    case 'null': return value === null;
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return Number.isSafeInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'array': return Array.isArray(value) && !!schema.items && value.every((item) => matchesSchema(item, schema.items!));
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      if (schema.required?.some((key) => !Object.hasOwn(value, key))) return false;
      return Object.entries(value).every(([key, item]) => {
        if (schema.properties && Object.hasOwn(schema.properties, key)) return matchesSchema(item, schema.properties[key]);
        const extra = schema.additionalProperties;
        return extra === true || (typeof extra === 'object' && matchesSchema(item, extra));
      });
    }
    default: return false;
  }
}

const structuredRows = new Set(['fortigate-rows', 'switch-rows', 'panos-rows', 'routed-rows', 'gaia-cluster-rows', 'srx-cluster-rows', 'san-aliases', 'san-zone']);

export function readAssistantTrafficPlan(value: unknown): AssistantTrafficPlan | undefined {
  if (!matchesSchema(value, assistantTrafficResponseSchema) || containsConfigurationText(value)) return;
  const plan = value as AssistantTrafficPlan;
  const { kind, ...fields } = plan;
  const quotes = Object.values(fields);
  if (kind === 'unsupported') return quotes.length ? undefined : plan;
  if (!quotes.length || quotes.some(quote => !quote.trim() || quote.length > 192 || /[\r\n]/.test(quote))) return;
  return plan;
}

export function readAssistantPlan(value: unknown): AssistantPlan | undefined {
  if (!matchesSchema(value, assistantResponseSchema)) return;
  const plan = value as AssistantPlan;
  if ((!plan.message.trim() && !plan.clarifications.length) || plan.message.length > 6_000 || looksLikeConfiguration(plan.message)) return;
  if ([...plan.clarifications, ...plan.assumptions].some((text) => !text.trim() || text.length > 1_000 || looksLikeConfiguration(text))) return;
  if (containsConfigurationText(plan.workspacePatch) || containsConfigurationText(plan.switchBatchPatch) ||
      containsConfigurationText(plan.routingPlan) || containsConfigurationText(plan.topologyPlan)) return;
  if (plan.topologyPlan) {
    const { kind, evidence, links, edits, egress } = plan.topologyPlan;
    const invalidQuote = (text: string) => !text.trim() || text.length > 512 || /[\r\n]/.test(text);
    if (plan.routingPlan || plan.switchBatchPatch || Object.keys(plan.workspacePatch).length ||
        (kind && (links !== undefined || edits !== undefined || egress !== undefined)) || (edits?.length && (links?.length || egress?.length)) ||
        evidence.length + (links?.length ?? 0) + (edits?.length ?? 0) + (egress?.length ?? 0) > 60 ||
        evidence.some(invalidQuote) || links?.some(link => Object.values(link).some(invalidQuote)) ||
        edits?.some(edit => Object.values(edit).some(invalidQuote)) || egress?.some(item => Object.values(item).some(invalidQuote))) return;
  }
  if (plan.routingPlan && (plan.switchBatchPatch || Object.keys(plan.workspacePatch).length || plan.routingPlan.evidence.length > 24 ||
      plan.routingPlan.evidence.some(text => !text.trim() || text.length > 160 || /[\r\n]/.test(text)))) return;
  try {
    if (plan.workspacePatch.values) {
      const { 'switch-rows': switchRows, ...otherRows } = plan.workspacePatch.values;
      if (switchRows !== undefined) readAssistantSwitchRows(switchRows);
      if (Object.keys(otherRows).some((key) => !structuredRows.has(key))) return;
      readInterfaceEntries(otherRows);
    }
    const batchRows = plan.switchBatchPatch?.template?.switchRows;
    if (batchRows !== undefined) readAssistantSwitchRows(batchRows);
  } catch { return; }
  return plan;
}
