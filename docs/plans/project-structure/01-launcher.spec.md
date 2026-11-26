# Steps 1 and 2: service keys and the `Launcher`

Status: spec, not built. It turns steps 1 and 2 of
[`../project-structure.design.md`](../project-structure.design.md) into work an implementer can
do without asking. Read against `origin/dev` at `91c0a4be`.

Paths are relative to the repository root. `sandcrab:<path>` is a path in the sibling repository
`sandcrab`. A file marked **new** does not exist yet. Line numbers are those of `91c0a4be`.

---

## Goal

1. `RunNetwork` and `RunPermissions` are service keys of `@polvo/kernel`, beside the other
   eleven. No package that is not a harness imports `@polvo/kernel/harness` for them.
2. Every process polvo starts goes through one interface, `Launcher`, in
   `@polvo/kernel/harness`. Today's code (setpriv, prlimit, choom, the user-namespace filter,
   the run-user holds, the uid sweep, crash recovery by pid) sits behind it as the local
   launcher, with the same behaviour. A Sandcrab launcher can replace it later without a caller
   changing.
3. The engine's gates ask the launcher what it guarantees instead of reading the self-test.
4. A lint rule fails any new spawn site outside the local launcher.

## Non-goals

- No new package, no package rename, no change to `Harness` contract v2, no database migration.
- No Sandcrab code, no daemon, no remote launcher.
- `StepRuntime` (`packages/engine/src/sandbox/runtime.ts`) is not folded into the `Launcher`.
- `POLVO_ISOLATION=users` is not removed. No firewall, seccomp, image or `install.sh` change.
- Plugins still see `RunRequest.runAs` and host paths, and still `chown` the files they write
  (`packages/plugins/claude/src/files.ts:33`, `packages/plugins/cursor/src/files.ts:140-173`,
  `packages/acp/src/local.ts:149`). That is file ownership, not process launch; Sandcrab deletes
  it. After this step a plugin builds no command line that names a uid and reads no pid.
- The egress proxy, the model proxy, the tool proxy and the credential broker do not move.

---

## Step 1: `RunNetwork` and `RunPermissions` join the service keys

### What the code does today (the "not verified" item, verified)

- A service key is `{ id }` (`packages/kernel/src/kernel.ts:27`). The scoped proxy a plugin gets
  in `enable` looks only at `key.id` (`packages/kernel/src/runtime/scoped-services.ts:138-180`):
  `noteUse(key.id)` audits an id missing from `manifest.uses.services`, and `wrap` binds a
  service to the space only when its id is in `SPACE_BOUND_SERVICES` (line 23). The file a key
  is defined in plays no part.
- Neither `run-network` nor `run-permissions` is in `SPACE_BOUND_SERVICES`. Both pass through
  unwrapped today and will after the move.
- `RunPermissions` is read through the scoped proxy, in `enable`
  (`packages/plugins/claude/src/plugin.ts:231`, `codex/src/plugin.ts:184`,
  `antigravity/src/plugin.ts:167`), and each of the three manifests declares `RunPermissions.id`
  (`claude/src/plugin.ts:256`, `codex/src/plugin.ts:197`, `antigravity/src/plugin.ts:124`).
- `RunNetwork` is read in a tool call (`packages/plugins/research/src/tools.ts:369`).
  `ToolCallContext.services` is the raw container, not the scoped proxy
  (`packages/engine/src/tools/steps/context.ts:35`), so nothing is audited and the research
  manifest's `services: []` (`packages/plugins/research/src/plugin.ts:174`) stays correct.
- The plugin conformance suite checks declared services through the audit rows
  (`packages/kernel/src/testing/conformance/plugin.ts:192-204`); it has no list of key ids.

**Result:** the move changes no behaviour, no manifest and no conformance check. The comments in
both files ("so the engine can provide it without a change to the plugin-facing service list")
describe a list that exists only as prose, in `docs/writing-a-plugin.md:80-82`. That prose
changes; nothing else does.

### Changes

1. `packages/kernel/src/services.ts`: append the contents of
   `packages/kernel/src/harness/run-network.ts` and `run-permissions.ts`
   (`RunNetwork`, `RunNetworkService`, `RunPermissions`, `RunPermissionsService`,
   `RunPermissionRequest`), keys with the other `serviceKey` lines at the top. `RunProfile` is
   already there (line 86). Replace the "It lives in `@polvo/kernel/harness`" paragraphs with
   one line each saying plugins read the key with `services.maybe`.
2. Delete both files. Remove their two export blocks from
   `packages/kernel/src/harness/index.ts:39-44`. `packages/kernel/src/index.ts:14` already
   re-exports `services.ts`.
3. **No compatibility re-export** from `@polvo/kernel/harness`. Two import paths for one key is
   what the step removes, and the typecheck finds every importer.
4. Do not add either id to `SPACE_BOUND_SERVICES`. Binding would be a behaviour change
   (`network`, `profile` and `allowed` are synchronous and would need `SYNC_METHODS`), and the
   only callers are the engine's own.

Importers to change, `@polvo/kernel/harness` to `@polvo/kernel` (split the import where the
line also takes a process helper):

| File | Names |
| --- | --- |
| `packages/engine/src/compose/index.ts:19` | `RunNetwork`, `RunPermissions` |
| `packages/engine/src/runs/types.ts:3` | `RunNetworkService` |
| `packages/engine/src/tools/permission.ts:21` | `RunPermissionRequest`, `RunPermissionsService` |
| `packages/acp/src/bridge.ts:11` | `RunPermissionRequest` |
| `packages/acp/src/profile.ts:13` | `RunPermissionsService` |
| `packages/plugins/claude/src/plugin.ts:14` | `RunPermissions` |
| `packages/plugins/claude/src/acp-harness.ts:21` | `RunPermissionsService` (keeps `failedHandle`) |
| `packages/plugins/codex/src/plugin.ts:11` | `RunPermissions` |
| `packages/plugins/antigravity/src/plugin.ts:8` | `RunPermissions` |
| `packages/plugins/research/src/tools.ts:20` | `RunNetwork` |
| `packages/plugins/research/test/security.test.ts:7` | `RunNetwork`, `RunNetworkService` |
| `packages/plugins/claude/test/acp.test.ts:20`, `acp-computer.test.ts:12` | the two types (keep `failedHandle`, `AGENT_BIN_DIR`) |
| `packages/plugins/codex/test/support.ts:11`, `packages/plugins/antigravity/test/support.ts:6` | the two types |
| `packages/engine/test/tools/permission-shape.test.ts:6`, `run-permissions.test.ts:6-7` | key and types |
| `packages/acp/test/support.ts:5` | the two types |

### Tests

No new test. `packages/kernel/test/robust.test.ts` (undeclared-service audit), the three ACP
plugins' conformance tests and `packages/engine/test/tools/run-permissions.test.ts` already
cover the behaviour and must pass unchanged apart from the import line.

### Docs, in the same commit

- `packages/kernel/README.md:297`: move the `RunPermissions` row out of the
  "`@polvo/kernel/harness` exports" table into the services section, with a `RunNetwork` row.
- `packages/acp/README.md:12`: the import line.
- `docs/writing-a-plugin.md:80-82`: add `run-network` and `run-permissions` to the id list.

### Acceptance

- `grep -rn "RunNetwork\|RunPermission" packages apps --include='*.ts' | grep "kernel/harness"`
  prints nothing.
- `grep -rn "kernel/harness" packages/plugins/research` prints nothing.
- `node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/dev` is green.

Size: 2 files deleted, 1 grown, 18 import lines, 3 docs. Risk: low. One commit, one branch.

---

## Step 2: current state

### What starts a process today

Read at each call site. "As" is the user of the child. "Held" means the site takes a run-user
hold (`holdRunUser`) so the space sweep cannot kill it.

