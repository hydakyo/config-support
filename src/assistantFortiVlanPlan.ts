import type { localClauseReader } from './assistantLocalClauses.ts';
import { integerInRange, parseCidr } from './validator.ts';

type ClauseReader = ReturnType<typeof localClauseReader>;
type Range = [first: number, last: number];
const rangeClause = /^(?:tu\s+)?(\d{1,4})\s*(?:[-–]|den|toi)\s*(\d{1,4})/i;
const rangeLimit = 64;
const idMarker = /\{(?:id|vid)\}/ig;
const nameClause = /^(?:ten|name)\s+(?:(?:vlan\s+)?(?:theo mau|dang)\s+)?([a-z0-9_-]*\{(?:id|vid)(?::0[2-4])?\}[a-z0-9_-]*)/id;
const addressClause = /^(?:gateway|ip(?:v4)?|dia chi ip)\s+(?:(?:theo mau|dang)\s+)?((?:(?:\d{1,3}|\{(?:id|vid)\})\.){3}(?:\d{1,3}|\{(?:id|vid)\})\/\d{1,2})/i;
const sampleClause = /^(?:voi\s+)?(?:ip\s+(?:range\s+)?)?(?:moi\s+)?vlan[\s,]+(?:vi\s+du\s+)?(?:vlan\s*)?(\d+)\s+(?:la\s+)?([\d.]+\/\d+)\s*[,;]?\s*tuong\s+tu\s+(?:voi\s+)?(?:cac\s+)?vlan\s+(\d+)\s*(?:-|–|den)\s*(\d+)/i;
const rowAddress = /^(?:ip(?:v4)?|gateway|dia chi ip)\s+(?:la\s+)?([\d.]+\/\d+)/i;

