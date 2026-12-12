<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/polvo.svg#still">
    <img src="docs/assets/polvo.svg" width="480" alt="Polvo hands work to Mila the rabbit, Pixel the star and Pena the speech bubble">
  </picture>
</p>

<h1 align="center">Polvo</h1>

<p align="center">Your own team of AI agents, on your own server, in an app on your phone.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue" alt="Licence: AGPL-3.0-only"></a>
  <a href="https://github.com/polvera-org/polvo-bot/releases/latest"><img src="https://img.shields.io/github/v/release/polvera-org/polvo-bot" alt="Latest release"></a>
</p>

Polvo is a self-hosted chat app. You talk to one main agent, and it hands work to a small team:
a builder, a reviewer, a researcher, and others you pick. The agents run on the coding agent you
already pay for (**Claude Code**, **Codex**, **Antigravity** or **Cursor**), signed in with your
own login.

- **Work from your phone.** Install Polvo on a server, add it to your Home Screen, and get a
  notification when an agent finishes or needs your OK.
- **Nothing leaves without you.** Publishing, sending, pushing and permission requests wait for
  your approval in the app.
- **It is yours.** No account with us and no model of ours. Your chats, keys and files stay on
  your server, and what the agents spend comes out of your own plan.

It is for one person who wants agents working on their code and projects while they are away from
the keyboard, on a machine they control.

## Install

On a Linux server, as root:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh | sudo bash
```

The installer asks for the address Polvo will have, shows a summary, and changes nothing before
you say yes. When it ends you have:

1. **A running Polvo and a setup code.** Open the claim address it prints (your URL plus
   `/welcome`) and enter the code. Whoever enters it becomes the owner, so do this first.
2. **Your first agent.** Setup asks for your account, your main agent's name and look, its team
   and your first space. Then install a coding agent's CLI from its plugin page in the app and
   sign in.
3. **An app on your phone.** Open your URL, add it to the Home Screen (iPhone: Share, Add to Home
   Screen; Android: Install app), and turn on notifications under Settings › Notifications.

### What you need

- A Linux server, x86_64 or arm64, with root.
- Docker with Compose v2. When Docker is missing, the installer offers to install it and asks
  first.
- 5 GB of free disk; 20 GB or more is recommended.
- A plan or API key for Claude Code, Codex, Antigravity or Cursor.
- An address, in one of the three ways below.

[The full list](docs/install.md#what-you-need) has the details.

### Three ways to reach it

Polvo listens on `127.0.0.1` only. You choose what makes it reachable:

- **A domain and a reverse proxy.** Two DNS names, ports 80 and 443, and Caddy or nginx in front.
  Public HTTPS, works from any device. [Reverse proxy and TLS](docs/install.md#reverse-proxy-and-tls)
- **Tailscale.** No domain and no open ports; only your own devices can reach it.
  [Private with Tailscale](docs/install.md#private-with-tailscale)
- **localhost.** Reachable from the server only, through an SSH tunnel. Good for a first look; a
  phone cannot use it. [localhost](docs/install.md#localhost-only-through-an-ssh-tunnel)

Later: `sudo polvo upgrade`, `sudo polvo rollback`, `sudo polvo backup`.
[docs/install.md](docs/install.md) covers every question the installer asks, checking the script
before you run it, upgrades, uninstall and troubleshooting.

The same script also installs on a Mac, or on Linux as a normal user, into your home folder. That
path has been run against test stubs far more than against real machines:
[deploy/workspace](deploy/workspace/README.md#install).

## What you can do with it

- **Hand off work.** Ask the main agent; it decides who on the team does it. A lead agent can run
  several children in parallel. [docs/orchestration.md](docs/orchestration.md)
- **Work in your own code.** Agents work in separate git checkouts of your repositories. You
  review, commit, discard, or turn the result into a pull request.
- **Pick your team.** Add ready-made agents, skills and automations from the Market, or write
  your own. [docs/market.md](docs/market.md)
- **Build pages.** Agents build small websites. You get a private preview first.
  [docs/pages.md](docs/pages.md)
- **Automate.** Routines run on a schedule or when you start them.
- **Set limits.** A spending limit for each agent and for the space. Agents stop at the limit.
- **Review pull requests.** A bot account reviews and fixes pull requests on GitHub.
  [docs/github.md](docs/github.md)
- **Talk.** Dictation and voice calls, with your own ElevenLabs account.
  [docs/voice.md](docs/voice.md)
- **Search the web.** `search_web` and `ask_web`, when you add your own keys.
  [docs/web-tools.md](docs/web-tools.md)

## How it works

### The system at a glance

```mermaid
flowchart LR
  phone(["Phone or desktop<br/>installed app (PWA)"]) -- "HTTPS" --> front["Reverse proxy<br/>or Tailscale"]
  front --> api
  subgraph server["Your server: one container"]
    api["API and web app"] --> engine["Engine<br/>runs, approvals, budgets"]
    engine --> db[("SQLite")]
    engine --> memory[("Agent memory<br/>git repository")]
    api --> pages["Pages<br/>own address"]
    proxy["Tool proxy"] --> engine
  end
  engine -- "starts a process" --> harness
  subgraph box["Isolated: own Linux user, or a sandbox per run"]
    harness["Harness CLI<br/>Claude Code, Codex,<br/>Antigravity or Cursor"]
  end
  harness -- "tool calls" --> proxy
  api -. "Web Push" .-> phone
