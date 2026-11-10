# First run and sign in: `/welcome` and `/sign-in`

## Who, and what for

**First run.** The owner, on a fresh install, usually straight from the landing page's "Open the app".
They came to try polvo, so the job is to get them talking to their main agent within a minute, not
to configure anything. Primary action on every step: _Continue_ (the last one: _Say hi to Otto_, or
whatever they named it).

**The main agent first.** Nicolas, after testing setup live: "on our onboarding we're forced to pick
one of the worker agents, when we should be actually setting up our orchestrator". So setup makes
the one you talk to (in code the _lead_, on screen "your main agent"), then its team. Workers are
never the first thing you meet.

**Sign in.** The same owner on a new device or after signing out. Two fields and a button. There is
one owner, so there is no sign-up anywhere.

## What they see first

An octopus and a speech bubble, the way the app talks everywhere else: each step's question is a
message from an agent (`Guide`), the answer is a short form under it. The question is the screen's
`h1`. The bubble slides in like a new message (180 ms; it simply appears under reduced motion). The octopus is a
plain agent (no hat, no glasses) with a mood per step; once the main agent has a face, the guide
_becomes_ it: it asks for its own team ("I'm Mara. Who should be on my team?") and the rest, so the
face you choose is the face that greets you at the end (the small delight).

## The steps (one question each)

1. **Hello**: what polvo is in two lines, that it stays on this computer, and the five things it will
   ask. _Let's start_.
2. **You**: name, email, password (with _Show password_). Help says the account lives on this machine
   only, the password needs 8 characters and counts down while short, and a forgotten one is reset
   from a terminal here.
3. **Main agent** ("Now, meet your main agent."), only when `GET /setup` carries `lead`: a live
   preview on top (its octopus, its name, one line in its voice), then
   - _Its name_, prefilled with the template's (`Otto`), and _Suggest another name_ cycling through
     friendly names (Mara, Theo, Iris…). A ready-made agent's name is refused, because a hand-off
     finds teammates by name.
   - _Its face_: six octopuses by avatar seed in a radio grid (three a row on a phone), and _Show
     other faces_, which keeps the chosen one first and deals new ones beside it.
   - _How it talks_: five personalities as rows (label + one line), each a set of the agent editor's
     traits, one per group, so Settings shows and edits them as usual. Warm & encouraging (warm,
     steady, keeps posted; the default), Calm & thorough (plain, thorough, asks first), Quick &
     direct (plain, quick, gets on with it), Playful (playful, steady, keeps posted), Polished &
     precise (formal, thorough, keeps posted).
4. **Its team**: the four starters (Pixel, Juno, Scout, Quill) as a pick-any list with their octopus
   and job, **all picked by default**: the main agent is only as useful as the team it can hand work
   to, an agent costs nothing until it is asked something, and each one is a tap to drop here or in
   Settings later. Picking none is allowed ("Mara works alone until you add someone").
5. **Space**: "What should we call your first space?", one line on what a space is, three name ideas
   made from the owner's name (`Ana's company`, `Side project`, `Home`).
6. **Setup code**, only when `GET /setup` says `tokenRequired`: where to find it (`POLVO_SETUP_TOKEN`
   in `.env`) and why it is asked.
7. **This computer**: each program to think with, in plain words (_Claude Code is installed and
   signed in_ / _installed but not signed in_ + what to run / _not installed_, "Optional" once another
   is ready). _Check again_ is always there. With nothing ready, _Check again_ becomes the primary
   and _Continue without one_ the secondary, with an honest line that agents can't answer until then.
8. **Ready**: a summary of the answers as rows (You, Main agent, Its team, First space, Thinks with;
   tap one to change it), then the first message to the main agent, prefilled and editable: it asks
   it to say in a few lines what it and its team can do, ask two or three questions about the
   business, and suggest a first thing to do (no blanks to fill in). _Say hi to Mara_ creates
   everything, sends it and opens the main agent's chat, which heads the chat list. _Open the chat
   without sending_ is the quiet option. With no program ready, the message box is replaced by
   "Mara's chat will be waiting".

What finishing makes (`POST /setup` with `lead` and `team`): the team from the catalog, each with
its chat; the main agent from `core/lead`, renamed, with the chosen face and the personality's
traits written into its instructions' style block; a line "Mara can ask X" to each team member; its
chat opened last so it is on top. On a catalog without a main agent the main-agent step is skipped
and the app opens on the first agent picked.

**Later, on an install set up before this**: the main agent is a ready-made agent in the market
(first on the shelf, "The one you talk to"); added there, it can be renamed and given traits in its
editor, and its lines drawn on the team screen.

The account is created only at the last step, in one request (AUTH-1: once). Errors there: wrong
setup code → back on that step with the message under the field; already set up → a banner with _Go
to sign in_; anything else → _Try again_ with every answer kept.

## Layouts considered

- **One long form** (the old screen). Fast for a power user, but it is a wall for a newcomer, it hides
  the harness check, and "one question per step" is the brief.
- **A wizard in a card with a side rail of steps.** Familiar SaaS onboarding. Rejected: it reads as a
  "basic SaaS" form, and the rail costs the 360 px layout.
- **Chosen: a conversation, one step per screen**, a guide asking and the owner answering. It fits a
  chat app, keeps one column at every width, and makes each step's one question the heading.

## States

- Loading the setup status: skeleton rows (the guard has usually fetched it already).
- Can't reach the server: banner with _Try again_.
- Progress: _Step 2 of 5_ with small dots in the top bar; none on the hello step.
- Back: always on the left; the browser's back and the phone's back gesture do the same (the step is
  in the address, `?step=space`). Going back never loses an answer.
- Reload mid-way: answers come back from this tab's `sessionStorage` (`polvo.welcome.v2`: the main
  agent's name, face, personality and team too) except the password and the setup code, which are
  never stored. If the password is needed, the you step opens
  with "Picking up where you left off" and _Continue_ jumps back to the furthest step reached.
- A deep link past an unanswered step opens that step instead.
- Phone (under 480 px): the octopus sits above the bubble; actions stack full width, primary on top.
- Wide desktop: the column stays 520 px, centred on the paper.

## Keyboard

Fields get focus when a step opens; a step without fields focuses its question. Enter continues from
any field. The faces and the personalities are real radio groups (arrows choose); the team is a
list of real checkboxes (Space ticks). The order is question, fields, Back, the secondary action,
the primary. Nothing needs a pointer.

## Words

"main agent" and "the one you talk to" (never lead or orchestrator on screen), "team", "program to
think with" (never harness), "space" with its gloss, "teammate", "setup code", "chat".
No "session", "deploy", "tenant". Checked against the glossary in `docs/design/ux.md`.

## Under "Advanced"

Nothing. Everything that can wait (workspaces, keys & logins, budgets, more agents) waits for Settings.

## Built here, for the kit later

- `PasswordField`: `Input` with a show/hide button inside the field (the kit's `Input` has no trailing
  slot yet).
- `ChoiceList`: a radio group drawn as roomy rows with a check (the kit has no radio). `CheckList`:
  the same rows over checkboxes, with a rounded-square check. `FacePicker`: a radio grid of avatar
  seeds. All three keep native inputs underneath, visually hidden.
- `AuthFrame` + `Guide`: the outside-the-frame page and the "octopus asks" bubble.
