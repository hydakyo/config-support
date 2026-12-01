// Fold Vietnamese grammar while keeping device and interface identifiers literal.
export const foldLocalText = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
const boundary = /^(?:[\s,;:.]|$)/;

export function localClauseReader(input: string) {
  let text = input.normalize('NFC').trim();
  let folded = foldLocalText(text);
  function consume(length: number) {
    if (!boundary.test(text.slice(length))) return false;
    text = text.slice(length).replace(/^[\s,;:.]+/, '');
    folded = folded.slice(folded.length - text.length);
    return true;
  }
  function take(pattern: RegExp, literal: number[] = []) {
    if (text.length !== folded.length) return;
    const regex = literal.length && !pattern.hasIndices ? new RegExp(pattern.source, pattern.flags + 'd') : pattern;
    const hit = regex.exec(folded);
    if (!hit) return;
    for (const group of literal) {
      const span = hit.indices?.[group];
      if (span && text.slice(...span) !== hit[group]) return;
    }
    if (consume(hit[0].length)) return hit;
  }
  return { get rest() { return text; }, take, consume };
}
