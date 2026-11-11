# Review: health-github round

- **Step:** `review` (flow `docs/plans/health-github.flow.yaml`)
- **Reviewer:** Nebula
- **Date:** 2026-11-11
- **Branch:** `feat/review`, at the tip of `dev` (`65bc74c`)
- **Scope:** `9c2b6f5..HEAD`, 102 commits: kernel hardening, automations gaps, security fixes, refactors, GitHub plugin (review and fix), GitHub settings UI, web push, the loopback git exception, the homelab deploy changes.
- **Judged against:** `health-github.plan.mdx` (later sections win), `health-github.design.md`, `health-github.contract.md`, `security-review.md` (S-01 to S-09), `codebase-health.md`, and the handover notes.
- **Method:** a read of the code at the cited lines; every suite run three times in full (`pnpm turbo run test --force`), then typecheck and lint. No code was changed. The dev stack, the owner's `polvo` database and the main checkout were not touched. Nothing ran on Linux: every users-mode claim below is from reading the code, and says so.

**Priority for tonight:** the homelab deploy (Ubuntu 26.04, `POLVO_ISOLATION=users`, behind Caddy at `https://local.polvo.work`), with the GitHub plugin on its own repo.

## Summary

| Severity | Count |
| --- | --- |
| Blocker | 2 |
| Must-fix | 5 |
| Should-fix | 8 |
| Nit | 5 |

**Verdict:** two blockers.

- **R-01 is a security hole.** It is in Auto fix's sandbox, so the fix is simple: keep Auto fix **off** on the homelab until it is fixed.
- **R-02 most likely stops every GitHub review on the homelab.**

Auto review alone can ship tonight once R-02 is fixed and R-03 has been checked.

**What holds up well:**

- The untrusted run profile is enforced in code, in three places: the runner (`startUntrusted`), the harness args (`buildClaudeArgs` throws on resume and gives no Bash, MCP, skills or web tools) and a capability check before the run.
- Pinned checkouts remove `origin` and every `credential.*`, strip agent config and write the PR as host data.
- The output escaping covers `@`, `#n`, `GH-n`, URLs, HTML, fences and bidi characters.
- Fixes refuse forks twice, pin the head before and after, take the quota in one transaction, check Contents write, and push only through the existing `agent/*` guard.
- `Approvals.decide` is gone from the scoped services, and `register.tool` now runs the `define*` checks (the `everyAgent` bypass is closed).
- The web push host allowlist and the VAPID checks are right.
- The loopback http exception cannot be reached in production. It needs both `NODE_ENV` other than `production` and a loopback `POLVO_GITHUB_GIT_BASE`, and the systemd unit sets `NODE_ENV=production`. `deploy.sh install` also refuses http or loopback GitHub bases.

## S-01 to S-09: are they fixed?

