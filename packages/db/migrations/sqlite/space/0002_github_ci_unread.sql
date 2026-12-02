-- What the CI watch could not read on a pull request's head (Postgres: tenant 0026_github_ci_unread).
ALTER TABLE gh_prs ADD COLUMN ci_unread TEXT;