| # | Site | Starts | As | Env, cwd, limits | Life, stop | Needs back | Launcher |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `packages/kernel/src/harness/run.ts:61` (`runHarnessProcess`), called by `plugins/claude/src/harness.ts:363`, `plugins/cursor/src/harness.ts:482`, `cursor/src/mcp-check.ts:270` | the harness CLI, prompt on stdin, stdin closed | `req.runAs` (space uid, null in development) | `prepared.env` exact; cwd `req.workdir`; `req.processLimits` by prlimit; oom 800 when a run user | long; group TERM then KILL after `killGraceMs`; not held (it is the run the guard counts) | stdout lines, stderr tail, exit, `pid` and `command` for recovery | **now** (2a) |
| 2 | `packages/kernel/src/harness/duplex.ts:85` (`runHarnessDuplex`), called by `packages/acp/src/local.ts:504,561` | an ACP agent, stdin open | as 1 | as 1 | long; `end()`, settle, group kill | lines both ways, exit, `pid` | **now** (2a) |
| 3 | `packages/kernel/src/harness/proc.ts:465` (`execCapture`) from plugins: `claude/src/harness.ts:467,482,530`, `cursor/src/harness.ts:579,654,667,693,763`, `antigravity/src/recipe.ts:92` | `--version`, `auth status`, `--list-models`, a test prompt, `tar` | the app's user | built env, temp HOME; no limits | one-shot, 10 to 300 s timeout, group kill | stdout, stderr tail, code | **now** (2a), `host` identity. See finding F1 |
| 4 | `execCapture` with `runAs`: `packages/acp/src/local.ts:90` (`find`, `rm`, `chmod` before and after a run), `plugins/cursor/src/permissions.ts:434` (`stat`) | file helpers | the run user | `PATH` only, cwd `/` | one-shot, 10 to 60 s | ok, stderr | **now** (2a). Deleted by Sandcrab |
| 5 | `packages/workspaces/src/proc.ts:103` (`exec`, under `git`, `util`, `hostGit`; 124 calls in the package) | git, mkdir, ln, rm, chmod, find, tee | `runAs` of the call, or the app | hardened git env, cwd given or `/` | one-shot, 60 s default; **KILL of the child only, no process group**; stdout cap 64 MB; held | stdout bytes, stderr, code, overflow | **now** (2b) |
| 6 | `packages/engine/src/checks/index.ts:233` | the owner's check command, `/bin/sh -c` | the space uid | `o.env` exact, cwd the checkout | minutes; TERM, KILL after grace, abort signal; held | tail of both streams, code, signal, why it ended | **now** (2c) |
| 7 | `packages/engine/src/sandbox/slot-procs.ts:91` (`run`) and its callers in `slot-dirs.ts`, `slot-cache.ts`, `slot-copy.ts:118,178,238` | slot housekeeping and each sandbox step | a slot uid, or the space uid for git reads (held) | slot env, `SLOT_LIMITS` by prlimit; a step also in a network namespace (`netns.ts`) with `allowUserNamespace` | one-shot; group KILL on timeout, abort and exit | merged output tail, code, timedOut | **now** (2c) |
| 8 | `packages/engine/src/sandbox/slot-copy.ts:45-46` (`pipeline`) | `git archive` piped into `tar`, and the pack pipeline | space uid into slot uid | git env, tar env | one-shot, 5 min; both groups killed; held | both exit codes, stderr tails | **now** (2c) |
| 9 | `packages/engine/src/sandbox/slot-procs.ts:20,33,48` (`killUidProcesses`, `stopUidProcesses`, `uidHasProcesses`), used by `runs/runner.ts:96`, `apps/api/src/purge.ts:156`, `apps/api/src/ops/harness-user.ts:31`, `apps/api/src/compose/harness.ts:57,81` | a `sh` script that signals every process of a uid, as that uid | the uid being cleared | `PATH` only | one-shot, 30 s | true when none is left | **now** (2c): this is `sweep` |
| 10 | `packages/engine/src/recovery/processes.ts:35,58,94` | `ps`, then `kill(-pid)` | the app | `PATH`, `LC_ALL` | at boot | stopped, gone, mismatch, unknown | **now** (2c): this is `reap` |
| 11 | `packages/engine/src/harness-login/session.ts:585` | the CLI's sign-in command in a terminal (`script`) | the reserved sign-in uid | recipe env, cwd `/`, egress grant of its own | up to 10 min; stdin written; group TERM then KILL | both streams as text, close | **now** (2d) |
| 12 | `packages/engine/src/harness-login/file.ts:56,70,177` | `sh -c test`, `cat` into an open file, `find -delete` | sign-in uid, space uid, the app | `PATH` | one-shot | ok; bytes into a file | **now** (2d) |
| 13 | `packages/engine/src/harness-install/installer.ts:199,237`, `recipes.ts:68,199`, `npm.ts:115` | `find -delete`, `<cli> --version`, `gpgv`, `tar`, `npm ci` | the reserved check uid for `--version` and its HOME; the app for the rest | built env | one-shot, 30 to 600 s | stdout, code | **now** (2d) |
| 14 | `packages/engine/src/isolation/probes.ts:406-563`, `proc.ts:206` (`probeChildCaps`) | node one-liners, `cat /proc/self/status`, `unshare` | pool uids, a slot uid, the sign-in uid | `PATH`, cwd `/` | one-shot | stdout, code | **now** (2e) |
| 15 | `packages/engine/src/sandbox/netns.ts:52,55`; `isolation/probes.ts:240` | `ip`, `unshare`, the step, from inside the namespace launcher script | already the slot uid | inherited | with the step | nothing | **never**: text that runs inside a child the launcher started. Deleted with `netns.ts` |
| 16 | `packages/kernel/src/testing/fake-harness.ts`, `packages/plugins/github/src/testing/*`, `packages/kernel/bin/*.mjs`, every `test/` folder, `scripts/`, `apps/web/vite.config.ts` | git, fakes, tooling | the developer | | | | **never**: tests and tooling. The lint rule skips them |

Other facts the design rests on:

- The privilege helpers are stateless. `dropPrivileges` (`proc.ts:85`) returns the command
  unchanged when `runAs` is null. "Isolation `none`" is the engine handing out no run user, not
  a mode of the spawn code.
- The network of a run is not set at spawn. `deploy/workspace/polvo.nft` allows each pool uid
  the three proxies on loopback and nothing else; only sandbox steps get a network of their own,
  through `StepRuntime`.
- The hold registry is module state in the kernel (`run-user-holds.ts:14`), filled by the
  engine (`runs/runner.ts:111`). `execCapture` and `spawnHarness` take no hold; `workspaces`,
  checks, the slot copy and the self-test do.
- `RunHandle.pid` and `command` (`packages/kernel/src/points/harness.ts:383-385`) are written to
  `runs.pid` and `runs.harness_command` (`packages/engine/src/runs/execute.ts:442`) and read by
  recovery (`recovery/index.ts:86`). No plugin sets them; only `run.ts:118` and `duplex.ts:137`.
- The gates read the self-test through two predicates in `isolation/self-test.ts`:
  `isolationProven` (line 330; used by `runs/autonomy.ts:119`) and `computerSelfTestPassed`
  (line 358; used by `runs/request.ts:301`). `runs/request.ts:263` and `runs/runner.ts:254`
  pass `deps.isolation` to them. Nothing else in the engine reads `deps.isolation`.
- `GET /api/instance/isolation` (`apps/api/src/routes/instance.ts:269`), the ops listener
  (`apps/api/src/ops/isolation.ts:131`) and `polvo verify` (`apps/api/src/ops/cli.ts:162`) read
  the self-test's report, line by line.

### Findings outside the scope

- **F1.** In the workspace container the health probe runs each harness CLI as the app's user
  (row 3): `createHarnessProbe` (`apps/api/src/compose/harness.ts:89`) calls `h.probe`, which
  calls `execCapture` with no `runAs`. The installer runs the same binary's `--version` as the
  reserved check uid for that reason (`packages/engine/src/harness-install/installer.ts:108-112`). The binary is
  pinned and checksummed, so the exposure is small. This spec keeps the behaviour and marks the
  sites; see Decisions needed, D3.
- **F2.** `scripts/ci-scope.mjs:59` (`ISOLATION_PATHS`) does not cover
  `packages/engine/src/checks/`, `harness-login/`, `harness-install/`, `recovery/` or
  `packages/acp/src/local.ts`, which all start processes as other users. Sub-step 2a adds them.

---

## Step 2: design

### Shape

