# Spikes S2, S4, S5: developer loop, test database namespace, peer address (Docker Desktop for Mac)

Run on 18 November 2026 for flow `workspace-container`, steps s2 and s4s5. Feeds risks R3 and the
notes in design 2.2, 2.3 and 7.1 of `docs/plans/workspace-container.design.md`.

**Environment.** Docker Desktop, engine 29.1.3, Compose v2.40.3-desktop.1, arm64, macOS host
Node 22.19.0. Container Node: `node:22-bookworm-slim` (Node 22, Debian 12), plus a throwaway layer
with `git` 2.39.5 (the API refuses to start without git 2.38 or newer). Only the Mac was run;
Linux Docker and Podman were **not** run for these three spikes.

## Verdict

| Spike | Result | Design change |
| --- | --- | --- |
| S2 file events | **Pass.** `node --watch` in the container sees edits made on the Mac through the bind mount, 12 of 12, about 0.3 s to 0.65 s; the real API restarts and listens again about 1.4 s after a rewrite of a `dist` file. | None for the API loop. Note the rename caveat below. |
| S2 native modules | **API runtime: pass.** The built API, from the Mac's `node_modules`, read-only, boots to `/health` = ok in Linux arm64. **Tooling: fails.** `vitest` (rollup) and `tsx` (esbuild) do not load. | The design's "nothing in it is native" is true for the API, false for the test tooling. Add pnpm `supportedArchitectures` now, not "if a native dependency is ever added" (7.1), because `pnpm test:isolation` (7.4) runs vitest in the container. |
| S4 shared namespace | **Pass** for the connection. **Fail** for the restart behaviour as written in 2.2: `depends_on ... restart: true` does nothing when the workspace restarts by itself or is recreated alone. | Use the stanza in S4 below (a watchdog that exits when the namespace is gone, plus `restart: unless-stopped`) and always recreate with a whole-project `docker compose up -d`. |
| S5 peer address | Confirmed: through a loopback-published port the API sees the **bridge gateway**; through a `0.0.0.0`-published port it sees **192.168.65.1** for every client (Docker Desktop). | W2 details in S5 below. |

## S2. Developer loop

### How the API starts today

`pnpm dev:api` and `scripts/dev-stack.mjs` both run `node --env-file=... dist/main.js`: no watcher.
`apps/api/package.json` has a `dev` script with `tsx watch src/main.ts`, which `turbo run dev`
would use; `dev-stack` does not.

### a. File events through the bind mount

Run: a container with `-v <scratch>:/w` running `node --watch /w/app.js`, where `app.js` imports
`./dep/mod.js` and prints `Date.now()` when it starts. Edits made from macOS with `echo > file`,
timed from the Mac clock (container clock offset measured at under about 0.15 s).

| Case | Restarts | Edit → new process printed |
| --- | --- | --- |
| 12 in-place writes, 2 s apart, to the imported module and to the entry file | 12 of 12 | 303 to 644 ms (median about 340 ms) |
| 3 bursts of 40 in-place writes to 40 imported files | exactly 1 per burst | 300 to 380 ms |
| Real API: `node --watch dist/main.js` over the read-only repo mount, rewrite with identical content of `packages/engine/dist/index.js`, `apps/api/dist/app.js`, `packages/kernel/dist/index.js` | 3 of 3 | 1.42 to 1.45 s until "Server listening" again |

The last row matters: `node --watch` follows pnpm's relative symlinks into `packages/*/dist`, so
a change to any workspace package restarts the API. `git status` stayed clean (the rewrites were
byte-identical, `dist` is git-ignored).

**Caveat, replace-by-rename.** Writing a temp file and `mv`-ing it over a watched file triggers one
restart, then later edits to that file (and in two runs, to the entry file) are missed. The same
thing happens with no bind mount at all (control: edits made inside the container on its own
filesystem), so it is Node's watch mode on Linux, not Docker Desktop. `tsc` writes in place
(`openSync(fileName, "w")` + `writeSync` in `typescript.js` 5.9.3, line 8556), so `tsc --watch`
is not affected. An editor or build tool that saves by rename into `dist` would be.

`tsx watch` was not timed: tsx cannot run in the container at all (b).

### b. Native and platform-specific packages

`find -L node_modules/.pnpm -name '*.node' -o -name binding.gyp`, plus the package list:

