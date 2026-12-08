-- When the work watcher last tried to read a chat folder's row, whether or not the read worked
-- (#344). seen_at stays the last read that worked. The watcher takes its rows by tried_at, so a
-- row it can never read no longer comes first every round
-- (Postgres: tenant 0037_session_work_tried).
ALTER TABLE session_work ADD COLUMN tried_at TEXT;
-- Rows from before: their last try is their last read.
UPDATE session_work SET tried_at = seen_at;
