-- The owner dismissed the run from the review queue; null while it shows (#153)
-- (Postgres: tenant 0034_github_run_dismissed).
ALTER TABLE gh_runs ADD COLUMN dismissed_at TEXT;
