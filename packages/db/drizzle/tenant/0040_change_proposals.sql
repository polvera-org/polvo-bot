CREATE TABLE change_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'agent_prompt', 'automation')),
  target_id TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'approved', 'changes_requested', 'rejected', 'withdrawn')),
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  base_hash TEXT,
  before_snapshot JSONB,
  payload JSONB NOT NULL,
  proposer_agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
  proposer_run_id TEXT,
  source_thread_id UUID REFERENCES threads(id) ON DELETE SET NULL,
  supersedes_id UUID REFERENCES change_proposals(id) ON DELETE SET NULL,
  applied_version TEXT,
  decision_note TEXT,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX change_proposals_state_created_idx ON change_proposals (state, created_at);
--> statement-breakpoint
CREATE INDEX change_proposals_target_state_idx ON change_proposals (kind, target_id, state);
--> statement-breakpoint
CREATE INDEX change_proposals_agent_created_idx ON change_proposals (proposer_agent_id, created_at);
