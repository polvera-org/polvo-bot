# ACP harnesses — review (Nebula)

Branch `feat/acp`, diff `origin/dev...feat/acp`. Read against `acp.plan.mdx`, `acp.design.md`,
spikes 2/3a/3, `docs/security.md`. Verified by reading code and tests only (no tests, builds or
installs run here, per the brief). Anything not proven in code is marked **unverified**.

## Verdict

**Do not ship as is (changes required).** The ACP core is sound: hardening fails closed on every
new/resume/load, the prompt is never sent before it, options are picked by kind only, `auto`
refuses without the service, the MCP token never reaches argv/env, the npm and agy installs are
pinned and hash-checked, and the defaults for existing users are unchanged (new plugins off,
`transport: cli`, `approvals: ask`). Three things block:

1. **H1** — polvo (CAP_CHOWN, umask 0007) chowns/chmods by path inside folders the run group can
   write: a symlink swap re-owns an arbitrary polvo-reachable file to the run group. Reachable by a
   space's own run user as soon as Codex or Antigravity is switched on.
2. **H2** — Antigravity writes inside its folder without asking, so a `read` run is not read-only,
   and the "ask mode sees every control-file write" premise is false for agy.
3. **H3** — the Claude CLI pin moves to 2.1.332 for every existing `cli` user with O-1 still open.

The fixes are local (one file each for H1/H2, a pin decision for H3). Medium findings can follow.

## Contract check (plan decisions)

| Decision | Status | Evidence |
| --- | --- | --- |
| Base library + one plugin per agent; Claude keeps id `claude`, `transport` default `cli` | met | `claude/src/plugin.ts` `transportFromSettings`, default `cli` |
| Host sets and verifies mode (+model) on every new/load/resume, fail closed, no retry | met (gaps L1, L2) | `acp/src/session.ts:235-255`, `hardeningFailed` → `retry:false` + kill; prompt only after `harden` true (`:329`) |
| Only `allow_once` / `reject_once` ever answered | met | `bridge.ts:126-132`; tests `bridge.test.ts:57,80,85` |
| Permission requests through today's cards | met | `engine/src/tools/permission.ts` `askRequest` shared by MCP tool and `createRunPermissions` |
| Cancel = group kill, next turn resumes | met; Codex gap honest in README, not in prod health (L4) | `kernel/src/harness/duplex.ts:129-136` |
| Codex adapter = ACP org's; pins exact | met | `codex/src/pin.ts`, lockfiles: 30/115 packages, all `integrity`, all `registry.npmjs.org`, none with install scripts (checked by parsing both lockfiles) |
| Approvals `ask` default; `auto` = host answers allow_once, logged, no bypass flag on ACP | met on ACP; widened to `cli`-served Claude runs (L3) | `acp/src/settings.ts:21`, `bridge.ts:36-41,92-93,143-146` |
| Nothing blocks Sandcrab (transport sees no pid/path) | met | `HarnessTransport` in `duplex.ts:25-36` |
| Untrusted/fork stay on `cli` | met | `acp-harness.ts:64` `staysOnCli` |
| Prompt cache: `instructions` session-stable, `context` framed with nonce | met | `engine/src/runs/instructions.ts`, `kernel/src/harness/context.ts`, Cursor `prompt.ts` uses the same nonce |
| Repo control files stripped, `.agents` added to pinned strip | met functionally; unsafe as implemented (M1) | `acp/src/local.ts:128-170`, `workspaces/src/pinned.ts` |
| Antigravity read runs refuse changes | **not met** (H2) | `antigravity/src/profile.ts:159`, README "asks before … every write outside the folder" |

## Findings