| Package | Binary present | Used by | Loads on Linux arm64 |
| --- | --- | --- | --- |
| `@esbuild/darwin-arm64` 0.18.20, 0.25.12, 0.28.2 (via `esbuild`) | darwin only | tsx, vite, vitest | **No.** `tsx` fails: "You installed esbuild for another platform than the one you're currently using." |
| `@rollup/rollup-darwin-arm64` 4.68.2 | darwin only | vite, vitest | **No.** `vitest run` fails: "Cannot find module @rollup/rollup-linux-arm64-gnu". |
| `fsevents` 2.3.3 | macOS only, optional | rollup, tsx, vite | Skipped on Linux (optional), harmless. |
| `@turbo/darwin-arm64` | darwin only | turbo | Not tried; turbo stays on the host. |
| sharp, better-sqlite3, argon2, bcrypt, pg-native, @swc, lightningcss, node-pty | not installed | | |

The API's runtime closure has none of these. The built API was started in Linux from the Mac's
tree, mounted read-only at `/opt/polvo/current`, with dummy values (scratch env file; no `.env`
read): first with an unreachable `DATABASE_URL` → `polvo could not start: connect ECONNREFUSED`
(config and all modules loaded); then against a throwaway `pgvector/pgvector:pg17` on a spike
network: `polvo migrate` → "Migrations applied", and `node dist/main.js` → `GET /health` =
`{"status":"ok","version":"0.1.0","database":"ok"}`. The only failure on the way was the missing
`git` (the image will have it).

Checked: one `node_modules` serving both platforms. A scratch package with `rollup` 4.68.2 and
`esbuild` 0.28.2 and this in `pnpm-workspace.yaml`:

```yaml
supportedArchitectures:
  os: [current, linux]
  cpu: [current, arm64, x64]
  libc: [current, glibc]
```

`pnpm install` on the Mac fetched darwin-arm64, darwin-x64, linux-arm64 and linux-x64 binaries
(57 MB total for those two packages; rollup also took the musl builds). The same tree, mounted
read-only, ran esbuild `transform` and a rollup build on macOS arm64, Linux arm64, and Linux x64
(`--platform linux/amd64`, emulated). Pass.

### c. Cost of reading through the mount, and the recommended loop

Same tree (repo without `.git` and `apps/web/node_modules`, 55,909 entries), warm cache, two runs each:

| Measure | Host (macOS) | Container, bind mount | Container, named volume (copy) |
| --- | --- | --- | --- |
| `find . \| wc -l` | | 1.11 to 1.24 s | 0.05 to 0.06 s |
| `import("apps/api/dist/compose.js")` (whole API graph) | 0.56 to 0.60 s | 0.99 to 1.08 s (4.3 s cold, first container) | 0.52 to 0.54 s |
| `docker run` → `/health` 200 | | 1.87 to 1.90 s (15 s on the very first cold start) | 1.26 to 1.28 s |

Copying the tree into the volume took 16 s. `pnpm --filter @polvo/api build` in the container was
not run (the mount is read-only by design, and the build stays on the host). No `pnpm install`
was run in a container.

**Recommendation.** Keep the design's loop: build on the host (`tsc --watch` via `pnpm dev`), bind
the repo read-only, run `node --watch apps/api/dist/main.js` in the container. The mount adds
about 0.5 s to a restart and nothing per request; a named-volume `node_modules` would save that
but costs a second install of about 600 MB and a sync step, not worth it. Change 7.1:

- Add `supportedArchitectures` (above) to `pnpm-workspace.yaml` in the first work item that runs
  anything but `dist` in the container (W-item for `pnpm test:isolation`), since vitest needs
  rollup and esbuild. Expect one host reinstall and roughly 50 to 100 MB more in `node_modules`.
- Do not use `tsx watch` in the container; `dev-stack` already runs `dist`.
- `docs/dev.md`: say that tools saving by rename into `dist` defeat `node --watch`.

## S4. Test database in the workspace's network namespace

Run: a Compose project `polvo-spike-s245` with `workspace` (Node + git image, a user with uid
61001, a loop that exits 1 when `/tmp/die` appears, `restart: unless-stopped`, `init: true`) and
`test-db` (`pgvector/pgvector:pg17`, `network_mode: "service:workspace"`, Postgres on
`127.0.0.1:5442`, tmpfs data). The check: inside the workspace container, as uid 61001 via
`setpriv --reuid=61001 --regid=61001 --clear-groups --inh-caps=-all --bounding-set=-all`, the
repo's own `pg` client connects to `postgres://postgres:...@127.0.0.1:5442/postgres` and runs
`select current_setting('port'), inet_server_addr()`.

Connection: **OK, `{"p":"5442","a":"127.0.0.1"}`**. With `polvo.nft` loaded (S1), the existing
`@TEST_PG_PORT@` loopback rule covers it unchanged.

