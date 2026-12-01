import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { reserveAssistantTurn, type AssistantLimitDatabase } from '../src/assistantRateLimit.ts';

test('rolling D1 reservations isolate identities, expire at 60 seconds, and prune inactive users', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    let now = 1_000.1;
    sqlite.function('unixepoch', (mode) => {
      assert.equal(mode, 'subsec');
      return now;
    });
    sqlite.exec(readFileSync(new URL('../migrations/0001_assistant_rate_limits.sql', import.meta.url), 'utf8'));

    const db: AssistantLimitDatabase = {
      prepare: (sql) => ({
        bind: (hash) => ({
          first: async () => {
            const row = sqlite.prepare(sql).get(hash);
            return row ? { allowed: Number(row.allowed) } : null;
          },
        }),
      }),
    };
    const requests = () => Promise.all(Array.from({ length: 16 }, () => reserveAssistantTurn(db, 'person-a')));
    const firstWave = await requests();
    assert.equal(firstWave.filter(Boolean).length, 10);
    now += 59.999;
    assert.equal(await reserveAssistantTurn(db, 'person-a'), false);
    assert.equal(await reserveAssistantTurn(db, 'person-b'), true);
    const stored = sqlite.prepare('SELECT DISTINCT subject_hash FROM assistant_turns').all();
    assert.equal(stored.length, 2);
    for (const row of stored) assert.match(String(row.subject_hash), /^[a-f0-9]{64}$/);

    now = 1_060.1;
    const secondWave = await requests();
    assert.equal(secondWave.filter(Boolean).length, 10);
    const countRows = () => sqlite.prepare('SELECT COUNT(*) AS count FROM assistant_turns').get()?.count;
    assert.equal(countRows(), 11);
    now += 61;
    assert.equal(await reserveAssistantTurn(db, 'person-c'), true);
    assert.equal(countRows(), 1);
  } finally {
    sqlite.close();
  }
});
