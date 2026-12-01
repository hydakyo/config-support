import { appendPrefix } from './pasteTable.ts';

export function appendClusterRows(raw: string, entries: readonly { line: number; text: string }[]):
  { value: string; sourceRows: Record<number, number> } | { error: string } {
  if (!entries.length) return { value: raw, sourceRows: {} };
  if (/\r(?!\n)/.test(raw)) return { error: 'Sửa ký tự xuống dòng không hợp lệ trong phần nhập theo dòng.' };
  const prefix = appendPrefix(raw);
  const first = prefix.split('\n').length;
  return {
    value: prefix + entries.map(({ text }) => text).join('\n'),
    sourceRows: Object.fromEntries(entries.map(({ line }, index) => [first + index, line])),
  };
}
