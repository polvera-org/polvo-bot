# Pre-release update channel, and retiring `dev`: design

- **Decision:** Each push to a version branch (`v0.5.0`) builds, smoke-tests and signs that
  commit in CI. It publishes the commit as a GitHub pre-release with its own non-`v` tag,
  `prerelease-<version>`, with the same signed files a release has. An install upgrades to it
  through the existing `polvo upgrade` path, which gains `--branch`/`--sha` and one tag-mapping
  function. The app asks for an upgrade by dropping a validated `key=value` request file. A
  root-owned systemd path unit on the host picks it up, runs `polvo upgrade`, and writes its
  status into a folder the container mounts read-only. `dev` is retired: the GitHub default
  branch becomes the current version branch, and every tool that used `dev` reads the default
  branch instead.

Status: design, for implementation in three PRs into `v0.5.0` (section 10). The owner's decisions
are in section 11 and are final. New names (files, flags, routes, env) are marked **new**;
everything else exists in the code today.

---

## 1. What exists (read before designing)

| Piece | Where | What matters here |
| --- | --- | --- |
| Release build | `.github/workflows/image.yml` | `version` → `build` (amd64, arm64, smoke) + `template` → `publish` (approval) → `release` (`release-assets.sh`, `attest-build-provenance` on the files, `gh release create`). Tag-only, environments `release-push`/`release`. |
| Release files | `deploy/workspace/release-assets.sh` | Stamps `install.sh` with `DEFAULT_VERSION`, `DEFAULT_DIGEST`, `DEFAULT_SANDBOX_DIGEST`, Sandcrab pin, `RELEASE_SUMS`; writes `SHA256SUMS`. **Refuses a version ≠ `API_VERSION`.** |
| Installer | `deploy/workspace/install.sh` `fetch_files`, `verify_release`, `check_release_digest` | Fetches `RELEASE_BASE_URL/v$VERSION/<file>`. Verifies with `gh attestation verify --signer-workflow …/image.yml --source-ref refs/tags/v$VERSION --deny-self-hosted-runners`, and says "NOT verified" without gh ≥ 2.49. |
| CLI | `deploy/workspace/polvo` `cmd_upgrade`, `newest_release`, `newest_listed_release`, `release_install_sh`, `version_newer`, `take_lock`, `take_snapshot`/`restore_snapshot` | backup → snapshot → `install.sh --from-upgrade --no-start` → pull → (sandbox repin) → up/health/verify → automatic rollback. One lock per install (`.polvo.lock`). An install on a pre-release version (`*-*`) reads the release **list**, takes tags matching `"v…"` only, and picks the newest. |
| Ops socket | `apps/api/src/ops/isolation.ts` `createOpsSocket` | Container-internal: the API listens on `<POLVO_DATA_DIR>/ops/api.sock` (dir 0700, `polvo`), and `polvo verify` connects through `docker compose exec`. The direction is **host → API**, with request/response over a live process. |
| Server layout | `compose.sandcrab.yaml`, README "On a server" | `/var/lib/polvo` is a host folder bound at the same path; `/run/sandcrab-server` is already a **read-only** host-dir bind on top of the `/run` tmpfs. `polvo` runs as the install dir's owner (root on a server). |
| Owner | `apps/api/src/modules/instance/instance.routes.ts` (`/api/instance/isolation`) | Install owner = `getBootstrap().ownerUserId === userOf(req).id`. One owner per install (`apps/api/src/auth.ts`). |
| Version shown | `apps/api/src/compose.ts` `API_VERSION`, `/health`, `/api/about` | Hard-coded const; image.yml greps it. On branch `v0.5.0` it still reads `0.4.0` until the release commit. |
| Web update | `apps/web/src/lib/update.ts`, `routes/settings/AboutSettings.tsx` | Reloads the *bundle* only. No server-upgrade UI exists. |

Two facts drive the design:

1. `API_VERSION` on a version branch is the previous release, so a pre-release image cannot get
   its version from that const.
2. A pre-release published as a normal `v…` GitHub pre-release would be picked up by
   `newest_listed_release` on any RC install (`0.4.1-rc.1` < `0.5.0-pre.…`), and the
   `v*` tag ruleset forbids CI from creating such tags anyway.

---

## 2. Shapes considered

### 2.1 Where pre-release artifacts live

- **A (chosen): one GitHub pre-release per built commit, tag `prerelease-<version>`, plus GHCR
  tags `<version>`.** The workflow reuses `release-assets.sh` and the attestation step exactly as
  the release path does. The installer changes in one place: a `release_tag()` function chooses
  `v$VERSION` or `prerelease-$VERSION`, and a matching signer and source ref. The tag does not
  start with `v`, so the `v*` tag ruleset, `releases/latest` (marked `--prerelease
  --latest=false`) and `newest_listed_release`'s `"v…"` filter all ignore it today, with no code
  change. Cost: up to *keep* (5) entries per active branch on the public Releases page, pruned
  automatically.
- **B (rejected): registry-only plus a signed manifest.** Images carry the install files under
  `/opt/polvo/install/`, the host lists GHCR tags through the registry API, and `gh attestation
  verify oci://…` checks the image. The Releases page stays clean, but three things go wrong:
  install.sh needs a third source kind next to `release` and `clone` (a large change to a
  3 000-line script on the release-critical path), `polvo` needs a registry token and tag-paging
  client written in bash, and the app image changes for releases too. Much more new machinery to
  save a few Releases entries.
- **C (rejected): one rolling release per branch (`prerelease-v0.5.0`).** Its tag moves on every
  build, which breaks the "a tag is never moved" rule. Assets would need per-build name prefixes,
  so the installer's `<base>/<tag>/<file>` layout breaks.
- **Workflow artifacts (rejected):** downloading them needs an authenticated token even on a
  public repository, and they expire.

### 2.2 Host ↔ container channel for "please upgrade"

- **A (chosen): spool files + systemd path unit.**
  - The container writes `/var/lib/polvo/ops/upgrade/request` (a host folder on a server
    install).
  - `polvo-update.path` (`PathExists=`) starts the oneshot `polvo-update.service`, which runs
    `polvo update-request` as root.
  - Status goes to the root-owned host folder `/var/lib/polvo-update/`, which the container
    mounts **read-only** at `/run/polvo-update` (the same pattern as `/run/sandcrab-server`).
  - Nothing runs long-lived. systemd gives one-at-a-time execution and journald logs. The state
    is files, so it survives the container being replaced mid-upgrade, which is the normal case.
- **B (rejected): reuse the ops socket pattern with a root daemon on `host.sock`.**
  - The direction is reversed: the container would connect out to a root process. That needs a
    long-lived root daemon, a socket the container's uid can open (group or mode plumbing), and
    an HTTP or JSON parser in that daemon.
  - The connection dies when the container it serves is replaced, so progress has to be
    persisted to files anyway.
  - It adds a privileged daemon and solves nothing that A does not.
