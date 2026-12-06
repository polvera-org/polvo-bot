-- The names of a pull request's labels, as GitHub lists them (#235)
-- (Postgres: tenant 0035_github_pr_labels).
ALTER TABLE gh_prs ADD COLUMN labels TEXT DEFAULT '[]' NOT NULL;
-- Every stored row's labels are unknown until the open list is read again: drop the list ETags so
-- the next poll reads it in full instead of getting a 304 that keeps them empty.
UPDATE gh_repos SET etag = NULL;
