-- Chat delete: who keeps a chat from being deleted, and the cost of a deleted chat's runs kept
-- in `spend` (Postgres: tenant 0025_chat_delete).
ALTER TABLE threads ADD COLUMN protected_by TEXT;

UPDATE threads SET protected_by = 'default' WHERE is_default;
UPDATE threads SET protected_by = 'slack' WHERE origin = 'channel' AND origin_key LIKE 'slack:dm:%';

-- A check constraint changes only with the table: rebuilt under its own name, rows and indexes kept.
ALTER TABLE spend RENAME TO spend_old;

CREATE TABLE spend (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT,
  microusd INTEGER NOT NULL,
  estimated INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  agent_id TEXT,
  CONSTRAINT spend_kind_check CHECK ((kind IN ('router', 'assist', 'node', 'deleted_chat'))),
  CONSTRAINT spend_microusd_check CHECK ((microusd >= 0)),
  CONSTRAINT spend_pkey PRIMARY KEY (id),
  CONSTRAINT spend_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL
) STRICT;

INSERT INTO spend (id, kind, ref, microusd, estimated, created_at, agent_id)
  SELECT id, kind, ref, microusd, estimated, created_at, agent_id FROM spend_old;

DROP TABLE spend_old;

CREATE INDEX spend_agent_created_idx ON spend (agent_id, created_at);
CREATE INDEX spend_created_idx ON spend (created_at);
CREATE INDEX spend_ref_idx ON spend (ref, created_at);
