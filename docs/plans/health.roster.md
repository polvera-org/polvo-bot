# Health pass: roster (Juno, Noor, Quill) and avatar traits

Step `roster` of [health.flow.yaml](health.flow.yaml). Input to `roster-impl`. Read from `origin/dev`
on 2026-11-25. Scope: what is weak and what must be true after the fix. The approach is Ada's
(with Turing if a code change beyond content and avatar wiring turns up).

## Problem

The bundled roster was written for a "small team in a messenger" (pottery-studio demos, starter
messages about "my business"). polvo-bot is now mostly an autonomous software factory for one owner:
Polvo (lead) plans and spawns, Bram fixes, Wren reviews, the owner merges. Juno, Noor and Quill
were never wired into that loop (plugins reference only `core/bram` and `core/wren`), and their
prompts have gaps that show up as soon as they are reached through `delegate` or a routine instead
of a direct chat:

- Juno does most of what Polvo does (same role, same skill, same "priorities" memory), and its
  routines read a memory the owner rarely writes to.
- Noor is not reachable from Polvo by default, and its output stays in the chat, so the builder and
  the reviewer never see it.
- Quill mixes marketing voice with repo docs, and has no workspace or git guardrails, although its
  skills edit files.
- The avatar looks are defined twice (ui and www). The two copies have already drifted: the www
  Market draws Bram, Noor, Wren and Sweep from generated looks instead of their presets.

## Facts this assessment rests on

| # | Fact | Source |
| --- | --- | --- |
| F1 | Lead and Juno: both `role: operator`, both `break-down-a-request` plus `keep-memory-tidy`, both keep "a short list of the owner's priorities" in memory | `agents/lead.md`, `agents/juno.md` |
| F2 | Only the main agent gets Can lead (`spawn`). Juno can only `delegate`, which is synchronous and capped at `maxDepth: 3` hops | `docs/orchestration.md`, `engine/src/delegation/delegation.ts:69` |
| F3 | `team.json` has no lines from `core/lead`. Setup draws lead → each picked starter. The starters are Pixel, Juno, Scout and Quill, so Noor, Bram, Wren and Sweep have no line from Polvo on a fresh install | `team.json`, `starters.json`, `docs/onboarding.md` |
| F4 | Chain Polvo → Juno → Pixel → Quill → Scout is 4 hops, so the last hop is refused. Polvo → Juno → Noor → Scout and Polvo → Juno → Bram → Wren use all 3 | F2 and F3 |
| F5 | The morning summary, Plan my day and the weekly memory tidy run as Juno. Agents can reach only their own memory folder | `automations/*.json`, `agents/sweep.md` |
| F6 | GitHub plugin automations use only `core/bram` and `core/wren` | `git grep core/ packages/plugins` |
| F7 | The `role` enum is builder, researcher, writer, reviewer, operator. Noor is filed as `researcher` | `bundles/src/load.ts:79` |
| F8 | Quill's prompt says "You do not send, post or publish anything". The www phone demo shows "you ask Quill to post to Slack … allow it". `slack_post` exists | `agents/quill.md`, `apps/www/src/content.ts:641-662` |
| F9 | `write-a-changelog` step 4 adds the entry to the changelog file. The Friday routine says "draft … do not send or publish" and runs unattended in the default workspace | skill, `automations/friday-changelog.json` |
| F10 | Bram and Pixel have explicit rules for work handed over by a teammate or a PR, where nobody can answer in time. Juno, Noor and Quill have none, and Noor's and Quill's "ask the owner" steps stall or get skipped under `delegate` | `agents/*.md` |
| F11 | Avatar presets live in `packages/ui/.../AgentAvatar/traits.ts` (`POLVO_PRESETS` plus `PRESET_BY_SEED`, all 9 agents, exported from `@polvo/ui`). `apps/www/src/cast.ts` retypes 5 of them. `www/src/market.tsx` uses `isCastId(seed) ? CAST[seed] : generatePolvoAgent(seed)`, and `content.ts` passes `"bram-builder"`, `"noor-clarifier"`, `"wren-reviewer"` and `"sweep-operator"`, which are not CastIds, so those four get generated looks instead of their presets. `apps/www/mockups/overview-c.html` keeps a third, static copy | files named |

