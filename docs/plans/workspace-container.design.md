# The workspace container: one code path on every OS

Status: design, not built. Written 2026-11-18 on `feat/workspace-container` (from `49f6441`).
Nothing here has run. Every YAML, Dockerfile and shell block is a sketch for the builders: the
shape and the rules are decided, the exact text is theirs to finish and test. Anything marked
**NEW** does not exist in the repository yet. Anything marked **SPIKE** was not verified and must
be before the work that depends on it starts.

## 0. Decisions already made (not reopened here)

- One shared, long-lived Linux container (the "workspace container") runs the engine and the
  harness CLIs. Not a container per run, not Docker's sandboxes product, not an embedded VM, not
  native OS sandboxes.
- Inside it, isolation is the existing pooled-users model (`POLVO_ISOLATION=users`).
- Docker (or Podman) is a prerequisite. The installer detects it and helps install it.
- macOS and Linux first. Windows later.
- v1 file model: agents work on clones in the container's data volume and hand back a branch.
  Host folders mounted from Settings are a later sprint; only the seam is designed here.
- The point: agents can run with permissions skipped overnight, and the damage is confined to the
  container's data. And development on the Mac runs the same isolation code as production.

## 1. What was checked, and how

| Claim | How it was checked |
| --- | --- |
| Modes, pool uid, privilege drop, data layout, ports | Read: `packages/engine/src/core/context.ts`, `apps/api/src/config.ts`, `apps/api/src/compose.ts`, `apps/api/src/ops/harness-user.ts`, `packages/kernel/src/harness/proc.ts`, `packages/workspaces/src/proc.ts` |
| What the homelab host sets up | Read: `deploy/homelab/deploy.sh` (`cmd_install`, `cmd_verify`), `polvo.nft`, `compose.yaml`, `backup.sh`, `systemd/polvo-api.service`, `systemd/polvo-firewall.service` |
| Local runtime | `docker version`, `docker info` on the development Mac: Docker Desktop 4.55.0, engine 29.1.3, linux/arm64, kernel 6.12.54-linuxkit, cgroup v2 (cgroupfs driver, private cgroup namespace), 8 CPUs, 7.65 GiB in the VM, Compose v2.40.3. Podman is not installed. |
| No native runtime dependency | `pnpm-workspace.yaml` lists only `esbuild` under `onlyBuiltDependencies`; a grep of every `package.json` for the usual native modules found none. Not proven by a run in a container. |
| No test is gated on Linux | Grep of every `*.test.ts` for `skipIf`/`runIf`/`process.platform`: the gates are the database, `git`, a real Claude token and one `getuid() === 0`. See 7.4. |

Not checked, because the task forbids pulling or building images: anything that needs a process
inside a container. That is all of section 3's kernel behaviour. The spikes in section 13 cover it.

One finding worth stating early. [docs/security.md](../security.md) says the users-mode paths "are
covered by tests that are skipped on macOS". No such tests exist. The users path is exercised by
unit tests with a fake `spawnFn`, and for real only by `sudo deploy.sh verify`, by hand, on the
homelab. So today the isolation that matters is tested nowhere automatically. This design fixes
that (7.4) and it is the largest practical gain after the single code path itself.

## 2. Topology

### 2.1 What runs where

```
host (macOS or Linux)
│  browser ─▶ 127.0.0.1:4420 (app + API)      127.0.0.1:4430 (published pages)
│  homelab only: Caddy or `tailscale serve` ─▶ the same two loopback ports, unchanged
│
└─ Compose project "polvo"                      network polvo_net (bridge)
   ├─ workspace   image polvo (NEW)             the one Node process + every harness child
   │    0.0.0.0:4420  API and web app (apps/api serves POLVO_WEB_DIST)     published to host loopback
   │    0.0.0.0:4430  pages                                                published to host loopback
   │    127.0.0.1:4421 MCP tool proxy        not published
   │    127.0.0.1:4422 egress proxy          not published
   │    127.0.0.1:4423 model proxy           not published
   │    nftables table `inet polvo` in this container's network namespace
   │    volume polvo_data ─▶ /var/lib/polvo  (POLVO_DATA_DIR)
   ├─ db          pgvector/pgvector:0.8.0-pg17  volume polvo_pgdata; not published (homelab: loopback)
   └─ test-db     same image, tmpfs             network_mode: service:workspace, port 5442
```

| Part | Where | Why |
| --- | --- | --- |
| API, web app, engine, MCP proxy, egress proxy, model proxy, pages listener | `workspace` container, one Node process as today (`apps/api/dist/main.js`) | They are one process now (`apps/api/src/compose.ts`). Splitting them is a second project and buys nothing here. |
| Harness CLIs (`claude`, `cursor-agent`), git, package managers | `workspace` container, children of that process, dropped to the pool uid | The existing model, unchanged. |
| Live Postgres | `db` container | Already a container on the homelab. A separate network namespace means a pool uid cannot reach it at all (see 3.3). |
| Test Postgres | `test-db` container sharing the workspace's network namespace | The engine and `polvo.nft` expect it on loopback. Sharing the namespace keeps both unchanged. |
| Caddy, Tailscale | Host, homelab only | They exist already, own 443, and serve other apps. On the Mac there is no TLS proxy: `http://localhost:4420`. |
| `apps/www` (landing page, 4400) | Not in the product install | It is a marketing site, not part of a self-hosted instance. |
| Vite dev server (4410) | Host, development only | See section 7. |

The network mode is **bridge with published loopback ports on every OS**. `network_mode: host`
was rejected: on Linux it would put the firewall table back in the host's namespace (today's
shape, with a host firewall change at install), and on Docker Desktop "host" means the VM, so the
two platforms would diverge again. Bridge also means other services on the host's loopback
(other projects on the homelab, the published Postgres port) are unreachable from agents by
construction, where today an allowlist has to keep them out.

### 2.2 Compose file shape

`deploy/workspace/compose.yaml` (**NEW**). Sketch:

```yaml
name: polvo
services:
  workspace:
    image: ${POLVO_IMAGE:-ghcr.io/polvera-org/polvo}:${POLVO_VERSION:?set in .env}   # NEW names
    container_name: polvo-workspace
    restart: unless-stopped
    init: true                       # reaps orphaned harness grandchildren
    depends_on: { db: { condition: service_healthy } }
    env_file: [./polvo.env]          # 0600, written by the installer; never in the image
    environment:
      POLVO_DATA_DIR: /var/lib/polvo
      POLVO_ISOLATION: users
      POLVO_HOST: 0.0.0.0            # inside the container; the host side is loopback only
      POLVO_WEB_DIST: /opt/polvo/current/apps/web/dist
      POLVO_TRUSTED_PROXY: 172.30.44.1     # NEW, see 2.3
    ports:
      - "127.0.0.1:${POLVO_PORT:-4420}:4420"
      - "127.0.0.1:${POLVO_PAGES_PORT:-4430}:4430"
    volumes:
      - polvo_data:/var/lib/polvo
    tmpfs: ["/tmp:size=2g,mode=1777", "/run:size=16m"]
    cap_drop: [ALL]
    cap_add: [SETUID, SETGID, SETPCAP, KILL, CHOWN, NET_ADMIN]   # see 3.1
    security_opt: ["no-new-privileges:true"]
    mem_limit: ${POLVO_MEMORY:-6g}   # NEW; the installer sizes it, see 9.1
    pids_limit: 2048
    ulimits: { nofile: 65536 }
    stop_grace_period: 30s
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:4420/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
    networks: { polvo_net: {} }
  db:
    image: pgvector/pgvector:0.8.0-pg17
    container_name: polvo-db
    # as deploy/homelab/compose.yaml today, minus `ports` and with password from ./postgres.env
    networks: { polvo_net: {} }
  test-db:
    image: pgvector/pgvector:0.8.0-pg17
    network_mode: "service:workspace"
    depends_on: { workspace: { condition: service_started, restart: true } }
    command: ["postgres", "-c", "port=5442", "-c", "listen_addresses=127.0.0.1", "-c", "fsync=off", ...]
    tmpfs: ["/var/lib/postgresql/data:size=4g"]
    profiles: ["testdb"]
networks:
  polvo_net: { ipam: { config: [{ subnet: 172.30.44.0/24, gateway: 172.30.44.1 }] } }
volumes:
  polvo_data: { external: true }
  polvo_pgdata: { external: true }
```

Notes:

- `GET /health` exists (`deploy/homelab/README.md` uses it). Whether it answers before migrations
  finish decides the health check's `start_period`; the builder reads `apps/api/src/app.ts`.
- Volumes are `external`, as `polvo_pgdata` is today, so no `docker compose down -v` can delete
  the owner's data. The installer creates them.
