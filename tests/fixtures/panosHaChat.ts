import { panosHaChatExample } from '../../src/assistantPanosHaIntent.ts';

export const panosVmChatExample = panosHaChatExample
  .replace('PA-440', 'VM-100-ESXi').replaceAll('PA-A', 'VM-A').replaceAll('PA-B', 'VM-B')
  .replace('ethernet1/7', 'ethernet1/5').replace('ethernet1/8', 'ethernet1/6');

export const panosHaEvidence = panosHaChatExample.split(/[\n]+|\.(?=\s|$)/).map(text => text.trim()).filter(Boolean);
export const panosHaHostedOrder = 'Tôi muốn ' + panosHaEvidence.join(' và ') + '.';

export function panosHaChatStatus(side: 'a' | 'b', active: 'a' | 'b' = 'b', vm = false) {
  const peer = side === 'a' ? 'b' : 'a';
  const prompt = `admin@${vm ? 'VM' : 'PA'}-${side.toUpperCase()}>`;
  const model = vm ? 'PA-VM' : 'PA-440';
  const backup = vm ? 'ethernet1/5' : 'ethernet1/7';
  const ha2 = vm ? 'ethernet1/6' : 'ethernet1/8';
  const management = (node: 'a' | 'b') => `192.0.2.${node === 'a' ? 11 : 12}`;
  const ha1Backup = (node: 'a' | 'b') => `198.51.100.${node === 'a' ? 5 : 6}`;
  const info = (node: 'a' | 'b') => [
    '    Mode: Active-Passive', `    State: ${active === node ? 'active' : 'passive'} (last 4 minutes)`,
    '    Device Information:', `      Model: ${model}`, `      Management IPv4 Address: ${management(node)}/24`,
    '    Version Information:', '      Build Release: 11.2.16-h2',
  ];
  return [
    `${prompt} show high-availability all`, 'Group 7:', '  Mode: Active-Passive', '  Local Information:', ...info(side),
    '    HA1 Control Link Information:', '      Interface: management', '      Link State: Up; Setting: auto',
    '    HA1 Backup Control Link Information:', `      Interface: ${backup}`, `      IP Address: ${ha1Backup(side)}/30`, '      Link State: Up; Setting: auto',
    '    HA2 Data Link Information:', `      Interface: ${ha2}`, '      Link State: Up; Setting: auto',
    '    State Synchronization: Complete; type: ethernet', '  Peer Information:', '    Connection status: up', ...info(peer),
    '    HA1 Backup Control Link Information:', `      IP Address: ${ha1Backup(peer)}`, '      Connection up',
    '    HA2 Data Link Information:', '      Keep-alive config log-only; status up; Primary HA2 Link',
    '  Configuration Synchronization:', '    Enabled: yes', '    Running Configuration: synchronized', prompt,
  ].join('\n');
}

export function vmHaChatCapture(side: 'a' | 'b', joined = false, count = 6) {
  const host = joined ? 'VM-' + side.toUpperCase() : 'PAN-VM';
  const prompt = `admin@${host}>`;
  const mac = `02:00:00:00:0${side}:`;
  const serial = side === 'a' ? '007900000000001' : '007900000000002';
  return [
    `${prompt} show system info`, `hostname: ${host}`, `ip-address: 192.0.2.${side === 'a' ? 11 : 12}`,
    'netmask: 255.255.255.0', 'default-gateway: 192.0.2.1', 'ip-assignment: static', `mac-address: ${mac}00`,
    'model: PA-VM', `serial: ${serial}`, 'vm-license: VM-100', 'vm-mode: VMware ESXi', 'vm-cpu-count: 4', 'sw-version: 11.2.16-h2',
    '', `${prompt} debug show vm-series interfaces all`, 'Interface_name Base-OS_port Base-OS_MAC PCI-ID Driver',
    `mgt eth0 ${mac}00 0000:03:00.0 vmxnet3`,
    ...Array.from({ length: count }, (_, index) => {
      const number = index + 1;
      return `Ethernet1/${number} eth${number} ${mac}0${number} 0000:04:0${number}.0 vmxnet3`;
    }),
    '', joined ? panosHaChatStatus(side, 'b', true) : prompt,
  ].join('\n');
}
