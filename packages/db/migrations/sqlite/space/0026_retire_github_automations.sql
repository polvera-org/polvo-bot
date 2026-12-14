-- #623: the GitHub plugin no longer bundles "Review new PRs", "Review and fix PRs" and "Review and
-- fix issues", nor the github.review, github.escalate, github.fix and github.sync steps they were
-- built from. Every copy installed from them, edited or not, is deleted as the owner's delete
-- does (switched off, kept in the table): its steps cannot run any more. An automation of the
-- owner's own that uses one of those steps is switched off and says why; its graph is kept.
-- Postgres: tenant 0050_retire_github_automations.
UPDATE automations
SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  enabled = 0,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL
  AND source_plugin = 'github'
  AND source_key IN ('github/review-prs', 'github/review-fix-prs', 'github/review-resolve-prs');

UPDATE automations
SET enabled = 0,
  disabled_reason = 'It uses a GitHub step that was removed: review, ask me, fix or bring up to date. Replace that step, then switch it on again.',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL
  AND enabled = 1
  AND CASE
    WHEN json_valid(graph) AND json_type(graph, '$.nodes') = 'array' THEN EXISTS (
      SELECT 1 FROM json_each(graph, '$.nodes') AS n
      WHERE CASE WHEN n.type = 'object' THEN json_extract(n.value, '$.type') END
        IN ('github.review', 'github.escalate', 'github.fix', 'github.sync')
    )
    ELSE 0
  END;
