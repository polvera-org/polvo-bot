# First run and sign in: `/welcome`, `/start` and `/sign-in`

## Who, and what for

**First run.** The owner, on a fresh install, usually straight from the landing page's "Open the app".
They came to try polvo, so the job is to get them talking to their main agent within a minute, not
to configure anything. Two screens before the account (`/welcome`), at most two after it
(`/start`), and a screen with nothing to do is not shown. Primary action: _Continue_ before the
account, _Say hi to Ori_ (or whatever they named it) at the end.

**Who is who.** Polvo is the app's mascot and the host of setup: it greets, says it will set up
your main agent, and walks you through. The main agent is its own character, the agent you talk
to, named Ori on a new install and renameable. Setup's copy never has Polvo speak as the main
agent, and never calls the main agent Polvo; the landing page (`apps/www`) says the same.

**The main agent first.** An earlier setup made the owner pick one of the worker agents before
anything else. Testing it live showed that was backwards: the first thing to set up is the agent
you talk to. So setup makes that one (in code the _lead_, on screen "your main agent"), then its
team. Workers are never the first thing you meet.

**Sign in.** The same owner on a new device or after signing out. Two fields and a button. There is
one owner, so there is no sign-up anywhere.

## What they see first

Direction A, the look of the landing page (`packages/ui/DESIGN-A.md`): paper, ink, sky for Polvo
and the conversation, nothing boxed. The first screen is the landing's onboarding mock made real.

Polvo hosts the whole flow (`Host`, with the kit's `PolvoCharacter` and `alive`: the same idle
play, gaze and reach as the landing's hero). The first version's copy was long and its type
small. This one follows the landing page: bigger and shorter text, the mascot people recognise,
and motion that means something. So:

- **Big and short.** Each step's question is printed big on the page (Figtree 800, no bubble, no
  box), with at most one short line of help under it. A two-line question says one line at about
  half the size: size ranks them, not colour. The question is the screen's `h1`.
- **Polvo hosts, standing over the question** on the column's left edge, as in the mock. Companion
  size (104 px; 88 px on a phone), so the first screen's form starts above the fold on a phone. It stays mounted across
  steps and only changes size. It follows the pointer, plays when left alone and hops when tapped.
- **Polvo hosts; from the main-agent step, the main agent is on stage.** The hello is Polvo's, in
  Polvo's own look, on the first screen. Polvo's look is also
  the main agent's default look, but the main agent is a separate agent, named Ori on a new
  install. From the main-agent step on, the figure over the question is that agent, with the name
  and the look picked there, live, to the end, `/start` included ("Mara, idle"). One figure on
  stage at a time: there is never Polvo with a stand-in beside it. Going back to the first screen
  shows Polvo again.
- **It reacts.** In the hello it waves and says the greeting; each word lights as it is spoken and
  the name is underlined in sky, as in the landing's hero. On every other step it mouths the
  question, silently. Its state is an expression of the engine, and is in its accessible name:
  _thinking_ while it checks or saves, _needs you_ when no program is ready, _failed_ when
  something broke, _happy_ (with a hop) on _Say hi_, _done_ once the account is saved. Under reduced
  motion every state is one still pose, the hello is the wave itself, and nothing is spelled out.
