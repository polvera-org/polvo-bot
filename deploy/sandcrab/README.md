# Sandcrab service for polvo (Linux, Docker)

The files to run [Sandcrab](https://github.com/polvera-org/sandcrab)'s `sandcrab server`, from its
release 0.4.2, as a root systemd service next to polvo's container, in phases 1 and 2 of
[the Sandcrab adoption plan](../../docs/plans/sandcrab-adoption.design.md#7-the-port-in-phases).
Phase 1: the service runs with one scratch mount root, and polvo does not use it. Phase 2: polvo's
data is in host folders at the same path
([deploy/workspace, "Same path for Sandcrab"](../workspace/README.md#same-path-for-sandcrab)), and
the server may mount polvo's data folders. Phase 3: polvo uses it, with `POLVO_ISOLATION=sandcrab`
([Turning Sandcrab on](../workspace/README.md#turning-sandcrab-on)): each harness run starts in a
sandbox of its own. `server.toml` and `polvo.conf` here are the phase 2 form. What was measured on
a live server is in [docs/research/sandcrab-service.md](../../docs/research/sandcrab-service.md);
what a run's sandbox holds and does not wall off is in
[docs/security.md](../../docs/security.md#sandcrab-sandboxes-one-per-harness-run).

| File | Installed as | What it is |
| --- | --- | --- |
| `sandcrab-server.service` | `/etc/systemd/system/sandcrab-server.service` | Sandcrab's own unit, unchanged: `packaging/systemd/sandcrab-server.service` at the tag `v0.4.2` (the same file as at `v0.1.0`). The release archive does not carry it, so polvo ships this copy |
| `polvo.conf` | `/etc/systemd/system/sandcrab-server.service.d/polvo.conf` | polvo's drop-in: the read-write mount roots in `ReadWritePaths=` |
| `server.toml` | `/etc/sandcrab/server.toml` | polvo's config for the server: Docker, polvo's uid, polvo's pool ranges, the mount roots. Every key is one of Sandcrab 0.4.2's (all of them were already 0.1.0's) |
| `templates/polvo/sandcrab.toml` | `/etc/sandcrab/templates/polvo/sandcrab.toml` | The `polvo` template: an external image, 2 vCPU, 2048 MB (`POLVO_SANDBOX_MEMORY_MB` in `.env` changes it) |

What goes where on the server:

| Path | Owner, mode | What |
| --- | --- | --- |
| `/usr/local/bin/sandcrab` | root, 0755 | The host binary (has the `server` command) |
| `/usr/local/lib/sandcrab/crabd` | root, 0755 | The static musl agent Sandcrab injects into every sandbox |
| `/etc/sandcrab/` | root, 0755 | `server.toml` and `templates/polvo/sandcrab.toml` |
| `/var/lib/sandcrab/` | root, 0700 | State: template pins, run directories |
| `/run/sandcrab-server/` | root, 0755 (systemd) | The socket `server.sock`, `0660 root:60999` (polvo's gid); kept across restarts |
| `/srv/sandcrab-scratch/` | 60999:60999, 0711 | The first mount root, where the self-test writes; polvo's uid makes folders in it |
| `/var/lib/polvo/{repos,checkouts,scratch,memory,agent-home,harness-state,runs,untrusted,authority}` | polvo's (60999), made by polvo's entrypoint | Phase 2: read-write mount roots. Never `/var/lib/polvo` itself: it holds the database and the keys |
| `/opt/polvo-harness/` | polvo's | Phase 2: read-only mount root, the harness CLIs and, under `POLVO_ISOLATION=sandcrab`, the page toolchain in `polvo-site/<build id>/` (below) |

## The page toolchain in a sandbox

A sandbox is a container of `polvo-isolation:base`, which has node, npm, pnpm and git at the same
paths as polvo's own image but not the app, so not the site-kit agents build pages with. With
`POLVO_ISOLATION=sandcrab`, polvo copies the image's self-contained kit (`/opt/polvo/site-kit`) to
`/opt/polvo-harness/polvo-site/<build id>/` at start, and a run's `PATH` starts with
`/opt/polvo-harness/polvo-site/<build id>/bin`. The harness root is already a read-only mount root
and is mounted whole into every sandbox, so nothing changes on the server: no new mount root, no
change to `server.toml` or the template. Folders are 0755 and files 0644 or 0755, owned by polvo.
Only the current build is kept.

At start polvo also runs `polvo-site --help` in a sandbox, as the first uid of its agent pool. Its
result is a line under `Sandcrab:` in `polvo verify`; a failure makes `verify` exit 1 and names
what is missing. Details: [docs/pages.md](../../docs/pages.md#where-polvo-site-comes-from).

## Before you start

- Linux x86_64 with rootful Docker (cgroup v2), daemon set as Sandcrab's `docs/hosting.md` asks.
  No KVM is needed: the backend is Docker.
- glibc 2.39 or newer (Ubuntu 24.04, Debian 13 or later): the release's `sandcrab` is built on
  Ubuntu 24.04 and needs `GLIBC_2.39`. `getconf GNU_LIBC_VERSION` prints the server's.
- The `sandcrab` binary and the static `crabd` from Sandcrab's release 0.4.2, the archive
  `sandcrab-0.4.2-x86_64-unknown-linux-gnu.tar.gz`. Check it against the release's `SHA256SUMS`,
  unpack it, and check `crabd` against the `crabd.sha256` inside:

  ```sh
  base=https://github.com/polvera-org/sandcrab/releases/download/v0.4.2
  curl -fsSLO "$base/sandcrab-0.4.2-x86_64-unknown-linux-gnu.tar.gz" -O "$base/SHA256SUMS"
  sha256sum -c SHA256SUMS --ignore-missing
  tar -xzf sandcrab-0.4.2-x86_64-unknown-linux-gnu.tar.gz --no-same-owner
  cd sandcrab-0.4.2-x86_64-unknown-linux-gnu && sha256sum -c crabd.sha256
  ```

  polvo needs only `sandcrab` and `crabd` from it: not `sandcrab-agent` (or its `crabagent` link),
  `sandcrab-krun`, the `templates/` or the `scripts/`. The archive has no systemd unit; the one here
  is Sandcrab's own.
- The image `polvo-isolation:base` on the server: the `base` stage of
  [deploy/workspace/Dockerfile](../workspace/Dockerfile), as `node scripts/test-isolation.mjs`
  builds it. The template names it by digest, so the install reads the digest from the server.

## Install

**On a server install made by `install.sh`** (root on Linux, [docs/install.md](../../docs/install.md)),
do not follow this section: `sudo polvo sandbox on` runs the same steps itself, and asks
first when it is about to install Sandcrab (`--yes` answers). It downloads the archive its release pins (`SANDCRAB_VERSION`,
`SANDCRAB_ARCHIVE` and `SANDCRAB_SHA256`, stamped into the release's `install.sh` from
[sandcrab.pin](sandcrab.pin)) and installs it only when its sha256 matches, checks `crabd`
against the `crabd.sha256` inside, writes this folder's files as the release shipped them
(`/opt/polvo/sandcrab/`), pulls the template image `ghcr.io/polvera-org/polvo-isolation` by the
digest the release pins (not a local `polvo-isolation:base`), writes it into the template and
pins it, runs the doctor and requires the lines below to say `ok`, starts the service, waits for
its socket, then switches polvo to `sandcrab`, restarts it and checks that `polvo verify` passes
with `Sandcrab: reachable, self-test passed`. Any failure leaves `POLVO_ISOLATION` and
`polvo.env` as they were, and stops polvo when it had been switched (a server install has no other
mode). It records what it installed in `/opt/polvo/.env` (`POLVO_SANDCRAB_*`,
`POLVO_SANDBOX_*`), and never touches a Sandcrab it did not install. `sudo polvo sandbox status`
says where it stands. What follows is the same by hand, for a stack you run yourself.

`server.toml` and `polvo.conf` are the phase 2 form: the unit does not start while a path of
`ReadWritePaths=` is missing (status `226/NAMESPACE`), and polvo's folders exist only once polvo
runs on host folders at the same path. On a server where polvo still runs on volumes, install the
phase 1 form: in `server.toml` keep only the first `[[mount_roots]]` (`/srv/sandcrab-scratch`),
and in `polvo.conf` only the first path of `ReadWritePaths=`. Then [Phase 2](#phase-2-polvos-data-folders-as-mount-roots)
after the move.

As root on the server, in a folder that holds the two binaries and the files of this folder:

```sh
install -m 0755 sandcrab /usr/local/bin/sandcrab
install -D -m 0755 crabd /usr/local/lib/sandcrab/crabd
install -d -o 60999 -g 60999 -m 0711 /srv/sandcrab-scratch

install -d -m 0755 /etc/sandcrab /etc/sandcrab/templates /etc/sandcrab/templates/polvo
install -m 0644 server.toml /etc/sandcrab/server.toml
image=$(docker image inspect --format '{{index .RepoDigests 0}}' polvo-isolation:base)
sed "s|@IMAGE@|$image|" templates/polvo/sandcrab.toml > /etc/sandcrab/templates/polvo/sandcrab.toml
chmod 0644 /etc/sandcrab/templates/polvo/sandcrab.toml

install -m 0644 sandcrab-server.service /etc/systemd/system/sandcrab-server.service
install -D -m 0644 polvo.conf /etc/systemd/system/sandcrab-server.service.d/polvo.conf

# Pin the image for the service: records its local image ID under /var/lib/sandcrab.
# SANDCRAB_HOME, not --state-dir: the pin store follows SANDCRAB_HOME only, as the unit sets it.
install -d -m 0700 /var/lib/sandcrab
SANDCRAB_HOME=/var/lib/sandcrab sandcrab --templates-dir /etc/sandcrab/templates template pin polvo

# Check, then start.
SANDCRAB_HOME=/var/lib/sandcrab SANDCRAB_CRABD=/usr/local/lib/sandcrab/crabd \
  sandcrab doctor --server-config /etc/sandcrab/server.toml
systemctl daemon-reload
systemctl enable --now sandcrab-server
```

The doctor exits 1 when a line says `FAIL`, else 0 (`--json` gives `{"ok": …, "checks": [{"name",
"status", "detail"}]}`). It also runs its Firecracker and libkrun checks; on a server without KVM
those print `warn` or `info`, which do not fail it. These lines must say `ok`: `crabd`, `docker`,
`template:polvo`, `server:config`, `server:allow_uids`, each `server:mount_root:<path>`,
`server:backend` and `server:template:polvo`. Exit 0 alone is not enough: a template that is
present but not pinned is a `warn`, and the server would refuse every spawn from it.
`server:socket_dir` says `info` before the service has ever started (the directory does not exist
yet), and `ok` after.

Check it:

```sh
systemctl status sandcrab-server
ls -l /run/sandcrab-server/       # server.sock, srw-rw---- root 60999 (or the name of a host group with that gid)
journalctl -u sandcrab-server     # "docker backend, listening on /run/sandcrab-server/server.sock"
```

The server listens on the Unix socket only: no TCP port, no firewall change.

`selftest_on_start` runs the `polvo` template's self-test at every start, as uid 60999. Its result
is in `server.capabilities` (`selftest.ok`), which a client reads; the journal at the default
level does not show it. A client that runs as 60999, with the socket's directory and the scratch
root mounted, can call the full self-test:

```sh
docker run --rm --user 60999:60999 \
  --network none -v /run/sandcrab-server:/run/sandcrab-server \
  -v /srv/sandcrab-scratch:/srv/sandcrab-scratch -v <folder with the SDK and a script>:/probe:ro \
  --entrypoint node "$image" /probe/<script>.mjs
```

where the script calls `connect({ socketPath: "/run/sandcrab-server/server.sock" })` and
`client.selftest("polvo")` from the SDK in [vendor/sandcrab-pilot](../../vendor/sandcrab-pilot).

## Who may do what

- **Connect:** uid 60999 only (`allow_uids`), and only through the socket's group (`0660
  root:60999`, polvo's own gid). Root and every other uid get `UNAUTHORIZED` even when they
  reach the socket.
- **Sandbox user:** 60999 by default. polvo may name its pool users, and only those:
  60997 to 61255 and 62000 to 62063 (`allow_sandbox_uids`, `allow_sandbox_gids`; the numbers are
  in [deploy/workspace/Dockerfile](../workspace/Dockerfile)). Root, and any uid or gid outside the
  ranges, is refused with `POLICY_UNENFORCEABLE`.
- **Mounts:** only below a `[[mount_roots]]` entry, at the same absolute path. Phase 1 has one,
  `/srv/sandcrab-scratch`; phase 2 adds polvo's data folders by name and the harness root
  read-only. A sandbox can leave a setuid file in a read-write mount, which the host
  would honour as that pool uid: those uids own nothing outside polvo's data.

Tried on a live server with polvo as the client (2026-11-27): the server refused a mount outside
its mount roots, a symlink that leaves them, read-write on a read-only root, root as the sandbox
user, and a uid that is neither the client's own nor in the ranges. Its journal does not record a
run's environment (which carries the run's proxy tokens). The server has no egress allowlist:
a sandbox's network is off, and polvo's egress proxy, reached through a forward, decides the
hosts.

## polvo's container as the client

[`deploy/workspace/compose.sandcrab.yaml`](../workspace/compose.sandcrab.yaml) gives polvo's
container what it needs to call the server:

- the socket's **directory** bound at the same path, read-only: `/run/sandcrab-server` (not the
  socket file: the server replaces it at every start; the unit keeps the directory with
  `RuntimeDirectoryPreserve=yes`). Docker makes the directory when polvo starts first;
- no extra group: the socket's group is polvo's own gid (60999), the main group of the container;
- polvo's data and harness folders at the same host path (`/var/lib/polvo`, `/opt/polvo-harness`);
- `POLVO_ISOLATION` from the stack's `.env`: `sandcrab` (the default). An install made by
  `install.sh` starts once on the internal `users` value, which makes the data folders, then
  switches.

Removing `/run/sandcrab-server` (the uninstall below) while polvo runs leaves polvo's container
holding the removed directory: recreate it (`docker compose up -d --force-recreate`) after the
server is back.

## Phase 2: polvo's data folders as mount roots

Once polvo runs on host folders at `/var/lib/polvo` and `/opt/polvo-harness` and has started once
on them (its entrypoint makes the data folders), install this folder's `server.toml` and
`polvo.conf`. A restart ends every sandbox; before the switch polvo has none.

```sh
ls -d /var/lib/polvo/{repos,checkouts,scratch,memory,agent-home,harness-state,runs,untrusted,authority} /opt/polvo-harness
install -m 0644 server.toml /etc/sandcrab/server.toml
install -m 0644 polvo.conf /etc/systemd/system/sandcrab-server.service.d/polvo.conf
SANDCRAB_HOME=/var/lib/sandcrab SANDCRAB_CRABD=/usr/local/lib/sandcrab/crabd \
  sandcrab doctor --server-config /etc/sandcrab/server.toml
systemctl daemon-reload
systemctl restart sandcrab-server
systemctl status sandcrab-server
```

When polvo goes back to volumes, put the phase 1 form back too (see [Install](#install)),
`daemon-reload`, restart: the folders stay on the host, but they are no longer polvo's live data,
and a missing one would stop the unit from starting.

## Upgrade

**On a server install made by `install.sh`**, `sudo polvo upgrade` does this: after the new
polvo image is pulled, it stops polvo and brings Sandcrab and the template to the new release's
pins (a new archive only when the pinned sha256 changed, never an older Sandcrab than the one
installed; a new template digest written under a raised `version` and pinned), then starts polvo
and checks it. `sudo polvo rollback` pins the previous template again and keeps the Sandcrab
binary. `sudo polvo sandbox repin` does the same step on its own. When the step fails during an
upgrade, the upgrade goes back to the previous version (exit 12); during a rollback or a repin,
polvo is stopped with the reason: `sudo polvo sandbox on` once the cause is fixed. By hand:

A restart ends every sandbox, and nothing is kept across it (decision Q11: stop polvo's runs
first, or pick a time with none). Under `sandcrab` each run in flight ends within about a second
with one error ("… was lost: its sandbox went away …"); polvo reconnects by itself, and the next
run works. polvo reads the template's self-test when it starts, not before each run: after an
upgrade, check `polvo verify` (its `Sandcrab:` line), or restart polvo.

```sh
SANDCRAB_HOME=/var/lib/sandcrab SANDCRAB_CRABD=/usr/local/lib/sandcrab/crabd \
  sandcrab doctor --server-config /etc/sandcrab/server.toml      # with the new binary, first
install -m 0755 sandcrab /usr/local/bin/sandcrab
install -D -m 0755 crabd /usr/local/lib/sandcrab/crabd
systemctl restart sandcrab-server
```

After a config or drop-in change: `systemctl daemon-reload` (drop-in only), then
`systemctl restart sandcrab-server`.

**A server built from source before 0.1.0** (Sandcrab `6d992dc` or later) keeps working with this
polvo: the same server API (1.0), the same `server.toml` keys and the same unit. Nothing has to
change. Moving it to the 0.1.0 archive is the binary swap above; `server.toml`, the drop-in, the
unit, the template and its pin stay as they are. What 0.1.0 adds on the server side: an
`unrestricted` sandbox gets a short-lived `sandcrab-<id>-netguard` container that makes
link-local addresses (`169.254.0.0/16`) unreachable. A sandbox polvo makes is `unrestricted` only
when its run has no egress proxy in its env (`launchNetworkOf` in `packages/kernel`); a run's
sandbox has network `disabled` and loopback forwards
([docs/security.md, "Network"](../../docs/security.md#sandcrab-sandboxes-one-per-harness-run)).

A new `polvo-isolation:base` image: write the new digest into
`/etc/sandcrab/templates/polvo/sandcrab.toml` (the `sed` line above), raise its `version`, pin it
again (`template pin polvo`) and restart. Spawns of the old digest stop as soon as the old image
is removed from Docker.

## Uninstall (the way back)

On a server install made by `install.sh` the sandbox is the only mode: `sudo polvo sandbox off`
is refused, and `sudo polvo uninstall` removes polvo's stack first, then the service and all of
the files below, only when polvo installed them. By hand:

Under `POLVO_ISOLATION=sandcrab` polvo's API does not start without the server: stop polvo
first. A stop destroys every sandbox it made. With `compose.sandcrab.yaml`, polvo's
container holds `/run/sandcrab-server` (above).

```sh
systemctl disable --now sandcrab-server
rm /etc/systemd/system/sandcrab-server.service
rm -r /etc/systemd/system/sandcrab-server.service.d
systemctl daemon-reload
rm -r /etc/sandcrab /var/lib/sandcrab /run/sandcrab-server
rm /usr/local/bin/sandcrab
rm -r /usr/local/lib/sandcrab
rm -r /srv/sandcrab-scratch
docker ps -a --filter name=sandcrab-    # expect nothing
```

The image `polvo-isolation:base` is not the service's and stays.

## More than one Polvo on one server

Each Polvo stack that uses the same Sandcrab server must set its own `POLVO_SANDCRAB_OWNER`. At
start Polvo removes the sandboxes left under its owner label, so two stacks with the same label
would remove each other's.
