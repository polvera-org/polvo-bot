# Persisting what agents install in "the agent's computer"

Research spike, 2026-11-22. Desk research plus a read of our code on `origin/dev`. No code changed.

Tags used on every claim:
- **[docs: URL]** the claim comes from that page (read via DeepAPI scrape or search result text).
- **[code: path]** read in our repo at `origin/dev`, or in the OpenHands clone.
- **[inference]** my own reasoning. Not checked on a real host.

---

## 1. Short answer

Do not snapshot the container with `docker commit`. It does not survive our upgrades: a committed image is built on the old app image, so every release would throw it away or keep the old app code. It also copies the container's environment (where our secrets live) into the image config, and anything an agent left in the writable layer. **[inference, partly docs: https://docs.docker.com/reference/cli/docker/container/commit/]**

The closest safe thing is what every hosted agent product does: **a recipe is the source of truth, and an image built from it is a cache.** Concretely, for us:

1. **Most installs need no root and no snapshot.** npm/pnpm globals, `uv tool`, `pipx`, cargo, go, mise go into the space's HOME. That HOME already lives on the data volume (`/var/lib/polvo/agent-home/<hex>`), so it already survives restarts and upgrades. **[code: packages/engine/src/core/context.ts `enginePaths`]**
2. **System packages (apt) go through an approval and a manifest.** The owner approves in the app. The app records the package name. On the host, the `polvo` CLI builds a small derived image `FROM <release image>@digest` plus `apt-get install <approved list>`, and recreates the container. On every upgrade it rebuilds the derived image on top of the new release. **[inference]**
3. **Snapshots belong to backups and rollback,** not to the install path: keep the last two derived images, and back up the data volume as today.

This is option 2 + option 3 below. It is the pattern of Devin (blueprint → build → snapshot, rebuilt every ~24 h), Cursor (install script / Dockerfile → Build), Claude Code on the web (setup script → filesystem snapshot cache) and Codespaces (features / Dockerfile; anything outside `/workspaces` is lost on rebuild). Sources in section 6.

### Reasons not to do this at all

- **apt is the rare case.** Our base image already has git, python3, build-essential, curl, jq, ripgrep. **[code: deploy/workspace/Dockerfile, `base` stage]** Most of what agents want is in npm/pip/cargo/go, which user-space installs cover.
- **The real supply-chain risk is not apt.** Debian packages are signed and curated. Agent-chosen npm/pip packages are where slopsquatting and postinstall malware live (Nx "s1ngularity", Aug 2025; Shai-Hulud worm). **[docs: https://socket.dev/blog/slopsquatting-how-ai-hallucinations-are-fueling-a-new-class-of-supply-chain-attacks ; https://snyk.io/blog/weaponizing-ai-coding-agents-for-malware-in-the-nx-malicious-package/]** An approval gate on apt only, with free npm/pip, protects the wrong door. **[inference]**
- **A per-install image rebuild means a container restart,** which kills running runs. Fine for one owner if it waits for idle. **[inference]**
- **We ship this image to other self-hosters** (ghcr, `install.sh`, `polvo upgrade/rollback`). **[code: deploy/workspace/README.md, compose.yaml]** Any local derived image must fit those commands, or installs will silently vanish for them on upgrade. **[inference]**
- **The cheapest durable fix is architectural:** if the agent's box is a separate image from the app (the deck's option B "agent box"), the box base changes rarely, and the app can ship daily without touching agent installs. Then the "lost on every deploy" problem mostly disappears. **[inference; deck: polvo-bot-agent-env/docs/research/agent-environment-options.html, "The agent box"]**

---

## 2. What we have today (grounding)

