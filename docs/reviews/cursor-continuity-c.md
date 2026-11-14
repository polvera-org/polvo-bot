# Review: cursor continuity, part C (C1 subscription billing, C2 Polvo's tools on Cursor)

Step `review-c` of `docs/plans/cursor-continuity.flow.yaml`. Reviewer: Nebula.
Scope: `git diff feat/cursor-continuity...feat/cursor-c2` (head `61aaa79`). Design:
`docs/plans/cursor-continuity.architecture.md` §1, §2, §4.

## Re-check (step `review-c-fix`)

Scope: `git diff 773c6f6 feat/cursor-c2` (head `a3bc98f`, includes merge `2b47dc3`).

### Verdict: FAIL

F3 and F4 are fixed. F1 and F2 are fixed only when polvo runs as one uid (development, tests).
In users mode (the homelab), both fixes do nothing, because the host is not allowed to look
inside the folders it checks or removes. Back to Ada for R1 and R2. C1 (billing) can go ahead
on its own. C2 stays off, and the default Cursor runs keep the F1 exposure until R1 is fixed.

| # | Was | Now |
| --- | --- | --- |
| F1 | major (security) | **not fixed in users mode** (R1) |
| F2 | major | fresh retry fixed; **leftovers not fixed in users mode** (R2) |
| F3 | minor | fixed |
| F4 | minor (money) | fixed |

### R1: major (security). The HOME check fails open when the host cannot read the space HOME

Where:
- `packages/plugins/cursor/src/permissions.ts` `homeExecFiles` (the `lstat(f).then(() => true, () => false)`).
- Callers: `harness.ts` `refuseHomeExec(stops)` and `resume-check.ts`.

Why it fails:
- The space HOME is created mode 0700 and owned by the pool user
  (`engine/src/core/context.ts:282-286` `ensureHome`).
- The host service holds no `CAP_DAC_READ_SEARCH` or `CAP_DAC_OVERRIDE`
  (`deploy/homelab/systemd/polvo-api.service`, caps list).
- So in users mode the host's `lstat("<spaceHome>/.cursor/mcp.json")` returns EACCES.
  `homeExecFiles` treats every error as "absent", so `refuseHomeExec` never refuses.
- A planted `mcp.json` in the space HOME is still spawned by every later Cursor run, exactly as
  in F1.

How I checked it: I made a HOME holding `.cursor/mcp.json` and set its mode to 000, standing in
for "not the host's". Then I ran the built `dist/permissions.js`:

```
readable: [ '<home>/.cursor/mcp.json' ]
untraversable (host vs 0700 run-user HOME): []
refuseHomeExec: NOT refused
```

The unit tests run as one uid, so they cannot show this.

Fix:
1. Fail closed. Count any `lstat` error other than ENOENT as present, or as "cannot check",
   which refuses the run.
2. Then make the check possible in users mode: run it as the run user. One way is a
   kernel/workspaces helper that runs `/usr/bin/test -e` (or `stat`) through `setpriv` with
   `req.runAs`, the same pattern as `workspaces.util`. The other way is design option (a): every
   Cursor run gets its own HOME, so the space HOME's `.cursor` is never the CLI's.
3. Apply the same fix to `resumeCheck`'s probe when it can be run against a run-user HOME.
4. Add a test where HOME is mode 000 and the run is expected to be refused (fail closed). Also
   add a recorded-call test showing that the check goes through the run user when `runAs` is set.

Related, but not from this fix: `files.ts` `linkSignIn` uses the same swallow-every-error
`lstat` on `<spaceHome>/.config/cursor` and `.cursor/auth.json`. In users mode it links nothing,
so a tools run with a stored login (not an API key) starts signed out. That fails closed (the
run fails), but L1/L3 will hit it on the homelab unless the homelab uses `CURSOR_API_KEY`. Fix it
together with R1: link without probing, since a dangling link is harmless, or probe as the run
user.

### R2: major. `removeRunDir` runs the run user's removal on a folder the run user cannot list

Where:
- `packages/engine/src/runs/run-dir.ts:24`.
- `packages/workspaces/src/workspaces.ts:355-366` (`removeTree`).

