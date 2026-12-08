---
section: Review loop
issues: [414]
---
**A release pull request whose base moved gets a merge pull request into its head.** When the
head is the default, a protected or a version branch, the base sync no longer stops with "Base
not merged" and `needs-human`: it opens one pull request merging the base into the head (or moves
the one already open forward), links it with one comment, and never merges it. A conflict gets
one comment naming it and no pull request.