| Thing | Where it lives | Survives `docker compose up -d` with a new image? |
| --- | --- | --- |
| OS packages (git, python3, build-essential, nftables, …) | Image, `base` stage, `apt-get install` at build | Yes, because the new image has them too |
| Node, npm, pnpm (root-owned, 0755) | Image | Yes (new versions come with the image) |
| Harness CLIs (claude, cursor-agent) | Volume `polvo_harness` → `/opt/polvo-harness`, owned by `polvo` | Yes ("installed harness CLIs survive recreation (amendment 1)") |
| App data, space HOMEs, checkouts, memory, harness-state | Volume `polvo_data` (homelab: bind mount of host `/var/lib/polvo`) → `/var/lib/polvo` | Yes |
| `/tmp`, `/run`, `/run/polvo-tmp` | tmpfs | No (gone on every stop) |
| Anything else written to the rootfs (e.g. `/var/tmp`, `/etc`, `/usr/local`) | Container writable layer | Survives `restart`, lost on recreate |
| Secrets (`DATABASE_URL`, master key, …) | `env_file: polvo.env` → container env | n/a, but see `docker commit` below |

Sources: **[code: deploy/workspace/compose.yaml, compose.homelab.yaml, Dockerfile, entrypoint.sh, README.md]**

Privileges today:
- Container: `cap_drop: [ALL]`, `cap_add: [SETUID, SETGID, SETPCAP, KILL, CHOWN, NET_ADMIN]`, `no-new-privileges:true`, own seccomp profile. **[code: compose.yaml]**
- The entrypoint runs as root, loads nftables, then drops to `polvo` with five ambient caps; NET_ADMIN leaves every set. **[code: entrypoint.sh header]**
- Runs: each space has a pool uid `polvo-agent-<uid>` (61000–61255); untrusted checks use `polvo-untrusted-<uid>` (62000–62063). No sudo in the image. Agents cannot run apt. **[code: Dockerfile users block; docs/security.md]**
- Network for runs goes through the egress proxy (4422) and per-uid nftables. **[code: docs/security.md, docs/architecture.md]**

Note: the space HOME is on the data volume and is backed up by `backup.sh`. Tool installs there will make backups bigger. **[code: context.ts; deploy/workspace/README.md "Backups" ; inference on size]**

---

## 3. Options

### Option 1a. `docker commit` after an approved install

What it is: freeze the container's writable layer into a new image tag. **[docs: https://docs.docker.com/reference/cli/docker/container/commit/]**
- "Commits do not include any data contained in mounted volumes." **[docs: same]**
- The container is paused during the commit by default. **[docs: same]**
- `--change` applies Dockerfile instructions (`ENV`, `CMD`, `USER`, …) to the new image. **[docs: same]**

Survives:
- Restart: yes (but so does the plain writable layer). **[inference]**
- Our image upgrade: **no.** The committed image is "old release + changes". To move to a new release you must either keep running old app code or replay the installs onto the new image, which is option 2 anyway. **[inference]**
- Host reboot: yes, the image is on disk. **[inference]**

