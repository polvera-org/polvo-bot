CREATE TABLE agent_prompt_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  instructions TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('initial', 'owner', 'proposal', 'rollback')),
  proposal_id UUID REFERENCES change_proposals(id) ON DELETE SET NULL,
  note TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  CONSTRAINT agent_prompt_versions_agent_version_key UNIQUE (agent_id, version)
);
--> statement-breakpoint
CREATE INDEX agent_prompt_versions_agent_version_idx ON agent_prompt_versions (agent_id, version DESC);
