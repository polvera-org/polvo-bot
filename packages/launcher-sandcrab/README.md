# @polvo/launcher-sandcrab

A `Launcher` (`@polvo/kernel/harness`) that runs every `run` spec in a Sandcrab sandbox and hands
every `host` spec to a wrapped local launcher, unchanged. The only package that imports the
Sandcrab SDK (`@sandcrab/sdk`); ESLint refuses the import anywhere else. It imports
`@polvo/kernel`, `@polvo/base` and the SDK, never the engine.

`apps/api` uses it for harness runs with `POLVO_ISOLATION=sandcrab` (`apps/api/src/sandcrab.ts`):
`openSandcrab` at start, the launcher bound for runs only (`bindRunLauncher`), `recoverSandboxes`
once, `sandcrabStatus` for `polvo verify`. The design is `docs/plans/sandcrab-launcher.design.md`,
what the pilot built and measured is `docs/plans/sandcrab-launcher.pilot.md`, and the port is
`docs/plans/sandcrab-adoption.design.md`.

```ts
import { connect } from "@sandcrab/sdk";
import { createLocalLauncher } from "@polvo/kernel/harness";
import { createSandcrabLauncher } from "@polvo/launcher-sandcrab";

const client = await connect({ socketPath, clientName: "polvo" });
const launcher = createSandcrabLauncher({
  client,                       // the launcher does not close it
  local: createLocalLauncher(), // every `host` spec goes here
  template: "ts-dev",
  owner: "polvo",               // the `polvo.owner` label: what `close()` and `reap` find
  programDirs: ["/opt/polvo-harness"],          // read-only in every sandbox
  mountRoots: [                                 // the server config's [[mount_roots]], real paths
    { path: "/var/lib/polvo/checkouts", mode: "rw" },
    // ...one per data folder: repos, scratch, memory, agent-home, harness-state, runs, untrusted, authority
    { path: "/opt/polvo-harness", mode: "ro" },
  ],
  sandboxUser: "runAs",         // `runAs`: the spec's uid:gid (Docker); `peer`: the server's default
});
await launcher.ready();         // reads the server's capabilities; never rejects
```

## What a sandbox gets

A run's spec comes from `launchSpecOf` (`@polvo/kernel/harness`); the adapter reads nothing else.

| | |
| --- | --- |
| Mounts | Each folder of the spec at the same absolute path, at its mode: the workdir, each extra folder, the agent's memory folder and the space's `_shared` folder (two mounts, never the memory root), the harness home, the run folder and the state folder read-write; the git mirror of the workdir and of each extra folder read-only. Then `programDirs` read-only. A normal run has 8 mounts, plus 2 per extra folder |
| Forwards | Each endpoint of the spec's network: the same loopback port in the sandbox, to the same port on polvo's loopback (or the endpoint's Unix socket). A run has the tool proxy, the egress proxy, the model proxy and the test database (4421, 4422, 4423 and 5442 in the default stack), so the URLs in its env work unchanged. The network is otherwise `disabled`; only a spec with an `open` network gets `unrestricted`, and `launchSpecOf` never gives a run user one |
| User | `runAs`: the spec's run user's uid and gid, the ones the local launcher would use, so files keep their owners. The server's config must allow them (`allow_sandbox_uids`, `allow_sandbox_gids`) |
| Process | The spec's argv, env and cwd exactly. The SDK has no umask option and a sandbox starts with 022, so the argv is wrapped: `/bin/sh -c 'umask 0007 && unset PWD && exec "$@"' polvo-umask <argv>`, the umask the local launcher's processes inherit (`umask` option; null turns it off). The shell `exec`s the program, so it is the same process; a missing program exits 127 instead of a `spawnError`. The `PWD` the shell adds is unset again (kept when the spec's env has one), so the program sees only the env it was given. Sandcrab sets no HOME: it comes from the spec's env. A run's cwd is its workdir, a mounted folder |
| Labels | `polvo.owner` (this install), `polvo.group` (`groupOf(as)`: for a run `uid:<uid>`, the space's own uid), `polvo.label` (the spec's label, `pool` for an exec), `polvo.run` (the run id, for a `run:<id>` label) |

Refused with `LauncherError("invalid_spec")` before any sandbox is made, with a sentence that
names the folder: more than four extra folders (`MAX_EXTRA_FOLDERS`); two mounts that are equal or
nest; a folder outside every mount root, or read-write under a read-only root; a spec's folder
that is a whole mount root (a program folder may be one: the harness root); a path with `.`,
`..` or a trailing slash; more mounts than the server's cap (16 on Docker); more than 16 forwards;
with `sandboxUser: "runAs"`, a run identity with no run user. A mount path that does not exist or
has a symlink in it is refused the same way; that check reads the disk (`realpath`), at `spawn` and
`exec`.

Exits the server's answers become: `POLICY_UNENFORCEABLE` (a user outside `allow_sandbox_uids` /
`allow_sandbox_gids`, or root) a `spawnError` that says so; `SANDBOX_NOT_FOUND` (the sandbox went
with a restart of the server) a failed run with no code and a line in the stderr tail, like a lost
one.

`recoverSandboxes(client, { owner, before })` lists the sandboxes with this owner's label (made
before `before`, when given), destroys each, and returns `{ found, destroyed, remaining, runs }`,
`runs` being the `polvo.run` labels it found. It rejects only when the list cannot be had.
`apps/api` calls it once at start, with this install's owner label.

