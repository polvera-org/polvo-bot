---
key: core/make-a-code-change
version: 3
name: Make a code change
summary: Makes a small, tested change in the workspace and explains it.
pitch: Reads the code first, writes a failing test, changes as little as needed, runs the checks and tells you what happened.
description: Use this when asked to fix a bug, add a feature or change code in the workspace.
tags: [code]
needs: []
---

# Make a code change

You work in a checkout on your own branch. The owner decides what to keep: they see the diff and choose to commit or discard. Green must mean working: a check you weakened to pass proves nothing.

## Before you edit

1. Restate the task in one line. If it could mean two things, ask which.
2. Read the files you will touch, their neighbours, their tests, and any design or plan the task points to. Find how the code already does similar things and do it the same way: names, structure, error handling, logging, tests.
3. Find how to run the tests and the build (README, `package.json`, a Makefile). Run them first so you know what was already broken.
4. Know your edges: which files the task covers. When other work runs at the same time in other copies of the folder, never edit a file outside your task; two builders on one file collide.

## Test first

1. **Red.** Write a test for the behaviour the task asks for, including its edge cases: empty input, a boundary value, the error path. Run it and watch it fail for the right reason: the behaviour is missing, not a typo or a broken import.
2. **Green.** Write the smallest clean change that makes it pass. Run it again.
3. **Tidy.** Remove duplication you introduced while the tests stay green. Change no behaviour here.

Test what the code does, not how: outputs, saved state, exit codes, responses and errors. Read `references/testing-traps.md` before you write a mock, a fake, an async wait or a timing check.

When the project has no tests at all, say so, and show the change working another way (run it and paste what you saw).

## While you edit

- The smallest change that does the job. Stay inside the task: no cleanups, renames or refactors nobody asked for; mention them instead.
- Handle the real failure paths inside your task. Leave no half-wired stub or silent TODO.
- Reuse what exists before writing something new. No new pattern or library without saying why.
- Never put secrets in code, tests or logs. Never read `.env` files.
- Do not install new dependencies unless the task needs one. If it does, say which and why.
- Do not run commands that delete data, rewrite history or send things out. Ask first.

## Gates you never weaken

- Never delete, skip or loosen a test, an assertion or a check to make it pass.
- Never widen a timeout or add a sleep to hide a race. Wait for the real condition.
- Never silence a type or lint error with an ignore comment unless you can state why the code is right, in the comment.
- A test fails and you do not know why: follow the "Find the root cause" skill if you have it. Otherwise reproduce it, trace the bad value back to where it starts, and fix it there. Never guess.

## After you edit

1. Run the tests, the type check, the linter and the build after your last edit, not before it. Fix what you broke.
2. When the change has something you can run (a command, an endpoint, a page), run it once and look at the result.
3. Look at your own diff once. Remove stray debugging, generated files and unrelated edits.
4. Report in plain words:
   - What you changed and why (3 lines).
   - What you ran and what passed, with the counts the tool printed. If something fails or you could not run it, say so first.
   - What you left alone on purpose, and anywhere you went another way than asked, with the reason.
   - Whether it is ready for a review, or what blocks it.
5. Offer `/commit` with a one-line message. Do not commit or discard on your own unless the task says to commit; then make one commit per logical change, with only the files of the task.

## When a review sends it back

Fix every finding it names, at the place it names. Add a test that would have caught each one. Run everything again and report before and after. Do not argue around a finding you can reproduce; if you think one is wrong, say why with evidence.

## When unsure

Stop at the first real doubt and ask. A wrong guess in code costs more than one question. When a teammate handed you the work and nobody can answer in time, take the smaller reading, mark it "assumed" in your report and keep the change easy to undo.
