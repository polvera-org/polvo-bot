CREATE SEQUENCE "transcript_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "agent_credentials" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_credentials_agent_id_credential_id_pk" PRIMARY KEY("agent_id","credential_id")
);
--> statement-breakpoint
CREATE TABLE "agent_skills" (
	"agent_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_skills_agent_id_skill_id_pk" PRIMARY KEY("agent_id","skill_id")
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"harness" text,
	"model" text,
	"allowed_tools" text[] DEFAULT '{}'::text[] NOT NULL,
	"avatar_seed" text,
	"direct_chat" boolean DEFAULT true NOT NULL,
	"default_workspace_id" uuid,
	"run_cap_microusd" bigint,
	"week_cap_microusd" bigint,
	"source_plugin" text,
	"source_key" text,
	"source_version" text,
	"source_hash" text,
	"content_hash" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_slug_check" CHECK ("agents"."slug" ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
	CONSTRAINT "agents_caps_check" CHECK (("agents"."run_cap_microusd" is null or "agents"."run_cap_microusd" >= 0) and ("agents"."week_cap_microusd" is null or "agents"."week_cap_microusd" >= 0))
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"origin_kind" text NOT NULL,
	"run_id" uuid,
	"tool_call_id" text,
	"automation_run_id" uuid,
	"node_id" text,
	"session_id" uuid,
	"agent_id" uuid,
	"tool" text,
	"action" text NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"binding" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approvals_origin_kind_check" CHECK ("approvals"."origin_kind" in ('run', 'automation', 'session_action')),
	CONSTRAINT "approvals_status_check" CHECK ("approvals"."status" in ('pending', 'approved', 'denied', 'expired', 'cancelled')),
	CONSTRAINT "approvals_decided_via_check" CHECK ("approvals"."decided_via" is null or "approvals"."decided_via" in ('app', 'channel')),
	CONSTRAINT "approvals_decided_check" CHECK (("approvals"."status" = 'pending') = ("approvals"."decided_at" is null)),
	CONSTRAINT "approvals_consumed_check" CHECK ("approvals"."consumed_at" is null or "approvals"."status" = 'approved')
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_ref" text,
	"action" text NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor_kind_check" CHECK ("audit_log"."actor_kind" in ('owner', 'automation', 'channel', 'system', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "automation_node_runs" (
	"automation_run_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"input" jsonb,
	"output" jsonb,
	"port" text,
	"error" text,
	"error_reason" text,
	"wait_kind" text,
	"wait_ref" text,
	"next_attempt_at" timestamp with time zone,
	"session_id" uuid,
	"agent_run_id" uuid,
	"cost_microusd" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_node_runs_automation_run_id_node_id_pk" PRIMARY KEY("automation_run_id","node_id"),
	CONSTRAINT "automation_node_runs_status_check" CHECK ("automation_node_runs"."status" in ('pending', 'running', 'waiting', 'succeeded', 'failed', 'skipped')),
	CONSTRAINT "automation_node_runs_wait_check" CHECK ("automation_node_runs"."status" <> 'waiting' or ("automation_node_runs"."wait_kind" is not null and "automation_node_runs"."wait_ref" is not null))
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"automation_version" integer NOT NULL,
	"graph" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"skip_reason" text,
	"trigger_type" text NOT NULL,
	"trigger_key" text NOT NULL,
	"trigger_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_microusd" bigint DEFAULT 0 NOT NULL,
	"retry_of" uuid,
	"card_message_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_runs_status_check" CHECK ("automation_runs"."status" in ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'skipped')),
	CONSTRAINT "automation_runs_skip_check" CHECK (("automation_runs"."status" = 'skipped') = ("automation_runs"."skip_reason" is not null) and ("automation_runs"."skip_reason" is null or "automation_runs"."skip_reason" in ('missed', 'overlap', 'budget')))
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"graph" jsonb DEFAULT '{"nodes":[],"edges":[]}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"trigger_type" text DEFAULT 'core.manual' NOT NULL,
	"requires_plugins" text[] DEFAULT '{}'::text[] NOT NULL,
	"disabled_reason" text,
	"daily_cap_microusd" bigint,
	"source_plugin" text,
	"source_key" text,
	"source_version" text,
	"source_hash" text,
	"content_hash" text,
	"last_run_at" timestamp with time zone,
	"last_run_status" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automations_version_check" CHECK ("automations"."version" > 0),
	CONSTRAINT "automations_last_run_status_check" CHECK ("automations"."last_run_status" is null or "automations"."last_run_status" in ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "channel_bindings" (
	"channel_id" text NOT NULL,
	"conversation_key" text NOT NULL,
	"session_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_bindings_channel_id_conversation_key_pk" PRIMARY KEY("channel_id","conversation_key")
);
--> statement-breakpoint
CREATE TABLE "channel_inbound" (
	"channel_id" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_inbound_channel_id_external_id_pk" PRIMARY KEY("channel_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"type" text DEFAULT 'custom' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"hints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"secret_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"allowed_hosts" text[],
	"ciphertext" "bytea" NOT NULL,
	"iv" "bytea" NOT NULL,
	"auth_tag" "bytea" NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"plugin_id" text,
	"slot" text,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credentials_label_unique" UNIQUE("label"),
	CONSTRAINT "credentials_type_check" CHECK ("credentials"."type" in ('api_key', 'bearer', 'basic', 'token', 'ssh_key', 'key_pair', 'custom')),
	CONSTRAINT "credentials_slot_check" CHECK (("credentials"."plugin_id" is null) = ("credentials"."slot" is null))
);
--> statement-breakpoint
CREATE TABLE "delegation_edges" (
	"from_agent_id" uuid NOT NULL,
	"to_agent_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delegation_edges_from_agent_id_to_agent_id_pk" PRIMARY KEY("from_agent_id","to_agent_id"),
	CONSTRAINT "delegation_edges_self_check" CHECK ("delegation_edges"."from_agent_id" <> "delegation_edges"."to_agent_id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"thread_id" uuid,
	"run_id" uuid,
	"seq" bigint DEFAULT nextval('transcript_seq') NOT NULL,
	"author_kind" text NOT NULL,
	"author_ref" text,
	"text" text DEFAULT '' NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"card" jsonb,
	"status" text DEFAULT 'sent' NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_idempotency_uq" UNIQUE("idempotency_key"),
	CONSTRAINT "messages_author_kind_check" CHECK ("messages"."author_kind" in ('owner', 'automation', 'system', 'channel')),
	CONSTRAINT "messages_status_check" CHECK ("messages"."status" in ('sent', 'queued', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "page_deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"checksum" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"file_count" integer NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"preview_token_hash" text,
	"preview_expires_at" timestamp with time zone,
	"created_by_run_id" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_deployments_preview_token_uq" UNIQUE("preview_token_hash"),
	CONSTRAINT "page_deployments_status_check" CHECK ("page_deployments"."status" in ('ready', 'pruned')),
	CONSTRAINT "page_deployments_version_check" CHECK ("page_deployments"."version" > 0),
	CONSTRAINT "page_deployments_size_check" CHECK ("page_deployments"."size_bytes" >= 0 and "page_deployments"."file_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"live_deployment_id" uuid,
	"workspace_id" uuid,
	"session_id" uuid,
	"target_kind" text DEFAULT 'local' NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pages_name_unique" UNIQUE("name"),
	CONSTRAINT "pages_name_check" CHECK ("pages"."name" ~ '^[a-z][a-z0-9-]{0,30}[a-z0-9]$'),
	CONSTRAINT "pages_status_check" CHECK ("pages"."status" in ('draft', 'live', 'unpublished')),
	CONSTRAINT "pages_target_check" CHECK ("pages"."target_kind" in ('local', 'domain', 'external')),
	CONSTRAINT "pages_live_check" CHECK (("pages"."status" = 'live') = ("pages"."live_deployment_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "plugin_state" (
	"plugin_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"enabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_events_run_id_seq_pk" PRIMARY KEY("run_id","seq"),
	CONSTRAINT "run_events_seq_check" CHECK ("run_events"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"thread_id" uuid,
	"seq" bigint DEFAULT nextval('transcript_seq') NOT NULL,
	"agent_id" uuid NOT NULL,
	"harness" text NOT NULL,
	"model" text,
	"parent_run_id" uuid,
	"root_run_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"end_reason" text,
	"error_message" text,
	"grants" jsonb DEFAULT '{"tools":[],"credentials":[]}'::jsonb NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"permission" text,
	"turns" integer DEFAULT 0 NOT NULL,
	"cost_microusd" bigint DEFAULT 0 NOT NULL,
	"tool_cost_microusd" bigint DEFAULT 0 NOT NULL,
	"delegated_cost_microusd" bigint DEFAULT 0 NOT NULL,
	"cost_estimated" boolean DEFAULT false NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"report" jsonb,
	"pid" integer,
	"idempotency_key" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_idempotency_uq" UNIQUE("idempotency_key"),
	CONSTRAINT "runs_status_check" CHECK ("runs"."status" in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'capped', 'timed_out')),
	CONSTRAINT "runs_end_reason_check" CHECK ("runs"."end_reason" is null or "runs"."end_reason" in ('user', 'timeout', 'idle', 'cap', 'turns', 'budget', 'restart', 'shutdown', 'parent', 'error')),
	CONSTRAINT "runs_cost_check" CHECK ("runs"."cost_microusd" >= 0 and "runs"."tool_cost_microusd" >= 0 and "runs"."delegated_cost_microusd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'chat' NOT NULL,
	"agent_id" uuid,
	"workspace_id" uuid,
	"harness" text,
	"model" text,
	"picked_by" text,
	"pick_reason" text,
	"conversation_id" text,
	"slug" text,
	"branch" text,
	"base_sha" text,
	"tip_sha" text,
	"checkout_path" text,
	"changes" text DEFAULT 'none' NOT NULL,
	"pr_url" text,
	"parent_session_id" uuid,
	"root_session_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"origin_kind" text DEFAULT 'owner' NOT NULL,
	"origin_ref" jsonb,
	"automation_id" uuid,
	"thread_id" uuid,
	"segment_index" integer,
	"started_reason" text,
	"summary" text,
	"ended_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_kind_check" CHECK ("sessions"."kind" in ('chat', 'routine')),
	CONSTRAINT "sessions_agent_check" CHECK ("sessions"."kind" = 'routine' or "sessions"."agent_id" is not null),
	CONSTRAINT "sessions_picked_by_check" CHECK ("sessions"."picked_by" is null or "sessions"."picked_by" in ('owner', 'router', 'fallback', 'agent_default')),
	CONSTRAINT "sessions_changes_check" CHECK ("sessions"."changes" in ('none', 'uncommitted', 'committed', 'pr_open', 'discarded')),
	CONSTRAINT "sessions_origin_kind_check" CHECK ("sessions"."origin_kind" in ('owner', 'channel', 'automation', 'delegation')),
	CONSTRAINT "sessions_branch_check" CHECK ("sessions"."branch" is null or "sessions"."branch" ~ '^agent/[a-z0-9-]+$'),
	CONSTRAINT "sessions_depth_check" CHECK ("sessions"."depth" >= 0),
	CONSTRAINT "sessions_segment_check" CHECK (("sessions"."thread_id" is null) = ("sessions"."segment_index" is null) and ("sessions"."thread_id" is null) = ("sessions"."started_reason" is null)),
	CONSTRAINT "sessions_started_reason_check" CHECK ("sessions"."started_reason" is null or "sessions"."started_reason" in ('first', 'new', 'clear', 'compact', 'workspace_changed'))
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_plugin" text,
	"source_key" text,
	"source_version" text,
	"source_hash" text,
	"content_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skills_name_unique" UNIQUE("name"),
	CONSTRAINT "skills_name_check" CHECK ("skills"."name" ~ '^[a-z0-9][a-z0-9-]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "space_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"default_agent_id" uuid,
	"week_cap_microusd" bigint DEFAULT 20000000 NOT NULL,
	"run_cap_microusd" bigint DEFAULT 2000000 NOT NULL,
	"agent_week_cap_microusd" bigint DEFAULT 10000000 NOT NULL,
	"per_call_cap_microusd" bigint DEFAULT 500000 NOT NULL,
	"automation_daily_cap_microusd" bigint DEFAULT 5000000 NOT NULL,
	"stale_after_days" integer DEFAULT 14 NOT NULL,
	"chat_approval_minutes" integer DEFAULT 15 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_settings_singleton_check" CHECK ("space_settings"."id" = 1),
	CONSTRAINT "space_settings_caps_check" CHECK ("space_settings"."week_cap_microusd" >= 0 and "space_settings"."run_cap_microusd" >= 0 and "space_settings"."agent_week_cap_microusd" >= 0 and "space_settings"."per_call_cap_microusd" >= 0 and "space_settings"."automation_daily_cap_microusd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "spend" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"ref" text,
	"microusd" bigint NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_kind_check" CHECK ("spend"."kind" in ('router', 'assist', 'node')),
	CONSTRAINT "spend_microusd_check" CHECK ("spend"."microusd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"agent_id" uuid,
	"automation_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"last_message_preview" text DEFAULT '' NOT NULL,
	"last_message_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unread_count" integer DEFAULT 0 NOT NULL,
	"last_read_at" timestamp with time zone,
	"state" text DEFAULT 'idle' NOT NULL,
	"cleared_before" bigint,
	"current_session_id" uuid,
	"segment_count" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "threads_agent_uq" UNIQUE("agent_id"),
	CONSTRAINT "threads_automation_uq" UNIQUE("automation_id"),
	CONSTRAINT "threads_kind_check" CHECK ("threads"."kind" in ('agent', 'routine')),
	CONSTRAINT "threads_ref_check" CHECK (("threads"."kind" = 'agent' and "threads"."agent_id" is not null and "threads"."automation_id" is null) or ("threads"."kind" = 'routine' and "threads"."automation_id" is not null and "threads"."agent_id" is null)),
	CONSTRAINT "threads_state_check" CHECK ("threads"."state" in ('idle', 'working', 'waiting', 'error')),
	CONSTRAINT "threads_unread_check" CHECK ("threads"."unread_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_path" text,
	"clone_url" text,
	"remote_url" text,
	"base_branch" text,
	"network" text DEFAULT 'off' NOT NULL,
	"clone_credential_id" uuid,
	"push_credential_id" uuid,
	"status" text DEFAULT 'cloning' NOT NULL,
	"status_detail" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_name_unique" UNIQUE("name"),
	CONSTRAINT "workspaces_source_kind_check" CHECK ("workspaces"."source_kind" in ('path', 'clone')),
	CONSTRAINT "workspaces_source_check" CHECK (("workspaces"."source_kind" = 'path' and "workspaces"."source_path" is not null) or ("workspaces"."source_kind" = 'clone' and "workspaces"."clone_url" is not null)),
	CONSTRAINT "workspaces_network_check" CHECK ("workspaces"."network" in ('off', 'on')),
	CONSTRAINT "workspaces_status_check" CHECK ("workspaces"."status" in ('cloning', 'ready', 'error'))
);
--> statement-breakpoint
CREATE TABLE "rs_clusters" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"label" text,
	"centroid" vector(768) NOT NULL,
	"n_items" integer DEFAULT 0 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_dossier_days" (
	"day" date PRIMARY KEY NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_dossiers" (
	"story_id" bigint PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"json" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_embeddings" (
	"item_id" bigint PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"vec" vector(768) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_item_metrics" (
	"item_id" bigint NOT NULL,
	"run_id" bigint NOT NULL,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"views" bigint,
	"likes" bigint,
	"comments" bigint,
	"shares" bigint,
	CONSTRAINT "rs_item_metrics_item_id_run_id_pk" PRIMARY KEY("item_id","run_id")
);
--> statement-breakpoint
CREATE TABLE "rs_item_texts" (
	"url" text PRIMARY KEY NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"title" text,
	"byline" text,
	"published_at" timestamp with time zone,
	"text" text,
	"chars" integer DEFAULT 0 NOT NULL,
	"via" text,
	CONSTRAINT "rs_item_texts_status_check" CHECK ("rs_item_texts"."status" in ('ok', 'thin', 'paywall', 'blocked', 'error')),
	CONSTRAINT "rs_item_texts_via_check" CHECK ("rs_item_texts"."via" is null or "rs_item_texts"."via" in ('raw', 'deepapi'))
);
--> statement-breakpoint
CREATE TABLE "rs_items" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"url_canonical" text NOT NULL,
	"url_hash" char(64) NOT NULL,
	"platform" text NOT NULL,
	"title" text,
	"text" text,
	"author" text,
	"published_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lang" text,
	"duplicate_of" bigint,
	"enrichment" jsonb,
	"enriched_at" timestamp with time zone,
	"raw" jsonb,
	"source_id" bigint,
	"topic" text,
	"region" text,
	"first_run_id" bigint,
	"cluster_id" bigint,
	"brand_fit" real,
	CONSTRAINT "rs_items_url_hash_unique" UNIQUE("url_hash")
);
--> statement-breakpoint
CREATE TABLE "rs_mkt_headlines" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"symbols" text[] DEFAULT '{}'::text[] NOT NULL,
	"score" real,
	"label" text,
	"scored_at" timestamp with time zone,
	CONSTRAINT "rs_mkt_headlines_url_unique" UNIQUE("url"),
	CONSTRAINT "rs_mkt_headlines_score_check" CHECK ("rs_mkt_headlines"."score" is null or "rs_mkt_headlines"."score" between -1 and 1),
	CONSTRAINT "rs_mkt_headlines_label_check" CHECK ("rs_mkt_headlines"."label" is null or "rs_mkt_headlines"."label" in ('bull', 'bear', 'neutral'))
);
--> statement-breakpoint
CREATE TABLE "rs_mkt_quotes" (
	"symbol" text PRIMARY KEY NOT NULL,
	"price" real,
	"change_pct" real,
	"currency" text,
	"market_time" timestamp with time zone,
	"fetched_at" timestamp with time zone NOT NULL,
	"stale" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_mkt_series" (
	"symbol" text NOT NULL,
	"day" date NOT NULL,
	"close" real NOT NULL,
	CONSTRAINT "rs_mkt_series_symbol_day_pk" PRIMARY KEY("symbol","day")
);
--> statement-breakpoint
CREATE TABLE "rs_mkt_watchlist" (
	"symbol" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "rs_mkt_watchlist_kind_check" CHECK ("rs_mkt_watchlist"."kind" in ('index', 'equity', 'etf', 'fx', 'crypto'))
);
--> statement-breakpoint
CREATE TABLE "rs_run_sources" (
	"run_id" bigint NOT NULL,
	"source_id" bigint NOT NULL,
	"status" text NOT NULL,
	"items_seen" integer DEFAULT 0 NOT NULL,
	"items_new" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"error" text,
	CONSTRAINT "rs_run_sources_run_id_source_id_pk" PRIMARY KEY("run_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "rs_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job" text NOT NULL,
	"pulse_slot" timestamp with time zone NOT NULL,
	"trigger" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rs_signals" (
	"run_id" bigint NOT NULL,
	"rank" smallint NOT NULL,
	"cluster_id" bigint NOT NULL,
	"score" real NOT NULL,
	"components" jsonb NOT NULL,
	"headline" text NOT NULL,
	"item_ids" bigint[] NOT NULL,
	CONSTRAINT "rs_signals_run_id_rank_pk" PRIMARY KEY("run_id","rank")
);
--> statement-breakpoint
CREATE TABLE "rs_source_stats" (
	"domain" text PRIMARY KEY NOT NULL,
	"weight" real DEFAULT 1 NOT NULL,
	"seen_count" integer DEFAULT 0 NOT NULL,
	"corroborated_count" integer DEFAULT 0 NOT NULL,
	"origin" text
);
--> statement-breakpoint
CREATE TABLE "rs_sources" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source_key" text NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "rs_sources_source_key_unique" UNIQUE("source_key")
);
--> statement-breakpoint
CREATE TABLE "rs_stories" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"outlet_count" integer DEFAULT 0 NOT NULL,
	"prev_outlet_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"corroborated_at" timestamp with time zone,
	CONSTRAINT "rs_stories_status_check" CHECK ("rs_stories"."status" in ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "rs_story_items" (
	"story_id" bigint NOT NULL,
	"item_id" bigint NOT NULL,
	"role" text DEFAULT 'source' NOT NULL,
	CONSTRAINT "rs_story_items_story_id_item_id_pk" PRIMARY KEY("story_id","item_id"),
	CONSTRAINT "rs_story_items_role_check" CHECK ("rs_story_items"."role" in ('source', 'reaction'))
);
--> statement-breakpoint
CREATE TABLE "rs_story_sources" (
	"story_id" bigint NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"title" text,
	"found_via" text NOT NULL,
	"overlap" real,
	CONSTRAINT "rs_story_sources_story_id_url_pk" PRIMARY KEY("story_id","url"),
	CONSTRAINT "rs_story_sources_found_via_check" CHECK ("rs_story_sources"."found_via" in ('pulse', 'gnews', 'rss', 'sonar'))
);
--> statement-breakpoint
CREATE TABLE "rs_story_tickers" (
	"story_id" bigint NOT NULL,
	"symbol" text NOT NULL,
	"via" text NOT NULL,
	CONSTRAINT "rs_story_tickers_story_id_symbol_pk" PRIMARY KEY("story_id","symbol")
);
--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_credential_id_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "credentials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD CONSTRAINT "agent_skills_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD CONSTRAINT "agent_skills_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_default_workspace_id_workspaces_id_fk" FOREIGN KEY ("default_workspace_id") REFERENCES "workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_automation_run_id_automation_runs_id_fk" FOREIGN KEY ("automation_run_id") REFERENCES "automation_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_node_runs" ADD CONSTRAINT "automation_node_runs_automation_run_id_automation_runs_id_fk" FOREIGN KEY ("automation_run_id") REFERENCES "automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_node_runs" ADD CONSTRAINT "automation_node_runs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_node_runs" ADD CONSTRAINT "automation_node_runs_agent_run_id_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_retry_of_automation_runs_id_fk" FOREIGN KEY ("retry_of") REFERENCES "automation_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_card_message_id_messages_id_fk" FOREIGN KEY ("card_message_id") REFERENCES "messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegation_edges" ADD CONSTRAINT "delegation_edges_from_agent_id_agents_id_fk" FOREIGN KEY ("from_agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegation_edges" ADD CONSTRAINT "delegation_edges_to_agent_id_agents_id_fk" FOREIGN KEY ("to_agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_deployments" ADD CONSTRAINT "page_deployments_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_deployments" ADD CONSTRAINT "page_deployments_created_by_run_id_runs_id_fk" FOREIGN KEY ("created_by_run_id") REFERENCES "runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_live_deployment_id_page_deployments_id_fk" FOREIGN KEY ("live_deployment_id") REFERENCES "page_deployments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_parent_run_id_runs_id_fk" FOREIGN KEY ("parent_run_id") REFERENCES "runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_parent_session_id_sessions_id_fk" FOREIGN KEY ("parent_session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_root_session_id_sessions_id_fk" FOREIGN KEY ("root_session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_settings" ADD CONSTRAINT "space_settings_default_agent_id_agents_id_fk" FOREIGN KEY ("default_agent_id") REFERENCES "agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_current_session_id_sessions_id_fk" FOREIGN KEY ("current_session_id") REFERENCES "sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_clone_credential_id_credentials_id_fk" FOREIGN KEY ("clone_credential_id") REFERENCES "credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_push_credential_id_credentials_id_fk" FOREIGN KEY ("push_credential_id") REFERENCES "credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_dossiers" ADD CONSTRAINT "rs_dossiers_story_id_rs_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "rs_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_embeddings" ADD CONSTRAINT "rs_embeddings_item_id_rs_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "rs_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_item_metrics" ADD CONSTRAINT "rs_item_metrics_item_id_rs_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "rs_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_item_metrics" ADD CONSTRAINT "rs_item_metrics_run_id_rs_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "rs_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_items" ADD CONSTRAINT "rs_items_duplicate_of_rs_items_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "rs_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_items" ADD CONSTRAINT "rs_items_source_id_rs_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "rs_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_items" ADD CONSTRAINT "rs_items_first_run_id_rs_runs_id_fk" FOREIGN KEY ("first_run_id") REFERENCES "rs_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_items" ADD CONSTRAINT "rs_items_cluster_id_rs_clusters_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "rs_clusters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_run_sources" ADD CONSTRAINT "rs_run_sources_run_id_rs_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "rs_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_run_sources" ADD CONSTRAINT "rs_run_sources_source_id_rs_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "rs_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_signals" ADD CONSTRAINT "rs_signals_run_id_rs_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "rs_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_signals" ADD CONSTRAINT "rs_signals_cluster_id_rs_clusters_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "rs_clusters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_story_items" ADD CONSTRAINT "rs_story_items_story_id_rs_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "rs_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_story_items" ADD CONSTRAINT "rs_story_items_item_id_rs_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "rs_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rs_story_sources" ADD CONSTRAINT "rs_story_sources_story_id_rs_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "rs_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_credentials_credential_idx" ON "agent_credentials" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "agent_skills_skill_idx" ON "agent_skills" USING btree ("skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_slug_live_uq" ON "agents" USING btree ("slug") WHERE "agents"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "agents_source_uq" ON "agents" USING btree ("source_plugin","source_key") WHERE "agents"."source_plugin" is not null and "agents"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "approvals_status_expires_idx" ON "approvals" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "approvals_run_idx" ON "approvals" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "approvals_automation_run_idx" ON "approvals" USING btree ("automation_run_id");--> statement-breakpoint
CREATE INDEX "audit_log_created_idx" ON "audit_log" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_log_target_idx" ON "audit_log" USING btree ("target","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automation_node_runs_wait_idx" ON "automation_node_runs" USING btree ("wait_kind","wait_ref") WHERE "automation_node_runs"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "automation_node_runs_retry_idx" ON "automation_node_runs" USING btree ("next_attempt_at") WHERE "automation_node_runs"."status" = 'pending' and "automation_node_runs"."next_attempt_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_trigger_uq" ON "automation_runs" USING btree ("automation_id","trigger_key");--> statement-breakpoint
CREATE INDEX "automation_runs_automation_created_idx" ON "automation_runs" USING btree ("automation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automation_runs_active_idx" ON "automation_runs" USING btree ("status") WHERE "automation_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "automations_enabled_idx" ON "automations" USING btree ("enabled") WHERE "automations"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "automations_source_uq" ON "automations" USING btree ("source_plugin","source_key") WHERE "automations"."source_plugin" is not null and "automations"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "credentials_plugin_slot_uq" ON "credentials" USING btree ("plugin_id","slot") WHERE "credentials"."plugin_id" is not null;--> statement-breakpoint
CREATE INDEX "delegation_edges_to_idx" ON "delegation_edges" USING btree ("to_agent_id");--> statement-breakpoint
CREATE INDEX "messages_session_seq_idx" ON "messages" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "messages_thread_seq_idx" ON "messages" USING btree ("thread_id","seq");--> statement-breakpoint
CREATE INDEX "messages_queued_idx" ON "messages" USING btree ("session_id","seq") WHERE "messages"."status" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "page_deployments_page_version_uq" ON "page_deployments" USING btree ("page_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_active_uq" ON "runs" USING btree ("session_id") WHERE "runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "runs_agent_created_idx" ON "runs" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_parent_idx" ON "runs" USING btree ("parent_run_id");--> statement-breakpoint
CREATE INDEX "runs_thread_seq_idx" ON "runs" USING btree ("thread_id","seq");--> statement-breakpoint
CREATE INDEX "runs_session_seq_idx" ON "runs" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "runs_created_idx" ON "runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sessions_activity_idx" ON "sessions" USING btree ("last_activity_at" DESC NULLS LAST) WHERE "sessions"."parent_session_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_thread_segment_uq" ON "sessions" USING btree ("thread_id","segment_index");--> statement-breakpoint
CREATE INDEX "sessions_parent_idx" ON "sessions" USING btree ("parent_session_id");--> statement-breakpoint
CREATE INDEX "sessions_agent_idx" ON "sessions" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_source_uq" ON "skills" USING btree ("source_plugin","source_key") WHERE "skills"."source_plugin" is not null;--> statement-breakpoint
CREATE INDEX "spend_created_idx" ON "spend" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "spend_ref_idx" ON "spend" USING btree ("ref","created_at");--> statement-breakpoint
CREATE INDEX "threads_activity_idx" ON "threads" USING btree ("last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "threads"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "rs_clusters_last_seen_idx" ON "rs_clusters" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "rs_clusters_hnsw" ON "rs_clusters" USING hnsw ("centroid" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "rs_dossiers_created_idx" ON "rs_dossiers" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rs_embeddings_hnsw" ON "rs_embeddings" USING hnsw ("vec" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "rs_items_first_seen_idx" ON "rs_items" USING btree ("first_seen_at");--> statement-breakpoint
CREATE INDEX "rs_items_cluster_idx" ON "rs_items" USING btree ("cluster_id");--> statement-breakpoint
CREATE INDEX "rs_mkt_headlines_published_idx" ON "rs_mkt_headlines" USING btree ("published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rs_mkt_headlines_unscored_idx" ON "rs_mkt_headlines" USING btree ("published_at" DESC NULLS LAST) WHERE "rs_mkt_headlines"."scored_at" is null;--> statement-breakpoint
CREATE INDEX "rs_mkt_headlines_symbols_idx" ON "rs_mkt_headlines" USING gin ("symbols");--> statement-breakpoint
CREATE UNIQUE INDEX "rs_runs_job_slot_ok" ON "rs_runs" USING btree ("job","pulse_slot") WHERE "rs_runs"."status" in ('ok', 'partial') and "rs_runs"."trigger" = 'cron';--> statement-breakpoint
CREATE INDEX "rs_stories_last_seen_idx" ON "rs_stories" USING btree ("last_seen" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rs_story_items_item_idx" ON "rs_story_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "rs_story_sources_domain_idx" ON "rs_story_sources" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "rs_story_tickers_symbol_idx" ON "rs_story_tickers" USING btree ("symbol");