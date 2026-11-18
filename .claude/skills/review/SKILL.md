---
name: review
description: Use this skill during the Verify phase to review implemented work for correctness, security, edge cases, and acceptance-criteria compliance, and to produce a review verdict. Load when conducting QA or a security audit against a defined spec. For Nebula.
---

# Review — verify before "done"

Nothing passes the Verify phase without a verdict from this skill plus a live
behavior check. You verify against the contract (the acceptance criteria), then
for correctness and security.

## 1. Check the acceptance criteria

The criteria (from Kepler, or the task itself) are the contract. Go through each
one: **met / not met**, with evidence. A criterion you can't evaluate means the
criterion was written wrong — flag it.

## 2. Review for correctness & security

- **Correctness** — logic, edge cases, error/failure paths, boundary conditions,
  concurrency.
- **Security** — injection, authorization gaps, secret handling, unsafe input,
  unsafe deserialization, path traversal. Any security issue is at least **major**.
- **Spec compliance** — does it match Turing's design, or did it drift?
- **Quality** — only where it affects stability or maintainability; don't gold-plate.

## 3. Confirm behavior, don't just read

Run the tests. For user-facing changes, exercise the running thing (`agent-browser` /
live). Reading code is not verification — observing behavior is. State what you ran
and what you saw.

## 4. Write the verdict

`docs/reviews/<slug>.review.md`:

- **Verdict** — approved | changes-required.
- **Acceptance criteria** — each: met/not met + evidence.
- **Findings** — graded **critical / major / minor / note**, each with file:line,
  the problem, and the fix.
- **Verified** — tests run, behavior observed.

## Decisiveness

If it's not correct or not safe, it does not pass. Say so, with the precise reason
and the path back to green. Send fixes back to Ada through Nova — you specify
fixes, you don't implement them. Never lower the bar to unblock a schedule.