- `DATABASE_URL` becomes `postgres://polvo:<password>@db:5432/polvo`. `POLVO_PG_PORT` is no
  longer needed inside the product install.
- `test-db` shares the workspace's network namespace, so `POLVO_TEST_PG_URL` stays
  `...@127.0.0.1:5442/postgres` and the `@TEST_PG_PORT@` rule in `polvo.nft` is unchanged. When
  the workspace container is recreated its namespace goes away, hence `restart: true` (Compose
  2.17 or newer). **SPIKE S4** confirms the restart behaviour; the fallback is a fixed address
  on `polvo_net` and one changed nft rule.
- Two override files, both **NEW**: `compose.dev.yaml` (section 7) and `compose.homelab.yaml`
  (bind mount for data, journald logging, Postgres published on loopback; section 5).

### 2.3 Two things the bridge changes in `apps/api`

1. **The peer address is no longer 127.0.0.1.** Requests through a published port arrive from the
   bridge gateway. `apps/api/src/app.ts:101` trusts a proxy only at `127.0.0.1`, so on the
   homelab Caddy's `X-Forwarded-For` would stop being trusted and the sign-in rate limit
   (`POLVO_AUTH_RATE_LIMIT`) would see every client as one address. Fix: **NEW**
   `POLVO_TRUSTED_PROXY` (an address or CIDR list, default `127.0.0.1`), read in
   `apps/api/src/config.ts`, used at that line. The compose file pins the subnet so the value is
   stable. On the Mac there is no proxy in front, so any local client could forge the header to
   dodge the rate limit; the port is loopback only, so that is accepted. **SPIKE S5**: confirm the
   peer address really is the gateway on Docker Desktop, Linux Docker and Podman.
2. **Setup always needs a token.** `setupTokenRequired` is false only for `none` on loopback
   (`config.ts:247`). In the container the mode is `users`, so first-run setup asks for
   `POLVO_SETUP_TOKEN`. That is the right behaviour; the installer generates the token and shows
   it at the end (section 8). Whether the Welcome screen can take it from the URL was not
   checked (`apps/web/src/routes/auth/Welcome.tsx` reads `answers.setupCode`); a small item.

## 3. Container privileges

### 3.1 The capability set

The systemd unit today gives the service `CAP_SETUID SETGID SETPCAP KILL CHOWN` and no more. The
container keeps exactly that for the Node process and adds one capability for start-up only:

| Capability | Who holds it | For |
| --- | --- | --- |
| `SETUID`, `SETGID` | Node process (ambient) | `setpriv --reuid/--regid` to the pool uid |
| `SETPCAP` | Node process (ambient) | `setpriv --bounding-set=-all` |
| `KILL` | Node process (ambient) | stopping a run's process group, which is another uid |
| `CHOWN` | Node process (ambient) | `ensureHome` (`context.ts:285`), the untrusted slot folders |
| `NET_ADMIN` | **entrypoint only** | loading the nftables table, then dropped from the bounding set |

No `DAC_OVERRIDE`, no `SYS_ADMIN`, never `--privileged`. `no-new-privileges` is set, as
`NoNewPrivileges=yes` is today.

The entrypoint (`deploy/workspace/entrypoint.sh`, **NEW**) replaces `polvo-firewall.service` and
the two `ExecStartPre` lines of `polvo-api.service`. In order, `set -euo pipefail`, as root:

1. Adjust the `polvo` uid if `POLVO_UID`/`POLVO_GID` (**NEW**) differ from the baked one (5.3).
2. Make the top-level data folders with the owners and modes `cmd_install` uses today
   (`deploy.sh` "Directories": `0711`, and `0700` for `pages` and `policy`). Root without
   `DAC_OVERRIDE` can do this on a fresh volume (it owns the root) and through `CHOWN`. On an
   existing tree it only creates what is missing, never a recursive change. If a mode fix on a
   folder `polvo` owns turns out to be needed, do it as `polvo` after step 5 rather than adding
   `CAP_FOWNER`.
3. Render `polvo.nft` from `POLVO_AGENT_POOL`, `POLVO_UNTRUSTED_POOL`, `POLVO_MAX_RUNS`,
   `POLVO_TEST_PG_URL` and the container's own `/proc/sys/net/ipv4/ip_local_port_range`, with
   the same refusals `cmd_install` has (a placeholder left, an ephemeral range overlapping
   4420-4430 or the run slots). `nft -c -f`, then `nft -f`, then `nft list table inet polvo`.
   Any failure exits non-zero: the container does not start, so no harness runs without the
   filter. This is the fail-closed rule of `polvo-api.service`'s first `ExecStartPre`.
4. `umask 0007` (the unit's `UMask`).
5. `exec setpriv --reuid polvo --regid polvo --init-groups --inh-caps=+setuid,+setgid,+setpcap,+kill,+chown
   --ambient-caps=<same> --bounding-set=-net_admin -- node apps/api/bin/polvo.mjs migrate && node apps/api/dist/main.js`
   (as two steps). After this line no process in the container holds `NET_ADMIN` or can regain
   it, so the engine cannot change the firewall, exactly as today. It also sets
   `POLVO_WORKSPACE=container` (**NEW**) in the Node process's environment, only after step 3
   succeeded; section 9.3 uses it.

The renderer lives in one place. During the migration `deploy.sh` still renders the same template
with `sed`; the entrypoint's renderer is a second copy until phase 6 deletes the first. Keep the
template file where it is (`deploy/homelab/polvo.nft`) and `COPY` it into the image, so there is
one template throughout and no shared-file edit.

### 3.2 Hardening the unit has that the container replaces, keeps or loses

| `polvo-api.service` | In the container |
| --- | --- |
| `ProtectSystem=strict`, `ReadWritePaths=/var/lib/polvo` | The image's files are root-owned and no process has `DAC_OVERRIDE`. `/tmp` and `/run` are size-capped tmpfs. A read-only root filesystem is left for later because step 1 edits `/etc/passwd`; see 5.3. |
| `ProtectHome=yes` | Stronger: the host's home is not in the container at all. |
| `PrivateTmp`, `PrivateDevices` | The container's own `/tmp` and device set. |
| `RestrictNamespaces=yes`, `SystemCallFilter=@system-service` | Docker's default seccomp profile, which refuses namespace creation without `CAP_SYS_ADMIN`. **SPIKE S1** confirms a pool-uid child cannot `unshare`. |
| `MemoryMax`, `TasksMax`, `LimitNOFILE` | `mem_limit`, `pids_limit`, `ulimits`. |
| `KillMode=control-group` | Stopping the container kills every child. |
| `fs.protected_hardlinks=1` | A host (or VM) sysctl; the entrypoint reads it and refuses to start when it is not 1. Docker Desktop's value is unknown: **SPIKE S1**. |
| **`ProtectProc=invisible`** | **Lost.** A container cannot remount `/proc` with `hidepid` without `SYS_ADMIN`. A pool user will see other spaces' process names and command lines (not their environment: that needs the same uid). Prompts go through stdin and keys through the environment, so what leaks is paths and flags. Accepted until per-run namespaces (10.2), which fix it properly. To be written into `docs/security.md` when this ships. |

### 3.3 Does the per-uid firewall work inside a container?

The table is an output-hook filter in the container's own network namespace, matching
`meta skuid`. What is known and what is not:

| Runtime | Expectation | Confidence | What can break |
| --- | --- | --- | --- |
| Linux Docker (rootful), the homelab | Works. nftables is per network namespace; `NET_ADMIN` in a container is enough to load a table there; uids are not remapped, so `skuid 61001` is the same number as today. | High, from how the kernel and Docker work. Not run. | The host kernel lacking `nf_tables` modules (it has them: the table is loaded there today). Docker's own rules for the embedded DNS live in the same namespace in other tables; ours is `table inet polvo` and touches nothing else. |
| Docker Desktop for Mac | Probably works: the LinuxKit kernel is 6.12 and Docker 29 itself can use nftables. | **Unknown.** Whether that kernel has `nf_tables`, `nft_reject_inet`, `nft_ct` and the `meta skuid` expression available to a container was not checked. | A missing module. Fallback in order: (a) the same rules with `iptables` and the `owner` match, if `xt_owner` is there; (b) none. With no working filter the entrypoint exits and Polvo does not run on that runtime. There is no "run without the filter" mode. |
| Podman rootless, Docker rootless | Plausible. The network namespace belongs to the user namespace, so `NET_ADMIN` inside it can load a table, and the kernel translates socket owners into the namespace's own uids. | Low. From reading, not from a run. | See below. |

What rootless changes, beyond the firewall:

- **Uid range.** Pool uids (61001 and up, 62001 and up) must be inside the user's subordinate uid
  range. The default is 65536 ids, which covers them; a smaller `/etc/subuid` entry does not, and
  `setpriv` then fails with "Invalid argument".
- **Files on the host.** With a bind mount the host sees shifted owners (subuid base + 61001), so
  a backup taken by host root restores correctly only under the same mapping. Named volumes hide
  this. The homelab's in-place migration (5.3) therefore needs rootful Docker, which it has.
- **Limits.** Memory and pids caps need cgroup v2 with delegation to the user; the cpu controller
  is often not delegated. A cap that is not applied is silent.
- **Hardened hosts** that turn off unprivileged user namespaces cannot run rootless at all.

**Decision.** v1 supports rootful Docker Engine on Linux and Docker Desktop on macOS, both gated
on spike S1. Podman is detected by the installer (the owner asked for that) and accepted only if
spike S3 passes for the rootful and rootless cases separately; until then the installer says
Podman is found but not yet supported and stops. The engine's boot self-test (9.3) is the real
gate on every runtime: it does not trust the runtime's name, it tests behaviour.

## 4. The image

### 4.1 Base and contents

`deploy/workspace/Dockerfile` (**NEW**), three stages:

```
build   FROM --platform=$BUILDPLATFORM node:22-bookworm-slim
        pnpm install --frozen-lockfile; pnpm turbo run build; pnpm deploy --prod for @polvo/api
base    FROM node:22-bookworm-slim                       # the runtime without the app
        apt: util-linux (setpriv, prlimit), nftables, git, openssh-client, ca-certificates,
             curl, jq, ripgrep, python3, build-essential (agents build things)
        corepack enable (pnpm on PATH for runs, as README step 2 asks for today)
        the pool users and the polvo user (5.3)
        claude (pinned), cursor-agent (pinned)            # root-owned, read-only to runs
        entrypoint.sh, polvo.nft
app     FROM base
        COPY --from=build the built app to /opt/polvo/current
```

- **Base: Debian 12 slim with Node 22.** glibc is required (both CLIs ship glibc binaries), which
  rules out Alpine. Debian puts `setpriv` at `/usr/bin/setpriv` and `prlimit` at
  `/usr/bin/prlimit`, the two paths the code hard-codes (`SETPRIV_BIN` in both `proc.ts` files,
  `PRLIMIT` in `packages/engine/src/sandbox/slot.ts`). Node lands in `/usr/local/bin`, which is
  first in `POLVO_BUILD_PATH`'s documented value.
- The build stage runs on the build machine's architecture and its output is copied into both
  runtime architectures. That is correct only because the app has no native modules (section 1);
  the Dockerfile should fail the build if `pnpm deploy` reports a platform-specific package.
- `base` is its own target because development uses it with the source bind-mounted (section 7).

### 4.2 The harness CLIs: baked into the image, pinned

| Option | For | Against |
| --- | --- | --- |
| **Baked, pinned by build argument (chosen)** | The version that runs is the version that was tested. An upgrade is one image tag and one rollback. Runs cannot modify the binary (root-owned). Works offline after the pull. | A new CLI release needs a new image. Cursor in particular ships often and may stop serving old clients. |
| Installed into a volume on first run, self-updating | Always current. Smaller image. | The binary changes under running agents; every instance runs something different; first run needs the network and a writable install the runs must not be able to write; an update can break parsing overnight with nobody awake. |

Baked fits what `packages/plugins/cursor/src/cli.ts` already assumes about change: `binIdentity`
notices a new binary by real path, inode, size and mtime, and the plugin turns "Continue chats"
and "Polvo's tools" off until their checks pass again. With a baked CLI that happens exactly once
per image upgrade, at a moment the owner chose, instead of whenever the CLI updates itself. The
upgrade notes must say so, as the homelab README does for the continuity release. Self-update
cannot happen: the install is root-owned and runs are not root. Also set
`DISABLE_AUTOUPDATER=1` for Claude if the plugin's exact child env allows it (the plugin builds
the env; a one-line addition in `packages/plugins/claude/src/`).

