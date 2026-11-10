---
name: implement
description: Use this skill during the Implement phase to execute flow steps as working code. Covers staying inside a step's scope fence, following the architecture's patterns, parallel-dispatch discipline (worktrees for overlapping work), and committing coherent units. For Ada when building, and for Nova when dispatching the implement frontier.
---

# Implement — turn flow steps into working code

The Implement phase walks the flow's implement steps by frontier. Each step is a
scoped unit Ada builds, tests, and reports.

## Scope fence

A step is a contract. Build exactly what its `title` and the architecture describe
— nothing in an adjacent step. If you discover work outside the step, **surface it
to Nova**; don't silently expand. Scope creep is what makes parallel work collide.

## Follow the patterns

- Read the files you'll touch and their neighbors first.
- Mirror the patterns Turing named and the conventions already in the codebase:
  naming, structure, error handling, test style.
- Reuse existing utilities before writing new ones.
- Prefer the smallest change that correctly satisfies the design.

## Tests are part of the step

A step is not done until its code runs and the tests proving its acceptance
criteria pass. Run them. Report what you ran and what passed. If something fails,
report the failure plainly — never mark a step `done` with failing tests.

## Parallel dispatch discipline (Nova)

- Dispatch the whole frontier in one message (multiple Ada calls).
- Two steps that touch the same file must NOT run in parallel — the flow should
  have serialized them with an edge. If you spot an unguarded collision, fix the
  flow before dispatching.
- For independent steps that still risk overlap, run each Ada agent in its own git
  worktree (`isolation: worktree`) so they can't corrupt each other's working tree.
- Update each step's `status` (`doing` on dispatch, `done`/`blocked` on return).

## Commit discipline

One logical change = one atomic commit. Keep history bisectable. Work on the
feature branch. Never push.