- **Motion** (CSS, the kit's tokens, all off under reduced motion): the words slide in from the
  side you are moving to (260 ms); the answers rise in one after another (30 ms apart, 180 ms
  each, done by 300 ms); a new look pops in; a check pops in.
- **Nothing boxed.** Lists are rows ruled by hairlines that bleed to the gutter (the kit's
  `RowGroup`, and `ChoiceList` / `CheckList` here). A chosen row is the sky fill plus an ink check;
  hover and press are overlays on top, so a hovered row still reads as chosen in both themes.
- **Sky moves you on.** _Continue_, _Say hi to …_ and _Sign in_ are sky buttons
  (`variant="sky"`): conversation, not consent. The deal under the first screen's form keeps clear
  of the character. _Connect_ is where a key may be pasted: the connect piece itself
  (`components/programs/ConnectProgram`) is words, fields and buttons, with no face in it; the host
  stays above the question, outside the piece.
- **Bigger words to type into.** Fields are 48 px tall with 16 px text (a phone doesn't zoom in).
- **Focus without a ring on the question.** When a step has nothing to type, focus goes to its
  question so a screen reader starts there. That heading is focusable from script only
  (`tabIndex={-1}`) and never draws a ring: it isn't a control. Every control keeps its ring.

## The steps

Before the account, `/welcome` (the step is in the address: `?step=lead`):

1. **You** ("Hi, I'm Polvo! / First, who are you?"): Polvo waves and says the greeting. Name, email
   ("You'll sign in with it."), password (with _Show password_; "8 characters or more.", counting
   down while short, then "Long enough."). The setup code, only when `GET /setup` says
   `tokenRequired`, as a write-only field: "The setup code from the install. The link it printed
   fills it in for you." The installer's claim link carries it after `#` (`/welcome#code=…`): read
   once into the field, then taken out of the address. _Continue_ (sky), and under it _About a
   minute_ in mono. Then, past one hairline, **the deal**: three lines printed on the page with a
   check each, in plain third person, no box and no character in it. Each is something the app
   does today, in the landing's words: "Your chats and your account live on this computer." /
   "Publishing and sending wait for your OK." / "You see what each job cost, and agents stop at
   the limits you set."
2. **Main agent** ("Meet your main agent." / "The one you'll talk to. Rename it any time."), when
   `GET /setup` carries `lead`. Everything is prefilled, so _Continue_ is enough. The host itself
   is the live preview of the look. Under the question, how it shows up in a chat, printed as the
   chat prints a message (small avatar, name, one line in its voice), then
   - _Name_, prefilled with the template's (`Ori` on a new install), and _Another name_ cycling through friendly
     names (Mara, Theo, Iris…). A ready-made agent's name is refused, because a hand-off finds
     teammates by name.
   - _Look_: six characters drawn by the engine from avatar seeds, in a radio grid (three a row
     under 560 px), each on the page with no tile; the chosen one gets the sky fill and an ink
     edge, smiles, and is the only one that moves. First Polvo's own (the template's seed), then
     five fixed seeds, one crayon and one accessory each, none a crayon the ready-made team wears:
     coral with a sprout, moss with a beret, sand with a pencil, stone with glasses, lilac with a
     cap. _More looks_ keeps the chosen one first and Polvo's own on offer, and deals new ones,
     one crayon each. Each radio is named for a screen reader ("Look 3: moss with a beret"). What
     is saved is the seed (`lead.avatarSeed`), so the look is the same drawing on every screen.
   - _How it talks_: five personalities as rows (label + a few words), each a set of the agent
     editor's traits, one per group, so Settings shows and edits them as usual. Warm & encouraging
     (warm, steady, keeps posted; the default), Calm & thorough (plain, thorough, asks first),
     Quick & direct (plain, quick, gets on with it), Playful (playful, steady, keeps posted),
     Polished & precise (formal, thorough, keeps posted).
   - **Its team**, one row: "Ori starts with a team of four" / "Iza, Ayan, Vero and Mila" /
     _Change_. All four starters are picked unless _Change_ is opened: the main agent is only as
     useful as the team it can hand work to, and an agent costs nothing until it is asked
     something. _Change_ opens a sheet ("Who's on Ori's team?") with the starters as a pick-any
     list with their engine avatar and job; the ones picked smile. Picking none is allowed ("Ori
     works alone for now."). With Vero or Ayan picked, one muted line in the sheet says what they
     do on GitHub ("Once GitHub is connected, Vero can review your pull requests and Ayan can fix
     what the review found."): they are the GitHub plugin's reviewer and fixer too, and the plugin
     reuses the two picked here. _Done_ closes it.

   On a catalog without a main agent this step is the team list itself ("Pick your first agents.").

_Continue_ on the main agent makes the account. The first space is named for the owner ("Ana's
space"; "My space" without a name), renamed in Settings › General.

After the account, `/start` (signed in, inside `RequireSpace`, outside the app's frame, in the same
`AuthFrame`), worked out from the server each time it opens:

3. **Connect** ("Almost there. / Ori needs a program to think with."), only while no program is
   ready in the space. The connect piece for Claude Code alone: _Install Claude Code_ (where the
   server installs programs itself), then _Log in with your Claude account_ or _Paste a key
   instead_, and _Check again_. Where the server cannot install or sign in, one line says what to
   run by hand. It never installs or signs in without a click. _Use another program_ (quiet) opens
   Settings › AI connection; _Do this later_ goes on. The host shows _needs you_.
4. **Say hi** ("Ori is ready to meet you."): the first message to the main agent, prefilled and
   editable: it asks it to say in a few lines what it and its team can do, ask two or three
   questions about the business, and suggest a first thing to do (no blanks to fill in). _Say hi
   to Ori_ sends it and opens the main agent's chat, which heads the chat list. _Open the chat
   without sending_ is the quiet option. With no program ready (after _Do this later_), the message
   box is replaced by "Ori's chat will be waiting" and the one button is _Open Ori's chat_.

What the account makes (`POST /setup` with `lead` and `team`): the team from the catalog, each with
its chat; the main agent from `core/lead`, renamed, with the chosen look and the personality's
traits written into its instructions' style block; a line "Mara can ask X" to each team member; its
chat opened last so it is on top. On a catalog without a main agent `/start` says hi to the first
agent picked.

**Later, on an install set up before this**: the main agent is a ready-made agent in the market
(first on the shelf, "The one you talk to"); added there, it can be renamed and given traits in its
editor, and its lines drawn on the team screen.

The account is created in one request (AUTH-1: once). Errors there: wrong setup code → back on the
first screen with the message under the field; already set up → a banner with _Go to sign in_;
anything else → _Try again_ with every answer kept. Sending the first message can fail on its own:
a toast says so, and the chat opens anyway.

## Layouts considered

- **One long form** (the old screen). Fast for a power user, but it is a wall for a newcomer, it hides
  the harness check, and "one question per step" is the brief.
- **A wizard in a card with a side rail of steps.** Familiar SaaS onboarding. Rejected: it reads as a
  "basic SaaS" form, and the rail costs the 360 px layout.
- **A conversation in speech bubbles**, a plain agent octopus asking (the first version). Rejected
  after review: the bubble read like an input field, the copy ran long and small, and the host
  wasn't recognisably ours.
- **polvera (the wizard octopus) hosting, with the main agent standing beside it** (the second
  version). Its flow stays; the look and the cast went with direction A. With Polvo as host and
  Polvo's look as the main agent's default look, a guest beside the host would be its twin.
- **The host centred, as in the landing's hero.** Rejected for the form steps: fields and lists
  are left-aligned, and a centred head over them makes two axes. The landing's onboarding mock is
  left-aligned for the same reason.
- **Chosen: Polvo hosting, one step per screen**, standing over the question printed big, the
  owner answering under it. Keeps one column and one left edge at every width and makes each
  step's one question the heading.

## States

- Loading the setup status: skeleton rows (the guard has usually fetched it already).
- Can't reach the server: banner with _Try again_.
- Progress: no step counter. With a screen skipped by state, a count would be wrong half the time.
  The first screen says _About a minute_ under its button.
- Back: only on the main agent, on the left; the browser's back and the phone's back gesture do the
  same (the step is in the address, `?step=lead`). Going back never loses an answer. There is no
  Back once the account exists.
- Reload mid-way: answers come back from this tab's `sessionStorage` (`polvo.welcome.v3`: the main
  agent's name, look, personality and team too; an older `polvo.welcome.v2` draft is read once,
  without its space name and step) except the password and the setup code, which are never
  stored. If the password is needed, the first screen opens with "Picking up where you left off".
- `/start` keeps only who to say hi to and the suggested message (`polvo.start.v1`, this tab);
  whether a program is ready is asked of the server. Opened with no handoff (another tab or
  device, or an install set up long ago): _Connect_ while nothing is ready, otherwise the app.
- A deep link past an unanswered step, or an old address (`?step=space`, `?step=ready`), opens the
  first screen instead.
- Phone (under 480 px): the host is 88 px over the question; lists run edge to edge; actions
  stack full width, primary on top. At 360 px nothing scrolls sideways.
- Wide desktop: the column stays 560 px, centred on the paper.
- Light and dark: tokens only. The chosen row and look are `--polvo-selected-bg` with an ink
  check or edge; hover is an overlay over it.
- Reduced motion: the character is one still pose per state; no entrance animation runs.

## Sign in

The same frame and host: Polvo over "Welcome back.", waving and mouthing it once; _thinking_ while
the server answers, _failed_ when it says no. Two fields, _Sign in_ (sky, wide), how long the
session lasts, and _Forgot your password?_ with the exact command to run. Sign-in can't know the
main agent's name or look yet, so it is always Polvo here.

## Keyboard

Fields get focus when a step opens (not on the first paint, so a phone does not open its keyboard
over the hello); a step without fields focuses its question. Enter continues from
any field. The looks and the personalities are real radio groups (arrows choose); the team is a
list of real checkboxes (Space ticks). The order is question, fields, Back, the secondary action,
the primary. Nothing needs a pointer.

## Words

"main agent" and "the one you talk to" (never lead or orchestrator on screen), "team", "program to
think with" (never harness), "space" with its gloss, "teammate", "setup code", "chat".
No "session", "deploy", "tenant". Checked against the glossary in `docs/design/ux.md`.

## Under "Advanced"

Nothing. Everything that can wait (folders, keys & logins, spending, more agents, other programs)
waits for Settings.

## Built here, for the kit later

- `PasswordField` (`components/`, also on Settings › Your account): `Input` with a show/hide
  button inside the field (the kit's `Input` has no trailing slot yet).
- `ChoiceList`: a radio group printed as hairline-ruled rows with a check (the kit has no radio).
  `CheckList`: the same rows over checkboxes, with a rounded-square check. `LookPicker`: a radio
  grid of avatar seeds drawn by the engine. All three keep native inputs underneath, visually
  hidden.
- `AuthFrame` + `Host`: the outside-the-frame page and the host asking. The character is the kit's
  `PolvoCharacter` (shared with the landing page); `Host` adds the cue (say, wave, hop, spell out
  the greeting) and the question. The spoken-words headline is the same idea as the landing's
  `SpokenLine`, and a candidate for the kit.
