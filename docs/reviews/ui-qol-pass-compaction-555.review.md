---
title: ui-qol-pass compaction, #555 review (C-P24)
created: 2026-12-13
updated: 2026-12-13
tags: [review, compaction, api, web]
---

# #555 review, screenshots, and lane 3's third check (C-P24, Vero)

Scope: `feat/qol-compaction` after merging `feat/ui-changes-and-owner-qol-pass` (275f2041, clean), #555
commits 8eef8647 (shared), 98120b9c (api), 24444770 (web; bb158520 rebuilt in C-P19), ce714997 (mock,
changelog), against #555, #498, the plan's decisions 6-11 and the probes (C-P11).

## Verdict: PASS WITH FIXES

Fixes: 538dacd7 24a8c989 18883589 e1a65c49 0b569bc4 60f9ab3b 4d689261 97c6e08f.

Antigravity (brief item 4) was taken off this step by the coordinator: the probe worker re-ran the
live probe and moved the profile back to engine compaction itself (dd0ca872, b94b31ac, #618). This
step did not touch `packages/plugins/antigravity`, the probes file or C-P11.

## End to end: engine card → API divider → web text

Same quantity on every path: the tokens the whole conversation holds.

| Path | Before | After | Divider text |
| --- | --- | --- | --- |
| Native manual `/compact` (card, `compactNative`) | `compacted.preTokens`, else drop, else `lastContextTokens` (the run before) | `compacted.postTokens`, else the first report after it | card numbers |
| Native auto (`context.compacted` run event) | event `preTokens`, else the engine's last report (see F1) | `postTokens`, else the next `usage.contextTokens` (web) | live part |
| Engine (card on the new segment) | `lastContextTokens(prev)` | `firstContextTokens(newSeg)` (exact, null until it runs) | card numbers |
| Legacy segment (no card) | `lastContextTokens(prev)` | `firstContextTokens(seg)` | numbers or none |

Codex as probed (after only, estimated and high, no before, compacts even a near-empty chat) now
has an API-level test with that event shape (`apps/api/test/contract/chat.test.ts`):

- `/compact`: one divider, `17,610 → ~21,199 tokens` (before from the run before, after estimated),
  segment kept, no notice, unchanged by the next turn's 17,504.
- automatic, as a run's first thing: `context.compacted` gets `preTokens: 17_610`.

The divider reads after > before without comment ("~" marks the estimate); no "grew" or "saved"
wording exists to mislead.

## Findings

**F1. Codex automatic compaction recorded the size after as the size before (major, fixed
538dacd7).** Codex sends its `usage_update` between `in_progress` and `completed`. With no report
earlier in the run, acp sends `compacted` without `preTokens`; `stream.ts` then took
`a.contextTokens`, which that `usage_update` had just set to the size after: `21,199 → ~21,199`.
Reproduced by the new API test (red: `preTokens: 21199`). Fix: the engine keeps the report before the
last; when the last report equals `postTokens`, that one is the before. The web fallback
(`run.ts`, `view.usage.contextTokens`) had the same flaw and no longer takes a reading equal to the
after (e1a65c49).

**F2. A count of 0 was drawn as "0" (minor, fixed 24a8c989, e1a65c49).** A refused turn reports
`usage_update.used: 0` (agy's quota notice in the probes); `lastContextTokens` returns it and the
card stored it. The API now passes a 0 as null (card, lookup and legacy path; the card's
estimate flag only applies to its own count), and `compactionNumbers` does too. Tests at both
layers.

**F3. The legacy-divider web test passed with no divider (minor, fixed 97c6e08f).** The Zine
Editor's compact divider is weeks back, off the first page; the test looped over an empty list. It
now pages the mock transcript and asserts exactly one compact divider with no numbers.

**F4. The mock's engine divider showed an estimate (nit, fixed 60f9ab3b).** An engine card's after
is the next run's first report, never an estimate; the mock now says `96,412 → 14,800`.

**F5. Docs stale (fixed 0b569bc4).** `packages/kernel/README.md` lacked `manualCompact`,
`compactionDropDetect`, `postTokens`, `postTokensEstimated` and how the divider counts;
`docs/architecture.md` said every compaction starts a new segment. A changelog entry for #553/#554
(`changes/553-native-compact.md`; Claude Code, Codex and pi only, Antigravity left out per #618)
joins `498-native-compaction.md`. In-app `/compact` text (`commands.ts`) still fits both paths.

**F6. Typecheck red on this step's own test (fixed 4d689261).** `FakeScript` is not iterable;
typed the helper as `FakeStep[]`.

### Residual, not fixed

- Two native `/compact`s in a row: the second's before is the last *run's* report, not the first
  card's after (no run between). Off by one compaction's worth; rare.
- The fallback notice text in the mock is not the engine's wording (mock only).

## #555 acceptance → evidence

| Box | Evidence |
| --- | --- |
| API: engine divider before/after, null before first run, no double, notice | `chat.test.ts` "/compact (resetThread compact)", "an engine fallback card is the one divider" |
| API: native manual card, after backfilled from next run | "a native compaction card is the divider", "a native card without an after count", Codex-shaped `/compact` |
| API: legacy segment, no `summary.length / 4` | "a compaction segment with no card"; grep finds no `length / 4` in `apps/api/src` |
| Web: numbers on `compact-self`, postTokens backfill, exact/~/before formats, notice visible | `apps/web/test/chat-compaction.test.ts` (13 tests) |
| Visual light/dark 1280/390, no errors | screenshots below |
| Changelog check, `check:changed` | `node scripts/changelog.mjs check` 8 entries ok; check below |

## #498 acceptance → evidence

| Item | Status | Evidence |
| --- | --- | --- |
| Claude cli/acp native auto + manual, both counts, segment kept, memory reload | met | claude `harness.test.ts`, acp `events.test.ts`/`session.test.ts`, engine `compact-native`, `memory-index` |
| Codex `self` + `manualCompact`, capability advertised, estimated after, bare `/compact` | met | codex `harness.test.ts`, live probe (C-P11), new API Codex-shaped tests |
| Antigravity `self` + `manualCompact` + drop detection | **gap** | live probe: agy compacts unseen over ACP; profile back on engine (dd0ca872), #618; self path + drop detection kept and tested (`drop-detect.test.ts`, profile test with override) |
| pi rpc compact, both counts, dedupe | met | pi `rpc.test.ts` |
| crabagent auto both counts; manual = engine with notice | met | crabagent `profile.test.ts`, engine `compact-command.test.ts`; native manual waits on C-P25/26 |
| Cursor engine, Tier 2, tail, notice, no length/4 | met | `summary-ladder`, `compaction-tail`, `threads.test.ts` auto notice |
| Session-scaled 7-section summary, workspace state, 3-tier ladder | met, one gap | `summary-ladder.test.ts`; `hidden: true` exclusion untested (C-P19) |
| Verbatim tail bounds | met | `compaction-tail.test.ts` |
| Visible notice on every fallback | met | API engine-card test, web mock test, screenshots |
| Divider same quantity both paths, never length/4 | met | API tests above, F1 |
| Display formats | met | `chat-compaction.test.ts` |
| Zero migrations | met | `git diff --stat …-- packages/db/migrations packages/db/drizzle`: empty |
| Sandcrab upstream ticket (#135) | outside this repo | C-S steps |
| Live probes | Codex pass, Antigravity fail → #618 | `ui-qol-pass-compaction.probes.md` |

## Screenshots

Mock mode, own Vite on 4411 + `agent-browser` (the active space must be set, so not
`pnpm web:screenshot`, which timed out on the other space's chat). I looked at: Builder chat
(`/chat/…0301`, Mavu: engine fallback `96,412 → 14,800 tokens` + notice; native `136,307 → 28,400`
present in the DOM), Zine Editor (`/chat/…0204`, polvera: legacy "Conversation compacted here" with no
numbers, scrolled up; and a live self-compaction `168,000 → 31,200 tokens`), light and dark, 1280x800
and 390x844. Numbers and notice readable in both themes, notice a flat surface-2 box, nothing
clipped at 390. Page errors: none after the build (a first run before `@polvo/ui` was rebuilt showed
a stale-dist `Reorderable` import error, not a code fault).

## Check

`POLVO_TEST_DB=sqlite pnpm check:changed --base feat/ui-changes-and-owner-qol-pass`, started on
60f9ab3b:

- **build, lint, lint:root:** 41/41 successful.
- **typecheck:** 48/49, `@polvo/api` red on F6; fixed 4d689261, `pnpm --filter @polvo/api typecheck`
  green.
- **test:** failed files all in `baseline-fails.txt` except: api `pi-isolated-run` (ENOENT, pi not
  installed on this Mac), engine `harness-install/npm` (`/var` vs `/private/var`), api
  `contract/diagnostics` and `contract/scorecard` (load; rerun with `--maxWorkers=3`: pass). The
  touched suites pass: api `chat.test.ts` 34/34, web `chat-compaction` 13/13, engine `drop-detect`,
  `compact-native`, `lifecycle` 36/36.
