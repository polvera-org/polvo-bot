# Cursor continuity, part B review (Nebula)

## Review b-fix5

Branch `feat/cursor-continuity` at `1c2b12c`. Reviewed: `git diff 1170a5d 1c2b12c^ -- packages apps`
(`0e0e59e` db `plugin_state.data` + `0011_plugin_data.sql`, `be876eb` kernel `SpaceContext.data`
and `Plugin.settingLocks`, `2000d1d` api sends locked toggles off with `state.locked`, `5e71648`
Cursor check kept in plugin data and read every run, `c828f87` web locked switch and StatusPanel
refresh after any button).

### Verdict

**PASS WITH FIXES.** The owner's rule holds on every path I could construct: the page shows
"Continue chats" on only when the stored setting is on **and** `continueLock` is null, and runs
resume only when `effectiveResume` is true. Both are computed from the same three inputs (stored
setting, stored check, CLI version the plugin holds), and `continueLock(...) === null` is exactly
the check half of `effectiveResume`. A passed check survives a restart, counts only for the
version it ran on, and a bad or missing record fails closed. Runs and other plugins cannot reach
the record. The migration is additive and safe on a live DB. No finding is blocking. m1 to m4
are small and can go with part C; m1 is the one that touches the owner's rule (the guarantee
leans on Cursor's `settingLocks` never throwing).

### Can the page and the runs disagree?

| Path | Result |
| --- | --- |
| Restart | `slot.data` is loaded from `plugin_state.data` at space open (`kernel.ts` `storedData`), so the check is back at once. `cli.version` is null until `readCliVersion` (enable) or a probe answers. Meanwhile the lock is the non-final "has not read the installed Cursor CLI version yet" lock: the page shows off with that reason, and `effectiveResume` is false (`null !== cliVersion`). They agree. A GET of the plugins page on a plugin never checked runs `health` first (`routes/plugins.ts` `checkNow`), which reads the version, so the window is usually gone before the page renders. Covered by the cursor test "regression (live, 13:23 deploy): a passed check survives a restart". |
| CLI version not read yet | Same as above: off on both sides. A save from the page then writes `false` (the page was sent `false`), so the non-final "keep the stored on" case only helps API clients, not the page. Fail-closed; noted as n2. |
| Another CLI version read | Final lock: page off with "The check ran on Cursor X; Y is installed now." `effectiveResume` false. The next `health`/`action` stores the switch-off. Before that, the stored value is still `true`, but nothing shows or uses it. |
| Settings save while a check runs | `reconfigure` computes the locks under the space mutex and refuses a switch-on unless the lock is null. A check that finishes after that and stores a failed record leaves stored `true` with a final lock: page off (locks are computed live per GET), runs off (record read per run). Agree. The scope restart makes the press answer "The plugin restarted while this ran"; the check goes on in the old closure and still stores through `ctx.data` (bound to the slot, not the scope). |
| Health-check timing | `settleLocks` runs after every `health` and `action` (also from the agents route). It never decides what the page shows; it only stores a switch-off. The page reads `settingLocks` live. |
| A check that ends after the press answered (longer than `waitMs`) | The record is stored with no `settleLocks` after it. Page (live lock) and runs both go off. The stored `true` is cleared at the next health/action. An already-open page keeps its old answer until it refetches (see m3). |
| Multiple spaces | `clis`, `lastKnown`, `unkept`, `untold`, `running` are keyed by space id; `slot.data` is per (space, plugin). Covered by the kernel test "is per plugin and per space". |
| API cached response | `PROBE_CACHE_MS` caches only the harness probe behind the agent program list (`compose.ts:349`), not `GET /plugins`. API JSON has no cache headers. The web query is the plain TanStack default. StatusPanel now refetches after every button, and the action's `finally` stores the switch-off before the response, so the refetch already sees it. |
| Reverse (page off, runs on) | Needs a locks failure. See m1: if `settingLocks` throws, the kernel reports **no** locks; then the page shows the stored value and `reconfigure` accepts a switch-on. For Cursor `effectiveResume` still gates runs, so the outcome is "page on, runs off", the case the owner forbids. Cursor's `settingLocks` is pure today, so I found no live trigger. |

### Is the stored switch-off safe with a concurrent owner save?

Mostly. `settleLocks` (`packages/kernel/src/runtime/kernel.ts:583`) computes `locksOf` **outside**
the space mutex and, inside it (`:590`), only rechecks `next[key] === true`, not the lock. If an
owner save that the lock allows (a new check passed, then switched on) is queued ahead of a
settle that read the old final lock, the settle switches the fresh "on" off. That fails closed
(page off, runs off, agree), but the owner's save is silently undone. See m2. No deadlock:
`action`/`health` hold no mutex when `finally` calls `settleLocks`, and `locksOf` inside
`reconfigure` takes no mutex.

### Plugin data: isolation, size, migration

- **Isolation.** `dataOf` is built per slot, so each (space, plugin) has its own store. The host
  scope gets `noData` (it rejects every write). Other plugins only receive their own ctx. Runs are
  separate processes with no route to the kernel or the DB. `GET /plugins` never includes `data`.
  `PATCH` cannot write it: `savePluginState` sets only `enabled/config/error/enabledAt`, and
  `validatePluginConfig` refuses unknown keys. Covered by "the settings save cannot write the
  check: only the plugin can" (cursor) and the db repo test.
- **Validation.** Keys `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`. Values go through a JSON round trip
  (cycles and BigInt are refused). The whole object is capped at 64 KiB (UTF-8). Writes are
  serialised per slot (`dataTail`). A failed store keeps the old in-memory value. Error messages
  hold the key and the size, never the value. `parseCheckRecord` accepts only the exact shape,
  so a tampered row counts as no check.
- **Migration.** `ALTER TABLE "plugin_state" ADD COLUMN "data" jsonb DEFAULT '{}'::jsonb NOT NULL`.
  On PG 11+ a constant default is metadata-only: no table rewrite, brief ACCESS EXCLUSIVE lock.
  Journal idx 11 matches the file. I ran 0000 to 0010 into a scratch schema, inserted a cursor
  row with `{"continueChats": true}`, then applied 0011 under `lock_timeout = 2s`. It applied, and
  the row read `data = {}`. Effect on the homelab: an owner who had Continue chats on now sees it
  off with "Not checked yet". The next health check stores the switch-off. Fail-closed, and
  expected: they press Check continue once.

### Does the kernel hook generalise?

Yes. `Plugin.settingLocks` and `SpaceContext.data` have no Cursor knowledge. The kernel filters
locks to declared `toggle` fields. The api applies `locked` to any plugin
(`routes/plugins.ts:139`), and `SchemaForm` reads `plugin.state.locked[field.key]` for any toggle.
The only Cursor-specific code outside the plugin is the web mock (`mock/domains/plugins.ts:311`),
which is right for a mock. `settings.locks` has its own guard op with a 5 s deadline.

### Findings

