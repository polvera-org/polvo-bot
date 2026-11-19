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

## Second re-check, 2026-11-19 (Nebula)

Scope: `778c0d5..3885263` outside `apps/www`, `docs/plans` and `packages/ui`. The fix commits are
4a22389, ee5520b, 32378a4, e1af12a, 0d3c694 and 6e9bbc4. The test fixes are dbe40c7, 9506cb2,
461a8f9 and 3885263. For every privileged call on a path, I checked who owns each path component
at the time of the call.

### Verdict

**FAIL, on one new Major (N7). It is narrow and affects only the plain homelab host.** N1 is
closed by construction. No site left in users mode deletes recursively by path in a tree a run uid
can write, and the remaining `find -delete` cannot be steered (details below). N2 to N6 are
closed. The three test relaxations are honest. The new race test proves nothing: it would pass
against the old code too (m7). N7 is a side effect of the N4 fix. polvo's TMPDIR now sits inside
the data folder. That folder is archived by `polvo-backup`, and it is not wiped at service start.
Plaintext SSH deploy keys and CLI tokens can therefore end up in backups, and a crash leaves them
behind across restarts. Fix N7 before the next plain-host deploy that runs `deploy.sh install`.
It does not block the dev stack.

### Old findings

| # | Status | Evidence |
| --- | --- | --- |
| N1 | **Closed** | See "N1, site by site" below. |
| N2 | **Closed** | `walkDist` refuses dot-entries and any name outside `BUILD_FILE`. `checkStore` reads two levels and allows only `.bin` among the dot-entries. Two gaps remain, both documented and accepted: a secret named like build output (`secret.json`), and files deeper in the store or inside `.bin`. |
| N3 | **Closed** | `checkBinds` compares `docker inspect` `.Mounts` with the override. It fails on a foreign bind, a writable bind or a missing bind. `wallCheck` now fails on it. One edge remains: a named volume whose driver_opts bind a host path shows as `Type: volume` and is skipped (Note). |
| N4 | **Closed, with a new issue (N7)** | `TMPDIR=$DATA/tmp` (0700 polvo) is set in the entrypoint, and `TMPDIR=/var/lib/polvo/tmp` with `NODE_DISABLE_COMPILE_CACHE=1` is set in the unit. Probes pass `tmpdir: home`. Child processes never inherit the service env (`proc.ts`, `kernel/harness/env.ts` build it from scratch). `docker compose exec -u polvo … polvo verify` does not get TMPDIR, but `verify` only asks the running API over the ops socket, so this does not matter. |
| N5 | **Closed** | The placeholders are out of the `polvo.nft` header comment. `scripts/polvo-nft-render.test.mjs` compares both renderers (it passes, see below). |
| N6 | **Closed** | `writeTree` refuses a tracked file that is not a plain file. `compose.isolation.yaml` carries the "test only, never real tokens" warning. |

### N1, site by site

