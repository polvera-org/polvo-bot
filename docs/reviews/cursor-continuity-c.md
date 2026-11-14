# Review: cursor continuity, part C (C1 subscription billing, C2 Polvo's tools on Cursor)

Step `review-c` of `docs/plans/cursor-continuity.flow.yaml`. Reviewer: Nebula.
Scope: `git diff feat/cursor-continuity...feat/cursor-c2` (head `61aaa79`). Design:
`docs/plans/cursor-continuity.architecture.md` §1, §2, §4.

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
  - `ls -la <runDir>/cursor-home/.cursor` shows only `mcp.json` (and `auth.json` if linked), plus
    whatever the CLI itself wrote. Record what that is.
  - Plant `<runDir>/cursor-home/.cursor/hooks.json` and a second MCP file in the middle of a run,
    then trigger a tool call: neither is used.
  - With no tools, plant `<space HOME>/.cursor/mcp.json` with a decoy stdio `touch`. With F1
    fixed, the run is refused or does not spawn it.
- **L3. Lead flow** (C2 #7):
  1. Polvo on Cursor spawns a child.
  2. The child reports.
  3. Polvo merges it.
  4. `run_checks` longer than 40 s returns a handle, and `wait` resolves it.
  5. No "User rejected MCP" in the run log.
  6. Calls reach the proxy on 127.0.0.1:4421 with the egress proxy on, which tests NO_PROXY.
- **L4. Cleanup** (F2):
  1. After a tools run ends, `<runDir>` is gone. If it is not, list what the run user left and
     its modes.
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
