ALTER TABLE "spend" DROP CONSTRAINT "spend_kind_check";--> statement-breakpoint
ALTER TABLE "spend" ADD CONSTRAINT "spend_kind_check" CHECK ("spend"."kind" in ('router', 'assist', 'node', 'deleted_chat', 'voice'));--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_kind_check";--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_kind_check" CHECK ("sessions"."kind" in ('chat', 'routine', 'call'));--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "character_style" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "character_look" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "voice_id" text;
