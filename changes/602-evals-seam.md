---
section: Review loop
issues: [602]
---
**Quality results and escaped-defect links are stored as generic evals.** They are read and scored
at `/api/evals/<rubric>/<source>/<subject>`; the pull request address
`/api/quality/prs/<owner>/<repo>/<number>` stays as an alias.
