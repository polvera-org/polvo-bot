CREATE TABLE "pr_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_thread_id" uuid NOT NULL,
	"source_thread_id" uuid NOT NULL,
	"session_id" uuid,
	"workspace_id" uuid NOT NULL,
	"child_id" uuid,
	"parent_id" uuid,
	"branch" text NOT NULL,
	"remote_branch" text,
	"base_kind" text DEFAULT 'folder' NOT NULL,
	"base_branch" text NOT NULL,
	"tip_sha" text NOT NULL,
	"base_sha" text NOT NULL,
	"pushed_sha" text,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"files" integer DEFAULT 0 NOT NULL,
	"lines" integer DEFAULT 0 NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'proposed' NOT NULL,
	"proposed_by" text NOT NULL,
	"run_id" uuid,
	"pr_url" text,
	"pr_number" integer,
	"error" text,
	"note" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pr_proposals_state_check" CHECK ("pr_proposals"."state" in ('proposed', 'approved', 'publishing', 'open', 'merged', 'closed', 'failed', 'rejected', 'withdrawn', 'blocked')),
	CONSTRAINT "pr_proposals_base_kind_check" CHECK ("pr_proposals"."base_kind" in ('folder', 'stack')),
	CONSTRAINT "pr_proposals_proposed_by_check" CHECK ("pr_proposals"."proposed_by" in ('agent', 'owner')),
	CONSTRAINT "pr_proposals_counts_check" CHECK ("pr_proposals"."files" >= 0 and "pr_proposals"."lines" >= 0),
	CONSTRAINT "pr_proposals_branch_check" CHECK ("pr_proposals"."branch" ~ '^agent/[a-z0-9-]+$'),
	CONSTRAINT "pr_proposals_remote_branch_check" CHECK ("pr_proposals"."remote_branch" is null or "pr_proposals"."remote_branch" ~ '^(agent|polvo)/'),
	CONSTRAINT "pr_proposals_pr_number_check" CHECK ("pr_proposals"."pr_number" is null or "pr_proposals"."pr_number" > 0),
	CONSTRAINT "pr_proposals_self_check" CHECK ("pr_proposals"."parent_id" is null or "pr_proposals"."parent_id" <> "pr_proposals"."id")
);
--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_lead_thread_id_threads_id_fk" FOREIGN KEY ("lead_thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_source_thread_id_threads_id_fk" FOREIGN KEY ("source_thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_child_id_children_id_fk" FOREIGN KEY ("child_id") REFERENCES "children"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_parent_id_pr_proposals_id_fk" FOREIGN KEY ("parent_id") REFERENCES "pr_proposals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pr_proposals_lead_idx" ON "pr_proposals" USING btree ("lead_thread_id","created_at");--> statement-breakpoint
CREATE INDEX "pr_proposals_parent_idx" ON "pr_proposals" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "pr_proposals_open_idx" ON "pr_proposals" USING btree ("checked_at") WHERE "pr_proposals"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "pr_proposals_live_uq" ON "pr_proposals" USING btree ("source_thread_id","workspace_id") WHERE "pr_proposals"."state" in ('proposed', 'approved', 'publishing', 'open', 'blocked', 'failed');