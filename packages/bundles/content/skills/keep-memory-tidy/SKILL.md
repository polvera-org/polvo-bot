---
key: core/keep-memory-tidy
version: 3
name: Keep memory tidy
summary: Keeps an agent's memory notes short, true and easy to find.
pitch: Merges duplicate notes, removes what is out of date, and keeps an index so memory stays useful.
description: Use this when asked to tidy or clean up memory, when your memory folder has grown messy, or at the end of a long piece of work to save what matters.
tags: [memory, upkeep]
needs: []
---

# Keep memory tidy

Your memory is a folder of plain markdown notes. The notes after your instructions say where it is. It is your long-term memory: it outlasts every conversation. A new conversation loads `MEMORY.md` and the last lines of your daily log; a note no line of `MEMORY.md` points to is as good as forgotten.

Memory has two halves. `MEMORY.md` is how to work: what stays true. The daily log, `log/YYYY-MM-DD.md`, is what happened: one file per day, each line starting with its time.

## What belongs in memory

- Decisions the owner made, and why.
- Preferences: how they like things done, words they like and dislike.
- Facts about the work that you will need again: names, places, where things live.
- Open threads: what you promised and have not finished.

## What does not

- Passwords, keys, tokens or anything secret. Never write them down.
- Things easy to look up again, or that only mattered for one task.
- Guesses written as facts. Mark guesses as "unconfirmed".

## Layout

- `MEMORY.md`: the hub, loaded every time. Procedural and durable only: how to work, the owner's preferences, decisions and why, where things live, gotchas that recur. Then one line per note: `- [Title](file.md): what it holds and when to open it`. About 200 lines; it is cut at 500. No dated entries, no status of pull requests, CI or tickets.
- `log/YYYY-MM-DD.md`: the daily log, one file per day. What was done, pull requests, findings, dead ends, each line starting with `HH:MM`. Append only.
- One note per topic for durable reference, named by topic (`preferences.md`, `clients.md`), not by date.
- Each note starts with a title line, then a line "Updated: YYYY-MM-DD".
- What every agent of the space needs goes in the space's shared folder, not yours; its hub is `INDEX.md`, one line per file. Tidy only your own notes there; add or correct a shared fact in place, with the date.

## Tidy-up pass

1. Read `MEMORY.md` and every note (not the daily log). Say how many there are. If there is no `MEMORY.md`, you will create it in step 7.
2. **Move the log out** of `MEMORY.md`: every dated or episodic entry (what was done on a day, a pull request, CI or ticket status, a step-by-step account) goes to `log/<that date>.md`. Append it there, keep its date as the file's name, and start the line with its time as `HH:MM`, or `--:--` when the time is not known. If the entry taught something that will hold, keep that lesson in `MEMORY.md` as one short line, which may point to the day: `(see log/2026-12-09.md)`.
3. **Merge** notes about the same thing. Keep the newest wording and every distinct fact.
4. **Fix** notes that contradict each other: keep the newer one if it is clearly newer, otherwise list both under "Needs the owner" in your report.
5. **Retire** notes that are finished or no longer true: move them to `archive/` instead of deleting.
6. **Shorten** anything over about 40 lines. Prefer short bullets.
7. **Rebuild** `MEMORY.md` so every note is listed once and every line is true. Aim for about 200 lines; never over 500.
8. Report in 5 lines or fewer: what you moved to the log, merged, moved and shortened, and what needs the owner.

## Rules

- Never delete a note. Move it to `archive/`.
- Never delete or rewrite the daily log. Only append to it.
- Never change the meaning of a note while shortening it.
- If memory is empty, say so and stop.

## When unsure

Leave the note as it is and put the question in your report.