```text
@polvo/kernel/harness
├── launcher.ts        new   the interface, its types, bindLauncher / currentLauncher
├── launch-spec.ts     new   a RunRequest and a PreparedRun to a LaunchSpec
├── local/             new   the local launcher: the only code that imports node:child_process
│   ├── index.ts             createLocalLauncher
│   ├── privileges.ts        from proc.ts: dropPrivileges, withProcessLimits, withOomScore, NO_USERNS, the bin paths
│   ├── process.ts           from proc.ts: the body of spawnHarness (own group, tail, cancel)
│   ├── exec.ts              bounded one-shot on top of process.ts
│   ├── holds.ts             run-user-holds.ts, moved
│   ├── sweep.ts             from engine sandbox/slot-procs.ts and slot-scripts.ts: the kill, stop and busy scripts
│   └── reap.ts              from engine recovery/processes.ts
├── proc.ts                  keeps eventQueue, binOutsideHomeError, describeLimitStop, execCapture (now a wrapper), ProcExit, ExecResult
├── run.ts  duplex.ts        call the launcher instead of spawnHarness
└── env.ts jsonl.ts context.ts watchdog.ts billing.ts   unchanged
```

`@polvo/kernel` keeps its two dependencies (`@polvo/base`, `zod`). `ISOLATION_PATHS` already
covers `packages/kernel/src/harness/`.

### The interface

```ts
// packages/kernel/src/harness/launcher.ts
import type { Readable, Writable } from "node:stream";
import type { ProcessLimits, RunAs } from "../points/harness.js";

/**
 * Who a process runs as. Made by the engine and passed on unread by everything else.
 * `host`: polvo itself, with polvo's files, network and privileges. For trusted programs on
 * input polvo chose (tar on a verified download, git in a mirror). Never isolated by any launcher.
 * `run`: something an agent controls or wrote. A launcher isolates it as far as it can and says
 * how far in `capabilities()`.
 */
export type LaunchIdentity =
  | { kind: "host" }
  | {
      kind: "run";
      /** Local launcher only: the OS user. Null: no run users (development). A sandbox launcher ignores it. */
      runAs: RunAs | null;
    };

export const HOST: LaunchIdentity = { kind: "host" };
export const runIdentity = (runAs: RunAs | null | undefined): LaunchIdentity =>
  ({ kind: "run", runAs: runAs ?? null });

/** A host folder the process may use, seen at the same absolute path. Folders do not nest. */
export interface LaunchFolder {
  path: string;
  mode: "ro" | "rw";
}

/** A service of the host the process may reach at `127.0.0.1:<port>`. */
export interface HostEndpoint {
  port: number;
  /** The host unix socket behind the port, when the service listens on one (the egress proxy for sandbox steps). */
  socket?: string;
}

export type LaunchNetwork =
  | { kind: "none" }
  | { kind: "endpoints"; endpoints: readonly HostEndpoint[] }
  | { kind: "open" };

interface LaunchBase {
  /** For logs and `reap`: `run:<runId>`, `check:<sessionId>`, `sign-in:<harness>`. Never a secret. */
  label: string;
  /** argv[0] is the program. No shell. Carries no secret. */
  argv: readonly string[];
  /** The exact environment. Nothing is inherited or added. */
  env: Readonly<Record<string, string>>;
  /** Absolute. Inside one of `folders`, or `/`. */
  cwd: string;
  as: LaunchIdentity;
  /**
   * What the process may read and write besides its program files. Required for `spawn` with a
   * `run` identity. Absent on `exec`: the launcher's whole view, which only the local launcher has.
   */
  folders?: readonly LaunchFolder[];
  /** Default `none`. What the process may reach, at most. */
  network?: LaunchNetwork;
  limits?: ProcessLimits | null;
  /** True: under memory pressure this process goes before the app. */
  oomVictim?: boolean;
  /** `tail` (default): the last 4096 characters arrive in the exit. `merge`: stderr is part of stdout. */
  stderr?: "tail" | "merge";
  /** Local launcher only; any other launcher ignores it. */
  local?: {
    /** The child may create a user namespace (the sandbox step launcher, `netns.ts`). Default false. */
    userNamespace?: boolean;
  };
}

export interface LaunchSpec extends LaunchBase {
  /** Written to stdin, which is then closed. Absent with `stdin: "open"`. */
  input?: string;
  /** `open`: stdin stays open and the caller writes through the handle. Default `end`. */
  stdin?: "end" | "open";
}

export interface LaunchExit {
  code: number | null;
  signal: string | null;
  /** Raw; the caller redacts. Empty with `stderr: "merge"`. */
  stderrTail: string;
  /** The program could not be started: `ENOENT`, `EACCES`. Null when it ran. */
  spawnError: string | null;
  /** The launcher's backend could not start anything. The process never ran; trying again may work. */
  unavailable: boolean;
}

export interface LaunchHandle {
  /** The process's output in order. One consumer. Ends when the output ends. */
  stdout: AsyncIterable<Uint8Array>;
  /** With `stdin: "open"`: writes are dropped once the process has gone. Otherwise both do nothing. */
  write(data: string | Uint8Array): void;
  end(): void;
  /**
   * Stops the process and everything it started: ask, wait `graceMs` (default 5000), force.
   * Resolves when nothing is left. Idempotent. Never rejects.
   */
  cancel(graceMs?: number): Promise<void>;
  cancelled(): boolean;
  /** Resolves after the process ended and stdout was fully delivered. Never rejects. */
  exit: Promise<LaunchExit>;
  /** False when the program could not be started. Known as soon as `spawn` returns. */
  started: boolean;
  /**
   * What to store so that `reap` can stop this process after a crash of the host. The one place a
   * pid leaves the launcher: recovery needs a durable name, and `runs.pid` and
   * `runs.harness_command` already hold it. A sandbox launcher returns null and finds orphans by label.
   */
  orphan: { pid: number; command: string } | null;
}

export interface ExecSpec extends LaunchBase {
  /** Required: `exec` is bounded. At the bound the tree is stopped as `cancel(killGraceMs)` does. */
  timeoutMs: number;
  /** Default 500. 0: force at once. */
  killGraceMs?: number;
  input?: string | Uint8Array | Readable;
  /** Stdout goes here instead of being captured. `exec` resolves after it was flushed. */
  output?: Writable;
  /** Default 8 MiB of captured stdout. */
  maxOutputBytes?: number;
  /** `kill` (default): over the cap the tree is stopped. `tail`: the last `maxOutputBytes` are kept. */
  overflow?: "kill" | "tail";
  /** Default 4096 characters of stderr tail. */
  maxStderrChars?: number;
  /** Each chunk as it arrives, before any cap. */
  onOutput?(chunk: Uint8Array, stream: "stdout" | "stderr"): void;
  /** Aborting stops the tree like the bound does. */
  signal?: AbortSignal;
}

export interface ExecOutcome {
  code: number | null;
  signal: string | null;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Stdout went over `maxOutputBytes`. */
  overflow: boolean;
  spawnError: string | null;
  unavailable: boolean;
}

export interface Capability {
  ok: boolean;
  /** Why not, in a sentence the owner reads. Null when `ok`. */
  reason: string | null;
}

export interface LauncherCapabilities {
  /** `local` today. For logs and `polvo verify`. */
  backend: string;
  /**
   * Proven in this process: a `run` process cannot read the app's environment, memory, database
   * or any file outside its folders, cannot reach the app's ports or any address but the host
   * endpoints, and cannot read, signal or change another space's processes and files.
   */
  isolation: Capability;
  /**
   * On top of `isolation`: what the agent's computer needs (shell, tool homes, a test database)
   * is walled off as well. Never ok while `isolation` is not.
   */
  computer: Capability;
}

export type ReapResult = "stopped" | "gone" | "mismatch" | "unknown";

export interface Launcher {
  /** A long-lived process. Throws `LauncherError("invalid_spec")` before anything starts; never otherwise. */
  spawn(spec: LaunchSpec): LaunchHandle;
  /** One bounded command. Rejects only with `LauncherError("invalid_spec")`. */
  exec(spec: ExecSpec): Promise<ExecOutcome>;
  /**
   * Stops everything running as `as`: ask, wait `graceMs`, force until nothing is left
   * (`graceMs: 0`: force at once). True only when confirmed empty. Rejects for `host`.
   */
  sweep(as: LaunchIdentity, o: { graceMs: number }): Promise<boolean>;
  /** After a crash of the host: stops what a `spawn` of an earlier process left for `label`, if it is certainly that. */
  reap(orphan: { label: string; since: Date; graceMs: number; pid?: number; command?: string }): Promise<ReapResult>;
  /** Read at every decision, never cached by the caller. */
  capabilities(): LauncherCapabilities;
}

export class LauncherError extends Error {
  constructor(readonly code: "invalid_spec", message: string) { super(message); }
}

/** The process's launcher. One host has one. Returns the function that puts the earlier one back. */
export function bindLauncher(launcher: Launcher): () => void;
/** The bound launcher. Before any `bindLauncher`: a local launcher that has proven nothing. */
export function currentLauncher(): Launcher;
```

