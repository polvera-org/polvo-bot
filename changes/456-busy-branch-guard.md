---
section: Review loop
issues: [456]
---

**The review loop keeps its hands off a branch someone else is working on.** It no longer runs a fix or a base sync on a pull request while a fix PR is open into its branch, a run is working on the pull request, or an agent pushed to its head in the last 10 minutes. The pull request gets one comment saying why, edited rather than repeated. A fix that ran while the branch became busy is dropped, with no PR opened in its place. Reviews go on as usual.
