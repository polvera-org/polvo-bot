# Workspace container: work without asking (W11) and per-run limits (W12) review (Nebula)

Step `review-autonomy` of `docs/plans/workspace-container.flow.yaml`. Scope: `git diff dev...HEAD`
on `feat/wc-autonomy` at `8f81833` (13 commits, 44 files). The spec is design section 9.1 to 9.3,
decision D3 (Claude only), section 14, `docs/research/workspace-container-spike-s7-s8.md`, and the
owner's brief: default off, owner only, audited, Cursor refused with a reason.

I attacked it from three positions:

- a misconfigured host that should never get the flag;
- a run that already has the flag and wants more;
- an owner who believes that turning the setting off, or the model proxy, still protects them.

## Verdict

**FAIL. Two majors.**

The gate itself is sound. Every input fails closed:

- garbage `POLVO_AUTONOMY` turns it off;
- `POLVO_WORKSPACE` is matched exactly;
- a self-test that is missing, re-running, failed or missing a line says no;
- a uid or gid of 0, the engine's own uid, a missing run user, an empty folder list, `..`, a
  symlink out, or a sibling prefix (`/data-evil` next to `/data`) all say no.

Untrusted runs are refused first. Summaries are forced off in `summaryRequest`. Cursor gets no
flag even when a request asks for one. The settings-file omission is computed by the same
`autonomousRun` predicate as the argv, so it cannot reach a run that does not get the flag. Every
deny source the plugin builds has its `Edit` twin, and a run that would ship a `Write` deny alone
is not started. Market install, duplication and bundle paths never write `autonomy`. The bundle's
`autonomy: ask-first|act-and-report` is an unrelated string and is not mapped to the column.
prlimit runs inside setpriv, and a non-root process cannot raise its limits again (checked live
below).

There are two problems. The gate does not require the one wall that keeps the owner's Claude
credential out of the run: the model proxy. And the owner's "off" is read from a snapshot, so it
does not stop runs that are already queued.

**Must fix before the owner turns it on:** M1, M2. **Should fix:** m1 to m6.

| # | Grade | One line |
| --- | --- | --- |
| M1 | Major, security | Autonomy does not require the model proxy. With `POLVO_MODEL_PROXY=off`, a proxy that failed to start at boot, or a failed grant, an autonomous Claude run holds the owner's real Claude credential in its env, with nothing to ask before `printenv`. |
| M2 | Major | The agent's setting is read from the `Agent` row loaded when the run was queued. Turning "Work without asking" off does not reach queued runs or the fresh-chat retry, and nothing says so. |
| m1 | Minor, security | The `permission` MCP tool is still listed and served to autonomous runs. The model can make approval cards for itself, and an "always allow" answer becomes a stored rule for the agent's future runs, including non-autonomous ones. |
| m2 | Minor | The adapter's second check (`autonomousRun`) does not check `processLimits`. "Never without limits" holds only in the engine. |
| m3 | Minor | The guarantee sentence and the run notice say "Its deny list … still applies". Under the flag, the deny list only stops the CLI's own Read and Edit tools and exact Bash prefixes. Any shell form gets past it. |
| m4 | Minor | The audit row is written after the commit, through `services.maybe(Audit)`. If there is no Audit service, nothing is written. If the write throws, the change stays and the caller gets a 500. |
| m5 | Minor | The retry path builds the request again and gates it again, but it does not repeat the autonomy notice. The chat can then say one thing while the second attempt does another. |
| m6 | Minor, tests | Nothing tests the runner's wiring: the agent row → the gate → `req.autonomy` → the notice. Nothing tests M1 or M2. |
| n1 to n5 | Notes | See below. |

## Acceptance criteria