### Invariants every launcher keeps

A Sandcrab launcher must pass the same conformance suite (below) for these.

1. **Exact env, no shell.** The process sees `env` and nothing else; `argv` is not re-parsed.
2. **Never throws at run time.** A program that cannot start, a crash and a dead backend arrive
   in `exit` or the outcome. Only a malformed spec throws, before anything starts.
3. **Nothing outlives the handle.** After `cancel` resolves, and after an `exec` resolves
   however it ended, no process the command started is left. Sandcrab's `bash` tool already does
   this for its own group (`sandcrab:docs/protocol.md`, "bash").
4. **Output is ordered and complete** up to the caps; `exit` resolves after the last byte.
5. **`host` runs on the host**, in every launcher: a sandbox launcher is built around a local
   one and hands it every `host` spec.
6. **At most what was declared.** A `run` process gets no folder and no network beyond the spec.
   A launcher that cannot enforce a part says so in `capabilities().isolation`, not at spawn.
7. **Folders at the same absolute path.** Claude Code and Cursor key their chats by path.
8. **`sweep` takes no hold and starts no `exec`** (it would wait for itself).
9. **No pid, uid or host path in anything a plugin receives** except `RunRequest` fields that
   exist today. `orphan` is read by `run.ts` and `duplex.ts` only.

### What stays inside the local launcher (Linux only)

`setpriv` and its flags, `prlimit`, `choom` and `RUN_OOM_SCORE`, the `NO_USERNS` seccomp filter
and `python3`, process groups and `kill(-pid)`, `ps` for recovery, the per-uid kill scripts, the
run-user holds, and `local.userNamespace`. On macOS `runAs` is always null and none of them run.

How the spec maps there:

| Spec field | Local launcher |
| --- | --- |
| `as: host`, or `run` with `runAs: null` | the app's own user, no wrapper |
| `as: run` with a `runAs` | `setpriv … -- python3 NO_USERNS -- [prlimit …] [choom -n 800] argv`, as `spawnHarness` builds it today (`proc.ts:358-360`) |
| `limits` | `prlimit`, inside the drop |
| `oomVictim` | `choom -n 800`, innermost, only with a `runAs` |
| `folders` | checked for shape (absolute, not nested, `cwd` inside one or `/`); not enforced. File modes and one uid per space are the wall |
| `network` | checked for shape; not enforced. `polvo.nft` gives each pool uid the three proxies and nothing else, whatever the spec says; `none` is therefore not enforceable for a pool uid, and each proxy still asks for a per-run token |
| `exec` with a `runAs` | holds that user from before the start until the tree is gone (`holds.ts`). `spawn` never holds: it is the run the guard counts |
| `sweep` | `KILL_SCRIPT` (`graceMs: 0`) or `STOP_SCRIPT`, as the uid, through `process.ts` directly. Refuses uid 0 and the app's own uid. Revised after cross-check: a `run` identity with `runAs: null` is the app's own user, so `sweep` rejects it as it rejects `host` and signals nothing; the conformance suite checks it |
| `reap` | `stopOrphanProcess`, unchanged; `mismatch` without `pid` and `command` |
| `capabilities()` | `backend: "local"`; `isolation` and `computer` are whatever the last `prove` callback answers, and not ok with "not checked" before one is set |

```ts
// packages/kernel/src/harness/local/index.ts
export interface LocalLauncher extends Launcher {
  /** Who earns the capabilities: called on every `capabilities()`. Set once, by the host. */
  prove(proof: () => Pick<LauncherCapabilities, "isolation" | "computer">): void;
}
export function createLocalLauncher(o?: {
  /** Tests: stand-ins for the util-linux binaries. */
  bins?: Partial<Record<"setpriv" | "prlimit" | "choom" | "python", string>>;
  /** Tests: a spawn that returns a ChildProcess-shaped emitter. */
  spawnFn?: SpawnFn;
}): LocalLauncher;
```

`users` and `none` are not options of the launcher. With `POLVO_ISOLATION=none` the engine hands
out no run user, so every identity has `runAs: null` and the launcher starts everything as the
app's user, on a Mac as on Linux. `prove` then answers with the same sentence
`hostAutonomy` gives today.

### Decisions

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| How code reaches the launcher | One bound launcher per process (`bindLauncher`, `currentLauncher`), set in `apps/api/src/compose.ts`. Factories that already take test stand-ins (`createEngine` deps, `createWorkspaces`, `createHarnessLogin`, `createHarnessInstaller`, `defaultSlotOps`, `defaultIsolationProbes`, `ProcessRunOptions`, `DuplexRunOptions`) take an optional `launcher` that defaults to `currentLauncher()` | A `launcher` field on `RunRequest`: a service object on a data contract every plugin copies. A service key: `Harness.probe` runs outside any space, where there are no services. Threading it through every call: 124 call sites in `@polvo/workspaces` alone. A process has one launcher by nature, and one resolution point cannot be forgotten at a call site, which matters once the launcher is a sandbox. The hold registry in the same folder already works this way |
| Identity | `host` or `run`, with `runAs` inside `run` | A scope name per space, slot and reserved user: Sandcrab's sandbox is per run, so it needs the intent, not the grouping. A grouping key can be added as an optional field when a launcher needs one |
| Who holds a run user | The launcher, on every `exec` with a `runAs`. Call sites stop calling `holdRunUser` | Leaving it to call sites: five of them today, each a chance to forget. New holds appear at rows 4, 7, 12, 13 and 14; a hold only waits for a sweep in progress, and those run inside a counted run or as a reserved uid nothing sweeps |
| Checks (row 6) | `exec`, not `spawn` | A check is bounded and its output is a tail; as an `exec` it is held without the caller knowing |
| Pipelines (row 8) | Two `exec`s joined by a `PassThrough` (`output` of one, `input` of the other) | A `pipe` method on the interface for one caller that Sandcrab deletes |
| Crash recovery | `orphan` on the handle and `reap` on the launcher; `RunHandle.pid` and the two columns stay | An opaque string now: needs a migration for a value only the local launcher has |
| `execCapture`, `workspaces` `exec`, `git`, `util` | Kept, with their signatures and result shapes, as wrappers over `launcher.exec` | Changing about 150 call sites to a new result type for no gain |
| `StepRuntime` | Stays the engine's seam for sandbox steps. Its local implementation stops applying the privilege drop itself (see 2c) | Folding it in: decided against in the plan |
| Capabilities | Two named guarantees with a reason each | The self-test's line ids on the interface: they describe one backend |

### `HarnessTransport` and what plugins see

`HarnessTransport` (`packages/kernel/src/harness/duplex.ts:25`) does not change. It is the
line-oriented view of a `LaunchHandle` that `runHarnessDuplex` builds for an ACP driver:

| `HarnessTransport` | From `LaunchHandle` |
| --- | --- |
| `lines` | `stdout` split on `\n`, a trailing `\r` dropped (what `readline` with `crlfDelay: Infinity` does today) |
| `write(line)` | `write(line + "\n")` |
| `end()` | `end()` |
| `kill(graceMs)` | `cancel(graceMs)` |
| `closed` | `exit`, without `spawnError` and `unavailable` |

The handle is a superset: bytes, the stderr policy, why a start failed, `orphan`. A plugin never
gets a `LaunchHandle` or a `Launcher`. It calls `runHarnessProcess`, `runHarnessDuplex` and
`execCapture`, as today, and `packages/acp/src/local.ts` keeps both of its kernel imports.

`launch-spec.ts` is the one place a run's request becomes a spec:

```ts
export function launchSpecOf(req: RunRequest, prepared: PreparedRun, o: { stdin: "end" | "open" }): LaunchSpec;
```

- `label`: `run:<req.runId>`. `as`: `runIdentity(req.runAs)`. `cwd`: `req.workdir`.
- `folders`, all `rw`: `workdir`, each of `extraDirs`, `memoryDir`, `home`, `runDir`, `stateDir`,
  where set. A folder inside another one is dropped.