- `ARG CLAUDE_CODE_VERSION`, `ARG CURSOR_CLI_VERSION` (**NEW**). The Claude version starts at the
  one `packages/plugins/claude/README.md` was checked against; the Cursor one at 2026.11.10, the
  version the continuity work was verified on.
- `POLVO_CLAUDE_BIN` and `POLVO_CURSOR_BIN` already exist and are set in the image to the baked
  paths. They are also the escape hatch: pointing one at a path on a volume gives a
  volume-installed CLI without a code change, if a release ever cannot wait for an image.
- **SPIKE S6**: how to install a *pinned* `cursor-agent` for linux/arm64 and linux/amd64 without
  its self-updating installer writing under a HOME. The official installer installs the latest
  into `~/.local/share/cursor-agent`; whether a versioned download URL is stable was not checked.
  Fallback: run the installer at build time with `HOME=/opt/cursor`, record the version it got in
  an image label, and fail the build when it differs from the argument.

### 4.3 Size, architectures, registry

- **Budget (a target, not measured):** `app` at or under 1.5 GB unpacked and 500 MB compressed
  per architecture. The two CLIs and the compiler toolchain are most of it. If it does not fit,
  `build-essential` and `python3` go first, behind a larger `-full` tag.
- **Architectures:** `linux/arm64` (Apple silicon Macs) and `linux/amd64` (the homelab; the
  builder confirms with `uname -m` there). One multi-arch manifest, built with `docker buildx`.
  Intel Macs get amd64 through the same manifest.
- **Registry:** GitHub Container Registry, `ghcr.io/polvera-org/polvo` (**NEW**; the name and
  whether the package is public are owner decision D1). Tags: the release version, plus a digest
  the installer pins in `.env`. No `latest` in the compose file: an upgrade is a deliberate edit,
  as the comment on the Postgres image says today.
- **Built by** a **NEW** workflow `.github/workflows/image.yml` on a version tag, never on PRs.
  The repository is AGPL and the image contains two proprietary CLIs under their own terms;
  redistributing them in a public image needs a look at both licences (risk R7).
- Nothing secret is in any layer: no `.env`, no token, no login. The build takes no secret
  arguments.

## 5. Data

### 5.1 One path inside, two kinds of mount outside

Inside the container the data folder is always `/var/lib/polvo`. That is the homelab's path
today, and keeping it matters: Claude Code keys its stored conversations by the working
directory's absolute path, and the Cursor plugin keys its config dir by
`sha256(workdir)` (`configDirFor`), so a changed path would silently end every chat's continuity.
The layout under it (`context.ts:218-231`, plus `pages`, `policy`, `untrusted`) does not change.

| Install | Mount | Why |
| --- | --- | --- |
| macOS, new Linux installs | Named volume `polvo_data` | On Docker Desktop a bind mount goes through a file-sharing layer that does not keep Linux owners, setgid directories or permissions faithfully, and the whole isolation model is owners and modes. A named volume is a real Linux filesystem in the VM. |
| The homelab | Bind mount `/var/lib/polvo:/var/lib/polvo` (in `compose.homelab.yaml`) | Migration in place with no copy, `backup.sh` unchanged, and rollback is "start the old unit". |

Consequence on the Mac: the owner cannot open the agents' files in Finder. That is the v1 file
model the owner chose (clones inside, a branch handed back). The host-folder seam is 10.1.

### 5.2 Backup and restore

- **Homelab.** `backup.sh` keeps working. The data half tars `POLVO_DATA_DIR` on the host with
  numeric owners, which is still right for a bind mount. The database half already goes through
  `docker compose exec -T db pg_dump`; it needs only `POLVO_COMPOSE_FILE` (an existing variable)
  pointed at the new compose file, and the service is still called `db`. `restore.sh` gets the
  same one-variable change plus "stop the workspace container" where it stops `polvo-api` today
  (the builder reads the script; it was only skimmed for this design).
- **Named volumes.** Host `tar` cannot see them. **NEW** `polvo backup` and `polvo restore` in
  the installer's wrapper script (section 8): the database through `compose exec db pg_dump`, the
  data through `docker run --rm -v polvo_data:/var/lib/polvo:ro -v "$OUT":/out <same image> tar
  --numeric-owner ...`, the same flags and the same `--exclude=./runs` as `backup.sh`. One
  implementation: `backup.sh` grows a `--volume` mode rather than a second script.
- `CREDENTIALS_MASTER_KEY` is in neither archive, as today. The installer says so when it
  generates the key.

### 5.3 Uids and gids must match the files on disk

