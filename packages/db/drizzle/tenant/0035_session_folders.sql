ALTER TABLE "sessions" ADD COLUMN "base_branch" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "folders_picked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "session_workspaces" ADD COLUMN "base_branch" text;--> statement-breakpoint
CREATE TABLE "session_folders" (
	"session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"base_branch" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_folders_session_id_workspace_id_pk" PRIMARY KEY("session_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "session_folders" ADD CONSTRAINT "session_folders_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_folders" ADD CONSTRAINT "session_folders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_folders_workspace_idx" ON "session_folders" USING btree ("workspace_id");
