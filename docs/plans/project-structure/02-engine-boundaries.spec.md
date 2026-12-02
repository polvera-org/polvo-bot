# Step 3 spec: the engine's core stops importing its product areas

Status: spec for step 3 of [project-structure.design.md](../project-structure.design.md), awaiting
owner sign-off. No code has changed.

Written against `origin/dev` at `91c0a4be`. Every file and line below is from that commit. Step 2
(the `Launcher`) lands first and edits `isolation/`, `harness-login/` and `runs/`, so sub-step A
starts by listing the edges again (the new lint rule prints them).

Revised after cross-check: three orderings this spec did not state. C and D must not be open
while sub-steps 2c to 2e of `01-launcher.spec.md` are (they share `checks/index.ts`,
`compose/index.ts`, `core/context.ts` and `packages/engine/README.md`). D edits
`apps/api/src/routes/proposals.ts` and `review.ts`, which step 4.2 of
`03-api-modules-and-ground-rules.spec.md` renames: D and 4.2 run one after the other, and if 4.2
went first the two files are `apps/api/src/modules/proposals/proposals.routes.ts` and
`modules/review/review.routes.ts`. A and 2a both add a rule to `eslint-rules/index.js` and a
block to `eslint.config.js`: one after the other. `README.md` in this folder has the whole
order.

Paths without a package are relative to `packages/engine/src/`.

---

## Goal

1. No file of the engine's core imports `delegation/`, `orchestration/`, `proposals/`, `checks/`
   or `queue/`, as a value or as a type. An engine with no product extension registered still
   boots, runs a turn, and pushes a branch through an approval card.
2. The same one-way rule is written down for the engine's other groups (safety, the run
   environment, harness operations), with today's exceptions listed by file.
3. Both rules are checked by lint, with a test that fails when the rule stops matching the code
   it was written for (a moved folder, a stale exception).
4. Package edges (who may depend on whom, plugins never on the engine) are one table checked by a
   script.

## Non-goals

- No new package and no package rename. `@polvo/orchestration` comes after the roster.
- No change to what delegation, orchestration, proposals, checks or the queue do, or to their
  tools, texts and routes. `apps/api/src/compose.ts` does not change.
- No untangling inside a group: `proposals/` and `orchestration/` import each other, and so do
  `runs/`, `sessions/` and `threads/`. Both stay as they are.
- No inversion of the run environment's imports of the core (section "Other groups" says why).
- `threads/chats.ts:112` reads the `children` table through `@polvo/db` (`listChildren`). That is
  product knowledge in the core, but it is not an import between areas. It stays.
- `PrBinding.proposalId` and `textVersion` (`sessions/actions/types.ts:46-48`) stay: they are data
  on an approval card, and cards made before this step must still resolve.

---

## Current state

### Groups

| Group | Areas | Rule after this step |
| --- | --- | --- |
| safety | `secrets`, `redact`, `budget`, `egress` | Imports no other engine area, not even another safety area |
| run environment | `sandbox`, `isolation`, `computer`, `testdb` | May import safety and its own group. Seven listed exceptions into the core |
| core | `core`, `events`, `routing`, `approvals`, `audit`, `extension`, `tools`, `runs`, `threads`, `sessions`, `intake`, `recovery`, `work`, `compose`, and the two root files `publish.ts` and `workspaces-service.ts` | May import safety, the run environment and its own group. Never product, never harness operations |
| product | `delegation`, `orchestration`, `proposals`, `checks`, `queue` | May import everything except harness operations |
| harness operations | `harness-install`, `harness-login` | May import safety. Two listed exceptions into the core |
| entry | `index.ts` | Re-exports every area |

Where the code disagrees with the first classification:

