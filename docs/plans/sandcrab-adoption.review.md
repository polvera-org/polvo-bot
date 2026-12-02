# Sandcrab adoption: review of the adapter, the switch and the agent folders

Step `verify-code` of [sandcrab-adoption.flow.yaml](sandcrab-adoption.flow.yaml). Reviewed:
`git diff b61f7c4f..0669c50e` (48 commits, 76 files) on `feat/sandcrab-launcher-pilot`, against
[sandcrab-adoption.design.md](sandcrab-adoption.design.md) (decisions Q1 to Q13) and the flow's
step titles, which are the acceptance criteria of this flow.

## Verdict

**PASS WITH NOTES.** Nothing blocks the next steps (the volume move, then the live run). The
sandbox can reach exactly what the design says: its run's folders at the same path, the harness
root read-only, and four loopback ports in polvo's process. No run can end up unsandboxed under
`POLVO_ISOLATION=sandcrab`. With the variable unset, `users` or `none`, no Sandcrab code runs.
Four minor findings below are worth a small follow-up. None of them opens a path a run could use
today.

## How this was checked

- I read every changed source file in `packages/launcher-sandcrab/`, the kernel and engine
  changes, `apps/api/src/{sandcrab,compose}.ts`, `config/{isolation,sandcrab}.ts`, the ops and
  instance changes, `AboutSettings.tsx`, `checkouts.ts` (`ensureAgentDir`), `deploy/sandcrab/`,
  `eslint.config.js`, `turbo.json` and `scripts/ci-scope.mjs`. I traced call sites beyond the diff
  to the engine's recovery, the runner's sweep, purge, the plugins' allow-lists and every reader
  of `POLVO_ISOLATION`.
- I read the tests to see what they assert, not only their names.
- I ran no build or test. As the step's rules require, nothing ran on the laptop. The latest runs
  on the check host are green at the agent-folders HEAD (full and isolation). The real-server
  cases (`POLVO_TEST_SANDCRAB_BIN`) were not run again.
- The vendored SDK tarball's SHA-256 matches `vendor/sandcrab-pilot/README.md`, and
  `pnpm-lock.yaml` pins its integrity.

## Acceptance criteria (the flow's implement steps)

| Step | Criterion | Result | Evidence |
| --- | --- | --- | --- |
| adapter-package | The adapter is its own package and is the only importer of the SDK | met | `packages/launcher-sandcrab/package.json` is the only `@sandcrab/sdk` dependency. `sandcrabBoundary` in `eslint.config.js` bans `@sandcrab/*` everywhere else, and the web views' block repeats the ban |
| adapter-package | The kernel's conformance suite stays and the package runs it | met | `packages/kernel/src/testing/conformance/launcher.ts`. The new `if (h.orphan)` and `sharesPids` guards change nothing for the local launcher, which always has an orphan |
| mounts-and-forwards | The agent's memory folder and `_shared` are two mounts, never the memory root | met | `launch-spec.ts` `outermost`, `map.test.ts:102-122` |
| mounts-and-forwards | Each extra folder is mounted rw with its mirror ro; a fifth extra folder is refused | met | `mounts.ts:84-88`, `map.test.ts:124-143` |
| mounts-and-forwards | The harness root is read-only | met | `programDirs` in `sandcrab.ts:113`; its root is `ro` in `sandcrabMountRoots` |
| mounts-and-forwards | Forwards go to the tool, egress and model proxies and the test DB | met | `runNetworkOf` (`launch-spec.ts`), `networkOf` (`map.ts:96-111`), `map.test.ts` FORWARDS |
| mounts-and-forwards | The sandbox runs as the space's uid and gid, with labels | met | `userOf` (`map.ts:117-128`), `labelsOf` |
| mode-switch | Harness runs go to a sandbox and everything else stays local | met | `bindRunLauncher` is used only by `runHarnessProcess` and `runHarnessDuplex`. Every other caller uses `currentLauncher()` |
| mode-switch | Orphans are recovered by label at start | met | `recoverSandboxes` with the owner label and `createdBefore: startedAt` (`sandcrab.ts:117-126`) |
| mode-switch | A missing service gives a clear error, with no fallback | met | `openSandcrab` throws `SandcrabStartError`. `compose.ts:232-247` closes the DB, unbinds and rethrows. Covered by `sandcrab.test.ts:356` |
| agent-folders | Each agent has a folder in the shared HOME, documented as tidiness | met | `checkouts.ts` `ensureAgentDir`, `instructions.ts` `agentDirLine`, `engine/test/isolation/agent-dir.test.ts:67` |
| service | The deploy files hold polvo's uid, the pool ranges and the roots by name | met | `deploy/sandcrab/server.toml`. The phase 2 roots are commented out until the volume move |

