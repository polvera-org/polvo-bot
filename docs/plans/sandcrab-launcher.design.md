# Sandcrab launcher: adapter design

Status: the pilot is finished (`sandcrab-launcher.pilot.md`, 2026-11-26) and the port continues in
[`sandcrab-adoption.design.md`](sandcrab-adoption.design.md), whose section 8 records the owner's
decisions. This page stays the reference for the adapter; its order, its deployment status and its
"not built" lines are replaced by that page. Written at `420f3d18` (`refactor/structure`); line
numbers are those of that commit.

Polvo's process launch and sandbox machinery moves behind a second `Launcher`: one that runs every
`run` identity in a Sandcrab sandbox. This page is the design of that adapter and of the changes
around it. The flow is [`sandcrab-launcher.flow.yaml`](sandcrab-launcher.flow.yaml).

Paths are relative to the repository root. `sandcrab:<path>` is a path in the sibling repository
`sandcrab` (branch `feat/sdk-milestone`). **new** marks a file, option or variable that does not
exist yet. Every statement about Sandcrab is from its design
(`sandcrab:docs/design/server-and-sdk.md`, called "the Sandcrab design" below), which is itself not
built: its server, its TypeScript SDK and protocol 0.3 do not exist yet.

---

## Decided before this page

Owner and orchestrator, not reopened here:

- Sandcrab replaces the whole process-launch and sandbox machinery. The egress proxy, the model
  proxy, the tool proxy and the credential broker stay in polvo and are reached from a sandbox
  through forwards that end in polvo's own process.
- Polvo talks to a host daemon, `sandcrab-server`, over a Unix socket, through the Sandcrab
  TypeScript SDK (`@sandcrab/sdk`, consumed as a built tarball until it is on a registry). No
  token: the server checks the peer uid.
- Linux: the server runs as root on the host with the Docker backend. Polvo's container mounts the
  socket's directory. Polvo's data and harness directories become host directories bound at the
  same absolute path on both sides.
- Mac: polvo runs as a host process and starts `sandcrab server` as a child, on libkrun.
- `host` stays on the local launcher: the Sandcrab launcher wraps it.
- `POLVO_ISOLATION=users` stays through a transition behind a switch, then is deleted.
- A server restart ends every run. Polvo drains before a server upgrade.
- `lost` (the program ran, its end is unknown) is a failed, non-retryable outcome.
- One owner per host, sane defaults, nothing enterprise.

---

## 1. Spike S6: the folder sets as the code passes them today

Read from the code, not run. "As" is the identity of the spec. "Folders" is `spec.folders`.

### 1.1 Calls that declare folders

| Caller | Site | Label | As | Folders | cwd | Network |
| --- | --- | --- | --- | --- | --- | --- |
| Harness run, one-shot and duplex (`spawn`) | `packages/kernel/src/harness/launch-spec.ts:85-111`, used at `run.ts:62` and `duplex.ts:85` | `run:<runId>` | `runIdentity(req.runAs)` | the outermost of `workdir`, `extraDirs`, `memoryDir`, `home`, `runDir`, `stateDir`, all `rw` (`launch-spec.ts:96-103`) | `workdir` | `launchNetworkOf(env, [mcp.url, modelProxy.url])` (`:104`) |
| Check (`exec`) | `packages/engine/src/checks/index.ts:245-260` | `check:<sessionId>` | `runIdentity(rt.runAs)` | the checkout, `rw` (`:252`) | the checkout | the env's proxy port, or `none` (`networkOf`, `:129-132`) |
| Sign-in terminal (`spawn`) | `packages/engine/src/harness-login/session.ts:581-594` | `sign-in:<recipe id>` | `runIdentity(o.loginAs)` | the fresh sign-in HOME, `rw` (`:589`) | `/` | the egress port of its own grant, or `none` |

A run's folders in the data directory (`packages/engine/src/core/context.ts:231-244`,
`runs/request.ts:124-153`):

| Field | Path | Shared with |
| --- | --- | --- |
| `workdir` | `checkouts/<hex>/<sessionId>` | checks and workspace calls of the same chat |
| `extraDirs` | `checkouts/<hex>/<other session>`, one per extra folder | their own chats |
| `memoryDir` | under `memory/<hex>/` | runs of the same agent |
| `home` | `agent-home/<hex>`; an untrusted run: `untrusted/<runId>/home` (`runs/untrusted-home.ts:41`) | every trusted run of the space |
| `runDir` | `runs/<runId>`, with `tmp/` as `TMPDIR` (`runs/run-dir.ts:31`) | nothing |
| `stateDir` | `harness-state/<hex>`; absent for an untrusted run | every trusted run of the space |

**Two concurrent runs of one space** therefore have two sets that differ in `workdir` and `runDir`
and share `home`, `stateDir` and, for the same agent, `memoryDir`. Nothing nests inside one set.
Across the two sets nothing nests either. A check of chat A while a run of chat B is live mounts
A's checkout only.

### 1.2 What a run uses that its folders do not name

The local launcher checks folders for shape and enforces nothing (`local/index.ts:9-11`), so these
gaps are invisible today. A sandbox makes each one a failure.

| Used by a run | Why it is not in `folders` | Consequence |
| --- | --- | --- |
| The mirror `repos/<hex>/<workspaceId>.git` | A checkout is a `git clone --shared` of the mirror (`packages/workspaces/src/checkouts.ts:79-88`), so its objects are read through `.git/objects/info/alternates` | `git log` in the checkout fails in a sandbox unless the mirror is mounted read-only |
| The harness CLI under `/opt/polvo-harness` (`packages/engine/src/harness-install/installer.ts:44`) | Program files are not folders of the spec | The adapter adds it as a read-only mount (section 3.3) |
| `/opt/polvo/agent/{bin,hooks,libexec}` (`deploy/workspace/Dockerfile`, the `gh` stage) | Image paths | They must be in the sandbox image (section 6) |
| The test database, `POLVO_TEST_DATABASE_URL` (`packages/engine/src/testdb/index.ts:104-123`) | `launchSpecOf` passes only the MCP and model-proxy URLs to `launchNetworkOf` | Section 5 |
| The run's own listeners on `POLVO_PORT_BASE` (`runs/request.ts:47`) | They are the run's own | Nothing to do: a sandbox has its own loopback. Nothing in polvo connects into a run's ports (not searched again here; taken from `sandcrab:docs/private/adopter-contract.md`) |

### 1.3 Calls with a `run` identity and no folders

All are `exec`. None passes a network, so all get `none`.

