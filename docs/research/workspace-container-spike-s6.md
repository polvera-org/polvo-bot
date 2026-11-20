# Spike S6: installing pinned harness CLIs at run time, as `polvo`, inside the workspace container

Run on 18 November 2026 for flow `workspace-container`, step s6. Gates risk R4 of
`docs/plans/workspace-container.design.md` and replaces the "baked into the image" option of
section 4.2, after the decision that the public image will not contain either proprietary CLI.

**Environment.** Docker Desktop on an arm64 Mac, one throwaway container from
`debian:bookworm-slim` (glibc 2.36) plus `ca-certificates curl jq`. Users: `polvo` 60999 and a pool
user `polvo-agent-61001` (61001), each with a group of the same number, `polvo` a member of group
61001 (design 5.3). Install root `/opt/polvo-harness`, owned `polvo:polvo`, mode 0755. Every install
ran as `polvo` with `HOME` set to a scratch folder; every check ran as uid 61001 with its own
HOME. Neither CLI was logged in to; no agent session was run (so nothing here covers what the
CLIs do during a real run). The homelab was unreachable (Tailscale off), so its installed
cursor-agent was not inspected. amd64 was not emulated.

Marks: **[ran]** observed in the container; **[read]** read from vendor docs, installer scripts,
package metadata or the shipped JavaScript bundle, not executed.

## Verdict

**Go, for both CLIs, without the vendor installers.** Each vendor serves an immutable,
per-version, per-platform artifact at a predictable URL, so the in-app install is "download the
pinned URL, check it, unpack into a versioned folder, swap a symlink". Neither CLI writes next to
its binary when run, and neither can update the pinned copy, because both self-updaters write into
`$HOME` of whoever runs them, never into the install folder.

| # | Question | Claude Code | Cursor CLI |
| --- | --- | --- | --- |
| 1/2 | Exact-version pin | **Yes**: `downloads.claude.ai/claude-code-releases/<ver>/linux-<arch>/claude` [ran] | **Yes**: `downloads.cursor.com/lab/<build-id>/linux/<arch>/agent-cli-package.tar.gz`; old builds still served, 2025.09.12 included [ran] |
| | Custom prefix, non-root | Yes, single static-ish binary, copy anywhere [ran] | Yes, self-contained folder (bundles its own `node` 24) [ran] |
| | Base image needs | glibc only (librt, libc, libm, libdl, libpthread); ripgrep **embedded**; git optional [ran] | glibc, `libstdc++6`, `libgcc-s1`, `bash` (launcher is a bash script); ripgrep bundled [ran] |
| | Auto-update | Yes; `DISABLE_AUTOUPDATER=1` stops the background check, `DISABLE_UPDATES=1` also blocks `claude update`/`install` [ran] | Yes; skipped when `cli-config.json` has `channel: "static"` (the plugin already writes it) or with hidden flag `--disable-auto-update` [read] |
| | Installed size (arm64) | **326 MB** (one file) | **528 MB** (folder) |
| 3 | Integrity | **SHA-256 in a GPG-signed manifest** (key fpr `31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`) [ran] | **SHA-256 only**, from `<url>.sha256` on the same host; no signature [ran]. Protects against corruption, not against a compromised CDN. |
| 4 | Pool uid can run, cannot modify | Pass [ran] | Pass [ran] |
| 5 | linux x64 build exists | Yes, in the 2.1.322 manifest (`linux-x64`, 341,914,128 bytes) [read] | Yes, HTTP 200 + its own `.sha256` for both builds tested [ran, HEAD only] |

## 1. Claude Code

### Install methods [read + ran]

- **Native installer** `https://claude.ai/install.sh` [read, not run]: resolves `latest`
  (or a `stable|latest|X.Y.Z` argument), downloads `manifest.json`, checks the binary's SHA-256
  against it (does **not** check the manifest signature), then runs `claude install <target>`,
  which installs under `~/.local/share/claude/versions/` with a launcher in `~/.local/bin`. The
  install location is tied to `$HOME`; there is no prefix option. Unsuitable as is.
- **npm** `@anthropic-ai/claude-code@<ver>` [read from registry metadata]: a 200 KB wrapper with
  `optionalDependencies` on `@anthropic-ai/claude-code-linux-{arm64,x64}[-musl]@<same ver>`
  (`libc: ["glibc"]` on the non-musl ones) and a `postinstall` (`node install.cjs`) that links the
  binary. Pins exactly and takes `--prefix`, but needs npm and install scripts at install time.
  Registry signatures present (2 per package, no provenance attestation). Same binary as the
  native download (docs say so; sizes match: 341,501,962 unpacked vs 341,501,368).
