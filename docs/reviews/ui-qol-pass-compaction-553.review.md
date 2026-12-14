---
title: ui-qol-pass compaction, #553 review (C-P10)
created: 2026-12-13
updated: 2026-12-13
tags: [review, compaction, acp]
---

# #553 review, and lane 3's first check (C-P10, Vero)

Scope: `feat/qol-compaction`, commits 1c1e65fc 55f1cf4d 246d6c9f 1ade57bb 47a0c55d 186c593b
14ec0d41 df5b1ce9 47acc524 9f4d715c (kernel, acp, plugins codex/antigravity/claude/pi/crabagent),
against #553, the plan's decisions 6-11 and the signed sheet, and sandcrab's frozen wire contract
(`sandcrab.worktrees/acp-compaction/docs/design/host-mode.md` §5.7). Engine work in the tree
(C-P14/15, uncommitted, another worker) is out of scope.

## Verdict: PASS WITH FIXES

Two fixes and two lint fixes made in this step (below). Cursor untouched (`git diff --stat` on `packages/plugins/cursor`
is empty).

## Findings

### Fixed

**F1. Nothing to compact surfaced as an error (major, owner rule decision 9).** Sandcrab answers a
`/compact` with nothing to compact as `compaction_update` `failed` with
`_meta.sandcrab.nothingToCompact: true`, then an agent message and `end_turn`. `events.ts` turned every
`failed` into a non-fatal error, which the engine logs as a `harness_note` notice. Fixed:
- cebe15b5 `fix(acp)`: profile hook `compactionNothingToCompact(update)`; when true a `failed` emits
  nothing. A real `failed` now carries the agent's `error` text. A completed compaction still waiting
  for its size after is flushed before a `failed` clears the state (it was dropped).
- 84ed604a `fix(crabagent)`: `crabagentNothingToCompact` reads `_meta.sandcrab.nothingToCompact`.
  Tests: the frozen order (`in_progress`, `usage_update` with no `_meta`, `completed` with the four
  numbers) gives one `compacted` 150000→21000 estimated; nothing to compact gives no error and no
  `compacted`; another failure is one non-fatal error.

**F2. Lint errors from the step commits (`check:changed` red).** `usageEvents` complexity 31 > 20
(acp) and `createPiDriver` 151 lines > 150 (pi). Fixed: 47a7ff2d `refactor(acp)` (compaction part
split into `usageCompactionEvents` + `takeLegacyCounts`), b754c9d6 `refactor(pi)` (guard inlined).

### Checked, no change

- **Wire contract §5.7 vs `events.ts`.** `usage_update` between `in_progress` and `completed` fills
  `postTokens`; `_meta.sandcrab` counts on `completed` win; `compactionId` is not read (one compaction
  open at a time is what sandcrab sends). Without the capability (sandcrab 0.4.1) the legacy
  `usage_update._meta.sandcrab.compaction` path still reports, once. `cancelled` stays a non-fatal
  error (only reachable on a cancelled `/compact`).
- **C-P3: compact run keeps the persona `systemPrompt`, skills/computer/MCP off. Accepted.**
  `compactRequest` = `summaryRequest` + `/compact`, as #553 says; `req.instructions` is the same bytes
  so the std persona's system prompt (and the cache) holds. Caveat for C-P26: crabagent is the only
  `skills: "index"` profile; its index is dropped on a compact run (`acpHasSkills` false), so the
  appended system prompt differs from a turn's. Harmless today (crabagent `manualCompact` off). Revisit
  when it is turned on.
- **Mac-only test failures: all pre-existing, environment only.**
  - acp `bridge.test.ts` ×4, kernel `browser-kit` ×2 and `harness/duplex` ×2: `/var` vs
    `/private/var` (macOS tmpdir symlink, `realpath`). acp bridge.ts at the base commit: the same 4
    fail (plus 3 new compact tests that need the new code).
  - pi `permissions-links` "NFC beside a link named in NFD": APFS normalisation-insensitive names.
    Fails with `permissions.ts` at the base.
  - antigravity "still asks about the read tool on brain/ through ~": fails with `profile.ts` at
    47acc524~1, so not the capability change.
- **Acceptance boxes of #553 → tests.** kernel: `harness.test.ts` (`compactRequest`,
  `buildSummaryPrompt`), `contracts.test.ts` (schemas). acp: `session.test.ts` (advertised
  `session.compaction`, bare `/compact`), `events.test.ts` (both orders, failed/cancelled, legacy,
  both present, nothing to compact), `bridge.test.ts` (compact refuses tools, kills `unaskedWrites`).
  Codex, Antigravity, Claude (`compact-manual.jsonl` 9112/620, cli and acp), pi (`rpc.test.ts`
  `{"type":"compact"}`, dedupe, no `get_session_stats`), crabagent: each in its package tests.
  **Not covered:** the optional live probes (C-P11).

## Handed on

- **C-P14/15 (engine):** a manual compact that ends `ok` with no `compacted` event is now a normal
  outcome (nothing to compact). The engine must not fall back to its own compaction or report a
  failure for it.
- **C-P11 live probes:** Codex `codex-acp@2.12.0`: does it send `compaction_update` at all, and is
  `usage_update` before or after `completed` (both handled; a missing one is flushed at the next tool
  call or turn end without `postTokens`)? Does dropping `mcpServers` on the resumed compact session
  stick into the next turn's resume? Antigravity `agy@1.5.17`: does bare `/compact` compact (zero disk
  writes, the guard kills on any edit), and does an automatic compaction emit anything, or only the
  drop the engine detects (≥50k, under half, ≥30k fall)?

## Check

`POLVO_TEST_DB=sqlite pnpm check:changed --base feat/ui-changes-and-owner-qol-pass` on 84ed604a:

- First run (on 84ed604a, engine tree dirty): build/lint failed on `@polvo/acp#lint`, `@polvo/plugin-pi#lint`
  (F2, fixed) and `@polvo/engine#build/lint/typecheck` + `@polvo/api#typecheck`
  (`src/runs/compact.ts(41,59) TS2344 'compactNative'`, `runner.ts(170,9)`: the C-P14/15 worker's
  uncommitted engine edits, not judged here). Tests: shared 108, codex 93, claude 296, crabagent 215,
  db 332 pass; kernel 4, acp 4, antigravity 1, pi 2 fail = the pre-existing Mac failures above plus
  pi "a fork whose get_state never answers" (passes alone: load flake). api 31 fail (404s and
  timeouts) run on the dirty engine source: not judged, re-check after C-P15 commits. Engine tests
  stopped (ignored per brief).
- Re-run on b754c9d6: `turbo run build lint typecheck` for kernel, shared, acp and the five plugins:
  25/25 tasks successful. acp 640/644, crabagent 215, codex 93 pass; failures only the Mac ones.
- **Not yet green as a whole:** `check:changed` must be re-run once the engine work is committed
  (C-P15's own check covers it); `done_when`'s "passes on the head commit" is met for #553's
  packages only.

