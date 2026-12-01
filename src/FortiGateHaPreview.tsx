import type { FortiGateHaInput } from './deployment';
import { fgcpSelectedHardware } from './fgcpHardware';
import { fgcpVmHeartbeatPair, fgcpVmProfile, fgcpVmSelectedPort } from './fgcpVmDesign';
import { fgcpPriorityDefaults } from './fortigateHa';
import type { DeviceCatalogEntry } from './model';

export default function FortiGateHaPreview({ device, hostname, settings }: {
  device: DeviceCatalogEntry;
  hostname: string;
  settings: FortiGateHaInput;
}) {
  const vm = fgcpVmProfile(device);
  const hardware = vm ? undefined : fgcpSelectedHardware(device, settings);
  const vmPort = vm ? fgcpVmSelectedPort(settings.vmHeartbeatPort) : undefined;
  const pair = vm ? fgcpVmHeartbeatPair(settings.vmAddressA ?? '', settings.vmAddressB) : undefined;
  const heartbeat = vmPort
    ? [{ port: vmPort, priority: settings.heartbeatPriority1 ?? '50' }]
    : hardware ? hardware.heartbeat.map((port, index) => ({
      port, priority: (index === 0 ? settings.heartbeatPriority1 : settings.heartbeatPriority2) ?? String(hardware.priorities[index]),
    })) : [];
  const nodes = [
    { name: 'A', hostname, priority: settings.priorityA ?? fgcpPriorityDefaults.a, address: pair ? `${pair.a.address}/${pair.prefix}` : settings.vmAddressA },
    { name: 'B', hostname: settings.peerHostname, priority: settings.priorityB ?? fgcpPriorityDefaults.b, address: pair ? `${pair.b.address}/${pair.prefix}` : settings.vmAddressB },
  ];
  const monitor = [settings.wanPort, settings.lanPort].filter(Boolean);

  return <section aria-labelledby="ha-preview-title">
    <h3 id="ha-preview-title">{vm ? 'FortiGate-VM' : 'FortiGate'} HA Active/Passive</h3>
    <dl className="ha-preview-data">
      {nodes.map((node) => <div key={node.name}>
        <dt>Node {node.name}</dt>
        <dd>{node.hostname || 'Chưa nhập hostname'}</dd>
        <dd>Priority <code>{node.priority || '—'}</code></dd>
        {vm && <dd>IP heartbeat <code>{node.address || '—'}</code></dd>}
      </div>)}
      <div><dt>Tên nhóm HA</dt><dd>{settings.groupName || 'Chưa nhập'}</dd></div>
      <div><dt>Group ID</dt><dd>{settings.groupId || 'Chưa nhập'}</dd></div>
      <div>
        <dt>{vm ? 'Heartbeat unicast' : 'Cổng heartbeat'}</dt>
        {heartbeat.length ? heartbeat.map(({ port, priority }) => <dd key={port}>
          <code>{port}</code> · Priority <code>{priority || '—'}</code>
        </dd>) : <dd>Chưa có cổng hợp lệ</dd>}
      </div>
      <div>
        <dt>Session pickup</dt><dd>{settings.sessionPickup ? 'Bật' : 'Tắt'}</dd>
        {!vm && monitor.length > 0 && <dd>Giám sát <code>{monitor.join(', ')}</code></dd>}
      </div>
    </dl>
  </section>;
}
