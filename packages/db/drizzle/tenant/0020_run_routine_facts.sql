ALTER TABLE "automation_runs" ADD COLUMN "fired_by" text;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "routine_updated_by" text;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "routine_enabled_by" text;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "routine_hash" text;