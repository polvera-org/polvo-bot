-- The names of a pull request's labels, as GitHub lists them (#235).
ALTER TABLE "gh_prs" ADD COLUMN "labels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Every stored row's labels are unknown until the open list is read again: drop the list ETags so
-- the next poll reads it in full instead of getting a 304 that keeps them empty.
UPDATE "gh_repos" SET "etag" = NULL;
