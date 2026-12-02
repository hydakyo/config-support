export const catalystBranchTopology = [
  'Topology', 'Node CORE-A C9300-24T 17.15.6', 'Node ACCESS-A C1000-24T-4G-L 15.2(7)E14',
  'VLAN 20 USERS', 'VLAN 90 NATIVE', 'VLAN 99 MGMT',
  'LACP LINK1 CORE-A 1 Gi1/0/1-2 ACCESS-A 5 Gi1/0/23-24 trunk 20,90,99 90',
  'Access ACCESS-A Gi1/0/1-4 20', 'IP CORE-A 99 192.0.2.2/24', 'IP ACCESS-A 99 192.0.2.3/24',
].join('\n');

export function catalystBranchTranscript(commands: readonly string[], host: 'CORE-A' | 'ACCESS-A' = 'ACCESS-A', {
  access = '20', allowed = '20,90,99', native = '90', protectedSvi = false, memberAllowed,
}: { access?: string; allowed?: string; native?: string; protectedSvi?: boolean; memberAllowed?: string } = {}) {
  const core = host === 'CORE-A';
  const group = core ? '1' : '5';
  const members = core ? ['Gi1/0/1', 'Gi1/0/2'] : ['Gi1/0/23', 'Gi1/0/24'];
  const serial = core ? 'FOC25010002' : 'FOC25010001';
  const showPort = (name: string, mode: 'access' | 'trunk', isMember = false) => [
    `Name: ${name}`, 'Switchport: Enabled', `Administrative Mode: ${mode === 'access' ? 'static access' : 'trunk'}`,
    `Operational Mode: ${mode === 'access' ? 'static access' : 'trunk'}`, 'Negotiation of Trunking: Off',
    `Access Mode VLAN: ${mode === 'access' && name === 'Gi1/0/1' ? access : mode === 'access' ? '20' : '1'}`,
    `Trunking Native Mode VLAN: ${native}`, `Trunking VLANs Enabled: ${isMember ? memberAllowed ?? allowed : allowed}`, 'Voice VLAN: none',
  ].join('\n');
  const outputs: Record<string, string> = {
    'show version': core ? [
      'Cisco IOS XE Software, Version 17.15.06',
      'Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.15.6, RELEASE SOFTWARE (fc3)',
      'Model Number : C9300-24T', `System Serial Number : ${serial}`,
      'Switch Ports Model SW Version SW Image Mode', '------ ----- ----- ---------- -------- ----',
      '* 1 65 C9300-24T 17.15.06 CAT9K_IOSXE INSTALL',
    ].join('\n') : [
      'Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version 15.2(7)E14, RELEASE SOFTWARE (fc3)',
      'Model number : C1000-24T-4G-L', `System serial number : ${serial}`,
      'Switch Ports Model SW Version SW Image', '------ ----- ----- ---------- --------',
      '* 1 28 C1000-24T-4G-L 15.2(7)E14 C1000-UNIVERSALK9-M',
    ].join('\n'),
    'show vlan brief': ['VLAN Name Status Ports', '---- ---- ------ -----', '1 default active', '20 USERS active',
      '30 LEGACY active', '90 NATIVE active', '99 MGMT active', '110 EXTRA active'].join('\n'),
    'show interfaces switchport': [...(!core ? [1, 2, 3, 4].map(i => showPort(`Gi1/0/${i}`, 'access')) : []),
      ...members.map(port => showPort(port, 'trunk', true)), showPort(`Po${group}`, 'trunk')].join('\n'),
    'show etherchannel summary': ['Flags: P - bundled in port-channel', 'Number of channel-groups in use: 1',
      'Number of aggregators: 1', 'Group Port-channel Protocol Ports', '----- ------------ -------- -----',
      `${group} Po${group}(SU) LACP ${members[0]}(P)`, `${members[1]}(P)`].join('\n'),
    'show ip interface brief': ['Interface IP-Address OK? Method Status Protocol',
      `Vlan99 192.0.2.${core ? '2' : '3'} YES manual up up`, ...(protectedSvi ? ['Vlan110 192.0.2.10 YES manual up up'] : [])].join('\n'),
    'show lacp internal': ['Flags: S - Slow LACPDUs A - Active mode', `Channel group ${group}`, 'Port Flags State Priority Admin Key Oper Key Port Number Port State',
      ...members.map((port, i) => `${port} SA bndl 32768 0x${group} 0x${group} 0x${i + 1} 0x3D`)].join('\n'),
  };
  return [...commands.flatMap(command => [`${host}# ${command}`, outputs[command]]), `${host}#`].join('\n');
}
