ALTER TABLE "gh_prs" ADD COLUMN "ci_sha" text;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ci_state" text;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ci_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ci_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ci_reran_sha" text;--> statement-breakpoint
ALTER TABLE "gh_prs" ADD COLUMN "ci_fired_sha" text;
