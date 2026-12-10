---
section: Work loop
issues: [530]
---

A lead can start an independent child for one open pull request (`spawn` with `pr` and `base: "branch"`). On a computer run that child may push fast-forward commits to the pull request's `polvo/*` branch and to its own branch, and to no other branch. It rebases onto the branch when it moved. The pre-push hook refuses a force push, a push to a closed pull request's branch and a merge commit (it says to rebase instead), so fixes no longer need a second, stacked pull request.
