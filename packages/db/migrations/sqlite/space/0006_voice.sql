-- Voice calls (plan polvo-voice-calls, sections 5, 7 and 9): spend kind `voice`, session kind
-- `call`, and an agent's character style, look and voice (null: the `polvo` style, the look from
-- the seed, the plugin's default voice) (Postgres: tenant 0030_voice).
ALTER TABLE agents ADD COLUMN character_style TEXT;
ALTER TABLE agents ADD COLUMN character_look TEXT;
ALTER TABLE agents ADD COLUMN voice_id TEXT;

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
  CONSTRAINT spend_kind_check CHECK ((kind IN ('router', 'assist', 'node', 'deleted_chat', 'voice'))),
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

-- `sessions` is referenced by other tables. Foreign keys are off while a migration runs (the
-- migrator checks them before it commits), and with `legacy_alter_table` on the rename leaves the
-- other tables' references naming `sessions`: they point at the new table, and dropping the old
-- one deletes none of their rows.
PRAGMA legacy_alter_table = ON;

ALTER TABLE sessions RENAME TO sessions_old;

CREATE TABLE sessions (
  id TEXT NOT NULL,
  title TEXT DEFAULT '' NOT NULL,
  kind TEXT DEFAULT 'chat' NOT NULL,
  agent_id TEXT,
  workspace_id TEXT,
  harness TEXT,
  model TEXT,
  picked_by TEXT,
  pick_reason TEXT,
  conversation_id TEXT,
  slug TEXT,
  branch TEXT,
  base_sha TEXT,
  tip_sha TEXT,
  checkout_path TEXT,
  changes TEXT DEFAULT 'none' NOT NULL,
  pr_url TEXT,
  parent_session_id TEXT,
  root_session_id TEXT,
  depth INTEGER DEFAULT 0 NOT NULL,
  origin_kind TEXT DEFAULT 'owner' NOT NULL,
  origin_ref TEXT,
  automation_id TEXT,
  thread_id TEXT,
  segment_index INTEGER,
  started_reason TEXT,
  summary TEXT,
  ended_at TEXT,
  archived_at TEXT,
  last_activity_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT sessions_agent_check CHECK (((kind = 'routine') OR (agent_id IS NOT NULL))),
  CONSTRAINT sessions_branch_check CHECK (((branch IS NULL) OR (branch REGEXP '^agent/[a-z0-9-]+$'))),
  CONSTRAINT sessions_changes_check CHECK ((changes IN ('none', 'uncommitted', 'committed', 'pr_open', 'discarded'))),
  CONSTRAINT sessions_depth_check CHECK ((depth >= 0)),
  CONSTRAINT sessions_kind_check CHECK ((kind IN ('chat', 'routine', 'call'))),
  CONSTRAINT sessions_origin_kind_check CHECK ((origin_kind IN ('owner', 'channel', 'automation', 'delegation'))),
  CONSTRAINT sessions_picked_by_check CHECK (((picked_by IS NULL) OR (picked_by IN ('owner', 'router', 'fallback', 'agent_default')))),
  CONSTRAINT sessions_segment_check CHECK ((((thread_id IS NULL) = (segment_index IS NULL)) AND ((thread_id IS NULL) = (started_reason IS NULL)))),
  CONSTRAINT sessions_started_reason_check CHECK (((started_reason IS NULL) OR (started_reason IN ('first', 'new', 'clear', 'compact', 'workspace_changed')))),
  CONSTRAINT sessions_pkey PRIMARY KEY (id),
  CONSTRAINT sessions_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
  CONSTRAINT sessions_automation_id_automations_id_fk FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE SET NULL,
  CONSTRAINT sessions_parent_session_id_sessions_id_fk FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT sessions_root_session_id_sessions_id_fk FOREIGN KEY (root_session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT sessions_thread_id_threads_id_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT sessions_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
) STRICT;

INSERT INTO sessions (id, title, kind, agent_id, workspace_id, harness, model, picked_by, pick_reason, conversation_id, slug, branch, base_sha, tip_sha, checkout_path, changes, pr_url, parent_session_id, root_session_id, depth, origin_kind, origin_ref, automation_id, thread_id, segment_index, started_reason, summary, ended_at, archived_at, last_activity_at, created_at, updated_at)
  SELECT id, title, kind, agent_id, workspace_id, harness, model, picked_by, pick_reason, conversation_id, slug, branch, base_sha, tip_sha, checkout_path, changes, pr_url, parent_session_id, root_session_id, depth, origin_kind, origin_ref, automation_id, thread_id, segment_index, started_reason, summary, ended_at, archived_at, last_activity_at, created_at, updated_at FROM sessions_old;

DROP TABLE sessions_old;

PRAGMA legacy_alter_table = OFF;

CREATE INDEX sessions_activity_idx ON sessions (last_activity_at DESC) WHERE (parent_session_id IS NULL);
CREATE INDEX sessions_agent_idx ON sessions (agent_id);
CREATE INDEX sessions_parent_idx ON sessions (parent_session_id);
CREATE UNIQUE INDEX sessions_thread_segment_uq ON sessions (thread_id, segment_index);
