---
section: Fixes
issues: [556]
---

The command guard now places a path before it judges it: a leading `~`, `$HOME` or `${HOME}` is the run's home and a relative path is from the working folder, so `cat ~/../…` into the run's folder is refused like the full path. A path it cannot place is asked about, or refused when the run works without asking: any other variable or `$(…)`, an unquoted `*`, `?`, `[` or brace, and a relative path in a line that changes folder (`cd`, `pushd`, `git -C`, `env -C`, `--chdir`). A file tool's `~` path is resolved against the run's home, and one with a `$` is refused.
