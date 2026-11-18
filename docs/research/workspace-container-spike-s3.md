# Spike S3: which container runtime the installer uses, installs, or refuses

Run on 18 November 2026 for flow `workspace-container`, step s3. Answers risk R2 and owner
decision D4 of `docs/plans/workspace-container.design.md` (sections 3.3, 8.1, 13).

**Scope.** On the Mac, Colima and Podman were installed, started, tested with the S1 checks and
removed while Docker Desktop kept running. The Linux half (get.docker.com, distro packages,
rootless Docker, Podman on Linux) **was not run**: the homelab was unreachable. That half comes
from Docker's install script source and documentation, plus what the Podman machine (a Fedora VM)
showed. Section 8 lists what was run and what was only read.

**Machine.** macOS 26.2 on arm64, Homebrew 7.0.11, Docker Desktop 4.55.0 (engine 29, kernel
`6.12.54-linuxkit`). The current context was `desktop-linux` (socket
`~/.docker/run/docker.sock`) and `/var/run/docker.sock` was a symlink to that socket. Another
agent (S6) was using Docker Desktop at the same time.

## Verdict

1. **Colima passes S1 completely.** Results match Docker Desktop line for line, including the
   refusal of `unshare` for pool users.
2. **Podman passes S1 except for one thing, in both rootful and rootless mode: a pool user can
   create user namespaces** (`unshare -U` and `unshare -Urn` succeed). Podman's default seccomp
   profile allows `unshare` and `clone` for everyone, where Docker's profile does not. The
   firewall survived the attempt, so this is not a way around the egress filter. It does give
   back the kernel attack surface that `RestrictNamespaces=yes` used to remove. A seccomp profile
   that blocks namespace creation the way Docker's does fixes it (tested, section 4.3).
3. **Coexistence with Docker Desktop is safe only if three Colima defaults are turned off or
   avoided.** By default `colima start` switches the user's current Docker context,
   `colima stop` then deletes the `currentContext` key, and Colima edits `~/.ssh/config`. With
   `--activate=false`, `~/.docker/config.json` stayed byte-identical. Podman changed nothing in
   Docker's state.
4. **Recommendation.** Never install a second runtime next to a working one. On a Mac with no
   runtime and with Homebrew, install Colima in a dedicated profile with activation off. On
   Linux, use rootful Docker Engine from Docker's repository. Every runtime has to pass a
   behaviour probe before Polvo starts on it (section 6).

## 1. Comparison (question A: Mac, no runtime installed)

| | Docker Desktop | Colima (Lima + docker CLI) | Podman (podman machine) | OrbStack | Rancher Desktop |
| --- | --- | --- | --- | --- | --- |
| Licence and cost | Docker Subscription Service Agreement. Free for personal use, education, non-commercial open source and **small businesses (fewer than 250 employees AND less than $10M revenue)**. Larger companies and government need Pro, Team or Business. | MIT / Apache-2.0, free | Apache-2.0, free | Free for personal use only; commercial use $8 per user per month | Apache-2.0, free |
| Unattended install from a script, no GUI, no admin password | **No.** Licence acceptance happens in the GUI on first run. The command-line install (`install --accept-license --user=…`) needs `sudo` (Docker docs). | **Yes.** `brew install colima` and `colima start` asked for no password (observed). Needs Homebrew. The docker CLI comes from Homebrew too (`docker`, `docker-compose`). | **Yes** for `brew install podman`, `machine init` and `machine start` (observed). Only `podman-mac-helper` (the `/var/run/docker.sock` claim) needs `sudo`, and Polvo does not need it. | GUI app (cask) | GUI app (cask) |
| Disk (observed) | (already installed here) | colima 10 MB + lima 108 MB, a 317 MB image cache, a VM disk of 1.4 GB in use for an 8 GiB sparse disk after the test image | podman 94 MB + molten-vk 83 MB + krunkit, libkrun and libkrunfw about 37 MB; `~/.local/share/containers` 3.1 GB | not measured | not measured |
| Memory (observed, idle) | VZ process about 1.5 GB RSS on this machine | 2 GiB VM; VZ process about 450 MB RSS | 2 GiB VM; krunkit about 300 MB RSS | not measured | not measured |
| Start on login | App setting | `brew services start colima` covers the default profile only. A named profile needs its own LaunchAgent running `colima start <profile> --foreground` (not tested). | Needs the Podman Desktop cask, or a LaunchAgent (Homebrew caveat) | App setting | App setting |
| File sharing | VirtioFS. Ownership is only a label (S1). | VirtioFS, `$HOME` by default. Bind-mount ownership is not enforced (section 4.2). | VirtioFS, `/Users` by default. Bind-mount ownership is not enforced (section 4.2). | n/a | n/a |
| `docker compose` | Bundled plugin | Needs `brew install docker-compose` and a plugin path. Desktop's plugin worked when addressed with `--context` (observed). | Docker's compose plugin worked against the Podman API (observed). `podman-compose` was not installed. | Bundled | Bundled (moby mode) |
| arm64 | Yes | Yes, `vz` by default | Yes, `libkrun` by default | Yes | Yes |
| S1 requirements | Pass (S1) | **Pass**, all items (section 4) | **Pass except userns creation**; passes with an explicit seccomp profile (section 4.3) | Not tested | Not tested |