- `network`: the loopback ports of `req.mcp.url`, `req.modelProxy.url` and the proxy variables in
  `prepared.env` (`HTTPS_PROXY`, `HTTP_PROXY`). None of the three: `open` when the env names no
  proxy (development), else `endpoints`. A run can then reach exactly what it was told to use.
- `limits`: `req.processLimits`. `oomVictim`: `req.runAs != null`. `stderr`: `tail`.

How `Launcher` and `StepRuntime` relate: `StepRuntime.command` says how a step's argv is wrapped
to get a network of its own; `launcher.exec` starts the result as the slot identity. With
Sandcrab a `StepRuntime` runs the step in a sandbox itself and does not call the launcher.

### Capabilities and their readers

| Reader | Today | After |
| --- | --- | --- |
| `packages/engine/src/isolation/` | owns the self-test and both predicates | owns the self-test and a new `isolationProof(config, selfTest)` in `self-test.ts` returning `{ isolation, computer }`. `isolation.reason` is the sentence `hostAutonomy` returns today for the same cause (three of them, `runs/autonomy.ts:114-120`); `computer.reason` names the failed lines. `isolationProven` and `computerSelfTestPassed` stay, private to the folder and its tests |
| `apps/api/src/compose.ts` | builds the self-test, passes it to the engine | builds the launcher first, binds it, gives it to the self-test's probes, then `launcher.prove(() => isolationProof(engineConfig, isolation))` |
| `runs/autonomy.ts` `hostAutonomy` | `config`, `selfTest` | `config.autonomyOff`, then `caps.isolation.reason` |
| `runs/autonomy.ts` `decideRunAutonomy` | `selfTest` in `AutonomyInput` | `isolation: Capability` in its place. The per-run conditions (the run user is not root or the app, folders inside the data folder) are untouched |
| `runs/request.ts:301`, `runs/computer.ts:120` | `computerSelfTestPassed(config, deps.isolation).passed` | `caps.computer.ok`. `decideComputer` keeps its `selfTestPassed` input and its `isolation !== "users"` line |
| `runs/runner.ts:254` | `hostAutonomy(config, deps.isolation)` | `hostAutonomy(config, launcher.capabilities())` |
| `EngineDeps.isolation` (`core/context.ts:190`) | the self-test | removed; `EngineDeps.launcher` (optional, default `currentLauncher()`) |
| `GET /api/instance/isolation`, the ops listener, `polvo verify` | the self-test's report | unchanged. The report is the local backend's diagnosis; the gates read capabilities |

The proof lives in memory and is recomputed on every `capabilities()` call, so a later
`polvo verify` that fails closes the gates at once, as today.

### Testing support

- `packages/kernel/src/testing/fake-launcher.ts` **new**, exported from
  `@polvo/kernel/testing`: `createFakeLauncher({ capabilities?, exec?, spawn? })`. It records
  every spec in `calls`, answers from the given handlers, and otherwise starts the command as the
  current user through a local launcher (so a test can assert "this ran as uid 61001" on a Mac
  without a setpriv stand-in). `capabilities` is settable per test.
- `packages/kernel/src/testing/conformance/launcher.ts` **new**:
  `launcherConformance(make: () => Launcher, o?: { as?: LaunchIdentity })`, one check per
  invariant 1 to 5 and 8, plus: stdin `end` closes stdin; `open` keeps it; `cancel` kills a
  grandchild that ignores TERM; `cancel` twice; `ENOENT` gives `spawnError` and `started: false`;
  `exec` bound, abort, cap with `kill` and with `tail`, leftovers killed, `output` and `input`
  streams; `sweep(HOST)` rejects.

---

## Step 2: sub-steps

Each is its own branch off `dev`, merged locally when green. Order: **2a**, **2b**, **2c**,
**2d**, **2e**, **2f**, one after the other (2c to 2e share
`packages/engine/src/core/context.ts`, `packages/engine/src/index.ts` and
`apps/api/src/compose.ts`; 2f removes what 2b to 2e stopped using).

Revised after cross-check: 2b and 2c were "in parallel (no shared file)". They share two files:
`packages/workspaces/src/proc.ts` (2b rewrites `exec`, 2c deletes `privilegedCommand` from it)
and the legacy list in `eslint.config.js` (each deletes its lines). The isolation suite also runs
one at a time on a host (`scripts/test-isolation.mjs` has one Compose project name and fixed host
ports). So they run in order.

Checks for every sub-step, on the check box:

- `node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/dev`, then
  `node scripts/checks-remote.mjs result <run-id> --wait`. 2a and 2f change
  `packages/kernel`, so "changed" is every package.
- The isolation suites. `scripts/checks.mjs` does not run them (the serial lane's
  `test/isolation/` files skip outside the workspace container). Run
  `node scripts/test-isolation.mjs` on the check box, in a checkout of the branch. Not verified
  here: that the check box has Docker with Compose 2.17 or newer. Revised after cross-check:
  nobody has run this script on the check box yet, and `scripts/checks-remote.mjs` has no command
  for it. Run it there once on `dev` before 2a starts, as the baseline; a sub-step's red result
  means nothing without it. One run at a time per host.
- After 2f: `node scripts/checks-remote.mjs --scope full` once on merged `dev`.

### 2a: the interface, the local launcher, the harness callers

Size: about 14 source files in `packages/kernel`, 2 in `packages/plugins/cursor`,
`eslint.config.js`, `eslint-rules/index.js`, 1 in `scripts/`; about 8 test files. Risk: high. Every harness run and every
probe goes through new code.

Changes:

1. Add `launcher.ts`, `launch-spec.ts` and `local/` as laid out above. `privileges.ts`,
   `holds.ts` and `process.ts` are moves: the text of `dropPrivileges`, `withProcessLimits`,
   `withOomScore`, `NO_USERNS`, the hold functions and the body of `spawnHarness` does not
   change. `process.ts` yields stdout as chunks; `exec.ts` adds the bound, the caps, the abort,
   the streams, the kill of leftovers at exit and a 2 s cap on waiting for pipes a killed
   grandchild held (what `packages/engine/src/checks/index.ts:262-272` does today).