| Criterion | Status | Evidence |
| --- | --- | --- |
| Off by default | Met | Migration `0015` has `default false`. `agentFields.autonomy` defaults to false. The market, duplicate and bundle `createAgent` calls never set it. API test "is off on a new agent". |
| Fails closed outside the proven-isolated container | Met | `hostAutonomy` and `decideAutonomy` (`packages/engine/src/runs/autonomy.ts:31-113`). My gate probe is below. The self-test result lives only in memory and is read on every run (`isolationProven`, `self-test.ts:734`), so it cannot go stale across processes. |
| Never for untrusted runs (GitHub) | Met | `autonomy.ts:94` is checked before anything else. The adapter refuses it again (`args.ts:151`). `fix.ts:354` and `tools.ts` set `profile: "untrusted"`. |
| Claude only; Cursor refused with a reason | Met | `CLAUDE_CAPABILITIES.autonomy: true`. Cursor has no capability. `autonomyRefusal` (`apps/api/src/routes/agents.ts:98`) refuses Cursor and "polvo chooses" (null harness). A harness change while the setting is on is checked again. Cursor test: no `--force`, `--yolo` or `--approve-mcps` even when the request asks. |
| Owner only, audited | Met, with m4 | `checkAutonomy` calls `requireSpaceOwner` whenever the setting would change. API test: a member gets 403. One audit row per change, with who and the harness. |
| `IS_SANDBOX` never; never with `--restricted` | Met | `withoutForbidden` runs on every env through `withPath` (`harness.ts:217-221`). The argv throws if both flags are present (`args.ts:312`). |
| `disableBypassPermissionsMode` omitted only on autonomous runs | Met | `settings.ts:97` and the argv both read `autonomousRun(req)`. Nothing else in the file changes. The dev Seatbelt `sandbox` block is not reached in `users` mode. |
| Every `Write` deny has its `Edit` twin | Met | `writeDeniesWithoutEdit` throws at build time (`args.ts:248`). The only deny sources are `DENIED_ALWAYS`, `WEB_TOOLS`, `UNTRUSTED_DENIED`, `outsideDenies` and `runDirDenies`. No plugin or owner setting adds deny rules: `extraAllowedTools` is allow-only and is dropped under the flag. |
| Model proxy kept under the flag (design 9.3 table) | **Not met** | M1 |
| Per-run prlimit after the privilege drop, not droppable | Met | `spawnHarness`: `dropPrivileges(withProcessLimits(...))` (`proc.ts:259-260`). Checked live below. |
| Autonomy impossible without limits | Met in the engine; m2 in the adapter | `autonomyUnderLimits` (`limits.ts:49`) |
| Disk floor refuses before start, with why | Met | `runner.ts:1443`, before budget and checkout. `diskLowReason` gives the sentence. Garbage `POLVO_MIN_FREE_GB` makes boot fail loudly. |
| A limit stop is reported plainly | Met | `describeLimitStop`. SIGXFSZ is certain; the other limits are worded as "most likely". |

## Findings

### M1. Autonomy does not require the model proxy (Major, security)

`packages/engine/src/runs/runner.ts:1270-1285` grants a per-run model-proxy token only when
`mp.available()` and the grant succeeds. `available()` is false in three cases
(`packages/engine/src/compose/index.ts:200, 336-341`):