The kernels the containers ran on: Colima, Ubuntu 24.04 with kernel 6.8.0. Podman machine,
Fedora 44 with kernel 7.2.11. Both are stock distribution kernels.

## 2. Observed before and after state (question B: coexistence)

Recorded at every step (state files in the scratch directory, section 9): `docker context ls`,
`docker context show`, the sha256 and the key names of `~/.docker/config.json`,
`~/.docker` and its `contexts`, `cli-plugins` and `buildx` folders,
`ls -l /var/run/docker.sock`, `which -a docker`, `docker compose version`,
`docker buildx version`, `DOCKER_HOST`/`DOCKER_CONTEXT`, the shell rc files,
`~/Library/LaunchAgents`, the Homebrew formula list and `df`. A sha256 of `~/.ssh/config` was
added after Colima's edit to it was found.

**Baseline:** contexts `default` (`unix:///var/run/docker.sock`) and `desktop-linux *`.
`config.json` sha256 `d7282b78…bdd51`, keys `auths`, `credsStore: desktop` and
`currentContext: desktop-linux`. `/var/run/docker.sock` was a symlink to
`~/.docker/run/docker.sock`. `docker` resolved to `/usr/local/bin/docker`, which links to
Docker.app. Compose v2.40.3-desktop.1, buildx v0.30.1-desktop.1. `DOCKER_HOST` was unset.

### 2.1 Colima 0.10.3 (lima 2.3.0)

To see what `colima start` does with its defaults without switching the context of the agent
sharing Docker Desktop, the first starts ran with `DOCKER_CONFIG` pointing at a scratch copy of
the context store (no credentials copied).

| Step | Docker state that changed |
| --- | --- |
| `brew install colima` (pulled `lima`) | Nothing. Only the Homebrew formula list (+colima, +lima). |
| `colima start polvo-spike --cpu 2 --memory 2 --disk 8 --root-disk 8`, default `--activate=true`, scratch config | **Created context `colima-polvo-spike` and made it current** ("Current context is now …"). **Added `"credsStore": "osxkeychain"` and `"auths": {}`** because the scratch file had no `credsStore`. With `credsStore: desktop` present, it left that alone. |
| the same start, **real home** | **Prepended `Include ~/.colima/ssh_config` and a blank line to `~/.ssh/config`**. This happens whatever `DOCKER_CONFIG` is (config key `sshConfig: true` by default). Found after the fact; the file was restored exactly (42 bytes, first two lines removed). |
| `colima stop` while its context was current | **Deleted its context and removed the `currentContext` key**, so the CLI falls back to `default` (`/var/run/docker.sock`). On this Mac that symlink leads to Docker Desktop, so the CLI still worked by luck. Docker Desktop 4.89+ does not create `/var/run/docker.sock` without granted privileges (Docker docs), so on a newer default install the user's `docker` would stop working until `docker context use desktop-linux`. |
| `colima start --activate=false`, scratch config, then `colima stop` | `config.json` **byte-identical** (sha1 the same before start, after start and after stop). The context entry was added on start and removed on stop. |
| `colima start polvo-spike --activate=false`, **real** `~/.docker` | `config.json` sha256 unchanged, current context `desktop-linux`. Only a new folder under `~/.docker/contexts/meta` (context `colima-polvo-spike`). `/var/run/docker.sock`, `which docker`, the plugins, compose and buildx versions and `DOCKER_HOST`: unchanged. |
| Running the S1 checks through `DOCKER_HOST=unix://~/.colima/polvo-spike/docker.sock` | `~/.docker/buildx/activity/default` (timestamp) rewritten, and one build record written under `~/.docker/buildx/refs/default/` (removed afterwards). The buildx plugin keys its metadata by endpoint name, and `DOCKER_HOST` counts as `default`. No effect on Docker Desktop. The installer only pulls images and never builds, so this does not apply to it. |
| `docker --context colima-polvo-spike compose up -d --wait` / `down` | Worked with Desktop's CLI and compose plugin. The global context stayed `desktop-linux`, and Docker Desktop's container list was unchanged. |
| `colima stop`, `colima delete --force --data`, `brew uninstall colima lima`, `brew cleanup colima lima`, `rm -rf ~/.colima ~/Library/Caches/colima` | Back to baseline (section 7). |