- **Direct download** (chosen) [ran]: `GET <base>/<ver>/manifest.json`, `manifest.json.sig`,
  `<ver>/linux-<arch>/claude`. No Node, no scripts, signature checkable. `latest` = 2.1.327,
  `stable` = 2.1.311 on the day.
- apt/dnf/apk repositories exist [read in docs] but install system-wide as root; not a fit for a
  `polvo`-run install.

### What was run

`install-claude.sh 2.1.322 /opt/polvo-harness /usr/local/share/claude-code.gpg` as `polvo`
(recipe below): 17-22 s, **326 MB**, nothing written to `$HOME`. `gpgv` (already in
bookworm-slim, no `gnupg` needed) reported `Good signature from "Anthropic Claude Code Release
Signing"`; `sha256sum -c` OK. **`gpgv` 2.2.40 refuses an ASCII-armoured keyring**: the key must
be dearmoured once (at image build, `gpg --dearmor`, or ship the `.gpg`). Fingerprint printed by
`gpg --show-keys` matches the one in Anthropic's setup docs.

As uid 61001: `--version` → `2.1.322 (Claude Code)`; append to the binary, `rm`, `touch` in the
version folder, `mkdir` a sibling version: all `Permission denied`. `--version` wrote nothing to
HOME. `ldd`: only `librt libc libm libdl libpthread`. `exec -a rg <claude> --version` →
`ripgrep 14.1.1 (+pcre2)`: ripgrep is built in (the binary also reads `USE_BUILTIN_RIPGREP`).

### Self-update [ran]

`claude update` as 61001 with **only** `DISABLE_AUTOUPDATER=1` (what
`packages/plugins/claude/src/harness.ts:74` sets today) downloaded 2.1.327 into the run's own
`~/.local/share/claude/versions/` (355 MB) and created `~/.local/bin/claude`. The pinned binary
was untouched. With `DISABLE_UPDATES=1`: `Updates are disabled by your administrator`, nothing
written. Docs [read]: `DISABLE_AUTOUPDATER` stops only the background check; `DISABLE_UPDATES`
blocks every update path. **Recommendation: add `DISABLE_UPDATES: "1"` to `CLAUDE_ADAPTER_ENV`**
(product change, not made here), otherwise any agent that runs `claude update` costs ~350 MB in
that space's HOME.

## 2. Cursor CLI

### What `https://cursor.com/install` does [read]

The script is regenerated per release with the build id hard-coded (on the day
`2026.11.17-f532c45`). It detects `linux|darwin` and `x64|arm64`, streams
`https://downloads.cursor.com/lab/<build-id>/<os>/<arch>/agent-cli-package.tar.gz` into
`~/.local/share/cursor-agent/versions/<build-id>/` (`--strip-components=1`), and symlinks
`~/.local/bin/{agent,cursor-agent}` to it. No checksum, no version argument, all paths under
`$HOME`. So the script itself cannot pin, but its URL pattern can.

### Pinning [ran]

The version string is `<date>-<7-hex commit>` and the commit part is required in the URL.
`2026.11.10-731fb78` (the id recorded in this repo's history for the homelab's 2026.11.10) and
`2025.09.12-4852336` both still download (HTTP 206 on a range request, arm64 and x64). A guessed
commit returns 403. `--version` prints the full id (`2026.11.10-731fb78`), which
`parseVersion` (`packages/plugins/cursor/src/harness.ts:232`) already captures. **We must pin the
full build id, not the date.** The homelab's exact id should be confirmed with
`cursor-agent --version` when it is reachable.

### What was run

`install-cursor.sh 2026.11.10-731fb78 /opt/polvo-harness` and the same for `2026.11.17-f532c45`
as `polvo` (recipe below): ~15 s each, **528 MB** each (`cursor-agent-sea` 131 MB,
`cursor-agent-worker-sea` 146 MB, `node` 123 MB, native `.node` modules, `rg`, `crepectl`,
`cursorsandbox`). `.sha256` matched the downloaded tarball for both (arm64
`dff929e5…dbdc1558` for 2026.11.17). `2025.09.12-4852336` has **no** `.sha256` (403), so the
checksum file is only published for recent builds: pin the hash in our own table instead of
fetching it.

