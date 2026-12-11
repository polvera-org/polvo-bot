CREATE TABLE agent_prompt_versions (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  instructions TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL CONSTRAINT agent_prompt_versions_source_check CHECK (source IN ('initial', 'owner', 'proposal', 'rollback')),
  proposal_id TEXT REFERENCES change_proposals(id) ON DELETE SET NULL,
  note TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
  CONSTRAINT agent_prompt_versions_agent_version_key UNIQUE (agent_id, version)
);
CREATE INDEX agent_prompt_versions_agent_version_idx ON agent_prompt_versions (agent_id, version DESC);
