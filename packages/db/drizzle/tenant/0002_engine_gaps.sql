CREATE TABLE "permission_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"agent_id" uuid,
	"workspace_id" uuid,
	"tool_name" text NOT NULL,
	"pattern" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_rules_uq" UNIQUE NULLS NOT DISTINCT("scope","agent_id","workspace_id","tool_name","pattern"),
	CONSTRAINT "permission_rules_scope_check" CHECK ("permission_rules"."scope" in ('agent', 'workspace')),
	CONSTRAINT "permission_rules_target_check" CHECK (("permission_rules"."scope" = 'agent' and "permission_rules"."agent_id" is not null) or ("permission_rules"."scope" = 'workspace' and "permission_rules"."workspace_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_author_kind_check";--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD COLUMN "place_id" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "harness_command" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "spend" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend" ADD CONSTRAINT "spend_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "spend_agent_created_idx" ON "spend" USING btree ("agent_id","created_at");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_origin_check" CHECK ("approvals"."origin" is null or "approvals"."origin" in ('owner', 'channel', 'automation', 'delegation'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_author_kind_check" CHECK ("messages"."author_kind" in ('owner', 'automation', 'system', 'channel', 'agent'));--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_origin_check" CHECK ("runs"."origin" is null or "runs"."origin" in ('owner', 'channel', 'automation', 'delegation'));