ALTER TABLE "change_proposals" DROP CONSTRAINT "change_proposals_kind_check";--> statement-breakpoint
ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_kind_check" CHECK ("change_proposals"."kind" in ('skill', 'agent_prompt', 'automation', 'agent_hire'));
