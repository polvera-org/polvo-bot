-- The Review page's decision log (#754): one row per decision the owner took on the page, kept for
-- good (never pruned). See the Postgres file for the columns. (Postgres: tenant
-- 0054_review_decisions.)
CREATE TABLE review_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  decided_at TEXT NOT NULL,
  entry_kind TEXT NOT NULL CONSTRAINT review_decisions_entry_kind_check CHECK (entry_kind IN ('approval', 'merge', 'change', 'pr_tick', 'github')),
  entry_id TEXT,
  action TEXT CONSTRAINT review_decisions_action_check CHECK (action IN ('approve', 'deny', 'reject', 'send_back', 'request_changes', 'done', 'answer', 'dismiss')),
  waited_ms INTEGER NOT NULL CONSTRAINT review_decisions_waited_ms_check CHECK (waited_ms >= 0),
  entry_snapshot TEXT,
  note TEXT,
  choice TEXT,
  source TEXT NOT NULL CONSTRAINT review_decisions_source_check CHECK (source IN ('review', 'import')),
  decided_by TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT review_decisions_shape_check CHECK (
    (source = 'review' AND entry_id IS NOT NULL AND action IS NOT NULL AND entry_snapshot IS NOT NULL)
    OR (source = 'import' AND entry_id IS NULL AND action IS NULL AND entry_snapshot IS NULL AND note IS NULL AND choice IS NULL)
  ),
  CONSTRAINT review_decisions_choice_check CHECK (choice IS NULL OR action = 'answer')
);
CREATE INDEX review_decisions_decided_idx ON review_decisions (decided_at);
CREATE UNIQUE INDEX review_decisions_import_dedupe ON review_decisions (decided_at, entry_kind, waited_ms) WHERE source = 'import';
