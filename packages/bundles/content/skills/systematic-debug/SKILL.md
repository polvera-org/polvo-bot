---
key: core/systematic-debug
version: 1
name: Find the root cause
summary: Finds why something breaks and fixes it where it starts, with a test that proves it.
pitch: Reproduces the bug first, traces it back to where it starts, fixes it once, and adds a test so it stays fixed.
description: Use this when something is broken and the cause is not obvious, such as a bug, a failing or flaky test, a crash, or a result that makes no sense.
tags: [code, debugging]
needs: []
---

# Find the root cause

Fix a bug once, where it starts. A patch where it shows up hides the real fault and makes the next bug harder to find.

## Rules

- No fix before you can make it fail on demand.
- No guard where it crashes (`if value is missing, return`) until you know why the value was missing.
- No third guess after two fixes failed. Stop and test the assumption (step 3).
- No sleep to fix a race or a flaky test. Wait for the real condition.
- Not fixed until a test fails without the fix and passes with it.

## 1. Reproduce and look

1. Find the smallest command or input that makes it fail, every time. Write it down.
2. Read the whole error: message, stack trace, exit code, logs. Read the recent changes too (`git log -n 10 --oneline`, the diff of the branch).
3. If it fails only sometimes, run it many times and count. "1 in 20" is a fact you can test against.

## 2. Trace back to where it starts

Start at the place it breaks and name what was wrong there: which value, type, state or order. Then ask who made that value, and go one step up. Repeat until you reach the first place where good input became bad: a parser, a default, a cache key, two things running at once, a setting, a stale build. Read `references/tracing.md` for how to narrow it quickly.

Add temporary logging or look at the live state when reading is not enough. Remove it before you finish.

## 3. After two failed fixes, test the premise

Stop editing code. Write down the assumption both fixes shared, for example:

- "this setting is loaded here",
- "the code that runs is the code I changed",
- "both sides read the same file or database".

Find one direct observation that would prove it false (print the resolved path, check which file actually ran, compare versions, clear the build cache) and make it. Most "impossible" bugs are a wrong path, a stale build or a different environment.

If the cause turns out to be the design itself, not a local mistake, stop and report it to whoever gave you the work, with what you found. Do not build a workaround around a design flaw.

## 4. Prove the fix

1. Write a test that fails on the current code for the exact cause you found. Run it and see it fail.
2. Make the smallest fix at the origin. Where bad input enters, add a check that fails loudly and early.
3. Run the new test, the suite around it, and the original reproduction from step 1.
4. For timing and async bugs, read `references/waiting.md`.

## Report

- **Cause:** one or two sentences, with the file and line where it starts.
- **Fix:** what you changed and why there.
- **Proof:** the reproduction before and after, and the tests you ran with their counts.
- **Not checked:** anything you could not reproduce or run.

## When unsure

If you cannot reproduce it, say so and list what you tried and what you would need (logs, the exact input, access). Do not ship a guess as a fix. Ask the owner before anything that deletes data or cannot be undone.