What happens to `test-db` when the workspace goes away, with the stanza of design 2.2
(`depends_on: { workspace: { condition: service_started, restart: true } }`, no restart policy):

| Event | test-db afterwards | Pool uid → 5442 |
| --- | --- | --- |
| Workspace process exits, the restart policy restarts it (a crash, an OOM kill) | still "running", but in the **old, dead** namespace (only `lo` and tunnel devices, no `eth0`) | **ECONNREFUSED** |
| `docker compose up -d` after that | "Running", nothing done | ECONNREFUSED |
| `docker restart polvo-workspace` | same orphaning | ECONNREFUSED |
| `docker compose restart workspace` | restarted by Compose (`restart: true` works here) | OK |
| `docker compose up -d --force-recreate workspace` (one service named) | not restarted; joined to a container that no longer exists | ECONNREFUSED |
| `docker compose up -d` after a config change, or `up -d --force-recreate` (whole project) | recreated, joins the new namespace | OK |
| Restart of `test-db` alone (`docker restart` or `compose restart test-db`) while the workspace has the same id | rejoins the current namespace | OK |

So `restart: true` covers only Compose-driven restarts. The two common real cases, a crash and
the daemon's own restart, orphan the test database silently: it stays "running" and healthy-looking.

Then, with a watchdog: `test-db` exits when its namespace loses `eth0`, and its restart policy
brings it back into the workspace's current namespace (same container id, so `container:<id>`
still resolves).

| Event | Result |
| --- | --- |
| Workspace crash + policy restart | watchdog logged "workspace network namespace gone, exiting", test-db restarted about 1 s later: **OK** |
| `docker restart` of the workspace | **OK** |
| `docker compose up -d --force-recreate workspace` (one service) | test-db exits and then cannot start: "joining network namespace of container: No such container" (old id). A following `docker compose up -d` fixes it: **OK** |
| `docker compose up -d workspace` with a changed workspace config | same: recreated workspace, test-db stopped until a whole-project `up -d` |

**The stanza that behaves:**

```yaml
  test-db:
    image: pgvector/pgvector:0.8.0-pg17
    network_mode: "service:workspace"
    restart: unless-stopped
    depends_on:
      workspace: { condition: service_started, restart: true }
    environment: { POSTGRES_PASSWORD: ..., POSTGRES_HOST_AUTH_METHOD: scram-sha-256 }
    # Exit when the workspace's namespace is gone (its eth0 vanishes); the restart policy then
    # rejoins the workspace's current namespace. Compose's `restart: true` covers only Compose-
    # driven restarts, not a crash or `docker restart`.
    entrypoint: ["sh", "-c", "docker-entrypoint.sh postgres -c port=5442 -c listen_addresses=127.0.0.1 -c fsync=off & while grep -q 'eth0:' /proc/net/dev; do sleep 2; done; echo 'workspace network namespace gone, exiting'; exit 75"]
    tmpfs: ["/var/lib/postgresql/data:size=4g"]
    profiles: ["testdb"]
```

Exactly this was run (port, listen address and fsync as above; `POSTGRES_PASSWORD` a dummy;
without `profiles`). What the design must change:

- 2.2: replace the `test-db` stanza with the one above, and drop "S4 confirms the restart
  behaviour" from the notes.
- `dev-stack`, the installer and `docs/dev.md`: recreate with `docker compose up -d` for the whole
  project, never `up -d workspace` alone. If one service is ever named, follow with a plain `up -d`.
- If a hardened workspace image lacks `grep` in the test-db image: `pgvector` (Debian) has it. The
  check works because `/proc/net/dev` reflects the namespace the process is in.
- The fallback in 2.2 (a fixed address on `polvo_net` plus a changed nft rule) is not needed.

## S5. Peer address through a published port

Run: a server built with the repo's own `fastify` (from `apps/api`), listening on `0.0.0.0:4420`
with `trustProxy: "127.0.0.1"` (the value at `apps/api/src/app.ts:101` in `users` mode), replying
with `req.socket.remoteAddress`, `req.ip`, `req.ips` and `X-Forwarded-For`. Container on a user
bridge network (172.20.0.0/16, gateway 172.20.0.1, container 172.20.0.3); a second run on
10.247.0.0/24 to rule out the subnet. Every request also sent `X-Forwarded-For: 203.0.113.9`.