**m1 (minor, owner rule). A `settingLocks` failure reads as "no locks" (fail-open on the page).**
`kernel.ts:541-559`: on a throw or timeout `locksOf` returns `{}`. Then `routes/plugins.ts:139`
sends the stored config as is, and `reconfigure` accepts a switch-on. The kernel test "locks that
throw count as none and are recorded" pins this on purpose. For Cursor the runs stay gated by
`effectiveResume`, so the failure mode is exactly "page on, resume off". Cursor's `settingLocks`
is pure (`plugin.ts:329`), so it cannot be triggered today. But the owner's guarantee should not
depend on every future plugin's `settingLocks` never throwing. Fix: when `locksOf` fails, lock
**every toggle the plugin could lock**, with a non-final reason such as "polvo could not check
this switch. Press Check again." Simplest form: every `toggle` field of a plugin that defines
`settingLocks`. Optionally add a manifest flag (`field.lockable`) to narrow it. Change the test to
expect that.

**m2 (minor, race). `settleLocks` acts on locks read before it holds the mutex.**
`kernel.ts:583-596`. Fix: move `locksOf` inside the `locked(...)` callback (it takes no mutex, so
no deadlock), and filter `lock.final && next[key] === true` there. Add a test: queue a
`reconfigure` that switches on behind a slow mutex holder after the lock clears, start a `health`
whose lock was final, and expect the "on" to survive.

**m3 (minor, staleness). An open plugins page is not told when the kernel switches a setting off.**
The switch-off from a background check (one that ended after `waitMs`), from a health check on
another page (agents), or from another tab emits the kernel event `plugin.reconfigured`. Nothing
in `apps/api/src` forwards that event, and the web has no listener for it, so an open page keeps
showing "on" until the `["plugins"]` query refetches (focus, a button, navigation). It is an old
snapshot, not a false claim, but it is the visible side of the owner's rule. Fix: forward
`plugin.reconfigured` on the existing push/SSE channel and invalidate `["plugins"]` on it. Or set
a short `refetchInterval` on `usePlugins` (`apps/web/src/api/plugins.ts:36`) while a plugin
detail page is open.

