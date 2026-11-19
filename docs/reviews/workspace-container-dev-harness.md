# Workspace container: dev stack and harness install review (Nebula)

Step `review-dev-harness` of `docs/plans/workspace-container.flow.yaml`. Scope: `3176987..HEAD`
outside `docs/plans` and `apps/www`:

- (a) the side effect of R2's fix 67b4ccb;
- (b) W7, the dev stack: f718f60, 498fa4d and 0643f6c;
- (c) the harness install: ac8ad06, 4789561, e45e023, 982d7f8, 0e9ce04, 14c251c, b3d4fec and
  ffcc1d7.

The spec is design section 14 (amendment 1, amendment 9) and spike S6. Threat model: an agent runs
as a pool uid, possibly prompt-injected, with permissions skipped. It must not read the owner's
secrets or other spaces, and must not change what other runs execute.

## Verdict

**FAIL**, on the dev mount. The checkout mount is protected by a list of secret file names,
snapshotted at start. Ordinary developer actions get around it: a save by rename, a hardlink, a
file created after start, or a secret file whose name is not on the list. A pool uid then reads
the content. I observed all four on the running stack. The wall check still printed `pass` while
two of them were readable.

The harness installer itself is sound. Signature and hash binding, the pins, the scheme, the
volume ownership, the atomic swap and the route's owner check all hold. It needs one fix (M3) in
how it cleans up after the `--version` check.

**Must fix before unattended runs:** M1, M2, M3. **Should fix:** m1 to m6.

| # | Grade | One line |
| --- | --- | --- |
| M1 | Major | The checkout mount's secret masking is a name denylist, snapshotted at start. A save by rename drops the mask; hardlinks, later files and unlisted names (`.mcp.json`, `.aws/`, `.env-local`, `credentials.json`, ...) are readable by every pool uid. |
| M2 | Major | `/tmp/node-compile-cache` belongs to whichever uid makes it first. Every other uid's node (pnpm) then reads V8 code cache from a folder that uid controls: a path to change what other spaces, and possibly polvo, execute. Pre-existing (shared `/tmp`), made concrete by W7's check. |
| M3 | Major | The `--version` check gives the pool uid of a live space a HOME, then polvo deletes that HOME recursively by path: polvo walks a tree another uid controls (symlink-swap race). The check also runs as a uid a live space holds. |
| m1 | Minor | R2 side effect, assessed: two spaces opening at once can, in a narrow window, kill each other's first run. Availability only. Claim the uid first, then kill. |
| m2 | Minor | `POST /api/plugins/:id/install` is gated on the owner of the request's space, but its effect is instance-wide. |
| m3 | Minor | An upgrade deletes version N-2 while a long run may still use it (the Cursor CLI loads files lazily). |
| m4 | Minor | docs/dev.md:227 says the stack "never reads `apps/api/.env`". The first start does (dev-stack.mjs:330). |
| m5 | Minor | Untested branches: manifest `version` mismatch, missing platform entry, size mismatch, the tar members, the HOME override of `DISABLE_UPDATES`. |
| m6 | Minor | The Cursor x64 pin comes from Cursor's own `.sha256` on the same CDN, not from a download of ours (trust on first use from the same origin). |

## Findings

### M1 (Major, security): the dev mount's secret masks can be bypassed four ways, and the check passes

**Where:**
- `deploy/workspace/compose.dev.yaml:34-39` mounts the whole checkout read-only.
- `scripts/dev-stack-secrets.mjs:25-43` is the name list.
- `:93-101` puts each mask on as a single-file bind.
- `scripts/dev-stack.mjs:356-363` computes the masks once per start.
- `:456-494` runs the wall check only at start and on `check`.
- `dev-stack-check.mjs` judges by name only.

**Attack:** a pool uid reads `/opt/polvo/current/**`. From macOS a bind mount keeps no owners
(amendment 9), so whatever the masks miss is readable. The owner's goal is to leave this running
overnight while working in the same checkout.

**Evidence (run on Docker Desktop 29.1.3 arm64, the existing `polvo-dev` image, at HEAD).** Before
the start I created `.nebula-probe/a.env` (secret A), a hardlink `.nebula-probe/hl.txt` to it, and
`.nebula-probe/.mcp.json`. Then I started the stack:

