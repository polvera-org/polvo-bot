# Crystallized Brief: polvo-bot (an earlier internal repository as its own app)

Brainstorm output, 2026-11-10. Source: `PIVOT.md`. Input for Kepler (requirements) and Turing (design). `polvo-bot` is a placeholder name.

## Core Intent

Nicolas directs a team of agents across his companies from one chat app. He defines and plans the work; agents execute it on whichever existing agent harness suits the job. The app never runs the agent loop itself. It owns what surrounds the loop: who the agents are, what they may touch, how they hand work to each other, when they run, and where their output is published.

## Decisions made

1. **Shell and engine.** `ref-a` (an earlier assistant app, private) is the shell: web app, its UI package, API, SSE with replay, auth, spaces, agents and skills, sites. agentd from this repo is the engine: Harness contract, worktrees, MCP tool proxy, scheduler, budget ledger, redaction. ref-a's in-process loop (`packages/agent`, pi + OpenRouter) is not the core. It can return later as a third harness plugin.
2. **New product repo**, placeholder `polvo-bot`. This repo keeps the brand content and becomes the first workspace the agents operate on.
3. **Solo v1.** One owner across spaces (polvera and others). Single-owner auth, no roles. ref-a's membership tables stay in the schema so teammates are a later feature, not a migration.
4. **Chat-only v1.** No tasks surface. Task trackers (Linear, Asana, Notion) come later as plugins. ref-a CRM, finance, voice and geo are not ported. Invitations and members UI stay hidden.
5. **A space has N workspaces.** A workspace is a git repo, by local path or clone URL. A session picks one, defaulting per agent and overridable at chat start, and gets its own worktree on an `agent/<slug>` branch. Chats with no repo run in a per-space scratch directory. Agent memory is markdown files in the workspace.
6. **Pages publish locally by default.** The harness builds a site inside the session worktree from `site-kit`. The API keeps ref-a's publish pipeline: validate the tarball, write an immutable `deploy/<id>`, switch a pointer atomically, roll back by moving it. On a homelab the app serves pages privately on the LAN or tailnet. The publish target is a small provider interface, so ref-a's wildcard-domain publisher fits the dual-VPS deploy and external hosts can be added as plugins.
7. **Homelab first.** Single-PC deploy is the first target and gets the best documentation. Dual-VPS follows.
8. **Router model.** `cloudflare/clef-flash` on OpenRouter. The alternative is `openai/gpt-6-luna-decisions`.
9. **Automations are core.** In his words: "simple nodal workflows that I can configure trigger/actions". A flow (DAG) runner is a must. A routine is an automation that has been installed and switched on. The research pipeline is one such routine, and the Research plugin is the example of a data-only plugin: enabling it installs the automation.
10. **Prototype first, in parallel.** A React prototype on mock data is built first so Nicolas can review in the browser and queue feedback while the engine is built in the background. It is built to port: real components, mock below the API client. Review order: landing page, then the app prototype. Steering closes at the DTO freeze before frontend integration.
11. **Models by complexity.** Work is split across Fable, Opus and Sonnet subagents, Opus when unsure, and the plan marks which model runs each step.

## Proposed, not yet decided

These came out of the brainstorm as recommendations. Nicolas has not confirmed them one by one.

- **Plugin kernel.** Borrow the idea from deepseek-harness, not Cordis or its scale: services found by key, typed events, and registrations that return a disposer so a plugin can be switched on or off per space. First-party code only, as rakazo does. The v1 marketplace is the list of bundled manifests with a toggle per space.
- **Extension points:** harness, tool provider, channel, automation node (trigger or action), bundled content (agents, skills and automations), UI contribution (settings panel, transcript card, page kind). Decision 9 turned the earlier "trigger" point into automation nodes and added automations to bundled content.
- **The four bundled plugins cover different points**, which is the test of the abstraction: Claude (harness), Cursor (harness), Slack (channel and trigger), Research (action nodes from pulse, research and markets, plus a bundled automation and skills; data-only where possible).
- **Delegation goes through the host**, as an MCP tool, rather than through a harness's own subagents. It then works across harnesses, enforces the edges drawn in the hierarchy view, limits a child to the grants it shares with its parent, and shows up in the transcript.
- **Router behaviour.** The router model reads the first prompt and picks harness and model. The choice is pinned to the session.
- **Avatars.** Agents are plain small octopuses. The wizard hat and round glasses belong to polvera alone. Reuse ref-a's `AgentAvatar` seed and traits and replace the renderer.
- **Stack.** ref-a's stack wins by size (about 60k lines against 5.7k): Fastify, Drizzle, vitest, BetterAuth, React 19 and Vite.
- **Orchestrator-mode leftovers** (QA review, live Slack check, docs) are frozen. Its role prompts become bundled agents.

## Key Assumptions

1. Claude Code and Cursor CLI stay drivable headless with streamed events, session resume and MCP tools. Checked locally for both on 2026-11-10; the local Cursor binary is from 2025-09 and needs updating before the adapter is written.
2. We can only observe and steer a wrapped harness through its event stream, its MCP tools and its launch flags. Hooks inside the loop (per step, per tool call) are out of reach, so the extension points are coarser than in harnesses that own their loop.
3. Tools the app provides reach every harness through the MCP proxy agentd already has.
4. A worktree plus a separate OS user is enough isolation for one owner on their own machine.
5. ref-a's shell code ports cleanly once its tool calls are routed through the proxy instead of an in-process loop.

## What This Is NOT

- Not an agent harness. It does not run a model loop in v1.
- Not a task manager, CRM or finance tool.
- Not multi-user in v1.
- Not a public plugin ecosystem. No third-party code, no online registry.
- Not a public website host on a homelab. Pages there are private unless the owner sets up a tunnel.
- Not a general-purpose integration platform. Automations are simple node workflows of triggers and actions, with node types supplied by our own plugins.

## Minimum Viable Core

1. Web chat sends a prompt to the Claude harness in a session worktree, streams events with replay, and resumes on follow-up. The plugin kernel exists and Claude is its first plugin. Single-PC compose, installable as a PWA.
2. Cursor as the second harness, plus the router. This is where the abstraction is proven.

Then, in order: agents and skills UI with bundles and octopus avatars; delegation and the hierarchy view; the automation runner and editor; Slack and Research plugins; pages. The landing page and the app prototype on mock data come first, in parallel with all of it (decision 10).

## Open Questions for Nicolas

1. Confirm or change the items under "Proposed, not yet decided".

## Open Questions for Kepler

1. How does chat start stay one tap when a session also needs an agent, a workspace and a harness?
2. Where do routines and their results appear in a chat-only app? Which trigger and action node types does v1 need (schedule, incoming message, agent prompt, tool call, branch, wait for approval)?
3. What do `diff`, `commit`, `discard` and `pr` look like as chat actions?
4. What does the trait composer offer, and how much does the AI write in the system-prompt field?
5. What makes the skill wizard optional rather than in the way?

## Open Questions for Research

1. Can a hosted product drive customers' Claude Code or Cursor subscriptions? Unverified licensing risk. Self-hosting with the owner's own harness looks safe. If hosting is blocked, the dual-VPS product needs the native harness.
2. What does Cursor CLI report for cost and usage? If nothing, budgets for Cursor runs are estimates.
3. How much of ref-a's `apps/api` depends on the in-process loop, and what is the cost of routing its tools through the MCP proxy?
4. Does ref-a's confirmation-card flow map onto each harness's permission mode, or do approvals have to live in the proxy?
5. Which Node version suits both codebases (ref-a on 22 with a build, this repo on 26 with type stripping)?
