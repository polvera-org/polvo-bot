---
section: Fixes
issues: [387]
---
**A command whose text only mentions a control file is no longer refused.** On Claude Code and
the other ACP agents, `gh pr comment --body "…"` or `git commit -m "…"` whose text named
Claude's settings folder stopped the agent with a bare "User refused permission to run tool";
now it is asked, or allowed when the agent works without asking, like any other command. Only
the text of `gh`'s `--body`, `--title` and `--notes` (and `gh api --raw-field`) and of
`git commit -m` counts as text; every other word of the command is still read, so writing,
moving or deleting a control file stays refused, and a body with `$(…)` or a backquote still
refuses.
