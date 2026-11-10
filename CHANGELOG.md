# Changelog

## Unreleased

### Docs

Getting the repository ready to publish as open source. No behaviour changed.

- A new README for people who are not engineers as well as developers, with the Polvo mascot
  (`docs/assets/polvo.svg`), a quick start, bring-your-own-keys, and an honest status section.
- The licence is stated everywhere: `AGPL-3.0-only` in every `package.json`, the licence text in
  `LICENSE`, and [docs/licensing.md](docs/licensing.md) in plain words, with the third-party
  licences. A draft contributor licence agreement is in `CLA.md`; it needs legal review.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, and GitHub templates for bug reports,
  feature requests and pull requests.
- Developer docs: [architecture](docs/architecture.md), [coding standards](docs/coding-standards.md),
  [patterns](docs/patterns.md), and an index of every doc in [docs/README.md](docs/README.md).
- `AGENTS.md` and `CLAUDE.md` are now a generic brief for coding agents. Personal references were
  removed from docs and code comments.

## First version (2026-11-10)

The first working version of Polvo, run and accepted on a developer's Mac. Nothing is hosted or
deployed. It came out of three pieces of work.

### The product

- A chat app where you talk to a main agent, Polvo, which answers simple things and hands the rest
  to a team of agents. Each agent has one ongoing chat, its own memory and its own spending limit.
- Agents run on your own Claude Code or Cursor login. Polvo never runs the agent loop itself.
- Anything that publishes, sends, pushes or needs a permission waits for your approval in the app.
- Work in your own git repositories happens in separate checkouts, which you can review, commit,
  discard or turn into a pull request.
- Agents build small websites: a private preview first, publishing only with your OK.
- Skills, a team screen for who may hand work to whom, automations (scheduled or manual routines),
  a budget, keys and logins kept out of agents' reach, and a Market of ready-made agents, skills and
  automations. Slack and a research pipeline are optional plugins.
- One command starts, stops, checks and resets the whole stack for development (`pnpm dev:stack`).
- A setup for a Linux home server is written but has never been run.

### Fixes from the first live test

- Every message renders markdown as rich text, tables and math included; previews stay plain text.
- Every agent has `search_web` (Tavily) and `ask_web` (Perplexity Sonar Pro through OpenRouter).
- Agents can read and write their memory folder from inside the sandbox.
- First run sets up your main agent first (name, look, personality), then lets you pick its team.

### A new look: direction A

- The app and the landing page share one design kit: paper, ink, sky, lime and flame, light by
  default, flat, with no cards inside cards. Phosphor icons replace lucide.
- Every agent is drawn by the Polvo character engine and shows what it is doing (working, needs you,
  done, failed, sleeping) on the roster, in the thread header and in the inbox. Approval and delete
  surfaces stay plain.
- The main agent is called Polvo by default. Installs that chose another name keep it.
- Settings has a danger zone: delete a space or the whole account, confirmed with
  `sudo delete <space name>` and your password.
- Market updates keep the names and looks you gave your agents.
- A page an agent builds always reaches you as a preview card; agents never see or retype the
  preview link, and a helper agent keeps its page tools when the main agent delegates to it.
