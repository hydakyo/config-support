const interfaceRow = (name: string, address: string, mask: string, vlan?: number) => [
  `    edit "${name}"`, '        set status up', '        set vrf 0', '        set mode static',
  `        set ip ${address} ${mask}`,
  ...(vlan ? ['        set vdom "root"', '        set type vlan', '        set interface "port9"', `        set vlanid ${vlan}`] : []),
  '    next',
].join('\n');

const sections: Record<string, string> = {
  'get system status': [
    'Version: FortiGate-201G v7.6.7,build3704,260101 (GA.M)', 'Serial-Number: FG201GLAB0000001', 'Hostname: FW-A',
    'Operation Mode: NAT', 'Current virtual domain: root', 'Virtual domains status: 1 in NAT mode, 0 in TP mode',
    'Virtual domain configuration: disable', 'Current HA mode: standalone',
  ].join('\n'),
  'show full-configuration system interface': [
    'config system interface',
    interfaceRow('port9', '198.51.100.1', '255.255.255.0'), interfaceRow('USERS', '192.0.2.1', '255.255.255.0', 20),
    interfaceRow('port19', '203.0.113.2', '255.255.255.248'), interfaceRow('port20', '198.18.1.2', '255.255.255.248'), 'end',
  ].join('\n'),
  'show full-configuration router static': 'config router static\n    edit 70\n        set status enable\n        set dst 0.0.0.0 0.0.0.0\n        set sdwan-zone "INTERNET"\n    next\nend',
  'show full-configuration router policy': 'config router policy\nend',
  'show full-configuration system settings': 'config system settings\n    set central-nat disable\n    set ngfw-mode profile-based\nend',
  'show full-configuration firewall address': [
    'config firewall address', '    edit "SRC_V20"', '        set subnet 192.0.2.0 255.255.255.0', '    next',
    '    edit "DST_P77"', '        set subnet 198.18.3.20 255.255.255.255', '    next', 'end',
  ].join('\n'),
  'show full-configuration firewall policy': [
    'config firewall policy', '    edit 77', '        set status enable', '        set name "WAN_P77"', '        set srcintf "USERS"',
    '        set dstintf "INTERNET"', '        set srcaddr "SRC_V20"', '        set dstaddr "DST_P77"', '        set action accept',
    '        set schedule "always"', '        set service "HTTPS"', '        set logtraffic all', '        set nat enable',
    '        set ippool disable', '        set comments "Temporary fixture comment"', '    next', 'end',
  ].join('\n'),
  'show full-configuration system sdwan': [
    'config system sdwan', '    set status enable', '    config zone', '        edit "virtual-wan-link"', '        next',
    '        edit "INTERNET"', '        next', '    end', '    config members',
    '        edit 1', '            set interface "port19"', '            set zone "INTERNET"', '            set gateway 203.0.113.1', '        next',
    '        edit 2', '            set interface "port20"', '            set zone "INTERNET"', '            set gateway 198.18.1.1', '        next', '    end',
    '    config health-check', '        edit "WAN-PING"', '            set protocol ping', '            set detect-mode active',
    '            set probe-packets enable', '            set server "203.0.113.10" "203.0.113.11"', '            set members 2 1',
    '            set update-static-route enable', '            set update-cascade-interface disable', '        next', '    end',
    '    config service', '        edit 1', '            set name "WAN-FAILOVER"', '            set mode manual', '            set load-balance disable',
    '            set src "all"', '            set dst "all"', '            set priority-members 1 2', '        next', '    end', 'end',
  ].join('\n'),
  'diagnose sys sdwan health-check': [
    'Health Check(WAN-PING):', 'Seq(1 port19): state(alive), packet-loss(0.000%)', 'Seq(2 port20): state(alive), packet-loss(0.000%)',
  ].join('\n'),
};

export function branchVerificationTranscript(commands: readonly string[], overrides: Record<string, string> = {}, host = 'FW-A') {
  return [...commands.flatMap(command => [`${host} # ${command}`, overrides[command] ?? sections[command]]), `${host} #`].join('\n');
}
