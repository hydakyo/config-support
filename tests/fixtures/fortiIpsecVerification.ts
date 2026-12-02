// Site fixture for the FG-200F / FG-100F HQ-BR example. Values are written
// independently of the generator so tests can catch either side of a mismatch.
export function ipsecTranscript(commands: readonly string[], host: 'FW-HQ' | 'FW-BR', overrides: Readonly<Record<string, string>> = {}) {
  const hq = host === 'FW-HQ';
  const local = hq ? '10.20.120.0' : '10.30.20.0';
  const remote = hq ? '10.30.20.0' : '10.20.120.0';
  const peer = hq ? '198.51.100.2' : '203.0.113.2';
  const port = hq ? 'port19' : 'wan1';
  const gateway = hq ? '203.0.113.1' : '198.51.100.1';
  const sourceIf = hq ? 'HQ-BR' : 'port9';
  const destIf = hq ? 'APPS' : 'HQ-BR';
  const mask = '255.255.255.0';
  const values: Record<string, string> = {
    'get system status': [
      `Version: FortiGate-${hq ? '200F' : '100F'} v7.6.7,build3704,260101 (GA.M)`,
      'Virus-DB: LOCAL-IPSEC-CAPTURE-MARKER',
      `Serial-Number: ${hq ? 'FG200FLAB0000001' : 'FG100FLAB0000002'}`,
      `Hostname: ${host}`,
      'Operation Mode: NAT', 'Current virtual domain: root', 'Virtual domains status: 1 in NAT mode, 0 in TP mode',
      'Virtual domain configuration: disable', 'Current HA mode: standalone',
    ].join('\n'),
    'get vpn ipsec tunnel summary': `'HQ-BR' ${peer}:0  selectors(total,up): 1/1  rx(pkt,err): 341/0  tx(pkt,err): 290/0`,
    'show full-configuration vpn ipsec phase2-interface': [
      'config vpn ipsec phase2-interface', '    edit "HQ-BR-P2"', '        set phase1name "HQ-BR"',
      '        set proposal aes256-sha256', '        set pfs enable', '        set dhgrp 19',
      '        set src-addr-type subnet', '        set dst-addr-type subnet',
      `        set src-subnet ${local} ${mask}`, `        set dst-subnet ${remote} ${mask}`, '    next', 'end',
    ].join('\n'),
    'show full-configuration router static': [
      'config router static', '    edit 10', '        set status enable', `        set dst ${peer} 255.255.255.255`,
      `        set device "${port}"`, `        set gateway ${gateway}`, '        set distance 10', '    next',
      '    edit 20', '        set status enable', `        set dst ${remote} ${mask}`, '        set distance 10',
      '        set device "HQ-BR"', '    next', '    edit 21', '        set status enable',
      `        set dst ${remote} ${mask}`, '        set distance 254', '        set blackhole enable', '    next', 'end',
    ].join('\n'),
    'show full-configuration router policy': 'config router policy\nend',
    'show firewall address': [
      'config firewall address', '    edit "VPN-HQ-BR-A"', '        set subnet 10.20.120.0 255.255.255.0', '    next',
      '    edit "VPN-HQ-BR-B"', '        set subnet 10.30.20.0 255.255.255.0', '    next', 'end',
    ].join('\n'),
    'show full-configuration firewall policy': [
      'config firewall policy', '    edit 100', '        set status enable',
      `        set name "VPN-HTTPS-${hq ? 'IN' : 'OUT'}"`,
      `        set srcintf "${sourceIf}"`, `        set dstintf "${destIf}"`, '        set srcaddr "VPN-HQ-BR-B"',
      '        set dstaddr "VPN-HQ-BR-A"', '        set action accept', '        set schedule "always"',
      '        set service "HTTPS"', '        set nat disable', '        set logtraffic all', '    next', 'end',
    ].join('\n'),
    'show full-configuration system settings': 'config system settings\n    set ngfw-mode profile-based\n    set central-nat disable\nend',
    ['get router info routing-table details ' + peer]: [
      'Routing table for VRF=0', 'Routing entry for ' + peer + '/32', '  Known via "static", distance 10, metric 0, best',
      `  * vrf 0 ${gateway}, via ${port}, origin 2`,
    ].join('\n'),
    ['get router info routing-table details ' + remote.replace(/\.0$/, '.1')]: [
      'Routing table for VRF=0', 'Routing entry for ' + remote + '/24', '  Known via "static", distance 10, metric 0, best',
      `  * via HQ-BR tunnel ${peer} vrf 0, tun_id`,
    ].join('\n'),
  };
  return [...commands.flatMap(command => {
    const value = overrides[command] ?? values[command];
    if (value === undefined) throw Error('Missing IPsec fixture for ' + command);
    return [`${host} # ${command}`, value];
  }), `${host} #`].join('\n');
}