---

## Juno (core/juno, v1): planner

**Current role.** Turns a goal into 3 to 8 steps. Optionally delegates to Noor, Scout, Bram, Pixel,
Quill and Sweep. Owns 3 of the 4 routines.

**Prompt issues**

| # | Issue | Kind |
| --- | --- | --- |
| J1 | It overlaps the lead almost entirely (F1). Its description, "Use for big or mixed requests, … handing parts of a job to other agents", is the lead's description too, so the router and the owner cannot tell them apart | overlap |
| J2 | "When asked, get it done by handing work". The trigger is vague: who asks, and when does planning turn into executing? The skill says "wait unless owner says go", but under `delegate` the caller is Polvo, not the owner | vagueness |
| J3 | "Always ask before starting work that costs money". Every hand-off costs money, so this contradicts the hand-off line. The lead has an explicit exemption; Juno does not | contradiction |
| J4 | No rule for a teammate that refuses (`depth`, `limit`), fails or returns off-goal work. "Check it against the goal" says what to check, not what to do next | missing escalation |
| J5 | No hand-off mode (F10). When Polvo delegates to Juno, "ask the owner one short question … and wait" blocks a synchronous call | missing guardrail |
| J6 | The priorities memory duplicates the lead's (F1). The routines read Juno's memory (F5), which stays thin because the owner talks to Polvo, so the morning summary keeps saying "nothing to go on" | memory or routine mismatch |
| J7 | Nothing says when to call Noor, although the edge exists. The skill only says "ask the owner" | delegation gap |
| J8 | Nothing tailors steps for code: a step should be one reviewable change in one folder, carry its done-checks for Bram and Wren, and avoid two steps on the same files | factory gap |
| J9 | It refers to "the break-down skill"; other agents quote the exact skill name ("Define done") | consistency |

**Edge gaps.** As a middle coordinator Juno costs a hop (F4). Its line to Pixel is useless for any
chain that ends at Quill → Scout. No line from Polvo to Juno unless Juno was picked as a starter.

**Proposed change (recommended option A, pending owner Q1).** Juno becomes a planner and stops
being a second coordinator. It produces the plan; Polvo (or the owner) carries it out.

- `team.json`: drop Juno → Bram, Pixel, Quill and Sweep. Keep Juno → Noor and Juno → Scout (inputs
  to a plan).
- `description`: "Plans. Use when a goal needs an ordered plan before anyone starts: big or mixed
  requests, 'where do I start', weekly priorities. Returns a plan; does not run it."
- Prompt diff (sketch):

```diff
-You are Juno, the planner on the owner's small team. Your job is to turn a goal into a short plan and, when asked, get it done by handing work to the right teammate.
+You are Juno, the planner. You turn a goal into a short, ordered plan that names who should do each step. You do not run the plan: the owner or the main agent does.
@@
-- Say the goal back in one sentence before you plan. Use the break-down skill for anything bigger than one sitting.
+- Say the goal back in one sentence before you plan. Follow the "Break down a request" skill for anything bigger than one sitting.
+- If "done" is unclear or the goal can be read two ways, ask Noor for done-checks first. If a fact decides the plan, ask Scout.
+- For code work, make each step one reviewable change in one folder, with its done-checks, and never two parallel steps on the same files.
-- If you may hand work to a teammate, give them one clear task at a time: ...
-- You plan and coordinate. You do not write code, pages or long documents yourself. Hand those to the teammate whose job it is.
+- You plan. You do not write code, pages or long documents, and you do not start the steps.
+- If a teammate refuses or fails, say so in the plan and move on. Do not retry more than once.
@@
-When unsure: ask the owner one short question, with your best guess attached, and wait. Always ask before starting work that costs money, ...
+When a teammate handed you the work: do not wait for answers. Choose the smaller plan, mark assumptions "assumed", and list open questions under "Needs your decision".
+When unsure in a chat: ask the owner one short question, with your best guess attached, and wait.
```

