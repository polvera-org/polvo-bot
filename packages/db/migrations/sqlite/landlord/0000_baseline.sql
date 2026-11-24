-- SQLite landlord baseline: the Postgres landlord schema as of drizzle/landlord 0001, translated.
-- Ids are TEXT with no default (the app supplies randomUUID()), timestamps are fixed-width
-- ISO-8601 UTC text with milliseconds, booleans 0/1. `REGEXP` is registered by the adapter.
-- Applied by src/sqlite/migrate.ts; PRAGMA user_version records the last file applied.

CREATE TABLE account (
  id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at TEXT,
  refresh_token_expires_at TEXT,
  scope TEXT,
  password TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT account_pkey PRIMARY KEY (id),
  CONSTRAINT account_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE bootstrap (
  id INTEGER PRIMARY KEY DEFAULT 1 NOT NULL,
  user_email TEXT NOT NULL,
  owner_user_id TEXT,
  claimed_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT bootstrap_singleton_check CHECK ((id = 1)),
  CONSTRAINT bootstrap_owner_user_id_user_id_fk FOREIGN KEY (owner_user_id) REFERENCES "user"(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE invitations (
  id TEXT NOT NULL,
  email TEXT NOT NULL,
  space_id TEXT NOT NULL,
  role TEXT DEFAULT 'member' NOT NULL,
  token_hash TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT invitations_role_check CHECK ((role IN ('owner', 'member'))),
  CONSTRAINT invitations_pkey PRIMARY KEY (id),
  CONSTRAINT invitations_token_hash_unique UNIQUE (token_hash),
  CONSTRAINT invitations_invited_by_user_id_fk FOREIGN KEY (invited_by) REFERENCES "user"(id),
  CONSTRAINT invitations_space_id_spaces_id_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE push_prefs (
  user_id TEXT NOT NULL,
  approvals INTEGER DEFAULT 1 NOT NULL,
  runs INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT push_prefs_pkey PRIMARY KEY (user_id),
  CONSTRAINT push_prefs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE push_subscriptions (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT NOT NULL,
  last_sent_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT push_subscriptions_endpoint_unique UNIQUE (endpoint),
  CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT push_subscriptions_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE session (
  id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  user_id TEXT NOT NULL,
  CONSTRAINT session_pkey PRIMARY KEY (id),
  CONSTRAINT session_token_unique UNIQUE (token),
  CONSTRAINT session_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE space_members (
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT space_members_role_check CHECK ((role IN ('owner', 'member'))),
  CONSTRAINT space_members_space_id_user_id_pk PRIMARY KEY (space_id, user_id),
  CONSTRAINT space_members_space_id_spaces_id_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE,
  CONSTRAINT space_members_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE spaces (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  schema_name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  timezone TEXT DEFAULT 'America/Sao_Paulo' NOT NULL,
  harness_uid INTEGER,
  harness_gid INTEGER,
  archived_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT spaces_schema_name_check CHECK ((schema_name REGEXP '^space_[0-9a-f]{32}$')),
  CONSTRAINT spaces_slug_check CHECK ((slug REGEXP '^[a-z0-9][a-z0-9-]{0,62}$')),
  CONSTRAINT spaces_harness_gid_unique UNIQUE (harness_gid),
  CONSTRAINT spaces_harness_uid_unique UNIQUE (harness_uid),
  CONSTRAINT spaces_pkey PRIMARY KEY (id),
  CONSTRAINT spaces_schema_name_unique UNIQUE (schema_name),
  CONSTRAINT spaces_slug_unique UNIQUE (slug),
  CONSTRAINT spaces_owner_user_id_user_id_fk FOREIGN KEY (owner_user_id) REFERENCES "user"(id)
) STRICT;

CREATE TABLE "user" (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  email_verified INTEGER DEFAULT 0 NOT NULL,
  image TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT user_email_unique UNIQUE (email),
  CONSTRAINT user_pkey PRIMARY KEY (id)
) STRICT;

CREATE TABLE verification (
  id TEXT NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT verification_pkey PRIMARY KEY (id)
) STRICT;

CREATE INDEX invitations_space_idx ON invitations (space_id);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);
CREATE INDEX space_members_user_idx ON space_members (user_id);
