# The workspace image

One image runs polvo: the API, the web app, the engine and its proxies, and every agent run as a
child process dropped to a pool user. The design is
[docs/plans/workspace-container.design.md](../../docs/plans/workspace-container.design.md)
(sections 3, 4, 5 and the amendments in 14). The compose files that run it are not here yet.

| File | What it is |
| --- | --- |
| `Dockerfile` | The image. Built from the repository root. |
| `entrypoint.sh` | Starts the container: firewall first, then the app as `polvo`. |
| `seccomp.json` | The seccomp profile to run it with, on every runtime. |
| `../../.dockerignore` | Keeps secrets, host builds, data and docs out of the build context. |
| `../homelab/polvo.nft` | The firewall template. Shared with `deploy.sh`, copied into the image unchanged. |

## Build

From the repository root:

```sh
docker build -f deploy/workspace/Dockerfile \
  --build-arg POLVO_BUILD=$(git rev-parse --short=12 HEAD) -t polvo:dev .
```

- `POLVO_BUILD` is the web app's build id (`version.json`) and the image's revision label. The
  context has no `.git`, so pass it.
- `POLVO_UID` and `POLVO_GID` (default 60999) set the `polvo` user baked into the image.
  `AGENT_UIDS` (61000-61255) and `UNTRUSTED_UIDS` (62000-62063) are the pool users baked into it;
  `POLVO_AGENT_POOL` and `POLVO_UNTRUSTED_POOL` must lie inside them.
- `--target base` gives the runtime without the app, for a development mount over
  `/opt/polvo/current`.
- Two architectures: `linux/arm64` and `linux/amd64`. The compile stage runs on the build
  machine's platform; the production install (`pnpm install --prod --filter "@polvo/api..."`)
  runs on the target platform, because vite (used by `polvo-site`) needs esbuild and rollup
  binaries for that platform. A multi-arch build is
  `docker buildx build --platform linux/arm64,linux/amd64 -f deploy/workspace/Dockerfile .`
  with a builder that can push or export a manifest list. Only arm64 has been built so far.

The app lives at `/opt/polvo/current` with the same layout as a homelab release (the repository
tree, `apps/api/dist`, `apps/web/dist`, production `node_modules`), root-owned and read-only to
everyone else. No harness CLI is in the image: they are installed at run time, as `polvo`, under
`/opt/polvo-harness` (owned by `polvo`, mode 0755, so pool users can run but not change them).

## What the entrypoint does, in order

It runs as root, and every failure exits non-zero before any app code runs.

1. Checks it is root, that `POLVO_DATA_DIR` is unset or `/var/lib/polvo`, and that
   `fs.protected_hardlinks` is 1.
2. If `POLVO_UID` or `POLVO_GID` differ from the image's, rewrites the `polvo` line in
   `/etc/passwd` and `/etc/group` (the homelab sets them to the owner of its existing data).
3. Data folder `/var/lib/polvo`: when root owns it (a new volume), `chmod 0711` and then
   `chown polvo:polvo`, in that order, because root has no `CAP_FOWNER` once `polvo` owns it.
   When another uid than `polvo` owns it, it stops and says to set `POLVO_UID`/`POLVO_GID`. The
   subfolders `deploy.sh install` makes are created as `polvo` when missing; existing ones are
   not touched, and nothing is changed recursively.
4. Renders `polvo.nft` into `/run/polvo/polvo.nft` from `POLVO_AGENT_POOL` (required),
   `POLVO_UNTRUSTED_POOL`, `POLVO_MAX_RUNS` (default 4), the port of `POLVO_TEST_PG_URL` (which
   must name a loopback address) and the container's `net.ipv4.ip_local_port_range`, with the same
   refusals as `deploy.sh install`. Then `nft -c -f`, `nft -f` and `nft list table inet polvo`.
5. `umask 0007`, sets `POLVO_WORKSPACE=container` (any value passed in from outside is dropped
   at the start), and execs the command as `polvo` through `setpriv` with exactly five ambient
   capabilities and no-new-privs. The bounding set is cut to the same five, so `NET_ADMIN` is gone
   for good and nothing in the container can change the table.

The command `serve` (the default) runs `node apps/api/bin/polvo.mjs migrate`, then
`node apps/api/dist/main.js`. Any other command runs after the same steps, as `polvo`.

`POLVO_WORKSPACE=container` in the app's environment is the marker that the firewall loaded. It
is an environment variable only; there is no marker file.

## Capabilities

Run it with `--cap-drop=ALL` and these six added; never `--privileged`, never `SYS_ADMIN`:

| Capability | Held by | Why |
| --- | --- | --- |
| `NET_ADMIN` | the entrypoint only | Load the `inet polvo` table. Dropped from every set before the app starts. |
| `SETUID`, `SETGID` | the app (ambient) | `setpriv` switches each harness child to its pool uid and gid. |
| `SETPCAP` | the app (ambient) | `setpriv --bounding-set=-all` empties a child's bounding set. |
| `KILL` | the app (ambient) | Stopping a run kills its process group, which is another uid. |
| `CHOWN` | the app (ambient) | The engine gives each space's HOME to its pool user; the entrypoint gives a new data volume to `polvo`. |

Also: `--security-opt no-new-privileges`, `--security-opt seccomp=deploy/workspace/seccomp.json`,
and an init process (`--init`, or `init: true` in compose) to reap orphaned harness children.

A `docker exec` shell is root with the container's six capabilities, `NET_ADMIN` included, as on
any host where you are root. It has no `DAC_OVERRIDE`, so it cannot read `polvo`'s files.

## The seccomp profile

`seccomp.json` is Podman's default profile (`containers/common`) with three changes, as tested in
spike S3 (`docs/research/workspace-container-spike-s3.md`, section 4.3):

- `clone` is allowed only without namespace flags (`(flags & 0x7E020000) == 0`);
- `clone3` returns `ENOSYS`, so the C library falls back to `clone`;
- `unshare` returns `EPERM`.

Why: Podman's default lets any process create user namespaces (`clone`, `clone3` and `unshare`
are allowed unconditionally). Docker's default allows namespace creation only with
`CAP_SYS_ADMIN`, which this container never has. Shipping one profile makes the result the same
on every runtime: no pool user can make a namespace, whichever engine runs the container.
Compared with Docker's default, these three rules refuse namespace creation even when
`CAP_SYS_ADMIN` is present. The rest of the allow list is Podman's and was not diffed line by line
against Docker's; syscalls it allows that Docker gates on a capability (`mount`, for example) are
still refused by the kernel without that capability. `setns` stays allowed, as in Podman's default (Docker's
allows it only with `CAP_SYS_ADMIN`); the kernel still refuses it without `CAP_SYS_ADMIN` over the
namespace to join, and no pool user can create one. The `clone` rule reads the flags from the
first argument, which is right on arm64 and amd64 (not on s390x).

## Health

`HEALTHCHECK` calls `GET /health` on `127.0.0.1:${POLVO_PORT:-4420}` inside the container: 200
with the database up, 503 without. Migrations run before the port opens, hence the 120 s start
period.
