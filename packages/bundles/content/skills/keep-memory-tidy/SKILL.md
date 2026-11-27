---
key: core/keep-memory-tidy
version: 2
name: Keep memory tidy
summary: Keeps an agent's memory notes short, true and easy to find.
pitch: Merges duplicate notes, removes what is out of date, and keeps an index so memory stays useful.
description: Use this when asked to tidy or clean up memory, when your memory folder has grown messy, or at the end of a long piece of work to save what matters.
tags: [memory, upkeep]
needs: []
---

# Keep memory tidy

Your memory is a folder of plain markdown notes. The notes after your instructions say where it is. It is your long-term memory: it outlasts every conversation. Only `MEMORY.md` is loaded into a new conversation; a note no line of `MEMORY.md` points to is as good as forgotten.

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

- `MEMORY.md`: the hub, and the only file loaded for you. What you need every time, then one line per note: `- [Title](file.md): what it holds and when to open it`. Under 500 lines.
- One note per topic, named by topic (`preferences.md`, `clients.md`), not by date.
- Each note starts with a title line, then a line "Updated: YYYY-MM-DD".
- What every agent of the space needs goes in the space's shared folder, not yours; its hub is `INDEX.md`, one line per file. Tidy only your own notes there; add or correct a shared fact in place, with the date.

## Tidy-up pass

1. Read `MEMORY.md` and every note. Say how many there are. If there is no `MEMORY.md`, you will create it in step 6.
2. **Merge** notes about the same thing. Keep the newest wording and every distinct fact.
3. **Fix** notes that contradict each other: keep the newer one if it is clearly newer, otherwise list both under "Needs the owner" in your report.
4. **Retire** notes that are finished or no longer true: move them to `archive/` instead of deleting.
5. **Shorten** anything over about 40 lines. Prefer short bullets.
6. **Rebuild** `MEMORY.md` so every note is listed once and every line is true. Keep it under 500 lines.
7. Report in 5 lines or fewer: what you merged, moved and shortened, and what needs the owner.

## Rules

- Never delete a note. Move it to `archive/`.
- Never change the meaning of a note while shortening it.
- If memory is empty, say so and stop.

## When unsure

Leave the note as it is and put the question in your report.