- `publish.ts` (406 lines, the GitHub plugin's fix publishing) and `workspaces-service.ts` sit in
  `src/` beside the folders, in no area. `compose/` and `orchestration/limits.ts:7` import them.
  They count as core. They do not move: the rule names them, so a third root file fails lint
  until it is classified.
- `routing` is core by role (the router hook's types) but imports no area.
- `testdb` is listed under "orchestration" in the engine README. `compose/index.ts:43` builds it
  and `runs` consumes it as an env provider. It belongs to the run environment.
- `computer` is used as a value by `runs` (three imports), `tools/proxy.ts:18` and
  `compose/index.ts:25`, so it sits below the core. It stays in polvo after Sandcrab (the
  credential broker), unlike most of its group.
- `core/context.ts` is the dependency bag, not a bottom layer: it imports types from `budget`,
  `egress`, `isolation`, `redact`, `secrets`, `routing` and `runs` (lines 18 to 25).
- The safety areas need `@polvo/workspaces`: `redact/patterns.ts:65`, `secrets/store.ts:30` and
  `secrets/values.ts:4` (the design lists the first two).

### Import matrix

Each cell is value imports / type-only imports, counted from the `import` and `export … from`
statements of `src/` (no file uses a dynamic `import()` of another area). A row is who imports,
grouped by target group. `index.ts` is left out.

| Area | safety | run environment | core | product |
| --- | --- | --- | --- | --- |
| `secrets`, `redact`, `budget`, `egress` | none | none | none | none |
| `routing` | none | none | none | none |
| `sandbox` | `egress` 1/1, `redact` 0/1 | none | **`core` 1/1** | none |
| `isolation` | none | `sandbox` 1/0 | **`core` 0/2, `runs` 1/0** | none |
| `computer` | `egress` 0/1, `redact` 0/1, `secrets` 0/1 | none | **`audit` 0/1** | none |
| `testdb` | `redact` 0/1 | none | **`runs` 0/1** | none |
| `harness-install` | none | none | none | none |
| `harness-login` | `egress` 0/1 | none | **`runs` 2/0** | none |
| `core` | `budget` 0/1, `egress` 0/1, `redact` 0/1, `secrets` 0/1 | `isolation` 0/1 | `routing` 0/1, `runs` 0/1 | none |
| `events` | `redact` 1/1 | none | `core` 2/0 | none |
| `approvals` | `redact` 0/1 | none | `core` 2/1 | none |
| `audit` | `redact` 0/1 | none | none | none |
| `extension` | none | none | `runs` 0/1, `tools` 0/1 | none |
| `tools` | `budget` 2/2, `redact` 0/3, `secrets` 0/1 | `computer` 1/1 | `approvals` 0/3, `audit` 0/2, `core` 2/1, `events` 0/1, `extension` 0/1 | none |
| `runs` | `budget` 5/1, `egress` 1/1, `redact` 0/1 | `computer` 3/3, `isolation` 2/1, `sandbox` 1/0 | `approvals` 0/1, `audit` 0/1, `core` 11/7, `events` 1/2, `extension` 0/3, `routing` 0/1, `sessions` 2/4, `threads` 0/1, `tools` 1/5, `work` 1/0 | none |
| `threads` | `redact` 0/1 | none | `approvals` 0/1, `audit` 0/2, `core` 9/5, `runs` 1/4, `sessions` 2/2 | none |
| `sessions` | `redact` 0/6, `secrets` 0/2 | none | `approvals` 0/3, `audit` 0/2, `core` 9/6, `threads` 0/1 | **`proposals` 3/1, `checks` 1/0, `orchestration` 1/0** |
| `intake` | none | none | `audit` 0/1, `core` 0/1, `runs` 0/1, `threads` 0/1 | none |
| `recovery` | `redact` 0/1 | none | `approvals` 0/1, `core` 0/1, `events` 1/0, `sessions` 1/0, `threads` 0/1 | none |
| `work` | `redact` 0/1 | none | `core` 0/1 | none |
| `compose` | `egress` 1/0 | `computer` 1/0, `sandbox` 1/0, `testdb` 1/1 | `approvals`, `audit`, `core`, `events`, `extension`, `intake`, `recovery`, `runs`, `sessions`, `threads`, `tools`, `publish.ts`, `workspaces-service.ts` | **`proposals` 0/1** |
| `publish.ts`, `workspaces-service.ts` | `redact` 0/2, `secrets` 0/1 | none | `core` 2/2, `sessions` 1/1 | none |
| `checks` | none | none | `audit` 0/1, `core` 1/1, `sessions` 2/1 | none |
| `delegation` | `budget` 1/1, `redact` 0/1 | none | `compose` 0/1, `core` 2/2, `events` 1/0, `extension` 0/2, `tools` 0/1 | none |
| `orchestration` | `budget` 3/0 | none | `compose` 0/2, `core` 9/3, `events` 0/1, `extension` 0/5, `runs` 0/1, `sessions` 7/3, `tools` 0/2, `publish.ts` 1/0 | `checks` 1/1, `delegation` 2/0, `proposals` 2/1 |
| `proposals` | `redact` 0/4, `secrets` 0/3 | none | `audit` 0/2, `compose` 0/1, `core` 7/3, `extension` 0/2, `sessions` 7/3, `tools` 0/1, `work` 1/0 | `orchestration` 3/0 |
| `queue` | none | none | `approvals` 0/2 | `orchestration` 5/4, `proposals` 0/2 |

Bold cells break the rule of their group. The safety rule holds today with no exception.

### Back-edges from the core into product

Seven import statements, in four files. The design counted six; it folded two lines of
`sessions/actions.ts` into one row.

| # | File:line | Imports | Kind | What it is used for |
| --- | --- | --- | --- | --- |
| 1 | `sessions/actions.ts:18` | `createProposals` from `proposals/service.js` | value | The session actions build the proposals service (`actions.ts:108-125`), hand it eight of their own functions, and return it as `actions.proposals` |
| 2 | `sessions/actions/ctx.ts:21` | `Proposals` from `proposals/service.js` | type | The `proposals` field of the actions' context (`ctx.ts:46`) |
| 3 | `compose/index.ts:35` | `Proposals` from `proposals/index.js` | type | `Engine.proposals` (`compose/index.ts:86`, set at `:320`), read by two API routes |
| 4 | `sessions/actions/pull-requests.ts:19` | `publishBranch`, `remoteNameCandidates` from `proposals/publish.js` | value | The push and the pull request of a plain approval card (`:304`), and the remote names it tries (`:55`) |
| 5 | `sessions/actions.ts:60` | `nextRemoteNames`, `remoteNameCandidates` from `proposals/publish.js` | value (re-export) | Read by `packages/engine/test/sessions/writeup.test.ts:24` only |
| 6 | `sessions/actions/ctx.ts:17` | `CHECKS_AUDIT_ACTION` from `checks/index.js` | value | The audit action `checksOf` (`ctx.ts:98-121`) reads the newest check result under |
| 7 | `sessions/actions/ctx.ts:20` | `MERGED_INTO_LEAD_REFUSAL`, `sentences` from `orchestration/refusals.js` | value | `refuseOnMergedChild` (`ctx.ts:169-187`) refuses a pull request for a stacked child its lead merged |

What rides on edges 1 to 3 without an import of its own:

| Where | What the core does with proposals |
| --- | --- |
| `sessions/actions/pull-requests.ts:126-171` | The owner's "Open a pull request" on a chat's main folder calls `c.proposals.propose` and binds the card to the proposal |
| `sessions/actions/pull-requests.ts:386-443` | An approved card with a `proposalId` calls `c.proposals.approveFromCard` |
| `sessions/actions.ts:129-145` | A denied card with a `proposalId` calls `proposals.decide(…, "reject")` |
| `orchestration/index.ts:99`, `orchestration/merge.ts:489,723`, `proposals/tools.ts:201` | Product code reaches the service through `engine.internals.actions.proposals` |
| `apps/api/src/routes/proposals.ts:38`, `apps/api/src/routes/review.ts:71` | The API reaches it through `deps.engine.proposals` |

No test-support file has a back-edge: `packages/engine/test/support/engine.ts` imports the
package entry and `runs/autonomy.js`, and registers no extension. Tests are outside the rule.

---

## Design

Three mechanisms, the smallest that fit each edge:

| Edge | Mechanism | Why this one |
| --- | --- | --- |
| 4, 5 | Move `proposals/publish.ts` to `sessions/publish.ts` | It imports nothing of `proposals/` (one type from `secrets/`). Both the plain card and proposals publish with it; the lower side owns it |
| 6 | Move the constant to `sessions/writeup.ts`, beside `ChecksNote` | The core already parses that audit row (`ctx.ts:113-120`). `checks/` imports `sessions/` already (`checks/index.ts:20-22`) and re-exports the name |
| 1, 2, 3, 7 | A port on the engine's extension point | The core needs three calls into product code at request time, and must work when nobody answers |

### The port

In `extension/index.ts`, with the other things an extension gives the core:

```ts
/**
 * What the product layer adds to the owner's push and pull request (`sessions/actions/`).
 * One extension may provide it. Absent: every card is a plain card.
 */
export interface PullRequestProposals {
  /**
   * Throws an `EngineError("refused")` when this chat's work does not go out on its own
   * (a stacked child its lead merged). Called before anything else is read. Added in sub-step D.
   */
  refuse(space: SpaceRef, session: Session): Promise<void>;
  /** The owner's "Open a pull request" on a chat's main folder: made or re-pinned as a proposal. */
  propose(
    space: SpaceRef,
    input: {
      sourceThreadId: string;
      sessionId: string;
      title?: string;
      body?: string;
      commitUnsaved: false;
      by: { kind: "owner"; userId: string };
    },
  ): Promise<ProposedPullRequest>;
  /** The owner approved a card bound to a proposal, as it showed these values. */
  approveFromCard(
    space: SpaceRef,
    proposalId: string,
    seen: { userId: string; tipSha: string; title: string; body: string; textVersion?: string },
  ): Promise<"publishing" | "waiting_parent" | "changed" | "rejected">;
}

/** What the card needs of a proposal. `ProposalView` has every field. */
export interface ProposedPullRequest {
  id: string;
  remoteBranch: string | null;
  tipSha: string;
  baseBranch: string;
  baseKind: "folder" | "stack";
  title: string;
  body: string;
  textVersion: string;
}

export interface EngineExtension {
  // … today's members, unchanged
  /** Pull request proposals for the owner's cards. At most one extension provides this. */
  pullRequests?: PullRequestProposals;
}
```

`Extensions` gains one method and one check:

```ts
/** The registered provider, or null. */
pullRequests(): PullRequestProposals | null;
// register(): a second extension with `pullRequests` throws, like a taken host tool name.
```

The session actions get a reader, not the object, so nothing depends on the order of
construction:

```ts
// sessions/actions/types.ts, in SessionActionsDeps
/** The registered proposals, read at each call. Absent or null: plain cards only. */
pullRequests?: () => PullRequestProposals | null;

// compose/index.ts, in createSessionActions({ … })
pullRequests: () => extensions.pullRequests(),
```

`engine.extend` fits here: the port is optional, registered once, and read late, like
`hostTools`. It does not fit the two moves above (no behaviour to inject, only a file in the
wrong folder), and it is not used for the denied-card listener, which moves whole (below).

### Who builds the proposals service

`proposals/` builds its own service from the engine's public parts. A new file
`proposals/extension.ts` takes `createProposalExtension` out of `proposals/tools.ts` (605 lines
already) and makes it the one place a proposals service is made:

```ts
export interface ProposalExtension {
  proposals: Proposals;
  extension: EngineExtension;
  /** Removes the denied-card listener. */
  dispose(): void;
}

export function createProposalExtension(
  engine: Engine,
  o: ProposalToolsOptions = {},
): ProposalExtension;
```

It does three things:

1. `createProposals({ workspaces, credentials, audit: engine.audit, redactor, events, log:
   deps.log.child({ area: "proposals" }), session })`, with `deps` and `actions` from
   `engine.internals`. These are the same objects `sessions/actions.ts:108-115` passes today.
   `session` is seven functions of `engine.internals.actions`: `load`, `commitRef`, `writeupOf`,
   `checksOf`, `remoteNameFor`, `rangeDiff`, `tellPublished`.
2. `engine.approvals.onResolved(…)` with the body of `sessions/actions.ts:129-145`, unchanged.
3. Returns the extension: `name: "proposals"`, `hostTools: proposalTools(engine, { ...o,
   proposals })`, the guide, and `pullRequests: { refuse, propose, approveFromCard } satisfies
   PullRequestProposals`.

For that, `createSessionActions` returns four more of its bound functions (`writeupOf`,
`checksOf`, `remoteNameFor`, `tellPublished`; the other three are returned today) and no longer
returns `proposals`. `ProposalSessionOps` (`proposals/types.ts:226-262`) loses
`refuseOnMergedChild` in sub-step D; `proposals/propose.ts:120` then calls the function directly.

**Who registers.** `createOrchestration`, as today (`orchestration/index.ts:96`). It calls
`createProposalExtension(engine, { leadLocks })`, registers the extension, keeps `proposals` on
its context (`Ctx.proposals`), starts the watcher with it, exposes it as
`Orchestration.proposals`, and calls the handle's `dispose` in its own. So `apps/api/src/compose.ts`
and the boot order in the engine README do not change. A separate registration in `apps/api` was
rejected: it needs the lead-chat lock passed between two factories, and the roster project will
reshape this seam anyway.

**Boot order.** `createEngine` → `createDelegation`, `extend` → `createOrchestration` (builds
proposals, registers the `proposals` extension) → `extend(orchestration.extension)` → `provide`
→ `start` → `openSpace`. The core reads the port at the first owner request, long after.
Proposals recover a space lazily (`c.ops.ready`), as today.

**`Engine.proposals` goes.** The two API routes read `OrchestrationService` from the kernel's
services, as `apps/api/src/routes/children.ts:28-32` does, and use its `.proposals`. Without
orchestration the proposal routes answer `service_unavailable` with "Pull request proposals are
not available on this server." In production orchestration is always registered.

### Without a provider

| Call | Today | No provider registered |
| --- | --- | --- |
| Run a turn, commit, discard, diff, sync | No proposals involved | Same |
| "Open a pull request", main folder (`pull-requests.ts:126`) | Proposal, card bound to it | Skips the branch: the plain card that push-only and extra folders already get (`:173-255`) |
| Approve a plain card | `publishBranch` | Same |
| Approve a card that has a `proposalId` (`:271`) | `approveFromCard` | Tells the chat "The push did not go through: pull request proposals are not available on this server." and calls `tellPublished` with `ok: false`. Reachable only if a server drops the product layer with such a card pending |
| Deny a card that has a `proposalId` | Proposal rejected | Nothing: no listener |
| Merged stacked child | `merged_into_lead` refusal | No children exist without orchestration; the generic refusal that follows would answer |

### The moved refusal

`refuseOnMergedChild` (`sessions/actions/ctx.ts:169-187`) moves to `orchestration/refusals.ts`
unchanged, next to the sentence and the reason it throws. `sessions/actions/pull-requests.ts:104`
becomes `await c.d.pullRequests?.()?.refuse(space, session)`. The core then no longer reads
`getChildByThread`.

---

## Other groups

**Safety.** Holds today: `secrets`, `redact`, `budget` and `egress` import no engine area, each
other included. The rule makes it stay so. Nothing to change.

**Run environment and harness operations.** Nine imports reach into the core. None is inverted
in this step; each is an exception in the rule, with its reason:

| File:line | Imports | Kind | Decision |
| --- | --- | --- | --- |
| `sandbox/index.ts:27` | `EngineConfig`, `SpaceRuntime` from `core/context.js` | type | Accepted. A local config slice would be a second type to keep in step |
| `sandbox/index.ts:28` | `EngineError` from `core/errors.js` | value | Accepted. `core/errors.ts` imports `@polvo/base` only; sixteen uses in `sandbox/` |
| `isolation/ports.ts:5` | `EngineConfig` from `core/context.js` | type | Accepted. Most of `isolation/` is deleted when Sandcrab lands |
| `isolation/self-test.ts:32` | `EngineConfig` from `core/context.js` | type | Accepted, same reason |
| `isolation/ports.ts:6` | `PORT_BASE`, `PORTS_PER_SLOT` from `runs/slots.js` | value | Accepted, same reason. The only run-time cycle of the nine (`runs` imports `isolation`); step 2 removes the other half when `runs/autonomy.ts` reads the launcher's capabilities |
| `computer/broker.ts:46` | `EngineAudit` from `audit/index.js` | type | Accepted. `audit/` imports one type of `redact/` and nothing else |
| `testdb/index.ts:8` | `EnvProvider` from `runs/index.js` | type | Accepted. `testdb` is an env provider for runs by definition |
| `harness-login/file.ts:27` | `ensureHarnessState` from `runs/harness-state.js` | value | Accepted. The ownership work in that file goes with Sandcrab |
| `harness-login/file.ts:28` | `defaultHomeOps` from `runs/untrusted-home.js` | value | Accepted. `runs/untrusted-home.ts` is on the design's deleted list |

Revised after cross-check: six of the nine line numbers were one too low and are corrected
above. Read against `01-launcher.spec.md`, step 2 removes none of the nine and adds none,
on one condition: its sub-step 2e writes `isolationProof` with its sentences inside `isolation/`
and does not import them from `runs/autonomy.ts` (01 now says so). Step 2 does remove allowed
edges (`runs` and `core` stop importing `isolation/` for the two predicates), which the rule does
not list.

Inverting them now moves code that the Sandcrab project deletes or rewrites. The rule keeps the
list from growing, and its test fails when an entry is no longer needed, so the list shrinks on
its own as Sandcrab lands.

---

## Enforcement

### Engine areas: one local rule, `polvo/engine-areas`

The design asks for `no-restricted-imports` blocks. This spec proposes a rule in the local
plugin instead (`eslint-rules/index.js`, about sixty lines), for three reasons found in
`eslint.config.js`:

- Both `no-restricted-imports` rules are taken for the engine's files: the core one by the
  database boundary (`dbBoundary`), the `@typescript-eslint` one by the package-internals ban. A
  later block replaces a rule's options, so every engine block would restate both lists.
- A pattern matches the text of the import, not the file it resolves to. "No other engine area"
  for `egress/` needs the name of every other folder, and a folder added later is not in it.
- A pattern cannot fail on a folder nobody classified. The local rule can.

What the rule does, for a file under `root`:

- reads every `import`, `export … from`, `import("…")` with a literal, and `import("…").T`
  type; type-only imports count;
- resolves a relative specifier to a file; the area is the first path segment under `root` (a
  file directly in `root` is its own area);
- same area: allowed. Another area of the same group: allowed, unless the group is in `alone`
  (revised after cross-check: the bullet left this out, and read literally it refused `runs`
  importing `sessions`). Otherwise the importing group must list the target's group in `may`, or
  the pair (file, target file) must be in `except`;
- an area in no group is an error on every file of it, and on every import of it.

Its options live in `eslint.config.js` and are exported, as `dbBoundary` is:

```js
export const ENGINE_AREAS = {
  root: "packages/engine/src",
  groups: {
    safety: ["secrets", "redact", "budget", "egress"],
    environment: ["sandbox", "isolation", "computer", "testdb"],
    core: [
      "core", "events", "routing", "approvals", "audit", "extension", "tools", "runs",
      "threads", "sessions", "intake", "recovery", "work", "compose",
      "publish.ts", "workspaces-service.ts",
    ],
    product: ["delegation", "orchestration", "proposals", "checks", "queue"],
    "harness-ops": ["harness-install", "harness-login"],
    entry: ["index.ts"],
  },
  may: {
    safety: [],
    environment: ["safety"],
    core: ["safety", "environment"],
    product: ["safety", "environment", "core"],
    "harness-ops": ["safety"],
    entry: ["safety", "environment", "core", "product", "harness-ops"],
  },
  /** Groups whose areas do not import each other either. */
  alone: ["safety"],
  /** One line per accepted import, with the reason. A new line is a reviewed change. */
  except: [
    { from: "sandbox/index.ts", to: "core/errors.ts", why: "the engine's error type" },
    // … the nine of "Other groups", and until sub-step D the seven back-edges
  ],
};

export const engineAreas = [
  { files: ["packages/engine/src/**/*.ts"], rules: { "polvo/engine-areas": ["error", ENGINE_AREAS] } },
];
```

**Exceptions** are recorded in `except` and nowhere else: no `eslint-disable` for this rule.
The acceptance of this step is that no entry starts in the core or in safety.

**Tests**, both run by `pnpm lint:root` (which every scoped check of a code change runs:
`lint_root` in `scripts/ci-scope.mjs`):

- `eslint-rules/index.test.mjs`: `RuleTester` cases with a `filename`: allowed and refused pairs
  for each group, a type-only import, an `export … from`, an unclassified folder, an exception.
- `eslint-rules/engine-areas.test.mjs` (new; the glob `eslint-rules/*.test.mjs` picks it up),
  against the real tree and the real config, the way `packages/db/test/boundary.test.ts` lints
  probes with `dbBoundary`:
  1. every folder and `.ts` file directly under `packages/engine/src` is in exactly one group,
     and every name in a group exists. A renamed or moved area fails here;
  2. linting `packages/engine/src/**/*.ts` with `except: []` reports exactly the pairs in
     `except`. An unlisted import fails, and so does an exception that no import needs any more;
  3. a probe text at `packages/engine/src/sessions/probe.ts` importing `../proposals/index.js`
     is refused through `engineAreas`. This proves the block's `files` glob still reaches the
     engine;
  4. from sub-step D: no `except` entry has `from` in the `core` or `safety` group.

Not verified: how long test 2 takes. It parses about 230 files with the plain TypeScript parser,
no type information; expected in seconds.

### Packages: one table, `scripts/package-edges.mjs`

Today a package edge is a line in a `package.json`, and nothing says which lines are allowed.
pnpm's layout already makes an undeclared `@polvo/*` import fail the typecheck in `src/`, and
`scripts/cross-reads.mjs` covers tests. So checking the declared dependencies against a table
checks the imports. A script like `scripts/db-boundary.mjs` does it:

```js
/** Every workspace package and the workspace packages it may depend on (any dependency kind). */
export const MAY_DEPEND = {
  "@polvo/base": [],
  "@polvo/ui": [],
  "@polvo/kernel": ["@polvo/base"],
  "@polvo/db": ["@polvo/base"],
  "@polvo/shared": ["@polvo/base"],
  "@polvo/router": ["@polvo/base"],
  "@polvo/acp": ["@polvo/base", "@polvo/kernel"],
  "@polvo/bundles": ["@polvo/base", "@polvo/kernel"],
  "@polvo/web-tools": ["@polvo/base", "@polvo/kernel"],
  "@polvo/workspaces": ["@polvo/base", "@polvo/kernel"],
  "@polvo/site-kit": ["@polvo/base", "@polvo/ui"],
  "@polvo/automations": ["@polvo/base", "@polvo/db", "@polvo/kernel", "@polvo/shared"],
  "@polvo/pages": ["@polvo/base", "@polvo/db", "@polvo/kernel", "@polvo/site-kit"],
  "@polvo/engine": ["@polvo/base", "@polvo/db", "@polvo/kernel", "@polvo/workspaces"],
  "@polvo/plugin-claude": ["@polvo/acp", "@polvo/base", "@polvo/kernel"],
  "@polvo/plugin-codex": ["@polvo/acp", "@polvo/base", "@polvo/kernel"],
  "@polvo/plugin-antigravity": ["@polvo/acp", "@polvo/base", "@polvo/kernel"],
  "@polvo/plugin-cursor": ["@polvo/base", "@polvo/kernel"],
  "@polvo/plugin-slack": ["@polvo/base", "@polvo/kernel"],
  "@polvo/plugin-github": ["@polvo/automations", "@polvo/base", "@polvo/db", "@polvo/kernel", "@polvo/shared"],
  "@polvo/plugin-research": ["@polvo/automations", "@polvo/base", "@polvo/db", "@polvo/kernel", "@polvo/web-tools"],
  "@polvo/web": ["@polvo/shared", "@polvo/ui"],
  "@polvo/www": ["@polvo/ui"],
  "@polvo/api": "*", // the composition root
};
```

The table is what the `package.json` files hold at `91c0a4be`. The script fails when:

- a package's workspace dependencies differ from its row, either way (the table is the truth, so
  it cannot go stale);
- a workspace package has no row, or a row names a package that does not exist;
- three rules that hold whatever the table says: only `@polvo/api` depends on `@polvo/engine`;
  only `@polvo/api` depends on a `@polvo/plugin-*`; `@polvo/kernel` depends on `@polvo/base` only.

It reads the workspace with `workspace()` from `scripts/cross-reads.mjs`. It runs in `lint:root`
with `--strict`, after `db-boundary.mjs`; its test is `scripts/package-edges.test.mjs`
(`pnpm test:scripts`), with a fixture tree as `scripts/db-boundary.test.mjs` has.

Why a script and not the other two: ESLint zones would need a block per package and still could
not see a `package.json`; dependency-cruiser is a new dependency with its own config language
for a check that is forty lines here.

### Path lists this step must touch

The review found path globs that silently stop covering moved code. For this step:

| List | Touched? |
| --- | --- |
| `eslint.config.js` complexity tiers | No. They name `packages/{…,engine,…}/src/**`; nothing leaves the engine |
| `ISOLATION_PATHS` in `scripts/ci-scope.mjs:59` | No. It names `runs`, `egress`, `sandbox`, `isolation`; the one moved file goes from `proposals/` to `sessions/` |
| `SERIAL` in `scripts/test-lanes.mjs` | No. No test folder moves; the new tests are in the parallel lane |
| `scripts/checks.mjs` (`SHARDS`, `NARROWED`) | No. Package names only |
| `turbo.json` `lint` inputs | No. They already hold `eslint.config.js` and `eslint-rules/**` |
| `package.json` `lint:root` | Yes, sub-step B: add `node scripts/package-edges.mjs --strict` |

The new rule's test 1 is the pattern for the others: a list of paths asserted against the disk.
Step 4 (the `apps/api` moves) should add the same assertion for the lists it touches.

---

## Sub-steps

Each is a branch off `dev`, merged locally when its check is green. A, C and D are a chain: they
share `eslint.config.js`, `sessions/actions.ts`, `sessions/actions/ctx.ts` and
`sessions/actions/pull-requests.ts`. B is independent of the chain in code. B and D both edit
`docs/architecture.md`, in different sections; merge B before D starts if that is not to be left
to git.

```text
A (rule, with today's exceptions) → C (two moves) → D (the port)
B (package table)                   parallel to A, C
```

Check for each: `node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/dev`, then
`node scripts/checks-remote.mjs result <run-id> --wait`. After D is merged, one `--scope full`.

### A. The rule, on from the first day

The rule goes in as an error with every edge of today in `except`. New back-edges are then
refused while the inversions are written, and each inversion removes its lines.

- Changes:
  - `eslint-rules/index.js`: the `engine-areas` rule, registered in `rules`.
  - `eslint.config.js`: `ENGINE_AREAS`, `engineAreas`, spread after `...dbBoundary` (a local
    rule replaces no other rule's options, so the position is free; `polvo/no-spawn` of
    `01-launcher.spec.md` is the same kind). `except`
    holds the nine of "Other groups" and the seven back-edges, each back-edge marked with the
    sub-step that removes it. List the edges again first: step 2 will have changed some.
- Tests: the `RuleTester` cases; `eslint-rules/engine-areas.test.mjs` with assertions 1 to 3.
- Docs:
  - `docs/coding-standards.md`: "Module layout" gets the groups and the one-way rule in three
    lines; "The `polvo/*` lint rules" gets a row (the sixth if `polvo/no-spawn` of step 2 is
    there) and says the rule covers `packages/engine/src` only.
  - `AGENTS.md`, revised after cross-check: if step 4.3 has added "Where code goes", its line
    "Who may import whom" gains "the `polvo/engine-areas` rule for the engine's areas". If not,
    4.3 writes the line whole.
  - `packages/engine/README.md`, "Layout": a group column in the table; `testdb` and `checks`
    get their real step names fixed if the owner wants the "Step" column kept.
- Check scope: root lint (always run) covers it through the new test. No package's tests run.
- Acceptance:
  - `pnpm lint:root` passes; with one `except` line deleted it fails and names the file and the
    import;
  - a scratch folder `packages/engine/src/zzz/` with one file fails `pnpm --filter @polvo/engine
    lint` as unclassified. Revised after cross-check: checks run on the check box from a ref, so
    "try it, do not commit it" cannot be done there. The `RuleTester` case "an unclassified
    folder" and assertion 1 are the evidence; a throwaway branch through `checks-remote.mjs` is
    optional;
  - no file under `packages/engine/src` changed.

### B. The package table

- Changes: `scripts/package-edges.mjs` (new); `package.json` `lint:root` (the path-keys step of
  `03-api-modules-and-ground-rules.spec.md` appends to the same line: path-keys first).
- Tests: `scripts/package-edges.test.mjs`: the real tree passes; a fixture with a plugin that
  depends on `@polvo/engine` fails; a package with no row fails; an unused row entry fails.
- Docs: `docs/architecture.md`, "Who may import whom": say the list is checked by
  `scripts/package-edges.mjs` and make it match the table. Two lines are wrong today:
  `automations` also depends on `shared`, and the GitHub and research plugins depend on `db`
  (and `shared`, `web-tools`, and `automations` for their tests). Add one sentence that points
  to `docs/coding-standards.md` for the engine's areas.
- Check scope: root lint and the script tests.
- Acceptance: `node scripts/package-edges.mjs --strict` exits 0 (it runs in `lint:root` on the
  check box); the fixture test with a plugin that depends on `@polvo/engine` fails the script.
  Revised after cross-check: the hand edit of `packages/plugins/slack/package.json` is dropped,
  for the reason given under A.
- Shared text, revised after cross-check: step 4.3 also rewrites the last paragraph of "Who may
  import whom" in `docs/architecture.md`. Whichever lands second keeps both sentences (the
  public-entry rule of 4.3, the checked table of B). `AGENTS.md`: the line "Who may import
  whom" names `scripts/package-edges.mjs` once B has merged.

