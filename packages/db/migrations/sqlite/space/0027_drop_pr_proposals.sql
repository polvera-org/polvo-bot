-- Pull request proposals are gone (#651): the table is dropped with its rows, indexes and
-- constraints, no export. A proposal still open at the upgrade is dropped too; a pull request it
-- already opened on GitHub stays open, and is the owner's to review and merge there.
-- (Postgres: tenant 0051_drop_pr_proposals.) Foreign keys are off while a migration runs, so its
-- self-reference (parent_id) does not matter.
DROP TABLE IF EXISTS pr_proposals;
