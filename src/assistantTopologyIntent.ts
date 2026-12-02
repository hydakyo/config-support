import { catalogTopologyLabels, supportsCatalogTopology, type CatalogTopology } from './catalogTopology.ts';
import { isFortiLinkRequest, normalizeRequest } from './assistantIntent.ts';
import type { AssistantWorkspacePatch } from './assistantContract.ts';
import type { DeviceCatalogEntry, ProjectInput } from './model.ts';

type RequestedTopology = CatalogTopology | 'standalone';
const label = (kind: RequestedTopology) => kind === 'standalone' ? 'Standalone' : catalogTopologyLabels[kind];

const specific: { pattern: RegExp; kinds: CatalogTopology[] }[] = [
  { pattern: /\b(?:stackwise[ -]virtual|svl)\b/, kinds: ['cisco-stackwise-virtual'] },
  { pattern: /\bstackwise\b(?![ -]virtual)/, kinds: ['cisco-stackwise'] },
  { pattern: /\b(?:single[ -]ip(?: management)?|sim stacking)\b/, kinds: ['c1000-single-ip'] },
  { pattern: /\bvirtual chassis\b/, kinds: ['juniper-virtual-chassis'] },
  { pattern: /\bvcp\b/, kinds: ['juniper-virtual-chassis', 'nexus-vpc'] },
  { pattern: /\bvsf\b/, kinds: ['aruba-vsf', 'aoss-vsf'] },
  { pattern: /\bvsx\b/, kinds: ['aruba-vsx'] },
  { pattern: /\bvpc\b/, kinds: ['nexus-vpc'] },
  { pattern: /\bmlag\b/, kinds: ['arista-mlag'] },
  { pattern: /\birf\b/, kinds: ['comware-irf'] },
  { pattern: /\bclusterxl\b/, kinds: ['gaia-clusterxl'] },
  { pattern: /\bchassis cluster\b/, kinds: ['srx-chassis-cluster'] },
  { pattern: /\b(?:fabric[ -]a\s*\/\s*b|dual[ -]fabric|hai fabric)\b/, kinds: ['san-dual'] },
];
const physicalStacks: CatalogTopology[] = ['cisco-stackwise', 'c1300-stack', 'aoss-stack', 'huawei-stack'];
const firewallPairs: CatalogTopology[] = ['fortigate-ha', 'panos-ha', 'asa-ha', 'gaia-clusterxl', 'srx-chassis-cluster'];

function requestedInTurn(raw: string): readonly RequestedTopology[] | undefined {
  const text = normalizeRequest(raw).replace(/\b(?:hostname|ten cum|group[ -]name)\s*[:=]?\s+[a-z0-9_.-]+/g, '')
    .replace(/\b(?:dang|hien tai(?: dang)?|trang thai(?: la)?)\s+(?:o (?:che do )?)?(?:standalone|doc lap)\b/g, '')
    .replace(/\b[a-z0-9]+-[a-z0-9.-]+\b/g, token => /^(?:stackwise-virtual|active-passive|single-ip|dual-fabric|fabric-a|mc-lag)$/.test(token) ? token : ' ');
  if (/^(?:so sanh|giai thich|tim hieu)\b/.test(text)) return;
  if (/\b(?:(?:chuyen sang|dua ve|chay|chon|dung)\s+(?:standalone|doc lap)|(?:bo|tat|khong (?:dung|chay|bat))\s+(?:ha|stack|vsx|vsf|vpc|mlag))\b/.test(text)) return ['standalone'];
  const ha = /(?<![\w.-])(?:ha|fgcp|active[ /-]passive|active\s*\/\s*passive)(?![\w.-])/.test(text);
  if (isFortiLinkRequest(raw)) {
    if (/\b(?:mc[ -]?lag|mclag)\b/.test(text)) return [ha ? 'fgcp-fortilink-mclag' : 'fortilink-mclag'];
    if (ha) return /\bsplit\b/.test(text) ? ['fgcp-fortilink'] : ['fgcp-fortilink', 'fgcp-fortilink-mclag'];
    if (/\bsplit\b/.test(text)) return ['fortilink-split'];
    if (/\b(?:2|hai)\s+(?:con\s+)?fortiswitch\b/.test(text)) return ['fortilink-split', 'fortilink-mclag'];
    return ['fortilink-managed'];
  }
  const named = specific.filter(({ pattern }) => pattern.test(text)).flatMap(({ kinds }) => kinds);
  if (named.length) return named;
  if (/\bstack\b/.test(text)) return physicalStacks;
  if (ha || /\bfailover active(?:[ /-]standby)?\b/.test(text)) return firewallPairs;
  if (/\b(?:standalone|doc lap)\b/.test(text)) return ['standalone'];
}

export function resolveAssistantTopology(turns: readonly string[], device: DeviceCatalogEntry) {
  const requested = turns.map(requestedInTurn).findLast(Boolean);
  if (!requested) return {};
  const compatible = [...new Set(requested)].filter(kind => kind === 'standalone' || supportsCatalogTopology(device, kind));
  if (compatible.length === 1) {
    const kind = compatible[0];
    if (kind !== 'standalone' && physicalStacks.includes(kind)) {
      const count = turns.map(text => /\bstack(?:wise)?\s+(\d+)\s*(?:switch|member|thiet bi|con)\b/.exec(normalizeRequest(text))?.[1]).findLast(Boolean);
      if (count && Number(count) !== 2) return { question: `Bộ sinh ${label(kind)} cho ${device.model} hiện tạo một cụm 2 member. Bạn muốn tạo cấu hình cho cặp nào?` };
    }
    return { kind };
  }
  if (compatible.length > 1) return { question: `Với ${device.model}, bạn muốn dùng ${compatible.map(label).join(' hay ')}?` };
  const choices = (Object.keys(catalogTopologyLabels) as CatalogTopology[]).filter(kind => supportsCatalogTopology(device, kind));
  return { question: `${device.model} ${device.version} chưa có kiểu triển khai bạn vừa yêu cầu trong catalog.${choices.length
    ? ' Các kiểu có sẵn gồm Standalone, ' + choices.map(label).join(', ') + '.' : ' Kiểu có sẵn là Standalone.'}` };
}

export function checkAssistantTopologyPlan(request: RequestedTopology, patch: AssistantWorkspacePatch, current?: ProjectInput) {
  const sanMode = patch.platform?.sanMode ?? current?.platform?.sanMode;
  const kind = sanMode === 'dual' ? 'san-dual' : patch.deployment === undefined
    ? current?.deployment?.kind ?? 'standalone' : patch.deployment?.kind ?? 'standalone';
  if (kind !== request) return `Yêu cầu chọn ${label(request)}, nhưng thiết kế vừa nhận là ${label(kind)}. Cần hoàn tất bản thiết kế ${label(request)} trước khi thay đổi CLI.`;
}