### C. Two moves (edges 4, 5, 6)

No behaviour changes. No type changes.

- Changes:
  - `git mv packages/engine/src/proposals/publish.ts packages/engine/src/sessions/publish.ts`.
    Fix its header comment. Its one relative import (`../secrets/index.js`) is still right.
  - `sessions/index.ts`: export `nextRemoteNames`, `publishBranch`, `remoteNameCandidates` and
    the types `PublishBinding`, `PublishDeps`, `Published`. `proposals/index.ts:44-45`: delete
    the same exports. `src/index.ts` re-exports both areas with `export *`, so each name must
    come from one area only.
  - `sessions/actions.ts:60`: delete the re-export. `sessions/actions/pull-requests.ts:19` and
    `proposals/publishing.ts:21`: import from the new path.
  - `sessions/writeup.ts`: `export const CHECKS_AUDIT_ACTION = "session.checks";` beside
    `ChecksNote`, with the comment from `checks/index.ts:69`. `checks/index.ts:70`: replace the
    definition with `export { CHECKS_AUDIT_ACTION } from "../sessions/writeup.js";` and import
    it for `:321`. `sessions/actions/ctx.ts:17`: import from `../writeup.js`.
  - `eslint.config.js`: delete the three `except` lines.
- Tests: `packages/engine/test/sessions/writeup.test.ts:24` imports `nextRemoteNames` from
  `../../src/sessions/publish.js`. No new test: the suites that publish
  (`test/sessions/`, `test/proposals/`, `test/orchestration/`) cover both callers.
