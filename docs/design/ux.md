# polvo: how the app is laid out and how every screen is built

This is the one document every screen designer reads before drawing anything. For the look
(colour, type, icons, the character engine), read `packages/ui/DESIGN-A.md`: it wins where the two
differ. It settles where
things live, how you move between them at each width, and the grammar all screens share. It takes
about fifteen minutes.

If something here stops you from making a screen good, do not work around it in your screen. Say
so, and we change this document for everyone.

Contents: [1 The idea](#1-the-idea) · [2 Where things live](#2-where-things-live) ·
[3 Layouts](#3-layouts) · [4 Agents as a presence](#4-agents-as-a-presence) ·
[5 Screen grammar](#5-screen-grammar) · [6 Building blocks](#6-building-blocks) ·
[7 Screen inventory](#7-screen-inventory) · [8 Who owns which file](#8-who-owns-which-file) ·
[9 Considered and rejected](#9-considered-and-rejected)

---

## 1 The idea

polvo is a chat app with automations. You open it and see the agents who work for you, the way a
messenger shows the people you talk to. You tap one and you are in the conversation you have always
had with it. It never ends, and the agent is there whether or not you are looking.

Everything else is one of three things: work that starts by itself (Automations), things agents
made for the web (Pages), and setup (Settings). Setup includes how each agent is configured. It is
tucked away on purpose: a newcomer should be able to use polvo for a week without opening it.

Five rules follow from that, and they outrank everything below.

1. **The chat list is home.** Not a dashboard, not a menu. The list of agents.
2. **Six places, no more.** Overview, Chats, Review, Automations, Pages, Settings. The phone's
   dock has five: Overview is not on it.
3. **One thing per screen.** A screen is a list, a thing, or a form. Never two of those side by side.
4. **Say it the way the owner would.** "Keys & logins", not "Credentials". A word of ours that the
   owner would not use gets a plain gloss the first time it appears on a screen.
5. **Calm.** One accent, one primary action, nothing that moves unless something is happening.

---

## 2 Where things live

```
Overview         the team drawn live, read-only (wide screens only)      /office
Chats            the list of agent threads, then routine threads        /
  thread           the conversation with one agent                      /chat/:threadId
Review           the owner's review queue                                /review
Automations      everything that starts by itself                       /automations
Pages            what agents built for the web                          /pages
Settings         one list that leads to all of the below                /settings
  Your team        Agents · Skills · Who can ask whom
  Add-ons          Plugins (with the marketplace under the installed ones)
  This space       Folders · Keys & logins · Budget · (Spaces, from the card on top)
  App              General · About
```

**Primary** is the chat list and the thread. On a wide screen the list never leaves.

**Secondary** is Automations and Pages: things you check on, not things you live in.

**Tucked into Settings** is everything you set up once: agents, skills, the team hierarchy,
plugins, the marketplace, workspaces, credentials, budgets, spaces, about. Settings home is a
plain grouped list. Each row says what it is for in one line, so nobody opens a row to find out
what it is. The list is defined once, in `apps/web/src/layout/destinations.ts`; Settings home draws
it and the jump sheet searches it.

**The space switcher** is the title of the chat list: the space's name with a small chevron. A
space is a separate team of agents with its own chats, so its name belongs above the list of
those chats, the way a workspace name does in a messenger. Most owners have one space and never
open it. Switching returns you to the chat list of the other space. Managing spaces (rename, add)
is in Settings, from the card at the top.

**Two shortcuts**, neither of which is the only way to do anything:

- **New agent**: the plus at the top of the chat list (a floating button on a phone). Adding an
  agent is "starting a new chat" in this app, so it sits where a messenger puts that.
- **Jump**: the magnifier at the top of the chat list, or Ctrl/Cmd+K. Type a name or a word like
  "budget" and go there. It searches chats, automations, pages and every Settings row.

---

## 3 Layouts

One concept at every width: **a strip of the places on the far left, the chat list beside it,
and a stage on the other side.** A phone has no strip: it shows the list or the stage, one at a
time, with the places as a dock at the bottom of the root screens.

### Desktop, 1100px and up

```
+----+--------------------------+-----------------------------------------------+
| [] | (P) polvera v     Q   +  | (o) Researcher                            ... |
| () | OVERVIEW · 1 OF 6 RUN... +     Working...                                |
| #  +--------------------------+-----------------------------------------------+
| ~  | (o) Lesson Writer  13:40 |                                               |
| f  |     Needs your OK      * |                       You: compare the three  |
|    | (o) Researcher     14:05 |                                               |
|    |     ... Working...       |  (o) Here is what I found...                  |
|    | (o) Zine Editor      Tue |                                               |
|    |     Draft is ready     2 |                                               |
|    |                          |                                               |
|    | Routines                 |                                               |
|    | [z] Morning digest 08:00 |  +-----------------------------------------+  |
|    |     4 sources, 2 new   1 |  | Message Researcher                    ^ |  |
| *  |                          |  +-----------------------------------------+  |
+----+--------------------------+-----------------------------------------------+
 strip   chat list 320px                 stage: whatever you opened
 56px
```

The **strip** is icons only, top to bottom: Overview (`/office`, first), Chats, Review,
Automations, Pages, and Settings pinned at the foot. The current place is filled. Hover or focus
a place and its name is printed beside the icon. It is one tab stop: Up and Down arrows move along
it, Home and End jump to the first and last place. Chats carries a lime dot when something
elsewhere is waiting for you (not while you are in Chats); Review carries its open count.

The list is always there. Open Automations and the stage shows Automations; the agents stay in
view, still showing who is working and who needs you. That is the "persistent agents" feeling, and
it is why the list is not swapped out when you go elsewhere.

The line at the top of the list ("OVERVIEW · 1 OUT OF 6 RUNNING") is plain text here: Overview is
one tap away in the strip.

At `/` the stage shows the team: every agent you can talk to, as a large avatar you can tap.

### Tablet, 768 to 1099px

The same, with the 56px strip and a 304px list. A screen that is a canvas (the team map, the automation editor) may
take the whole width: its route sets `handle: { focus: true }` and the strip and the list step
aside. Back brings them back.

### Phone, under 768px

```
 Chats (home)             a thread                 Settings (root)        a deep screen
+----------------------+ +----------------------+ +----------------------+ +----------------------+
| (P) polvera v      Q | | <  (o) Researcher ...| | Settings             | | <  Skills            |
+----------------------+ |        Working...    | +----------------------+ +----------------------+
| (o) Lesson Writer    | +----------------------+ | (P) polvera        > | | Know-how you write   |
|     Needs your OK  * | |                      | |                      | | once and give to...  |
| (o) Researcher       | |           You: ...   | | Your team            | |                      |
|     ... Working...   | | (o) Here is what...  | |  Agents            > | |  Fact check        > |
| (o) Zine Editor    2 | |                      | |  Skills            > | |  Lesson outline    > |
|                      | |                      | |  Who can ask whom  > | |                      |
| Routines             | |                      | | Add-ons              | |                      |
| [z] Morning digest 1 | | +------------------+ | |  Plugins           > | |                 (+)  |
|                 (+)  | | | Message...     ^ | | |                      | |                      |
+----------------------+ | +------------------+ | +----------------------+ +----------------------+
| Chats Aut. Pages Set.| +----------------------+ | Chats Aut. Pages Set.|   no dock: back is the
+----------------------+   no dock: more room     +----------------------+   way out
```

- The **dock** (Chats, Review, Automations, Pages, Settings) shows on the five root screens only
  (`/`, `/review`, `/automations`, `/pages`, `/settings`). Overview is not on it: tap the
  "Overview" link in the line above the chat list to reach `/office`.
  One level in, it is gone and the back arrow takes its place. A thread gets the whole screen.
- Layout is CSS only. Both panes are always rendered, so the list keeps its scroll position and
  its live states. The breakpoints live in `apps/web/src/layout/layout.css` and
  `apps/web/src/lib/viewport.ts`; change both together.

### What is in a header

Every screen has the same 56px bar, from the kit's `Screen`. What goes in it depends on the kind
of screen.

| Kind of screen                     | Start        | Title                             | End                                    |
| ---------------------------------- | ------------ | --------------------------------- | -------------------------------------- |
| Chat list                          | —            | space name (the switcher)         | Search; New agent (tablet and desktop) |
| Root (Automations, Pages, Settings) | —           | the place's name                  | the primary action, if any (not phone) |
| Thread                             | back (phone) | avatar, name, status line: one button that opens the profile | "…" menu |
| List inside Settings               | back         | what the list holds               | the primary action (not phone)         |
| Detail or profile                  | back         | the thing's name, optional avatar | at most two icon buttons               |
| Editor                             | back         | "New agent" / "Edit Researcher"   | nothing: Save is in the footer         |

The bar holds at most two icon buttons, or one button and a "…" menu. If you need a third, it
goes in the menu.

### The floating button

**A floating button appears on a phone, on a list, when the list's verb is "add one".** New
agent, New skill, New automation, Add a key. On a tablet or desktop the same action is a button at
the end of the bar. You do not choose: give `PageScaffold` a `primaryAction` and it renders the
right one.

No floating button on a detail, a form, or a thread. Never for Save. Never two. The same action
must also be reachable from the list's empty state.

### Back

- Every screen that is not one of the four roots has a back arrow at the start of the bar, at
  every width. The thread is the one exception: it shows back only on a phone, because on wider
  screens the list it came from is right beside it.
- Back returns you to where you came from. If there is nowhere to return to (you opened a link, or
  reloaded), it goes to the screen's parent. You declare the parent: `back="/skills"`.
- The browser's back button and the phone's back gesture do the same thing, because every screen
  is a real URL.

### How detail opens: page, sheet or side panel

| Use a…         | When                                                                    | Examples                                         |
| -------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| **Page**       | By default. Anything you might link to, come back to, or spend more than a minute on. | a profile, an editor, a run, a setting section |
| **Sheet**      | A short task that belongs to the screen under it: under a minute, at most four fields, or "pick one". It has no URL. | rename, add a key, pick a workspace, the jump sheet |
| **Side panel** | Something you read *while looking at* the main thing. Desktop only; on a phone it is a page or a sheet. | a diff beside the thread, a step's details beside the canvas |
| **Confirm dialog** | Only to confirm something that cannot be undone.                    | delete an agent, clear history                   |

If you are unsure, it is a page. A sheet never opens another sheet.

---

## 4 Agents as a presence

### The row

One row per agent you can talk to, most recent activity first, then a "Routines" group. A row is
68px: a 44px avatar, the name, one line under it, the time, and one mark at the end. **State
replaces the last line; it never adds a second one.**

| State               | Avatar        | The line under the name                    | End of row          |
| ------------------- | ------------- | ------------------------------------------ | ------------------- |
| Idle                | still         | the last message ("You: …" if you wrote it) | time; unread count  |
| Never used          | still         | what the agent is for (its job)            | —                   |
| Working             | moving        | three moving dots + "Working…" in accent   | time                |
| Waiting for you     | still         | "Needs your OK" in the warning colour      | a warning dot       |
| Stopped on an error | still         | "Couldn't finish. Open to see why." in the danger colour | time; unread count |
| Unread              | still         | the last line in full ink, the time in accent | the count, in a pill |

A routine has a plain icon tile instead of an octopus, so it never reads as someone you can talk
to. Its line is the summary of its last run.

An agent that only takes work from other agents has no row. You reach it through the agent that
asks it, or in Settings › Agents.

The row of the thing you are looking at stays lit: on its thread, and also on that agent's
profile and editor.

### The thread

The header is the agent: avatar, name, and a line that says what it is doing ("Working…", "Needs
your OK") or, when idle, what it is for. **The whole header is one button that opens the agent's
profile.** Messenger users already expect that.

The scroll is one endless conversation. A new conversation does not open a new chat; it draws a
quiet line and carries on underneath. Typing `/new` or `/clear` in the box, or picking them from
the "…" menu, does that.

A routine's thread is the same frame with run cards in the scroll, and "Run now" where the message
box would be. Its header opens the automation.

`proto-chat` designs what is inside the scroll and the composer. The frame around them is settled.

### From "I talk to this agent" to "I change how it is set up"

```
thread ──tap the header──▶ profile ──Edit──▶ editor
   └──── "…" ▸ Edit Researcher ──────────────▶ editor
```

Two taps, starting from the place you already are. Nobody goes through Settings to change an agent
they are talking to. Settings › Agents is for the other case: seeing all of them, or an agent that
has no row.

---

## 5 Screen grammar

Every screen is built from the same few parts. This section is what each part is and when to use
it; section 6 is the code.

**Page header.** The bar described above, then, optionally, one or two muted sentences at the top
of the body saying what this screen is for (`description`). No second title in the body. No
breadcrumbs: back is enough when nothing is more than three levels deep.

**List row.** Icon or avatar, a label, one muted line, then a value and a chevron, or one control.
The whole row is the target. A row is either a link or holds a control, never both. Rows that
belong together sit on one surface with hairlines between them (`RowGroup`); groups have a small
quiet heading. Two to six rows a group.

**Detail.** Who or what it is at the top (the bar's avatar, title and subtitle), then groups of
facts as rows. Things you can do are at most two icon buttons in the bar. Anything that removes
the thing is the last row of the last group, in the danger colour.

**Form (create and edit).** One column, always. Label above the control; a switch sits to the
right of its label. Help is one muted line under the label. Fields are required unless they say
"optional". Save and Cancel are pinned in the footer, primary on the right; on a phone they stack
with the primary on top. Create and edit are the same screen with a different title. Leaving with
unsaved changes asks first.

**Advanced options.** Behind one `Disclosure` labelled "Advanced", closed by default, at the end
of the form. If a newcomer can ignore a field and still get a good result, it is advanced. A
screen has one such disclosure, not several.

**Empty.** An icon, a title that says what is not there yet, one sentence on what to do, and the
same primary action as the screen. Never "No data".

**Loading.** Skeleton rows after a short delay. Never a spinner over the page and never the word
"Loading".

**Error.** A banner where the content would be, in plain words, with "Try again". The frame stays
usable. A failed action (save, send) is a toast, and what the owner typed is kept.

`QueryView` draws empty, loading and error the same way everywhere. Use it for every list.

**Destructive confirmation.** `ConfirmDialog`. The title is the question with the thing's name
("Delete Researcher?"), the body says what is lost and what is kept, and the confirm button
repeats the verb ("Delete", never "OK" or "Yes"). Use it only when the action cannot be undone.
If it can, do it and offer Undo in a toast.

**Primary action.** One per screen. On a list it is "add one" (floating on a phone, in the bar
otherwise). On a form it is Save, in the footer. On a detail there often is none.

**Spacing and density.** Use the tokens, never numbers: 24px (`--polvo-space-5`) between groups,
8px between a group's heading and its surface, 16px inside a row. The body column is 720px
(`width="reading"`, the default); 960px (`wide`) for a table; edge to edge (`full`) only for a
canvas. Rows are at least 56px. Do not make a denser variant for desktop: the same comfortable
rows everywhere.

**Words.** Short, plain, friendly. Write to one person. Buttons are a verb and a noun ("Add a
key"). No jargon, and no word of ours without a gloss the first time a screen shows it:

| Ours        | Say                                                                       |
| ----------- | ------------------------------------------------------------------------- |
| harness     | "the program the agent thinks with (Claude Code, Cursor)"                 |
| credentials | "keys & logins"                                                           |
| delegation  | "hand work to", "ask"                                                     |
| workspace   | "folder": "a folder or code project the agent may work in"                |
| scratch folder | "an empty folder of its own"                                           |
| approval, approve, deny | "needs your OK"; "Allow", "Not now"                           |
| skill name (`fact-check`) | its title, "Fact check"                                     |
| tool call   | what it is doing, in a sentence ("Reading its notes")                     |
| session, segment | never shown; say "conversation"                                      |
| routine     | "an automation that is switched on and reports in your chats"             |

Errors say what happened and what to do next, without blame and without codes. Do not use
exclamation marks to sound friendly.

**Motion.** Movement means something is happening. A working avatar moves; a new message
slides in over 180ms; a sheet rises over 260ms. Nothing else moves: no hover lifts, no bouncing,
no decorative loops. Durations and easings come from the tokens.

**Accessibility floor.** Not optional, and checked on every screen:

- Focus order follows the bar (back, title, actions), then the body top to bottom, then the footer.
- Every target is at least 44×44px, including icon buttons on a phone.
- Everything works with a keyboard alone. Focus is always visible. A sheet or dialog traps focus
  and gives it back to what opened it.
- Under "reduce motion" nothing animates: avatars stand still, sheets appear, dots stop. The words
  ("Working…") still say what is going on.
- Colour is never the only signal. A state has words; a count has a label for screen readers.
- One `h1` per screen (the bar's title). Group headings are `h2`.
- Works in light and dark, and at 360px wide with no sideways scrolling.
- Hover is an overlay, selected is a fill, so a hovered selected row still reads as selected.
  Check every `:hover` you write against its selected state.

---

## 6 Building blocks

Build with these. If a part is missing, add it to the kit as a new component folder (generic) or
to `apps/web/src/components/` (needs the router or the API) and document it here, rather than
styling one-off markup in a screen. Each kit component has a `USAGE.md` beside it with every prop.

### In the app: `apps/web/src/components/`

**`PageScaffold`** — the start of every routed screen. It is the kit's `Screen` wired to the
router: it places back, sets the browser tab title, and puts the primary action where the width
calls for it.

```tsx
import { PageScaffold } from "../../components/PageScaffold";

<PageScaffold
  title="Skills"
  back="/settings"                                    // the parent; omit on the four roots
  description="Know-how you write once and give to any agent."
  primaryAction={{ label: "New skill", to: "/skills/new" }}   // or onClick: () => setOpen(true)
>
  …
</PageScaffold>
```

Also takes `subtitle`, `media` (an avatar before the title), `actions` (icon buttons at the end of
the bar), `titleAction` (makes the title a button), `footer` (pinned: a form's Save bar),
`width` (`reading` | `wide` | `full`), `padded`, and `backOn="phone"` (the thread).

**`LinkRow`** — a row that navigates inside the app.

```tsx
import { LinkRow } from "../../components/LinkRow";

<LinkRow to="/settings/credentials" icon={<Icon icon={KeyIcon} />} label="Keys & logins"
         description="What your agents sign in with" value={3} />
```

**`QueryView`** — loading, error and empty for anything that comes from the API.

```tsx
<QueryView query={skills} label="skills"
           empty={{ icon: <Icon icon={SparkleIcon} />, title: "No skills yet", description: "…", action: <Button>…</Button> }}>
  {(list) => <RowGroup>…</RowGroup>}
</QueryView>
```

**`Disclosure`** — the one "Advanced" section of a form: `<Disclosure summary="Advanced">…</Disclosure>`.

**`Section`** — a titled stretch of a long form or page: an `h2`, one muted line, the content.
`quiet` is the small heading over a list. Both editors and the plugin page use it; do not write
another `__section` class.

```tsx
<Section id="skill-what" title="What it knows" description="Written once, used by any agent.">…</Section>
```

**`LeaveGuard`**, **`LeaveDialog`** — "Leave without saving?". `<LeaveGuard dirty={changed} />`
anywhere in a form asks before any navigation that would lose work. `LeaveDialog` is the same
question for a leave you start yourself (a Cancel button, a link out of an editor).

**`Moment`** — the full-screen beat after something was made ("Meet Scribe", "Fact check is
saved"): a mark, a title, one line, one next step. The mark pops once and stands still under
reduced motion. Use it for a first, not for every save.

**`WritingHelp`** — everything around "Write it for me": `SuggestionWorking`, `SuggestionCard`
(what would change, as a line diff, with Use it / Keep mine), `WritingHelpOff` (no model-routing
key: said once per device in plain words, with the way to add one and a hand-written way on) and
`WritingHelpFailed`. `helpIsOff(err)` tells the two failures apart. A suggestion never overwrites
the owner's text until they accept it.

**`CopyLine`**, **`copyText`** — one line the owner must type somewhere else (a command, an
address), shown exactly, with Copy. `copyText(text)` resolves to whether it worked; it cannot on
plain http, so always say so when it returns false. Never call `navigator.clipboard` directly.

**`BackButton`** — the bar's back arrow. When the chat list is out of sight (a phone, or a tablet
screen that took the whole width) it carries the number of chats that want you, in the warning
colour if one is asking for an OK. `PageScaffold` places it; you do not use it.

**`NotFound`**, **`RouteError`** — already wired in the router; you do not use them.

Hooks and helpers, in `apps/web/src/lib/`:

| From | What | Use it for |
| --- | --- | --- |
| `viewport` | `useIsPhone()`, `useViewport()` | picking a control by width; layout itself stays in CSS |
| `back` | `useGoBack(parent)` | a Cancel button that behaves like back |
| `waiting` | `wantsYou(thread)`, `useWaitingElsewhere()` | the one definition of "needs you" (unread, or waiting for an OK). The strip, the dock, the back arrow and the list all read it |
| `visible` | `usePageVisible()` | "the owner can see this": nothing is marked read in a hidden tab |
| `skills` | `skillTitle(name)`, `skillSlug(text)` | a skill's name as people read it ("Fact check"), never its file name (`fact-check`) |
| `diff` | `lineDiff(before, after)`, `hasChanges()` | a line diff for a suggestion or a change list |

Words that are decided once and reused:

- **An agent's question** is answered **Allow** / **Not now** / **Always allow**. "Not now" always
  means no (and the agent may ask again). A way out that leaves the question open is "Decide
  later". A sheet the owner opened themselves closes with "Cancel".
- **Sheet and dialog footers**: the quiet way out first, the primary last. On a phone they stack
  with the primary on top.
- **What an agent is doing** is a sentence, never a tool name: `stepWords()` in
  `routes/chat/steps.ts` turns every step into words ("Reading its notes", "Building the site").
  A new tool gets a line there.
- **A page in a chat** is `routes/chat/PageCard.tsx`: it reads the page itself, so it says Draft,
  Waiting for your OK or Live as things are now, not as they were when the message was sent.
- **A workspace is a "folder"** in every label, title and message. "Scratch" is never shown.

### In the kit: `@polvo/ui`

```tsx
import { Screen, Sheet, Fab, RowGroup, NavRow, FormField, FormStack,
         ChatList, ChatRow, Dock, DockItem, CountBadge, TypingDots } from "@polvo/ui";
```

| Component | What it is | Use it for |
| --- | --- | --- |
| `Screen` | bar + scrolling body + pinned footer + floating slot | only through `PageScaffold` |
| `RowGroup` | related rows on one surface, with a heading and a note | settings lists, sections of a form, facts on a profile |
| `NavRow` | icon, label, one line, value, chevron or a control | every "goes somewhere" or "does one thing" row (`LinkRow` for routes) |
| `FormField`, `FormStack` | label, help and error around a control that has none; the one-column form | switches, segmented choices, pickers. `Input`, `Textarea` and `Select` already bring their own label |
| `Sheet` | a short task over the current screen; bottom sheet on a phone | see "page, sheet or side panel" |
| `Fab` | the floating "add one" | only through `PageScaffold`'s `primaryAction` |
| `ChatList`, `ChatRow` | the chat list and its rows | the chat list; also any "pick an agent" list |
| `Dock`, `DockItem` | the phone's five places (the wide-screen strip is built in `layout/MainDock.tsx`) | the shell only |
| `CountBadge` | a count or a dot | unread, things waiting. A state word is a `Badge` |
| `TypingDots` | three moving dots | "the other side is busy" |

A section of a form:

```tsx
<FormStack onSubmit={save}>
  <Input label="Name" value={name} onChange={…} />
  <Textarea label="What should it be good at?" hint="A sentence or two. You can change it later." … />
  <RowGroup title="Where it shows up">
    <FormField layout="row" label="In your chats" description="Off: only other agents can ask it.">
      <Switch checked={direct} onCheckedChange={setDirect} />
    </FormField>
  </RowGroup>
  <Disclosure summary="Advanced">
    <FormField label="Thinks with"
               description="The program the agent thinks with (Claude Code, Cursor). Leave it and polvo picks.">
      <SegmentedControl … />
    </FormField>
  </Disclosure>
</FormStack>
```

A short task in a sheet:

```tsx
<Sheet open={open} onClose={close} title="Rename space"
       footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
                 <Button variant="primary" onClick={save}>Save</Button></>}>
  <Input label="Name" value={name} onChange={…} />
</Sheet>
```

Already in the kit and still the right choice: `Button`, `IconButton`, `Input`, `Textarea`,
`Select`, `Switch`, `SegmentedControl`, `Menu`, `ConfirmDialog`, `Banner`, `EmptyState`,
`SkeletonList`, `Badge`, `AgentAvatar`, `SidePanel`, `Markdown`, toasts. Never a raw `<select>`,
`<input>` or `<button>` where one of these exists, and every scrolling element carries the
`polvo-scroll` class. A raw `<button>` is right only for a surface that is itself the content (a
message bubble, a step in a run, a face to pick); it then needs its own `:focus-visible` rule.

`Markdown` takes `topHeading` (default 1): pass 2 or 3 when the text sits under a screen's own
headings, so the page keeps one `h1` and an agent's "# Title" does not shout over the bar.

`AgentAvatar` is how an agent says how it is, at every size. It is drawn by the Polvo character
engine. `state` is `idle`, `thinking`, `working`, `needs-you`, `done`, `failed`, `sleeping` or
`talking` (the old `waiting` and `error` still mean `needs-you` and `failed`); `mood` applies while
idle. Say the state in words next to it too, with `StatusPill`. Never put it on a consent surface.
Full rules: `packages/ui/DESIGN-A.md`. The chat list, the
thread's header and the thread itself must agree: `rowStatus()` in `layout/Roster.tsx` and
`faceOf()` in `routes/chat/ThreadScreen.tsx` are the two places that decide, and both are tested.
Small sizes draw fewer details by themselves; do not pass a size-specific face.

Data: a screen calls `apps/web/src/api/*` and nothing else. It never imports `src/mock`.

---

## 7 Screen inventory

Every route is registered and points at a file in the folder its step owns. "Stand-in" meant a
placeholder screen when the parallel steps began (none is left, and the placeholder is deleted); "plain" means a working screen from the prototype that still needs design.

### `proto-chat` — `routes/chat/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/` | Home | built | On a phone this *is* the chat list (the shell shows the list; nothing to design in the stage). On wider screens: the team, standing by, each one a tap away. | Become a dashboard: no stats, no feed, no composer that asks "which agent?". |
| `/chat/:threadId` | Thread | frame built, inside is plain | Feel like one endless conversation with someone who is there. Show what the agent is doing right now without making the owner read tool noise. | Show sessions, segments, harness or model names unless asked. No second header. |
| `/chat/:threadId/work/:sessionId` | Handed-off work | plain | Let the owner see what a helper agent did, read-only, and get back to the thread. | Offer a message box: you talk to the agent you asked. |

### `ui-onboarding` — `routes/auth/` (outside the frame: no list, no strip, no dock)

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/welcome` | First run | built | Get from nothing to talking with your main agent: owner, the main agent (name, look, personality), its team, space name, a check that a program to think with is ready. One question per step. See `routes/auth/DESIGN.md`. | Ask for anything that can wait until Settings. Show a step the owner cannot act on. |
| `/sign-in` | Sign in | plain form | Two fields and a button. | Offer sign-up: there is one owner. |

### `ui-agent-profile` — `routes/agents/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/agents` | Agents | plain | Show everyone, including agents with no chat row, and make adding one obvious. | Repeat the chat list: no last message, no unread. |
| `/agents/:agentId` | Profile | plain | Say who this is and what it can do in words an owner would use; lead to Message and to Edit. | Be a form. Show raw instructions or tool ids above the fold. |

### `ui-agent-editor` — `routes/agents/editor/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/agents/new`, `/agents/:agentId/edit` | Agent editor | stand-in | Make a good agent from a name and one sentence; everything else has a default. | Show the program it thinks with, model or tool lists outside "Advanced". |

### `ui-skills` — `routes/skills/` · `ui-skill-editor` — `routes/skills/editor/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/skills` | Skills | plain | Explain in one line what a skill is, list them, say who uses each. | Look like a file browser. |
| `/skills/:skillId` | Skill | plain | Let the owner read the skill as a document and see which agents have it. | Edit in place. |
| `/skills/new`, `/skills/:skillId/edit` | Skill editor | stand-in | Be a comfortable place to write a page of instructions. | Ask for metadata before the writing. |

### `ui-team` — `routes/team/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/team` | Who can ask whom | plain | Make "this agent may hand work to that one" visible at a glance and changeable in one gesture. Work at 360px (a list is fine there). | Say "edge", "node" or "graph". |

### `ui-plugins` — `routes/plugins/` · `ui-market` — `routes/market/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/plugins` | Plugins | plain | Show what is switched on and what each adds, in the owner's words. | Lead with version numbers. |
| `/plugins/:pluginId` | Plugin | stand-in | Say what it adds, what it needs from the owner, and hold its settings. | Hide a missing key behind a generic error. |
| `/plugins` (Marketplace section) | Marketplace | plain | Make it easy to find one useful ready-made agent, skill or routine and add it. Under Installed; `/market` redirects here (#624). | Feel like an app store with ratings and noise. |
| `/plugins/catalog/:entryId` | Listing | stand-in | Show exactly what adding it will put in this space, then one button. | Add anything without saying what. |

### `ui-automations` — `routes/automations/` · `ui-automation-editor` — `routes/automations/editor/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/automations` | Automations | plain | Show what runs by itself, whether it is on, and how the last run went. | Show the steps inside each one. |
| `/automations/:automationId` | Automation | plain | Read as a sentence: "when this, do that". Run it now; see recent runs. | Be the editor. |
| `/automations/:automationId/runs/:runId` | Run | stand-in | Show what one run did, step by step, and where it stopped if it failed. | Dump raw output first. |
| `/automations/new`, `/automations/:automationId/edit` | Automation editor | stand-in (`focus`) | Let a newcomer build "every morning, ask Researcher for a digest" without learning a tool. | Open on an empty canvas with a palette of node types. |

### `ui-pages` — `routes/pages/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/pages` | Pages | plain | Show what exists and what is live. | Offer "new page": agents make pages, in a chat. |
| `/pages/:pageName` | Page | plain | Show the live address, let the owner publish a version or take the page down. | Say "deploy" where "version" will do. |

### `ui-settings` — `routes/settings/`

| Route | Screen | Now | Must | Must not |
| --- | --- | --- | --- | --- |
| `/settings` | Settings home | built | Lead to everything tucked away, each row explained in a line. Order and words come from `layout/destinations.ts`. | Hold any setting itself. Grow a search box (that is the jump sheet). |
| `/settings/general` | General | plain | Theme; the space's name. | Collect unrelated odds and ends. |
| `/settings/spaces` | Spaces | stand-in | List spaces, show the current one, rename, add. | Explain multi-tenancy. |
| `/settings/workspaces` | Folders | plain | Say what a workspace is, list them, add one. | Assume the owner knows git. |
| `/settings/credentials` | Keys & logins | plain | Reassure (kept encrypted, never shown again), list, add. | Ever show a secret. |
| `/settings/budgets` | Budget | stand-in | Show what was spent this month and set the limits where agents stop and ask. | Show token counts. |
| `/settings/about` | About | built, plain | Who is signed in, version, where it runs, sign out. | — |

Any unknown address shows "Not found" inside the frame with one button home.

---

## 8 Who owns which file

The parallel steps are over: fourteen screens were designed at once, four builders wired them to
the real server, and one pass (`ux-polish`) then went over the app as a single thing. From here
the app has one owner at a time, and these rules replace "nobody touches the shared files".

- **A screen** still lives in the folder named in section 7 and exports its routes from that
  folder's `index.tsx`; `router.tsx` spreads them. A heavy screen is loaded on first use from its
  own `index.tsx` (see `routes/automations/editor/index.tsx`), with the same bar while it arrives.
- **Shared parts are now open for change, with one rule: change the part, not a copy.** If two
  screens need the same thing, it moves to `apps/web/src/components/` (needs the router or the
  API), `apps/web/src/lib/` (a hook or a helper) or `packages/ui` (generic, with a `USAGE.md`
  line and a test), the copies are deleted in the same change, and section 6 gains a paragraph.
  A screen's own CSS file holds only what is particular to that screen.
- **`layout/*`** (the frame, the chat list, the strip and the dock, the jump list in `destinations.ts`) is one
  thing. A change to a label there is a change to the words in section 5: update both.
- **Words** in section 5's table and section 6's "decided once" list are the source. A screen
  that needs a new word for one of ours adds a row there first.
- **Data**: a screen calls `apps/web/src/api/*` and nothing else. Each domain's contract lives in
  `packages/shared` and its mock mirror in `apps/web/src/mock` (see that folder's README); a
  change to either belongs to whoever changes the server, never to a screen pass. Anything that
  exists only in the mock is shown behind `isMockTransport()`.
- **Tests travel with the part.** A moved or shared piece has a test where it lives
  (`apps/web/test/shared-pieces.test.tsx`, `packages/ui/test/*`); a decided wording has one
  assertion somewhere, so it cannot drift back.
- Want the whole tablet width? Set `handle: { focus: true }` on your route (see `RouteHandle` in
  `layout/Shell.tsx`). The back arrow then carries the "needs you" count by itself.

---

## 9 Considered and rejected

One concept shipped. These were drawn, weighed and dropped; there is no toggle between them.

**One list, with Automations and Pages pinned as rows at the top and a gear for Settings.** The
purest messenger look, and the first idea. Dropped because the pinned rows read as chats, scroll
out of reach on a phone, and leave Settings as a small icon newcomers do not find.

**A hamburger drawer.** Dropped because it hides the only three destinations there are behind a
tap, and a drawer that slides over a chat list is the "basic SaaS" feeling this redesign exists to
remove.

**An icon rail, then the list, then the content (three columns).** Familiar from Slack and
Discord. Dropped because it reads as a work tool, spends a column on four icons, and makes the
phone layout a different app from the desktop one.

**A dock that swaps the whole left pane, as desktop messengers do** (the list becomes the Settings
list, content opens on the right). Dropped for two reasons. The agents disappear whenever you are
in Settings or Automations, which is exactly when you want to notice that one needs you. And it
forces every list screen into a 340px column while its details live in another pane, so each
designer would have to design for two panes at once.

**The command palette as the main way around.** Dropped as primary: nobody new discovers Ctrl+K.
Kept as the jump sheet, an accelerator.

**Gestures as the way to act on a row** (swipe to mute, long-press for a menu). Deferred. They are
invisible, and a row has nothing to act on yet. If they come, each action also exists in the
thread's "…" menu.

**The agent's profile as a side panel next to the thread.** Dropped: it would exist in two places
(panel on desktop, page on a phone) and every profile feature would be built twice. A page works
at every width, and on desktop the chat list beside it still shows the agent's row lit.

**A space chip in every header.** Dropped as clutter. The space's name sits above the chat list,
which is on screen at every width except deep screens on a phone.

Three smaller choices worth knowing, because they differ from the plan as first written:

- **Every automation that is switched on has a thread**, not only installed ones. "It runs by
  itself, so it reports in your chats" is a rule an owner can predict.
- **There is no list of past chats.** One thread per agent replaces "new chat", "all chats" and
  the agent picker.
- **Agents that only take delegated work have no row**, though their thread exists.
