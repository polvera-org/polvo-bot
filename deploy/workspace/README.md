# The workspace image

One image runs polvo: the API, the web app, the engine and its proxies, and every agent run as a
child process dropped to a pool user. With `POLVO_ISOLATION=sandcrab` the harness runs start in
Sandcrab sandboxes beside the container instead ([Same path for Sandcrab](#same-path-for-sandcrab)). The design is
[docs/plans/workspace-container.design.md](../../docs/plans/workspace-container.design.md)
(sections 3, 4, 5 and the amendments in 14). `compose.yaml` runs it with its database; see
[Run the stack](#run-the-stack). `install.sh` sets all of it up on a Mac or a Linux machine; see
[Install](#install).

| File | What it is |
| --- | --- |
| `Dockerfile` | The image. Built from the repository root. |
| `entrypoint.sh` | Starts the container: firewall first, then the app as `polvo`. |
| `seccomp.json` | The seccomp profile to run it with, on every runtime. |
| `compose.yaml` | The stack: `workspace` (this image, its database SQLite in the data volume) and `test-db` (the runs' test Postgres). |
| `compose.postgres.yaml` | Postgres instead of SQLite, on top of it: `db` (live Postgres) and its volume. See [Database](#database). |
| `compose.voice.yaml` | On top of it when polvo.env sets `POLVO_VOICE_URL`: the voice listener's port on `127.0.0.1:${POLVO_HOST_VOICE_PORT:-4440}`, for a Tailscale Funnel or reverse proxy to forward ElevenLabs to. `bin/polvo` and `pnpm dev:stack` add it then. |
| `compose.sandcrab.yaml` | On top of it, for Sandcrab: data and harness in host folders at the same path instead of volumes, the Sandcrab server's socket folder, and `POLVO_ISOLATION` from `.env`. See [Same path for Sandcrab](#same-path-for-sandcrab). |
| `compose.dev.yaml` | The development stack `pnpm dev:stack` runs (target `base`, the repository mounted read-only with its secret files covered, project `polvo-dev`). See docs/dev.md. |
| `compose.isolation.yaml` | The stack `pnpm test:isolation` runs the isolation suites in (target `base`, the repository mounted read-only, project `polvo-isolation`). See CONTRIBUTING.md. |
| `install.sh` | The installer: finds or (with your yes) installs a runtime, writes the install dir, starts the stack, checks isolation. See [Install](#install). |
| `polvo` | The command an install uses: start, stop, status, logs, verify, doctor, upgrade, rollback, backup, restore, uninstall. Installed as `<install dir>/bin/polvo`. |
| `backup.sh`, `restore.sh` | Backups. Their `--volume` mode is what `polvo backup` and `polvo restore` run. |
| `env.example` | Template of `polvo.env`: the app's settings and secrets. |
| `postgres.env.example` | Template of `postgres.env`: the live database's password, on Postgres only. |
| `test-postgres.env.example` | Template of `test-postgres.env`: the test database's superuser password. |
| `../../.dockerignore` | The build context, as an allowlist: what the image needs, minus secrets and host builds. |
| `../../.github/workflows/image.yml` | Builds and publishes the image for both architectures, and the sandbox template image for amd64, on a release tag. |
| `polvo.nft` | The firewall template, copied into the image unchanged; the entrypoint renders it. |

## Build

From the repository root:

```sh
docker build -f deploy/workspace/Dockerfile \
  --build-arg POLVO_BUILD=$(git rev-parse --short=12 HEAD) -t polvo:dev .
```

- `POLVO_BUILD` is the web app's build id (`version.json`) and the image's revision label. The
  image also sets it as an environment variable, which the API reports as `/api/about`'s `build`.
  The context has no `.git`, so pass it.
- `POLVO_IMAGE_VERSION` (empty by default) is the version the image was built as; the image sets
  it as an environment variable, and the API reports it from `/health` and `/api/about` in place
  of its own version. `.github/workflows/image-build.yml` passes it; a local build can leave it out.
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
  Releases are built by `.github/workflows/image.yml` (below).

The app lives at `/opt/polvo/current` with the layout of a built checkout (the repository
tree, `apps/api/dist`, `apps/web/dist`, production `node_modules`), root-owned and read-only to
everyone else. No harness CLI is in the image: they are installed at run time, as `polvo`, under
`/opt/polvo-harness` (owned by `polvo`, mode 0755, so pool users can run but not change them; the
entrypoint hands a root-owned one to `polvo`); see
[Harness CLIs](#harness-clis-install-then-sign-in).

`/opt/polvo/site-kit` holds the page toolchain for Sandcrab runs: `kit/`, `@polvo/site-kit` with
its production dependencies as `pnpm deploy` lays it out (made in the `prod` stage, which also
scaffolds and builds a page with it, so a broken kit fails the image build), and `build-id`, a
hash of that tree. Only `POLVO_ISOLATION=sandcrab` uses it: the API copies it to
`/opt/polvo-harness/polvo-site/<build id>/` at start ([docs/pages.md](../../docs/pages.md#where-polvo-site-comes-from)).

The agent's computer has its own folder, `/opt/polvo/agent`, root-owned, read and execute only for
every run user: the GitHub CLI pinned by version and sha256 per architecture (`GH_VERSION`,
`GH_SHA256_AMD64`, `GH_SHA256_ARM64` in the Dockerfile) at `libexec/gh`, and from
[`../agent/`](../agent/README.md) the `gh` shim (`bin/gh`, `libexec/gh-forward.mjs`), git's credential helper
(`libexec/git-credential-polvo`), the `pre-push` hook (`hooks/`) and the rules (`README.md`); and
the browser agents take screenshots with: `agent-browser` (`libexec/agent-browser`, its shim
`bin/agent-browser`, linked from `/usr/local/bin` for runs without `/opt/polvo/agent/bin` on PATH)
and Chrome for Testing's `chrome-headless-shell` (`libexec/chrome-headless-shell/`), both pinned by
version and sha256 per architecture in [`../agent/browser.pin`](../agent/browser.pin). Their shared
libraries and fonts are Debian packages of the `base` stage, and the build fails when `ldd` finds a
library missing, when there is no font, or when `agent-browser` cannot screenshot a page as a pool
user. Which refs a push may update, and which `gh` commands run, are decided on the host. The hook's
checks for workflow files and secret-looking names are skipped by `git push --no-verify`.

Node is 26 (`node:26-bookworm-slim`), which has no corepack. pnpm is installed at build time with
`npm install -g`, at the version `package.json`'s `packageManager` pins (read from the file, so a
pin change rebuilds it), into `/usr/local/lib/node_modules` with `/usr/local/bin/pnpm`: root-owned,
run by every user, written by none. No agent or sandbox slot downloads pnpm. The tarball's sha512
must equal the Dockerfile's `PNPM_INTEGRITY` before it is installed; a new `packageManager` version
needs a new value there (`npm view pnpm@<version> dist.integrity`), or the build stops.

The build context is an allowlist (`../../.dockerignore`): the root files the install and build
read, `apps/`, `packages/`, and the two files of `deploy/` the image copies. Inside those, every
dotfile and dot folder and every secret-looking name is out again. A new `COPY` of anything else
needs a line there.

## Published images

`.github/workflows/image.yml` builds the `app` target for `linux/amd64` and `linux/arm64` and
pushes `ghcr.io/polvera-org/polvo:<version>`, one manifest for both, with provenance and SBOM
attestations. It runs on a tag `v<version>` (or by hand, given the version), never on pull
requests. `<version>` must equal the version the API reports (`API_VERSION` in
`apps/api/src/compose.ts`, what `/health` and `/api/about` return; 0.5.2 today); the root
`package.json` says 0.0.0 and is not used. A release therefore needs: `API_VERSION` raised, and
`DEFAULT_VERSION` in `install.sh` with it (a test holds them equal), that commit tagged
`v<version>`, and the tag pushed. A version already published is refused, so a tag
is never moved; there is no `latest`.

Each architecture is built on a native runner, pushed by digest (untagged), pulled back, and
tested before anything is tagged: the entrypoint starts with its firewall and refuses without
`NET_ADMIN`, the API refuses `POLVO_ISOLATION=none` inside it, the whole stack becomes healthy
with `POLVO_REQUIRE_ISOLATION=1` (so the boot self-test passed), `polvo verify` passes, `/health`
reports the version, and no `.env` file (`.env.example`, `.env.sample`, `.env.template`,
`.env.defaults` and `.env.dist` are allowed), private key, `id_*` key, `.git` folder, credential
file by name (`.netrc`, `.pgpass`, `.git-credentials`, `.aws/credentials`, `.docker/config.json`,
Cursor's and Claude's sign-in files) or `.npmrc` holding a token is anywhere in the image. The scan
reads names and those files only; a secret inside another file is not found. The job summary
prints the digest to pin (`POLVO_IMAGE_DIGEST`). A failed run leaves its untagged digests in the
package; delete them there.

Alongside, the `template` job builds the `base` target (the runtime without the app) for
`linux/amd64` only, the image a Sandcrab sandbox runs
([../sandcrab/templates/polvo/sandcrab.toml](../sandcrab/templates/polvo/sandcrab.toml)), and
pushes it to `ghcr.io/polvera-org/polvo-isolation` by digest, with provenance and SBOM. It pulls
that digest back and checks it lists `linux/amd64` alone with its attestation, that `polvo`
(60999) and the first agent pool user (61000) each run `node`, `npm`, `pnpm` and `git` with no
network and the image's entrypoint replaced, as a sandbox runs it, and that the app is not in it.
`publish` tags it `polvo-isolation:<version>` only after both architectures of the app image passed
too, and reads the tag back to check it is the tested digest. There is no arm64 template: the
sandboxed path is refused on arm64 for now.

A run by hand must run on the tag itself ("Use workflow from: `v<version>`"); a run from a branch
is refused, and so is a version for which either image is already tagged. Every job that pushes
or writes runs in a GitHub environment, so nothing reaches the registry before its rules pass; the
workflow's own tag check is not a gate, since a tag runs its own commit's copy of the workflow.
`build` and `template` (which push untagged digests) and `release` run in `release-push`
(deployments only from tags `v*`, no reviewers); `publish` runs in `release` (tags `v*` and
required reviewers), so a run waits for one approval, after every build and test and before any
version tag. The environments' protection is set in the repository's settings, not by the
workflow, alongside a tag ruleset that lets only maintainers create, move or delete `v*` tags.
Both environments must exist with their `v*` rule before a tag is pushed: GitHub creates an
environment a job names on first use, with no rules, and then anyone who can push a tag can push
digests and publish a release. `release` (with its reviewers and `v*` rule) and the tag ruleset
are in place; `release-push` is new with the single-approval flow and is not yet confirmed to
exist, so create it before the next tag. This flow (one approval, the release published
directly) has not run on a tag yet.

Whether the packages (`polvo`, `polvo-isolation`) are public is the owner's decision (design D1),
set in each package's settings on GitHub, not by the workflow. Both are public, so an install
pulls them without a login; a new package starts private. The steps of a release, in order:
[docs/releasing.md](../../docs/releasing.md).

### Releases

After `publish`, the `release` job makes the files `install.sh --source release` fetches, with
`release-assets.sh <version> <digest> <sandbox digest> <out dir>` from this folder, given the app
image's digest from `publish` and the template's from `template`:

- the fourteen files an install holds (`install.sh`'s `SHIPPED_FILES`: `compose.yaml`,
  `compose.postgres.yaml`, `compose.sandcrab.yaml`, `compose.voice.yaml`, `seccomp.json`, the
  three `*.example` templates, `polvo`, `install.sh`, `backup.sh`, `restore.sh`, and the update
  helper's units `polvo-update.path`, `polvo-update.service`);
- the four Sandcrab files, from `deploy/sandcrab/` under flat names (`install.sh`'s
  `SANDCRAB_FILES`): `sandcrab-server.toml`, `sandcrab-server.service`, `sandcrab-polvo.conf`,
  `sandcrab-template.toml`;
- `install.sh` stamped with `DEFAULT_VERSION`, `DEFAULT_DIGEST` (the image digest just published),
  `DEFAULT_SANDBOX_DIGEST` (the sandbox template image's digest, `DEFAULT_SANDBOX_IMAGE`),
  `SANDCRAB_VERSION`, `SANDCRAB_ARCHIVE` and `SANDCRAB_SHA256` (from
  `deploy/sandcrab/sandcrab.pin`), and `RELEASE_SUMS` (the sha256 of the seventeen other files), so
  the one file you fetch over TLS pins the images and anchors the rest, provided that file is the
  release's own: someone who can replace the release's files can replace it too, with sums and a
  digest to match. Check it with `gh attestation verify` (below) before you run it;
- `SHA256SUMS` of all eighteen.

It signs them with a GitHub artifact attestation (`actions/attest-build-provenance`: keyless
Sigstore, the workflow's own identity, nothing to keep secret), and attaches the files and the
signature bundle `SHA256SUMS.sigstore.json` to a release `v<version>`, published directly (the
owner's approval at `publish` is the last manual step). A version with a pre-release part
(`0.2.0-rc.1`) is published as a pre-release, which GitHub's `latest` (the install command's, and
`polvo upgrade`'s with no version) never serves. The release notes carry both images'
digests and the commands below. Artifact attestations on a private repository need GitHub
Enterprise Cloud; on a public one they are free.

To check the script before you run it, with the GitHub CLI:

```sh
curl -fsSLO https://github.com/polvera-org/polvo-bot/releases/download/v<version>/install.sh
gh attestation verify install.sh --repo polvera-org/polvo-bot \
  --signer-workflow polvera-org/polvo-bot/.github/workflows/image.yml --source-ref refs/tags/v<version>
bash install.sh
```

A pre-release build of a version branch ([docs/releasing.md, "Pre-releases"](../../docs/releasing.md#pre-releases))
is made the same way by `.github/workflows/prerelease.yml`, as the GitHub pre-release
`prerelease-<version>` (`<version>` is `X.Y.Z-pre.<N>.g<commit>`; `release-assets.sh` refuses
one whose commit is not the checkout's). Its `install.sh` fetches from `prerelease-<version>/` and
checks the signature of `prerelease.yml` on the branch:

```sh
gh attestation verify install.sh --repo polvera-org/polvo-bot \
  --signer-workflow polvera-org/polvo-bot/.github/workflows/prerelease.yml --source-ref refs/heads/v<X.Y.Z>
```

## What the entrypoint does, in order

It runs as root, and every failure exits non-zero before any app code runs.

1. Checks it is root, that `POLVO_DATA_DIR` is unset or `/var/lib/polvo`, and that
   `fs.protected_hardlinks` and `fs.protected_symlinks` are 1.
2. If `POLVO_UID` or `POLVO_GID` differ from the image's, rewrites the `polvo` line in
   `/etc/passwd` and `/etc/group` (set them to the owner of existing data mounted in place).
3. Data folder `/var/lib/polvo`: when root owns it (a new volume), `chmod 0711` and then
   `chown polvo:polvo`, in that order, because root has no `CAP_FOWNER` once `polvo` owns it.
   When another uid than `polvo` owns it, it stops and says to set `POLVO_UID`/`POLVO_GID`. The
   data folder's roots are created as `polvo` when missing; existing ones are
   not touched, and nothing is changed recursively. polvo's TMPDIR is `/run/polvo-tmp`, a 256 MB
   tmpfs of its own (compose.yaml): the entrypoint stops unless it is a tmpfs mount, then makes
   it `polvo` 0700. Never in the data volume, which is backed up and outlives the container. A
   `/var/lib/polvo/tmp` left by an older image is emptied as `polvo` and removed.
4. Renders `polvo.nft` into `/run/polvo/polvo.nft` from `POLVO_AGENT_POOL` (required),
   `POLVO_UNTRUSTED_POOL`, `POLVO_MAX_RUNS` (default 4), the port of `POLVO_TEST_PG_URL` (which
   must name a loopback address) and the container's `net.ipv4.ip_local_port_range` (refused when
   it overlaps polvo's ports, the voice listener's 4440 when `POLVO_VOICE_URL` is set, the test
   Postgres port or the run slots), and fills in the image's two reserved uids:
   `polvo-harness-check` (`IMAGE_CHECK_UID`, refused every packet) and `polvo-harness-login`
   (`IMAGE_LOGIN_UID`, the egress proxy on 127.0.0.1/::1 port 4422 only). Then `nft -c -f`,
   `nft -f` and `nft list table inet polvo`. Both uids are passed to the API as
   `POLVO_HARNESS_CHECK_UID` and `POLVO_HARNESS_LOGIN_UID`.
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
any host where you are root. Treat it as root: it can read everything in the container (it has
`CAP_CHOWN` and `CAP_SETUID`, so it can take any file, or become `polvo` and read the API's
environment and secrets), and with `NET_ADMIN` it can rewrite the firewall. Anyone who can run
`docker exec` already controls the runtime.

## The seccomp profile

`seccomp.json` is Docker's default profile with four changes, and nothing else. The base is
`seccomp/default.json` of `github.com/moby/profiles`, tag `seccomp/v0.3.0` (commit `4b8214f`, git
blob `6e5e47e`), the newest release. Docker Engine 29.1.3 (Docker Desktop) builds in v0.1.0 and
Docker Engine 29.9.3 (the homelab) builds in v0.2.4 (each engine's `go.mod`). The three versions
differ only in the `socket` rule, and each is stricter than the one before, so the newest is at
least as strict as the default of either engine everywhere:

- v0.1.0 allows every socket family but `AF_VSOCK` (40);
- v0.2.4 also refuses `AF_ALG` (38, the kernel crypto API) and every family above 45;
- v0.3.0 also refuses the obsolete families `AF_AX25`, `AF_IPX`, `AF_APPLETALK`, `AF_NETROM`,
  `AF_ROSE`, `AF_DECnet`, `AF_ECONET`, `AF_ATMSVC`, `AF_IRDA`, `AF_WANPIPE`, `AF_ISDN` and
  `AF_CAIF`.

v0.2.4 and v0.3.0 also add `SCMP_ARCH_LOONGARCH64` to `archMap`; an engine only reads the entry
for its own architecture. No syscall name and no `includes`/`excludes` key is new since v0.1.0,
and Docker Desktop 29.1.3 loads the file.

The first three refuse namespace creation even to a process that holds `CAP_SYS_ADMIN` (Docker's
default already refuses it to everyone else, and this container never has that capability); the
fourth then allows exactly a user and a network namespace to everyone:

- `clone`, `clone3` and `unshare` are taken out of the rule that allows a list of syscalls to
  holders of `CAP_SYS_ADMIN`;
- the rule that allows `clone` without namespace flags (`(flags & 0x7E020000) == 0`, both the
  general and the s390 form) no longer excludes holders of `CAP_SYS_ADMIN`;
- the rule that makes `clone3` return `ENOSYS` (the C library then falls back to `clone`) no
  longer excludes holders of `CAP_SYS_ADMIN`;
- `unshare` and `clone` are allowed to make a user and a network namespace and nothing else
  (`(flags & 0x2E020000) == 0`: every namespace flag but `CLONE_NEWUSER` and `CLONE_NEWNET`; for
  `unshare` the mask also holds `CLONE_NEWTIME`, `0x2E020080`), for any process. Each sandbox step runs in a network of its own (engine `sandbox/netns.ts`,
  `docs/plans/sandbox-netns.spike.md`). AppArmor must stay `docker-default` (compose.yaml pins
  it): on a host with `kernel.apparmor_restrict_unprivileged_userns=1`, `unconfined` refuses the
  user namespace.

`scripts/seccomp-profile.mjs` builds the file and checks it. It fetches each pinned upstream
`default.json` (v0.1.0, v0.2.4, v0.3.0) by commit and refuses one whose blob hash differs, then
checks two things: the file is exactly v0.3.0 with the four changes, and it allows no syscall rule
or socket family that any of the three refuses. From the repository root:

```sh
node scripts/seccomp-profile.mjs           # check; exit 1 lists each difference
node scripts/seccomp-profile.mjs --write   # rewrite seccomp.json from the newest pin
```

When Docker Engine moves to another `moby/profiles/seccomp` version, or upstream releases one, add
it to `PINS` in the script (the last entry is the base), run `--write`, read the diff, and update
this section.

Why ship a profile at all: Podman's default lets any process create user namespaces, and the
result must be the same on every runtime (design 14, amendment 4). Why Docker's and not Podman's
(the first version of this file, foundation review M2): Podman's allowed what Docker's refuses.
`keyctl` (the kernel keyring is not namespaced; a pool uid could list the keyring of the same uid
on the host and in every other container), `syslog` and `fanotify_init` were reachable without a
capability, and `mount`, `umount2`, `pivot_root`, `setns`, `reboot`, `ptrace` (Docker allows it
from kernel 4.8), `process_vm_readv`/`writev`, `pidfd_getfd`, `get_mempolicy`, `mbind`,
`set_mempolicy` and the `fs*`/`open_tree`/`move_mount` family were allowed where Docker gates them
on a capability. All of those now follow Docker's rules. The `clone` rule reads the flags from the
first argument, which is right on arm64 and amd64; s390 has its own rule. Checked on Docker Desktop
(arm64): with this profile and no-new-privileges, `keyctl show @u` as a pool uid is refused, and
`unshare --user` is refused; so is an `AF_ALG` socket, which Docker Desktop's own default allows.
The isolation suite (`privilege-drop.test.ts`) asserts the `unshare` and `AF_ALG` refusals as a
pool uid. Not yet run under Podman.

## Health

`HEALTHCHECK` calls `GET /health` on `127.0.0.1:${POLVO_PORT:-4420}` inside the container: 200
with the database up, 503 without. Migrations run before the port opens, hence the 120 s start
period. compose.yaml's own check gives the workspace longer: `POLVO_START_PERIOD` in `.env`
(default `600s`), since a first start on a slow host can take minutes; a healthy answer ends the
wait at once. While `polvo` waits for it, it says every minute that the stack is still starting.

## Check the walls

At start the API tests its walls as the pool's run users (the boot self-test, design 9.3): no
capability in a run user's child, the firewall's refusals (a closed loopback port, loopback
addresses other than 127.0.0.1, every port Docker's DNS resolver listens on, the gateway), no user
namespace, a sandbox uid refused a run slot's port, and the egress proxy reachable. The verdict is
in the log. To run it again on the running API and print each line, from this folder:

```sh
docker compose exec -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify
```

With `POLVO_COMPUTER=on` it ends with an **Agent's computer** group: four more lines, as a run
user (the API's env unreadable, the database and the API's ports refused, nothing readable in the
data folder, `/run` or `/opt/polvo-harness` that is not the user's own). "Agent's computer:
passed." means runs may get the computer; "FAILED. No run gets the computer." means none does.
With the switch off the group is one line: `Agent's computer: off (POLVO_COMPUTER is not on).`
Settings › Security in the app shows the same lines.

With `POLVO_ISOLATION=sandcrab` it also prints a `Sandcrab:` line: the server reachable and its
template's self-test passed, or what is wrong.

Last comes a `Harness folder:` line, whatever the isolation: whether the user that runs `verify`
(`polvo`) can write `/opt/polvo-harness`, where the API installs the harness CLIs and the page
toolchain. The entrypoint gives a root-owned one (the host folder of a server install) to `polvo`
at every start.

Exit 0: every line passed (and the Sandcrab server is fine, when there is one). 1: a line failed,
or the test does not apply. 2: the API did not
answer. It asks the running API over its ops socket (`/var/lib/polvo/ops/api.sock`, the `polvo`
user's alone), so it must run as `polvo`.

## Sandboxed checks (GitHub Auto fix)

How `Sandbox.exec` runs a fix's checks (review R-01, R-04, R-08; `packages/engine/src/sandbox`).
The users are baked into the image (`UNTRUSTED_UIDS`); `POLVO_UNTRUSTED_POOL` picks the slots.
Without it, fixes with checks stop and escalate with the reason.

- A slot user (`polvo-untrusted-NN`) is leased for the whole batch: the install, then each check.
- The checks never run in the agent's checkout. `git archive HEAD` of the checkout runs as the
  space's pool user and is extracted by `tar` running as the slot, into
  `/var/lib/polvo/untrusted/slot-<uid>/work/`. The host chowns nothing but the slot's empty
  folders, so a symlink in a pull request cannot hand the slot anything outside its own folder.
  The copy gets a git repository of its own: the change's commits from the merge base, no remote,
  no credential, no hook (see [docs/github.md](../../docs/github.md), Checks).
- PATH is `/usr/local/bin:/usr/bin:/bin`, then Node's folder, then `untrusted/bin/`. The slot runs
  the image's pnpm (`/usr/local/bin/pnpm`, see [Build](#build)); nothing downloads pnpm. The
  engine's `untrusted/bin/pnpm` is found only when no pnpm is installed, and it says so and exits
  127. The step env sets `npm_config_manage_package_manager_versions=false` and
  `npm_config_ignore_scripts=true`, so by default a repo whose `packageManager` names another pnpm
  runs the installed one instead of fetching its own, and no lifecycle script runs. These are
  defaults, not walls: a repo's `pnpm-workspace.yaml` overrides both, and pnpm then fetches the
  pinned version through the registry egress when the step has it. That gains a repo nothing its
  own step command could not do; the walls are the slot uid, the step's network and the firewall.
- Each step runs in a user and network namespace of its own (`packages/engine/src/sandbox/netns.ts`):
  only its own loopback, plus the egress proxy through a relay when the step may use the
  registry. The seccomp profile allows exactly that ([The seccomp profile](#the-seccomp-profile)).
  It fails closed: when the namespace cannot be set up, the step fails; it never runs on the
  container's network. `polvo.nft` stays a second layer: a slot uid reaches the egress proxy only.
- Limits per process (`prlimit`, `SLOT_LIMITS` in `sandbox/slot.ts`): 1024 processes for the uid,
  8 GiB of data memory (`RLIMIT_DATA`), 1 GiB per file, 4096 open files, and
  `NODE_OPTIONS=--max-old-space-size=3072`. There is no address-space cap: Node reserves far more
  address space than it uses and aborts under one. The container's `POLVO_MEMORY` is the ceiling
  for everything.
- Before and after every batch, and after every step, every process of the slot uid is killed
  (`kill -9 -1` run as the slot), and its `home/` and `work/` are emptied as the slot. A slot that
  cannot be emptied is never leased again until the API restarts, and the log says so.

**Before switching Auto fix on:**

1. `polvo verify` (or the command in [Check the walls](#check-the-walls)): the
   `sandbox-refused` line passes.
2. Switch on Auto fix for one test repository with `checks` set (for example `pnpm test`), open a
   small PR with a minor finding, and let one fix run.
3. The fix PR body says the checks passed. If it escalates with `checks_failed`, its summary names
   the step and exit code; `polvo logs | grep sandbox` shows slot problems. Exit 127 on the
   install: no pnpm on the PATH.

## Run the stack

`compose.yaml` runs two services in the Compose project `polvo`, and `compose.postgres.yaml`
adds a third when you choose Postgres ([Database](#database)):

| Service | What | Reachable from |
| --- | --- | --- |
| `workspace` | This image: API and web app on 4420, pages on 4430. Its database is SQLite in the data volume (`/var/lib/polvo/db`) unless polvo.env names a Postgres. | The host, on `127.0.0.1` only (ports below). |
| `test-db` | `pgvector/pgvector:0.8.0-pg17`, data in memory, on `127.0.0.1:5442` inside the workspace's network namespace (`network_mode: service:workspace`). | Inside the workspace container only. |
| `db` (compose.postgres.yaml) | The same image, data in the volume `polvo_pgdata`. | The workspace only, as `db:5432`. Not published. |

Run users (the pool uids) reach `test-db` on loopback and the proxies on 4421-4423, and nothing
else: not `db`, not the API, not the internet (`polvo.nft`). The firewall knows nothing about
`db`; it is out of reach because pool uids may leave only on loopback.

### From scratch

Docker Engine 25 or newer (health check `start_interval`) with Compose 2.17 or newer
(`depends_on: restart`), from this folder:

```sh
# 1. Volumes, once. They are `external`: no compose command deletes them, `down -v` included.
docker volume create polvo_data
docker volume create polvo_harness

# 2. Settings and secrets, readable by you only (each template says what to generate).
install -m 0600 env.example polvo.env
install -m 0600 test-postgres.env.example test-postgres.env
#    openssl rand -hex 24 for each password (into the env file and the matching URL in polvo.env),
#    openssl rand -hex 32 for BETTER_AUTH_SECRET and CREDENTIALS_MASTER_KEY,
#    openssl rand -hex 16 for POLVO_SETUP_TOKEN.

# 3. The image: built here from the repository (or pull a release, below).
echo "POLVO_VERSION=dev" >> .env
echo "POLVO_BUILD=$(git rev-parse --short=12 HEAD)" >> .env
docker compose build workspace

# 4. Start, and wait until both are healthy.
docker compose up -d --wait
curl -fsS http://127.0.0.1:4420/health
```

Without the repository, step 3 pulls a published release instead of building. Take the version
and the digest from the release's job summary (`.github/workflows/image.yml`) or its notes:

```sh
echo "POLVO_VERSION=<version>" >> .env
echo "POLVO_IMAGE_DIGEST=sha256:<digest>" >> .env
docker compose pull workspace
```

The rest of this folder (`compose.yaml`, `seccomp.json`, the `*.example` templates) is still
needed beside `.env`. [Install](#install) does all of this for you (on SQLite; `--postgres` for
Postgres).

Then open `POLVO_PUBLIC_URL` (`http://localhost:4420`) and enter `POLVO_SETUP_TOKEN` on the setup
screen. `polvo.env`, `postgres.env`, `test-postgres.env` and `.env` are ignored by git and by the
image build (`.gitignore` here, `../../.dockerignore`).

The secrets reach the containers through `env_file`; nothing secret is in `compose.yaml`. Anyone
who can use the Docker socket can read them (`docker inspect`); that person is already root on the
machine. Run users cannot read them.

### Database

One setting in polvo.env chooses the database:

| polvo.env | Database |
| --- | --- |
| neither `POLVO_DB` nor `DATABASE_URL` (the default) | SQLite in `$POLVO_DATA_DIR/db`: `/var/lib/polvo/db` in the data volume |
| `POLVO_DB=sqlite:/absolute/dir` | SQLite in that folder (an absolute path) |
| `POLVO_DB=postgres://…` | Postgres at that URL |
| `DATABASE_URL=postgres://…` alone | Postgres, as every install made before SQLite became the default |

Both `POLVO_DB` and `DATABASE_URL` set is a boot error: the two could name different databases.
The boot log names what it opened, without credentials:

```sh
docker compose logs workspace | grep '"database opened"'
# … "database":"sqlite /var/lib/polvo/db" … "msg":"database opened"
#   or "database":"postgres db:5432/polvo"
```

When neither is set but the install looks like it meant Postgres (a `PGHOST`, `POSTGRES_*` or
similar variable is set, or the data folder already holds files but no SQLite database), the API
still starts on a new, empty SQLite database and logs a warning that says so. If you see it on an
install that ran on Postgres, set `POLVO_DB=postgres://…` (or put `DATABASE_URL` back) and
restart; to keep SQLite and silence it, set `POLVO_DB=sqlite:/var/lib/polvo/db`.

**SQLite** (the default): `polvo.db` holds the accounts and the list of spaces, and
`spaces/<schema>.db` one file per space. WAL mode; every file `0600` and the folders `0700`,
polvo's own, so a run user is refused them (`polvo verify` checks it when the agent's computer is
on). The `sqlite-vec` extension ships in the image and is required: without it the API does not
start. Migrations run at boot for `polvo.db`, and for each space when it is next opened.
[`polvo backup` and `polvo restore`](#backup-and-restore) cover it, through `polvo db-backup` and
`polvo db-restore` inside the container; they expect the database in the default place,
`/var/lib/polvo/db`.

SQLite allows one polvo process per database. The API holds a lock (`polvo.db.lock`, released by
the kernel when the process ends, even on a crash) for as long as it runs. A `polvo` command that
needs the database (`migrate`, `reset-password`, `export-settings`, `import-settings`,
`db-restore`) run while the API holds it stops with "The polvo server (pid N) has this SQLite
database open …". Stop the server, run the command, start the server:

```sh
docker compose stop workspace
docker compose run --rm --no-deps workspace node /opt/polvo/current/apps/api/bin/polvo.mjs migrate
docker compose up -d --wait
```

`db-backup` and `db-user-count` read without the lock and work while the API runs.

Postgres is opt-in, in `compose.postgres.yaml` (`install.sh --postgres` does this for a new
install):

```sh
docker volume create polvo_pgdata
install -m 0600 postgres.env.example postgres.env     # POSTGRES_PASSWORD: openssl rand -hex 24
# polvo.env: uncomment DATABASE_URL and put the same password in it.
echo "COMPOSE_FILE=compose.yaml:compose.postgres.yaml" >> .env
docker compose up -d --wait
```

An install made before SQLite became the default keeps its Postgres: `DATABASE_URL` in polvo.env
still names it, `install.sh` and `bin/polvo` add `compose.postgres.yaml` whenever `postgres.env`
is in the install's folder, and by hand you add the `COMPOSE_FILE` line above. Without that line
Compose no longer manages the `db` container, and the API cannot reach a stopped one; it never
switches to an empty SQLite by itself, because `DATABASE_URL` decides.

#### From Postgres to SQLite

There is no copy of the whole database between the two. `polvo export-settings` and
`polvo import-settings` move the settings, the part you would have to set up again by hand:

| Moves | Stays behind |
| --- | --- |
| Users and their sign-in (password hashes: the same password works), spaces and members, push preferences | Chats, sessions, messages and runs |
| Per space: settings, agents, skills, saved logins (credentials), workspaces, automations (not their runs), plugin state, permission rules, watched GitHub repositories, the market watchlist | Approvals, spend, the audit log, GitHub review history, research data, published pages |

Pages are content, not settings, and are never in the file; `polvo backup` keeps them. Ids are
kept, so every reference still holds. The data volume (repositories, memory, agent homes) is not
touched by the move.

The import needs the same `CREDENTIALS_MASTER_KEY` as the export: it opens one saved login before
writing anything, and stops with `credentials_key_mismatch` otherwise. It needs an empty database
(no user, no space); any failure removes what it wrote, so the target is empty again. The file
holds password hashes and encrypted credentials: keep it in the data volume (0600, polvo's) and
delete it once imported. From this folder, on an image that has the two commands:

```sh
# 1. Stop the API; the database keeps running. Export from Postgres.
docker compose -f compose.yaml -f compose.postgres.yaml stop workspace
docker compose -f compose.yaml -f compose.postgres.yaml run --rm --no-deps workspace \
  node /opt/polvo/current/apps/api/bin/polvo.mjs export-settings /var/lib/polvo/settings.json

# 2. Point the install at SQLite: in polvo.env comment out DATABASE_URL; in .env delete the
#    COMPOSE_FILE line (or stop naming compose.postgres.yaml).

# 3. Import into the new SQLite database, then delete the file.
docker compose run --rm --no-deps workspace \
  node /opt/polvo/current/apps/api/bin/polvo.mjs import-settings /var/lib/polvo/settings.json
docker compose run --rm --no-deps workspace rm /var/lib/polvo/settings.json

# 4. Start on SQLite; --remove-orphans stops the old db container (its volume stays).
docker compose up -d --wait --remove-orphans
docker compose exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify
```

Sign in with the same account; the `database opened` line of `docker compose logs workspace`
has `"database":"sqlite /var/lib/polvo/db"`. Keep `polvo_pgdata` until you are sure, then
`docker volume rm polvo_pgdata`.
To go back, restore the two lines from step 2 and `docker compose up -d --wait`.

### Harness CLIs: install, then sign in

The image has no harness CLI (Claude Code, Cursor, Codex, Antigravity, crabagent, pi). Each is
installed into the `harness` volume (`/opt/polvo-harness`) from its plugin's page
(`/plugins/claude`, `/plugins/cursor`, `/plugins/codex`, `/plugins/antigravity`,
`/plugins/crabagent`, `/plugins/pi`): **Install Claude Code** under "Is it working?". Codex,
Antigravity, crabagent and pi are off until you switch them on under
Settings › Plugins. Only the space's owner can press it. The page shows the download as it
runs and says what went wrong if it fails.

- **Who downloads.** The API process, as `polvo`, straight from the vendor over HTTPS
  (`downloads.claude.ai`, `downloads.cursor.com`). The firewall and the egress proxy apply to the
  pool uids only, so the download is not an agent's and needs no `POLVO_EGRESS_ALLOW` entry.
- **What is checked.** Claude Code: the release manifest's signature (`gpgv`, against the key pinned
  in `packages/plugins/claude/src/pin.ts`), then the binary's SHA-256 and size against the
  manifest. Cursor publishes no signature: the tarball's SHA-256 must equal the one pinned in
  `packages/plugins/cursor/src/pin.ts`. Then the new CLI must print the pinned version with
  `--version`, run as the first pool uid.
- **Where it goes.** `/opt/polvo-harness/<claude|cursor>/<version>/`, folders and executables
  0755, other files 0644, all `polvo`'s; `current` is a symbolic link to the version in use,
  swapped in one rename. A pool uid can run it and cannot change it. Everything happens in a
  `.stage-*` folder first, so a failure (no network, a checksum that does not match, a full disk)
  leaves the version before it in use. The version in use and the one before are kept.
- **Which binary runs.** Unless `POLVO_CLAUDE_BIN` or `POLVO_CURSOR_BIN` (or the plugin's binary
  setting) says otherwise, `/opt/polvo-harness/claude/current/claude` and
  `/opt/polvo-harness/cursor/current/cursor-agent`.
- **Updates.** Only to the version this release of polvo pins, when you press **Update**. The CLIs'
  own updaters cannot touch the install (`DISABLE_UPDATES=1` for Claude; Cursor writes any
  self-update into the run's HOME). Raising a pin is a code change in the plugin's `pin.ts`.
- **ACP parts.** The Claude page's button also installs the Claude Code ACP adapter (recipe
  `claude-acp`, about 80 MB), which the plugin's `acp` transport runs on the same CLI. Codex is
  its ACP adapter (`@agentclientprotocol/codex-acp`, recipe `codex`, about 450 MB with the Codex
  CLI it bundles). Both are npm packages installed with `npm ci --ignore-scripts` from a manifest
  and lockfile pinned in the plugin, from `registry.npmjs.org`; npm checks every tarball against
  the lockfile. Antigravity (`agy`, recipe `antigravity`) is a tarball from
  `storage.googleapis.com` whose SHA-256, and that of the binary inside, must equal the pin.
  crabagent (recipe `crabagent`) is Sandcrab's static musl build, a release tarball from
  `github.com` whose SHA-256, and that of the binary inside, must equal the pin, the same way.
  pi is the pi coding agent (`@earendil-works/pi-coding-agent`, recipe `pi`, about 175 MB), an
  npm package installed the same way as the Codex adapter.
  Details: [the Codex README](../../packages/plugins/codex/README.md),
  [the Antigravity README](../../packages/plugins/antigravity/README.md),
  [the crabagent README](../../packages/plugins/crabagent/README.md),
  [the pi README](../../packages/plugins/pi/README.md).
- **At first start**, optionally: `POLVO_HARNESS_AUTO_INSTALL=claude` (or `claude,cursor`) in
  `polvo.env` installs those CLIs in the background after the API starts, when none is installed
  yet. Off by default: it downloads about 330 MB (Claude) and 530 MB (Cursor) unasked.

Signing in is per space:

- **Claude Code:** press **Log in with your Claude account** under "What it needs from you". A new
  tab opens on Claude's sign-in page (the link is also shown, with Copy, if the tab was blocked).
  Sign in, copy the code Claude shows, paste it into **Code from the Claude page** and press
  **Submit**. The page says **Signed in** and the token is saved in **Claude Code token**, as if you
  had pasted it. The link works for 10 minutes; **Cancel** ends it. Only the space's owner who also
  owns the server can start it, one at a time on the server.
  Or, under **Paste a token instead**: run `claude setup-token` on any computer with Claude Code and
  paste the token. An `sk-ant-api…` API key works in the same field, billed per use.
- **Cursor:** create an API key in the Cursor dashboard (API Keys), then paste it into **Cursor API
  key** on the plugin's page and save.
- **Codex:** sign in with your ChatGPT account from the plugin's page: it shows a link and a
  one-time code to enter there. Or paste an OpenAI API key into the plugin's settings.
- **Antigravity:** sign in with Google from the plugin's page: open the link, sign in, and paste
  back the code (or the whole address Google sent you to). Or paste a Gemini API key.
- **pi:** no sign-in. Choose the model provider (Anthropic, OpenAI or OpenRouter) on the plugin's
  page and paste that provider's API key, billed per use.

Codex and Antigravity keep the sign-in as a file in the space's harness state folder; polvo never
reads it, and **Sign out** on the page removes it. Their agents can read it, so an agent of
theirs that works without asking can copy it ([docs/security.md](../../docs/security.md#work-without-asking-one-space-no-secrets-beside-it)).

Then **Check again** on the same page should say it is installed and signed in.

How **Log in with your Claude account** runs, so nothing of the API reaches it:

- **As whom.** `polvo-harness-login` (uid 60997, Dockerfile `LOGIN_UID`): no space holds it and it
  is in no group `polvo` is in. The firewall (`login_out`) lets it reach the egress proxy and
  nothing else; the proxy allows that sign-in `platform.claude.com` and `api.anthropic.com` only.
  The boot self-test line `login-refused` checks the firewall refuses it a run slot's port.
- **What it runs.** The installed CLI (`/opt/polvo-harness/claude/current/claude`, read-only to it)
  as `claude setup-token` inside `script`, with an env built from nothing: a new HOME under
  `/var/lib/polvo/harness-login/`, removed when the sign-in ends, `DISABLE_UPDATES=1`, the proxy.
  None of the API's settings or secrets.
- **What is kept.** Only the token, encrypted in the plugin's `token` slot. The code and the token
  never reach a log line, an error, the run log or the model; logs say `harness-login` with the
  sign-in's state.
- **Not here.** Outside the workspace container, or with an image older than this code (no
  `POLVO_HARNESS_LOGIN_UID`), the page says why and offers pasting a token.

### Recreate the whole project, never one service

After any change (a new image, an edited env file), run `docker compose up -d` for the **whole
project**. Never `docker compose up -d workspace` or `--force-recreate workspace` alone: `test-db`
joins the workspace's namespace by container id, so a workspace recreated on its own leaves it
stopped ("No such container") until the next whole-project `up -d` (spike S4). Seen on the
homelab: after `up -d --force-recreate workspace`, `test-db` kept the old namespace alive and
stayed healthy in it, and the API got `ECONNREFUSED 127.0.0.1:5442` for an hour. The watchdog now
also exits when nothing has listened on 4420 for 30 s after the API was seen there, so `test-db`
shows as exited instead of healthy. If you did recreate the workspace alone, run
`docker compose up -d` (or `docker compose up -d --force-recreate test-db`) to bring it back.

What already handles itself: when the workspace restarts in place (a crash or `docker restart`;
tested with `kill -9` of the API process), `test-db`'s watchdog sees the namespace go and exits, and its restart policy
rejoins the new one. The API does not wait for it: when `test-db` does not answer at start it runs
without test databases (the log says `test databases unavailable`, and a run gets a
`test_db_unavailable` notice instead of `POLVO_TEST_DATABASE_URL`) and keeps trying, after 1, 2,
5, 10, 30 s, then every 60 s, until it does (`test databases: started after retrying`). On Docker
Desktop, after `kill -9` of the API (twice) and a `docker restart`, `/health` answered again after
3 to 4 s and the test databases were back within about 10 s. `docker kill` or `docker stop` of the
workspace is a deliberate stop: nothing restarts, and `docker compose up -d` starts it again.

### Same path for Sandcrab

[Sandcrab](../sandcrab/README.md) runs on the host and mounts a folder by its host path, and
polvo hands it the paths it sees inside its container. So before polvo can use it
(`POLVO_ISOLATION=sandcrab`), polvo's data and its harness CLIs must be host folders bound at the
same path on both sides. `compose.sandcrab.yaml`, on top of `compose.yaml` (and
`compose.postgres.yaml` on Postgres), does that:

- `/var/lib/polvo` and `/opt/polvo-harness` on the host, bound at the same paths, instead of the
  two volumes. The paths are fixed: another host path would break the rule. A missing folder is
  an error at start, never an empty folder.
- `/run/sandcrab-server` bound read-only at the same path: the server's socket folder, not the
  socket file, so a server restart does not lose it. It sits on top of the `/run` tmpfs, like
  `/run/polvo-tmp`. Docker makes the folder when it is missing (after a reboot polvo may start
  before the server). No extra group: the socket's group is polvo's own gid.
- `POLVO_ISOLATION` from `.env`: `sandcrab` when unset, the only mode of a server install (#572).
  The API still refuses `none` in the container, and `polvo` refuses the internal `users` value
  in a server install's `.env` (only the installer's first start runs on it).

It is opt-in: `.env`'s `COMPOSE_FILE` names it, which a plain `docker compose` in the stack's
folder reads, and `bin/polvo` and `install.sh` read too (polvo adds it to every compose call,
passes the folder to backup and restore, and checks the folders instead of the volumes). Without
it nothing changes: the named volumes, and `compose.yaml`'s `POLVO_ISOLATION=users`, the
internal value of the stacks with no Sandcrab (an install made as a normal user, CI's image smoke,
the isolation suite, the development stack).

Limits: Linux with rootful Docker. One stack per host can use it, since the paths are fixed; a
development or test stack on the same host stays on volumes. `install.sh` ships the file in every
install, and a server install ([On a server](#on-a-server-root-on-linux)) runs on it from the
start, with `POLVO_LAYOUT=host-folders` in `.env`; nothing below is needed there, and `polvo
sandbox on` does [Turning Sandcrab on](#turning-sandcrab-on) and the Sandcrab service in one
command. The move below is for a stack on volumes, by hand or made by `install.sh` as yourself;
`install.sh` does not move an install onto it, and a re-run of `install.sh` as yourself keeps the
layout `.env` names. Not tested: Postgres with the overlay (only SQLite has run on it), a server
install on a real server (only with stubs), and a host reboot (the order Docker, the Sandcrab
server, polvo).

#### The move, once

A maintenance window: polvo is stopped while the volumes are copied. How long depends on the
disk and the number of files, which step 1 prints. Done on a live server (2026-11-27, SQLite):
the copy kept owners, modes, hard links and extended attributes.
The volumes are copied, never moved or changed: they stay as the way back. As root on the host,
in the stack's folder (the one that holds `compose.yaml`, `.env` and `polvo.env`). On an install
made by `install.sh`, the same, with `polvo stop` and `polvo start` (as the install's owner) for
the `docker compose` lines of steps 3 and 6:

```sh
# 0. The overlay beside compose.yaml, from a clone of the same version.
cp <clone>/deploy/workspace/compose.sandcrab.yaml .
test ! -e /var/lib/polvo && test ! -e /opt/polvo-harness && echo "both paths free"

# 1. What the stack runs on now, read from the running workspace container.
ws=$(docker compose ps -q workspace)
project=$(docker inspect "$ws" --format '{{index .Config.Labels "com.docker.compose.project"}}')
docker inspect "$ws" --format '{{range .Mounts}}{{.Type}} {{.Name}} {{.Destination}}{{println}}{{end}}'
data=polvo_data; harness=polvo_harness      # the two volume names it printed
src_data=$(docker volume inspect -f '{{.Mountpoint}}' "$data")
src_harness=$(docker volume inspect -f '{{.Mountpoint}}' "$harness")
du -sh "$src_data" "$src_harness"; df -h /var/lib /opt      # room for a second copy?
find "$src_data" | wc -l                                    # files to copy

# 2. A backup, while it runs (bin/polvo installs: polvo backup).
POLVO_COMPOSE_FILE=$PWD/compose.yaml POLVO_CONFIG_DIR=$PWD POLVO_DATA_VOLUME=$data \
  POLVO_COMPOSE_PROJECT=$project bash <clone>/deploy/workspace/backup.sh --volume --full \
  --out /root/polvo-before-same-path.tar

# 3. Stop the whole project, and check that nothing has the volumes open.
docker compose stop
docker ps -q --filter volume="$data" --filter volume="$harness"     # must print nothing

# 4. Copy: owners and modes, numeric ids, hard links, xattrs and ACLs, times.
cp -a "$src_data" /var/lib/polvo
cp -a "$src_harness" /opt/polvo-harness

# 5. Compare the copies with the volumes: owner, group, mode, links, type, size, time, path.
list() { (cd "$1" && find . -printf '%U %G %m %n %y %s %T@ %p\n' | LC_ALL=C sort); }
diff <(list "$src_data") <(list /var/lib/polvo) && echo "data: same"
diff <(list "$src_harness") <(list /opt/polvo-harness) && echo "harness: same"
#    and the extended attributes, where python3 is installed:
xattrs() { python3 -c 'import os, sys
r = sys.argv[1]
for d, ds, fs in os.walk(r):
    for p in [d] + [os.path.join(d, f) for f in fs]:
        for a in sorted(os.listxattr(p, follow_symlinks=False)):
            print(os.path.relpath(p, r), a, os.getxattr(p, a, follow_symlinks=False).hex())' "$1" | LC_ALL=C sort; }
diff <(xattrs "$src_data") <(xattrs /var/lib/polvo) && echo "data xattrs: same"

# 6. Point the stack at the folders. SQLite (no COMPOSE_FILE line in .env yet):
grep '^COMPOSE_FILE=' .env
echo 'COMPOSE_FILE=compose.yaml:compose.sandcrab.yaml' >> .env
#    On Postgres, change the line to compose.yaml:compose.postgres.yaml:compose.sandcrab.yaml.
docker compose config --quiet && docker compose up -d --wait

# 7. Check it.
ws=$(docker compose ps -q workspace)
docker inspect "$ws" --format '{{range .Mounts}}{{.Type}} {{.Source}} {{.Destination}}{{println}}{{end}}'
#    bind /var/lib/polvo, bind /opt/polvo-harness, bind /run/sandcrab-server, and no volume
docker compose logs workspace | grep '"database opened"'
docker compose exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs db-user-count
docker compose exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify
```

Then sign in and run an agent once. Never `chown` the folders: they keep the volumes' numeric
owners (polvo is 60999, each run user its own uid), and the entrypoint refuses a data folder that
is not polvo's. A copy taken while the stack runs is not consistent (SQLite's `-wal` file changes
under it): only after `docker compose stop` has returned.

If anything looks wrong, go back (below) to the volumes: they are the fallback, not a restore.

After the move, backups and restores read the folder: `polvo backup` does it by itself; by hand
pass `POLVO_DATA_VOLUME=/var/lib/polvo` to `backup.sh` and `restore.sh` (with
`compose.sandcrab.yaml` beside `compose.yaml`, which they then add to their compose calls).

#### The way back to volumes

To the volumes as they were at the move. Whatever changed since (chats, memory, checkouts) is in
the folders, not in them:

```sh
docker compose stop
#    .env: COMPOSE_FILE as it was: delete the line on SQLite, compose.yaml:compose.postgres.yaml
#    on Postgres.
docker compose up -d --wait
```

Keeping what changed: copy the folders into a new volume and run on that (the old one stays as it
was):

```sh
docker compose stop
docker volume create polvo_data_2       # bin/polvo installs add: --label org.polvera.polvo.install=<POLVO_INSTALL_ID of .env>
dst=$(docker volume inspect -f '{{.Mountpoint}}' polvo_data_2)
cp -a /var/lib/polvo/. "$dst"/
diff <(list /var/lib/polvo) <(list "$dst") && echo "same"
#    .env: POLVO_DATA_VOLUME=polvo_data_2, and COMPOSE_FILE as above.
docker compose up -d --wait
```

The harness volume can stay the old one: it holds only the CLIs, which the plugin's page installs
again. The folders are left in place either way; remove them once you are sure
(`rm -rf /var/lib/polvo /opt/polvo-harness`, cannot be undone).

#### Turning Sandcrab on

On a server install, `sudo polvo sandbox on` does all of this, the Sandcrab service included
([The polvo command](#the-polvo-command)); there is no way back to a mode without it in the
container (`polvo sandbox off` is refused). By hand: with the overlay in place,
`POLVO_ISOLATION=sandcrab` (or no line) in `.env` and `docker compose up -d`. The Sandcrab server must run with polvo's folders as mount roots first
([deploy/sandcrab](../sandcrab/README.md#phase-2-polvos-data-folders-as-mount-roots)).

```sh
echo 'POLVO_ISOLATION=sandcrab' >> .env     # or change the line that is there
docker compose up -d --wait
docker compose logs workspace | grep 'sandcrab: harness runs start in Sandcrab sandboxes'
docker compose exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify
#    ... Sandcrab: reachable, self-test passed (...)
#          pass  polvo-site in a sandbox: it runs, so agents can build pages.
```

Then each harness run starts in a sandbox of its own, and Settings › About says so. What a
sandbox holds and what it does not wall off: [docs/security.md](../../docs/security.md#sandcrab-sandboxes-one-per-harness-run).

- **No fallback.** Under `sandcrab` the API does not start when the server cannot be reached,
  refuses polvo, is incompatible or has no passed self-test for the template; the log says what to
  check. Fix the server; there is no other mode in the container.
- **Its settings** go in `polvo.env`, all optional: `POLVO_SANDCRAB_SOCKET`,
  `POLVO_SANDCRAB_TEMPLATE`, `POLVO_SANDCRAB_OWNER` ([apps/api](../../apps/api/README.md#configuration)).
  A second stack that uses the same Sandcrab server must set its own `POLVO_SANDCRAB_OWNER`: at
  start and stop polvo destroys every sandbox with its owner label.
- **A Sandcrab restart** ends the runs in flight, each with one error ("… was lost: its sandbox
  went away …"); the next run works. Stop polvo's runs first, or pick a time with none.
- **A polvo restart** destroys its own sandboxes; the chat shows "The app restarted while this
  run was active".
- **Pages.** At start polvo copies the page toolchain into `/opt/polvo-harness/polvo-site/` and
  tries `polvo-site` in a sandbox. When that fails, the API starts anyway, its log has
  `sandcrab: polvo-site cannot run in a sandbox`, and `polvo verify` fails with the reason
  ([docs/pages.md](../../docs/pages.md#where-polvo-site-comes-from)). An image built before the
  toolchain was added has none: rebuild it.

### Settings Compose reads

**The agent's computer** is switched in `polvo.env`, not in the compose `.env`: set
`POLVO_COMPUTER=on` there, run `docker compose up -d` for the whole project, then `polvo verify`
and look for "Agent's computer: passed.". Off again: `POLVO_COMPUTER=off` (or remove the line) and
`docker compose up -d`. What it gives agents, the steps around it and the risks:
[docs/security.md](../../docs/security.md#the-agents-computer).

Every variable `polvo.env` may hold, with its type, default and what a bad value does, is in
[apps/api/README.md](../../apps/api/README.md#configuration). A bad value stops the API at boot
with code 2, and every problem is listed together in `docker compose logs workspace`.

In the shell or in `.env` beside `compose.yaml` (not in `polvo.env`):

| Variable | Default | What |
| --- | --- | --- |
| `POLVO_VERSION` | none, required | The image tag: a release's version when pulling, anything (like `dev`) when building here. |
| `POLVO_IMAGE` | `ghcr.io/polvera-org/polvo` | The image name. |
| `POLVO_IMAGE_DIGEST` | empty | `sha256:...` from the release's job summary: pins the pulled image, so `POLVO_VERSION` alone cannot change what runs. Leave empty when building here. |
| `POLVO_BUILD` | empty | Build id passed to `docker compose build` (`version.json`, image label). The image also sets it as an environment variable, which the API reports as `/api/about`'s `build`. |
| `POLVO_START_PERIOD` | `600s` | How long the workspace may take to start before failed health checks count (the migrations of a first start on a slow host). `polvo start`, `upgrade` and the installer wait that long, then three failed checks. |
| `POLVO_HOST_PORT` | `4420` | Host port of the app, on `127.0.0.1`. Change `POLVO_PUBLIC_URL` with it. |
| `POLVO_HOST_PAGES_PORT` | `4430` | Host port of published pages, on `127.0.0.1`. Change `POLVO_PAGES_URL` with it. |
| `POLVO_HOST_VOICE_PORT` | `4440` | Host port of the voice listener, on `127.0.0.1`. Read only with `compose.voice.yaml` (polvo.env sets `POLVO_VOICE_URL`). |
| `POLVO_NET_SUBNET` | `172.30.44.0/24` | The stack's bridge network. Change it, and the gateway, when it collides with a network of yours or with another polvo stack on the same runtime (`docker network inspect`). |
| `POLVO_NET_GATEWAY` | `172.30.44.1` | Its gateway: every request through a published port comes from it. |
| `POLVO_TRUSTED_PROXY` | `POLVO_NET_GATEWAY` | The API's trusted proxies. The API refuses loopback in the container, `192.168.65.1` and anything wider than /24. |
| `POLVO_MEMORY` | `6g` | The container's memory cap (`/tmp`, 2 GB of tmpfs, counts against it). |
| `POLVO_SANDBOX_MEMORY_MB` | `2048` | Memory of each sandbox under `sandcrab` isolation, in MB (512 or more). `polvo sandbox on`, `polvo sandbox repin` and `polvo upgrade` write it into the installed template (its `version` is raised once, when the value changes) and size a run limit polvo set with it; a `POLVO_MAX_RUNS` set by hand is kept. |
| `POLVO_CPUS` | `0` (no cap) | A CPU cap, like `2`. |
| `POLVO_CONFIG_DIR` | `.` | Folder of `polvo.env`, `postgres.env` and `test-postgres.env`. |
| `POLVO_DATA_VOLUME` | `polvo_data` | Volume mounted at `/var/lib/polvo`. Not used with `compose.sandcrab.yaml`. |
| `POLVO_HARNESS_VOLUME` | `polvo_harness` | Volume mounted at `/opt/polvo-harness`, so installed CLIs survive recreation. Not used with `compose.sandcrab.yaml`. |
| `POLVO_ISOLATION` | `sandcrab` | Read only with `compose.sandcrab.yaml`: `sandcrab` ([Same path for Sandcrab](#same-path-for-sandcrab)). `users` there is the installer's first start only, refused by `polvo` after it. |
| `POLVO_PG_VOLUME` | `polvo_pgdata` | The live database's volume (an older install's existing one has this name). |
| `POLVO_PG_IMAGE` | `pgvector/pgvector:0.8.0-pg17` | Image of `db` and `test-db`. |
| `POLVO_INSTALL_ID` | empty | The install's id (32 hex, written by `install.sh`): the value of the label `org.polvera.polvo.install` on every container and the network. Volumes get it from `install.sh`. Empty when you run compose by hand. |

Fixed in `compose.yaml`, whatever `polvo.env` says: `POLVO_DATA_DIR`, `POLVO_WEB_DIST`,
`POLVO_HOST=0.0.0.0`, `POLVO_PORT=4420`, `POLVO_PAGES_PORT=4430`, `POLVO_VOICE_PORT=4440`, `POLVO_ISOLATION=users` (the
internal value without Sandcrab; with `compose.sandcrab.yaml`, `sandcrab` from `.env`).
`POLVO_WORKSPACE` is set only by the entrypoint. `POLVO_ISOLATION=none`, the explicit unsafe option
(design 14, amendment 2), exists only for the by-hand host path with `POLVO_UNSAFE_NO_ISOLATION=1`;
the API refuses it inside the container, with or without that flag.

A second stack next to this one (a development stack, a test run) needs its own project name
(`docker compose -p <name>`), host ports, subnet and volume names.

### Which runtime

Address the runtime explicitly; never change the user's current context (`docker context use`)
for polvo (design 14, amendment 5):

```sh
docker --context desktop-linux compose up -d       # one command
DOCKER_CONTEXT=colima docker compose up -d         # or the variable
DOCKER_HOST=unix://<the runtime's socket> docker compose up -d
```

`docker context ls` lists the contexts. Checked so far only on Docker Desktop for Mac (arm64).

## Install

`install.sh` puts polvo on a Mac or a Linux machine, isolated (`POLVO_REQUIRE_ISOLATION=1` in the
`polvo.env` it writes, so the API refuses to start when the walls do not hold): as root on a Linux
server, each agent run in a Sandcrab sandbox ([On a server](#on-a-server-root-on-linux)); as yourself,
without Sandcrab sandboxes, each agent run as its own user inside polvo's container (the end
says so in one line). Windows is not supported yet. Read the script before you run it. From a clone:

```sh
deploy/workspace/install.sh --dry-run    # every action printed, nothing changed
deploy/workspace/install.sh              # asks before anything that changes your machine
```

Run it as yourself, not as root or with `sudo`: it installs into your HOME and asks for `sudo`
itself only to install Docker on Linux, after your yes. On macOS root is refused unless
`--allow-root`. On Linux, root (`sudo bash install.sh`, or `curl … | sudo bash`) is a different
install: polvo as the server's service, in `/opt/polvo`, with its data in host folders and the
option of a Sandcrab sandbox per agent run ([On a server](#on-a-server-root-on-linux); the guide
for it is [docs/install.md](../../docs/install.md)). An install as yourself on Linux says so in
one line.

Where the files come from, said on the `files` step of every run: the clone only when the script
you run is that clone's own `deploy/workspace/install.sh`; else, on a re-run, the source the install
recorded; else the release. A script piped into `bash` (`curl … | bash`), a downloaded copy and a
release's own `install.sh` never take files from a folder around them, even inside a clone: a
clone's files are installed without the release checks below, and a folder above your download
or your current directory may be anyone's. `--source <clone dir>` installs from a clone
explicitly.

From a release, the script fetches its files from `POLVO_RELEASE_BASE_URL` (default
`https://github.com/polvera-org/polvo-bot/releases/download`) + `/v<version>/` (see
[Releases](#releases)), and checks them before anything is installed:

1. a release's own `install.sh` checks every other file it fetches (the eleven other files of an
   install, and on a server the four Sandcrab files too) against the sums built into it, and pins
   the image by the digest built into it. For another version (`polvo upgrade <version>`,
   `--version`), the files are checked against the sums built into that release's `install.sh`.
   Those come from the same place as the files, so they catch files swapped without their
   `install.sh`, not a release replaced whole: only the signature (3) does that;
2. every file against the release's `SHA256SUMS` (from the same place, so this only catches a
   broken download);
3. with the GitHub CLI (`gh`) installed, the signature: `gh attestation verify SHA256SUMS
   --bundle SHA256SUMS.sigstore.json` must show it was made by `.github/workflows/image.yml` on
   the tag `v<version>`, on a GitHub-hosted runner. A failure stops the install
   (`--allow-unverified` goes on with the checksums only). Without `gh`, or with a `gh` older than
   2.49 (no `attestation` command; Ubuntu 24.04's own package is 2.45), it says plainly that the
   signature was **not** checked. The check with `--bundle` needs no `gh` login (tried with gh
   2.83 in the rc.1 live QA).

`polvo upgrade` without `--digest` reads the image digest from a first download of the release's
`install.sh`, which none of these checks cover, and passes it with `--digest-from-release`. After
the checks above, that digest must be the `DEFAULT_DIGEST` of the `install.sh` just fetched and
checked (it is in `SHA256SUMS`, so the signature covers it); else the install stops with both
digests named and nothing installed. So a host that serves one `install.sh` to the first request
and another to the second cannot choose the image. A `--digest` you give yourself is yours (a
re-pin), and is not compared.

A release install with no image digest (neither built in, nor `--digest`, nor in `.env` for that
version) is refused: a tag alone can be moved. `--allow-unpinned` installs by tag anyway.

### What it does, in order

1. **Platform.** macOS or Linux, arm64 or amd64; anything else stops.
2. **Runtime.** The first that works, used as it is: the install's own recorded one on a re-run;
   then `docker` at your current endpoint (`DOCKER_HOST`, else your current context: Docker
   Desktop, Colima, OrbStack, Rancher Desktop, Docker Engine) with Compose v2 2.17 or newer; then
   Podman (its machine on a Mac, `podman.socket` on Linux) with a Compose v2 (`docker compose`
   or a standalone `docker-compose`; `podman-compose` is refused). OrbStack, Rancher, Podman, Lima,
   snap Docker and rootless runtimes get a warning; rootless on Linux also needs 62100 ids in
   `/etc/subuid`. Installed but not running: it says how to start it and stops (exit 3), or waits
   when you say so (`--wait-runtime`). Running, but its socket refuses you (Linux, not in the
   `docker` group): it says that and how to get access, and stops (exit 3) without waiting. It
   never starts or stops a runtime it did not install.
3. **No runtime at all.** It explains the choices and installs one only after your yes, typed at
   the prompt (Enter takes the suggested one, which the prompt names; a terminal closed without
   an answer is `none`) or given as `--install-runtime=<choice>`; `--yes` alone never installs a
   runtime. On Linux, get-docker then asks once more before it runs Docker's script with sudo. On
   macOS that answer is the only question: Enter at `(Enter: colima)` runs the `brew install`
   below at once.
   - macOS, `colima`: `brew install colima docker docker-compose`, then
     `colima start polvo --activate=false --ssh-config=false --runtime docker --cpu <n> --memory <n>
     --disk 40` (half the Mac's CPUs and memory, 2-4 CPUs, 4-8 GB). A profile of its own; your
     current context does not change. `~/.ssh/config` is compared before and after start and put
     back exactly when an older Colima without `--ssh-config` edited it. Refused when a `docker` is
     already on PATH (Homebrew's would shadow it). Needs Homebrew; it does not install Homebrew.
   - macOS, `docker-desktop`: `brew install --cask docker-desktop`, or without Homebrew it opens
     the download page. You accept its licence in its window (free for personal use, education
     and companies under 250 employees and $10M revenue); then run the installer again (exit 4).
   - The Mac default is the constant `MAC_RUNTIME_DEFAULT` at the top of `install.sh`: `auto`
     (Colima when Homebrew is there, else Docker Desktop). Owner decision D4 is open; set it to
     `colima` or `docker-desktop` to fix the choice.
   - Linux, `get-docker`: refused when any Docker, Podman, `docker.io`, `podman-docker` or snap
     Docker is present. It downloads `https://get.docker.com` to a temp folder and prints its
     path, size and sha256 (for your records: Docker publishes no checksum to compare it with).
     Nothing of it runs before your yes, typed at the prompt (read the file from another terminal
     first) or given as `--install-runtime=get-docker`; then `sudo sh <file>`. The download is
     removed when the installer exits. It does not add you to the `docker` group (that is root on
     the machine; your call): it prints the two ways on (`sudo usermod -aG docker <you>` and a new
     login, or rootless Docker) and stops (exit 4).
4. **Ownership.** Before anything is written: a container or network of the Compose project
   (`--project`, default `polvo-ws`), or a volume of its three names, that this install did not
   create stops it with exit 6 and nothing changed. A first install creates its own id
   (`POLVO_INSTALL_ID` in `.env`); everything it makes carries the label
   `org.polvera.polvo.install=<id>`. So an existing stack of the same name (an older stack's project
   is `polvo` with the volume `polvo_pgdata`; a folder called `polvo` gives a hand-run Compose
   project that name too) is never adopted, stopped or removed: choose another `--project`. An
   install made before labels existed is kept as it is (`POLVO_INSTALL_LEGACY=1`), with a
   warning; its unlabelled volumes are never deleted by `polvo`. Such an install claims an
   unlabelled container only when Compose made it from its own install dir (the label
   `com.docker.compose.project.working_dir`), and an unlabelled network only under its own Compose
   name (`<project>_polvo_net`); any other unlabelled container in the project is refused, with
   the way on (remove it yourself when it is this install's, else another `--project`). When the
   runtime cannot list containers, networks or volumes, or lists one it then cannot read, the
   installer stops (exit 1, or 6 for the unreadable one) instead of taking that as "nothing
   there".
5. **Resources.** The runtime's memory sizes `POLVO_MEMORY` (three quarters, 2 to 6 GB) and
   `POLVO_MAX_RUNS` (4 at 6 GB, 2 at 4-5 GB, else 1); a warning below 6 GB of memory or 20 GB free
   on the install's disk.
6. **Install dir** (`--dir`, default `~/.polvo`, or `POLVO_HOME`): mode 0700. A non-empty folder
   that is not a polvo install is refused.
7. **Files**: `compose.yaml`, `compose.postgres.yaml`, `compose.sandcrab.yaml`,
   `compose.voice.yaml`, `seccomp.json`, the three `*.example` templates, `install.sh`,
   `backup.sh`, `restore.sh` and `bin/polvo` (`SHIPPED_FILES` in `install.sh`), from the clone or
   the release. A file that is already the same is not written again.
8. **Ports**: 4420 and 4430 on 127.0.0.1 (`--port`, `--pages-port`), and 4440 for the voice
   listener (`POLVO_HOST_VOICE_PORT` in `.env`) only when polvo.env sets `POLVO_VOICE_URL`. A port
   something else listens on is left alone; the next free one is offered (taken with `--yes`). The stack's
   network: 172.30.44.0/24, or the next free 172.30.50-59.0/24 when another Docker network has it
   (`--subnet`). A host route that overlaps it (a VPN, a LAN; `ip route` on Linux, `netstat -rn`
   on a Mac) gets a warning.
9. **Settings**: `.env` (what Compose reads, plus how `polvo` reaches the runtime:
   `POLVO_DOCKER_CONTEXT` or `POLVO_DOCKER_HOST`, `POLVO_RUNTIME_CLI`, `POLVO_COMPOSE`,
   `POLVO_SOURCE` and `POLVO_INSTALL_ID`; on Postgres also `POLVO_PG_VOLUME` and
   `COMPOSE_FILE=compose.yaml:compose.postgres.yaml`). No secrets in it. The database: SQLite in
   the data volume for a new install, Postgres with `--postgres`; an existing install keeps its
   own (Postgres when `postgres.env` is in its folder), and `--postgres` on a SQLite install is
   refused before anything changes (moving one: [Database](#database)). Every value is checked first
   (`--version` like `1.2.3`, `--image` of `a-z0-9.:/_-`, `--subnet` four octets ending `.0/24`,
   no control character anywhere), so none can add a line to `.env`.
10. **Secrets**, once: `polvo.env` and `test-postgres.env` (and `postgres.env` on Postgres), mode
   0600, from the templates, with `openssl rand` for the database passwords (the test server's,
   and the live one's on Postgres, whose `DATABASE_URL` it writes into `polvo.env`; on SQLite that
   line stays commented out), `BETTER_AUTH_SECRET`, `CREDENTIALS_MASTER_KEY` and
   `POLVO_SETUP_TOKEN`. Never printed, never on a command line. Never rewritten: a re-run keeps
   them, and stops when only some of them are there.
11. **Image, volumes, start**: `polvo pull` (the image by version, plus `@digest` when pinned),
    then the volumes (`<project>_data`, `_harness`, and `_pgdata` on Postgres) when missing,
    labelled with the install id, then `polvo start`, which waits for `/health`. When the API refuses to boot
    because its self-test of the walls failed (`POLVO_REQUIRE_ISOLATION=1`), the stack is stopped
    and the exit is 5, so `restart: unless-stopped` does not loop it; any other failed start is
    stopped too (exit 1).
12. **Verify**: `polvo verify`. A failure stops the stack and exits 5.
13. **Finish**: opens `http://localhost:<port>` (`open` on a Mac, `xdg-open` with a display;
    `--no-open` skips it) and says where the one-time setup code is: the `POLVO_SETUP_TOKEN` line
    of `<install dir>/polvo.env`.

The `polvo` command is not put on your PATH and no shell file is edited; the installer prints the
line to add (`export PATH="$HOME/.polvo/bin:$PATH"`).

### What it never touches

It addresses the runtime per process (`DOCKER_CONTEXT=<name>` or `DOCKER_HOST=<socket>` in the
environment of each call), so it never runs `docker context use`, never edits
`~/.docker/config.json`, `~/.ssh/config` or a shell rc file, never installs a second runtime next
to one you have, never starts, stops, upgrades or prunes a runtime it did not install, never runs
`sudo` without your yes, and never kills what holds a port. Containers, networks and volumes it
did not create are not touched, even when they have its project's or volumes' names (step 4):
`install.sh` stops with exit 6, and every `polvo` command that starts, stops, upgrades, restores or
removes anything refuses. Compose settings exported in your shell (`COMPOSE_PROJECT_NAME`
and every variable of [Settings Compose reads](#settings-compose-reads)) are ignored by `polvo`:
`.env` in the install dir is its only source.

### On a server (root on Linux)

As root on Linux, `install.sh` installs polvo as the server's service. The guide for the person
installing it (the questions, the proxy or Tailscale, the claim, the sandbox, troubleshooting) is
[docs/install.md](../../docs/install.md); this is what differs from the steps above.

- **Fixed paths.** The install is `/opt/polvo` (`--dir` is refused), the command is linked as
  `/usr/local/bin/polvo` (left alone, with a warning, when something else is there), and the data
  is in the host folders `/var/lib/polvo` and `/opt/polvo-harness`: `.env` gets
  `COMPOSE_FILE=compose.yaml:compose.sandcrab.yaml`, `POLVO_LAYOUT=host-folders` and, for the
  first start only (`polvo start --before-sandbox`: the container makes the folders Sandcrab
  mounts), `POLVO_ISOLATION=users` ([Same path for Sandcrab](#same-path-for-sandcrab)). No volume is made.
  The folders are made root 0755 before the first start, and the entrypoint gives them to polvo.
  A non-empty one that no install here recorded stops it (exit 6), as does a non-empty
  `/opt/polvo` that is not a polvo install, or an install there without
  `POLVO_LAYOUT=host-folders`; all before any question or change. SQLite only: `--postgres` is refused.
- **Before anything changes**, it reads: the host's memory (`/proc/meminfo`) for `POLVO_MEMORY`
  and `POLVO_MAX_RUNS`, the free disk on Docker's root and on `/var/lib` (under 5 GB stops it,
  under 20 GB warns), whether `github.com` (a release install only) and `ghcr.io` answer over
  HTTPS, and the ports.
- **Two questions** (`--public-url`, `--pages-url`), then one summary and
  `Go ahead? [Y/n]`. The addresses go into `polvo.env` as `POLVO_PUBLIC_URL` and
  `POLVO_PAGES_URL`; polvo itself still listens on `127.0.0.1` only. With no terminal every
  default and the flags are taken (`--yes` does the same on a terminal); Docker is still installed
  only with `--install-runtime=get-docker`, and then run as root, with no `sudo`, and the install
  carries on.
- **The sandbox** is the only mode (#572). `polvo sandbox check` (run from the release's own
  `polvo`, fetched to a temp folder and checked against the sums in `install.sh`) must say yes and
  this `install.sh` must have the release's pins (a clone's has none); otherwise the install stops
  before any change (exit 1) with the reason and the way to `none`, outside the container only.
  `--sandbox no` is refused the same way, on a first run or a second. Under 3.5 GiB of memory one
  warning says one run at a time is what fits. After the first start and the wall check it is
  turned on with `polvo sandbox on --yes`, and `POLVO_MAX_RUNS` is sized so `POLVO_MEMORY` plus
  `POLVO_SANDBOX_MEMORY_MB` (2 GB by default) a run fits in memory (1 to 2); `.env` records the
  value written as `POLVO_MAX_RUNS_AUTO`, so `polvo sandbox on` may size it again (never a value
  set by hand; it warns in one line when the value it keeps is above the formula's). When `polvo
  sandbox on` fails, the install fails with its reason (exit 11), polvo is stopped and no final
  block is printed; `.env` keeps `users`, which polvo refuses until `sudo polvo sandbox on` (or a
  second run of the installer) turns the sandbox on.
- **Web Push keys**: when `POLVO_PUBLIC_URL` is `https://`, made once by the image (`polvo.mjs
  vapid-keys` in a container with no network) into `polvo.env`, never printed.
- **The end** prints the URL, the pages address, the isolation, a warning while polvo is not
  claimed, the claim URL, the setup code (only when stdout and stderr are both a terminal, so it
  never lands in a kept log) and the next steps.
  A second run of an older version is refused, release candidates included (`0.2.0-rc.1` <
  `0.2.0-rc.2` < `0.2.0`, polvo's own order). The text, word
  for word: [docs/install.md, "When it ends"](../../docs/install.md#when-it-ends).

The flags `--public-url`, `--pages-url` and `--sandbox` are refused (exit 2) in an install as
yourself. `POLVO_SERVER_ROOT`, counted only with `POLVO_INSTALL_TEST=1`, puts every server path
under a test folder.

### Flags

| Flag | What |
| --- | --- |
| `--dir <path>` | Install dir (default `~/.polvo`). Refused on a server, which is `/opt/polvo`. |
| `--version <v>`, `--digest sha256:<hex>`, `--image <name>` | What to run. Default: the clone's `API_VERSION`, or the release's. |
| `--project <name>` | Compose project, and the volume prefix (default `polvo-ws`). A second install on one runtime needs its own, plus its own ports and `--subnet`. A project or volume of that name that this install did not create is refused (exit 6). |
| `--port`, `--pages-port`, `--subnet` | See step 8. |
| `--postgres` | A new install on Postgres (`compose.postgres.yaml`, `postgres.env`, the volume `<project>_pgdata`) instead of SQLite in the data volume. An existing install keeps its database; on a SQLite one the flag is refused. Refused on a server. |
| `--public-url <url>`, `--pages-url <url>` | A server only: the addresses polvo is reached at ([On a server](#on-a-server-root-on-linux)). `localhost` (the default), a name (served as `https://`) or `https://<name>[:port]`; `http://` only for `localhost` and `127.0.0.1`. The pages address must be another origin. |
| `--sandbox yes\|no` | A server only: each agent run in a Sandcrab sandbox of its own. `yes` where the host cannot run it is refused before any change (exit 1). |
| `--install-runtime=colima\|docker-desktop\|get-docker\|none` | Your consent to install that runtime when none is there. |
| `--wait-runtime[=<secs>]` | Wait for an installed runtime to start (default 300 s). |
| `--source <clone dir>\|release` | Where the files come from (default: see [Install](#install)). Files from a clone get none of the release checks. |
| `--yes`, `-y` | Yes to the questions about polvo's own dir, ports and files. Never to installing a runtime. With `--uninstall --delete-data` it is the yes to deleting the volumes (`--delete-data` is the ask); `--yes` alone never deletes data. |
| `--dry-run` | Print every action, change nothing. Read-only probes of the runtime still run. |
| `--no-open`, `--no-start` | Skip the browser; write files and settings only. |
| `--json` | One JSON line per step on stdout, `{"step":"…","status":"start\|ok\|skip\|warn\|ask\|fail\|finished","message":"…"}`; all other output on stderr; no questions. For the Mac app that will wrap this script. |
| `--uninstall [--delete-data]` | See [Uninstall](#uninstall). |
| `--delete-orphan-volumes` | With `--project`: delete the volumes a removed install left behind. See [Uninstall](#uninstall). |
| `--allow-unpinned` | A release install with no image digest (by tag only). |
| `--allow-unverified` | A release install although `gh` could not verify its signature. |
| `--allow-root` | macOS: run as root anyway (refused by default). On Linux, root is the server install. |

Exit codes: 0 done; 1 failed; 2 bad usage (also: root on macOS, an install dir of another user,
or a server flag in an install as yourself); 3 no usable runtime (none, declined or not running);
4 a runtime was installed and needs a step of yours, then a re-run; 5 the isolation check failed
(the stack was stopped, or the message says to stop it); 6 the Compose project or a volume of that
name exists and is not this install's (choose `--project`), or, on a server, a data folder or an
install in `/opt/polvo` that is not this server install's; 11 (a server) the sandbox could not be
turned on, so polvo was stopped.

Where the files come from, for mirrors: `POLVO_RELEASE_BASE_URL` (a release's files, above),
`POLVO_RELEASE_LATEST_URL` (where `polvo upgrade` with no version reads the newest release's
`install.sh`; default `https://github.com/polvera-org/polvo-bot/releases/latest/download`),
`POLVO_RELEASE_LIST_URL` (the list of releases that call reads instead on a pre-release install;
default `https://api.github.com/repos/polvera-org/polvo-bot/releases?per_page=100`; with
`POLVO_RELEASE_LATEST_URL` set and this one not, the latest one is read on a pre-release too) and
`POLVO_SANDCRAB_BASE_URL` (where `polvo sandbox on` downloads Sandcrab's archive; default
`https://github.com/polvera-org/sandcrab/releases/download`). The file checks do not change with
them: the sums built into `install.sh`, the signature, the Sandcrab archive's pinned sha256. The
image digest `polvo upgrade` pins is the one in the `install.sh` it read from
`POLVO_RELEASE_LATEST_URL`, so point that only at a mirror you trust.

Test hooks: `POLVO_TTY` (a file of answers instead of the terminal) counts only with
`POLVO_INSTALL_TEST=1`, so a file can never stand in for your yes; `POLVO_NONINTERACTIVE=1` turns
every question off (as with no terminal). `polvo` honours both the same way. Also only with
`POLVO_INSTALL_TEST=1`: `POLVO_SERVER_ROOT` (install.sh) and `POLVO_SANDBOX_ROOT` (polvo) put the
host paths under a test folder, and `POLVO_SANDCRAB_WAIT` shortens polvo's wait for the Sandcrab
socket.

### Run it again: repair

Running the installer again on an install of the same version is a repair: the files come again,
missing volumes are created, settings you changed in `.env` stay, the secrets are never rewritten,
and the stack is started. With another `--version` it hands over to `polvo upgrade`.

On a server, a second run shows what is installed and asks once: `Repair? [Y/n]` for the same
version; `Go ahead? [Y/n]` after listing what `--public-url`, `--pages-url` or `--sandbox` change
(a changed address restarts polvo; `--sandbox yes|no` runs `polvo sandbox on|off`); `Upgrade <old>
-> <new>? [Y/n]` for a newer release's `install.sh`, which then runs `polvo upgrade`, and refuses
the three flags on that run. An older release's `install.sh` is refused. A run cut short before
its settings were written starts over as a new install; one cut short after them is a repair, and
a sandbox that was chosen but not yet turned on stays off (`polvo sandbox on`).

## The polvo command

`<install dir>/bin/polvo`. It finds its install dir from where it is (or `POLVO_HOME`), and runs
only as the user who owns that dir: on a server that is root, so `sudo polvo …` (the link
`/usr/local/bin/polvo` is followed). It acts only on what carries this install's id: when the
project holds a container or network without it, `start`, `stop`, `restart`, `upgrade`,
`rollback`, `restore` and `uninstall` refuse and change nothing. A start that fails because the
API's boot self-test of the walls failed stops the stack and exits 5.

One command that changes the stack runs at a time on an install: `start`, `stop`, `restart`,
`upgrade`, `rollback`, `restore`, `uninstall`, `sandbox on|off|repin` and an `install.sh` run
(not `--dry-run`) take
`<install dir>/.polvo.lock`, and a second one stops with the pid of the first (exit 1). What one
of them runs itself (the `polvo start` of `install.sh`, the `install.sh` of `polvo upgrade`)
shares its lock. A lock whose pid no longer runs (after a `kill -9` or a crash) is taken over with
a warning; one with no pid in it is refused, with the `rm -r` to remove it.

| Command | What |
| --- | --- |
| `polvo start` | Pull the image when missing, `up -d --wait` for the whole project, wait for `/health`. Starts polvo's own Colima profile first when the installer created it. |
| `polvo stop` | Stop the containers (kept, with their volumes). |
| `polvo restart` | Stop, then start the whole project. |
| `polvo status` | The containers, and whether `/health` answers. |
| `polvo logs [workspace\|db\|test-db] [-f]` | The last 200 lines. |
| `polvo verify` | The isolation self-test, line by line ([Check the walls](#check-the-walls)). |
| `polvo doctor` | OS, runtime and endpoint, engine and Compose versions, image, ports, the database (SQLite or Postgres) and its volumes, free disk, the secret files' modes (never their content), health and the self-test. |
| `polvo pull` | The pinned image (and Postgres) when missing. |
| `polvo upgrade [version] [--digest sha256:…] [--no-backup] [--allow-unpinned]` | See [Upgrade](#upgrade). With no version: the newest published release (a release install), or the clone's version. |
| `polvo upgrade --branch vX.Y.Z [--sha <commit>] [--no-backup]` | A pre-release build of a version branch: the newest, or the one of that commit. See [Pre-releases](#pre-releases). |
| `polvo update-request` | Run by the `polvo-update` service, as root, on a server install: the upgrade the app asked for. See [Updates from the app](#updates-from-the-app). |
| `polvo rollback` | Back to the version before the last upgrade, then `/health` and `polvo verify` (a failure stops the stack, exit 5). Migrations are not undone; `polvo.env` stays as it is now, and so do `POLVO_ISOLATION` and `POLVO_MAX_RUNS_AUTO` in `.env`: a sandbox turned on or off since the upgrade stays so. With the sandbox on, the previous template is pinned again; Sandcrab itself is never downgraded. |
| `polvo sandbox check\|on [--yes]\|off\|repin\|status` | A server install only (root, Linux, host folders): each agent run in a Sandcrab sandbox of its own, its only mode. `check` exits 0, or 10 with the one sentence why not (ending with the way to `none`, outside the container only); `on` installs Sandcrab at this release's pin (archive by sha256, template image by digest), starts `sandcrab-server`, switches `POLVO_ISOLATION=sandcrab`, sizes `POLVO_MAX_RUNS` in `polvo.env` by the installer's formula (only while it is the value `POLVO_MAX_RUNS_AUTO` in `.env` records; a value set by hand, or the app's default of 4 when unset, is kept, with one warning when it is above the formula's), restarts and verifies; on a failure (exit 11) `POLVO_ISOLATION`, the run limit and `polvo.env` are put back as they were, a service it started is stopped again, and polvo is stopped when it had been switched or stopped, or was not on the sandbox yet (exit 1 when that stop fails); `off` is refused (the container has no mode without isolation); `repin` brings Sandcrab and the template to this release's pins (nothing when the sandbox is not on), failing the same way as `on`; `status` prints `state=on\|off supported=yes\|no sandcrab=<version\|none> template=<digest\|none>`. `polvo start`, `restart`, `upgrade` and `rollback` refuse `POLVO_ISOLATION=users` in a server install's `.env` (run `sudo polvo sandbox on`); the installer's first start alone runs on it. The steps are [deploy/sandcrab](../sandcrab/README.md)'s; what is installed is recorded in `.env` (`POLVO_SANDCRAB_*`, `POLVO_SANDBOX_*`). |
| `polvo backup [file] [--include-secrets] [--full]` | See [Backup and restore](#backup-and-restore). |
| `polvo restore <file> [--force] [--yes]` | The same; ends with `polvo verify`. |
| `polvo uninstall [--delete-data] [--yes]` | See [Uninstall](#uninstall). |

## Upgrade

```sh
polvo upgrade                                      # the newest published release
polvo upgrade <version>                            # a given one, such as 0.2.0-rc.1
polvo upgrade <version> --digest sha256:<digest>   # a given one, digest from the release notes
```

With no version, on a release install, it reads the newest published release's `install.sh`
(`<POLVO_RELEASE_LATEST_URL>/install.sh`, GitHub's `latest` redirect, not the API: no rate
limit), takes its `DEFAULT_VERSION` and `DEFAULT_DIGEST` without running it, and upgrades only
when that version is newer (`1.2.10` after `1.2.9`, `1.2.3` after `1.2.3-rc.2`); one without a
digest is refused. When none is published, or the machine is offline, it says so and changes
nothing. GitHub's `latest` never names a pre-release, so on an install of one (`0.1.0-rc.1`) it
reads GitHub's list of releases instead (`POLVO_RELEASE_LIST_URL`, the API), takes the newest tag,
pre-releases included, and reads that release's own `install.sh`
(`<POLVO_RELEASE_BASE_URL>/v<version>/install.sh`) the same way; when nothing newer is published
it says so and exits 0. `polvo upgrade <the installed version>` without `--digest` does nothing;
to repair an install, run its install command again.

With a version and no `--digest`, on a release install, it reads that release's own `install.sh`
(`<POLVO_RELEASE_BASE_URL>/v<version>/install.sh`) the same way: not run, its `DEFAULT_VERSION`
must be that version and its `DEFAULT_DIGEST` a digest, else nothing changes. The new release's
files are then checked by `install.sh` against the sums stamped into that same file, as on every
upgrade, and the digest read must be the one in the `install.sh` it fetched and checked
(`--digest-from-release`; so with no version too). A version not like `1.2.3` or `1.2.3-rc.1` is refused first. `--digest` skips the read;
so does `--allow-unpinned`, which asks for the tag alone.

In order: a backup (the database and the user data, no secrets: see
[Backup and restore](#backup-and-restore)) into `<install dir>/backups/pre-upgrade-<old>-to-<new>-<time>.tar`
(on Postgres, when the database is not running it is started for that; when it does not start,
the upgrade is refused and nothing changes; `--no-backup` is the explicit way past that, and says
so; on SQLite a stopped stack is backed up through a one-off container); a copy of
`.env`, `polvo.env`, the compose and seccomp files, the scripts and the Sandcrab files of
`sandcrab/` into `<install dir>/rollback/`;
the new version's files and settings (through `install.sh --no-start`, so secrets are untouched);
the new image pulled before anything stops; with the sandbox on (`POLVO_ISOLATION=sandcrab`),
polvo stopped and Sandcrab and the template brought to the new release's pins (`polvo sandbox
repin`'s steps; Sandcrab is never downgraded); `up -d --wait`, `/health` and `polvo verify`.
When that re-pin fails, it is a failed upgrade like the ones below: the previous version comes
back, its template pinned again (exit 12, `the sandbox could not be re-pinned: <why>`). When the
pull fails nothing has stopped and `.env` is put back. When start, health or verify fails, the
files from `rollback/` come back and the previous image starts again, then `/health` and `polvo
verify` on it: a failed wall check stops the stack (exit 5), and a start that fails is handled as
`polvo start`'s. Ctrl-C, a closed terminal or
a kill after the snapshot puts the files and `.env` back too (if the new version had started, run
`polvo start`). One command that changes the stack runs at a time on an install (see
[The polvo command](#the-polvo-command)). The migrations the new version ran are not undone, and nothing checks that the previous version runs on the migrated schema; the backup
taken first is the way back for the database (`polvo restore --force`). `polvo rollback` does the
switch by hand and keeps today's `polvo.env`. On an install from a clone, `polvo upgrade` with no
version takes the clone's. On a release install with a version, give the digest from the release
notes; without one the upgrade is refused unless `--allow-unpinned`.

### Exit codes

| Code | `polvo upgrade` |
| --- | --- |
| 0 | Upgraded, or nothing to do (the version is installed, nothing newer is published). |
| 1 | Refused or failed before anything stopped (a bad argument, a download, a pull, a lock). |
| 5 | Rolled back, and the previous version's wall check then failed: the stack is stopped. |
| 12 | The new version failed to start, its `/health` or its `polvo verify`, and the previous version runs again. |
| 13 | No pre-release build of that branch (or that commit) is published. |
| 14 | Refused: the target is older than the installed version and one of them is a pre-release (forward only). |
| 130 | Interrupted (Ctrl-C, a closed terminal): the files and `.env` are put back. |

### Pre-releases

```sh
sudo polvo upgrade --branch v0.5.0                  # the newest build of the branch v0.5.0
sudo polvo upgrade --branch v0.5.0 --sha 3f2a9c1    # the build of that commit (7 to 40 hex)
sudo polvo upgrade 0.5.0-pre.1287.g3f2a9c1b7d04     # a build by its full version
```

A pre-release is a build of a version branch, published by `.github/workflows/prerelease.yml` as
the GitHub pre-release `prerelease-<version>`, with `<version>` `X.Y.Z-pre.<N>.g<commit, 12 hex>`.
`--branch` reads GitHub's list of releases (`POLVO_RELEASE_LIST_URL`), takes that branch's builds,
and picks the one with the largest `N`, or with `--sha` the one whose commit starts with it (two
matches: refused as ambiguous); none is exit 13. Then it upgrades exactly as to a release: the
build's own `install.sh`, read and not run, gives the digest, and checks the files against its sums
and `prerelease.yml`'s signature on `refs/heads/vX.Y.Z`. Unlike a release, a pre-release is not
installed when the signature cannot be checked (no `gh`, or one older than 2.49): its
`prerelease-*` tag has no ruleset behind it, so anyone who can write to the repository could
publish one, and only the signature tells a build of the branch from one made up. The upgrade
fails before anything changes (`polvo upgrade` has no way around it; `install.sh` run by hand takes
`--allow-unverified`); install `gh` 2.49 or newer and run it again. A pre-release's own
`install.sh`, run once as below, is the exception: it is the file you checked before running it,
so without `gh` it says the signature was not verified and goes on, as for a release. A clone is
refused: it upgrades from its own checkout.

Pre-releases contain in-flight features that are guaranteed to introduce more bugs to your
experience. Stick to the official releases if you want the most stable version of Polvo.

**Forward only.** When the target or the installed version is a pre-release, an older target is
refused (exit 14): the database the newer version migrated is not undone. From a pre-release
install, `polvo upgrade` with no version upgrades to the official release once it is newer (`0.5.0`
after `0.5.0-pre.1287.g…`), and says until then how to go back now: restore the backup the
upgrade took first, `sudo polvo restore --force <install dir>/backups/pre-upgrade-<old>-to-<new>-<time>.tar`.

**First switch from a server on 0.4.0.** Its `polvo` predates pre-releases: it has no `--branch`,
and its `install.sh` would fetch `v<version>/`, which a pre-release does not have. Run the build's
own `install.sh` once instead; it finds the install, checks its own `polvo` and `install.sh`
against the sums built into it, and runs the upgrade with them (a backup first, a rollback on a
failure, as `polvo upgrade`), after which the installed `polvo` knows `--branch`. The release notes
of each build give its tag; check the file first:

```sh
curl -fsSLO https://github.com/polvera-org/polvo-bot/releases/download/prerelease-<version>/install.sh
gh attestation verify install.sh --repo polvera-org/polvo-bot \
  --signer-workflow polvera-org/polvo-bot/.github/workflows/prerelease.yml --source-ref refs/heads/v<X.Y.Z>
sudo bash install.sh
```

### Updates from the app

This release puts the server side in place for the app's update screen, which comes in a later
change: no part of the app writes a request or reads the status yet. Until then a request can be
written by hand (the format is below), as the owner of `/var/lib/polvo`. For the newest release:

```sh
owner=$(stat -c %u /var/lib/polvo)
sudo -u "#$owner" mkdir -p /var/lib/polvo/ops/upgrade
printf 'schema=1\nid=%s\nkind=release\n' "$(cat /proc/sys/kernel/random/uuid)" |
  sudo -u "#$owner" tee /var/lib/polvo/ops/upgrade/request >/dev/null
```

On a server install with systemd, `install.sh` puts two units in `/etc/systemd/system` and
enables both (the path unit started now, the service for boot): `polvo-update.path` watches
`/var/lib/polvo/ops/upgrade/request` (the container's `/var/lib/polvo/ops/upgrade/request`), and
starts `polvo-update.service`, which runs `polvo update-request` as root
(`journalctl -u polvo-update`). It also makes the status folder `/var/lib/polvo-update` (root's,
0755; read-only in the container at `/run/polvo-update`) with `helper.env`
(`schema=1`, `channel=1`, `repo=polvera-org/polvo-bot`), which says the helper is installed.
Without systemd, when a unit cannot be enabled, or when `/var/lib/polvo-update` is on another
filesystem than `/var/lib/polvo` (a data disk mounted there: `polvo update-request` would refuse
every request), there is no `helper.env`, the install says in one line that updating from the app
is off, and an upgrade is run on the server: `sudo polvo upgrade`. In that last case it installs
no units either (units an earlier install put there stay).

`polvo update-request` takes the request (a regular file owned by the folder's owner, at most 1
KiB) by moving it into the root-only folder `/var/lib/polvo-update/.requests` (it must be on the
same filesystem as `/var/lib/polvo`, so the move is a rename), and reads only a copy of its first
1025 bytes, which must be 1024 at most: a file the container still holds cannot grow under it. It
accepts only `key=value` lines:

```
schema=1
id=<uuid>
kind=release|prerelease
branch=vX.Y.Z            # kind=prerelease
sha=<12 hex>             # kind=prerelease: the build's commit
version=X.Y.Z[-rc.N]     # kind=release, optional: the newest release when absent
```

Anything else, an unknown or repeated key included, is refused, with one sentence and nothing
of the request echoed (the journal gets the reason, never the content), and the request is
removed. One case leaves it: when `/var/lib/polvo/ops` or its `upgrade` folder is a link, which is
never followed. The path unit then starts the service again until systemd stops it
(`start-limit-hit`), and the app's updates stop working; remove the link, then start it again:

```sh
sudo systemctl reset-failed polvo-update.path && sudo systemctl start polvo-update.path
```

The same `id` as the last request is not run twice. A `kind=release` older
than the installed version is refused too (from the app, only forward; `sudo polvo upgrade <version>`
can still go back to a release). It then runs `polvo upgrade` (with `--branch` and `--sha`, or the
version), and writes its progress and result to `/var/lib/polvo-update/status.json`:
`state` `running`, then `succeeded`, `rolled_back` (exit 12), `refused` (13, 14, or a bad request)
or `failed`; `step` (`resolve`, `backup`, `fetch`, `pull`, `start`, `verify`, `rollback`); the
`from` and `to` versions; whether the signature was `verified`; a `message`; `exitCode`; and the
last 40 lines of its output. Each write is made in `/var/lib/polvo-update/.requests` and renamed
in, so the container, which reads the folder, never sees a temporary file there. While it runs, `/var/lib/polvo-update/.holder` names its pid; a
request that arrives meanwhile waits for the next start. A run that stops half-way (killed, past
the service's 60 minute limit, or the machine went down) would leave the status at `running`:
`polvo update-request --recover`, the service's `ExecStopPost` and its run at boot (the service is
enabled for that), marks it `failed` (`The update was stopped before it finished. Polvo is on
<version> now; ...`), keeping the rest of it. A refused request that could not be read writes
`id` and `kind` as `null` and never echoes what it held. `polvo uninstall` disables and removes
the units and the folder. `polvo rollback`, and the automatic rollback of a failed upgrade, leave
the units and `helper.env` as they are: the units only start `polvo update-request` (on a version
without it, such as 0.4.0, a request only fails that start, changes nothing, and systemd stops
retrying) and `helper.env` only tells the app they are there; run the install command of the version you are on to put them as it has them.

## Backup and restore

```sh
polvo backup                                   # <install dir>/backups/polvo-<project>-<time>.tar
polvo backup ~/polvo-backup.tar --include-secrets
polvo backup ~/polvo-full.tar --full --include-secrets   # the whole data volume, to move it
polvo restore ~/polvo-backup.tar               # onto an empty install
polvo restore ~/polvo-backup.tar --force       # onto one in use; a backup of it is taken first
```

The archive is one file, mode 0600, made by `backup.sh --volume`: the database, a data archive
(GNU tar with numeric owners, ACLs and xattrs, run in a throwaway `pgvector/pgvector` container
and streamed out, so it works the same on every runtime) and a manifest (`format`, `scope`,
`database=sqlite|postgres` among its lines). The harness volume is never in it: the CLIs are
installed again from the plugin's page.

**What a backup holds.** A failed migration is the likeliest reason to need a restore, and it is
the database that has to go back. So by default (`polvo backup`, and the backup `polvo upgrade`
takes) a backup holds the database and the user data that cannot be rebuilt, and nothing else
(manifest `format=polvo-volume-backup/2`, `scope=data`). It leaves out the build output and
caches that made a backup of the whole volume take many minutes and gigabytes:

| In a default backup | Left out, and only on the install |
| --- | --- |
| The database (`db.dump` or `sqlite.tar`) | Agent homes, `agent-home/`: build output (`target*/`, `node_modules/`), `.cargo`, `rustup`, `.npm`, `.cache`, downloads, and the CLIs' settings, sign-ins and conversations |
| Agents' memory, `memory/` | Session checkouts, `checkouts/` (but their attachments): the agents' work, commits not pushed yet included |
| Published pages, `pages/` (not unfinished uploads, `pages/staging/`) | Workspace mirrors, `repos/` (copies of their source, with the agents' unpushed branches) |
| The legacy permission-rules files, `policy/` | Build output and caches in scratch folders: `node_modules`, `target`, `.cache`, `.npm`, `.venv`, `__pycache__` at any depth |
| What harnesses keep across runs, `harness-state/` | Pull requests' review caches, `untrusted-cache/`, and sandbox slots, `untrusted/` |
| The known SSH hosts, `known_hosts` | Run folders, `runs/`; the server's working files, `tools/`, `harness-login/`, `ops/`, `tmp/` |
| Scratch folders of chats without a workspace, `scratch/` (agents save files for you there) | `held-uids.jsonl` (the uids that still own folders on this disk, so it stays with them) |
| Chat attachments, `checkouts/<space>/<session>/.polvo/attachments/` | |

What an agent can leave in those folders that a restore would refuse is left out of the backup
and named in a warning (`left out <path>`): a fifo, a socket, a device, a link that is one of the
folders above itself (`scratch` pointing elsewhere), or a link in the attachments. Hard links are
stored as the files they are. The names in those warnings are an agent's, so each is printed on
one line, in printable ASCII only, at most 200 characters. A file that goes while the backup runs
(an agent at work) is skipped quietly; a file or a folder the backup cannot open or read is named
(`could not read`; a folder's whole content is then missing), and the backup ends with `backup INCOMPLETE` instead of `backup ok`, still with exit code
0, so `polvo upgrade` goes on.

Restoring a default backup puts the database and the left column back as they were. That clears
`pages/staging/` and the build output in scratch folders too, which were not in the backup. It
leaves the rest of the data volume on this install as it is: the agent homes, checkouts and
mirrors there are the one copy of them, and the next run rebuilds or fetches what it needs. An
attachments folder goes back into its checkout only when the checkout and its `.polvo` are there,
and are folders, not links. The folders in `repos/`, `checkouts/` and `agent-home/` of a space
the restored database does not have (made after the backup) would be left to whichever space gets
their run user's uid next, so they move to `orphaned-before-restore-<time>/` at the volume's top,
root's alone (`0700`), together with attachments that found no checkout; the restore names each
and prints the command that removes the folder. When the restored database lists no space at all
(none, or a list it cannot read), nothing is moved: the restore warns and names each such folder
it left in place; move them out of the volume by hand before you create a space. A `restore-stage.*/` a killed restore left is removed by the next one. That makes a default backup the way back on the
same install. It is not a way to move: what the right column calls only on the install is in no
default backup. To move polvo to another machine, take
`polvo backup --full`: the whole data volume, as every backup was before (manifest
`format=polvo-volume-backup/1`, `scope=full`), but `runs/`, `tmp/`, a leftover
`db-restore-copy.*/`, `restore-stage.*/` and `orphaned-before-restore-*/`, the pull requests' review caches in `untrusted-cache/` (up to gigabytes; a
restore has none, and the next review builds its own), and the tool homes under `agent-home/*/`:
`.local`, `.cargo/bin`, `.cargo/registry`, `.cargo/git`, `go` and `tool-cache`, which are
reinstallable. A restore of a full backup replaces the whole volume. A `restore.sh` from before
default backups existed refuses one (format 2), so it never empties a volume to put back only the
user data.

The database, by install:

- **SQLite** (`sqlite.tar`): `polvo db-backup` runs inside the workspace container, as polvo
  (`compose exec`; a one-off `compose run` of the same image when the stack is stopped). It copies
  `polvo.db` and every `spaces/<schema>.db` with SQLite's `VACUUM INTO` through a read-only
  connection, so the API keeps running and writing, checks each copy with `PRAGMA
  integrity_check`, and writes `manifest.json` with each file's schema version; folders 0700,
  files 0600, into the volume's `tmp/`, which is streamed out and then removed. Each file is a
  consistent copy of itself, not of the same instant as the others: a space created while the
  backup runs may be missing from it. The live `db/` (and any `db.before-restore-*/`) is never in
  the data archive.
- **Postgres** (`db.dump`): `pg_dump -Fc` through `compose exec db`.

A backup restores onto an install of the same database only; to move between them, use
`polvo export-settings` and `import-settings` ([Database](#database)).

**The key and the known sign-in files are left out by default.** The dump holds every saved
login (Claude token, Cursor key, GitHub, Slack) encrypted with `CREDENTIALS_MASTER_KEY`. An
archive with the key in it is as good as those logins in clear to whoever gets a copy, and backups
get copied (cloud drives, other disks). So the default archive cannot decrypt them: keep `polvo.env` in your password manager. The CLIs also write sign-ins into the agents'
HOMEs (Cursor exchanges its API key for tokens it stores there), and agents can leave others. A
default backup holds no HOME; a full one leaves out the known ones under `agent-home/*/` and
`untrusted/*/`:
`.config/cursor`, `.cursor/auth.json`, `.claude/.credentials.json`, `.git-credentials`,
`.config/git/credentials`, `.config/gh`, `.ssh`, `.npmrc`, `.netrc`, `.pgpass`,
`.docker/config.json`, `.aws/credentials`, `.aws/sso/cache`, `.aws/cli/cache`, `.config/gcloud`,
`.azure`, `.kube/config`, `.gnupg`, `.config/containers/auth.json`, `.config/glab-cli`, `.pypirc`,
`.cargo/credentials.toml`, `.gem/credentials`, `.terraform.d/credentials.tfrc.json`, `.yarnrc.yml`,
`.codex/auth.json`, `.gemini`. Claude and Cursor sign in again from the token or key
saved in the app after a restore of a full backup; anything an agent signed into by hand must be
signed in again. **A backup without the key is still sensitive**: agents can write a credential
anywhere in their memory, or in a full backup their HOME or a checkout, and those are in it. Treat
every backup like the data it holds.

`--include-secrets` adds `secrets.env` with exactly `CREDENTIALS_MASTER_KEY` and
`BETTER_AUTH_SECRET` (not the database passwords; the target keeps its own) and, in a full
backup, keeps the sign-in files: `--full --include-secrets` moves an install to a new machine in
one file; store that file like a password. The manifest
always holds a 16-hex fingerprint of the key (a truncated sha256), so a restore can tell you
whether this install's key matches, and `agent_sign_ins=left-out|included`.

`polvo restore` (`restore.sh --volume`) treats the archive as untrusted input. Without
`--yes` it needs a terminal, and says so before anything starts. It reads only the archive's known
members (`manifest`, `data.tar.gz`, `db.dump` or `sqlite.tar`, `secrets.env`), each once and each a
plain file (a link, folder or device is refused); refuses a manifest whose `format` and `scope`
are not 1 and `full` (or none) or 2 and `data`, and a default backup's data archive with anything
outside the folders it holds, its top folder (`./`), a hard link, a device, a link that is one
of those folders itself, or a link inside the attachments; refuses a backup of the other database, and a
`sqlite.tar` holding anything but `manifest.json`, `polvo.db` and `spaces/<schema>.db` files;
refuses a backup made by a newer polvo than the install's (upgrade first); from `secrets.env` takes exactly
one `CREDENTIALS_MASTER_KEY` and one `BETTER_AUTH_SECRET` of 64 hex each (else it refuses the
archive), and ignores any other line, naming it in the plan; refuses onto an install that has an
account unless `--force`, which takes a backup of it first, of the same scope as the archive (a
default one for a default backup: that is what the restore replaces; `--full` for a full one)
(`<install dir>/backups/pre-restore-<time>.tar`), and stops when the accounts cannot be counted
(on Postgres any error but "no such table"; on SQLite `polvo db-user-count`, which reads without
the lock, says 0 for no database and fails on anything else); prints the plan, including whether
saved logins will be readable; asks you to type `restore` (`--yes` skips that, for scripts); stops
`workspace` and `test-db`; then the database:

- **SQLite**: unpacks `sqlite.tar` into a new folder `db-restore-copy.<time>.<pid>/` at the
  volume's top (not `tmp/`, which the entrypoint of a one-off container removes) and runs
  `polvo db-restore` in a one-off container of the workspace image. The copy is made `0700`,
  none of it the group's or others' (an archive packed by hand may say `0755`), and is removed
  after, whether that worked or not, and on an interrupt. It takes the database's lock (so the API must be
  stopped), refuses a file of a newer schema than this polvo's or one its manifest does not
  describe, copies and checks every file (`integrity_check`) into a new folder beside `db/`, then
  moves `db/` aside to `db.before-restore-<time>/` (kept; the command to remove it is printed)
  and the new folder into its place, `0700` with its files `0600`. When it fails, the database
  and the data volume are as they were.
- **Postgres**: renames the database aside (`polvo_before_restore_<time>`, kept, the command to
  drop it is printed) and loads the dump, putting the old one back when that fails.

It then, for a full backup, empties the data volume (but `db/` and `db.before-restore-*/`) and
unpacks into it, or for a default one unpacks into a new folder `restore-stage.<time>.<pid>/`,
moves the folders of spaces the restored database does not have aside (above), replaces
`memory/`, `pages/`, `policy/`, `harness-state/`, `known_hosts` and `scratch/` with the archive's,
puts the attachments back, and removes the new folder; with `secrets.env`, puts those two keys and nothing else into `polvo.env`
(the old file kept as `polvo.env.before-restore-<time>`; everyone signs in again); starts the
stack, waits for `/health` and runs `polvo verify` (a failure stops the stack, exit 5). The
restore needs the same `POLVO_AGENT_POOL` as the backup (numeric owners).

**Restore only archives you made.** The dump is loaded by the database's superuser, so a crafted
one can run code inside the `db` container, and the data archive's files land in the volume the
agents use. The checks above keep a crafted archive out of `polvo.env` and off the host's files;
they do not make a stranger's archive safe.

## Uninstall

```sh
polvo uninstall                    # or: install.sh --uninstall
polvo uninstall --delete-data      # asks you to type "delete"; --yes skips that
```

On a server: `sudo bash /opt/polvo/install.sh --uninstall` also removes the link
`/usr/local/bin/polvo`, only when it points to `/opt/polvo/bin/polvo`; `sudo polvo uninstall`
leaves it. When polvo installed Sandcrab (`POLVO_SANDCRAB_OWNED=1` in `.env`), the uninstall
stops and removes `sandcrab-server` and every Sandcrab file ([deploy/sandcrab,
"Uninstall"](../sandcrab/README.md#uninstall-the-way-back)); a
Sandcrab it did not install is left alone; the template image stays in Docker. The data is in the
host folders `/var/lib/polvo` and `/opt/polvo-harness`, which polvo never deletes, and there is no
data volume: it asks nothing about deleting data (`--delete-data` deletes nothing there) and prints
what to remove by hand, `sudo rm -rf /var/lib/polvo /opt/polvo-harness; sudo rm
/usr/local/bin/polvo`. Backups are in `/opt/polvo/backups/`, inside the install dir.

The containers and the network go; the volumes and the install dir stay. It first checks that
every container and network of the project carries this install's id, and refuses otherwise. With
`--delete-data` it lists exactly what is lost (the database: every account, space, chat and
setting and every saved login, in the data volume on SQLite or the database volume on Postgres;
the data volume: repositories, checkouts, memory, pages, agent homes; the harness volume: the CLIs)
and deletes the volumes only after you type `delete`,
or with `--yes`, and only a volume whose `org.polvera.polvo.install` label is this install's id.
A volume without it (made before labels, or by something else) is kept, and the command to delete
it yourself is printed.
Backup files are never touched; a default one holds the database and user data only, so to keep
the agent homes, checkouts and mirrors too, take `polvo backup --full` before. It never removes the install dir (it holds
`CREDENTIALS_MASTER_KEY`, the only key to backups made without secrets) or the runtime; it prints
how (`rm -rf <dir>`; for a Colima it installed, `colima delete polvo` and
`brew uninstall colima docker docker-compose`).

**Removing the folder without `--delete-data` leaves the volumes behind**, and the install id
that made them goes with the folder: no `polvo` command takes them as its own any more, and a new
install with the same `--project` stops at them (exit 6, naming them and the id in their label).
They cannot be used again without the old folder's `postgres.env` and `polvo.env`. Either put the
old folder back, or delete them:

```sh
install.sh --project <name> --delete-orphan-volumes   # lists them, asks you to type "delete"
```

It looks only at the three volume names of that project, and deletes one only when it carries a
polvo install id that is not the current install's, the folder it was made for (the label
`org.polvera.polvo.dir`, on volumes made since that label exists) no longer holds an install with
that id, and no container with that id is left. An unlabelled volume, or one with any other label,
is never deleted. `--yes` is the answer to the question; `--dry-run` only lists.

### What has been tried

Run with stubs for every runtime, Homebrew, curl, gh and sudo
(`node --test scripts/workspace-install.test.mjs`, or `pnpm test:scripts` for every script test;
CI's `scripts` job runs them on Linux and macOS, not `pnpm test`): runtime present, present but
stopped, none and declined, none with each install choice, Podman only, a busy port, a re-run, a
dry run, `--json`, a failed wall check, a failed boot self-test, another stack's project or
volumes (fresh, re-run, uninstall, an install from before labels, an unlabelled container from
another folder beside one), a runtime that cannot list or read them, volumes a removed install
left (the refusal, `--delete-orphan-volumes` and what it keeps), hostile `--version`, `--image`,
`--subnet`, `--dir` and `--digest`, root, a planted clone above the install, above a download and
above the current folder of a piped script, a release's `install.sh` inside a clone, a route over
the subnet, the `POLVO_TTY` hook, release mode (built-in sums, the new version's sums,
`SHA256SUMS`, the signature with and without `gh`, no digest), backup (the database and the user
data by default, scratch folders without their build output, attachments, the build output,
caches, agent homes, checkouts and mirrors left out, an attachments folder behind a link not
followed, an install with none of the user data yet; `--full`, its sign-in files left out),
restore of each scope (a default one leaves the rest of the volume as it is, puts attachments back
in place, keeps those behind a link or without a checkout aside, moves the folders of spaces the
database does not have aside, on SQLite and Postgres; the safety backup of the same scope; an
entry outside the user data, the top folder, a hard link, a link in the attachments, or a format
and scope no backup has, refused),
restore (extra keys in `secrets.env`, a link member, a doubled member, a newer backup, a failed
account count), SQLite backup and restore (db-backup through a running and a stopped stack, `db/`
out of the data archive, db-user-count, db-restore and a failed one, a backup of the other
database, a stray name in `sqlite.tar`), `--postgres` (and refused on a SQLite install), upgrade (a failed pull, an interrupt, the database down, `--no-backup`, a failed
wall check), rollback, the lock (held by a live pid for every command that takes it, and a stale
one taken over), uninstall.
The server install, the same way (`S5` in that file): no terminal (every default, no setup code
printed), the wizard on a terminal and the final block word for word, `localhost` and its tunnel,
a host that cannot run the sandbox (refused before any change), the memory warning, `--sandbox no`
refused, a sandbox that cannot be turned on (exit 11, polvo stopped, no final block), the setup
code with the output redirected, Docker installed as root, a repair (and a second run that turns
on a sandbox a first run could not), a changed flag on a second run, an upgrade, an older release
(release candidates in order) and a non-server install in `/opt/polvo` refused, the Sandcrab files against the
built-in sums, `--json`, the link on uninstall, a server install from a clone refused, and S4's `polvo sandbox
on` on an install made by `install.sh`. `polvo sandbox` and the upgrade's re-pin
(`node --test scripts/workspace-sandbox.test.mjs`), with stubs for systemctl, Docker and the
Sandcrab binary: check on each kind of unsupported host, on (a second time, a repair, every step
that fails, with the settings put back and polvo stopped once switched, the question), off
refused, `users` refused on a server install but for the installer's first start, status, repin,
the run limit (and one set by hand), the newest-release upgrade, an upgrade and rollback with a new
template or a new Sandcrab pin, a re-pin that fails (an upgrade rolls back), and the uninstall (no
question about volumes on host folders).
Not covered: an upgrade whose new version fails health (same path as a failed wall check, but the
stub would wait 180 s).

For real, on Docker Desktop for Mac, before the review fixes: `--dry-run` (no change to Docker or
the disk), and one install from a clone into a throwaway dir, which stopped at the image step (not
published) and was then uninstalled. None of the review fixes has run against a real runtime yet. Not tried yet: a fresh Mac with Colima or Docker Desktop installed by
the script, a Linux machine (get.docker.com, rootless, Podman), a whole install with a published
image, and a real backup and restore. The server install and `polvo sandbox` have run against stubs
only: not yet on a real server, with a real Sandcrab archive, the published template image or a
real `systemctl`.
