# github-loop review (Nebula)

Scope: PR #34 (s1-ci), #35 (s0-cost), #36 (s3-answers), merged in dev; PR #37 `feat/loop-s2-base`
(s2 + s4). Against `github-loop.design.md` and `github-loop.soak.md`.

## Verdict

**Approved after fixes.** I found two real defects, fixed them on `feat/loop-s2-base` and added
tests for both. Nothing found can land unreviewed code or bypass guarded files. The rest are
minors and notes, deferred.

## Findings

| # | Sev | Where | Problem | Status |
|---|-----|-------|---------|--------|
| 1 | major (security) | `packages/plugins/github/src/questions.ts` `postInAppAnswer` → `buildInAppReply` | An answer given in Polvo was posted on GitHub without redaction. The chosen option is reviewer-agent text, and its question went out redacted. A secret the redactor masked in the question could be posted in clear in the bot's reply. | **Fixed** (fb47d24): the reply text goes through `redactorOf(...)`. Test: `questions.test.ts` "an answer in Polvo goes out redacted". |
| 2 | major (loop) | `packages/plugins/github/src/trigger.ts` `baseWatch` | `base_sync` fires with key `<pr>@<head>:base:<base>`, and the same key never fires twice. If the run failed before the sync node wrote its ledger row (thrown API or network error in `runSync`, budget service error), or a user automation lists `base_sync` but routes it elsewhere, the head's review was held back with no time limit, until the head or the base moved. | **Fixed** (f5d3d16): `armed.syncFired` records the first fire. With no sync row after `SYNC_SETTLE_MS`, the head is reviewed as it is. Test: `trigger.test.ts` "a base_sync that never wrote its ledger row…". |
| 3 | minor | `sync.ts` `nextTry` (start failure path) | When a retry cannot start and the run escalates, it gets no audit and no PR comment, unlike `settleRow`. | Deferred |
| 4 | minor | `trigger.ts` `baseWatch` | A sync can start on a head while a `ci_failed` fix is running on the same head (`busy` gates only CI). The lease (`expectHeadSha`) makes the second landing `head_moved`, so it is safe, but one run is wasted. | Deferred |
| 5 | minor | `api.ts` `jobLog` | The redirected log body is read to its end with only the caller's signal. Memory is capped (`lastBytes`), but there is no timeout of its own. | Deferred |
| 6 | note | `ci.ts` `CI_NONE_GRACE_MS` | If GitHub queues workflows more than 3 minutes after the head, the head is read as `none` and can be said ready. This is the accepted design risk (§3.3). | As designed |
| 7 | note | `ready.ts` `env` | When CI is green, every sandbox-red check on the head counts as `env`, including a check CI does not run. This matches design §4.1, where GitHub CI is the gate. | As designed |
| 8 | note | `publish.ts` merge land | `merge.baseRef` is the PR's base. Under `same_repo`, a PR retargeted to another branch makes that branch "the base" for the guarded-path equality check. GitHub's `workflows` scope still blocks workflow pushes. Low risk. | Accepted |

## Focus checks

1. **Land rules.** `assertLandParents` requires the parents to be exactly `[head]` (fix) or `[head, base]` (merge). The base must be in the remote base branch (`base_moved`). Guarded and dependency paths must be as the base has them (`mergeRefusal`). For a merge, a CI path counts only where it differs from the base. The push is a leased fast-forward of `expectHeadSha` and is never forced. A stale base at checkout is refused (`branchAt`). A conflict in agent config, CI, a lockfile or a manifest is refused before any run. `mayChange` (`own_prs`, protected and default branch) is checked again before the push. OK.
2. **Untrusted data into prompts.** CI log excerpts are ANSI-stripped, redacted before they are cut, capped, and placed in nonce-marked blocks. Logs are fetched without the token, only from `LOG_HOST_RES`, over https only, with no further redirect. `syncPrompt` contains only host facts. OK.
3. **In-app answers.** The routes are owner-authed and scoped to the space. Recording is guarded on `asked`, so a double submit returns 409. Choice is capped at 200 characters and note at 2000. The reply is passed through `toGithubMarkdown`, which escapes `<`, so the answer marker cannot be forged. Redaction was missing (#1, fixed).
4. **Sandbox cache.** The cache is keyed per space, plugin and PR (sha256), held by the host in a 0700 folder, and chowned without following links. Before it is taken back, after the slot's processes are killed, a check rejects foreign uids and hard links. Size is capped at 2 GiB with a 7-day sweep. The cache is dropped when the PR closes. OK.
5. **Termination.** Caps in place: `attempts` and `fixPrsPerPr` rounds (the CI fix uses one), `syncsPerPr` (at most 10), `ci_failed` once per head (`ciFiredSha`), CI re-run once per head (`ciReranSha`), and a 10-minute settle after update-branch. The one unbounded wait was #2, now fixed.
6. **Ready.** It checks `readySha` and `headSha` against the exact head and requires `ciLetsReady`. A young head reads `none` as pending for 3 minutes in repos that have CI. OK.

## Verified

- On the VPS scratch clone (node:26 in Docker, pgvector Postgres, under `flock`): `trigger`, `questions`, `sync` and `ready` tests pass (50 of 50, including the 2 new tests). `@polvo/plugin-github` passes lint and typecheck.
- PR #37 CI: see the final commit's checks.
- Merged `origin/dev` (#36) into the branch so the fix for #1 lives with the PR.