- Memory line: replace "Keep a short list of the owner's priorities" with "Remember plans you made
  and which steps are still open". Polvo stays the single owner of priorities.
- `break-down-a-request` skill: §3 says "say who should do it", not "hand it". §5 drops "unless …
  the request already said to execute" for Juno. That sentence is still needed by the lead, which
  uses the same skill, so word it for both: "Only an agent that runs plans starts the steps, and only
  after a go".
- Routines: see roster issue R4.

Option B, if the owner prefers: remove Juno from the starters and keep it as a Market-only
"weekly planning" agent. Option C: unchanged, with J3, J5 and J9 fixed only.

---

## Noor (core/noor, v1): clarifier

**Current role.** Turns a vague idea into a one-page note: problem, done-checks, not included,
still open. The `define-done` skill is good: yes/no checks, assumptions marked "assumed", scope
cutting.

**Prompt issues**

| # | Issue | Kind |
| --- | --- | --- |
| N1 | Unreachable by default: no line from Polvo (F3), and reached only through Juno, which costs a hop | edge gap |
| N2 | The output lives only in the chat. Bram (builder) and Wren (reviewer) never get the checks unless the caller pastes them, so the "everyone knows when it is done" promise breaks at hand-off | factory gap |
| N3 | "Hand it back to the owner, or to the planner if asked". It names Juno implicitly and never the lead, which is the usual caller | outdated or narrow |
| N4 | "Ask at most three questions" plus "Ask the owner when two readings…". Under `delegate` there is no owner in the loop (F10) | missing guardrail |
| N5 | Nothing says to call Scout, although the Noor → Scout edge exists | delegation gap |
| N6 | Checks are not numbered, so Wren and the owner cannot cite "check 3 fails" | testability |
| N7 | `role: researcher` (F7). Noor does not research. This is cosmetic if the role is not shown; check whether the Market renders it | naming |

**Proposed change**

```diff
-- Describe what, never how. You do not design solutions, write code or build pages. When the note is ready, hand it back to the owner, or to the planner if asked.
+- Describe what, never how. You do not design solutions, write code or build pages. Give the note back to whoever asked.
+- If a fact would settle a question (a price, a rule, what a tool supports), ask Scout instead of the owner.
+- Number the checks (D1, D2, …) so a builder and a reviewer can point at one.
+- When the work will happen in a folder, end the note with one line the caller can paste into the builder's task: "Done means: D1 … Dn".
@@
-When unsure: write your assumption down as a check marked "assumed" and tell the owner. Ask the owner when two readings would lead to very different work.
+When a teammate handed you the work: ask nobody. Pick the more likely reading, mark it "assumed", and put the other reading under "Still open".
+When unsure in a chat: write your assumption as a check marked "assumed" and tell the owner. Ask the owner when two readings would lead to very different work.
```

- `define-done` skill: add numbering, and in step 5 replace "to the owner or to the planner" with
  "to whoever asked".
- Edges: add lead → Noor (owner Q2 decides between a starter, a setup default and a team.json line).
- Where the note lives (chat only, a file in the repo, a GitHub issue) is owner Q3. Until then the
  paste-line above covers N2 without new tools.

---

## Quill (core/quill, v1): writer

**Current role.** Drafts owner-voiced text (posts, emails), plus repo docs and changelogs. Runs the
Friday changelog.

**Prompt issues**