| # | Sev | Where | Problem / failure scenario | Fix |
| --- | --- | --- | --- | --- |
| H1 | **high** (security) | `packages/acp/src/local.ts:51-69` (`own`, `makeHome`), `:101-107` (`makeLinks`) | The container runs polvo with `umask 0007` and CAP_CHOWN (`deploy/workspace/entrypoint.sh:224`). `mkdir(leaf,{recursive,mode:0o2770})` creates every missing level 2770, group = run gid (setgid inherited from `stateDir`, `ensureHarnessState`). Only afterwards are parents chmod-ed 2750, and then `chown`/`chmod` run **by path, following links**. Scenario A (one shot per space): first Codex run of a space with an API key creates `<stateDir>/codex` (2770) and `home`; a run-user process already alive in the space (a Claude run, an injected agent, a Codex leftover) watches `<stateDir>` (group r-x) with inotify, `rmdir home`, `ln -s /var/lib/polvo/<master key or DB> home`; `own(leaf)` then chowns the target to `polvo:<run gid>` and chmods it 2770 → the space's run user reads/writes polvo's own data → every space's secrets. Same for `<stateDir>/antigravity/conversations`. Scenario B (every agy run): `<runDir>/agy-gemini` is 2770; `makeLinks` → `makeHome(<gemini>/antigravity-cli)` re-chowns/chmods an existing leaf inside it by path; the runDir is traversable by the run group and its path is predictable from the run id. The code comment at `:56-60` names this exact risk but only half-closes it. | Never let a folder be group-accessible before polvo owns and checks it: make each level non-recursively with mode `0o700` (umask cannot add bits), `lstat` it (must be a dir, not a link), then `chown`/`chmod` — ideally through an fd opened `O_DIRECTORY|O_NOFOLLOW` (`fchown`/`fchmod`). For an existing leaf whose parent the run group can write, refuse or `lstat`-check and use the fd. Make `makeLinks` create links only in folders still 0700, then open them up. `makeRunTmp` (`engine/src/runs/run-dir.ts:40-60`) is the house pattern. Add the race test (T1). |
| H2 | **high** (security/spec) | `packages/plugins/antigravity/src/profile.ts:159`; `packages/acp/src/bridge.ts:81` | agy in `default` asks before commands, tool calls and writes **outside** the folder only (plugin README "Modes"; spike 3 A3 tested only outside writes). Writes inside the workdir never reach `session/request_permission`, so bridge step 3 cannot see them and nothing else enforces `permission: "read"` (no OS-level read-only: only `autonomy.ts:129` mentions read). (a) A `read` agent on agy edits the checkout. (b) Design Risk 3 accepted mid-run control files because "in `ask` mode the owner sees each command"; on agy the model writes `.agents/hooks.json` or `.agents/mcp_config.json` with no card at all, and agy reloads hooks "whenever workspaces change" (spike 2 G4, same-session effect **unverified**) → commands run without asking in `ask` mode. The next run's strip removes it, so persistence is limited to the run. | Short term: refuse `permission: "read"` runs on agy (`retry:false`, clear message) or use agy's `plan` mode for read runs if a spike shows it forbids writes. Both modes: watch `tool_call`/`tool_call_update` in `events.ts` — any call whose path/locations/diff names a control file (`.agents`, `.gemini/config.json`) kills the run (`fatal(...,false,true)`); a write `tool_call` in a read run kills it too. Correct the plugin facts ("Asks before every … file change" is not true inside the folder). |
| H3 | **high** (regression risk) | `packages/plugins/claude/src/pin.ts:12` | The `claude` recipe is shared by both transports, so every existing `cli` user moves from 2.1.322 to 2.1.332. Spike 3 lists O-1 ("cli transport on 2.1.332") as **still open**; the README still says behaviour was checked on 2.1.322 (`claude/README.md:10,93,167,177`). Security-relevant cli assumptions verified only on 2.1.322: Write-deny needs its Edit twin, deny rules hold under `--dangerously-skip-permissions` (spike S8), the dev sandbox refusals, `--permission-prompt-tool`. A silent change there weakens the autonomy boundary for current users. | Before merge: re-run the S7/S8 and permission-tool checks (and the 22 README prompts) on 2.1.332 and update the README, **or** keep `CLAUDE_CLI_PIN` at 2.1.322 and give `acp` its own CLI recipe/pin until O-1 is done. |
| M1 | medium (security) | `packages/acp/src/local.ts:128-153` (`removeControlPath`), `:206-207` (`cleanup`), `:104` (`makeLinks` rm) | polvo deletes recursively by path inside trees the run user writes (the checkout; the 2770 per-run homes). `engine/src/runs/run-dir.ts:8-11` (review N1) forbids exactly this: another run of the space (same uid) — or a Codex command that outlived its cancel, which knows `HOME=<runDir>/codex-user` — swaps a sub-folder for a link mid-walk and polvo's `rm -r` deletes polvo-owned data elsewhere; for `.gemini/config.json` the `lstat(.gemini)` → `rm` gap deletes any `config.json` polvo can reach. Also (**unverified**) in users mode polvo has no CAP_DAC_OVERRIDE: a `.agents/` the run user made 0700 cannot be emptied → `EACCES` → every later agy run is refused until someone cleans it by hand; per-run cleanup likewise fails silently (non-fatal). | Do the strip as the run user (as the Codex launch script already does for CODEX_HOME): a constant `/bin/sh -c 'rm -rf -- "$@"'` with paths as arguments via `dropPrivileges`, or reuse `workspaces.removeDirectory` / `removeRunDir`. Per-run cleanup: leave it to the engine's `removeRunDir` (already run-user-first) instead of `rm -r` here. Prefer `mkdtemp` names per attempt for per-run homes (Cursor's `makeRunHome`) so a retried attempt never reuses folders a run user had. |
| M2 | medium (security) | `packages/plugins/{codex,antigravity}/src/profile.ts` `permissionPrompt: true`; `claude/src/acp-harness.ts:153`; `engine/src/runs/execute.ts:204`; `engine/src/tools/proxy.ts:165` | `permissionPrompt` now means "the host answers prompts", but the engine still reads it as "offer the MCP `permission` tool". Every ACP session (and Claude fork/computer runs served by `cli` under `transport: acp`) gets `permission` in `tools/list`. ACP agents never use it; only the model can. The model can raise forged cards (`tool_name: "Bash"`, `input.command: "npm test"`) whose "always allow" creates rules that later runs match without asking; on Codex/agy with `approvals: auto` the call itself is approved unasked. (Serving it by name is pre-existing, `proxy.ts:308`; advertising it to these agents is new.) | Split the flag: `permissionPrompt` (MCP tool) vs. e.g. `hostPrompts` for duplex harnesses, or set `scope.permissionTool` only for non-duplex harnesses. Test T7. |
| M3 | medium (security hygiene) | `packages/engine/src/harness-login/file.ts:155-163`; `packages/plugins/codex/src/profile.ts:124-134` | Sign-out removes only `codex/login/auth.json`. The persistent `CODEX_HOME` (`<stateDir>/codex/home`, run-writable 2770) keeps `logs_2.sqlite`, which spike 3 found holding 96 JWT-shaped strings and set-cookies. After sign-out (e.g. to drop an account), later runs of the space — any harness, same uid — can still read those tokens. Spike 3 asked for CODEX_HOME to be "0700, run user only, removed with the run"; the design keeps it for resume. | On Codex sign-out also remove `CODEX_HOME`'s `log*`/`*.sqlite` logs (as the run user), or keep logs per run (`CODEX_HOME` with only `sessions/` linked to state, like agy's `conversations`). Say in the README that sign-out does it. |
| L1 | low | `packages/acp/src/session.ts:226-233` | After `set_config_option` the mode is checked only from `ctx.current`, which only notifications update. If the model change moves the mode and the agent reports it only inside the response's `configOptions`, hardening passes. | Read `modeOf`-style the response's `configOptions` (`id/category === "mode"`) and update `ctx.current` before the final check. |
| L2 | low | `packages/acp/src/bridge.ts:135-152` | The bridge answers requests that arrive before hardening finished and after a mid-turn fatal (it never looks at `hardened`/`failed`). In `auto` that is an allow before the mode was verified, or during the kill window. | Pass a `ready()`/`failed()` view into `answerPermission`; refuse unless hardened and not failed. Test T3. |
| L3 | low | `packages/engine/src/runs/request.ts:260`; `packages/plugins/claude/src/acp-harness.ts:159` | With `transport: acp` and `approvals: auto`, fork/computer runs are routed to `cli` but still read `approvals` → the gate may grant autonomy → `cli` runs with `--dangerously-skip-permissions`. The setting's help says "Used with the ACP transport"; the plan says no bypass flag on this path. Same gate as the agent switch, so not a new boundary, but wider than the owner was told. | Have `approvalsAskGate` ignore runs that `staysOnCli`, or say in the help that it also feeds the gate for CLI-served runs. |
| L4 | low | `packages/plugins/codex/src/plugin.ts:230`, `CODEX_FACTS` | Cancel gap is stated in README; health adds it only in development. In production a leftover Codex command lives until the space's **last** run ends — a busy space may never reach that. Not stated on the page. | Add one line to `CODEX_FACTS`/health for users mode; consider a per-run cgroup or uid sweep on cancel when no other run of the space is Codex. |
| L5 | low | `packages/acp/src/bridge.ts:135` | `answerPermission` says "never throws" but nothing catches a throw from `profile.describe`/`appTool`; the SDK then answers the agent with a JSON-RPC error, whose handling is per agent. | `try/catch` → `answerFor(options, false)`. |
| L6 | low | `packages/acp/src/local.ts:110-122` | The climb stops at the first `.git` or after 64 levels; the design's bound "never outside polvo's data folder" is not implemented. A workdir that is not a checkout under a data dir inside a git repo (development) strips `.codex`/`.agents` from the developer's own folders up to that repo root. | Stop at `dataDir` (pass it in) as well as at `.git`. |
| L7 | low (unverified) | `packages/plugins/antigravity/src/profile.ts:111-114` | `appTool` falls back to the title (`Run mcp_polvo_<t>`) with no `kind === "other"` check. If agy ever titles a shell command `Run <command>`, a command that is exactly `mcp_polvo_<granted tool>` would pass step 1 with no card. | Require `kind === "other"` (spike: MCP calls are `other`) for the title fallback. |
| L8 | low | `packages/plugins/codex/src/profile.ts:86-100` | CODEX_HOME cleaning is a deny-list in a run-writable, persistent folder. Anything Codex loads from CODEX_HOME that is not on the list (e.g. `shell_snapshots/` sourced before commands — **unverified**) survives into the next run. | Allow-list instead: keep `sessions/`, the sqlite state, `auth.json` link; remove everything else at launch. |