A spawn whose process the server's stop ended (the client got `shutdown`, then a signal, or an
exit code from a program that answered the server's cancel by exiting, as some CLIs exit 0 on
SIGTERM) exits as lost too: no code, no signal, and a line in the stderr tail that says the server
stopped. The kernel's run error then reads "was lost: its sandbox went away", not a plain SIGTERM
or "exited without a result (code 0)", on the plain and the duplex (ACP) path alike. A cancel of
polvo's own keeps the exit it got.

`sweep` destroys a group's sandboxes by label. While the server restarts (not connected, or
answering `SHUTTING_DOWN`) it waits for the client to reconnect and asks again, for at most
`reconnectWaitMs` (default 10 s): a server that started again has none of the old process's
sandboxes. Past the bound it rejects, and the host counts the uid as not clear.

`openSandcrab({ socketPath, template })` connects and checks the server can run polvo's runs: it
answers, the template's self-test passed (`selftest_on_start`), it mounts folders and forwards
ports. Otherwise it rejects with `SandcrabStartError`, saying what to check (the service, the
socket's mount, `allow_uids` and the socket's group, the template), and closes the client.
`sandcrabStatus(client, { socketPath, template })` is the same check later, as data; it never
rejects. A host gets the SDK's `SandcrabClient` type from here, never from the SDK.

## Files

| File | What |
| --- | --- |
| `src/index.ts` | `createSandcrabLauncher`: one sandbox per `spawn` and one per `exec` (no pool yet), labels, TTL renewal, `sweep` by group, `reap`, `capabilities`, `ready`, `close`. |
| `src/mounts.ts` | the mounts of a sandbox and their checks: roots, nesting, the cap, extra folders, symlinks. |
| `src/recover.ts` | `recoverSandboxes`: this install's sandboxes, listed by label and destroyed. |
| `src/connect.ts` | `openSandcrab` (connect and check at start), `sandcrabStatus`, `SandcrabStartError`. |
| `src/spawn.ts` | a `spawn` in a fresh sandbox: the `LaunchHandle`, destroyed before the exit is handed back. |
| `src/exec.ts` | an `exec` in a fresh sandbox: the bound covers the create, the output cap, the stderr tail kept by the adapter. |
| `src/map.ts` | launcher spec to Sandcrab sandbox (labels, forwards, user) and process, Sandcrab exit to launcher exit. Pure. |

## The SDK

`@sandcrab/sdk` is a `file:` dependency on the tarball in `vendor/sandcrab-pilot/`, whose README
holds its SHA-256 and source commit. Sandcrab does not publish the SDK yet.

## Tests

`test/map.test.ts`, `test/mounts.test.ts`, `test/recover.test.ts`, `test/connect.test.ts` and
`test/spawn.test.ts` cover the mapping, the refusals, recovery, the start's checks and a server
stop under a run with no Sandcrab server; they run in every check.

`test/launcher.test.ts` runs the kernel's launcher conformance suite (`launcherConformance` from
`@polvo/kernel/testing`) through the adapter against a real `sandcrab server`, plus folders,
network, the server's self-test and timings. It is skipped unless `POLVO_TEST_SANDCRAB_BIN` names a
`sandcrab` binary; the file's header lists the other variables. `turbo.json` passes them to this
package's tests: `POLVO_TEST_SANDCRAB_BIN=<path> pnpm turbo run test --filter @polvo/launcher-sandcrab`.