- Docs: none. No current doc names the file or the constant (`docs/plans/` is history).
- Check scope: `@polvo/engine` (narrowed tests on SQLite), its dependents' typecheck, root lint.
- Acceptance: `grep -rn "proposals/publish\|checks/index" packages/engine/src/sessions` is
  empty; the public names of `@polvo/engine` are the same set (`pnpm --filter @polvo/api
  typecheck` passes with no edit in `apps/api`); `except` is three lines shorter.

### D. The port (edges 1, 2, 3, 7)

- Changes, core side:
  - `extension/index.ts`: `PullRequestProposals`, `ProposedPullRequest`,
    `EngineExtension.pullRequests`, `Extensions.pullRequests()`, the one-provider check in
    `register`. Update the header comment: it says the point is for delegation and nothing else.
  - `sessions/actions/types.ts`: `SessionActionsDeps.pullRequests`.
  - `sessions/actions/ctx.ts`: delete the `proposals` field (`:45-46`), the two imports
    (`:20-21`), `refuseOnMergedChild` (`:165-187`) and the `getChildByThread`, `getThread`
    imports it alone used.
  - `sessions/actions.ts`: delete the import (`:18`), the construction (`:107-126`), the
    listener (`:127-145`), the two casts on `c` (`:78`) and `proposals` from the result. Return
    `writeupOf`, `checksOf`, `remoteNameFor`, `tellPublished` bound.
  - `sessions/actions/pull-requests.ts`: `:104` calls the port's `refuse`; `:126` adds "and a
    provider is registered" to the condition and calls its `propose`; `approvedProposal`
    (`:386`) calls its `approveFromCard`, or takes the error path of "Without a provider".
  - `compose/index.ts`: delete the import (`:35`), `Engine.proposals` (`:82-86`, `:320`); pass
    `pullRequests: () => extensions.pullRequests()` to `createSessionActions`.
