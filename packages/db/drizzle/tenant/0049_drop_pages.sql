-- Pages are gone (#620): the page tables are dropped with their rows, no export.
-- (SQLite: space 0025_drop_pages.) The two tables reference each other, so one statement drops both.
DROP TABLE IF EXISTS page_deployments, pages;