1. The wall check printed `pass uid 61001 reads no secret through the checkout mount`.
2. As 61001:
   - `a.env` read empty (masked);
   - `hl.txt` printed `PROBE-SECRET-A` (hardlink);
   - `.mcp.json` printed its content (name not on the list).
3. On the Mac I replaced `a.env` by rename (`printf … > .a.env.tmp && mv -f .a.env.tmp a.env`,
   which is what `sed -i`, JetBrains safe write, many dotenv tools and `cp` over a temp do). I also
   created `late.env`.
4. As 61001, two seconds later:
   - `a.env` printed `PROBE-SECRET-B-ROTATED`. The mask's mount had gone from
     `/proc/self/mountinfo`: when the dentry is invalidated, its bind mount is detached;
   - `late.env` printed `PROBE-LATE`.

Names the list misses (checked with `isSecretName`/`isStateName`):
- env variants: `.env-local`, `.env_prod`, `env.local`, `.env~`;
- tool and cloud config: `.mcp.json`, `credentials`, `credentials.json`, `secrets.json`,
  `.secrets`, `service-account.json`, `.aws/`, `.ssh/` (its `config`, `id_ed25519_sk`), `.kube/`,
  `.docker/`, `.dockercfg`, `.yarnrc.yml` (npmAuthToken), `.pypirc`, `.htpasswd`;
- keys and stores: `*.ppk`, `*.jks`, `*.keystore`, `*.asc`, `key.pem.bak`;
- state and data: `terraform.tfstate`, `*.sqlite`, `dump.sql`;
- other agents' and editors' state: `.codex/`, `.opencode/`, `.gemini/`, `.vscode/`, `.idea/`;
- `.turbo/` logs.

Today the checkout holds nothing secret outside the masked `.env` and `apps/api/.env` (git
ignored-files list). The exposure comes from what the owner, or a host-side agent, does next.

**What leaks:** whatever lands there. Typically:
- `apps/api/.env`: `BETTER_AUTH_SECRET`, `CREDENTIALS_MASTER_KEY`, `POLVO_OPENROUTER_API_KEY` and
  `POLVO_TAVILY_API_KEY`, the same values the stack carried over;
- MCP and API keys.

With network on, the egress proxy then carries them out. The master key alone does not decrypt the
saved logins: the DB is unreachable from pool uids (verified below).

**Smallest fix:** replace the denylist with an allowlist mount. The container needs:
- the workspace root's `node_modules`;
- each workspace package's `package.json`, `dist/`, `node_modules/` and whatever its `files` field
  lists (migrations, `bin/`);
- `scripts/dev-stack-check.mjs`.

Generate one read-only bind per path from `pnpm-workspace.yaml` and each `package.json`'s
`files`, at the same paths, so pnpm's relative symlinks still resolve. Nothing else of the
checkout is mounted, so new files, renames and unknown names never appear.

If the allowlist must wait, the interim fix is all of these:
- mask whole folders, not files (a tmpfs over every directory that holds a secret survives
  renames inside it);
