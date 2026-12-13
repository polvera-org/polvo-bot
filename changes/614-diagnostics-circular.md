---
section: Fixes
issues: [614]
---
**Agent diagnostics no longer show a repeated value as "[circular]".** A timestamp or object that
appeared twice in a diagnostics result came back as "[circular]", so the cursor from
`diagnostics_runs` could not fetch the next page. Only a value that contains itself is marked now.
