-- A harness plugin's "Subscription: longest run, in minutes" saved at the old default (30) moves to
-- the new one (120). A save stores every default, so a saved 30 cannot be told from a chosen one:
-- every 30 of the four harness plugins moves (Postgres: tenant 0032_subscription_run_limit).
UPDATE plugin_state
SET config = json_set(config, '$.subscriptionTimeoutMin', 120)
WHERE plugin_id IN ('claude', 'codex', 'cursor', 'antigravity')
  AND CASE
    WHEN json_valid(config) THEN
      json_type(config, '$.subscriptionTimeoutMin') IN ('integer', 'real')
      AND json_extract(config, '$.subscriptionTimeoutMin') = 30
    ELSE 0
  END;