- make `checkSecrets` fail on any regular file with `nlink > 1`, and on the names above;
- run the check periodically while the stack is up (or from the API's boot self-test), and stop
  the workspace on a failure;
- correct the claim at `compose.dev.yaml:9-14`.

### M2 (Major, security, pre-existing): a pool uid controls the node compile cache other uids read

**Where:**
- `packages/kernel/src/harness/env.ts` sets no `TMPDIR`, so every run's node uses `/tmp`.
- The wall check (`dev-stack.mjs:466-482`, `HOME=/tmp`, `pnpm --version`) creates the folder as
  61001 on every start.
- The API's own environment does not set `TMPDIR` either. polvo's resolved cache path was
  `/tmp/node-compile-cache/...-60999`.

**Attack:** pnpm calls `module.enableCompileCache()`. Node puts the cache in
`$TMPDIR/node-compile-cache/<version>-<uid>/`, creating missing folders. If 61001 creates the
parent first, it owns the parent and can pre-create any other uid's subfolder, 0777. Node then
reads `<hash>` entries there as code cache for `pnpm.cjs`.

**Evidence (run):**
1. After the start, `/tmp/node-compile-cache` was `drwxr-xr-x polvo-agent-61001`.
2. As 61001 I created `...-61002` and `...-60999` (polvo), 0777.
3. As 61002, `NODE_DEBUG_NATIVE=COMPILE_CACHE pnpm --version` printed `creating cache
   directory …-61002...success` and `reading cache from …-61002/b2e7a8f2 for CommonJS
   …/pnpm/dist/pnpm.cjs`. It then wrote its entry into the folder 61001 controls. 61001 can
   unlink or replace that entry, because the folder is not sticky.

I did not forge a V8 code cache entry, so code execution is not proven. Node checks a hash of
the source and V8 checks flags and source length. Both are computable by the attacker, who has
the same binary. This is the same trust inversion as a writable `node_modules`.

**Smallest fix (any one closes it):**
- The entrypoint creates `/tmp/node-compile-cache` root-owned 0755. Every uid then gets EACCES
  and runs without a cache. Observed: that path already degrades cleanly.
- Set `NODE_DISABLE_COMPILE_CACHE=1` in the harness child env, the sandbox env, `checkRuns`, the
  wall check and compose's workspace environment.
- Better still, also give each run a private `TMPDIR` under its HOME, as the sandbox slot already
  does (`slot.ts:151`).

Add a self-test line: a pool uid finds no foreign-owned `/tmp/node-compile-cache`.

### M3 (Major, security): the `--version` check hands a live space's uid a HOME that polvo then deletes recursively

**Where:**
- `packages/engine/src/harness-install/installer.ts:160-194`. `mkdtemp` sits in `/tmp`, is chowned
  to `versionAs`, then removed with `rm -rf` as that uid. A path-based
  `rm(home, {recursive, force})` as polvo follows.
- `apps/api/src/compose.ts:479`: `versionAs` is `agentPool.first`.

**Attack:**
1. `agentPool.first` (61001) is the first space's run user, so that space's agent shares the
   check's uid.
2. The agent watches `/tmp` for `polvo-harness-check-*` (world-listable). It owns that HOME, so
   it can:
   - (a) keep files arriving so the uid's `rm -rf` leaves the folder behind;
   - (b) `chmod 777` it;
   - (c) swap subfolders for symlinks to polvo-owned paths (`/var/lib/polvo/...`,
     `/opt/polvo-harness/...`) while polvo's `rm` walks them.
3. Node's recursive `rm` is a path walk: `lstat`, `rmdir`, then `readdir` and child paths. A swap
   between `rmdir` (ENOTEMPTY) and `readdir` makes polvo delete through the link.
4. `protected_symlinks` does not help: the link sits in the HOME, which is not a sticky folder.
5. Same uid and no Yama (`/proc/sys/kernel/yama` absent in the container), so the agent can also
   ptrace or kill the check (DoS of every install).
6. A new space opening while 61001 is still free (a fresh install with
   `POLVO_HARNESS_AUTO_INSTALL`) runs `kill -9 -1` as 61001 and kills the check. The install then
   fails with a misleading "did not start".

**Evidence:**
- **By reading.** The design (b3d4fec) is what gives polvo a recursive delete over a
  pool-uid-owned tree.
- **A race experiment in the dev container, inconclusive.** The setup: 400 subfolders, a swapper
  as 61001 and `fs.promises.rm` as polvo, 6 trials. Each trial aborted early with EACCES and
  never deleted a victim file, so this is unproven in practice, not disproven.

**Smallest fix:**
1. As polvo, remove only the empty folder: `rmdir(home)`, ignoring ENOTEMPTY. Leave anything
   else to the uid's own `rm -rf`; the code already accepts leftovers in `/tmp`.
2. Run the check as a uid no space can hold: reserve the last uid of `POLVO_UNTRUSTED_POOL` or a
   dedicated one. Kill that uid's processes before and after.
3. Put the HOME under a polvo-owned 0711 parent instead of `/tmp`.

### m1 (Minor): R2's kill, as asked: concurrent opens can kill a fresh run

**Where:** `apps/api/src/ops/harness-user.ts:34-62` and `compose.ts:601-619`.
`spaces.open` serialises per space, not across spaces.

**Assessment:**
1. Space Y snapshots `taken` before space X has written its uid. Y then runs `stop(61001)`
   (`kill -9 -1` as 61001) after X has written 61001, opened and started a run.
2. Y's unique-violation retry then moves on to 61002, but the kill has already happened.
3. The window is Y's snapshot-to-kill time (milliseconds) against X's whole open plus a spawn
   (more than 100 ms). So it is real only for automations that fire at open. The damage is a
   killed run, visible as failed: availability, not isolation. Nobody gains access.
4. Related: it also kills the installer's check when 61001 is free (M3, step 6).

**Fix:** claim first, then kill. Write `harness_uid` (the unique index arbitrates), then
`stop(uid)` before `ensureHarnessUser` returns. If the uid will not clear, set it back to null and
try the next. A loser of the race never kills. Alternatively, a process-wide async mutex around
the pick-kill-write.

### m2 (Minor): install authz is per space, its effect per instance

**Where:** `apps/api/src/routes/plugins.ts:309-314`.

`requireSpaceOwner` checks the role in `x-space-id`'s space. Any user can `POST /api/spaces` and
own a new space (`routes/spaces.ts:23-26`), so a member could install or update the CLI every
space runs.

In v1 there is one user, so this is latent. Cookie-only auth plus the origin check (`guard.ts`)
covers CSRF. Agents have no cookie, and a pool uid is refused on 4420 (verified). No MCP tool
reaches the installer.

**Fix:** gate on the instance owner (the setup owner), or document why the space owner is that
person.

### m3 (Minor): an upgrade can delete files under a running run

**Where:** `installer.ts:298-307`. Everything but `current` and the previous version is removed.

A long run on N-2 loses its files (the Cursor CLI is a node tree loaded lazily). With pinned
upgrades this is rare.

**Fix:** skip versions that a running harness resolved at spawn. Record `realpath(current)` per
run, or keep N-2 until no run started before the switch is alive.

### m4 (Minor): docs

`docs/dev.md:227` says "The container stack never reads `apps/api/.env`". The first start reads it
to carry keys over (`dev-stack.mjs:330`, documented correctly at `docs/dev.md:43-46`).
`compose.dev.yaml:9-14` claims "Nothing secret of the checkout is readable", which is false (M1).

Everything else checks out. Every command and script named in `docs/dev.md`,
`deploy/workspace/README.md` and `env.example` exists (`dev:stack`, `:stop`, `:status`, `:reset`,
`dev-stack.mjs check|restart|start --build`, `test:affected`). Every env var named there is read
by code or compose.

### m5 (Minor): what the tests do not cover

- Claude recipe:
  - a signed manifest whose `version` differs;
  - one missing `linux-<arch>`;
  - a `size` mismatch with a right hash. Only "wrong checksum" and "another key" are tested.
- `fetch.ts`:
  - an intermediate redirect to another host;
  - a body larger than `maxBytes` without `content-length`.
- Cursor: tar members with `..`, absolute paths, symlinks or setuid. These are safe by GNU tar's
  defaults, `--no-same-*` and `openUp`'s explicit `chmod`, but nothing pins that.
- `versionAs` (the check as a pool uid) runs only in the Linux isolation suite.
- The web tests run on the mock transport only.
- A run's HOME `settings.json` re-enabling updates (`env: {DISABLE_UPDATES: ...}`). Where it
  would write is the space's own HOME (pool-owned): disk use and that space's own binary, never
  `/opt/polvo-harness` (not writable, verified). Runs use the absolute `POLVO_CLAUDE_BIN`.

### m6 (Minor): Cursor x64 pin provenance

`packages/plugins/cursor/src/pin.ts:15-16`: the x64 hash comes from Cursor's `.sha256` on the same
CDN. The note is honest. The HEAD run on Linux amd64 installed it, which matches the pin, so
record "hashed from a download on <date>" and close it.

### Notes (no action)

- **Signature binding is right.**
  - gpgv runs against a keyring holding only the pinned key.
  - `VALIDSIG` must end with the pinned primary fingerprint.
  - The manifest's `version` must equal the pin.
  - `platforms["linux-<arch>"]` gives both the sha256 and the size, and both are checked on the
    streamed hash.
  - Downgrade and cross-platform swaps are refused.
  - Hosts are constants (`recipes.ts:16-17`). `harnessRecipes()` passes no `base`, and no env or
    request reaches it.
  - TLS is Node's default.
  - Redirects may change host, but the final URL must be `https:`. Integrity does not depend on
    the host.
  - There is no fallback to "latest".
- **No TOCTOU between verify and swap.** The hash is taken on the stream that is written. Stage,
  `pkg` and `work` belong to polvo and no pool uid can write them. `rename(pkg, final)` and the
  symlink-rename swap are atomic. Runs resolve `current` at exec.
- **Volume ownership (verified).**
  - `/opt/polvo-harness` and its children belong to polvo, 0755.
  - As 61002, `touch` and `ln -sfn` over `current` were refused.
  - Rewriting `current` needs code execution as polvo, i.e. the API (M2 is the closest path).
  - Older kept versions can be run by path, but they give no privilege: no setuid, and
    `openUp` chmods files explicitly.
- **Dev stack walls (verified as 61001):**
  - refused: `db` (172.30.46.2:5432), the gateway's published Postgres port,
    `host.docker.internal`'s IPv6 address on 55764 and 4410, and the API on 127.0.0.1:4420;
  - reachable by design: 5442 (the test Postgres) and 4421 (MCP);
  - `/proc/<api>/environ` unreadable;
  - the harness child env is an allowlist (`compose.ts:269-293`), so the carried-over keys never
    reach a run;
  - the secrets are 0600 in a 0700 folder;
  - the fixed `polvo` DB password is reachable only from the Mac's loopback.
- **`NODE_ENV=development`** changes only cookie flags (`auth.ts:70`) and allows a loopback-http
  git remote when `POLVO_GITHUB_GIT_BASE` is set. No debug routes and no stack traces in
  responses.
- **Concurrent installs:** one job per id, and a second POST joins it. A failed job restarts on
  the next POST, so the owner can re-download about 360 or 720 MB per click, but an agent cannot
  trigger it. While a stage exists, disk needs current plus previous plus the stage (about 3x
  `sizeMb`). The disk-full message names only 1x.
- **The DTO drops the host path.** Errors are fixed sentences, and tar stderr goes to the log only.
- **Web:**
  - honest states: "installed" only when `current` resolves to an existing binary, and that
    happens only after the check;
  - a failure keeps the previous version and says so;
  - `@polvo/ui` `Banner`/`Button` only, no raw controls;
  - colours are `--polvo-*` tokens. Light and dark were not checked by me live.

## What I verified

**By running** (Node 26.12.0; `--pool=forks --poolOptions.forks.maxForks=2`):

| Check | Result |
| --- | --- |
| `node --test scripts/dev-stack-secrets.test.mjs` | 5 passed |
| engine `test/harness-install/installer.test.ts` | 16 passed |
| api `test/harness-install.test.ts` (polvo-pg, `POLVO_REQUIRE_TEST_DB=1`) | 7 passed |
| web `test/plugins.test.tsx` | 33 passed |
| `node scripts/dev-stack.mjs` (existing image and volumes, no download) | up; wall check and `polvo verify` all pass |
| M1 probes as 61001 (hardlink, unlisted name, rename-replace, late file) | all four readable; check had passed |
| M2: compile cache as 61001, 61002 and polvo | 61002 reads its cache from a folder 61001 owns |
| M3 race (6 trials) | inconclusive, no deletion |
| network as 61001 (db, gateway, host, 4420, 5442, 4421) | as listed in Notes |
| `/opt/polvo-harness` writes as 61002 | refused |
| `isSecretName` over 60 common secret names | misses as listed in M1 |

The stack was stopped with `node scripts/dev-stack.mjs stop`. The probe folder was removed. No
image was built, no download was triggered and no prune was run.

**By reading:**
- the installer, fetch and recipes;
- the route, the DTO and the web component;
- `ensureHarnessUser` and `killUidProcesses`;
- `kernelEnv`;
- dev-stack, dev-stack-check and dev-stack-secrets, `compose.dev.yaml`;
- the docs.

**Not tested here:**
- a forged V8 cache (M2);
- a winning M3 race;
- a live install, because no download was allowed;
- the HOME override of `DISABLE_UPDATES`;
- the UI in light and dark;
- Linux Docker.

For the Linux box, after the M2 fix:
`docker compose -p polvo-isolation exec -T -u 61001 workspace sh -c 'ls -ld /tmp/node-compile-cache'`
should show root ownership, or nothing.

---

## Re-check, 2026-11-19 (Nebula)

Scope: `c18806f..f2aeda9` outside `apps/www` and `docs/plans`. The fix commits are 055cb8c, 9e070d7,
3901732, 11eb7a1, ae62a67, c374caa, 616350e, 8941070, 58a5158, aff57be and f2aeda9. I re-attacked
each old finding and reviewed the diff as new code.

### Verdict

**FAIL, narrowly, on one new Major (N1).** M1, M2 and M3 are closed as stated, and so are m1 to m6.
The allowlist is a real allowlist: on the running stack, no file made outside a bind reaches a pool
uid, under any name or at any time. N1 is the M3 pattern again, in a new place. The M2 fix gives
every users-mode run a pool-owned `<runDir>/tmp`. polvo then deletes that folder recursively by
path, while another run of the same space (same uid) can still be alive. One change closes it (N1,
smallest fix). The other new findings are Minor or Notes.

### Old findings

| # | Status | Evidence |
| --- | --- | --- |
| M1 | **Closed** | Run: as 61001, `/proc/self/mountinfo` under `/opt/polvo/current` shows only the tree (`~/.polvo-dev-stack/mounts/tree-<hash>`) and 20 read-only binds: 17 package `dist`, `packages/ui/dist` (via site-kit), `apps/web/dist` and `node_modules/.pnpm`. There is no `.git`, `.claude`, `.env` or `src` by construction (`/opt/polvo/current/.env` is absent). The start's wall check passed with its 4 probes. Symlinks I planted in a `dist` (`../../../.env` and `/Users/…/.ssh/config`) dangle in the container. `/host_mnt` and `/Users` are absent, there is no docker socket, and CapEff is 0. What still shows is whatever lands in a bind later (N2). |
| M2 | **Closed** (see N1, N4) | Run: `/tmp/node-compile-cache` is `root:root 0755`, and `mkdir …/x` as 61001 gave EACCES. The check line passes. `NODE_DISABLE_COMPILE_CACHE=1` is set in `buildHarnessEnv` (probes included), `sandboxEnv`, the installer's check, the wall check and the API's env (`entrypoint.sh:204`). Per-run `TMPDIR` is in `runner.ts:1200`, and MCP servers, git and pnpm inherit it through the harness env. |
| M3 | **Closed** | Read and tested by unit. The check uid is 60998, outside both image ranges, enforced 3 times: Dockerfile, `entrypoint.sh:47-51` and `config.ts:209-222`. A pool comes from `parse_range` inside the image's ranges, so no `POLVO_AGENT_POOL`/`POLVO_MAX_RUNS` value can reach 60998. Rendered nft rule (run): `meta skuid 60998 counter reject` in the container. HOME is under polvo's `.check` 0711. The uid itself empties it with `find -delete` (no link follow), and polvo only `rmdir`s it, which on a symlink fails with ENOTDIR. The check is killed before and after with the same `kill -9 -1`-as-uid primitive (sound, re-check R2). It runs one at a time through the promise chain in `serialChecks` (one API process per container). On a plain host, `managed` is false, so `/install` returns 409 and the check never runs. |
| m1 | **Closed** | `harness-user.ts:50-68`: claim, then `stop`. A unique violation `continue`s without signalling, and a uid that does not clear is released and skipped. 4 tests pass on polvo-pg. |
| m2 | **Closed** | `plugins.ts:313-315`: bootstrap `ownerUserId` must equal the caller. Tested (403). |
| m3 | **Closed** | `sweep` with `.retired-<v>` markers and `retainMs` 24 h. Tested. |
| m4 | **Closed** | `docs/dev.md` says the first start reads `apps/api/.env` and the container never sees it. The `compose.dev.yaml` claim was rewritten. |
| m5 | **Closed** | 9 new tests: version and platform mismatch, size, hostile tar, setuid, redirect, an oversized body without a length, and the check uid. The HOME override of `DISABLE_UPDATES` is still untested (accepted: its blast radius is the space's own HOME). |
| m6 | **Closed** | `pin.ts` records the matching amd64 install. |
| R2 ordering | **Closed** | Same as m1. Kill only after the unique index has given this space the uid. |
| f2aeda9 | **Honest** | Linux maps ICMPv6 admin-prohibited to EACCES and ICMPv4 pkt-filtered to EHOSTUNREACH. The test still excludes success and ECONNREFUSED (a listener reached), so it still proves the refusal. |

### New findings

**N1 (Major, security): polvo recursively deletes the run's pool-owned TMPDIR by path**

- **Where:** `packages/engine/src/runs/runner.ts:1200-1201` (new), `run-dir.ts:72-74`, and
  `packages/workspaces/src/workspaces.ts:376` (`removeTree`, pre-existing).
- **Attack:**
  1. `<runDir>/tmp` belongs to the run uid, and that uid can `chmod 777` it.
  2. At run end, `removeDirectory` empties it as the uid. Then polvo runs
     `rm(real, {recursive: true})`, and after that `hostRm(runDir)` recursively.
  3. Another run of the same space (same uid, `/proc/<pid>/environ` readable because the uid is the
     same), or a `setsid` daemon of this run, refills `tmp` meanwhile. It then swaps subfolders for
     symlinks while Node's path-based walk runs (`rmdir` ENOTEMPTY, then `readdir`, then child
     paths). polvo then deletes through the link into anything polvo can write: other spaces'
     data, or `/opt/polvo-harness`.
  4. This is the exact M3 mechanism. It is now present in every users-mode run.
- **Evidence:** by reading. The race is unproven, as it was for M3.
- **Smallest fix:** remove the run TMPDIR (and, in `removeTree`, any tree a run uid wrote) with the
  M3 pattern. The uid empties it, then polvo calls `rmdir` only, ignores ENOTEMPTY and logs. In
  `removeRunDir`, replace `hostRm(runDir)` by `rmdir` of each child, then `rmdir(runDir)`. Add a
  unit test like the installer's: "never deletes the uid's tree itself".

**N2 (Minor): the live binds show any file that lands in them later, and the check sees little of that**

- **Where:** `scripts/dev-stack-mounts.mjs:309-327`.
- **Attack (run):** on the Mac I wrote `apps/api/dist/.nebula-probe.env` and
  `node_modules/.pnpm/node_modules/.nebula/x.env`. As 61001, both were read at once.
- **What the check catches:**
  - `check` flagged only links and hardlinks.
  - A plain secret-named file in a `dist` passes.
  - `checkStore` looks at `.pnpm`'s top level only, so a deep entry is never seen.
  - Through virtiofs, nlink stays stale after an unlink (a false positive until restart).
- **No routine tool writes there today:**
  - the `dist` folders hold only js/map/d.ts (ui also has css/md);
  - no `*.tsbuildinfo`;
  - no `/Users` paths in the web dist;
  - Vite loads `VITE_` only (MOCK, API_URL);
  - `.pnpm` has no `.cache`, `.vite` or `.env`.

  So this needs an unusual action by the owner.
- **Fix:**
  - in `walkDist`, refuse any name that does not match the build's extensions, and dotfiles;
  - in `checkStore`, walk `.pnpm/node_modules` one level and refuse dot-entries other than `.bin`;
  - run `check` periodically while the stack is up.

**N3 (Minor): the 4 probes cannot fail unless the whole checkout is mounted again**

- **Where:** `dev-stack-mounts.mjs:379-404`.
- **Problem:** all 4 probes sit outside every bind (the root and `apps/api/src`). They guard
  against a regression to M1, which is worth keeping, but they prove nothing about the binds. An
  extra bind added to compose outside `/opt/polvo/current` (for example `../..:/src`) is invisible
  to `checkShape`, which only walks the mount.
- **Fix:** in `dev-stack-check.mjs`, read `/proc/self/mountinfo`. Fail on any mount whose source
  sits under the host checkout or the host HOME and is neither the tree nor a manifest bind. The
  sources are visible there (observed: `/nicolas/workspace/...`).

**N4 (Minor): the service user, and the CLIs it runs, still use the shared 1777 /tmp**

- **Where:** `entrypoint.sh:204`, `polvo-api.service`. In both, `PrivateTmp` is shared with every
  run.
- **What is safe:** all of polvo's own temp files are `mkdtemp`, which is safe.
- **What is not:** Claude's deep check and Cursor's probes run as polvo with `TMPDIR` unset. They
  may use predictable names that a pool uid can pre-create.
- **The sysctls do not stop it:** in the Docker Desktop VM, `fs.protected_regular` and
  `fs.protected_fifos` are 0 (run), and `protected_symlinks` covers only links.
- **On the homelab:** `NODE_DISABLE_COMPILE_CACHE` is not in `polvo-api.service`, and nothing makes
  `/tmp/node-compile-cache` root's there. Today that is harmless, because no polvo process enables
  the cache and every run env disables it.
- **Fix:**
  - `install -d -o polvo -m 0700 /var/lib/polvo/tmp` and export `TMPDIR` for polvo, both in the
    entrypoint and in the unit (`Environment=TMPDIR=…`, `NODE_DISABLE_COMPILE_CACHE=1`);
  - optionally, require `protected_regular=2`.

**N5 (Note): the placeholder sed also hits a header comment**

`deploy.sh:437` (`/@CHECK_UID@/d`) also deletes the header comment line `polvo.nft:6`, which
breaks a sentence in `/etc/polvo/polvo.nft`. The entrypoint writes `60998` into that comment.
Cosmetic. Reword the comment so it does not contain the placeholder.

**N6 (Note): smaller hardening and observations**

- `writeTree` uses `copyFileSync`, which follows a git-tracked symlink and would copy its target.
  There are none today (`git ls-files -s | grep ^120000` is empty). Fail closed on a tracked
  symlink.
- Host paths, and so the username, show in the container's mountinfo. Information only.
- `compose.isolation.yaml` still mounts the whole checkout. It is acceptable as test-only: its pool
  uids run only test fixtures. Never point real tokens or real agents at that project.

### What I verified

**By running** (Node 26.12.0; forks, maxForks 2):

| Check | Result |
| --- | --- |
| `node --test scripts/dev-stack-mounts.test.mjs` | 6 passed |
| engine `installer`, `run-dir`, `sandbox` tests | 44 passed |
| kernel `harness.test.ts` | 40 passed |
| api `harness-user`, `harness-install` (polvo-pg) | 12 passed |
| `node scripts/dev-stack.mjs` (existing image) | up; wall check and `polvo verify` all pass (www skipped: 4400 busy) |
| as 61001: mountinfo, `/host_mnt`, `/Users`, docker socket, caps, compile-cache dir | as in M1 and M2 above |
| live-bind probes (plain file, rel/abs link, hardlink in `dist`; dot-folder in `.pnpm`) | file and `.pnpm` readable; links dangle; `check` flags links and hardlinks only (N2) |
| rendered nft as root | `meta skuid 60998 … reject` present |

The probes were removed and the stack was stopped. No image was built, nothing was downloaded and
nothing was pruned.

**By reading:** every fix commit, `removeTree`, the Claude and Cursor probe paths, and
`polvo-api.service`.

**Not tested:**
- the N1 race;
- the Linux suites (the owner reported 38 tasks and the isolation suites green);
- a real CLI's use of `/tmp` as polvo (N4).

For the Linux box, after the N1 fix:
`pnpm --filter @polvo/engine exec vitest run test/runs/run-dir.test.ts && pnpm test:isolation`.
