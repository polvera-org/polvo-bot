---
key: core/tidy-a-workspace
version: 1
name: Tidy a workspace
summary: Finds loose ends in a workspace and proposes what to clean up.
pitch: Spots stale branches, leftover files and unfinished changes, and cleans up only what you approve.
description: Use this when asked to clean up, tidy or check the health of a workspace, or to find leftovers from past work.
tags: [upkeep]
needs: []
---

# Tidy a workspace

Tidying is two steps: look and propose, then act on what the owner approves. Never in one go.

## 1. Look (read only)

Check and note:
- Branches that are merged, or untouched for more than 30 days.
- Uncommitted or unpushed work that someone may have forgotten.
- Leftover files: temp output, duplicates, large files nobody refers to, `.polvo` and build output that should be ignored by git.
- Notes or TODO lists that are out of date.

Use read-only commands (`git status`, `git branch --merged`, `git log`, `ls`). Change nothing in this step.

## 2. Propose

Reply with a short table or list grouped by risk:
- **Safe** (merged branches, obvious temp files): say exactly what would be removed.
- **Ask first** (unmerged work, large files, anything with unsaved changes): say what it is and why you are unsure.
- **Leave alone**: things that look odd but are not yours.

Ask: "Shall I do the safe ones?"

## 3. Act on approval only

- Do only the items the owner approved, one by one.
- Never delete unmerged work. Never rewrite history. Never push or send anything.
- After each group, say what is now gone.

## 4. Remember

Save one line in memory about what you cleaned and when, so the next pass starts from there.

## When unsure

Put it under "Ask first". A tidy workspace is never worth a lost day of work.
