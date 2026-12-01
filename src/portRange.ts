import type { Port } from "./model.ts";

const portName = "(?:(?:10ge|[a-z]+(?:-[a-z]+)*-?) *)?\\d+(?:/\\d+)*";
const singlePattern = new RegExp(`^${portName}(?![\\s\\S])`, "i");
const rangePattern = new RegExp(`^(${portName}) *- *(${portName})(?![\\s\\S])`, "i");
const portNumber = /^(?:0|[1-9]\d*)(?![\s\S])/;

export function portNameMap(ports: readonly Port[], requireVlan = true): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const numbers = new Map<string, string | null>();
  for (const port of ports) {
    const name = port.name.toLowerCase();
    if (port.physical && (!requireVlan || port.vlan) && port.cliNameVerified !== false) names.set(name, port.name);
    // Every matching label counts toward ambiguity, including ports that cannot export CLI.
    const number = port.frontPanelNumber ?? port.label;
    if (portNumber.test(number)) numbers.set(number, numbers.has(number) ? null : name);
  }
  for (const [number, name] of numbers) {
    const verified = name === null ? undefined : names.get(name);
    if (verified && !names.has(number)) names.set(number, verified);
  }
  return names;
}

const catalystAliases = new Map([
  ["g", "gi"], ["gigabitethernet", "gi"], ["fastethernet", "fa"], ["tengigabitethernet", "te"],
  ["twentyfivegige", "twe"], ["twentyfivegigabitethernet", "twe"], ["fortygigabitethernet", "fo"],
  ["fiftygige", "fif"], ["fiftygigabitethernet", "fif"],
  ["hundredgige", "hu"], ["hundredgigabitethernet", "hu"], ["fourhundredgig", "fou"], ["fourhundredgige", "fou"],
]);
const cliPrefixes = new Map<string, ReadonlyMap<string, string>>([
  ["IOS", catalystAliases],
  ["IOS XE", catalystAliases],
  ["Catalyst 1200/1300", new Map([
    ...catalystAliases, ["ge", "gi"], ["twopointfivegigabitethernet", "tw"], ["fivegigabitethernet", "fi"],
  ])],
  ["NX-OS", new Map([["eth", "ethernet"]])],
  ["VRP", new Map([["ge", "ge"], ["10ge", "10ge"]])],
]);

function normalizePortName(port: string, os?: string): string {
  const name = port.toLowerCase();
  const aliases = os && cliPrefixes.get(os);
  return aliases ? name.replace(/^((?:10)?[a-z]+) *(?=\d)/, (_, prefix: string) => aliases.get(prefix) ?? prefix) : name;
}

export function formatPortRange(first: string, last?: string): string {
  if (!last || first === last) return first;
  const prefix = first.replace(/\d+$/, "");
  return `${first}-${prefix === last.replace(/\d+$/, "") ? last.slice(prefix.length) : last}`;
}

export function numberedPortExample(names: ReadonlyMap<string, string>): string | undefined {
  const first = [...names.keys()].filter((name) => portNumber.test(name)).sort((a, b) => Number(a) - Number(b))[0];
  if (first === undefined) return;
  let last = Number(first);
  while (names.has(String(last + 1))) last += 1;
  return formatPortRange(first, String(last));
}

export function splitPortRow(line: string): string[] {
  return line.trim()
    .replace(/(?<=\d)[ \t]*([+-])[ \t]*(?=[a-z-]*\d)/gi, "$1")
    .split(/[ \t]+/);
}

interface PortSelection {
  names: string[];
  ranges: string[][];
}

export function resolvePortSelection(
  value: string,
  eligibleNames: ReadonlyMap<string, string>,
  os?: string,
): PortSelection | string {
  if (value.length > 4096) return "Danh sách cổng vượt quá 4.096 ký tự. Kiểm tra lại nội dung đã dán.";

  const names = new Set<string>();
  const ranges: string[][] = [];
  for (const part of value.split("+")) {
    const range = resolvePortRange(part.trim(), eligibleNames, os);
    if (typeof range === "string") return range;
    for (const name of range) {
      if (names.has(name)) return `Cổng ${name} bị lặp trong cùng danh sách.`;
      names.add(name);
    }
    ranges.push(range);
  }
  return { names: [...names], ranges };
}

export function compactPortRange(range: readonly string[], eligibleNames: ReadonlyMap<string, string>): string | undefined {
  const compact = formatPortRange(range[0], range.at(-1));
  const expanded = resolvePortSelection(compact, eligibleNames);
  // A numbered range can span differently named CLI ports or holes.
  if (typeof expanded !== "string" && expanded.names.length === range.length &&
    expanded.names.every((name, index) => name === range[index])) return compact;
}

function resolvePortRange(
  value: string,
  eligibleNames: ReadonlyMap<string, string>,
  os?: string,
): string[] | string {
  const unsupported = (name: string) => `Cổng ${name} chưa hỗ trợ xuất CLI cho model đã chọn.` +
    (portNumber.test(name) ? " Đối chiếu nhãn số hoặc dùng tên CLI trong danh mục cổng." : "");
  const name = eligibleNames.get(normalizePortName(value, os));
  if (name !== undefined) return [name];
  if (singlePattern.test(value)) return unsupported(value);
  const range = rangePattern.exec(value);
  if (!range) return "Nhập tên cổng hoặc dải có dạng cổng-đến. Dùng dấu + giữa các cổng hoặc dải rời.";

  const [, startInput, endInput] = range;
  const first = normalizePortName(startInput, os);
  const firstName = eligibleNames.get(first);
  if (firstName === undefined) return unsupported(startInput);

  const last = /^\d+$/.test(endInput) ? first.replace(/\d+$/, endInput) : normalizePortName(endInput, os);
  const startParts = first.split(/(\d+)/);
  const endParts = last.split(/(\d+)/);
  const changed = startParts.flatMap((part, index) => part === endParts[index] ? [] : [index]);
  if (startParts.length !== endParts.length || changed.length > 1 || changed.some((index) => index % 2 === 0)) {
    return "Hai đầu dải cổng chỉ được khác nhau ở một thành phần số.";
  }
  if (changed.length === 0) return [firstName];

  const [position] = changed;
  const start = Number(startParts[position]);
  const end = Number(endParts[position]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return "Dải cổng phải tăng dần và nằm trong danh mục của model.";
  }
  const canonicalParts = portNumber.test(first) ? startParts : firstName.split(/(\d+)/);
  const prefix = canonicalParts.slice(0, position).join("");
  const suffix = canonicalParts.slice(position + 1).join("");
  if (endParts[position] !== String(end)) {
    return unsupported(`${prefix}${endParts[position]}${suffix}`);
  }
  const names: string[] = [];
  // The first missing port will be reached before the number of catalog entries is exceeded.
  for (let offset = 0; offset <= Math.min(end - start, eligibleNames.size); offset += 1) {
    const index = start + offset;
    const key = `${prefix}${index}${suffix}`;
    const port = eligibleNames.get(key.toLowerCase());
    if (port === undefined) return unsupported(key);
    names.push(port);
  }
  return names;
}