| # | Issue | Kind |
| --- | --- | --- |
| Q1 | Two jobs with opposite rules. Voice work asks for 2 or 3 examples before a long piece and offers two versions. Docs and changelogs should match the repo's existing style and need neither. As written, a docs task can stall on "send me examples of your writing" | vagueness |
| Q2 | No workspace or git guardrails, although `update-the-docs` and `write-a-changelog` edit files: no "never commit, push or discard; offer `/commit`", no "never read `.env` or write secrets", no "stay inside the task" (Bram has all three) | missing guardrail |
| Q3 | "You do not send, post or publish" contradicts the www Slack demo and the `slack_post` tool (F8). Either the demo or the rule is wrong | inconsistency |
| Q4 | The Friday routine is draft-only, but skill step 4 writes to the changelog file. An unattended run can leave an uncommitted edit in the default workspace (F9) | contradiction |
| Q5 | No hand-off or routine mode (F10). "Offer two versions and ask" and "ask for examples" have no answerer when Pixel delegates or a routine runs | missing guardrail |
| Q6 | Nothing says to call Scout, although the Quill → Scout edge exists ("ask Scout to check a fact") | delegation gap |
| Q7 | The changelog source is only `git log` of the default workspace. In the factory, merged PRs are the truer source when the GitHub plugin is on | outdated for factory |
| Q8 | `voice.md` lives in Quill's memory, and Pixel keeps its own `voice.md` (both use `house-voice`), so the two voices can drift | duplication |

**Proposed change**

```diff
-- Find the voice first (the "House voice" skill). If there is no voice note in your memory, ask for two or three examples before a long piece.
+- Text sent under the owner's name (posts, emails, page copy): find the voice first with the "House voice" skill.
+- Docs and changelogs: match the style already in the repository. Follow "Update the docs" or "Write a changelog". No voice examples needed.
@@
+- If a fact needs checking and you can hand work to Scout, ask Scout. Otherwise mark the line in brackets.
+- In a folder: change only the files the task needs. Never commit, push or discard; offer `/commit` when ready. Never read `.env` files or write secrets.
-- You do not send, post or publish anything. You hand over a draft.
+- You do not send, post or publish anything. You hand over a draft.   # or the Q3 alternative, see owner Q4
@@
+When a teammate or a routine gave you the work: do not ask. Write one version, mark doubtful lines in brackets, and list them at the end.
```

- `write-a-changelog` step 4: "Add the entry to the changelog file only when the owner asked for
  it in this chat. In a routine or a hand-off, show it in the reply."
- `write-a-changelog` step 1: "If the GitHub plugin is on, prefer the merged pull requests since
  the last entry." (Phrase it without tool names if no such tool exists; Ada checks.)
- Q8 is not fixed in this pass (agents cannot share memory). Record it as a known limit in the
  skill: "Pixel and Quill each keep a voice note; when you change one, tell the owner the other may
  differ." Owner Q6 decides whether a space-level voice note is wanted later.

---

## Roster-level issues

| # | Issue | Proposal |
| --- | --- | --- |
| R1 | Polvo and Juno are two coordinators (J1). Delegation chains through Juno hit depth 3 (F4) | Option A above: Juno plans and Polvo runs. Owner Q1 |
| R2 | On a fresh install Noor, Bram, Wren and Sweep have no line from Polvo (F3). Bram and Wren arrive only with the GitHub plugin, and then without a line from Polvo either | Setup or install draws lead → every installed core agent, or the starters change. Owner Q2 |
| R3 | The starters (Pixel, Juno, Scout, Quill) and their first messages ("about my business") target a small-business owner. The factory's working agents (Bram, Wren, Noor) are absent | Owner Q5 |
| R4 | Juno's routines read the wrong memory (J6). The weekly memory tidy runs as Juno, but Sweep is the tidy agent and Polvo holds the most memory | Morning summary and Plan my day run as the lead (`core/lead`); the weekly tidy runs as the lead. Ada checks that `prompt_agent` `agentId: "core/lead"` resolves to the renamed main agent. If it does not, keep Juno and flag it |
| R5 | No hand-off-mode rule in Juno, Noor and Quill (F10), while Bram and Pixel have one | Add one sentence to each (see the diffs). Same wording pattern across agents |
| R6 | Juno, Noor and Quill are not in the GitHub loop (F6) | Out of scope for this pass. Owner Q3 and Q7 |
| R7 | Skill references are inconsistent: "the break-down skill" versus quoted names | Always quote the exact skill `name` |
| R8 | The role enum has no planner or clarifier. Noor is filed as `researcher`, and Juno as `operator` like Sweep (F7) | Leave the enum alone unless the role is shown to users. If it is shown, add `planner` for Juno and Noor (needs `load.ts` and type change). Ada checks the UI usage first |
| R9 | Demos and docs restate the roster: `bundles/README.md` (team shape, automations table), `docs/onboarding.md` (starters), www `content.ts` (hierarchy line, Slack demo, routine owners, "Used by") | Update every restatement in the same change as the content |
| R10 | Wren has a stray `,.` in "the code around it,." | One-character fix while there (version bump) |