## What a sandbox can reach (my own reading)

**Mounts.** These are the folders of `launchSpecOf`, all computed by the engine
(`enginePaths`, `core/context.ts:231`). None comes from agent input.

| Path | Mode | When |
| --- | --- | --- |
| `checkouts/<hex>/<session>` or `scratch/<hex>/<session>` | rw | always: the workdir |
| `checkouts/<hex>/<session>--<w>` | rw | each extra folder, at most 4 |
| `repos/<hex>/<w>.git` | ro | the mirror of the workdir and of each extra folder |
| `memory/<hex>/<slug>`, `memory/<hex>/_shared` | rw | trusted runs only |
| `agent-home/<hex>` (or the untrusted run's fresh home) | rw | always |
| `runs/<runId>` | rw | always |
| `harness-state/<hex>` | rw | when the plugin uses one |
| `/opt/polvo-harness` | ro | always, when it exists |

The client checks each mount against the roots before the server is asked (`mounts.ts:82-115`):
a plain absolute path, no nesting, inside a root, not rw under a ro root, under the cap, and no
symlink (`checkRealPaths`). The server checks again against its own `[[mount_roots]]`, which
never include the data folder itself, so the database, keys, `ops/` and pages are out. In phase 1
the server's only root is a scratch folder, so the switch fails closed until phase 2: every
spawn is refused.

**Network.** The sandbox network is `disabled`. Each endpoint becomes a forward from the same
guest port to `127.0.0.1:<port>` in polvo's process: tool proxy, egress proxy, model proxy and
test DB. A run user never gets `open` (`runNetworkOf`). A URL that is not loopback gets no
forward, so it fails closed. The proxies authenticate by run token, not by peer uid, so losing
the run's uid on the forwarded connection grants nothing. Unix-socket endpoints are possible in
the adapter, but `launchSpecOf` never declares one. `untrusted/egress.sock` sits at the top of a
mount root, so no run's mount contains it.

**User.** The user is always `{ uid, gid }` of `runAs`. A spec without one is refused
(`map.ts:122-126`). The routing sends only `kind: "run"` with `runAs !== null` to the sandbox
(`apps/api/src/sandcrab.ts:54`), so the server's peer default (60999) is never used by the API.

**umask wrapper** (`map.ts:163-171`). The script is
`umask <m> && [unset PWD && ]exec "$@"`. `<m>` is checked against `^0?[0-7]{3}$` when the
launcher is made (`index.ts:121`). The argv follows `$0` and is used only through a quoted
`"$@"`, so neither an argv nor an env value can inject anything. A non-interactive `sh -c`
(dash in the Debian image) reads neither `ENV` nor `BASH_ENV`. One side effect: a missing
program exits 127 instead of a `spawnError`, so the run's message says "exited 127", not
"could not start". That only changes the wording.

**Routing** (`apps/api/src/sandcrab.ts:61-71`). Under `sandcrab` every space has `runAs` (see
`core/context.ts:269`), so every space run, trusted or untrusted, goes to the sandbox, including
Codex and Antigravity through `acp/local.ts` → `runHarnessDuplex`. These run locally:

- runs with `runAs: null`, that is the plugins' own checks (Cursor's tools check), as before;
- `HOST`;
- every `execCapture` and `currentLauncher()` call: git, checks, sign-ins, probes, slot commands.

