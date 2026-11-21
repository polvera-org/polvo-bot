CREATE TABLE "gh_checks" (
	"full_name" text NOT NULL,
	"head_sha" text NOT NULL,
	"commands_hash" text NOT NULL,
	"results" jsonb NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gh_checks_full_name_head_sha_commands_hash_pk" PRIMARY KEY("full_name","head_sha","commands_hash")
);
--> statement-breakpoint
CREATE TABLE "gh_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"full_name" text NOT NULL,
	"pr_number" integer NOT NULL,
	"review_run_id" uuid NOT NULL,
	"finding_index" integer NOT NULL,
	"thread_id" text,
	"comment_id" bigint,
	"state" text DEFAULT 'asked' NOT NULL,
	"answer" text,
	"answered_by" bigint,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"fired_answer_at" timestamp with time zone,
	CONSTRAINT "gh_questions_state_check" CHECK ("gh_questions"."state" in ('asked', 'answered', 'dropped', 'fixed', 'stale')),
	CONSTRAINT "gh_questions_finding_index_check" CHECK ("gh_questions"."finding_index" >= 0)
);
--> statement-breakpoint
ALTER TABLE "gh_prs" DROP CONSTRAINT "gh_prs_counts_check";--> statement-breakpoint
ALTER TABLE "gh_runs" DROP CONSTRAINT "gh_runs_reason_check";--> statement-breakpoint
ALTER TABLE "gh_runs" DROP CONSTRAINT "gh_runs_counts_check";--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "open_questions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ready_sha" text;--> statement-breakpoint
ALTER TABLE "gh_runs" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "gh_runs" ADD COLUMN "checks" jsonb;--> statement-breakpoint
ALTER TABLE "gh_runs" ADD COLUMN "delivered" text;--> statement-breakpoint
CREATE UNIQUE INDEX "gh_questions_finding_uq" ON "gh_questions" USING btree ("review_run_id","finding_index");--> statement-breakpoint
CREATE INDEX "gh_questions_pr_idx" ON "gh_questions" USING btree ("full_name","pr_number","state");--> statement-breakpoint
ALTER TABLE "gh_prs" ADD CONSTRAINT "gh_prs_counts_check" CHECK ("gh_prs"."reviews" >= 0 and "gh_prs"."fix_prs" >= 0 and "gh_prs"."open_questions" >= 0);--> statement-breakpoint
ALTER TABLE "gh_runs" ADD CONSTRAINT "gh_runs_delivered_check" CHECK ("gh_runs"."delivered" is null or "gh_runs"."delivered" in ('stacked', 'landed', 'draft'));--> statement-breakpoint
ALTER TABLE "gh_runs" ADD CONSTRAINT "gh_runs_reason_check" CHECK ("gh_runs"."reason" is null or ("gh_runs"."state" = 'skipped' and "gh_runs"."reason" in ('own_commit', 'fork', 'duplicate', 'stale_head', 'paused', 'daily_cap', 'pr_cap', 'budget', 'draft', 'too_large', 'nothing_to_fix', 'rounds_used')) or ("gh_runs"."state" = 'failed' and "gh_runs"."reason" in ('checkout_failed', 'harness_error', 'invalid_output', 'post_failed', 'push_failed', 'token_problem')) or ("gh_runs"."state" = 'escalated' and "gh_runs"."reason" in ('needs_human', 'checks_failed', 'fix_refused', 'checks_baseline_red', 'attempts_used')));--> statement-breakpoint
ALTER TABLE "gh_runs" ADD CONSTRAINT "gh_runs_counts_check" CHECK ("gh_runs"."minor" >= 0 and "gh_runs"."needs_human" >= 0 and "gh_runs"."attempts" >= 0);