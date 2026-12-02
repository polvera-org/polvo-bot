-- The memory commit a run made (agent memory design, phase 2): its sha, the agent folder it is
-- read in, how many files of that folder it changed, and the commit that undid it (Postgres:
-- tenant 0029_run_memory).
ALTER TABLE runs ADD COLUMN memory_sha TEXT;
ALTER TABLE runs ADD COLUMN memory_dir TEXT;
ALTER TABLE runs ADD COLUMN memory_files INTEGER;
ALTER TABLE runs ADD COLUMN memory_undo_sha TEXT;