## Test gaps that matter

1. **T1** `local.ts` race: pre-plant a symlink at a `make`/`perRun` leaf whose parent is group-writable (and simulate the swap between `mkdir` and `own` via injected fs ops) → assert polvo never `chown`/`chmod`s through a link and that no folder is ever group-writable before it is polvo's and checked.
2. **T2** agy read run: fake agent emits a `tool_call` kind `edit` inside the workdir with **no** permission request → run must end fatal (today it succeeds). Same for a `tool_call` naming `.agents/hooks.json` in an edit run.
3. **T3** a `session/request_permission` sent before `set_mode` is answered, with `approvals: auto` → must be `reject_once`.
4. **T4** cancel arriving while `harden` awaits `set_mode` → `FAKE_ACP_RECORD` has no `session/prompt`.
5. **T5** `set_config_option(model)` whose response reports `mode: auto` → fatal `retry:false`, no prompt.
6. **T6** `profile.describe` throws / `permissions.allowed` throws → the agent gets `reject_once`, never a JSON-RPC error, never an allow without a notice.
7. **T7** proxy `tools/list` for a scope from a duplex harness does not contain `permission`.
8. **T8** Claude `transport: acp`, `approvals: auto`, fork or computer run → asserted behaviour (no autonomy, or documented autonomy).
9. **T9** strip in users mode with a run-user-owned 0700 `.agents/` and a mid-walk swap → no host deletion outside the checkout; a clear refusal (or success as the run user).
10. **T10** Codex sign-out → no credential-bearing files left readable in `CODEX_HOME` (or the documented exception).

