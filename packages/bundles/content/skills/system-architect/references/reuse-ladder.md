# The reuse ladder

Do not write new infrastructure until you have climbed these rungs in order and written down why each lower rung does not fit.

## 1. This repository

- Search for helpers, parsers, validators, clients, components and test fixtures that already do the job or most of it.
- Check whether extending or combining an existing module solves it with less surface than a new module beside it.

## 2. The language and the platform

- The standard library often covers it with no dependency: JSON, paths, temporary files, argument parsing, a test runner, SQLite, the browser's own APIs.
- Prefer guarantees the platform already gives over logic you write: a database unique constraint over a check-then-insert, an atomic file rename over a lock file, a separate process over shared state.

## 3. A proven, boring tool

- When the first two rungs really fall short, prefer a well-maintained, widely used library that fits the project's runtime and is already a dependency if possible.
- Refuse a niche dependency for a small helper. Thirty lines of plain code beat a tree of transitive packages.

## 4. Custom code, last

Say in the design:

- which need the rungs above could not meet;
- how the new code stays small, tested and easy to delete later.
