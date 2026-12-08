---
section: Review loop
issues: [226]
---
**A release pull request gets its fixes as a pull request into its head.** When a pull
request's head is the repository's default branch, a protected branch or a version branch
(`v0.5.0`), or GitHub refuses the fix's push as protected, the fix run no longer stops with a
`needs-human` comment: it opens a fix pull request into that head and comments on the reviewed
pull request with the findings and a link to it.