| Caller | Site | Label as passed | As | cwd | What it touches |
| --- | --- | --- | --- | --- | --- |
| Workspace git and file calls | `packages/workspaces/src/proc.ts:93-113` (under `git`, `util`) | `workspaces:<basename of the program>` | `runIdentity(o.runAs)`, or `HOST` without a run user (`:99`) | given, or `/` | A checkout and its `.polvo/` folders, the mirror as a clone source, the chat's scratch and attachment folders, a memory folder; `git clone` creates the checkout inside `checkouts/<hex>` (`checkouts.ts:91-95`) |
| ACP helpers: `find`, `rm`, `chmod` | `packages/acp/src/local.ts:89-90` through `execCapture` | `exec:<program path>` (`packages/kernel/src/harness/proc.ts:106`) | `runIdentity(runAs)` | `/` | Per-run folders under `runDir` and `stateDir`, control files in the run's checkouts (`local.ts:110-122`, `:360-365`, `:464`) |
| Cursor's path check: `stat` | `packages/plugins/cursor/src/permissions.ts:434` through `execCapture` | `exec:<program path>` | `runIdentity(o.runAs)` | the app's cwd | One path in a run's checkout |
| Sandbox batch: housekeeping, copies, steps | `packages/engine/src/sandbox/slot.ts:236-251` (`slotExec`) | `sandbox:<uid>`, or `sandbox:host` | the slot uid, or the space's uid for git reads | the slot folder, or `/` | See 1.4 |
| Sign-in: file present, copy out | `packages/engine/src/harness-login/file.ts:58` (`exec:/bin/sh`), `:69-78` (`sign-in:copy`) | as shown | `runIdentity(loginAs)` | `/` | One file in the sign-in HOME |
| Sign-out: empty a state folder | `harness-login/file.ts:194` through `execCapture` | `exec:<find>` | the space's run user | `/` | One folder under `harness-state/<hex>` |
| Install check: `<cli> --version`, empty its HOME | `packages/engine/src/harness-install/installer.ts:237`, `:199` through `execCapture` | `exec:<program path>` | the reserved check uid | `/` | The staged CLI under the harness root; a throwaway HOME in `<root>/.check` |
| Probes | `packages/kernel/src/harness/proc.ts:48-55` (`probe:child-caps`), `packages/engine/src/isolation/probes.ts:435-443` (`probe:<line>`) | as shown | pool, slot and sign-in uids | `/` | Nothing: they test walls |

No label in this table names a run. `workspaces:git` is the label of every git call of every space.
The Sandcrab design's point 2 ("the adapter cannot find the run's sandbox from the call") is
correct for the code.

### 1.4 A sandbox batch

One batch leases one slot uid (`sandbox/index.ts:363`) and runs, in order:

| Command | As | cwd | Touches | Site |
| --- | --- | --- | --- | --- |
| Wipe, cache check | slot | `untrusted/slot-<uid>` | the slot folder | `slot-dirs.ts:64`, `slot-cache.ts:100` |
| `git rev-parse`, the history plan | space | `/` | `checkouts/<hex>/<session>/.git`, and the mirror through alternates | `slot-copy.ts:129`, `:191` |
| `git archive` piped into `tar -x` | space, into slot | `/`, slot folder | as above; `slot-<uid>/work` | `slot-copy.ts:103-120` |
| The pack piped into `git index-pack` | space, into slot | `/`, slot folder | as above | `slot-copy.ts:205-233` |
| Each step | slot | slot folder | `slot-<uid>/{home,work,cache}`; `PATH` ends in `untrusted/bin` and in the folder of polvo's own `node` (`slot.ts:127-132`) | `slot-copy.ts:261-274` |

The step's network is not in the spec at all. `StepRuntime.command` wraps the argv in the network
namespace launcher (`slot.ts:270-281`), and `slotExec` passes no `network` (`slot.ts:237-251`).

### 1.5 Calls as `host`

Unchanged by this work on Linux: the plugins' probes (`--version`, `auth status`, `--list-models`,
`packages/kernel/src/harness/proc.ts:93-116` without `runAs`), the installer's `gpgv`, `tar` and
`npm ci` (`harness-install/recipes.ts:68`, `:199`, `npm.ts:115`), `hostGit` in a mirror
(`workspaces/src/proc.ts:321`), workspace calls without a run user. On a Mac some of them cannot
stay on the host: section 8.3.

---

## 2. The grouping key and the folders the calls gain

### 2.1 Grouping key

A sandbox launcher cannot sweep "everything of an OS user". It sweeps a group.

```ts
// packages/kernel/src/harness/launcher.ts
export type LaunchIdentity =
  | { kind: "host" }
  | {
      kind: "run";
      runAs: RunAs | null;
      /** What `sweep` stops together. Default: `uid:<runAs.uid>`. Never a secret. */
      group?: string;
    };
export const runIdentity = (runAs: RunAs | null | undefined, group?: string): LaunchIdentity;
/** `as.group`, else `uid:<runAs.uid>`, else null. */
export function groupOf(as: LaunchIdentity): string | null;
```

- While uid pools exist (`POLVO_ISOLATION=users`, and the transition on Linux) no call site sets
  `group`: one uid is one group, which is exactly what `sweep` means today. The space's run user,
  each slot uid, the sign-in uid and the check uid are already distinct uids.
- When the pools go (section 9), the engine hands out identities with `runAs: null` and an explicit
  group: `space:<hex>`, `slot:<n>`, `sign-in`, `install-check`.
- The local launcher ignores `group`. Its `sweep` keeps refusing an identity with no run user
  (`local/index.ts:68-73`).
- The Sandcrab launcher refuses, with `invalid_spec`, a `run` spec whose `groupOf` is null. That is
  a development identity (`runIdentity(null)`), which has no meaning in a sandbox.
- `RunRequest` gains `group?: string` (**new**, `packages/kernel/src/points/harness.ts`), set by
  the engine in `runs/request.ts` and read by `launchSpecOf` only. A plugin passes it on unread. It
  is not a pid, a uid or a path, so invariant 9 holds.

### 2.2 Folders the calls gain

The rule: **every spec with a `run` identity declares the folders its command touches.** The
contract comment on `LaunchBase.folders` (`launcher.ts:58-62`) changes from "absent on `exec`: the
launcher's whole view" to "absent: no folder".

| Call | Folders it gains | Network |
| --- | --- | --- |
| Harness run | plus each checkout's mirror, `ro`. `RunRequest` gains `readDirs?: string[]` (**new**), filled in `runs/request.ts` from the workdir's and the extras' workspaces; `launchSpecOf` adds them as `ro` | plus the test database port (section 5) |
| Check | plus the mirror, `ro`; plus whatever `o.env` names as `HOME` and `TMPDIR` when they are folders. **Not verified:** what `HOME` a check's env carries | as today |
| Workspace git and file calls | One set per space, the same for every call: `checkouts/<hex>` `rw`, `scratch/<hex>` `rw`, `memory/<hex>` `rw`, `repos/<hex>` `ro`. `createWorkspaces` already knows the space's paths; `proc.ts` `exec` takes `folders` from its caller | `none` |
| ACP helpers | The run's own folder set, taken from the `RunRequest` the helper already has | `none` |
| Cursor's `stat` | The run's own folder set | `none` |
| Sandbox batch, slot commands | `untrusted/slot-<uid>` `rw`, `untrusted/bin` `ro` | `none`; a registry step: one endpoint `{port, socket}` (section 4.4) |
| Sandbox batch, git reads as the space | the checkout `ro`, its mirror `ro` | `none` |
| Sign-in file commands | the sign-in HOME, `rw` | `none` |
| Sign-out | the state folder's parent, `harness-state/<hex>`, `rw` | `none` |
| Install check | the check HOME's parent `<root>/.check` `rw` (the harness root itself is the adapter's read-only mount; a folder inside it nests, so the check HOME moves out of the root, to `<dataDir>/untrusted/harness-check` (**new**)) | `none` |
| Probes of `isolation/` | none. They stay local-launcher code and are deleted with it | |