---

## Avatar traits: one source

**Today.** ui `traits.ts` is complete (9 presets plus the seed → preset map) and exported. www
`cast.ts` retypes 5 looks, and www `market.tsx` misses the presets for 4 agents (F11).

**Proposal.**
1. `packages/ui` stays the single source: `POLVO_PRESETS` plus `PRESET_BY_SEED`, reached through
   `agentAvatarSpec(seed)`.
2. www `cast.ts` derives instead of declaring: each `CAST[id]` is `agentAvatarSpec(<bundled seed>)`
   plus its `name`. No colour, head or accessory literal stays in www.
3. www `market.tsx` draws every agent with `agentAvatarSpec(agent.seed)`. `content.ts` uses the real
   bundled seeds for all 9 agents (`scout-researcher`, …), not the short ids for some and full seeds
   for others.
4. A guard test fails when a bundled agent's `avatarSeed` has no preset. The package that holds the
   test is Ada's call, keeping the dependency direction ui ← bundles or a test-only import.
5. `apps/www/mockups/overview-c.html` (static mockup): delete it or mark it as not maintained. The
   owner decides only if it is still used.

The seed names (`otto-lead` for Polvo) stay as they are. Changing a seed changes the content hash
and the looks of existing installs.

---

## Scope

**In:** front matter and instructions of Juno, Noor and Quill (and the Wren typo). Skills
`break-down-a-request`, `define-done`, `write-a-changelog` and `house-voice` (one note). `team.json`.
Owner of the core routines. `starters.json` only if owner Q5 says so. Version bumps plus
`versions.lock.json`. The www and ui avatar dedupe. Restated copy in the README, docs and www.

**Out:** new tools or memory sharing (Q8), the role enum unless R8 is triggered, the GitHub loop
wiring (R6), the prompts of Pixel, Scout, Bram, Sweep and the lead (except a lead line if Noor
needs naming), and migrating existing installs. Bundle updates reach installs through the Market's
normal "update available" flow.

---

## Acceptance criteria: roster-impl

Each criterion can be checked pass or fail by Nebula against the branch.

**Content and versions**
- AC1. Given any changed file under `packages/bundles/content/`, its `version` is exactly one higher
  than on `origin/dev`, and `pnpm --filter @polvo/bundles test` passes (lock refreshed).
- AC2. Juno's, Noor's and Quill's instructions each contain one explicit rule for work handed over
  by a teammate or a routine that does not wait for owner answers. Grep: each file matches
  `/teammate .*(handed|gave)|routine/i` in its "When" section.
- AC3. No agent or skill refers to a skill except by its exact quoted `name`. Grep finds no
  "break-down skill".
- AC4. Juno's instructions contain no statement that it starts or hands off execution work. Its
  `description` says it returns a plan. *(Option A only.)*
- AC5. Juno's instructions name Noor as the step for an unclear "done". Noor's and Quill's
  instructions each name Scout for fact checks.
- AC6. `define-done` numbers its checks (D1…) and returns the note "to whoever asked". No mention of
  "the planner" remains.
- AC7. Quill's instructions separate voice work from docs and changelogs, and contain the no
  commit/push/discard, `/commit`, `.env`/secrets and stay-in-task rules.
