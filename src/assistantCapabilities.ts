import { catalogTopologyLabels, supportsCatalogTopology } from './catalogTopology.ts';
import type { DeploymentInput } from './deployment.ts';
import { normalizeRequest } from './assistantIntent.ts';
import type { DeviceCatalogEntry } from './model.ts';
import { findAdapter } from './platforms/index.ts';
import { isSanDevice } from './platforms/san.ts';
import { supportsPanosHa } from './panosHa.ts';
import { isAssistantPlatformField } from './assistantPatch.ts';
import { routingProtocolPatterns } from './assistantRoutingFields.ts';
import { routingAdapterIssue } from './assistantRoutingIntent.ts';

// Features with no general-purpose design input in the conventional workspace.
// Specialized factory cleanup and HA internal mechanisms are not generic adapters.
const unavailable = [
  ['OSPF', routingProtocolPatterns.ospf], ['BGP', routingProtocolPatterns.bgp],
  ['SD-WAN', routingProtocolPatterns.sdwan], ['VPN IPsec/IKE', /\b(?:ipsec|ikev?[12]?|vpn)\b/],
  ['VXLAN/EVPN', /\b(?:vxlan|evpn)\b/], ['route-map', /\broute[ -]?map\b/],
  ['redistribution', /\bredistribut(?:ion|e)\b/],
  ['DHCP snooping', /\bdhcp\s+snooping\b/], ['port security', /\bport[ -]security\b/],
  ['policy firewall / NAT', /\b(?:(?:firewall|security) (?:polic(?:y|ies)|rules?)|(?:polic(?:y|ies)|rules?) (?:firewall|tuong lua)|(?:snat|nat|pat)|(?:cho phep|chan|allow|deny) (?:traffic|luu luong|tcp|udp|icmp|https?|ssh|truy cap)|mo (?:cong|port) (?:tcp|udp|\d+)|(?:luat|chinh sach) (?:firewall|tuong lua))\b/],
  ['định tuyến tĩnh / động', /\b(?:static rout(?:e|ing)|default route|route tinh|tuyen tinh|dinh tuyen (?:tinh|dong)|them tuyen|dynamic routing|vrf|ecmp|policy[ -]based routing)\b/],
  ['destination NAT / VIP firewall', /\b(?:dnat|destination nat|firewall vip|vip firewall)\b/],
] as const;
export function unsupportedAssistantFeatures(request: string) {
  const folded = normalizeRequest(request);
  return unavailable.filter(([, expression]) => expression.test(folded)).map(([label]) => label);
}

export function assistantCapabilities(entry: DeviceCatalogEntry) {
  const adapter = findAdapter(entry);
  const fields = (adapter?.fieldsForDevice?.(entry) ?? adapter?.fields ?? []).filter(field => isAssistantPlatformField(field.key));
  const topologies = (Object.keys(catalogTopologyLabels) as DeploymentInput['kind'][]).filter(kind => supportsCatalogTopology(entry, kind));
  return {
    firmware: [entry.model, entry.os, entry.version, entry.build && 'build ' + entry.build, entry.hardwareRevision].filter(Boolean).join(' · '),
    baseline: entry.fortios ? ['FGT-BL-001', 'DNS', 'NTP', 'Syslog', 'TLS quản trị', 'FortiAnalyzer', 'chứng thư quản trị'] :
      fields.filter(field => field.section !== 'interfaces').map(field => field.label),
    interfaces: entry.fortios ? ['Cổng Layer 3', ...(!entry.cloudProvider ? ['VLAN', 'LACP'] : [])] :
      fields.filter(field => field.section === 'interfaces').map(field => field.label),
    workOrders: [
      ...(topologies.some(kind => kind === 'nexus-vpc' || kind === 'aruba-vsx' || kind === 'arista-mlag')
        ? ['Dựng cặp switch, khai báo VLAN và LACP theo node, xác minh online và xuất ZIP'] : []),
      ...(supportsPanosHa(entry) ? ['Palo Alto HA Active/Passive, preview A/B, đối chiếu cặp và baseline theo Active'] : []),
      ...(isSanDevice(entry) ? ['Zoning SAN mới cho một hoặc hai fabric độc lập, CLI theo fabric và hậu kiểm tại chỗ'] : []),
      ...(entry.fortios && !entry.cloudProvider && !entry.hypervisor && entry.version==='7.6.7' ? ['Chi nhánh greenfield: cổng access, trunk và policy liên VLAN theo planning', 'Static route IPv4, address, firewall policy/SNAT, SD-WAN manual, bản review IKEv2'] : []),
      ...(!routingAdapterIssue('ospf', entry) ? ['OSPFv2 cho một SVI'] : []),
      ...(!routingAdapterIssue('bgp', entry) ? ['eBGP IPv4 với một neighbor trực tiếp'] : []),
    ],
    topologies: topologies.map(kind => catalogTopologyLabels[kind]),
    services: entry.fortios && entry.version === '7.6.7' && entry.build === '3704' && !entry.hypervisor && !entry.cloudProvider
      ? ['IPv4 static route', 'address', 'firewall policy và interface SNAT', 'SD-WAN manual và WAN chính/dự phòng với ping health-check', 'VPN IKEv2 site-to-site hai đầu và hồ sơ review một đầu'] : [],
    sources: entry.sources.map(({ label, url }) => ({ label, url })),
  };
}

export function capabilityQuestion(text: string) {
  const query = normalizeRequest(text.trim());
  return /^(?:cho (?:toi|minh) (?:biet|xem) |liet ke |xem )?(?:(?:kha nang|capabilities|tinh nang|chuc nang)(?:\s|$)|.*\bho tro (?:gi|nhung gi|nhung tinh nang|nhung chuc nang)\b)/i.test(query) ||
    /\bco ho tro (?:ha|stack(?:wise)?|vpc|vsx|vsf|irf|mlag|mclag|fortilink|virtual chassis|(?:e?bgp|ospf(?:v2)?)(?: ipv4)?|sd[ -]?wan) (?:hay )?khong[?.!]*$/i.test(query);
}
