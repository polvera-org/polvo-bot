# More working methods in the Market, and support files for every skill

Status: built, in review in PR #688. Flow: [`market-skills.flow.yaml`](market-skills.flow.yaml).

## Why

A skill is a row in the space database: `name`, `description`, `body` (SKILL.md without its front
matter) and `files` (its `references/`, `scripts/` and `assets/`). Market skills fill `files` on
install and every run writes them beside the SKILL.md it builds
([`packages/acp/src/skills.ts`](../../packages/acp/src/skills.ts) `skillFiles`). A skill made
through the API cannot: `skillInputSchema` and `skillPatchSchema` in
[`packages/shared/src/skills.ts`](../../packages/shared/src/skills.ts) accept only name,
description and body, so anyone who brings a skill with support files has nowhere to put them.
An install seeded that way before the roster's skills were bundled ended up with the support files
copied into the shared knowledge folder (`_shared/skills/<name>/`), where they show in the Folders
tab without their SKILL.md.

Two fixes, plus a one-time cleanup outside this repository:

1. The skills API takes and returns support files.
2. The Market gains the working methods it still lacks, so a new install has them as complete,
   self-contained skills.

## 1. Support files on the skills API

Frozen contract (`packages/shared/src/skills.ts`):

- `skillFileSchema`: `{ path: string, content: string }`.
- `skillInputSchema` (POST `/api/skills`): optional `files`, default `[]`.
- `skillPatchSchema` (PATCH `/api/skills/:id`): optional `files`. Given, it replaces the whole
  set; absent, the set is kept; `[]` clears it. `files` alone is a valid patch.
- Validated on write with the bundle loader's rules (`packages/bundles/src/load.ts`): at most 64
  files and 1 MiB of content in all; each path relative, `/`-separated, every segment made of
  letters, digits, `.`, `-` and `_` and not starting with `.` or `-`; no `..`, no empty segment,
  no backslash or NUL; never `SKILL.md` at the top (compared case-insensitively); no duplicate
  paths; content without NUL. A refused path is a 400 with a message naming it.
- `skillSchema` (every response): `files: { path: string, bytes: number }[]`, paths and UTF-8
  sizes only, never content.

Unchanged: Market install and update already store files; agent change proposals keep leaving
`files` alone (`apps/api/src/change-proposals/handlers/skill.ts`); changing a Market skill's files
marks it edited since install, because `skillContentHash` already hashes them. The skill editor
shows nothing new.

## 2. The Market's skills

The core bundle (`packages/bundles/content/skills/`) has 16 skills. Ten working methods were
bundled on 2026-12-02 (commit `0ee8c219`). This adds the rest that suit any owner, rewritten
generic: no person, company, brand or agent name (agent names differ per install), Polvo's own
terms (`spawn`, `message_child`, the shared folder and its `INDEX.md`), SKILL.md under 150 lines
with depth in `references/` and `scripts/`.

| Skill | Change | Agent (key) |
|---|---|---|
| `core/financial-analysis` | New. Runway, burn, pricing, unit economics, token and infrastructure budgets, NPV and payback, low/base/high scenarios; every figure computed by a bundled script, never in the head | `core/scout` |
| `core/skill-craft` | New. Writing, trimming and auditing a skill; turning a repeated agent mistake into a lasting fix. In Polvo a skill change is proposed to the owner, not written to disk | `core/lead` |
| `core/design-direction` | New. A visual system (DESIGN.md), directing a page or app UI across widths, a 0–10 audit for machine-made look, an HTML mockup before building | `core/pixel` (back in the Market as the designer, with no page tools; Pages stay removed since #620) |
| `core/content-strategy` | New. Goals, audience, pillars, channel roles, series, calendar, a performance review, and briefs another agent can make without asking | `core/quill` |
| `core/update-the-docs` | Widened: also keeps the space's shared knowledge true (verified facts only, `INDEX.md` in step, stale notes pruned, a link and freshness check script) | unchanged |
| `core/comms-craft` | Gains Brazilian Portuguese registers | unchanged |
| `core/house-voice` | Gains a Brazilian Portuguese reference of machine-made tells | unchanged |

Out of scope: media production skills (they need tools the sandbox image does not ship), and
personal thinking tools.

## 3. One-time migration (outside this repository)

An operator script, kept with the install's own deploy tooling, moves such an install over once a
release with section 2 is on it: agents switch from the hand-made copies to the Market skills;
the hand-made skills that stay are rewritten self-contained through the API of section 1; a skill
retired is detached and deleted; then `_shared/skills/` and its section of the shared `INDEX.md`
are removed, only after no skill body in any space still points there. Dry run by default, a
backup before `--apply`.

## Order

The API change and the two bundle steps run in parallel; the migration script is written against
the frozen contract and the new keys. One integrated branch, one step check, an independent
review, fixes in one batch, one rerun, then the pull request into the version branch.