| Finding | Verdict | Notes |
| --- | --- | --- |
| S-01 credential in env | **Fixed in code, unverified live** | The model proxy (`packages/engine/src/egress/model-proxy.ts`) is token-gated, route-limited, strips client auth and drops `set-cookie`. The child env gets `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` only (`claude/src/harness.ts:168-176`, `withoutCredentials`), for OAuth and API keys alike. With network off, the model hosts leave the egress policy (`runner.ts:928`), and nft opens 4423 to pool uids. The OAuth path through the proxy has never run against the real API: see R-03. |
| S-02 Cursor repo permissions | Fixed | Host-side refusal of `.cursor/*.json` and `.claude/settings*.json`, a wider `DENIED_SHELL`, and no `untrusted` capability. GitHub nodes refuse Cursor first (`review.ts:217`, `fix.ts:230`). |
| S-03 shared identity | **Partial (as the notes say)** | Run dirs are `0710` and run files `0600`, owned by the run uid. An untrusted *harness* run still runs as the space's pool uid, not a slot uid (design §6.4). That is acceptable only because the untrusted profile starts no process (§6.1); see R-09. Slot uids are used for `Sandbox.exec` only, and that path has R-01. |
| S-04 Host header | Fixed | `http/guard.ts` checks `isAllowedHost` before anything else, and so does the pages listener. Caddy passes Host through (`caddy/polvo.caddy` says not to rewrite it). |
| S-05 host network tools | Fixed as designed | Untrusted runs get `mcp: null`. `research_read` refuses query strings unless the URL is stored, refuses untrusted runs, and reads only stored URLs when the run's network is off. `search_web` and `ask_web` stay, as an accepted risk. |
| S-06 research_read rebinding | Fixed | `pinnedFetch` connects to the vetted address through a fixed `lookup`, and TLS still checks the host name. |
| S-07 XFF rate-limit key | Fixed | `trustProxy: "127.0.0.1"` in users mode; BetterAuth reads `x-polvo-client-ip` set from `req.ip`, and a client-sent value is dropped; a per-account failure limiter. Caddy reaches the API over loopback, so this holds behind Caddy too. |
| S-08 truncated approval | Fixed | `tooLongForCard` refuses anything over 2000 characters before a card exists, and the card now shows values in full. |
| S-09 dependencies | Fixed | better-auth 1.7.14, drizzle-orm 0.45.4, @fastify/static 10.1.8. |

## Codebase-health findings meant to close this round

- **Closed, as far as a read can tell:**
  - H-01, H-03, H-04, H-06, H-08, H-09, H-10, H-11, H-12;
  - H-02, with `guard(...)` at intake `channel.send`, `routes/agents.ts` `harness.models`, trigger `arm` and `dispose`, and pipeline `confirm` and `estimate`;
  - H-16, H-17, H-19, H-20, H-21 (the sensitive-path list only), H-22 (the lint warning only).
- **H-13 conformance:** runs for claude, cursor, research, slack, github and bundles. The "every declared action resolves" check never runs, because no plugin opts in to `actions: true` (R-12).
- **H-26 test hygiene:** **not closed**. The full parallel run is not green on this machine (see Tests).

## Findings

### Blockers

#### R-01: `Sandbox.exec` chowns through symlinks with CAP_CHOWN (blocker, security)

