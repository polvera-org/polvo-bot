-- Production-branch protection (Postgres: tenant 0042_protect_production). On unless the owner turns it off.
ALTER TABLE space_settings ADD COLUMN protect_production INTEGER NOT NULL DEFAULT 1;
