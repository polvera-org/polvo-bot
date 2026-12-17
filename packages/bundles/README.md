# @polvo/bundles

The core catalog: ready-made agents, skills and automations, as data. It is the one data-only kernel plugin (id `bundles`): a manifest and a bundle, no `enable`, nothing registered. Depends on `@polvo/kernel` and `@polvo/base`; its tests also use `@polvo/shared`, to keep the support file limits equal to the skills API's.

```ts
import { bundles, catalog, sourceHash } from "@polvo/bundles";

await kernel.load([claude, cursor, slack, research, bundles]);

catalog.listings;                    // marketplace data, one per entry
catalog.installSet("core/quill");    // { agents, skills, automations } to install with it
catalog.team;                        // suggested delegation lines between the bundled agents
catalog.teamFor(installedKeys);      // only the lines whose two agents are installed
catalog.starters;                    // first-run picks, each with a first message
catalog.lead;                        // the main agent first run sets up (core/lead)
```

## The catalog

Agents (9). All are offered in chat. Names are friendly on purpose; they are teammates in a messenger. The default team is a small software factory: the main agent plans and hands out work, Iza designs, Ayan builds, Vero reviews, Mila looks things up, and the owner merges.

The names below are what a new install gets. Keys never change, and a Market update never renames an installed agent: a space set up before this roster keeps the names it has (its main agent as named at setup, Polvo by default; Juno, Bram, Wren, Quill, Scout) until the owner renames them, and any agent can be renamed in its editor.

| Key | Name | Job | Skills |
| --- | --- | --- | --- |
| `core/lead` | Ori | The main agent and thinking partner: the one you talk to; answers simple things, hands the rest to the team with `spawn`, checks what comes back, reports back | break-down-a-request, catch-me-up, keep-memory-tidy, work-loop, skill-craft |
| `core/juno` | Iza | The architect: designs how a change fits together and splits it into steps; returns a design and does not run it | system-architect, break-down-a-request, keep-memory-tidy |
| `core/noor` | Noor | Pins down what you mean, so everyone knows when it is done | define-done, keep-memory-tidy |
| `core/bram` | Ayan | Writes and fixes code in your workspace, test first | make-a-code-change, systematic-debug, keep-memory-tidy, no-fluff |
| `core/wren` | Vero | Checks a change, runs it, and says plainly what is wrong | review-a-change, live-qa, keep-memory-tidy |
| `core/quill` | Pena | Writes posts, emails, pitches, docs and changelogs in your voice | house-voice, comms-craft, content-strategy, write-a-changelog, update-the-docs, keep-memory-tidy |
| `core/scout` | Mila | Looks things up, checks facts and keeps the docs true, with sources | research-brief, financial-analysis, update-the-docs, keep-memory-tidy |
| `core/pixel` | Pixel | The designer: sets the visual system and shows a landing page or app screen as an HTML mockup before anyone builds it | design-direction, house-voice, keep-memory-tidy |
| `core/sweep` | Sweep | Tidies up notes, memory and loose ends, and asks before deleting | tidy-a-workspace, keep-memory-tidy |

Skills (21): `core/house-voice`, `core/review-a-change`, `core/break-down-a-request`, `core/define-done`, `core/research-brief`, `core/write-a-changelog`, `core/keep-memory-tidy`, `core/make-a-code-change`, `core/update-the-docs`, `core/tidy-a-workspace`, `core/system-architect`, `core/systematic-debug`, `core/live-qa`, `core/catch-me-up`, `core/comms-craft`, `core/work-loop`, `core/financial-analysis`, `core/skill-craft`, `core/content-strategy`, `core/design-direction`, `core/no-fluff`. The engineering and writing skills carry their depth in `references/` beside SKILL.md (checklists, report shapes, examples, and the pt-BR registers and tells of `core/comms-craft` and `core/house-voice`); a test checks that each SKILL.md names every file it ships and ships every file it names. Four skills ship a script, plain Node with no dependency and tested as a child process: `core/financial-analysis` (`scripts/calc.mjs`, every figure it quotes), `core/break-down-a-request` (`scripts/check-plan.mjs`, which checks a plan in its list format: step numbers, "waits for", loops, statuses, and what can start now) and `core/skill-craft` (`scripts/audit.mjs`, which checks a skill draft and warns on front matter keys no loader reads; in a space an agent changes a skill only by proposing it to the owner, `propose_skill_change`), all three in `test/skill-scripts.test.ts`; and `core/update-the-docs`, which also keeps the space's shared folder (`scripts/check-notes.mjs`, a check of its links, `INDEX.md`, `Last verified` dates and symlinks, in `test/check-notes.test.ts`).

Automations (6), all core node types only, all installed switched off:

