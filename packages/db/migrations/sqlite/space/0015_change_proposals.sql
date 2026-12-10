CREATE TABLE change_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CONSTRAINT change_proposals_kind_check CHECK (kind IN ('skill', 'agent_prompt', 'automation')),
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
CREATE INDEX change_proposals_state_created_idx ON change_proposals (state, created_at);
CREATE INDEX change_proposals_target_state_idx ON change_proposals (kind, target_id, state);
CREATE INDEX change_proposals_agent_created_idx ON change_proposals (proposer_agent_id, created_at);
