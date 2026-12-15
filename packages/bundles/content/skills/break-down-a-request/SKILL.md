---
key: core/break-down-a-request
version: 6
name: Break down a request
summary: Turns a big or fuzzy request into small steps in a sensible order.
pitch: Takes "I want X" and gives back a short plan, who does each step, what can run at once, and what to do first.
description: Use this when a request is larger than one sitting, mixes several things, needs more than one teammate, or the owner says "help me figure out where to start".
tags: [planning]
needs: []
---

# Break down a request

## 1. Size it first

- **Small** (a typo, a one-file change, a quick question): no plan. Do it, or hand it to one teammate.
- **Clear, several steps** (the goal and its edges are known): read the files or facts involved, then plan. If it needs a structural decision first (shared data shapes, a new boundary), get a design before you cut steps.
- **Fuzzy** (unclear scope, a solution mixed into the problem, two plausible readings): pin down what done means before you plan.

## 2. Say the goal back

One or two sentences: what will be true when this is done, and why it matters. If you cannot say it and a teammate can pin down "done" (the "Define done" skill), ask them; otherwise ask the owner one question. Ask at most three questions in total, and only about things that would change the plan.

## 3. Cut it into steps

- Each step is something one agent can finish in one go and the owner can check. "Research three competitors" is a step. "Do the marketing" is not.
- Name the result of each step: a file, a page, a list, a decision.
- **Steps run at the same time unless one needs another.** Add a "waits for" only when a step needs another's result, or both would edit the same file. Two steps on one file: merge them, or put one after the other.
- Checking comes after building: a review step waits for the build steps it checks. Docs wait for the review to pass; never document work nobody checked.
- Aim for 3 to 8 steps. If you have more, group them into stages.

For code work, each step is one reviewable change in one folder, with its done-checks, and two steps that run at the same time never touch the same files. Build steps run only their own narrow tests. Once they are joined on one branch, the project's checks (type check, lint, tests for what changed) run once; every failure is fixed in one batch, then the checks run once more, and the review reads that last run.

## 4. Match steps to teammates

Say which teammate should do each step and why, in a few words. If nobody on the team fits, say what kind of teammate the owner should add. Never give a step to an agent whose job does not cover it.

## 5. Flag what could go wrong

List up to three risks or unknowns: something that costs money, something that sends a message to other people, something that cannot be undone. Say which step each belongs to.

## 6. Hand it over

Format:

> **Goal:** one sentence
> **Steps:** numbered, each with its result, who does it, and what it waits for
> **Start with:** the steps that wait for nothing, and why
> **Needs your decision:** questions only the owner can answer

For a plan that will run over several turns, keep it as a list with a status per step; `references/plan-format.md` has the shape. Save it to the repository's plans folder if it has one, else to your memory, and update it as steps finish. Before you hand it back, check it with `scripts/check-plan.mjs` when you can run commands: `node scripts/check-plan.mjs <plan-file>` fails on a step number used twice, a "waits for" that names no step, a loop or an unknown status, and prints the steps that can start now. Fix every error first.

Then wait. Only an agent that runs plans starts the steps, and only after a go: the owner says go, or the request already said to execute. A planner hands the plan back and stops.

## 7. Running the plan (when you lead)

1. **Pause first** if a step costs more than the owner expected, would go past a cap, sends or publishes something, pushes, merges or deploys, or cannot be undone. Otherwise start without asking again.
2. **Start every step that waits for nothing.** `spawn` each one, a short ask too: separate pieces run side by side, each in its own copy, and `message_child` steers a child while it works. Brief each one as if it knows nothing: goal, facts, file paths, limits, how to check it is done.
3. **Read each report as a claim.** Check it against the step's done-checks before you mark it done. Then start what was waiting on it.
4. **A review sends a step back:** pass all the exact findings at once to whoever built it, to fix in one batch with one run of the checks after. Send the same point back at most twice; then stop and take it to whoever designed it (if the design is wrong) or to the owner (if it is a trade-off).
5. **When it is finished, or the owner must decide something,** catch them up in a few lines (the "Catch me up" skill, if you have it).

## When unsure

Choose the smaller plan. A plan that is easy to change is better than a perfect one nobody reads.