Not a unit test but owed before merge: the O-1 live check of `cli` on 2.1.332 (H3).

## Pushback 1 (raw-credential guard for Codex/agy `auto`) — opinion

Not merge-blocking. Runs of one space share one run uid, so a Codex/agy `auto` run can read a
concurrent credential run's environment only inside the same space, i.e. the same owner's other
vendor credential, and only through the egress allowlist. The gate-autonomous Claude path, which
is the one that loses its card review, is still kept apart from credential runs. What does change
the picture is H2 and the Codex cancel gap: an agy run can act without cards even in `ask`, and a
Codex command can outlive its run, so "unasked" is a property of more than `auto`. Track it as a
follow-up together with L4 (key the guard by harness id and treat any duplex run with
`approvals: auto` or a live Codex leftover as unasked), and revisit before Codex/agy are switched
on by default.

## Follow-ups (after the blockers)

- M1–M3, L1–L8 above.
- O-12 (connectors with a `setup-token` token) before untrusted moves to ACP.
- Codex sandbox: `read-only` + no bwrap means every allowed escalation runs unsandboxed; say so
  under the `auto` warning for Codex specifically.
- Redactor has no Google OAuth shapes (`ya29.`, `1//`): agy token text in an agent error or stderr
  tail would not be masked (`engine/src/redact/patterns.ts`).
