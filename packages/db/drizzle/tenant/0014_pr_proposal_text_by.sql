ALTER TABLE "pr_proposals" ADD COLUMN "text_by" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "pr_proposals" ADD CONSTRAINT "pr_proposals_text_by_check" CHECK ("pr_proposals"."text_by" in ('agent', 'owner'));--> statement-breakpoint
-- Rows from before: their text came from whoever proposed them.
UPDATE "pr_proposals" SET "text_by" = "proposed_by";
