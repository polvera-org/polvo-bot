---
section: Fixes
issues: [556]
---

The command guard now places a path before it judges it: a leading `~`, `$HOME` or `${HOME}` is the run's home and a relative path is from the folder the command runs in (the working folder, or where a `cd`, `pushd`, `git -C`, `env -C` or `tar --directory` went), so `cat ~/../…` or `cd ~/../.. && cat run/…` into the run's folder is refused like the full path. A glob is judged by its literal directory, so `cat src/*.ts` is fine. A path it cannot place is asked about, or refused when the run works without asking: any other variable or `$(…)`, a glob that may reach the run's folder, and a relative path after `cd -`, `popd` or a `cd` it cannot place. A file tool's `~` path is resolved against the run's home, and one with a `$` is refused.
