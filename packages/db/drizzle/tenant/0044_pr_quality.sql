CREATE TABLE pr_quality (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL CONSTRAINT pr_quality_pr_number_check CHECK (pr_number > 0),
  merge_sha TEXT NOT NULL CONSTRAINT pr_quality_merge_sha_check CHECK (length(merge_sha) > 0),
  base_sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  merged_at TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL CONSTRAINT pr_quality_state_check CHECK (state IN ('pending', 'scored', 'partial', 'failed', 'skipped')),
  skip_reason TEXT CONSTRAINT pr_quality_skip_reason_check CHECK (skip_reason IN ('no_openrouter_key', 'budget', 'cost_cap', 'not_merged', 'empty_diff')),
  error_message TEXT,
  rubric_version TEXT NOT NULL,
  rubric_sha256 TEXT NOT NULL,
  judge_model TEXT NOT NULL,
  judge_provider TEXT NOT NULL,
  diff_truncated BOOLEAN NOT NULL DEFAULT false,
  static_delta JSONB,
  rubric_scores JSONB,
  cost_microusd BIGINT NOT NULL DEFAULT 0 CONSTRAINT pr_quality_cost_check CHECK (cost_microusd >= 0),
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pr_quality_repo_pr_rubric_uq UNIQUE (full_name, pr_number, rubric_version)
);
--> statement-breakpoint
CREATE INDEX pr_quality_merged_idx ON pr_quality (merged_at DESC, full_name, pr_number);
--> statement-breakpoint
CREATE TABLE pr_escaped_defects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  introduced_repo TEXT NOT NULL,
  introduced_pr_number INTEGER NOT NULL CONSTRAINT pr_escaped_defects_pr_number_check CHECK (introduced_pr_number > 0),
  defect_kind TEXT NOT NULL CONSTRAINT pr_escaped_defects_kind_check CHECK (defect_kind IN ('revert', 'fix_pr', 'bug_issue')),
  defect_ref TEXT NOT NULL,
  defect_url TEXT NOT NULL,
  tier INTEGER NOT NULL CONSTRAINT pr_escaped_defects_tier_check CHECK (tier IN (1, 2)),
  confidence TEXT NOT NULL CONSTRAINT pr_escaped_defects_confidence_check CHECK (confidence IN ('high', 'medium')),
  evidence TEXT NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pr_escaped_defects_uq UNIQUE (introduced_repo, introduced_pr_number, defect_kind, defect_ref)
);
--> statement-breakpoint
CREATE INDEX pr_escaped_defects_pr_idx ON pr_escaped_defects (introduced_repo, introduced_pr_number);
