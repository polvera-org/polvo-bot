---
section: Fixes
issues: [427]
---
**A chat's pull request shows as merged when GitHub deletes its branch on merge.** In a repository
that deletes head branches after a merge, the chat lost its pull request instead of showing it
merged, and a lead was not told it had merged. Polvo now reads a pull request it already tracks
even once its branch is gone.
