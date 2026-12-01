import { listChangeBaselines, resolveChangeBaselines, type ChangeBaseline, type DesiredSetting } from './assistantChangeRegistry.ts';
import type { ChangeKey } from './assistantChangeParser.ts';
import type { NetworkNode } from './assistantNetworkInput.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';

export function applyNetworkBaseline(project: ProjectInput, node: NetworkNode, device: DeviceCatalogEntry, projectName?: string,
  registry?: readonly ChangeBaseline[]): Partial<Record<ChangeKey, DesiredSetting>> {
  const references = node.baseline === undefined ? [] : [node.baseline].flat();
  const keys = references.filter(ref => ref !== 'standard');
  let records: ChangeBaseline[] = [];
  if (keys.length) {
    if (!registry && typeof localStorage === 'undefined') throw Error('Cần kho baseline đã lưu trong trình duyệt này.');
    const available = registry ?? listChangeBaselines();
    records = keys.map(ref => {
      const matches = available.filter(record => record.id + '@' + record.version === ref);
      if (matches.length !== 1) throw Error(`Thiếu phiên bản baseline duy nhất ${ref} cho ${node.hostname}.`);
      return matches[0];
    });
  }
  const settings = keys.length || node.overrides ? resolveChangeBaselines(project.device, projectName, records, node.overrides ?? '') : {};
  if (settings.hostname && settings.hostname.value !== node.hostname) throw Error(`Hostname baseline xung đột port mapping của ${node.hostname}.`);
  if (node.dnsTransport) {
    if (!device.fortios) throw Error('Trường DNS transport hiện chỉ áp dụng cho FortiOS.');
    project.baseline.dnsTransport = node.dnsTransport;
    if (node.dnsServerHostnames) project.baseline.dnsServerHostnames = node.dnsServerHostnames;
  }
  if (device.fortios) {
    for (const key of ['idleMinutes','timezone','tls','dnsPrimary','dnsSecondary','ntpPrimary','ntpSecondary'] as const) {
      if (settings[key]) project.baseline[key] = settings[key].value;
    }
  } else if (settings.consoleTimeout || settings.vtyTimeout) {
    // The existing IOS/NX-OS baseline adapters emit one timeout to both lines.
    if (!settings.consoleTimeout || settings.consoleTimeout.value !== settings.vtyTimeout?.value ||
        !['IOS','IOS XE','NX-OS'].includes(device.os ?? '')) throw Error(`${node.hostname} cần timeout console và VTY giống nhau cho adapter baseline hiện tại.`);
    project.platform = { ...project.platform, timeout: settings.consoleTimeout.value };
  }
  return settings;
}
