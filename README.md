<p align="center"><img src="docs/assets/polvo.svg" width="480" alt="Polvo, a small blue octopus, handing work to three helper agents"></p>

<h1 align="center">Polvo</h1>

<p align="center">A chat app you run yourself, where one main agent leads a small team of agents for you.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue" alt="Licence: AGPL-3.0-only"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D26-brightgreen" alt="Node 26 or newer">
</p>

## What it is

You talk to one agent, called Polvo. It answers simple things itself and hands the rest to its
team: a page builder, a planner, a researcher, a writer, and others you pick. Each agent has its own
chat, its own memory and its own spending limit.

Anything that publishes, sends, or needs a permission waits for your OK.

Polvo does not contain an AI model, and it does not run the agent loop itself. It wraps a coding
agent you already have, **Claude Code**, **Codex**, **Antigravity** or **Cursor**, signed in with
your own login. What the
agents spend comes out of your own plan. The one exception is a voice call: there a small fast model
on your OpenRouter key speaks for the agent, and hands real work to the agent's own harness.

It runs on your computer. There is no account with us, and your chats do not pass through a server
of ours.

A hosted version is coming. Join the waitlist at [polvo.work](https://polvo.work).

## What it does

- **One chat to start from.** Ask the main agent. It decides who on the team should do the work.
- **A team you choose.** Add ready-made agents, skills and automations from the Market, or write
  your own. You decide who may hand work to whom.
- **Approvals.** Publishing, sending, pushing and anything that needs a permission stop and ask you
  in the app.
- **Work in your own code.** Agents work in separate git checkouts of your repositories. You
  review, commit, discard, or turn the result into a pull request.
- **Pages.** Agents build small websites. You get a private preview first. Publishing needs your OK.
- **Automations.** Routines that run on a schedule or when you start them.
- **Voice** (optional, with your ElevenLabs account). Dictate into the message box, or call an
  agent and talk with it. [docs/voice.md](docs/voice.md)
- **Budgets.** A spending limit for each agent and for the space. Agents stop at the limit.
- **Web tools.** `search_web` and `ask_web`, when you add the keys for them.
- **Plugins.** Slack and a research pipeline are optional. You can write your own.

## How it works

```mermaid
flowchart LR
  you([You]) --> app[Polvo app<br/>in your browser]
  app --> api[Polvo API<br/>on your computer]
  api --> harness[Claude Code, Codex,<br/>Antigravity or Cursor<br/>your own login]
  harness --> proxy[Tool proxy]
  proxy --> gate{Needs your OK?}
  gate -- no --> tools[Tools: pages, web,<br/>hand-offs, plugins]
  gate -- yes --> you
  api --> db[(SQLite or Postgres<br/>on your computer)]
```

1. You send a message in the app.
2. The API starts a run: it launches the agent's coding program (Claude Code, Codex, Antigravity
   or Cursor), in that agent's own folder.
3. When the agent wants to use one of Polvo's tools, the call goes through the tool proxy. The
   proxy checks the agent's permissions and budget.
4. If the call publishes, sends, or needs a permission, it waits. You approve or refuse in the app.
5. Everything the agent does is saved as a stream of events, so the chat can replay it.

[docs/architecture.md](docs/architecture.md) has the full picture.

## Install on a server

