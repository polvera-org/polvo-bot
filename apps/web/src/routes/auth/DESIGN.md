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

polvera, the teacher octopus in a wizard hat and round glasses, hosts the whole flow (`Host`, with
the kit's `Polvera`: the brand's own character engine on a transparent canvas). Nicolas, on the
first version: "the copy and sizes here is weak. Let's make it way more concise, and replace this
octopus with our polvera mascot … bigger and more concise text, the recognizable mascot and nice
animations." So:

- **Big and short.** Each step's question is printed big on the page in the display face (no
  bubble, no box), with at most one short line of help under it. Two-line questions put the second
  line in the accent. The question is the screen's `h1`.
- **polvera hosts.** Hero size on the hello step (about 300 px, centred), then a companion beside
  the question (160 px; 104 px on a phone). It stays mounted across steps and only changes size.
  Only polvera wears the hat and glasses: the main agent and its team are plain octopuses
  (`AgentAvatar`). Once the main agent has a face (from the team step on), it stands beside
  polvera, and it smiles at the end.
- **polvera reacts** (cues on `Polvera`): a wave on hello and on sign in, a tip of the hat when a
  step is done, thinking while it checks or finishes, a shrug when nothing is ready or something
  failed, a celebration on the last step. Its mouth moves over each question, silently. Under
  reduced motion it is one still frame whose face still changes.
- **Motion** (CSS, the kit's tokens, all off under reduced motion): the words slide in from the
  side you are moving to (260 ms); the answers rise in one after another (30 ms apart, 180 ms
  each, done by 300 ms); a chosen face lifts a little; a check pops in; the progress track fills.
- **Focus without a ring on the question.** When a step has nothing to type, focus goes to its
  question so a screen reader starts there. That heading is focusable from script only
  (`tabIndex={-1}`) and never draws a ring: it isn't a control. Every control keeps its ring.

## The steps (one question each)

1. **Hello**: "Hi, I'm polvera. / Let's get you set up." and "Your own team of AI agents, running on
   this computer." The bar says _About a minute_ over an empty progress track. _Let's start_, wide.
2. **You** ("First, who are you?" / "Your account stays on this computer."): name, email ("You'll
   sign in with it."), password (with _Show password_; "8 characters or more.", counting down while
   short, then "Long enough.").
3. **Main agent** ("Meet your main agent." / "The one you'll talk to. Change it any time."), only
   when `GET /setup` carries `lead`: a live preview on top (its octopus, its name, one line in its
   voice, arriving like a new message), then
   - _Name_, prefilled with the template's (`Otto`), and _Another name_ cycling through friendly
     names (Mara, Theo, Iris…). A ready-made agent's name is refused, because a hand-off finds
     teammates by name.
   - _Face_: six octopuses by avatar seed in a radio grid (three a row on a phone), and _More
     faces_, which keeps the chosen one first and deals new ones beside it.
   - _How it talks_: five personalities as rows (label + a few words), each a set of the agent
     editor's traits, one per group, so Settings shows and edits them as usual. Warm & encouraging
     (warm, steady, keeps posted; the default), Calm & thorough (plain, thorough, asks first),
     Quick & direct (plain, quick, gets on with it), Playful (playful, steady, keeps posted),
     Polished & precise (formal, thorough, keeps posted).
4. **Its team** ("Who's on Mara's team?" / "Mara hands them the work. Pick any."): the four starters
   (Pixel, Juno, Scout, Quill) as a pick-any list with their octopus and job, **all picked by
   default**: the main agent is only as useful as the team it can hand work to, an agent costs
   nothing until it is asked something, and each one is a tap to drop here or in Settings later.
   Picking none is allowed ("Mara works alone for now.").
5. **Space** ("Nice to meet you, Ana. / Name your first space." / "One project, with its own agents
   and chats."): three name ideas made from the owner's name (`Ana's company`, `Side project`,
   `Home`).
6. **Setup code** ("Your setup code, please." / "It proves this copy of polvo is yours."), only when
   `GET /setup` says `tokenRequired`; the hint says where it is (`POLVO_SETUP_TOKEN` in `.env`).
7. **This computer** ("This computer is ready." or "Your agents need a program to think with." /
   "Like Claude Code or Cursor. polvo only looks; it never installs one."): each program in plain
   words (_Claude Code is installed and signed in_ / _installed but not signed in_ + what to run /
   _not installed_, "Optional" once another is ready). _Check again_ is always there. With nothing
   ready, _Check again_ becomes the primary and _Continue without one_ the secondary, with an honest
   line that agents answer once one is ready.
8. **Ready** ("Mara is ready to meet you." / "Tap a row to change it."): a summary of the answers as
   rows (You, Main agent, Its team, First space, Thinks with), then the first message to the main
   agent, prefilled and editable: it asks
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
- **A conversation in speech bubbles**, a plain agent octopus asking (the first version). Rejected
  after review: the bubble read like an input field, the copy ran long and small, and the host
  wasn't recognisably ours.
- **Chosen: polvera hosting, one step per screen**, the question printed big beside it and the
  owner answering. Keeps one column at every width and makes each step's one question the heading.

## States

- Loading the setup status: skeleton rows (the guard has usually fetched it already).
- Can't reach the server: banner with _Try again_.
- Progress: a short track in the top bar that fills as you go, with _Step 2 of 6_; on the hello step
  it is empty and says _About a minute_.
- Back: always on the left; the browser's back and the phone's back gesture do the same (the step is
  in the address, `?step=space`). Going back never loses an answer.
- Reload mid-way: answers come back from this tab's `sessionStorage` (`polvo.welcome.v2`: the main
  agent's name, face, personality and team too) except the password and the setup code, which are
  never stored. If the password is needed, the you step opens
  with "Picking up where you left off" and _Continue_ jumps back to the furthest step reached.
- A deep link past an unanswered step opens that step instead.
- Phone (under 480 px): polvera stays beside the question at 104 px; actions stack full width,
  primary on top.
- Wide desktop: the column stays 560 px, centred on the paper.
- No 2D canvas (or the engine fails to load): polvera's still mark (hat and glasses) stands in.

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
- `AuthFrame` + `Host`: the outside-the-frame page and polvera asking. polvera itself is the kit's
  `Polvera` (shared with the landing page).