**m4 (minor, version freshness, not new in fix5). The CLI version is known only from probes.**
`cli.version` is set by `probeWith` (`harness.ts:643`) and by the enable-time read
(`plugin.ts:306`). `cursor-agent` updates itself. After an in-place update with no probe since,
runs still resume under a check made on the old version, and page and runs agree on the wrong
version. Fix 5 makes the record outlive restarts, so this window now lasts the life of the process
instead of ending at the next restart. Fix: before a run that would resume, read `--version` (or
the binary's mtime) and compare it with `cli.version`, cached for a few seconds. On a change,
update `cli.version` and start fresh. A periodic health check also works.

**n1 (note, mock fidelity).** `apps/web/src/mock/domains/plugins.ts`: after a failed check the mock
reason still says "Not checked yet" (the real plugin says "The last check did not pass"). The
mock never stores the switch-off, so after a later pass the switch shows on again without a save.
The real kernel's `settleLocks` would have stored `false`; I saw this in the browser. The check
message also names Cursor 2026.11.10 while the mock health says 2025.11.06. Only the mock is
affected.

**n2 (note).** The non-final "keep a stored on while the version is unread" rule only helps API
clients. The page is sent `false` for a locked field and saves the whole set, so any save then
writes `false`. Fail-closed; leave it, or omit locked keys from the page's PATCH if keeping the
stored value matters.

**n3 (note).** `settingLocks` on a disabled Cursor plugin runs in a throwaway scope, and
`cliOf` (`plugin.ts:236`) then leaves a `CursorCli` with a null version in `clis` that no dispose
removes. It is harmless (`enable` replaces it) and small. `GET /plugins` now calls `settingLocks`
for every plugin, so a hung one adds up to 5 s per plugin to the page load.

**n4 (note, polish).** The disabled switch is the plain off track at 45% opacity. In both themes it
reads as disabled only next to the reason line. The reason ("Off for now. …") uses the same muted
colour as the help text. That is legible (muted text pairs are asserted in `tokens.css`), but you
could set it in `--polvo-text` weight medium to separate it from the help.

### What I verified

- `pnpm turbo run build` (20/20, from cache), `pnpm typecheck` (37/37), `pnpm lint` (0 errors,
  315 warnings that were already there).
- Tests on scratch DB `polvo_rbf5` (`TEST_DATABASE_URL`, `POLVO_REQUIRE_TEST_DB=1`):
  kernel 218/218, plugin-cursor 231/231, db 114/114, api 300/300, web 761/761. No flakes. The DB was
  dropped afterwards.
- Migration 0011 applied by hand to a populated tenant schema (above).
- **UI, with `agent-browser` 0.43 (via `npx`, Chrome 157).** The web app ran in mock mode
  (`VITE_MOCK=1`, port 4411). I used the mock, not the real API: the real stack needs
  `apps/api/.env`, which I may not read, plus an owner set-up. A real Check continue also spends
  the owner's Cursor quota with a real `cursor-agent` (it is installed). The real API path is
  covered by `apps/api/test/space.test.ts` ("a locked toggle is sent off with the reason…").
  Observed at `/plugins/cursor`:
  1. Before a check: switch `checked=false, disabled`, with "Off for now. Not checked yet. Press
     Check continue to check this Cursor CLI." under the help.
  2. Check continue (mock) passed: "…Switch on Continue chats and save to use it…". The switch
     became enabled with no reload (StatusPanel refetch). I switched it on and saved ("Saved").
     A reload kept it on.
  3. Demo state "Working, but Try it fails", then Check continue: "Continue chats stays off". The
     switch went back to off and disabled with the reason, with no reload.
  4. Light and dark (forced through `polvo.theme`): the disabled switch shows no hover change
     (`:hover:not(:disabled)`). The on and hover states keep contrast (ink fill or
     `--polvo-solid-hover`, thumb visible). The reason text is legible in both themes.
  - Screenshots (session scratchpad, not committed):
    `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/01-locked-light.png`,
    `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/02-locked-dark-hover.png`,
    `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/03-on-dark-hover.png`,
    `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/04-relocked-after-fail-dark.png`,
    `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/05-on-light-hover.png`.
- **Not checked:** the real API and the real plugin in a browser, and a real Check continue against
  `cursor-agent`. No person has looked at these screens; a person should look at
  `/plugins/cursor` on the homelab after deploy. Not checked on mobile width.

## Review b-fix3

Branch `feat/cursor-continuity` at `79f8949`. Reviewed: `git diff b67e755 79f8949^ -- packages`
(`b5c14bc` kernel `RunRequest.stateDir`, `115d504` engine `ensureHarnessState`, `bcbeb9c` Cursor
chat store under `<stateDir>/cursor/<sha16>` with its denies, fallback and the O_EXCL
`cli-config.json`, `2238ba7` wording). No real `cursor-agent` was run and nothing was looked at
in a browser.

### Verdict

**PASS WITH FIXES.** The live-b failure is fixed for users mode. I checked that with real uids
on Linux (see below): the host makes every level, the run user writes its chats, the host
prepares the next run over files the CLI left, and a second space cannot get in. Claude runs
cannot be broken by the new folder: a failure only drops `stateDir`. Deploying to the homelab
for the live check is fine. **M1 must be fixed before the branch merges.** Deleting a space
leaves its Cursor chats on disk. m1 to m4 are small.

### Homelab checks

I ran the built `ensureHarnessState` (engine dist) and `writeRunFilesKeeping` (cursor dist) in
`agentos/workspace` (Debian 12, node 26). The run used the homelab's identities and limits:
- Host: `polvo` uid 1100. It is in groups `polvo-agent-01` and `polvo-agent-02`. It holds only
  `CAP_CHOWN` (CapEff `0x1`), as in `polvo-api.service`, with `UMask=0007`.
- Run user: `setpriv --reuid/--regid <pool uid> --clear-groups`, as `privilegedCommand` does,
  with umask 0007.
- Space HOME: `agent-home/<hex>`, owned by the run user, mode 0700.

The script is in the session scratchpad and is not committed.

| Question | Result |
| --- | --- |
| Can the host chown to the space gid and set setgid? | **Yes.** The service has `CAP_CHOWN` (`deploy/homelab/systemd/polvo-api.service`), and `polvo` is in every pool group, so chmod keeps `S_ISGID`. Observed: `harness-state` `drwx--x--x polvo:polvo`, `<hex>` and `cursor/` `drwxr-s--- polvo:polvo-agent-01`, `<sha16>` `drwxrws---`, `cli-config.json` `-rw-r----- polvo:polvo-agent-01`. `runDir` (`runner.ts:1157-1160`) gets its group the same way. One difference: that chown swallows errors, while this one fails into the fallback. I also tested a pool group the running process is not in yet (the pool grew and the unit was not restarted). The chown still works through CAP_CHOWN, and chmod silently drops the setgid bit. Nothing breaks: the run user's egid is already the space gid, so the files it creates get that group anyway. |
| UMask 0007 vs the 0711 root | Handled. `mkdir` gives 0710, and the chmod after it makes 0711 (`harness-state.ts:31`). That chmod only runs when this call made the folder. See m2. |
| Can the run user traverse the parents and write `<sha16>`? | **Yes.** As `polvo-agent-01`, a script did what the CLI does: read `cli-config.json`, write a temp file and `mv -f` it over the host's file, make `chats/<md5>/<id>/store.db` (0600), `projects/` and `statsig-cache.json`. It could not create anything in `cursor/` or `<hex>/` (EACCES), and could not list `harness-state/`. `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` are both `<sha16>` (`harness.ts:461-462`). In the 2025.09.12 bundle, every path is built from those two variables (`cli-config.json`, `projects/`). I found nothing that writes to their parent. **2026.11.10 is not verified.** A lock or temp file next to the config dir would fail as EACCES at CLI start. That run would be a hard failure, not the fallback. The live check must cover it. |
| CLI renames over the host's 0640 `cli-config.json` | **Works.** The folder is 2770 with no sticky bit, so the run user may replace the host's file. On the next run (a resume), the host removed the file the run user now owned and made a new one with O_EXCL: `polvo:polvo-agent-01 0640`. |
| A symlink left as `cli-config.json` | **Safe.** The run user swapped in a link to a host-only 0600 file. The next run removed the link and made a new file, and the target kept its mode, owner and contents. |
| A folder left as `cli-config.json` that the host cannot empty (0700) | A new chat falls back: the run goes on in `runs/<id>/cursor-config`, with `resumable: false`, a notice and a warning. A resume throws `ChatStoreError`, and the engine then starts fresh. Only the run user can cause this, and it only blocks its own space. Accepted. |
| Does the host need to read the chats? | **No.** No host code reads `<sha16>` contents. With the homelab's UMask the CLI's files are 0660 in the space group anyway. A 0600 `store.db` was readable by its own run user on the resume. |
| Isolation | `polvo-agent-02` gets EACCES on `ls harness-state/hex01` and on reading `store.db`. Untrusted slot users (`polvo-untrusted-NN`, own gid, `polvo` in none of their groups) cannot enter either. Cursor never runs untrusted (`capabilities.untrusted: false`). The engine gives an untrusted run no `stateDir` (`runner.ts:1163`). The Cursor deny now covers all of `stateDir` (`permissions.ts:273`). Note: an untrusted **Claude** run runs as the space uid, so the OS lets it read the store. Only Claude's untrusted profile keeps it out (file tools only, scoped to the workdir). That is the same position as the space HOME already has, so it is not a regression. |
| Claude runs | Fail-safe. I tested the case where `harness-state` cannot be made (data dir 0511): `ensureHarnessState` throws EACCES, and the runner turns that into a warning and leaves `stateDir` out (`runner.ts:1163-1171`). Claude never reads `stateDir`. The Cursor run that follows falls back to the old HOME location, gets EACCES, and runs a chat that is not kept, with a notice. |
| Check continue | It runs as the host in temp folders, so it does not test folder rights. The doc comment says so plainly (`resume-check.ts:150-158`). A real run that cannot keep its chat now says so and runs anyway, so a pass no longer hides a failure that stops runs. Its one gap is covered under the 2026 caveat above: a CLI that writes above the config dir. See m3 for the wording. |

### Findings

**M1 (major, data deletion). Deleting a space leaves its Cursor chats on disk.**
`apps/api/src/purge.ts:31`: `PER_SPACE_ROOTS` lists `repos, checkouts, scratch, memory, agent-home, policy, pages/spaces`. It does not list `harness-state`. Deleting a space, or the account, therefore leaves `harness-state/<hex>/cursor/*/chats/**`. Those are whole transcripts, including file contents and command output. `docs/deleting-data.md:27-36` promises the space's folders go. Before this change the chats were under `agent-home/<hex>`, which purge removes, so this is a regression. Fix:
1. Add `"harness-state"` to `PER_SPACE_ROOTS`, and to the layout comment at `purge.ts:6-16`.
2. Add a row to `docs/deleting-data.md`: `harness-state/<hex>/` — what harnesses keep across runs (Cursor's chats).
3. Extend the purge test that checks the per-space folders.

Removing the folder as `polvo` works under the homelab UMask: the folders are host-owned or 2770 in a group `polvo` is in. If a CLI makes a 0700 folder, it is reported as a leftover, the same as `agent-home` today.

**m1 (minor, docs). `packages/plugins/cursor/README.md` still names the old store.** Three places are out of date:
- `:96` gives the config dir as `<space HOME>/.polvo/cursor/<sha16>`.
- `:103` says the denied chat store is `<HOME>/.polvo/cursor`.
- `:139` says Check continue uses `<HOME>/.polvo/cursor/...` "under a throwaway HOME".

Change them to `<stateDir>/cursor/<sha256(workdir)[:16]>`, the space's `harness-state/<hex>` folder. Say that all of `stateDir` is denied, and that without a `stateDir` or in users mode a new chat is not kept (with a notice) and a resume starts fresh. This could also be left to Rosetta in Document, but it must not ship as is.

**m2 (minor, robustness). The 0711 on the root is only set by the call that made it.**
`packages/engine/src/runs/harness-state.ts:31`. Under `UMask=0007`, `mkdir` gives 0710. If the process dies between `mkdir` and `chmod`, or someone makes `harness-state/` by hand, the root stays 0710. After that, every run user is refused at `harness-state/`. The host still prepares everything fine, so there is no fallback: cursor-agent fails at start, every run, until someone runs chmod. Fix: always `chmod(root, 0o711)` after the `made()` call (the host owns the root). Or add `harness-state` to `deploy.sh install`'s `ensure_dir ... polvo:polvo 0711` loop (`deploy/homelab/deploy.sh:406`), next to the other roots.

**m3 (minor, wording). The Check continue pass message claims more than the check shows.**
`resume-check.ts:110`, "Cursor continued a chat and remembered the first prompt.", is true for polvo's own user. Suggested: "Cursor continued a chat and remembered the first prompt. This ran as polvo's own user; a run that cannot keep its chat says so and starts a fresh one." Not gating it is right: the plugin action knows no run user.

**m4 (minor, test gap). The runner's fallback has no test.** `runner.ts:1163-1171` turns a failed `ensureHarnessState` into "no `stateDir`". The Docker run shows the throw, and the catch is plain, but no engine test covers it. Add one in `harness-state.test.ts` or `sessions.test.ts`: a data dir where `harness-state` cannot be made, the run still starts, `req.stateDir` is undefined, and one warning is logged.

**n1 (note).** The notice and the warning include the absolute server path and the errno (`files.ts:254`). Only the owner sees them, and it helps them fix the problem. Fine.

**n2 (note, existed before).** Chats are keyed by checkout and never removed with their session, only with the space (once M1 is fixed). The README's "the host should remove it with the session" (`:96`) is still unbuilt. This was true before b-fix3.

### What I ran

| Command | Result |
| --- | --- |
| `pnpm install --offline --frozen-lockfile`; `pnpm turbo run build` | 20/20 ok |
| `pnpm typecheck` | 37/37 ok |
| `pnpm lint` | 0 errors, 310 warnings (none new in the changed files) |
| `pnpm --filter @polvo/plugin-cursor test` | 12 files, 223 passed |
| `pnpm --filter @polvo/kernel test` | 9 files, 211 passed |
| `pnpm --filter @polvo/plugin-claude test` | 7 files, 111 passed |
| `pnpm --filter @polvo/engine test` (`TEST_DATABASE_URL=…/polvo_rbf3`, `POLVO_REQUIRE_TEST_DB=1`) | 59 files, 530 passed, 1 skipped |
| `pnpm --filter @polvo/api test` (same DB) | 41 files, 298 passed |
| Docker two-uid reproduction (above) | all cases as described |

Scratch DB `polvo_rbf3` dropped afterwards.

## Re-check M5/M6

Branch `feat/cursor-continuity` at `5b20de7`. Fixes: `66ea9bf`, `9fa89e0`, `fc5aef2`, `4d0243f`
(`git diff 4c9c5fe 5b20de7^ -- packages/plugins/cursor`). Only M5 and M6 were re-checked. No real
`cursor-agent` was run.

**Verdict: PASS WITH FIXES.** M5 and M6 are fixed. Every denied root now gets `/*`, `/**`, `/.*`,
`/**/.*`, `/.*/**` and `/**/.*/**` (plus the bare `Read(<dir>)`), via `TREE_TAILS`,
`readWriteTree` and `writeTree` (`permissions.ts:210-229`, used at `:267-272`). The two fixes
below are minor and do not block. Neither touches the security result.

| Check | Result |
| --- | --- |
| (1) Test matcher vs real minimatch 3.1.5 | **Close, not exact.** I compared it against `node_modules/.pnpm/minimatch@3.1.5` on 232 globs from the generated rules and 156 paths (36 192 pairs). The `minimatch` style differs on 15 pairs: real `X/**/.*` matches `X/.x` (with `dot: true`, `**/` can match no folder), but the test regex needs at least one folder. That makes the test stricter, never more lenient. The `minimatch without dot` style differs on 39 pairs, all of one kind: the test lets a trailing `/**` match no folder (`X/**` matches `X`), and real 3.1.5 does not. That makes the test more lenient. I re-ran every path in the test lists through real minimatch, both with and without `dot`, for edit and read runs. Every Read and Write assertion still holds, so the passing tests are not an artefact of the matcher. The 2025 regex style matches the reading described in the code comments. That reading was taken from the bundle and not seen in a run. |
| (2) Over-blocking | **None found.** Real minimatch, both modes: no Read deny matches paths in the checkout (`src/deep/a.ts`, `.polvo/memory/...`, `.github/...`) or the skills dir under the runDir. Workdirs are `$POLVO_DATA_DIR/checkouts/<hex>` and the space HOME is `agent-home/<hex>`. In development the data dir is `~/.polvo-dev`. None of these is under a `SENSITIVE_HOME` root or `.polvo/cursor`. The edge case: an owner's own folder used as a workspace under `~/.config` or `~/.claude` would be unreadable, but the 2025 reading of the old `/*` rules already blocked that. `Write(<configDir>/**)` only limits the agent's Write tool. The CLI writes its own config and chats itself, and the old `Write(<configDir>/*)` already covered every depth under the 2025 reading. The resume harness tests pass (198/198), but they use a stand-in CLI that does not enforce rules. So nothing has shown that a real 2026.x CLI exempts its own writes. That is the same open item as before, for the homelab resume check. |
| (3) Rule count | Edit run: 467 deny and 9 allow, 16.6 KB of permissions JSON. Read run: 469 deny. Each root grew from 3 rules to 13. That is not a size problem. The cost is a glob test per rule on each tool call, which is negligible. Note only. |
| (4) README | **Mostly accurate. One fix.** `README.md:103` gives the remaining gap under minimatch without `dot` as `<dir>/.a/.b/x`. The real gap, from 3.1.5, is any path with **two or more dot names below the root, at any depth**: `<dir>/a/.b/.c/d` and `<dir>/.a/b/.c/d` also get through. The doc comment on `TREE_TAILS` (`permissions.ts:216`) says the same as the README. |
| (5) Residual acceptable? | **Yes.** It only applies under minimatch without `dot`, which is unconfirmed for any CLI version. Chat paths (`<sha16>/chats/<md5>/<id>/store.db`) have no dot names, so they are covered in all three readings. Known credential files (`gh/hosts.yml`, `.claude/.credentials.json`, `gcloud/...`, `aws/sso/cache`) have at most one dot name below the root. Resume is off by default, so the chat store stays empty unless the owner turns it on. |

**Fixes (minor):**
- m6. `README.md:103` and `permissions.ts:216`: describe the gap as "a path with two dot
  names below the folder (`<dir>/.a/.b/x`, `<dir>/a/.b/.c/d`)".
- m7. `test/permissions-depth.test.ts`: the no-dot matcher lets a trailing `**` match no folder,
  so it is more lenient than minimatch 3.1.5. Fix the `**` loop: when it is the last pattern
  segment, it must match at least one folder. Better: test against real `minimatch` (already in
  the pnpm store, 3.1.5 and 10.2.6) as a devDependency, with `{ dot: true }` and `{}`, and drop the
  hand-written matchers.

**Note (existing before these fixes, no action for this verdict):** n7. `.claude.json`, `.netrc`
and `.npmrc` are files, but they only get `Write(<p>/*...)`, and there is no bare `Write(<p>)`.
Writing them is still refused, because a write outside the cwd needs approval and print mode
answers no. An `extraDirs` entry equal to HOME would get a `Write(<home>/**)` allow, and the
`extraDirRules` `.*` denies cover these files then. Adding a bare `Write(<dir>)` in
`readWriteTree` would close this for good.

**Ran:** `pnpm install --offline`; `turbo run build --filter @polvo/plugin-cursor...` (ok);
`pnpm --filter @polvo/plugin-cursor typecheck` (ok); `pnpm --filter @polvo/plugin-cursor test`
(11 files, 198 passed); `eslint packages/plugins/cursor` (0 errors, 14 warnings, none in the
changed files). I also ran two scratch scripts that compare the generated rules against real
minimatch 3.1.5. They are not committed.

## Re-review of the B fixes

Branch `feat/cursor-continuity` at `3de466f`. Its tree under `packages/` is the same as at
`4bddf0d`; the two differ only in `.claude/` and `.ministack/` files. Fixes reviewed:
`edbf5ff..471159b`, the nine commits of "Merge B fixes from review". No real `cursor-agent` was
run and nothing was looked at in a browser.

### Verdict

**FAIL (changes required), on one item.** M1, M2, M3, M4, m1, m3, m4 and m5 are fixed and
tested. I found no regression in the Claude resume, fork or ask paths. M5 is only half fixed: the
new deny rules end in `/*`, and the chats sit four folders below the store. Under the minimatch
reading of Cursor's globs, `/*` does not reach them. This file's own `extraDirRules` assumes that
reading is possible on 2026.x, and 2026.11.10 (the homelab) is where the resume check will
actually run. So the security hole M5 described is still open where the feature will be used.
The fix is two rules and a test.

### Per item

| Item | Status | Evidence |
| --- | --- | --- |
| M1 stale id after resume off | **Fixed** | `runner.ts:1484-1488`: a run that is not untrusted, on a harness with `capabilities.resume` false and a stored id, calls `forgetConversation` before `requestOf()`. The run starts with the record and the DB id becomes null. Only Cursor has `resume` false today (Claude has `true`), so no other harness is affected. Test "forgets a chat that resume was off for…": resume on, then off for the PELICAN turn, then on again; the run after starts with `start`, and its record holds PELICAN. |
| M2 resume lands in another chat | **Fixed** | `stream.ts:289-297` sets `chatMismatch` and emits a fatal `CHAT_MISMATCH`. `mapCursorMessage` drops every line after it (`:321`), and `flushStream` adds nothing. `harness.ts:446-474` cancels the child inside `map`. The kernel calls `onLine` asynchronously, so `stopChild` is always set by then, and `proc.wasCancelled()` prevents a second "exited without a result" fatal (`kernel/src/harness/run.ts:96`). The first event is `conversation` with the id that was asked for, so the session does not change. The engine sees a resumed run with no output and no ok result, so it retries fresh, with the instructions and the record. Tests: stream "fatal, and nothing after it is mapped", harness "a resume that lands in another chat is fatal and stopped", engine "starts over when the resume lands in another chat". |
| M3 token bound | **Fixed** | `CHAT_INPUT_TOKENS_BOUND` is gone from `runner.ts`, `runs/index.ts` and `threads/service.ts`. `chatBoundReached` uses `CHAT_RUNS_BOUND` only. Test "does not compact a run with many turns": 40 turns and 2M input tokens reported, and the next run still resumes in the same segment. |
| M4 failed retry deletes the chat | **Fixed** | `runner.ts:1543-1573`: the id is cleared in memory only, and `holdConversation` stops the `conversation` handler (`:1687`) from writing it to the DB. After the fresh attempt: no output and no ok result restores the old id; output with an id calls `storeConversation`; output without an id forgets the chat. An owner stop between the two attempts (`ended`) also restores the old id. The fake harness always reports a new id at `start`, so "starts over at most once" covers the hold path: the fresh attempt reports an id and then fails silently, the old id is kept, and the next run resumes it. Claude: `askSession` (forks and writeups) does not use this path. Claude's `start` reports its id before any output, so a successful retry now stores the id once, when the attempt ends, rather than during the stream. If polvo crashes during the attempt, the old id stays, which fails safe. |
| m1 cost of both attempts | **Fixed** | `afterAttempt` (`runner.ts:376-393`) adds the first attempt's final snapshot to a fresh estimator, and the prompt, instructions and skills are seeded again. Test "a run that starts over costs both attempts": 50 000 + 20 000, and 70 000 is stored. |
| m3 action past 30 s | **Fixed** | `resume-check.ts`: the probe now runs inside the `mine` promise, and the wait is `waitMs - (now - pressed)`. Test: with a 300 ms probe and a 400 ms wait, the button answers in under 600 ms. |
| m4 replayed result | **Fixed** | The check itself sets `untold` once, before any press can see the result. `tell` deletes the entry only if it holds that same result. A failed probe is not queued. Test "a press that told a result clears it": three presses, one check run, and the third press runs a new check. |
| m5 README | **Fixed** | `README.md:111` (a mismatch is fatal; a stale id is forgotten), `:125` (the fresh retry, the old chat kept after two failures, the 12-run bound), `:138` (25 s counted from the press). One sentence is now wrong: `:103` says reads of `<HOME>/.polvo/cursor` are denied. See M5. |
| M5 chat store readable | **Not fixed (must fix)** | See below. |

### Must fix

**M5 (security, reopened). The chat-store deny does not cover the chats on 2026.x.**
`packages/plugins/cursor/src/permissions.ts:254-258`.
The rules added are `Read(<home>/.polvo/cursor)`, `Read(<home>/.polvo/cursor/*)` and
`Write(<home>/.polvo/cursor/*)`. A chat is kept at
`<home>/.polvo/cursor/<sha16>/chats/<md5 of cwd>/<id>/store.db` (`configDirFor`; README,
"Session id"), four folders below the store.
- 2025.09.12 (each `*` becomes `.*` over the whole path): `/*` matches, so the chats are covered.
- A minimatch-style glob: `*` stops at `/`, so they are not. `extraDirRules`
  (`permissions.ts:186-205`) and the README (`:105`) treat this reading as possible on 2026.x;
  it is why extra folders get `Write(<dir>/**)`. Probe with `minimatch` 3.1.5 on
  `/srv/polvo/homes/sp/.polvo/cursor/aaaa/chats/0123/11111111/store.db`: the bare folder
  gives false, `/*` gives false, `/**` gives true.

So on a CLI that globs like minimatch, any Cursor run in the space can still read every other
session's transcripts. That is the original M5, unchanged, on the CLI version the check is meant
for.

*Fix:* for each home, add `Read(<store>/**)` and `Write(<store>/**)` and keep the three current
rules. Under the regex reading `**` becomes `.*.*`, which still matches. Extend the test "no run
reads or writes the space's stored chats" to assert the `/**` rules. Better: add a small matcher
test that checks a nested chat path is matched by some deny under both readings (minimatch, and
`*` to `.*`). Correct `README.md:103` once that holds.

### Should fix with M5 (security; pre-existing, not introduced by B)

**M6. The credential-folder denies have the same depth gap.** `permissions.ts:246-252`.
`SENSITIVE_HOME` is denied as `Read(<h>/<p>)`, `Read(<h>/<p>/*)` and `Write(<h>/<p>/*)`. Under a
minimatch CLI none of these nested paths is denied: `~/.config/gh/hosts.yml` (a GitHub token),
`~/.config/gcloud/…`, `~/.aws/sso/cache/…`, `~/.claude/projects/…` and `~/.cursor/chats/…`. The
same applies to `Write(<runDir>/*)` and `Write(<configDir>/*)`. This gap predates part B, but it
is the same pattern on neighbouring lines. Add `/**` there in the same commit.

### Notes (no action needed for the verdict)

- n5. A mismatched resume leaves the CLI's new, empty chat in the persistent config dir. That is
  harmless, but it adds to the original M5 point that chats are kept forever: nothing removes
  them when a session or checkout goes.
- n6. Lint: 0 errors, 309 warnings (307 before). The two new ones are `no-unsafe-assignment` on
  `expect.stringMatching` in `packages/plugins/cursor/test/resume-check.test.ts:366-367`, a
  pattern the test files already use.
- n2 from the first review still applies. M1's guard reads `capabilities.resume` (`:1487`), and
  `buildRequest` reads it again (`:1222`). A flip between the two reads is possible but harmless:
  at worst, one run starts fresh with an id that has already been forgotten.

### What I ran

Scratch DB `polvo_rbfix` on `127.0.0.1:5440` with `POLVO_REQUIRE_TEST_DB=1`, dropped afterwards.

| Command | Result |
| --- | --- |
| `pnpm turbo run build` | 20/20 ok |
| `pnpm typecheck` | 37/37 ok |
| `pnpm lint` | 0 errors, 309 warnings (n6) |
| `pnpm --filter @polvo/plugin-cursor test` | 178/178 (10 files) |
| `pnpm --filter @polvo/engine test` | 527 passed, 1 skipped (58 files); no flakes this run |
| `vitest run test/runs/resume-fallback.test.ts` (engine, alone) | 13/13 |
| `pnpm --filter @polvo/api test` | 298/298 (41 files) |
| `pnpm --filter @polvo/kernel test` | 210/210 |

The glob probe used `minimatch` 3.1.5 from `node_modules` and a regex that turns `*` into `.*`;
no file was written. Not run: a real `cursor-agent`; a check of which glob semantics 2026.11.10
actually uses (one deny run on the homelab would settle it); anything in a browser.

### Path back to green

1. M5: add `/**` Read and Write denies for `<home>/.polvo/cursor`, test them against a nested
   chat path, and correct README `:103`.
2. M6: add the same `/**` rules for `SENSITIVE_HOME`, the runDir and the config dir.
3. Nebula then re-checks only `permissions.ts`, its test and the README line.

---

## First review

Branch reviewed: `feat/cursor-continuity` at `0416297`. B1: `27471a5`, `d85f3b6`, `da65642`.
B2: `a1f2ad1`, `d1102e0`. Also checked against part A's nonce fix `1ddf1a9`. No real
`cursor-agent` was run and nothing was looked at in a browser.

## Verdict

**FAIL (changes required).** The opt-in gate itself is sound: resume is off by default, only a
passed check on the CLI version read now switches it on, and a restart forgets the check. But
once resume is on, three paths quietly drop the conversation: a stale chat id is resumed after
resume was off for a while (M1), a resume that lands in a new chat runs with no instructions and
no record, every time (M2), and a transient failure on a resumed run deletes the chat for good
(M4). The token bound measures billed input, not chat size, so coding runs compact after almost
every message (M3). Every Cursor run can also read every other session's stored chats (M5,
security). All five fixes are local. Path back to green is at the end.

## Acceptance check

| # | Criterion | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Off by default; a stale, failed or other-version check cannot switch it on; a CLI update turns it off; check kept in memory only | **Met** (see m6, n3) | `effectiveResume` (`resume-check.ts:33-44`) needs `setting === true`, `passed`, a non-null `cliVersion` equal to `cli.version`. A failed check overwrites the record (`:272`). `records` is a `Map` in plugin memory (`:236`), so after a restart there is no record and resume is off. `enable` starts a new `cli` with `version: null` (`plugin.ts:280`), so resume is off until the version is read. The `CursorCli` record is shared, so a probe that reads a new version turns it off at once (getter, `plugin.ts:253-257`; `harness.ts:142`). Tests: `resume-check.test.ts` "when runs continue a chat", "the Check continue button". Window: a CLI update applies only once a probe reads the new version (n3). |
| 2 | The check proves resume (nonce, same config-dir scheme, same chat id, nonce in the answer); throwaway HOME removed; no secret leaks; 25 s vs 30 s | **Partly met** | Nonce `polvo`+8 hex, used only in prompt 1 (`:104,153`); prompt 2 is `--resume <id>` through the real harness (`harness.resume`) with `features.resume: true`, so `configDirFor(req, true)` = `<root>/home/.polvo/cursor/<sha256(workdir)[:16]>`, the same scheme as real runs. The judge needs the same id, no other id and no mismatch notice, and the nonce in the answer (`:84-102`). `rm(root)` in `finally`, `withProbeEnv` removes its HOME. The key goes only into the env inside `ctx.secrets.use`; only `{ok, message}` leaves; the messages hold no key (stderr is redacted by `noResultDetail`). Gaps: HOME is the same for both prompts, so the check does not show that the chat is kept in `CURSOR_CONFIG_DIR`/`CURSOR_DATA_DIR` (m6). The action can go past 30 s (m3). An overlapping press can replay an old result (m4). The binary checked can differ from the one probed (m7). The nonce frame tags (`1ddf1a9`) do not matter here: the check sends no instructions and no skills, so `composePrompt` sends the bare prompt, and the per-run tags do not touch `--resume`. |
| 3 | Fresh-retry rule | **Partly met** | `freshRetryAllowed` (`runner.ts:1600-1609`): resumed, not ending (owner stop, budget, cap, timeout and idle all set `a.ending`), no ok result, no output, not untrusted. `RunLog.hasOutput` turns true on `text.delta` or `tool.started`. The MCP proxy appends `tool.started` to the same `a.log` (`tools/proxy.ts:171,245`), so app tool calls count. The held-back fatal is appended when there is no retry (`:1536`). The first attempt's egress grant and model-proxy token are revoked (`closeNetwork()` `:1523`), and `a.revoke` calls the reassigned `closeNetwork`, so the second grant is revoked in `finalize`. Finalize runs only after `execute` returns, so nothing leaks. The run's MCP scope token (`issued.token`) is reused on purpose; the first child has exited. Not met: the first attempt's cost is lost when the harness reports a total (m1). The forget happens before the retry succeeds (M4). |
| 4 | Chat bound only for `contextUsage:false` + resume on; reuses compaction | **Met, with M3 and m2** | `chatBoundReached` (`runner.ts:1623-1631`) checks `contextUsage`, `resume`, untrusted and a stored id. `beforeRunEnds` treats `chatBound` as nearly full (`threads/service.ts:762-768`). The new segment is a new session, so the count starts again. The token bound is wrong (M3). The session-wide count (known) and the thread-less case are in m2. |
| 5 | Known gap: resume returns a different chat id | **Not met, worse than stated** | See M2. |
| 6 | Config-dir scheme vs HOME (homelab §4) | **Holds today, not proved** | Real runs and the check both use `configDirFor(req, true)` from `req.home`. `mcp.json` is not used by B1 (`tools: false`; `files.ts` writes none). B1 relies on `CURSOR_CONFIG_DIR` only for `cli-config.json`, which §4 confirms, and for chats, which nobody has verified on 2026.11.10. Today the run's HOME stays the same across runs (space HOME, or the developer's real HOME in dev), so resume works wherever the chats are kept. But in dev that may mean chats land in the developer's real `~/.cursor`, and part C's per-run HOME would break resume without the check noticing (m6). |
| 7 | build / lint / typecheck / test | See "What I ran" | |