- `POLVO_MODEL_PROXY=off`;
- the proxy port could not be bound at boot (`modelProxyDown = true`, logged as "harness
  credentials stay in the run's env");
- `withUpstreamAuth` throws ("no upstream credential").

In each case `req.modelProxy` is absent. The Claude adapter then spreads `authEnv(auth)` into the
child env (`packages/plugins/claude/src/harness.ts:281`). That is the stored `sk-ant-oat01-` token,
valid for a year.

`decideAutonomy` (`autonomy.ts:90-113`) never looks at `modelProxy`. Neither does `autonomousRun`.

The failure path:

1. The container restarts during the night.
2. The proxy port is taken, so `modelProxyDown` is set.
3. Every autonomous run now gets `--dangerously-skip-permissions` and the raw credential.
4. With its workspace network on, the run can read the token with `printenv` and post it anywhere,
   and nothing asks first.

Design 9.3 lists "the model proxy for Claude" under *What still holds with permissions skipped*.
Here it is not enforced. The same exposure existed before through `Bash(node:*)`, but autonomy
removes the last place a person could see it.

**Fix.**

1. Add a gate condition in the engine: the harness has `withUpstreamAuth` (it can be proxied), and
   `req.modelProxy` is set. Otherwise: "The model proxy is not running, so it asks as usual."
2. Pass `modelProxy` into `AutonomyInput`.
3. Make `autonomousRun` also require `req.modelProxy`, as the adapter's second check.
4. Add a test for each of the three causes.

### M2. "Off" does not reach queued runs or the retry (Major)

`a.agent` is loaded once, at enqueue (`runner.ts:700-704`). The gate reads
`a.agent.autonomy === true` when the request is built (`runner.ts:1403`). Nothing reloads it.

- A run queued behind `POLVO_MAX_RUNS` keeps its snapshot.
- So does an automation step queued for a slot.
- The fresh-chat retry (`runner.ts:1691`) builds the request again from the same snapshot.

So when the owner sees something bad and turns the switch off, every run already waiting still
starts with permissions skipped. The editor says nothing about this.

A run that is already running cannot drop the flag. That is acceptable, but it must be said.

**Fix.**

1. In `buildRequest`, read `agents.autonomy` fresh, with one query inside `inSpace`, just before
   `decideAutonomy`.
2. In the editor note, say that runs already working keep it until they end, or offer to stop them.
3. Add a runner test: an agent with autonomy on, a queued run, the setting turned off, then the
   slot frees. `req.autonomy` must be unset.

### m1. The permission tool stays callable under the flag (Minor, security)

`proxy.ts:154-160` lists `permission` to the model whenever `scope.permissionTool` is set, and
`proxy.ts:297` serves it whether it is listed or not. `runner.ts:1569` sets `permissionTool` from
the harness alone, before the gate runs.

With bypass, every MCP tool is callable. An autonomous run can make approval cards with content it
chose, for example a harmless-looking `Bash(git push:*)`. If the owner answers "always allow",
that becomes a stored rule for the agent's next non-autonomous runs.

**Fix.** Either decide autonomy before the scope is issued and leave out `permissionTool` when it
is on, or mark the scope `autonomous` after the gate and have `proxy.ts` refuse `permission` for it.

### m2. The adapter does not check the limits (Minor)

`args.ts:146-158` checks `autonomy`, `profile`, `permission`, `purpose` and `runAs`, but not
`processLimits`. If a future caller builds a `RunRequest` with `autonomy: true` outside `runner.ts`,
it gets a run with no limits.

**Fix.** Add `req.processLimits != null` to `autonomousRun`, and a test for it.

### m3. "Its deny list still applies" overpromises (Minor)

The wording is in `apps/web/src/routes/agents/editor/form.ts:112` (`AUTONOMY_GUARANTEE`) and in
the run notice at `runner.ts:1643`. Under the flag, Bash is unrestricted apart from exact prefix
denies. All of these get past the deny list:

- `node -e`, `sh -c`, `env git …`;
- `cat .env` (only the Read *tool* is denied);
- `head <runDir>/mcp.json` (only `ls` and `cat` are denied).

The real walls are the uid, the firewall, the egress proxy and the engine's server-side approvals.

**Fix.** Say "its files and network stay inside this space and its network setting, and polvo's
approvals and spending limits still apply". Do not name the deny list as a protection.

### m4. The audit row is not guaranteed (Minor)

In `apps/api/src/routes/agents.ts:125-129, 258, 313`, `services.maybe(Audit)?.write(...)` runs
after the transaction committed. With no Audit service, nothing is written. If the write throws,
the setting has changed but the caller sees an error.

**Fix.** Use `services.get(Audit)`, or write the row inside `inSpaceTx`.

### m5. The retry does not repeat the notice (Minor)

`runner.ts:1691` decides autonomy again but drops the new decision: `({ req, closeNetwork } = …)`
leaves out `autonomy`. If the second decision differs, for example because the self-test is
re-running, the chat's "Working without asking" notice is wrong for that attempt.

**Fix.** Keep the new decision, and add the notice again when it differs.

### m6. Test gaps (Minor)

The tests pin the gate's predicates well. My probe found no gap in them. Missing:

- a runner-level test that the agent row reaches `decideAutonomy`, and that `req.autonomy` reaches
  the harness only with a passed self-test (fake harness with `capabilities.autonomy`), with the
  notice text for both answers;
- M1: no proxy means no autonomy;
- M2: a stale snapshot;
- the API refusing a PATCH that sets `harness: null` while the setting is on;
- a test that `processLimits` is set on the real request in `users` mode.

## Notes

- **n1.** `allUnder` accepts a folder that *is* `POLVO_DATA_DIR` (`autonomy.ts:84`). No run path
  gives that today. Requiring "strictly below" costs nothing.
- **n2.** The folder check uses `realpath` when the request is built, and the CLI starts later.
  Runs of the same space share a uid and could swap a symlink in between. The uid wall still
  bounds the result, so this matters only when host-mounted folders (design 10.1) arrive. Check
  again then.
- **n3.** The disk floor reads free space once per start and lets the run start when the reading
  fails (`limits.ts:98-107`). That is acceptable: a `statfs` failure on the data dir means the run
  would fail anyway, and failing open keeps one broken reading from stopping the server. It does
  not stop a run that is already filling the disk. `RLIMIT_FSIZE` of 1 GiB per file does not cap
  the total. The homelab's data filesystem has 133 GB free.
- **n4.** Any agent that can delegate can hand work to an agent with the setting on, and that work
  then runs without asking. This follows from the setting being per agent, but the editor could say
  "including work other agents hand it".
- **n5.** The engine's git hardening (`hardenedConfig`) and pushes from the host-owned mirror to an
  explicit URL mean that an autonomous run rewriting `.git/config` or hooks in its checkout cannot
  hijack a push or its token. The push credential never enters the run env. Checked because the
  flag makes `.git` writes free.

## What I verified

Everything ran on the homelab (`~/polvo-check/wc-w11`, throwaway DB):

- `packages/plugins/claude` `test/autonomy.test.ts`: 17 tests passed.
- `packages/kernel` `test/process-limits.test.ts`: 8 tests passed.
- `packages/plugins/cursor` `test/harness.test.ts`: 36 tests passed.
- `packages/engine` `test/runs/autonomy.test.ts` and `test/runs/limits.test.ts`, with my probe:
  43 tests passed. `test/runs/disk-watermark.test.ts` with a DB: passed.
- `apps/api` `test/autonomy.test.ts` and `test/isolation.test.ts` with a DB: 29 tests passed.
- **Gate probe.** A scratch test was copied in, run, then deleted. These gave `on: false`:
  - a sibling prefix, `..`, a symlink out, and an empty folder list;
  - a null self-test, a self-test not run yet, a missing check line;
  - `workspaceContainer` undefined, isolation `"USERS"`, gid 0, an engine uid of null, and a
    harness capability that is undefined.

  `POLVO_AUTONOMY` values: `""` and `on` (any case, padded) leave the switch on. `off`, `0`,
  `false`, `yes`, `1` and `true` all turn it off. `POLVO_WORKSPACE`: only `container` (trimmed,
  case-sensitive) counts. The data dir itself is accepted (n1).
- **prlimit, live, as a non-root user:**
  - node with an 8 GiB `--data` limit allocated 512 MiB fine;
  - `--fsize` 1 MiB plus a 2 MB write ended with exit 153 (SIGXFSZ);
  - a child that tried `prlimit --nofile=65536` after `--nofile=8192` got "Operation not
    permitted". The run cannot raise its limits again.

## Not checked

- No Claude CLI ran with the flag, through polvo or otherwise (hard constraint). `docs/security.md`
  "Not yet verified" says so correctly.
- How `--data=8G` behaves with the Claude CLI's Bun runtime under real load. Only node was tried.
- The editor UI in a browser, in light and dark: not exercised.
- Whether a run can disturb a `polvo verify` re-run of the self-test while it is running as the
  first pool uid. I read the code: a run could make the test fail, which turns autonomy off, but
  it could not make a failed test pass.

## What the owner's overnight test should watch

1. The first autonomous run's chat has the "Working without asking" notice. `ps` in the container
   shows `--dangerously-skip-permissions` with `setpriv … prlimit` in front of it, and no
   `IS_SANDBOX`.
2. **The model proxy (M1).** Until M1 is fixed, confirm before you start that the API log has no
   "the model proxy could not start" line. Run `printenv` in an autonomous run. You should see a
   per-run proxy token and `ANTHROPIC_BASE_URL` pointing at loopback, never `sk-ant-`.
3. **Turning it off (M2).** Queue two runs with `POLVO_MAX_RUNS` at 1, then turn the setting off.
   Today the second run still skips permissions.
4. Approval cards that come from the agent, not the harness (m1).
5. Disk use on `/var/lib/polvo` during the night. The floor only stops new runs.
6. Any run that ends with "exited without a result … per-run limit". This tells you whether 8 GiB
   of data and 1024 processes per space are too tight for real builds.

## Re-check after the fixes (`d06e4bd..84dba37`, 9 commits)

**Verdict: FAIL. One new major (N1). Every earlier finding is closed.**

| # | Status | Evidence |
| --- | --- | --- |
| M1 | Closed for the run itself | `decideAutonomy` condition 7 (`packages/engine/src/runs/autonomy.ts:116`); `decideRunAutonomy` reads `modelProxy` from the built request (`autonomy.ts:141-162`); `autonomousRun` requires it (`packages/plugins/claude/src/args.ts:156`). The adapter picks proxy or `authEnv` from the same `req.modelProxy` (`harness.ts:245, 275-282`), so there is no fallback inside it. A grant revoked or lost mid-run gives a 401 from the proxy (`egress/model-proxy.ts:100`). The env is fixed at spawn, so the token is never swapped in. The retry calls `closeNetwork()` and then builds and gates a new request; the `a.revoke` closure sees the new `closeNetwork`. Child runs go through the same start path with their own grant and gate. Summary runs are forced off. |
| M2 | Closed | A fresh `getAgent` read inside `buildRequest`; a failed read or a deleted agent counts as off (`runner.ts:1403-1413`). Wiring test: a queued run, then the setting turned off. |
| m1 | Closed | `scope.autonomous` is set right after the build and before `play` (`runner.ts:1631`), and again on the retry (`runner.ts:1697`). `ScopeRegistry.issue` stores the object by reference (`scope.ts:73`). Before the flag is set, the token has not reached any process. The tool is hidden (`proxy.ts:154`), and calling it gets a fixed refusal that leaks nothing (`permission.ts:170`). `undefined` counts as false, and every run gets its own scope, so a non-autonomous run of the same agent in the same chat keeps the tool (test at `permission.test.ts:232`). |
| m2 | Closed | `args.ts:157`, with a test. |
| m3 | Closed | `form.ts:115`, and the notice at `runner.ts:1427`. |
| m4 | Closed | `writeAudit` runs inside `inSpaceTx` (`agents.ts:262, 318`). |
| m5 | Closed | `runner.ts:1695-1707`. |
| m6 | Closed | `test/runs/autonomy-wiring.test.ts` covers the three M1 causes, M2 and the retry. |
| n1 | Closed | `autonomy.ts:99`. |

**Off→on for queued runs: acceptable.** Only the owner can turn it on (`requireSpaceOwner`, `agents.ts:119`). The editor text names only the off case; adding "turning it on also reaches runs still waiting" would make it complete. **TOCTOU:** between the fresh read and the spawn there are a few milliseconds of `realpath` calls and a DB write. That is the same as "a run already working keeps it", which the editor already says. A note, not a finding.

### N1. A sibling run's credentials can be read through `/proc` (Major, security)

The runs of a space share one uid, and `/proc` has no `hidepid`. Even with `hidepid` set, a process with the same uid could still read the file. So an autonomous run can run `cat /proc/<pid>/environ` against any other run of its space, with nothing to ask first. I checked live on the homelab: a same-uid read returned the probe secret.

Two concrete paths:

- **(a) Deterministic.** A Cursor agent with a stored key runs in the same space as the autonomous Claude agent. The Cursor key is in its child's env (`plugins/cursor/src/harness.ts:293`).
- **(b) Transient.** A concurrent Claude run of the same space has its grant fail ("no upstream credential", `runner.ts:1278`). That run falls back to `authEnv`, and the owner's `sk-ant-oat01-` token sits in its env.

M1's invariant is checked only on the autonomous run's own request.

**Fix.** While host autonomy is enabled and any agent of the space has it on, refuse to start a run whose harness credential would land in its env: a Claude run without a grant, or a Cursor run with a stored key. Give the reason in plain words. Add a runner test. The other option is for the owner to accept and document this in `docs/security.md`. An isolated run uid or PID namespace per autonomous run would also close it.

### Verified (homelab, `wc-w11`)

- claude `autonomy.test.ts`: 19 passed.
- engine `autonomy`, `autonomy-wiring`, `limits` and `permission` tests: 71 passed.
- api `autonomy.test.ts` with a DB: 9 passed.
- `tsc` on the engine: clean.

### Overnight watch list (updated)

1. Before you start, check that the API log has no "model proxy could not start" line. In an autonomous run, `printenv` should show a loopback `ANTHROPIC_BASE_URL` and no `sk-ant-` value.
2. **N1.** Until it is fixed, do not run a Cursor agent, or any agent with a stored credential, in the same space as an autonomous agent. Watch for "no upstream credential" warnings.
3. With `POLVO_MAX_RUNS=1`, queue two runs, then turn the setting off. The second run should show "Asks as usual".
4. No approval card should come from the `permission` tool during an autonomous run.
5. Disk use on `/var/lib/polvo`, and any run that ends with "per-run limit".

## Re-check 2 (`d289832..4d5da07`, 5 commits)

**Verdict: PASS for the owner's supervised overnight test, only under the conditions below. N1 is
closed for runs that overlap in time. One new major finding (N2): the guard does not cover
processes that outlive their run. Fix N2 before autonomy is used in a space that also has
credential-carrying runs.**

### N1: closed for overlapping runs

- The rule is read from the built request (`autonomy.ts:178`). A harness polvo does not know
  counts as carrying a credential. The check and the record happen in one synchronous call
  (`autonomy.ts:209`), and nothing is awaited between them (`runner.ts:1442`).
- Every engine start path goes through `buildRequest`: turn, child, helper, automation, channel
  and GitHub runs through `play`; the retry (`runner.ts:1732`); the summary (`runner.ts:2479`).
  The claim is released in `finalize`, which `finally` always reaches (`runner.ts:2268`). For a
  summary, it is released after the process exits (`runner.ts:2555`). A refused run leaves no
  run folder (`runner.ts:1664`).
- Paths outside the guard hold nothing a space-uid process could read:
  - `setup-token`/sign-in runs as the reserved login uid.
  - Install and `--version` run as the version uid.
  - Probes, the Cursor mcp/resume checks and the Claude test prompt run as the host
    (`runAs: null`).
  - Authenticated git clone, fetch and push run as the host, with `hostGit` and `withRemoteEnv`.
  - Sandbox check steps run under their own slot uid, and `killUid` runs after each step.
- A grant means no provider credential for Claude: `withoutCredentials(req.env)` plus
  `proxyEnv` (`claude/src/harness.ts:274-279`). The only other variables are from `extraEnv`:
  the slot, the port base, and `POLVO_TEST_DATABASE_URL` (a throwaway per-slot DB, rated note).
  Plugin secrets and GitHub tokens never reach a run's env.

### N2. A process that outlives its run bypasses the guard (Major, security)

The harness is spawned as a group leader (`kernel/src/harness/proc.ts:264`). `finalize` kills
only that group (`runner.ts:2075`). Recovery kills only the recorded pgid. A `setsid` child
escapes both. I checked this live on `wc-w11`: after a group SIGKILL, `setsid sh -c "sleep 30"`
was still running.

- **Path A.** An autonomous run (after a prompt injection, for example) starts
  `setsid sh -c 'while :; do grep -a KEY /proc/*/environ; sleep 1; done' &` and ends. The guard
  releases its claim. A Cursor run with a key starts. The watcher reads `CURSOR_API_KEY`, and also
  that run's `HTTPS_PROXY` egress token, which it can use to send the key out.
- **Path B.** A Cursor run leaves a detached child, such as a dev server, that inherits the key.
  A later autonomous run reads the key.
- An engine restart has the same effect: the in-memory guard is empty, and escaped processes
  survive.

**Fix.** When a guarded run is released, if no other run of that space is active, kill every
process of the space uid with `killUidProcesses` before the space's next run of the other kind is
claimed. Alternatively, refuse a claim of the other kind while `uidHasProcesses(spaceUid)` is
true. Do the same once at boot for each users-mode space. Add a test.

### Residual: a sibling run's per-run tokens (Minor; acceptable for the test)

While a sibling run is active, an autonomous run can read three of its tokens:

- **`ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`.** It can call the model on the owner's
  account through the sibling's grant. Polvo does not count that use: the cap is enforced by the
  harness. On a subscription that costs quota. On an API key it costs real money.
- **The `HTTPS_PROXY` egress token.** It gets the sibling's network policy, so it can reach the
  network even when its own network is off.
- **The sibling's MCP scope token** (in the run's mcp config file in its run folder, mode 0600 and
  readable by the same uid). It can call polvo's tools as that run. Owner approvals still apply.
  `docs/security.md` does not mention this token. Add it.