2. `local/sweep.ts`: move `KILL_SCRIPT`, `STOP_SCRIPT`, `BUSY_SCRIPT`, `LEFT_FN` and
   `refuseOwnUid` from `packages/engine/src/sandbox/slot-scripts.ts` and `slot-procs.ts`.
   `slot-scripts.ts` re-exports the three scripts from `@polvo/kernel/harness` until 2c, so
   there is one copy. `local/reap.ts`: move `packages/engine/src/recovery/processes.ts` whole;
   the engine file re-exports until 2c. Export `localUidBusy(uid)` (today's `uidHasProcesses`)
   from `local/index.ts` for tests and diagnostics; it is not on the interface.
3. `run.ts` and `duplex.ts`: `spawnHarness({...})` becomes
   `launcher.spawn(launchSpecOf(req, prepared, …))`; lines come from `linesOf(handle.stdout)` (a
   helper in `jsonl.ts`). `pid` and `command` of the `RunHandle` come from `handle.orphan`.
   `ProcessRunOptions.spawnFn` and `DuplexRunOptions.spawnFn` become `launcher?: Launcher`.
4. `proc.ts`: `execCapture` keeps its signature and its result (`stdout` as lines joined by
   `\n`) and calls `launcher.exec` with `as: opts.runAs ? runIdentity(opts.runAs) : HOST`,
   `killGraceMs: 500`, `maxOutputBytes: 8 MiB`. Its `spawnFn` option becomes `launcher`.
   `probeChildCaps` becomes an `exec` of `/bin/cat /proc/self/status`.
5. `harness/index.ts`: export the new names. **Keep** exporting `dropPrivileges`,
   `withProcessLimits`, `withOomScore`, `spawnHarness`, `SETPRIV_BIN`, `PRLIMIT_BIN`,
   `CHOOM_BIN`, `holdRunUser`, `withRunUser`, `SpawnFn` (from `local/`) until 2f: workspaces and
   the engine still use them.
6. `packages/plugins/cursor/src/permissions.ts:399,438` and `files.ts:101`: the `spawnFn`
   option becomes `launcher`. No other plugin file changes; `packages/acp/src/local.ts` does
   not change.
7. `apps/api/src/compose.ts`: `const launcher = createLocalLauncher(); bindLauncher(launcher);`
   before the egress proxy is built, undone where the composition shuts down (beside
   `app.close()`). Nothing proves yet, so the gates still read the self-test until 2e.
8. `eslint-rules/index.js` and `eslint.config.js`: the rule of "Enforcement" below, at `error`,
   with the legacy list.
9. `scripts/ci-scope.mjs:59`: add `packages/engine/src/(checks|harness-login|harness-install|recovery)/`
   and `packages/acp/src/local\.ts` to `ISOLATION_PATHS`; extend `scripts/ci-scope.test.mjs`.
   If the path-keys step of `03-api-modules-and-ground-rules.spec.md` has merged, the list is an
   array of prefixes by then: add the five entries there.

Behaviour that changes, on purpose:

- `execCapture` output is capped at 8 MiB (it was unbounded).
- An `exec` no longer waits for a background grandchild that kept its pipes: it kills the group
  at exit and waits at most 2 s.
- `execCapture` with a `runAs` now holds that run user (rows 4 and 13).

Tests:

- **New** `packages/kernel/test/launcher.test.ts`: `launcherConformance(createLocalLauncher)` as
  the current user; the command line for a `runAs` (the assertions of
  `packages/kernel/test/harness.test.ts` and `process-limits.test.ts` on `dropPrivileges`,
  `withProcessLimits` and `withOomScore`, moved); `launchSpecOf` (folders, nesting, network from
  the three URLs, development gives `open`); `bindLauncher` and its undo; `sweep` refuses uid 0,
  the app's uid and `host`; a hold is taken by `exec` with a `runAs` and not by `spawn`.
- **New** in `packages/kernel/test/fakes.test.ts`: the fake launcher records, answers and
  passes through.
- `packages/kernel/test/harness.test.ts`, `process-limits.test.ts`,
  `packages/plugins/cursor/test/repo-permissions.test.ts`, `tools.test.ts`: `spawnFn` stand-ins
  become `createLocalLauncher({ spawnFn })` or a fake launcher.
- `packages/engine/test/isolation/privilege-drop.test.ts`: add
  `launcherConformance(createLocalLauncher, { as: runIdentity(<first pool uid>) })`.
- `packages/kernel/src/testing/conformance/harness.ts`: add one check: a harness run under a
  fake launcher makes exactly one `spawn`, with a `run` identity, `cwd` equal to `req.workdir`
  and `env` equal to `prepared.env`.
- The harness conformance suites of all four harness plugins and `packages/acp/test/` pass
  unchanged.

Docs: `packages/kernel/README.md` (the `@polvo/kernel/harness` table: `Launcher`,
`createLocalLauncher`, `bindLauncher`; `spawnHarness` marked internal), `docs/architecture.md`
"The harness contract" (the last paragraph names the launcher), `docs/security.md:72,491`
(`proc.ts` becomes `local/privileges.ts`).

Acceptance:

- `grep -rn "node:child_process" packages/kernel/src --include='*.ts'` lists only files under
  `harness/local/` and `testing/`.
- `grep -rn "spawnHarness(" packages --include='*.ts' -l` lists only `harness/local/` and tests.
- The four plugins' and `@polvo/acp`'s tests are green with no source change beyond item 6.
- `pnpm lint` is green with the rule on.
- `node scripts/test-isolation.mjs` is green.

### 2b: workspaces

Size: `packages/workspaces/src/proc.ts` and the ten files that thread `setprivBin` (`core.ts`,
`workspaces.ts`, `types.ts`, `actions.ts`, `agent-git.ts`, `attachments.ts`, `checkouts.ts`,
`merge.ts`, `pinned-checkouts.ts`, `snapshot.ts`); 4 test files. Risk: medium. Git is the
highest-volume caller.

Changes:

1. `proc.ts`: `exec` keeps its signature and `ExecResult` (`code`, `stdout`, `stderr`, `raw`,
   `overflow`; `code: -1` and the "timed out" and "output too large" suffixes as today) and calls
   `launcher.exec` with `as: runAs ? runIdentity(runAs) : HOST`, `killGraceMs: 0`,
   `maxOutputBytes` as given or 64 MB, `overflow: "kill"`, `maxStderrChars: 1 MiB`,
   `onOutput` feeding `onStderrLine`. `spawnExec`, the `spawn` import, the `holdRunUser` call and
   the `dropPrivileges` import go. `privilegedCommand` keeps only its id check and stays exported
   until 2c (the engine uses it).
2. The `setprivBin` option becomes `launcher?: Launcher` in `ExecOptions`, `GitCall`, `util` and
   `WorkspacesOptions` (`types.ts`), threaded where `setprivBin` is today.

Behaviour that changes, on purpose: a workspaces child now leads its own process group, and at
the timeout, the cap and its exit the whole group is killed, not the child alone. Stricter, and
what Sandcrab's `bash` does.

Tests: `packages/workspaces/test/helpers.ts`, `remove-tree.test.ts`, `run-user-hold.test.ts`
and `units.test.ts` swap the `setprivBin` stand-in for a fake launcher or
`createLocalLauncher({ bins })`. `run-user-hold.test.ts` keeps its assertions (held before the
start, released after the exit). Add to `units.test.ts`: a git child that leaves a background
process has it killed at exit.

Docs: `packages/workspaces/README.md:221-223` (what could not be verified without `setpriv`).

Acceptance:

- `grep -n "child_process\|holdRunUser\|dropPrivileges" packages/workspaces/src/*.ts` prints
  nothing.
- `packages/workspaces/test/` is green, `attacks.test.ts` included, with no assertion changed.
- `packages/engine/test/isolation/files.test.ts` and `run-dir.test.ts` are green in the
  container.

### 2c: engine checks, sandbox and recovery

Size: `checks/index.ts`, `sandbox/slot-procs.ts`, `slot-copy.ts`, `slot.ts`, `slot-dirs.ts`,
`slot-cache.ts`, `slot-scripts.ts`, `runtime.ts`, `recovery/index.ts`, `recovery/processes.ts`,
`runs/runner.ts`, `core/context.ts`, `compose/index.ts`; `apps/api/src/purge.ts`,
`ops/harness-user.ts`, `compose/harness.ts`; `packages/workspaces/src/proc.ts` and `index.ts`
(one deletion). About 6 test files. Risk: medium to high (the sandbox suite is timing sensitive).

Changes:

1. `core/context.ts`: `EngineDeps.launcher?: Launcher`; the engine resolves
   `deps.launcher ?? currentLauncher()` once in `compose/index.ts` and passes it down.
2. `checks/index.ts:219-280`: one `launcher.exec` with `label: check:<sessionId>`,
   `as: runIdentity(rt.runAs)`, `folders: [{ path: ref.checkoutPath, mode: "rw" }]`, `network`
   from `o.env` by the helper of `launch-spec.ts`, `stderr: "merge"`, `onOutput` into
   `TailBuffer`, `timeoutMs`, `killGraceMs: KILL_GRACE_MS`, `signal: o.signal`. `why` comes from
   `timedOut`, `aborted` and `spawnError`. `killGroup`, the `spawn` import, `privilegedCommand`
   and `holdRunUser` go.
3. `sandbox/slot-procs.ts`: `run` becomes `launcher.exec` (`stderr: "merge"`,
   `overflow: "tail"`, `killGraceMs: 0`). `killUidProcesses(uid)` and
   `stopUidProcesses(uid, o)` become `launcher.sweep(runIdentity({ uid, gid: uid }), …)` with
   `graceMs: 0` and `o.graceMs`; `uidHasProcesses` re-exports `localUidBusy`. Their names and
   exports stay (`packages/engine/src/index.ts:38`, and the three `apps/api` callers keep
   importing them).
4. `sandbox/slot.ts`: `SlotOps.command` is replaced by `SlotOps.exec(o)` taking
   `{ argv, as, limits, cwd, env, timeoutMs, signal?, max?, userNamespace? }` and calling the
   launcher. `SLOT_LIMITS` becomes a `ProcessLimits` object with the same four numbers
   (`slot.ts:99-104`); `PRLIMIT` goes.
5. `sandbox/runtime.ts`: `StepRuntime.command` keeps its name and input. Its contract changes in
   one way: the command line it returns is started **as the slot identity by the caller** and
   contains no privilege drop and no limits. The local implementation in `slot.ts:213-222`
   returns `netnsArgv(...)` alone, and `runStep` (`slot-copy.ts:238`) starts it with
   `local: { userNamespace: true }`. `netns.ts` does not change.
6. `sandbox/slot-copy.ts`: `pipeline` becomes two `exec`s joined by a `PassThrough`, with one
   `AbortController` for both so the timeout, the caller's signal or either side failing stops
   both. The three `holdRunUser` calls go.
7. `recovery/index.ts:87`: `launcher.reap({ label: "run:" + run.id, since, graceMs, pid, command })`.
   Delete `recovery/processes.ts` and the re-export of `slot-scripts.ts` from 2a.
8. `packages/workspaces`: delete `privilegedCommand` and the `SETPRIV_BIN` re-export.

Tests: `packages/engine/test/sandbox/sandbox.test.ts` and the other users of `SlotOps` swap
`command` stand-ins for `exec` stand-ins; `packages/engine/test/runs/autonomy-sweep.test.ts`
drives the sweep through a fake launcher; `apps/api/test/purge.test.ts` likewise. The recovery
test for `stopOrphanProcess` moves to `packages/kernel/test/launcher.test.ts` with the file.
Add: a check stopped by its signal reports "stopped" and leaves no process; the pipeline kills
both sides when one fails.

Docs: `packages/engine/README.md` (sandbox and checks sections), `docs/security.md` where it
describes the step's command chain, `packages/workspaces/README.md:130` (the export list loses
`privilegedCommand`).