`cursor-agent` is a bash launcher that runs the bundled `node` on `index.js` from its own
`realpath` folder. `ldd` on `node` / `cursor-agent-sea`: `libstdc++ libgcc_s libm libc libdl
libpthread`. As 61001: `--version` works; writing, deleting and creating in the version folder
and its parent all refused. `--version` wrote `~/.cache/cursor-compile-cache/` (Node compile
cache, `NODE_COMPILE_CACHE`, ~1.4 MB) and `~/.cursor/cli-config.json` into the **run's HOME**, not
next to the binary.

### Self-update [ran + read]

`cursor-agent update` worked **without a login**: the old `2026.11.10-731fb78` downloaded
`2026.11.17-f532c45` into `~/.local/share/cursor-agent/versions/` of uid 61001 (530 MB) and
pointed `~/.local/bin/{agent,cursor-agent}` there. `/opt/polvo-harness/.../cursor-agent --version`
still printed `2026.11.10-731fb78`. The install dir is hard-coded to
`os.homedir()/.local/share/cursor-agent` in the bundle [read]. There is no env var or setting
that blocks a manual `update`.

Background updates [read in the bundle, not run]: started 2 s after an agent session starts
unless `disableAutoUpdate` (hidden flag `--disable-auto-update`) or `channel === "static"` in
`cli-config.json`. The plugin already writes `channel: "static"`
(`packages/plugins/cursor/src/permissions.ts:525-533`). Optional belt-and-braces: pass
`--disable-auto-update` too (it is hidden, so it may disappear; check `--help` is not a test).
`AGENT_CLI_UPDATE_CHECK_URL` overrides where updates come from (could point at an unreachable
URL as a third layer).

Other runtime writes worth knowing [read]: the CLI writes pid marker files next to itself only
when its folder's parent is named `versions`, so **do not name our parent folder `versions`**
(`/opt/polvo-harness/cursor/<id>/` is fine); `CURSOR_DATA_DIR` for the worker "defaults to
`/opt/cursor` if writable" (keep `/opt/cursor` non-existent or root-owned).

## 3. Integrity summary

- Claude: SHA-256 per platform in `manifest.json`, manifest signed (detached `manifest.json.sig`,
  RSA-4096, signatures available from 2.1.89). Linux binaries are not code-signed themselves
  [read]. Ship the dearmoured public key in the image and verify with `gpgv`.
- Cursor: no signature found (`.sig`, `SHA256SUMS`, `checksums.txt` → 403). A `.sha256` sits next
  to recent tarballs on the same host. **Record each build's SHA-256 for both arches in our own
  pin table** (from the `.sha256` on the day we pin, after one manual download) and check
  against that, so a later CDN change is caught. That is trust-on-first-use, nothing stronger.

## 4. Permissions and layout [ran]

Install as `polvo`, files `polvo:polvo`, dirs and executables 0755, data 0644. A pool uid can
read and execute, not write. `polvo` is in group 61001 but files are group `polvo`, so group
membership does not matter. Two things the recipes enforce explicitly:

- **umask**: the API's service umask may be 077/027. The recipes `chmod` the result and extract
  with `--no-same-permissions` so a strict umask does not lock pool users out.
- **atomicity**: unpack into `<root>/<name>/.stage-…` on the same filesystem, verify, run
  `--version`, then `mv -T` into `<root>/<name>/<ver>`. A half-download never appears under its
  final name.

Neither CLI wrote into the install folder when run as the pool uid (`--version`, `update`;
a real agent run was not tested).

## 5. amd64 [read]

Claude: `linux-x64` and `linux-x64-musl` in the 2.1.322 manifest, npm has
`@anthropic-ai/claude-code-linux-x64`. Cursor: `linux/x64` tarball (177,002,823 bytes for
2026.11.17) and its `.sha256` return 200; `2026.11.10-731fb78` and `2025.09.12-4852336` x64 also
200. Both installers map `x86_64|amd64` → `x64`. Not executed on amd64.

## 6. Fit with the existing CLI detection [read; no code changed]

- Both plugins resolve the binary as: plugin setting `binaryPath` → `POLVO_CURSOR_BIN` /
  `POLVO_CLAUDE_BIN` → bare `cursor-agent` / `claude` looked up on the run's PATH, then the
  server's `PATH` (`resolveBin`, `cursor/src/harness.ts:216`, same in `claude/src/harness.ts:166`;
  defaults in each `plugin.ts:102-104`). **Nothing new is needed to find the CLI**: set
  `POLVO_CLAUDE_BIN=/opt/polvo-harness/claude/current/claude` and
  `POLVO_CURSOR_BIN=/opt/polvo-harness/cursor/current/cursor-agent` in the image, where
  `current` is a symlink to the active version folder. Before the first install the path does
  not exist and health reports "did not start", which is the "not installed" state the settings
  page needs to show an Install button (the page will want a clearer message; product work).
