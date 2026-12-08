## Unreleased

### Server install

- **Update from the app.** Settings › Updates shows this install's version, the newest official
  release and, on a server install with the `polvo-update` helper, updates to it after a confirm:
  the page follows the steps, the restart, and says how it ended (updated, did not start, or went
  back by itself, with the backup's name and the log). Under Advanced, "Show pre-releases" lists
  each version branch's newest build for testing, behind a warning. Only the install's owner sees
  it (`GET/POST /api/instance/update`, `GET /api/instance/update/prereleases`). An install without
  the helper gets the `sudo polvo upgrade` command to run on the server instead.
- **Backups hold the database and the user data, not build output.** `polvo backup`, and the
  backup `polvo upgrade` takes first, now archive the database plus agents' memory, published
  pages, `policy/`, `harness-state/`, `known_hosts`, the scratch folders (without the
  `node_modules`, `target`, `.cache`, `.npm`, `.venv` and `__pycache__` in them) and the chats'
  attachments in checkouts. Agent homes (build folders, caches, downloads, the CLIs' sign-ins and
  conversations), the rest of the checkouts and the mirrors are left out: on a large install that
  was many gigabytes and minutes per upgrade, and those stay only on the install. `polvo restore`
  of such a backup puts the database and that data back and leaves the rest of the data folder as
  it is, so going back after a failed upgrade still returns the database to before the migration;
  the folders of spaces the restored database does not have move to a folder only root can open.
  `polvo backup --full` keeps the whole data folder, as before, for a move to another machine. A
  `restore.sh` from before this change refuses the new kind of backup instead of emptying the
  data folder (#342).

### Agents

- **Agents work without asking by default, on every way one is made.** An agent the space's owner
  adds from the Market, that setup adds, or that the owner keeps as a copy on an update now starts
  with Work without asking on where its harness allows it, like one made in the editor, and the
  audit log says so. A member's add starts with it off (before, a core agent with direct chat came
  on whoever added it), and a kept copy is never on where the agent it copies is off. Agents a
  routine or a plugin's tool adds keep the older rule. Existing agents are not changed (#372).
- **crabagent takes the agent's computer.** On a server with `POLVO_COMPUTER=on`, an agent set to
  Work without asking now runs on crabagent's default backend (polvo's isolation) instead of being
  refused before it starts. Its commands get the computer's HOME, PATH with the agent's shims
  first, git and the broker's variables, as on Claude Code, and its requests are allowed and noted
  without a card. crabagent's own sandbox (`libkrun`, `docker`) still refuses a computer run.
