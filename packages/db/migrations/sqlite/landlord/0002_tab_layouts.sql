CREATE TABLE tab_layouts (
  user_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  layout TEXT NOT NULL,
  rev INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT tab_layouts_user_id_space_id_pk PRIMARY KEY (user_id, space_id),
  CONSTRAINT tab_layouts_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  CONSTRAINT tab_layouts_space_id_spaces_id_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX tab_layouts_space_idx ON tab_layouts (space_id);