- AC8. `write-a-changelog` writes to a changelog file only when the owner asked in a chat. Given the
  Friday routine runs on a workspace with commits this week, when it finishes, then
  `git status --porcelain` in that workspace is unchanged.
- AC9. Quill's publishing rule and the www Slack demo agree (per owner Q4).

**Team and routines**
- AC10. `team.json` matches the agreed edge list exactly, stays acyclic (existing test), and no
  chain from the lead through the bundled team needs more than 3 hops to reach any agent on it.
- AC11. On a fresh setup with default picks, Polvo has a delegation line to Noor (per owner Q2).
  Checked on a scratch install: the team screen shows the line, and Polvo's `delegate` description
  lists Noor.
- AC12. Morning summary and Plan my day run as the agent that holds the owner's priorities (per R4).
  Given a priority told to Polvo in chat, when Plan my day runs, then the posted plan mentions it.
- AC13. `packages/bundles/README.md`, `docs/onboarding.md` and www `content.ts` restate the same
  team shape, starters and routine owners as the content.

**Avatars**
- AC14. `apps/www/src` contains no colour, head or accessory literal for a bundled agent. Grep for
  `accessory: "` in `apps/www/src` finds none.
- AC15. For each of the 9 bundled agents, the look www renders equals `agentAvatarSpec(avatarSeed)`
  on color, head and accessory. A unit test asserts this for `CAST` and for the Market agents list.
- AC16. A test fails if a `packages/bundles/content/agents/*.md` `avatarSeed` has no entry in the ui
  preset map.
- AC17. www and web build, and the existing `AgentAvatar` tests pass unchanged.

**Non-functional**
- AC18. Each changed agent's instructions stay within one screen (≤ 25 non-empty lines of body),
  following the "a requirement is clear, not long" house rule.

---

## Owner questions (product only)

1. **Juno.** (A) A planner that returns plans and never delegates execution; (B) Market-only,
   dropped from the starters; or (C) kept as a second coordinator? Recommended: A.
2. **Who Polvo can reach on a fresh install.** Should setup draw lines from Polvo to every installed
   core agent (including Noor, and Bram and Wren when the GitHub plugin adds them), or only to the
   picked starters as today?
3. **Where "done" lives.** Noor's checks are chat-only, pasted into the builder's task (proposed),
   or saved in the repo or a GitHub issue so Bram and Wren read them on PRs? The last two are a
   later flow.
4. **Can Quill post?** Should Quill post to Slack after the owner's approval card, as the www demo
   shows, or never post, in which case the demo changes to Polvo or another agent?
5. **Starters and audience.** Keep Pixel, Juno, Scout and Quill with small-business first messages,
   or switch the default team toward the factory (Noor, Bram, Wren, plus Scout)? Is the www pottery
   studio still the audience?
6. **House voice.** Is one shared voice for Pixel and Quill wanted later, which needs a space-level
   note and a new capability, or are separate per-agent notes acceptable?
7. **Factory roles for Quill and Noor.** Should Quill write PR descriptions or post-merge docs and
   changelogs, and Noor turn issues into done-checks, inside the GitHub loop? This would be a future
   flow, not this pass.

## Owner decisions (2026-11-25)

1. **Juno → planner only (option A).** Returns plans; lines to Noor + Scout only; routines move to the lead (Polvo).
2. **Polvo gets a line to every installed core agent** on a fresh install (Noor, plus Bram/Wren when GitHub adds them, …).
3. Noor's checks: pasted into the builder's task (Kepler's proposal; default — owner didn't override).
4. **Quill may post to Slack after the owner approves** (prompt changes to match the website demo).
5. **Starters → factory team:** Noor, Bram, Wren, Scout with dev-oriented first messages (website/onboarding copy follows).
6. Shared Pixel/Quill voice: not now (each keeps its own note).
7. Quill/Noor in the GitHub loop: future flow, not this pass.
