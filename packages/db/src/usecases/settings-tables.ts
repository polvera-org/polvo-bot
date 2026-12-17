/**
 * Every table of the landlord and of a space, classified for the settings export (./settings.ts):
 * exported, or excluded with the reason. A table that is neither fails the export and
 * test/settings.test.ts. `exported` lists are in insert order (a row's references come first).
 * `reset`: columns that are a cache of the source instance and import as null.
 */
export const SETTINGS_TABLES = {
  landlord: {
    exported: [
      "user",
      "account", // BetterAuth sign-in rows, password hashes included: login keeps working
      "spaces",
      "space_members",
      "nav_prefs", // per user and space: section order, agent order, dropdowns
      "bootstrap", // who claimed the instance at first run
      "push_prefs",
      "push_subscriptions", // valid while the VAPID keys stay the same
    ],
    excluded: {
      session: "sign-in sessions: everyone signs in again",
      verification: "short-lived BetterAuth tokens",
      invitations: "pending invitations expire; send them again",
      tab_layouts: "open tabs and panes: working state, and its chats do not exist on another install",
    },
  },
  space: {
    exported: [
      "credentials",
      "workspaces",
      "agents",
      "skills",
      "agent_credentials",
      "agent_skills",
      "agent_workspaces",
      "delegation_edges",
      "permission_rules",
      "space_settings",
      "automations", // definitions, triggers and schedules; not their runs
      "plugin_state", // plugin installs, config and data
      "gh_repos", // watched repositories (poll cache reset)
      "rs_mkt_watchlist", // the research plugin's market watchlist
    ],
    excluded: {
      threads: "conversation",
      sessions: "conversation",
      messages: "conversation",
      attachments: "conversation (files delivered to a chat; their bytes are not exported)",
      session_workspaces: "conversation (sandbox state)",
      session_folders: "conversation (a chat's folder pick)",
      session_work: "conversation (work in progress)",
      channel_bindings: "conversation routing; a channel binds again on its next message",
      channel_inbound: "inbound message de-duplication",
      children: "orchestration history",
      runs: "run history",
      run_events: "run transcripts",
      run_egress: "run history",
      transcript_seq: "run transcript counter (SQLite)",
      approvals: "run history",
      spend: "run history",
      automation_runs: "run history",
      automation_node_runs: "run history",
      audit_log: "audit history",
      eval_results: "work history",
      eval_defect_links: "work history",
      change_proposals: "work history",
      agent_prompt_versions: "history of each agent's prompt (the current prompt is exported with the agent)",
      review_items: "work history",
      review_decisions: "decision history (the Review page's log)",
      gh_identity: "cache: read again from the GitHub token",
      gh_prs: "GitHub state, polled again",
      gh_checks: "GitHub state, polled again",
      gh_runs: "GitHub loop history",
      gh_questions: "GitHub loop history",
      gh_daily: "GitHub loop counters",
      rs_sources: "research corpus (sources refresh from the plugin config)",
      rs_runs: "research corpus",
      rs_run_sources: "research corpus",
      rs_items: "research corpus",
      rs_item_texts: "research corpus",
      rs_item_metrics: "research corpus",
      rs_embeddings: "research embeddings",
      rs_clusters: "research corpus",
      rs_signals: "research corpus",
      rs_stories: "research corpus",
      rs_story_items: "research corpus",
      rs_story_sources: "research corpus",
      rs_story_tickers: "research corpus",
      rs_dossiers: "research corpus",
      rs_dossier_days: "research corpus",
      rs_source_stats: "research corpus",
      rs_mkt_quotes: "market cache",
      rs_mkt_series: "market cache",
      rs_mkt_headlines: "market cache",
    },
  },
  reset: {
    gh_repos: [
      "etag",
      "last_poll_at",
      "last_poll_outcome",
      "last_poll_message",
      "last_poll_open_prs",
      "next_poll_at",
    ],
  } as Record<string, readonly string[]>,
} as const;

/** Bookkeeping no export reads: migration history, SQLite's own tables, sqlite-vec's tables. */
export const INTERNAL_TABLE = /^(__drizzle_migrations|sqlite_\w+|rs_\w+_vec(_\w+)?)$/;
