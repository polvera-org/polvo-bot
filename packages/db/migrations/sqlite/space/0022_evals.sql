CREATE TABLE eval_results (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL CONSTRAINT eval_results_source_check CHECK (length(source) > 0),
  subject_ref TEXT NOT NULL CONSTRAINT eval_results_subject_ref_check CHECK (length(subject_ref) > 0),
  subject_version TEXT NOT NULL CONSTRAINT eval_results_subject_version_check CHECK (length(subject_version) > 0),
  base_version TEXT,
  subject_at TEXT NOT NULL,
  subject_meta TEXT NOT NULL DEFAULT '{}',
  rubric_id TEXT NOT NULL,
  rubric_version TEXT NOT NULL,
  rubric_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CONSTRAINT eval_results_state_check CHECK (state IN ('pending', 'scored', 'partial', 'failed', 'skipped')),
  skip_reason TEXT CONSTRAINT eval_results_skip_reason_check CHECK (skip_reason IN ('no_openrouter_key', 'budget', 'cost_cap', 'empty_content')),
  error_message TEXT,
  judge_model TEXT NOT NULL,
  judge_provider TEXT NOT NULL,
  content_truncated INTEGER NOT NULL DEFAULT 0,
  static_delta TEXT,
  rubric_scores TEXT,
  cost_microusd INTEGER NOT NULL DEFAULT 0 CONSTRAINT eval_results_cost_check CHECK (cost_microusd >= 0),
  scored_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT eval_results_subject_rubric_uq UNIQUE (source, subject_ref, subject_version, rubric_id, rubric_version)
);
CREATE INDEX eval_results_subject_at_idx ON eval_results (subject_at DESC, source, subject_ref);
CREATE TABLE eval_defect_links (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  subject_ref TEXT NOT NULL,
  defect_kind TEXT NOT NULL CONSTRAINT eval_defect_links_kind_check CHECK (defect_kind IN ('revert', 'fix', 'issue')),
  defect_ref TEXT NOT NULL,
  defect_url TEXT NOT NULL,
  tier INTEGER NOT NULL CONSTRAINT eval_defect_links_tier_check CHECK (tier IN (1, 2)),
  confidence TEXT NOT NULL CONSTRAINT eval_defect_links_confidence_check CHECK (confidence IN ('high', 'medium')),
  evidence TEXT NOT NULL,
  detected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT eval_defect_links_uq UNIQUE (source, subject_ref, defect_kind, defect_ref)
);
