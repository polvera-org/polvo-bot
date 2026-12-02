# Why the code is like this, and how it really works

Two questions people mix up: **why** a system ended up this way (the history and the constraints), and **how** it behaves today (the path the code really takes). Answer the one you were asked, and say which.

## Why: the history

1. Find the symbols, settings or schema that define the behaviour.
2. Read their history:
   - `git log -S "<symbol>" --oneline` finds the commits that added or removed it.
   - `git log -L <start>,<end>:<file>` follows a block of lines through time.
   - `git show <commit> --stat` and the full message; any design notes or docs it links.
3. Sort what you find: constraints that still hold, and workarounds that have expired (an old library bug, a finished migration, a removed API).
4. Keep what a commit message claims apart from what its diff actually changed.

## How: the real path

1. Start where it really starts: a command, a route, a webhook, a scheduled job, a click.
2. Follow the actual calls forward: what is read and written, what goes outside, retries, error handling. Never guess from file names or comments.
3. Note the file and line at each boundary: input checked, logic, saved, side effects.
4. Point out every place where a doc or a comment says something the code does not do.

## Answer shape

- **Summary:** two or three sentences: what it does now, and why it is like that.
- **Evidence:** an ordered list of file and line references and commits.
- **Rules to keep:** what any future change must preserve, or can now safely drop.
- **Unknown:** settings, flags or outside services you could not see from the repository.
