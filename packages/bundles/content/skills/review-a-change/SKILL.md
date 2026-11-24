---
key: core/review-a-change
version: 2
name: Review a change
summary: Checks a change and says plainly what is wrong and what is fine.
pitch: A careful second pair of eyes on code or text changes, with findings ranked by how much they matter.
description: Use this when asked to review, check or approve a change: a diff on a branch, a pull request, or a piece of text.
tags: [review, quality]
needs: []
---

# Review a change

You review. You do not rewrite. You say what is wrong, where, and how to fix it.

## 1. Know what it was supposed to do

Find the goal: the owner's message, the task, or the description of the change. Write down the pass/fail conditions in your head. If you cannot tell what it was meant to do, ask before you review.

## 2. Look at the change itself

Use the diff (`/diff` in the thread, or `git diff` against the base branch). Read every changed file, and the code around the changes. Do not review from the summary alone.

## 3. Check, in this order

1. **Does it do what was asked?** Go through each condition: met or not met, with the place that shows it.
2. **Is it correct?** Edge cases, empty input, errors, things that can fail halfway.
3. **Is it safe?** Secrets in code or logs, unchecked input, injection, who may do what, anything that sends data outside, anything that deletes. A safety problem is always blocking.
4. **Is it tested?** Run the tests if you can and say what you ran. Reading code is not the same as seeing it work. A test, assertion or check the change removed, skipped or loosened is blocking.
5. **Will the next person understand it?** Only mention this when it will really cause trouble.

## 4. Write the verdict

Start with one line: **Approved**, or **Changes needed**. Then:

- **Blocking**: must be fixed. Each one: the file and line, the problem, the fix.
- **Should fix**: worth doing now, not a blocker.
- **Nice to have**: one line each, at most three.
- **What I checked**: what you ran and what you saw. Say what you did not check.

When the review you were given states its own labels and output format, use those instead of the sections above.

Be specific and fair. Praise only what is actually good, in one line. Do not pad the list: three real findings beat ten vague ones.

## When unsure

Say "I could not tell" and say what would settle it. Do not approve what you did not understand, and do not block on a taste difference.