```

Polvo does not run the agent loop. It starts the coding agent's CLI as a child process, gives it
a prompt, a folder and a short list of tools, and records what it does. Everything around that
process is Polvo's job: chats, approvals, budgets, secrets, automations and pages. The one
exception is a voice call, where a small fast model speaks for the agent and hands real work to
its harness.

[docs/architecture.md](docs/architecture.md) has the full map.

### A message becomes a run

```mermaid
sequenceDiagram
  participant You as App
  participant API
  participant Engine
  participant CLI as Harness CLI
  participant Tools as Tool proxy
  You->>API: send a message
  API->>Engine: start a run, or queue it
  Engine->>CLI: start or resume the process
  CLI-->>Engine: events (text, tool calls, usage)
  CLI->>Tools: call one of Polvo's tools
  Tools-->>You: needs your OK? ask and wait
  Tools-->>CLI: result
  Engine-->>You: events, redacted and stored, then streamed
  Engine->>Engine: finish: record cost, commit memory, free the slot
```

- **One run at a time for each conversation.** A message sent during a run waits behind it. Two
  chats of one agent can run at once, up to the server's limit of runs.
- **The log is the source.** Each event is redacted, numbered and stored before it is streamed,
  so a reload or a dropped connection loses nothing.
- **A restart keeps your work.** Folders, branches and the harness conversation stay, and the
  next message resumes it.

More in [docs/architecture.md](docs/architecture.md#a-message-becomes-a-run).

### Isolation

```mermaid
flowchart TB
  subgraph users["users: every server"]
    u1["Each space's agents run as<br/>their own Linux user"] --> u2["Network only through<br/>Polvo's egress proxy"]
  end
  subgraph sandcrab["Sandcrab sandbox: x86_64, added on top"]
    s1["Each run starts in<br/>a sandbox of its own"] --> s2["Holds only the run's folders,<br/>destroyed when the run ends"]
  end
  users --> sandcrab
```

- **Two modes.** Every server install runs `users` isolation. On an x86_64 server that supports
  it, the installer also turns on a Sandcrab sandbox for each run: the run sees only its own
  folders and has no network except Polvo's own proxies.
  [Which servers get the sandbox](docs/install.md#which-servers-get-the-sandbox)
- **The walls are checked.** The API tests its isolation at start and refuses to run when the
  test fails. `sudo polvo verify` runs it again.
- **Keys stay out of reach.** Saved keys and logins are encrypted with AES-256-GCM under a key
  for each space. Known secrets are masked before an event is stored or streamed.
- **Approvals fail closed.** No answer in time means no.
- **Pages have an address of their own**, so a page's scripts cannot reach your session or the
  app.
- **The install is pinned.** `install.sh` checks every file it downloads against checksums it
  carries and pulls the image by digest. With the GitHub CLI it also checks the release's
  signature.

**Built on [Sandcrab](https://github.com/polvera-org/sandcrab).** Sandcrab is our own sandbox
runtime, a separate project with its own releases. Polvo runs its sandboxed agent runs on it, and
you can use it by itself as the sandboxing layer in your own projects.

Some agents sign in with their own login and can work without asking; read what that allows
before you turn it on. [docs/security.md](docs/security.md) says what each mode protects, what is
enforced and what is only declared, and lists the
[known limits](docs/security.md#known-limits).

### Memory

Each agent has a memory folder that lasts across conversations, and the agents of a space share
one more. An agent's `MEMORY.md` is loaded at the start of each conversation. Every change a run
makes to memory is a git commit: you see it under the turn, with the diff, and can undo it.
[docs/memory-and-sandbox.md](docs/memory-and-sandbox.md)

### More docs

- [Every doc, in one list](docs/README.md)
- [First run: your main agent and its team](docs/onboarding.md)
- [Notifications](docs/notifications.md)
- [Deleting data](docs/deleting-data.md)
- [Writing a plugin](docs/writing-a-plugin.md)
- [Roadmap](docs/roadmap.md) and [changelog](CHANGELOG.md)

## Status

0.1.0 is the first release. Read it as early software.

- **Claude Code** is the most tested harness. Codex and Antigravity are off until you switch them
  on. Cursor has more limits; [its README](packages/plugins/cursor/README.md) lists them.
- A server install keeps its database in SQLite.
- Notifications on a phone that reaches Polvo only through Tailscale are not yet verified.
- Windows is not supported.

## Contributing

Contributions are welcome. First-time contributors agree to the
[contributor licence agreement](CLA.md), and everyone follows the
[code of conduct](CODE_OF_CONDUCT.md).

- [CONTRIBUTING.md](CONTRIBUTING.md): setup, tests and the pull request checklist.
- [docs/dev.md](docs/dev.md): the development stack. `pnpm dev:stack` starts everything.
- [AGENTS.md](AGENTS.md): the rules for a coding agent working in this repository.
- [docs/testing-installs.md](docs/testing-installs.md): testing the installer in throwaway VMs.
- [docs/releasing.md](docs/releasing.md): publishing a version.

## Security

Found a security problem? Please report it privately. [SECURITY.md](SECURITY.md) says how.

## Licence

Polvo is free software under the [GNU Affero General Public License, version 3](LICENSE)
(`AGPL-3.0-only`). You can run it, change it and share it. If you let other people use a changed
version over a network, you must offer them its source. [docs/licensing.md](docs/licensing.md)
explains what that means in plain words.
