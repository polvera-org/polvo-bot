-- The Review page's decision log (#754): one row per decision the owner took on the page, kept for
-- good (never pruned: training data for decision models). `source` 'review': taken on the page,
-- with the entry's id, the button pressed and a snapshot of the entry as the owner saw it; the id is
-- the client's, so a retried write lands once. 'import': read once from a browser's old local log,
-- with none of those; `review_decisions_import_dedupe` keeps the same log, imported from several
-- devices or tabs, to one row per decision. `note`: the owner's free text at decision time (a send
-- back's note, a GitHub answer's note), optional on the page, never on an import; at most 20,000
-- characters, checked by the API. `choice`: the option picked in a GitHub answer (the option's
-- text, which is its value), set only by `answer`, never on an import; at most 200 characters,
-- checked by the API. (SQLite: space 0030_review_decisions.)
CREATE TABLE "review_decisions" (
  "id" uuid PRIMARY KEY NOT NULL,
  "decided_at" timestamp with time zone NOT NULL,
  "entry_kind" text NOT NULL CONSTRAINT "review_decisions_entry_kind_check" CHECK ("entry_kind" IN ('approval', 'merge', 'change', 'pr_tick', 'github')),
  "entry_id" text,
  "action" text CONSTRAINT "review_decisions_action_check" CHECK ("action" IN ('approve', 'deny', 'reject', 'send_back', 'request_changes', 'done', 'answer', 'dismiss')),
  "waited_ms" bigint NOT NULL CONSTRAINT "review_decisions_waited_ms_check" CHECK ("waited_ms" >= 0),
  "entry_snapshot" jsonb,
  "note" text,
  "choice" text,
  "source" text NOT NULL CONSTRAINT "review_decisions_source_check" CHECK ("source" IN ('review', 'import')),
  "decided_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "review_decisions_shape_check" CHECK (
    ("source" = 'review' AND "entry_id" IS NOT NULL AND "action" IS NOT NULL AND "entry_snapshot" IS NOT NULL)
    OR ("source" = 'import' AND "entry_id" IS NULL AND "action" IS NULL AND "entry_snapshot" IS NULL AND "note" IS NULL AND "choice" IS NULL)
  ),
  CONSTRAINT "review_decisions_choice_check" CHECK ("choice" IS NULL OR "action" = 'answer')
);
--> statement-breakpoint
CREATE INDEX "review_decisions_decided_idx" ON "review_decisions" ("decided_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "review_decisions_import_dedupe" ON "review_decisions" ("decided_at", "entry_kind", "waited_ms") WHERE "source" = 'import';
