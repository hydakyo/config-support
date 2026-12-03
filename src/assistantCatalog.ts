import { devices } from './catalog.ts';
import type { DeviceCatalogEntry } from './model.ts';

const exact = new Map<string, Set<string>>();
const brands = new Map<string, Set<string>>();
const families = new Map<string, Set<string>>();
export const assistantCatalogGroups = new Map<string, DeviceCatalogEntry[][]>();

// A hyphenated SKU stays one token: an unknown PA-415-XX must never resolve to PA-415.
function words(text: string) {
  return text.toLowerCase().replace(/[‐‑–—]/gu, '-').match(/[a-z0-9]+(?:-[a-z0-9]+)*\+?/g) ?? [];
}

function alias(index: Map<string, Set<string>>, text: string, model: string) {
  const key = words(text).join('').replace(/-/g, '');
  if (!key) return;
  const list = index.get(key) ?? new Set<string>();
  list.add(model);
  index.set(key, list);
}

for (const entry of devices) {
  const variants = assistantCatalogGroups.get(entry.model) ?? [];
  const sameHardware = variants.find(([item]) => item.vendor === entry.vendor && item.hardwareRevision === entry.hardwareRevision);
  if (sameHardware) { sameHardware.push(entry); continue; }
  variants.push([entry]);
  assistantCatalogGroups.set(entry.model, variants);

  const { model, product } = entry;
  const commercial = product.replace(/\s*\([^()]+\)\s*$/u, '').trim();
  if (/[^\d]/u.test(model)) alias(exact, model, model);
  alias(exact, product, model);
  alias(exact, commercial, model);
  if (/^\d+$/u.test(model)) alias(exact, entry.vendor + ' ' + model, model);
  if (/^(?:FG|FS)-\d+[A-Z]/u.test(model)) {
    alias(exact, model.slice(3), model);
    if (entry.fortios) alias(exact, 'FGT' + model.slice(3), model);
  }
  if (/^N9K-/u.test(model)) alias(exact, model.slice(4), model);
  if (/^DS-C\d/u.test(model)) {
    const mds = product.split(' · ')[0];
    alias(exact, mds, model);
    alias(exact, 'Cisco ' + mds, model);
  }
  if (entry.vendor === 'dell' && product.startsWith('Connectrix ')) {
    alias(exact, 'Dell ' + product, model);
    alias(exact, 'Dell ' + model, model);
  }
  if (/^PA-/u.test(model)) alias(exact, 'Palo Alto ' + model.slice(3), model);

  const family = model.split('-')[0];
  if (family.length >= 4 && /[a-z]/i.test(family) && /\d/.test(family)) alias(families, family, model);
  if (/^C\d{4}/u.test(family)) {
    if (model !== family) {
      alias(exact, 'Cisco ' + model.slice(1), model);
      alias(exact, 'Catalyst ' + model.slice(1), model);
    }
    alias(families, 'Catalyst ' + family.slice(1), model);
    alias(families, 'Cisco ' + family.slice(1), model);
  }
  // Aruba/HPE market families by series number; SKU is often only in parentheses.
  for (const name of commercial.match(/(?:CX|Aruba|FlexNetwork)\s+[0-9]{4}[a-z]*/gi) ?? []) alias(families, name, model);
  alias(brands, entry.vendor, model);
  const brand = words(product)[0];
  if (brand && !/\d/u.test(brand)) alias(brands, brand, model);
}

// Unlisted hardware with these catalog naming conventions must not fall back to a previous target.
const skuLike = /^(?:(?:fg|fgt|fs|pa)-?\d|(?:c\d{4}[a-z]*|n9k|ex\d{4}|qfx\d{4}|ccs|dcs)-[a-z0-9]|(?:jl|jh)\d{3}[a-z]|srx\d{3})/u;
export function findAssistantModelHints(query: string) {
  const tokens = words(query);
  const unknownModels = new Set<string>();
  const exactModels = new Set<string>();
  const ambiguousNames: Set<string>[] = [];
  const familyModels = new Set<string>();
  const brandModels = new Set<string>();
  for (let start = 0; start < tokens.length; start++) {
    let key = '';
    let longest: { models: Set<string>; end: number } | undefined;
    for (let end = start; end < Math.min(tokens.length, start + 12); end++) {
      key += tokens[end].replace(/-/g, '');
      const models = exact.get(key);
      if (models) longest = { models, end };
      const brand = brands.get(key);
      if (brand) for (const model of brand) brandModels.add(model);
      const group = families.get(key);
      if (group) for (const model of group) familyModels.add(model);
    }
    if (!longest && skuLike.test(tokens[start]) && !families.has(tokens[start].replace(/-/g, ''))) unknownModels.add(tokens[start]);
    if (longest) {
      if (longest.models.size > 1) ambiguousNames.push(longest.models);
      else for (const model of longest.models) exactModels.add(model);
      start = longest.end;
    }
  }
  const explicitModels = new Set(exactModels);
  for (const group of ambiguousNames) {
    // A separate exact SKU can identify which variant of the named product was intended.
    if (![...group].some((model) => explicitModels.has(model))) for (const model of group) exactModels.add(model);
  }
  return { unknownModels: [...unknownModels], exactModels: [...exactModels], familyModels: exactModels.size ? [] : [...(familyModels.size ? familyModels : brandModels)] };
}

// Used by the local baseline parser to consume only a complete catalog name at the cursor.
export function catalogNamePrefix(text: string): string | undefined {
  const tokens = text.toLowerCase().replace(/[‐‑–—]/gu, '-').matchAll(/[a-z0-9]+(?:-[a-z0-9]+)*\+?/g);
  let key = '', end = 0, count = 0, matched = 0;
  for (const token of tokens) {
    if (++count > 12 || (end === 0 && token.index !== 0) || !/^[\s()/·-]*$/u.test(text.slice(end, token.index))) break;
    key += token[0].replace(/-/g, '');
    end = token.index + token[0].length;
    if (exact.has(key) || families.has(key) || brands.has(key)) matched = end;
  }
  return matched ? text.slice(0, matched) : undefined;
}