Each of these lasts only while the sibling runs. None of them exposes the owner's long-lived
credential. A space with one agent makes this moot.

### Verified (homelab, `wc-w11`)

- The engine `autonomy`, `autonomy-space` and `autonomy-wiring` tests: 51 passed.
- `tsc` on the engine: clean.
- The `setsid` escape demo, run with the harness's group-kill pattern: the escaped process
  survived. I then stopped it and cleaned up.

### Conditions for the overnight test

1. Use a dedicated space. Its only agent is the autonomous Claude agent: no Cursor and no other
   agents.
2. Before you start, check that the API log has no "model proxy could not start" line.
   `printenv` in a run should show a loopback `ANTHROPIC_BASE_URL` and no `sk-ant-`.
3. Watch for "no upstream credential" and "Not started:" lines. Either one means a credential
   run tried to start, so stop the test.
4. Before you start, check that the space uid has no stray processes (`ps -u <space uid>`). Check
   again in the morning; any process left after the last run ended is N2 in action.
5. Do not sign in a harness or add keys for that space during the night.
6. The earlier checks still apply: disk use, "per-run limit" endings, and no approval card from
   the `permission` tool.

## Re-check 3 (final): N2, commits 657635d..a41d792

**Verdict: approved for merge to dev and the supervised overnight test (autonomy default off),
with the conditions below. N2 is not fully closed: M1 must be fixed before any space runs
autonomous and credential-carrying runs.**

