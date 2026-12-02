# First run: your main agent and its team

On a fresh install the app opens on `/welcome`. Setup makes the agent you talk to first, then its
team. Workers are never the first thing you meet.

The agent names on this page are the ones a new install gets. Every agent can be renamed in its
editor, and a Market update never renames one: a space set up before the current team keeps the
names it had (the main agent as named at setup, Polvo by default, with Juno, Bram, Wren, Scout and Quill) until you change them.

## The steps

1. **Hello.** What Polvo is, and three promises the app keeps: your chats and account stay on this
   computer, publishing and sending wait for your OK, and agents stop at the limits you set.
2. **You.** Name, email and password (8 characters or more). There is one owner and no sign-up.
3. **Main agent.** Its name (prefilled with Ori), its look (six characters drawn by the engine,
   more on request) and how it talks (five personalities, each a set of the agent editor's traits).
   A ready-made agent's name is refused, because hand-offs find teammates by name.
4. **Its team.** The starters (Iza, Ayan, Vero, Mila: architect, builder, reviewer, researcher),
   all picked by default. Picking none is allowed; you can add them, and Noor, Pixel, Pena and
   Sweep, later from the Market. Ayan and Vero are also the agents the
   [GitHub plugin](github.md) uses on pull requests, and a line under the list says so. Picking
   them here and connecting GitHub later makes no second pair: the plugin finds the two you have.
5. **Space.** The name of your first space.
6. **Setup code.** Only when the server asks for `POLVO_SETUP_TOKEN` (never on a loopback
   development install).
7. **This computer.** Whether Claude Code or Cursor is installed and signed in. Polvo only looks; it
   never installs one. You can continue without one; agents answer once one is ready. Codex and
   Antigravity are not checked here: switch them on, install and sign in from their pages under
   Plugins.
8. **Ready.** A summary, and a first message to your main agent that you can edit, send, or skip.

## What setup creates: `POST /api/setup`

`GET /api/setup` says whether setup is needed, whether a setup token is required, which harnesses
are ready (`?recheck=1` looks again), the main agent's template (`lead`) and the starters.

`POST /api/setup` works once; after that it answers 409. The body:

| Field | Meaning |
| --- | --- |
| `name`, `email`, `password` | The owner account |
| `spaceName` | The first space |
| `lead` | `{ name, avatarSeed, traits }`: the main agent, made from the catalog's `core/lead` |
| `team` | Starter ids to add as the main agent's team |
| `firstAgent` | Older clients: one starter, read as `team: [it]` when `team` is absent |
| `setupToken` | Required unless the server runs `POLVO_ISOLATION=none` on a loopback host |
| `timeZone` | The browser's time zone, stored on the space |

It creates the owner, the space, each team member with its own chat, and the main agent with the
chosen name, look and personality (written into the style block of its instructions). It adds a
delegation line from the main agent to each team member and signs you in. The main agent's chat is
opened last, so it heads the chat list. Once the owner and space exist, every later step is tried on
its own: a failure is logged and setup still answers 201 with what it made. A delegation line that
would make a loop or too long a chain is left out.

## Installs set up before the main agent existed

The main agent is also a ready-made agent in the Market, first on the shelf. Add it there, rename it
and set its traits in its editor, and draw its lines to the team on the team screen. The team
screen suggests a line from the main agent to every ready-made agent you have (the catalog's
`team.json`), and also when you add one from the Market later. When a plugin installs core agents
it needs (Ayan and Vero with the GitHub plugin, when missing), the line from the main agent to each
of them is drawn at once, unless it would make a loop or a chain longer than 3 hops.
