import { integerInRange } from "./validator.ts";

// A short endpoint varies the last number. Two full endpoints can vary one number.
const portName = "(?:[a-z]+(?:-[a-z]+)*-?)?\\d+(?:/\\d+)*";
const singlePattern = new RegExp(`^${portName}(?![\\s\\S])`, "i");
const rangePattern = new RegExp(`^(${portName}) *- *(${portName})(?![\\s\\S])`, "i");

export function resolvePortSelection(
  value: string,
  eligibleNames: ReadonlyMap<string, string>,
  normalize: (name: string) => string = (name) => name,
): { names: string[]; end?: string } | string {
  const name = eligibleNames.get(normalize(value));
  if (name !== undefined) return { names: [name] };
  if (singlePattern.test(value)) return `Cổng ${value} chưa hỗ trợ xuất CLI cho model đã chọn.`;

  const range = rangePattern.exec(value);
  if (!range) return "Dùng tên cổng trong danh mục hoặc dải có dạng cổng-đến.";

  const first = normalize(range[1]);
  const firstName = eligibleNames.get(first);
  if (firstName === undefined) return `Cổng ${range[1]} chưa hỗ trợ xuất CLI cho model đã chọn.`;

  const last = /^\d+$/.test(range[2]) ? first.replace(/\d+$/, range[2]) : normalize(range[2]);
  const startParts = first.split(/(\d+)/);
  const endParts = last.split(/(\d+)/);
  const changed = startParts.flatMap((part, index) => part === endParts[index] ? [] : [index]);
  if (startParts.length !== endParts.length || changed.length > 1 || changed.some((index) => index % 2 === 0)) {
    return "Hai đầu dải cổng chỉ được khác nhau ở một thành phần số.";
  }
  if (changed.length === 0) return { names: [firstName] };

  const [position] = changed;
  const start = Number(startParts[position]);
  const end = Number(endParts[position]);
  if (!integerInRange(endParts[position], start, start + eligibleNames.size - 1)) {
    return "Dải cổng phải tăng dần và nằm trong danh mục của model.";
  }
  const prefix = startParts.slice(0, position).join("");
  const suffix = startParts.slice(position + 1).join("");
  const names: string[] = [];
  for (let index = start; index <= end; index += 1) {
    const key = `${prefix}${index}${suffix}`;
    const port = eligibleNames.get(key);
    if (port === undefined) return `Cổng ${key} chưa hỗ trợ xuất CLI cho model đã chọn.`;
    names.push(port);
  }
  return { names, end: names.at(-1) };
}