Avoidable: the context switch (`--activate=false`, or `autoActivate: false` in the profile's
`colima.yaml`), and the `~/.ssh/config` edit (`sshConfig: false` in the profile's `colima.yaml`;
**not tested** whether setting it before the first start is honoured). The context entry
`colima-<profile>` is always created and is harmless. Not avoidable with a Homebrew
`docker` formula: on this PATH `/opt/homebrew/bin` comes before `/usr/local/bin`, so
`brew install docker` would **shadow Docker Desktop's CLI** (read from PATH order and the formula;
not installed for that reason). Using a private `DOCKER_CONFIG` to keep Colima completely away
from `~/.docker` was tested and rejected: with it, the CLI cannot find Desktop's plugins
(`docker: unknown command: docker compose`), because they are symlinks in
`~/.docker/cli-plugins` and no system plugin folder exists.

### 2.2 Podman 6.2.0 (krunkit 1.3.2, libkrun)

| Step | Docker state that changed |
| --- | --- |
| `brew install podman` (+krunkit, libkrun, libkrunfw, libepoxy, molten-vk) | Nothing. `podman` is in `/opt/homebrew/bin`. No `docker` shim is installed on macOS. |
| `podman machine init polvo-spike --cpus 2 --memory 2048 --disk-size 10` | Nothing in Docker's state. Created `~/.config/containers` and `~/.local/share/containers`, plus two Podman connections (`polvo-spike` rootless as the default, `polvo-spike-root`). |
| `podman machine start` (rootless) | Nothing in Docker's state. The API socket is at `$TMPDIR/podman/polvo-spike-api.sock`. It printed that `/var/run/docker.sock` would need `sudo podman-mac-helper install` (not run). No Docker context was created. |
| `podman machine set --rootful`, then start | Nothing in Docker's state. Only Podman's own default connection moved to `polvo-spike-root`. |
| `machine stop`, `machine rm -f`, `machine reset -f`, `brew uninstall` of the six formulae, `brew cleanup` of the same, `rm -rf ~/.local/share/containers ~/.config/containers $TMPDIR/podman` | Back to baseline. |

From the docs, not run: `podman-mac-helper install` (sudo) repoints `/var/run/docker.sock` to
Podman, and Podman Desktop's "Docker compatibility" setting changes the Docker context and that
symlink. Both would take the `default` context away from Docker Desktop. The installer must never
run either.

### 2.3 How the installer addresses a runtime without touching global state

- Never run `docker context use`. Never set `DOCKER_HOST` in a shell rc file. Never run
  `podman-mac-helper` or Podman Desktop's compatibility switch. Never install the Homebrew
  `docker` formula when a `docker` is already on PATH.
- Record the endpoint once in `~/.polvo/.env`, as `POLVO_DOCKER_CONTEXT=<name>` when a context
  exists or `POLVO_DOCKER_HOST=unix://…` otherwise. The `polvo` wrapper passes it on every call
  (`docker --context "$X" compose …`, or `DOCKER_HOST=… docker compose …` scoped to that one
  process). Both were observed to work with the global context left on `desktop-linux`.