Why one coarse set per space for workspace calls, and not the checkout of each call's cwd:

- `git clone` creates the checkout, so its parent must be mounted; Sandcrab mounts only directories
  that exist (the Sandcrab design, 6.2 step 3).
- One set means one warm sandbox per space for about 120 call sites, instead of one per chat.
- It widens nothing. Those commands run as the space's uid today, which reads every checkout of
  the space. A run still gets only its own folders, which is narrower than today.
- It relies on Sandcrab having no rule about nesting across sandboxes (the Sandcrab design, 6.2
  last paragraph): the space's utility sandbox mounts `checkouts/<hex>` while a run's sandbox
  mounts `checkouts/<hex>/<session>`. If that rule comes back, this model breaks.

`execCapture` (`packages/kernel/src/harness/proc.ts:93-116`) gains `folders` and `network` options,
passed through. `SlotExec` (`sandbox/slot.ts:172-190`) gains `folders` and `network`.

### 2.3 How the change is kept honest on the local launcher

The local launcher cannot notice a missing folder. `createFakeLauncher` gains
`strictFolders: true` (**new**, `packages/kernel/src/testing/fake-launcher.ts`): a `run` spec fails
with `invalid_spec` when it has no `folders`, or when an absolute path in its argv or its `cwd`
lies outside them and outside a list of system prefixes (`/bin`, `/usr`, `/opt/polvo`, `/dev`,
`/proc`, `/tmp`). The workspaces, engine and ACP suites turn it on. It is a test aid, not a wall:
it reads argv, not system calls. The real proof is the pilot.

---

## 3. The sandbox pool

### 3.1 Model

The interface is per call. Sandboxes are the adapter's business.

- **A `spawn` gets a sandbox of its own.** Created at `spawn`, destroyed when the handle's `exit`
  resolves. It carries the label `polvo.label=<spec.label>`, which is how `reap` finds it. Nothing
  else ever runs in it. A harness run and a sign-in are spawns.
- **An `exec` gets a pooled sandbox.** The pool key is

  `K = (group, user, mounts, network, resources, template)`

  with `mounts` the sorted `(path, mode)` list after adding the program mounts (3.3), `network`
  one of `disabled`, `unrestricted`, or the sorted list of forwarded ports with their targets, and
  `resources` the sandbox-level limits of 4.1. Tokens are not in the key: they travel in the env
  and the URL, never in a forward.
- **Created** on the first `exec` with that key. Concurrent first calls share one create.
- **Reused** by every later `exec` with the same key, up to Sandcrab's 64 processes per sandbox
  (the Sandcrab design, 3.8). Past that the call waits for a free place.
