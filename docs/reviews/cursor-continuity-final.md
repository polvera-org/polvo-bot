# Cursor continuity: final review before dev (Nebula)

## Re-check (final fixes, `58ac2b7..ed41d56`)

**Verdict: PASS.** M1, m1 and m2 are closed. Continue chats may be switched on as far as M1 goes.
The residuals below are notes, not blockers.

Commits: 6b79201 (M1), 21c8bd2 (m1), ed41d56 (m2).

### M1: closed

`writeConfigDir` (`packages/plugins/cursor/src/files.ts:297-301`) now calls `refuseConfigDirExec`
in the persistent branch. The call comes after `shareWithRun` and before `cli-config.json` is
written, and it is outside the `ChatStoreError` wrap. So a planted file refuses the run. A new
chat does not fall back to a fresh config dir, and a resume is not started over.

The check looks for the same `HOME_EXEC_FILES` (`mcp.json`, `hooks.json`) with `lstat`. A symlink
counts, a dangling one too. Any answer other than ENOENT/ENOTDIR fails closed.

- **Can the host always check as itself?** Yes. `lstat` on a name needs search (x) on each folder
  in the path, not read access to the file:
  - `harness-state` is host-owned and 0711;
  - `<hex>` and `cursor/` are host-owned and 2750;
  - `<sha16>` is host-owned and 2770, chowned and chmodded by the host just before the check.

  The run user's umask on the files it plants does not matter. The run user cannot chmod or
  replace `<sha16>`, because it is the host's and its parent `cursor/` does not let the group
  write. It cannot pre-create `<sha16>` for the same reason. In dev (no `runAs`) host and run are
  the same uid, so there is no boundary to check.
- **Can the run user pass the check while the CLI still reads a planted file?**
  - **Other names:** only the two known exec files are checked. Rules, commands and
    `mcp-approvals.json` are prompts or approvals and start no program, and `cli-config.json` is
    removed and made new with `O_EXCL`. If a future CLI reads another exec-bearing name from its
    config dir, this list must grow. This is the same open-ended exposure as the HOME guard, and
    the README says so.
  - **TOCTOU:** the check runs once, at prepare. Another run on the same checkout uses the same
    `<sha16>`; for example a delegated child with `shareParentWorkdir` running beside its parent.
    That run's shell could plant `mcp.json` in the window between this run's check and the CLI
    reading the file at start. The current run's own processes could also plant one mid-run, if
    the CLI re-reads it.

    Both cases need code already running as the space uid, and 2026.11.10 does not read
    `<config dir>/mcp.json` (architecture C §4). The next run's check catches a leftover file.
    This is the same class as C N1 (HOME), so it is noted as a residual: **N4**.
- Tests: `repo-permissions.test.ts` covers a planted file (named, left in place, no spawn,
  `retry: false`), a refused resume, a symlink, a dangling symlink, a clean folder that runs, and
  `runAs` via `setpriv`. `resume-check.test.ts` covers Check continue failing on a plant by the
  second prompt. The README has a matching line.

### m1: closed

`HarnessEvent` `error` gains `retry?: false`, and the schema is a strictObject with
`z.literal(false).optional()`. The engine parses events through `harnessEventSchema`, so the flag
reaches the runner. In the runner, `a.refused` gates `freshRetryAllowed` and the error is logged
as it is, with no held fatal and no "could not continue" notice.

The flag never suppresses a legitimate retry:

- A Cursor `ChatStoreError` passes `{}`, so the fresh retry stays. `chat-store.test.ts:201` still
  passes. Its `objectContaining` does not assert that `retry` is absent; adding that would make
  the test stricter (nit).
- A resume of a chat the CLI no longer has fails at runtime, in the CLI's own output, not in
  `failedHandle`. It carries no flag and still retries. The engine tests "starts over once…" and
  "…reports a failure with nothing said" pass.
