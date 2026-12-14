CREATE TABLE nav_prefs (
  user_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  section_order TEXT DEFAULT '[]' NOT NULL,
  agent_order TEXT DEFAULT '[]' NOT NULL,
  agent_open TEXT DEFAULT '[]' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT nav_prefs_user_id_space_id_pk PRIMARY KEY (user_id, space_id),
  CONSTRAINT nav_prefs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  CONSTRAINT nav_prefs_space_id_spaces_id_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX nav_prefs_space_idx ON nav_prefs (space_id);