Reproducibility / drift:
- Cannot rebuild from nothing. Nobody knows exactly what is in the layer. **[inference]**
- A base security update does not reach a committed image. Patching means `apt upgrade` inside and committing again; layers pile up. Docker caps an image at about 125–127 layers ("max depth exceeded"). **[docs: https://github.com/docker/engine/blob/master/layer/layer_store.go (maxLayerDepth 125); https://github.com/moby/moby/issues/12624]**

Security:
- The new image's config inherits the container's config, including `Env`. Our env comes from `polvo.env`: `DATABASE_URL`, `CREDENTIALS_MASTER_KEY` and other secrets. They would be baked into an image, visible to `docker inspect` and to anyone the image is pushed to. **[inference; commit/--change semantics from docs above; verify with experiment E1]**
- The writable layer also holds whatever the entrypoint or an agent wrote outside volumes: the rewritten `/etc/passwd` line, `/var/tmp` files (world-writable, not a tmpfs here), dropped binaries in any world-writable path. A compromised agent can plant a file there and the commit promotes it into the "golden" image used for every future container. **[inference]**
- Who needs root: the Docker daemon (host). The app container must never get the Docker socket; that is root on the host. **[inference]**
- Docker's own agent product warns the same: "Before saving, remove credentials written to the sandbox filesystem: snapshots include those files." **[docs: https://docs.docker.com/ai/sandboxes/cloud/usage/]**

Disk / time / rollback: each commit is a full new layer of everything changed (apt lists, caches) unless cleaned. Quick to make (seconds). Rollback = run the previous tag. **[inference]**

Complexity: low to start, high to live with. **Verdict: no.**

### Option 1b. `docker checkpoint` / CRIU

What it is: an **experimental** Docker feature that freezes running processes to files on disk and restores them later, via CRIU. Needs the daemon in experimental mode and CRIU ≥ 2.0 on the host. **[docs: https://docs.docker.com/reference/cli/docker/checkpoint/ ; https://criu.org/Docker]**

Why it is a different thing: it saves *process memory*, not installed software. Restore is `docker start --checkpoint <name> <same container>`. **[docs: https://criu.org/Docker]** It does nothing for an image upgrade. It would write process memory to disk, which in our container includes the model proxy's upstream credential while a run is active, per-run tokens, and the app's decrypted secrets. **[inference; docs/security.md S-01 for what lives in memory]** **Verdict: wrong tool.**

### Option 2. Declarative layer: approved manifest → derived image

What it is: approved package names stored by the app (DB rows, versioned). A host-side builder makes `FROM <release image>@<digest>` + `RUN apt-get update && apt-get install -y --no-install-recommends <list> && rm -rf /var/lib/apt/lists/*`. Optional: install now into the live container too, and rebuild in the background. **[inference]**

Survives:
- Restart: yes. Upgrade: yes, rebuilt on the new base at upgrade time. Host reboot: yes. **[inference]**

Reproducibility / drift:
- Rebuildable from nothing: base digest + manifest. **[inference]**
- Base security updates arrive with each release, because the derived image is rebuilt on top. For extra pinning, Debian keeps old packages at snapshot.debian.org; pin by date if exact reproduction matters. **[docs: https://github.com/docker-library/official-images/issues/16044 ; https://lwn.net/Articles/1017747/]** For us, unpinned "current Debian security" is better than reproducible-but-stale. **[inference]**
- A package can disappear between Debian releases (bookworm → trixie). The build then fails; the upgrade must not fail with it (fall back to the bare base and flag the package). **[inference]**

Security:
- Nothing from the running container enters the image. Only a list of names. No env, no files, no memory. **[inference]**
- Approval cannot be self-granted if: the manifest is written only by an owner-authenticated API route, no agent tool writes it, and the builder accepts names only (strict regex `^[a-z0-9][a-z0-9+.-]{1,62}$`, passed as argv, never through a shell string). Same rule we already use: "Consent cannot be manufactured." **[code: docs/security.md; inference for the design]**
- Only Debian's own signed repos. No PPAs, no extra keys, no `curl | sh` through this path. Third-party repos stay a Dockerfile change by a person. **[inference]**
- apt packages are root-owned and read-only to agents. A compromised agent cannot modify them later. Better than user-space installs on that point. **[inference]**
- Who needs root: the host's Docker (the `polvo` CLI already drives it). Not the app, not the agent. **[inference]**
- Maintainer scripts run as root during `docker build`, in a throwaway build container, not in the live one. **[inference]**

Disk / time / rollback:
- One extra image per release, about the base plus the packages. Keep the current and previous; prune the rest. **[inference]**
- Build time: typically tens of seconds to a few minutes for a few packages (needs measuring: experiment E5). Then a container recreate (seconds, plus app boot). Running runs are killed; schedule for idle. **[inference]**
- Rollback: point compose at the previous derived tag (`polvo rollback` already exists for releases; extend it). Removing a package = remove it from the manifest and rebuild. **[code: deploy/workspace/polvo command list; inference]**

Complexity: moderate. A manifest table, an approval card (we have approval cards), a `polvo tools apply` host command, a compose override for the image name. Maybe 3–5 days. **[inference]**

**Verdict: yes, for apt only.**

### Option 3. Persistent tool homes (user-space installs on a volume)

What it is: point every package manager's "global" prefix into the space's HOME, which is already on the data volume.
- npm: `npm config set prefix ~/.local` is npm's own documented fix for global installs without root. **[docs: https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally/]**
- pipx: `PIPX_HOME` / `PIPX_BIN_DIR` configure where apps go. **[docs: https://pipx.pypa.io/stable/how-to/configure-paths.html]**
- uv tools: `UV_TOOL_DIR`, `UV_TOOL_BIN_DIR` (default `~/.local/share/uv/tools`, `~/.local/bin`). **[docs: https://github.com/astral-sh/uv/blob/main/docs/guides/tools.md (search result)]**
- mise: installs under `~/.local/share/mise` (`MISE_DATA_DIR`), per user. **[docs: https://mise.jdx.dev/directories.html]**
- Homebrew on Linux: installs to `/home/linuxbrew/.linuxbrew`, "which allows the use of most binary packages (bottles)"; the managing account needs write access to it. One fixed prefix, one owner. **[docs: https://docs.brew.sh/Homebrew-on-Linux]** It fits a container-per-space box, not our shared container with many pool uids. **[inference]**
- Nix: the store path is `/nix`, fixed. Single-user mode needs one owning user; many users need the root daemon. Same fit as Homebrew. **[docs: https://github.com/NixOS/nix/blob/master/doc/manual/source/installation/installing-docker.md ; https://discourse.nixos.org/t/installing-nix-in-single-user-mode-in-a-container-without-sudo/78781 (search result); inference on our fit]**

Survives: restart, upgrade, host reboot: yes (it is the data volume). **[code: compose.yaml volumes; inference]**

Reproducibility / drift: none to speak of. It is whatever the agent installed. A base upgrade can break a native binary built against the old glibc or Node ABI (e.g. Debian 12 → 13). Fix: "reset tools" for the space, reinstall. **[inference]**

Security:
- No root needed. Approval optional. **[inference]**
- A compromised agent can persist code in its own space's tool dirs, across restarts and upgrades. That is the same blast radius as today's space HOME (dotfiles already persist). It cannot reach other spaces (different uid, HOME 0700) or the app (the app never executes from there). **[code: docs/security.md S-03; inference]**
- Keep system dirs first in PATH (`/usr/local/bin:/usr/bin:/bin:~/.local/bin`) so a user-space `git` cannot shadow the real one. **[inference]**
- Supply chain: this is where risky packages enter. Use the egress proxy's registry allowlist and keep `npm_config_ignore_scripts` style defaults where possible (we already do in sandbox slots). **[code: packages/engine/src/sandbox/slot.ts; inference]**

Disk / rollback: grows per space with no quota (Docker volumes on ext4 have none). Needs a per-space size readout and a "reset tools" button. No real rollback, only reset. Exclude tool dirs from `backup.sh` or the backups balloon. **[inference]**

Complexity: low. Mostly env vars in the run env plus PATH. I did not trace how standard runs build PATH today. **[inference]**

**Verdict: yes, as the default path for most installs.**

### Option 4a. Filesystem snapshots (overlay upperdir on a volume, btrfs/ZFS, LVM)

- Docker's `overlay2` keeps a container's writes in an `upperdir` under `/var/lib/docker/overlay2/<id>/diff`; deletes are whiteout files. **[docs: https://docs.docker.com/engine/storage/drivers/overlayfs-driver]** Moving that onto a volume means either hacking Docker's internals or mounting an overlay inside the container (needs `CAP_SYS_ADMIN`, which we drop). An upperdir made against one lowerdir is not valid on top of a new base. **[inference]** No.
- btrfs/ZFS/LVM snapshots of the *volume* are good for backup and instant rollback of data. They do not solve the image-upgrade problem. Only useful if the homelab host already uses btrfs or ZFS (unknown; experiment E7). **[inference]**

### Option 4b. System containers and VMs (Incus/LXD, Sysbox, Firecracker/microVM)

- **Incus/LXD** system containers: a full OS that you keep and upgrade in place with apt, with native snapshots (`incus snapshot create`, restore). On btrfs/ZFS a snapshot is a subvolume snapshot. **[docs: https://linuxcontainers.org/incus/docs/main/reference/storage_btrfs/ ; https://linuxcontainers.org/incus/docs/main/tutorial/first_steps/ (search result)]** This *is* "a computer that persists". The cost: a second platform beside Docker, its own networking (our nftables/egress proxy design would need redoing), and the box becomes a pet you patch in place. **[inference]**
- **Sysbox**: a runc replacement that runs "system containers" with root mapped to an unprivileged host user (user namespaces), able to run systemd and Docker inside. Maintained: v0.7.0 (Mar 2026), v0.7.1 (Jul 2026, Ubuntu 24.04 / kernel 6.8+ under containerd 2.x). Bus factor about 1. **[docs: https://github.com/nestybox/sysbox/releases/tag/v0.7.1 ; https://zairalabs.ai/guide/tools/sysbox/ (search result)]** It would let us give agents real root inside the box more safely. It does not by itself make installs survive recreate (it still uses image + writable layer; their own docs commit system containers with `docker commit`). **[docs: https://github.com/nestybox/sysbox/blob/master/docs/quickstart/images.md; inference]**
- **microVMs** (Firecracker, Docker Sandboxes, E2B, Daytona, Vercel): the products that do "snapshot the whole machine" all run a VM per sandbox, so a snapshot (disk ± memory) is natural and root inside is not root on the host. **[docs: https://docs.e2b.dev/sandbox/snapshots ; https://www.daytona.io/docs/en/persistence/ ; https://vercel.com/docs/sandbox/concepts/persistent-sandboxes ; https://docs.docker.com/ai/sandboxes/architecture/]** Even so, E2B says: "If you can express the state you need as a declarative template build, you'll generally get faster cold starts and lower overhead than capturing the equivalent state as a snapshot." **[docs: https://docs.e2b.dev/sandbox/snapshots]**

**Verdict:** the right tool if we ever want agents to have real root. Too much platform for one person now. Revisit when the agent box moves out of the app container. **[inference]**

---

## 4. Comparison

| | 1a commit | 1b checkpoint | 2 manifest → derived image | 3 tool homes on volume | 4a FS snapshots | 4b Incus / Sysbox / microVM |
| --- | --- | --- | --- | --- | --- | --- |
| Survives restart | yes | yes (same container) | yes | yes | yes | yes |
| Survives our image upgrade | **no** (old app code or lost) | no | **yes** (rebuilt on new base) | **yes** | no (for rootfs) | yes, if box is separate from app |
| Survives host reboot | yes | yes, if files kept | yes | yes | yes | yes |
| Rebuild from nothing | no | no | **yes** | no (reinstall) | no | Incus: no; microVM template: yes |
| Gets base security fixes | no | no | **yes, each release** | n/a (base is from image) | no | in-place apt (Incus) |
| Can capture secrets | **yes** (env, files) | **yes** (memory) | **no** (names only) | agent's own files only | yes (data) | yes (snapshots) |
| Can promote a planted backdoor | **yes**, into golden image | yes | no | within the space only | yes | yes (snapshots) |
| Who needs root | host Docker | host Docker + CRIU | host Docker (build) | nobody | host | host (new runtime) |
| Approval enforceable | yes, but snapshots everything | n/a | **yes** (owner-only write; names only) | optional | n/a | yes, if agent lacks root |
| Disk growth | big, layers pile up | big | one image per release | per-space, no quota | snapshots | snapshots |
| Rollback | previous tag | previous checkpoint | previous derived tag | reset only | snapshot restore | snapshot restore |
| Complexity for one person | low now, high later | high, experimental | **moderate** | **low** | moderate | **high** |

All cells are **[inference]** built on the sourced points in section 3.

---

## 5. Design I would build at our scale

### Where state lives

| State | Location |
| --- | --- |
| Approved system packages | DB table, e.g. `system_packages(name, approved_by, approved_at, reason, requested_by_run, removed_at)`. Append-only history. **[inference]** |
| A copy the host can read | `polvo` CLI asks the app: `docker compose exec workspace polvo tools manifest` → JSON. Read-only for the CLI. **[inference]** |
| Derived image | Local only: `polvo-tools:<release>-<manifest-hash8>`. Never pushed. Compose override sets `image:` and `pull_policy: never`. **[inference]** |
| User-space tools | Space HOME on the data volume: `~/.local` (npm prefix, uv, pipx bin), `~/.cargo`, `~/go`, `~/.local/share/mise`. **[code: context.ts `home`; inference]** |
| Caches (npm/pnpm store, pip, uv cache) | Same HOME, or a separate `polvo_cache` volume left out of backups. **[inference]** |

### Approval flow

1. The agent hits a missing system tool. It calls a tool such as `request_system_package({ name, reason })`. It never runs apt (it cannot: no root, no sudo). **[inference]**
2. The app validates the name (regex, Debian package name), checks it exists in the image's configured Debian suite if it can, and shows an approval card to the owner: name, Debian description, reason, the run that asked. **[inference]**
3. Only an owner session can approve. No agent tool can write the table. This is the existing "consent cannot be manufactured" rule. **[code: docs/security.md; inference]**
4. On approval, the app marks the manifest "pending apply" and tells the owner: "Applies at the next idle restart" with an "Apply now" button. **[inference]**
5. Apply: the host runs `polvo tools apply` (by hand, or a systemd timer/path unit on the homelab that polls the manifest hash). It builds the derived image, then waits until no run is active and recreates the stack (`docker compose up -d`, whole project, as the README requires). **[code: compose.yaml header "never `up -d workspace` alone"; inference]**
6. The agent is told on its next run that the package is there. **[inference]**

Optional later: install-now into the live container with `docker exec -u 0 … apt-get install` from the host, so there is no restart. Only if experiment E4 shows apt works with our capability set and seccomp. Keep the rebuild as the source of truth either way. **[inference]**

### What happens on deploy

`polvo upgrade` pulls the new release image (pinned by digest, as today). If the manifest is not empty, it builds `polvo-tools:<new release>-<hash>` `FROM <release>@<digest>`. **[code: compose.yaml image pinning; inference]**
- Build OK → start the stack on the derived image.
- Build fails (package gone or renamed in the new Debian) → start on the plain release image, mark the failing packages "not available on this release" in the app, and tell the owner. Never block an upgrade on a convenience package. **[inference]**

User-space tools need nothing: the volume stays. If the base OS jumps (e.g. bookworm → trixie), show a one-time "reinstall your tools" note and offer "reset tools" per space. **[inference]**

### Rollback

- Release rollback: `polvo rollback` goes to the previous release and its matching derived tag (keep current + previous; prune older with `docker image rm`). **[inference]**
- Package rollback: remove the row (soft delete), apply again. **[inference]**
- Space tools: "reset tools" deletes the tool dirs in that space's HOME. **[inference]**

### Policy for npm/pip/cargo (the bigger risk)

No approval per install would make the agent useless. Instead: registry allowlist through the egress proxy (already exists), install scripts off by default where the tool allows, and a visible list per space of what is installed. Approval can be added later for "new global tool" if we see abuse. **[inference]**

---

## 6. What others do

| Product | Mechanism | Source |
| --- | --- | --- |
| **Devin** | Blueprints (YAML, like a Dockerfile) → Build (like `docker build`) → Snapshot (like an image). `initialize` installs runtimes/system packages and is saved in the snapshot. Builds rerun when blueprints change and about every 24 h. Each session boots a fresh copy; changes are discarded at the end. Secrets are removed before the snapshot is saved, but a secret written into a file during `initialize` persists. "Golden snapshots" are marked legacy. | [docs: https://docs.devin.ai/onboard-devin/environment/blueprints ; https://docs.devin.ai/product-guides/snapshots] |
| **Cursor cloud agents** | Agent-driven setup or a Dockerfile in `.cursor/environment.json`, plus an `install` script. "A successful Build captures the resulting disk state and becomes active." Builds preserve disk only, not processes. | [docs: https://cursor.com/docs/cloud-agent/setup] |
| **Claude Code on the web** | Setup script runs as root on Ubuntu 24.04 (`apt install` works). If it finishes in about 5 minutes, "Anthropic snapshots the filesystem and reuses that snapshot as the starting point for later sessions." Secrets added through the agent proxy are not given to the setup script. | [docs: https://code.claude.com/docs/en/cloud-environments] |
| **OpenAI Codex cloud** | Environments are prepared, then "Publishing captures the prepared filesystem for new tasks." Existing tasks keep their own files "including uncommitted changes and installed tools." | [docs: https://learn.chatgpt.com/docs/environments/cloud-environments] |
| **Google Jules** | Setup script → "Run and Snapshot" → snapshot reused for later tasks in that repo. Short-lived VMs. | [docs: https://jules.google/docs/environment/] |
| **GitHub Codespaces / devcontainers** | Only `/workspaces` persists across a rebuild; everything outside it "is not preserved when you rebuild the container". Persistent tooling goes in the Dockerfile, Features, or dotfiles. Feature `install.sh` scripts run as root at build time. | [docs: https://docs.github.com/en/codespaces/about-codespaces/deep-dive ; https://docs.github.com/en/codespaces/developing-in-a-codespace/rebuilding-the-container-in-a-codespace ; https://github.com/devcontainers/spec/blob/main/docs/specs/devcontainer-features.md] |
| **Gitpod (Ona classic)** | Custom `.gitpod.Dockerfile` built before workspaces start; persistent `/workspace` mount; validate with `gp validate`, then commit the config. | [docs: https://ona.com/docs/classic/user/configure/workspaces/workspace-image] |
| **Docker Sandboxes (sbx)** | microVM per sandbox. Everything persists until the sandbox is removed. `sbx template save` snapshots a sandbox as a reusable template (disk, or `--capture-mode all` for memory). Docs: remove credentials from the filesystem before saving. | [docs: https://docs.docker.com/ai/sandboxes/architecture/ ; https://docs.docker.com/ai/sandboxes/cloud/usage/] |
| **E2B** | Firecracker. Pause/resume keeps filesystem and memory. Snapshots fork a running sandbox. Recommends declarative templates over snapshots when possible. | [docs: https://docs.e2b.dev/sandbox/persistence ; https://docs.e2b.dev/sandbox/snapshots] |
| **Daytona** | Sandboxes persistent by default; stop/start keeps the filesystem; archive moves it to object storage; cold snapshots of a stopped sandbox; volumes for data. | [docs: https://www.daytona.io/docs/en/persistence/] |
| **Modal** | Directory Snapshots (beta): snapshot one directory and mount it into a new sandbox built from the latest base image, so "/project can evolve independently from the base image". | [docs: https://modal.com/blog/directory-snapshots-resumable-project-state-for-sandboxes] |
| **Fly Machines** | Root filesystem is ephemeral by default; volumes for state, daily snapshots kept 1–60 days. `persist_rootfs = never / restart / always` (Oct 2025). | [docs: https://docs.fly.io/volumes/overview ; https://community.fly.io/t/your-rootfs-reboot-resistant-try-persist-rootfs/26146] |
| **Vercel Sandbox** | Persistent by default: filesystem is snapshotted on stop and restored on resume. | [docs: https://vercel.com/docs/sandbox/concepts/persistent-sandboxes] |
| **Runtime (withruntime)** | Agent is root in a Firecracker VM; registry allowlist applies to root too; log what agents install and bake the regulars into an image monthly. | [docs: https://withruntime.com/blog/let-agents-install-their-own-tools] |
| **OpenHands (SDK, clone read only)** | `DockerWorkspace` starts the agent-server image, or builds one from a user `base_image`. Persistence is through `volumes` mounts. `pause()`/`resume()` use `docker pause`. In the image, the agent user gets `NOPASSWD:ALL` sudo. I found no `docker commit` in the workspace package. | [code: oh/software-agent-sdk/openhands-workspace/openhands/workspace/docker/workspace.py, dev_workspace.py; oh/software-agent-sdk/openhands-agent-server/openhands/agent_server/docker/Dockerfile ~line 512] |

Pattern: the ones that snapshot whole machines run microVMs. Everyone keeps a recipe (script, blueprint, Dockerfile) as the truth and uses snapshots as a cache. Nobody snapshots a live agent box *into the image the app ships in.* **[inference]**

---

## 7. What I could not verify

- That `docker commit` copies `env_file` values into the new image's `Config.Env`. I am confident but did not see it stated in the docs. Experiment E1.
- Whether `apt-get install` works inside our container with `cap_drop ALL` + our five caps + `no-new-privileges` + `seccomp.json`, when run by `docker exec -u 0`. dpkg maintainer scripts may need more caps. Experiment E4.
- What exactly lands in our writable layer during normal operation (does anything write outside volumes and tmpfs?). Experiment E3.
- How standard (trusted) runs build `PATH` and `HOME` today. I traced HOME's path but not the run env.
- The homelab's filesystem under `/var/lib/docker` (ext4 vs btrfs/ZFS). Experiment E7.
- How Fly's `persist_rootfs = always` handles an image update (the page does not say).
- Cursor's rules for when a Build is invalidated; Codex internals; Devin's handling of base OS upgrades in a snapshot.
- The OpenHands clone's frontend repo has no runtime code; I read the SDK's workspace package only. The hosted OpenHands runtime may differ.
- Build time and size of a derived image on the homelab (experiment E5).

---

## 8. Experiments for the Docker host

Run on throwaway containers, never on the live stack. Replace `$BASE` with the current release image (e.g. `polvo-local:<sha>`).

**E1. Does commit capture env and which files?**
```bash
docker run -d --name snap-e1 -e FAKE_SECRET=not-a-real-secret debian:bookworm-slim sleep 600
docker exec snap-e1 sh -c 'echo planted > /var/tmp/planted'
docker commit snap-e1 snap-e1:img
docker inspect snap-e1:img --format '{{json .Config.Env}}'   # expect FAKE_SECRET in the list
docker run --rm snap-e1:img cat /var/tmp/planted              # expect "planted"
docker rm -f snap-e1; docker image rm snap-e1:img
```

**E2. Volumes and tmpfs are left out of a commit**
```bash
docker run -d --name snap-e2 --tmpfs /tmp -v snap-e2-vol:/data debian:bookworm-slim \
  sh -c 'echo a >/tmp/x; echo b >/data/y; echo c >/var/tmp/z; sleep 600'
docker commit snap-e2 snap-e2:img
docker run --rm snap-e2:img sh -c 'ls -la /tmp /data /var/tmp'  # expect only /var/tmp/z
docker rm -f snap-e2; docker image rm snap-e2:img; docker volume rm snap-e2-vol
```

**E3. What our container writes to its writable layer** (read-only, safe on the live stack)
```bash
docker diff "$(docker compose -p polvo ps -q workspace)"
```

**E4. Can apt run with our capability set?**
```bash
cd <repo>/deploy/workspace
docker run --rm --cap-drop ALL \
  --cap-add SETUID --cap-add SETGID --cap-add SETPCAP --cap-add KILL --cap-add CHOWN \
  --security-opt no-new-privileges:true --security-opt seccomp=./seccomp.json \
  debian:bookworm-slim sh -c 'apt-get update && apt-get install -y --no-install-recommends shellcheck ffmpeg && shellcheck --version'
```

**E5. Cost of a derived image**
```bash
time printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends shellcheck ffmpeg && rm -rf /var/lib/apt/lists/*\n' "$BASE" \
  | docker build -t polvo-tools:e5 -
docker image ls polvo-tools; docker history polvo-tools:e5 | head -3
```

**E6. User-space installs survive a fresh container (pool uid, volume HOME)**
```bash
docker volume create snap-e6
docker run --rm -u 61000:61000 -e HOME=/h -v snap-e6:/h --entrypoint sh "$BASE" \
  -c 'npm config set prefix /h/.local && npm i -g cowsay && /h/.local/bin/cowsay first'
docker run --rm -u 61000:61000 -e HOME=/h -v snap-e6:/h --entrypoint sh "$BASE" \
  -c '/h/.local/bin/cowsay still-here'
docker volume rm snap-e6
```
(The volume root is root-owned at first; if the first run fails on permissions, `chown` it once with a root `docker run`.)

**E7. Host filesystem and disk use**
```bash
findmnt -no FSTYPE,SOURCE /var/lib/docker
docker info --format '{{.Driver}} {{json .DriverStatus}}'
docker system df -v | head -40
```
