export interface AssistantLimitDatabase {
  prepare(query: string): {
    bind(subjectHash: string): {
      first(): Promise<{ allowed: number } | null>;
    };
  };
}

// The count and insert run in one write statement on the D1 primary. Concurrent
// Workers share the same clock and cannot independently admit the tenth turn.
const reserveTurn = `
  WITH clock(now_ms) AS (SELECT CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER))
  INSERT INTO assistant_turns (subject_hash, accepted_at_ms)
  SELECT ?1, now_ms FROM clock
  WHERE (SELECT COUNT(*) FROM assistant_turns
         WHERE subject_hash = ?1 AND accepted_at_ms > clock.now_ms - 60000) < 10
  RETURNING 1 AS allowed
`;

export async function reserveAssistantTurn(db: AssistantLimitDatabase, subject: string): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subject));
  const subjectHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const row = await db.prepare(reserveTurn).bind(subjectHash).first();
  if (row === null) return false;
  if (row.allowed !== 1) throw new Error('Unexpected rate limit response');
  return true;
}
