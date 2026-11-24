-- SQLite space baseline: the Postgres tenant schema as of drizzle/tenant 0024, translated.
-- One file per space (spaces/<schema_name>.db). Ids are TEXT with no default (the app supplies
-- randomUUID()); bigserial ids are INTEGER PRIMARY KEY; timestamps are fixed-width ISO-8601 UTC
-- text with milliseconds; booleans 0/1; jsonb and arrays are JSON text. `REGEXP` is registered
-- by the adapter. Vector columns (rs_clusters.centroid, rs_embeddings.vec) are
-- JSON text (sqlite-vec reads it: vec_distance_cosine); KNN over embeddings uses the vec0 table
-- rs_embeddings_vec the adapter creates when the extension loads (src/sqlite/vec.ts).

-- Postgres `transcript_seq`: one counter shared by messages.seq and runs.seq. Take the next
-- value with `UPDATE transcript_seq SET value = value + 1 RETURNING value`.
CREATE TABLE transcript_seq (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value INTEGER NOT NULL
) STRICT;
INSERT INTO transcript_seq (id, value) VALUES (1, 0);

CREATE TABLE agent_credentials (
  agent_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT agent_credentials_agent_id_credential_id_pk PRIMARY KEY (agent_id, credential_id),
  CONSTRAINT agent_credentials_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  CONSTRAINT agent_credentials_credential_id_credentials_id_fk FOREIGN KEY (credential_id) REFERENCES credentials(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE agent_skills (
  agent_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  "position" INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT agent_skills_agent_id_skill_id_pk PRIMARY KEY (agent_id, skill_id),
  CONSTRAINT agent_skills_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  CONSTRAINT agent_skills_skill_id_skills_id_fk FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE agent_workspaces (
  agent_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  "position" INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT agent_workspaces_agent_id_workspace_id_pk PRIMARY KEY (agent_id, workspace_id),
  CONSTRAINT agent_workspaces_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  CONSTRAINT agent_workspaces_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE agents (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  instructions TEXT DEFAULT '' NOT NULL,
  harness TEXT,
  model TEXT,
  allowed_tools TEXT DEFAULT '[]' NOT NULL,
  avatar_seed TEXT,
  direct_chat INTEGER DEFAULT 1 NOT NULL,
  default_workspace_id TEXT,
  run_cap_microusd INTEGER,
  week_cap_microusd INTEGER,
  source_plugin TEXT,
  source_key TEXT,
  source_version TEXT,
  source_hash TEXT,
  content_hash TEXT,
  deleted_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  paused_at TEXT,
  can_lead INTEGER DEFAULT 0 NOT NULL,
  autonomy INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT agents_caps_check CHECK ((((run_cap_microusd IS NULL) OR (run_cap_microusd >= 0)) AND ((week_cap_microusd IS NULL) OR (week_cap_microusd >= 0)))),
  CONSTRAINT agents_slug_check CHECK ((slug REGEXP '^[a-z0-9][a-z0-9-]{0,62}$')),
  CONSTRAINT agents_pkey PRIMARY KEY (id),
  CONSTRAINT agents_default_workspace_id_workspaces_id_fk FOREIGN KEY (default_workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE approvals (
  id TEXT NOT NULL,
  origin_kind TEXT NOT NULL,
  run_id TEXT,
  tool_call_id TEXT,
  automation_run_id TEXT,
  node_id TEXT,
  session_id TEXT,
  agent_id TEXT,
  tool TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  details TEXT DEFAULT '[]' NOT NULL,
  binding TEXT NOT NULL,
  status TEXT DEFAULT 'pending' NOT NULL,
  decided_by TEXT,
  decided_via TEXT,
  decided_at TEXT,
  consumed_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  origin TEXT,
  CONSTRAINT approvals_consumed_check CHECK (((consumed_at IS NULL) OR (status = 'approved'))),
  CONSTRAINT approvals_decided_check CHECK (((status = 'pending') = (decided_at IS NULL))),
  CONSTRAINT approvals_decided_via_check CHECK (((decided_via IS NULL) OR (decided_via IN ('app', 'channel')))),
  CONSTRAINT approvals_origin_check CHECK (((origin IS NULL) OR (origin IN ('owner', 'channel', 'automation', 'delegation')))),
  CONSTRAINT approvals_origin_kind_check CHECK ((origin_kind IN ('run', 'automation', 'session_action'))),
  CONSTRAINT approvals_status_check CHECK ((status IN ('pending', 'approved', 'denied', 'expired', 'cancelled'))),
  CONSTRAINT approvals_pkey PRIMARY KEY (id),
  CONSTRAINT approvals_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL,
  CONSTRAINT approvals_automation_run_id_automation_runs_id_fk FOREIGN KEY (automation_run_id) REFERENCES automation_runs(id) ON DELETE SET NULL,
  CONSTRAINT approvals_run_id_runs_id_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT approvals_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE audit_log (
  id TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_ref TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT DEFAULT '{}' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT audit_log_actor_kind_check CHECK ((actor_kind IN ('owner', 'automation', 'channel', 'system', 'agent'))),
  CONSTRAINT audit_log_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE automation_node_runs (
  automation_run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  status TEXT DEFAULT 'pending' NOT NULL,
  attempt INTEGER DEFAULT 0 NOT NULL,
  input TEXT,
  output TEXT,
  port TEXT,
  error TEXT,
  error_reason TEXT,
  wait_kind TEXT,
  wait_ref TEXT,
  next_attempt_at TEXT,
  session_id TEXT,
  agent_run_id TEXT,
  cost_microusd INTEGER DEFAULT 0 NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT automation_node_runs_status_check CHECK ((status IN ('pending', 'running', 'waiting', 'succeeded', 'failed', 'skipped'))),
  CONSTRAINT automation_node_runs_wait_check CHECK (((status <> 'waiting') OR ((wait_kind IS NOT NULL) AND (wait_ref IS NOT NULL)))),
  CONSTRAINT automation_node_runs_automation_run_id_node_id_pk PRIMARY KEY (automation_run_id, node_id),
  CONSTRAINT automation_node_runs_agent_run_id_runs_id_fk FOREIGN KEY (agent_run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT automation_node_runs_automation_run_id_automation_runs_id_fk FOREIGN KEY (automation_run_id) REFERENCES automation_runs(id) ON DELETE CASCADE,
  CONSTRAINT automation_node_runs_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE automation_runs (
  id TEXT NOT NULL,
  automation_id TEXT NOT NULL,
  automation_version INTEGER NOT NULL,
  graph TEXT NOT NULL,
  status TEXT DEFAULT 'queued' NOT NULL,
  skip_reason TEXT,
  trigger_type TEXT NOT NULL,
  trigger_key TEXT NOT NULL,
  trigger_payload TEXT DEFAULT '{}' NOT NULL,
  cost_microusd INTEGER DEFAULT 0 NOT NULL,
  retry_of TEXT,
  card_message_id TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  fired_by TEXT,
  routine_updated_by TEXT,
  routine_enabled_by TEXT,
  routine_hash TEXT,
  CONSTRAINT automation_runs_skip_check CHECK ((((status = 'skipped') = (skip_reason IS NOT NULL)) AND ((skip_reason IS NULL) OR (skip_reason IN ('missed', 'overlap', 'budget'))))),
  CONSTRAINT automation_runs_status_check CHECK ((status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'skipped'))),
  CONSTRAINT automation_runs_pkey PRIMARY KEY (id),
  CONSTRAINT automation_runs_automation_id_automations_id_fk FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE,
  CONSTRAINT automation_runs_card_message_id_messages_id_fk FOREIGN KEY (card_message_id) REFERENCES messages(id) ON DELETE SET NULL,
  CONSTRAINT automation_runs_retry_of_automation_runs_id_fk FOREIGN KEY (retry_of) REFERENCES automation_runs(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE automations (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  enabled INTEGER DEFAULT 0 NOT NULL,
  graph TEXT DEFAULT '{"edges": [], "nodes": []}' NOT NULL,
  version INTEGER DEFAULT 1 NOT NULL,
  trigger_type TEXT DEFAULT 'core.manual' NOT NULL,
  requires_plugins TEXT DEFAULT '[]' NOT NULL,
  disabled_reason TEXT,
  daily_cap_microusd INTEGER,
  source_plugin TEXT,
  source_key TEXT,
  source_version TEXT,
  source_hash TEXT,
  content_hash TEXT,
  last_run_at TEXT,
  last_run_status TEXT,
  deleted_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  source_instance TEXT,
  source_params TEXT,
  updated_by TEXT,
  enabled_by TEXT,
  CONSTRAINT automations_last_run_status_check CHECK (((last_run_status IS NULL) OR (last_run_status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'skipped')))),
  CONSTRAINT automations_version_check CHECK ((version > 0)),
  CONSTRAINT automations_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE channel_bindings (
  channel_id TEXT NOT NULL,
  conversation_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  place_id TEXT,
  CONSTRAINT channel_bindings_channel_id_conversation_key_pk PRIMARY KEY (channel_id, conversation_key),
  CONSTRAINT channel_bindings_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE channel_inbound (
  channel_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT channel_inbound_channel_id_external_id_pk PRIMARY KEY (channel_id, external_id)
) STRICT;

CREATE TABLE children (
  id TEXT NOT NULL,
  parent_thread_id TEXT NOT NULL,
  child_thread_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT DEFAULT '' NOT NULL,
  task TEXT NOT NULL,
  state TEXT DEFAULT 'queued' NOT NULL,
  base_sha TEXT,
  grants TEXT NOT NULL,
  spawned_by_run_id TEXT,
  last_run_id TEXT,
  report TEXT,
  reported_at TEXT,
  delivered_at TEXT,
  checks TEXT DEFAULT 'not_run' NOT NULL,
  checks_sha TEXT,
  merged_sha TEXT,
  pr_url TEXT,
  closed_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT children_checks_check CHECK ((checks IN ('passed', 'failed', 'not_run'))),
  CONSTRAINT children_kind_check CHECK ((kind IN ('stacked', 'independent', 'scratch'))),
  CONSTRAINT children_self_check CHECK ((parent_thread_id <> child_thread_id)),
  CONSTRAINT children_state_check CHECK ((state IN ('queued', 'running', 'waiting', 'reported', 'conflicts', 'in_review', 'pr_open', 'merged', 'rejected', 'stopped', 'failed', 'done'))),
  CONSTRAINT children_child_thread_uq UNIQUE (child_thread_id),
  CONSTRAINT children_pkey PRIMARY KEY (id),
  CONSTRAINT children_child_thread_id_threads_id_fk FOREIGN KEY (child_thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT children_parent_thread_id_threads_id_fk FOREIGN KEY (parent_thread_id) REFERENCES threads(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE credentials (
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT DEFAULT 'custom' NOT NULL,
  config TEXT DEFAULT '{}' NOT NULL,
  hints TEXT DEFAULT '{}' NOT NULL,
  notes TEXT DEFAULT '' NOT NULL,
  secret_fields TEXT DEFAULT '[]' NOT NULL,
  allowed_hosts TEXT,
  ciphertext BLOB NOT NULL,
  iv BLOB NOT NULL,
  auth_tag BLOB NOT NULL,
  key_version INTEGER DEFAULT 1 NOT NULL,
  metadata TEXT DEFAULT '{}' NOT NULL,
  plugin_id TEXT,
  slot TEXT,
  last_used_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT credentials_slot_check CHECK (((plugin_id IS NULL) = (slot IS NULL))),
  CONSTRAINT credentials_type_check CHECK ((type IN ('api_key', 'bearer', 'basic', 'token', 'ssh_key', 'key_pair', 'custom'))),
  CONSTRAINT credentials_label_unique UNIQUE (label),
  CONSTRAINT credentials_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE delegation_edges (
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT delegation_edges_self_check CHECK ((from_agent_id <> to_agent_id)),
  CONSTRAINT delegation_edges_from_agent_id_to_agent_id_pk PRIMARY KEY (from_agent_id, to_agent_id),
  CONSTRAINT delegation_edges_from_agent_id_agents_id_fk FOREIGN KEY (from_agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  CONSTRAINT delegation_edges_to_agent_id_agents_id_fk FOREIGN KEY (to_agent_id) REFERENCES agents(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE gh_checks (
  full_name TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  commands_hash TEXT NOT NULL,
  results TEXT NOT NULL,
  ran_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT gh_checks_full_name_head_sha_commands_hash_pk PRIMARY KEY (full_name, head_sha, commands_hash)
) STRICT;

CREATE TABLE gh_daily (
  full_name TEXT NOT NULL,
  day TEXT NOT NULL,
  reviews INTEGER DEFAULT 0 NOT NULL,
  fixes INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT gh_daily_counts_check CHECK (((reviews >= 0) AND (fixes >= 0))),
  CONSTRAINT gh_daily_full_name_day_pk PRIMARY KEY (full_name, day)
) STRICT;

CREATE TABLE gh_identity (
  id INTEGER PRIMARY KEY DEFAULT 1 NOT NULL,
  user_id INTEGER,
  login TEXT,
  avatar_url TEXT,
  token_kind TEXT,
  expires_at TEXT,
  scopes TEXT DEFAULT '[]' NOT NULL,
  status TEXT,
  message TEXT,
  checked_at TEXT,
  CONSTRAINT gh_identity_singleton_check CHECK ((id = 1))
) STRICT;

CREATE TABLE gh_prs (
  full_name TEXT NOT NULL,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  head_ref TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  from_fork INTEGER NOT NULL,
  draft INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author_login TEXT NOT NULL,
  event TEXT NOT NULL,
  first_seen_head_at TEXT NOT NULL,
  head_own INTEGER,
  reviews INTEGER DEFAULT 0 NOT NULL,
  fix_prs INTEGER DEFAULT 0 NOT NULL,
  rerun_sha TEXT,
  closed_at TEXT,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  open_questions INTEGER DEFAULT 0 NOT NULL,
  ready_sha TEXT,
  ci_sha TEXT,
  ci_state TEXT,
  ci_checked_at TEXT,
  ci_next_at TEXT,
  ci_reran_sha TEXT,
  ci_fired_sha TEXT,
  syncs INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT gh_prs_counts_check CHECK (((reviews >= 0) AND (fix_prs >= 0) AND (open_questions >= 0) AND (syncs >= 0))),
  CONSTRAINT gh_prs_full_name_number_pk PRIMARY KEY (full_name, number)
) STRICT;

CREATE TABLE gh_questions (
  id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  review_run_id TEXT NOT NULL,
  finding_index INTEGER NOT NULL,
  thread_id TEXT,
  comment_id INTEGER,
  state TEXT DEFAULT 'asked' NOT NULL,
  answer TEXT,
  answered_by INTEGER,
  asked_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  answered_at TEXT,
  fired_answer_at TEXT,
  CONSTRAINT gh_questions_finding_index_check CHECK ((finding_index >= 0)),
  CONSTRAINT gh_questions_state_check CHECK ((state IN ('asked', 'answered', 'dropped', 'fixed', 'stale'))),
  CONSTRAINT gh_questions_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE gh_repos (
  full_name TEXT NOT NULL,
  paused INTEGER DEFAULT 0 NOT NULL,
  workspace_id TEXT,
  etag TEXT,
  last_poll_at TEXT,
  last_poll_outcome TEXT,
  last_poll_message TEXT,
  last_poll_open_prs INTEGER,
  next_poll_at TEXT,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT gh_repos_outcome_check CHECK (((last_poll_outcome IS NULL) OR (last_poll_outcome IN ('ok', 'not_modified', 'rate_limited', 'error')))),
  CONSTRAINT gh_repos_pkey PRIMARY KEY (full_name)
) STRICT;

CREATE TABLE gh_runs (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  message TEXT,
  source TEXT NOT NULL,
  harness TEXT NOT NULL,
  full_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  pr_title TEXT NOT NULL,
  pr_url TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  from_fork INTEGER NOT NULL,
  minor INTEGER DEFAULT 0 NOT NULL,
  needs_human INTEGER DEFAULT 0 NOT NULL,
  review_url TEXT,
  fix_pr_url TEXT,
  fix_branch TEXT,
  session_id TEXT,
  run_id TEXT,
  approval_id TEXT,
  automation_id TEXT,
  automation_run_id TEXT,
  node_id TEXT,
  review_run_id TEXT,
  findings TEXT,
  cost_usd REAL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  attempts INTEGER DEFAULT 0 NOT NULL,
  checks TEXT,
  delivered TEXT,
  attempts_max INTEGER,
  rounds_max INTEGER,
  CONSTRAINT gh_runs_counts_check CHECK (((minor >= 0) AND (needs_human >= 0) AND (attempts >= 0))),
  CONSTRAINT gh_runs_delivered_check CHECK (((delivered IS NULL) OR (delivered IN ('stacked', 'landed', 'draft')))),
  CONSTRAINT gh_runs_kind_check CHECK ((kind IN ('review', 'fix', 'sync'))),
  CONSTRAINT gh_runs_reason_check CHECK (((reason IS NULL) OR ((state = 'skipped') AND (reason IN ('own_commit', 'fork', 'duplicate', 'stale_head', 'paused', 'daily_cap', 'pr_cap', 'budget', 'draft', 'too_large', 'nothing_to_fix', 'rounds_used', 'sync_cap'))) OR ((state = 'failed') AND (reason IN ('checkout_failed', 'harness_error', 'invalid_output', 'post_failed', 'push_failed', 'token_problem'))) OR ((state = 'escalated') AND (reason IN ('needs_human', 'checks_failed', 'fix_refused', 'checks_baseline_red', 'attempts_used', 'base_conflict'))))),
  CONSTRAINT gh_runs_source_check CHECK ((source IN ('automation', 'tool', 'manual'))),
  CONSTRAINT gh_runs_state_check CHECK ((state IN ('queued', 'running', 'posted', 'fixed', 'escalated', 'skipped', 'failed'))),
  CONSTRAINT gh_runs_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE messages (
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT,
  run_id TEXT,
  seq INTEGER NOT NULL,
  author_kind TEXT NOT NULL,
  author_ref TEXT,
  text TEXT DEFAULT '' NOT NULL,
  attachments TEXT DEFAULT '[]' NOT NULL,
  card TEXT,
  status TEXT DEFAULT 'sent' NOT NULL,
  idempotency_key TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT messages_author_kind_check CHECK ((author_kind IN ('owner', 'automation', 'system', 'channel', 'agent'))),
  CONSTRAINT messages_status_check CHECK ((status IN ('sent', 'queued', 'cancelled'))),
  CONSTRAINT messages_idempotency_uq UNIQUE (idempotency_key),
  CONSTRAINT messages_pkey PRIMARY KEY (id),
  CONSTRAINT messages_run_id_runs_id_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT messages_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT messages_thread_id_threads_id_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE page_deployments (
  id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  status TEXT DEFAULT 'ready' NOT NULL,
  preview_token_hash TEXT,
  preview_expires_at TEXT,
  created_by_run_id TEXT,
  published_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT page_deployments_size_check CHECK (((size_bytes >= 0) AND (file_count >= 0))),
  CONSTRAINT page_deployments_status_check CHECK ((status IN ('ready', 'pruned'))),
  CONSTRAINT page_deployments_version_check CHECK ((version > 0)),
  CONSTRAINT page_deployments_pkey PRIMARY KEY (id),
  CONSTRAINT page_deployments_preview_token_uq UNIQUE (preview_token_hash),
  CONSTRAINT page_deployments_created_by_run_id_runs_id_fk FOREIGN KEY (created_by_run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT page_deployments_page_id_pages_id_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE pages (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT DEFAULT 'draft' NOT NULL,
  live_deployment_id TEXT,
  workspace_id TEXT,
  session_id TEXT,
  target_kind TEXT DEFAULT 'local' NOT NULL,
  published_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT pages_live_check CHECK (((status = 'live') = (live_deployment_id IS NOT NULL))),
  CONSTRAINT pages_name_check CHECK ((name REGEXP '^[a-z][a-z0-9-]{0,30}[a-z0-9]$')),
  CONSTRAINT pages_status_check CHECK ((status IN ('draft', 'live', 'unpublished'))),
  CONSTRAINT pages_target_check CHECK ((target_kind IN ('local', 'domain', 'external'))),
  CONSTRAINT pages_name_unique UNIQUE (name),
  CONSTRAINT pages_pkey PRIMARY KEY (id),
  CONSTRAINT pages_live_deployment_id_page_deployments_id_fk FOREIGN KEY (live_deployment_id) REFERENCES page_deployments(id) ON DELETE RESTRICT,
  CONSTRAINT pages_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT pages_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE permission_rules (
  id TEXT NOT NULL,
  scope TEXT NOT NULL,
  agent_id TEXT,
  workspace_id TEXT,
  tool_name TEXT NOT NULL,
  pattern TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT permission_rules_scope_check CHECK ((scope IN ('agent', 'workspace'))),
  CONSTRAINT permission_rules_target_check CHECK ((((scope = 'agent') AND (agent_id IS NOT NULL)) OR ((scope = 'workspace') AND (workspace_id IS NOT NULL)))),
  CONSTRAINT permission_rules_pkey PRIMARY KEY (id),
  CONSTRAINT permission_rules_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
  CONSTRAINT permission_rules_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE plugin_state (
  plugin_id TEXT NOT NULL,
  enabled INTEGER DEFAULT 0 NOT NULL,
  config TEXT DEFAULT '{}' NOT NULL,
  error TEXT,
  enabled_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  data TEXT DEFAULT '{}' NOT NULL,
  CONSTRAINT plugin_state_pkey PRIMARY KEY (plugin_id)
) STRICT;

CREATE TABLE pr_proposals (
  id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  source_thread_id TEXT NOT NULL,
  session_id TEXT,
  workspace_id TEXT NOT NULL,
  child_id TEXT,
  parent_id TEXT,
  branch TEXT NOT NULL,
  remote_branch TEXT,
  base_kind TEXT DEFAULT 'folder' NOT NULL,
  base_branch TEXT NOT NULL,
  tip_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  pushed_sha TEXT,
  title TEXT NOT NULL,
  body TEXT DEFAULT '' NOT NULL,
  files INTEGER DEFAULT 0 NOT NULL,
  lines INTEGER DEFAULT 0 NOT NULL,
  reasons TEXT DEFAULT '[]' NOT NULL,
  draft INTEGER DEFAULT 0 NOT NULL,
  state TEXT DEFAULT 'proposed' NOT NULL,
  proposed_by TEXT NOT NULL,
  run_id TEXT,
  pr_url TEXT,
  pr_number INTEGER,
  error TEXT,
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  checked_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  text_by TEXT DEFAULT 'agent' NOT NULL,
  CONSTRAINT pr_proposals_base_kind_check CHECK ((base_kind IN ('folder', 'stack'))),
  CONSTRAINT pr_proposals_branch_check CHECK ((branch REGEXP '^agent/[a-z0-9-]+$')),
  CONSTRAINT pr_proposals_counts_check CHECK (((files >= 0) AND (lines >= 0))),
  CONSTRAINT pr_proposals_pr_number_check CHECK (((pr_number IS NULL) OR (pr_number > 0))),
  CONSTRAINT pr_proposals_proposed_by_check CHECK ((proposed_by IN ('agent', 'owner'))),
  CONSTRAINT pr_proposals_remote_branch_check CHECK (((remote_branch IS NULL) OR (remote_branch REGEXP '^(agent|polvo)/'))),
  CONSTRAINT pr_proposals_self_check CHECK (((parent_id IS NULL) OR (parent_id <> id))),
  CONSTRAINT pr_proposals_state_check CHECK ((state IN ('proposed', 'approved', 'publishing', 'open', 'merged', 'closed', 'failed', 'rejected', 'withdrawn', 'blocked'))),
  CONSTRAINT pr_proposals_text_by_check CHECK ((text_by IN ('agent', 'owner'))),
  CONSTRAINT pr_proposals_pkey PRIMARY KEY (id),
  CONSTRAINT pr_proposals_child_id_children_id_fk FOREIGN KEY (child_id) REFERENCES children(id) ON DELETE SET NULL,
  CONSTRAINT pr_proposals_lead_thread_id_threads_id_fk FOREIGN KEY (lead_thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT pr_proposals_parent_id_pr_proposals_id_fk FOREIGN KEY (parent_id) REFERENCES pr_proposals(id) ON DELETE SET NULL,
  CONSTRAINT pr_proposals_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT pr_proposals_source_thread_id_threads_id_fk FOREIGN KEY (source_thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT pr_proposals_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE review_items (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  child_id TEXT NOT NULL,
  reasons TEXT DEFAULT '[]' NOT NULL,
  files INTEGER DEFAULT 0 NOT NULL,
  lines INTEGER DEFAULT 0 NOT NULL,
  child_sha TEXT,
  lead_sha TEXT,
  state TEXT DEFAULT 'open' NOT NULL,
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT review_items_counts_check CHECK (((files >= 0) AND (lines >= 0))),
  CONSTRAINT review_items_kind_check CHECK ((kind IN ('child_merge', 'pull_request'))),
  CONSTRAINT review_items_state_check CHECK ((state IN ('open', 'approved', 'rejected', 'sent_back', 'done'))),
  CONSTRAINT review_items_pkey PRIMARY KEY (id),
  CONSTRAINT review_items_child_id_children_id_fk FOREIGN KEY (child_id) REFERENCES children(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_clusters (
  id INTEGER PRIMARY KEY,
  label TEXT,
  centroid TEXT NOT NULL,
  n_items INTEGER DEFAULT 0 NOT NULL,
  first_seen_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  last_seen_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
) STRICT;

CREATE TABLE rs_dossier_days (
  day TEXT NOT NULL,
  claimed_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT rs_dossier_days_pkey PRIMARY KEY (day)
) STRICT;

CREATE TABLE rs_dossiers (
  story_id INTEGER PRIMARY KEY NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "json" TEXT NOT NULL,
  CONSTRAINT rs_dossiers_story_id_rs_stories_id_fk FOREIGN KEY (story_id) REFERENCES rs_stories(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_embeddings (
  item_id INTEGER PRIMARY KEY NOT NULL,
  model TEXT NOT NULL,
  vec TEXT NOT NULL,
  CONSTRAINT rs_embeddings_item_id_rs_items_id_fk FOREIGN KEY (item_id) REFERENCES rs_items(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_item_metrics (
  item_id INTEGER NOT NULL,
  run_id INTEGER NOT NULL,
  observed_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  shares INTEGER,
  CONSTRAINT rs_item_metrics_item_id_run_id_pk PRIMARY KEY (item_id, run_id),
  CONSTRAINT rs_item_metrics_item_id_rs_items_id_fk FOREIGN KEY (item_id) REFERENCES rs_items(id) ON DELETE CASCADE,
  CONSTRAINT rs_item_metrics_run_id_rs_runs_id_fk FOREIGN KEY (run_id) REFERENCES rs_runs(id)
) STRICT;

CREATE TABLE rs_item_texts (
  url TEXT NOT NULL,
  fetched_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  status TEXT NOT NULL,
  title TEXT,
  byline TEXT,
  published_at TEXT,
  text TEXT,
  chars INTEGER DEFAULT 0 NOT NULL,
  via TEXT,
  CONSTRAINT rs_item_texts_status_check CHECK ((status IN ('ok', 'thin', 'paywall', 'blocked', 'error'))),
  CONSTRAINT rs_item_texts_via_check CHECK (((via IS NULL) OR (via IN ('raw', 'deepapi')))),
  CONSTRAINT rs_item_texts_pkey PRIMARY KEY (url)
) STRICT;

CREATE TABLE rs_items (
  id INTEGER PRIMARY KEY,
  url_canonical TEXT NOT NULL,
  url_hash TEXT NOT NULL,
  platform TEXT NOT NULL,
  title TEXT,
  text TEXT,
  author TEXT,
  published_at TEXT,
  first_seen_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  lang TEXT,
  duplicate_of INTEGER,
  enrichment TEXT,
  enriched_at TEXT,
  raw TEXT,
  source_id INTEGER,
  topic TEXT,
  region TEXT,
  first_run_id INTEGER,
  cluster_id INTEGER,
  brand_fit REAL,
  CONSTRAINT rs_items_url_hash_unique UNIQUE (url_hash),
  CONSTRAINT rs_items_cluster_id_rs_clusters_id_fk FOREIGN KEY (cluster_id) REFERENCES rs_clusters(id),
  CONSTRAINT rs_items_duplicate_of_rs_items_id_fk FOREIGN KEY (duplicate_of) REFERENCES rs_items(id),
  CONSTRAINT rs_items_first_run_id_rs_runs_id_fk FOREIGN KEY (first_run_id) REFERENCES rs_runs(id),
  CONSTRAINT rs_items_source_id_rs_sources_id_fk FOREIGN KEY (source_id) REFERENCES rs_sources(id)
) STRICT;

CREATE TABLE rs_mkt_headlines (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TEXT NOT NULL,
  symbols TEXT DEFAULT '[]' NOT NULL,
  score REAL,
  label TEXT,
  scored_at TEXT,
  CONSTRAINT rs_mkt_headlines_label_check CHECK (((label IS NULL) OR (label IN ('bull', 'bear', 'neutral')))),
  CONSTRAINT rs_mkt_headlines_score_check CHECK (((score IS NULL) OR ((score >= -1) AND (score <= 1)))),
  CONSTRAINT rs_mkt_headlines_url_unique UNIQUE (url)
) STRICT;

CREATE TABLE rs_mkt_quotes (
  symbol TEXT NOT NULL,
  price REAL,
  change_pct REAL,
  currency TEXT,
  market_time TEXT,
  fetched_at TEXT NOT NULL,
  stale INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT rs_mkt_quotes_pkey PRIMARY KEY (symbol)
) STRICT;

CREATE TABLE rs_mkt_series (
  symbol TEXT NOT NULL,
  day TEXT NOT NULL,
  close REAL NOT NULL,
  CONSTRAINT rs_mkt_series_symbol_day_pk PRIMARY KEY (symbol, day)
) STRICT;

CREATE TABLE rs_mkt_watchlist (
  symbol TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  CONSTRAINT rs_mkt_watchlist_kind_check CHECK ((kind IN ('index', 'equity', 'etf', 'fx', 'crypto'))),
  CONSTRAINT rs_mkt_watchlist_pkey PRIMARY KEY (symbol)
) STRICT;

CREATE TABLE rs_run_sources (
  run_id INTEGER NOT NULL,
  source_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  items_seen INTEGER DEFAULT 0 NOT NULL,
  items_new INTEGER DEFAULT 0 NOT NULL,
  duration_ms INTEGER,
  error TEXT,
  CONSTRAINT rs_run_sources_run_id_source_id_pk PRIMARY KEY (run_id, source_id),
  CONSTRAINT rs_run_sources_run_id_rs_runs_id_fk FOREIGN KEY (run_id) REFERENCES rs_runs(id) ON DELETE CASCADE,
  CONSTRAINT rs_run_sources_source_id_rs_sources_id_fk FOREIGN KEY (source_id) REFERENCES rs_sources(id)
) STRICT;

CREATE TABLE rs_runs (
  id INTEGER PRIMARY KEY,
  job TEXT NOT NULL,
  pulse_slot TEXT NOT NULL,
  trigger TEXT NOT NULL,
  started_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  finished_at TEXT,
  status TEXT DEFAULT 'running' NOT NULL,
  summary TEXT DEFAULT '{}' NOT NULL
) STRICT;

CREATE TABLE rs_signals (
  run_id INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  cluster_id INTEGER NOT NULL,
  score REAL NOT NULL,
  components TEXT NOT NULL,
  headline TEXT NOT NULL,
  item_ids TEXT NOT NULL,
  CONSTRAINT rs_signals_run_id_rank_pk PRIMARY KEY (run_id, rank),
  CONSTRAINT rs_signals_cluster_id_rs_clusters_id_fk FOREIGN KEY (cluster_id) REFERENCES rs_clusters(id),
  CONSTRAINT rs_signals_run_id_rs_runs_id_fk FOREIGN KEY (run_id) REFERENCES rs_runs(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_source_stats (
  domain TEXT NOT NULL,
  weight REAL DEFAULT 1 NOT NULL,
  seen_count INTEGER DEFAULT 0 NOT NULL,
  corroborated_count INTEGER DEFAULT 0 NOT NULL,
  origin TEXT,
  CONSTRAINT rs_source_stats_pkey PRIMARY KEY (domain)
) STRICT;

CREATE TABLE rs_sources (
  id INTEGER PRIMARY KEY,
  source_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL,
  last_ok_at TEXT,
  last_error TEXT,
  CONSTRAINT rs_sources_source_key_unique UNIQUE (source_key)
) STRICT;

CREATE TABLE rs_stories (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  first_seen TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  last_seen TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  outlet_count INTEGER DEFAULT 0 NOT NULL,
  prev_outlet_count INTEGER DEFAULT 0 NOT NULL,
  status TEXT DEFAULT 'open' NOT NULL,
  corroborated_at TEXT,
  CONSTRAINT rs_stories_status_check CHECK ((status IN ('open', 'closed')))
) STRICT;

CREATE TABLE rs_story_items (
  story_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  role TEXT DEFAULT 'source' NOT NULL,
  CONSTRAINT rs_story_items_role_check CHECK ((role IN ('source', 'reaction'))),
  CONSTRAINT rs_story_items_story_id_item_id_pk PRIMARY KEY (story_id, item_id),
  CONSTRAINT rs_story_items_item_id_rs_items_id_fk FOREIGN KEY (item_id) REFERENCES rs_items(id) ON DELETE CASCADE,
  CONSTRAINT rs_story_items_story_id_rs_stories_id_fk FOREIGN KEY (story_id) REFERENCES rs_stories(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_story_sources (
  story_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT,
  found_via TEXT NOT NULL,
  overlap REAL,
  CONSTRAINT rs_story_sources_found_via_check CHECK ((found_via IN ('pulse', 'gnews', 'rss', 'sonar'))),
  CONSTRAINT rs_story_sources_story_id_url_pk PRIMARY KEY (story_id, url),
  CONSTRAINT rs_story_sources_story_id_rs_stories_id_fk FOREIGN KEY (story_id) REFERENCES rs_stories(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE rs_story_tickers (
  story_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  via TEXT NOT NULL,
  CONSTRAINT rs_story_tickers_story_id_symbol_pk PRIMARY KEY (story_id, symbol)
) STRICT;

CREATE TABLE run_egress (
  run_id TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  allowed INTEGER NOT NULL,
  reason TEXT,
  connects INTEGER DEFAULT 0 NOT NULL,
  first_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  last_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT run_egress_connects_check CHECK ((connects >= 0)),
  CONSTRAINT run_egress_host_check CHECK ((host = lower(host))),
  CONSTRAINT run_egress_port_check CHECK (((port >= 0) AND (port <= 65535))),
  CONSTRAINT run_egress_reason_check CHECK (((allowed AND (reason IS NULL)) OR ((NOT allowed) AND (reason IS NOT NULL) AND (reason IN ('auth', 'method', 'bad_target', 'port', 'local_name', 'not_allowlisted', 'dns', 'private_address', 'limit', 'connect'))))),
  CONSTRAINT run_egress_run_id_host_port_allowed_pk PRIMARY KEY (run_id, host, port, allowed),
  CONSTRAINT run_egress_run_id_runs_id_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE run_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT run_events_seq_check CHECK ((seq > 0)),
  CONSTRAINT run_events_run_id_seq_pk PRIMARY KEY (run_id, seq),
  CONSTRAINT run_events_run_id_runs_id_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE runs (
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT,
  seq INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  parent_run_id TEXT,
  root_run_id TEXT,
  depth INTEGER DEFAULT 0 NOT NULL,
  status TEXT DEFAULT 'queued' NOT NULL,
  end_reason TEXT,
  error_message TEXT,
  grants TEXT DEFAULT '{"tools": [], "credentials": []}' NOT NULL,
  limits TEXT DEFAULT '{}' NOT NULL,
  permission TEXT,
  turns INTEGER DEFAULT 0 NOT NULL,
  cost_microusd INTEGER DEFAULT 0 NOT NULL,
  tool_cost_microusd INTEGER DEFAULT 0 NOT NULL,
  delegated_cost_microusd INTEGER DEFAULT 0 NOT NULL,
  cost_estimated INTEGER DEFAULT 0 NOT NULL,
  input_tokens INTEGER DEFAULT 0 NOT NULL,
  output_tokens INTEGER DEFAULT 0 NOT NULL,
  last_seq INTEGER DEFAULT 0 NOT NULL,
  report TEXT,
  pid INTEGER,
  idempotency_key TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  harness_command TEXT,
  origin TEXT,
  api_equiv_microusd INTEGER,
  CONSTRAINT runs_cost_check CHECK (((cost_microusd >= 0) AND (tool_cost_microusd >= 0) AND (delegated_cost_microusd >= 0))),
  CONSTRAINT runs_end_reason_check CHECK (((end_reason IS NULL) OR (end_reason IN ('user', 'timeout', 'idle', 'cap', 'turns', 'budget', 'restart', 'shutdown', 'parent', 'error')))),
  CONSTRAINT runs_origin_check CHECK (((origin IS NULL) OR (origin IN ('owner', 'channel', 'automation', 'delegation')))),
  CONSTRAINT runs_status_check CHECK ((status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'capped', 'timed_out'))),
  CONSTRAINT runs_idempotency_uq UNIQUE (idempotency_key),
  CONSTRAINT runs_pkey PRIMARY KEY (id),
  CONSTRAINT runs_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
  CONSTRAINT runs_parent_run_id_runs_id_fk FOREIGN KEY (parent_run_id) REFERENCES runs(id) ON DELETE SET NULL,
  CONSTRAINT runs_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT runs_thread_id_threads_id_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE session_work (
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  remote_branch TEXT,
  remote_sha TEXT,
  tip_sha TEXT,
  unpushed INTEGER DEFAULT 0 NOT NULL,
  pr_number INTEGER,
  pr_url TEXT,
  pr_state TEXT,
  pr_draft INTEGER DEFAULT 0 NOT NULL,
  pr_title TEXT,
  pr_base TEXT,
  checks_state TEXT DEFAULT 'unknown' NOT NULL,
  checks_url TEXT,
  rewritten_at TEXT,
  seen_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT session_work_checks_state_check CHECK ((checks_state IN ('passing', 'failing', 'running', 'none', 'unknown'))),
  CONSTRAINT session_work_pr_number_check CHECK (((pr_number IS NULL) OR (pr_number > 0))),
  CONSTRAINT session_work_pr_state_check CHECK (((pr_state IS NULL) OR (pr_state IN ('open', 'merged', 'closed')))),
  CONSTRAINT session_work_unpushed_check CHECK ((unpushed >= 0)),
  CONSTRAINT session_work_session_id_workspace_id_pk PRIMARY KEY (session_id, workspace_id),
  CONSTRAINT session_work_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT session_work_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE session_workspaces (
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  tip_sha TEXT,
  checkout_path TEXT,
  changes TEXT DEFAULT 'none' NOT NULL,
  pr_url TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT session_workspaces_branch_check CHECK ((branch REGEXP '^agent/[a-z0-9-]+$')),
  CONSTRAINT session_workspaces_changes_check CHECK ((changes IN ('none', 'uncommitted', 'committed', 'pr_open', 'discarded'))),
  CONSTRAINT session_workspaces_session_id_workspace_id_pk PRIMARY KEY (session_id, workspace_id),
  CONSTRAINT session_workspaces_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT session_workspaces_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE sessions (
  id TEXT NOT NULL,
  title TEXT DEFAULT '' NOT NULL,
  kind TEXT DEFAULT 'chat' NOT NULL,
  agent_id TEXT,
  workspace_id TEXT,
  harness TEXT,
  model TEXT,
  picked_by TEXT,
  pick_reason TEXT,
  conversation_id TEXT,
  slug TEXT,
  branch TEXT,
  base_sha TEXT,
  tip_sha TEXT,
  checkout_path TEXT,
  changes TEXT DEFAULT 'none' NOT NULL,
  pr_url TEXT,
  parent_session_id TEXT,
  root_session_id TEXT,
  depth INTEGER DEFAULT 0 NOT NULL,
  origin_kind TEXT DEFAULT 'owner' NOT NULL,
  origin_ref TEXT,
  automation_id TEXT,
  thread_id TEXT,
  segment_index INTEGER,
  started_reason TEXT,
  summary TEXT,
  ended_at TEXT,
  archived_at TEXT,
  last_activity_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT sessions_agent_check CHECK (((kind = 'routine') OR (agent_id IS NOT NULL))),
  CONSTRAINT sessions_branch_check CHECK (((branch IS NULL) OR (branch REGEXP '^agent/[a-z0-9-]+$'))),
  CONSTRAINT sessions_changes_check CHECK ((changes IN ('none', 'uncommitted', 'committed', 'pr_open', 'discarded'))),
  CONSTRAINT sessions_depth_check CHECK ((depth >= 0)),
  CONSTRAINT sessions_kind_check CHECK ((kind IN ('chat', 'routine'))),
  CONSTRAINT sessions_origin_kind_check CHECK ((origin_kind IN ('owner', 'channel', 'automation', 'delegation'))),
  CONSTRAINT sessions_picked_by_check CHECK (((picked_by IS NULL) OR (picked_by IN ('owner', 'router', 'fallback', 'agent_default')))),
  CONSTRAINT sessions_segment_check CHECK ((((thread_id IS NULL) = (segment_index IS NULL)) AND ((thread_id IS NULL) = (started_reason IS NULL)))),
  CONSTRAINT sessions_started_reason_check CHECK (((started_reason IS NULL) OR (started_reason IN ('first', 'new', 'clear', 'compact', 'workspace_changed')))),
  CONSTRAINT sessions_pkey PRIMARY KEY (id),
  CONSTRAINT sessions_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
  CONSTRAINT sessions_automation_id_automations_id_fk FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE SET NULL,
  CONSTRAINT sessions_parent_session_id_sessions_id_fk FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT sessions_root_session_id_sessions_id_fk FOREIGN KEY (root_session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT sessions_thread_id_threads_id_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT sessions_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE skills (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  body TEXT DEFAULT '' NOT NULL,
  files TEXT DEFAULT '[]' NOT NULL,
  source_plugin TEXT,
  source_key TEXT,
  source_version TEXT,
  source_hash TEXT,
  content_hash TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT skills_name_check CHECK ((name REGEXP '^[a-z0-9][a-z0-9-]{0,63}$')),
  CONSTRAINT skills_name_unique UNIQUE (name),
  CONSTRAINT skills_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE space_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 NOT NULL,
  default_agent_id TEXT,
  week_cap_microusd INTEGER DEFAULT 150000000 NOT NULL,
  run_cap_microusd INTEGER DEFAULT 5000000 NOT NULL,
  agent_week_cap_microusd INTEGER DEFAULT 60000000 NOT NULL,
  per_call_cap_microusd INTEGER DEFAULT 500000 NOT NULL,
  automation_daily_cap_microusd INTEGER DEFAULT 30000000 NOT NULL,
  stale_after_days INTEGER DEFAULT 14 NOT NULL,
  chat_approval_minutes INTEGER DEFAULT 15 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  merge_max_lines INTEGER DEFAULT 1000 NOT NULL,
  merge_max_files INTEGER DEFAULT 25 NOT NULL,
  merge_max_conflict_files INTEGER DEFAULT 5 NOT NULL,
  max_children INTEGER DEFAULT 5 NOT NULL,
  CONSTRAINT space_settings_caps_check CHECK (((week_cap_microusd >= 0) AND (run_cap_microusd >= 0) AND (agent_week_cap_microusd >= 0) AND (per_call_cap_microusd >= 0) AND (automation_daily_cap_microusd >= 0))),
  CONSTRAINT space_settings_orchestration_check CHECK (((merge_max_lines >= 0) AND (merge_max_files >= 0) AND (merge_max_conflict_files >= 0) AND (max_children >= 0))),
  CONSTRAINT space_settings_singleton_check CHECK ((id = 1)),
  CONSTRAINT space_settings_default_agent_id_agents_id_fk FOREIGN KEY (default_agent_id) REFERENCES agents(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE spend (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT,
  microusd INTEGER NOT NULL,
  estimated INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  agent_id TEXT,
  CONSTRAINT spend_kind_check CHECK ((kind IN ('router', 'assist', 'node'))),
  CONSTRAINT spend_microusd_check CHECK ((microusd >= 0)),
  CONSTRAINT spend_pkey PRIMARY KEY (id),
  CONSTRAINT spend_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE threads (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  agent_id TEXT,
  automation_id TEXT,
  title TEXT DEFAULT '' NOT NULL,
  last_message_preview TEXT DEFAULT '' NOT NULL,
  last_message_at TEXT,
  last_activity_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  unread_count INTEGER DEFAULT 0 NOT NULL,
  last_read_at TEXT,
  state TEXT DEFAULT 'idle' NOT NULL,
  cleared_before INTEGER,
  current_session_id TEXT,
  segment_count INTEGER DEFAULT 0 NOT NULL,
  archived_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  is_default INTEGER DEFAULT 0 NOT NULL,
  parent_thread_id TEXT,
  origin TEXT DEFAULT 'owner' NOT NULL,
  origin_key TEXT,
  CONSTRAINT threads_child_check CHECK (((origin = 'child') = (parent_thread_id IS NOT NULL))),
  CONSTRAINT threads_default_check CHECK (((NOT is_default) OR ((kind = 'agent') AND (parent_thread_id IS NULL)))),
  CONSTRAINT threads_kind_check CHECK ((kind IN ('agent', 'routine'))),
  CONSTRAINT threads_origin_check CHECK ((origin IN ('owner', 'channel', 'child'))),
  CONSTRAINT threads_origin_key_check CHECK (((origin = 'channel') = (origin_key IS NOT NULL))),
  CONSTRAINT threads_ref_check CHECK ((((kind = 'agent') AND (agent_id IS NOT NULL) AND (automation_id IS NULL)) OR ((kind = 'routine') AND (automation_id IS NOT NULL) AND (agent_id IS NULL)))),
  CONSTRAINT threads_state_check CHECK ((state IN ('idle', 'working', 'compacting', 'waiting', 'error'))),
  CONSTRAINT threads_unread_check CHECK ((unread_count >= 0)),
  CONSTRAINT threads_automation_uq UNIQUE (automation_id),
  CONSTRAINT threads_pkey PRIMARY KEY (id),
  CONSTRAINT threads_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT,
  CONSTRAINT threads_automation_id_automations_id_fk FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE RESTRICT,
  CONSTRAINT threads_current_session_id_sessions_id_fk FOREIGN KEY (current_session_id) REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT threads_parent_thread_id_threads_id_fk FOREIGN KEY (parent_thread_id) REFERENCES threads(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE workspaces (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_path TEXT,
  clone_url TEXT,
  remote_url TEXT,
  base_branch TEXT,
  network TEXT DEFAULT 'off' NOT NULL,
  clone_credential_id TEXT,
  push_credential_id TEXT,
  status TEXT DEFAULT 'cloning' NOT NULL,
  status_detail TEXT,
  archived_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  managed_by_plugin TEXT,
  managed_key TEXT,
  check_command TEXT,
  CONSTRAINT workspaces_network_check CHECK ((network IN ('off', 'on'))),
  CONSTRAINT workspaces_source_check CHECK ((((source_kind = 'path') AND (source_path IS NOT NULL)) OR ((source_kind = 'clone') AND (clone_url IS NOT NULL)))),
  CONSTRAINT workspaces_source_kind_check CHECK ((source_kind IN ('path', 'clone'))),
  CONSTRAINT workspaces_status_check CHECK ((status IN ('cloning', 'ready', 'error'))),
  CONSTRAINT workspaces_pkey PRIMARY KEY (id),
  CONSTRAINT workspaces_clone_credential_id_credentials_id_fk FOREIGN KEY (clone_credential_id) REFERENCES credentials(id) ON DELETE SET NULL,
  CONSTRAINT workspaces_push_credential_id_credentials_id_fk FOREIGN KEY (push_credential_id) REFERENCES credentials(id) ON DELETE SET NULL
) STRICT;

CREATE INDEX agent_credentials_credential_idx ON agent_credentials (credential_id);
CREATE INDEX agent_skills_skill_idx ON agent_skills (skill_id);
CREATE INDEX agent_workspaces_workspace_idx ON agent_workspaces (workspace_id);
CREATE UNIQUE INDEX agents_slug_live_uq ON agents (slug) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX agents_source_uq ON agents (source_plugin, source_key) WHERE ((source_plugin IS NOT NULL) AND (deleted_at IS NULL));
CREATE INDEX approvals_automation_run_idx ON approvals (automation_run_id);
CREATE INDEX approvals_run_idx ON approvals (run_id);
CREATE INDEX approvals_status_expires_idx ON approvals (status, expires_at);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target, created_at DESC);
CREATE INDEX automation_node_runs_retry_idx ON automation_node_runs (next_attempt_at) WHERE ((status = 'pending') AND (next_attempt_at IS NOT NULL));
CREATE INDEX automation_node_runs_wait_idx ON automation_node_runs (wait_kind, wait_ref) WHERE (status = 'waiting');
CREATE INDEX automation_runs_active_idx ON automation_runs (status) WHERE (status IN ('queued', 'running'));
CREATE INDEX automation_runs_automation_created_idx ON automation_runs (automation_id, created_at DESC);
CREATE UNIQUE INDEX automation_runs_trigger_uq ON automation_runs (automation_id, trigger_key);
CREATE INDEX automations_enabled_idx ON automations (enabled) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX automations_source_uq ON automations (source_plugin, source_key, COALESCE(source_instance, '')) WHERE ((source_plugin IS NOT NULL) AND (deleted_at IS NULL));
CREATE INDEX children_parent_idx ON children (parent_thread_id, created_at);
CREATE INDEX children_undelivered_idx ON children (parent_thread_id) WHERE ((reported_at IS NOT NULL) AND (delivered_at IS NULL));
CREATE UNIQUE INDEX credentials_plugin_slot_uq ON credentials (plugin_id, slot) WHERE (plugin_id IS NOT NULL);
CREATE INDEX delegation_edges_to_idx ON delegation_edges (to_agent_id);
CREATE UNIQUE INDEX gh_questions_finding_uq ON gh_questions (review_run_id, finding_index);
CREATE INDEX gh_questions_pr_idx ON gh_questions (full_name, pr_number, state);
CREATE INDEX gh_runs_created_idx ON gh_runs (created_at, id);
CREATE UNIQUE INDEX gh_runs_node_uq ON gh_runs (automation_run_id, node_id, kind) WHERE (automation_run_id IS NOT NULL);
CREATE UNIQUE INDEX gh_runs_once_uq ON gh_runs (automation_id, full_name, pr_number, head_sha, kind) WHERE ((source = 'automation') AND (state NOT IN ('skipped', 'failed')) AND (kind = 'review'));
CREATE INDEX gh_runs_pr_idx ON gh_runs (full_name, pr_number);
CREATE INDEX messages_queued_idx ON messages (session_id, seq) WHERE (status = 'queued');
CREATE INDEX messages_session_seq_idx ON messages (session_id, seq);
CREATE INDEX messages_thread_seq_idx ON messages (thread_id, seq);
CREATE UNIQUE INDEX page_deployments_page_version_uq ON page_deployments (page_id, version);
CREATE INDEX pr_proposals_lead_idx ON pr_proposals (lead_thread_id, created_at);
-- Postgres: UNIQUE NULLS NOT DISTINCT. SQLite treats NULLs as distinct, so map them to ''.
CREATE UNIQUE INDEX permission_rules_uq ON permission_rules (scope, ifnull(agent_id, ''), ifnull(workspace_id, ''), tool_name, pattern);
CREATE UNIQUE INDEX pr_proposals_live_uq ON pr_proposals (source_thread_id, workspace_id) WHERE (state IN ('proposed', 'approved', 'publishing', 'open', 'blocked', 'failed'));
CREATE INDEX pr_proposals_open_idx ON pr_proposals (checked_at) WHERE (state = 'open');
CREATE INDEX pr_proposals_parent_idx ON pr_proposals (parent_id);
CREATE UNIQUE INDEX review_items_live_uq ON review_items (child_id, kind) WHERE (state IN ('open', 'approved'));
CREATE INDEX review_items_state_idx ON review_items (state, created_at);
CREATE INDEX rs_clusters_last_seen_idx ON rs_clusters (last_seen_at);
CREATE INDEX rs_dossiers_created_idx ON rs_dossiers (created_at DESC);
CREATE INDEX rs_items_cluster_idx ON rs_items (cluster_id);
CREATE INDEX rs_items_first_seen_idx ON rs_items (first_seen_at);
CREATE INDEX rs_mkt_headlines_published_idx ON rs_mkt_headlines (published_at DESC);
CREATE INDEX rs_mkt_headlines_unscored_idx ON rs_mkt_headlines (published_at DESC) WHERE (scored_at IS NULL);
CREATE UNIQUE INDEX rs_runs_job_slot_ok ON rs_runs (job, pulse_slot) WHERE ((status IN ('ok', 'partial')) AND (trigger = 'cron'));
CREATE INDEX rs_stories_last_seen_idx ON rs_stories (last_seen DESC);
CREATE INDEX rs_story_items_item_idx ON rs_story_items (item_id);
CREATE INDEX rs_story_sources_domain_idx ON rs_story_sources (domain);
CREATE INDEX rs_story_tickers_symbol_idx ON rs_story_tickers (symbol);
CREATE INDEX run_egress_last_idx ON run_egress (last_at);
CREATE INDEX runs_agent_created_idx ON runs (agent_id, created_at);
CREATE INDEX runs_created_idx ON runs (created_at);
CREATE UNIQUE INDEX runs_one_active_uq ON runs (session_id) WHERE (status IN ('queued', 'running'));
CREATE INDEX runs_parent_idx ON runs (parent_run_id);
CREATE INDEX runs_session_seq_idx ON runs (session_id, seq);
CREATE INDEX runs_thread_seq_idx ON runs (thread_id, seq);
CREATE INDEX session_work_workspace_idx ON session_work (workspace_id);
CREATE INDEX session_workspaces_workspace_idx ON session_workspaces (workspace_id);
CREATE INDEX sessions_activity_idx ON sessions (last_activity_at DESC) WHERE (parent_session_id IS NULL);
CREATE INDEX sessions_agent_idx ON sessions (agent_id);
CREATE INDEX sessions_parent_idx ON sessions (parent_session_id);
CREATE UNIQUE INDEX sessions_thread_segment_uq ON sessions (thread_id, segment_index);
CREATE UNIQUE INDEX skills_source_uq ON skills (source_plugin, source_key) WHERE (source_plugin IS NOT NULL);
CREATE INDEX spend_agent_created_idx ON spend (agent_id, created_at);
CREATE INDEX spend_created_idx ON spend (created_at);
CREATE INDEX spend_ref_idx ON spend (ref, created_at);
CREATE INDEX threads_activity_idx ON threads (last_activity_at DESC, id DESC) WHERE (archived_at IS NULL);
CREATE INDEX threads_agent_activity_idx ON threads (agent_id, last_activity_at DESC, id DESC);
CREATE UNIQUE INDEX threads_default_uq ON threads (agent_id) WHERE is_default;
CREATE UNIQUE INDEX threads_origin_key_uq ON threads (origin_key) WHERE (origin = 'channel');
CREATE INDEX threads_parent_idx ON threads (parent_thread_id);
CREATE UNIQUE INDEX workspaces_managed_uq ON workspaces (managed_by_plugin, managed_key) WHERE (managed_by_plugin IS NOT NULL);
CREATE UNIQUE INDEX workspaces_name_live_uq ON workspaces (name) WHERE (archived_at IS NULL);

-- audit_log is append-only (Postgres: audit_log_append_only trigger + no TRUNCATE).
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

-- The space_settings singleton (Postgres: inserted by migrateTenant).
INSERT INTO space_settings (id) VALUES (1);