| Key | Trigger | What it does when on |
| --- | --- | --- |
| `core/morning-summary` | weekdays 08:00 | The main agent posts what matters today to the routine's thread |
| `core/weekly-memory-tidy` | Sundays 18:00 | The main agent tidies its own memory and posts a short report |
| `core/friday-changelog` | Fridays 16:00 | Pena (`core/quill`) drafts the week's changelog in the thread (draft only; no file changes) |
| `core/plan-my-day` | manual | The main agent plans the rest of your day on request |
| `core/morning-brief` | daily 08:00 | Reads who is working, today's agent runs and what waits on the owner (the core read steps), then wakes the main agent in its own chat (`thread: "agent"`), which briefs the owner from the GitHub board and the loop's ledger, and offers to set goals when there are none. Its step has `notify: true` (the default), so a brief that ends well pushes. Starts nothing. Needs `github` |
| `core/hourly-work-loop` | every hour | Reads the same three steps, then five `core.branch` steps in a row (nobody working, 06:00 or later, before 22:00, fewer than 8 children started today, fewer than 6 things waiting on the owner); only past all five it wakes the main agent in its own chat, which reads its goals in `work-loop.md`, claims the next Ready issues and starts one child each. Needs `github` |

The work loop (`core/work-loop`, "Run the work loop"; the "Work loop" and "Morning brief" routines) is the main agent keeping a GitHub project board moving. The graphs stay thin and generic: a schedule, the three core read steps, for the loop a chain of `core.branch` steps the owner can read and change, and one `core.prompt_agent` into the main agent's own chat, where it may lead. Each prompt says where the goals are (`work-loop.md` in shared memory) and states the limits; the skill keeps to them. Hard limits stay in the environment (no merge, no push to a base branch, no deploy); only the soft rules are prompt text. Each of those steps sets its own `timeoutMs` (1 hour for the loop, 2 hours for the brief), because a busy chat makes the step wait its turn and the 2-minute default would give up (tested). The procedure lives in the skill, with its depth in `references/`: the `gh` commands for the board, the brief's shape, a template of the owner's `work-loop.md` settings note in shared memory, and the generic standing orders each child gets. The skill finds the board from that note, or from the repository's linked board; no board, owner or organisation is named in the content. Both routines list `needs: [github]`. Goals are set and changed only in the owner's chat with the main agent (the skill's `## No goals` and `references/replan.md` `## First goals`); a loop round that starts nothing answers in one line, and the loop's step has `notify: false`, so it never pushes when it ends well; an hour a branch says no wakes no agent and leaves no message in its routine thread either (only read steps and branches ran). The goals gate and the Can lead check are the main agent's now: woken with no goals, or without Can lead, it starts nothing and says so in one line. A copy installed before v6 (Work loop) or v4 (Morning brief) still calls `work_status`: when the space opens, a copy the owner never changed takes the new version, kept on and kept as theirs; an edited one is switched off with a reason that says to update it (`migrateRetiredTools` in `@polvo/automations`).

There is no keyword-message automation: the only message trigger is `slack.message`, which belongs to the Slack plugin.

Ayan and Vero are also the GitHub plugin's fixer and reviewer: its automations name `core/bram` and `core/wren`, and installing one installs them when missing. Those runs are untrusted (no skills, tools or memory reach them), so what both need on a pull request is in their instructions, and the PR-specific rules are in the GitHub prompts.

The routines that read the owner's priorities, and the memory tidy-up, run as the main agent: it is the agent the owner talks to, so its memory holds the priorities. Their prompt step holds `"agentId": "main"` (`MAIN_AGENT_REF` of `@polvo/base`), not `core/lead`, and `core/lead` is not in their `agents`: the step reads the space's main agent when it runs (`getMainAgent`), so the installed graph is the same in every space and follows a change of main agent with no edit. Installing one installs no agent in a space that has a main agent; in a space with none it installs `core/lead` and makes it the main agent, unless the space already has `core/lead` (with Can lead or direct chat turned off): that agent is left as the owner set it, and the step fails with `NO_MAIN_AGENT` until the space has a main agent. The main agent, when there is one, gets the routine's `skills`. A copy installed before the reference keeps the id it holds and shows an update.

Team shape (`content/team.json`): hub and spoke. The main agent (`core/lead`) may hand work to every other bundled agent, and no other agent hands work to anyone: the main agent routes between them (a finished change goes to the reviewer through it). The agents' instructions never name another agent, because names differ per install. It is acyclic, and no chain from the main agent is longer than the 3 hops the team rules allow (tested).

Starter picks (`content/starters.json`): `core/juno`, `core/bram`, `core/wren`, `core/scout` (architect, builder, reviewer, researcher), each with a one-line blurb and a suggested first message about the owner's project. The same file names the main agent (`lead`: `core/lead`) and its first message. First run creates it under the owner's chosen name, face and personality, and gives it a line to each starter picked as its team. When a plugin installs core agents it needs (Ayan and Vero with the GitHub plugin, when missing), the main agent gets a line to each agent that install created, unless the line would make a loop or a chain longer than 3 hops. An agent the owner adds from the Market gets no line on its own: the team screen suggests the main agent's line to it from `team.json`.

## What lives where