That matches Q1.

**Start, shutdown, loss.**

- Start: `openSandcrab` requires the socket, the capabilities, a passed self-test, and mount and
  forward support. Otherwise the API does not start.
- Recovery: lists `{ polvo.owner: <owner> }` made before this process started and destroys
  them. The server already scopes sandboxes to their creating uid.
- Shutdown: after `engine.shutdown()`, `destroyByLabel({ owner })`, then the client closes.
- Server restart: a process ended by it exits as lost, with `RESTART_LINE`. A create while the
  server is down returns `unavailable`. Both become one fatal run error (`run.ts:138-151`).
- Retries: none, so the retry bound is zero and the owner starts the run again. A crashed
  polvo's sandboxes end on their own within the 2-minute TTL, since nothing renews them.

**Unset, `users`, `none`.**

- `isolationFrom` returns `isolation: "users"` for both `users` and `sandcrab`.
- `sandcrabFrom` returns null unless the mode is `sandcrab`, and warns about any Sandcrab
  variable set without it.
- `compose.ts` makes no client and binds nothing without `config.sandcrab`. Covered by
  `sandcrab.test.ts:278`.
- Every other reader of `POLVO_ISOLATION` checks `=== "none"` only: the plugins, the ops CLI's
  `isolationOf`. So `sandcrab` reads as `users` everywhere.
- `/api/about` adds the `sandcrab` value, and the web handles it.

**`ensureAgentDir`.**

- The slug must match `SLUG_RE` and be at most 60 characters.
- The HOME goes through `realDir`, so it must be real, inside the data folder and not the data
  folder itself.
- `mkdir -p -m 2770` runs as the run user. A planted link makes it create at most a folder that
  user could create anyway. The `realpath` check then refuses the result, and the run goes on
  without the line.
- The folder is never made for untrusted runs.
- It is not a separate mount, so it adds nothing to what the sandbox sees.

## Findings

No critical or major findings.

### m1 (minor): a uid sweep does not reach that uid's sandboxes

