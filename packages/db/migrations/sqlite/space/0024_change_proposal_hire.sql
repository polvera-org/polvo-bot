-- A fourth kind of change proposal, `agent_hire`: the lead proposes a new agent (#177)
-- (Postgres: tenant 0048_change_proposal_hire).

-- A check constraint changes only with the table: rebuilt under its own name, rows and indexes kept.
-- `change_proposals` is referenced (by `agent_prompt_versions` and itself). Foreign keys are off
-- while a migration runs, and with `legacy_alter_table` on the rename leaves those references
-- naming `change_proposals`: they point at the new table.
PRAGMA legacy_alter_table = ON;

ALTER TABLE change_proposals RENAME TO change_proposals_old;

CREATE TABLE change_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CONSTRAINT change_proposals_kind_check CHECK (kind IN ('skill', 'agent_prompt', 'automation', 'agent_hire')),
  target_id TEXT,
  state TEXT NOT NULL DEFAULT 'open' CONSTRAINT change_proposals_state_check CHECK (state IN ('open', 'approved', 'changes_requested', 'rejected', 'withdrawn')),
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  base_hash TEXT,
  before_snapshot TEXT,
  payload TEXT NOT NULL,
  proposer_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  proposer_run_id TEXT,
  source_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  supersedes_id TEXT REFERENCES change_proposals(id) ON DELETE SET NULL,
  applied_version TEXT,
  decision_note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);

INSERT INTO change_proposals (id, kind, target_id, state, title, reason, base_hash, before_snapshot, payload, proposer_agent_id, proposer_run_id, source_thread_id, supersedes_id, applied_version, decision_note, decided_by, decided_at, created_at, updated_at)
  SELECT id, kind, target_id, state, title, reason, base_hash, before_snapshot, payload, proposer_agent_id, proposer_run_id, source_thread_id, supersedes_id, applied_version, decision_note, decided_by, decided_at, created_at, updated_at FROM change_proposals_old;

DROP TABLE change_proposals_old;

PRAGMA legacy_alter_table = OFF;

CREATE INDEX change_proposals_state_created_idx ON change_proposals (state, created_at);
CREATE INDEX change_proposals_target_state_idx ON change_proposals (kind, target_id, state);
CREATE INDEX change_proposals_agent_created_idx ON change_proposals (proposer_agent_id, created_at);
