ALTER TABLE "threads" ADD COLUMN "protected_by" text;--> statement-breakpoint
UPDATE "threads" SET "protected_by" = 'default' WHERE "is_default";--> statement-breakpoint
UPDATE "threads" SET "protected_by" = 'slack' WHERE "origin" = 'channel' AND "origin_key" LIKE 'slack:dm:%';--> statement-breakpoint
ALTER TABLE "spend" DROP CONSTRAINT "spend_kind_check";--> statement-breakpoint
ALTER TABLE "spend" ADD CONSTRAINT "spend_kind_check" CHECK ("spend"."kind" in ('router', 'assist', 'node', 'deleted_chat'));
