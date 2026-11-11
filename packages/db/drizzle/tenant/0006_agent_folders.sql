CREATE TABLE "agent_workspaces" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_workspaces_agent_id_workspace_id_pk" PRIMARY KEY("agent_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "session_workspaces" (
	"session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"branch" text NOT NULL,
	"base_sha" text NOT NULL,
	"tip_sha" text,
	"checkout_path" text,
	"changes" text DEFAULT 'none' NOT NULL,
	"pr_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_workspaces_session_id_workspace_id_pk" PRIMARY KEY("session_id","workspace_id"),
	CONSTRAINT "session_workspaces_changes_check" CHECK ("session_workspaces"."changes" in ('none', 'uncommitted', 'committed', 'pr_open', 'discarded')),
	CONSTRAINT "session_workspaces_branch_check" CHECK ("session_workspaces"."branch" ~ '^agent/[a-z0-9-]+$')
);
--> statement-breakpoint
ALTER TABLE "agent_workspaces" ADD CONSTRAINT "agent_workspaces_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_workspaces" ADD CONSTRAINT "agent_workspaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_workspaces" ADD CONSTRAINT "session_workspaces_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_workspaces" ADD CONSTRAINT "session_workspaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_workspaces_workspace_idx" ON "agent_workspaces" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "session_workspaces_workspace_idx" ON "session_workspaces" USING btree ("workspace_id");