- **Destroyed** when any of these happens:
  - it has run nothing for the idle time, `idleMs`, default 60 s;
  - an exit says `treeClean: false`, `lost` or `unavailable`: the sandbox is not used again;
  - `sweep` of its group;
  - the pool holds more than `maxIdle` idle sandboxes (default 8): the longest idle goes first;
  - polvo shuts down (`close()` destroys everything with this install's owner label).
- **If polvo dies**, nothing is destroyed by the disconnect. Every sandbox is created with a
  server-side TTL of 2 minutes and renewed every 30 s through the SDK's `keepAlive` while the
  adapter holds it, so a dead polvo's sandboxes expire by themselves. A run's process is already
  gone by then: its connection closed with polvo, which stops its tree.

What this gives for the cases of section 1:

| Case | Sandboxes |
| --- | --- |
| Two concurrent runs of one space | Two, one per run. The keys differ in `runDir` |
| The workspace calls of those two chats | One, the space's utility sandbox, warm while the space is active |
| A check | One per (space, checkout), warm for 60 s after the last check of that chat |
| A sandbox batch | One for the slot's offline commands, one more when a step has `network: "registry"`, one for the space's git reads. The slot's are destroyed after every step, because the engine sweeps the slot there (`sandbox/index.ts:305`) |
| A sign-in | One for the terminal, one pooled for the file commands |
| An install check | One pooled |
| ACP helpers | One pooled per run folder set, gone 60 s after the run |

### 3.2 Labels, `sweep`, `reap`

Every sandbox the adapter creates has these labels (Sandcrab allows 16, keys
`[a-z0-9][a-z0-9._-]{0,62}`, values up to 256 bytes):

| Label | Value |
| --- | --- |
| `polvo.owner` | This install: a random id written once to `<dataDir>/sandcrab-owner` (**new**). Two polvo installs on one server (the product and a development stack) never touch each other's sandboxes |
| `polvo.group` | `groupOf(spec.as)` |
| `polvo.label` | `spec.label` for a spawn; `pool` for a pooled sandbox |

| Launcher call | Sandcrab call | Result |
| --- | --- | --- |
| `sweep(as, {graceMs})` | Rejects for `host` and for a null group, before any call. Else: close the group's pool entries to new work, then `destroyByLabel({polvo.owner, polvo.group})` | `empty` from the answer. `graceMs` is not passed on: a destroy stops every tree first. A process a sweep ended exits with `signal: "SIGKILL"`, not as `lost` |
| `reap({label, since})` | `listSandboxes({labels: {polvo.owner, polvo.label: label}, createdAfter: since})`, then `destroy` each | Something destroyed: `stopped`. Nothing listed: `gone`. Not connected: `unknown`. Never `mismatch`. `pid` and `command` are ignored |
| At adapter start, after recovery | `listSandboxes({labels: {polvo.owner}, createdBefore: <this process's start>})`, destroy each | Removes the pooled sandboxes of a polvo that crashed, without waiting for their TTL |

`sweep` takes no hold and starts no `exec`: it is one control call. The adapter's `exec` takes the
run-user hold the local launcher takes (`holdRunUser`, `local/holds.ts`), so the engine's sweep of
a space's run user (`runs/runner.ts:96`) still waits for polvo's own commands during the
transition.

One change outside the adapter: `packages/engine/src/recovery/index.ts:88` returns before `reap`
when a run has no pid. A Sandcrab run never has one (`orphan` is null), so the guard becomes "no
pid and the launcher's backend is `local`".

### 3.3 Mounts and the cap

Sandcrab allows **16 mounts per sandbox**, on every backend (the Sandcrab design, 6.2 step 6: the
libkrun helper's share limit). The adapter reads the number from `capabilities.maxMounts`, never
from a constant.

- Program mounts, added to every sandbox: the harness root, `ro` (`/opt/polvo-harness` on Linux).
  A program mount inside a declared folder is dropped.
- A run then has: workdir, memory, home, runDir, stateDir, the harness root, one mirror, and two
  more (checkout and mirror) per extra folder: `7 + 2n`. The cap allows `n <= 4` extra folders.
  Mounting `repos/<hex>` once instead of each mirror gives `7 + n`, `n <= 9`, and shows the run
  every mirror of its space. **Recommendation:** each mirror, and the engine refuses a run with
  more than 4 extra folders with a sentence that says so (`runs/request.ts`, before the spec is
  built).
- A spec over the cap is `invalid_spec`, naming the cap. It is never truncated.
- Every mount path must exist and contain no symlink. On a Mac the SDK resolves the path and the
  sandbox sees the resolved one. Polvo's env and cwd carry the unresolved path, so the adapter
  refuses to start (capabilities not ok, with the reason) when `realpath(dataDir) !== dataDir`. The
  config resolves `POLVO_DATA_DIR` once at boot instead (section 8.3).

---

## 4. `createSandcrabLauncher`

### 4.1 Shape

```ts
// packages/kernel/src/harness/sandcrab/index.ts (new), exported from @polvo/kernel/harness
export interface SandcrabLauncherOptions {
  /** A connected client of @sandcrab/sdk, or the fake of the same shape (4.6). */
  client: SandcrabPort;
  /** Every `host` spec goes here unchanged. */
  local: Launcher;
  /** The template every sandbox is made from. */
  template: string;
  /** This install's owner label. */
  owner: string;
  /** Read-only mounts every sandbox gets: the harness root. */
  programDirs: readonly string[];
  /** `runAs`: the spec's uid:gid (Docker). `peer`: the server's default (libkrun). */
  sandboxUser: "runAs" | "peer";
  idleMs?: number;
  maxIdle?: number;
  log: Logger;
}
export interface SandcrabLauncher extends Launcher {
  /** Connects, reads the server's capabilities, runs the self-test. Never rejects. */
  ready(): Promise<void>;
  /** Polvo's own lines on top of the self-test (section 7). Called on every `capabilities()`. */
  prove(computer: () => Capability): void;
  /** Runs the self-test again (`polvo verify`). */
  verify(): Promise<SelftestReport>;
  close(): Promise<void>;
}
export function createSandcrabLauncher(o: SandcrabLauncherOptions): SandcrabLauncher;
```

Where it lives: a folder of `@polvo/kernel`, next to `local/`. Not a new package: it has one
consumer (`apps/api/src/compose.ts`), and the rule "only this folder imports `@sandcrab/sdk`" is a
lint rule (`no-restricted-imports`, beside `polvo/no-spawn`). The cost is one more dependency of
the kernel. See open point O1.

### 4.2 Spec fields

| Spec field | SDK call and field |
| --- | --- |
| `as: host` | `local.spawn` / `local.exec`, untouched |
| `as: run` | a sandbox (section 3). `checkLaunchSpec` runs first, as in the local launcher |
| `as.runAs` | `SandboxSpec.user`, with `sandboxUser: "runAs"`. This is what keeps file ownership on the shared directories identical to the local launcher's during the transition: the local launcher sets the same uid and gid and clears the supplementary groups (`local/privileges.ts:85-87`). With `sandboxUser: "peer"` (libkrun) no user is passed: on virtio-fs the host files are written as the helper's user whatever the guest uid is (the Sandcrab design, 6.4) |
| `label` | the label `polvo.label` |
| `argv`, `env`, `cwd` | `argv`, `env`, `cwd` of `SpawnOptions` / `ExecOptions`, unchanged. The adapter adds no variable |
| `folders` | `SandboxSpec.mounts`, plus the program mounts |
| `network: none` (and absent) | `network: "disabled"`, no forwards |
| `network: endpoints` | `network: "disabled"`, and per endpoint `{guestPort: port, target: socket ? {socketPath: socket} : {port, host: "127.0.0.1"}}` |
| `network: open` | `network: "unrestricted"`. Development only: with the egress proxy on, no run gets `open` |
| `limits` | `limits: {dataBytes, fsizeBytes, nofile}`. `nproc` is left out when `capabilities.nprocScope` is `host_uid` (Docker counts a uid's processes across every container); `limits.processes` then becomes the sandbox's `resources.pidsMax`. `resources.nofile` is raised to `limits.openFiles`, because Sandcrab refuses a process limit above the sandbox's |
| `oomVictim` | `oomScoreAdj: 800` (`RUN_OOM_SCORE`, `local/privileges.ts:15`), only for a `run` identity |
| `stderr` | `stderr`, the same two words |
| `local.userNamespace` | ignored |
| Every sandbox | `tmpExec: true`: builds run from `/tmp` today (`deploy/workspace/compose.yaml:76`) |
| `LaunchSpec.input`, `stdin` | `input`, `stdin` |
| `ExecSpec.timeoutMs`, `killGraceMs`, `input`, `output`, `maxOutputBytes`, `overflow`, `onOutput`, `signal` | the SDK fields of the same names |
| `ExecSpec.maxStderrChars` | `stderrTailBytes: min(65536, 4 * chars)`, then trimmed to `chars`. Above 16 384 characters the SDK's tail is too short: the adapter passes its own `onOutput`, keeps the last `chars` of the `stderr` chunks itself and still calls the caller's `onOutput`. The workspace calls ask for 1 MiB (`packages/workspaces/src/proc.ts:26`) |

### 4.3 Handle, exit, outcome

| Contract | From |
| --- | --- |
| `spawn` returns at once | The handle is made synchronously. Creating the sandbox and `sandbox.spawn` happen behind it; `write` before that is kept by the adapter and sent in order |
| `stdout`, `write`, `end`, `cancel`, `cancelled` | the SDK handle's |
| `started` | **Always `true`.** A remote launcher cannot know at `spawn`. A failed start arrives in `exit`. The suite allows this (`conformance/launcher.ts:146-155`); `duplex.ts:103` then calls `drive` on a transport that closes at once (open point O2) |
| `orphan` | **Always `null`.** Recovery goes by label. `runs.pid` and `runs.harness_command` stay empty for these runs |
| `exit.code`, `stderrTail` | the SDK exit's |
| `exit.signal` | the SDK exit's, which must be a name as Node gives it (`SIGKILL`, `SIGXFSZ`): `describeLimitStop` compares it (`harness/proc.ts:26`). See section 10 |
| `spawnError` | `ENOENT`, `EACCES`, ... from `exit.spawnError.errno`, with ` (cwd)` when `what` is `cwd`. Also every `rejected` answer that trying again will not fix (`MOUNT_NOT_ALLOWED`, `TEMPLATE_ERROR`, `POLICY_UNENFORCEABLE`, bad params), as `sandcrab: <code>: <message>`: the program could not be started, and callers already print this field |
| `unavailable` | The SDK's `unavailable`; also `LIMIT_EXCEEDED` and `SHUTTING_DOWN` at create or spawn; also a failed `createSandbox` with `UNAVAILABLE`. Nothing ran in any of them |
| `lost` | `code: null`, `signal: null`, `unavailable: false`, `spawnError: null`, and one line appended to the stderr tail: `polvo: the sandbox server went away while this ran; how it ended is not known`. Callers read a null code as a failure; nothing reads it as "try again" |
| `ExecOutcome.timedOut`, `aborted`, `overflow`, `stdout`, `stderr` | the SDK's |
| Never throws at run time | Every await inside the adapter ends in an exit or an outcome. Only `LauncherError("invalid_spec")` leaves it: a malformed spec, a null group, a spec over the mount cap |

### 4.4 `StepRuntime` as a pass-through

`StepRuntime.command` returns a command line and stays the engine's seam
(`packages/engine/src/sandbox/runtime.ts:13-21`). With the Sandcrab launcher bound:

- the runtime returns `argv` unchanged: `command: ({argv}) => ({bin: argv[0], args: argv.slice(1)})`;
- `runStep` passes the step's network to `SlotOps.exec` as `none`, or as one endpoint
  `{port, socket}` built from the `StepNetwork` it already has (`slot-copy.ts:249-275`);
- `slotExec` passes `folders` and `network` on and no longer sets `local.userNamespace`.

The forward's target is then the egress proxy's Unix socket (`untrusted/egress.sock`,
`apps/api/src/compose.ts:237`), dialled by the SDK inside polvo. `sandbox/netns.ts` is not used.

Two more changes in `sandbox/`:

- `sandboxPath` puts the folder of polvo's own `node` on the step's `PATH`
  (`slot.ts:127`, `path.dirname(process.execPath)`). On a Mac that is a macOS path. It becomes a
  config value, the folder of `node` in the sandbox image (`/usr/local/bin`).
- `SandboxService.available()` asks for `POLVO_UNTRUSTED_POOL` (`sandbox/index.ts:227-233`). Slots
  stay numbered folders; whether they are also uids is section 9.

### 4.5 `capabilities()`

Synchronous, from memory, never cached by the caller.

| Field | From |
| --- | --- |
| `backend` | `sandcrab:<backend>` from `server.hello` (`sandcrab:docker`, `sandcrab:libkrun`); `sandcrab` before the first connect |
| `isolation` | `client.capabilitiesSnapshot(template).isolation`, which the SDK keeps from the last self-test of that template and the last `server.hello`. Its reason is passed on unchanged: not connected, a server too old for this SDK (both versions named), or the first self-test line that did not pass. Plus the adapter's own refusals: the data directory is not a resolved path; the server cannot mount (`supportsHostDirMounts` or `supportsForwards` false) |
| `computer` | Not ok while `isolation` is not. Else what the `prove` callback answers: polvo's own lines of section 7 |

`ready()` runs at boot: connect, `capabilities(template)` (cached for `maxMounts` and
`nprocScope`), `selftest(template)`. The snapshot then answers every later call. A lost connection
turns `isolation` off at once (the SDK's snapshot says "not connected"), so the autonomy and
computer gates close, as they do today when `polvo verify` fails.

### 4.6 The fake SDK

The adapter is written against `SandcrabPort`, the part of `SandcrabClient` it uses
(`createSandbox`, `sandbox(id)`, `listSandboxes`, `destroyByLabel`, `capabilities`,
`capabilitiesSnapshot`, `selftest`, `on`, `close`). Two fakes:

| Fake | Where | For |
| --- | --- | --- |
| `createFakeSandcrab()` (**new**, `packages/kernel/src/testing/fake-sandcrab.ts`) | in this repository | The adapter's unit tests and the conformance suite before the SDK exists. It keeps sandboxes in a map, runs each process through a local launcher as the current user, and can be told to answer `lost`, `unavailable`, `treeClean: false`, a `SPAWN_FAILED`, a dropped connection |
| `@sandcrab/sdk/testing` (`fake-server.ts`) | the SDK tarball | The same tests against the real client code, once the tarball exists |

---

## 5. Endpoints

All forwards end in polvo's process: the SDK dials polvo's own loopback port or socket. The three
proxies authenticate by a per-run token, not by peer (`packages/engine/src/egress/proxy.ts`,
`egress/model-proxy.ts`, `tools/proxy.ts`), so nothing is lost when the connection arrives from
polvo itself.

| Who | Needs | Port | How it is declared today | Change |
| --- | --- | --- | --- | --- |
| A run | the tool proxy (MCP), and the credential broker on the same listener (`computer/broker.ts:50`, `runs/remote-setup.ts:23`) | `POLVO_MCP_PORT`, default 4421 | `req.mcp.url` in `launchSpecOf` | None. **Not verified:** that a computer run always has `req.mcp`; an untrusted run has none (`runs/request.ts:189`) and no broker |
| A run | the egress proxy | `POLVO_EGRESS_PORT`, default 4422 | `HTTPS_PROXY` / `HTTP_PROXY` in the env | None |
| A run | the model proxy | `POLVO_MODEL_PROXY_PORT`, default 4423 | `req.modelProxy.url` | None |
| A run | the test database | the port of `POLVO_TEST_PG_URL`, 5442 in `deploy/workspace/compose.yaml` | **Not declared.** The firewall opens it for every pool uid (`deploy/workspace/polvo.nft:73`) | `launchSpecOf` adds the loopback port of `env.POLVO_TEST_DATABASE_URL` to the URLs it gives `launchNetworkOf`. `loopbackPort` (`launch-spec.ts:43-54`) falls back to 80 or 443 for a URL without a port; a `postgres:` URL without one must give 5432. The test database keeps listening on polvo's loopback (it shares the workspace container's network namespace), so the SDK reaches it as any other port |
| A check | the egress proxy, when its env has one | 4422 | `networkOf` in `checks/index.ts:129-132` | None. `networkOf` turns `open` into `none` only "with a run user"; that test becomes "when runs are isolated" (section 9) |
| A sandbox step, `network: "registry"` | the egress proxy through its Unix socket | 4422, socket `untrusted/egress.sock` | Not in the spec: the namespace launcher relays | One endpoint `{port, socket}` (4.4) |
| A sandbox step, `network: "off"` | nothing | | | `none` |
| A sign-in | the egress proxy, with its own grant | 4422 | `launchNetworkOf({HTTPS_PROXY})` (`session.ts:591`) | None |
| An install check, workspace and file calls | nothing | | | `none` |

Limits to keep in mind: 16 forwards per sandbox (a run uses 4), 64 connections per forward and 256
per sandbox. At a cap Sandcrab closes the new connection, which a package install sees as a reset.
The counters are in `sandbox.info()`; the adapter logs them when a process exits non-zero.

On a Mac the proxies listen on the host's loopback, where every local process can reach them. They
still ask for a token. The SDK's in-process `handler` target removes the listener; it is a later
step, not part of this flow.

---

## 6. The template

One external (bring-your-own-image) template, `polvo` (the Sandcrab design, section 9).

**The image is the `base` stage of `deploy/workspace/Dockerfile`**, built with `--target base`: the
runtime without the app. `deploy/workspace/compose.isolation.yaml` already builds that target. It
holds everything a run finds in the workspace container today:

| In the image | From `deploy/workspace/Dockerfile` |
| --- | --- |
| `git`, `openssh-client`, `ripgrep`, `python3`, `build-essential`, `curl`, `jq`, `gpgv`, `xz-utils`, `unzip`, `zip`, `less`, `procps`, `file`, `ca-certificates` | the `apt-get install` of the `base` stage |
| `util-linux`, for `script` (the sign-in terminal) | the same line |
| `node`, `npm`, `npx`, `pnpm`, `pnpx` in `/usr/local/bin` | copied from the `node` stage |
| `/opt/polvo/agent/bin/gh` (the shim), `libexec/gh`, `libexec/git-credential-polvo`, `hooks/pre-push`, `README.md` | the `gh` stage and the `COPY` lines after it |
| passwd entries for every pool, slot, check and sign-in uid | the `useradd` loop. `ssh` refuses a uid with no passwd entry, so this matters while sandboxes run as those uids |

It also holds what a sandbox does not need (`nftables`, `iproute2`, the entrypoint, `polvo.nft`).
A leaner `sandbox` stage is a later cleanup; one image keeps the two launchers on identical files
during the transition.

Not in the image, by design:

- **Harness CLIs.** They stay in the harness root, a mounted folder, read-only in every sandbox.
  The installer keeps downloading and verifying there; the recipes fetch `linux-<arch>` builds
  whatever the host is (`harness-install/recipes.ts:110`, `:188`). The version check runs in a
  sandbox (2.2).
- **The app.** `/opt/polvo/current` is not in the `base` stage.

The manifest (**new**, `deploy/sandcrab/templates/polvo/sandcrab.toml`), as the Sandcrab design
gives the format:

```toml
[template]
name = "polvo"
version = "<polvo version>"
image = "ghcr.io/polvera-org/polvo-sandbox:<polvo version>"
external = true

[tools]
tiers = ["core", "process"]
```

The operator (or `install.sh`) pulls or builds the image, then pins it with
`sandcrab template pin polvo`. Sandcrab refuses an unpinned image. **Not verified:** whether the
release publishes the `base` stage as its own image; today only the `app` stage is published
(`deploy/workspace/README.md`, "Published images").

**Mac.** The same Dockerfile target, built on the Mac for `linux/arm64` with Docker, then turned
into a rootfs by Sandcrab's pipeline. The harness CLIs are `linux-arm64` files in a mounted folder
of the Mac. Section 8.3 has what else changes.

---

## 7. The boot self-test and `polvo verify`

Today `createIsolationSelfTest` runs polvo's own probes as pool uids, and `launcher.prove` turns
its report into the two capabilities (`apps/api/src/compose.ts:244-273`).

With the Sandcrab launcher:

| Today | Becomes |
| --- | --- |
| The wall lines (`child-caps`, `loopback-refused`, `dns-refused`, `gateway-refused`, `userns-refused`, `sandbox-refused`, `login-refused`) | Sandcrab's self-test of the `polvo` template: `caps-empty`, `no-new-privs`, `userns-refused`, `net-loopback-only`, `net-external-refused`, `dns-refused`, `gateway-refused`, `metadata-refused`, `forward-reaches-target`, `forward-only-declared`, `forward-fails-closed`, `fs-outside-mounts`, `other-sandbox-unreachable`, `exec-env-exact`, `tree-kill` |
| `egress-reachable` and the computer lines (`api-environ-refused`, `db-refused`, `api-port-refused`, `data-not-readable`) | Four lines of polvo's own, run by one `exec` in a sandbox of group `probe` with the egress endpoint and no folder: the egress proxy answers 407 without a token; `127.0.0.1:<POLVO_PORT>` is refused; the database port is refused; `<dataDir>/db` does not exist. They live in `packages/engine/src/isolation/` (a new small file) and feed `prove` |
| `checkIsolationAtBoot` with `POLVO_REQUIRE_ISOLATION` (`apps/api/src/ops/isolation.ts:84-95`) | `await launcher.ready()`, then the same rule on `launcher.capabilities().isolation.ok` |
| `polvo verify` through the ops socket (`apps/api/src/ops/cli.ts:155`) | The API calls `launcher.verify()` (a fresh self-test) and polvo's four lines, and prints both lists. It also prints the backend, and Sandcrab's `hardware_isolated` and `multi_tenant_safe`, which polvo's two capabilities do not carry |
| `GET /api/instance/isolation` | The same report. **Not verified:** how far the report's line shape must change for the web app |

---

## 8. Deployment

### 8.1 The switch

`POLVO_ISOLATION` gains a third value, **`sandcrab`** (**new**; today `users` and `none`,
`apps/api/src/config/isolation.ts:35-58`). With it:

- `compose.ts` builds `createSandcrabLauncher({local: createLocalLauncher(), ...})` and binds that
  (`compose.ts:220-221` today binds the local one);
- two more variables are read, both **new**: `POLVO_SANDCRAB_SOCKET` (the server's socket; on Linux
  `/run/sandcrab-server/server.sock`) and `POLVO_SANDCRAB_TEMPLATE` (default `polvo`);
- the egress proxy, the model proxy and the per-run TMPDIR are on, as with `users`.

About 35 places in `packages/engine/src` and `apps/api/src` compare `isolation` with `"users"`.
Each means one of two things, and the mode step sorts them:

| Meaning | Examples | With `sandcrab` |
| --- | --- | --- |
| "Runs are isolated" | the egress proxy (`compose.ts:227`), the run's own TMPDIR (`runs/request.ts:139`), autonomy condition 1 | true |
| "There are run uids to manage" | the env guard's sweep (`runs/runner.ts:93-99`), the hold (`:111`), `chown` of run folders | true while the pools exist (8.2), false after |

`users` stays the default until the live checks pass on a VPS and a Mac. Then the default becomes
`sandcrab`. Then `users` is deleted (section 9).

### 8.2 Linux

Polvo stays a container. The server is a root systemd service on the host.

| File | Change |
| --- | --- |
| `deploy/workspace/compose.sandcrab.yaml` (**new**, an overlay like `compose.postgres.yaml`) | `POLVO_ISOLATION: sandcrab`. The two named volumes (`compose.yaml:71-72`) become binds of host directories at the same path: `/var/lib/polvo:/var/lib/polvo` and `/opt/polvo-harness:/opt/polvo-harness`. The entrypoint already insists on `/var/lib/polvo` inside (`entrypoint.sh:57`), so the host path is that one. Plus `/run/sandcrab-server:/run/sandcrab-server` (the socket's **directory**: the server replaces the socket file at every start), and `group_add: ["${POLVO_SANDCRAB_GID}"]` (**new** variable: the numeric gid of the server's `socket_group`) |
| `/etc/sandcrab/server.toml` (**new**, written by `install.sh`) | `backend = "docker"`, `socket_mode = "0660"`, `socket_group`, `allow_uids = [<POLVO_UID>]` (60999 by default, `Dockerfile` `ARG POLVO_UID`), `selftest_on_start = ["polvo"]`, and the allowed roots: `rw` for `repos`, `checkouts`, `scratch`, `memory`, `agent-home`, `harness-state`, `runs` and `untrusted` under `/var/lib/polvo` (the folders `entrypoint.sh:143` makes), `ro` for `/opt/polvo-harness`. Not `/var/lib/polvo` itself: `db/` and `policy/` are then outside every root. `max_sandboxes` at least `2 * POLVO_MAX_RUNS + 8` |
| `deploy/workspace/install.sh` | A `--sandcrab` path (**new**): install the `sandcrab` binary and its unit, write the config, build or pull and pin the template, and once, with the stack stopped, copy the two volumes (`POLVO_DATA_VOLUME`, `POLVO_HARNESS_VOLUME`, `install.sh:1087-1088`) into the host directories with numeric owners kept. Rootful Docker only: see open point O5 |
| `deploy/workspace/backup.sh`, `restore.sh`, `polvo` | They name the volumes; they learn the host directories |
| `deploy/workspace/entrypoint.sh` | Unchanged during the transition: the firewall still loads and nothing uses it. It is reduced in section 9 |

During the transition the uid pools stay configured. Every sandbox runs as the uid the local
launcher would have used, so every file is owned as before and switching back to `users` needs no
repair. This rests on a Sandcrab acceptance test that has not run: a sandbox user different from a
root server's, on Docker's Unix transport (the Sandcrab design, 16 point 4).

Upgrading the server: stop polvo (its runs end, `stop_grace_period: 30s`), upgrade and restart
`sandcrab-server`, start polvo. There is no live drain in this flow.

### 8.3 Mac

Polvo as a host process, the server as its child.

- `compose.ts` starts `sandcrab server --config <file> --lifeline-stdin` through the local launcher
  as `host` with `stdin: "open"` and never writes to it, so the server dies with polvo. The socket
  is in a directory polvo made, mode `0700`. The config is written by polvo: `backend = "libkrun"`,
  the allowed roots as in 8.2 under the data directory, the harness root.
- `sandboxUser: "peer"`. There are no run uids on a Mac, so this mode needs the engine to work
  without them: section 9, step "no run uids". The grouping keys are then explicit.
- `POLVO_DATA_DIR` is resolved with `realpath` when the config is read.
- The harness root is a folder of the Mac, not `/opt/polvo-harness`: a **new** variable,
  `POLVO_HARNESS_DIR`, wired to the installer's existing `root` option
  (`harness-install/installer.ts:101-102`). The installer is `managed` only in the workspace container
  today (`apps/api/src/compose/harness.ts:46`); it becomes managed with `sandcrab` too.
- Three kinds of `host` call cannot stay on a Mac host, because the files are Linux programs or
  must be:
  - the installer's `gpgv`, `tar` and `npm ci` (`recipes.ts:68`, `:199`, `npm.ts:115`): `npm ci`
    on macOS installs macOS binaries. They become `run` specs of group `install`, with the staging
    folder `rw` and, for `npm ci`, the egress endpoint;
  - the installer's version check: already a `run` spec (2.2);
  - the plugins' probes (`claude --version`, `auth status`, `--list-models`, a test prompt), which
    run the CLI as `host` (`harness/proc.ts:111`; finding F1 of the launcher spec). See open
    point O3.
- What the owner installs: `sandcrab` and its pinned libkrun (`sandcrab libkrun install`), and
  Docker, which the rootfs pipeline still needs to build the template. Polvo itself as a host
  process has no installer today: `apps/api` has `pnpm start`
  (`node --env-file-if-exists=.env dist/main.js`) and nothing that keeps it running. **Not
  designed here:** a launchd unit and a Mac path in `install.sh`, which today installs the
  container in Colima or Docker Desktop.

---

## 9. Transition and deletions

Order:

1. **Suite and folders** land on the local launcher. Nothing changes for an install.
2. **The adapter**, against the fake. Nothing changes for an install.
3. **Pilot**: the conformance suite and the extra cases through a real server, Docker and libkrun.
4. **`POLVO_ISOLATION=sandcrab`** on the VPS, pools still configured. Rollback is the variable.
5. **No run uids** (needed for the Mac, and the end state on Linux): the engine hands out
   `runAs: null` and explicit groups under `sandcrab`; `@polvo/workspaces` takes an identity where
   it takes `runAs`; slots are numbered folders; no `chown`. On Linux this comes with one
   `chown -R` of the data directories to polvo's uid, and it is the point of no cheap return.
6. **Default flips** to `sandcrab`. `users` is still there, by name.
7. **Deletions.**

The deletion list is the one of `docs/plans/project-structure.design.md` ("Deleted when Sandcrab
lands"), checked against this branch. Two paths have moved since that page was written.

| Item of that list | On this branch | Exists |
| --- | --- | --- |
| "the privilege code of `packages/kernel/src/harness/proc.ts`" | **moved**: `packages/kernel/src/harness/local/privileges.ts`. `harness/proc.ts` now holds `execCapture`, `probeChildCaps` and `describeLimitStop` only; `probeChildCaps` goes, the other two stay | yes |
| "`run-user-holds.ts`" | **moved**: `packages/kernel/src/harness/local/holds.ts` | yes |
| not on the list, same reason | `packages/kernel/src/harness/local/sweep.ts`; the pid half of `local/reap.ts` stays for `host` runs of the local launcher in development | yes |
| `packages/engine/src/sandbox/netns.ts`, the slot uid pool, its cleaning and quarantine | `sandbox/netns.ts`; `SlotPool` in `sandbox/index.ts:164-192`; `sandbox/slot-procs.ts`; the `lchown` half of `sandbox/slot-dirs.ts` | yes |
| most of `packages/engine/src/isolation/` | `lines-walls.ts`, `lines-sandbox.ts`, `lines-computer.ts`, `ports.ts`, `probes.ts`, most of `self-test.ts`; `packages/engine/test/isolation/` | yes |
| `packages/engine/src/runs/untrusted-home.ts`, the ownership work in `harness-state.ts` and `run-dir.ts` | all three files | yes |
| conditions 1, 2, 3 and 5 of `runs/autonomy.ts` and the run-env guard | `runs/autonomy.ts:5-11`; `createRunEnvGuard` at `runs/autonomy.ts:416`. Condition 3 stays as "the launcher's `isolation` is ok" | yes |
| the privilege drop in `packages/workspaces/src/proc.ts` | `assertRunAs` and the `runAs` option (`proc.ts:41`, `:56-66`, `:99`) | yes |
| `apps/api/src/ops/harness-user.ts`, `held-uids.ts`, `isolation.ts`, the pools in `apps/api/src/config/isolation.ts` | all four files. `ops/isolation.ts` keeps the ops socket for `polvo verify` | yes |
| `deploy/workspace/polvo.nft`, the seccomp change for namespaces, the uid pools and the extra capabilities; `scripts/test-isolation.mjs` | `polvo.nft`; `seccomp.json`; the `useradd` loop of the `Dockerfile`; `cap_add: [SETUID, SETGID, SETPCAP, KILL, CHOWN, NET_ADMIN]` (`compose.yaml:86`); `scripts/test-isolation.mjs`; `compose.isolation.yaml` | yes |
| slice B of `docs/plans/agent-computer.design.md` (`polvo-boxd`) | the document exists; nothing was built | n/a |

Also deleted then: `LaunchBase.local`, `RunAs` inside `LaunchIdentity`, `RunRequest.runAs` and the
plugins' `chown` calls (decision D1 of the launcher spec), `runs.pid` and `runs.harness_command`
(decision D2).

---

## 10. The conformance suite: what lands first

`packages/kernel/src/testing/conformance/launcher.ts`. All three changes keep the local launcher's
two runs green (`packages/kernel/test/launcher.test.ts:76`,
`packages/engine/test/isolation/privilege-drop.test.ts:39`).

**(a) The program path.** `const NODE = process.execPath` (line 33) is the client's interpreter.
In a sandbox that path need not exist, and on a Mac it is a macOS binary.

- `LauncherConformanceOptions` (lines 25-31) gains `program?: string`: the path of `node` where a
  `run` process runs. Default `process.execPath`.
- `ctx.node` (line 107) builds its argv from it.
- The `host` case (line 306) builds its argv from `process.execPath` whatever `program` is: a
  `host` process runs on the host.
- Lines 196 and 220 use `process.execPath` inside the child's script. That is the child's own
  interpreter and stays.

**(b) The two pid lookups.** The suite reads a pid printed by the child and looks it up in its own
process table: `goneWithin(grandchild, 5000)` at line 207, and `!alive(pid)` at line 229. Through a
sandbox the pid belongs to another pid namespace, and both tables are small, so a collision is
likely.

- Line 207 runs only `if (h.orphan)`, like line 208 beside it.
- Line 229 is in an `exec` case, which has no handle. The case first asks the launcher once: a
  spawn of `node -e ""` whose `orphan` is read and whose `exit` is awaited. A null `orphan` skips
  the lookup.
- What stands in for them with a sandbox launcher: `cancel` and `exec` resolved, which Sandcrab
  answers only after the supervisor reported the tree empty, and the self-test line `tree-kill`.

**(c) Sweep by grouping key.** The real sweep runs only with a run user (the gate at line 319), and
asserts through `h.orphan` (lines 321, 323).

- The gate becomes: return unless `as` is a `run` identity with a run user **or** a `group`.
- Line 321 asserts `h.started`. Line 323 runs only `if (h.orphan)`.
- The rest stands: `sweep` answers `true` (line 322), `h.exit` resolves (324), a second sweep
  answers `true` (325), no hold was taken (326).
- Lines 317-318 stand for every launcher: `sweep` rejects `HOST` and `runIdentity(null)`.
- A launcher that sweeps by uid only is never given a group without a run user.

The pilot's call: `launcherConformance(() => sandcrabLauncher, {as: runIdentity(null, "conformance"), program: "/usr/local/bin/node"})`.
The suite's specs have no folders (`folders: []` at line 99; dropped for `exec` at line 104), so
the adapter runs them in sandboxes with only the program mounts.

---

## 11. Open contract points

Each with a recommendation. None blocks the first two flow steps.

| # | Point | Recommendation |
| --- | --- | --- |
| O1 | Where the adapter lives. A folder of `@polvo/kernel` makes every package depend on the SDK tarball transitively; a package `@polvo/sandcrab` has one consumer, which the ground rules refuse | The kernel folder, with the lint rule. Revisit with `harness-kit` |
| O2 | `started` is always true, so `runHarnessDuplex` calls `drive` for a CLI that is not there, and the run can end with two fatal errors: the driver's "the peer went" and "could not start" (`duplex.ts:103-111`) | In `duplex.ts`, when the exit has a `spawnError`, emit only that one. A three-line change in the suite step |
| O3 | On a Mac, a plugin's `probe` runs a Linux CLI as `host`. Invariant 5 forbids the adapter to move a `host` spec into a sandbox | The host sets a "probe identity" beside `bindLauncher` (`host` by default; a `run` identity of group `probe` under `sandcrab`), and `execCapture` uses it when the caller gives no `runAs`, with the env's `HOME` as its folder. This also closes finding F1 on Linux. Needs the owner: it changes what a plugin's probe can read |
| O4 | Mirrors: one read-only mount per checkout (`7 + 2n` mounts, at most 4 extra folders) or `repos/<hex>` once (`7 + n`, every mirror of the space visible to the run) | Per checkout, and refuse a fifth extra folder. **Not verified:** whether another folder's mirror is readable by a run today |
| O5 | Podman and rootless Docker. `install.sh` supports Podman (`try_podman`). The peer uid the server sees is then a mapped one, binds change owner, and Sandcrab's Docker backend is untested there | `sandcrab` needs rootful Docker on Linux. Podman installs stay on `users` until the owner decides to drop Podman or Sandcrab supports it. This blocks deleting `users` for those installs |
| O6 | A development stack next to the product on one host. Both would bind `/var/lib/polvo` | The development stack keeps `users` and its volumes until the entrypoint accepts another data path |
| O7 | A sandbox with a pooled lifetime keeps its `/tmp` between two `exec`s of the same key | Accepted: the same key is the same group and the same folders, so the same trust. Spawns never share. Say so in `docs/security.md` |
| O8 | Mount roots: eight folders, not the data directory | As in 8.2. Costs a longer config and a root to add when polvo gains a top-level folder |
| O9 | The idle time (60 s), the idle cap (8) and the TTL (2 min, renewed every 30 s) | Start there; the pilot measures a cold start on both backends and the numbers move with it |
| O10 | `lost` for a workspace call. `git` treats any failure as an error and the caller may try the operation again later by itself | Accepted for the MVP. A server restart is an operator's act with polvo stopped |

---

## 12. What Sandcrab's design does not settle for polvo

These go back into Sandcrab's flow. None was found to need a redesign.

1. **Signal names.** The wire's `ProcessExit.signal` is a number; the SDK's is `string | null`
   with no format given. Polvo compares it with `"SIGXFSZ"`. The SDK must give Node's names.
2. **The stderr tail is capped at 64 KiB.** Polvo's workspace calls keep 1 MiB of characters. The
   adapter works around it through `onOutput`; a higher cap, or a tail the SDK computes from the
   stream as it does for stdout, would remove the workaround.
3. **Mount points on libkrun.** The rootfs is a read-only ext4 image, and polvo's mount paths are
   arbitrary absolute paths (`/var/lib/polvo/checkouts/<hex>/<id>`, `/Users/<name>/...`). The
   design does not say how the guest gets a directory to mount on. Its "not verified" list has the
   `/tmp` ordering only.
4. **A sandbox with no mounts and a user that has no passwd entry** must start and run a process:
   the conformance suite does exactly that.
5. **`destroyByLabel` and `listSandboxes` by two labels** with one of them shared by every sandbox
   of the client (`polvo.owner`): "all must match" is what the design says, and the adapter relies
   on it.
6. **The sandbox count.** The default of 64 per server is close for `POLVO_MAX_RUNS` above 24. The
   `LIMIT_EXCEEDED` answer is mapped to `unavailable`; the config sets the number.
7. **A sandbox user different from a root server's** on Docker is the only configuration the Linux
   transition uses. It is an acceptance test of Sandcrab's `docker-backend` step that has not run.

---

## 13. Not verified

- Nothing was built or run. Every statement about behaviour is from reading.
- The Sandcrab server, SDK and protocol 0.3 do not exist yet. Every SDK name here is from its
  design and may change.
- What `HOME` and `TMPDIR` a check's env carries, and so whether a check needs more folders.
- That every workspace call as a run user stays inside the four per-space roots of 2.2. The call
  sites were listed (`checkouts.ts`, `pinned-checkouts.ts`, `core.ts`, `attachments.ts`,
  `agent-git.ts`, `merge.ts`, `snapshot.ts`, `memory.ts`), not read line by line. The
  `strictFolders` fake is what finds the rest.
- Whether a run reads another folder's mirror today, and the file modes of `repos/<hex>`.
- That a computer run always has an MCP URL, so the broker's port is always declared.
- The exact folder of `memoryDir` under `memory/<hex>`.
- How the web app reads the isolation report, and what its shape must become.
- Cold-start time of a sandbox on either backend, and so whether a sandbox per check step (the
  sweep after each step) is acceptable.
- `ssh` and other programs that need a passwd entry, on libkrun where the sandbox runs as the Mac
  user's uid.
- Whether the `base` image stage is, or can be, published by the release workflow.
- The plugins' own launch code beyond the sites the launcher spec lists.
