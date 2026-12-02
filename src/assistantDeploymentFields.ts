import { newDeployment, type DeploymentInput } from './deployment.ts';

type Kind = DeploymentInput['kind'];
type OptionalDesignFields = { [K in Kind]?: Partial<Omit<Extract<DeploymentInput, { kind: K }>, 'kind'>> };

const oob = { port: '', addressA: '', addressB: '', gateway: '' };
const keepalive = { keepaliveMode: 'direct' as const, keepalivePortA: '', keepalivePortB: '', oobAddressA: '', oobAddressB: '' };
const peerLink = { peerLinkId: '', peerLinkA1: '', peerLinkA2: '', peerLinkB1: '', peerLinkB2: '' };

// These examples describe types of optional design inputs. The wizard retains
// ownership of actual defaults and of all fields obtained from device review.
const optionalFields: OptionalDesignFields = {
  'fortigate-ha': { heartbeat1: '', heartbeat2: '', heartbeatPriority1: '', heartbeatPriority2: '', priorityA: '', priorityB: '',
    lacpSecondary: 'enable', vmHeartbeatPort: '', vmAddressA: '', vmAddressB: '', oob },
  'panos-ha': { priorityA: '', priorityB: '', ha1BackupPort: '', ha2Port: '', vmHa1BackupPort: '', vmHa2Port: '' },
  'fortilink-managed': { quarantineVlan: '' },
  'fgcp-fortilink': { oob },
  'fgcp-fortilink-mclag': { oob },
  'cisco-stackwise-virtual': { svlA1: '', svlA2: '', dadA: '', svlB1: '', svlB2: '', dadB: '', priorityA: '', priorityB: '' },
  'juniper-virtual-chassis': { vcpPortA: '', vcpPortB: '', vcpSpeed: '40G' },
  'aruba-vsf': { madVlan: '', madPort1: '', madPort2: '' },
  'aoss-vsf': { link11: '', link12: '', link21: '', link22: '', priority1: '', priority2: '' },
  'aoss-stack': { priority1: '', priority2: '' },
  'huawei-stack': { dad: { portA: '', portB: '' } },
  'aruba-vsx': { ...keepalive, islLag: '', islA1: '', islA2: '', islB1: '', islB2: '' },
  'nexus-vpc': { ...keepalive, ...peerLink },
  'arista-mlag': { ...peerLink, peerVlanId: '' },
};

export const blockedAssistantField = /password|secret|token|credential|community|private|observation|review|verified|captured|serials|prep|joined|refcnt|factory|ztp/i;
const deploymentProof = /^(?:aggregate|aggregateState|status|vmStatus|renumbered|formed|splitUp|routingIntent|mclagPrimarySerial)$/i;

type FieldShape = { [key: string]: string | boolean | FieldShape };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function designShape(record: Record<string, unknown>): FieldShape {
  const fields: FieldShape = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'kind' || blockedAssistantField.test(key) || deploymentProof.test(key)) continue;
    if (typeof value === 'string' || typeof value === 'boolean') fields[key] = value;
    else if (isRecord(value)) fields[key] = designShape(value);
  }
  return fields;
}

export function assistantDeploymentShape(kind: Kind): FieldShape {
  return designShape({ ...newDeployment(kind), ...optionalFields[kind] });
}

function projectDesign(template: FieldShape, record: Record<string, unknown>): FieldShape {
  const design: FieldShape = {};
  for (const [key, type] of Object.entries(template)) {
    const value = record[key];
    if (typeof type === 'string' && typeof value === 'string' && value.length <= 4096) design[key] = value;
    if (typeof type === 'boolean' && typeof value === 'boolean') design[key] = value;
    if (typeof type === 'object' && isRecord(value)) design[key] = projectDesign(type, value);
  }
  return design;
}

export function assistantDeploymentContext(input: DeploymentInput): FieldShape & { kind: Kind } {
  return { ...projectDesign(assistantDeploymentShape(input.kind), { ...input }), kind: input.kind };
}

export function assistantDeploymentFieldPaths(shape: FieldShape, prefix = ''): string[] {
  return Object.entries(shape).flatMap(([key, value]) => typeof value === 'object'
    ? assistantDeploymentFieldPaths(value, prefix + key + '.') : [prefix + key]);
}
