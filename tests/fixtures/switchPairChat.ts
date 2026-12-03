// Synthetic console captures for the three switch pair examples in the Assistant.
export const vpcChatStatus = [['NX-A', 'primary'], ['NX-B', 'secondary']].map(([host, role]) => [
  `${host}# show vpc brief`, 'vPC domain id : 42', 'Peer status : peer adjacency formed ok',
  'vPC keep-alive status : peer is alive', 'Configuration consistency status : success',
  'Per-vlan consistency status : success', 'Type-2 consistency status : success',
  `vPC role : ${role}`, 'Number of vPCs configured : 0', 'vPC Peer-link status',
  'id   Port   Status Active vlans', '1    Po100  up     1', `${host}#`,
].join('\n')).join('\n\n');

export const vsxChatStatus = ['primary', 'secondary'].map(role => [
  `CX-A# show vsx brief${role === 'secondary' ? ' vsx-peer' : ''}`,
  'ISL State : In-Sync', 'Device State : Peer-Established', 'Keepalive State : Keepalive-Established',
  `Device Role : ${role}`, 'Number of Multi-chassis LAG interfaces : 0', 'CX-A#',
].join('\n')).join('\n\n');

export const mlagChatStatus = [
  ['EOS-A', '198.51.100.6', '192.0.2.22', 'primary', 'secondary'],
  ['EOS-B', '198.51.100.5', '192.0.2.21', 'secondary', 'primary'],
].map(([host, peer, heartbeat, role, peerRole]) => [
  `${host}#show mlag detail`, 'MLAG Configuration:', 'domain-id : CAMPUS', 'local-interface : Vlan4094',
  `peer-address : ${peer}`, 'peer-link : Port-Channel100', `hb-peer-address : ${heartbeat}`, 'peer-config : consistent',
  'MLAG Status:', 'state : Active', 'negotiation status : Connected', 'peer-link status : Up', 'local-int status : Up',
  'system-id : 02:1c:73:c0:c6:12', 'dual-primary detection : Configured', 'dual-primary interface errdisabled : False',
  'MLAG Ports:', 'Disabled : 0', 'Configured : 0', 'Inactive : 0', 'Active-partial : 0', 'Active-full : 0',
  'MLAG Detailed Status:', `State : ${role}`, `Peer State : ${peerRole}`,
  'Hardware ready : True', 'Failover Cause(s) : None', 'Heartbeats sent/received : 100/100', 'UDP heartbeat alive : True',
  'Dual-primary action : errdisable-all', `${host}#show port-channel 100 all-ports`, 'Port Channel Port-Channel100:',
  'Active Ports:', 'Port                Time became active       Protocol    Mode',
  '-----------------------------------------------------------------------',
  'Ethernet49/1        15:33:41                 LACP        Active',
  'Ethernet50/1        15:33:41                 LACP        Active', `${host}#`,
].join('\n')).join('\n\n');
