# Plan format

A plan that runs over several turns is a plain list. The list is the state: update it when a step starts, finishes or gets stuck, and the next step is always readable from it.

## Shape

```text
Plan: <short name>
Goal: <one sentence: what is true when this is done>
Updated: <YYYY-MM-DD>

1. <step title>
   who: <teammate or role>
   result: <file, page, list or decision>
   waits for: none
   status: todo
2. <step title>
   who: <teammate or role>
   result: <...>
   waits for: none
   status: doing
3. Review steps 1 and 2
   who: <the reviewer>
   result: verdict with findings
   waits for: 1, 2
   status: todo
4. Update the docs
   who: <the docs keeper>
   result: changed docs
   waits for: 3
   status: todo

Needs your decision:
- <question only the owner can answer>
```

Status is one of `todo`, `doing`, `done`, `stuck`, with an optional short note in brackets (`done (merged)`). A stuck step says why on the next line. "Waits for" lists step numbers: `1, 2`, `1 and 2` or `steps 1 and 2`, or `none`.

The plan starts at its `Plan:` line (when that line is in a fenced block, the plan ends with the block); numbered lines above it and in other fenced code blocks are not steps, so the plan can sit in a longer notes file.

## Reading what can start

A step can start when its status is `todo` and every step it waits for is `done`. In the example: steps 1 and 2 start together; 3 waits for both; 4 waits for 3.

## Checking the plan before you run it

`node scripts/check-plan.mjs <plan-file>` checks the first two points and the statuses, and lists what can start; the rest is yours to read.

- Every step number named under "waits for" exists.
- No loop: following "waits for" from any step never comes back to it.
- No two steps that can run at the same time edit the same file.
- Every step that changes something is checked by a later step, and nothing is documented before that check.
- Code steps are checked together: one run of the project's checks once they are joined, not one per step.
