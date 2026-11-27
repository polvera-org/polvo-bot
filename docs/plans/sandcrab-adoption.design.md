# Sandcrab adoption: what exists, what is missing, and a phased port

A plan, not a build. It compares what polvo's plans assume about Sandcrab with what Sandcrab is on
2026-11-26, and proposes the order of the port. Issue: #68. The owner settled the open
questions on 2026-11-26: section 8 records the decisions.

Commits read:

| What | Where | Commit |
| --- | --- | --- |
| Sandcrab | the sibling repository `sandcrab`, branch `main`; paths written `sandcrab:<path>` | `6d992dc` |
| Polvo | `origin/dev` | `ba1a144f` |
| The pilot | branch `feat/sandcrab-launcher-pilot`, **local only, not pushed** | `a1952be1` |
| Agent memory (#54) | branch `feat/agent-memory`, in progress | `07ca3854` |

Marks: **[run]** a command run for this page on 2026-11-26; **[read]** read in code or docs at the
commit above, not run; **[reported]** another report says it was run (Sandcrab's milestone reports,
the pilot's results), not run again here; **[not verified]** see section 9.

## 0. The answer in one page

- **Sandcrab is ready to port to on Linux with Docker.** Its server, its TypeScript SDK, mounts at
  the same path, forwards and a 15-line self-test are built and merged **[read]**. Polvo's own
  launcher conformance suite passed through a pilot adapter on Docker and on libkrun
  **[reported]**.
- **Nothing of it is deployed.** The server has no Sandcrab service, no config, no socket and no
  binary that knows the `server` command. It has the template images and one pin **[run]**. The
  live check that proved the service removed it afterwards **[reported]**.
- **Polvo has a pilot, not a port.** The pilot adapter makes one sandbox per call. No caller in
  `apps/api` uses it. The pool, the deployment, the template and the mode switch are not built
  **[read]**.
- **The plans on `dev` are behind.** `project-structure.design.md` still lists a TypeScript SDK and
  guest-to-host endpoints as missing. Both exist. The detailed design
  (`sandcrab-launcher.design.md`) is on the unpushed pilot branch and says of itself that Sandcrab's
  server "does not exist yet".
- **Three things the plans did not see:**
  1. Polvo's data lives in Docker volumes. Sandcrab mounts host folders at the same absolute path,
     so the data must move to host folders first **[run]**.
  2. A sandbox per call costs 0.4 s on the server and up to 2.7 s on a busy host, against 5 to
     10 ms warm **[reported]**. The plan moves about 120 short git calls into sandboxes. That
     needs a pool that does not exist.
  3. Sandboxes are containers of their own. They sit outside the memory cap of polvo's container,
     and the adapter asks for no memory or CPU, so a run would get the template's default.
- **Recommendation:** port the agent's process first, one sandbox per run, with no pool. That is
  the part that gives the memory wall of #54 and it tolerates a 0.4 s start. Checks come next,
  because a check runs code the agent wrote. Polvo's own short commands come last, with the pool.
  This differs from the plans: section 5.

## 1. Sandcrab today

| Piece | State | Evidence |
| --- | --- | --- |
| Host daemon `sandcrab server`, JSON-RPC on a Unix socket, one backend named in its config | built | `sandcrab:docs/server.md:1-12` **[read]** |
| TypeScript SDK `@sandcrab/sdk` 0.1.0: Node 26, ESM, no native code, no dependency | built | `sandcrab:sdk/typescript/README.md:1-12` **[read]** |
| Backends behind the server | Docker and libkrun. Firecracker refuses mounts and forwards | `sandcrab:docs/reviews/sdk-milestone-results.md:103-104` **[read]** |
| Access | peer uid on the socket (`allow_uids`) plus the socket's group. No token, no TCP | `sandcrab:docs/server.md:74-77` **[read]** |
| A sandbox belongs to the uid that made it | built; the cross-uid case has unit tests only | `sandcrab:docs/design/server-and-sdk.md:17`, `sdk-milestone-results.md:95-96` **[read]** |
| Mounts | host folders at the same absolute path, `ro` or `rw`, under the config's `[[mount_roots]]`, no nesting inside one sandbox, no symlink in the path | `sandcrab:docs/design/server-and-sdk.md:900-975` **[read]** |
| Mount cap | 16 on Docker and on libkrun on Apple Silicon. **4 on libkrun on Linux x86_64** | `sandcrab:docs/server.md:105`, `:293` **[read]** |
| Network | `disabled` (default) or `unrestricted`. `egress_restricted` is refused | `sandcrab:crates/sandcrab-core/src/policy.rs:14`, `sandcrab:docs/ROADMAP.md:103-104` **[read]** |
| Forwards | a loopback port in the sandbox, a target in the client's process: a TCP port, a Unix socket or a handler. 16 per sandbox | `sandcrab:sdk/typescript/README.md:117-147` **[read]** |
| Processes | `spawn` with stdin open and streamed stdout; `exec` bounded; exact argv and env, no shell; a supervisor per process kills the tree | `sandcrab:sdk/typescript/README.md:28-80` **[read]** |
| A terminal (PTY) in the process API | absent | `sandcrab:sdk/typescript/src/process.ts`, no such option **[read]** |
| Sandbox user | the client's uid and gid. Another uid needs `allow_sandbox_uids`, another gid `allow_sandbox_gids`; 0 needs `allow_root_user` | `sandcrab:crates/sandcrab-server/src/config.rs:144`, `sandcrab:docs/server.md:119-128` **[read]** |
| Limits | per sandbox: vCPU up to 8, memory up to 16384 MB, pids, nofile. Per process: data, file size, nofile, nproc. Docker does not enforce `disk_mb` | `sandcrab:docs/server.md:107`, `:299` **[read]** |
| Templates | Docker images with a host-local pin. `external = true` takes an image built elsewhere | `sandcrab:crates/sandcrab-core/src/template.rs:48`, `sandcrab:docs/template-pins.md` **[read]** |
| Snapshots, forks | absent on every backend; on Sandcrab's roadmap | `sandcrab:README.md:18-19`, `sandcrab:docs/ROADMAP.md:169-170` **[read]** |
| Persistence | none. Sandboxes, labels and TTLs live in the server's memory. A server restart ends every sandbox | `sandcrab:docs/server.md:147-150` **[read]** |
| Self-test | 15 named lines per template, run as the calling client's uid; a line passes only on a specific refusal | `sandcrab:docs/server.md:240-267` **[read]** |
| Linux install | a root systemd unit and a sample config in `sandcrab:packaging/systemd/` | **[read]** |
| Release | a workflow that builds archives on a tag. No tag and no release exists. The archive holds the binaries, `crabd` and the templates; not the unit, not the sample config, not the SDK tarball | `sandcrab:.github/workflows/release.yml:1-9`, `sandcrab:scripts/package-release.sh:7-17`; `gh release list` is empty **[run]** |

What Sandcrab verified itself **[reported]**, from `sandcrab:docs/reviews/sdk-milestone-results.md`
and `sdk-milestone-live-linux.md`:

- 1037 Rust tests; TypeScript unit 64 of 64; TypeScript end to end 52 pass, 2 skipped, on Docker
  and on libkrun (Linux with KVM, Apple Silicon).
- A root systemd service on a Linux server of the same size as ours (2 vCPU, 7.7 GB, no KVM,
  other containers running), with one client on the host and one in a container that mounts only
  the socket's directory and a data directory. Self-test 15 of 15.
- Numbers on that server: warm `exec` p50 8.8 to 9.8 ms; create plus first `exec` p50 421 to
  449 ms; 16 sandboxes at once in 3.1 s; one forwarded stream 150 to 254 MB/s; server memory 9 to
  12 MB.
- On a restart the client sees `shutdown`, then reconnects 255 ms after the disconnect. Every old
  sandbox is gone.

What Sandcrab did not verify **[reported]**: `unrestricted` network through the server; the
cross-uid guarantee end to end; a program that kills its own supervisor (its tree then lives until
the sandbox is destroyed); a container that dies by itself sends no event; the systemd hardening
options one by one.

## 2. The server today

Read-only commands on the server, 2026-11-26 **[run]**.

| Question | Answer |
| --- | --- |
| A Sandcrab service | None. No unit, no `/etc/sandcrab`, no `/var/lib/sandcrab`, no `/run/sandcrab-server`, no `sandcrab` group |
| A `sandcrab` binary | Not on `PATH`. One release build in a source checkout, built on 2026-11-23 from a branch older than the server. `sandcrab --help` lists no `server` command |
| Images | `sandcrab/base:0.1.0`, built 2026-11-26, 299 MB; `ts-dev`, `python-dev`, `render` from three days before |
| Pin | One user's `base` pin was adopted to the new image (`"source": "adopt"`). It belongs to that user's state, not to a service |
| Sandcrab containers or processes | None from a server. Two stray test processes of an old `crabd`, three days old |
| Node | Not on `PATH`. No Node 26 found in a home directory |
| KVM | No `/dev/kvm`. Docker is the only backend that can run here |
| Docker | 29.10, rootful, cgroup v2, daemon set as `sandcrab:docs/hosting.md` asks (`icc: false`, `no-new-privileges`, loopback publishing) |
| Memory | 7.9 GB, 5.2 GB available, no swap. Polvo's container uses 424 MB of its 5 GiB cap; the test database 87 MB |
| Disk | 96 GB, 20 GB free. Docker images take 24 GB, the build cache 16 GB. The Sandcrab build tree on the server takes 17 GB |
| Polvo's data | Two Docker volumes, 2.5 GB and 2.4 GB, mounted at `/var/lib/polvo` and `/opt/polvo-harness`. Files are owned by uid 60999 as the host sees it |
| The file system under the volumes | Mounted without `nosuid` |
| A sandbox image for polvo | `polvo-isolation:base` exists (979 MB), the `base` stage the isolation suites build. Not a Sandcrab template, not pinned |

So "set up on the server" means today: the images are there. The service must be installed again,
from a binary that does not exist on the server.

## 3. Polvo today

| Piece | State | Where |
| --- | --- | --- |
| The `Launcher` contract with folders and a network per spec | on `dev` | `packages/kernel/src/harness/launcher.ts:33-78` **[read]** |
| A run's spec: folders and endpoints from the `RunRequest` | on `dev`; declared, enforced by nothing | `packages/kernel/src/harness/launch-spec.ts:85-111` **[read]** |
| A Sandcrab launcher | pilot branch only: `packages/kernel/src/harness/sandcrab/{index,spawn,exec,map}.ts` | **[read]** |
| A grouping key on the run identity, for `sweep` | pilot branch only | `launcher.ts` on that branch **[read]** |
| The conformance suite's three changes (program path, pid lookups, sweep by group) | pilot branch only | `packages/kernel/src/testing/conformance/launcher.ts` **[read]** |
| The SDK | pilot branch only: a tarball in git, `vendor/sandcrab-pilot/sandcrab-sdk-0.1.0.tgz`, a `file:` dependency of `@polvo/kernel` | **[read]** |
| The adapter design, the flow | pilot branch only. The flow marks every step after `design` as `todo`, though the pilot did parts of `group-key`, `suite`, `sdk` and the pilot steps | `docs/plans/sandcrab-launcher.{design.md,flow.yaml}` **[read]** |
| The sandbox pool, `POLVO_ISOLATION=sandcrab`, the `polvo` template, the compose overlay, the installer path, polvo's own probe lines | absent everywhere | **[read]** |
| Any caller that starts something through the Sandcrab launcher | none | **[read]** |

The pilot branch is 103 commits behind `dev` and merges with it without a conflict
(`git merge-tree`) **[run]**.

### 3.1 What the pilot proved

From `sandcrab-launcher.pilot.md` on the pilot branch **[reported]**:

- The 14 cases of the launcher conformance suite pass through the adapter, four times each, on
  libkrun on a Mac and on Docker on the build host. Nothing skipped.
- Five more cases pass: a folder at the same path `rw` and `ro`; network `none` and `endpoints`;
  the server's self-test; timings.
- Numbers: create plus start 210 to 273 ms on libkrun; 1.5 to 2.1 s on Docker on a busy build
  host. Warm `exec` 5 to 9 ms on both.
- One Sandcrab SDK bug found and fixed (a listener left on the caller's output stream).

### 3.2 What the pilot did not prove

- A root server. Docker ran as a normal user with a private state directory.
- A sandbox user other than the client's (`sandboxUser: "runAs"`, `allow_sandbox_uids`).
- Polvo in a container, talking to a socket on the host.
- The real proxies behind a forward, and a forward whose target is a Unix socket.
- The pool, TTL renewal, `reap` after a crash, the `lost` and `unavailable` paths, limits.
- The sign-in terminal, checks, workspace calls, sandbox batches, ACP helpers.
- A real harness (Claude Code, Cursor, Codex, Antigravity) in a sandbox.
- The `polvo` template. The pilot used Sandcrab's `ts-dev`.
- Mounts over the cap.

### 3.3 The vendored SDK is not stale

- The tarball's `schema/server-api.schema.json` has the same SHA-256 as the one on Sandcrab's
  `main` **[run]**.
- The last change to `sandcrab:sdk/typescript/src` on `main` is the listener fix (`f13cd40`), and
  the tarball's `dist/exec.js` holds it **[run]**. Later commits on `main` change docs only.
- Only the README inside the tarball differs **[run]**.
- The risk is the name, not the content: `0.1.0` was the version before the fix and is the version
  after it. The file name does not say which build it is. Its SHA-256 does:
  `afabac6fa3e8d8fe54fa2037bdfa717dd48f29369b31cacbe24159c138115901`.

## 4. Gap table

"Plan" is what a polvo document says. PS is `docs/plans/project-structure.design.md` on `dev`. SL
is `docs/plans/sandcrab-launcher.design.md` on the pilot branch.

| # | Topic | Plan says | Reality | Evidence | Consequence for the port |
| --- | --- | --- | --- | --- | --- |
| G1 | SDK | PS decision 7 and prerequisite 1: Sandcrab is a Rust SDK and a one-shot CLI; a TypeScript SDK must ship first | It shipped, with a server behind it | section 1 **[read]** | The prerequisite is met. PS is corrected on this branch |
| G2 | Endpoints | PS prerequisite 2: tunnels go from host to guest only | Forwards from a sandbox with its network off to a port, socket or handler in the client. Throughput measured | section 1 **[read]**, **[reported]** | Met. The three proxies stay in polvo and are reached as the plan says |
| G3 | Smaller gaps | PS prerequisite 3: polled output, no way to close stdin, shell strings, `/tmp` without exec, registered workspaces | Streamed output, `stdin: "open"` with `end()`, argv and exact env, `tmpExec`, mounts with no registration | `sandcrab:sdk/typescript/README.md:28-57`, `sandcrab:sdk/typescript/src/sandbox.ts:16-28` **[read]** | Met, except the template (G12) |
| G4 | Lifecycle | SL 3.1: a spawn has its own sandbox; execs share pooled ones; TTL 2 min renewed every 30 s | The SDK has what this needs: `keepAlive`, TTL, labels, `destroyByLabel`, `listSandboxes` | `sandcrab:sdk/typescript/README.md:149-177` **[read]** | The pool is polvo code and is not built. A per-call sandbox was proved; nothing else |
| G5 | Server restart | SL: a restart ends every run; polvo drains first | True. Nothing is kept across a restart | `sandcrab:docs/server.md:147-173` **[read]**, **[reported]** | An upgrade of Sandcrab stops every run. Polvo has no drain; the order is stop polvo, upgrade, start |
| G6 | A sandbox that dies | not in a plan | No event when a container dies by itself. The sandbox stays listed until its TTL | `sandcrab:docs/server.md:291` **[read]** | A run whose container is killed for memory ends as `lost`. The adapter maps that to a failed run. **[not verified]** with a real kill |
| G7 | Mounts | PS: registered workspaces that may not nest. SL 3.3: same path, 16 per sandbox on every backend | Same path, no registration. 16 on Docker and Apple Silicon. 4 on libkrun on Linux x86_64 | `sandcrab:docs/server.md:105`, `:293` **[read]** | A run needs 8 mounts or more (G8). libkrun on a Linux server cannot hold a run. Linux means Docker |
| G8 | Mount count | SL 3.3: `7 + 2n` for `n` extra folders | #54 adds the shared knowledge folder: `8 + 2n`. `n <= 4` still holds under 16 | section 6 **[read]** | Count the new folder. Refuse a fifth extra folder with a sentence |
| G9 | Same path | SL 8.2: the two volumes become host folders bound at the same path | They are volumes today | section 2 **[run]** | A one-time move of about 5 GB with the stack stopped, and new backup and restore paths. Not built, not tested. It is the riskiest step for the live install |
| G10 | Network policy | PS decision 1: the egress proxy stays in polvo because Sandcrab has no allowlist | Still no allowlist; it is second on Sandcrab's list after a Python SDK | `sandcrab:docs/ROADMAP.md:100-104` **[read]** | The plan holds. Every byte of a run's traffic passes through polvo's process. A forward lives on polvo's control connection, so a run loses its network while polvo is disconnected |
| G11 | Users | SL 8.2: during the transition every sandbox runs as the uid the local launcher would use | Possible, but only inside configured ranges: `allow_sandbox_uids`, `allow_sandbox_gids` | `sandcrab:docs/server.md:84-85`, `:119-128` **[read]** | The config needs the ranges of polvo's pools (60997 to 62063). A sandbox user other than a root server's is verified in Sandcrab's Docker tests **[reported]**; on a live root service only the client's own uid ran |
| G12 | Images | SL 6: one external template `polvo`, the `base` stage of `deploy/workspace/Dockerfile` | External templates exist. The `polvo` manifest does not. The stage is built on the server for the isolation suites but is not published | section 2 **[run]**, `sandcrab:crates/sandcrab-core/src/template.rs:48` **[read]** | Write the manifest, pin the image on the server. Whether a release publishes the stage is open |
| G13 | Exec and streams | SL 4.2, 4.3: field by field | Matches, with four small differences the pilot found (pid lookups, `started`, sweep by group, the output error's code) | `sandcrab-launcher.pilot.md`, "Contract mismatches" **[reported]** | Done in the pilot's adapter and suite. Signal names are Node's (`sandcrab:sdk/typescript/src/process.ts:51`, `:90`), which SL 12 point 1 asked for |
| G14 | Stderr | SL 4.2: the SDK tail is enough up to 16 384 characters | The guest keeps at most 64 KiB, and none when `onOutput` is set | `sandcrab:sdk/typescript/src/process.ts:20-21` **[read]**, pilot **[reported]** | The adapter keeps its own tail. Done in the pilot |
| G15 | Terminal | SL 6: the sign-in runs through `script` in the image | No PTY in the API; `script` inside the sandbox is the only way | section 1 **[read]** | **[not verified]**. The sign-in is the last caller to move |
| G16 | Resource limits | SL 4.2 maps process limits and `pidsMax`, `nofile` | A sandbox also has memory and vCPU. The pilot's adapter passes neither, so the template decides: `base` has 512 MB and 1 vCPU, `ts-dev` 1536 MB and 2 | `sandcrab:templates/base/sandcrab.toml`, `map.ts` on the pilot branch **[read]** | The `polvo` template must set them. Sandboxes are outside the cap of polvo's container (`mem_limit`, `deploy/workspace/compose.yaml:94`), on a host with 7.9 GB and no swap. Runs times memory needs a number from the owner |
| G17 | Disk | not in a plan | Docker does not enforce `disk_mb` | `sandcrab:docs/server.md:299` **[read]** | A run can fill the disk through its sandbox's writable layer, as it can through its folders today. Accepted; say so in `docs/security.md` |
| G18 | Snapshots, persistence | none assumed | none exist | section 1 **[read]** | No gap. Everything a run keeps is in a mounted folder |
| G19 | Performance | SL 13: cold start unknown | 0.4 s on a server like ours, 1.5 to 2.7 s on a busy host; warm 5 to 10 ms | **[reported]** | A sandbox per harness run is fine. A sandbox per git call is not. See section 5 |
| G20 | Host | PS: on a server without KVM only Docker works, and it needs root | True. The server has no KVM. The Sandcrab server runs as root; rootless Docker and Podman are untested | section 2 **[run]**, `sandcrab:docs/hosting.md:65-70` **[read]** | A root daemon on the host is new attack surface next to polvo. It is guarded by the peer uid and the socket's group. Installs on Podman stay on `users` |
| G21 | Isolation level | `docs/roadmap.md`: agents move into "a box of their own, apart from the app and its secrets" | On Linux the box is a hardened container on the shared kernel (`hardware_isolated = false`). On a Mac it is a microVM | `sandcrab:docs/ROADMAP.md:27-29` **[read]** | True as written. Say "container" for Linux in `docs/security.md`, not "VM" |
| G22 | Install | SL 8.2: `install.sh --sandcrab` installs the binary and its unit | No release to download. A build on the server costs 17 GB of a disk with 20 GB free | section 2 **[run]** | Build on the build host and copy two files, or cut a Sandcrab release first. Never build on the server |
| G23 | SDK channel | SL: a tarball until the package is on a registry. The pilot: "must be replaced before anything merges" | No registry, no release, no SDK in the release archive | section 1 **[run]** | See question Q7 |
| G24 | Auth | SL: no token, the peer uid | True. Polvo's uid in its container is 60999 as the host sees it | section 2 **[run]** | `allow_uids = [60999]`. A development stack beside it needs its own uid or its own label (SL 3.2 has the label) |
| G25 | Mac | PS decision 3: `users` stays until Sandcrab passes live on a server and a Mac | Sandcrab passes on a Mac. Polvo as a host process on a Mac has no installer and no service | SL 8.3 **[read]** | The Mac is a project of its own. It should not gate Linux: question Q10 |
| G26 | Seam for ACP | `docs/plans/acp.design.md:31`: Sandcrab supplies its own `HarnessTransport` and its own `local.ts` | Not needed. The Sandcrab launcher sits behind the kernel's `Launcher`, which `local.ts` already calls | SL 4 **[read]** | No second transport. Corrected on this branch |
| G27 | MCP in a sandbox | `docs/plans/acp.design.md:529`: a Sandcrab box has no path to the loopback proxy | A forward gives the box `127.0.0.1:<port>` with the proxy behind it | G2 | MCP-over-ACP is not needed for Sandcrab. Corrected on this branch |
| G28 | Checks first | PS decision 2: checks first, through `StepRuntime`, "milestone one" | SL moves everything behind the `Launcher` at once and makes `StepRuntime` a pass-through | SL 4.4 **[read]** | The two plans disagree. Section 5 proposes a third order |

## 5. Where this page disagrees with the plans

1. **The first thing in a sandbox should be the agent, not checks and not git.** PS says checks
   first. SL moves every command with a run identity, about 120 call sites of polvo's own `git`,
   `find`, `rm` and `ln` among them, and needs a warm pool to make that bearable. Both orders put
   the hard part first. A harness run is one `spawn`, lasts minutes, and already declares its
   folders and endpoints (`launch-spec.ts:85-111`). One sandbox per run, made at start and
   destroyed at exit, needs no pool and is exactly what the pilot's adapter does. It is also the
   part that carries the risk: the agent's process is the one that reads what the web says.
   - Cost: for a while two mechanisms run side by side. Polvo's own short commands keep running
     as the space's uid on the local launcher, so the uid pools, the firewall and the holds stay.
     Nothing is deleted in this phase.
2. **The memory wall is not complete with runs alone.** A check runs commands from the checkout,
   which the agent wrote, as the space's uid (`packages/engine/src/checks/index.ts:252`). That
   uid's group can read every agent folder of the space (`02770`,
   `packages/workspaces/src/memory.ts:53`). So checks must move before #68 can say "another
   agent's memory is unreachable". They are the second phase for that reason, not the first.
3. **The Mac should not gate the Linux default.** PS decision 3 keeps `users` until Sandcrab
   passes live on both. The Mac needs polvo as a host process, the engine without run uids, and
   Linux builds of the harness CLIs. That is more work than the whole Linux port. Keep libkrun
   green in the suite and plan the Mac apart.
4. **"Replace the tarball before anything merges" blocks polvo on a registry for no gain.** The
   tarball is 42 KB and its content is checked above. Record its SHA-256 and the Sandcrab commit
   it was packed from, and merge.
5. **Do not widen the workspace calls yet.** SL 2.2 gives polvo's own git calls one sandbox per
   space with all of `memory/<hex>` mounted. Those commands are polvo's, with arguments polvo
   chose. Moving them buys the deletion of the uid machinery, not safety. It is the right last
   step and the wrong early one.

## 6. Agent memory (#54) through the launch seam

The owner's wish: a run's sandbox holds that agent's memory folder and the space's shared folder,
and no other agent's.

| Question | Answer | Evidence |
| --- | --- | --- |
| Where the folders are | `memory/<hex>/<agent slug>/` and `memory/<hex>/_shared/`, siblings under the space's memory repository | `feat/agent-memory`: `docs/plans/agent-memory.design.md` 3.1; `ensureMemory` in progress returns `{ dir, knowledgeDir }` **[read]** |
| Can the seam say it | Yes, with no change to the contract. `launchSpecOf` lists `req.memoryDir` among the folders today (`launch-spec.ts:99`). `knowledgeDir` goes beside it. `outermost` keeps both, because neither is inside the other | **[read]** |
| Can Sandcrab mount it | Yes: two mounts under one `rw` root `memory`. Mounts of one sandbox may not nest, and these do not | section 1 **[read]** |
| What the run then sees of `memory/<hex>/` | Only the two folders. The parent is created empty as a mount point. Not the other agents' folders, not the repository's `.git` | `sandcrab:docs/design/server-and-sdk.md:918-925` **[read]**; **[not verified]** with polvo's paths |
| The links in the checkout | `.polvo/memory/<slug>` and `.polvo/memory/_shared` are absolute symlinks. They resolve inside the sandbox because a mount has the same path there. A link to another agent's folder dangles | `packages/workspaces/src/core.ts:319` on `feat/agent-memory` **[read]**; **[not verified]** in a sandbox |
| Rights | Both `rw`: the design of #54 lets every trusted run write `_shared`. A sandbox as the space's uid and gid keeps today's owners on new files | **[read]** |
| An untrusted run | No memory and no knowledge folder, as today | `packages/engine/src/runs/request.ts:238` on `feat/agent-memory` **[read]** |

What stays shared between the agents of one space after this, and is not memory: `agent-home/<hex>`
and `harness-state/<hex>` are mounted read-write into every trusted run of the space (SL 1.1). An
agent can leave a file there that another agent's harness reads. That is today's state too.
Splitting them per agent is a change to the harness state layout, not to the port. Say it in
`docs/security.md`.

Two things #54 should do so that the port finds them in place:

- add `knowledgeDir` to `launchSpecOf` in the same commit that adds it to `RunRequest`;
- keep both folders real directories with no symlink in their path. `ensureMemory` already
  refuses a link.

## 7. The port in phases

Each phase ends with something run on the server, and each can stop there.

| Phase | What | What it proves |
| --- | --- | --- |
| 0. Ground | The open questions are signed (section 8). Merge `dev` into the pilot branch and push it. Correct its flow's statuses. Record the tarball's hash and source commit | The suite is still green through the adapter at today's `dev`, on Docker and libkrun |
| 1. Service | Sandcrab on the server as a root service, with no change to polvo: a binary built on the build host or from a release, the unit, a config with polvo's uid, the pool ranges and one scratch mount root. The `polvo` external template from the `base` stage, pinned. Memory and vCPU set in the template | The install path. The self-test, 15 of 15, called as polvo's uid from inside polvo's container. A sandbox as a pool uid on a root service. What the service costs idle |
| 2. Same path | Polvo's two volumes become host folders bound at `/var/lib/polvo` and `/opt/polvo-harness`. Backup, restore and the installer learn the paths. Polvo stays on `users` | Polvo runs unchanged on bind mounts. The way back to volumes works. This is a maintenance window |
| 3. Runs | `POLVO_ISOLATION=sandcrab`: a harness run starts through the Sandcrab launcher, one sandbox per run, as the space's uid. Folders from `launchSpecOf` plus each mirror and the harness root read-only. Forwards to the tool proxy, the egress proxy, the model proxy and the test database. Recovery by label. Everything else stays on the local launcher | A run of each harness in a sandbox. From inside it: another agent's memory folder does not exist, `_shared` is writable, an address outside the forwards is refused. File owners are the same as under `users`. Switching the variable back works |
| 4. Checks and the pool | The pool for `exec` (key, idle time, TTL renewal, the 64-process cap). Checks run in pooled sandboxes with the checkout and its mirror | Cold and warm numbers on the server. A check cannot read a memory folder. With this the wall of #54 is whole |
| 5. The rest | Workspace calls, ACP helpers, the sign-in, the install check and sandbox batches declare folders and move. Polvo's four probe lines and `polvo verify` on top of Sandcrab's self-test | Nothing with a run identity starts outside a sandbox. The isolation suites test the new walls |
| 6. Removal | The engine without run uids; `sandcrab` becomes the default; the deletion list of PS, with the guard cleanup the owner approved | Polvo's container runs with no added capability, no firewall table and no uid pool. An upgrade from the last `users` release works |

The Mac is not a phase here (section 5, point 3).

Phase 1 and phase 0 do not touch each other and can run together. Phase 2 needs phase 1 only for
its last check. Phase 3 needs all three.

## 8. Decisions

Settled by the owner on 2026-11-26. Each was an open question. **Changed** marks an answer that
differs from this page's recommendation; the phases in section 7 are read with these in force.

| # | Question | Decision | What follows |
| --- | --- | --- | --- |
| Q1 | What moves first | The harness run, one sandbox per run. Then checks. Then polvo's own commands | Two launch paths for a while; nothing deleted until phase 6 |
| Q2 | Backend on Linux | Docker | A shared kernel. Right for one owner; not a wall against a kernel exploit |
| Q3 | Sandbox user | **Changed.** One fixed sandbox user, not the space's pool uid | No uid allow-list in Sandcrab's config. The data folders are re-owned to that user. See the note under this table: this does not fit Q1 as phase 3 is written |
| Q4 | Mount roots | The data folders by name (`repos`, `checkouts`, `scratch`, `memory`, `agent-home`, `harness-state`, `runs`, `untrusted`) and the harness root read-only. Never the data directory itself | A new top-level data folder needs a line in the server's config |
| Q5 | Mirrors | One read-only mount per checkout. A fifth extra folder is refused | Four extra folders at most per run |
| Q6 | How Sandcrab reaches the server | **Changed.** Use a binary already on the server if one has the `server` command. If not, free disk on the server first (merged worktrees, caches, leftover containers, images and volumes from earlier Sandcrab builds), then build there | No build host copy step. Section 2 found only an older binary without `server`, so expect the clean-up and the build. A release with checksums is still needed before anyone else can install |
| Q7 | The SDK tarball in git | Keep one tarball, with its SHA-256 and source commit beside it; it may merge. A registry when Sandcrab publishes | A binary file in the repository until then |
| Q8 | Memory and CPU per sandbox | Start at 2 vCPU and 2048 MB in the `polvo` template; measure a real run of each harness in phase 3; then set the number and the run limit together | Until measured, a guess. Two runs at that size take most of the memory left beside the app |
| Q9 | `agent-home` and `harness-state` | **Changed in part.** They stay shared by the agents of a space, so the harness sign-ins stay one per space. Inside them each agent gets its own folder to work in. This is tidiness, not a wall: an agent can still walk to another agent's folder there. Memory stays private. Written down as a known limit | A small layout change in the shared home; no new sign-ins |
| Q10 | The Mac | Out of #68. Its own issue after phase 3 | `users` is deleted on Linux before a Mac install exists |
| Q11 | Upgrading Sandcrab | Stop polvo, upgrade, start. No live drain. The owner picks a time with no runs | An upgrade at the wrong time ends the runs in flight |
| Q12 | Where the adapter lives | **Changed.** Its own package, not the kernel folder | `@polvo/kernel` does not depend on the SDK. The pilot's files move out of `packages/kernel/src/harness/sandcrab/`; the conformance suite stays in the kernel and the new package runs it |
| Q13 | The design on the pilot branch | It stays the reference for the adapter. Its order, its deployment status and its "not built" lines are replaced by this page | Two documents until the pilot branch lands |

**Q3 against Q1, to settle when the flow is written.** Phase 3 says a sandboxed run keeps the
space's uid so that file owners match the `users` launcher and the switch back works. With one
fixed sandbox user that no longer holds: files a sandboxed run writes belong to the fixed user,
and a run of the old launcher, as the space's uid, may not be able to change them. Two ways to
keep the gradual move of Q1: re-own the data to the fixed user once, in the phase 2 window, and
let the old launcher run as that user too until phase 6 (the per-space uid wall is gone during
the move; the sandbox is the wall for runs, nothing is for checks until phase 4); or keep both
owners working through a shared group and group-writable folders. The first is simpler.

## 9. Not verified

- Nothing was started on the server. Every statement about the server is from read-only commands.
- Sandcrab's test counts and numbers are from its reports. No Sandcrab test was run for this page.
- The pilot's results are from its report. The suite was not run again.
- The vendored tarball was compared by its schema's hash and by one fix, not built from source and
  compared byte for byte.
- A sandbox as a pool uid on a root systemd service (G11).
- Polvo's real proxies behind forwards, and a Unix-socket target (section 3.2).
- A real harness in a sandbox: its start time, its memory, whether it finds everything it needs in
  the `base` stage.
- Polvo's memory paths as mounts, and the links in a checkout resolved inside a sandbox (section 6).
- The move from volumes to host folders, and backup and restore after it.
- The sign-in terminal through `script` in a sandbox.
- How a run ends when Docker kills its container for memory.
- Whether a binary built on the build host runs on the server (C library versions).
- Whether the release workflow can publish the `base` stage as an image.
- The owner noted a Node 26 left in a home directory on the server. None was found there.
