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

export function takeFortiBaselineField(reader: ReturnType<typeof localClauseReader>): [string, string] | undefined {
  const { take } = reader;
  const timeout = take(/^(?:idle(?:\s+timeout)?|timeout(?:\s+quan tri)?|admin timeout)\s*[:=]?\s*(\d+)\s*(?:phut|min(?:utes?)?)\b/i);
  if (timeout) return ['idleMinutes', timeout[1]];
  const timezone = take(/^(?:mui gio|timezone)\s*[:=]?\s*(Viet Nam|Vietnam|UTC\+0?7(?::00)?|UTC)\b/i);
  if (timezone) return ['timezone', timezone[1].toUpperCase() === 'UTC' ? 'utc' : 'vietnam'];
  if (take(/^TLS quan tri 1\.2 va 1\.3/i)) return ['tls', 'modern'];
  const ntp = take(/^NTP(?:\s+(chinh|phu))?\s*[:=]?\s+([a-z0-9.-]*[a-z0-9])/i, [2]);
  if (ntp) return [ntp[1]?.toLowerCase() === 'phu' ? 'ntpSecondary' : 'ntpPrimary', ntp[2]];
}