- **Pool users are baked into the image** for fixed ranges: uids 61000-61255 as
  `polvo-agent-<uid>` and 62000-62063 as `polvo-untrusted-<uid>`, each with a group of the same
  number. `polvo` is a member of every agent group and of no untrusted group, which is what
  `cmd_install` sets up. Passwd entries cost nothing, and tools misbehave for a uid with no
  entry (`ssh` refuses, Node's `os.userInfo()` throws). `loadConfig` gains a check: in the
  container, `POLVO_AGENT_POOL` and `POLVO_UNTRUSTED_POOL` must lie inside the baked ranges. The
  homelab's `61001-61008` and `62001-62004` do. Names differ from the homelab's
  (`polvo-agent-01`); nothing on disk stores a name.
- **The `polvo` uid** is the one that varies: on the homelab `useradd --system` picked it. The
  image bakes `polvo` at 60999; **NEW** `POLVO_UID` and `POLVO_GID` let the entrypoint rewrite
  that one passwd and group line before it drops privileges. The homelab sets them to
  `id -u polvo` and `id -g polvo`. New installs leave them unset. This is why the root filesystem
  is not read-only in v1.
- Nothing is ever chowned recursively, at install or at cutover.

### 5.4 A gap this is the moment to close

Space purge may leave `agent-home/<hex>` behind (`apps/api/src/purge.ts`). With permissions
skipped, that folder is where an agent can leave things that outlive the space. It becomes a
work item (W13) rather than a known gap, but it does not block the container.

## 6. Logins and secrets

### 6.1 The app's own secrets

`deploy/workspace/polvo.env` and `postgres.env` (**NEW**, from `env.example` there), mode 0600,
owned by the installing user, in the install directory (`~/.polvo` on a Mac, `/etc/polvo` kept on
the homelab). The installer generates `BETTER_AUTH_SECRET`, `CREDENTIALS_MASTER_KEY`,
`POLVO_SETUP_TOKEN` and the Postgres password with `openssl rand`, as `scripts/dev-stack.mjs`
does for development today. It never prints them except the setup token, once. Compose passes
them with `env_file`. They are visible in `docker inspect` to anyone who can talk to the Docker
socket; that person is already root-equivalent on the host, so this is no new exposure, but the
README says it. Pool users cannot read the Node process's environment (another uid, no
capabilities), which `deploy.sh verify` checks for the env file today and the isolation suite
(7.4) checks for `/proc/1/environ`.

### 6.2 Claude

The keychain login does not exist in a container. The token path already exists and is the
production path: a token from `claude setup-token` (or an API key) is stored as the plugin's
secret, encrypted with `CREDENTIALS_MASTER_KEY`, and lent to the model proxy on 4423, so it never
enters a run's environment (`packages/plugins/claude/src/auth.ts`, S-01).

First run, v1:

1. Onboarding's Claude step asks for the token and links to how to get it.
2. For an owner without Claude Code on the host: `polvo login claude` (**NEW**, in the wrapper)
   runs `docker compose exec -it workspace claude setup-token` as a throwaway user with a
   temporary HOME, the owner opens the printed URL in the host browser and pastes the code back,
   and pastes the resulting token into the app. **SPIKE S7**: confirm `setup-token` completes
   without a local browser in a container. If it cannot, step 2 becomes "run it on any machine
   that has Claude Code".

A later version can drive that same command from the app (the API runs it under a pseudo
terminal and shows the URL and a code field). That needs a terminal emulation dependency and is
out of scope here; nothing in v1 blocks it.

### 6.3 Cursor

A Cursor API key pasted into the Cursor plugin's settings: the existing `apiKey` path
(`packages/plugins/cursor/src/auth.ts`). It reaches the run as `CURSOR_API_KEY` in the child
environment, because Cursor has no base-URL proxy. That is today's behaviour on the homelab and
it matters more once permissions are skipped; see 9.2 and decision D3. A stored
`cursor-agent login` under the space HOME also works through the plugin's existing
`SIGN_IN_PATHS` handling; it is not the documented first-run path because it needs an
interactive session per space.

### 6.4 What goes away

The `login` kind of both plugins (`devLogin` in `apps/api/src/compose.ts:326`,
`apps/api/src/plugins/registry.ts`) exists only for `none` mode. It is removed with that mode
(7.3). A developer signs in the way an owner does. The cost: development spends from a token
rather than the developer's interactive login; with a subscription token that is the same plan.

## 7. The developer loop

### 7.1 Shape

```
host (Mac)                                         container (same image, target `base`)
  pnpm dev          tsc --watch in every package ──▶ /opt/polvo/current  (the repo, bind-mounted read-only)
  Vite on 4410      proxies /api to 4420       ──▶  node --watch apps/api/dist/main.js   :4420 :4430
  browser: http://localhost:4410                    harness children as pool uids, nft loaded
                                                    polvo_dev_data volume, db on 127.0.0.1:5440
```

- The web loop is untouched: Vite and hot reload on the host, against the real API.
- The API runs **in the container from the developer's own build output**. The repository is
  bind-mounted read-only at `/opt/polvo/current`, the path a release has on the homelab.
  `node_modules` comes along with the mount; that works because nothing in it is native
  (section 1). If a native dependency is ever added, add its Linux build with pnpm's
  `supportedArchitectures` rather than a second install inside the container.
- Reload: `node --watch` restarts the process when a file under `dist` changes. Whether file
  events cross Docker Desktop's file sharing reliably is **SPIKE S2**; the fallback is
  `dev-stack` restarting the container's Node process on a host-side watcher. Today's
  `pnpm dev:api` has no reload at all, so either is at least as fast as now.
- Reading source through a bind mount is fine. Writing data through one is not (5.1), so
  development data is a named volume too, `polvo_dev_data`, replacing `~/.polvo-dev`.
- `scripts/dev-stack.mjs` changes from "start `polvo-pg`, spawn the API" to
  `docker compose -p polvo-dev -f deploy/workspace/compose.yaml -f deploy/workspace/compose.dev.yaml up -d --wait`,
  then starts Vite and the landing page on the host as now. `compose.dev.yaml` builds target
  `base` locally (or pulls it), adds the bind mount, overrides the command, publishes Postgres on
  `127.0.0.1:5440` so `TEST_DATABASE_URL` and every test command in CONTRIBUTING.md stay valid,
  and sets `POLVO_PUBLIC_URL=http://localhost:4410`. `stop`, `status` and `reset` map to
  `compose stop`, `compose ps` and removing the two dev volumes.
- The existing `polvo-pg` container holds port 5440. `dev-stack` detects it and says how to move
  on: stop it, and either start fresh or `pg_dump` the `polvo` database across. It does not
  delete it.
- The first start needs the image: a pull of several hundred MB or a local build. `docs/dev.md`
  must say so; today the script "never builds an image".
- The dev project and an installed product both want 4420 and 4430. They cannot run on one
  machine at the same time without changing `POLVO_PORT`. Acceptable; documented.

### 7.2 What a developer loses and gains

Loses: agents running as themselves against real host folders, and the keychain login. Gains: the
firewall, the uid wall, the model proxy and the Cursor paths behave on the Mac as on the
homelab, and a bug in any of them is reproducible locally.

### 7.3 What happens to `POLVO_ISOLATION=none`

Recommendation, in two steps:

1. **Phase 4:** development defaults to the container. `none` stays, but `loadConfig` refuses it
   unless **NEW** `POLVO_UNSAFE_NO_ISOLATION=1` is also set, and the boot banner in
   `apps/api/src/main.ts:44` says "unsafe" in those words. Nothing in the repository sets it.
2. **Phase 6**, after the container loop has been the only one in use for a few weeks: delete the
   runtime branches that exist only for `none`: `devLogin`, the `login` auth kinds, the Claude
   `DevSandbox` settings (Seatbelt, `packages/plugins/claude/src/settings.ts`), `DEV_SHELL_DROPPED`
   in the Cursor plugin, the GitHub plugin's development branches
   (`packages/plugins/github/src/control.ts`, `plugin.ts`), and `SAFE_PATH`'s Homebrew entry.
   `isolation: "none"` survives only as an engine config value that unit tests pass with a fake
   harness and `runAs: null`. It is no longer reachable from the environment.

Keeping the hatch forever would keep every one of those branches alive and untested, which is the
divergence this project exists to remove. Whether contributors without Docker are an audience
worth keeping it for is owner decision D2. Step 1 is safe either way.

### 7.4 Tests

- **Unit tests** stay on the host and stay fast. They use fake `spawnFn`s and need no container.
- **NEW isolation suite**: `packages/engine/test/isolation/*.test.ts`, the checks of
  `cmd_verify` as vitest cases, run inside the container as the `polvo` user with the real
  capabilities: a child runs as the pool uid with all five capability sets zero
  (`probeChildCaps`, which exists in `packages/kernel/src/harness/proc.ts` and has no caller
  today); it cannot reach the internet, the API port, Postgres or another space's folders; it
  can reach 4421, 4422, 4423, a run-slot port and an ephemeral port of its own; an untrusted slot
  reaches 4422 only; `/proc/1/environ` is unreadable; a run directory is removable as the run
  user. Skipped unless `POLVO_WORKSPACE=container`; with **NEW** `POLVO_REQUIRE_ISOLATION=1` it
  fails instead of skipping, the same pattern as `POLVO_REQUIRE_TEST_DB`.
