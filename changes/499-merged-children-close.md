---
section: Fixes
issues: [499]
---
**A helper whose pull request is merged closes by itself, and an open one no longer says it needs
you.** Before, a helper whose pull request Polvo had opened stayed "Pull request open" after
GitHub merged it, even through a merge queue, until you ticked it off on the Review page. Now a
merge closes the helper and clears its review item within one check, and a pull request closed
without merging hands the helper back to its lead. An open pull request reads "Waiting for a
merge" in the helpers strip and under way on the Review page, and it is no longer counted in "N
things need you": only a decision of yours is. Any helper row that is not working, and that has
no decision of yours open on it, now has Close, so a stale row cannot get stuck.
