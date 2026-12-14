# Polvo docs

Every doc in the repository, grouped by who it is for. New here? Start with the
[project README](../README.md).

## Using Polvo

| Doc | What it covers |
| --- | --- |
| [Install on a server](install.md) | Polvo on a Linux server, used from your phone: the one command and its questions, a reverse proxy with TLS (Caddy, nginx), DNS records and open ports, the private option with Tailscale, claiming it, the app on your phone, the sandbox, upgrade, rollback, uninstall, troubleshooting |
| [Running it locally](dev.md) | The one-command development stack on a Mac: start, stop, status, reset, ports, logs, and what development mode does and does not protect |
| [First run](onboarding.md) | Setup: your account, your main agent, its team, your first space |
| [Web tools](web-tools.md) | `search_web` and `ask_web`: keys, costs, limits, the accepted risk |
| [Memory and the sandbox](memory-and-sandbox.md) | Where an agent's memory lives, `MEMORY.md` and the space's shared folder, what each harness may do there, the memory line under a turn and its undo |
| [Pages](pages.md) | How agents build small websites: build, private preview, publish with your OK |
| [The Market](market.md) | Ready-made agents, skills and automations, and how updates keep your names and looks |
| [Leads and children](orchestration.md) | A lead agent that runs children in parallel: the tools, reports, merge limits and the Review page (what waits, Under way, your rhythm), the check command, run slots, test databases, many chats per agent, Slack threads, children with no folder, commit and pull request text, the Home (`/office`) page |
| [GitHub](github.md) | Pull-request reviews, automated fixes, CI fixes and base sync by a bot account: the token, repos, Auto review and Auto fix, limits, pause, escalations, what it never does, the safety rules |
| [Voice](voice.md) | Dictation and voice calls with an agent through the Voice calls plugin: what it needs, the public address (Tailscale Funnel or a reverse proxy), the settings in order, each agent's voice and look, what the agent can do on a call, hang-up and the call card, costs, limits, troubleshooting, what is not yet tested |
| [Notifications](notifications.md) | Notifications on your phone or computer: turning them on (iPhone: Home Screen first), what notifies, the test; for admins, the VAPID keys |
| [Deleting data](deleting-data.md) | Deleting a space or the whole account, and what is left behind |

## Working on Polvo

| Doc | What it covers |
| --- | --- |
| [Contributing](../CONTRIBUTING.md) | Setup, branches and commits, tests, the pull request checklist, the CLA, proposing a plugin or a bundle entry |
| [Architecture](architecture.md) | The apps and packages, how a message becomes a run, the event stream, the harness contract, the tool proxy, delegation, automations, pages, voice calls, plugins, the data model |
| [Coding standards](coding-standards.md) | TypeScript, module layout, naming, errors, tests, routes, migrations, the DTO contract, the frontend rules, interface copy, secrets |
| [Patterns](patterns.md) | Recipes: add an API route, a web screen, a plugin, reach a plugin from an API route, an automation step, a bundled agent or skill, an MCP tool |
| [Writing a plugin](writing-a-plugin.md) | The plugin guide, with GitHub as the example: manifest, `apiVersion`, `uses`, the registry, deadlines and the failure ledger, `ctx.jobs`, nodes and per-instance automations, tools and `confirm`, bundled agents, untrusted runs, chats a channel keeps, harnesses over ACP, conformance |
| [Security notes](security.md) | The two isolation modes, Work without asking and own sign-ins, the agent's computer, the threat model for agents on untrusted pull requests, enforced versus advisory controls, the model proxy, agent memory, voice calls, known limits |
| [Landing design system](landing-design-system.html) | Open locally in a browser for the standalone landing page and waitlist reference, live specimens and app recommendations |
| [Design system](design-system.md) | Direction A in short: tokens, the four colours, no nested cards, icons, the character engine |
| [Multiplexing mockup](design/multiplexing/notes.md) | Panes in a tab, tab groups, right-click in a conversation: a clickable mockup (`design/multiplexing/index.html`) with notes and open questions |
| [Testing an install in VMs](testing-installs.md) | Throwaway QEMU VMs for live tests of the server install: the lab script, the test matrix, what to check, a public HTTPS test, the gotchas |
| [Releasing](releasing.md) | Publishing a version: the version bump, the tag, the one approval, the release, upgrade notes, the live test, and the rules (tags never move, a partial publish uses the version up) |
| [Brief for coding agents](../AGENTS.md) | The rules for a coding agent working in this repository |

