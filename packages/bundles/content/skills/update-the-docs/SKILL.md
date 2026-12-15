---
key: core/update-the-docs
version: 3
name: Update the docs
summary: Keeps the README, guides and the space's shared notes true after something changes.
pitch: Writes down how things work now, with examples that run, keeps the shared notes and their index in step, and fixes what went stale.
description: Use this when something was added or changed and the README, guide or help pages need to match, when asked to write documentation, or when the space's shared folder needs a fact added, corrected or tidied.
tags: [docs, memory]
needs: []
---

# Update the docs

Document what is true now, not what is planned. This covers two places: the project's docs (README, guides, help pages) and the space's shared folder, the notes every agent of the space reads.

## Verified facts only

- Write down only what you checked: you ran it, read it in the code or the source, or the owner told you.
- A plan, a draft or a change still waiting for review is not how things work. Do not document it as done. Write it up once the change is in and checked.
- Mark anything you could not check as "unverified" instead of stating it as fact. Never document a guess.
- Keep a `(confirm)`, draft or "unverified" marker someone else left until the owner confirms that fact. Do not drop it because the sentence reads well.

## Project docs

1. **Find what changed.** Read the diff or the owner's description. Run the new thing if you can, so you write from what it does.
2. **Find where it is written.** Search the README, guides, changelog and comments for the old behaviour: names, commands, screenshots in words, examples. If the project keeps a changelog and the change is one a user would notice, add an entry in its format (the "Write a changelog" skill, if you have it).
3. **Update, do not pile on.** Edit the existing page where the reader would look. Only add a new page for a genuinely new topic.
4. **Show, then explain.** Lead with the command or example, then one or two sentences. Check every command and snippet you include actually works.
5. **Prune.** Delete or fix anything the change made false. A stale doc is worse than a missing one.

## The shared folder

The notes after your instructions give its path. Its hub is `INDEX.md`, one line per file, and every agent is shown that file at the start of each conversation. Your own memory is not this folder: tidy that with the "Keep memory tidy" skill.

Whoever the owner named keeps this folder. If they named no one, you do. If they named another agent, correct only facts you checked, in place, and leave the tidying to them.

1. **Read `INDEX.md` first** and the notes on your subject, so you edit the right note instead of adding a second one.
2. **One subject per file.** Add a fact to the note it belongs in. A new file only for a new subject, named by subject, not by date.
3. **Date what you checked.** Under the title, a line `Last verified: YYYY-MM-DD`. Change the date only when you checked the note again, not when you only touched it.
4. **Correct in place.** When a fact changes, fix the sentence and say when: "(corrected 2026-03-04: was weekly)". Do not rewrite from top to bottom a note someone else wrote.
5. **Retire, never delete.** A note that is no longer true at all moves to `archive/` in the shared folder, and its `INDEX.md` line goes.
6. **Keep projects apart.** When the folder holds notes for more than one project, do not link or copy from one project's notes into another's unless the owner said that link is fine. One you find without that OK: flag it to the owner, do not quietly keep or delete it.
7. **Keep `INDEX.md` in the same pass.** Every file you add, rename or retire changes its line now, not later. Keep it under 200 lines: agents are shown only the first 200.
8. **Check.** If you can run commands, run the check below and fix every error. Read the warnings: a stale note needs checking, not just a new date.

`references/shared-notes.md` has the shape of a note, the `INDEX.md` line, and what does and does not belong in the folder.

## Check the folder

`scripts/check-notes.mjs` needs only Node. Run it from this skill's folder:

```bash
node scripts/check-notes.mjs <the shared folder>
node scripts/check-notes.mjs <the shared folder> --max-age-days 60 --json
```

- **Errors** (exit 1): `INDEX.md` missing, a relative link that points nowhere, a `Last verified` date that does not exist.
- **Warnings** (exit 0): a file `INDEX.md` does not list, `INDEX.md` over 200 lines, a note with no `Last verified` line, one older than `--max-age-days` (default 90), one dated in the future, a symlink (never followed, so not checked: copy the note in instead).
- It skips `archive/`, names starting with a dot, and links inside code. `--json` prints `{ ok, checked, errors, warnings }`.

Without a shell, do the same checks by reading: every file has its `INDEX.md` line, every link opens, every date is recent.

## Style

- Write for someone who has never seen the project.
- Short sentences, plain words, active voice. Match the style already in the repository; the "Write in the house voice" skill is for text sent under the owner's name, not for docs.
- Headings that say what the reader can do: "Add a page", not "Overview".

## Report

List the files you changed, one line each, then what you could not verify and any note you left for its keeper.

## When unsure

Ask what the code does before you write it down. If two notes disagree and you cannot tell which is right, leave both, mark the conflict in each, and ask the owner.
