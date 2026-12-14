-- #623: the GitHub plugin no longer bundles "Review new PRs", "Review and fix PRs" and "Review and
-- fix issues", nor the github.review, github.escalate, github.fix and github.sync steps they were
-- built from. Every copy installed from them, edited or not, is deleted as the owner's delete
-- does (switched off, kept in the table): its steps cannot run any more. An automation of the
-- owner's own that uses one of those steps is switched off and says why; its graph is kept.
-- SQLite: space 0026_retire_github_automations.
UPDATE "automations"
SET "deleted_at" = now(), "enabled" = false, "updated_at" = now()
WHERE "deleted_at" IS NULL
  AND "source_plugin" = 'github'
  AND "source_key" IN ('github/review-prs', 'github/review-fix-prs', 'github/review-resolve-prs');
--> statement-breakpoint
UPDATE "automations"
SET "enabled" = false,
  "disabled_reason" = 'It uses a GitHub step that was removed: review, ask me, fix or bring up to date. Replace that step, then switch it on again.',
  "updated_at" = now()
WHERE "deleted_at" IS NULL
  AND "enabled" = true
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof("graph" -> 'nodes') = 'array' THEN "graph" -> 'nodes' ELSE '[]'::jsonb END) AS n
    WHERE n ->> 'type' IN ('github.review', 'github.escalate', 'github.fix', 'github.sync')
  );
