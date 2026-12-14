-- Pages are gone (#620): the page tables are dropped with their rows, no export.
-- (Postgres: tenant 0049_drop_pages.) Foreign keys are off while a migration runs, so the order
-- of the two tables, which reference each other, does not matter.
DROP TABLE IF EXISTS page_deployments;
DROP TABLE IF EXISTS pages;