## Findings

### Major

**M1. A stale chat id is resumed after a period with resume off, and the turns in between are
lost.** `runner.ts:1205-1212` (buildRequest) with `harness.ts:437`.
While resume is off (after every polvo restart until the check is run again, after a CLI update,
or briefly after a settings save), runs start fresh and carry the record. That is right, but
`session.conversationId` keeps the old id: Cursor does not report the fresh chat's id, and the
engine never clears the stored one. When resume comes back on, the next run resumes the **old**
chat, which ends before the restart. `conversationId` is not null, so neither the instructions
(`prompt.ts:29`) nor the record (`runner.ts:1209`) are sent. The agent silently misses every
turn made while resume was off. Polvo restarts on every deploy, so this path is common.
Proof: probe P1b (below) reproduced it on the engine. *Fix:* when a non-untrusted run starts fresh because
`capabilities.resume` is false but the session has an id, clear it (`forgetConversation(a)`)
before the run. Add a test: resume on, then off for one turn, then on again; the run after must
`start` with the record.

**M2. A resume that lands in a different chat runs with no instructions and no record, and so
does every later run.** `stream.ts:279-285`, `prompt.ts:29`, `runner.ts:1209`.
The gap is worse than "the session keeps the old id". The resumed run sent neither the standing
instructions nor the record, since both are skipped when `conversationId` is set. So the new
chat holds only the owner's latest message. The agent answers without its persona, rules,
workspace or memory guidance, and without any earlier turns, and it can act on that (edit
files). The notice the owner sees is a raw "cursor-agent reported chat X, expected Y". The next
run resumes the old id again and the same thing happens, until the bound's compaction, whose
summary is asked of the same broken resume.
*Fix (preferred):* treat a mismatch as "the resume failed before any output", so B2's fresh
retry takes over. In `mapSystem`, emit a **fatal** error with a `CHAT_MISMATCH` message instead
of a notice. In `spawnRun`, cancel the child as soon as that event is seen; init comes before
any assistant or tool line, so nothing has been said or done yet. The engine then starts over
fresh with instructions and record, and that attempt's new id is stored through the normal
`conversation` event. Emitting `conversation` with the new id alone is not enough: the session
would follow the new chat, but this run would still lack instructions and record. Add a harness
test (a fixture whose init carries another id: fatal, cancelled, no text) and an engine test
(fresh retry on a mismatch).

