CREATE TABLE "gh_daily" (
	"full_name" text NOT NULL,
	"day" date NOT NULL,
	"reviews" integer DEFAULT 0 NOT NULL,
	"fixes" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "gh_daily_full_name_day_pk" PRIMARY KEY("full_name","day"),
	CONSTRAINT "gh_daily_counts_check" CHECK ("gh_daily"."reviews" >= 0 and "gh_daily"."fixes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gh_identity" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"user_id" bigint,
	"login" text,
	"avatar_url" text,
	"token_kind" text,
	"expires_at" timestamp with time zone,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text,
	"message" text,
	"checked_at" timestamp with time zone,
	CONSTRAINT "gh_identity_singleton_check" CHECK ("gh_identity"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "gh_prs" (
	"full_name" text NOT NULL,
	"number" integer NOT NULL,
	"head_sha" text NOT NULL,
	"head_ref" text NOT NULL,
	"base_ref" text NOT NULL,
	"from_fork" boolean NOT NULL,
	"draft" boolean NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"author_login" text NOT NULL,
	"event" text NOT NULL,
	"first_seen_head_at" timestamp with time zone NOT NULL,
	"head_own" boolean,
	"reviews" integer DEFAULT 0 NOT NULL,
	"fix_prs" integer DEFAULT 0 NOT NULL,
	"rerun_sha" text,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gh_prs_full_name_number_pk" PRIMARY KEY("full_name","number"),
	CONSTRAINT "gh_prs_counts_check" CHECK ("gh_prs"."reviews" >= 0 and "gh_prs"."fix_prs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gh_repos" (
	"full_name" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"workspace_id" uuid,
	"etag" text,
	"last_poll_at" timestamp with time zone,
	"last_poll_outcome" text,
	"last_poll_message" text,
	"last_poll_open_prs" integer,
	"next_poll_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gh_repos_outcome_check" CHECK ("gh_repos"."last_poll_outcome" is null or "gh_repos"."last_poll_outcome" in ('ok', 'not_modified', 'rate_limited', 'error'))
);
--> statement-breakpoint
CREATE TABLE "gh_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"message" text,
	"source" text NOT NULL,
	"harness" text NOT NULL,
	"full_name" text NOT NULL,
	"pr_number" integer NOT NULL,
	"pr_title" text NOT NULL,
	"pr_url" text NOT NULL,
	"head_sha" text NOT NULL,
	"from_fork" boolean NOT NULL,
	"minor" integer DEFAULT 0 NOT NULL,
	"needs_human" integer DEFAULT 0 NOT NULL,
	"review_url" text,
	"fix_pr_url" text,
	"fix_branch" text,
	"session_id" uuid,
	"run_id" uuid,
	"approval_id" uuid,
	"automation_id" uuid,
	"automation_run_id" uuid,
	"node_id" text,
	"review_run_id" uuid,
	"findings" jsonb,
	"cost_usd" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "gh_runs_kind_check" CHECK ("gh_runs"."kind" in ('review', 'fix')),
	CONSTRAINT "gh_runs_state_check" CHECK ("gh_runs"."state" in ('queued', 'running', 'posted', 'fixed', 'escalated', 'skipped', 'failed')),
	CONSTRAINT "gh_runs_source_check" CHECK ("gh_runs"."source" in ('automation', 'tool', 'manual')),
	CONSTRAINT "gh_runs_reason_check" CHECK ("gh_runs"."reason" is null or ("gh_runs"."state" = 'skipped' and "gh_runs"."reason" in ('own_commit', 'fork', 'duplicate', 'stale_head', 'paused', 'daily_cap', 'pr_cap', 'budget', 'draft', 'too_large', 'nothing_to_fix')) or ("gh_runs"."state" = 'failed' and "gh_runs"."reason" in ('checkout_failed', 'harness_error', 'invalid_output', 'post_failed', 'push_failed', 'token_problem')) or ("gh_runs"."state" = 'escalated' and "gh_runs"."reason" in ('needs_human', 'checks_failed', 'fix_refused'))),
	CONSTRAINT "gh_runs_counts_check" CHECK ("gh_runs"."minor" >= 0 and "gh_runs"."needs_human" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "gh_runs_once_uq" ON "gh_runs" USING btree ("automation_id","full_name","pr_number","head_sha","kind") WHERE "gh_runs"."source" = 'automation' and "gh_runs"."state" not in ('skipped', 'failed') and "gh_runs"."kind" = 'review';--> statement-breakpoint
CREATE UNIQUE INDEX "gh_runs_node_uq" ON "gh_runs" USING btree ("automation_run_id","node_id","kind") WHERE "gh_runs"."automation_run_id" is not null;--> statement-breakpoint
CREATE INDEX "gh_runs_created_idx" ON "gh_runs" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "gh_runs_pr_idx" ON "gh_runs" USING btree ("full_name","pr_number");