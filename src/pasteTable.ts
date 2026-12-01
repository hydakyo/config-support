export interface PastedRow {
  line: number;
  cells: string[];
}
export function readPastedTable(text: string): { rows: PastedRow[] } | { error: string } {
  const sizeLimit = 512 * 1024;
  if (text.length > sizeLimit || new TextEncoder().encode(text).length > sizeLimit) {
    return { error: "Bảng vượt quá 512 KiB. Chia thành các phần nhỏ hơn." };
  }
  const rows: PastedRow[] = [];
  for (const [index, raw] of text.replace(/^\uFEFF/, "").split(/\r\n?|\n/).entries()) {
    const line = index + 1;
    if (line > 8192) return { error: "Bảng vượt quá 8.192 dòng. Chia thành các phần nhỏ hơn." };
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/.test(raw)) {
      return { error: `Dòng ${line} có ký tự điều khiển. Sao chép lại các ô từ bảng nguồn.` };
    }
    const cells = raw.split("\t").map((cell) => cell.trim());
    const width = cells.findLastIndex(Boolean) + 1;
    if (width) rows.push({ line, cells: cells.slice(0, width) });
  }
  return { rows };
}
export function appendPrefix(previous: string) {
  return !previous || /[\r\n]$/.test(previous) ? previous : previous + '\n';
}