- **pi takes the agent's computer.** The same agent now runs on pi too, instead of being refused:
  pi starts with the computer's HOME and environment unchanged, is checked as an ACP computer run
  is (the pinned entry from the harness root, `node` outside the run's folders), and the folder pi
  puts first on its commands' PATH is polvo's, empty and read-only to the run, so no program can be
  planted in front of the agent's `git` and `gh`. pi takes a computer run only through polvo's
  model proxy: with the proxy off, the run is refused, so the provider key never reaches its
  commands (#345).
- **crabagent and pi drive the browser on the agent's computer.** In a computer run, both run
  `agent-browser` from their `bash` tool: a live test per harness, with no model spend, has the
  agent open a page in one command and screenshot it in the next, and checks the picture is the
  page (#371).
- **A run's browser ends with the run.** A browser an agent leaves open (`agent-browser` and its
  Chrome, a few hundred MB) used to keep running after the run, and the next run in the same slot
  found its page, cookies and storage. Each run now has its own browser socket dir
  (`POLVO_RUN_ID`), and when a run ends polvo closes the browser in it, stops whatever would not
  close, and removes the dir, for every harness, before the slot is free for the next run. A
  computer run is also told to close the browser when done (#373).
- **pi's commands can no longer read the model credential.** A pi run's model proxy token, or its
  provider key when it runs without the proxy, was in pi's environment, which every command the
  agent ran could print, and could spend through. It now reaches pi in a file that polvo's gate
  extension reads and removes when pi starts, before any command runs, and the gate adds it to
  each of pi's model requests itself; pi's environment, models.json and its commands never hold it.
  A live test with no model spend has a command look for the token in its environment, in pi's and
  in every process's it can read, and find it nowhere, while both model requests carry it (#367).
- **Run costs add up.** A run refused before it started (no model was asked) now records no tokens
  and no cost; it was charged for its prompt. crabagent's runs store every input token the model
  read, cache reads and writes included (a run showed 8 input tokens), and with OpenRouter their
  cost is what OpenRouter says it billed. Where polvo estimates a run's cost, the figure from the
  harness's own tokens replaces the guess made while the run went on, so the stored cost is that of
  the stored tokens; it kept the higher guess before (#346).
- **crabagent's runs are charged once per model request.** Where polvo estimates a crabagent run's
  cost (every provider but Anthropic and OpenRouter), it counted the whole conversation again on
  every tool call, and crabagent runs an answer's tool calls in parallel: a research run firing
  three searches at once was charged three times for one request, and one was stopped at its
  budget after seven minutes. Each model request now counts once, from crabagent's own token count,
  while the run works. The price is still the high fallback for models polvo has no price for
  (#359) (#402).
- **Keys & logins sets where an inference key goes and how much it may be used.** Add a key has an
  OpenAI choice, and a key may name more than one domain (an OpenRouter or OpenAI key only its
  provider's). Each key's menu has **Domains & limits**: its domains and, for OpenRouter and
  OpenAI, the most requests in a run and in a minute (200 and 60 unless set), and for OpenRouter
  the most spend in a run. The screen names the variables ticked agents' runs get through polvo's
  proxy (`OPENROUTER_BASE_URL` and `OPENROUTER_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_API_KEY`),
  which hold a token for one run: an agent never sees the key itself.
  [docs/security.md](docs/security.md#the-credential-proxy-an-inference-key-used-never-held) has
  the proxy's rules and what stays open (#393).

### Server install

- **Pre-releases of the next version.** Every change to a version branch (`v0.5.0`) is built,
  tested and signed as a pre-release, `prerelease-<version>` on GitHub with images tagged
  `<version>` (`0.5.0-pre.<N>.g<commit>`), by the new `.github/workflows/prerelease.yml`; the newest
  5 per branch are kept. `sudo polvo upgrade --branch v0.5.0 [--sha <commit>]` installs one, with
  the same backup, checks and rollback as a release, except that its signature must be checked
  (`gh` 2.49 or newer on the server); from a pre-release, an older version is
  refused (exit 14) and the way back is the backup. A server on 0.4.0 switches once by running the
  build's own `install.sh`. `polvo upgrade` now ends with its own exit codes: 12 rolled back, 13
  no such build, 14 forward only (a rollback was 1).
- **The server side of updates from the app.** A server install puts the `polvo-update` systemd
  units in place: when a request is written to `/var/lib/polvo/ops/upgrade/request`,
  `polvo update-request` runs the upgrade as root and reports its progress in
  `/var/lib/polvo-update/status.json`, read-only in the container. The app's update screen that
  writes the request comes in a later change; until then a request is written by hand. Not
  installed when `/var/lib/polvo-update` is on another filesystem than `/var/lib/polvo`.
  `/api/about` names the build (`build`, the commit) and reports a pre-release's version.

### Contributing

- **`dev` is retired; work goes into the version branch.** Feature branches are cut from the
  current version branch (`v0.5.0`), which becomes the repository's default branch, and pull
  requests go into it; the version branch goes to `main` by one release pull request, and the
  release is tagged there. CI checks pull requests into a version branch and pushes to it.
  `pnpm check:changed`, `pnpm checks`, `pnpm test:affected` and `scripts/checks-remote.mjs`
  compare with the default branch; `node scripts/default-branch.mjs` prints it.
  [docs/releasing.md](docs/releasing.md#version-branches) has the cycle.

### Fixes

- **Keys & logins says how a key reaches an agent.** A key ticked for an agent is used for it by
  polvo's own tools (plugin tools, web search, web questions, calls) from its next message; its
  runs never get the key as a variable, under any name. The key screen, its "Who may use it" sheet
  and the agent editor now say so, and no longer promise that an agent can "sign in" with a key for
  another website, which no tool uses yet. [docs/security.md](docs/security.md#keys-granted-to-an-agent)
  has the rule, and a test pins it (#330).
- **Long web addresses in plugin help no longer push the page sideways.** Help and status text on
  plugin pages shows a web address as a short link (host and first path segment, such as
  `github.com/settings`) that opens in a new tab, and any other long word wraps. The GitHub
  plugin's token field links GitHub's prefilled token page this way (#356).
- **A command that only reads is no longer refused for naming a control file.** A search such as
  `grep -rn "\.agents" <folder>` or `ls .pi/` used to stop an agent with "it touches .agents,
  which can start programs"; now it is asked, or allowed when the agent works without asking, like
  any other command. Only `grep`, `rg`, `ls`, `cat`, `find`, `head`, `tail` and `wc`, joined by
  pipes or `&&`, count; a redirect, `find -delete`/`-exec`, a `$(…)` or a glob still refuses. A
  file change is judged by its path: an Antigravity edit of the agent's own notes whose old or new
  text mentions `.agents` is allowed again. Writing, moving or deleting a control file stays
  refused, on the ACP agents and pi alike (#365).
- **"Could not start a conversation (Internal error)" now says why.** When Codex, Antigravity,
  crabagent or another ACP agent fails at start, on resume or mid-answer with a generic error, the
  chat card now adds the agent's own reason on one short line, for example "Codex could not start
  a conversation (Internal error: Codex did not return any models)". That line is redacted whole
  (the run's token, stored keys, token shapes and values under keys such as `token`) before it is
  cut to length, so no part of a secret reaches the card. The server log gets the whole error ("an
  agent call failed": run, harness, call, code and details), with the run's token and stored keys
  masked. Before, the reason was dropped and nothing was logged (#389).

### Review loop

- **A release pull request gets its fixes as a pull request into its head.** When a pull
  request's head is the repository's default branch, a protected branch or a version branch
  (`v0.5.0`), or GitHub refuses the fix's push as protected, the fix run no longer stops with a
  `needs-human` comment: it opens a fix pull request into that head and comments on the reviewed
  pull request with the findings and a link to it (#226).

### Work loop

- **The awaiting-owner count no longer counts stale pull requests.** `work_status` counted a pull
  request as open from a chat folder's work row that nothing updated any more: an extra folder
  moved to the chat's next segment left its row behind on the ended one, still open. That row now
  moves with its folder; a row of a folder the chat no longer has, or not read for a day, no
  longer says a pull request is open. Records tied to one another through a third one count once,
  and an unlinked child's pull request stops counting once every pull request it is tied to has
  merged or closed (#344, #313). The work watcher no longer lists such rows first in every round,
  where enough of them stopped it from reading any chat. It now takes its rows by their last try,
  not their last good read, so rows it can never read (a git or GitHub error that keeps failing, a
  remote no longer on GitHub) go to the back instead of filling every round. A migration moves the
  rows earlier folder moves left behind to the segment that has the folder now, so the watcher
  reads their pull requests again.
