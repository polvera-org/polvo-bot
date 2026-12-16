# Marketplace: a section of `/plugins`, and `/plugins/catalog/*` (a listing)

Since #624 the marketplace is not a page of its own: it is the **Marketplace** section of the Plugins page,
directly under Installed, so plugins and ready-made things are one place with one way in (Settings › Plugins).
Old links still land: `/market` (and `/market?show=skills`) redirects to `/plugins` with the same query,
`/market/<id>` to `/plugins/catalog/<id>`, and a bare `/plugins/catalog` to `/plugins` (`index.tsx`). Links from
other screens use `catalogPath(kind)` (`/plugins?show=agents`) and `listingPath(id)` from `lib.ts`; a `?show=` link
scrolls the page down to the shelf once both lists have loaded.

## Who, and what for

The owner, now and then, usually sent here from an empty Skills, Agents or Automations screen: "is there a
ready-made one I can just have?" They are not shopping. The catalog is 8 agents, 11 skills and 4 routines that
ship with polvo, plus whatever a plugin brings. Everything is free and nothing is rated. Primary action: _Add_
(on a listing it is the one pinned button; on the shelf each row has its own quiet one).

## The look: direction A

Same look as the landing page and its Connections list (`packages/ui/DESIGN-A.md`). Everything is printed on the
page: rows ruled by hairlines, no fills, no boxes, no tile behind an icon. The only filled things are a banner that
waits on you and a chat bubble.

- **An agent shows its own look.** Shelf rows, starter picks, the promise list and a routine's "Asks Ori" step all
  draw the agent with `AgentAvatar` from its saved seed, so Iza here is the Iza you get. A listing for an agent
  opens with it at 96 px next to the pitch.
- **Skills and routines are a Phosphor icon on the row**: a scroll for a skill; a clock, a hand or a bolt for a
  routine, from how it starts.
- **Ink is the yes.** _Add … to polvera_, _Add N teammates_, _Switch on Slack_ and _Replace mine_ are solid ink.
  _Say hello_ starts a conversation, so it is sky. Lime is only what waits on you (the banner for an add-on that is
  off or a copy you changed, the dot of _Newer version_). Flame is only taking something out.
- **Rows sit in the text column.** Row groups do not bleed past it, the same as every other screen of the app.
- **No mascot where you say yes.** The update sheet, the take-out dialog and the "needs Slack" banner are plain
  words and buttons.

## The shelf (the Marketplace section of `/plugins`)

A `Section` titled _Marketplace_ with one line under it (free, ships with polvo, adding puts your own copy in the
space). It loads on its own, so a slow catalog never holds the plugin cards. In order, and each only when it has something to say:

1. **The moment** after an add (below).
2. **A newer version is available**: rows for things you have that have a newer version, each with the one-line
   "what changed". Only when there are any.
3. **Good first teammates**: the catalog's four starter picks (Iza, Ayan, Vero, Mila), each in its own look, with
   its blurb and a round checkbox. One you pick smiles. Pick any, press _Add N teammates_. When the catalog suggests who may hand work to whom among the
   ones picked (and the ones you have), one **unticked** checkbox offers it, with the plain sentence ("Ori can hand
   work to Ayan and Vero. You can change this later in Team."). It is never applied unless ticked. The group
   disappears once all four are on the team.
4. **The shelf**: a segmented control (Agents 10, Skills 12, Routines 5), one group at a time, `?show=skills` in the
   address so a link can land on one. A search box appears only in a group of 10 or more (today: skills).
   What you can still add comes first; what you have follows with a quiet mark.
5. In the mock only, _Demo states_. (The old link row to Plugins is gone: they are on the same page now.)

A row: the agent in its look, a scroll (skill) or clock/hand/bolt (routine, from its trigger); name; one line (the
job; the "Use this when" line; "Weekdays at 8. What it does"); then **Add**, or a quiet mark: _Added_, _Newer
version_, or _Needs Slack_ when an add-on it needs is off (no Add: the listing explains). The name is the link and
stretches over the row; Add sits above it. This is the one place a row holds both a link and a button; it is a row
with a stretched link, not nested interactive content, and it lets adding be one tap while reading first is also
one tap.

## A listing (`/plugins/catalog/core/juno`)

The id is a bundle key with a slash, so the route is a splat (it ranks above `/plugins/:pluginId`). Back goes up to
the Plugins page on the listing's group of the shelf. Order: the pitch (one sentence, why you would want it;
for an agent, the agent itself stands next to it) → **the promise** → what it needs → facts → the one button
(pinned in the footer).

- **The promise**: "Adding this puts the following in polvera", then the exact list from the catalog's `adds`: this
  agent, these three skills, this routine (_switched off until you turn it on_); each marked _New_ or _You already
  have it_. A sentence under it counts them ("This agent, and 3 skills, one of which you already have.").
