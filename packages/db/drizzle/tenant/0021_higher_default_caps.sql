ALTER TABLE "space_settings" ALTER COLUMN "week_cap_microusd" SET DEFAULT 150000000;--> statement-breakpoint
ALTER TABLE "space_settings" ALTER COLUMN "run_cap_microusd" SET DEFAULT 5000000;--> statement-breakpoint
ALTER TABLE "space_settings" ALTER COLUMN "agent_week_cap_microusd" SET DEFAULT 60000000;--> statement-breakpoint
ALTER TABLE "space_settings" ALTER COLUMN "automation_daily_cap_microusd" SET DEFAULT 30000000;
