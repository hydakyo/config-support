import { sanZoningExample } from '../../src/assistantSanIntent.ts';

export const enhancedMdsChat = sanZoningExample.replace('VSAN 10 zoneset', 'VSAN 10 mode Enhanced zoneset');

export const fosChatEvidence = [
  'zoning SAN mới cho hai fabric',
  'Brocade G610 9.2.2c1',
  'Fabric A hostname SAN-A cfg PROD_A cổng 0-1',
  'Fabric B hostname SAN-B cfg PROD_B cổng 2-3',
  ...sanZoningExample.split('\n').slice(3).map(line => line.replace(/\.$/, '')),
];
export const fosChatRequest = 'Tôi muốn ' + fosChatEvidence.join(' và ') + '.';

export function mdsChatActive(host = 'MDS-A', vsan = 10, zoneset = 'PROD_A') {
  return [
    `${host}# show zoneset active vsan ${vsan}`,
    `zoneset name ${zoneset} vsan ${vsan}`,
    `  zone name Z_HBA01_ARRAY01 vsan ${vsan}`,
    '    pwwn 10:00:00:00:00:00:00:01',
    '    pwwn 50:00:00:00:00:00:00:11',
    `${host}# show zone status vsan ${vsan}`,
    `VSAN: ${vsan} default-zone: deny distribute: full Interop: default`,
    '    mode: enhanced merge-control: allow',
    '    session: none',
    '    hard-zoning: enabled broadcast: disabled',
    'Full Zoning Database :',
    '    DB size: 214 bytes',
    '    Zonesets:1 Zones:1 Aliases: 2',
    'Active Zoning Database :',
    '    DB size: 146 bytes',
    `    Name: ${zoneset} Zonesets:1 Zones:1`,
    'Pending (Session) DB size:',
    '    Full DB Copy size: 0 bytes',
    '    Active DB Copy size: 0 bytes',
    'Status: Commit completed at 01:02:03 UTC Jan 02 2020',
    `${host}#`,
  ].join('\n');
}

export function mdsChatLicenses(host = 'MDS-A', count = 4) {
  return [
    `${host}# show port-license`,
    'Available port activation licenses are 0',
    '-----------------------------------------------',
    'Interface       Cookie    Port Activation License',
    '-----------------------------------------------',
    ...Array.from({ length: count }, (_, index) => `fc1/${1 + index}           ${16777216 + index}        acquired`),
    `${host}#`,
  ].join('\n');
}