- `binaryPath` settings of Codex/agy are executed by the probe as polvo's own user (no run user),
  as for Claude/Cursor today; worth restricting to installed paths in the container.

## What was verified

- Read every non-doc file in the diff that touches ACP, permissions, sign-in, install, instructions
  and the API routes; followed `RunPermissions` into `execute.ts`/`scope.ts`/`proxy.ts`, run-dir
  removal (`run-dir.ts`), state folders (`harness-state.ts`) and the container entrypoint (umask,
  capabilities).
- Parsed both committed npm lockfiles: every package has `integrity`, resolves on
  `registry.npmjs.org`, none has an install script; `npm ci --ignore-scripts` with a fixed env.
- agy recipe: tarball SHA-256 checked before unpack, binary SHA-256 after, URL built from the pin.
- Read the existing tests' names and bodies for hardening, bridge, strip, links, file sign-in and
  run-permissions; gaps listed above.
- Not run: tests, builds, installs, agents (per the brief). CI reported green on each merged step.

## Round 2

Fix range `41fd5fb0..f6ffa295` (11 commits, merged by `f6ffa295`). Verified by reading the diff,
the touched code paths and the new tests only; nothing was run here (CI run 45718491764 reported
green on the fix branch).

### Verdict

**Do not ship yet — one round-1 blocker is untouched: H3.** Every finding the fix batch claims
(H1, H2, M1, M2, M3, L2, L4, L5, L7) is closed or closed with a stated residual. The fixes add one
new medium (N1, false-positive kills on agy), one low (N2) and one note (N3). Once H3 is closed (O-1 live check on
2.1.332 with the README updated, or `cli` kept on 2.1.322 with its own pin), the verdict is
**ship with follow-ups** (list at the end).

### Round-1 findings

