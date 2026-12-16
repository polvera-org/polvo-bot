-- Chat attachments (#717): a copy the host keeps of each file delivered to a chat, by its own id.
-- Bytes live in <dataDir>/attachments/<hex>/<threadId>/<id>; the row says what they are.
-- (Postgres: tenant 0053_attachments.)
CREATE TABLE attachments (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL,
  origin TEXT NOT NULL CONSTRAINT attachments_origin_check CHECK (origin IN ('upload', 'agent')),
  name TEXT NOT NULL CONSTRAINT attachments_name_check CHECK (length(name) BETWEEN 1 AND 200),
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL CONSTRAINT attachments_bytes_check CHECK (bytes >= 0),
  sha256 TEXT NOT NULL,
  source_root TEXT CONSTRAINT attachments_source_root_check CHECK (source_root IN ('workdir', 'folder', 'memory', 'shared')),
  source_path TEXT,
  run_id TEXT,
  message_id TEXT,
  carded_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT attachments_thread_id_threads_id_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT attachments_run_id_runs_id_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT attachments_message_id_messages_id_fk FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
);
CREATE INDEX attachments_thread_idx ON attachments (thread_id, created_at);
CREATE UNIQUE INDEX attachments_run_dedupe ON attachments (run_id, sha256, name) WHERE run_id IS NOT NULL;
