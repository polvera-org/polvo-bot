---
name: plan
description: Use this skill when the orchestrator (Nova) is planning a task — turning a request into a ministack execution flow. It covers intake assessment (when to elicit Kepler/Turing), how to decompose work into a dependency DAG where parallelism is the absence of an edge, how to write the flow.yaml and plan.mdx artifacts, and how to drive the flow by frontier. Load at the start of the Plan phase.
---

# Plan — author and drive a ministack flow

The plan is the product of the Plan phase: a machine-readable **flow** (a DAG) and
its human-readable **executive summary**. You author it, get human sign-off, then
drive it. There is no state machine — the flow *is* the state.

## Step 1 — Intake assessment

Decide what the task needs before you spend a specialist on it.

- **Trivial** (typo, one-liner, obvious fix): skip the ceremony. Make the change,
  verify, done. Don't author a flow for a one-file edit.
- **Clear task** (defined problem, known target): research, then go straight to
  decomposition. Elicit **Turing** if there are real design decisions.
- **Fuzzy idea** (unclear scope, problem tangled with solution, multiple plausible
  readings): elicit **Kepler** for requirements + acceptance criteria first. Then,
  if design decisions remain, **Turing**.

Elicit a specialist **only when the task needs them.** The roster is a menu, not a
checklist. A small clear change might have a flow of just `implement → verify`.

## Step 2 — Research (you, Nova)

Before decomposing: read the codebase. Capture exact file paths, the existing
patterns downstream agents must follow, constraints, and risks. Concrete beats
vague — "mirror `api/src/auth.ts:checkScope`" not "follow auth conventions."

## Step 3 — Decompose into a DAG

Break the work into **steps**, each owned by one agent and assigned to one phase
(`plan`, `implement`, `verify`, `document`).

The core rule:

> **Parallelism is the absence of a dependency edge.** Two steps with no
> `depends_on` path between them may run at the same time.

So add an edge from B to A (`B.depends_on: [A]`) **only when** B genuinely needs
A's output, or B and A would collide on the same files. Otherwise leave them
independent and they parallelize for free.

Guidelines:
- Split implementation along file/module boundaries so independent pieces don't
  collide. Turing's decomposition tells you where the seams are.
- Verify depends on the implement steps it checks. Document depends on verify.
- Keep steps coherent: one logical unit of work Ada can finish and commit atomically.
- If two steps must touch the same file, either merge them or serialize them with
  an edge — never let parallel agents fight over a file.

## Step 4 — Write the flow.yaml

Write `docs/plans/<slug>.flow.yaml` to the schema (`schema/flow.schema.json`). Use
`templates/flow.yaml` as the starting shape. Every step needs
`id, phase, agent, title`; add `depends_on`, `artifacts`, `status` as needed
(`status` starts `todo`).

Validate it:

```bash
node scripts/validate-flow.mjs docs/plans/<slug>.flow.yaml
```

The validator checks the schema **and** flow integrity: unique ids, every
`depends_on` target exists, and no dependency cycles.

## Step 5 — Write the plan.mdx

Write `docs/plans/<slug>.plan.mdx` from `templates/plan.mdx`. It's a short
executive summary that embeds the shipped components, each pointed at the sibling
flow.yaml so the human view never drifts from the executable flow:

```mdx
import { ExecutionFlowchart, TodoList, PhaseTimeline } from "ministack/components";

# <Name> — Execution Plan
<two-sentence summary>
<PhaseTimeline src="./<slug>.flow.yaml" />
## Flow
<ExecutionFlowchart src="./<slug>.flow.yaml" />
## Work
<TodoList src="./<slug>.flow.yaml" />
## Risks & open questions
- ...
```

Keep the prose short — the components carry the structure. Put real decisions and
risks in the prose; let the flowchart show the parallelism.

## Step 6 — Human sign-off (present in the browser)

**Always present the plan in the browser — never skip this.** Run `ministack view
<slug>` to open the rendered flowchart, todo list, and phase timeline; launch it in
the **background** (it auto-opens the browser and keeps running). Only skip opening
the browser if the human explicitly asks. Describing the plan in chat is not a
substitute — show it. This single checkpoint replaces a pile of gates — make it
count: surface the open questions and the parallel structure so the human can
correct the shape before any code is written.

Keep the viewer up while you drive the flow (Step 7) so the human can watch
`status` update live. **Once the human confirms the feature is done, kill the
`ministack view` background process** so viewers don't pile up across tasks.

## Step 7 — Drive by frontier

Execution is a loop, not a script:

1. Compute the **frontier**: every step whose `depends_on` are all `done` (and
   isn't itself done). `scripts/flow.mjs` exposes `frontier(flow)` if you want it
   computed for you.
2. Dispatch the entire frontier **concurrently** — multiple Agent calls in one
   message. Set each dispatched step's `status: doing`.
3. As each returns, update its `status` to `done` (or `blocked`, and surface it).
4. Repeat until every step is `done`.

Serialize only where the edges force it. Use git worktrees for parallel Ada agents
on overlapping areas. Verify steps (Nebula + live check) gate the document steps
behind them — never let a document step start before its verify is `done`.