Acceptance:

- `grep -rn "node:child_process\|process\.kill(" packages/engine/src/{checks,sandbox,recovery,runs}`
  prints only `sandbox/netns.ts` (script text).
- `grep -rn "privilegedCommand" packages apps --include='*.ts'` prints nothing.
- `packages/engine/test/sandbox/` (serial lane) and `test/isolation/sandbox-network.test.ts` are
  green.

### 2d: sign-in and install

Size: `harness-login/session.ts`, `harness-login/file.ts`, `harness-install/installer.ts`,
`recipes.ts`, `npm.ts`; `apps/api/src/compose/harness.ts`; about 4 test files. Risk: medium (the
sign-in is interactive and hard to test without a person).

Changes:

1. `session.ts:567-613` (`launch`): `launcher.spawn` with `label: sign-in:<recipe.id>`,
   `as: runIdentity(o.loginAs)`, `cwd: "/"`, `folders: [{ path: l.home, mode: "rw" }]`,
   `network: endpoints` of the egress proxy (or `none` without one), `stdin: "open"`,
   `stderr: "merge"`. Output is read from `handle.stdout`; the code the owner pastes goes through
   `handle.write`; `killChild` (`session.ts:380-394`) becomes `handle.cancel(KILL_GRACE_MS)`;
   `l.closed` becomes `handle.exit`. The `spawnFn` option becomes `launcher`.
2. `file.ts:67-83` (`copyAs`): `launcher.exec` with `output` a write stream on the open file
   handle. `file.ts:56,177`: unchanged calls through the `exec` stand-in, whose type stays
   `typeof execCapture`.
3. `harness-install/*`: no call changes (`execCapture` already goes through the launcher since
   2a). `stopUid` stays wired to `killUidProcesses` in `apps/api/src/compose/harness.ts`.

Tests: the suites under `packages/engine/test/harness-login/` and
`packages/engine/test/harness-install/installer.test.ts` swap `spawnFn` stand-ins for a fake
launcher; assertions stay. `apps/api/test/harness-install.test.ts` and
`packages/engine/test/isolation/harness-install.test.ts` pass unchanged.

Docs: `deploy/workspace/README.md` only if it names `dropPrivileges` (check with grep).

Acceptance: `grep -rn "node:child_process\|dropPrivileges" packages/engine/src/harness-login packages/engine/src/harness-install`
prints nothing.

### 2e: probes and capabilities

Size: `isolation/probes.ts`, `self-test.ts`, `index.ts`; `runs/autonomy.ts`, `request.ts`,
`runner.ts`, `computer.ts` (comment only); `core/context.ts`; `apps/api/src/compose.ts`,
`apps/api/src/ops/cli.ts`; about 8 test files. Risk: high for the gates: a mistake here opens or
shuts "Work without asking" and the computer.

Changes:

1. `probes.ts`: `runChild`, `childProbe`, `userNamespaceAs`, `sandboxNetworkAs`, `readAs` call
   `launcher.exec` with `as: runIdentity(runAs)` and no command line of their own.
   `sandboxNetworkAs` passes `local: { userNamespace: true }`. `ProbeOptions.setprivBin` becomes
   `launcher`. `self-test.ts:279-280`: the two explicit holds go (each probe is an `exec`).
2. `self-test.ts`: add `isolationProof` as described under "Capabilities and their readers".
3. `apps/api/src/compose.ts:237-262`: pass `launcher` to `createIsolationSelfTest`; after
   `checkIsolationAtBoot`, `launcher.prove(() => isolationProof(engineConfig, isolation))`.
   `apps/api/src/ops/cli.ts:162` builds a local launcher for its own self-test the same way.
4. `runs/autonomy.ts`, `request.ts`, `runner.ts`, `core/context.ts`: as in the readers table.
   `EngineDeps.isolation` is removed; `apps/api` keeps its own `deps.isolation` for the routes.

Tests:

- `packages/engine/test/isolation/self-test.test.ts`, `boot-self-test.test.ts`: add a table test
  for `isolationProof` over the cases `isolationProven` and `computerSelfTestPassed` are tested
  on today, asserting the same yes or no and, for the three host causes, the exact sentences of
  `runs/autonomy.ts:114-120`.
- The autonomy and computer gate tests under `packages/engine/test/runs/` set capabilities on a
  fake launcher where they passed a self-test stand-in. Every expected decision and every
  expected sentence stays as it is.
- Add: capabilities are read at each decision (a proof that flips between two runs flips the
  second decision).
- Revised after cross-check: `packages/engine/test/support/engine.ts` builds its engines with
  `isolation: "none"` and no self-test, and `packages/engine/test/runs/autonomy-wiring.test.ts:27`
  expects the sentence "This server runs agents without isolation (POLVO_ISOLATION=none), so they
  always ask." With an unbound launcher the reason would be "not checked" instead. The support
  file therefore gives each test engine a launcher whose proof is `isolationProof(config, null)`.
  This is a change to that file; no expected sentence changes.
- Revised after cross-check: the three sentences move into `isolation/self-test.ts` with
  `isolationProof`. `isolation/` must not import them from `runs/autonomy.ts`: that would be a
  new import from the run environment into the core, which the rule of
  `02-engine-boundaries.spec.md` refuses.

Docs: `docs/security.md` (where it says the gates read the self-test),
`packages/engine/README.md:39` (the `src/isolation` row names `isolationProven`) and its
autonomy and computer sections.

Acceptance:

- `grep -rn "isolationProven\|computerSelfTestPassed" packages apps --include='*.ts'` lists only
  `packages/engine/src/isolation/` and `packages/engine/test/isolation/`. (Comments name them
  today in `runs/autonomy.ts:8`, `runs/computer.ts:12,119` and `core/context.ts:36,190`: reword
  those. `packages/engine/src/index.ts:32` re-exports `isolation/index.ts` whole, so both stay
  public names of `@polvo/engine` unless `isolation/index.ts` stops exporting them.)
- `grep -rn "deps.isolation" packages/engine/src` prints nothing.
- `GET /api/instance/isolation` returns the same body as before on the server (compare one saved
  before the deploy).

### 2f: remove the legacy exports, close the rule

Size: `packages/kernel/src/harness/index.ts`, `eslint.config.js`, `AGENTS.md`, 3 docs. Risk: low.

Changes:

