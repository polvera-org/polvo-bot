-- The names of a pull request's labels, as GitHub lists them (#235)
-- (Postgres: tenant 0035_github_pr_labels).
ALTER TABLE gh_prs ADD COLUMN labels TEXT DEFAULT '[]' NOT NULL;
