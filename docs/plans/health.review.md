# health review (Nebula)

Scope: `origin/feat/health` @2ef03be against `origin/dev` (140 commits, 513 files, +24.7k/-20.6k).
Authority: `health.design.md` and `health.roster.md`. Read-only review. The `flaky` step is still
running and is out of scope.

## Verdict

**PASS-WITH-FIXES.** I found no critical issue and no security defect. Splits keep their public
surface, there is no new import cycle at runtime, no test was lost, and the security-sensitive
changes hold up: config refusals, launcher FIFO, head-claim lock, web-keys logging and the
redactor. The fixes are six minors. Finding 1 (config parity) should be fixed before merge,
because "every env var means the same as before" is this review's contract. The other minors can
land with it or go to a follow-up.

## What I verified

- **CI on the exact head.** GitHub CI run 45637503165 ran on `feat/health-gate` at 2ef03be, the
  same commit as `feat/health`. Green: static (lint with polvo/* at error, typecheck), scripts
  (ubuntu + macos), isolation, frontend, api / engine 1/2 and 2/2 / rest, each on PG and SQLite.
  No tests were run on the Mac.
- **Export surface.** I wrote a script that compares, from dev to health, every modified or deleted
  `src` file and every package entry (`index.ts`, `node.ts`, `testing/`, `github.ts`). It follows
  `export *` and `export {…} from`. Results are under focus 1.
- **Import cycles.** Tarjan SCC over relative value imports in engine, workspaces, automations,
  db, shared, the github plugin and `apps/api/src`. Dev has one cycle (proposals ↔ sessions/actions),
  and it is gone on health. Health has one new cycle (finding 5).
- **Test counts per package** (`it`/`test` calls, dev → health): engine 922→932, workspaces
  191→194, automations 110→113, api 443→473, github 297→306, db 211→213, kernel 179→179,
  cursor 247→250, bundles 40→50. No package lost tests, and no `.skip`/`.only` was added.
- **Workspaces spread collisions.** No key is returned by two of the spread `create*Ops` factories
  (41 keys, all distinct), so no spread silently overrides another.
- **Code read:** the config loader and its slices, `compose.ts` with `compose/spaces.ts` (checked
  line by line against dev's boot, retry and stop order), `web-keys.ts` with the secret store's
  error paths, `redactor.ts`, the launcher and `checks.mjs` diffs, `head-claim.ts` and its
  callers, every new `log.*` line in the github plugin, `GithubError`, the bundles `team.json`
  with `checkDelegationLine`, `drawLeadLines`, the 137/prep-requeue change (47eee8c), the
  slot-prep abort (b355da8), the legacy lockfile removal (5f14360), and a sample of 263 new
  `// ignore:` reasons.

## Findings

| # | Sev | Where | Problem | Fix |
|---|-----|-------|---------|-----|
| 1 | minor (config parity) | `apps/api/src/config.ts:310-312` | `POLVO_MAX_RUNS` and `POLVO_AUTH_RATE_LIMIT` changed from `int` (a bad value was a problem, so the API refused to start with exit 2) to `intOr` (a warning, then the default). On dev, `loadConfig` used `int("POLVO_MAX_RUNS", 4, 1, 64)` and `int("POLVO_AUTH_RATE_LIMIT", …, 0, 10_000)`. The comment "Lenient, as they always were" is wrong. Design 1.5 keeps the API rule (1..64) for MAX_RUNS. The parity table (`apps/api/test/config.test.ts:204-210`) now encodes the looser behaviour. Effect: `POLVO_MAX_RUNS=100` or `POLVO_AUTH_RATE_LIMIT=lots` now boots with 4 / 10. | Use `r.int(...)` for both and drop the "Lenient" comment. Change the two table rows back to `{ problem: /must be a whole number/ }`. |
| 2 | minor (defense in depth) | `apps/api/src/compose.ts:185` | `const hostEnv = opts.env ?? {}`. Design 1.6 says `opts.env ?? process.env`. `main.ts:34` passes `env`, so production is fine today. But a future caller that leaves out `env` gets a redactor that knows none of the host env's secret values, and nothing reports it. This default fails open. | `opts.env ?? process.env` (compose may read it: it is only handed to the redactor and `implicitSqliteWarning`), or make `env` required in `ComposeOptions`. |
| 3 | minor (public API) | `packages/shared/src/sessions.ts` (`pullRequestResult`, removed in 4c5fe2d); `packages/web-tools/src/tools.ts` (`WEB_TOOL_NAMES`, removed in a23999f) | Both were exported from their package entry (`@polvo/shared`, `@polvo/web-tools`). Design: "Public package entries stay." The `leaves` step had no dead-export mandate (only `db` did), and the commit messages do not mention the removals. Nothing in the repo uses either, so the impact is nil, but the removals break the rule and are not atomic commits. (`db`'s `replaceSignals`/`replaceWatchlist`/`GH_*` removals fall under `db`'s "dead exports" and are fine. `pages`' `TEXT_TYPES` and www's `isCastId` were not public entries.) | Restore both exports (`export const pullRequestResult = approvalSchema;`, `export const WEB_TOOL_NAMES = …`), or keep them out and say so in the CHANGELOG (Rosetta). |
| 4 | minor (wrapping rule, design 2.3) | `packages/engine/src/workspaces-service.ts:60`; `packages/engine/src/publish.ts:211`; `packages/engine/src/sessions/workdir.ts:440,442`; `packages/engine/src/orchestration/merge.ts:583`; `packages/engine/src/approvals/service.ts:350` | A caught error is rethrown as `EngineError` without `{ cause: err }`, so the original code and stack never reach logs. `polvo/catch-policy` passes these because `err` is referenced. The `engine-chat` and `engine-runs` steps fixed other sites (`asEngineError`, the sandbox) but missed these. | Add the 4th argument `{ cause: err }` to each one (e.g. `new EngineError("invalid", err.message, undefined, { cause: err })`). |
| 5 | minor (design 6.1) | `packages/engine/src/sandbox/slot.ts:62,72` ↔ `slot-cache.ts:7`, `slot-copy.ts:10` | New import cycle: `slot.ts` re-exports from `slot-cache`/`slot-copy`, and those two import values (`SlotError`, `ensureHostDir`, `ensureSlotDir`, `housekeeping`, `wipe`) back from `slot.ts`. It is safe today, because every use happens at call time and CI is green. But it is exactly what 6.1 forbids ("modules never import each other except types/ctx/pure helpers"), and a future top-level use would hit a TDZ error. | Move `SlotError`/`SlotErrorCode` and the folder helpers (`ensureHostDir`, `ensureSlotDir`, `housekeeping`, `wipe`) into a leaf `slot-dirs.ts` that both import. `slot.ts` re-exports them. |
| 6 | minor (design §7 "no module over 500 lines") | `apps/api/src/compose.ts` (536 lines) | It is a split target of this pass (6.10, ≈400 lines expected) and is still over 500. The others over 500 (`orchestration/merge.ts` 737, `merge-tools.ts` 650, `proposals/tools.ts` 605, `sessions/writeup.ts` 601, `delegation/delegation.ts` 579, `runs/autonomy.ts` 545, `workspaces/src/merge.ts` 706, `remote.ts` 686) are not in the design's split tables. I accept leaving those for a later pass. | Move the router/assist wiring or the `start()`/`stop()` closure into `compose/` to get under 500, or record the exception in `health.design.md`. |

Notes, no action needed:

- `packages/engine/src/sandbox/index.ts` logs "stopped while the slot was prepared" at `info` with
  `{ err }`. Design 3.3 says never `info` for a failure, but this is an expected stop and not a
  failure. Acceptable.
- Log field renames (`database: …` changed to `"database opened"` with a `database` field; kernel
  `plugin`/`space` changed to `pluginId`/`spaceId`) change what operators grep for. Rosetta and the
  live check must use the new names, as the carry-overs already say.

## Focus checks

1. **Regressions hidden in move-only splits.**
   - *Exports.* Only these were dropped. The env parsers the design deletes (`engineConfigFromEnv`,
     `parseUidPool`, `autonomyOffFrom`, `computerOnFrom`, `minFreeGbFrom`, `isWorkspaceContainer`,
     `checkTimeoutFromEnv`, `egressAllowFromEnv`, `EGRESS_ALLOW_ENV`, `loopbackGitBaseFromEnv`),
     `core/util`'s `sleep`/`clip` (gate), the db dead exports, and finding 3. Old paths re-export
     what they used to export (runner, proposals, threads, sessions/actions, automations, market,
     compose, `shared/github.ts` barrel).
   - *Side effects and order.* Compose's boot order (open all spaces, then reconcile pages, then
     start automations, then the app with the degraded-space `preHandler`), `undoOpen`, the
     `opening` de-dupe and the stop order all match dev. `spaces.ts` is a verbatim move, with
     `errorMessage` and `{ err }` logs as the only edits.
   - *Cycles.* None at runtime. The design's proposals ↔ sessions cycle is broken. One new
     structural cycle (finding 5).
   - *`computer-switch.test.ts` deleted.* Its coverage moved, nothing was lost.
     `apps/api/test/config-engine.test.ts:18-29` has the same `POLVO_COMPUTER` cases, through
     `loadConfig`. The parity table row (`config.test.ts:227`) covers `" ON "` and `"onn"`.
2. **Security.**
   - (a) *Loopback http git base.* `createWorkspaces` is called only in `apps/api/src/compose.ts:211`,
     outside tests, so no ops CLI or other entry point builds a workspaces instance. Compose passes
     `allowLoopbackHttp` only from `config.github.loopbackGitBase`, which is null when
     `production` (`network.ts` `loopbackGitBaseOf`; test `config.test.ts:398-408`). Workspaces
     still requires a loopback literal with no credentials (`core.ts:160-164`, `remote.ts`
     `checkLoopbackHttp`), so even a misconfigured caller can only reach loopback over http.
     Covered.
   - (b) *web-keys `{ err }`.* An error is logged only when it is thrown before the provider
     callback runs (`called` false): decrypt, type, not-found or host errors. Their messages are
     fixed strings. `CredentialDecryptError` is thrown from `catch {}` with no cause, so the
     plaintext that failed `JSON.parse` never rides along. `SecretLeakError` and any error from
     `fn` are rethrown, never logged. All logs pass the redactor (pino `hooks.logMethod`). No path
     for secret material.
   - (c) *Config loader.* Refusals echo values only for non-secret variables (ports, pools, URLs
     for public, pages and GitHub bases, flags, `MIN_FREE_GB`). `BETTER_AUTH_SECRET`,
     `CREDENTIALS_MASTER_KEY`, `POLVO_TEST_PG_URL`, `POLVO_DB`/`DATABASE_URL` (DbError messages are
     fixed) and the API keys are never echoed. The warnings compose logs carry no secrets. Plugins
     get the HKDF mark key, never the master key, unchanged from dev.
   - (d) *Launcher FIFO.* Root makes `BASE/run` (root 0755), then `mkfifo` 0600, `chgrp` to the
     checks user's own group (setup makes a private gid), then 0620. Root opens it read-write and
     reads one byte (`read -n 1`), ignoring it. The answer is written to `.new`, chmod 0644, then
     `mv`. `asks_for_pg` runs git as the checks user. Root only greps the blob (capped at 4 MB) to
     pick between two safe paths. No repository code runs as root. Cleanup kills the server,
     removes the container and the FIFO files, and labelled stale containers are swept at start.
     OK.
   - (e) *Head-claim lock.* A keyed FIFO promise chain: the tail never rejects and the key is
     deleted only by its last holder. The "other kind live?" read and the insert happen under the
     lock, so there is no race within a process (one API process per install, per the design). The
     unique-violation path is kept. OK.
   - (f) *GitHub plugin logs.* Every new line carries `{ err, repo, pr, sha, source/jobId,
     status }`, never a URL or token. `GithubError` messages hold hosts, not signed log URLs. Its
     causes are fetch or URL errors whose messages carry no query string. The redactor walk keeps
     only name/message/code/stack/details/cause, so it does not copy fields like `input`. OK.
3. **Error and log policy.** The polvo/* rules are at `error` over `apps/api/src/**` and
   `packages/**/src/**` (except `ui`, `testing`), and static CI is green. Only one new
   `eslint-disable` was added (a dev bin, with a reason). In a sample of the 263 new
   `// ignore:` reasons, all are expected outcomes (absence probes, parse of untrusted text,
   rollbacks after a rethrow, tails whose caller awaits the original). The redactor now keeps
   code, stack, details and cause, all redacted. Typed errors keep cause in most places, with the
   exceptions in finding 4. `GithubError` now carries cause (a6e25f1).
4. **New boot refusals (exit 2).**
   - `POLVO_AGENT_POOL` starting at 0. New: root as a run user. Intended tightening (design 1.2).
   - `POLVO_UNTRUSTED_POOL` bad or starting at 0. Was exit 3 from the engine.
   - `POLVO_MIN_FREE_GB` not a number. Was exit 3.
   - `POLVO_MCP_PORT`, `POLVO_PAGES_PORT`, `POLVO_EGRESS_PORT` outside 0..65535. Was exit 3.
   - `POLVO_GITHUB_API_BASE` / `POLVO_GITHUB_GIT_BASE` not an http(s) URL. New. Only dev and test
     set them.

   Only the AGENT_POOL `0-…` and the GitHub bases could refuse an install that booted before. Both
   are implausible on the VPS, but the deploy carry-over (validate `polvo.env` against the new
   loader before deploying) stands. Loosenings: pools may now contain spaces, `POLVO_EGRESS_ALLOW`
   is split on whitespace too (the intended fix), and finding 1 is the unintended one. The removed
   legacy pid-lockfile path (5f14360) cannot brick an install: the pid-file build and its fix
   landed together in PR #46, so no released build wrote one.
5. **Roster.** `team.json` is acyclic. The longest chains are lead→juno→noor→scout and
   lead→pixel→quill→scout, both 3 hops, which equals `DELEGATION_MAX_DEPTH = 3` (enforced by
   `bundles/test/content.test.ts:195,236`). For plugin-installed agents, `drawLeadLines`
   (`market/install.ts`) takes the delegation lock, reads the live edges and adds lead→agent only
   when `checkDelegationLine` allows it (no self line, no loop, no chain over 3). It runs only for
   agents the call created, and only for a plugin's request (`forPlugin` or a non-market
   `pluginId`). Core routines draw no lines. OK.
6. **Spec deviations reported by agents.**
   - Legacy approval cards kept: **accepted.** They back `POST /api/sessions/:id/pr` and the web
     "Open pull request" button, so the feature is live.
   - `pushOnly` kept: **accepted** for this pass. It is dead in production but harmless. Delete it
     in a follow-up together with its README row (`packages/engine/README.md:511`).
   - Files over 500 lines left: **accepted** for files outside the split tables. Not accepted for
     `compose.ts` (finding 6).
   - DbError subclasses keep their old codes (`database_locked`, `lock_file_invalid`,
     `SqliteBackupErrorCode`, …): **accepted, and preferable.** Callers and HTTP mapping branch on
     those codes, and the design's own rule is "names and fields unchanged". The plain `DbError`
     codes (`config`, `migration`, `unsupported`, `invalid`) match the design's intent.

## Path back to green

Ada fixes 1 to 5 on a `feat/health-review-fixes` branch off `feat/health`, one commit each, and
fixes or records an exception for 6. Then run CI on the branch, changed packages only (api,
engine, shared, web-tools). No re-review is needed beyond checking those diffs. After that the
`live` step can proceed.
