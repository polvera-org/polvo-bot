# Sandcrab service for polvo (Linux, Docker)

The files to run [Sandcrab](https://github.com/polvera-org/sandcrab)'s `sandcrab server` as a root
systemd service next to polvo's container. This is phase 1 of
[the Sandcrab adoption plan](../../docs/plans/sandcrab-adoption.design.md#7-the-port-in-phases):
the service runs, polvo does not use it yet. Nothing here changes polvo's container, its compose
file or its data. What was measured on a live server is in
[docs/research/sandcrab-service.md](../../docs/research/sandcrab-service.md).

| File | Installed as | What it is |
| --- | --- | --- |
| `sandcrab-server.service` | `/etc/systemd/system/sandcrab-server.service` | Sandcrab's own unit, unchanged (`packaging/systemd/sandcrab-server.service` at Sandcrab `6d992dc`) |
| `polvo.conf` | `/etc/systemd/system/sandcrab-server.service.d/polvo.conf` | Drop-in: the read-write mount roots in `ReadWritePaths=` |
| `server.toml` | `/etc/sandcrab/server.toml` | The server's config: Docker, polvo's uid, polvo's pool ranges, the mount roots |
| `templates/polvo/sandcrab.toml` | `/etc/sandcrab/templates/polvo/sandcrab.toml` | The `polvo` template: an external image, 2 vCPU, 2048 MB |

What goes where on the server:

| Path | Owner, mode | What |
| --- | --- | --- |
| `/usr/local/bin/sandcrab` | root, 0755 | The host binary (has the `server` command) |
| `/usr/local/lib/sandcrab/crabd` | root, 0755 | The static musl agent Sandcrab injects into every sandbox |
| `/etc/sandcrab/` | root, 0755 | `server.toml` and `templates/polvo/sandcrab.toml` |
| `/var/lib/sandcrab/` | root, 0700 | State: template pins, run directories |
| `/run/sandcrab-server/` | root, 0755 (systemd) | The socket `server.sock`, `0660 root:sandcrab`; kept across restarts |
| `/srv/sandcrab-scratch/` | 60999:60999, 0711 | The one phase 1 mount root; polvo's uid makes folders in it |
| group `sandcrab` | system group | The socket's group |

## Before you start

- Linux x86_64 with rootful Docker (cgroup v2), daemon set as Sandcrab's `docs/hosting.md` asks.
  No KVM is needed: the backend is Docker.
- A `sandcrab` binary with the `server` command and a static `crabd`, both for x86_64 Linux. There
  is no Sandcrab release yet: build them from Sandcrab's source on a build host, not on the server
  (the build tree is close to 1 GB):

  ```sh
  cargo build --release --locked -p sandcrab-cli --bin sandcrab
  scripts/build-crabd.sh x86_64            # needs the x86_64-unknown-linux-musl target and musl-tools
  sha256sum target/release/sandcrab target/x86_64-unknown-linux-musl/release/crabd
  ```

  The host binary links against glibc: check `objdump -T sandcrab | grep -o 'GLIBC_[0-9.]*' |
  sort -Vu | tail -1` is not newer than the server's `ldd --version`.
- The image `polvo-isolation:base` on the server: the `base` stage of
  [deploy/workspace/Dockerfile](../workspace/Dockerfile), as `node scripts/test-isolation.mjs`
  builds it. The template names it by digest, so the install reads the digest from the server.

## Install

As root on the server, in a folder that holds the two binaries and the files of this folder:

```sh
install -m 0755 sandcrab /usr/local/bin/sandcrab
install -D -m 0755 crabd /usr/local/lib/sandcrab/crabd
getent group sandcrab >/dev/null || groupadd --system sandcrab
install -d -o 60999 -g 60999 -m 0711 /srv/sandcrab-scratch

install -d -m 0755 /etc/sandcrab /etc/sandcrab/templates /etc/sandcrab/templates/polvo
install -m 0644 server.toml /etc/sandcrab/server.toml
image=$(docker image inspect --format '{{index .RepoDigests 0}}' polvo-isolation:base)
sed "s|@IMAGE@|$image|" templates/polvo/sandcrab.toml > /etc/sandcrab/templates/polvo/sandcrab.toml
chmod 0644 /etc/sandcrab/templates/polvo/sandcrab.toml

install -m 0644 sandcrab-server.service /etc/systemd/system/sandcrab-server.service
install -D -m 0644 polvo.conf /etc/systemd/system/sandcrab-server.service.d/polvo.conf

# Pin the image for the service: records its local image ID under /var/lib/sandcrab.
install -d -m 0700 /var/lib/sandcrab
SANDCRAB_HOME=/var/lib/sandcrab sandcrab --templates-dir /etc/sandcrab/templates template pin polvo

# Check, then start.
SANDCRAB_HOME=/var/lib/sandcrab SANDCRAB_CRABD=/usr/local/lib/sandcrab/crabd \
  sandcrab doctor --server-config /etc/sandcrab/server.toml
systemctl daemon-reload
systemctl enable --now sandcrab-server
```

The doctor also runs its Firecracker and libkrun checks; on a server without KVM those print
warnings. Every `server:` line and `template:polvo` must say `ok`.

Check it:

```sh
systemctl status sandcrab-server
ls -l /run/sandcrab-server/       # server.sock, srw-rw---- root sandcrab
journalctl -u sandcrab-server     # "docker backend, listening on /run/sandcrab-server/server.sock"
```

The server listens on the Unix socket only: no TCP port, no firewall change.

`selftest_on_start` runs the `polvo` template's self-test at every start, as uid 60999. Its result
is in `server.capabilities` (`selftest.ok`), which a client reads; the journal at the default
level does not show it. A client that runs as 60999, with the socket's directory and the scratch
root mounted, can call the full self-test:

```sh
docker run --rm --user 60999:60999 --group-add "$(getent group sandcrab | cut -d: -f3)" \
  --network none -v /run/sandcrab-server:/run/sandcrab-server \
  -v /srv/sandcrab-scratch:/srv/sandcrab-scratch -v <folder with the SDK and a script>:/probe:ro \
  --entrypoint node "$image" /probe/<script>.mjs
```

where the script calls `connect({ socketPath: "/run/sandcrab-server/server.sock" })` and
`client.selftest("polvo")` from the SDK in [vendor/sandcrab-pilot](../../vendor/sandcrab-pilot).

## Who may do what

- **Connect:** uid 60999 only (`allow_uids`), and only through the socket's group (`0660
  root:sandcrab`). Root and every other uid get `UNAUTHORIZED` even when they reach the socket.
- **Sandbox user:** 60999 by default. polvo may name its pool users, and only those:
  60997 to 61255 and 62000 to 62063 (`allow_sandbox_uids`, `allow_sandbox_gids`; the numbers are
  in [deploy/workspace/Dockerfile](../workspace/Dockerfile)). Root, and any uid or gid outside the
  ranges, is refused with `POLICY_UNENFORCEABLE`.
- **Mounts:** only below a `[[mount_roots]]` entry, at the same absolute path. Phase 1 has one,
  `/srv/sandcrab-scratch`. A sandbox can leave a setuid file in a read-write mount, which the host
  would honour as that pool uid: those uids own nothing outside polvo's data.

## polvo's container as the client (not done yet)

polvo's container does not see the socket today. To call the server from inside it, its compose
service needs, when phase 2 changes the compose file anyway:

- the socket's **directory** bound at the same path: `/run/sandcrab-server:/run/sandcrab-server`
  (not the socket file: the server replaces it at every start);
- the `sandcrab` group's number on the host in `group_add` (it is a host number, so it is read
  at install, for example `getent group sandcrab | cut -d: -f3`);
- every folder it passes as a mount bound at the same host path (phase 2).

## Phase 2: polvo's data folders as mount roots

Once polvo's volumes are host folders at `/var/lib/polvo` and `/opt/polvo-harness`, uncomment the
roots at the end of `server.toml` (the data folders by name, never `/var/lib/polvo` itself; the
harness root read-only), switch `polvo.conf` to the phase 2 `ReadWritePaths=` line, check with the
doctor and restart. A restart ends every sandbox.

## Upgrade

A restart ends every sandbox, and nothing is kept across it (decision Q11: stop polvo's runs
first, or pick a time with none).

```sh
SANDCRAB_HOME=/var/lib/sandcrab SANDCRAB_CRABD=/usr/local/lib/sandcrab/crabd \
  sandcrab doctor --server-config /etc/sandcrab/server.toml      # with the new binary, first
install -m 0755 sandcrab /usr/local/bin/sandcrab
install -D -m 0755 crabd /usr/local/lib/sandcrab/crabd
systemctl restart sandcrab-server
```

After a config or drop-in change: `systemctl daemon-reload` (drop-in only), then
`systemctl restart sandcrab-server`.

A new `polvo-isolation:base` image: write the new digest into
`/etc/sandcrab/templates/polvo/sandcrab.toml` (the `sed` line above), raise its `version`, pin it
again (`template pin polvo`) and restart. Spawns of the old digest stop as soon as the old image
is removed from Docker.

## Uninstall (the way back)

Nothing of polvo depends on the service in phase 1, so removing it is safe at any time. A stop
destroys every sandbox it made.

```sh
systemctl disable --now sandcrab-server
rm /etc/systemd/system/sandcrab-server.service
rm -r /etc/systemd/system/sandcrab-server.service.d
systemctl daemon-reload
rm -r /etc/sandcrab /var/lib/sandcrab /run/sandcrab-server
rm /usr/local/bin/sandcrab
rm -r /usr/local/lib/sandcrab
rm -r /srv/sandcrab-scratch
groupdel sandcrab
docker ps -a --filter name=sandcrab-    # expect nothing
```

The image `polvo-isolation:base` is not the service's and stays.
