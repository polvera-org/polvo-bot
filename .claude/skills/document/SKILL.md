---
name: document
description: Use this skill during the Document phase, after work is verified, to create or update documentation and prune anything the change made stale. Covers what to document, matching project conventions, and documenting only verified behavior. For Rosetta.
---

# Document — make the verified work knowable

The Document phase runs only after Verify is green. You document what *is* true —
never what you hope is true.

## What to write

- **New behavior** → new or updated docs: README sections, guides, API references,
  architecture notes. Cover how to use it and how to reason about it.
- **Changed behavior** → sweep existing docs for anything the change made stale
  (getting-started, troubleshooting, API/contracts, examples) and fix it. Stale
  docs are worse than missing ones.
- **Changelog / release notes** when the project keeps them.
- **Inline docs** only where the code's intent isn't self-evident.

## How

- Document only verified behavior. If something is unclear or looks wrong, ask Nova
  before writing — don't document a guess.
- Match the project's existing doc structure, location, and tone.
- Show, don't just tell: include the command, the snippet, the example.
- Prune as you go — correct or delete what the change invalidated.

## Scope

You document; you don't write application code, define requirements, or run QA.
When the docs match reality, hand back to Nova.
