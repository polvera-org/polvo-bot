-- A fix or sync that waits for GitHub CI to run (skip reason `ci_not_run`) (Postgres: tenant
-- 0028_github_ci_not_run).

-- A check constraint changes only with the table: rebuilt under its own name, rows and indexes kept.
ALTER TABLE gh_runs RENAME TO gh_runs_old;

CREATE TABLE gh_runs (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  message TEXT,
  source TEXT NOT NULL,
  harness TEXT NOT NULL,
  full_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  pr_title TEXT NOT NULL,
  pr_url TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  from_fork INTEGER NOT NULL,
  minor INTEGER DEFAULT 0 NOT NULL,
  needs_human INTEGER DEFAULT 0 NOT NULL,
  review_url TEXT,
  fix_pr_url TEXT,
  fix_branch TEXT,
  session_id TEXT,
  run_id TEXT,
  approval_id TEXT,
  automation_id TEXT,
  automation_run_id TEXT,
  node_id TEXT,
  review_run_id TEXT,
  findings TEXT,
  cost_usd REAL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  attempts INTEGER DEFAULT 0 NOT NULL,
  checks TEXT,
  delivered TEXT,
  attempts_max INTEGER,
  rounds_max INTEGER,
  CONSTRAINT gh_runs_counts_check CHECK (((minor >= 0) AND (needs_human >= 0) AND (attempts >= 0))),
  CONSTRAINT gh_runs_delivered_check CHECK (((delivered IS NULL) OR (delivered IN ('stacked', 'landed', 'draft')))),
  CONSTRAINT gh_runs_kind_check CHECK ((kind IN ('review', 'fix', 'sync'))),
  CONSTRAINT gh_runs_reason_check CHECK (((reason IS NULL) OR ((state = 'skipped') AND (reason IN ('own_commit', 'fork', 'duplicate', 'stale_head', 'paused', 'daily_cap', 'pr_cap', 'budget', 'draft', 'too_large', 'nothing_to_fix', 'rounds_used', 'sync_cap', 'ci_not_run'))) OR ((state = 'failed') AND (reason IN ('checkout_failed', 'harness_error', 'invalid_output', 'post_failed', 'push_failed', 'token_problem'))) OR ((state = 'escalated') AND (reason IN ('needs_human', 'checks_failed', 'fix_refused', 'checks_baseline_red', 'attempts_used', 'base_conflict'))))),
  CONSTRAINT gh_runs_source_check CHECK ((source IN ('automation', 'tool', 'manual'))),
  CONSTRAINT gh_runs_state_check CHECK ((state IN ('queued', 'running', 'posted', 'fixed', 'escalated', 'skipped', 'failed'))),
  CONSTRAINT gh_runs_pkey PRIMARY KEY (id)
) STRICT;

INSERT INTO gh_runs (id, kind, state, reason, message, source, harness, full_name, pr_number, pr_title, pr_url, head_sha, from_fork, minor, needs_human, review_url, fix_pr_url, fix_branch, session_id, run_id, approval_id, automation_id, automation_run_id, node_id, review_run_id, findings, cost_usd, created_at, started_at, finished_at, attempts, checks, delivered, attempts_max, rounds_max)
  SELECT id, kind, state, reason, message, source, harness, full_name, pr_number, pr_title, pr_url, head_sha, from_fork, minor, needs_human, review_url, fix_pr_url, fix_branch, session_id, run_id, approval_id, automation_id, automation_run_id, node_id, review_run_id, findings, cost_usd, created_at, started_at, finished_at, attempts, checks, delivered, attempts_max, rounds_max FROM gh_runs_old;

DROP TABLE gh_runs_old;

CREATE INDEX gh_runs_created_idx ON gh_runs (created_at, id);
CREATE UNIQUE INDEX gh_runs_node_uq ON gh_runs (automation_run_id, node_id, kind) WHERE (automation_run_id IS NOT NULL);
CREATE UNIQUE INDEX gh_runs_once_uq ON gh_runs (automation_id, full_name, pr_number, head_sha, kind) WHERE ((source = 'automation') AND (state NOT IN ('skipped', 'failed')) AND (kind = 'review'));
CREATE INDEX gh_runs_pr_idx ON gh_runs (full_name, pr_number);