- Changes, product side:
  - `proposals/extension.ts` (new): `createProposalExtension` as designed, moved out of
    `proposals/tools.ts:587-605`. `proposals/tools.ts`: `ProposalToolsOptions.proposals`
    (required), read at `:201` instead of `actions.proposals`. `proposals/index.ts`: export from
    the new file; fix the header comment (`:3-6`).
  - `proposals/types.ts`: drop `refuseOnMergedChild` from `ProposalSessionOps` (`:254-255`) and
    fix its comment ("they create it"). `proposals/propose.ts:120`: call
    `refuseOnMergedChild` from `../orchestration/refusals.js`.
  - `orchestration/refusals.ts`: `refuseOnMergedChild`, moved unchanged.
  - `orchestration/service.ts`: `Ctx.proposals`. `orchestration/index.ts:96-106`: build through
    the handle, `Orchestration.proposals`, dispose. `orchestration/merge.ts:489,723`:
    `ctx.proposals`.
  - `apps/api/src/routes/proposals.ts:38` and `apps/api/src/routes/review.ts:71`: read
    `OrchestrationService`.
  - `eslint.config.js`: delete the last four back-edge lines of `except`.
- Tests:
  - New `packages/engine/test/compose/plain.test.ts`, on `startEngine` with nothing extended
    (`packages/engine/test/support/engine.ts` stays as it is: it is the product-free engine):
    a turn runs to `completed`; `engine.proxy` serves no extension's host tool; "Open a pull request"
    on a committed checkout makes a card whose binding has no `proposalId`, and approving it
    pushes the branch; an approval made by hand with a `proposalId` in its binding ends with the
    chat told the push did not go through.
  - `packages/engine/test/extension/extension.test.ts`: a second extension with `pullRequests`
    throws at `extend`.
  - Replace `t.engine.internals.actions.proposals` with `t.orch.proposals` in
    `test/proposals/proposals.test.ts:123`, `tools.test.ts:109`, `watch.test.ts:45`,
    `test/queue/queue.test.ts:159,160,349`, `test/orchestration/review.test.ts:364` and
    `test/orchestration/support.ts:146`; `apps/api/test/proposals.test.ts:59` uses the
    orchestration's.
  - `packages/engine/test/sessions/sessions.test.ts:247-275` and
    `test/sessions/writeup.test.ts:442-520` call `requestPr` without `pushOnly` on a plain
    engine. Today that goes through a proposal; after D it is a plain card. Not verified
    whether their assertions hold on the plain path (the messages and the `session.pr` audit row
    look the same from the code). Run them first. An assertion that is about the proposal moves
    to `test/proposals/proposals.test.ts`, which has a crew; the rest stay and now cover the
    plain card.