## Project

| Doc | What it covers |
| --- | --- |
| [Licensing](licensing.md) | The AGPL in plain words, third-party licences, fonts and icons |
| [Terms of Use](legal/terms.md) | The Terms of Use for polvo.work and its waitlist (draft, under legal review) |
| [Contributor licence agreement](../CLA.md) | What you grant the project when you contribute (draft) |
| [Security policy](../SECURITY.md) | How to report a vulnerability, and what counts |
| [Code of conduct](../CODE_OF_CONDUCT.md) | Contributor Covenant 2.1 |
| [Changelog](../CHANGELOG.md) | What changed |
| [Roadmap](roadmap.md) | What comes next: the one-command install, the agent's computer in a box of its own |

## Package and app READMEs

The detail of each part lives next to its code.

| Part | README |
| --- | --- |
| The API | [apps/api](../apps/api/README.md) |
| The web app | [apps/web](../apps/web/README.md), [mock server](../apps/web/src/mock/README.md) |
| The landing page | [apps/www](../apps/www/README.md) |
| Shared error base and helpers | [packages/base](../packages/base/README.md) |
| Shared wire DTOs and schemas | [packages/shared](../packages/shared/README.md) |
| Plugin runtime and contracts | [packages/kernel](../packages/kernel/README.md) |
| Runs, tools, approvals, safety, delegation | [packages/engine](../packages/engine/README.md) |
| Database | [packages/db](../packages/db/README.md) |
| Git checkouts, memory, attachments | [packages/workspaces](../packages/workspaces/README.md) |
| Automations | [packages/automations](../packages/automations/README.md) |
| Pages | [packages/pages](../packages/pages/README.md) |
| The page builder agents use | [packages/site-kit](../packages/site-kit/README.md) |
| Web tools | [packages/web-tools](../packages/web-tools/README.md) |
| Router and writing helpers | [packages/router](../packages/router/README.md) |
| The catalog | [packages/bundles](../packages/bundles/README.md) |
| Design kit | [packages/ui](../packages/ui/README.md), [DESIGN-A.md](../packages/ui/DESIGN-A.md), [theme](../packages/ui/src/theme/README.md) |
| The Polvo character engine | [packages/character](../packages/character/README.md) |
| The base for ACP harnesses | [packages/acp](../packages/acp/README.md) |
| Claude Code harness | [packages/plugins/claude](../packages/plugins/claude/README.md) |
| Codex harness | [packages/plugins/codex](../packages/plugins/codex/README.md) |
| crabagent harness | [packages/plugins/crabagent](../packages/plugins/crabagent/README.md) |
| Antigravity harness | [packages/plugins/antigravity](../packages/plugins/antigravity/README.md) |
| Cursor harness | [packages/plugins/cursor](../packages/plugins/cursor/README.md) |
| pi harness | [packages/plugins/pi](../packages/plugins/pi/README.md) |
| Slack | [packages/plugins/slack](../packages/plugins/slack/README.md) |
| Research | [packages/plugins/research](../packages/plugins/research/README.md) |
| GitHub | [packages/plugins/github](../packages/plugins/github/README.md) |
| Voice calls (ElevenLabs) | [packages/plugins/elevenlabs](../packages/plugins/elevenlabs/README.md) |
| Agent computer shims and rules | [deploy/agent](../deploy/agent/README.md) |
| Installing and running polvo: the workspace container, `install.sh`, the database (SQLite by default, Postgres opt-in, moving between them), upgrade, backup and restore | [deploy/workspace](../deploy/workspace/README.md) |

Each screen area of the web app also has a `DESIGN.md` in its folder under
`apps/web/src/routes/`, and each kit component has a `USAGE.md` next to it.

## Reviews

`reviews/` holds the audits: the [codebase health audit](reviews/codebase-health.md) (H-xx), the
[security review](reviews/security-review.md) (S-xx) and the
[review of the health-github round](reviews/health-github-review.md) (R-xx) and the
[orchestration review](reviews/orchestration-review.md). They are dated
snapshots; [security.md](security.md) and the changelog say what was fixed since.

## Build history

`plans/`, `research/` and `design/` are the notes the first version was built from: briefs,
requirements, an early architecture document, design explorations. They are kept as history. They
are not maintained, and where they disagree with the docs above or with the code, they are wrong.

## Assets

`assets/polvo.svg` animates Polvo and three helpers in the project README. Their silhouettes
come from the character engine in `packages/character`.