- "cannot resume: no conversation id", "resume not verified" (thrown) and a sign-in read failure
  carry no flag and keep their old behaviour. On a sign-in failure the notice still names the chat
  wrongly, but that path existed before this change (nit, not in scope).
- **Claude:** two prepare paths now pass `retry: false`: `API_KEY_NOT_SUBSCRIPTION` (a fresh run
  is refused the same way) and a failed `prepareWith`. That function only does `mkdir` and
  `writeRunFiles` and has no resume-specific step, because the session is resumed by the CLI.
  Neither path could succeed on a fresh retry. Safe.
- New engine test "never starts over after a refusal…" passes. It checks: no second attempt, no
  notice, the error shown once, the stored chat id kept.

### m2: closed

The select `SettingsField` gains `default?: string`, in the type and the zod schema. Billing sets
`default: "metered"`, which matches `billingFromSettings` with no choice. `SchemaForm` offers
"Not set" only when a field is neither required nor has a default. `formState` already fills the
default into the initial values.

Other select fields: Cursor `defaultModel`, research `thoroughness` and Slack `defaultAgent`. None
of them declares a default, so all three keep "Not set", where it is meaningful (Cursor's own
pick, the plugin's standard, no agent). Billing is the only select with a default. A space with
billing never chosen now saves `"metered"` explicitly on its next save, which behaves the same.
The web test checks that the options are exactly Pay per use and Subscription.

### N4: note. The kept config dir check runs once, at prepare

This is the TOCTOU described under M1. It is fine while the CLI ignores `<config dir>/mcp.json`.
If a CLI update starts reading it, the narrower fix is to have the host remove the two names
right before spawn, or to check again after spawn. Rosetta should carry N4 with C N1 into
`docs/security.md`.

### What I verified (re-check)

| Check | Result |
| --- | --- |
| `git reset --hard feat/cursor-c2` | tip `ed41d56` |
| `pnpm install --frozen-lockfile --prefer-offline` | ok |
| `pnpm turbo run build` | 20/20 |
| `pnpm typecheck` | 37/37 |
| `pnpm lint` | 0 errors, 333 warnings (unchanged) |
| Tests, scratch DB `polvo_rff`, `POLVO_REQUIRE_TEST_DB=1`, `--concurrency=1` | kernel 226, engine 552 + 1 skipped, plugin-cursor 304, plugin-claude 120, web 768, api 300/300. No flakes this run, so no reruns |

Scratch DB `polvo_rff` was dropped afterwards. I did not run the UI in a browser for m2: the
change is the option list, and `plugins.test.tsx` asserts it in the DOM.

---

Step `review-final` of `docs/plans/cursor-continuity.flow.yaml`. Scope: everything going to `dev`,
`git diff f917e30 feat/cursor-c2` (tip `637d48e`): A (record of turns, hand-over), B (Cursor resume,
chat store in `stateDir`, Check continue in plugin data, setting locks, CLI change watch), C1
(subscription billing, migration 0012) and C2 (Polvo's tools on Cursor over MCP, per-run HOME, HOME
guard). Earlier reviews: `cursor-continuity-{a,b,c}.md`. Their latest sections are all closed, and I
did not re-check them item by item.

## Verdict

**PASS WITH FIXES.** Merge to `dev` can go ahead. With both new toggles off and billing left as it
is, a Cursor or Claude run behaves as today, apart from the intended changes listed below. One
finding (M1) must be fixed before "Continue chats" is switched on anywhere, the homelab included.
It is a hardening gap that only exists while Continue chats is on, so the fix can follow the merge.

**Must fix**

1. **M1 (major, security, defence in depth):** the kept Cursor config dir can be written by the
   run user and is never checked for files that make the CLI start programs. Fix before Continue
   chats is switched on.

**Should fix (minor):** m1 (the fresh retry runs on a refusal and words it wrong), m2 (the Billing
select says "Not set").

## 1. The two merges (2f71781, 694168c)

I read both with `git show --remerge-diff`.

- **2f71781 (A+B b-fix5 into C2).**
  - Migrations: `0011_plugin_data` comes first. C's billing is now
    `0012_subscription_billing` (`ADD COLUMN IF NOT EXISTS`).
  - The journal `when` values are 0010 `1794470616679`, then 0011 `1795010118216`, then 0012
    `1795010935012`, so they ascend.
  - C's old `0011_subscription_billing` had `when` `1794631766350`, which is below the new 0011's.
    A dev DB that applied the old file still gets `plugin_data`, then 0012, which is a no-op there.
  - `drizzle-kit generate` against `src/schema/tenant.ts` says "No schema changes", so the
    snapshot matches.
  - Cursor files: a tools run keeps its per-attempt HOME (`makeRunHome`, `mcp.json`, sign-in
    links) and the kept config dir in `stateDir`. The fallback in `writeRunFilesKeeping` passes
    the tools through.
  - `refuseHomeExec` runs before anything is written, on `childEnv.HOME` and `req.home`, as the
    run user.
  - "Check tools" now stores its record under the `toolsCheck` data key, the same way Check
    continue does. I saw nothing dropped from either side.
- **694168c (b-fix6 into C2).** `createGates` puts both features behind one version watch:
  - `enabledBy` reads the version through the watch, for `resume` and for `tools`;
  - `locksOf` locks both keys from that one version;
  - `changed` calls `ctx.locksChanged()`, which turns both off.

  The watch shares one `reading` guard per CLI record, so two features never start two
  `--version` reads. `enable` keeps the `seeded` guard from b-fix6, so a probe that already ran is
  not overwritten. The new test "a self-updated CLI turns Polvo's tools off, fail closed, until
  checked again" covers the merged path. I found nothing the merges broke.

## 2. Cross-feature interactions

| Combination | What happens | OK? |
| --- | --- | --- |
| Tools + resume | The attempt gets a new HOME (`cursor-home-*`), while the config dir (and so the chat) stays `<stateDir>/cursor/<sha16>`, the same as a run without tools. `cli-config.json` is made new each run (rm, then `O_EXCL`), so the allow rules from a tools run do not carry into a later run without tools. | yes |
| B2 fresh retry + tools | `requestOf()` builds the request again with the same run token. `writeRunFiles` makes a new `mkdtemp` HOME, so nothing an earlier attempt left is reused (F2). The first attempt's HOME goes with `prepared.cleanup` and then `removeRunDir`. The network grant is closed and opened again. | yes |
| B2 fresh retry + subscription | `afterAttempt` adds up both attempts' estimates. `setOwn(0)` applies to a subscription run, and the API-equivalent covers both attempts. The watchdog timeout (`a.limits.timeoutMs`) covers the whole run. The turn cap is checked per attempt, and the first attempt had no output. | yes |
| B2 fresh retry + HOME guard / S-02 refusal | The refusal turns into a fatal `failedHandle`. The run treats that as a failed resume and retries, prepares again and is refused again. The owner sees "Cursor could not continue the earlier chat; started a fresh one…" and then the refusal. See m1. | minor |
| Resume flipped off between engine and harness | The engine reads `capabilities.resume`, then `harness.resume` throws "not verified". `play` returns `{thrown}` and the run retries fresh with the record. | yes |
| Tools flipped off between engine and harness | Within the 2 s binary-look window the engine may build `mcp` and name the tools in the instructions while `prepareWith` drops the server. This fails closed (no MCP server), but the agent is told it has tools it lacks. Note N1. | note |
| stateDir + untrusted | `stateDir` is null for an untrusted run (`runner.ts`), `keepsChats` is false and `mcp` is null for the untrusted profile. Cursor declares `untrusted: false` anyway. | yes |
| Per-run HOME + package caches | `toolsRunEnv` points the npm, pnpm, XDG cache and corepack folders back at the space HOME. `XDG_CONFIG_HOME` is left alone, so the login is still found. | yes |
| HOME guard + users mode | Checked as the run user with `setpriv` and `stat`, and fails closed (re-check 2 of review C). The homelab cursor-agent is `/opt/cursor-agent`, owned by root, so the polvo user cannot self-update it. | yes |
| Subscription + week caps + delegation | `planRun` with `billing: "subscription"` is never refused for the week. The cap may be 0, and the meter caps only when `spent > 0`. A child named through `billingQuery` uses its own harness's billing. A Claude subscription on an API key is refused and turned metered (F4). | yes |
| Locks + settings save + poll | Locks are re-read under the space lock (`settleLocks`), and a failed lock locks every toggle. The page polls every 5 s and keeps an unsaved edit: I typed 40 into a field, waited 12 s, and it stayed. | yes |

## 3. Migrations on the live homelab DB

I read the homelab DB over ssh, without writing. It is PostgreSQL 17.6 with one space,
`space_3fa7…`. Its tenant `__drizzle_migrations` has 11 rows, the last with `created_at`
`1794470616679` (0010). Neither `plugin_state.data` nor `runs.api_equiv_microusd` exists. The table
sizes are small: `plugin_state` 6 rows, `runs` 50. `/var/lib/polvo/harness-state` already exists as
`polvo:polvo 0711`.

Replay on scratch DB `polvo_rfinal`:

1. Applied 0000 to 0010 with drizzle's migrator into a fresh tenant schema.
2. Inserted a cursor row like the homelab's (`{"continueChats": true, "estimateFactor": 1}`).
3. Set `lock_timeout = '2s'` and ran the HEAD migrations.

Result:
- 0011 and 0012 both applied, and nothing else.
- `data jsonb NOT NULL DEFAULT '{}'`, with the row read as `{}`.
- `api_equiv_microusd bigint NULL`.
- A second run of the migrator is a no-op (13 rows).

Both statements are metadata-only on PG 17 (a constant default; a nullable column with no
default), so there is no table rewrite. Migrating is safe.

**Effect the owner will see:** the homelab config has `continueChats: true`, left over from the
80b4078 live check. After deploy the switch shows off ("Not checked yet"), and the next health
check stores it off. The owner presses Check continue once and switches it back on.

## 4. Behaviour changes for an existing user (toggles off, billing not set)

Billing that is not set resolves to metered (`billingFromSettings`), and `Harness.billing` resolves
to metered. Dollar caps, week caps and the run meter work exactly as before. What a user would
notice:

1. **Cursor runs in development refuse a home with `~/.cursor/mcp.json` or `~/.cursor/hooks.json`**
   (F1 guard, new since f917e30). Many Cursor IDE users have a global `mcp.json`, so every Cursor
   run, and "Send a test prompt", fails with "Cursor's home folder holds a file…" until they
   rename it. This is intended, and it is the biggest visible change for developers. In users
   mode, the same holds for a space HOME that holds one.
2. **A fresh Cursor run carries the record of the session's earlier turns** in its instructions
   (A). Cursor agents now "remember" the chat without Continue chats. Prompts are larger, so the
   estimated cost per run goes up.
3. **Switching harness or model after a run** opens a new segment with a hand-over note. On a
   harness that can fork (Claude Code), the old agent is asked on a fork first: a short paid run,
   and the switch can take up to 60 s (`HANDOVER_ASK_TIMEOUT_MS`). Otherwise the record of the
   turns is used. A switch while a run is going is refused as busy.
4. **A resumed run that fails before any output starts over once, fresh** (Claude Code too), with
   the notice "… could not continue the earlier chat; started a fresh one with the conversation
   so far."
5. **Cursor's "Estimate factor" is now applied.** At f917e30 the setting existed but the engine
   ignored it (`createCostEstimator` was called without it). On the homelab it is 1, so nothing
   changes there.
6. **The plugin page:**
   - it reads `/plugins` again every 5 s while it is open;
   - every button now re-checks the status afterwards, so a passing "Try it" runs a probe too;
   - Claude Code and Cursor show three new fields: Billing (it shows "Not set", see m2), and the
     subscription turns and minutes;
   - Cursor shows two disabled switches, each with "Off for now. Not checked yet…".
7. **Settings › Budget** has one new line about subscription work counting $0.
8. **Users mode:** each Cursor run spawns one or two `setpriv stat` checks. The runDir is removed
   as the run user first. `harness-state/<hex>` is made at run time, deleted with the space and
   included in `backup.sh`.
9. **Homelab only:** the stored `continueChats: true` reads as off until a Check continue passes
   (section 3).

Nothing else changed for a user with the defaults. `CHAT_RUNS_BOUND` applies only when Cursor
resume is in effect.

## 5. Security

- **S-02 and dot-path denies.**
  - The repo's `.cursor/*.json` and `.claude/settings*.json` are still refused, in the workdir
    and in each extra folder.
  - The `readWriteTree` denies cover the whole `stateDir`, the `CHAT_STORE` fallback, every
    `SENSITIVE_HOME` folder under the space HOME, the developer's HOME and the per-run HOME.
    `.cursor` is denied there, so `mcp.json` with the token is unreadable through the agent's
    tools.
  - The runDir and the config dir are denied for writes.
  - The documented minimatch no-dot gap (two dot names below a denied folder) does not reach
    `<runHome>/.cursor/mcp.json`, which is one plain name below a denied folder.
- **MCP allow rules.** There is one `Mcp(polvo:<tool>)` per granted tool. `checkMcpServer` makes
  the server name `polvo` and requires `TOOL_NAME_RE` for each tool, so no `*`, `:`, `)` or space
  can widen a rule. Summary and untrusted runs get none. `--approve-mcps` and `--force` are never
  passed. The only `mcp.json` with a server is the one polvo writes into the per-run HOME. A
  repo `mcp.json` is refused, and a planted one in a HOME is refused.
- **Token handling.**
  - The run token is in `<runDir>/cursor-home-*/.cursor/mcp.json`: mode 0640, owned by the host,
    group-readable by the run, in a sticky 3770 folder that the run cannot replace.
  - It is removed with the attempt or the runDir, and revoked with the run's scope.
  - The run's own shell can read it (accepted in review C, F6).
  - A fresh retry reuses the same token in a new HOME.
  - The Cursor API key stays in the env inside the loan, and is redacted from no-result details
    and model lists.
- **Other spaces' stores.**
  - `harness-state` is 0711 on the homelab, so it cannot be listed.
  - `<hex>` is 2750 with the space's group.
  - `cursor/` is 2750 and each `<sha16>` is 2770, both in the run's group.
  - A run user from another space is not in that group, so it cannot enter.
  - Within one space, all sessions share one uid, so reading a sibling session's chat through
    the shell is not a new boundary (the agent's own tools are denied there).
- **M1 below.**

## Findings

### M1: major (security, defence in depth). The kept config dir is run-writable and never checked

- **Where:** `packages/plugins/cursor/src/files.ts:285-293` (`writeConfigDir`, persistent branch)
  and `packages/plugins/cursor/src/harness.ts:311-317` (the exec-file check covers HOMEs only).
- **Problem:**
  - With Continue chats on, `CURSOR_CONFIG_DIR` is `<stateDir>/cursor/<sha16>`, mode 2770 and
    writable by the run's group. It outlives the run and is shared by every later run on that
    checkout.
  - The agent's Write tool is denied there, but anything the run executes can write into it: an
    allowed `npm`/`pnpm` script, or `extraAllowedCommands`.
  - Before B this folder was per run and removed at the end. Now a file planted there persists
    into later runs.
  - The plugin README itself (2025.09.12 bundle) says MCP servers come from
    `<config dir>/mcp.json`. 2026.11.10 was seen not to read it (architecture C §4), but where a
    future CLI reads hooks or MCP servers from its config dir is not checked by Check continue or
    Check tools.
  - `refuseHomeExec` closes exactly this class for HOMEs (F1). The kept config dir is the same
    kind of persistent, run-writable folder that the CLI reads at start, and it is left out.
- **Fix:**
  - In the persistent branch of `writeConfigDir`, before writing `cli-config.json`, have the host
    remove `mcp.json` and `hooks.json` from `configDir`. The host owns the folder and it has no
    sticky bit, so the host can unlink entries the run user made. Do it as
    `rm(join(configDir, name), { force: true, recursive: true })`, which never follows a link.
  - Alternatively, refuse the run with the HOME guard's message, extending `HOME_EXEC_FILES` to
    `configDir`.
  - Add a test: plant `mcp.json` in a kept config dir, then expect it gone (or the run refused)
    before spawn.
  - Add one line to the README's chat-store paragraph.
- **Why not blocking the merge:** with the defaults (Continue chats off) the config dir is
  `<runDir>/cursor-config`, made fresh and removed. A plant also needs code already running as the
  space's uid, and the CLI version in use (2026.11.10) ignores the file. Fix it before Continue
  chats is switched on.

### m1: minor. The fresh retry runs on a refusal, and its notice blames the chat

- **Where:** `packages/engine/src/runs/runner.ts:1577-1596` (and `freshRetryAllowed`, `:1691`) with
  `packages/plugins/cursor/src/harness.ts:383-388`.
- **Problem:** a resumed run refused in `prepareWith` (HOME guard, S-02 repo files, an unchecked
  HOME) returns a fatal `failedHandle` with no output. That meets `freshRetryAllowed`, so:
  - the run prepares and is refused a second time;
  - the owner first reads "Cursor could not continue the earlier chat; started a fresh one with
    the conversation so far", which is wrong.

  `ChatStoreError` on a resume is meant to go through this path, so the retry itself must stay.
- **Fix:**
  - Have the harness mark refusals as not retryable, for example a `retry: false` flag on the
    error event or a distinct fatal prefix that `freshRetryAllowed` checks.
  - Alternatively, word the notice so it does not name a cause.
  - Add a runner test with a harness whose resume returns a refusal.

### m2: minor (UX). Billing shows "Not set"

- **Where:** `packages/kernel/src/harness/billing.ts:20-30`: the select has no `default`.
- **Problem:** on both plugin pages (light and dark, screenshot 01), the field shows "Not set" next
  to "Pay per use" and "Subscription". The help explains both choices but not what "Not set" does,
  so the owner cannot tell that it means pay per use.
- **Fix:** add `default: "metered"`, if `validatePluginConfig` and the form accept a default on a
  select (`initialValues` does). Otherwise, a help line: "Not set: pay per use."

### N1: note. The engine and the harness read "Polvo's tools" at two moments

`runner.ts` builds `mcp` from `harness.capabilities.tools`, and `prepareWith` reads it again. If the
CLI binary changes in between (2 s look window), the instructions list polvo's tools while the run
has no MCP server. This fails closed. A harness notice when it drops `req.mcp` ("Polvo's tools are
off for this run: the Cursor CLI changed") would explain the agent's failed calls.

### N2: note (pre-existing, not in this diff). `polvo vapid-keys` flake

`apps/api/test/push-webpush.test.ts:246` failed once in the full run. The pair it generated was
refused by `checkVapidKeys`: "POLVO_VAPID_PRIVATE_KEY must be a P-256 private key in base64url (43
characters)". It passed when run alone. This looks like a generated key with a leading zero byte
encoded short, which is a real, rare bug in the key generator or the check. That code is
unchanged since f917e30, so track it separately.

### N3: note. Carried from earlier reviews, for Rosetta (`docs-c`)

- C N1: the HOME check runs once, at spawn time. A process running as the same uid can plant a
  file afterwards.
- C F5: `docs/security.md` has no row for Cursor MCP.
- Section 4 above is the user-facing change list for the CHANGELOG.

## What I verified

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --prefer-offline` | ok |
| `pnpm turbo run build` | 20/20 (turbo cache, same hashes) |
| `pnpm typecheck` | ok (cache) |
| `pnpm lint` | 0 errors, 333 warnings (324 at review C, from the b-fix6 merge; warnings only) |
| `pnpm test --concurrency=1`, `TEST_DATABASE_URL=…/polvo_rfinal`, `POLVO_REQUIRE_TEST_DB=1` | 37/38 tasks. db 114, ui 428, workspaces 124, shared 35, router 19, kernel 224, www 107, web-tools 18, slack 74, plugin-cursor 297, bundles 84, plugin-claude 120, engine 551 + 1 skipped, site-kit 16, web 767, automations 170, pages 75, github 132, research 136, api 299/300 |
| api flake rerun alone (`test/push-webpush.test.ts`) | 14/14 (N2) |
| `drizzle-kit generate` (tenant) | no schema changes |
| Migration replay 0000→0010, then HEAD, on a scratch schema | 0011 and 0012 applied; row kept; second run a no-op |
| Homelab, read-only over ssh | migrations at 0010, no new columns, `harness-state` 0711, cursor-agent 2026.11.10 at `/opt/cursor-agent` (root-owned) |

Scratch DB `polvo_rfinal` was dropped afterwards. The vite server and the browser were stopped.

**UI.** I used `agent-browser` 0.43 with `npx` (Chrome 157) against the web app in mock mode
(`VITE_MOCK=1`, port 4411). Dark mode was set with `polvo.theme` and a reload. Observed:

- **`/plugins/cursor`:**
  - Both switches start off and disabled, each with "Off for now. Not checked yet. Press Check
    continue / Check tools to check this Cursor CLI."
  - Check continue and Check tools passed in the mock. Both switches became enabled without a
    reload. I switched both on, chose Subscription in the Billing select (the app's own `Select`
    with a listbox, not a native control) and saved. A reload kept all of it.
  - Demo "Working, but Try it fails", then Check tools: only Polvo's tools went off and disabled,
    with "The last check did not pass…". Continue chats stayed on.
  - An unsaved edit (turns 80 → 40) survived 12 s of polling.
  - Hover against active, in both themes:
    - on switch: hover lightens the track and the thumb stays visible;
    - disabled switch: no hover change;
    - reason text: legible.
- **Settings › Budget:** the new subscription line, legible in light and dark.
- **Run footer:** the mock's Cursor agent (Muse › Builder) on a new message showed "Took 9s · 2
  rounds · Subscription · about US$ 0,06 API-equivalent" under the steps, in light and dark. It
  was still there after a reload.

Screenshots (session scratchpad, not committed):
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/01-cursor-locked-light.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/02-billing-select-light.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/03-cursor-on-dark-hover.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/04-tools-relocked-dark-hover.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/05-mixed-light-hover-on.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/06-budget-light.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/07-budget-dark.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/08-run-footer-light.png`
- `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/final/09-run-footer-dark-hover.png`

**Not checked:**
- The real API and plugin in a browser. I may not read `apps/api/.env`, and a real check spends
  the owner's Cursor quota.
- A real Check tools or Check continue against `cursor-agent`.
- Mobile width.

No person has looked at these screens. The owner should look at `/plugins/cursor` and a Cursor run
footer on the homelab after deploy, then run the live-c list in `cursor-continuity-c.md` (L2, L2b,
L2c, L4.1, L9). Two items to add to that list:
- Check that no space HOME holds `.cursor/mcp.json` (the first Cursor run would be refused).
- Press Check continue once after the deploy (section 3).