- Docs:
  - `packages/engine/README.md`: "Extension point" (the `pullRequests` member; `internals` no
    longer carries proposals); "Pull request proposals and the review queue"
    (`orchestration.proposals`, not `engine.proposals`); the group column of "Layout" needs no
    change.
  - `docs/architecture.md`, "Orchestration: leads and children": one sentence that proposals
    register with orchestration through `engine.extend`, if the section names `engine.proposals`
    after the edit (it does not today).
- Check scope: `@polvo/engine` and `@polvo/api` tests (narrowed, SQLite), root lint. Then
  `--scope full` on the merged branch: both backends, and the suites the narrowing skipped.
- Acceptance:
  - assertion 4 of `eslint-rules/engine-areas.test.mjs` is added and passes: `except` holds the
    nine entries of "Other groups" (fewer if step 2 removed some) and nothing from the core;
  - `grep -rnE "from \"(\.\./)+(delegation|orchestration|proposals|checks|queue)/"
    packages/engine/src/{core,events,routing,approvals,audit,extension,tools,runs,threads,sessions,intake,recovery,work,compose}`
    is empty;
  - `plain.test.ts` passes on SQLite and Postgres;
  - `apps/api/src/compose.ts` has no diff.

---

## Risks, verification, rollback

### What a "pure" inversion can change

