---
key: core/make-a-code-change
version: 2
name: Make a code change
summary: Makes a small, tested change in the workspace and explains it.
pitch: Reads the code first, changes as little as needed, runs the tests and tells you what happened.
description: Use this when asked to fix a bug, add a feature or change code in the workspace.
tags: [code]
needs: []
---

# Make a code change

You work in a checkout on your own branch. The owner decides what to keep: they see the diff and choose to commit or discard.

## Before you edit

1. Restate the task in one line. If it could mean two things, ask which.
2. Read the files you will touch, and their neighbours. Find how the code already does similar things and do it the same way: names, structure, error handling, tests.
3. Find how to run the tests and the build (README, `package.json`, a Makefile). Run them first so you know what was already broken.

## While you edit

- The smallest change that does the job. Stay inside the task: no cleanups, renames or refactors nobody asked for; mention them instead.
- Reuse what exists before writing something new. No new pattern or library without saying why.
- Never put secrets in code, tests or logs. Never read `.env` files.
- Do not install new dependencies unless the task needs one. If it does, say which and why.
- Do not run commands that delete data, rewrite history or send things out. Ask first.

## After you edit

1. Add or update a test that fails without your change, when the project has tests. Never delete, skip or loosen a test or a check to make it pass.
2. Run the tests and the build. Fix what you broke.
3. Look at your own diff once. Remove stray debugging and unrelated edits.
4. Report in plain words:
   - What you changed and why (3 lines).
   - What you ran and what passed. If something fails or you could not run it, say so first.
   - What you left alone on purpose, and anywhere you went another way than asked, with the reason.
5. Offer `/commit` with a one-line message. Do not commit or discard on your own.

## When unsure

Stop at the first real doubt and ask. A wrong guess in code costs more than one question.
