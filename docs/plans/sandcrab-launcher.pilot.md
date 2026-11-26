# Sandcrab launcher: pilot

Step 3 of the transition in [`sandcrab-launcher.design.md`](sandcrab-launcher.design.md) (section
9): a minimal Sandcrab launcher and the launcher conformance suite through a real `sandcrab server`,
on libkrun (Apple Silicon Mac) and on Docker (a Linux build host). Run on 2026-11-26. A pilot, not
the migration: nothing here is wired into `apps/api`.

## What was built

| File | What |
| --- | --- |
| `packages/kernel/src/harness/launcher.ts` | `LaunchIdentity`'s run kind gains `group?`; `runIdentity(runAs, group?)`; `groupOf()` (design 2.1) |
| `packages/kernel/src/testing/conformance/launcher.ts` | Design section 10: `program` option, pid lookups only when `orphan` is set, sweep by group |
| `packages/kernel/src/harness/sandcrab/{index,spawn,exec,map}.ts` | `createSandcrabLauncher`, exported from `@polvo/kernel/harness` |
| `packages/kernel/test/sandcrab-launcher.test.ts` | The suite through a real server, plus folders, endpoints, the self-test and timings. Skipped unless `POLVO_TEST_SANDCRAB_BIN` is set |
| `vendor/sandcrab-pilot/sandcrab-sdk-0.1.0.tgz` | The SDK, `pnpm pack` of Sandcrab's `sdk/typescript` with the fix below. A `file:` dependency of `@polvo/kernel`. **Temporary and committed** so the branch installs; the real channel (a registry) is open |

Choices the design leaves to the adapter, as the pilot made them:

- **One sandbox per `spawn` and one per `exec`.** No pool. Every sandbox is destroyed before the
  exit or the outcome is handed back, so nothing a call started outlives it. Exec sandboxes carry
  `polvo.label=pool`, spawns the spec's label.
- `sandboxUser: "peer"` in the test on both backends: the suite has no run user, and the Docker
  server ran as a normal user.
- The template is Sandcrab's `ts-dev` (it has `/usr/local/bin/node`; `base` has no node). The
  suite runs with `program: "/usr/local/bin/node"`.
- The `exec` bound covers the whole call: the process gets the time left after the sandbox was made.
- The stderr tail of an `exec` is kept by the adapter from the stream, always (unless merged), not
  only above 16 384 characters: with `onOutput` set the SDK streams stderr and the guest keeps no tail.
- `outputError` is read from the caller's `output` itself: the SDK reports a failed output as a
  refusal (`OUTPUT_FAILED`) without the error's code.
- `sweep` waits for the sandbox creates of its group still in flight and destroys what they make;
  without that, a spawn right before a sweep survives it.
- `capabilities().computer` is never ok: polvo's own computer lines (design 7) are not built.

## Results

Command (Mac; Docker the same with `POLVO_TEST_SANDCRAB_BACKEND=docker` and the Linux `crabd`):

```sh
cd packages/kernel
POLVO_TEST_SANDCRAB_BIN=<sandcrab>/target/debug/sandcrab \
POLVO_TEST_SANDCRAB_TEMPLATES=<sandcrab>/templates \
SANDCRAB_CRABD=<sandcrab>/target/aarch64-unknown-linux-musl/release/crabd \
npx vitest run test/sandcrab-launcher.test.ts
```

The server is started by the test through the local launcher, as `host` with stdin open and
`--lifeline-stdin`, which is how design 8.3 has polvo start it on a Mac. No server or helper was
left after any run.

| Case | libkrun (Mac) | Docker (Linux) |
| --- | --- | --- |
| reads the server's capabilities | pass ×4 | pass ×4 |
| env exact, argv as given, no shell | pass ×4 | pass ×4 |
| malformed spec throws `invalid_spec` | pass ×4 | pass ×4 |
| a program that cannot start arrives in the exit | pass ×4 | pass ×4 |
| stdin end / open | pass ×4 | pass ×4 |
| 1 MiB of mixed UTF-8 and CRLF, ordered and complete | pass ×4 | pass ×4 |
| cancel stops the tree; twice is safe | pass ×4 (pid lookup skipped) | pass ×4 |
| exec leaves nothing behind | pass ×4 (pid lookup skipped) | pass ×4 |
| exec: the bound and an abort | pass ×4 | pass ×4 |
| exec: the output cap, kill and tail | pass ×4 | pass ×4 |
| exec: input and output streams, stderr tail and merge | fail ×1, then pass ×4 (Sandcrab fix) | pass ×4 |
| exec: a failing output stops the tree, never uncaught | pass ×4 (pid lookup skipped) | pass ×4 |
| exec: onOutput tagged; stderr in the tail | pass ×4 | pass ×4 |
| host runs on the host | pass ×4 | pass ×4 |
| sweep refuses host and no group; sweeps a group | pass ×4 | pass ×4 |
| pilot: a folder at the same path, rw and ro | pass ×1 | pass ×3 |
| pilot: network none / endpoints | pass ×1 | pass ×3 |
| pilot: the server's self-test proves isolation | pass ×1 | pass ×3 |
| pilot: timings | pass ×4 | pass ×4 |