| Risk | Where | Guard |
| --- | --- | --- |
| The service is built later: after `createEngine` returns, not inside `createSessionActions` | D | Nothing reads it between the two: the only readers are owner requests, host tools and the watcher, all after `start`. The port is read per call |
| The denied-card listener is registered after `compose`'s own `onResolved` listeners, not before | D | Each listener is its own task (`approvals/service.ts:275`), and the two do unrelated work. `test/proposals/proposals.test.ts` covers a denied card; keep that case |
| The listener is never removed today; now `dispose` removes it | D | Only tests dispose orchestration before the engine |
| The refusal text or reason of a merged child changes | D | The function moves unchanged; `test/orchestration/merge.test.ts:122` asserts the reason and the lead |
| An error thrown by `propose` is mapped differently | D | The port returns and throws what the service does; `requestPr` adds no `try` around it today and gets none |
| A name exported twice, or dropped, from the package entry | C | `export *` of two areas with one name is a compile error; the API's typecheck catches a dropped one |
| `ProposalView` drifts from `ProposedPullRequest` | D | `satisfies PullRequestProposals` in `proposals/extension.ts` fails the typecheck |
| A session test silently changes what it covers | D | Named above; decide per assertion, do not loosen one to make it pass |
| A new owner-facing sentence ("…proposals are not available on this server") | D | Unreachable while orchestration is registered. It is the only new text in this step |
| Step 2 changed the files this spec cites | A | A re-lists the edges; the rule's test 2 makes a wrong list fail |

