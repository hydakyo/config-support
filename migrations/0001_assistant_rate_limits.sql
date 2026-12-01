CREATE TABLE IF NOT EXISTS assistant_turns (
  subject_hash TEXT NOT NULL,
  accepted_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS assistant_turns_by_subject ON assistant_turns(subject_hash, accepted_at_ms);
CREATE INDEX IF NOT EXISTS assistant_turns_by_time ON assistant_turns(accepted_at_ms);

CREATE TRIGGER IF NOT EXISTS assistant_expire_turns AFTER INSERT ON assistant_turns
BEGIN
  DELETE FROM assistant_turns WHERE accepted_at_ms <= NEW.accepted_at_ms - 60000;
END;