```
content/agents/<name>.md          front matter + the agent's instructions as the body
content/skills/<slug>/SKILL.md    front matter + the skill body
content/skills/<slug>/<files>     optional: references/, scripts/, templates beside SKILL.md
content/automations/<slug>.json   one automation: metadata and graph
content/team.json                 delegation lines
content/starters.json             first-run picks
src/                              loader, catalog, plugin (no content)
test/versions.lock.json           version and hash of every entry
```

The loader reads `content/` once when the package loads. Nothing is generated at run time.

A skill's other files ship with it as `files` (path relative to the skill folder, UTF-8 text). Install and update copy them into the space, and each run writes them beside the skill's SKILL.md, so SKILL.md can point at `references/guide.md` or `scripts/check.mjs`. Rules the loader enforces, failing the package load otherwise:

- Names use only letters, digits, `.`, `-` and `_`, and do not start with `-` or `.`. Names starting with a dot (`.DS_Store`, `.gitkeep`) are left out.
- Each entry under `content/skills/` is a real folder, not a symlink or a file.
- No symlinks, to files or folders, wherever they point.
- No name the image build leaves out (`.dockerignore`): `*.env`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.log`, `*.sqlite`, `*.sqlite3`, `*.tsbuildinfo`, `auth.json`, `id_rsa*` and the other key names, `coverage`, `dist`, `node_modules`, `test-results`, `playwright-report`. The image would ship the skill without them.
- Text only: a file that is not valid UTF-8 (an image, an archive) is refused. A byte order mark is kept as it is.
- At most 64 files, 256 KiB each and 1 MiB together (`SKILL_FILES_MAX`, `SKILL_FILE_MAX_BYTES`, `SKILL_FILES_MAX_BYTES` in `src/load.ts`).
- Files are written without the executable bit: SKILL.md runs a script through its interpreter (`node scripts/check.mjs`, `sh scripts/run.sh`).
- The files are part of the skill's content hash, so changing, adding or removing one needs a version bump like any other edit.

Front matter fields. Every file: `key`, `version`, `name`, `summary` (one line for cards), `pitch` (one line, why you would want it), `tags`, `needs` (plugin ids; `[]` for none). Skills add `description` (must start "Use this when"). Agents add `description` (the router sees it), `avatarSeed`, `tools`, `skills`, `directChat`, the four traits (`role`, `tone`, `autonomy`, `detail`, plus `expertise` tags) and the suggested caps `runCapMicrousd` and `weeklyCapMicrousd` (whole micro-USD); optional `canLead: true` installs it with Can lead on (only on a fresh install, never by an update; not content). Automations add `whenOn` (plain-language account of what happens when it is on), `agents`, `skills`, `graph`.

## Installing, editing, updating

- `sourceHash(kind, entry)` is the sha-256 of `contentOf(kind, entry)`: the editable part only (agent: name, description, instructions, avatarSeed, tools, skills, directChat; skill: name, description, body, files; automation: name, graph). Store it as `source_hash` and compute `content_hash` the same way on every save. Edited means `content_hash <> source_hash`. Key, version, summary, tags and listing data are not content.
- Update available means the bundle `version` is higher than the stored `source_version`.
- A test compares each entry's hash with `test/versions.lock.json`. Change an entry's content without raising `version` and the test fails.

## Adding or changing an entry

1. Add the file under `content/` (copy a neighbour). Keys are `core/<slug>`, forever.
2. Agents list only skill keys that exist; automations list the agent and skill keys they use, and every `core.prompt_agent` `agentId` must be one of the automation's `agents`, or `"main"` (`MAIN_AGENT_REF` of `@polvo/base`: the space's main agent when the step runs, never listed in `agents`).
3. To change an existing entry, edit it and raise its `version` by one.
4. Run `pnpm --filter @polvo/bundles lock` to refresh `test/versions.lock.json`, then `pnpm --filter @polvo/bundles test`. The tests check the bundle with `checkBundle`, automation graphs (core nodes only, one trigger, no cycle, templates point upstream, valid schedules), the team shape, starter picks, listings and the kernel's plugin conformance suite.
5. Keep text plain: short instructions, a "When unsure:" paragraph for agents, a "Use this when" line for skills, no real company or person names, no secrets. Everything under `content/` is public and harness-neutral: no personal paths, hosts, vault or tool names of one setup, and no mechanics of one coding tool. A denylist test in `test/content.test.ts` reads every content file and fails on them; it keeps its patterns, not the docs.

## Things the installer must do (decisions)

- **Agent references in graphs.** `core.prompt_agent` nodes hold a bundled agent **key** in `config.agentId` (for example `core/quill`). On install, replace each such key with the id of the installed agent. Install the automation's `agents` and `skills` first. `"main"` is not a key: it stays as it is, and the step asks the space's main agent when it runs (`bundleDeps` gets `mainAgent: true`).
- **Skill names.** `BundledSkill.name` is a display name ("Write in the house voice"). Derive the `SKILL.md` frontmatter name (a slug such as `house-voice`) from the key's last segment.
- **Memory.** Instructions say the memory folder is named in the notes after them (architecture 6.4); the skills never hard-code a path.