- For a Colima the installer creates itself: profile `polvo`, `--activate=false`, `sshConfig:
  false`, endpoint `unix://$HOME/.colima/polvo/docker.sock`.

## 3. Linux (question C), read only, not run

### 3.1 What get.docker.com does

From the script source (`docker/docker-install` `install.sh`, read in full on 18 November 2026):

- Runs as root through `sudo -E sh -c` (or `su -c`). Supports `--dry-run`, `--version`,
  `--channel`, `--mirror`, `--setup-repo` (adds the repository only) and `--no-autostart`.
- **Repositories:** apt writes `/etc/apt/keyrings/docker.asc` and
  `/etc/apt/sources.list.d/docker.list`. dnf/yum add `docker-ce.repo` through `config-manager`
  (dnf5: `addrepo --overwrite`).
- **Packages:** `docker-ce docker-ce-cli containerd.io docker-compose-plugin
  docker-ce-rootless-extras docker-buildx-plugin`, plus `docker-model-plugin` on recent versions,
  installed with `-y`.
- **Service:** `systemctl enable --now docker.service` unless `--no-autostart`.
- **Group membership: none.** It never runs `usermod`. It prints the rootless setup hint and the
  "access to the remote API is equivalent to root" warning.
- **When `docker` already exists:** it prints a warning, sleeps **20 seconds**, then carries on,
  and "resets any custom changes in the deb and rpm repo configuration files". There is no check
  for Podman, `podman-docker` or snap Docker. Conflicts are left to apt or dnf with `-y`. Docker's
  Ubuntu page lists `docker.io`, `docker-compose`, `docker-compose-v2`, `docker-doc`,
  `podman-docker`, `containerd` and `runc` as conflicting packages to remove first.
- **macOS:** exits with "Unsupported operating system 'macOS'".
- **Re-running:** safe when it put Docker there itself; that is its upgrade path. On any other
  existing Docker it can replace packages. So the installer must not run it when any runtime is
  detected.

### 3.2 Per option, whether the S1 requirements hold

| Option | NET_ADMIN and nftables in the container's netns | Pool uids 61001+ | chown on a named volume | Published port's source address seen by the API | Verdict |
| --- | --- | --- | --- | --- | --- |
| Docker Engine, rootful (get.docker.com or Docker's repo) | Yes; same mechanism as Desktop and Colima | Real uids, no remap | Real | Bridge gateway (172.17.0.1 seen on Colima, the same engine) | Default |
| Distro packages (`docker.io`, `moby-engine`) | Same engine, so the same | Same | Same | Same | Use if Compose v2 is at least 2.17. Ubuntu packages it as `docker-compose-v2`; older Debian ships older versions. |
| Rootless Docker (`dockerd-rootless-setuptool.sh`) | Expected to work: the netns belongs to the user namespace, and `--cap-add` caps "apply only to resources governed by the container's user namespace" (Docker docs), which includes that netns. Evidence: rootless Podman in the Fedora VM loaded the same table and enforced `meta skuid` (section 4). Docker's seccomp profile still blocks namespace creation. | Need to sit inside the user's subuid range. The usual `/etc/subuid` entry is 65536 ids, which covers container uids 0–65535, so 61001–62099 fit. A smaller entry makes `setpriv` fail. | Works inside the userns (observed with rootless Podman). On the host, files show owner subuid base + uid. | **Not the client's address** by default (port driver; docs). Rootless Podman showed the **container's own IP** (10.88.0.6). | Use with warning. It cannot host the homelab's in-place migration (design 5.3). Memory and pids limits need cgroup v2 delegation, and the cpu controller often is not delegated. |
| Podman rootful (Linux) | Worked in the Fedora VM (section 4) | Real | Real | 192.168.127.1 in the VM (gvproxy). On Linux it would be the netavark gateway (not run). | Use with warning **only with Polvo's seccomp profile** (4.3), plus Compose v2 against `podman.socket` |
| Podman rootless (Linux) | Worked in the Fedora VM (rootless, subuid `core:100000:1000000`) | As for rootless Docker | Worked | Container's own IP | Same as rootful Podman, plus the rootless caveats |
| Snap Docker | Not checked. The engine is confined by AppArmor, its data root is under `/var/snap/docker`, and it shares `/var/run/docker.sock` with any deb install (from general knowledge, not verified). | Real | Probably real | Gateway | Use only if the probe passes, with a warning. Never run get.docker.com next to it. |

What breaks under rootless, precisely:

1. Namespace creation for pool users: Podman's default seccomp profile allows it (observed),
   Docker's blocks it.
2. A subuid range smaller than 62100 ids.
3. Source addresses on published ports: see section 5, which applies to every runtime.
4. Resource limits that are silently not applied.
5. Host-side ownership of bind mounts.

## 4. The S1 checks on Colima and Podman (run)

Same image as S1 (`debian:bookworm-slim` plus nftables, libcap2-bin, netcat-openbsd, procps
and iptables, with users 5000/61001/61002/62001/7000), the S1 scripts copied into the image, the
same `docker run` cap set, and the same two runs: with `no-new-privileges` (S1 `entrypoint.sh`),
and without it using the design's literal `--bounding-set=-net_admin` (`entrypoint2.sh` plus
the detail script). Each runtime was addressed only through `DOCKER_HOST` (Podman builds used
`DOCKER_BUILDKIT=0`). Logs: `run-colima.log`, `run-podman-rootless.log` and
`run-podman-rootful.log`.