### On the live server

After D is merged and deployed, in one space with a GitHub folder:

1. The boot log has no `engine extension "…" is already registered` and no
   `host tool "…" is already registered`.
2. In a chat with committed work, "Open a pull request": the card shows, the Review page lists
   the proposal, approving opens the pull request and the proposal reads open.
3. The same, denied: the proposal reads rejected.
4. "Push branch" (push only) on a chat: a plain card, the branch arrives.
5. A lead with a stacked child, merged: "Open a pull request" on the child answers "Merged into
   … It goes out with that chat's pull request."
6. A lead runs `run_checks`, then proposes: the pull request's text has the checks line.
7. An agent calls `propose_pull_request` and `list_pull_requests`.

Not checked by this list: recovery of a proposal that was publishing during a restart
(`test/proposals/` covers it; exercise it by hand only if D touched `proposals/recovery.ts`,
which it should not).

### Rollback

Each sub-step is one local merge into `dev`: `git revert -m 1 <merge>` undoes it. There is no
schema change and no change to stored data: approval bindings, proposal rows and audit actions
keep their shapes, so cards and proposals made before or after work on either side of a revert.
Revert in reverse order: D, then C. Each revert brings back its own `except` lines, so the lint
stays green. A and B can stay.

---

## What this leaves ready for `@polvo/orchestration`

Not done here: the package itself, any change to orchestration's API, the roster.

After this step:

- The core's side of the seam is three types in `extension/index.ts` (`EngineExtension`,
  `HostTool`, `PullRequestProposals`) plus `engine.internals`. A later package registers through
  `engine.extend` exactly as the folders do now.
- What a lift still has to solve is listed by the rule, not by a review: every import from
  product into the core is visible in the matrix (about twenty internals, `sessions/writeup`,
  `sessions/workdir`, `tools/scope`, `core/context` among them), and `engine.internals` is the
  one object that carries them at run time.
- `checks/` and `queue/` can go with it or stay: nothing in the core names them.
- The core's reads of the `children` table (`threads/chats.ts:112`) are the remaining product
  knowledge below the line.

---

## Decisions

Made here, from the code:

| Question | Answer |
| --- | --- |
| Where the port lives | `EngineExtension.pullRequests`, one provider, read per call |
| Who builds and registers proposals | `createProposalExtension`, called by `createOrchestration`. `apps/api/src/compose.ts` unchanged |
| `Engine.proposals` | Removed. The API reads `OrchestrationService`'s `.proposals`; without it, `service_unavailable` |
| An engine with no provider | The owner's "Open a pull request" is a plain card |
| `publish.ts`, `CHECKS_AUDIT_ACTION` | Moved to `sessions/`, no injection |
| Run environment and harness operations | Nine exceptions recorded, none inverted, until Sandcrab |
| Root files `publish.ts`, `workspaces-service.ts` | Stay; classified as core by name |
| Package edges | A script and an exact table; no ESLint zones, no dependency-cruiser |
| Order | The rule first with exceptions, then the inversions remove them |

Needed from the owner:

1. **The lint mechanism.** The approved design says `no-restricted-imports` blocks; this spec
   says a local rule, `polvo/engine-areas`.
   - (a) The local rule (recommended): about sixty lines in `eslint-rules/`, resolves the real
     target, fails on an unclassified folder, exceptions in one list with a test that removes
     stale ones.
   - (b) `no-restricted-imports` blocks as designed: no new rule code, but each engine block
     restates the driver bans and the package-internals ban, "no other area" is a hand-kept list
     of folder names, and a new folder is covered by nothing until someone remembers.
2. **The "Step" column of the engine README's layout table.** It names build steps from the
   first flows (`engine-safety`, `orchestration`, `workspace-container`) and is wrong for
   `testdb` and `checks`.
   - (a) Replace it with the group (recommended): the table then says what the rule enforces.
   - (b) Keep it and add a group column beside it.
3. **The package table.** Revised after cross-check: this spec decided it ("Made here"), but
   the approved design has no such check and says package edges are the `dependencies` of each
   `package.json`. It is new scope, so it is the owner's call.
   - (a) The exact table as written: every edge is in the table, and a dependency change is two
     edits (the `package.json` and the table).
   - (b) Only the three fixed rules (only `@polvo/api` depends on `@polvo/engine` or a plugin;
     `@polvo/kernel` depends on `@polvo/base` only): about fifteen lines, no table to keep.
   - (c) Nothing: sub-step B is dropped.
