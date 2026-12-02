const quote = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Provider excerpts must appear as complete literal spans in user turns.
export function matchAssistantEvidence(turns: readonly string[], evidence: readonly string[]) {
  if (!Array.isArray(evidence) || !evidence.length || evidence.length > 60) throw Error('Chưa có đủ trích dẫn để đối chiếu thiết kế.');
  const requests = turns.map(turn => turn.normalize('NFC'));
  const uncovered = requests.map(turn => turn.split(''));
  const excerpts = [];
  for (const excerpt of new Set(evidence)) {
    if (typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 512 || /[\r\n]/.test(excerpt)) throw Error('Trích dẫn cần là một cụm liền mạch trong yêu cầu.');
    const literal = excerpt.trim().normalize('NFC');
    const expression = new RegExp('(?<![\\w./-])' + quote(literal) + '(?=$|[^\\w./-]|\\.(?=\\s|$))', 'g');
    let first: { literal: string; turn: number; offset: number } | undefined;
    for (const [turn, request] of requests.entries()) for (const match of request.matchAll(expression)) {
      first ??= { literal, turn, offset: match.index };
      uncovered[turn].fill(' ', match.index, match.index + match[0].length);
    }
    if (!first) throw Error('Có thông số chưa khớp với cụm từ gốc.');
    excerpts.push(first);
  }
  return { excerpts: excerpts.sort((a, b) => a.turn - b.turn || a.offset - b.offset), remaining: uncovered.map(chars => chars.join('')) };
}
