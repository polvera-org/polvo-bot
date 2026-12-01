-- Reviews a day of pull requests from forks, counted apart from the owner's daily reviews (#116)
-- (Postgres: tenant 0031_github_fork_reviews).
ALTER TABLE gh_daily ADD COLUMN fork_reviews INTEGER DEFAULT 0 NOT NULL;
