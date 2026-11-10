# polvo-bot v1: direction after the first review

2026-11-10, Nova. Nicolas reviewed the landing page, the app mockup and the avatars, then told us to run the flow to the end without asking again: "Go ahead, do not ask for confirmation, take safe defaults as decisions." This file records his feedback, the defaults taken, and the rules every implementer follows. Where it disagrees with the brief, the requirements or the architecture, this file wins.

## 1. His feedback, in his words

- Dark theme: "My main problem is with the dark version's blue background. I really don't like that, I want a dark gray, close to black background with blue layers on dark mode. Rather than blue background."
- Shape: "things need to be more rounded and friendly overall, UX is a bit rough."
- Detail screens: "Details pages on plugins, agents and skills are very poorly designed." Each screen gets its own designer so "each view (like agent creation / editing) get's some proper atention and is treated with care."
- Avatars: "They're cute and have good variety, but they need to be easier to understand in small formats, specially the expressions."
- The app: "has the correct features, the UX is still too complicated though and reads like a basic saas."
- What he wants: "Make it very nice to use, simple and easy on the eyes. Take much inspo from rakazo - I really love that simple chat app oriented design. Looks like a super nice telegram."
- The model: "agent-first exploration of the UI, where you have the sensation of persistent agents, that you chat in an 'infinite' thread that actually autocompacts and can be fully reset with slash new or slash clear. But make it simple for newbies and make it look like a chat app with automations. Agent setup is not in the main sidebar but hidden in the settings."
- What he will test at the end, on this Mac: registering from the landing page, creating an agent and a skill, "building a site using these skills I've created, setting up an automation, etc. So make sure everything is functional and surprise me in the UX."

## 2. Product shape

**It is a chat app with automations.** The main screen is a list of agents, like contacts in a messenger, and one conversation with each. Everything else is secondary and quieter.

**One persistent thread per agent.** Tapping an agent opens the one thread you have with it in that space. There is no "new chat" list to manage.

