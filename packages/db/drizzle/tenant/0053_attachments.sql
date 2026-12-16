-- Chat attachments (#717): a copy the host keeps of each file delivered to a chat, by its own id.
-- Bytes live in <dataDir>/attachments/<hex>/<threadId>/<id>; the row says what they are.
-- `origin` 'agent' rows say where the file came from and which run sent it; a run that sends the
-- same bytes under the same name again gets the same row. `carded_at`: when the chat's card for it
-- was stored (null until then, so a retried delivery publishes the card it missed). (SQLite: space
-- 0029_attachments.)
CREATE TABLE "attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "thread_id" uuid NOT NULL,
  "origin" text NOT NULL CONSTRAINT "attachments_origin_check" CHECK ("origin" IN ('upload', 'agent')),
  "name" text NOT NULL CONSTRAINT "attachments_name_check" CHECK (length("name") BETWEEN 1 AND 200),
  "media_type" text NOT NULL,
  "bytes" bigint NOT NULL CONSTRAINT "attachments_bytes_check" CHECK ("bytes" >= 0),
  "sha256" text NOT NULL,
  "source_root" text CONSTRAINT "attachments_source_root_check" CHECK ("source_root" IN ('workdir', 'folder', 'memory', 'shared')),
  "source_path" text,
  "run_id" uuid,
  "message_id" uuid,
  "carded_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "attachments_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "threads"("id") ON DELETE cascade,
  CONSTRAINT "attachments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE set null,
  CONSTRAINT "attachments_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX "attachments_thread_idx" ON "attachments" ("thread_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_run_dedupe" ON "attachments" ("run_id", "sha256", "name") WHERE "run_id" IS NOT NULL;
