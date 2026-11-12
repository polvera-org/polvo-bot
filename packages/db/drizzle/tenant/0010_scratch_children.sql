ALTER TABLE "children" DROP CONSTRAINT "children_kind_check";--> statement-breakpoint
ALTER TABLE "children" DROP CONSTRAINT "children_state_check";--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_kind_check" CHECK ("children"."kind" in ('stacked', 'independent', 'scratch'));--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_state_check" CHECK ("children"."state" in ('queued', 'running', 'waiting', 'reported', 'conflicts', 'in_review', 'pr_open', 'merged', 'rejected', 'stopped', 'failed', 'done'));