1. `harness/index.ts` stops exporting `dropPrivileges`, `withProcessLimits`, `withOomScore`,
   `spawnHarness`, `SpawnHarnessOptions`, `SpawnedHarness`, `probeChildCaps`, `SETPRIV_BIN`,
   `PRLIMIT_BIN`, `CHOOM_BIN`, `RUN_OOM_SCORE`, `holdRunUser`, `withRunUser`. It keeps
   `addRunUserHold` (the engine's guard registers itself, `runs/runner.ts:111`), `NO_USERNS` and
   `PYTHON_BIN` (`sandbox/netns.ts:24`), and `SpawnFn` (tests).
2. `eslint.config.js`: the legacy list is empty; delete it.
3. `AGENTS.md`: the ground rule "Nothing starts a process except through the `Launcher`
   (`@polvo/kernel/harness`). Tests and scripts are exempt." It goes into the section "Where
   code goes" if step 4 has added it, else under "Rules" (step 4 then moves it). This wording
   replaces the narrower line in `03-api-modules-and-ground-rules.spec.md`.
4. `docs/coding-standards.md`: the rule, beside the database boundary, and a row for
   `polvo/no-spawn` in "The `polvo/*` lint rules". `docs/patterns.md`: a recipe "Run a command"
   pointing at `execCapture` and `launcher.exec`.

Acceptance: the greps of "Enforcement" print nothing; `--scope full` is green on merged `dev`.

---

## Enforcement

Revised after cross-check. The first version of this section was one block after `dbBoundary`
that set `no-restricted-imports` and `no-restricted-syntax`. In flat config a later block replaces
a rule's options for the files it matches (`eslint.config.js:353` says so), and both rules are
already set for every source file by `dbBoundary` (`eslint.config.js:223-262`). That block would
have removed the driver ban and the SQL ban from `apps/api/src` and every `packages/**/src`,
`packages/db` included, and `packages/db/test/boundary.test.ts` would not have noticed (it lints
with `dbBoundary` alone). So the rule is a local one, in the plugin that already holds four
(`eslint-rules/index.js`), as `02-engine-boundaries.spec.md` does for the engine's areas. A local
rule has its own name and replaces nothing.

`polvo/no-spawn`, about forty lines, set by one block in `healthPolicy`:

- **Files:** `apps/api/src/**/*.ts`, `packages/**/src/**/*.ts`.
- **Ignores:** `packages/kernel/src/harness/local/**`, `**/src/testing/**`, `packages/ui/**`.
- **Options:** `{ modules, names }`, in `eslint.config.js`.
- **Reports an import, `export … from`, `import("…")` or `require("…")` of** a module in
  `modules`: `node:child_process`, `child_process`, `node:cluster`, `execa`.
- **Reports a name imported from `@polvo/kernel/harness`** that is in `names`: the list 2f stops
  exporting. From 2f on the export is gone, the typecheck does this job, and `names` is empty.
- **Reports** `process.kill(` with a negated first argument (a process group).
- **Legacy list (2a only, shrinking):** a second block that turns the rule off for
  `packages/workspaces/src/proc.ts` (until 2b), `packages/engine/src/checks/index.ts`,
  `sandbox/slot-procs.ts`, `sandbox/slot-copy.ts`, `recovery/processes.ts` (until 2c),
  `harness-login/session.ts`, `harness-login/file.ts` (until 2d), `isolation/probes.ts` and
  `isolation/self-test.ts` (until 2e). Each sub-step deletes its lines; that deletion is part of
  its acceptance. Turning a `polvo/*` rule off for a file touches no other rule.
- **Rule test:** `RuleTester` cases in `eslint-rules/index.test.mjs` (each banned form; an allowed
  import), and one probe through the real config, in the same file or beside it: the text
  `import { spawn } from "node:child_process"` at `packages/engine/src/x.ts` fails, and passes at
  `packages/kernel/src/harness/local/x.ts` and under a `test/` folder. `pnpm lint:root` runs both.
  No test in `packages/kernel` (the first version had `launcher-boundary.test.ts` there; it would
  have needed ESLint as a dependency of the kernel's tests).

If the owner keeps `no-restricted-imports` for step 3 (decision L1 in `README.md`), this rule
does not become a block of its own either: its module list goes into `banDrivers`' extra paths
and its selectors into `NO_SQL_OUTSIDE_DB`, inside `dbBoundary`.

The strings in `sandbox/netns.ts` and `isolation/probes.ts` are script text, not imports, and
the rule does not see them. The greps in each sub-step's acceptance name them as the only hits.

---

## Risks, live verification, rollback

| Risk | Where | Guard |
| --- | --- | --- |
| A harness run starts with a different command line (flag order, a missing `NO_USERNS`) | 2a | The moved command-line tests; `privilege-drop.test.ts` in the container; `child-caps` and `userns-refused` in the self-test |
| Output is cut or reordered when lines are rebuilt from chunks (a multi-byte character split across chunks, a `\r\n`) | 2a | A conformance check that writes 1 MiB of mixed UTF-8 and CRLF lines; the stand-in CLIs' recorded transcripts in the plugins' suites |
| The group kill in workspaces ends something git needs after the parent exits | 2b | No git setting polvo uses forks a helper that should survive (`gc.auto=0`, `maintenance.auto=false`, no credential helper, no ssh; `packages/workspaces/src/proc.ts:174-216`). The workspaces suite and a live push |
| A sweep deadlocks on a hold | 2a, 2c | Invariant 8, a unit test, `autonomy-sweep.test.ts` |
| New holds delay a sweep | 2a | A hold lasts one bounded `exec`. `HOLD_WAIT_MS` (`packages/engine/src/runs/autonomy.ts:415`) still bounds the wait |
| Sandbox timing tests go red from the extra layer | 2c | They run in the serial lane; compare durations before and after on the check box |
| The sign-in loses terminal output or the pasted code | 2d | Live sign-in, both kinds |
| A gate opens that was shut | 2e | The table test over both predicates; the unchanged gate suites; live check below |
| `launchSpecOf` declares folders or a network the run does not match, unnoticed because the local launcher does not enforce them | 2a | The local launcher checks shape; the conformance check on the harness suites asserts the spec; the first Sandcrab spike is the real test. Stated as a known limit |

Live, on the server, after each sub-step is merged to `dev` and deployed (image build and
deploy as in the private host notes):

| After | Check |
| --- | --- |
| 2a | `polvo verify` passes every line. One run per harness: Claude Code on the `cli` transport and on `acp`, Cursor, Codex, Antigravity. Stop a run mid-turn: no process of the space's uid is left. The plugins page shows each CLI's version (the probe) |
| 2b | A chat that commits; a merge of a child; "Open a pull request"; delete a workspace |
| 2c | A check run from a chat, and one stopped mid-way; a GitHub fix check in a sandbox slot with and without the registry; restart the server during a run and read the recovery line in the log; delete a space |
| 2d | Sign in to Claude Code (token) and to Codex or Antigravity (file) from the app, and cancel one mid-way; install one CLI from the plugins page |
| 2e | `polvo verify`; an agent with "Work without asking" on runs without prompts; with `POLVO_COMPUTER` on, a computer run gets its shell; `GET /api/instance/isolation` equals the saved body |
| 2f | The 2a list once more |

Rollback: every sub-step is one merge commit on `dev` with no migration and no change to
anything on disk. `git revert -m 1 <merge>` and redeploy, or `polvo rollback` to the previous
image. Revised after cross-check: revert in reverse order. The newest merged sub-step can be
reverted alone. An older one cannot in general: 2e reads `EngineDeps.launcher`, which 2c adds,
and once 2f has removed the legacy exports any of 2b to 2e needs 2f reverted first. Reverting 2a
needs 2b to 2f reverted first.

---

## Decisions needed

Decided here, no answer needed: the bound launcher, the `host` and `run` identities, holds
inside `exec`, checks as `exec`, the kept wrappers, no compatibility re-export in step 1, the
three intended behaviour changes (output cap, group kill, more holds).

For the owner:

| # | Question | Options | Recommendation |
| --- | --- | --- | --- |
| D1 | `RunRequest.runAs` and the `chown` calls stay visible to plugins | (a) leave them; Sandcrab deletes them. (b) add a kernel helper now (`shareWithRun(path, req, mode)`) and move the three files to it, so no plugin names a uid | (a). The helper would be written for code with a deletion date |
| D2 | Crash recovery keeps a pid in `RunHandle` and in two columns | (a) keep until Sandcrab. (b) migrate now to one opaque text column | (a). No other launcher exists to need it |
| D3 | The health probe runs each harness CLI as the app's user in the container (finding F1) | (a) leave it, fix when probes run in a sandbox. (b) run probes as the reserved check uid now. Not checked: whether `claude auth status` and `cursor-agent status` work with no network and an empty HOME, which that uid has | (a). The binary is pinned and checksummed; (b) is a behaviour change with an unknown |
| D4 | How often to deploy during step 2 | (a) after every sub-step. (b) after 2a, 2c and 2e | (a). Each sub-step changes a different live path, and a fault is then one revert away |