Why it fails:
- `runDir` is host-owned, mode 0710, group = the run's gid (`runner.ts:1180-1183`). The run
  user has only search (x) on it, not read.
- `removeTree(runDir, runAs)` runs `chmod -R` and `rm -rf` on `runDir` itself, as the run user.
  Both need to list `runDir`. They get EACCES (exit 1, which `ok: [0, 1]` accepts) and never
  reach `cursor-home-*`.
- The host's `rm` then fails on the run user's 0755/0700 folders inside the HOME, exactly as in
  F2.

So consequence 1 of F2 still holds: `cursor-home-*` (with an exchanged token and caches) stays
on disk after every tools run. The unit test (`engine/test/runs/run-dir.test.ts`) records only
that `removeDirectory` was called with `runDir`, not that the call can work.

Fix: the host lists `runDir` itself. For each child folder the run user can write
(`cursor-home-*`, `cursor-config`, or simply every directory child), call
`workspaces.removeDirectory({ path: child, runAs })`, then remove `runDir` as the host. These
folders are 2770/3770 with the run's group, so the run user can list them. Do not chmod `runDir`
to 0750 instead: that would let the run list the host's own entries for no gain. Change the test
to expect one call per child. Confirm on the homelab (L4).

### What the fixes got right (checked)

- **F1 logic (one uid).**
  - `refuseHomeExec(stops)` runs after the S-02 scan and before `writeRunFiles`. `stops` holds
    `childEnv.HOME` and `req.home`, never the fresh tools HOME, so a tools run does not refuse
    itself.
  - `hooks.json` is included. A symlink counts (`lstat`).
  - Nothing is ever removed from the HOME.
  - The message names the file, the reason and how to move it aside.
  - `deepCheck` reports a refusal as a failed check instead of throwing.
  - Tests in `repo-permissions.test.ts` and `tools.test.ts` pass.
- **F2, fresh retry.** `makeRunHome` uses `mkdtemp` under `runDir` for each attempt, with no
  `rm` first. A retry no longer throws EACCES. The next attempt's CLI never reads the old
  folder: its `HOME` is the new folder, and nothing points at the old one. The old folder holds
  the same run's token, which the scope revokes at the run's end. Only the run user, the same
  uid, could read it.
- **`removeRunDir` and symlinks (asked).** Safe.
  - `runDir` and its parent `runs/` are host-owned, so the run user cannot create, rename or
    replace `runDir` or its direct children. There is no swap between the check and the `rm`.
  - `removeTree` unlinks a top-level symlink instead of following it, and `realDir` confines the
    path to the data dir.
  - `rm -rf`, `chmod -R` (GNU, no `-L`) and node `fs.rm` do not follow symlinks inside the tree.
  - As the run user, `rm` can delete only what that uid could already delete.
  - It is called only with the run's own `runDir` and that space's `runAs`, never with another
    space's paths.
  - It never throws.
- **`withSpaceCaches` (asked).** No new sharing across trust levels.
  - The caches point at the same space HOME that runs without tools already use.
  - Untrusted runs never get tools (three gates) and keep their own fresh HOME.
  - A value the env already sets wins.
  - `XDG_CONFIG_HOME` is untouched, so login lookup does not change.
- **F3.** `checkMcpServer` runs before anything is written. `mcpJson` re-checks it and keys the
  server by `MCP_SERVER_NAME`. Tested.
- **F4.**
  - The throw needs both conditions: the billing planned from the credential state before
    `observe` is subscription, and the lent auth is an API key.
  - Metered runs and setup-token/OAuth runs never throw, so S-01 is unchanged.
  - The engine catches the throw (`runner.ts:1208-1213`, `log.warn`) and continues with no model
    proxy. `run()` then lends the key, and `uncappedOnApiKey` refuses before spawning.
  - If the credential flips between `billingOf` and the grant, `plannedSubscription` is false and
    a token is minted. `uncappedOnApiKey` still refuses (`req.modelProxy && apiKey === true`).
    No uncapped spend either way. The `plugin.ts` comment about `checkNow` after a save matches
    what the code does.

### Commands run (re-check)