- Run it with **NEW** `pnpm test:isolation`: `docker compose run --rm` of the dev service with
  the vitest command. On the Mac and in CI alike.
- **CI:** a second job, `isolation`, in `.github/workflows/ci.yml` on `ubuntu-24.04` (Docker is
  preinstalled; since 2026-12-07 the job runs on Blacksmith's `blacksmith-4vcpu-ubuntu-2404`): build target `base` with the layer cache, run the suite. It runs on pushes to
  `dev` and `main`, and on PRs only when `deploy/workspace/**`, `packages/kernel/src/harness/**`,
  `packages/workspaces/**` or `packages/engine/src/{runs,egress,sandbox}/**` change, to stay
  inside the free minutes. The first run's time is unknown; measure before making it required.
- The two `setpriv` wrappers are unified first (W1), so the suite tests one implementation.

## 8. The installer

### 8.1 Terminal script

`deploy/workspace/install.sh` (**NEW**), POSIX-friendly bash, readable before piping, no `sudo`
on the Mac. It installs a small wrapper, `polvo` (**NEW**, a shell script in the install
directory; not `apps/api/bin/polvo.mjs`, which runs inside the container), that the later steps
and the owner use.

1. **Detect the platform**: macOS or Linux, arm64 or amd64. Anything else: say so and stop.
2. **Detect a runtime**, in this order: `docker` with a reachable daemon (`docker info`), then
   `podman`. Found and running: skip to 4. Found but not running: say how to start it (open
   Docker Desktop; `systemctl start docker`) and wait. Podman: the message of 3.3 until S3 passes.
3. **No runtime**: explain what will be installed and ask. macOS: the runtime chosen in owner
   decision D4 (Docker Desktop by download, or Colima with the Docker CLI through Homebrew when
   Homebrew is present). Linux: point at Docker's own repository instructions for the
   distribution and offer to run `get.docker.com` after showing the command; never add the user
   to the `docker` group silently (the homelab README's warning stands: it is root-equivalent).
4. **Check Compose v2** (`docker compose version`, at least 2.17 for `restart: true`). Check the
   VM's memory and free disk from `docker info`; warn below 6 GiB memory or 20 GB disk.
5. **Write the install directory** (`~/.polvo` by default): `compose.yaml`, `.env` with the
   pinned image digest and the sized `POLVO_MEMORY`, `polvo.env` and `postgres.env` with
   generated secrets (6.1). Existing files are never overwritten; a rerun is an upgrade (8.2).
6. **Create the external volumes** if missing. Pull. `docker compose up -d --wait`.
7. **Health**: poll `http://127.0.0.1:4420/health` (as `wait_health` in `deploy.sh` does), then
   run `polvo verify`, which executes the isolation self-test inside the container (9.3) and
   prints pass or fail per line. A failed self-test stops the stack and says which line failed.
8. **Finish**: print the setup token and the address, open `http://localhost:4420` (`open` on
   macOS, `xdg-open` on Linux, skipped without a display), and say what to do next (sign in to
   Claude, 6.2).

### 8.2 Upgrade, uninstall

- `polvo upgrade [version]`: database dump first (as `deploy.sh release` does), write the new
  digest to `.env` keeping the old one as `POLVO_PREVIOUS`, pull, `up -d --wait`, health. The
  entrypoint runs migrations before the port opens. `polvo rollback` restores the previous
  digest; it does not undo a migration, which is today's rule too.
- `polvo stop`, `start`, `status`, `logs`, `backup`, `restore`, `verify`, `login claude`.
- `polvo uninstall`: stop and remove the containers and the network. It leaves the volumes and
  the install directory, and prints the two commands that delete them. Deleting the owner's data
  is never a default. It does not uninstall Docker.

### 8.3 What the .dmg step would wrap

The later Mac app does the same eight steps with a window instead of prompts. To make that
possible without a rewrite: every step of the script is a function with a machine-readable
result, `install.sh --json` (**NEW**) prints one JSON line per step, and `install.sh --step <n>`
runs one. The app is then a thin shell around the script it bundles, plus a menu-bar status that
calls `polvo status`. Nothing else in this design depends on the app.

### 8.4 The homelab path

`deploy.sh` is about 1000 lines. Roughly:

| `deploy.sh` today | After the cutover |
| --- | --- |
| Pool users, groups, `polvo`'s memberships | Gone: in the image (5.3). The host's `polvo` user stays for file ownership and rollback. |
| Directories and modes | Entrypoint (3.1). |
| Rendering and loading `polvo.nft`, `polvo-firewall.service` | Entrypoint. The host table is removed at cutover: it filtered host uids that no longer run anything. |
| `polvo-api.service` and its hardening | The compose service (3.2). |
| `release`: fetch, `pnpm install`, build, switch `/opt/polvo/current`, restart | `polvo upgrade`: pull an image. No Node, pnpm or build on the server. |
| `rollback` | `polvo rollback`. |
| Node 22, Claude Code and Cursor installed system-wide | Gone from the host: in the image. |
| `verify` | `polvo verify`, the same checks, inside the container. |
| `polvo-db.service`, `compose.yaml` | The new compose file, started by one unit. |
| Preflight on ports, the env file's mode, GitHub test bases | Kept, in `install.sh --homelab` or the entrypoint. |

What stays on the host, unchanged: **Caddy** (`deploy/homelab/caddy/polvo.caddy` still proxies to
`127.0.0.1:4420` and `:4430`) or `tailscale serve` with the same two targets; **Tailscale**
itself; the **ufw** rules of README section 10; **`polvo-backup.timer`** and `backup.sh`;
`/etc/polvo/polvo.env`. One systemd unit remains, **NEW** `polvo.service`, that runs
`docker compose up` at boot (as `polvo-db.service` does for the database today), with
`restart: unless-stopped` doing the rest.

The estimate: `deploy.sh` shrinks to a few hundred lines or disappears into `install.sh
--homelab`. Which of the two is the builder's call after the cutover has worked once.

One thing the image path changes for the owner: the homelab has run whatever commit was checked
out, built on the machine. After the cutover it runs published images, so trying an unreleased
branch there needs either a locally built image (`docker build` on the homelab, which is the
`release` step in another form) or the dev override. `polvo upgrade --build <git-ref>` keeps
that ability and is listed in W10.

## 9. Resource limits and overnight safety

### 9.1 Container caps

| Limit | Value | Note |
| --- | --- | --- |
| Memory | `POLVO_MEMORY`, default 6g | The unit's `MemoryHigh`. The installer sets the smaller of 8g and 75% of the runtime's total memory; on this Mac's 7.65 GiB VM that is about 5.7g, which is tight for `POLVO_MAX_RUNS=4` plus Postgres. The installer should lower `POLVO_MAX_RUNS` to match and say so. |
| Processes | `pids_limit: 2048` | The unit's `TasksMax`. Stops a fork bomb at the container. |
| CPU | Unset by default; `POLVO_CPUS` (**NEW**) to cap | On a laptop the owner may want one; on the homelab `CPUWeight=100` was the only setting. |
| Open files | 65536 | The unit's `LimitNOFILE`. |
| `/tmp` | tmpfs, 2g | Shared by every space, sticky, as `PrivateTmp` is today. Counts against memory. |

At the memory cap the kernel kills a process inside the container; with `init: true` and
`restart: unless-stopped` the stack recovers, and the engine's existing recovery marks the
interrupted runs.

**Per run** there is still no cgroup. Two cheap steps, neither a namespace:

- Apply the sandbox slots' `prlimit` wrapper (`SLOT_LIMITS` in
  `packages/engine/src/sandbox/slot.ts`: process count, file count, data size) to ordinary harness
  runs too. It is per process and per uid, so one runaway run in a space can still starve its
  siblings in the same space. A work item (W12), after the cutover.
- A cgroup per run needs a writable, delegated cgroup tree inside the container. Docker mounts it
  read-only without extra privileges. That belongs with per-run namespaces (10.2).

### 9.2 Disk

A named volume on the default driver has no quota. The ceiling on a Mac is the Docker VM's disk
image, shared with everything else in Docker. Options:

| Option | Where it works | Cost |
| --- | --- | --- |
| **Engine watermark (v1):** the engine reads free space on `POLVO_DATA_DIR` before starting a run and refuses under a floor, **NEW** `POLVO_MIN_FREE_GB` (default 5), with a sentence that says why | Everywhere | A few lines in the run admission path. It stops new runs; it does not stop a run already filling the disk. |
| A filesystem of its own for the data (a logical volume, or XFS with a project quota) | The homelab, with the bind mount | Host administration; a README section, not code. |
| A fixed-size disk image mounted as the volume | Linux; inside Docker Desktop's VM it needs privileges | Later, if the watermark proves too weak. |
| Per-uid quotas | Only where the host controls the filesystem | Not v1. |

A full disk is the most likely way an unattended night goes wrong. The watermark plus the
existing run time and turn limits is the v1 answer; it is stated as a limit in the docs.

### 9.3 Skipping permissions, and when the engine allows it

Today neither harness ever skips: Claude runs with `--permission-mode acceptEdits` or `dontAsk`
plus the permission tool (`packages/plugins/claude/src/args.ts:238`), and Cursor is "never
`--force` or `--yolo`" (`packages/plugins/cursor/src/harness.ts:237`). Autonomy adds a third
shape, chosen by the engine and never by a plugin.

**The setting.** Per agent, off by default, turned on by the owner in the app ("Work without
asking"), stored with the agent. An instance-wide off switch, **NEW** `POLVO_AUTONOMY=off`.

**The gate.** **NEW** `RunRequest.autonomy: boolean` in `packages/kernel/src/points/harness.ts`,
computed in `packages/engine/src/runs/runner.ts` where `runAs` and the network are decided. It is
true only when all of these hold; otherwise the run is built exactly as today:

1. `config.isolation === "users"` and the run has a `runAs` that is neither 0 nor the engine's
   own uid.
2. The process was started by the workspace entrypoint: `POLVO_WORKSPACE=container`.
3. **The boot self-test passed** in this process. **NEW**, in `packages/engine/src/`: at start,
   as the first pool uid, it checks that a child holds no capability (`probeChildCaps`), that a
   connection to a loopback port the engine opened for the purpose outside every allowed range is
   refused, and that the egress proxy port is reachable. It is the engine testing its own walls
   rather than trusting a variable; it is what `polvo verify` prints.
4. The run's profile is not `untrusted`. Never, whatever the setting.
5. Every folder of the run is under `POLVO_DATA_DIR`. This is the hook the future host-folder
   workspaces use (10.1): a mounted host folder is outside the data, so it gets autonomy only if
   that workspace was explicitly marked for it.
6. The agent's setting is on and `POLVO_AUTONOMY` is not `off`.

Conditions 2 and 3 make it fail closed outside the container: on the old systemd host the marker
is absent, in `none` mode condition 1 fails, and in a container whose firewall did not load the
container never started. A developer could set the variable by hand; the self-test still has to
pass, and the threat here is misconfiguration, not the owner attacking themselves.

**The flags, when `autonomy` is true:**

| Harness | Flag | Replaces | Kept |
| --- | --- | --- | --- |
| Claude Code | `--dangerously-skip-permissions` | `--permission-mode`, `--permission-prompts`, `--permission-prompt-tool`, `--allowedTools` | `--setting-sources ""`, `--strict-mcp-config`, `--tools`, `--disallowedTools`, `--max-turns`, `--max-budget-usd`, the model proxy |
| Cursor | `--force` | the per-run allow list in `cli-config.json` | `--trust`, the per-run HOME and its `mcp.json` checks, the deny list, the model and limits |

**SPIKE S8**: on the pinned versions, confirm that Claude's deny list still applies under the
flag, that it starts as a non-root uid in a container without complaint, and what Cursor's
`--force` does with the deny rules and with MCP tools. `docs/security.md` records that
`--approve-mcps` once let `curl` run with no rule; assume `--force` is at least that wide.

**What still holds with permissions skipped:** the uid wall (a run cannot read another space),
the firewall and egress proxy (network off means off), the model proxy for Claude, budgets, turn
and time limits, `POLVO_MAX_RUNS`, and the engine's tool pipeline: app tools reached over MCP are
checked on the server (scope, approvals, budget), so "skip permissions" in the CLI does not skip
an approval the engine requires for, say, publishing or pushing.

**What does not:** inside its own space a run can now delete or rewrite anything its uid owns:
every checkout and scratch folder of the space, the space's memory, the agent HOME, the kept
chats. Runs in a space share a uid, so one autonomous run can wreck its siblings' work. With the
network on it can send anything it can read to any host. And for **Cursor the API key is in the
run's environment**: an autonomous Cursor run with the network on can read and send it. That is
true today for any allowed shell command; autonomy removes the allow list that made it harder.
Decision D3.

So the honest statement of the guarantee is: damage is confined to **that space's data in the
volume**, plus whatever the run's network setting lets out. The nightly backup is the recovery.
The app should say this in one sentence where the setting is turned on.

## 10. Future seams

### 10.1 Host folders mounted from Settings

A host folder becomes one more bind mount on the workspace container, under a fixed root inside
it: `/workspaces/<id>` (**NEW**, deliberately outside `/var/lib/polvo`). Adding one means
rewriting a generated compose override and recreating the container, which ends active runs, so
the app needs a "restart to apply" step and the API needs a way to ask the host to do it (the
wrapper script, or the Mac app). The engine side is a second kind of workspace root next to
`enginePaths` (`context.ts`), and condition 5 of the autonomy gate already treats it as outside
the safe area. The hard part is ownership: on Docker Desktop the file-sharing layer presents
host files with its own owner mapping, so the pool-uid model does not apply cleanly to those
folders, and on Linux the agent uid would need access to files the owner's uid owns. Expect an
id-mapped mount or a group arrangement; that is the sprint's first spike. Nothing in v1 has to
change shape for it: one data path, one mount list in one compose file, and no stored host paths.

### 10.2 Per-run namespaces

A mount and pid namespace per run (bubblewrap) slots in at exactly one place: the privilege-drop
wrapper that W1 unifies. Today it turns `bin args` into `setpriv ... -- bin args`; later it
turns it into `setpriv ... -- bwrap <binds for this run> -- bin args`, with the run seeing only
its own checkout, HOME and state. That closes four known gaps at once: runs in a space sharing
files, the lost `ProtectProc`, the Cursor HOME time-of-check window (a per-run HOME nobody else
can reach), and, with a delegated cgroup, per-run memory caps. The price is that unprivileged
bubblewrap needs user namespaces, which Docker's default seccomp profile refuses, so the
container would need a custom profile or `SYS_ADMIN` for a setuid helper. That trade is why it is
a later phase with its own design, after v1 has shown the container holds.

### 10.3 Windows

Docker Desktop on Windows runs the same Linux containers in WSL2, so the image, the compose file
and everything inside are the same. What is new is the installer (PowerShell, or the script
inside WSL), named volumes living in the WSL VM, and checking spike S1's questions against the
WSL2 kernel, which is a different kernel build from LinuxKit. Bind-mounted host folders (10.1)
have the same ownership problem as on the Mac, slower. No design change is expected.

### 10.4 An embedded VM with no prerequisite

The container's contract with the outside is small on purpose: an OCI image, one compose file,
two loopback ports, two volumes, one env file. Anything that can run an OCI image in a Linux VM
can honour it, so a later app could bundle a small VM (Apple's Virtualization framework with a
minimal Linux and containerd, or a bundled Lima) and run the same image, replacing only steps 2
and 3 of the installer. To keep that door open, v1 must not grow dependencies on Docker-only
features beyond what Compose and the OCI runtime spec give. The ones used here are capabilities,
seccomp defaults, tmpfs, shared network namespaces and port publishing, all standard.

## 11. Migration, in phases that each leave the product working

| Phase | What ships | State of the product afterwards |
| --- | --- | --- |
| **0. Spikes** | S1 to S8, each a short note in `docs/research/`. Throwaway code only. | Unchanged. The design is confirmed or corrected before anything is built on it. |
| **1. Groundwork in the code** | W1 (one privilege-drop wrapper), W2 (`POLVO_TRUSTED_PROXY`), W3 (boot self-test, reported but not yet gating anything). | Unchanged in behaviour on the homelab and the Mac. All three are useful without a container. |
| **2. The image and compose** | W4, W5, W6: Dockerfile, entrypoint, compose files, the isolation suite, the CI job. | Unchanged for users. The container exists and is tested in CI; nobody runs on it yet. |
| **3. Development moves** | W7: `dev-stack` drives the container; `docs/dev.md` rewritten. `none` still works by hand. | Developers run the production path. The homelab is untouched. This is the soak: a few weeks of daily use on the Mac before the homelab moves. |
| **4. Installer** | W8, W9: `install.sh`, the `polvo` wrapper, backup for volumes, image publishing. `none` goes behind `POLVO_UNSAFE_NO_ISOLATION`. | A new user can install on a Mac or a Linux machine. The homelab is untouched. |
| **5. Homelab cutover** | W10. Steps below. | The homelab runs the container. The old units are disabled, not deleted. |
| **6. Autonomy** | W11: the setting, the gate, the flags. Off by default. | The feature the project is for. Only now, on a container that has held for a while. |
| **7. Clean-up** | W12 to W14: per-run `prlimit`, the purge fix, deleting `none`'s branches, shrinking `deploy.sh`, moving `polvo.nft` to `deploy/workspace/`. | One code path. |

Autonomy comes after the cutover on purpose: it is the only phase that makes the product less
safe if the walls are wrong, so it waits until the walls have been tested on both platforms.

### 11.1 The homelab cutover, step by step

Order matters; do not reorder.

1. Announce the window. Wait for no active runs (`deploy.sh`'s `active_runs` check).
2. `sudo polvo-backup` (database and data). Copy `/var/backups/polvo` off the machine.
3. Record: `id -u polvo`, `id -g polvo`, the current release (`readlink /opt/polvo/current`),
   `sudo nft list table inet polvo`.
4. Pull the image while the old service still runs. `uname -m` must match an image architecture.
5. Write `/opt/polvo/stack/compose.yaml` and `compose.homelab.yaml`, and `.env` with the digest,
   `POLVO_UID`, `POLVO_GID`. In `/etc/polvo/polvo.env` change only: `DATABASE_URL` host to `db`,
   `POLVO_HOST=0.0.0.0`, `POLVO_WEB_DIST`, `POLVO_CLAUDE_BIN`, `POLVO_CURSOR_BIN`,
   `POLVO_BUILD_PATH` to the image's paths, add `POLVO_TRUSTED_PROXY`. Keep a copy of the old
   file beside it. `POLVO_DATA_DIR` stays `/var/lib/polvo`.
6. `sudo systemctl stop polvo-api`. `sudo systemctl disable polvo-api`. Ports 4420 and 4430 are
   now free.
7. Stop the old `db` and `test-db` containers (`polvo-db.service`), keeping the volume
   `polvo_pgdata`. The new compose file uses the same external volume and the same Postgres
   image, so there is no dump and restore.
8. `docker compose up -d --wait`. The entrypoint loads the table inside the container, runs
   migrations, starts the app.
9. `polvo verify`. Every line must pass. Then, by hand: sign in through Caddy or Tailscale, open
   an existing chat and continue it (this proves the paths and the uids match: the chat resumes),
   start one Claude run and one Cursor run, open a published page.
10. Press **Check continue** and **Check tools** on the Cursor plugin page: the baked CLI is a
    different binary, so both switched off (4.2).
11. Only after a day of normal use: `sudo systemctl disable --now polvo-firewall` (removes the
    host table), enable **NEW** `polvo.service`, and point `polvo-backup` at the new compose
    file. Until this step the host is one command away from the old state.

### 11.2 Rollback

Before step 11: `docker compose down` (the external volumes stay), restore the saved
`polvo.env`, `sudo systemctl start polvo-db`, `sudo systemctl enable --now polvo-api`. The data
folder was used in place with the same uids, so the old service picks up where the container
stopped, including anything written in between. The one thing that does not roll back by itself
is a database migration the new image ran; if the image is newer than the old release, restore
the dump from step 2 (`polvo-restore`), which loses what happened since. To avoid that, do the
cutover with an image built from the **same commit** the homelab already runs: the move then
changes the packaging and nothing else, and upgrades resume afterwards.

After step 11 rollback is the same plus re-enabling `polvo-firewall`.

## 12. Component breakdown

Work items, what each touches, and what it waits for. Two items may run at the same time only if
they share no file. Items that share one are marked.

| Id | Item | Touches | Depends on |
| --- | --- | --- | --- |
| **S1** | Spike: in a container on Docker Desktop and on Linux Docker, with the capability set of 3.1: load `polvo.nft`, check `meta skuid` rejects and accepts, `setpriv` to a pool uid with `--bounding-set=-all`, `unshare` refused, `fs.protected_hardlinks`, file events | `docs/research/` (NEW note) | none |
| **S2** | Spike: `node --watch` on a read-only bind mount on Docker Desktop; `node_modules` from the Mac running in Linux | `docs/research/` | none |
| **S3** | Spike: S1 again on Podman rootful and rootless, and Docker rootless | `docs/research/` | S1 |
| **S4** | Spike: `network_mode: service:workspace` for `test-db`, and what a workspace recreate does | `docs/research/` | S1 |
| **S5** | Spike: the peer address of a published-port request on each runtime | `docs/research/` | S1 |
| **S6** | Spike: installing a pinned `cursor-agent` and `claude` for both architectures, root-owned; sizes | `docs/research/` | none |
| **S7** | Spike: `claude setup-token` in a container with no browser | `docs/research/` | S6 |
| **S8** | Spike: both skip-permission flags on the pinned versions (9.3) | `docs/research/` | S6 |
| **W1** | One privilege-drop wrapper. `packages/workspaces/src/proc.ts` and `packages/kernel/src/harness/proc.ts` build different `setpriv` lines today (`--clear-groups --no-new-privs` against `--init-groups`). Keep one function and one `RunAs` type; the other package imports it. Neither package depends on the other now, so the builder first checks the dependency rule in `docs/architecture.md` and puts the function where both may import it (`@polvo/shared` if neither direction is allowed). Recommended flags: the union, with `--init-groups`, since the image bakes passwd entries | `packages/kernel/src/harness/proc.ts`, `packages/workspaces/src/proc.ts`, their tests, possibly `packages/shared` | none |
| **W2** | `POLVO_TRUSTED_PROXY`; the pool-range check for the container | `apps/api/src/config.ts`, `apps/api/src/app.ts`, `apps/api/test/`, `deploy/homelab/env.example` | S5 |
| **W3** | Boot self-test and `POLVO_WORKSPACE`; exposed to `polvo verify` through `apps/api/src/ops/cli.ts` and to the instance route | `packages/engine/src/` (new folder `isolation/`), `packages/engine/src/core/context.ts`, `apps/api/src/compose.ts`, `apps/api/src/ops/cli.ts`, `apps/api/src/routes/instance.ts` | W1 |
| **W4** | Dockerfile and entrypoint | `deploy/workspace/Dockerfile`, `entrypoint.sh`, `.dockerignore` (all NEW) | S1, S6 |
| **W5** | Compose files and env examples | `deploy/workspace/compose.yaml`, `compose.dev.yaml`, `compose.homelab.yaml`, `env.example`, `postgres.env.example` (all NEW) | S4, S5, W4 |
| **W6** | Isolation suite, `pnpm test:isolation`, CI job | `packages/engine/test/isolation/` (NEW), root `package.json`, `.github/workflows/ci.yml`, `CONTRIBUTING.md` | W1, W3, W5 |
| **W7** | Development on the container | `scripts/dev-stack.mjs`, `apps/api/.env.example`, `docs/dev.md`, `AGENTS.md` (ports table only if it changes) | S2, W5, W6 |
| **W8** | Installer and wrapper; `backup.sh --volume`; `restore.sh` | `deploy/workspace/install.sh`, `deploy/workspace/polvo` (NEW), `deploy/workspace/README.md` (NEW), `deploy/homelab/backup.sh`, `deploy/homelab/restore.sh` | W5, S3, S7, D4 |
| **W9** | Image publishing; `none` behind the unsafe flag | `.github/workflows/image.yml` (NEW), `apps/api/src/config.ts`, `apps/api/src/main.ts` | W4, D1; serial after W2 (`config.ts`) |
| **W10** | Homelab cutover: `compose.homelab.yaml` final, `polvo.service`, `install.sh --homelab`, `polvo upgrade --build`, README | `deploy/homelab/README.md`, `deploy/homelab/systemd/` (one NEW unit), `deploy/workspace/install.sh` | W7 soaked, W8, W9; serial after W8 (`install.sh`) |
| **W11** | Autonomy: the agent setting (migration, DTO, web screen), `RunRequest.autonomy`, the gate, both plugins' flags, `docs/security.md` | `packages/db` (one migration), `packages/kernel/src/points/harness.ts`, `packages/engine/src/runs/runner.ts`, `packages/plugins/claude/src/args.ts`, `packages/plugins/cursor/src/harness.ts` and `permissions.ts`, `apps/api` DTO and route, `apps/web` agent settings | W3, S8, D3, W10 done |
| **W12** | `prlimit` for ordinary runs; the disk watermark | `packages/engine/src/sandbox/slot.ts`, `packages/engine/src/runs/runner.ts`, `packages/engine/src/core/context.ts` | W10; serial with W11 (`runner.ts`) |
| **W13** | Purge removes `agent-home/<hex>` | `apps/api/src/purge.ts`, its test | none; can run any time |
| **W14** | Delete `none`'s branches (7.3 step 2); shrink `deploy.sh`; move `polvo.nft`; remove the firewall and API units | `apps/api/src/compose.ts`, `apps/api/src/plugins/registry.ts`, `apps/api/src/config.ts`, `packages/plugins/claude/src/{auth,settings}.ts`, `packages/plugins/cursor/src/{auth,permissions,harness}.ts`, `packages/plugins/github/src/{control,plugin}.ts`, `packages/workspaces/src/proc.ts`, `deploy/homelab/*`, `docs/security.md`, `docs/dev.md` | W10, W11, D2; serial after both |

### 12.1 The graph

```
S1 ─┬─ S3 ──────────────────────────────┐
    ├─ S4 ───────────┐                  │
    └─ S5 ── W2 ─────┼──────── W9 ──────┤
S2 ──────────────────┼─ W7 ─────────────┤
S6 ─┬─ S7 ───────────┼──────── W8 ──────┼─ W10 ─┬─ W11 ─┬─ W14
    ├─ S8 ───────────┼──────────────────┼───────┘       │
    └────── W4 ── W5 ┴─ W6 ─ W7         │        W12 ───┘
W1 ── W3 ────────────── W6                (W12 after W11: same file)
W13  (independent)
```

- **Parallel from the start:** S1, S2, S6, W1, W13. Then S3, S4, S5, S7, S8 as their parents
  finish. Per the workspace's own rule, at most two builders at once.
- **Parallel pairs with no shared file:** W2 with W4; W3 with W4; W6 with W8; W7 with W8.
- **Forced serial by a shared file:** W2 → W9 → W14 on `apps/api/src/config.ts`; W3 → W14 on
  `apps/api/src/compose.ts`; W8 → W10 on `install.sh`; W11 → W12 on `runner.ts`; W11 → W14 on
  the two plugins' files; W1 → W14 on `packages/workspaces/src/proc.ts`.
- **Gates that are not code:** the soak between W7 and W10, the owner's cutover window in W10,
  and decisions D1 to D4.

## 13. Risks and open questions

| Id | Risk or question | How it is resolved |
| --- | --- | --- |
| R1 | The per-uid firewall does not load on Docker Desktop's kernel. Everything on the Mac depends on it. | **S1, first.** If nftables fails, try the iptables owner match. If both fail, the Mac needs a different runtime (Colima or Lima run a stock kernel), which changes D4. No fallback runs without a filter. |
| R2 | Rootless Podman or Docker: uid ranges, the firewall in a user namespace, limits not applied. | **S3.** Until it passes, the installer detects Podman and refuses it with a clear sentence. |
| R3 | A bind-mounted repository gives slow or missing file events, or `node_modules` does not run in Linux. | **S2.** Fallback: restart on a host-side watcher; `supportedArchitectures` for any native package. |
| R4 | The Cursor CLI cannot be pinned, or an old pinned version stops working against Cursor's servers. | **S6**, and the `POLVO_CURSOR_BIN` escape hatch. Operationally: an image release soon after each CLI release that matters. |
| R5 | `ProtectProc=invisible` is lost: spaces see each other's process lists. | Accepted for v1 while every space is the owner's; written into `docs/security.md`; fixed by 10.2. |
| R6 | A full disk during an unattended night. | The watermark (9.2) in W12; a dedicated filesystem on the homelab. |
| R7 | Shipping the Claude Code and Cursor CLIs inside a public image may not be allowed by their terms. | The owner or a reader of both licences decides before W9. Fallback: the image installs them on first start into a root-owned volume (the rejected option of 4.2, with its costs). Part of D1. |
| R8 | Autonomy on Cursor exposes the API key to a run that can use the network. | **D3.** |
| R9 | The cutover changes the Cursor binary, so "Continue chats" and "Polvo's tools" switch off. | Expected; step 10 of 11.1. |
| R10 | The memory cap on a default Docker Desktop VM (about 8 GiB) is small for four runs and Postgres. | The installer sizes `POLVO_MEMORY` and `POLVO_MAX_RUNS` from `docker info` and says what it chose. |
| R11 | CI minutes: an image build and a container suite on a 2,000-minute plan. | Path filters and the layer cache (7.4); measure the first runs before making the job required. |
| R12 | The health endpoint, the Welcome screen's token handling, `restore.sh` and the GitHub plugin's `none` branches were skimmed, not read in full. | Each owning work item (W5, W8, W14) starts by reading them. |
| R13 | A migration run by a newer image makes rollback lossy. | Cut over on an image of the commit already running (11.2). |

### Owner decisions

Only these four need the owner. Everything else above is a recommendation the builders can follow.

- **D1. The image's name and visibility.** `ghcr.io/polvera-org/polvo`, public? Public is what a
  one-line installer needs, and it is where R7 (the CLIs' licences) bites. Needed before W9.
- **D2. Does `POLVO_ISOLATION=none` survive as an unsafe hatch, or is it deleted?** Recommended:
  deleted in phase 7. Keep it only if contributors without Docker matter. Needed before W14.
- **D3. May Cursor agents run with permissions skipped while their API key is in the run's
  environment?** Options: (a) yes, with the sentence in the app; (b) only with the workspace's
  network off; (c) Claude only until Cursor has a proxy. Recommended: (b). Needed before W11.
- **D4. What the installer installs on a Mac with no runtime.** Docker Desktop (familiar, a
  window, licence terms for larger companies, kernel pending S1) or Colima through Homebrew (free,
  no window, stock kernel). Recommended: decide after S1; if both pass, Docker Desktop for the
  .dmg audience and "any working `docker`" for the terminal script. Needed before W8.

## 14. Amendments after the spikes (2026-11-18)

The spikes are in `docs/research/workspace-container-spike-*.md`. Where this section and an
earlier one disagree, this section wins.

**Run on Docker Desktop (arm64) and passed:** S1 (per-uid nftables, the privilege drop chain,
tamper attempts, named-volume ownership), S2, S3 (also on Colima and Podman), S4, S5, S6.
**Not run yet:** S1 and S3 on Linux Docker (the homelab was unreachable), S7 and S8 (they need a
real CLI login, so they need the owner), amd64 installs of the CLIs.

Decisions and corrections:

1. **Harness CLIs are not in the image** (owner, D1). Each is downloaded from its vendor at a
   pinned version when the owner clicks install on the plugin's settings page, as `polvo`, into
   `/opt/polvo-harness/<name>/<version>/` with a `current` symlink swapped on upgrade. The
   existing `POLVO_*_BIN` settings point at `current`. Claude Code is verified against the
   vendor's signed manifest; Cursor has no signature, so we keep our own table of hashes per
   build. `DISABLE_UPDATES=1` joins the Claude run environment. Section 4 changes accordingly.
2. **`POLVO_ISOLATION=none` stays** as an explicit unsafe option (owner, D2). Every install
   defaults to `users`.
3. **Entrypoint order:** `chmod` before `chown` on the data folder; root has no `CAP_FOWNER`
   after it gives the folder away (S1, item 5).
4. **One seccomp profile ships in compose** for every runtime. Podman's default lets an agent
   user create user namespaces; Docker's does not (S3, section 4.3).
5. **The runtime is addressed explicitly** (`--context` or `DOCKER_HOST`), never by changing the
   user's current context. Before Polvo starts on a runtime, a probe container must pass the S1
   checks; the installer refuses otherwise. The installer installs a runtime only when none is
   present (S3, section 6).
6. **`test-db` needs a watchdog** that exits when the shared network namespace dies, plus
   `restart: unless-stopped`; `depends_on: restart: true` alone leaves it orphaned after a crash
   or `docker restart`. Recreating needs a whole-project `docker compose up -d` (S4).
7. **Proxy trust (W2):** through a published port the API never sees `127.0.0.1`; it sees the
   bridge gateway. `apps/api/src/app.ts:101`, the BetterAuth client address and the two rate
   limiters all change behaviour. W2 takes a list of trusted proxy CIDRs, rejects wide prefixes,
   and compose pins the bridge subnet and gateway (S5).
8. **Developer loop:** host `tsc --watch`, the repo mounted read-only, `node --watch dist` in the
   container, as designed. The API has no native dependency, but vitest and tsx do, so
   `pnpm test:isolation` needs pnpm `supportedArchitectures` (current OS plus linux) in the
   workspace config. The image needs `git` 2.38 or newer (S2).
9. **Bind mounts from macOS give no ownership separation** between agent users (S1, item 5).
   This binds the future host-folder workspaces: a mounted folder is shared by everything that
   can reach it.
10. **Dependencies changed:** the spike gate no longer waits for S7 and S8. S7 gates the
    installer's login step (W8); S8 gates autonomy (W11). The Linux half of S1 gates the homelab
    cutover (W10).