- **Upgrade detection (Cursor).** `binIdentity` (`cursor/src/cli.ts:35`) is
  `realpath:inode:size:mtime` of `seen.bin`. With a `current` symlink swapped atomically
  (`ln -sfn <ver> current.tmp && mv -T current.tmp current`), `realpath` of the unchanged
  `POLVO_CURSOR_BIN` moves to the new folder, so within `BIN_LOOK_MS` (2 s) the version reads as
  unknown, `readCliVersion` runs again, `changed` fires and `locksChanged()` turns "Continue
  chats" and "Polvo's tools" off until their checks pass on the new id. That is exactly the
  intended behaviour, now triggered by the owner's click instead of an image upgrade.
  **Pitfall:** if the upgrade instead rewrote the plugin setting / env to the new versioned
  path and left the old folder in place, `seen.bin` would still point at the old, unchanged
  file, and the watch would not notice. Use the `current` symlink (or make the install action
  call `locksChanged` and re-probe itself).
- **Claude.** No version watch exists; the version is read only by the health probe
  (`claude/src/harness.ts:398`). The symlink swap is picked up by the next spawn and the next
  health check. Nothing gates on the Claude version today.
- **Keeping the old folder** until no run uses it: a run that started on the old version keeps
  its open files (Claude docs warn a deleted executable can crash a running session). Delete old
  versions only when no run is active, keep one previous for rollback.

## 7. Base image and packages [ran on bookworm-slim]

The CLIs themselves need only what `debian:bookworm-slim` already has (glibc, `libstdc++6`,
`libgcc-s1`, `bash`) plus `ca-certificates`. The install step needs `curl`, `jq`, `gpgv`
(present), `tar`, `gzip` (present), `sha256sum` (coreutils).

Measured with `apt-get install --no-install-recommends`, `du -sxm /` deltas:

| Packages | Added |
| --- | --- |
| bookworm-slim itself | ~75 MB (122 MB with apt lists) |
| `ca-certificates curl jq` | +15 MB |
| `util-linux nftables` (setpriv, prlimit, nft) | +2 MB |
| `git openssh-client` | +92 MB |
| `ripgrep` | +4 MB |
| `python3` | +38 MB |
| `build-essential` | +218 MB |
| `xz-utils unzip zip less procps file` | +12 MB |
| **Total, apt lists removed** | **484 MB** |

Recommendation: keep design 4.1's `node:22-bookworm-slim` base (Node ~180-200 MB on top of the
above, **estimated, not measured**: disk was too tight to pull it), giving roughly **0.65-0.7 GB
unpacked without the app or CLIs**, ~0.45 GB if `build-essential` goes to a `-full` tag. The
CLIs then live on the data volume: 326 MB (Claude) + 528 MB (Cursor) per installed version,
about 1.7 GB with one previous version of each kept for rollback; the disk watermark (design
9.2) should count it.

Minimal apt line for the image:

```
apt-get install -y --no-install-recommends \
  ca-certificates curl jq util-linux nftables git openssh-client ripgrep \
  python3 build-essential xz-utils unzip zip less procps file
```

`ripgrep` is not needed by either CLI (both carry their own) but agents call `rg` from the shell.

## Recipes

Both run as `polvo` inside the container, with any `HOME`. `ROOT=/opt/polvo-harness` (on the
data volume, owned `polvo`, 0755). Both were run as written below except the `current` symlink
step, which was not exercised.

### Claude Code

Image build, once (root):

```
curl -fsSL https://downloads.claude.ai/keys/claude-code.asc | gpg --dearmor > /usr/local/share/polvo/claude-code.gpg
gpg --show-keys /usr/local/share/polvo/claude-code.gpg | grep -q 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE
```

(or commit the dearmoured key to the repo; then `gnupg` is not needed at build time either).

Install (pinned `V=2.1.322`):