- **C (rejected): the host polls the API's existing ops socket on a timer.** This needs
  `docker compose exec` or a host path into the 0700 `polvo` folder, adds polling delay, and
  still needs a status channel back.

### 2.3 How "the current version branch" is found (Retiring dev)

- **A (chosen): the GitHub default branch is the current version branch.** It is one setting,
  flipped once per cycle. `origin/HEAD`, `gh pr create` with no `--base`, Dependabot with no
  `target-branch`, `${{ github.event.repository.default_branch }}`, GitHub's own "Closes #n"
  auto-close (which only fires on merges into the default branch, so today it never fires for PRs
  into `dev`), and the agent pre-push hook (it already protects the remote's default branch) all
  follow it with no per-tool config.
- **B (rejected): `main` stays the default, and a resolver script finds the newest untagged `v*`
  branch.**
  - Every tool and every doc has to call the resolver.
  - Dependabot's `target-branch` has to be edited every cycle.
  - A bare `gh pr create` targets `main`, which is now the release-only branch, and AGENTS.md
    already warns about exactly that mistake.
  - "Closes #n" stays broken.
  - Its one advantage, visitors landing on released code, is weak: README's install command
    already points at `releases/latest`.

---

## 3. Versioning scheme (frozen)

```
<X.Y.Z>-pre.<N>.g<sha12>          e.g. 0.5.0-pre.1287.g3f2a9c1b7d04
```

- `X.Y.Z` is the version branch name without `v`. A branch must match
  `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$` (**`VERSION_BRANCH_RE`**). The same
  regex is written in bash (`polvo`, `install.sh`, the workflow) and in TS (`packages/shared`).
- `N` = `git rev-list --count HEAD` (a full fetch). Version branches refuse non-fast-forward
  pushes (section 8.5), so `N` grows strictly along a branch, and newer builds compare greater.
- `g<sha12>` = `git rev-parse --short=12 HEAD`, the same value as image.yml's `build` output and
  `POLVO_BUILD`. The `g` prefix keeps the identifier alphanumeric. A purely numeric short sha with
  a leading zero would be invalid semver.
- **Order** (`version_newer` in `polvo`, unchanged, and a new TS twin `compareVersions`):
  `0.4.0 < 0.5.0-pre.1200.g… < 0.5.0-pre.1287.g… < 0.5.0-rc.1 < 0.5.0` (`pre` < `rc` in ASCII).
  It sorts before `0.5.0` and before any RC of it.
- It is a valid Docker tag (`[A-Za-z0-9_.-]`, ≤ 128) and matches `polvo`'s and
  `release-assets.sh`'s existing `VERSION_RE`.
- **Pre-release version regex (`PRE_VERSION_RE`, new):**
  `^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-pre\.([1-9][0-9]*)\.g([0-9a-f]{12})$`
- **Names derived from a version `V`:**

  | What | Release `V` | Pre-release `V` |
  | --- | --- | --- |
  | GitHub tag / release | `vV` | `prerelease-V` |
  | Images | `polvo:V`, `polvo-isolation:V` | same |
  | Signer workflow | `.github/workflows/image.yml` | `.github/workflows/prerelease.yml` |
  | Attested source ref | `refs/tags/vV` | `refs/heads/vX.Y.Z` |

- **Version the running image reports:** the Dockerfile's `app` stage gets
  `ARG POLVO_IMAGE_VERSION=` → `ENV POLVO_IMAGE_VERSION=$POLVO_IMAGE_VERSION` (**new**).
  `compose.ts` uses `opts.version ?? config.imageVersion ?? API_VERSION`. `config.imageVersion`
  is read in `config.ts` from `POLVO_IMAGE_VERSION`; empty means null. The reusable build passes
  the version for both paths. For a release it equals `API_VERSION` (image.yml already enforces
  that), so release behaviour is unchanged. `polvo.env` could override it; that only mislabels
  the owner's own install, so no guard is added.
- `/api/about` gains `build: string | null` (`POLVO_BUILD`, the commit's 12 chars), so the UI can
  show the commit too.

---

## 4. CI (frozen)

### 4.1 Workflows

| File | Trigger | Role |
| --- | --- | --- |
| `.github/workflows/image-build.yml` **new** | `workflow_call` only | Contains the `build` (matrix amd64/arm64: build by digest, pull back, smoke the entrypoint and stack, secret scan, digest artifact) and `template` jobs, **moved verbatim** from image.yml. Inputs: `version`, `build` (sha12), `environment`. Outputs: `template_digest`; the per-arch digests stay as artifacts `digest-<arch>` as today. Passes build-args `POLVO_BUILD` and `POLVO_IMAGE_VERSION=<version>`. |
| `.github/workflows/image.yml` | unchanged triggers | `version` → `uses: ./.github/workflows/image-build.yml` with `environment: release-push` → `publish` → `release`, **unchanged**. The attest step stays in this file, so the signer identity (`image.yml`) that install.sh checks does not change. |
| `.github/workflows/prerelease.yml` **new** | `push: branches: ['v[0-9]+.[0-9]+.[0-9]+']` with `paths-ignore: ['docs/**', '**/*.md']`; `workflow_dispatch` (run from a version branch); `schedule` weekly (prune only) | See 4.2. |

Rule: **an attestation step never lives in the reusable workflow.** A reusable workflow's file
becomes the certificate's signer workflow, which would break `--signer-workflow` for releases.

### 4.2 `prerelease.yml` jobs

```
version ── build-images (uses image-build.yml, environment: prerelease) ── publish ── release ── prune
```

- `permissions: {}` at the top, with per-job grants like image.yml. Runners are GitHub-hosted
  (`ubuntu-24.04`, `ubuntu-24.04-arm`). They are also the only ones `--deny-self-hosted-runners`
  accepts.
- `concurrency: { group: prerelease-${{ github.ref }}, cancel-in-progress: false }`. One run per
  branch at a time and none cancelled half-way. GitHub keeps only the newest pending run, so a
  burst of merges builds the first and the last.
- **`version`** (contents: read, packages: read):
  - `github.ref` must match `^refs/heads/v<X.Y.Z>$`. Use the full ref, never `ref_name`: tag
    `v0.5.0` and branch `v0.5.0` share a `ref_name`.
  - Computes `version` and `build` (`fetch-depth: 0`).
  - If release `prerelease-<version>` **and** both image tags exist, it sets `skip=true`, and
    every later job is skipped. A re-run of the same commit is a successful no-op.
  - If only part of it exists, it fails and says what to delete (same rule as releasing.md's
    partial publish).
- **`build-images`**: the reusable workflow with `environment: prerelease`. **New environment:**
  deployments limited to branches matching `v*.*.*`, no reviewers. Push happens after a PR merge
  that the version-branch ruleset gated on `ci ok`.
- **`publish`** (environment `prerelease`; packages: write, id-token: write, attestations: write):
  - Tags the manifest list `polvo:<version>` and the template `polvo-isolation:<version>`, with
    the same dry-run checks as image.yml's publish.
  - **Attests both image digests:** `actions/attest-build-provenance` with `subject-name`,
    `subject-digest`, `push-to-registry: true`.
  - No approval step: a pre-release is approved by the owner when they choose it in the app.
- **`release`** (environment `prerelease`; contents: write, id-token: write, attestations: write):
  - `release-assets.sh <version> <digest> <sandbox digest> <dir>`.
  - `attest-build-provenance` on `<dir>/*`, as image.yml does.
  - `gh release create prerelease-<version> --target <sha> --prerelease --latest=false --title
    "polvo <version> (pre-release of v<X.Y.Z>)"`.
  - The notes start with the warning copy from section 7.3, list both digests and the commit
    link, and give the CLI command `sudo polvo upgrade --branch v<X.Y.Z> --sha <sha12>`.
- **`prune`** (contents: write, packages: write; also runs alone on `schedule` and dispatch;
  `continue-on-error: true` so a prune failure never fails a publish). **Retention (frozen):**
  - Per version branch, keep the newest **5** `prerelease-*` releases by `N`. Delete older ones
    with `gh release delete <tag> --cleanup-tag --yes`.
  - A branch whose final tag `vX.Y.Z` exists keeps **0** builds once the tag is **14 days** old.
  - For every deleted release, delete the GHCR package versions that carry its `<version>` tag on
    `polvo` and `polvo-isolation`. Their untagged per-arch children are left as they are: public
    package storage is free, and deleting children risks breaking a live index.
  - If the token lacks admin rights on the package, image pruning logs a warning and skips (see
    decision 3, section 11).

### 4.3 `release-assets.sh` change (frozen)

The version check becomes either:

- `version == API_VERSION` (unchanged), **or**
- the version matches `PRE_VERSION_RE` **and** its `g<sha12>` equals
  `git -C <root> rev-parse --short=12 HEAD`.

Anything else is refused as today. The check is self-checking: a pre-release name cannot be
stamped onto another commit's files.

### 4.4 CI for PRs into version branches

This is covered in section 8.2 (the same change that retires `dev`).

---

## 5. CLI contract (frozen)

### 5.1 `polvo upgrade`

```
polvo upgrade [version] [--digest sha256:…] [--no-backup] [--allow-unpinned]   # today, unchanged
polvo upgrade --branch vX.Y.Z [--sha <7..40 hex>] [--no-backup]                 # new
```

- **`release_tag <version>`** (new, in both `polvo` and `install.sh`) returns `prerelease-$v`
  when `$v` matches `PRE_VERSION_RE`, else `v$v`. Every `…/v$VERSION/…` URL in both scripts goes
  through it: `release_install_sh`'s URL in `cmd_upgrade`, `fetch_files`, `verify_release`'s
  bundle URL, and the `polvo` download in install.sh's sandbox check. So `polvo upgrade
  0.5.0-pre.1287.g3f2a9c1b7d04` works by itself, and `--branch` is only a resolver in front of it.
- **`--branch`:**
  - Requires a release install (`SOURCE` = `release` or empty). On a clone it fails with "a clone
    upgrades from its own checkout", exit 1.
  - The branch must match `VERSION_BRANCH_RE`.
  - Reads `LIST_URL` (the existing releases list, `per_page=100`), keeps `tag_name` values
    `prerelease-<v>` where `v` matches `PRE_VERSION_RE` and `X.Y.Z` is the branch's.
  - Without `--sha` it picks the largest `N`. With `--sha` it picks the one whose sha12 starts
    with the given prefix (lowercased). Two matches → exit 1, "ambiguous". None → **exit 13**.
  - `--digest` and `--allow-unpinned` are refused together with `--branch` (exit 1). The digest
    always comes from that pre-release's own `install.sh` (`--digest-from-release`, as today).
- **Forward-only guard (new, applies to `--branch` and to any pre-release `version`):**
  - When the target is not `version_newer` than the installed version, refuse with **exit 14**
    and, verbatim:
    `<target> is older than the installed <installed>. Database changes cannot be undone, so
    polvo only moves forward. To go back, restore the backup taken before the upgrade: sudo
    polvo restore --force <install dir>/backups/pre-upgrade-…tar`
  - Equal version → "already on it", exit 0, as today.
- **Plain `polvo upgrade` on a pre-release install:**
  - The existing `newest_listed_release` path already skips `prerelease-*` tags. Once `0.5.0`
    ships it upgrades to it, which is the way back to the official channel.
  - While the newest official release is older, the existing "already on …" message gains one
    line: `This install runs a pre-release. The official releases catch up with it at <X.Y.Z>;
    to go back to <newest> now, restore the pre-upgrade backup (polvo restore --force <file>).`
- **Signature policy:** the same as releases. It is verified when gh ≥ 2.49 is present, and
  otherwise says "NOT verified" (decision 2, section 11). For a pre-release, install.sh's
  `verify_release` uses signer `.github/workflows/prerelease.yml` and `--source-ref
  refs/heads/v<X.Y.Z>`. Ayan checks whether this gh supports `--source-digest <full sha>` and adds
  it when it does.
- **Exit codes of `polvo upgrade` (frozen; README "Upgrade" gets this table):**

  | Code | Meaning |
  | --- | --- |
  | 0 | Upgraded, or nothing to do |
  | 1 | Failed before anything stopped, or refused (usage, lock held, fetch/verify/pull failed); still on the old version |
  | 5 | The rollback's wall check failed; the stack is stopped (existing) |
  | **12** | The new version failed start/health/verify; rolled back to the old one, which is running and verified. **This replaces today's exit 1 on that path** (the only release-visible change; nothing in the repository reads that code; Ayan checks with `git grep`) |
  | **13** | `--branch`: no pre-release build for that branch/sha |
  | **14** | Refused: the target is older than the installed version (forward-only) |
  | 130 | Interrupted; files restored (existing) |

- **Progress hook (new, internal):** when `POLVO_STATUS_FILE` is set, `cmd_upgrade` calls
  `progress <step>` at each stage: `resolve`, `backup`, `fetch`, `pull`, `start`, `verify`,
  `rollback`. It updates that file's `step` and `updatedAt` atomically (tmp + `mv`). Unset means
  a no-op. Only the helper sets it.

### 5.2 `polvo update-request` (new; the host helper's body)

This is the systemd service's `ExecStart`, and it can be run by hand. It is listed in `usage`
under "used by the polvo-update service". Steps:

1. **Server install only.** `.env` must have `POLVO_LAYOUT=host-folders` and it must run as root.
   Otherwise it exits 1.
2. **Take the request** at `/var/lib/polvo/ops/upgrade/request` (constant `REQ`). It must be a
   regular file, **not a symlink**, with no symlink in `/var/lib/polvo/ops/upgrade` either, owned
   by the owner of `/var/lib/polvo`, and ≤ 1024 bytes. It is moved aside to a root-private temp
   path in `$DIR` (`mv`, not `cp`, so it is consumed once), then parsed from there.
3. **Parse strictly.** Every line is `^(schema|id|kind|branch|sha|version)=[A-Za-z0-9._-]{0,64}$`
   with each key at most once. Then: `schema=1`; `id` is a UUID; `kind` is `release` or
   `prerelease`.
   - `prerelease` needs `branch` (`VERSION_BRANCH_RE`) and `sha` (exactly 12 hex), and has no
     `version`.
   - `release` takes an optional `version` (`VERSION_RE`, **not** `PRE_VERSION_RE`) and no
     `branch` or `sha`.
   - Anything else gives status `refused` with a fixed message that **never echoes the file's
     content**.
4. **Idempotency.** If the `id` equals the current `status.json` id, the request is dropped.
5. Write status `running`, step `resolve`.
6. Run `"$DIR/bin/polvo" upgrade --branch <b> --sha <s>`, or `polvo upgrade [<version>]`, as a
   **child process** with `POLVO_STATUS_FILE` set. Never with `--no-backup`, `--digest` or
   `--allow-unpinned`, and never with a URL, repository or env from the request. The repository
   and URLs are the host's: `polvo`'s constants.
7. Map the exit code: 0 → `succeeded`, 12 → `rolled_back`, 13/14 → `refused`, anything else →
   `failed`. Then write the final status, with `log` set to the child's last 40 output lines.
   `polvo` and install.sh never print secrets; that is an existing invariant.

### 5.3 Host files (new; shipped like the other release files)

- `deploy/workspace/polvo-update.path`: `PathExists=/var/lib/polvo/ops/upgrade/request`,
  `Unit=polvo-update.service`.
- `deploy/workspace/polvo-update.service`: `Type=oneshot`,
  `ExecStart=/usr/local/bin/polvo update-request`, `TimeoutStartSec=60min`, no `Restart=`.
- Both are added to `SHIPPED_FILES`, which brings them into `SHA256SUMS`, `RELEASE_SUMS` and the
  snapshot. In server mode, `install.sh` copies them to `/etc/systemd/system/`, runs
  `systemctl daemon-reload && systemctl enable --now polvo-update.path`, and creates
  `/var/lib/polvo-update` (root 0755). It writes `helper.env` there (0644):
  `schema=1`, `channel=1`, `repo=polvera-org/polvo-bot` (install.sh's `RELEASE_REPO`).
  `uninstall` disables and removes them.
- `compose.sandcrab.yaml` gets a read-only bind `/var/lib/polvo-update` →
  `/run/polvo-update`, with `create_host_path: true` (mirrors the `/run/sandcrab-server` entry).

### 5.4 Status file (frozen): `/var/lib/polvo-update/status.json`

Root 0644, written atomically. It is seen in the container as `/run/polvo-update/status.json`.

```json
{
  "schema": 1,
  "id": "0b8f…-uuid",
  "kind": "prerelease",
  "state": "running",
  "step": "pull",
  "from": "0.4.0",
  "to": "0.5.0-pre.1287.g3f2a9c1b7d04",
  "branch": "v0.5.0",
  "sha": "3f2a9c1b7d04",
  "backup": "pre-upgrade-0.4.0-to-0.5.0-pre.1287.g3f2a9c1b7d04-20261207T101500Z.tar",
  "verified": true,
  "message": "One sentence for a person.",
  "log": ["last", "40", "lines"],
  "exitCode": null,
  "startedAt": "2026-12-07T10:15:00Z",
  "updatedAt": "2026-12-07T10:16:10Z",
  "finishedAt": null
}
```

- `state` is one of `running`, `succeeded`, `failed`, `rolled_back`, `refused`.
- `step` is one of `resolve`, `backup`, `fetch`, `pull`, `start`, `verify`, `rollback`, `done`.
- `backup` holds a **file name only**, never a path with a host layout beyond the install dir.
- `verified` is true when the signature was checked, false when it was "NOT verified", and null
  when unknown.
- `to`, `branch`, `sha`, `backup` and `exitCode` may be null.
- Values written are only validated tokens and polvo's own sentences. The writer escapes JSON
  (install.sh's `json_str`).

---

## 6. API contract (frozen)

### 6.1 Placement

- Routes: `apps/api/src/modules/instance/update.routes.ts` exports `updateRoutes(app, ctx)`.
  It is called in `apps/api/src/app.ts` beside `instanceRoutes`.
- Logic: `apps/api/src/updates.ts` (**new**, src-level per AGENTS "anything else"). It holds
  `discoverReleases(fetch)`, `readHelper(dir)`, `readStatus(dir)` and `writeRequest(dir, req)`,
  with fs and fetch injected. Paths come from constants: the request dir is
  `path.join(config.dataDir, "ops", "upgrade")`, the status dir is `/run/polvo-update`. Both can
  be overridden through deps in tests. **No new env var.**
- Wire shapes: `packages/shared/src/updates.ts` (**new**, exported from the shared index). It
  holds the zod schemas below, `VERSION_BRANCH_RE`, `PRE_VERSION_RE` and `compareVersions(a,b)`.
  `compareVersions` mirrors `version_newer` exactly; a shared vector table is tested in both
  languages (section 10, PR2).
- Owner check: `requireInstanceOwner(req)` (**new**) in `apps/api/src/http/context.ts`, beside
  `requireSpaceOwner`. It throws `ApiError("forbidden", "Only the owner of this install can
  update it.")` unless `getBootstrap()?.ownerUserId === userOf(req).id`. All three routes use it.
  Switching `/api/instance/isolation` to it is an optional one-line change in the same PR.
- `config: { space: "none" }` on all three routes (host-level, like `/api/instance/isolation`).

### 6.2 Discovery

- The API asks GitHub from inside the container:
  - `GET https://api.github.com/repos/<repo>/releases/latest` for the official channel;
  - `GET …/releases?per_page=100` for pre-releases.
- `<repo>` comes from `helper.env`'s `repo`, or the constant `polvera-org/polvo-bot` when there
  is no helper.
- Requests are unauthenticated and cached in memory for **5 minutes**. `?refresh=1` bypasses the
  cache at most once a minute.
- The result is **informational only**. The helper re-resolves everything from `branch` + `sha`
  or `version`. The API never forwards a digest or URL.

### 6.3 Routes

```ts
// GET /api/instance/update[?refresh=1]  → 200 UpdateInfo
UpdateInfo = {
  running: { version: string; build: string | null; channel: "release" | "prerelease"; branch: string | null };
  helper: "available" | "absent";          // absent: not a server install, or no helper.env
  release: { newest: { version: string; publishedAt: string; url: string } | null; newer: boolean } | null; // null: GitHub unreachable
  job: UpdateStatus | null;                 // status.json, zod-parsed; malformed → null + one warn log
  checkedAt: string;
}

// GET /api/instance/update/prereleases[?refresh=1]  → 200 PrereleaseList
PrereleaseList = {
  branches: Array<{
    branch: string;                          // VERSION_BRANCH_RE
    builds: Array<{ version: string; sha: string; builtAt: string; commitUrl: string; newer: boolean }>; // newest first, ≤ 5
  }>;                                        // highest branch first
  reachable: boolean;
}

// POST /api/instance/update  body UpdateRequestInput → 202 { job: UpdateStatus }
UpdateRequestInput =
  | { kind: "release"; version: string }                       // VERSION_RE, no "-pre."
  | { kind: "prerelease"; branch: string; sha: string };       // VERSION_BRANCH_RE; /^[0-9a-f]{12}$/
```

POST behaviour, in order:

1. `requireInstanceOwner`.
2. `helper === "absent"` → `not_configured` (503): "Updates from the app need a server install.
   On this machine run: polvo upgrade …".
3. `job?.state === "running"`, or a request file already exists → `conflict` (409): "An update is
   already running."
4. The target (the version, or the build that `sha` names in discovery) must be newer than
   `running.version` by `compareVersions`. Otherwise `validation_error` (422), with the
   forward-only sentence.
5. A `prerelease` sha that discovery does not know → `validation_error`: "No build of that commit
   was found."
6. Write `request` atomically (tmp in the same dir, `rename`) with a fresh `id` (`randomUUID`).
7. Answer 202 with a synthesized `{ state: "running", step: "resolve", id, … }`. The UI then
   polls GET.

`UpdateStatus` is a zod mirror of section 5.4. `requestedBy` is not written: the install has one
owner.

---

## 7. UI spec (frozen)

### 7.1 Placement

- **New page** `/settings/updates` (`apps/web/src/routes/settings/UpdatesSettings.tsx`, with a
  route in `routes/settings/index.tsx`).
- Its destination sits in `SETTINGS_GROUPS` "More", between Advanced and About: label
  "Updates", gloss "Official releases, and pre-releases for testing", icon Phosphor
  `ArrowCircleUp`, scope `"server"`, keywords `update upgrade release version pre-release`.
- About's "Version" row links to it.
- Data comes from `apps/web/src/api/updates.ts` (`useUpdateInfo`, `usePrereleases`,
  `useStartUpdate`), mirrored in `apps/web/src/mock/domains/updates.ts`. The mock offers a
  scenario for each state in 7.4.
- Only `@polvo/ui` components are used: `PageScaffold`, `RowGroup`, `NavRow`, `Button`,
  `Checkbox`, `Select`, `Banner`, `StatusPill`, `ConfirmDialog`, `CodeBlock`, `Skeleton`. No
  native controls; flame/lime/sky tokens per DESIGN-A. Light and dark, 1280 and 360.

### 7.2 Layout, top to bottom

1. **RowGroup "This install"**: Version (`running.version`, plus the short commit when `build`),
   Channel ("Official releases" or "Pre-release of v0.5.0"). The aside is a "Check again" ghost
   button that refetches with `refresh=1`.
2. **RowGroup "Official releases"**: "Newest release 0.5.0", or "You have the newest release", or
   "Cannot reach GitHub right now". When `newer`, a primary "Update to 0.5.0" button opens a
   confirm dialog.
3. **RowGroup "Advanced"** (the last group): a `Checkbox` labelled "Show pre-releases".
   - It is unchecked on every visit (not persisted), **except** that it starts checked while
     `running.channel === "prerelease"`.
   - Checked, it reveals, in this order:
     - a `Banner tone="danger"` (flame), title "Pre-releases are for testing", body **verbatim**:
       > Pre-releases contain in-flight features that are guaranteed to introduce more bugs to your
       > experience. Stick to the official releases if you want the most stable version of Polvo.
     - a `Select` "Version branch", with options from `branches[].branch`. It preselects the
       running pre-release's branch, else the first (highest).
     - rows for the newest build of that branch: version, a short commit linked to `commitUrl`,
       and "built <relative time>".
     - a `Button variant="danger"` "Update to this build" (disabled unless `newer`), which opens
       a confirm dialog.
   - The brief said "type or pick". The design is **pick only**: a branch with no published
     build cannot be installed, so a free-text field only adds an error path. The owner chose
     pick only (decision 4, section 11).
4. **Helper absent**: groups 2 and 3 keep their information, but the buttons are replaced by a
   `CodeBlock` with the exact CLI (`sudo polvo upgrade` or
   `sudo polvo upgrade --branch v0.5.0 --sha <sha12>`) and one line: "Updating from the app needs
   a server install. Run this on the server."

### 7.3 Confirm dialogs (copy frozen)

- **Release:** title "Update Polvo to 0.5.0?", body:
  > Polvo takes a backup, installs 0.5.0 and restarts. It goes back to 0.4.0 by itself if the new
  > version fails its checks. The update changes the database, and that cannot be undone: going
  > back later means restoring the backup, and losing what changed since.

  Confirm button: "Update".
- **Pre-release:** title "Install a pre-release?", body:
  > This installs 0.5.0-pre.1287 (commit 3f2a9c1) from v0.5.0. Polvo takes a backup first and goes
  > back by itself if the build fails its checks. Database changes cannot be undone: to return to
  > an official release before 0.5.0 ships, you restore that backup on the server
  > (sudo polvo restore --force <file>) and lose what changed since.

  Confirm button (flame): "Install pre-release".

### 7.4 States

| State | Source | Shown |
| --- | --- | --- |
| checking | GET pending | `Skeleton` rows |
| up to date | `newer` false | Plain text, no button |
| available | `newer` true | Update button |
| updating | `job.state === "running"` | `StatusPill` (sky) "Updating: <step words>", with steps in plain words ("Taking a backup", "Downloading", "Starting", "Checking the walls", "Going back"). It polls GET every 3 s. When GET fails (the container is being replaced), it shows "Polvo is restarting…" and keeps polling. A new build then reloads the page through `lib/update.ts`. |
| succeeded | `job.state === "succeeded"` and `running.version === job.to` | One line "Updated to <to>." plus the backup file name |
| failed | `"failed"` | `Banner tone="danger"` "The update did not start. Still on <from>." plus `message`, and a collapsible `CodeBlock` of `log` |
| rolled back | `"rolled_back"` | `Banner tone="danger"` "<to> failed its checks, so Polvo went back to <from>. Database changes it made stay; the backup from before is <backup>." plus `log` |
| refused | `"refused"` | `Banner` (neutral) with `message` |
| not verified | `job.verified === false` on success | An extra lime line: "The build's signature was not checked on the server (install the GitHub CLI 2.49 or newer)." |

---

## 8. Retiring `dev`

### 8.1 The flow after

```
agent/<x>, polvo/<x>  ──PR──▶  vX.Y.Z (GitHub default branch; every push → pre-release build)
vX.Y.Z  ──PR "Release X.Y.Z" (merge commit)──▶  main  ──tag vX.Y.Z on main──▶ image.yml
then: cut v<next> from main, make it the default, delete branch vX.Y.Z (and its pre-releases prune)
```

- A patch release, such as `0.5.1`, is its own branch `v0.5.1`, cut from tag `v0.5.0`.
- **Name clash:** branch `v0.5.0` and tag `v0.5.0` coexist briefly.
  - Workflows always test the full `github.ref`, never `ref_name`.
  - People push the tag as `git push origin refs/tags/v0.5.0`.
  - The branch is deleted right after the tag (decision 1, section 11).

### 8.2 CI: `.github/workflows/ci.yml` and `scripts/ci-scope.mjs`

- `on.push.branches`: `[main, 'v[0-9]+.[0-9]+.[0-9]+']`.
- The `scope` and `ci ok` `if:` conditions: replace `github.base_ref == 'dev'` with
  `startsWith(github.base_ref, 'v')`. Expressions have no regex; `ci-scope.mjs` re-checks the
  exact pattern and skips anything that is not a version branch. Drop `github.head_ref != 'dev'`:
  `scope` runs on every non-draft PR into main, and `ci-scope.mjs` alone decides that the release
  PR gets mode "skip" (its head already carries the version branch's push run, exactly as the old
  dev → main PR did). The `if:` cannot hold that rule because expressions compare without case.
  Only that exact head is skipped (tightened in review, Ori's decision): a head that merely starts with `v` (`v1.2.3-evil`, `voice-fix`), a fork's
  branch of the same name, or another version branch (a patch branch `v0.5.1` while the default
  is `v0.6.0`) into main is checked, so "ci ok" never passes with nothing run.
- `ci-scope.mjs` holds the same rule (**new** `isReleasePr`, used by `prChecked`), from the scope
  step's `HEAD_REPO` and `DEFAULT_BRANCH` and `GITHUB_REPOSITORY`; any of them unknown means the
  PR is checked.
- Manual run "full off": `--base origin/${{ github.event.repository.default_branch }}`, replacing
  the hard-coded `origin/dev`.
- `ci-scope.mjs`:
  - **new** export `isVersionBranch(name)`, using `VERSION_BRANCH_RE`;
  - `resolveBase`: a push to `refs/heads/main` or to a version branch uses `before`;
  - `macosAllowed`: PRs into `main`, and pushes to `main` or a version branch (the version branch
    takes dev's role).
  - Header comments: replace every "dev" with "the version branch".
- Header comments of ci.yml: the same edits.
- `.github/dependabot.yml`: delete `target-branch: dev`, so updates go to the default branch, and
  update the comment.

### 8.3 Local scripts that default to `origin/dev`

`scripts/check-changed.mjs` (`defaultBase`, plus its `git fetch origin dev`), `scripts/checks.mjs`
(its fetch of `dev`) and `scripts/checks-remote.mjs` (`--base` default) all switch to one **new**
helper, `scripts/default-branch.mjs`:

- It exports `defaultBranch({ git, env })` and has a CLI that prints e.g. `v0.5.0`.
- Order: `POLVO_BASE_BRANCH` env if set (already the agent hook's name for "the folder's base") →
  `git ls-remote --symref origin HEAD` (authoritative) → local `refs/remotes/origin/HEAD` → error
  "cannot tell the default branch; pass --base".
- Callers then use `origin/<that>`.
- Local `origin/HEAD` goes stale when the default branch changes, so the helper prefers
  ls-remote, and docs tell people to run `git remote set-head origin -a` after each cycle.

### 8.4 Docs and agent rules (in PR0)

- **`AGENTS.md`, "Rules":**
  - "Cut branches from `origin/dev` … open every pull request into `dev` (`gh pr create --base
    dev`) … The owner merges `dev` into `main`" becomes "Cut branches from the current version
    branch, the repository's default (`node scripts/default-branch.mjs`), and open every pull
    request into it (`gh pr create --base "$(node scripts/default-branch.mjs)"`). The owner
    releases a version branch to `main` by pull request."
  - Checks text: "`pnpm check:changed` runs what CI would … since the default branch".
  - Push-guard sentence: "never `main`, a version branch or a tag".
- **`CONTRIBUTING.md`:** lines 63, 101, 176, 198, 320, 334–339 and 389 (branching, the base of
  checks, the CI table). The "dev to main PR" row becomes "the version branch → main PR".
- **`docs/dev.md`:** every `origin/dev` and `dev` *branch* mention (about 50 hits; most are
  `dev:stack` and similar, which stay).
- **`docs/github.md`:**
  - line 204 example: "a pull request into `v0.5.0` is not diffed against `main`";
  - line 209 example: "a branch into `main` with `v0.5.0` merged in";
  - line 753's example output.
- **`docs/releasing.md`:** a new "Version branches" section with the cycle in 8.1 and its
  commands (`gh pr create --base main --head v0.5.0`, tag on main's merge commit,
  `gh repo edit --default-branch v0.6.0`, delete the old branch). Step 1, "Raise the version",
  happens **on the version branch** before the release PR.
- **`docs/plans/ci.design.md` is NOT edited.** AGENTS.md makes `docs/plans/` build history. The
  ci.yml header still links it for background; current rules live in CONTRIBUTING/dev.md.
- `deploy/agent/hooks/pre-push` and `deploy/agent/README.md`: **unchanged.** `dev`, `develop` and
  `development` are generic protections for every owner's repositories, and the hook already
  protects the remote's default branch, which is now the version branch.

### 8.5 Review/fix loop (`packages/plugins/github`) and the engine

- **No code assumes `dev`.** `git grep` finds none in `packages/plugins/github/src`.
  - The "merged in" logic (`mergedIn` in `.polvo/pr/meta.json`, `packages/kernel/src/services.ts`
    `baseRef`, `@polvo/workspaces` `pinned-scope.ts`) is branch-agnostic: it uses the PR's base
    and "any other branch".
  - `deliver.ts` and `sync.ts` refuse to push to `repo.default_branch` or a protected head. That
    now protects the version branch automatically, which is correct.
- **Data, not code (owner's install, section 8.6):**
  - The PR-review automation's trigger `baseBranch` (`trigger.ts` `inScope`, exact match) and the
    workspace folder's base branch (Settings → Workspaces) both hold `dev` today. Set both to the
    version branch, and flip them each cycle.
  - Leave the trigger's `baseBranch` empty only if the release PR into `main` should be reviewed
    too. Don't: it is the whole cycle's diff.
- **Follow-up issue (not in these PRs):** let the trigger's `baseBranch` accept "the repository's
  default branch", so the per-cycle flip disappears. File it as `enhancement`, Area github.

### 8.6 One-time migration (owner; tier 3: rulesets, default branch, deletes)

1. Merge PR0 into `v0.5.0`. Its own PR CI runs, because `pull_request` runs the workflow from the
   merge ref. Before that, check that `git log origin/v0.5.0..origin/dev` is empty, or merge
   `origin/dev` into `v0.5.0` first.
2. **Rulesets:**
   - "Checks on dev": add `refs/heads/v*.*.*` and rename it "Checks on version branches".
   - "Protect main and dev": add `refs/heads/v*.*.*` (deletion + non-fast-forward; the owner
     deletes an old version branch with admin bypass).
   - Check in the ruleset UI that the pattern matches `v0.5.0` and nothing else in use.
   - Version branches change only by pull request with `ci ok`; creating a `v*.*.*` branch is
     restricted to admins, maintainers and the owner; no bot (polvera-bot included) bypasses the
     ruleset. A version branch's builds are installable as root (section 4), so its gate is a
     release's gate. (Done by the owner on 2026-12-08, after Vero's review of PR1.)
3. **Environment** `prerelease`: deployment branches `v*.*.*`, no reviewers. Create it **before**
   PR1 merges (the same trap releasing.md describes for `release-push`).
4. **Retarget open PRs** into `dev`: `gh pr edit <n> --base v0.5.0`, then push or close/reopen
   so CI re-runs (ci.yml ignores `edited`). None were open on 2026-12-07.
5. `gh repo edit --default-branch v0.5.0`.
6. In the owner's Polvo, set the review automation's base branch and the polvo-bot workspace's
   base branch to `v0.5.0`. Update agent memories and notes that say `origin/dev` (Ori's
   private notes are outside this repository).
7. Every local clone or worktree runs `git remote set-head origin -a`.
8. **Last**, once nothing has pushed to `dev` for a week: remove `refs/heads/dev` from both
   rulesets, then `git push origin --delete dev`.

---

## 9. Threat model and guards

**Trust boundary.** The trust boundary is the request file. Above it are the browser, the API
and the `polvo` uid in the container. Below it is root on the host. Everything above it is
treated as possibly compromised.

| Threat | Guard |
| --- | --- |
| Non-owner session starts an upgrade | `requireInstanceOwner` on every route (bootstrap owner id). |
| Compromised API or `polvo` uid writes any request | The helper accepts only `kind` + `branch`/`sha` or `version`, all regex-checked. It never takes a repo, URL, digest or flag. The worst outcome is an upgrade to **a build our CI made and signed for a version branch of the configured repo**, after a backup, with automatic rollback. |
| Downgrade or replay to break the DB | Forward-only (exit 14). The same version is a no-op (no backup), so a request loop cannot fill the disk: each upgrade must be strictly newer, and the builds are finite. The `id` is consumed once. |
| Agent run users | Cannot reach `/var/lib/polvo/ops` (0700 `polvo`). Sandboxes see only run folders. |
| Symlink or hard-link tricks in the shared folder | The request is refused when it or its folder is a symlink, the owner uid is wrong, or it is too big. It is moved out before it is read. Root **never writes** into the container-owned tree: status goes to a root-owned folder mounted read-only. |
| Tampered release files or image | Stamped `RELEASE_SUMS` + `SHA256SUMS` + attestation by `prerelease.yml` on `refs/heads/vX.Y.Z` (gh ≥ 2.49). Images are pinned by digest from the verified `install.sh` (`--digest-from-release`). The image attestations are published for anyone to check. |
| PR code publishing a pre-release | `prerelease.yml` runs on `push` to version branches only (after a ruleset-gated merge) and never on `pull_request`. Its jobs that write run in the `prerelease` environment, which is limited to `v*.*.*` branches. |
| A pre-release taken for a release | Non-`v` tag, `--prerelease --latest=false`, ignored by `releases/latest` and by `newest_listed_release`'s `"v…"` filter. A test pins that filter (section 10, PR1). |
| Secrets in logs or status | `polvo`/install.sh print no secrets (existing invariant). The status holds tokens and polvo sentences only, never request content. The API never logs the request body. |
| Two upgrades at once | The API refuses while `running` or a request exists. systemd runs one oneshot. `polvo`'s `.polvo.lock` refuses a parallel CLI upgrade (status `failed`, "another polvo command is running"). |

**Invariants that must not break:**

- Releases: image.yml's signer and source ref, `releases/latest`, `polvo upgrade` with or without
  a version on release installs (exit 12 is the one change), install.sh's verification of `v*`
  releases.

---

## 10. Implementation DAG and PRs

```
PR0 retire-dev ──▶ PR1 pre-release builds + CLI/helper ──▶ live bootstrap on the owner's server
            └────▶ PR2 API + UI (parallel with PR1; contracts above) ──┘
```

Shared-file warnings:

- `docs/releasing.md` is touched by PR0 (cycle) and PR1 (pre-release section). PR1 starts after
  PR0 merges.
- `apps/api/src/compose.ts`/`config.ts` belong to PR1. `app.ts` and `http/context.ts` belong to
  PR2.
- `packages/shared/src/updates.ts` belongs to PR2. PR1 needs no TS shapes.

### PR0: retire `dev` (first)

- **Files:** `.github/workflows/ci.yml`, `.github/dependabot.yml`, `scripts/ci-scope.mjs`,
  `scripts/ci-scope.test.mjs`, `scripts/default-branch.mjs` (new) +
  `scripts/default-branch.test.mjs` (new), `scripts/check-changed.mjs` (+ test),
  `scripts/checks.mjs`, `scripts/checks-remote.mjs`, `AGENTS.md`, `CONTRIBUTING.md`,
  `docs/dev.md`, `docs/github.md`, `docs/releasing.md` (Version branches section).
- **Tests:**
  - `ci-scope.test.mjs`: `resolveBase` for a push to `v0.5.0` and `main`, a PR into `v0.5.0`, a
    PR into `voice-fix` (no scope), and the release PR `v0.5.0` → `main` (skipped).
    `macosAllowed` for each.
  - `default-branch.test.mjs`: env override, ls-remote, stale local fallback, error.
  - `check-changed.test.mjs`: the default base follows the helper.
- **Live (Vero, after merge):** a PR into `v0.5.0` gets `ci ok`; a push to `v0.5.0` runs scope
  against `before`.

### PR1: pre-release builds, CLI, host helper

- **Files:**
  - Workflows: `.github/workflows/image-build.yml` (new), `.github/workflows/image.yml` (jobs
    moved, nothing else), `.github/workflows/prerelease.yml` (new).
  - Image: `deploy/workspace/Dockerfile` (`POLVO_IMAGE_VERSION`), `apps/api/src/config.ts`
    (`imageVersion`), `apps/api/src/compose.ts`, `apps/api/src/modules/instance/instance.routes.ts`
    (`/api/about` `build`), `packages/shared` about schema (`build` field).
  - Deploy: `deploy/workspace/release-assets.sh`, `deploy/workspace/install.sh` (`release_tag`,
    pre signer/ref, systemd units, `/var/lib/polvo-update`, `helper.env`, uninstall),
    `deploy/workspace/polvo` (`--branch/--sha`, forward-only, exit 12/13/14, `progress`,
    `update-request`), `deploy/workspace/polvo-update.path` (new),
    `deploy/workspace/polvo-update.service` (new), `deploy/workspace/compose.sandcrab.yaml`.
  - Docs: `deploy/workspace/README.md` (Upgrade, exit codes, Pre-releases), `docs/releasing.md`
    (Pre-releases), `docs/install.md` (one paragraph). Tests below.
- **Tests:**
  - `scripts/workspace-install.test.mjs`:
    - release-assets accepts a pre version only for HEAD's sha;
    - install.sh fetches `prerelease-<v>/…` and verifies with `prerelease.yml` +
      `refs/heads/v<X.Y.Z>` (stub gh records its arguments);
    - server mode installs and enables the units and writes `helper.env`; uninstall removes them.
  - `scripts/workspace-sandbox.test.mjs` (stub downloads):
    - `--branch` resolution (newest N, sha prefix, ambiguous, none → 13);
    - older → 14; equal → 0 no-op;
    - plain `upgrade` on a pre install ignores `prerelease-*` and then takes the final release;
    - a start failure → 12;
    - `POLVO_STATUS_FILE` steps;
    - `update-request`: valid → runs; symlinked file or folder, wrong owner, oversize, unknown
      key, duplicate key, bad regex, `kind=release` with `branch` → `refused` with no echo; the
      same id twice → one run; exit mapping 0/12/13/14/1.
  - shellcheck (CI `scripts` job).
  - `apps/api` test: `/health` and `/api/about` report `POLVO_IMAGE_VERSION` when set and
    `API_VERSION` when not.
- **Live (owner-approved, tier 3):**
  - the first `prerelease.yml` run on `v0.5.0` after merge, with a summary showing digests and
    release `prerelease-0.5.0-pre.…`;
  - `gh attestation verify` by hand on `SHA256SUMS` and `oci://ghcr.io/polvera-org/polvo@<digest>`;
  - a re-run of the same commit is a no-op;
  - prune keeps 5;
  - **bootstrap** of the owner's server: its 0.4.0 `polvo` has no `--branch`, so run the pre
    build's own installer:
    `curl -fsSLO https://github.com/polvera-org/polvo-bot/releases/download/prerelease-<v>/install.sh && sudo bash install.sh`
    (a server re-run upgrades in place with a backup);
  - then `sudo polvo upgrade --branch v0.5.0` to a newer build;
  - then a forced failure (bad build or `verify` stub) shows exit 12 and rollback.

### PR2: API + UI

- **Files:**
  - Shared: `packages/shared/src/updates.ts` (new) + index export.
  - API: `apps/api/src/updates.ts` (new), `apps/api/src/modules/instance/update.routes.ts` (new),
    `apps/api/src/app.ts`, `apps/api/src/http/context.ts` (`requireInstanceOwner`).
  - Web: `apps/web/src/api/updates.ts` (new) + `api/index.ts` export,
    `apps/web/src/mock/domains/updates.ts` (new) + mock index,
    `apps/web/src/routes/settings/UpdatesSettings.tsx` (new), `routes/settings/index.tsx`,
    `apps/web/src/layout/destinations.ts`, `routes/settings/AboutSettings.tsx` (link).
- **Tests:**
  - `packages/shared/test/updates.test.ts`: the regexes and `compareVersions` against a vector
    table. The **same table** (a JSON fixture under `scripts/fixtures/` read by
    `workspace-sandbox.test.mjs` against `version_newer`; register the cross-read per AGENTS) keeps
    bash and TS order identical.
  - `apps/api/test/contract/instance.test.ts` (new): 401; 403 non-owner; helper absent → 503
    `not_configured`; running job → 409; bad branch or sha → 422; not newer → 422; unknown sha →
    422; success writes exactly the frozen `request` lines atomically and answers 202; GET parses
    a fixture `status.json`, and a malformed one gives `job: null`; discovery with stubbed fetch
    (prerelease filtering, ≤ 5 per branch, cache, `reachable: false`).
  - `apps/web` component tests for `UpdatesSettings`: each state in 7.4, the checkbox reveals the
    banner (verbatim copy), helper absent shows the CLI.
  - `pnpm web:screenshot /settings/updates` (light + dark, 1280 + 360) for each mock scenario.
- **Live (after PR1's bootstrap):** from the app, owner session, update to the newest
  `v0.5.0` build. The page shows the steps, the restart, then "Updated to …". A second click
  while running gets 409. A non-owner session cannot exist on a one-owner install, so the 403 is
  covered by the contract test only. Say so in the review.

---

## 11. Decisions (owner, 2026-12-08)

The five open questions were answered; each took the recommendation. They are final.

1. **Delete the version branch right after its tag.** Yes: once the tag is pushed (the branch is
   merged into `main`), the branch is deleted. Its pre-releases are pruned 14 days later.
2. **Pre-releases install without a checked signature.** Allowed, same policy as releases:
   verify when possible (gh ≥ 2.49), and say "not verified" in the CLI and the UI otherwise.
3. **Retention:** keep 5 builds per branch. Prune GHCR tags only if the package grants this
   repository Admin access; otherwise prune only the releases.
4. **Branch choice in the UI:** pick only (a `Select` of branches that have builds); no typing.
5. **GitHub default branch = the current version branch** (section 2.3). Yes. Making the next
   version branch the default is one command per release, done by hand
   (`gh repo edit polvera-org/polvo-bot --default-branch v<next>`): a workflow would need an
   admin-scoped secret. docs/releasing.md has the step.
