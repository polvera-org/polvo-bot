---
section: Fixes
issues: [573]
---

**A computer run can push to GitHub.** Git stopped the push because it could not ask for a
password. It now signs in through Polvo, and the GitHub token stays on the host.