- **Where:** `packages/engine/src/sandbox/index.ts:73-81` (`chownTree`), called at `:130` (to the slot uid, before the command) and `:188` (back to the space's uid, after it).
- **What:** `chownTree` checks each entry with `lstat` but then calls `chown(p, …)`, and `chown` **follows symlinks**. On the homelab, `polvo-api` holds `CAP_CHOWN` (`systemd/polvo-api.service`), so the host can give any file under `ReadWritePaths=/var/lib/polvo` to any uid.
  - A symlink in the PR's tree is checked out as a symlink. Example: `docs/x -> /var/lib/polvo/checkouts/<other-space-hex>`, or `-> /var/lib/polvo/agent-home/<hex>/.claude`.
  - Before the checks, its *target* is given to the slot uid, and then the repo's own code runs as that uid.
  - The check code can also plant new symlinks. After it ends, `:188` gives their targets to the space's pool uid.
  - The result: repository code from a PR, or a prompt-injected Fixer's edits run by the checks, takes ownership of other spaces' checkouts, mirrors, memory and agent HOMEs (stored CLI sessions, which are loaded on `--resume`), and run dirs holding MCP bearer tokens.
  - The walk also races a live process (no cgroup, R-08). It also walks all of `node_modules` twice per command, which takes minutes on this repo.
- **Fix:** don't chown the checkout at all.
  - Export the committed fix tree (`git archive <sha>`, or `git --work-tree=<dir> checkout` from the mirror as the slot uid) into `DATA/untrusted/slot-<uid>/work`, which the slot owns, and run the checks there. This also fixes R-04.
  - If a chown must stay, use `lchown` and never descend into or through links. Even so, prefer the copy: a fix's checks must never write to the checkout that gets committed.
  - Until it is fixed, **keep Auto fix off on the homelab**. Auto review never calls `Sandbox.exec`.

#### R-02: an untrusted run's HOME is unreachable for the pool user in users mode (blocker for GitHub review on the homelab)

- **Where:** `packages/engine/src/runs/runner.ts:846-855` (`untrustedHome`, `freshHome`).
- **What:** `mkdir(home, { recursive: true, mode: 0o2770 })` creates `DATA/untrusted/<runId>/` as `polvo:polvo 2770`. `DATA/untrusted` is `0711` and not setgid, so the new folder takes the group `polvo`. Only `home` itself is then chowned to `polvo:<space gid>`.
  - The pool user (`polvo-agent-NN`) is not in group `polvo`, so it cannot traverse `<runId>/`, and the CLI's `HOME` is unreachable. Claude Code writes `~/.claude.json` and `~/.claude/` on start, so every GitHub review run on the homelab most likely fails at once.
  - This has never run: the users-mode tests are skipped on macOS.
- **Fix:**
  - Chown `untrusted/<runId>` to `polvo:<space gid>` with mode `0710`. Or put the HOME directly at `untrusted/<runId>`, chowned and `2770`.
  - Add a users-mode test that runs on Linux CI (or a `deploy.sh verify` step) checking that a pool uid can `test -w "$HOME"`.

### Must-fix

#### R-03: the model proxy has never carried a real OAuth run, and it carries every homelab run (must-fix; verify before turning anything on)

- **Where:**
  - `packages/plugins/claude/src/auth.ts:49-74`;
  - `packages/engine/src/compose/index.ts:177` (on by default);
  - `deploy/homelab/env.example` (`#POLVO_MODEL_PROXY=off`).
- **What:** on the homelab the token is a stored setup token, so *every* run goes through the proxy:
  - The CLI sends `Authorization: Bearer <run token>` (`ANTHROPIC_AUTH_TOKEN`).
  - The proxy swaps in `Bearer sk-ant-oat01…` and adds `anthropic-beta: oauth-2025-04-20`.
  - Only `POST /v1/messages` and `/count_tokens` are allowed.
  - Design §6.3 made a real OAuth run the gate, and the notes say it never happened.
  - If the API refuses the OAuth bearer from a client in `ANTHROPIC_AUTH_TOKEN` mode, or the CLI needs another route, every run on the homelab fails, standard runs included.
- **Fix:**
  - Right after the release, run one chat prompt and one `deepCheck` ("Run a test prompt") on the homelab.
  - If either fails, set `POLVO_MODEL_PROXY=off` and restart. Untrusted runs stay safe without the proxy, because they start no process.
  - Then log which route or status failed, so the proxy can be fixed. Add this to the README's acceptance checklist.

#### R-04: Auto fix's sandboxed checks cannot work on the homelab as written (must-fix before Auto fix is turned on)

- **Where:**
  - `packages/engine/src/sandbox/index.ts:118-160`;
  - `packages/workspaces/src/workspaces.ts:320-333` (`checkouts/<hex>` is `2770`, space group);
  - `packages/plugins/github/src/fix.ts:59-60` (`INSTALL_COMMAND`).
- **What:** three independent faults, all from reading the code.
  1. **Traversal.** The slot uid is in no space group, so it cannot traverse `DATA/checkouts/<hex>/`. `spawn`'s `cwd` is entered as `polvo` before `setpriv`, so relative paths work, but pnpm, tsc and vitest resolve absolute paths and get `EACCES`. This is the "Permission denied" in the handover notes.
  2. **pnpm.** It is not on the sandbox `PATH` (`/usr/local/bin:/usr/bin:/bin`) unless the admin ran `sudo corepack enable`, which the README calls optional (`deploy/homelab/README.md:102-105`). Then `INSTALL_COMMAND` exits 127, because this repo has a `pnpm-lock.yaml`.
  3. **Memory limit.** `prlimit --as=4294967296` caps *virtual* memory. Node reserves large virtual ranges (WebAssembly guard regions, the V8 heap reservation), and undici's wasm parser is in every `fetch`. Node tools often abort under an address-space limit.
  - **Result:** every fix ends `escalated/checks_failed`. That is safe, but useless.
- **Fix:**
  - (1) Run the checks in a slot-owned copy (see R-01).
  - (2) Make `corepack enable` a required install step when `POLVO_UNTRUSTED_POOL` is set, and have `deploy.sh verify` check `command -v pnpm` as a slot user. Or call `corepack pnpm` with `COREPACK_HOME` under the slot's HOME and `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`.
  - (3) Drop `--as`. Cap memory with a transient systemd scope (`systemd-run --scope -p MemoryMax=…`) or `--data`, and test one real `pnpm install && pnpm test` through `Sandbox.exec` on the box.

#### R-05: the loop guard skips by user id OR marker, so an owner's own token silences the owner's PRs (must-fix)

- **Where:** `packages/plugins/github/src/trigger.ts:74-76` and `packages/plugins/github/src/review.ts:155-162`.
- **What:** a head is treated as polvo's own if *any* of these holds:
  - the commit has a `Polvo-Run:` trailer;
  - its author or committer id equals the token user's id;
  - (in `review.ts`) the PR was opened by the token user.

  The plan says "user ID **plus** a marker".
  - If the owner pastes their own token, which the setup guide allows (it only recommends a bot account), every PR they open and every commit they author is skipped as `own_commit`. Nothing in the UI says why reviews never happen.
  - In the other direction, anyone can add a `Polvo-Run:` line to their commit message to get a PR skipped.
- **Fix:** skip only when the id matches **and** the marker is present: the `Polvo-Run:` trailer on a commit, `<!-- polvo:… -->` on a review or comment. Keep the `GITHUB_FIX_BRANCH_RE` head check, which is also polvo's own naming. Drop the `pull.user.id === bot` rule.
  - Show "the token belongs to <login>, who also writes code here" on the connection screen when the token user has pushed to the repo.
  - Add tests: an owner token with the owner's commit is reviewed; a bot commit without a trailer is reviewed; a trailer from a non-bot author is reviewed.

#### R-06: the full test run is not green, and two suites fail deterministically (must-fix)

- **Where:** see Tests below.
- **What:**
  - **Deterministic:** `apps/web/test/automations-screens.test.tsx` "splits on from off and says when…" fails after local midnight (clock-dependent, as the notes say). It failed in all four runs, which were done after 00:00, the serial one included.
  - **Load-dependent:** everything else. Between 6 and 7 packages failed in each of the three parallel runs, and none failed in the serial run.
  - The H-26 bar ("the flakes pass 3 times in a row under `pnpm test`") is not met.
- **Fix:**
  - Fake timers (`vi.setSystemTime`) in the automations-screens test.
  - Cap parallelism for the full run, so it fits an 8-core machine: `turbo run test --concurrency=2`, or `test.poolOptions.threads.maxThreads` per package. Then re-run three times.
  - Raise the `www` App tests' timeouts, or move the 30-second demo tests behind fake timers.
  - The api `afterAll` → `w.close()` hang under load (R-14) should get a bounded close.

#### R-07: Auto fix in users mode without `POLVO_UNTRUSTED_POOL` opens draft PRs that say "development mode" (must-fix, small)

- **Where:** `packages/plugins/github/src/fix.ts:491-493`, `markdown.ts:159`.
- **What:** `runChecks` maps every reason `Sandbox.available()` is not ok, including the users-mode "POLVO_UNTRUSTED_POOL is not set", to `dev_mode`.
  - So a homelab install with the pool unset publishes draft fix PRs saying the install runs in development mode, and with no checks run.
  - Design §6.9 meant drafts only on the owner's Mac.
- **Fix:** in users mode with no sandbox, end `escalated/checks_failed` with the sandbox's own reason. Or, at minimum, use that reason in the PR body. Keep `dev_mode` for `isolation=none` only.

### Should-fix

#### R-08: sandbox processes can outlive the command and the slot is reused across spaces (should-fix)

- **Where:** `packages/engine/src/sandbox/index.ts:155-190`.
- **What:**
  - The timeout and the end kill the *process group*. A check that calls `setsid` or double-forks survives, still as the slot uid.
  - Slots are global, not per space, so the next space's checks (its tree chowned to that same uid) share the uid with the leftover process.
  - Design §6.9 deferred cgroups, but nothing kills leftovers either.
- **Fix:** before `pool.release(uid)`, kill everything of that uid: `setpriv --reuid=<uid> … kill -KILL -1`, run as the slot. Better, run each command in a transient `systemd-run --scope` (or a cgroup) and stop the scope.

#### R-09: untrusted harness runs share the space's uid (S-03 partial) (should-fix, document)

- **Where:** `packages/engine/src/runs/runner.ts:858-861`; design §6.4.
- **What:** an untrusted review or fix run runs as `rt.runAs`, the same uid as the space's standard runs.
  - That is safe today only because the profile starts no process, and Read is confined by allow rules plus `dontAsk`.
  - Any future relaxation (a `Bash(npm test)` allow for the Fixer, say) reopens S-03 in full.
- **Fix:**
  - Say this in `security-review.md` and the plugin README as an explicit invariant: "untrusted runs never get a process-starting tool."
  - Add a test that fails if `buildClaudeArgs` ever emits a Bash, Task or MCP tool under `profile: "untrusted"`; the golden partly covers it.
  - Lease slot uids for harness runs next round.

#### R-10: escalation comment found by marker from anyone (should-fix)

- **Where:** `packages/plugins/github/src/escalate.ts:55-59`.
- **What:** `findComment` takes any comment that contains `<!-- polvo:escalate review=<id> -->`. The review id is public: it is in the posted review's marker.
  - A PR participant can post that marker first.
  - polvo then skips its own escalation comment and links the participant's comment on the approval card as "Comment".
- **Fix:** match only comments whose `user.id` is the bot's id.

#### R-11: `Sandbox.exec` does not check that the session is the calling plugin's (should-fix)

- **Where:** `packages/engine/src/sandbox/index.ts:108-117`; `scoped-services.ts:37-38`.
- **What:** `managed-workspaces` checks `pluginId`, but `sandbox` only checks the space. Any plugin can run a shell command against any session's checkout in its space, and with R-01 that takes ownership of it.
  - Plugins are trusted in-process code, but the round's own rule is "scoped services".
- **Fix:** take `pluginId` in the query, as `commitFix` does, and refuse unless the session's workspace has `managedByPlugin === pluginId`.

#### R-12: conformance never presses an action button (should-fix)

- **Where:** `packages/kernel/src/testing/conformance/plugin.ts` (`actions` option); none of the five plugin conformance tests pass `actions: true`.
- **What:** P-12 says every declared action resolves `{ok, message}` within its deadline. That is never exercised for a real plugin, so H-13 is only partly closed.
- **Fix:** opt in with fakes. GitHub "check token" against the fake GitHub, Slack against the fake Slack, Research with its fixture clients, and Claude and Cursor probes against the fake CLI.

#### R-13: the trigger fires every eligible PR in a tick after catch-up (should-fix)

- **Where:** `packages/plugins/github/src/trigger.ts:143-153`.
- **What:** `catchUp` applies only to the first tick or after a sleep. A repo that gets 30 PRs at once (a dependency bot) fires 30 reviews in one tick, bounded only by the daily cap (20 by default). The plan asked for a cap on runs at once.
- **Fix:** apply a per-tick limit always (for example `config.catchUp`), and leave the rest for later ticks.

#### R-14: API test world hangs on close under load (should-fix)

- **Where:** `apps/api/test/*.test.ts` `afterAll(() => w.close())`, `auth.test.ts:55` among others.
- **What:** four api test files failed on a 60-second `afterAll` timeout in a loaded run, while all 92 tests passed. Something in `close()` waits without a bound: the model proxy `close`, the push notifier, or a kernel job.
- **Fix:** bound each part of `close()` (as `modelProxy.close` already does with `closeAllConnections`), and log which one hangs.

#### R-15: env.example has two Web Push sections (should-fix)

- **Where:** `deploy/homelab/env.example:73-86` and `:122-128`.
- **What:** the first sets empty `POLVO_VAPID_*`. The second, commented, says to use `npx web-push generate-vapid-keys`. Two places to fill, and two key tools, `polvo vapid-keys` against `npx web-push`.
- **Fix:** delete the second section.

### Nits

- **R-16:** `apps/web/public/sw.js:34-36`. `insideApp` lets `/\evil.example` through, which browsers read as `//evil.example`. Push URLs are server-built, so it can't be reached today. Refuse `\` too, or compare `new URL(u, self.location.origin).origin`.
- **R-17:** `apps/api/src/push/webpush.ts:206`. `fetch` follows redirects, with the VAPID `authorization` header on 307 and 308. Set `redirect: "error"`.
- **R-18:** `apps/api/src/config.ts`. `POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE` are not checked at boot in production. Only `deploy.sh install` refuses http or loopback values, so a hand-edited env sends the token in clear. Refuse non-https values there when `NODE_ENV=production`.
- **R-19:** `packages/workspaces/src/workspaces.ts` `createPinnedCheckout`. The diff is taken against the mirror's `refs/heads/<base>`, which may be older than the PR's base on GitHub. The diff then includes commits already merged into base. Fetch the base ref along with the pin.
- **R-20:** `deploy/homelab/askpass.sh`. The sudo password sits in `POLVO_SUDO_PW` for the whole release. It is fine (same user only), but the README should say to `unset` it after. sudo-rs on 26.04 is based on 0.2.13, and askpass (`-A`) arrived in 0.2.11, so `as_root` works there.

## Migrations

- **tenant 0004:**
  - It drops `automations_source_uq` and recreates it on `coalesce(source_instance, '')` with the same predicate, and adds nullable columns and a partial unique index on `workspaces`.
  - Existing rows were already unique on `(plugin, key)`, and every new instance column is null, so the new index builds on real data.
  - Forward-only.
  - `packages/db/test/plugin-instances.test.ts` upgrades from 0003 with a seeded bundle automation and workspace, and passes.
- **tenant 0005:** new `gh_*` tables only. The reason check matches every `(state, reason)` pair the plugin writes; checked against `review.ts` and `fix.ts`.
- **landlord 0001:** new `push_prefs` and `push_subscriptions` tables only, with FKs to `user` on cascade. No better-auth columns were needed.
- **Verdict:** all three are additive and apply to an install with data. The db suite migrates the test DB (`polvo_api`) from empty, and 0004 from 0003, both green.
- **Before the homelab release:** `deploy.sh release` dumps the database itself (`polvo-backup --db-only --label pre-<sha>`).

## Deploy scripts (Ubuntu 26.04, sudo through askpass)

- **sudo:**
  - `as_root` uses `sudo -A` when `SUDO_ASKPASS` is set, and `check_sudo` fails early when there is no terminal, no askpass and no cached credential.
  - sudo-rs is the default `sudo` on 26.04, and its package is based on 0.2.13; `-A`/askpass landed in 0.2.11 (sudo-rs issue #1249). So this works.
  - `install` uses `sudo -S`, which sudo-rs supports.
- **Commands on 26.04:**
  - `have_tty` correctly opens `/dev/tty` instead of testing `-r`.
  - `readlink -f`, `stat -c %A`, `install -d -o -g -m`, `ss -H -tln` and `setpriv --init-groups` all exist on 26.04, where coreutils are uutils. Not run here.
- **nft:** the template drops the `@UNTRUSTED_` lines when the pool is empty. Slots may reach 4422 only. Pool uids may reach 4423.
- **`deploy.sh verify`** checks that slot users cannot reach the internet, Postgres, MCP or the model proxy. It does not check:
  - that a pool user can write an untrusted HOME (R-02);
  - that a slot can traverse a checkout (R-04);
  - that pnpm is present for slots (R-04).

  Add those three.
- **Caddy:** with `local.polvo.work`, set `POLVO_PUBLIC_URL=https://local.polvo.work` and `POLVO_PAGES_URL=https://pages.local.polvo.work`. The wildcard certificate covers `pages.` through DNS-01. Nothing else is needed for S-04 and S-07.

## Tests

All runs used `TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api`, with `--force` so nothing came from the cache, on the 8-core development Mac with nothing else running. A full parallel turbo run drives that machine to a load average of 75 to 170, and that load is where the failures come from.

| Run | Result | Failing packages (tests failed) |
| --- | --- | --- |
| Parallel 1 (5m35s) | red | api (4 files: `afterAll` close timeout, 0 tests), automations 5, engine 19, plugin-github 1, ui 1, web 13, www 6 |
| Parallel 2 (5m35s) | red | api 2 (`chat.test.ts`: "decides an approval once…", "queues a message behind a busy run…"), automations 1, engine 28, pages (1 file: `beforeAll` timeout), plugin-github 1, web 20, www 5 |
| Parallel 3 (5m04s) | red | automations 1, engine 5, plugin-github 1, web 16, www 4 |
| Serial, `--concurrency=1` (4m56s) | **1 failure** | web 1: `automations-screens` "splits on from off…" (clock-dependent, after midnight) |
| `pnpm typecheck` | green | |
| `pnpm lint` | green | 0 errors, 255 warnings: the ratchet warnings, Tier B error-free |

**What the runs show:**

- **Real failure: one.** The clock-dependent web test (R-06). It fails in every run.
- **Every other failure is a timeout under load.** Each is a test or hook running past its limit:
  - engine delegation, refusals, recovery and permission tests at 30 s;
  - www App tests at 5 s and 30 s;
  - the api and pages hooks at 60 s and 10 s;
  - web screen tests at 5 s;
  - the plugin-github "catches up after a sleep" test, which mixes the fake job clock with real time. It failed in all three parallel runs and passes alone in 0.8 s.

  None failed in the serial run.
- **The handover's api `chat.test.ts` flakes** reproduced in run 2 and are the same load timeouts.

The serial run is green except for the clock test, so behaviour is sound. The test setup is not: `pnpm test` as written is not reliable on this machine (R-06).

## Handover notes, confirmed

| Note | Status |
| --- | --- |
| api `chat.test.ts` flakes ("decides an approval once", "queues a message behind a busy run") | Reproduced in parallel run 2. Both are timeouts under load; they pass in the serial run (R-06, R-14). |
| H-26: 3× full parallel run on a quiet machine | Not met (R-06). |
| Sandbox checkout "Permission denied" | Confirmed by reading (R-04); plus R-01. |
| web `automations-screens` fails after midnight | Confirmed (R-06). |
| Conformance presses no actions | Confirmed (R-12). |
| S-01 needs one real OAuth run | Still open (R-03). |
| S-03 partial | Confirmed (R-09). |
| `Sandbox.exec` users mode unverified | Confirmed, and it has R-01 and R-04. |
| Contract: skipped/fork fix row; token format error shape | Fixed in `ad6e063`. |

## Acceptance order for tonight

1. **Before the release:** fix R-02. Then release (`deploy.sh release` takes the dump itself).
2. **After the release:**
   - run one chat prompt and the Claude "Run a test prompt" (R-03);
   - if either fails, set `POLVO_MODEL_PROXY=off` and restart.
3. **GitHub:**
   - connect the **bot account's** token (R-05: never the owner's own);
   - switch on `polvera-org/polvo-bot` with **Auto review only**;
   - open a small test PR.
4. **Auto fix:** keep it off until R-01 and R-04 are fixed and one real check has run through `Sandbox.exec` on the box.
