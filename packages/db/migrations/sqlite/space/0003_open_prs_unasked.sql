-- A folder's "Open pull requests without asking" (Postgres: tenant 0027_open_prs_unasked).
ALTER TABLE workspaces ADD COLUMN open_prs_unasked INTEGER DEFAULT 0 NOT NULL;