| From | Published as | Peer seen (`remoteAddress`) | `req.ip` |
| --- | --- | --- | --- |
| (1) Mac `curl 127.0.0.1` / `localhost` | `127.0.0.1:4724:4420` | **172.20.0.1** (the bridge gateway; 10.247.0.1 on the other network) | gateway; XFF ignored |
| (1) Mac `curl 127.0.0.1` | `0.0.0.0:4725:4420` | **192.168.65.1** (Docker Desktop's host address, not the gateway) | 192.168.65.1; XFF ignored |
| (1) another machine | `0.0.0.0` | **not run**: a request to the Mac's LAN address got "Empty reply from server" on both networks (hotspot and VPN on the Mac); undetermined | |
| (2) another container on the same bridge, to `polvo-spike-s245-peer:4420` | | its own address, 172.20.0.4 | 172.20.0.4 |
| (2) the same, to `host.docker.internal:4724` (loopback publish) | | 172.20.0.1 | gateway |
| (2) the same, to `host.docker.internal:4725` (0.0.0.0 publish) | | 192.168.65.1 | 192.168.65.1 |
| (2) the same, to the gateway `172.20.0.1:4725` | | 172.20.0.4 | 172.20.0.4 |
| (3) inside the container, `127.0.0.1` / `localhost` | | 127.0.0.1 | **203.0.113.9: XFF trusted** |
| (3) inside the container, `[::1]` | | refused (listener is IPv4 `0.0.0.0`) | |

Docker Desktop's port forwarding never shows the real client address: everything through a
published port is either the gateway (loopback publish) or 192.168.65.1 (wildcard publish).
Linux Docker was not run; the expected Linux behaviour (gateway for host-loopback clients through
`docker-proxy`, the real address for remote clients through DNAT) is unverified.

### Every place that trusts loopback or the peer address

| Place | What it does | In the container |
| --- | --- | --- |
| `apps/api/src/app.ts:101` `trustProxy: users ? "127.0.0.1" : false` | trusts XFF only from 127.0.0.1 | Homelab (Caddy/`tailscale serve` on the host → published loopback port): the peer is the gateway, XFF is ignored, `req.ip` = gateway for every client. Inside the container, any loopback client can set XFF and is trusted (pool uids cannot reach 4420: `polvo.nft` allows them only 4421-4423, 5442, slots and ephemeral ports; the API's own processes and root can). |
| `apps/api/src/auth.ts:118` `authHeaders` sets `x-polvo-client-ip` from `req.ip` (BetterAuth's limiter, via `ipAddressHeaders` at `auth.ts:69`) | per-address sign-in limits in BetterAuth | one bucket for everyone (the gateway) → one attacker locks out the owner, and per-address limiting is gone. |
| `apps/api/src/routes/instance.ts:203` sign-in and setup limiter, key `${bucket} ${req.ip}` | `POLVO_AUTH_RATE_LIMIT` per client | same: one shared bucket; 10 tries a minute shared by all clients. |
| `apps/api/src/routes/account.ts:42` account-deletion limiter, key `delete ${req.ip}` | per-address | same: one shared bucket (the per-user failure limiter next to it is unaffected). |
| `apps/api/src/config.ts:247` `setupTokenRequired: !(none && isLoopbackHost(host))` | no setup token for `none` on loopback | `POLVO_HOST=0.0.0.0` in the container → a token is always required, also for a `none` dev container. Intended (design 2.3 item 2). |
| `apps/api/src/http/guard.ts:88` `isAllowedHost` (DNS rebinding) | checks the `Host` header, not the peer | unchanged: the published port keeps the client's `Host` (`localhost:4420`, the public name). |
| `apps/api/src/compose.ts:399` pages base default `http://127.0.0.1:<pages>` | server-side URL | unchanged: same process. |
| `packages/engine/src/compose/index.ts:154`, `egress/proxy.ts:165`, `egress/model-proxy.ts:79`, `core/context.ts:108` | MCP, egress and model proxies bind 127.0.0.1 | unchanged: harness children share the container's loopback. Not published, correctly. |
| `packages/engine/src/workspaces-service.ts:35` `LOOPBACK_HOST`/`PRIVATE_HOST`; `egress/address.ts` | refuse clone URLs and egress to loopback and private ranges | unchanged. Note the pinned `172.30.44.0/24` is inside `172.16.0.0/12`, already refused. |

### What W2 must do

1. **`POLVO_TRUSTED_PROXY`** in `apps/api/src/config.ts`: a comma-separated list of addresses or
   CIDRs, default `127.0.0.1`; pass it as `trustProxy` (Fastify accepts the list; it uses
   `proxy-addr`) at `app.ts:101`, still only in `users` mode. Validate each entry as an IP or CIDR
   and fail the config otherwise.
2. **Refuse wide values**: reject `0.0.0.0/0`, `::/0`, and any prefix shorter than /24 (IPv4) or
   /64 (IPv6), so an operator cannot trust the whole world by mistake.
3. **Compose**: set `POLVO_TRUSTED_PROXY` to the pinned gateway (`172.30.44.1`). Trusting it means
   any process on the host's loopback can set XFF, the same exposure as today's `127.0.0.1`.
4. **Do not trust `192.168.65.1`**, and say so in the env example: on Docker Desktop it is the
   source of every client through a wildcard publish, LAN clients included, so trusting it lets
   anyone on the LAN pick their rate-limit address. The installer publishes on `127.0.0.1` only.
5. **Drop `127.0.0.1` from the default in the container**: inside the container loopback is the
   API's own processes, and the proxy is never there. Either the compose value replaces the
   default (it does, if W2 treats the variable as the full list), or W2 warns at boot when
   `POLVO_WORKSPACE=container` and the list contains `127.0.0.1`.
6. **The "pool-range check"** (the flow title; its meaning is not spelled out in the design): what
   S5 supports is a boot-time refusal of any trusted entry that overlaps an address a pool uid can
   originate from in the container, i.e. loopback, when `POLVO_WORKSPACE=container`. Today the
   firewall alone keeps pool uids off 4420. If Nova meant something else (the agent uid pool
   ranges), W2 should ask.
7. **Tests** in `apps/api/test/`: with `trustProxy` set to a gateway, XFF from that peer gives
   `req.ip` = the forwarded address and two forwarded addresses get separate limiter buckets; XFF
   from any other peer, including 127.0.0.1 when not listed, is ignored. Fastify's `inject` can set
   `remoteAddress`.
8. **Design 2.3**: replace "confirm the peer address really is the gateway on Docker Desktop" with
   the table above; Linux Docker and Podman still need the same three requests.

## What was created and removed

Created, all removed by exact name at the end:
- Containers `polvo-spike-s245-watch`, `-watch2`, `-api`, `-build`, `-pg`, `-ws`, `-testdb`,
  `-peer`, `-peer2`, `-client` (the last two kinds `--rm`).
- Image `node:22-bookworm-slim` (pulled; the linux/amd64 variant was also fetched by the
  emulated run), image `polvo-spike-s245-node:git` (committed from `-build`).
- Volume `polvo-spike-s245-vol`. Networks `polvo-spike-s245-net`, `polvo-spike-s245-net2`, and
  `polvo-spike-s245_default` (Compose; removed by `docker compose down` on the spike compose file).
- No anonymous volumes (both Postgres containers used tmpfs). Nothing pruned; no context change.
- Host side: a scratch `pnpm install` added the darwin-x64 and linux esbuild/rollup packages to the
  global pnpm store (tens of MB); the scratch `node_modules` was deleted. No file in the repo
  changed other than this note.

Free disk on `/`: 11 GiB before, 8.5 GiB at the lowest, 9.8 GiB after cleanup (Docker Desktop's
`Docker.raw`, 7.7 GB allocated, gives back space lazily).

Before and after, identical except for uptimes:

```
CONTAINER ID   IMAGE                          NAMES
543ed1e29f2d   pgvector/pgvector:pg17         polvo-pg            127.0.0.1:5440->5432/tcp
ecb366018d8d   agentos/egress:latest          agentos-egress-1
6ea02c6d1efd   pgvector/pgvector:0.8.2-pg16   agentos-postgres-1  127.0.0.1:5432->5432/tcp
167aa5321119   valkey/valkey:8-alpine         agentos-valkey-1    127.0.0.1:6379->6379/tcp

IMAGE                          ID
agentos/egress:latest          baf26c8eeefa
agentos/workspace:latest       cdb05400605e
debian:bookworm-slim           734a72b3d614
pgvector/pgvector:0.8.2-pg16   00ba258a66da
pgvector/pgvector:pg17         7d0a41464797
valkey/valkey:8-alpine         2602ace2be65

VOLUME NAME
3996f4385283e0e6d787c7773793f333db04fdad164332401e7ec46ee80a2b30
agentos_egress-git
agentos_postgres-data
agentos_valkey-data
dex-ws-f4397a995d6f4b77ad3fa6c087f6bfb4
polvo-pg-data

NETWORK        agentos_agent, agentos_agentos, bridge, host, none
```

Scratch (snapshots `before.txt`, `after.txt`, the compose file and check script of S4, the S5
server): `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/s245/`
