CREATE TABLE "children" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_thread_id" uuid NOT NULL,
	"child_thread_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"task" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"base_sha" text,
	"grants" jsonb NOT NULL,
	"spawned_by_run_id" uuid,
	"last_run_id" uuid,
	"report" text,
	"reported_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"checks" text DEFAULT 'not_run' NOT NULL,
	"checks_sha" text,
	"merged_sha" text,
	"pr_url" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "children_child_thread_uq" UNIQUE("child_thread_id"),
	CONSTRAINT "children_kind_check" CHECK ("children"."kind" in ('stacked', 'independent')),
	CONSTRAINT "children_state_check" CHECK ("children"."state" in ('queued', 'running', 'waiting', 'reported', 'conflicts', 'in_review', 'pr_open', 'merged', 'rejected', 'stopped', 'failed')),
	CONSTRAINT "children_checks_check" CHECK ("children"."checks" in ('passed', 'failed', 'not_run')),
	CONSTRAINT "children_self_check" CHECK ("children"."parent_thread_id" <> "children"."child_thread_id")
);
--> statement-breakpoint
CREATE TABLE "review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"child_id" uuid NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"files" integer DEFAULT 0 NOT NULL,
	"lines" integer DEFAULT 0 NOT NULL,
	"child_sha" text,
	"lead_sha" text,
	"state" text DEFAULT 'open' NOT NULL,
	"note" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_items_kind_check" CHECK ("review_items"."kind" in ('child_merge', 'pull_request')),
	CONSTRAINT "review_items_state_check" CHECK ("review_items"."state" in ('open', 'approved', 'rejected', 'sent_back', 'done')),
	CONSTRAINT "review_items_counts_check" CHECK ("review_items"."files" >= 0 and "review_items"."lines" >= 0)
);
--> statement-breakpoint
ALTER TABLE "threads" DROP CONSTRAINT "threads_agent_uq";--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "can_lead" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "space_settings" ADD COLUMN "merge_max_lines" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "space_settings" ADD COLUMN "merge_max_files" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "space_settings" ADD COLUMN "merge_max_conflict_files" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "space_settings" ADD COLUMN "max_children" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "parent_thread_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "origin" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "origin_key" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "check_command" text;--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_parent_thread_id_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_child_thread_id_threads_id_fk" FOREIGN KEY ("child_thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_child_id_children_id_fk" FOREIGN KEY ("child_id") REFERENCES "children"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "children_parent_idx" ON "children" USING btree ("parent_thread_id","created_at");--> statement-breakpoint
CREATE INDEX "children_undelivered_idx" ON "children" USING btree ("parent_thread_id") WHERE "children"."reported_at" is not null and "children"."delivered_at" is null;--> statement-breakpoint
CREATE INDEX "review_items_state_idx" ON "review_items" USING btree ("state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "review_items_live_uq" ON "review_items" USING btree ("child_id","kind") WHERE "review_items"."state" in ('open', 'approved');--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_parent_thread_id_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "threads_default_uq" ON "threads" USING btree ("agent_id") WHERE "threads"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "threads_origin_key_uq" ON "threads" USING btree ("origin_key") WHERE "threads"."origin" = 'channel';--> statement-breakpoint
CREATE INDEX "threads_agent_activity_idx" ON "threads" USING btree ("agent_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "threads_parent_idx" ON "threads" USING btree ("parent_thread_id");--> statement-breakpoint
ALTER TABLE "space_settings" ADD CONSTRAINT "space_settings_orchestration_check" CHECK ("space_settings"."merge_max_lines" >= 0 and "space_settings"."merge_max_files" >= 0 and "space_settings"."merge_max_conflict_files" >= 0 and "space_settings"."max_children" >= 0);--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_origin_check" CHECK ("threads"."origin" in ('owner', 'channel', 'child'));--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_default_check" CHECK (not "threads"."is_default" or ("threads"."kind" = 'agent' and "threads"."parent_thread_id" is null));--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_child_check" CHECK (("threads"."origin" = 'child') = ("threads"."parent_thread_id" is not null));--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_origin_key_check" CHECK (("threads"."origin" = 'channel') = ("threads"."origin_key" is not null));--> statement-breakpoint
UPDATE "threads" SET "is_default" = true WHERE "kind" = 'agent';
