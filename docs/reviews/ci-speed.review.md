---
title: ci-speed review
created: 2026-11-21
updated: 2026-11-21
tags: [review, ci]
---

# ci-speed review (Nebula)

Scope: `git diff origin/dev...HEAD` on `feat/ci-speed` (4469306) against
`docs/plans/ci-speed.design.md`. PR #5, run 44869712308.

## Verdict: PASS WITH FIXES

The scope script, `ci ok` and the workflow fail closed for every path, base and job state checked.
One class of hole stays open, and this change widens it: tests that read another package's files
without a workspace dependency edge. Through it a change that breaks a test can reach dev with
`ci ok` green, and the nightly cached run cannot catch it. Only the Sunday forced run can, and for
one test (M2) not even that.

## Central question: can a breaking change reach dev with `ci ok` green?

Yes, through M1 and M2 below. Every other route checked fails closed.

## Findings

### Major

**M1. Tests that read another package's files without a dependency edge are never scoped in.**
- `apps/api/test/contract/support/manage.ts:24`, `support/web.ts:107` and `contract/automations.test.ts:33`
  load `apps/web/src` at run time (the contract between the web client and the API). `@polvo/api`
  does not depend on `@polvo/web`.
- `packages/bundles/test/content.test.ts:107` reads `packages/site-kit/AGENT_GUIDE.md`. `@polvo/bundles`
  depends only on kernel.
- Scenario: a PR changes a request shape in `apps/web/src/api/automations.ts`. The scope is
  affected `[@polvo/web]` (checked: `turbo ls --affected` adds dependents only), so only the
  frontend group runs and `ci ok` goes green. The push to dev is scoped the same way.
- The nightly full run restores the cache. `@polvo/api#test` has no input outside
  `apps/api`, so it is a cache hit there too. Only the Sunday `--force` run catches it, up to
  7 days later.
- Fix: in `scripts/ci-scope.mjs`, add an `EXTRA_DEPENDENTS` map
  (`{"@polvo/web": ["@polvo/api"], "@polvo/site-kit": ["@polvo/bundles"]}`), applied in
  `decide` after `fromTurbo`, with a test for each entry. In `turbo.json`, give `@polvo/api#test`
  the input `$TURBO_ROOT$/apps/web/src/**`, and add a `@polvo/bundles#test` entry with the input
  `$TURBO_ROOT$/packages/site-kit/AGENT_GUIDE.md`. The alternative is a real devDependency.

**M2. `apps/web/test/market-mock.test.ts:124-125` now never runs in CI.**
- The test returns early, and passes, when `packages/bundles/dist` is missing.
- The old `check` job built every package before testing. The new `test (frontend)` job builds
  only web's dependencies (`^transit`), and bundles is not one of them. So the test is skipped
  on every run, the forced weekly run included.
- Fix: make it fail when `CI` is set and dist is missing, and add bundles as a devDependency of
  web (or `@polvo/web#test` `dependsOn: ["^transit", "@polvo/bundles#build"]` plus an input).
  This also needs the M1-style scope edge from bundles to web.

### minor

- **m1. Old VAPID keys are still refused** (`apps/api/src/push/webpush.ts:84`). New keys are
  always 32 bytes now. A 31-byte key generated before the fix still fails at startup with
  "must be … 43 characters", which does not tell the operator to regenerate it. Fix: left-pad
  31-byte keys in `checkVapidKeys` and `vapidAuthorization`, or say "regenerate with
  `polvo vapid-keys`".
- **m2. `check:changed` is not quite what CI runs** (`scripts/check-changed.mjs:58-63`). It does not set
  `POLVO_REQUIRE_TEST_DB=1`, so without a test database the DB suites skip and it reports
  green where CI goes red. It also prefers a local `dev`, which may differ from `origin/dev`.
  Fix: set `POLVO_REQUIRE_TEST_DB=1` when `TEST_DATABASE_URL` is set, otherwise print a warning;
  prefer `origin/dev` after a fetch.
- **m3. Retargeting a PR does not re-run CI.** `pull_request` types omit `edited`, so a PR moved
  from main to dev keeps a scope computed against the old base. Add `edited`; the scope job can
  ignore edits that do not change the base.
- **m4. Weak name guard** (`apps/api/test/support/global-db.ts:55`). Only a database named
  `polvo` is refused. If `TEST_DATABASE_URL` points at any other real server, it creates and
  drops `polvo_tpl_*` databases there (the drops match a strict regex, so real data is not
  dropped). Throwaway databases had the same behaviour before this change. Consider refusing
  unless the name contains `test`, `ci` or `check`.

### notes (not blocking)

- **Scope, all fail closed:**
  - Unknown root files (`.gitignore`, `.prettierrc`, `.dockerignore`, `schema/`, other
    workflows) give a full run.
  - With `--no-renames`, a rename counts at both paths.
  - A deleted package becomes an orphan file, so a full run.
  - A zero, missing, non-ancestor or unfetchable `before` gives a full run.
  - The clone is full depth (`fetch-depth: 0`). Tags do not trigger the workflow; main is
    always full.
  - Turbo's version banner goes to stderr, so the JSON parse on stdout is clean (checked).
- **`ci ok`:** failed, cancelled, timed-out, missing or unexpectedly skipped jobs all turn it
  red. An empty `groups` output is red too.
- **Concurrency:** a cancelled PR run turns red on the old sha only.
- **Inputs and permissions:**
  - Untrusted values reach `run:` only through `env`.
  - Every action is pinned by SHA. Permissions are `contents: read`, there are no secrets and
    no `pull_request_target`.
- **Caches:**
  - Keys include the sha, and GitHub scopes caches by ref, so dev never reads a PR's cache.
    Safe.
  - The nightly saves into the default branch's scope from dev code. That is acceptable.
  - The weekly run skips the cache restore and passes `--force`, so it really is uncached.
- **Lint hash:** `dependsOn ^build` puts each dependency's build hash into the lint hash, and
  the root eslint config and tsconfig are inputs.
- **Template database:** a random name per run, `allow_connections false`, retries on 55006,
  and stale templates dropped after 6 h. A migration error fails the run.
  `retryOnPortClash` retries only on `EADDRINUSE` and throws on the fifth try.
- **`ci-ok.mjs` runs the PR's own copy.** That is the same trust level as the PR editing
  `ci.yml`, and the "Files a person should look at" warning flags it.

## What I verified

- Read every changed file in the CI path, the scope, ci-ok, check-changed, turbo.json, the
  template-database code and the VAPID diff.
- `turbo ls --affected` for eb1da4c (a `packages/shared` change only) listed all transitive
  dependents (api, automations, plugin-github, plugin-research, web). Dependents are included.
- Searched the code for cross-package and repo-root file reads; M1 and M2 came from that.
- PR #5 run 44869712308 (in progress at review time):
  - scope: success, `full` ("path outside the known layout: .gitignore").
  - scripts (ubuntu-24.04) and scripts (macos-15): pass, so every `scripts/*.test.mjs` is green.
  - static, isolation and all five test legs: still running. Nothing red so far.
- No tests run locally or on the homelab. The CI script tests already passed in the run.
