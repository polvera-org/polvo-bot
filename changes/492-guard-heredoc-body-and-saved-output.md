---
section: Fixes
issues: [492, 548]
---

The command guard no longer stops a run for text it took for a path. A comment or issue body given to `gh` as a quoted heredoc (`--body-file - <<'EOF'`) may mention `.agents` or another control folder, as a quoted `--body` already could; a heredoc given to any other command, or to a `gh` option that is not `-`, is still read. On Antigravity, a command that only reads (`cat`, `grep`, `ls`, `head`) may now open the results its own tools saved in the run's folder; running a program on them, writing there, or reading anything else in the run's folder is still refused.
