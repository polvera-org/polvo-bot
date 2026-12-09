---
section: Chat
issues: [222]
---
**A chat's branch no longer shows commits "not pushed" that its base already has.** The count
compared the branch with the head of an earlier pull request the checkout still tracked, so a
branch synced to its base could read "132 commits not pushed". Commits now count as not pushed
only when neither the branch on GitHub nor the base branch has them.
