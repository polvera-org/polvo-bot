---
section: Fixes
issues: [542, 541, 459]
---
**A fix the review loop skipped is tried again by itself, and old cards leave the Review page.**
A findings fix held back for a busy branch or the daily limit now starts on the next poll after
the wait or the day ends, with no new commit, and the waiting comment says when the wait is over.
A merged or closed pull request no longer stays "In progress", pull requests that were stuck are
cleaned up once, and a finding only a person can decide is a "Needs your decision" entry.