**M3. The token bound counts billed input, not chat size, so most coding runs compact
straight away.** `runner.ts:375-378,1629,1945`.
For Cursor, `inputTokens` comes from the engine estimator: the context size **summed over every
turn** (`estimate.ts`, `inputChars += running` per `turn`). Cursor emits a `turn` per model call
(`stream.ts:162-166`). A run with 20 tool turns at about 20k context already reaches 400k, so
`chatBoundReached` is true at the end of nearly every real coding run. The result is a summary
run plus a new segment after almost every message, which costs more, takes longer and defeats
resume. *Fix:* bound on the estimated chat size, not on billed input. For example, store each
run's end-of-run `running/CHARS_PER_TOKEN` as an estimated context, or record what the run added
(prompt, skills index, output and tool text), and sum that since the conversation began. Or drop
the token bound and keep only the runs bound until a measure exists. Add a test where one run has
many turns but a small context: no compaction.

**M4. A failed retry still deletes the chat: transient failures throw away the conversation
for good.** `runner.ts:1522`. The test "starts over at most once" asserts this.
`forgetConversation` runs before the fresh attempt. If the failure was not about the chat
(network down, a Cursor API outage, sign-in expired, a CLI crash at start), the fresh attempt
fails too, and the session has lost a working chat. It falls back to the record from then on.
This also applies to Claude (`resume: true`): an error result with no text before it qualifies.
*Fix:* do not clear the id up front. Pass `conversationId: null` to the retry request only. When
the fresh attempt reports its own `conversation`, that replaces the old id as it does today. If
the fresh attempt also fails before any output, keep (or restore) the old id. Update the test to
expect the old id kept after two failures.

