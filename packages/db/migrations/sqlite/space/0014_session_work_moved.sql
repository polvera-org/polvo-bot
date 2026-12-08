-- The work watcher's rows left on an ended segment by a folder move from before the rows moved with
-- their folder (#344). Nothing reads such a row again, and the segment that has the folder now has
-- no row for it, so its pull request is neither read nor counted. Each moves to the nearest later
-- segment of its thread that has the folder as an extra one, when that segment has no row for the
-- folder and no other row of the folder sits between the two (the newest one left behind moves).
-- One statement: test/work-status.test.ts runs it on rows left behind the old way
-- (Postgres: tenant 0038_session_work_moved).
UPDATE session_work SET
  session_id = (
    SELECT t.id FROM session_workspaces fw
      JOIN sessions t ON t.id = fw.session_id
      JOIN sessions o ON o.id = session_work.session_id
    WHERE fw.workspace_id = session_work.workspace_id
      AND t.thread_id = o.thread_id AND t.segment_index > o.segment_index
    ORDER BY t.segment_index LIMIT 1),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (
    SELECT 1 FROM sessions fs WHERE fs.id = session_work.session_id
      AND fs.workspace_id = session_work.workspace_id AND fs.branch IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM session_workspaces kw WHERE kw.session_id = session_work.session_id
      AND kw.workspace_id = session_work.workspace_id)
  AND EXISTS (
    SELECT 1 FROM session_workspaces fw
      JOIN sessions t ON t.id = fw.session_id
      JOIN sessions o ON o.id = session_work.session_id
    WHERE fw.workspace_id = session_work.workspace_id
      AND t.thread_id = o.thread_id AND t.segment_index > o.segment_index
      AND NOT EXISTS (
        SELECT 1 FROM session_workspaces nw JOIN sessions n ON n.id = nw.session_id
        WHERE nw.workspace_id = fw.workspace_id AND n.thread_id = o.thread_id
          AND n.segment_index > o.segment_index AND n.segment_index < t.segment_index)
      AND NOT EXISTS (
        SELECT 1 FROM session_work l JOIN sessions ls ON ls.id = l.session_id
        WHERE l.workspace_id = fw.workspace_id AND ls.thread_id = o.thread_id
          AND ls.segment_index > o.segment_index AND ls.segment_index <= t.segment_index));