The worktree was reset to `feat/cursor-c2` (`a3bc98f`). Scratch DB `polvo_rcf` on
127.0.0.1:5440 was dropped afterwards.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --prefer-offline` | ok |
| `pnpm turbo run build` | 20/20 |
| `pnpm typecheck` | 37/37 |
| `pnpm lint` | 0 errors, 324 warnings (321 before; existing `no-unsafe-*` class) |
| `@polvo/plugin-cursor` test | 256/256 |
| `@polvo/plugin-claude` test | 120/120 |
| `@polvo/kernel` test | 214/214 |
| `@polvo/engine` test | 540 passed, 1 skipped, 3 failed under load (183 s timeouts); the 3 files rerun alone: 22/22 |
| `@polvo/api` test | 287 passed, 9 skipped, 2 failed under load; the 2 files rerun alone: 22/22 |
| `@polvo/web` test | 761/761 |
| R1 check against built `dist/permissions.js` with a mode-000 HOME | not refused (shown above) |

### Live-check list changes

- L2 and L4 now name the folder `<runDir>/cursor-home-<random>`.
- L2's F1 check must be done in users mode, with the file planted by the run user in the 0700
  space HOME. That is the case R1 breaks; a one-uid test would pass.
- L4.1 is the check for R2.
- New L9 for the `linkSignIn` side of R1, and new L10 for the package caches.

## Verdict

**PASS WITH FIXES.**

- C1 (billing) can ship once F4 is resolved or accepted.
- C2 (tools) must not be switched on for anyone until F1 and F2 are fixed and the homelab
  checks below pass. It is off by default and gated on a passed "Check tools", so merging the
  code is safe. Enabling it is what needs the fixes.

## Must fix

| # | Severity | What |
| --- | --- | --- |
| F1 | major (security) | `$HOME/.cursor/mcp.json` is still read from the space HOME on every run without tools, and nothing checks it |
| F2 | major | The per-run HOME is removed by the host uid, which cannot remove what the run user created in it (users mode) |

## Acceptance criteria

### C1

| # | Criterion | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Not capped for budget; ends `capped/turns` or `timed_out` at the subscription limits | met | `engine/test/runs/billing.test.ts:97`, `:133`; `runner.ts` uses `a.limits` in the watchdog and the turn check. Cursor emits `turn` events (`stream.ts:169-172`), so the turn cap fires for Cursor too |
| 2 | `cost_microusd = 0`, `api_equiv_microusd > 0`, spend sums do not grow | met | `runner.ts` `setOwn(isSubscription ? 0 : …)`, checkpoint writes `apiEquivMicrousd`; billing.test |
| 3 | A paid tool is still capped; a metered helper is bounded by the parent's remainder | met | `meter.ts` `fits()` with cap 0 refuses any priced call; `spentMicrousd > 0 && >= cap` ends the run on real money. billing.test `:141`, `:296` |
| 4 | Week used up: subscription starts, metered is refused | met | `service.ts` skips both week refusals and the `cap <= 0` refusal only for subscription; billing.test `:207` |
| 5 | Claude subscription: no `--max-budget-usd`; an API key forces metered | met, with F4 | `harnessCostCap` → Infinity; `effectiveBilling` returns metered unless `credential.apiKey === false`; `uncappedOnApiKey` refuses an uncapped run on an API key |
| 6 | `estimateFactor` changes tier-3 estimates | met | billing.test `:248`; both `execute` and `askSession` pass it |
| 7 | UI says "API-equivalent", never "spent" | met (code and unit test only) | `apps/web/src/routes/chat/run.ts` `costLine`; `apps/web/test/chat-run.test.ts`. Not looked at in a browser |
| 8 | Metered unchanged; existing budget tests pass | met | `meter.ts` change cannot fire for a metered run (planRun never gives it cap 0); all engine tests pass |

### C2

| # | Criterion | Result | Evidence |
| --- | --- | --- | --- |
| 1 | `tools` only with the setting on, a passed check and the same CLI version | met | `plugin.ts` `enabledBy` (shared rule with resume), live getter in `cursorCapabilities`; tools.test truth table `:382`, button tests `:544`, `:557` |
| 2 | `mcp.json` with only `polvo`; exact `Mcp(polvo:<tool>)` allows; Read of it denied; no `--force` or token in argv | met | `mcp.ts` `mcpJson`, `mcpAllow`; `permissions.ts` adds `runHome` to `homes`, so the `SENSITIVE_HOME` rules cover `<runHome>/.cursor/**` and `.config/**`; tools.test `:92`, `:118`, `:130`, `:141` |
| 3 | A bad tool name throws before any file is written | met | `files.ts` checks names before anything else; tools.test `:156`. Names are also forced to `TOOL_NAME_RE` at registration (`kernel/src/runtime/kernel.ts:281`) |
| 4 | Untrusted, summary, `mcp = null`: no `mcp.json`, no `Mcp(...)` | met | Three layers: the runner sets `mcp = null` when untrusted, `harness.ts` checks again, and `permissions.ts` checks again. tools.test `:186` |
| 5 | Planted `.cursor/mcp.json` in workdir or extra dir refused | met | Existing S-02 `repoPermissionFiles` (any `.cursor/*.json`). See F1 for HOME, which that scan stops at |
| 6 | `mcp.json` removed at cleanup, also with a persistent config dir | met on one uid, **not proven in users mode** | tools.test `:216`, `:251` run as one uid. See F2 |
| 7 | Conformance with tools on and off; live lead flow | partly | Conformance passes with tools on and off (`conformance.test.ts`). The live part is open: see "Live on the homelab" |

## Findings

### F1: major (security). The space HOME's `.cursor/mcp.json` is unchecked on runs without tools

`packages/plugins/cursor/src/harness.ts:332-344` (the S-02 scan stops at `childEnv.HOME`), `:368`.
`packages/plugins/cursor/src/mcp.ts:13`.

§4 measured that cursor-agent 2026.11.10 reads `$HOME/.cursor/mcp.json` and spawns the stdio
servers listed there (`mcp list` ran the decoy). Only a run with tools gets a fresh HOME. Every
other Cursor run still gets the space HOME (`agent-home/<hex>`). That is the default, because
tools are off unless the owner turns them on. The space HOME is owned by the run user, mode 0700
(`engine/src/core/context.ts:283-285`).

So an edit run's allowed `npm`/`pnpm` script can write `~/.cursor/mcp.json` with a stdio
`command`. A tools run can do this too, by writing the space HOME's absolute path. Every later
Cursor run in the space then starts that command at connect time, before any tool call and
whatever its permissions. That includes read runs, where `Shell(*)` and `Write(*)` are denied,
and other agents' runs. The command inherits the CLI's environment, including `CURSOR_API_KEY`.
In development, HOME is the owner's real home, so the owner's own MCP servers are loaded into
polvo runs.

The comment at `mcp.ts:13` says "a space-wide HOME never holds an `mcp.json`". Nothing enforces
that. Design §2.3 says that if HOME `mcp.json` is loaded, the S-02 scan must be extended or C2
dropped. Only the tools path was fixed.

Before C2 the planted file was present but its tools could not be called. That is still true. The
spawn itself is the problem, and §4 shows it happens.

**Fix (either):**
- (a) Recommended. Every Cursor run gets its own HOME, with or without tools. One code path, and
  nothing the space HOME holds reaches the CLI's config. "Check continue" already proves that chats
  survive a HOME change (57ca6d4).
- (b) In `prepareWith`, before anything is written, refuse the run (S-02 style message) when
  `<childEnv.HOME>/.cursor/mcp.json` exists. In development, say how to move it aside.

Add a test that plants `<home>/.cursor/mcp.json` and expects a refusal, or expects a HOME other
than the space's. Fix the comment at `mcp.ts:13`.

### F2: major. The per-run HOME cannot be removed by the host in users mode, and a fresh retry then fails

- `packages/plugins/cursor/src/files.ts:77` (`rm(home)` before rewriting) and `:219-221`
  (`removeRunFiles`, errors swallowed).
- `packages/engine/src/runs/runner.ts:2102`.

The HOME is host-owned, mode 3770, so the run user can create entries in it. That is intended:
the CLI writes there. The host service has no `CAP_DAC_OVERRIDE` or `CAP_FOWNER`
(`deploy/homelab/systemd/polvo-api.service:67-68`). So once the run user creates a directory
under `cursor-home` with its usual umask (0755 or 0700), the host's `rm -r` cannot empty it.
Likely candidates: the CLI's own state, `~/.config/cursor` when an API key is exchanged for
tokens "under the run's HOME", `~/.npm`, pnpm's store, corepack. Consequences:

1. **Leftovers.** `removeRunFiles` and the runner's `rm(runDir)` swallow the error, so
   `<runDir>/cursor-home` stays on disk after every run that has tools. It may hold a Cursor
   access token exchanged from the API key, readable by the run user, and package caches.
2. **Fresh retry breaks.** A resumed run that fails before output starts over with the same
   `runDir` (`runner.ts` `freshRetryAllowed`). `writeRunHome` calls `rm(home)` first. That throws
   EACCES, and the retry becomes "could not prepare the run". This fails closed, so it is safe, but
   the retry is lost.
3. **Package caches start empty every run.** `npm`/`pnpm`/corepack caches now live in the per-run
   HOME. Each tools run downloads from scratch, which is slow and fills the disk.

The tests run as one uid, so none of this shows (tools.test `:216`, `:236`).

**Fix:**
- Never remove before writing. Give each attempt its own HOME name, for example
  `cursor-home-<random>` from `mkdtemp` under `runDir`, recorded in `files.home`.
- Remove the HOME as the run user, as the engine already does for an untrusted HOME
  (`workspaces.removeDirectory({ path, runAs })`, `runner.ts:2093-2098`). That can happen in the
  engine's `runDir` removal, or through a kernel helper the plugin's cleanup can call.
- Point the package caches back at the space HOME for tools runs, as non-tools runs already have
  them: `npm_config_cache`, `XDG_CACHE_HOME`, `COREPACK_HOME`, and pnpm's `store-dir` if pnpm is
  used. Do **not** move `XDG_CONFIG_HOME`: Cursor reads its login from there.

Verify on the homelab (live check L4).

### F3: minor. `mcpJson` names the server from `req.mcp.name`; the allow rule hard-codes `polvo`

`packages/plugins/cursor/src/mcp.ts:32` against `:41` (`MCP_SERVER_NAME`).

The runner always sends `"polvo"`, and a mismatch fails closed: calls are rejected. But the
plugin writes an unchecked string as a server key next to rules built from a different source.
**Fix:** throw unless `mcp.name === MCP_SERVER_NAME`, or write `MCP_SERVER_NAME` as the key.

### F4: minor (money). A Claude API key seen first through the model proxy can run one subscription run uncapped

`packages/plugins/claude/src/harness.ts:125-145`, `withUpstreamAuth` (~l.345).

`credential.apiKey` changes only when a sign-in is lent: at enable, at health, at a run, and at a
proxy grant. Here is how one run can slip through:
1. The owner replaces a setup-token with an API key.
2. The next run starts before a health check, through the model proxy (`auth.kind === "none"`),
   while `credential.apiKey === false`.
3. That run gets no `--max-budget-usd` and own cost 0. It is bounded only by turns and
   wall-clock.

`observe` in `withUpstreamAuth` flips the flag for the next run, not this one. Defaults fail
safe (`null` → metered), so the window is small.

**Fix:** in `withUpstreamAuth`, when the lent auth is an API key and the harness's declared mode
is subscription, refuse the upstream request (return null or throw) and mark the credential.
Also confirm that saving the Claude secret triggers `health`, and so `readCredential`, as the
comment at `plugin.ts` says.

### F5: minor (docs, for Rosetta). `docs/security.md` does not describe Cursor's tools

C2 changes the threat model, and design §2.3 asks for an entry. It should cover:
- the per-run HOME holding the run's token;
- the exact `Mcp(polvo:<tool>)` rules, which do scope by server (§4);
- `--approve-mcps` never used, because it let `curl` run;
- the accepted residual (below);
- F1's resolution.

Today `security.md` and the plugin description say nothing about Cursor having app tools.

### F6: note. The residual "token readable by shell" is wider than npm, and acceptable

In an edit run, `Shell(git:diff*)` is allowed, so `git diff --no-index /dev/null
$HOME/.cursor/mcp.json` prints the token with no npm script at all. The answer appears in the
transcript and the run log. I confirmed the proxy is the boundary:
- The bearer must be 64 hex (`engine/src/tools/proxy.ts:29`).
- `scopes.byToken` resolves to the run's own scope, with its grants, meter, approvals and
  `holdMs` (`runner.ts:1455-1484`).
- `a.revoke` ends the scope when the run ends.

The token therefore gives nothing the run does not already have. A leaked copy dies with the run.
Accepted as designed. Record it in `security.md` (F5).

### F7: note. The sign-in symlinks are sound; one development edge is unverified

`files.ts:64-80` links `.config/cursor` and `.cursor/auth.json` from the space HOME. The links
are host-owned in a sticky 3770 directory, so the run cannot swap them. The Read denies cover
both. Unverified: on macOS, if the CLI rewrites `auth.json` by temp file and rename, the
refreshed token replaces the link inside the per-run HOME and is deleted at cleanup. If refresh
tokens rotate, the stored login then goes stale. Development only. Check once on a Mac with tools
on.

### F8: note. Check continue is stricter now

Each prompt of "Check continue" gets its own HOME (57ca6d4). If the CLI keeps chats under HOME,
the check fails and resume goes off for runs without tools too, even though those runs would keep
a stable HOME. That fails closed, so I accept it. With F1 fix (a), it becomes exactly right.

### F9: note. Known C1 gaps (from the implementer), confirmed and not blocking

- A subscription lead whose week is used up has a meter cap of 0, so `delegate` has no remainder
  to give a helper.
- Children: strip and automation costs are not API-equivalent figures.
- Whether Cursor bills API-key use against the plan is unverified (design §1.3).
- `checkAutomation` has no runtime caller, so it has no subscription gap today.

## What I checked in the code

- **Allow rules cannot widen.**
  - Allows are exactly `Mcp(polvo:<name>)`, one per name matching `^[a-z][a-z0-9_]{1,47}$`. No
    `*`, `:`, `)` or space can enter.
  - They are added in read runs too, never for summary or untrusted runs.
  - The `Shell(...)` allows and `DENIED_SHELL` are unchanged.
  - Read runs still deny `Shell(*)`/`Write(*)`.
  - Neither `--approve-mcps` nor `--force` appears in argv; tools.test `:130` asserts it.
  - Per §4, rules scope by server, and `Mcp(*)` is rejected by the CLI.
- **Egress unchanged.**
  - `withMcpNoProxy` adds only a loopback host, and only when a proxy variable is set. Any other
    MCP host stays behind the proxy.
  - The proxy URL comes from the loopback listener.
- **Untrusted.** Three independent gates, and Cursor declares `untrusted: false`. The runner
  never offers the run tool names.
- **Token never in argv.** It is only in `mcp.json` (0640, host-owned, run group). The conformance
  sentinel check also passes.
- **Capability tied to the CLI version.** `enabledBy` reads `cli.version` live, so an update turns
  tools off. The hold is 40 s, under the ~60 s timeout seen in §4.
- **The per-run HOME within one spawn.** The run user cannot replace or remove `mcp.json`: the
  directory is sticky and the file is the host's. `runDir` is host-owned 0710, so `cursor-home`
  cannot be renamed. The run can add files under `.cursor`, but a new spawn always rewrites the
  HOME first, so nothing carries into the next spawn. Whether the CLI re-reads `.cursor` files in
  the middle of a run (hooks, extra MCP files) is open; see L2. A planted server there would run
  as the same uid that planted it, so it gains nothing within the run.
- **C1 meter.** A cap of 0 never warns (needs `spent < cap`). It caps only on real spend.
  `priorCostOf` adds the API-equivalent figure so that Claude's cumulative conversation cost is
  still offset after a mode switch.

## Commands run

Worktree reset to `feat/cursor-c2` (`61aaa79`). Scratch DB `polvo_rc` on 127.0.0.1:5440, dropped
afterwards.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --prefer-offline` | ok (`minimatch` 3.1.5 dev dep added) |
| `pnpm turbo run build` | 20/20 ok |
| `pnpm typecheck` | 37/37 ok |
| `pnpm lint` | 0 errors, 321 warnings (all existing `no-unsafe-*` in tests) |
| `@polvo/plugin-cursor` test | 241/241 |
| `@polvo/plugin-claude` test | 117/117 |
| `@polvo/kernel` test | 214/214 |
| `@polvo/db` test | 113/113 |
| `@polvo/engine` test | 539 passed, 1 skipped |
| `@polvo/api` test | 298/298 |
| `@polvo/web` test | 761/761 |

No browser was used (AGENTS.md). The UI wording in C1 #7 is checked by unit test only.

## Live on the homelab (must pass before "Polvo's tools" is switched on)

Run as the run user with polvo's real config: users mode, the egress proxy on.

- **L1. Check tools passes on 2026.11.10.** Press "Check tools" in the Cursor plugin. Expect a
  pass. Then switch on "Polvo's tools". The health limits sentence must drop "can't use polvo's
  tools".
- **L2. No other config source.** During a tools run:
  - `ls -la <runDir>/cursor-home-<random>/.cursor` shows only `mcp.json` (and `auth.json` if linked), plus
    whatever the CLI itself wrote. Record what that is.
  - Plant `<runDir>/cursor-home-<random>/.cursor/hooks.json` and a second MCP file in the middle of a run,
    then trigger a tool call: neither is used.
  - With no tools, plant `<space HOME>/.cursor/mcp.json` with a decoy stdio `touch`. Plant it as
    the run user, with the space HOME at its real mode 0700. With F1 and R1 fixed, the run is
    refused or does not spawn it. Repeat with tools on.
- **L3. Lead flow** (C2 #7):
  1. Polvo on Cursor spawns a child.
  2. The child reports.
  3. Polvo merges it.
  4. `run_checks` longer than 40 s returns a handle, and `wait` resolves it.
  5. No "User rejected MCP" in the run log.
  6. Calls reach the proxy on 127.0.0.1:4421 with the egress proxy on, which tests NO_PROXY.
- **L4. Cleanup** (F2, R2):
  1. After a tools run ends, `<runDir>` is gone, including every `cursor-home-*` and the
     run-user folders inside it (`.npm`, `.config/cursor`, the CLI's state). If it is not, list
     what the run user left and its modes.
  2. Repeat with an API-key sign-in: no `~/.config/cursor/auth.json` survives.
  3. Force a fresh retry: resume on, delete the chat store, send a message. The retry must
     start, not fail with "could not prepare the run".
- **L5. Shell unchanged.** In a tools edit run, ask for `curl --version`: refused. Ask to `cat`
  `~/.cursor/mcp.json`: Read refused. (`git diff --no-index` is the accepted residual, F6.)
- **L6. MCP timeout.** Measure the exact per-call timeout. 40 s must stay below it.
- **L7. C1, subscription on Cursor and Claude.**
  1. A run past its old dollar cap is not capped for budget.
  2. It ends at `subscriptionMaxTurns` or `subscriptionTimeoutMin`.
  3. `runs.cost_microusd = 0` and `api_equiv_microusd > 0` (psql).
  4. Claude gets no `--max-budget-usd` in `ps`.
  5. With an `sk-ant-api…` key the mode reads metered, and a subscription attempt is refused
     with `API_KEY_NOT_SUBSCRIPTION`. Then save a key and immediately run through the model
     proxy (F4).
- **L8. Cursor API-key billing.** Confirm with Cursor's dashboard whether key usage bills the plan
  (design §1.3, unverified).
- **L9. Stored login in a tools run** (users mode, R1 note). With a stored Cursor login rather
  than `CURSOR_API_KEY`, a tools run is signed in: `<runDir>/cursor-home-<random>/.config/cursor`
  is a link to the space HOME's login.
- **L10. Package caches** (F2.3). Run two tools runs that `pnpm install` the same project. The
  second one reuses `<space HOME>/.local/share/pnpm/store` and `~/.npm` and downloads nothing
  new. Neither cache sits under `cursor-home-*`.