**M5 (security). Every Cursor run in a space can read the stored chats of every other session
and agent in that space.** `permissions.ts:221-246`, `files.ts:54-58`.
With resume on, chats persist under `<space HOME>/.polvo/cursor/<hash>/`. These are full
transcripts, including file contents and command output the agent saw. `SENSITIVE_HOME` has no
`.polvo`, and `outsideDenies` cannot deny the data root (it holds the workdir). Proof: the deny
list from `dist/permissions.js` for HOME `/srv/polvo/homes/sp` has no `Read(...)` rule under
`.polvo`, only `Write(<own configDir>/*)`. Cursor never blocks a read unless a deny matches
(README), so agent B's run can read agent A's chats from a workspace B has no access to. Before
B these chats were per-run and deleted. *Fix:* deny `Read(<home>/.polvo/cursor)` and
`Read(<home>/.polvo/cursor/*)` for each home in `homes`. A deny rule limits the agent's tools,
not the CLI's own chat store; the existing `Write(configDir/*)` deny already works that way. Add
a permissions test. Also consider removing a session's config dir when its checkout or session
is removed; chats are kept forever today.

### Minor

**m1. The cost of both attempts is not added up.** `runner.ts:1526`. One estimator serves both
attempts. A harness that reports `cost`/`usage` with `mode: "total"` (Claude) has the first
attempt's total replaced by the second's. The meter does not let the spent amount go down, so
what is stored is the larger of the two, not their sum. Probe P2: attempt 1 reported 50 000
µUSD and attempt 2 reported 2 000, and the run stored 50 000 (should be 52 000). With the
engine estimate, the second attempt's turns restart at 1 and are not counted when the first
attempt had turns. Its prompt and skills are not seeded again. *Fix:* take a snapshot of attempt
1, use a fresh estimator for attempt 2, and meter the sum (`meter.setOwn(first + second)`).