- A thread is an ordered list of *segments*. A segment is one engine session: one harness conversation id, one checkout, one pinned harness and model. The owner sees one continuous scroll; segment boundaries are quiet dividers.
- **Autocompact.** When a segment's context nears the harness's limit, the thread continues without the owner doing anything. If the harness compacts by itself on resume (Claude Code does), the segment stays and a "context compacted" divider is recorded when the harness reports it. Otherwise the engine asks the harness for a summary, opens a new segment seeded with that summary and the agent's memory, and records the divider.
- **`/new` and `/clear`.** Both end the current segment and start a fresh one with no carried context (agent memory files persist; that is the agent's long-term memory). `/new` keeps the earlier messages above a "new conversation" divider. `/clear` also hides the earlier messages from the thread (they stay in the database). Uncommitted changes in the old segment's checkout are not thrown away: the owner is asked to commit or discard first.
- Slash commands are discoverable: typing `/` shows a small menu (`/new`, `/clear`, `/diff`, `/commit`, `/discard`, `/pr`, `/stop`, `/model`). Every command also has a tap target somewhere obvious. Newcomers never need to type one.
- The router still picks harness and model on the first prompt of a segment. The pick is a quiet line in the thread, changeable from the thread header.
- Workspace: a thread works in the agent's default workspace (or scratch). Changing it starts a new segment.
- Routines keep their own threads (AUTO-14): a routine appears in the chat list like a contact, its runs post run cards there.
- Delegated work shows inside the parent thread as a nested card that opens the child's transcript.

**Navigation.** Agent setup, skills, the delegation hierarchy, plugins, the marketplace, workspaces and credentials live under Settings, not in the main navigation. The main navigation is at most: Chats (agents and routines), Automations, Pages, and the way into Settings. The space switcher stays one tap away. The `ux-nav` step owns the exact design and writes it to `docs/design/ux.md`, which every screen designer follows.

**Feel.** A friendly messenger, not a dashboard. Rounded shapes, generous touch targets, bubbles, avatars with presence (an agent that is working looks like it is working), few words, one primary action per screen, no tables where a list will do, empty states that teach, and progressive disclosure for anything advanced (harness, model, budgets, grants). The polvera brand still holds: cobalt, cream paper in light, the brand type, octopus agents. "No cards or borders" in the brandbook was written for the book's pages; in the app, soft rounded surfaces are allowed where they make the UI friendlier.

**Dark theme.** Background near-black neutral grey (not blue). Blue appears as layers: raised surfaces, own-message bubbles, selection, accents. Light theme stays cream paper.

## 3. Decisions taken as defaults

Nicolas did not answer these one by one; he delegated them. All can be revisited.

- Kepler's N-1 to N-8: the defaults in `polvo-bot.requirements.md` section 17 apply.
- Turing's nine decisions in `polvo-bot.architecture.md` section 19: all accepted, including memory outside the checkout and app-owned mirrors.
- Flow changes in architecture section 18 are applied.
- CHAT-1, CHAT-2 and CHAT-6 are superseded by section 2 above: no "new chat" list, one thread per agent, chips are replaced by the thread header.
- **Database:** add `threads` (one per space and agent, or per routine) and give sessions a `thread_id` and a `segment_index`. The session stays the engine's unit; the thread is the product's unit. The API exposes threads; `/api/sessions` remains for the engine's needs.
- **Registration:** the first visit to a fresh install shows a friendly setup (AUTH-1): create the owner account and the first space, check which harness CLIs are installed, add a first agent from the bundled catalog. The landing page gets one call to action that opens the app's setup. In development on loopback, setup needs no setup token.
- **Development on this Mac** runs with `POLVO_ISOLATION=none` (architecture 7.4): the harness runs as the current user, with the current user's own Claude Code login. No per-space OS users, no egress filter. The app says so in Settings › About. Even in this mode a harness is never started with permissions bypassed: `--permission-mode acceptEdits` and an explicit tool allowlist only.
- **Cursor:** `plugin-cursor` may run `cursor-agent update` (the CLI's own updater). If it needs a login or anything interactive, stop and report; the plugin then ships with its capability flags off.
- **OpenRouter key** is not set on this machine. The router must degrade to the agent's default harness and model without blocking, and Settings lets the owner paste a key.
- Nothing is pushed, published or deployed from this repo. No remote is configured.

## 4. Rules for every implementer

**Where you work.** You are given a git worktree under `/Users/nicolas/workspace/code/polvera-org/polvo-bot.worktrees/<step>` on branch `feat/<step>`. Work and commit only there. Shell cwd may reset between commands, so prefix each command with `cd <your worktree> && …`. Run `pnpm install --prefer-offline` first. Atomic commits. Never push. Do not touch other worktrees, the main checkout, or the reference repos.

**What you own.** Only the paths your step lists. Never edit the root `package.json`, `turbo.json` or `pnpm-workspace.yaml`. `pnpm-lock.yaml` conflicts are resolved by Nova at merge; do not hand-edit it. If you need something another package does not offer, stub it behind an interface in your own package and say so in your report.

**Read first.** `AGENTS.md`, this file, then what the architecture's reading map (top of `polvo-bot.architecture.md`) lists for your step, and the requirement ids for your step in `polvo-bot.requirements.md` section 20. UI steps also read `docs/design/ux.md` once it exists.

**Reference code** (read-only, copy and adapt, rename `dex` → `polvo`): `dex:` = `/Users/nicolas/workspace/code/dex/dex-assistant/`, `cib:` = `/Users/nicolas/workspace/code/polvera-org/company-in-a-box/`.

**Database for tests.** A development Postgres 17 with pgvector runs in Docker on `127.0.0.1:5440`, user `polvo`, password `polvo` (development only, loopback only). Create your own database so parallel steps do not collide: `docker exec polvo-pg createdb -U polvo polvo_<step>` (underscores), then `DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_<step>`. Never use the `polvo` database itself; that one is for Nicolas's testing. Do not start other containers and do not build images.

**Ports.** Landing 4400, web 4410, API 4420, MCP proxy 4421, egress proxy 4422, pages 4430. Tests bind port 0 or their own random ports, never these. Do not leave servers running.

**Never.** No Playwright or browser automation, no screenshots; never claim something was visually checked. No reading `.env` files or credentials. No secrets in code, fixtures, logs or commits. No real spending: tests use the fake harness; only a step told to verify a real CLI may run it, with a few short prompts.

**UI rules.** Use `@polvo/ui` components; never a raw HTML control where the kit has one (no bare `<select>`, no default scrollbars). Missing component → add it to the kit as new files and use it everywhere. No raw colour values outside `packages/ui/src/theme/tokens.css`. Every screen works in light and dark and down to a 360 px phone. Check each `:hover` against its active or selected state for specificity and contrast. Data comes only through `apps/web/src/api/*` modules; screens never import from `src/mock`.

**Done means.** Your package's `typecheck`, `test` and `build` pass, `pnpm lint` is clean for your files, and your final report says: what you built, what you verified and how, what you could not verify, anything you stubbed, and any disagreement with the documents.