- **Where.** `packages/engine/src/runs/runner.ts:97` (the N2 sweep when a space's last run ends)
  and `apps/api/src/purge.ts:150-163` (`stopRunUser` before a space's uid is released). Both
  sweep through the local launcher (`currentLauncher()` / `r.launcher`). The harness-run
  launcher's `sweep`, which would destroy by `polvo.group = uid:<uid>`, is never called.
- **Scenario.** A run ends and its sandbox's `destroy` fails, for example because the server was
  briefly unreachable (`index.ts:168-174` ignores the error). The local sweep finds no process
  and reports the uid clear. The next run in the same space starts with a credential while the
  leftover sandbox is still alive, until its TTL (at most 2 minutes). That sandbox has the
  space's `agent-home/<hex>` and `harness-state/<hex>` mounted rw. In purge, the same case
  releases the uid while a sandbox of it still runs; its mounts are folders that were just
  deleted.
- **Impact.** Bounded by the TTL and needs a failed destroy, so this is minor.
- **Fix.** Under `sandcrab`, bind (with `bindLauncher`) a wrapper around the local launcher whose
  `sweep` for a run identity with a run user also calls the sandbox launcher's `sweep`, and
  returns true only if both do. If the server is down, `destroyByLabel` rejects, the sweep
  reports not clear, and the guard refuses: fail-closed, which is the intent of N2.

### m2 (minor): the default owner label is shared by any second stack on the same server

- **Where.** `apps/api/src/config/sandcrab.ts:22-26` (`owner: "polvo"`),
  `apps/api/src/sandcrab.ts:118` and `:137`.
- **Scenario.** A second polvo stack, such as a development or test stack, uses `sandcrab`
  against the same server. It runs as the same container uid 60999, which is the only
  `allow_uids` entry. At its start it destroys every `polvo.owner=polvo` sandbox made before
  then, and at its stop it destroys all of them. Those are the live runs of the production
  stack. The comment says two installs need two owners, but the default makes a collision the
  normal case.
- **Fix (simplest).** Derive the default owner from the install, for example
  `polvo-<first 8 hex of sha256(real data dir)>`, keeping `POLVO_SANDCRAB_OWNER` as the override.
  Or at least state the rule in `deploy/sandcrab/README.md`.

### m3 (minor): a declared folder equal to a mount root is accepted

- **Where.** `packages/launcher-sandcrab/src/mounts.ts:35-36` (`within` includes equality) and
  `:102-108`.
- **Scenario.** An engine bug sets `memoryDir` to `<data>/memory`, or a workdir to
  `<data>/checkouts`. The adapter and, most likely, the server then mount every space's folders
  of that kind into one run. The uid wall still holds, since other spaces' folders are owned by
  other pool uids. But the per-agent wall, which is the point of this flow, would be gone with no
  error. `realDir` in workspaces already refuses `real === root` for the same reason.
- **Fix.** Refuse a declared (non-program) folder whose path equals its root, with a test line
  in `mounts.test.ts`. The harness root, a program folder equal to its `ro` root, stays allowed.

### m4 (minor): the template's self-test is checked once, at polvo's start

- **Where.** `packages/launcher-sandcrab/src/connect.ts:79-88`, called only from
  `openSandcrab`.
- **Scenario.** The Sandcrab server restarts later, for example after an upgrade or a Docker
  change, and its `selftest_on_start` fails. Polvo reconnects and keeps creating sandboxes.
  Only `polvo verify` and the owner's isolation report show the failure.
- **Fix.** Make spawn refuse while `client.capabilitiesSnapshot(template).isolation.ok` is false,
  as `unavailable`. This applies only if the live step shows that the server itself does not
  already refuse creates after a failed self-test. Check that first; if the server refuses, close
  this as a note.

### n1 (note): `harnessRunLauncher.reap`'s sandbox branch is never reached in production

Recovery (`packages/engine/src/recovery/index.ts:88`) skips any run with no pid and gets the
local launcher (`compose.ts:391`). Sandbox orphans are handled by `recoverSandboxes` at start and
by the TTL. The outcome is correct. `sandcrab.test.ts:124` asserts a routing that only a future
caller would use.

### n2 (note): "memory stays private" covers the memory folders only

`agent-home/<hex>` and `harness-state/<hex>` are rw in every trusted run of the space. They hold
each agent's harness transcripts and caches, which can quote what an agent read from its own
memory. The live check "another agent's memory folder does not exist" will pass, and the
contents can still cross through those two folders. Decision Q9 accepts this. The `docs` step
must say it plainly and not claim that memory contents are private to an agent.

### n3 (note): the mount-path TOCTOU is Sandcrab's to close

Polvo's `realpath` check (`mounts.ts:121-132`) is advisory. Between the server's check and
Docker's bind, a process that can write an ancestor of a mount path below its root could swap in
a link. Inside a sandbox, no run sees those ancestors. On the host, only local processes of the
space uid can: checks, until phase 4. If the swap won, the sandbox would still run as the space
uid, so file permissions bound what it reaches. The server reports `mount_identity_checked`. The
live step should confirm that a swapped path is refused.

### n4 (note): the allowed sandbox ranges include 60997 to 60999

`server.toml:39-40`. Nothing in this phase asks for them. A sandbox with gid 60999 would get
group rights over everything polvo writes (umask 0007) inside its mounts. They are kept because
`selftest_on_start` runs as 60999:60999. That is acceptable for one owner. If the self-test does
not need the gid, narrow both lists to `[[61000, 61255], [62000, 62063]]`.

### n5 (note): what the live step depends on

- `deploy/workspace/compose.yaml:62` hard-sets `POLVO_ISOLATION: users`. Turning on `sandcrab`
  needs a compose change, along with the socket directory bind and the data folders at the same
  path.
- The Sandcrab server is now a hard start dependency (`compose.ts:232-247`): if it is down, the
  API does not start. The live step should try a host reboot, to see the order Docker, then
  `sandcrab-server`, then polvo's container restart.
- `deploy/sandcrab/README.md` still says to build on a build host and never on the server.
  Decision Q6 says to build on the server after the clean-up.

### n6 (note): the security properties are asserted at the spec level only

`map.test.ts` and `sandcrab.test.ts:296` assert the exact mounts, forwards, user and labels the
server is asked for, and that a root outside the roots is refused. The server's enforcement is
proven only by the real-server cases, which CI skips without `POLVO_TEST_SANDCRAB_BIN`, and by
the live step.

### Fixed in this review

- `deploy/sandcrab/README.md` still described a `sandcrab` socket group (`0660 root:sandcrab`, a
  `group sandcrab` row) after `abc1dd7a` moved the socket to polvo's gid. Fixed in `975204f9`.

## The design question: the agent folder and the harnesses' allowed-write folders

**Acceptable for now. It does not defeat the folder's purpose.** The folder is for clones and
downloads. Those happen through the shell (`git clone`, `curl`), which the harnesses gate by
command, not by file path. Only a file-tool write there (Claude's `Edit` and `Write`, an ACP
write) falls outside the allow-lists, and then it asks.

- In Claude, the folder is not in `memoryDirsOf`, so the write goes through the permission tool.
- In Cursor, `outsideDenies` keeps `/var`, because the run's other folders sit under it. So the
  folder is not denied; Cursor treats it as it treats any other path.
- In ACP, `bridge.ts:367` auto-allows only the memory roots, so other writes ask.

The cost is an approval card, not a wall. In a run that works without asking, that card becomes
a refusal of that one write.

The simplest fix, when the owner sees such cards, is to pass `agentDir` on the `RunRequest` and
add it wherever `memoryDir` is added: Claude's `memoryDirsOf` rules, Cursor's
`permissions.ts:304`, and ACP's `bridge.ts:367` and `computer.ts:39`. It is a few lines per
plugin. It is not needed before the live step. The live step should note whether any card shows
up.

## Before a live deploy

- **No code blocker.**
- **Preconditions, all in the flow already:**
  - the volume move (phase 2);
  - the phase 2 roots uncommented in `server.toml` and `polvo.conf`;
  - polvo's compose with the socket directory and `POLVO_ISOLATION=sandcrab`.
- **Recommended before turning it on**, since all are small:
  - m1 (the sweep that misses sandboxes);
  - m2 (the shared owner label), if a second stack could ever point at that server.

## What the live step must still prove

1. From inside a run's sandbox:
   - another agent's `memory/<hex>/<slug>` does not exist;
   - `memory/<hex>/.git` and the data folder's database and keys are absent;
   - `_shared` is writable;
   - an address outside the four forwards is refused, including polvo's API port and the host's
     other services.
2. File owners and modes made in the sandbox match `users`, with umask 0007, for the checkout,
   memory and HOME.
3. The server refuses a mount outside its roots, a symlink in a mount path, and a swapped path
   (n3). It also refuses a uid or gid outside the ranges.
4. A Sandcrab restart during a run ends it with the restart sentence. The next run starts after
   the reconnect. Nothing retries in a loop.
5. Polvo's restart destroys only its own owner's sandboxes, and a host reboot comes up in order
   (n5).
6. Whether the server refuses creates after a failed self-test (m4).
7. Whether any harness asks for approval on a write to its agent folder (the design question).
8. The server's journal does not record a spawn's env. Runs carry proxy and MCP tokens there.
9. Switch back to `users` and check that a run works.