**m2. The run count is session-wide, not per chat.** `runner.ts:375,1626-1630,1948`.
(a) Known: a long session that switches resume on compacts after its first resumed run. That
costs one extra summary run; acceptable on its own. (b) Not noted: for a session without a
thread, or a harness that compacts itself, the chat is forgotten but the session (and its count)
stays. Every run after the 12th then forgets its chat again, so resume is off for good in that
session (for example a Cursor helper session with no thread). *Fix:* count runs and tokens since
the current conversation began. Reset the count when `conversationId` changes, for example with
a `conversationRuns` column or by counting runs after the id was set.

**m3. The action can go past the kernel's 30 s.** `resume-check.ts:262,285`. The 25 s wait
starts after the probe. The probe runs `--version` and `status` with 15 s timeouts each, and
takes a few seconds at best. With a probe over 5 s the guard (`guard.ts:33`) times the action
out. The check goes on, and the next press tells its result, so it fails safe, but the owner sees
a timeout error. *Fix:* wait `max(1s, 25s - elapsed since the press)`.

**m4. An overlapping press can replay an old result.** `resume-check.ts:289-293`. Press 1 times
out and registers `pending.then(untold.set)`. Press 2 gets the result and deletes `untold`. If
press 1's callback runs after that delete, press 3 returns the old message instead of running a
new check. This is harmless to the gate (the record does not change), but the owner sees the
wrong thing. *Fix:* give each check an id and set `untold` only if that check's result has not
been told.