- **Needs**: an add-on that is off gets a banner with _Switch on Slack_ right there, so you never lose your place.
  If switching it on brings the entry by itself (Slack ships Support Triage) the banner says so. The Add button is
  disabled until then, with a line saying why.
- **Agent**: how it behaves as chips (Warm, Asks first, Short answers, expertise), suggested limits (you can change
  them), a good first thing to say (drawn as your own chat bubble), and its instructions behind _Read Pixel's
  instructions_, set off by one hairline.
- **Skill**: the line an agent sees first, set off by one sky rule under a small label, then the document itself.
  A leading `# Title` is dropped (the screen's one `h1` is the name) and other `#` headings drop a level.
- **Routine**: "When it is on" in the catalog's sentence, and its steps as a quiet read-only chain with the words
  for each ("Asks Ori", with the main agent's face). It says it is only a picture.

## After adding

A moment printed at the top, closed by one hairline: the new teammates smiling (48 px, so they breathe; still under
reduced motion), one heavy line ("Iza and Mila join your team."), a muted one ("A skill came along, so they can
start straight away."), the obvious next step (_Say hello to Iza_ in sky; _Give it to an agent_ / _Open it to
switch it on_ as a plain button), and **Undo for 8 seconds**. A skill or a routine has no face, so Polvo reports it
done. Undo removes exactly the records this add created (not a skill you already had). The moment stays until
dismissed, without Undo. On an agent's listing the big picture next to the pitch does the smiling, and the moment is
words only. The page then turns into the "in the space" view.

## When it is in the space

_In polvera_: Added, the version, _You changed it_ or _You haven't changed it_, and a row to open it (agent page,
skill, routine; plus _Say hello_ for an agent). Words match the skill and agent-editor screens.

- **A newer version is available**: the line of what changed, then whether your copy would be replaced. _Look at
  version 2_ opens a sheet: take it (_Take the new version_), or _Keep mine_ (remembered, using the Skills screen's
  own store so both agree). If you changed yours: a warning, and a checked box _Keep my version as a copy_ (it
  becomes "(my version)", a record of its own). The button then says _Replace mine_.
- **Taking it out** is the last row, in danger colour. A dialog says _What goes_ and _What stays_ worked out from the
  space (an agent's conversation; its skills, and which other agents still use them; a routine asking it is switched
  off), and the button repeats the verb: _Take out_.

## Considered and rejected

- **Tiles in a grid** (an app store): rejected; rows are calmer, read faster at 360 px, and match Skills and Plugins.
- **Three sections stacked** (all 27 rows at once): rejected; a long scroll. One group at a time with counts.
- **Add straight from every starter tile**: rejected for the starters; picking several is the point, and the team
  box needs to see the set. The shelf below has the one-tap Add.
- **A modal "what will be added" before every add**: rejected; the listing is that promise, and the shelf's quick
  Add is undoable.
- **A tinted card for the moment after adding, and tiles behind icons** (the look before direction A): rejected;
  both are boxes on a page that prints everything else. The faces and one heavy line carry the moment.
- **Confetti or a hop when something is added**: rejected; a smile is enough and it never claims more than happened.

## States

Loading: skeleton rows. Error: banner with _Try again_. Nothing added yet: starters lead. Some added: marks on rows.
All added: starters go, one quiet line says you have everything. Add fails: toast with the reason ("Nothing was
added") and _Try again_; the page is unchanged. Unknown listing: "That isn't on the shelf" with a way back. A phone
at 360 px: one column, rows wrap (Add under the text), the footer button is full width, everything 44 px or more.
Reduced motion: the avatars stand still; the words carry it. The same screens work in light and dark (tokens only).

## Words

"Marketplace" (the glossary's), "ready-made", "routine" for an automation, "add-on" for a plugin, "hand work to" for
delegation, "teammate". Never "install", "bundle", "catalog" (shown), "plugin" without "add-on" the first time.

## Data (mock) and demo states

Contract in `packages/shared/src/market.ts`, mirrors `@polvo/bundles` (`Listing`, `installSet`, `team`, `starters`);
the 23 core entries in `mock/fixtures/market.ts` are generated from the real catalog and a test (`market-mock.test.ts`)
compares ids, titles, pitches, add-lists, versions, the team and the starters with the built package.

Routes: `GET /market`, `GET /market/extras` (starters + team lines), `GET /market/:id` (listing in full + what
removing does), `POST /market/:id/install`, `POST /market/:id/undo {ids}`, `POST /market/:id/update {keepCopy}`,
`DELETE /market/:id`, `POST /market/team {entryIds}`, and mock-only `POST /market/demo {scenario}`.

_Demo states_ (a disclosure at the foot of the shelf): nothing added; a few added; Mila has a newer version; a skill
you changed has a newer version; Support Triage needs Slack, which is off (the default in polvera); the next add
fails; everything added.