| # | Status | Evidence / what is left |
| --- | --- | --- |
| H1 | **closed** | `local.ts:167` `makeKept` / `makeClosed` / `openFolders`: each missing level is made `0700` non-recursively (`mkdirClosed`), then owned with `fchown`/`fchmod` through an `O_RDONLY\|O_DIRECTORY\|O_NOFOLLOW` descriptor (`ownFolder`, `:125`) before the next level is made inside it. No chown/chmod/mkdir by path remains in a folder the run group can write: every parent at the time of the call is host-only (runDir `0710`, stateDir and `<plugin>/` `2750`, the per-run folders still `0700` while links go in). Race mkdir→open: the parent is host-only, so nothing can be swapped in between; an `EEXIST` level (made meanwhile, or an existing kept home) is still opened `O_NOFOLLOW` and a link fails with `bad_path`. Existing run-writable kept leaf (`<stateDir>/codex/home`, `2770`): its parent is `2750`, so the leaf itself cannot be replaced; a run-owned leaf is re-owned to polvo, which is harmless. Per-run folders an earlier attempt left are removed first (`removeRunFolder`, `:99`), then made new. Development (no run user): no chown, `chmod` through the fd, `rm -r` on the host's own folders — fine. Residual (note): `O_NOFOLLOW` covers the last component only; safety rests on "every ancestor is host-only" being true by construction. Cheap belt-and-braces: after `open`, `fstat` the parent (or `lstat` each ancestor below the state/run root) and refuse if group/other-writable or not polvo's. Tests T1 added (`local.test.ts` "never owns or opens a folder through a link…", "no folder is group-writable…"). |
| M1 | **closed (one low left, N2)** | Checkout strip: `removeInCheckout` (`local.ts:270`) runs `/bin/rm -rf -- <abs path>` as the run user through `execCapture` → `spawnHarness` → `setpriv --clear-groups … --no-new-privs` (no shell; paths are absolute from `resolve`, plus `--`: no argument or option injection through workdir/extra-folder names). Afterwards the host only `lstat`s (`present`). Per-run folders and cleanup: `find -P <dir> -xdev -mindepth 1 -delete` as the run user, then as the host, then `rmdir` — same pattern as `removeRunDir`; cleanup never throws. Hostile repo bricking: **not possible from repo content** — checkouts are made as the run user and git stores no folder modes, so every path in a checkout is deletable by its owner. It **is** possible from inside the space: any run of the space (any harness, a prompt-injected agent) can `chmod 0500 .agents` (or `0000`); `rm -rf` as the owner then fails, and every later Codex/agy run of that workspace is refused until someone fixes it by hand. See N2 for the error text and the fix. |
| M2 | **closed for Codex/agy; residual is low** | `hostPrompts` split: Codex (`codex/src/profile.ts`), agy (`antigravity/src/profile.ts`), Claude ACP profile (`claude/src/acp.ts`) set `permissionPrompt: false, hostPrompts: true`. Listing needs `scope.permissionTool` (`proxy.ts:165`); serving refuses `hostPrompts && !permissionTool` (`proxy.ts:312`). Codex/agy runs can neither list nor call `permission`; test `run-permissions.test.ts` covers list + call + no pending card. Residual: `acp-harness.ts:155` keeps `cli.capabilities.permissionPrompt`, so with `transport: acp` and the `permissionTool` setting on (default on in development, off in production) every run of that harness — ACP-served ones included — lists and is served `permission`. Severity **low**: same exposure Claude `cli` runs with that setting already have (the model sees `mcp__polvo__permission` there too), cards still go to the owner, `auto` does not auto-approve this tool. Smallest fix: decide per run, not per harness — an optional `Harness.permissionToolFor?(req): boolean` read at `execute.ts:206` (default: `capabilities.permissionPrompt`), and `acp-harness.ts` returns `staysOnCli(req) && cli.capabilities.permissionPrompt === true`. |
| H2 | **closed (read runs); watch has a medium false positive, N1** | Read runs: `harness.ts` `readRefusal` refuses `start`/`resume` (`failedHandle`, `retry: false`) and `prepare` (`AcpError refused_run`) before anything is spawned. Summary/compaction: `summaryRequest` is `permission: "read"` → `askSession` gets an error and no `result` → `null` → `summarize` falls back to `transcriptSummary`; `handOver` and writeups fall back to the record. One attempt per call, no loop, the chat does not fail (`summaries.ts:80-90, 196-255`). Watch: `session.ts:126` `watchCall` runs after `mapUpdate` on every `tool_call`/`tool_call_update` (not during `session/load` replay), ends the run with `fatal(..., retry=false, kill=true)`; engine `freshRetryAllowed` honours `refused`. Facts/help/manifest corrected. Residual (note): the watch acts on the agent's report, which may arrive after the write, so a planted `.agents/hooks.json` can be live for the gap before the kill; the next run's strip removes it. |
| M3 | **closed** | `removeStateFolder` (`engine/src/harness-login/file.ts:174`): every ancestor of `<stateDir>/codex/home` is polvo's `2750`, so the folder cannot be swapped; contents removed `find -P … -delete` as the run user then as polvo, then `rmdir` — same rules as M1. `signOutRemoves` paths are checked `isInnerPath` at recipe load. README states conversations go too; a continued chat fails `session/resume` before output and the engine starts fresh with the record (`execute.ts` `freshRetryAllowed`; assumes the adapter's not-found is not classified `retry: false` — **unverified**). Antigravity has no `signOutRemoves`: conversations kept, as intended. Low note: sign-out during a live Codex run of the space can leave files (`rmdir` → `ENOTEMPTY`), and `signOut` then throws after the login file is already gone; the owner sees an error, retry works. Consider refusing sign-out while a Codex run of the space is live. |
| L2 | **closed** | `bridge.ts` `decide` refuses unless `ready()`; `session.ts` passes `run.hardened && !run.failed && !run.cancelled`. Test T3 equivalent in `bridge.test.ts`. |
| L4 | **closed** | `codex/src/plugin.ts` health appends `CANCEL_WITH_RUN_USER` in production. |
| L5 | **closed** | `answerPermission` wraps `answerRequest` in `try/catch` → `reject_once`, logged, `deniedLast` set. Test T6 equivalent added. |
| L7 | **closed** | `antigravityAppTool` takes the title fallback only for `kind === "other"`. |
| H3 | **open (not in this batch)** | `claude/src/pin.ts:12` still 2.1.332 for every `cli` user; `claude/README.md:10,167,177` still "checked on 2.1.322"; O-1 still listed open (`:155`). Same fix as round 1. |
| L1, L3, L6, L8 | open (follow-ups) | Not touched by the batch. |

