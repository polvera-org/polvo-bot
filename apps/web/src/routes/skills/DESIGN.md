# Skills: `/skills` and `/skills/:skillId`

## Who, and what for

The owner. On the list: finding out what a skill is and which ones exist. On a skill: reading it like a
page, seeing who has it, and changing who has it. Primary action: _New skill_ (list), _Edit_ (skill).
Writing never happens here (the editor owns it); nothing on this screen edits text in place.

## What they see first

- **List:** one line (the editor's words: "a page of instructions an agent can pick up when a task calls for it"),
  then rows: name, the "use this when" line trimmed to two lines, and small avatars of who has it. Yours and
  the marketplace's are told apart by two quiet headings, only when both kinds exist. No icons, sizes or dates,
  so it cannot read as a file browser.
- **Skill:** the "use this when" line printed on the page, large and heavy, under the small mono label "An
  agent sees this line first" (this is the half of a skill an agent reads before deciding), then the page in the
  kit's reading type at a 40rem measure. Beside it (above it on a phone): who has it, where it came from, and an
  outline on long pages.

Direction A: nothing on these two screens sits in a box. The list is rows ruled by hairlines (`RowGroup`), the
glance line and the "nobody has it" nudge are plain words on the page, groups are named by the same mono label
a `RowGroup` has, and an agent is an edged pill with its engine-drawn octopus. Icons are Phosphor through `Icon`.

## Layouts considered

1. **Master and detail on wide screens** (list left, skill right). Rejected: `ux.md` rule 3 (one thing per
   screen) and the chat list already takes the left of the shell. Two lists side by side would be a file browser.
2. **List and skill as separate pages**; on the skill page the page and its facts sit in two columns when the
   stage is 46rem or wider (container query, so it follows the stage, not the window). Chosen.

Back: the bar's back is `useGoBack`, so from an agent's profile or from Settings it returns to where the owner
came from; the declared parents (`/settings`, `/skills`) only apply to a pasted link or reload. Deleting
replaces the entry with the list.

## The skill page

- Bar: name, back, **Edit** (the one primary). A "..." menu next to the glance block: make a copy, try it in a
  chat (straight in with one agent; a sheet to pick with several; disabled and says why with none), delete.
- **Who has it:** avatar chips, each a link to that agent. _Change_ opens a sheet with one switch per agent,
  applied at once (optimistic, with a retry toast on failure). Small moment of delight: the agent just given the
  skill smiles and its arms sway for the rest of the visit.
- **Where it came from:** "Written by you / by an agent / From the marketplace, version x", a "You changed it"
  badge, when it last changed, a link to its listing.
- **Delete** asks, names the agents that lose it, and says it cannot be undone.

## States

- Nobody has it: a nudge in place of the chips, with _Give it to an agent_ (disabled with a hint if there are no agents).
- Long (>= 4 headings and ~1800 characters): "On this page" outline, wide stages only, scrolls to the heading.
- Update available (marketplace has a newer version than the installed one): a banner with the new version's
  one-line summary, and _See the new version_ (the listing shows exactly what it changes) or _Keep mine_
  (remembered on this device). It says whether the owner's own changes would be replaced.
- Empty page: says so, with _Write it_. Loading: skeleton. Not found: "This skill is gone" with a way back. Error: banner, Try again.
- List: loading skeleton, error banner, search box from 8 skills, "no skill matches" with Clear search, and an
  empty state ("Write your first skill") with _New skill_ and _Browse ready-made ones_.
- 360 px: one column, rows stack the avatars under the text, everything 44px+.

## Words

"skill", "agent", "use this when", "marketplace", "page of instructions". No SKILL.md, frontmatter, bundled, harness.