| # | Check | Colima (Ubuntu 24.04, 6.8) | Podman rootless (Fedora 44, 7.2) | Podman rootful |
| --- | --- | --- | --- | --- |
| 1 | `nft -c`, `nft -f`, `list table` with the six caps; `protected_hardlinks=1` | Pass | Pass | Pass |
| 2 | `meta skuid` per uid: pool to 4421/5442 allowed; to 5000, 1.1.1.1:443 and UDP 53 refused; untrusted to 4422 only; 7000 and polvo free; ephemeral self-loopback | Pass. Refusals are `No route to host` after about 1 s, as on Desktop. | Pass | Pass |
| 3 | polvo `Cap* = 0x1e1`, `NET_ADMIN` gone from the bounding set; pool child has all sets 0 and `NoNewPrivs 1`; control without the clearing flags keeps `0x1e1` | Pass | Pass | Pass |
| 4 | Tamper: nft/iptables as polvo and pool, setpriv/capsh regain, `unshare -n` | All refused; table intact | All refused; table intact | All refused; table intact |
| 4b | Pool `unshare -U` and `unshare -Urn` | **Refused** | **Succeed** | **Succeed** |
| 5 | Named volume: chmod-before-chown, polvo chowns to 61001, 61002 denied | Pass. S1's old chown-then-chmod order fails here too, as S1 found. | Pass | Pass |
| 5b | Bind mount from macOS | Ownership not enforced: 61002 read and appended to 61001's `0600` file, and the owners shown changed between reads | Ownership not enforced; owners show as 5000 | Ownership not enforced |
| 6 | `no-new-privileges` breaks nothing | Pass | Pass | Pass |
| 7 | `/proc` visible, environ denied, `hidepid` impossible | As S1 | As S1 | As S1 |
| P | `-p 127.0.0.1:14420:4420`: Mac loopback connects, Mac LAN IP refused | Pass. Listener is `ssh` on 127.0.0.1. Peer seen in the container: 172.17.0.1 | Pass. Listener is `gvproxy` on 127.0.0.1. Peer: the container's own IP 10.88.0.6 | Pass. Peer: 192.168.127.1 |
| C | `docker compose up -d --wait` / `down` against the runtime | Pass (`--context`) | (not run rootless) | Pass (`DOCKER_HOST`, Desktop's compose v2.40.3) |

`docker info` on each: Colima `Name=colima-polvo-spike`, `OperatingSystem=Ubuntu 24.04.4 LTS`,
`SecurityOptions=[apparmor seccomp(builtin) cgroupns]`, cgroup v2/cgroupfs. Podman rootless
`Name=localhost.localdomain`, `OperatingSystem=fedora`, `ServerVersion=6.2.0`,
`SecurityOptions=[seccomp(default) rootless selinux]`, cgroup v2/systemd. Podman rootful: the
same without `name=rootless`. `docker version` reports the server platform as
`linux/arm64/fedora-44` for Podman and `Docker Desktop 4.55.0 (213807)` for Desktop.

### 4.1 Harness note

In the scripted runs the published-port container had exited before `docker exec` could read
its peer log. The peer addresses above come from manual reruns of the same container, which
stayed up. This was not investigated further. It did not affect the connect and refuse results,
which were measured before the exec.

### 4.2 Bind mounts

S1's conclusion holds on all three Mac runtimes: a macOS folder mounted into the container gives
no isolation between pool uids. Named volumes are required on the Mac whatever the runtime.

### 4.3 The Podman seccomp gap and its fix (tested)

Podman's `/usr/share/containers/seccomp.json` has an unconditional
`SCMP_ACT_ALLOW [clone, clone3, setns, unshare]`. Docker's profile allows `clone` only without
namespace flags, returns ENOSYS for `clone3`, and allows `unshare` only with `CAP_SYS_ADMIN`.

A copy of Podman's profile was changed in three places:
- `clone` allowed only when `(flags & 0x7E020000) == 0`;
- `clone3` returns ENOSYS (38);
- `unshare` returns EPERM.

It was passed with `--security-opt seccomp=<file>` through the Docker API to rootful Podman.
Results:
- the table loaded;
- pool `unshare -U`, `unshare -Urn` and `unshare -n` were all refused;
- pool `fork` and `wait` worked;
- pool egress was still refused and root egress allowed.

Shipping one profile in the install directory and setting `security_opt: [seccomp=…]` in
`compose.yaml` on every runtime would make this independent of the runtime's default. Docker's
own default profile should do the same job, but it was not tested on Podman.

## 5. Something found outside S3's scope (for Nova)

`apps/api/src/app.ts:101` sets `trustProxy: "127.0.0.1"`. In a container, a connection through
a published port never comes from 127.0.0.1. It comes from 172.17.0.1, 192.168.127.1 or the
container's own IP, depending on the runtime (section 4, check P). So behind the homelab's Caddy,
`X-Forwarded-For` would be ignored. `req.ip` would become the gateway for every client, which
collapses the per-IP limiter in `routes/account.ts:42` and the `CLIENT_IP_HEADER` in `auth.ts`.
This belongs to the design (topology and section 3), not to the installer.

## 6. Detection (question D)

Probes, in order. All read-only. None changes a context.

1. **Endpoint.** `DOCKER_HOST` if set; otherwise
   `docker context inspect --format '{{.Endpoints.docker.Host}}'` for the current context. If
   `docker` is missing but `podman` exists: `podman machine inspect` (Mac), or the rootful
   `/run/podman/podman.sock` or the user `$XDG_RUNTIME_DIR/podman/podman.sock` (Linux, needs
   `podman.socket` enabled).
2. **Is `docker` really Podman's CLI?** `docker --version` begins with `podman version`, or
   `readlink -f "$(command -v docker)"` ends in `podman`, or `/etc/containers/nodocker` exists
   (the `podman-docker` package).
3. **Server:** `docker info --format json` (a non-zero exit means the daemon is not reachable)
   and `docker version --format json`:
   - `OperatingSystem` begins with `Docker Desktop` → Docker Desktop (Mac or Linux). Also
     `Name=docker-desktop` and a kernel ending in `-linuxkit`.
   - `Name` begins with `colima` → Colima (profile = suffix). Begins with `lima` → plain Lima.
   - `OperatingSystem` begins with `OrbStack`, or `Name` contains `orbstack` → OrbStack.
   - `OperatingSystem` begins with `Rancher Desktop`, or `Name` contains `rancher-desktop` →
     Rancher Desktop (moby mode; containerd mode has no Docker API and fails probe 1).
   - `Server.Components[].Name` begins with `Podman Engine`, or `ServerVersion` is 4.x–6.x with
     `Platform.Name` not containing `Docker` → Podman. This field and the `Rootless` flag are set
     by Podman's compat `/info` handler (source, `pkg/api/handlers/compat/info.go`).
   - `SecurityOptions` contains `name=rootless` → rootless (Docker or Podman).
     `name=userns` → daemon with `userns-remap`. `name=selinux` → SELinux enforcing.
   - On Linux, if `command -v docker` resolves under `/snap/` → snap Docker.

   This order follows ddev's `pkg/dockerutil/providers.go`, which uses the same fields.
4. **Compose.** `docker compose version --short` must be at least 2.17. A standalone
   `docker-compose` v2 of at least 2.17 is acceptable as a fallback. Compose v1 or
   `podman-compose` → refuse ("install the Compose v2 plugin").
5. **Resources.** `MemTotal` and `NCPU` from `docker info` (design 8.1 step 4).
6. **The behaviour probe, which is the real gate.** One throwaway container (the Polvo image,
   the production cap set, `no-new-privileges` and Polvo's seccomp profile) checks four things:
   - it loads a one-rule `meta skuid` table;
   - a pool uid is refused on 1.1.1.1:443;
   - a pool uid fails `unshare -U`;
   - polvo can chown a directory on a scratch named volume to 61001, and 61002 cannot read it.

   Pass: continue. Fail: refuse with the failing line. The name of the runtime only chooses the
   message; it never decides whether Polvo runs.

| Detected | Action |
| --- | --- |
| Docker Desktop, Mac or Linux | **Use** |
| Docker Engine rootful (docker-ce, distro packages) | **Use** (Compose at least 2.17) |
| Colima, docker runtime (user's own or Polvo's) | **Use** |
| OrbStack | **Use with warning**: not tested by Polvo, commercial licence; probe-gated |
| Rancher Desktop, moby mode | **Use with warning**: not tested; probe-gated. containerd mode: **refuse** (no Docker API). |
| Podman rootful (Mac machine or Linux) | **Use with warning**, probe-gated with the seccomp profile. Needs a reachable Docker-compatible socket and Compose v2. |
| Podman rootless | **Use with warning**, as rootful, plus a subuid range of at least 62100 ids and cgroup delegation. Refuse with `--homelab` (in-place migration needs rootful). |
| Docker rootless | **Use with warning** (limits, host ownership); refuse with `--homelab` |
| `userns-remap` daemon | **Use with warning** (host-side ownership); probe-gated |
| Snap Docker | **Use with warning**, probe-gated; never install anything next to it |
| `docker` present, daemon unreachable | **Stop** and say how to start it (open Docker Desktop, `colima start <profile>`, `podman machine start`, `systemctl start docker`). Never install a second runtime. |
| Probe fails, any runtime | **Refuse**, naming the failed line |
| Nothing present | Section 7 |

## 7. Recommendation (question E)

**Rule zero: one runtime per machine.** If any runtime is detected, use it or refuse, following
the table above. Never install another one beside it. That is how "never break an existing Docker
setup" is met.

**Mac, nothing installed:**
- **Homebrew present:** offer Colima.
  - `brew install colima docker docker-compose`;
  - `colima start polvo --activate=false --cpu <n> --memory <sized> --disk <sized>`, with
    `sshConfig: false` in that profile's config (verify that it is honoured on first start, in
    W8);
  - the endpoint stored as context `colima-polvo`;
  - a Polvo-owned LaunchAgent for start-on-login.

  Reasons: free with no licence question, no password, no GUI, unattended, passes S1, stock
  kernel, about 120 MB of tools plus a sparse VM disk. Compose: the Homebrew compose binary
  needs either `cliPluginsExtraDirs` in `~/.docker/config.json` (acceptable only when no Docker
  setup existed before) or calling `docker-compose` directly. Not tested hands-on here, because
  installing the `docker` formula would have shadowed Docker Desktop's CLI while S6 ran.
- **No Homebrew:** do not install Homebrew silently. Print the Docker Desktop download with its
  licence line ("free under 250 employees and $10M revenue, otherwise paid") and Colima as the
  alternative. Then stop and wait.
- **.dmg path (later):** Docker Desktop is the familiar choice, but it cannot be installed or
  licence-accepted without the user's GUI and password. Bundling Colima/Lima is the no-GUI
  alternative. The owner decides this when the .dmg is planned (D4 stays open for the app only).

**Linux, nothing installed:** rootful Docker Engine from Docker's repository.
- Show the get.docker.com command and the distribution's repository instructions, and run the
  script only after the user says yes.
- Only when `command -v docker podman` finds nothing and no `docker.io`, `podman-docker`
  package or snap is installed. Pass `--dry-run` first so the commands are shown.
- Never add the user to the `docker` group without asking (design 8.1).
- Rootless Docker and Podman are accepted when already present (with warning and probe), never
  installed by Polvo.

**Design changes that follow:**
1. Ship a seccomp profile and set it in `compose.yaml` on all runtimes (4.3).
2. Replace design 3.3's "Podman found but not yet supported, stop" with the decision table.
3. Store the endpoint in `.env` and have the wrapper always pass `--context` or a per-process
   `DOCKER_HOST`.
4. Fix `trustProxy` for the container topology (section 5).

## 8. What was run and what was read

**Run on this Mac:**
- the baseline and per-step state captures;
- `brew install colima` and `brew install podman`;
- Colima with default activation and with activation off, against a scratch config and against
  the real `~/.docker`;
- Colima stop with its context current and with it not current;
- the S1 checks on Colima, rootless Podman and rootful Podman;
- the published-port checks;
- compose through `--context` (Colima) and `DOCKER_HOST` (Podman rootful);
- the private `DOCKER_CONFIG` plugin test;
- the Podman seccomp fix;
- full removal of both runtimes;
- Docker Desktop's `docker info` and `docker version` fields.

**Read, not run:**
- all of the Linux half: get.docker.com source, Docker's Ubuntu install page, rootless Docker
  docs (known limitations, tips), RootlessKit port drivers, snap Docker behaviour;
- Docker Desktop's licence, Mac install and permission docs;
- OrbStack pricing;
- Colima FAQ, profiles, configuration and automation docs;
- Podman `machine init` docs and Podman Desktop's Docker-compatibility page;
- Podman's compat `info.go` and ddev's `providers.go`.

**Not done:**
- `podman-mac-helper` (sudo);
- the Homebrew `docker` and `docker-compose` formulae (would have shadowed Desktop's CLI);
- OrbStack and Rancher Desktop;
- Colima `sshConfig: false` on first start;
- start-on-login;
- the IPv6 rules;
- resource limits under rootless.

## 9. Final state of the machine

Compared with the baseline, after removal:
- **Identical:** `docker context ls` and `show` (`desktop-linux *`), the `config.json` sha256
  (`d7282b78…bdd51`, also the same as the saved copy), `/var/run/docker.sock`, `which -a docker`,
  compose and buildx versions, the cli-plugins list, `DOCKER_HOST` unset, shell rc files,
  LaunchAgents, the Homebrew formula list (130 formulae, `diff` empty), and free disk (11 GiB).
- **Removed:** `~/.colima`, `~/.lima`, `~/.config/containers`,
  `~/.local/share/containers`, `$TMPDIR/podman`, and the Homebrew caches for both runtimes.
- **Docker Desktop untouched:** its containers and volumes are still there (`polvo-pg` and the
  `agentos-*` containers running, 6 volumes). Nothing in Docker Desktop was pruned or created.
- **`~/.ssh/config`:** restored to its original 42 bytes. Its modification time is now
  18 November 2026.

Remaining differences, all metadata:
- the modification times of `~/.docker/contexts/meta` (a context added and then removed) and of
  `~/.docker/buildx`;
- the timestamp inside `~/.docker/buildx/activity/default`, which this spike's builds through
  `DOCKER_HOST` wrote; its previous value was not saved;
- `~/.docker/buildx/current`, rewritten with the same content (`desktop-linux`);
- `~/.docker/.token_seed`, Docker Desktop's own file, whose modification time moved from 18:27
  to 18:42. It was not copied beforehand, so whether this spike's CLI calls or Docker Desktop
  rewrote it cannot be told.

Scratch: `/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/s3/`
(`state/` holds the snapshots, plus `run-s1.sh`, `snap.sh`, `seccomp-nouserns.json`, the run
logs, and the web sources in `web/`).