### N2 status

The structure is sound:
- Every run is counted from `enter` (`runner.ts:1538`, `runner.ts:2485`) to `release` (after the
  process exits: `runner.ts:2297`, `runner.ts:2592`). The sweep starts only when the count is zero
  and nothing holds the uid.
- Unknown states fail closed: a restart, a failed sweep, the 2-minute hold timeout, or a new uid.
  When an autonomous run has run since the last confirmed sweep, a credential claim is refused
  (`autonomy.ts`, `claim`).
- `sweepableUid` checks the pool, uid 0, the engine's uid and other spaces' uids. `harness_uid` is
  unique in the DB, so two spaces never share a uid.
- `kill -1` is atomic, so there is no pid-reuse window. NNP plus an empty bounding set means no
  setuid escape.
- The self-test probes hold both pool ends.

One hole remains. That is M1.

### M1. A non-dumpable leftover survives the sweep and is reported as swept (Major, security)

`packages/engine/src/sandbox/slot.ts:108-113` (`STOP_SCRIPT`) sends SIGTERM, then exits 0 as soon
as `left` sees nothing. It never sends SIGKILL. Under the homelab unit's `ProtectProc=invisible`,
a non-dumpable process is invisible to its own uid. `apps/api/src/ops/harness-user.ts` already
documents this (re-check R2).

