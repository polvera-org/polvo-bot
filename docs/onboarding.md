# First run: your main agent and its team

On a fresh install the app opens on `/welcome`. Setup makes the agent you talk to first, then its
team. Workers are never the first thing you meet. It takes two screens before your account exists
and at most two after it, with no step counter: a screen is skipped when there is nothing to do.

The agent names on this page are the ones a new install gets. Every agent can be renamed in its
editor, and a Market update never renames one: a space set up before the current team keeps the
names it had (the main agent as named at setup, Polvo by default, with Juno, Bram, Wren, Scout and Quill) until you change them.

## The steps

Before the account (`/welcome`; the step is in the address, `?step=lead`):

1. **You.** Polvo says hello, and three promises the app keeps sit under the form: your chats and
   account stay on this computer, publishing and sending wait for your OK, and agents stop at the
   limits you set. It asks your name, email and password (8 characters or more). There is one
   owner and no sign-up. When the server asks for a setup code (`POLVO_SETUP_TOKEN`; never on a
   loopback development install) its field is here too. The installer's claim link fills it in
   (`/welcome#code=…`, see [install.md](install.md#claim-your-polvo)); the page reads the code and
   takes it out of the address at once. The server checks it when the account is made: a wrong
   code brings you back to this screen with the error on the field.
2. **Your main agent.** Its name (prefilled with Ori), its look (six characters drawn by the
   engine, more on request) and how it talks (five personalities, each a set of the agent editor's
   traits): all prefilled, so Continue is enough. A ready-made agent's name is refused, because
   hand-offs find teammates by name. Under it, one line names its team: the starters (Iza, Ayan,
   Vero, Mila: architect, builder, reviewer, researcher), all picked unless you open **Change**.
   Picking none is allowed; you can add them, and Noor, Pixel, Pena and Sweep, later from the
   Market. Ayan and Vero are also the agents the [GitHub plugin](github.md) uses on pull requests,
   and a line in the team list says so. Picking them here and connecting GitHub later makes no
   second pair: the plugin finds the two you have. When the catalog has no main agent, this screen
   is the team list itself.

Continue on the second screen makes the account (`POST /api/setup`). The first space is named for
you, "Sam's space" ("My space" without a name); rename it in **Settings › General**.

After the account (`/start`, signed in, still outside the app's frame):

3. **Connect.** Shown only when no program is ready in the space. It offers Claude Code alone:
   install it (when the server installs programs itself), then log in with your Claude account or
   paste a key, with **Check again**. Where the server cannot install or sign in (a development
   machine), it says what to do by hand. **Use another program** opens **Settings › AI
   connection**; **Do this later** goes on without one, and agents answer once one is ready.
4. **Say hi.** A first message to your main agent, prefilled and editable: **Say hi to Ori**, or
   **Open the chat without sending**. Without a ready program the one button is **Open Ori's
   chat**.

Answers before the account survive a reload in the same tab (`polvo.welcome.v3` in
`sessionStorage`), except the password and the setup code, which are never stored. `/start` keeps
only who to say hi to and the suggested message (`polvo.start.v1`); whether a program is ready is
asked of the server each time, so a reload or another device lands on what is still true.

## What setup creates: `POST /api/setup`

`GET /api/setup` says whether setup is needed, whether a setup token is required, which harnesses
are ready (`?recheck=1` looks again), the main agent's template (`lead`) and the starters.

`POST /api/setup` works once; after that it answers 409. The body:

| Field | Meaning |
| --- | --- |
| `name`, `email`, `password` | The owner account |
| `spaceName` | The first space (the web sends "<first name>'s space") |
| `lead` | `{ name, avatarSeed, traits }`: the main agent, made from the catalog's `core/lead` |
| `team` | Starter ids to add as the main agent's team |
| `firstAgent` | Older clients: one starter, read as `team: [it]` when `team` is absent |
| `setupToken` | Required unless the server runs `POLVO_ISOLATION=none` on a loopback host |
| `timeZone` | The browser's time zone, stored on the space |

It creates the owner, the space, each team member with its own chat, and the main agent with the
chosen name, look and personality (written into the style block of its instructions), stored as the
space's main agent (`space_settings.default_agent_id`). It adds a
delegation line from the main agent to each team member and signs you in. The main agent's chat is
opened last, so it heads the chat list. Once the owner and space exist, every later step is tried on
its own: a failure is logged and setup still answers 201 with what it made. A delegation line that
would make a loop or too long a chain is left out.

## Installs set up before the main agent existed

The space's main agent is found by `getMainAgent` (`@polvo/db`): the agent setup stored, else the
oldest agent with Can lead and direct chat. Any saved agent with direct chat can be made the main
agent in its editor (Advanced, **Make main agent**): it turns Can lead on and adds the catalog main
agent's skills; the agent that was main before keeps its skills and Can lead.

The main agent is also a ready-made agent in the Market, first on the shelf. Add it there, rename it
and set its traits in its editor, and draw its lines to the team on the team screen. The team
screen suggests a line from the main agent to every ready-made agent you have (the catalog's
`team.json`), and also when you add one from the Market later. When a plugin installs core agents
it needs (Ayan and Vero with the GitHub plugin, when missing), the line from the main agent to each
of them is drawn at once, unless it would make a loop or a chain longer than 3 hops.
