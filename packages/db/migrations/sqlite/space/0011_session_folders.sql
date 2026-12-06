-- Workspace composer: a chat segment's own folder pick (Postgres: tenant 0035_session_folders).
-- Every new column is nullable: NULL keeps the behaviour from before (the repository's base
-- branch, and the agent's folders as the extras).

-- The target branch of the segment's main folder. NULL = workspaces.base_branch.
ALTER TABLE sessions ADD COLUMN base_branch TEXT;
-- When the owner picked this segment's folder set. NULL = the extras are the agent's folders.
ALTER TABLE sessions ADD COLUMN folders_picked_at TEXT;
-- The base an extra checkout was cut from. NULL = workspaces.base_branch.
ALTER TABLE session_workspaces ADD COLUMN base_branch TEXT;

-- The picked extra folders of a segment, in order (the intent; session_workspaces holds the
-- checkouts). The main folder is sessions.workspace_id, never a row here.
CREATE TABLE session_folders (
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  base_branch TEXT,
  position INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT session_folders_session_id_workspace_id_pk PRIMARY KEY (session_id, workspace_id),
  CONSTRAINT session_folders_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT session_folders_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX session_folders_workspace_idx ON session_folders (workspace_id);