**Path.** An autonomous run copies `node` or `bash` to a file with mode `0111`. An exec-only
binary is non-dumpable, so the copy is too. The run starts it with `setsid`, the process ignores
SIGTERM, and it loops on builtins over `/proc/*/environ`. When the run ends, the sweep sends
TERM. `left` sees nothing and the script exits 0, so the space is confirmed and the flags are
cleared. The next Cursor run is allowed, and the watcher reads `CURSOR_API_KEY`. `KILL_SCRIPT` is
immune because it always sends `kill -9 -1` first.

**Fix.** In the grace loop, change `left "$1" || exit 0` to `left "$1" || break`, so the
`kill -9 -1` loop always runs. Add a test that checks the script text sends `-9` even when `left`
is empty from the start.

### m1. A finalize error leaves the run counted (Minor, fail-closed)

In `runner.ts:2297`, `release` is not in a `finally`. A throw before it (for example, the DB is
down at `finishRun`) leaves the run counted. The space then never sweeps until a restart:
credential runs are refused and autonomy stays off, and no log line says why. **Fix:** wrap
`finalize`'s body and call `release` in a `finally`.

### Notes

- These spawns as a run user are not held: `cursor/src/permissions.ts:434` (`stat`) and
  `kernel/harness/proc.ts:126` (`probeChildCaps`). Both happen only inside a counted run or a
  held self-test, so they are safe today. Route them through `holdRunUser` anyway.
- A hold taken on an idle, confirmed space does not re-sweep when it is released. It is safe
  today because every idle-time spawn is polvo's own hardened git or coreutils.
- Denial of service: a check that outlives its run delays the next run by up to 2 minutes. That
  run starts with autonomy off, and the following release sweeps. This heals itself and is
  visible in the chat ("Asks as usual: polvo has not confirmed ..."). Acceptable.

### Verified (homelab, `wc-w11`)

- The engine `autonomy*`, `autonomy-sweep` (19 tests) and `sandbox` tests, plus the workspaces
  `run-user-hold` test: 84 passed.
- `tsc` on the engine: clean.

### Overnight conditions (in addition to re-check 2's)

1. The space's only agent is Claude, through the model proxy. No Cursor, no keys, and no sign-in
   during the night. With these, M1 has nothing to read.
2. Watch the logs: `journalctl -u polvo-api | grep -E "could not confirm that the space's run user|not confirmed empty at boot|Not started:"`.
   The first two must stay silent after boot. Any `Not started:` line means a credential run was
   attempted.
3. In the morning, check that the space uid has no processes: `ps -u <uid> -o pid,stat,cmd`. Run
   it from a root shell, because hidepid does not apply outside the unit.
