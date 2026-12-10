-- The pull request a lead named when it started a child (#530): the child may push fast-forward
-- commits to that pull request's head branch. Null: it was started for none
-- (Postgres: tenant 0039_child_pr).
ALTER TABLE children ADD COLUMN pr_number INTEGER;
