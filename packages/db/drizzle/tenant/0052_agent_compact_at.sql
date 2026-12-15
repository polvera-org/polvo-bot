-- An agent's own compaction target (#644): a whole percent of the model's context window, 1 to
-- 100. Null: the model's default. (SQLite: space 0028_agent_compact_at.)
ALTER TABLE "agents" ADD COLUMN "compact_at_pct" integer CONSTRAINT "agents_compact_at_pct_check" CHECK ("compact_at_pct" IS NULL OR "compact_at_pct" BETWEEN 1 AND 100);
