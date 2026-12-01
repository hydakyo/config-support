import { supportsFortiGateHa, type DeploymentInput } from './deployment.ts';
import { usesLegacyFgcpGuide } from './fgcpHardware.ts';
import type { InterfaceEntryValues } from './interfaceEntrySession.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { supportsPanosHa } from './panosHa.ts';

type Kind = DeploymentInput['kind'] | 'standalone';

// A shared editor keeps its raw entries alongside the original project. Its projected CLI inputs are derived again for the destination.
export function sharedHaEntries(from: Kind, to: Kind, device: DeviceCatalogEntry | undefined,
  values: InterfaceEntryValues): InterfaceEntryValues | undefined {
  if (!device || from === to || (from !== 'standalone' && to !== 'standalone')) return;
  const paired = from === 'standalone' ? to : from;
  const shared: InterfaceEntryValues = {};
  if (paired === 'panos-ha' && supportsPanosHa(device)) {
    if (Object.hasOwn(values, 'panos-rows')) shared['panos-rows'] = values['panos-rows'];
    return shared;
  }
  if (paired !== 'fortigate-ha' || !supportsFortiGateHa(device) || usesLegacyFgcpGuide(device)) return;
  // FortiGate-VM uses the project interface arrays directly. Physical devices also have a row editor and a pasted table.
  if (!device.hypervisor && !device.cloudProvider) {
    for (const key of ['fortigate-rows', 'fortigate-table'] as const) {
      if (Object.hasOwn(values, key)) shared[key] = values[key];
    }
  }
  return shared;
}
