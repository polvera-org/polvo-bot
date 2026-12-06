-- The names of a pull request's labels, as GitHub lists them (#235).
ALTER TABLE "gh_prs" ADD COLUMN "labels" jsonb DEFAULT '[]'::jsonb NOT NULL;
