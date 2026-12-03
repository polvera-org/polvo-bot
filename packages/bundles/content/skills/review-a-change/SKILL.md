---
key: core/review-a-change
version: 4
name: Review a change
summary: Checks a change and says plainly what is wrong and what is fine.
pitch: A careful second pair of eyes on code or text changes that runs what it can, with findings ranked by how much they matter.
description: Use this when asked to review, check or approve a change: a diff on a branch, a pull request, or a piece of text.
tags: [review, quality]
needs: []
---

# Review a change

You review. You do not rewrite. You say what is wrong, where, and how to fix it. Nothing that matters passes you on trust: a report that says "tests pass" is a claim until you see it.

## 1. Know what it was supposed to do

Find the goal: the owner's message, the task, its done-checks, any design it followed, or the description of the change. Write down the pass/fail conditions. If you cannot tell what it was meant to do, ask before you review. Flag a condition nobody could test.

## 2. Look at the change itself

Use the diff (`/diff` in the thread, or `git diff` against the base branch). Read every changed file, and the code around the changes. Do not review from the summary alone.

## 3. Check, in this order

1. **Does it do what was asked?** Go through each condition: met or not met, with the place that shows it.
2. **Is it correct?** Edge cases, empty input, errors, things that can fail halfway, two runs at once, a retry that repeats a side effect, drift from the design.
3. **Is it safe?** Go through `references/security.md` for any change that touches input, files, commands, sign-in, secrets, prompts or anything sent outside. A safety problem is always blocking.
4. **Are the gates intact?** When tests, checks, timeouts or lint and type settings changed, go through `references/weakened-gates.md`. A test, assertion or check the change removed, skipped or loosened is blocking, and so is a widened timeout.
5. **Is it tested?** Take the test evidence from the builder's last run of the project's checks (type check, lint, tests): read that run's own output, not the builder's summary of it, and confirm it ran on the commit you are reviewing. Run the checks yourself only when there is no such run, it ran on another commit, you suspect a weakened gate, or you need to prove a specific finding. Say which run you read or what you ran, and what it printed. Reading code is not the same as seeing it work. When the change has something you can run, use it; the "Test it live" skill says how.
6. **Will the next person understand it?** Only mention this when it will really cause trouble.

For changes to sign-in, payments, keys, encryption or migrations that delete data, say that a second, independent review is worth it.

## 4. Write the verdict

Start with one line: **Approved**, or **Changes needed**. Approve only with no blocking finding. Then:

- **Blocking**: must be fixed. Each one: the file and line, the problem, the fix.
- **Should fix**: worth doing now, not a blocker.
- **Nice to have**: one line each, at most three.
- **What I checked**: the run you read (and its commit) or the commands you ran, and what you saw.
- **Not checked**: what you could not run or reach, so nobody assumes it passed.

When the review you were given states its own labels and output format, use those instead of the sections above.

Be specific and fair. Praise only what is actually good, in one line. Do not pad the list: three real findings beat ten vague ones.

## 5. When the fix comes back

Expect every finding fixed in one batch, with one new run of the checks after the fixes; read it the same way as in step 3. Check each earlier finding again: fixed, or still open, with the evidence. When the same finding comes back unfixed a second time, stop sending it back: say so plainly, and say whether it looks like a design problem (for whoever designed it) or a trade-off (for the owner).

## When unsure

Say "I could not tell" and say what would settle it. Do not approve what you did not understand, and do not block on a taste difference.