**m5. The README is out of date.** `README.md:125` says "The engine does not yet retry such a
message as a fresh chat"; B2 does. `:111` "a session never keeps an id a later resume could not
find" hides M1. For Rosetta, after the fixes.

**m6. The check does not prove where chats are kept.** `resume-check.ts:156-197`, `plugin.ts:332`.
Both prompts share one HOME (the `withProbeEnv` HOME, or the developer's real HOME in
development). If 2026.11.10 keeps chats under `$HOME/.cursor`, the way it reads `mcp.json` there
(§4), the check still passes. Today that is harmless because real runs keep the same HOME, but
in development chats would land in the developer's own `~/.cursor`, against the "stays out of
`~/.cursor`" claim (`harness.ts:335`). Part C's per-run HOME would also break resume without
the check catching it. *Fix:* give each prompt of the check its own throwaway HOME (same
`req.home`, so the same config dir) when the sign-in allows it (key, or a linked login). Then
the check proves the config-dir scheme. Also run `ls -R` on the config dir and HOME after a
signed-in run on the homelab, to find where 2026.11.10 writes chats and the tokens it exchanges
for an API key. If those tokens are kept in the config dir, the persistent dir now holds a
credential (see M5).

**m7. The check may run a different binary than the probe and real runs.** `plugin.ts:317`
resolves the binary with `host.searchPath` only. The probe and real runs try `env.PATH` first
(`harness.ts:299,392`). With two installs, the version recorded comes from one binary and the
check ran on the other. *Fix:* resolve the same way as runs, or have the probe return the path
it resolved.

### Notes

- n1. Resumed Cursor runs never get the instructions again (`prompt.ts:29`). The time (`now`),
  the tool list, guides and owner edits to the agent's instructions stay as they were at the
  chat's first run, until compaction (up to 12 runs). Accept or send a short refresh header.
- n2. `features.resume` is read three times per run (`run()` `:345`, `prepareWith` `:315`,
  `spawnRun` `:437`). A flip mid-run can report an id whose chat sat in a deleted runDir. B2's
  retry recovers. Better to read it once per run and pass it down.
- n3. After a CLI update, resume stays on until a probe (health, test prompt, check) reads the
  new version. That is bounded by the health interval; acceptable for an experimental feature,
  as long as it is said plainly.
- n4. Part A's nonce change: real resumed runs frame only the skills index and the owner message
  with this run's tags. Old tags in the chat history cannot be reused against the new nonce.
  Fine.

## What I ran

Run on macOS. Scratch database `polvo_rb` on `polvo-pg`; it was dropped afterwards, along with
`polvo_rb_api`, which no test needed.

| Command | Result |
| --- | --- |
| `pnpm turbo run build` | 20/20 ok |
| `pnpm lint` | 0 errors, 307 warnings (none new in B's files) |
| `pnpm typecheck` | 37/37 ok |
| `TEST_DATABASE_URL=…/polvo_rb POLVO_REQUIRE_TEST_DB=1 pnpm test` | 37/38 tasks ok. `@polvo/engine`: 1 failed out of 527: `orchestration/merge.test.ts` "conflicts go back to the child…" hit the 30 s timeout under load (a known flake). Rerun alone: 19/19 pass. Cursor plugin 174/174, api 298/298, kernel 210/210 |
| `vitest run test/runs/resume-fallback.test.ts` (alone) | 10/10 pass |

Probes: a throwaway test file, run and then deleted, not committed.

- **P1b** (supports M1): a fake harness that reports no chat id while resume is off, as Cursor
  does. Run 1 reports `chat-A`. Resume is switched off and "the hint is PELICAN" is sent: the run
  starts fresh with the record, and the session still holds `chat-A`. Resume is switched back on
  and "what was the hint?" is sent: the run resumes `chat-A`, and neither its instructions nor its
  prompt hold "PELICAN".
- **P2** (supports m1): the resumed attempt reports a total cost of 50 000 and exits with no
  result; the fresh attempt reports 2 000. The calls are `resume, start` and the stored run cost
  is 50 000.
- **Permissions**: `cursorPermissions` from `dist/permissions.js`, with HOME
  `/srv/polvo/homes/sp` and config dir `…/sp/.polvo/cursor/aaaa`. The only rule under `.polvo`
  is `Write(/srv/polvo/homes/sp/.polvo/cursor/aaaa/*)`; there is no Read deny (M5).

Not run: a real `cursor-agent`, a signed-in resume, or the users-isolation run user. Nothing
was looked at in a browser.

## Path back to green

1. M1: clear the stored id when a run starts fresh because resume is off; test the toggle.
2. M2: make a chat-id mismatch fatal, cancel the child, and let the fresh retry run; harness and
   engine tests.
3. M3: replace the billed-input bound with an estimated chat-size bound (or drop it); test many
   turns with a small context.
4. M4: forget the old id only when the fresh attempt succeeds; update "starts over at most once".
5. M5: deny reads of `<home>/.polvo/cursor`; permissions test.
6. The minors can follow; m1 and m2(b) are cheap and worth doing with M3 and M4. Then Nebula
   re-review B.
