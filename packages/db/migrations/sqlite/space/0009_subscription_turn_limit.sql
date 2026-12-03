-- A harness plugin's "Subscription: most turns per run" saved at the old default (80) moves to the
-- new one (320). A save stores every default, so a saved 80 cannot be told from a chosen one:
-- every 80 of the four harness plugins moves (Postgres: tenant 0033_subscription_turn_limit).
UPDATE plugin_state
SET config = json_set(config, '$.subscriptionMaxTurns', 320)
WHERE plugin_id IN ('claude', 'codex', 'cursor', 'antigravity')
  AND CASE
    WHEN json_valid(config) THEN
      json_type(config, '$.subscriptionMaxTurns') IN ('integer', 'real')
      AND json_extract(config, '$.subscriptionMaxTurns') = 80
    ELSE 0
  END;
