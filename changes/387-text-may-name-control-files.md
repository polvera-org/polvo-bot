---
section: Fixes
issues: [387]
---
**A command whose text only mentions a control file is no longer refused.** On Claude Code and
the other ACP agents, `gh pr comment --body "…"` or `git commit -m "…"` whose text named
Claude's settings folder stopped the agent with a bare "User refused permission to run tool";
now it is asked, or allowed when the agent works without asking, like any other command. That
includes Claude Code's own form for a commit message or a pull request body,
`-m "$(cat <<'EOF' … EOF )"`, and `git commit -am "…"`. Only the body, title, subject or notes
of `gh pr comment`, `create`, `edit`, `review` and `merge`, `gh issue comment`, `create` and
`edit`, `gh release create` and `edit`, `gh api --raw-field` and `git commit`'s message count as text;
a `gh` alias or extension does not. Every other word of the command is still read, a value
attached to a short option (`-o'.claude/x'`) included, so writing, moving or deleting a control
file stays refused, and a body with any other `$(…)` or a backquote still refuses.
