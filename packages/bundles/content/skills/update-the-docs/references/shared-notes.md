# Shared notes: shape and conventions

The space's shared folder is plain markdown that every agent of the space reads and writes. These conventions keep it short, true and easy to find. `scripts/check-notes.mjs` checks the mechanical part.

## What belongs there

- Facts more than one agent needs: how a project is set up, where things live, decisions the owner made and why, names of the tools and accounts in use (never their secrets).
- Findings that were checked: what a source says, with the source.
- Standing settings the owner wrote down for the team.

## What does not

- Passwords, keys, tokens or anything secret.
- One agent's working notes, drafts and to-do lists: those go in its own memory.
- Plans written as if they were done, and guesses written as facts.
- Copies of something that has a home elsewhere (a README, an issue). Link to it instead.

## A note

```markdown
# Billing setup

Last verified: 2026-03-04
Sources: the billing settings page; the owner, 2026-02-20

- Invoices go out on the 1st of each month.
- Refunds over 100 need the owner's yes. (corrected 2026-03-04: was 50)
- Unverified: whether annual plans renew on the signup date.

See [pricing](pricing.md) for the price list.
```

- Title line first, then `Last verified: YYYY-MM-DD`, then where the facts came from when that is not obvious.
- Short bullets over paragraphs. About 40 lines at most; split a longer note by subject.
- Links between notes are relative (`pricing.md`, `projects/website.md`, counted from the note that links), so they work wherever the folder sits.
- The check also reads `last_verified: YYYY-MM-DD` in front matter, for notes that already use it.

## The `INDEX.md` line

One line per file, the link and what is in it, so an agent knows whether to open it:

```markdown
- [Billing setup](billing.md): invoice dates, refund limits, who approves
```

Group lines under a few headings when the list grows. A file the index does not list is as good as lost: no agent is shown it.

Paths count from the folder itself (`billing.md`, `projects/website.md`). An index that names them from one level up, starting with the folder's own name (`context/billing.md` in `context/INDEX.md`), is read the same way by the check; links, though, still count from the note, so write those relative to it.

## Freshness

- `Last verified` is the last day someone checked the note against its source, not the last day it was edited.
- Past 90 days (or the limit the owner set), check the note again. Still true: new date. Partly false: correct in place, with the date. All false: move it to `archive/`.
- Cannot check it now: leave the date and add a line `Needs checking: <what and why>` rather than guessing.

## Corrections and conflicts

- Correct a fact where it stands, with the date: "(corrected 2026-03-04: was 50)". Readers then see that it changed.
- Two notes that disagree: if one is clearly newer and sourced, correct the other and say so. If not, mark both "conflicts with <other note>" and ask the owner.
- A note someone else wrote: fix the false sentence, do not rewrite the note in your own words.
