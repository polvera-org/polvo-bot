# @polvo/launcher-sandcrab

A `Launcher` (`@polvo/kernel/harness`) that runs every `run` spec in a Sandcrab sandbox and hands
every `host` spec to a wrapped local launcher, unchanged. The only package that imports the
Sandcrab SDK (`@sandcrab/sdk`); ESLint refuses the import anywhere else. It imports
`@polvo/kernel`, `@polvo/base` and the SDK, never the engine.

A pilot: nothing in `apps/api` calls it yet. The design is `docs/plans/sandcrab-launcher.design.md`,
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
  sandboxUser: "runAs",         // `runAs`: the spec's uid:gid (Docker); `peer`: the server's default
});
await launcher.ready();         // reads the server's capabilities; never rejects
```

## Files

| File | What |
| --- | --- |
| `src/index.ts` | `createSandcrabLauncher`: one sandbox per `spawn` and one per `exec` (no pool yet), labels, TTL renewal, `sweep` by group, `reap`, `capabilities`, `ready`, `close`. |
| `src/spawn.ts` | a `spawn` in a fresh sandbox: the `LaunchHandle`, destroyed before the exit is handed back. |
| `src/exec.ts` | an `exec` in a fresh sandbox: the bound covers the create, the output cap, the stderr tail kept by the adapter. |
| `src/map.ts` | launcher spec to Sandcrab sandbox and process, Sandcrab exit to launcher exit. Pure. |

## The SDK

`@sandcrab/sdk` is a `file:` dependency on the tarball in `vendor/sandcrab-pilot/`, whose README
holds its SHA-256 and source commit. Sandcrab does not publish the SDK yet.

## Tests

`test/launcher.test.ts` runs the kernel's launcher conformance suite (`launcherConformance` from
`@polvo/kernel/testing`) through the adapter against a real `sandcrab server`, plus folders,
network, the server's self-test and timings. It is skipped unless `POLVO_TEST_SANDCRAB_BIN` names a
`sandcrab` binary; the file's header lists the other variables.