GNU find 4.9.0 (Debian bookworm, the image's base; I read this, I could not run it, see below)
walks with gnulib fts and `FTS_PHYSICAL|FTS_CWDFD|FTS_TIGHT_CYCLE_CHECK`, plus `FTS_XDEV` for
`-xdev`. It opens each folder relative to its parent with `O_NOFOLLOW|O_DIRECTORY`. It goes back up
through its ring of held parent fds. When the ring is exhausted, it opens `..` and checks it against
the parent's recorded dev/ino; on a mismatch it stops that subtree with ENOENT. It deletes with
`unlinkat(parent_fd, name)`.

- A folder renamed out of the tree mid-walk takes only its own contents with it.
- A folder swapped for a link is unlinked as a link.

The old path-walk CVEs (fileutils `rm` CVE-2002-0435, Rust's `remove_dir_all` CVE-2022-21658)
need a delete by path or a `chdir("..")`. Neither happens here.

Can a run uid bring a folder it does not own into the walk? Moving a folder to another parent
needs write permission on that folder (for its `..` entry). Moving it inside the same parent needs
write on that parent and, for host-owned entries, no sticky bit. I checked every host-owned folder
the space's group can write:

- untrusted `home/` 2770;
- `cursor-home-*` and `.cursor` 3770;
- the Cursor `<key>` 2770;
- the memory `<agent>/` 2770;
- `checkouts/<hex>/` 2770.

Each one sits in a parent the run uid cannot write, or in a sticky parent. So the host walk can only
ever meet folders the run uid could already empty itself.

| Site | Each path component at the moment of the privileged call | Verdict |
| --- | --- | --- |
| `removeRunDir` (`run-dir.ts:91-109`) | `runs/` polvo 0711 → `<runId>/` polvo:gid 0710. The run uid cannot add, rename or replace any child. Children: `removeTree`. Own entries: `unlink`/`rmdir` one level. | Safe |
| `removeTree` start path and the final `rmdir` (`workspaces.ts:382-404`) | The start's parent is a host-only folder (runDir, `untrusted/<runId>`), or `checkouts/<hex>` / `scratch/<hex>` (2770, writable by the space's group, made by `ensureParent`). In the 2770 case the run uid can rename the start between `realDir` and `find`. A link: `-P` does not follow the start, `rmdir` gives ENOTDIR, the call throws `conflict`. A folder: only a sibling of the same space, all of them run-uid-owned checkouts. The parent folders above are polvo's and the space's group cannot write them. | Safe (deleting a sibling checkout is something the uid could do itself) |
| Untrusted HOME, at run end and on retry (`runner.ts:1158-1172`) | `untrusted/` 0711 → `<runId>/` polvo:gid 0710 → `home/` polvo:gid 2770. `removeTree(home)`, then `rmdir(<runId>)`. A refill throws and fails the retry (fail closed). | Safe |
| Cursor `removeRunFiles` and `writeConfigFile` (`files.ts:63-68, 162-175, 385-390`) | `removeEntry` does `unlink` or `rmdir` only. `cli-config.json` uses `O_EXCL` plus fd `chown`/`chmod`. The kept `<key>` sits under `cursor/` 2750 (not writable by the group). | Safe |
| `.polvo/pr` via `tee` as the run uid (`workspaces.ts:1345-1351`) | Absolute host path, after `--`, no shell, env from scratch, `cwd /`. A link only redirects the write to somewhere that uid can already write. Output is capped at 64 MiB, which is more than the 2 MiB diff. The mode is now 0660 (umask 0007) in the setgid folder instead of 0644. Only the run reads it. | Safe |
| Claude `removeRunFiles` (`claude/src/files.ts:144-146`, host `rm` recursive, unchanged) | `claude-plugin/` and its subfolders are host-made 0750, so the run's group cannot write them. The run uid owns only the 0600 files. Nobody but the host can change the folder structure. | Safe (the fixer did not list it; I checked it) |
| `ensureHome` (`context.ts:307`, CAP_CHOWN by path) | `agent-home/` polvo 0711. The run uid cannot replace `<hex>`, so `chown` follows no planted link. | Safe |
| `ensureMemory` (`workspaces.ts:1890-1922`) | `real` is chmodded 0750 (the group cannot write it). `<agent>` is `lstat`ed, then `chown`ed. Swapping it needs write on `real`. | Safe |
| `ensureHarnessState`, `makeRunTmp`, sandbox slot, mirror (`shareReadOnly`), attachments (`tee` as the uid, the host only `readdir`/`realpath`s), purge (uid killed and held first) | Each privileged path step sits in a parent only the host can write, or runs as the uid itself. | Safe, I agree with the fixer |

Why does the host still need its own `find` pass? Because of host-owned files in sticky folders
that the run uid cannot delete. The main one is `cursor-home-*/.cursor/mcp.json`, which holds the
run's MCP token. That pass could be avoided by listing `mcp.json` in `written` ahead of the HOME,
so `removeEntry` unlinks it first (Note). Keeping the pass is fine: it is safe as shown above.

### New findings

**N7 (Major, security; plain host): polvo's TMPDIR is now inside the backed-up data folder and
nothing wipes it**

- **Where:**
  - `deploy/homelab/systemd/polvo-api.service:36` (`TMPDIR=/var/lib/polvo/tmp`);
  - `deploy.sh:414`;
  - `deploy/workspace/entrypoint.sh:208`;
  - `deploy/homelab/backup.sh:131-134` (`tar … --exclude=./runs -C $DATA_DIR .`).
- **What goes there now:**
  - `remote.ts:177` writes the plaintext SSH private key `id`, `known_hosts` and `askpass.sh` into
    `$(os.tmpdir())/polvo-git-auth-*` for every fetch and push. No `tmpDir` is passed, so this is
    the new TMPDIR.
  - The Claude and Cursor probes, `listLiveModels`, `readCliVersion` and the resume check make
    HOMEs there, and a CLI may write its tokens into them (Cursor exchanges an API key for tokens
    under HOME).
- **Why it matters:**
  1. The nightly data backup archives `tmp/`. If it runs during a fetch or a probe, a plaintext key
     or token lands in `/var/backups/polvo` and in every off-box copy. `backup.sh` is designed to
     never hold a usable credential: it excludes `polvo.env` and says `CREDENTIALS_MASTER_KEY` must
     be kept elsewhere. This breaks that design.
  2. Before, these files lived in the unit's `PrivateTmp`, which systemd discards at every stop.
     Now a crash, an OOM kill or a SIGKILL inside the `finally` leaves them in `/var/lib/polvo/tmp`
     for good, and every later backup carries them.
- **Fix (pick one):**
  - **Preferred, plain host:** `RuntimeDirectory=polvo` and `RuntimeDirectoryMode=0700` in the
    unit, with `TMPDIR=/run/polvo`. It is tmpfs, made by systemd before start, removed at stop and
    never in a backup. `deploy.sh install` then no longer needs to create it, so a deploy ordering
    problem is impossible.
  - **Alternative:** `--exclude=./tmp` in `backup.sh`, plus an
    `ExecStartPre=/usr/bin/find /var/lib/polvo/tmp -mindepth 1 -delete` as polvo.
  - **Container:** wipe `$DATA/tmp` in the entrypoint before the drop. Better, put it on a tmpfs
    (`tmpfs: /var/lib/polvo/tmp:mode=0700,uid=…`), or point TMPDIR at a tmpfs under `/run`.
  - In both cases, add a line to `deploy.sh verify`: the TMPDIR is polvo 0700 and holds nothing
    older than one day.
- **Dev stack:** not affected in practice. There is no backup job, and the folder is 0700 polvo,
    which pool uids cannot enter. Leftovers persist in the dev data volume only.

**m7 (Minor): the symlink-swap race test cannot fail, with the old code or the new**

- **Where:** `packages/engine/test/isolation/run-dir.test.ts:72-131`.
- **Why it proves nothing:** the swapper works in `<runDir>/tmp`, which `makeRunTmp` makes `A:A
  0700`. The host has no DAC override (the file's own "control" test asserts exactly that). So the
  host can never enter `tmp`, whether the old Node `rm` or the new `find` does the walk: its pass
  stops at EACCES before reaching any swapped link. The run uid's pass cannot delete the canary
  either (polvo 0755, files 0644). With the old code (`rm -rf` as the uid, then Node `rm(real)` and
  `hostRm(runDir)`), every assertion still holds. The "> 20 swaps" count proves the attacker ran,
  not that anything was at risk.
- **Fix:**
  - in the swapper, `chmod 0777 "$1"` and `mkdir -m 0777` for `a` and `a/b`, so the host's pass
    really walks the raced tree;
  - add a second variant inside `cursor-config` (host-owned 2770: the host walks it by design);
  - optionally, a control that runs the same loop with `rm(…, {recursive:true})` as the host and
    records whether the canary was ever reached. It may be flaky, so do not gate on it; run it once
    and write the result in the test's comment.
- **Why only Minor:** the safety comes from fts, by construction. The unit test
  `workspaces/test/remove-tree.test.ts` does pin the right argv and shows that a link or a
  link-start is never followed.

**Notes**

- `.polvo/pr` files are now 0660 owned by the run uid instead of 0644 owned by the host. Nothing
  else reads them, so there is no functional change.
- `checkBinds` skips `Type: volume`. A local-driver volume with `o: bind, device: /Users/…` would
  bypass it. Optional: fail on any volume whose `Source` lies outside Docker's volume root.
- The remaining host `find` pass mainly exists for Cursor's `mcp.json`. Put it in `written` first
  (see above), so the token goes as soon as the run ends rather than at the runDir sweep.

### Plain host (homelab, users mode, no container)

- `deploy.sh install` creates `$DATA/tmp` (line 414) before it installs the units (line 448) and
  restarts them (line 511), so the ordering is right.
- `deploy.sh release` alone keeps the old unit (no TMPDIR) and warns that the unit file differs.
  That combination is consistent and works.
- `DATA` is hardcoded to `/var/lib/polvo` in `deploy.sh`, so it matches the unit.
  `ReadWritePaths=/var/lib/polvo` covers the folder.
- Nothing breaks the next deploy except N7's backup and persistence problem. With
  `RuntimeDirectory`, the install step would not even be needed.

### What I verified

**By running** (Node 26.12.0; forks, maxForks 2):

| Check | Result |
| --- | --- |
| `workspaces` `test/remove-tree.test.ts` (BSD find on macOS) | 3 passed |
| engine `test/runs/run-dir.test.ts`, `test/runs/untrusted-home.test.ts` | 9 passed |
| plugin-cursor `chat-store`, `repo-permissions` | 41 passed |
| `node --test scripts/dev-stack-mounts.test.mjs scripts/polvo-nft-render.test.mjs` | 10 passed |

**By reading:**
- every fix commit;
- all of the host's remaining recursive `rm` sites (`grep "recursive: true, force: true"`);
- `realDir`, `ensureParent`, `ensureHome`, `ensureMemory`, `ensureHarnessState`, `makeRunTmp`,
  the Claude and Cursor run files, attachments, the sandbox slot, purge, `remote.ts`,
  `backup.sh`, the unit and `deploy.sh install`;
- the three test relaxations:
  - Cursor still requires EACCES on `.cursor/{mcp,hooks}.json`;
  - Slack waits, then asserts the exact "Connected as" message;
  - purge asserts the new `find` argv. All three are honest.

**Not done:**
- No container experiment: the `polvo-workspace` image is not on this Mac (`docker images` shows
  none) and builds were out of scope. So neither the findutils version in the image nor the race
  was observed live.
- No Linux suites (the owner reported 38 tasks and the isolation suites green at HEAD).

For the Linux box, after N7 and m7: `pnpm --filter @polvo/engine exec vitest run
test/isolation/run-dir.test.ts` in the isolation container, and `dpkg -s findutils | grep Version`
in the image (expect `4.9.0-4`).

## Third re-check, 2026-11-19 (Nebula)

Scope: `01b1798..58c1b21` outside `apps/www`, `docs/plans` and `packages/ui`. That covers
3512572 (N7), 80424b1 and 8d9243b (m7), 7b6005f (isolation script), and 58c1b21 (the approvals
wait). I read every change. I did not start the dev stack, build an image or run the isolation
suite (owner's constraint). Linux results at HEAD are the owner's.

### Verdict

**PASS.** N7 and m7 are closed, and 58c1b21 is correct and complete. No Major or higher is open
in this file. The only new findings are notes.

| # | Status | One line |
| --- | --- | --- |
| N7 | **Closed** | TMPDIR is `/run/polvo` (systemd RuntimeDirectory, tmpfs, 0700) on the host and `/run/polvo-tmp` (its own tmpfs) in the container. It is never in the data folder, and both places are wiped at stop. The backup leaves out `./tmp`, `install` removes the old folder, `verify` checks both. |
| m7 | **Closed** | The race now has a control that must lose a canary file. The real test must reach 50 swaps and 20 host passes that start on attacker content. Every way the race can stop early fails the test. |
| 58c1b21 | **Correct** | Subscribe, then read. Every path unsubscribes, and a wake that arrives before the promise exists is not lost. No other wait in the engine reads first and then listens. |

### 1. N7

**Plain host (`polvo-api.service`).**
- **Exec on `/run/polvo` widens nothing.**
  - The folder is polvo 0700, so pool and sandbox uids cannot enter it. None of them has
    `CAP_DAC_OVERRIDE`/`CAP_DAC_READ_SEARCH`: the bounding set is SETUID SETGID SETPCAP KILL
    CHOWN, and setpriv clears it for children.
  - polvo could already write and execute under `/var/lib/polvo`, because the unit has no
    `NoExecPaths`. So a writable folder that also allows exec gives polvo nothing it did not
    have.
  - `ExecPaths` without `NoExecPaths` only clears noexec on that one bind. The rest of `/run` stays
    as the host mounts it.
- **Interaction with the other hardening is fine.**
  - `ProtectSystem=strict` makes `/run` read-only for the unit, but systemd adds
    RuntimeDirectory to the writable set on its own.
  - `ReadWritePaths` does not need to change.
  - `PrivateTmp` is still `/tmp` for the harness children, and polvo never uses it.
  - systemd creates RuntimeDirectory before it sets up the namespace and before `ExecStartPre`, so
    `migrate` already runs with a valid TMPDIR.
  - README:910 correctly lists exec on `/run/polvo` as something still to check on the box. The
    HTTPS fetch with a token is the right test.
- **No collisions.**
  - Nothing else on the host uses `/run/polvo`. The ops socket lives under
    `POLVO_DATA_DIR/ops`, and `git grep` finds no other user of the path.
  - The container's `/run/polvo/polvo.nft` is inside the container only, and its TMPDIR is
    deliberately a different path (`/run/polvo-tmp`).
  - No other polvo unit declares `RuntimeDirectory=polvo`, so stopping another unit cannot
    delete the folder.
- **Removed at stop: nothing depends on it surviving.** Everything polvo puts there is
  `mkdtemp` plus `finally rm`:
  - git auth (`remote.ts:177`);
  - the probe HOMEs (`compose.ts:350`, Claude `plugin.ts:174`, Cursor `harness.ts:563/626/682`);
  - `deepCheck` (`claude/harness.ts:462`);
  - the installer's check HOME when it does not run as another uid.

  The probe cache is in memory, and the installer's stage and `.check` folders are under the data
  folder. `Restart=on-failure` goes through stop, so a crash's leftovers are gone at the next
  start. That is the property N7 asked for.
- **`deploy.sh`.**
  - `install` removes `$DATA/tmp` (`rm -rf --one-file-system`, not when it is a symlink) before
    it installs and restarts the units.
  - `verify` checks that `/run/polvo` is `polvo:700` on tmpfs while the unit runs, and fails
    while `$DATA/tmp` exists.
  - The old TMPDIR was never on `main`: `git show main:` of the unit and of `deploy.sh` has no
    `TMPDIR` folder. So no deployed box and no existing backup holds `tmp/`.
- **`backup.sh`** passes `--exclude=./tmp`.
- **Restore.** `restore.sh` unpacks whatever the archive holds. Only an archive made from this
  branch before 3512572 could hold `tmp/`. If one is restored, `verify` flags it and `install`
  removes it (Note n1).

**Container.**
- **The tmpfs mount** (`/run/polvo-tmp:size=256m,mode=0700,exec`).
  - The entrypoint refuses to start unless the path is a real folder (not a link), a mountpoint
    and `tmpfs`. It then runs `chmod 0700` before `chown polvo` (no `CAP_FOWNER` after the chown)
    and re-checks `uid:700`.
  - The isolation script reads the mount line from `compose.yaml` itself (one source), and a new
    case covers "no tmpfs → refuses". The owner reports that the case passes on Linux.
  - None of the compose override files (`dev`, `homelab`, `isolation`) redefines `tmpfs:`.
- **The old `$DATA/tmp` in the volume is removed safely.** polvo empties it (`find -xdev
  -mindepth 1 -delete`, which follows no link) and then runs `rmdir`. Only polvo could ever write
  there.
- **ENOSPC as a denial of service: not reachable by a pool uid.** No pool or sandbox uid can enter
  0700 polvo (no DAC override in the ambient set). Only polvo's own short-lived files land
  there. The tmpfs counts against the container's memory limit. 256 MB is far more than a key,
  an askpass or a probe HOME needs.
- **What children inherit.** Children never inherit the service's TMPDIR:
  - `buildHarnessEnv` (`kernel/harness/env.ts`) and `buildGitEnv` (`workspaces/proc.ts`) build
    the environment from scratch, and set `TMPDIR` only when it is passed;
  - in users mode, `runner.ts:1224` passes the run's own `makeRunTmp`;
  - the sandbox slot sets `TMPDIR: p.tmp` (`slot.ts:151`);
  - the probes and the check pass `tmpdir: home`.
- **Secrets stay out of the run's TMPDIR.** No service secret moved into a per-run TMPDIR. git
  auth is written by `hostGit` as polvo, under polvo's TMPDIR, because no caller passes `tmpDir`
  to `createWorkspaces`.

### 2. m7

The race test now proves what its comment says.

- **The control.** It runs the old primitive: Node `rm` by path, as the host, against
  `cursor-config` (2770). The attacker opens its tree 0777 and swaps `a/b` for a link to the
  canary, so a walk along the path reaches `canary/c/f<i>`. The control loops until a canary
  file is gone, and fails if it hits the cap ("the tests below would prove nothing here"). So
  when the race cannot be shown on a machine, the test is red, not falsely green.
- **The real test, for each location** (`tmp`, made 0777 by the attacker so the host really walks
  it, and `cursor-config`). It must reach `swaps >= 50 && entered >= 20` before 90 s, and the
  canary must be whole.
  - `entered` comes from a stand-in setpriv. It counts the host passes that start on a folder that
    is not empty. If the real call ever stopped passing `-P <dir>`, the count would stay at 0 and
    the test would fail at the cap. It would not pass silently.
  - If the attacker exits early (`over`), the cap fires and the test fails. `r.error` is
    asserted.
- **Can it pass vacuously?**
  - The attacker cannot delete the canary itself: the canary is the host's, 0755/0644.
  - The canary path matches what a steered walk would reach.
  - The thresholds count evidence that the race happened, not proof that a particular
    interleaving occurred. The comment says so, and the guarantee rests on fts. That is
    acceptable.
- One thing to confirm: the owner's Linux run shows "engine 120 (1 skipped)". Confirm the
  skipped test is not one of the three race tests. Their `describe` skips only when
  `!IN_CONTAINER`, which would skip all of them at once, so a single skip is very likely
  something else.

### 3. 58c1b21 (`approvals/service.ts` `wait`)

- **Correct.** Each round registers its listener before `view()`:
  - If a decision lands during the read, `woken = true`.
  - The promise executor runs synchronously after the read (there is no `await` in between). It
    swaps `wake` for `finish("woke")` and fires at once if `woken`.
  - `settled()` wakes the waiters before its announce-once check, so a sweep or a late decision
    also wakes them.
  - So a decision that lands after the subscribe and before the read finishes can no longer be
    lost. A decision before the subscribe is seen by the read.
- **Double delivery:** none. `finish` is idempotent (`clearTimeout`, set delete, `resolve`).
- **Unsubscribe:** on every path. The read throws → `unlisten` and rethrow. Not pending, or no
  time left, or aborted → `unlisten`. Each promise exit (woke, expiry, timeout, abort) goes
  through `finish` → `unlisten` and removes the abort listener. Each loop round makes its own
  closures.
- **Timeouts and expiry:** unchanged. On expiry the loop sweeps and then re-reads.
- **Regression test.** It sends the decision 0 to 11 event-loop turns before `wait`, over 60
  rounds, and uses a 2 s "asleep" sentinel. I ran it on polvo-pg: 8/8 pass. It depends on
  timing, and the commit says it failed on the old code at round 43 on Linux. Accepted.
- **Other waits in the engine (grep `wait(`, `waiters`):**
  - `runs.wait` (`runner.ts:2458`) checks the in-memory `active` map synchronously and races
    `a.done.promise` (a deferred). There is no gap where a wake could be lost.
    - The terminal row is stored before `active.delete`, so when the run is no longer active,
      `outcome()` reads the final state.
    - Delegation's `outcomeOf` loops with a 250 ms back-off, and orchestration's stop wait only
      takes a snapshot.
  - The approval paths (permission `permission.ts:221`, MCP proxy `proxy.ts:223`, a child's
    approvals through delegation) all go through the fixed `approvals.wait`.
  - Automations resume on `run.finished` / `approval.resolved` and also on the tick
    (`automations/README.md:193`), so a missed event costs at most one tick.
  - `SlotPool.lease/release` is synchronous, so it has no read-then-listen gap.
  - The hold or `wait` tool is `raceTimeout` on a stored promise.
  - The kernel's poller is driven by timers.
  - There is no MCP elicitation code (`git grep -i elicit` finds nothing).

  **No other instance of the bug.**

### Notes (no action needed to proceed)

- **n1.** `restore.sh` does not drop `./tmp` from an archive. Only archives made from this branch
  before 3512572 could contain it, and none exist on a deployed box (`main` never had the
  folder). `verify` and `install` cover it if one is restored.
- **n2.** On the host, `/run/polvo` shares the size of the host's `/run` tmpfs (about 10% of RAM on
  Debian) and has no cap of its own. Only polvo writes there, in small and short-lived files, so a
  per-unit cap is not worth adding now.
- **n3.** The entrypoint checks that `/run/polvo-tmp` is a tmpfs but not that it has `exec`. A
  compose override that drops `exec` would make token fetches fail loudly (`askpass` gets
  EACCES). That is fail-closed and functional only.
- **n4.** The entrypoint lives in the base image. Rebuild the dev image before the live check, or
  the stack runs the old entrypoint. That would be harmless on the dev stack, but it is not what
  was reviewed.
- **n5.** `approvals.wait` only wakes on decisions made in the same process. The design runs one
  API process, and the `polvo` CLI goes through the ops socket, so this is not a defect today.
  It becomes one if the API ever runs as more than one process.

### Readiness

- **(a) The owner's live check with real tokens on the Mac: yes.** The dev stack had no open Major
  even before this round (N7 was a plain-host issue). Rebuild the image first (n4).
- **(b) Going on to W8 (installer) and W9 (image publishing): yes.** W9 must close foundation R4:
  the shipped `app`/`prod` target has never been built on Linux amd64. Before W10 (homelab
  engine): replay foundation R1 on Docker 29.9.3 with the `perl` AF_ALG probe. The profile at
  4aa7f2f has no socket rule for family 38, so R1 is closed by reading the profile. It has not
  been replayed. Also check `ExecPaths=/run/polvo` with an HTTPS token fetch on the box.

### Backlog across both review files

| Id | Grade | State |
| --- | --- | --- |
| foundation R1 | Major | Fixed in 4aa7f2f (closed by reading the profile). Replay on Docker 29.9.3 before W10. |
| foundation R4 | Minor | Open: the homelab run report overclaims. The `app` target was never built on Linux amd64 (gates W9). |
| foundation R3 | Minor | Documented in 48c8fd6. A repo can still override the sandbox's pnpm settings (accepted risk). |
| foundation RN4 | Note | The image's secret exclusions are a denylist. |
| dev-harness N2 gaps | Note | A secret named like build output, and files deeper in the store (accepted). |
| dev-harness 2nd-round notes | Note | `checkBinds` skips `Type: volume`. List Cursor's `mcp.json` in `written` first. |
| dev-harness n1-n5 | Note | Above. |
| live checks | n/a | `ExecPaths=/run/polvo` with an HTTPS token fetch on the box. `findutils` version in the image. |

### What I verified

- I read the full diff of the five commits, the unit, `deploy.sh` install and verify, `backup.sh`,
  `restore.sh`, `entrypoint.sh`, `compose*.yaml`, `test-isolation.mjs`, `remote.ts`, `proc.ts`,
  `kernel/harness/env.ts`, `runner.ts` (TMPDIR, finalize order, `runs.wait`),
  `installer.ts:checkRuns`, the probes, `run-dir.test.ts`, `approvals/service.ts` (`wait`,
  `settled`), and the other waits listed above.
- I ran engine `test/approvals/approvals.test.ts` on polvo-pg (Node 26.12.0, forks, maxForks 2):
  8 passed, including the new race test.
- I checked `deploy/workspace/seccomp.json` with a script: no `socket` allow rule for family 38
  (AF_ALG).
- Not done: the container, the isolation suite, Linux, and the systemd behaviour on a real box
  (constraints). Those rest on the owner's Linux run and on the live checks above.