To run Polvo on a Linux server and use it from your phone, one command installs it, as root:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh | sudo bash
```

No release with this install is published yet, so the command fails until then.
[docs/install.md](docs/install.md) has what you need, the questions it asks, the reverse proxy or
Tailscale in front of it, and claiming your Polvo.

## Quick start

This is the development setup. It has been run on macOS. See [Status](#status) for what has not
been run.

### You need

- **Node 26 or newer** and **pnpm 10** (the repo pins `pnpm@10.30.3`; Node 26 has no corepack,
  so install it with `npm install -g pnpm@10.30.3`).
- **Docker**, to run the development stack (the API, its Postgres and a test Postgres).
- A sign-in for an agent: Claude Code on this computer, to make a token with `claude setup-token`,
  or a Cursor API key. The CLI itself is installed into the stack from the plugin's page; see
  "Trying an agent run" in [docs/dev.md](docs/dev.md) and the note on Cursor under
  [Status](#status).
- **git**.

### Steps

1. Get the code and install it.

   ```sh
   git clone https://github.com/polvera-org/polvo-bot.git
   cd polvo-bot
   pnpm install
   pnpm build
   ```

2. Start everything.

   ```sh
   pnpm dev:stack
   ```

   The first time, this writes the stack's settings with fresh random secrets into
   `~/.polvo-dev-stack/`, starts the API with its own Postgres (on `127.0.0.1:5440`) in a
   container, runs the database migrations, and starts the app and the landing page.

3. Open **http://localhost:4410**. The first visit runs setup: your account, your main agent, its
   team, and your first space.

Use `localhost`, not `127.0.0.1`, in the browser. The sign-in cookie belongs to a host name.

### Day to day

| Command | What it does |
| --- | --- |
| `pnpm dev:stack` | Start everything. Safe to run again. |
| `pnpm dev:stack:status` | Show what is running. |
| `pnpm dev:stack:stop` | Stop what `dev:stack` started. The data (the stack's volumes) stays. |
| `pnpm dev:stack:reset --yes` | Stop, then delete the stack's three volumes (data, harness CLIs, database): a fresh install. The settings in `~/.polvo-dev-stack/` and the image are kept. Without `--yes` it only says what it would delete. |
| `pnpm polvo reset-password --email <email>` | Set a new owner password (read from standard input). |

| Port | What |
| --- | --- |
| 4400 | Landing page |
| 4410 | The app. Open this one. |
| 4420 | API |
| 4421 | Tool proxy for agents |
| 4430 | Published pages and previews |
| 4440 | Voice listener for ElevenLabs, only while `POLVO_VOICE_URL` is set |

[docs/dev.md](docs/dev.md) covers logs, resetting by hand, and running without the container.

## Configuration: bring your own keys

Polvo ships with no keys and no model. You connect your own.

| What | How | Needed? |
| --- | --- | --- |
| Claude Code | Sign in to `claude` on this computer, or save a token or an Anthropic API key in the Claude plugin's settings | One of the four |
| Codex | Sign in with your ChatGPT account from the Codex plugin's page, or save an OpenAI API key in its settings. Off until you switch it on under Settings › Plugins | One of the four |
| Antigravity | Sign in with Google from the Antigravity plugin's page, or save a Gemini API key in its settings. Off until you switch it on under Settings › Plugins | One of the four |
| Cursor | Sign in to `cursor-agent`, or save an API key in the Cursor plugin's settings. Off until you switch it on under Settings › Plugins | One of the four |
| Tavily | A key for `search_web` | Optional |
| OpenRouter | A key for `ask_web`, the model router, the writing helpers and the voice calls' fast model | Optional |
| ElevenLabs | An API key in the Voice calls plugin's settings, for dictation and calls. Calls also need a public HTTPS address for the voice port ([docs/voice.md](docs/voice.md)). Off until you switch it on under Settings › Plugins | Optional |

Save the Tavily and OpenRouter keys in the app under **Settings › Keys & logins**, or set
`POLVO_TAVILY_API_KEY` and `POLVO_OPENROUTER_API_KEY` in the server settings (below). Without them those
features are off and everything else works. Searches and questions cost money on your own accounts;
[docs/web-tools.md](docs/web-tools.md) has the numbers.

Server settings live in `~/.polvo-dev-stack/polvo.env` (`POLVO_DEV_STACK_DIR` moves the folder).
`pnpm dev:stack` writes it once, with fresh secrets, outside the checkout; after an edit, run
`pnpm dev:stack:stop && pnpm dev:stack`. `apps/api/.env.example` lists every setting with a
comment. Never commit or paste that file.

## Security and privacy

- **It runs on your computer.** In the development setup every port listens on `127.0.0.1` only.
  Nothing is reachable from your network. The one exception you can add is voice calls: a Tailscale
  Funnel or proxy makes the voice listener, one route behind a key, public
  ([docs/security.md](docs/security.md#voice-calls)).
- **Your keys are stored encrypted.** Saved keys and logins are encrypted with AES-256-GCM, under a
  key derived for each space. Agents never see a stored key.
- **Secrets stay out of logs.** Known secrets are redacted before an event is stored or logged.
- **Approval gates.** Publishing, sending, pushing and permission requests wait for you.
- **Limits.** Each agent has a budget. Hand-offs between agents only follow the lines you drew.

Read this before you point agents at your own folders. `pnpm dev:stack` runs the API in the
workspace container with `POLVO_ISOLATION=users`, the mode a deployed Polvo runs: each space's
agents run as their own Linux user behind a per-user network filter, and sign in per space on the
plugin's page (your own Claude Code login is not used). `POLVO_ISOLATION=none`, where agents run
as you, with your own login and no network filter, is the explicit unsafe option: the API refuses
it unless `POLVO_UNSAFE_NO_ISOLATION=1` is set, and always inside the container.
[docs/dev.md](docs/dev.md) and [docs/security.md](docs/security.md) say what each mode protects.

Found a security problem? Please report it privately. [SECURITY.md](SECURITY.md) says how.

## Docs

- [Every doc, in one list](docs/README.md)
- [Install on a server](docs/install.md)
- [Running it locally](docs/dev.md)
- [First run: your main agent and its team](docs/onboarding.md)
- [Architecture](docs/architecture.md)
- [Coding standards](docs/coding-standards.md) and [patterns](docs/patterns.md)
- [Licensing in plain words](docs/licensing.md)

## Status

This is the first version. Please read it as early software.

- It has been run and accepted on one developer's Mac. Linux and Windows are untested.
- **Claude Code** is the tested path.
- **Codex** and **Antigravity** (new) run through the Agent Client Protocol and were checked live
  on a Linux server. Their READMEs ([codex](packages/plugins/codex/README.md),
  [antigravity](packages/plugins/antigravity/README.md)) say what was and was not run. Their agents
  hold their own sign-in: an agent that works without asking can read and copy it.
- **Cursor** support was first written from the CLI's help text and public docs; the plugin's
  README says what has since been seen with cursor-agent 2026.11.10. Cursor cannot ask before it
  acts: anything outside its rules is refused. Polvo's tools and continuing a chat are
  experimental, off until the plugin's own check passes on the installed CLI and you switch them
  on. [packages/plugins/cursor](packages/plugins/cursor/README.md) lists the limits.
- An installed polvo ([deploy/workspace](deploy/workspace/README.md), one container) keeps its
  database in SQLite files in its data volume by default; Postgres is opt-in
  (`install.sh --postgres`).

[docs/roadmap.md](docs/roadmap.md) says what comes next. Open an issue to propose a change.
[CHANGELOG.md](CHANGELOG.md) says what has changed.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, tests and the pull
request checklist. First-time contributors agree to the [contributor licence agreement](CLA.md).
Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Polvo is free software under the [GNU Affero General Public License, version 3](LICENSE)
(`AGPL-3.0-only`). You can run it, change it and share it. If you let other people use a changed
version over a network, you must offer them its source. [docs/licensing.md](docs/licensing.md)
explains what that means in plain words.