export function fortiVlanPlanReader() {
  let parent = '', namePattern = '', addressPattern = '';
  let range: Range | undefined;
  let count: number | undefined;
  let sample: { id: number; cidr: string; range: Range } | undefined;
  const names = new Map<number, string>();
  const addresses = new Map<number, string>();
  const put = (rows: Map<number, string>, id: string, value: string, label: string) => {
    const tag = Number(id);
    if (!integerInRange(id, 1, 4094)) throw Error('VLAN ID phải nằm trong dải 1–4094.');
    if (rows.has(tag) && rows.get(tag) !== value) throw Error(`Có hai giá trị ${label} cho VLAN ${id}. Xác nhận giá trị cần dùng.`);
    rows.set(tag, value);
  };

  function read({ take }: ClauseReader) {
    take(/^(?:va|voi|rieng)(?=\s+(?:vlan\s*\d|ten\s|gateway\s|ip\s))/i);
    const header = take(/^(?:trong|tren)\s+(?:(?:lacp|lcap|aggregate)\s+)?([a-z0-9_-]+)\s+(?:co|tao|them)\s+(?:(\d+)\s+)?vlan\b/id, [1]);
    if (header) {
      if (parent) throw Error('Mỗi yêu cầu này dùng một danh sách VLAN cho một aggregate.');
      parent = header[1];
      count = header[2] === undefined ? undefined : Number(header[2]);
      const span = take(rangeClause);
      if (span) range = [Number(span[1]), Number(span[2])];
      else {
        let row: RegExpExecArray | undefined;
        while ((row = take(/^(\d{1,4})\s+(?:ten\s+)?([a-z0-9_-]+)/id, [2]))) {
          put(names, row[1], row[2], 'tên');
          const ip = take(rowAddress);
          if (ip) put(addresses, row[1], ip[1], 'CIDR');
        }
      }
      return true;
    }
    const span = take(/^vlan\s+(?:tu\s+)?(\d{1,4})\s*(?:[-–]|den|toi)\s*(\d{1,4})/i);
    if (span) {
      if (range) throw Error('Xác nhận một dải VLAN cần tạo.');
      range = [Number(span[1]), Number(span[2])];
      return true;
    }
    const naming = take(nameClause, [1]);
    if (naming) {
      if (namePattern && namePattern !== naming[1]) throw Error('Có hai mẫu tên VLAN. Xác nhận mẫu cần dùng.');
      namePattern = naming[1];
      return true;
    }
    // A plain address belongs to a named VLAN or port, never to the entire range.
    const addressing = take(addressClause);
    if (addressing) {
      if ([...addressing[1].matchAll(idMarker)].length !== 1) throw Error('Mẫu gateway cần chứa đúng một {id} ở octet thay theo VLAN ID.');
      if (addressPattern && addressPattern !== addressing[1]) throw Error('Có hai mẫu gateway VLAN. Xác nhận mẫu cần dùng.');
      addressPattern = addressing[1];
      return true;
    }
    const example = take(sampleClause);
    if (example) {
      if (sample) throw Error('Có hai quy tắc mẫu IP cho VLAN. Xác nhận một quy tắc cần dùng.');
      sample = { id: Number(example[1]), cidr: example[2], range: [Number(example[3]), Number(example[4])] };
      return true;
    }
    const row = take(/^vlan\s*(\d{1,4})\s+(?:(?:ten|name)\s+([a-z0-9_-]+)|(?!(?:ip|gateway|dia chi)\b)([a-z0-9_-]+))/id, [2, 3]);
    if (row) {
      put(names, row[1], row[2] ?? row[3], 'tên');
      const ip = take(rowAddress);
      if (ip) put(addresses, row[1], ip[1], 'CIDR');
      return true;
    }
    const ip = take(/^vlan\s*(\d{1,4})\s+(?:ip(?:v4)?|gateway|dia chi ip)\s+(?:la\s+)?([\d.]+\/\d+)/i);
    if (ip) { put(addresses, ip[1], ip[2], 'CIDR'); return true; }
    return false;
  }

  function build(aggregate?: string) {
    if (!parent && !range && !namePattern && !addressPattern && !sample && !names.size && !addresses.size) return [];
    if (aggregate === '' || (parent && parent.toLowerCase() !== aggregate?.toLowerCase())) throw Error('Xác nhận tên aggregate chứa các VLAN được yêu cầu.');
    if (range && (range[0] < 1 || range[1] > 4094 || range[1] < range[0] || range[1] - range[0] + 1 > rangeLimit)) {
      throw Error(`Dải phải tăng dần, trong VLAN 1–4094 và tối đa ${rangeLimit} VLAN mỗi yêu cầu.`);
    }
    const ids = range ? Array.from({ length: range[1] - range[0] + 1 }, (_, index) => range![0] + index) : [...names.keys()];
    if (!ids.length || ids.length > rangeLimit || (count !== undefined && count !== ids.length)) {
      throw Error(`Kiểm tra số lượng, dải ID hoặc danh sách VLAN${aggregate ? ` trên ${aggregate}` : ''}.`);
    }
    if ([...names.keys(), ...addresses.keys()].some(id => !ids.includes(id))) throw Error('Có tên hoặc IP gán cho VLAN nằm ngoài danh sách yêu cầu.');
    const example = sample;
    const sampleParts = example && parseCidr(example.cidr)?.address.split('.');
    if (example && (!sampleParts || !ids.includes(example.id) || example.range[0] > example.range[1] ||
        !ids.includes(example.range[0]) || !ids.includes(example.range[1]))) throw Error('Kiểm tra VLAN và CIDR dùng làm mẫu cho dải.');
    const sampleFits = example && sampleParts && example.cidr.endsWith('/24') && sampleParts[2] === String(example.id) &&
      sampleParts.filter(octet => octet === String(example.id)).length === 1;
    const rows = ids.map(id => {
      const name = names.get(id) ?? namePattern.replace(/\{(?:id|vid)(?::0([2-4]))?\}/ig, (_, width) => String(id).padStart(Number(width ?? 0), '0'));
      const derived = sampleFits && id <= 255 && (id === example.id || (id >= example.range[0] && id <= example.range[1]))
        ? [sampleParts[0], sampleParts[1], id, sampleParts[3]].join('.') + '/24' : '';
      const explicit = addresses.get(id);
      const anchor = id === example?.id ? example.cidr : undefined;
      if (explicit && anchor && explicit !== anchor) throw Error(`Có hai địa chỉ gateway được nêu cho VLAN ${id}.`);
      const template = addressPattern.replace(idMarker, String(id));
      if (!explicit && !anchor && template && derived && template !== derived) throw Error(`Hai quy tắc gateway cho VLAN ${id} trả về địa chỉ khác nhau.`);
      const cidr = explicit ?? anchor ?? (template || derived);
      return { id, name, cidr };
    });
    const unnamed = rows.filter(row => !row.name).map(row => row.id);
    if (unnamed.length) throw Error(`Thiếu tên VLAN ${unnamed.join(', ')}. Ghi tên riêng hoặc mẫu như VLAN-{id}.`);
    if (new Set(rows.map(row => row.name.toLowerCase())).size !== rows.length) throw Error('Mỗi VLAN cần một tên interface riêng. Kiểm tra tên trùng.');
    const missing = rows.filter(row => !row.cidr).map(row => row.id);
    if (missing.length) throw Error(`Thiếu CIDR gateway cho VLAN ${missing.join(', ')}. Nêu IP từng VLAN hoặc mẫu như 10.1.{id}.1/24.`);
    const invalid = rows.find(row => !parseCidr(row.cidr));
    if (invalid) throw Error(`Gateway ${invalid.cidr} của VLAN ${invalid.id} chưa phải IPv4/CIDR hợp lệ.`);
    return rows;
  }

  return { read, build };
}