### New findings

| # | Sev | Where | Problem | Fix |
| --- | --- | --- | --- | --- |
| N1 | **medium** (functional; fails closed) | `packages/acp/src/bridge.ts:73` `unaskedCallProblem` → `stringsOf` (`:57`); `packages/acp/src/session.ts:126` | The watch matches control-file names in **any** string of the call: the title and every top-level string of `rawInput`. agy's edit `rawInput` is `{ Content, Path, toolSummary }` (`antigravity/test/profile.test.ts:277`, `test/support.ts:60-91`): the whole new file content and the model's own summary are scanned. An edit of `README.md` or `.gitignore` whose text says `.agents/` (or a `toolSummary` "ignore .agents/"), a `search` for `.agents`, or a command naming it (which agy asks for and the bridge would refuse cleanly) ends the run fatally, `retry: false`, chat turn lost. Plausible in any repo that documents Antigravity/agents. The tests only use `Content: "{}"`, so they do not catch it. | Match paths only, and only for the calls agy does not ask about: in `unaskedCallProblem` skip `execute` and `other` (asked → bridge step 4 handles them), and check only `view.locations[].path`, `view.diff?.path`, and the profile's path fields of `rawInput` — e.g. `unaskedWrites.paths?(view): string[]`, agy returning `rawInput.Path` (+ any `TargetFile`/`Destination` keys spike data shows). Never `Content`, `toolSummary`, title or command text. Add a test: an edit of `notes.md` with `Content: "see .agents/hooks.json"` and `toolSummary: "mention .agents"` goes on; an edit with `Path: ".agents/hooks.json"` still kills. |
| N2 | low (availability within one space; error clarity) | `packages/acp/src/local.ts:270` `removeInCheckout`, `:300` message | A run-user-owned `.agents`/`.codex` with mode `0500`/`0000` (made by any run of the space) cannot be emptied by `rm -rf` as its owner → every later Codex/agy run of that workspace refused. The message names the path but not why: the `execCapture` result (exit, stderr tail) is discarded and the cause is "it is still there". | As the run user, before `rm`, give the owner rights back on a real folder (not a link): `find -P <path> -type d -exec chmod u+rwx {} +`, then `rm -rf -- <path>`. Put the delete's error/stderr tail (redacted) into the `AcpError` cause and add a hint: "remove it from the workspace, or reset the workspace". |
| N3 | note | `packages/acp/src/session.ts:117` | When the watch kills on a `tool_call_update`, the matching `tool` start event already emitted stays without its `end` (events of the killing update are dropped, `fatal` does not run `closeOpenTools`). Same as every other `fatal` path in `session.ts` (only `finish` closes tools), so not new in kind; whether the engine closes dangling tools itself is **unverified**. | Emit `closeOpenTools(...)` before the fatal error in `watchCall`, or let `fatal` close open tools. |

### Updated follow-up list (after H3)

1. N1 — narrow the agy watch to path fields of unasked kinds (before agy is switched on by default).
2. M2 residual — per-run `permissionToolFor(req)` for Claude `transport: acp`.
3. N2 — chmod-then-delete as the run user; clear refusal text.
4. N3 — close open tools on a watch kill.
5. H1 note — assert ancestors are host-only after `open` (defence in depth).
6. M3 note — refuse or defer Codex sign-out while a Codex run of the space is live.
7. Round-1 L1, L3, L6, L8; round-1 follow-ups (O-12, Codex sandbox wording, Google OAuth redaction shapes, `binaryPath` probe as polvo, Pushback 1 guard keyed by harness).