```sh
#!/bin/sh
# Args: VERSION ROOT KEYRING
set -eu
V="$1"; ROOT="$2"; KEYRING="$3"
BASE=https://downloads.claude.ai/claude-code-releases
case "$(uname -m)" in x86_64|amd64) A=x64;; aarch64|arm64) A=arm64;; *) exit 1;; esac
P="linux-$A"
mkdir -p "$ROOT/claude"; chmod 0755 "$ROOT/claude"
STAGE="$(mktemp -d "$ROOT/claude/.stage-$V.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
curl -fsSL -o "$STAGE/manifest.json"     "$BASE/$V/manifest.json"
curl -fsSL -o "$STAGE/manifest.json.sig" "$BASE/$V/manifest.json.sig"
gpgv --keyring "$KEYRING" "$STAGE/manifest.json.sig" "$STAGE/manifest.json"
[ "$(jq -r .version "$STAGE/manifest.json")" = "$V" ]
SUM="$(jq -er --arg p "$P" '.platforms[$p].checksum' "$STAGE/manifest.json")"
curl -fsSL -o "$STAGE/claude" "$BASE/$V/$P/claude"
echo "$SUM  $STAGE/claude" | sha256sum -c -
chmod 0755 "$STAGE/claude" "$STAGE"; rm -f "$STAGE/manifest.json.sig"
mv -T "$STAGE" "$ROOT/claude/$V"
trap - EXIT
"$ROOT/claude/$V/claude" --version
# then: ln -sfn "$V" "$ROOT/claude/current.tmp" && mv -T "$ROOT/claude/current.tmp" "$ROOT/claude/current"
```

- Pin: the version string; the manifest's own `version` is checked.
- Update switches in the child env: `DISABLE_AUTOUPDATER=1` (already set) **and**
  `DISABLE_UPDATES=1` (to add).
- Size: 326 MB arm64 (341.5 MB file), 341.9 MB x64 file.

### Cursor CLI

Pin table kept in the repo (example, values from this spike; x64 not downloaded):

```
CURSOR_BUILD=2026.11.17-f532c45
CURSOR_SHA256_arm64=dff929e5e5ace2ced880290095df5938545267d73fd1d84be669be75dbdc1558
CURSOR_SHA256_x64=189ed41d8963cd22dcdafbbd62f072cc55ac08374c922dbd04aee525f4018ab6   # from .sha256, not re-hashed
```

Install:

```sh
#!/bin/sh
# Args: BUILD_ID ROOT SHA256   (SHA256 from our pin table for this arch)
set -eu
V="$1"; ROOT="$2"; WANT="$3"
case "$(uname -m)" in x86_64|amd64) A=x64;; aarch64|arm64) A=arm64;; *) exit 1;; esac
URL="https://downloads.cursor.com/lab/$V/linux/$A/agent-cli-package.tar.gz"
mkdir -p "$ROOT/cursor"; chmod 0755 "$ROOT/cursor"
STAGE="$(mktemp -d "$ROOT/cursor/.stage-$V.XXXXXX")"
trap 'rm -rf "$STAGE" "$STAGE.tgz"' EXIT
curl -fsSL -o "$STAGE.tgz" "$URL"
echo "$WANT  $STAGE.tgz" | sha256sum -c -
tar --no-same-owner --no-same-permissions --strip-components=1 -xzf "$STAGE.tgz" -C "$STAGE"
chmod -R u+rwX,go+rX,go-w "$STAGE"
[ "$("$STAGE/cursor-agent" --version 2>/dev/null)" = "$V" ]
mv -T "$STAGE" "$ROOT/cursor/$V"
# then: ln -sfn "$V" "$ROOT/cursor/current.tmp" && mv -T "$ROOT/cursor/current.tmp" "$ROOT/cursor/current"
```

- Pin: the full build id `<date>-<commit>`; `--version` must equal it.
- Update switches: `channel: "static"` in the per-run `cli-config.json` (already written);
  optionally `--disable-auto-update`. A manual `cursor-agent update` by an agent cannot be
  blocked; it only fills that space's HOME (~530 MB), never the pinned install.
- Size: 528 MB arm64 unpacked (175.5 MB download); x64 download 177.0 MB.

## Open items

- Confirm the homelab's build id (`/usr/local/bin/cursor-agent --version`) and re-hash it.
- A real agent run of each CLI from `/opt/polvo-harness/...` as a pool uid (login needed) to
  confirm no write next to the binary during a session and no background update with the
  plugin's env/config.
- amd64 execution (only metadata was checked).
- Whether old Cursor builds keep working against Cursor's servers (R4) is untested; downloads of
  a 14-month-old build still succeed.
- Product changes this implies (not made): `DISABLE_UPDATES=1` in `CLAUDE_ADAPTER_ENV`; the
  `current` symlink convention for `POLVO_*_BIN`; a clearer "not installed" health message.
