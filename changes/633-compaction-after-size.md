---
section: Fixes
issues: [633]
---
**A compaction's size after is the size after.** When a harness compacted its conversation
without saying how big it came out, the divider could show the size from before the compaction as
the size after. It now waits for the harness's first report after the compaction.
