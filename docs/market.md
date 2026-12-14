# The Market and bundle updates

The Market lists the ready-made agents, skills and automations from the catalog
([packages/bundles](../packages/bundles/README.md)), plus the bundles of plugins you have switched
on. Adding one installs it into the current space; automations are installed switched off.

## Ready-made routines that need a plugin

Most catalog routines need nothing but the agent they ask. Two need the GitHub plugin, and the
Market says so on their page:

- **Work loop** (`core/hourly-work-loop`): every hour it reads who is working, today's agent runs
  and what waits on you, and wakes the main agent in its own chat only when five branch steps all
  say yes: nobody is working, it is 06:00 or later, it is before 22:00 (the space's time zone),
  fewer than 8 children started today, and fewer than 6 things wait on you. Those limits are its
  branch steps, where you read and change them; its prompt states the same numbers to the main
  agent, so change both. The prompt also says where the goals are (`work-loop.md` in shared
  memory): until you have set goals with the main agent, a round it wakes starts nothing and
  answers in one line. A round that ends well does not push to your phone.
  The main agent follows the "Run the work loop" skill: it reads the GitHub project board with
  `gh`, tends stuck children, moves the next Ready issues to In progress and starts one child per
  issue, readies Backlog issues (`Specs per day` in its `work-loop.md` settings note, 0 to 6,
  default 3), and keeps a daily ledger in shared memory. Issues
  that fit your goals go first, then by Priority. Children open pull requests; you merge.
- **Morning brief** (`core/morning-brief`): every day at 08:00 it wakes the main agent in its own
  chat, even with work in flight, and the main agent briefs you from the board and the ledger. It
  says which goals look done and, once all do, asks to re-plan; with no goals yet it opens by
  offering to set them. It starts nothing, and it pushes when it is done. Morning
  summary stays the plain note that needs no GitHub.

Both are added switched off, with the "Run the work loop" skill given to the main agent. They ask
the main agent by reference, so they follow it when you make another agent the main agent; a space
with no main agent gets the bundled one, made the main agent, and the listing says so before you
add. A bundled main agent you already have, with Can lead or direct chat turned off, is left as
you set it. Before you
switch them on: the GitHub plugin on, the main agent with Can lead on and running on its computer
([github.md](github.md#the-agents-computer-real-git-and-gh)), a token that can read and move the
board's items, and a note `work-loop.md` in shared memory naming the board, the folders in scope
and your goals, each with a "done when" GitHub can answer (`#152 closed`, `milestone v0.3.0 has
no open issues`). The skill ships a template of that note. To change the goals, re-plan them with
the main agent in chat: it proposes the next goals, re-ranks the board with you, and only then
writes the note.

## When a newer version is out

Each catalog entry has a version. When the catalog has a higher version than the one you installed,
the Market shows that an update is available and whether you changed your copy. You can take the new
version or keep yours. If you changed it, you can keep your version as a separate copy
("<name> (your copy)"; automations are copied switched off) before it is replaced.

## Updates keep your names and looks

An agent update brings new behaviour: description, instructions, tools, skills. It never renames the
agent or changes its look. Your main agent keeps the name and face you gave it at setup, and so does
any agent you renamed or redressed. After the update the agent counts as unedited, so the next
update is offered cleanly.

## Work without asking on a bundled agent

Agents work without asking by default. An agent the space's owner adds from the Market, or that
setup adds, comes with **Work without asking** on, whichever source it is from (the core catalog
or a plugin's listing). A member's add comes with it off, until the owner turns it on. "Keep a copy"
on an update makes the copy a new agent of whoever kept it: on for the owner's copy, unless the
agent it copies is off; off for a member's. The owner's add that turns it on is in the audit log.

An agent added as a routine's or a plugin tool's need still keeps the older rule, whoever
installed or reset the routine or enabled the plugin: a core agent you chat with is on, a plugin's
own agent is off. So a member's routine install can still add an agent that works without asking
(#390 makes these follow the owner rule). GitHub's reviews run as Vero (`core/wren`) and its fixes as Ayan
(`core/bram`), core agents the plugin installs when they are missing; their GitHub runs are
untrusted and never work without asking, whatever the switch says.

The setting is written only when the agent is first added: an update never changes it, so an agent
you turned off stays off. Agents already in a space were not changed when the default widened
(#372): there is no migration. Whether a run really works without asking is decided per run; see
[security.md](security.md#who-has-it-on).

## Routes

`GET /api/market`, `GET /api/market/:id`, `POST /api/market/:id/install`, `POST /api/market/:id/update`
(with `keepCopy`), `POST /api/market/:id/undo`, `DELETE /api/market/:id`, and `POST /api/market/team`,
which draws the suggested delegation lines between the bundled agents you added. See [apps/api/README.md](../apps/api/README.md).
