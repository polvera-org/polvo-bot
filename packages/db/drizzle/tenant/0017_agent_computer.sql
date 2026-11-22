CREATE TABLE "run_egress" (
	"run_id" uuid NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"allowed" boolean NOT NULL,
	"reason" text,
	"connects" integer DEFAULT 0 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_egress_run_id_host_port_allowed_pk" PRIMARY KEY("run_id","host","port","allowed"),
	CONSTRAINT "run_egress_host_check" CHECK ("run_egress"."host" = lower("run_egress"."host")),
	CONSTRAINT "run_egress_port_check" CHECK ("run_egress"."port" >= 0 and "run_egress"."port" <= 65535),
	CONSTRAINT "run_egress_connects_check" CHECK ("run_egress"."connects" >= 0),
	CONSTRAINT "run_egress_reason_check" CHECK (("run_egress"."allowed" and "run_egress"."reason" is null) or (not "run_egress"."allowed" and "run_egress"."reason" in ('auth', 'method', 'bad_target', 'port', 'local_name', 'not_allowlisted', 'dns', 'private_address', 'limit', 'connect')))
);
--> statement-breakpoint
CREATE TABLE "session_work" (
	"session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"remote_branch" text,
	"remote_sha" text,
	"tip_sha" text,
	"unpushed" integer DEFAULT 0 NOT NULL,
	"pr_number" integer,
	"pr_url" text,
	"pr_state" text,
	"pr_draft" boolean DEFAULT false NOT NULL,
	"pr_title" text,
	"pr_base" text,
	"checks_state" text DEFAULT 'unknown' NOT NULL,
	"checks_url" text,
	"rewritten_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_work_session_id_workspace_id_pk" PRIMARY KEY("session_id","workspace_id"),
	CONSTRAINT "session_work_unpushed_check" CHECK ("session_work"."unpushed" >= 0),
	CONSTRAINT "session_work_pr_number_check" CHECK ("session_work"."pr_number" is null or "session_work"."pr_number" > 0),
	CONSTRAINT "session_work_pr_state_check" CHECK ("session_work"."pr_state" is null or "session_work"."pr_state" in ('open', 'merged', 'closed')),
	CONSTRAINT "session_work_checks_state_check" CHECK ("session_work"."checks_state" in ('passing', 'failing', 'running', 'none', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "run_egress" ADD CONSTRAINT "run_egress_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_work" ADD CONSTRAINT "session_work_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_work" ADD CONSTRAINT "session_work_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_egress_last_idx" ON "run_egress" USING btree ("last_at");--> statement-breakpoint
CREATE INDEX "session_work_workspace_idx" ON "session_work" USING btree ("workspace_id");