The 14 suite cases passed four times on each backend after the fix; the five pilot cases were
added for the last libkrun run and the last three Docker runs (19/19 each). Skipped: nothing.
Docker ran as a normal user (uid 1000, in the `docker` group) with a private state directory, under
the build host's shared e2e lock. The only failure was a Sandcrab SDK bug: `exec` with an `output`
left one `error` listener on the caller's stream (`finished()` without `cleanup`). Fixed in
Sandcrab (`fix(sdk-ts): exec leaves no listener on the caller's output stream`), the tarball rebuilt.

"pid lookup skipped": through a sandbox the pids a child prints belong to another pid namespace, so
the suite does not look them up here (`orphan` is null). What stands in: every sandbox is destroyed
before the exit or the outcome resolves, and the self-test's `tree-kill` line.

## Numbers

p50 / p95 in ms, ten calls each (warm exec: twenty), Sandcrab debug build.

| | libkrun (Mac, M2) | Docker (Linux, 16 threads, other builds running) |
| --- | --- | --- |
| Spawn to first stdout byte (sandbox create + start) | 210–239 / 249–273 | 1532–1645 / 1855–2098 |
| `exec` of `/bin/true` through the adapter (create + exec + destroy) | 216–246 / 246–277 | 2500–2708 / 2834–3183 |
| `exec` in an existing sandbox (SDK, no adapter) | 4.9–5.5 / 6.3–6.6 | 6.4–7.0 / 7.7–9.4 |
| First sandbox of a server | 18 634 once (root file system build), then 215–367 | 2288–4973 |
| Self-test of `ts-dev` | 490 | 4837–6116 |

## Contract mismatches

None blocks the adapter. Each is a change to one side, all already small:

1. **Pid lookups.** `goneWithin`/`alive` on a pid a child printed (the cancel case, "exec leaves
   nothing behind" and, not in the design, the failed-output case). A sandbox's pids are not this
   process's. Changed in the suite (lookup only with `orphan`); the design's section 10 (b) names
   two of the three lookups.
2. **`started`** is always true (O2): the suite already allows it.
3. **Sweep needs a group.** The suite swept only with a run user; the adapter sweeps by label.
   Changed in the contract (`group`) and the suite (gate on run user or group).
4. **`outputError`'s code.** The SDK says `OUTPUT_FAILED` with the message; the contract wants the
   code (`ENOSPC`). The adapter reads it from the stream. Sandcrab could carry the code instead.

## What the pilot did not cover

- **The pool** (design 3.1): idle time, idle cap, key, `keepAlive` renewal across calls. The numbers
  above say it is required: a sandbox per call costs about 0.2 s on libkrun and seconds on a loaded
  Docker host, a warm call 5 to 7 ms.
- **Workspace calls**, checks, ACP helpers, sandbox batches: no caller is switched; nothing outside
  the suite and the five pilot cases ran through the adapter.
- **The sign-in terminal** (a PTY through `script`), and `duplex.ts` with `started` always true (O2).
- **The egress proxy wiring**: endpoints were tested with a plain loopback TCP listener only, not
  with a Unix-socket target (`{port, socket}`) and not with the real proxies.
- **Linux deployment**: a root server, sandbox users other than the peer (`sandboxUser: "runAs"`,
  `allow_sandbox_uids`), polvo in a container talking to the host's socket, the `polvo` template.
- `reap` after a crash, recovery's "no pid" guard, `lost` and `unavailable` paths, `limits` and
  `oomVictim` (the suite passes none), TTL expiry, `close()`, the lint rule that only
  `harness/sandcrab/` imports `@sandcrab/sdk`, `prove` and polvo's computer lines, mounts over the
  cap.

## Changes the flow needs

- **Suite step:** gate the third pid lookup too (the failed-output case), as done here.
- **Adapter step:** the stderr tail is always the adapter's when not merged (design 4.2's last row
  says only above 16 384 characters); `outputError` comes from the stream; the `exec` bound includes
  the create; `sweep` handles creates in flight. All four are in this branch's adapter.
- **Pool first:** no caller should move to the Sandcrab launcher before the pool, given the cold
  numbers. The pilot's per-call sandbox is correct but slow.
- **Template:** the pilot needed a template with node at `/usr/local/bin/node`; the `polvo`
  template (design 6) has it in `base`. The suite's `program` follows the template.
- **Mac paths:** `/tmp` is `/private/tmp`; the test resolves its mount root first, as design 3.3
  wants for the data directory.
- **SDK distribution:** the vendored tarball must be replaced before anything merges.
- Unrelated, seen on the way: `test/harness/duplex.test.ts` fails two cases on this Mac before
  and after these changes (the fake's env carries the shell's variables).
