# Workspace container: install, upgrade, backup and image review (Nebula)

Step `review-install` of `docs/plans/workspace-container.flow.yaml`. Scope:
`git diff 0824111..HEAD -- . ':!apps/www' ':!docs/plans'` at `dfb55a5` (10 commits, 28 files).
W9 is the isolation default and the unsafe flag, the About banner, `.dockerignore`, the pnpm pin,
the image workflow and the compose image line. W8 is `install.sh`, `polvo`, `backup.sh --volume`,
`restore.sh --volume`, the stub tests and the README. The spec is design section 14 and the
owner's brief for this step.

I reviewed it from three positions:

- a user who pipes the installer from the internet;
- a user who already has Docker work they care about, including the homelab stack this repository
  ships;
- someone who hands that user a backup file.

## Verdict

**FAIL.** There is one blocker and three majors.

The W9 isolation work is sound. Every branch of the flag table fails closed, and the container
refuses `none` twice: compose pins `users`, and the API checks again behind the entrypoint's
marker.

The installer is careful about the user's Docker context, `~/.ssh/config`, sudo and secrets. But
it assumes that the Compose project `polvo` and the volumes `polvo_*` belong to it, and the
homelab stack in this same repository uses those exact names. Restore trusts whatever is in an
archive's `secrets.env`. The backup's "no secrets" promise does not hold for agent homes. The
release path has no root of trust beyond TLS to GitHub, and by default it does not pin the image.

**Must fix before a first public release:** B1, M1, M2, M3.
**Should fix:** m1 to m12. The notes need no action now.

| # | Grade | One line |
| --- | --- | --- |
| B1 | Blocker | The default project `polvo` and the volumes `polvo_pgdata` are the homelab's names too. The installer takes over an existing project or volume without checking. `polvo uninstall` removes the other stack's containers, and `--delete-data` deletes its database volume. |
| M1 | Major, security | `restore.sh --volume` copies every line of the archive's `secrets.env` into `polvo.env`, not only the two keys. A crafted backup can set `POLVO_REQUIRE_ISOLATION=0`, `NODE_OPTIONS`, `BASH_ENV` or `LD_PRELOAD`, which the root entrypoint then reads. |
| M2 | Major, security and docs | A "no secrets" backup still carries `agent-home/` in plaintext. Cursor writes its exchanged tokens under the space HOME, and agents can write any credential there. The README promises that a copy cannot use the logins. |
| M3 | Major, supply chain (blocks a public release) | In release mode, `SHA256SUMS` comes from the same place as the files it checks, and the default install pins the image by tag only. The workflow does not produce the release assets or the digest that the installer needs. |
| m1 | Minor | When the boot self-test fails, which is the likely failure on untested runtimes, the install exits 1, not 5, and leaves the stack crash-looping with `unless-stopped`. |
| m2 | Minor, security | Traps are built by interpolating a path inside `'...'`, so a path with a `'` can inject commands. `$file.partial` next to a path the user chose can be pre-planted as a symlink in `/tmp` on macOS. |
| m3 | Minor | `--version`, `--image` and `--subnet` are barely validated. A newline in them injects lines into `.env`, and `--version` is also a URL path segment. |
| m4 | Minor, security | The installed `install.sh` treats `$DIR/../..` as a clone before the recorded source, so a world-writable grandparent can feed it files. |
| m5 | Minor | Upgrade gaps: it goes ahead with no backup when the database is down, it holds no lock and sets no trap on interrupt, rollback swaps only the image, `polvo rollback` skips verify, and the snapshot leaves out `polvo.env`. |
| m6 | Minor | Restore gaps: the account count fails open, nothing checks version compatibility, member types are not checked, and the database is started before the terminal refusal. |
| m7 | Minor | The `get-docker` path runs the downloaded script (with `--dry-run`) before consent. The sha256 it shows is compared against nothing, and the temp dir is left behind. |
| m8 | Minor | Nothing refuses to run as root or under `sudo`, so a root-owned install can land in the user's HOME. |
| m9 | Minor | The subnet check compares Docker networks only, not host routes or VPN ranges (172.30/16 is common). |
| m10 | Minor, CI | No protected environment or tag rule, and a manual dispatch can run from any ref. Base and buildkit images are not pinned. The secret scan matches names only and may flag `.env.example` files. The `docker/*` action SHAs could not be confirmed offline. |
| m11 | Minor, tests | The 25 stub tests are not in `pnpm test` or CI, and the paths that matter most are not covered. |
| m12 | Minor, docs | The docs contradict themselves on `--yes` and deleting data. The "other Compose projects are not touched" claim is false (B1). The `POLVO_TTY` test hook can stand in for explicit consent. |

## Findings

### B1 (Blocker): the installer takes over another stack's Compose project and volumes, and uninstall deletes them

**Where:**

- `deploy/workspace/install.sh:1214-1215`: the default `PROJECT=polvo`.
- `install.sh:1144-1153`: an existing volume is "kept", with no check of whose it is.
- `install.sh:949-951` and `:982`: only a running `workspace` service counts as "ours".
- `deploy/workspace/polvo:464`: `dc down --remove-orphans`.
- `polvo:490-497`: `volume rm` of the three names.
- `deploy/homelab/compose.yaml:20`: `name: polvo`, and at `:181` the external volume
  `name: polvo_pgdata`.

**Attack (no attacker needed).** The owner runs `install.sh` with no flags on a machine where the
homelab stack runs, or once ran. That is the obvious migration path from the homelab install to
the container install.

1. `choose_ports` sees 4420 taken and moves to 4421.
2. `start_stack` finds `polvo_pgdata` and prints "volume polvo_pgdata exists (kept)". It does not
   create a new one.
3. `polvo start` runs `docker compose -p polvo up -d`. Compose finds the homelab's `db` container,
   because project `polvo` and service `db` match, but with a different config. It recreates that
   container with the workspace's settings on the homelab's live data volume. The homelab's
   `polvo-db` is gone.
4. Two outcomes are likely from there. The homelab cluster's password differs, so the workspace
   API fails authentication and the install fails. Or the passwords match and the new install
   runs its migrations against the homelab's production database.
5. `polvo uninstall` then removes `polvo-test-db` and anything else in project `polvo`, because
   they count as orphans.
6. `polvo uninstall --delete-data --yes` runs `docker volume rm polvo_pgdata`. That is the
   homelab's database.

The same happens for anyone whose own project is called `polvo`. Compose names a project after its
folder by default, so a folder named `polvo` is enough.

README line 488 promises that "Containers, networks and volumes of other Compose projects are not
touched". That holds only while the names differ, and nothing makes sure they do.

**Evidence:** read, and the homelab names checked in the repository. Not run: running it on the
homelab box would do exactly this damage. A safe repro is under "Commands for the Linux box", B1.
Your real run passed `--project`, which is why it did not show up.

**Smallest fix:**

1. On a fresh install (no `.polvo-install` in `$DIR`), refuse when any container or network
   carries `com.docker.compose.project=$PROJECT`, or when any of the three volume names exists.
   The message says to use `--project <name>`.
2. Create the volumes with a label holding a random install id that is stored in `.env`, for
   example `--label org.polvera.polvo.install=<id>`.
3. On a re-run, and before every `volume rm`, require that the label matches. Refuse otherwise,
   even with `--yes`.
4. Give `down` its `--remove-orphans` only after the project check, or drop it.
5. Consider a default project of `polvo-ws`, so the homelab and container names cannot collide by
   default.

### M1 (Major, security): restoring a crafted backup can write any setting into `polvo.env`

**Where:** `deploy/homelab/restore.sh:183-196`. The `awk` merge takes every `KEY=` line of the
archive's `secrets.env`. Nothing limits it to the two keys or checks their format. The plan it
prints (`:147-149`) says only "put the backup's CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET into
polvo.env".

**Attack.** Someone hands the user a backup: "here's my setup", a shared template, or a backup
file swapped on a synced drive. Its `secrets.env` also contains lines such as:

```
POLVO_REQUIRE_ISOLATION=0
NODE_OPTIONS=--require /var/lib/polvo/agent-home/<hex>/x.js
BASH_ENV=/var/lib/polvo/agent-home/<hex>/x.sh
```

The same archive's `data.tar.gz` ships those files into the data volume.

- `compose.yaml:43-44` passes `polvo.env` as `env_file` to the workspace. Its `environment:` block
  overrides only the six variables it lists (`:46-57`). Everything else gets through.
- The entrypoint is a root bash script, so `BASH_ENV` (and `LD_PRELOAD`) run as root before the
  firewall is loaded.
- `NODE_OPTIONS` runs code in the API as `polvo`, which holds `CREDENTIALS_MASTER_KEY`.
- `POLVO_REQUIRE_ISOLATION=0` turns off the boot gate.

The restore then starts the stack without `polvo verify` (`:198-208`).

**Evidence (run):** I copied the merge `awk` into the scratch dir unchanged and ran it with a
`secrets.env` that held the two keys plus three extra lines. The output `polvo.env` contained
`POLVO_REQUIRE_ISOLATION=0` (replacing `=1`), `NODE_OPTIONS=...` and `BASH_ENV=...`.

**Smallest fix:**

- In `restore.sh`, accept exactly two lines, `^CREDENTIALS_MASTER_KEY=[0-9a-f]{64}$` and
  `^BETTER_AUTH_SECRET=[0-9a-f]{64}$`, and refuse the archive otherwise.
- Merge only those two keys.
- Make `polvo restore` end with `polvo verify`, as upgrade does.
- Optional hardening: on the root entrypoint, `unset BASH_ENV ENV LD_PRELOAD LD_LIBRARY_PATH
  NODE_OPTIONS` (or an allowlist).
- Add a stub test with an extra key.

### M2 (Major, security and docs): the default backup is not free of usable credentials

**Where:**

- `deploy/homelab/backup.sh:132-138`: archives the whole data volume except `runs/` and `tmp/`.
  That includes `agent-home/<hex>/`, the space HOME owned by the run user.
- `packages/plugins/cursor/src/auth.ts:3-6` and `files.ts:76-86`: with an API key and no polvo
  tools, the CLI runs with HOME set to the space HOME. It "exchanges the key for tokens and WRITES
  them to its credential store under HOME", `~/.config/cursor/auth.json` on Linux.
- An agent with a shell can also leave `~/.git-credentials`, `~/.config/gh/hosts.yml`, `~/.ssh/*`,
  `~/.npmrc` and similar in that HOME.
- README `:569-576` and `backup.sh:39-40` say that without `--include-secrets` "whoever gets a copy
  of the file cannot use those logins".

**Attack:** the user copies the default backup to a cloud drive, as the README itself expects. A
reader of that copy gets live Cursor session tokens, plus anything else agents left in their homes.

**Evidence:** read. I have not inspected a real archive. The Linux box command M2 below does.

**Smallest fix:**

- Exclude the known sign-in paths under `agent-home/*`: `.config/cursor`, `.cursor/auth.json`,
  `.claude/.credentials.json`, `.git-credentials`, `.config/gh`, `.ssh`, `.npmrc`, `.netrc`,
  `.docker/config.json`.
- Change the wording to "the database's saved logins stay encrypted; agent home folders are
  included and may hold tokens the CLIs or agents wrote; treat every backup as sensitive".
- Better, encrypt the archive with a key derived from `CREDENTIALS_MASTER_KEY`.
- Add a test that a planted `agent-home/x/.config/cursor/auth.json` is absent from the archive.

### M3 (Major, supply chain; blocks a public release): release mode has no root of trust and does not pin the image

**Where:**

- `install.sh:920-930`: downloads `SHA256SUMS` from the same base URL as the files and checks
  against it.
- `install.sh:38`: `POLVO_RELEASE_BASE_URL`, which any environment can point elsewhere. curl stays
  https-only.
- `install.sh:1035` and `:34-35`: no default digest. A release install with no `--digest` writes
  `POLVO_IMAGE_DIGEST=` and pulls `ghcr.io/polvera-org/polvo:<tag>`. GHCR tags can be moved.
- `.github/workflows/image.yml:416-438`: prints the digest to the job summary only. Nothing makes
  a GitHub release, attaches the eight install files or `SHA256SUMS`, or writes the digest where
  `install.sh` would find it.

**Attack:** anyone who can change a release asset or move a tag can change what runs. That is a
compromised maintainer token or a malicious workflow on any ref (see m10). The `SHA256SUMS` check
only catches corruption in transit. `curl | bash` users never see the digest.

**Evidence:** read. The stub test `no release yet` confirms that release mode fails today.

**Smallest fix (in the release workflow):**

1. Build the release assets.
2. Stamp `DEFAULT_VERSION` and `DEFAULT_DIGEST` into the released `install.sh`, and use
   `DEFAULT_DIGEST` when `--digest` is not given.
3. Write `SHA256SUMS`.
4. Sign `SHA256SUMS`, or attach GitHub artifact attestations (`actions/attest-build-provenance`;
   `gh attestation verify` on the client when `gh` is present). At the least, embed the checksums
   of the other seven files in the released `install.sh` itself, so the one file the user fetched
   over TLS anchors the rest.
5. Refuse a release install with no digest unless the user passes `--allow-unpinned`.

## Minor findings

**m1: when the boot self-test fails, the stack keeps running.**

- **Where:** `install.sh:1157` and `polvo:203`, with `apps/api/src/ops/isolation.ts:81-84` and
  `compose.ts:461`.
- **Problem:** with `POLVO_REQUIRE_ISOLATION=1`, a failed boot self-test makes the API throw. The
  container exits, `restart: unless-stopped` restarts it, the root entrypoint runs again, and so
  on. The 127.0.0.1 port stays bound by the runtime's proxy.
- `install.sh` reports "polvo did not start" and exits 1. It does not stop the stack and does not
  exit 5. The loop survives a reboot.
- The "failed verify stops the stack" path (`:1163-1166`) only runs when the boot gate passed and
  the second check failed.
- **Also:** `run polvo stop || true` (`:1164`) ignores a failed stop and still says "polvo was
  stopped".
- **Fix:** when `start` fails, run `polvo stop`. Exit 5 when the workspace log contains
  `POLVO_REQUIRE_ISOLATION=1 and the isolation self-test did not pass`. Do not print "stopped"
  unless the stop succeeded.

**m2: traps built from paths, and a predictable `.partial` file.**

- **Traps:** `install.sh:919`, `backup.sh:123` and `restore.sh:108` all build
  `trap "rm -rf -- '$path'"`. A `'` in `--dir`, `POLVO_HOME` or the `--out` folder ends the quoted
  path.
- **Evidence (run):** the same pattern with `x'; touch INJECTED; : '` created `INJECTED` on exit.
  Today this is self-inflicted. It becomes real once the GUI passes paths through.
- **`.partial` file:** `backup.sh:164` writes `"$file.partial"` beside a path the user chose. In a
  sticky world-writable folder on macOS, which lacks `protected_symlinks`, another local user can
  plant `/tmp/x.tar.partial` as a symlink to a file of the victim's. `tar -cf` then overwrites
  that file.
- **Fix:** `trap 'rm -rf -- "$stage"' EXIT` with the variable expanded when the trap fires. Write
  the archive inside `$work` and `mv` it into place.

**m3: arguments are barely validated.**

- **Where:** `install.sh:195-205` and `:224-232`.
- `--version` and `--image` are not validated at all.
- The `--subnet` glob `[0-9]*.[0-9]*.[0-9]*.0/24` accepts any text between the dots, newlines
  included.
- The values reach `kv_set`, which writes `KEY=value` lines to `.env`, so an embedded newline adds
  any line Compose will read.
- `--version` is also a URL path segment (`v$VERSION/`), so `..` segments can point at another
  repository's release on github.com.
- **Fix:**
  - `--version`: `^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`, the workflow's own regex.
  - `--image`: `^[a-z0-9.:/_-]+$`.
  - `--subnet`: four octets of 0-255.
  - `kv_set`: refuse values that contain a newline.

**m4: the installed copy prefers a clone at `$DIR/../..`.**

- **Where:** `install.sh:853`. For the installed `install.sh`, `SCRIPT_DIR` is `$DIR`, and the
  clone check runs before the recorded `POLVO_SOURCE`.
- **Problem:** with `--dir /tmp/a/polvo`, another local user can plant `/tmp/deploy/workspace/*`,
  `/tmp/deploy/homelab/backup.sh` and `/tmp/apps/api/src/compose.ts`. The next `polvo upgrade`
  copies their `polvo`, `install.sh` and `compose.yaml` into the install, and those then run as the
  user.
- **Fix:** skip the auto-detection when `$SCRIPT_DIR/.polvo-install` exists, and use the recorded
  source.

**m5: upgrade gaps.**

- **The question in the brief:** after a failed pull, `.env` is put back. `polvo:410-412` calls
  `restore_snapshot`, which copies the snapshot's `.env` over the new one. The "written
  (--no-start)" line is install.sh's own step, and the snapshot undoes it, so a later start or a
  reboot uses 0.1.0. Please confirm on the box (command m5).
- **Remaining gaps:**
  - (a) `polvo:394-399`: when `db` is not running, the upgrade warns and continues with no backup.
    The new version then runs its migrations with no way back.
  - (b) There is no trap. A Ctrl-C between `install.sh` and the pull leaves `.env` on the new
    version.
  - (c) There is no lock, so two upgrades can interleave.
  - (d) The rollback (`:422-428`) swaps the image only, and the old code then runs on the migrated
    schema. This is documented, but nothing checks that the old image tolerates it.
  - (e) `polvo rollback` (`:433-445`) does not run `cmd_verify`.
  - (f) `update_urls` can rewrite `polvo.env` during the upgrade, but `polvo.env` is not in
    `SNAPSHOT_FILES`.
- **Fix:** refuse to upgrade without a backup (start `db` to take one, or require
  `--no-backup`); `trap restore_snapshot INT TERM` around steps 3 to 5; an `mkdir` lock; verify in
  rollback; add `polvo.env` to the snapshot.

**m6: restore gaps.**

- **Account count fails open:** `restore.sh:124` sets `accounts` to 0 when `psql` fails. A broken
  query therefore counts as an empty install: no `--force` and no safety backup are needed, and the
  data volume is then emptied (`:178-180`). The database is only renamed, but the volume is gone.
  Fix: only "relation does not exist" counts as 0; any other error stops the restore.
- **Versions:** `manifest` `polvo_version` is shown but not compared. Refuse an archive newer than
  the running version.
- **Member types:** only member names are checked (`:102-104`). A `db.dump` or `data.tar.gz` that
  is a symlink is extracted, then read through (`:115`, `:121`, `:178`), which streams a host file
  into the volume. Fix: check `tar -tvf` type `-` for each member.
- **Order:** `compose up -d db` (`:117-120`) runs before the terminal and `--yes` refusal
  (`:159-164`). Move the refusal earlier.

**m7: get.docker.com.**

- `install.sh:787` runs `sh "$script" --dry-run` as the user before the yes. That is executing
  downloaded code before consent, even if the code is benign.
- The sha256 at `:783-784` is shown but compared against nothing.
- `$tmpd` is never removed.
- README `:615-617` says it "runs only after your yes".
- **Fix:** show the script's line count and path, and run its dry run only after a first yes, or
  never. Remove `$tmpd` on exit.

**m8: running as root.**

- Neither `install.sh` nor `polvo` checks `EUID`.
- Under `sudo` with HOME preserved (`sudo -E`, or some macOS sudoers setups), the install dir,
  `.env` and secrets end up root-owned in the user's HOME.
- **Fix:** refuse `EUID 0` unless `--allow-root`, and refuse when `$DIR` is not owned by the user
  running the script.

**m9: subnets.**

- `install.sh:1011-1025` checks Docker networks only.
- A VPN or a host route on 172.30.44.0/24 makes the published ports or the egress path misbehave.
- **Fix:** also check `ip route` (Linux) or `netstat -rn` (macOS) for overlaps, and warn.

**m10: the image workflow.**

- **(a) Who can publish:** `on.push.tags` and `workflow_dispatch` both publish from any ref that a
  writer pushes. There is no `environment:` with required reviewers on `build` or `publish`, and
  no tag ruleset. Fix: an environment named `release` with required reviewers, and a tag
  protection rule for `v*`.
- **(b) Unpinned images:** `node:26-bookworm-slim` and `debian:bookworm-slim` are pulled by tag
  (`pull: true`), and so is buildx's `moby/buildkit`. Provenance records the digests used, but
  builds are not reproducible.
- **(c) The secret scan** (`:320-340`) matches file names. It misses `.netrc`, `.pgpass`,
  `.git-credentials`, `.docker/config.json`, `.aws/credentials`, `auth.json` and secrets inside
  files. Its `.env` regex also matches `.env.example`, `.env.test` and similar files inside
  `node_modules`. Some packages ship them, so the first real run may fail for no reason. Run it on
  the box first (command m10).
- **(d) Action SHAs:** `actions/checkout@3d3c42e…` matches `ci.yml`, which has run. I could not
  confirm offline that `docker/login-action@8aa5831…` (v4.8.0), `setup-buildx-action@f87e599…`
  (v4.4.1), `build-push-action@c3c9e26…` (v7.4.0), `upload-artifact@cf430e0…` (v7.0.2) or
  `download-artifact@9000827…` (v8.0.2) are those tags. Command m10 checks them.
- **(e) Concurrency:** the group for a tag is `image-v1.2.3`, and for a manual run `image-1.2.3`.
  These differ, so the two can run at once, and the "already published" check has a gap between
  checking and `imagetools create`. Fix: normalise the group to the bare version.
- **(f) Untagged digests:** after a failed run they stay pullable by digest if the package is
  public (documented).
- **Fine:** no `pull_request_target`; inputs and the ref reach `run:` only through `env:`;
  `permissions: {}` at the top; `no-cache`; `persist-credentials: false`.

**m11: tests.**

- `scripts/workspace-install.test.mjs` passes, 25 of 25 (run, 41 s). It is not in `pnpm test`,
  `turbo` or `ci.yml` (grep found nothing; README line 609 says so too).
- **Not covered:**
  - B1: a foreign project or volume.
  - M1: extra keys in `secrets.env`.
  - M2: sign-in files in the archive.
  - Release mode with a checksum mismatch, and with a match.
  - Upgrade when the pull fails (`.env` restored) and when health fails.
  - `polvo rollback`.
  - The boot self-test failure (m1).
  - Hostile `--dir`, `--version` and `--subnet` values.
  - Running as root.
  - Restore onto a newer or older version.
  - `--json` on failures.
- **Fix:** add those cases, and add a CI job that runs `node --test scripts/*.test.mjs` on Linux
  and macOS runners. The tests use stubs only, so this is cheap.

**m12: docs.**

- **`--yes` and deleting data:**
  - The `install.sh` header (`:9-11`) says `--yes` "never deletes data", and README `:503` says
    "not to deleting data".
  - The usage text (`:170-171`) and `polvo uninstall` (`:481-482`) delete the volumes with
    `--delete-data --yes`.
  - Pick one rule. The current behaviour is reasonable, because `--delete-data` is the explicit
    ask, so fix the two texts.
- **Other projects:** README `:488` says other Compose projects are not touched (see B1).
- **Test hooks:** `POLVO_TTY` and `POLVO_NONINTERACTIVE` are not documented.
  - `POLVO_TTY` makes `interactive()` true and reads answers from any file
    (`install.sh:99-105`). So an environment with `POLVO_TTY=<file holding y>` satisfies
    `ask_explicit`, the "--yes is not consent" gate for sudo and get.docker.com.
  - Fix: honour them only when `POLVO_INSTALL_TEST=1`, or document them as test hooks.

### Notes (no action needed now)

- **N1, the unsafe flag table (W9).** I checked every branch against `config.ts:315-334` and
  `isolation.test.ts:196-266`:
  - unset or `users`: `users`;
  - `none` without the flag, or with `0`: refused;
  - `none` with `1` outside the container: allowed;
  - `none` inside the container: refused even with `1`;
  - `NONE`, `true`, `yes`, `on`: refused;
  - values are trimmed, so ` none ` counts as `none`;
  - a bad flag value is a problem even with `users`.
  This is the right shape.
- **N2, how "in the container" is decided.** The entrypoint unsets `POLVO_WORKSPACE` and then
  exports it (`entrypoint.sh:42`, `:225`). Neither `polvo.env` nor compose can set it. Only a
  replaced entrypoint makes the API think it is outside the container, and compose's
  `POLVO_ISOLATION: users` (`compose.yaml:54`) still overrides `polvo.env`. No test helper reaches
  production: the flag appears only in test files, `apps/api/.env.example` (commented out) and the
  workflow's refusal test.
- **N3.** `permissionsMaySkip` fails closed and is tested, but nothing calls it yet (W11). When W11
  wires it in, add a test that it reads this process's report and not a cached DTO.
- **N4.** The "No isolation" banner is shown only under Settings, About. Consider an app-wide
  strip for `isolation === "none"`.
- **N5, published ports.** Only two are published, both on `127.0.0.1` in the one compose file
  that every path uses. The database is not published. Colima forwards to the Mac's 127.0.0.1,
  and the installer never passes `--network-address`.
- **N6, the setup token.** It is 128 bits, compared in constant time, rate limited, and only
  usable until setup is done; it has no expiry. After `uninstall --delete-data` and a reinstall,
  the same token works again, because the secrets are never rewritten. Consider rotating
  `POLVO_SETUP_TOKEN` whenever the database volume is new.
- **N7.** `POLVO_TRUSTED_PROXY` is set to the bridge gateway. This is verified on Linux and not on
  Docker Desktop or Colima. Every local process can set `X-Forwarded-For`, which matters only for
  per-IP rate limits.
- **N8, the Colima `ssh_config` restore.** If `~/.ssh/config` is a symlink (common with dotfile
  managers) and Colima replaces it with a file, the restore writes the right content but the
  symlink is lost. It only matters for a Colima without `--ssh-config`.
- **N9, restore trusts the archive.** `pg_restore` runs as the cluster superuser `polvo`, so a
  crafted dump can run `COPY ... TO PROGRAM` inside the db container. Setuid files in the restored
  volume are harmless (`no-new-privileges`). Say in the README: "restore only archives you made".
- **N10.** `json_str` escapes `\`, `"`, tab and newline, but not other control characters.
- **N11, checks that held up.**
  - Every `COPY` in the Dockerfile matches the `.dockerignore` allowlist.
  - The pnpm sha512 is checked in both the `node` and `build` stages.
  - `--dry-run` is free of side effects (run, below).
  - Secrets never appear on a command line (awk reads them from `ENVIRON`, fingerprints use
    `printf`), and none are printed or put in `--json`.
  - Volumes are `external`, so `down -v` cannot delete them.
  - umask is 077 everywhere.
  - There is no `eval`. `.env` is never sourced as shell: `kv_get` uses `sed`.
  - There is no `rm -rf` of a variable that could be empty.
  - No `docker context use`, and no edits to `config.json` or rc files.
  - `sudo` runs only on the `get-docker` path, after consent.
  - The `docker` group is never changed.

## Run vs read

**Run on this Mac:**

- **Stub tests:** `node --test scripts/workspace-install.test.mjs` passed, 25 of 25.
- **shellcheck:** `shellcheck -S warning` on all four scripts found nothing.
- **Dry run:** `install.sh --dry-run --dir "<scratch>/dry dir" --port 4840 --pages-port 4850
  --project polvoreview --no-open` against the real Docker Desktop, read-only.
  - It exited 0.
  - It handled the path with a space.
  - It created no files or volumes.
  - The hashes of `~/.docker/config.json` and `~/.ssh/config` were unchanged.
- **Reproductions:** the M1 `awk` merge, and the m2 trap pattern.

**Read only:** everything else. That includes the workflow (never run), restore of a hostile
archive, the Colima and Docker Desktop installs, get.docker.com, Podman and rootless.

## Not tested anywhere

- A fresh Mac with Colima or Docker Desktop.
- get.docker.com.
- Podman and rootless, so whether the walls hold or the gate stops them.
- `--source release`, which cannot work until M3 is done.
- The image workflow.
- A real hostile archive.
- An upgrade where the new image starts but fails health.
- Rollback across a schema change.
- Contents of a real backup (M2).

## Commands for the Linux box

**Do not run anything with the default project `polvo` on a host where the homelab stack runs.**
B1 would recreate its `db` container. Everything below uses throwaway names.

Set these first:

```sh
export R=localhost:5599/polvo V=0.1.0 SRC=<clone>
```

**B1, the takeover, reproduced without the homelab.** A fake "foreign" project and volume named
`b1x`:

```sh
docker volume create b1x_pgdata
docker run -d --name b1x-foreign -l com.docker.compose.project=b1x -l com.docker.compose.service=db alpine sleep 1d
$SRC/deploy/workspace/install.sh --dir /tmp/b1x --project b1x --image $R --source $SRC \
  --port 4861 --pages-port 4871 --subnet 172.30.52.0/24 --yes --no-open; echo "exit=$?"
docker ps -a --filter name=b1x-foreign   # gone or recreated = B1 confirmed
/tmp/b1x/bin/polvo uninstall --delete-data --yes; docker volume ls | grep b1x_pgdata   # absent = B1 confirmed
```

Expected output to confirm B1: "volume b1x_pgdata exists (kept)", and the foreign container
removed.

**M1, injection through a restored `secrets.env`.** The marker is harmless:

```sh
D=<your install dir>; P=$D/bin/polvo
$P backup /tmp/m1.tar --include-secrets
mkdir /tmp/m1 && tar -xf /tmp/m1.tar -C /tmp/m1
printf 'NODE_OPTIONS=--title=polvo-m1-injected\nPOLVO_REQUIRE_ISOLATION=0\n' >> /tmp/m1/secrets.env
tar -cf /tmp/m1-evil.tar -C /tmp/m1 manifest db.dump data.tar.gz secrets.env
$P restore /tmp/m1-evil.tar --force --yes
grep -E '^(NODE_OPTIONS|POLVO_REQUIRE_ISOLATION)=' $D/polvo.env
docker top <project>-workspace-1 | grep -c polvo-m1-injected   # >0 = M1 confirmed
cp $D/polvo.env.before-restore-* $D/polvo.env && $P restart   # put it back
```

**M2, sign-ins in a default backup:**

```sh
$P backup /tmp/m2.tar
tar -xOf /tmp/m2.tar data.tar.gz | tar -tzv | grep -E 'agent-home/[^/]+/(\.config/cursor|\.cursor/auth\.json|\.claude/\.credentials|\.git-credentials|\.ssh/|\.config/gh/|\.npmrc|\.netrc)'
```

This needs a space that ran Cursor with an API key at least once.

**m1, a failing boot gate.** I know of no clean way to force the self-test to fail on Docker.
Run the install as a Podman rootless user (or on any runtime the gate refuses), then report the
exit code and the output of these:

```sh
docker ps -a --filter label=com.docker.compose.project=<p> --format '{{.Names}} {{.Status}}'
ss -ltn | grep <port>
```

**m5, `.env` after a failed pull:**

```sh
$P upgrade 9.9.9; grep -E '^POLVO_(VERSION|IMAGE_DIGEST)=' $D/.env   # expect 0.1.0
```

**m10, the secret scan on the real image, and the action pins:**

```sh
cid=$(docker create $R:$V); docker export $cid | tar -t | grep -E '(^|/)\.env(\.[^/]*)?$|(^|/)\.git(/|$)|(^|/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$'; docker rm $cid
for a in docker/login-action@v4.8.0 docker/setup-buildx-action@v4.4.1 docker/build-push-action@v7.4.0 actions/upload-artifact@v7.0.2 actions/download-artifact@v8.0.2; do
  gh api "repos/${a%@*}/commits/${a#*@}" --jq "\"$a \" + .sha"; done
```

Compare the output with the SHAs in `image.yml`.

## Fixes

Step `fix-install` (Ada). Stub suite: 25 tests before, 50 after in
`scripts/workspace-install.test.mjs` (60 with the other script tests, `pnpm test:scripts`), all
passing on macOS; `shellcheck -S warning` clean on the five scripts. Nothing below has run against
a real runtime yet.

| # | Status | Commit | How |
| --- | --- | --- | --- |
| B1 | fixed | `b269a4c` | Install id (`POLVO_INSTALL_ID` in `.env`); volumes created with label `org.polvera.polvo.install=<id>`, compose puts it on every container and the network. `install.sh` refuses (exit 6, `--project` hint, nothing written) a container, network or volume of its names without that id, fresh or re-run. `polvo` refuses start/stop/restart/upgrade/rollback/restore/uninstall when the project holds anything not its own; `--delete-data` deletes only volumes with its id. Default project `polvo-ws`; every compose call passes `-p`. Installs from before labels: kept (`POLVO_INSTALL_LEGACY=1`), their volumes never deleted by `polvo`. |
| M1 | fixed | `1b3a10a` | `secrets.env`: exactly one `CREDENTIALS_MASTER_KEY` and one `BETTER_AUTH_SECRET` of 64 hex or the archive is refused; other lines ignored, named, never written. `polvo restore` ends with health and `polvo verify` (fail: stop, exit 5). Not done: the optional entrypoint `unset`; `BASH_ENV` of a bash entrypoint is read before its first line, so it needs an `env -u` ENTRYPOINT in the Dockerfile and an image rebuild (deferred, not testable here). |
| M2 | fixed | `8d164d0` | Default backup excludes the known sign-in files under `agent-home/*/` and `untrusted/*/`; `--include-secrets` keeps them; manifest `agent_sign_ins=`. Wording: a default backup is still sensitive. Restore says what it lacks. Not done: encrypting the archive. The homelab's nightly host backup (`backup.sh` without `--volume`, root-only, same disk) is unchanged: owner's call. |
| M3 | fixed in code; owner steps remain | `bc58e18`, `008f694` | `release-assets.sh` stamps `DEFAULT_VERSION`, `DEFAULT_DIGEST`, `RELEASE_SUMS` into the released `install.sh` and writes `SHA256SUMS`. Release install: built-in sums, then `SHA256SUMS`, then `gh attestation verify --bundle` (signer `image.yml`, `refs/tags/v<version>`, hosted runner) when `gh` exists, else a plain "NOT verified". No digest: refused unless `--allow-unpinned`. `image.yml` job `release` attests the files (keyless) and attaches them and `SHA256SUMS.sigstore.json` to a draft release. Owner: create environment `release` with reviewers and a `v*` rule, a `v*` tag ruleset, confirm attestations are available (public repo or Enterprise Cloud), run the workflow once, and check whether `gh attestation verify --bundle` needs a login. |
| m1 | fixed | `b9a0987` | A start whose workspace log shows the boot self-test refusal stops the stack and exits 5 (`polvo start` and `install.sh`); any other failed install start is stopped too; "stopped" only when the stop worked. |
| m2 | fixed | `1b3a10a`, `8d164d0`, `5dfba15` | Traps expand a variable when they fire; archive written inside the 0700 temp dir and renamed. |
| m3 | fixed | `5dfba15` | `--version`, `--image`, `--subnet` (four octets) and `--dir` checked; `kv_set` refuses control characters. |
| m4 | fixed | `5dfba15` | The installed copy (`.polvo-install` beside it) never probes `$DIR/../..`. |
| m5 | fixed (d documented) | `b9a0987` | (a) db started for the backup, else refused unless `--no-backup`; (b) INT/TERM/HUP trap restores the snapshot; (c) `mkdir` lock; (e) rollback verifies; (f) `polvo.env` in the snapshot (manual rollback keeps today's). (d) not checked: old code on a migrated schema stays documented. |
| m6 | fixed | `1b3a10a` | Account count fails closed; newer backup refused; members must be plain files, each once; terminal check before the db starts. |
| m7 | fixed | `5dfba15` | Nothing downloaded runs before the yes (dry run removed); sha256 shown "for your records"; temp dir removed on exit. |
| m8 | fixed | `5dfba15` | `install.sh` refuses `id -u` 0 unless `--allow-root`, and an install dir owned by someone else; `polvo` refuses another user's install dir. |
| m9 | fixed | `5dfba15` | Warning when `ip route` / `netstat -rn` has a route overlapping the subnet (Docker's own networks and the default route left out). |
| m10 | partly fixed | `008f694` | (a) tag-only runs, environment `release` on `publish` and `release` (owner sets its rules); (c) scan adds credential names, allows `.env.example` and kin; (d) all six SHAs checked against their tags with `gh api`: they match; (e) one concurrency group `image-v<version>`. Deferred: (b) pinning `node`, `debian` and buildkit by digest (needs digests from the registries and a Dependabot `docker` entry; not testable here). (f) stays documented. |
| m11 | fixed | `04d4127` and the tests in each commit | CI job `scripts` runs `node --test scripts/*.test.mjs` on ubuntu-24.04 and macos-15 and shellcheck on Linux; `pnpm test:scripts`. Every case in the list is covered except an upgrade whose new version fails health (the stub would wait 180 s; same rollback path as a failed verify). |
| m12 | fixed | `5dfba15`, `2f11304` | `--yes`/`--delete-data` wording made one rule; "other projects not touched" rewritten to what holds; `POLVO_TTY` counts only with `POLVO_INSTALL_TEST=1`, both hooks documented. |

## Re-check

Step `review-install`, second pass (Nebula), at `9f9bf6d`. Scope:
`git diff 939ef8c..9f9bf6d -- deploy .github scripts package.json`, read against the findings
above. I did not take the Fixes table on trust: each row below cites the code that closes it. The
orchestrator's Linux run (Docker 29.9.3, amd64, throwaway projects) counts as observed; it is
cited as "Linux run".

### Verdict

**PASS WITH FIXES.**

- B1, M1 and M2 are closed. M3 is closed in code; the owner's settings remain.
- One new major, N2: a piped or downloaded `install.sh` still treats `$PWD/../..` as a clone,
  which skips every release check. It does not affect a clone install, which is the only path
  that works today. It must be fixed before the first public release, together with the M3 owner
  steps.
- N1, N3, N4 and N8 are minors to fix soon. The rest are notes.
- Nothing found blocks merging the branch.

### Run on this Mac

- `node --test scripts/*.test.mjs` (Node v26.12.0): **60 of 60 pass**, 114 s.
- `shellcheck -S warning` on the five scripts: clean. A full `shellcheck` gives one info,
  SC2015 at `release-assets.sh:63`. It is harmless: both sides of the `&&` are `grep -q`, and the
  branch after `||` is `die`.
- bsdtar 3.5.3: a hardlink member is listed as `hrw-r--r-- … link to manifest`. The type check
  at `restore.sh:140-142` therefore refuses it, and GNU tar uses the same `h`.
- `echo '…SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)…' | bash` from `<scratch>/w/a/b` gives
  `$0=bash`, and the probe resolves to `<scratch>/w` (N2).
- `gh api`: `actions/attest-build-provenance@v4.2.2` is `4d101475…` and
  `actions/setup-node@v7.1.0` is `949feb24…`. Both match the pins.
- **Read only:** everything else, including the workflows, Podman, Colima, rootless and release
  mode.

### Original findings

| # | Now | Evidence |
| --- | --- | --- |
| B1 | **closed** (legacy gap N1; fail-open listing N3) | **Default project:** `install.sh:72` sets it to `polvo-ws`. **The id:** `check_ownership` (`install.sh:1066-1091`) reads it from `.env`, or makes a new one when `.env` is missing. It then lists project containers (`ps -a`, so stopped ones too), project networks and the three volume names before anything is written, and exits 6 on a foreign one, fresh install or re-run (`:1080-1084`). **Labels:** volumes are created with the id (`:1386`); compose puts it on all three services and the network. **`polvo`:** `require_own` (`polvo:159-163`) runs before start, stop, restart, restore, upgrade, rollback and uninstall (`:271, 283, 290, 418, 515, 578, 611`). `--remove-orphans` runs only after it (`:611-613`). `--delete-data` deletes only volumes whose label equals the id (`:641-652`). **Failure cases:** a partly created install has no volumes before `.env` holds the id (`write_settings` `:1281` runs before `start_stack` `:1386`). A lost `.env` means a new id, so the old volumes count as foreign: exit 6, not adopted (N4 covers the message). `--project` naming another polvo install: that install's id differs, so exit 6. **Linux run:** a foreign container and volume gave exit 6 with nothing touched; an intruder in the project made `uninstall --delete-data` exit 1 with the volumes kept. |
| M1 | **closed** | **secrets.env:** exactly one of each key, 64 hex, else refused (`restore.sh:171-174`). Only those two lines reach `secrets.ok` (`:175`). Other key names are reduced to `[A-Za-z0-9_]`, listed in the plan (`:223`) and in a warning (`:238`), and the file is deleted (`:178`). The merge reads only `secrets.ok` (`:266-272`). **After the restore:** `polvo restore` ends with health and verify, stopping the stack with exit 5 on failure (`polvo:424`, `:330-341`). **Manifest:** values are printed only through `printable` (`:89`, `:157-158`, `:204`), and `polvo_version` is checked against a regex before it is compared. **Linux run:** 0 injected lines; a short secret was refused. The "IGNORED" plan line has not been seen live (command R1). |
| M2 | **closed** (as specified; list can grow, N6) | **Exclusions:** `--exclude=./{agent-home,untrusted}/*/<path>` for twelve paths (`backup.sh:115-146`). They run under GNU tar in the pg image: BusyBox is never used, and a BusyBox image would fail on `--acls`/`--warning`, not pass silently. Untrusted homes are `untrusted/<run>/home` (`packages/engine/src/runs/untrusted-home.ts:41`), and `*` matches `/` in GNU tar excludes. **Manifest:** `agent_sign_ins=` is written. **Wording:** honest (`README.md:667-679`, `backup.sh:197`). **Restore:** says which sign-ins are missing (`restore.sh:232-236`). Claude and Cursor sign in again from the app's stored token or key; nothing else in the app reads those files. **Linux run:** only `notes.txt` was archived by default; all three files with `--include-secrets`. |
| M3 | **closed in code; owner steps remain** (bypass N2; scope N5) | **Order** (`install.sh:1101-1132`), all on staged files before any `mv` (`:1005-1025`): the built-in sums (own version only), then `SHA256SUMS`, then `gh attestation verify --bundle` with the signer workflow, `refs/tags/v<v>` and `--deny-self-hosted-runners`. **Failure modes:** with `gh` present, any verify failure is fatal unless `--allow-unverified`, so a missing bundle, a `gh` that is not logged in or a `gh` too old for `attestation` all fail closed. Without `gh` it warns and goes on. No digest is refused unless `--allow-unpinned` (`:956-958`). **`release-assets.sh`:** validates the version and digest (`:29-30`) and stamps exactly three lines (`n == 3`, `:56-64`). **`image.yml`:** runs from tags only, checked at `:105`. `publish` and `release` are in environment `release` (`:387`, `:476`). Only `release` gets `id-token`, `attestations` and `contents: write` (`:477-480`). It attests all nine files and `SHA256SUMS` (so `gh attestation verify install.sh` works), creates a draft with `--verify-tag`, and the checkout uses the tag. **Non-admin tag push:** it still publishes until the owner sets reviewers on `release` and a `v*` tag ruleset. A tag runs the workflow file of its own commit, so the `:105` check can be edited away; only the environment gate holds. |
| m1 | **closed** | `start_failed` matches the API's own string (`apps/api/src/ops/isolation.ts:83`), stops the stack and exits 5 (`polvo:255-267`). `install.sh:1393-1405` stops the stack on any failed start and says "stopped" only when the stop worked. Not forced live. |
| m2 | **closed** | Every trap expands its variable when it fires (`install.sh:302-307`, `backup.sh:139`, `restore.sh:146`). The archive is written inside the `mktemp -d` dir and renamed (`backup.sh:189-192`). No `eval` anywhere. |
| m3 | **closed** (`--digest` still a glob, N7) | `install.sh:278-286` checks `--version`, `--image`, the `--subnet` octets and `--dir`; `kv_set` refuses control characters (`:317`). |
| m4 | **partly** | The installed copy skips the probe (`install.sh:929`). A piped or downloaded copy does not (N2). |
| m5 | **closed** (d documented) | The backup is required: db is started for it, else refused unless `--no-backup` (`polvo:523-533`). INT, TERM and HUP restore the snapshot (`:477-485`, `:537`). There is an `mkdir` lock (`:458-470`). Rollback verifies (`:585`). `polvo.env` is in the snapshot (`:429`). **Linux run:** a missing version, the db stopped, `--no-backup` and a SIGTERM mid-backup all stayed on 0.1.0 with no lock left. A `kill -9` leaves the lock; the refusal names the `rm -r`, which is acceptable (see N8). |
| m6 | **closed** | Only the four names, each once, each type `-` (`restore.sh:129-142`), re-checked after extraction (`:152-154`). The account count fails closed (`:189-198`). A newer backup is refused (`:160-165`). The terminal check comes before the db starts (`:123-125`). Absolute paths, `..`, links, hardlinks, devices, FIFOs and folders are all refused by name or type. |
| m7 | **closed** | Nothing downloaded runs before the yes; the temp dir is removed on exit (`install.sh:854-866`). |
| m8 | **closed** | `install.sh:291-296` refuses `id -u` 0 without `--allow-root` and a `--dir` owned by another user; `polvo:64` refuses another user's install dir. |
| m9 | **closed** | `install.sh:1196-1262`. |
| m10 | **partly, as stated** | (a) and (e) are done in code, with the environment rules left to the owner. (c) is done. (d): the two new pins were checked above. (b) is deferred. (f) still stands: `build` has `packages: write` outside the environment (`image.yml:156-158`), so an unreviewed tag pushes untagged images by digest. Consider giving `build` the environment too. |
| m11 | **closed** | CI job `scripts` on ubuntu-24.04 and macos-15, and `pnpm test:scripts`. 60 of 60 here. Not covered: an upgrade whose new version fails health (stated), a piped install (N2) and a legacy install beside a foreign stack (N1). |
| m12 | **closed** | One rule for `--yes` (`install.sh:9-12`). `POLVO_TTY` counts only with `POLVO_INSTALL_TEST=1` (`install.sh:128-131`, `polvo:592`). The README's other-projects text describes what holds. |

### New findings

**N2 (Major, security; blocks a public release, not the merge): a piped or downloaded installer
installs from whatever "clone" sits two folders above the current directory, with no checks.**

- **Where:** `install.sh:908` sets `SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)`, and `:929`
  probes `$SCRIPT_DIR/../..` unless `.polvo-install` is beside the script.
- **Piped:** under `curl … | bash`, `$0` is `bash`, so the probe is `$PWD/../..` (run, above).
- **Downloaded:** the README's own flow (`curl -fsSLO …/install.sh; gh attestation verify …;
  bash install.sh`, `README.md:127`) probes two folders above wherever the file was saved.
- **Exploit:** a user runs it from `/tmp/x/y`, `/dev/shm/a/b` or a shared folder. Another local
  user has planted `/tmp/deploy/workspace/*`, `/tmp/deploy/homelab/{backup,restore}.sh` and
  `/tmp/apps/api/src/compose.ts`. The installer then:
  - switches to clone mode;
  - copies their `polvo`, `install.sh` and `compose.yaml` into the install (a compose file can
    mount the host);
  - runs them as the user.
  The built-in sums, `SHA256SUMS`, the signature and the digest requirement are all skipped,
  because they apply only to `release`. The only sign is the line "Copying the files of polvo …
  from the clone at /tmp".
- **Benign version:** run from inside any polvo checkout (`~/code/polvo-bot/docs/x`), it silently
  installs that working copy instead of the release.
- **Fix:**
  - Auto-detect a clone only when the script really is that clone's file:
    `[ -f "$0" ] && [ "$0" -ef "$root/deploy/workspace/install.sh" ]`.
  - Never auto-detect when `RELEASE_SUMS` is non-empty (a release's own `install.sh`).
  - Add a stub test: plant a fake clone two levels above the cwd, pipe the script, and expect
    "Fetching … release".
- **Confirm:** command R2.

**N1 (Minor): an install from before labels still treats every unlabelled object in its project
as its own.**

- **Where:** `polvo:135-137` and `install.sh:1044-1046`. With `POLVO_INSTALL_LEGACY=1`, any
  unlabelled container or network counts as "ours".
- **Failure:** a pre-label install on the old default project `polvo`, on a host that also runs
  the homelab stack (unlabelled), is the B1 scenario unchanged:
  - `polvo start` or `upgrade` recreates the homelab's `db`;
  - `polvo uninstall` removes the homelab's containers as orphans.
  Volumes are safe, because unlabelled volumes are never deleted.
- **Exposure:** small. Pre-label installs exist only on development machines, because nothing
  was released.
- **Fix** (either):
  - drop legacy mode, since there is no released legacy;
  - or, for an unlabelled container, also require
    `com.docker.compose.project.working_dir == $DIR` (Compose sets it, and `polvo` always passes
    `--project-directory "$DIR"`), and for an unlabelled network the name
    `${PROJECT}_polvo_net`.
- **Confirm:** command R3.

**N3 (Minor): the ownership listing fails open.**

- **Where:** `install.sh:1051, 1055` and `polvo:148, 152` run
  `for id in $(rt ps … 2>/dev/null)`. A failed `ps` or `network ls` yields an empty list, which
  reads as "nothing foreign".
- **Also:** `inspect … || continue` skips an object the runtime will not describe. That is right
  for a container removed between the two calls, but wrong when the template is not supported
  (a runtime other than Docker 29).
- **Fix:**
  - capture the list with `ids=$(rt ps …) || fail "cannot list …"`;
  - on an inspect failure, check whether the object still exists and count it as foreign if it
    does.

**N4 (Minor, safe but a dead end): a reinstall after removing the folder ends at exit 6 with
volumes nothing can delete.**

- **How it happens:** `polvo uninstall` without `--delete-data` ends by suggesting
  `rm -rf $DIR` (`polvo:658`). A later install into the same `--project` makes a new id and
  stops at exit 6. The message says the volumes were "not created by" this installer and suggests
  another `--project` (`install.sh:1080-1084`).
- **Result:** the old volumes stay forever. No `polvo uninstall --delete-data` will ever delete
  them, because their id is gone with the folder. They are not reusable either, because the
  database password went with `postgres.env`.
- **Fix:**
  - In `foreign_objects`, tell "labelled by another polvo install (id …)" apart from "unlabelled
    or not polvo's".
  - For the first case, print both ways out: put the old folder back, or
    `docker volume rm <the three>`.
  - In uninstall's last line, say that removing the folder without `--delete-data` leaves volumes
    only you can delete, and print the command.

**N5 (Note): release trust without `gh`, and on upgrade.**

- **Without `gh`:** the anchoring `install.sh` is itself a release asset. For a `curl | bash`
  user without `gh`, someone who can replace release assets (the M3 threat) replaces it together
  with its sums and digest. Only the signature check stops that. This is the bar the original fix
  set ("when gh is present"), so M3 stays closed. The README's "anchors the rest"
  (`README.md:112`) should add "provided this file is the release's own; check it with
  `gh attestation verify`".
- **On upgrade:** the installed `install.sh` has sums for its own version only
  (`install.sh:1103`). A `polvo upgrade <new>` without `gh` therefore takes the new `polvo`,
  `install.sh` and `compose.yaml` on same-origin `SHA256SUMS` alone.
- **Consider:**
  - requiring `gh`, or `--allow-unverified`, for a release upgrade;
  - after the signature passes, taking `DEFAULT_DIGEST` from the verified new `install.sh`, so
    `polvo upgrade <v>` needs no `--digest`.

**N6 (Note): sign-in files an agent may create that the default backup keeps.**

- `.config/gcloud`, `.azure`, `.kube/config`, `.aws/sso/cache`, `.aws/cli/cache`, `.gnupg`,
  `.config/containers/auth.json` (Podman and skopeo), `.config/glab-cli`, `.pypirc`,
  `.cargo/credentials.toml`, `.gem/credentials`, `.terraform.d/credentials.tfrc.json`,
  `.yarnrc.yml`, `.codex/auth.json`, `.gemini/`.
- The README already says a default backup is sensitive, so this is hardening. Adding them costs
  nothing.

**N7 (Note): the `--digest` check is a glob.**

- **Where:** `install.sh:274-275` checks `sha256:[0-9a-f]*` and a length of 71, so `sha256:a`
  followed by any 63 characters passes. `kv_set` stops newlines, but not `$`, spaces or `@`.
- **Impact:** only the user's own flag, and `polvo upgrade --digest` passes it through to this
  check.
- **Fix:** `[[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]]`, as in `release-assets.sh:30`.

**N8 (Minor): the lock covers only upgrade, rollback and restore.**

- **Where:** `polvo uninstall [--delete-data]` (`polvo:599-613`), `start`, `stop` and a direct
  `install.sh` re-run or `--uninstall` never look at `.polvo.lock`.
- **Failure:** `polvo uninstall --delete-data --yes` (or a GUI) during an upgrade's backup
  removes the containers and the volumes under it.
- **Fix:**
  - `take_lock` in uninstall, start, stop and restart, and in `install.sh` unless
    `--from-upgrade`;
  - in `take_lock`, when `kill -0 "$(cat pid)"` fails, call the lock stale in the message (or
    take it over).
- **Confirm:** command R4.

**N9 (Note, carried from the first pass; documented): a crafted `db.dump` runs code as the
cluster superuser.**

- **Where:** `restore.sh:75`. The db container is on `polvo_net`, which is not `internal`, so
  it has egress.
- **Exploit:** a crafted dump can leave a superuser trigger that runs `COPY … TO PROGRAM`
  whenever the app saves a credential. Combined with a `secrets.env` that sets a master key the
  attacker knows (allowed: 64 hex), every login the owner saves after the restore can leave the
  machine readable.
- **Docs:** `README.md:704-707` says "Restore only archives you made".
- **Hardening for the owner:**
  - load the dump as a non-superuser role that owns `polvo`;
  - or put `db` on an `internal` network of its own with the workspace.

**N10 (Note): smaller gaps.**

- **No `require_own` on read-only commands:** `polvo backup`, `verify`, `doctor` and `logs`.
  `backup` runs `pg_dump` in whatever `db` holds the project name (`polvo:398-413`), and
  `verify` execs into the project's `workspace` (`:323-326`). Add `require_own` to `backup` and
  `verify`.
- **No `require_volumes` on restart, upgrade and rollback** (`:288-296`, `:487-587`).
- **The db stays up after a failed upgrade:** when the db was down, the upgrade starts it for the
  backup and leaves it running after a failure (Linux run).
- **The legacy network label:** an upgrade from a legacy `.env`, or a rollback to one, changes
  the network's label. Compose may want to recreate the network (not tried).

### For the owner

1. **Fix N2 before the first public release.** Fix N1, N3, N4 and N8 when convenient.
2. **M3 settings:**
   - the environment `release` with required reviewers and deployments from `v*` tags only;
   - a `v*` tag ruleset;
   - confirm attestations are available (public repo or Enterprise Cloud);
   - run the workflow once;
   - check whether `gh attestation verify --bundle` needs `gh auth login`.
3. **Still untested:**
   - the M1 "IGNORED" plan line (R1);
   - a forced boot self-test failure (m1);
   - macOS with Colima or Docker Desktop, Podman, rootless;
   - release mode end to end;
   - the workflows.

### Commands for the Linux box

These use throwaway names. Set `R` and `SRC` as in the first pass.

**R1: the M1 plan line.**

```sh
$P restore /tmp/m1-evil.tar --force --yes 2>&1 | grep -nE 'IGNORED|holds more than the two keys'
```

**R2, N2: a planted "clone" two levels up.** This is a dry run and changes nothing. Expect
"Copying the files of polvo 6.6.6 from the clone at /tmp/n2" (bug); after the fix, "Fetching …".

```sh
mkdir -p /tmp/n2/deploy/workspace /tmp/n2/deploy/homelab /tmp/n2/apps/api/src /tmp/n2/a/b
cp $SRC/deploy/workspace/{compose.yaml,seccomp.json,env.example,postgres.env.example,test-postgres.env.example,polvo,install.sh} /tmp/n2/deploy/workspace/
cp $SRC/deploy/homelab/{backup.sh,restore.sh} /tmp/n2/deploy/homelab/
echo 'const API_VERSION = "6.6.6";' > /tmp/n2/apps/api/src/compose.ts
cd /tmp/n2/a/b && cat $SRC/deploy/workspace/install.sh | bash -s -- --dry-run --dir /tmp/n2-dir --project n2x --no-open 2>&1 | grep -E 'Copying|Fetching'
cd / && rm -rf /tmp/n2
```

**R3, N1: a legacy install beside a foreign unlabelled container.** If `n1x-foreign` is gone at
the end, N1 is confirmed.

```sh
git -C $SRC worktree add /tmp/n1-old 939ef8c
/tmp/n1-old/deploy/workspace/install.sh --dir /tmp/n1 --project n1x --image $R --source /tmp/n1-old \
  --port 4863 --pages-port 4873 --subnet 172.30.54.0/24 --yes --no-open
docker run -d --name n1x-foreign -l com.docker.compose.project=n1x -l com.docker.compose.service=other alpine sleep 1d
$SRC/deploy/workspace/install.sh --dir /tmp/n1 --source $SRC --yes --no-open --no-start; echo "exit=$?"   # legacy warning, exit 0
/tmp/n1/bin/polvo uninstall --yes
docker ps -a --filter name=n1x-foreign --format '{{.Names}}'
docker rm -f n1x-foreign; docker volume rm n1x_data n1x_harness n1x_pgdata; git -C $SRC worktree remove --force /tmp/n1-old; rm -rf /tmp/n1
```

**R4, N8: the lock is ignored by uninstall.** If the uninstall exits 0 while the lock is held, N8
is confirmed.

```sh
$P upgrade 9.9.9 & sleep 3; ls -d $D/.polvo.lock && $P uninstall --yes; echo "exit=$?"; wait
$P start
```

**N4: a reinstall after removing the folder.** Expect exit 6, the "not created by it" message,
and three `n4x_*` volumes left behind.

```sh
$SRC/deploy/workspace/install.sh --dir /tmp/n4 --project n4x --image $R --source $SRC \
  --port 4864 --pages-port 4874 --subnet 172.30.55.0/24 --yes --no-open
/tmp/n4/bin/polvo uninstall --yes; rm -rf /tmp/n4
$SRC/deploy/workspace/install.sh --dir /tmp/n4 --project n4x --image $R --source $SRC \
  --port 4864 --pages-port 4874 --subnet 172.30.55.0/24 --yes --no-open; echo "exit=$?"
docker volume ls --filter label=org.polvera.polvo.install --format '{{.Name}} {{.Labels}}' | grep n4x
docker volume rm n4x_data n4x_harness n4x_pgdata; rm -rf /tmp/n4
```

## Fixes, round 2

Step `fix-install` round 2 (Ada), against the Re-check above. Stub suite
`scripts/workspace-install.test.mjs`: 50 tests before, 61 after (71 with the other script tests,
`node --test scripts/*.test.mjs`), all passing on macOS (bash 3.2); `shellcheck -S warning` clean
on the five scripts; prettier and eslint clean on the test file. Nothing below has run against a
real runtime yet; the Linux commands are with the orchestrator.

| # | Status | Commit | How |
| --- | --- | --- | --- |
| N2 | fixed | `9b50ac4` | The clone probe reads `BASH_SOURCE`, not `$0`. Clone mode is taken only when that file exists and `-ef` the probed root's `deploy/workspace/install.sh`; never from stdin or `bash -c`, never when `RELEASE_SUMS` is stamped, never for the installed copy. Otherwise the recorded source, else release; `--source <dir>` stays explicit. The `files` step names the source and why ("no release checks apply to a clone" for a clone). Tests: piped from `<planted>/a/b`, a download two levels below a planted clone, a stamped `install.sh` placed inside a clone, and the positive case (the clone's own file). |
| N3 | fixed | `4b73899` | `ps`, `network ls` and `volume ls` are captured with `\|\| return 1`; `install.sh` stops (exit 1, nothing written) and `polvo` refuses when the runtime cannot list. An object listed but not readable with the template is checked with a plain `inspect`: still there means "(cannot be read)", counted as not ours; gone means skipped. Volumes are looked up in one `volume ls` first, so a failed `inspect` of a listed volume is not read as "absent". |
| N1 | fixed | `4b73899` | Legacy (no id) claims an unlabelled container only when `com.docker.compose.project.working_dir` equals the install dir, an unlabelled network only as `<project>_polvo_net` (its containers are checked separately, so another stack under the name is refused by those), an unlabelled volume only because `.env` names it (never deleted, as before). Refusal adds the way on: `docker rm -f` it when it is this install's own (containers hold no data), else another `--project`. Not dropped altogether: a pre-label dev install keeps working when its containers came from its own dir. |
| N4 | fixed | `eaee3fd` | `foreign_objects` tells "(polvo install `<id>`)" from unlabelled or other labels. When only volumes of another polvo id are in the way, exit 6 names them with the id and gives both ways out: put the old folder back, or `install.sh --project <name> --delete-orphan-volumes`. That command looks only at the project's three names and deletes a volume only when its label is a 32-hex polvo id, not the current install's, the folder in the new label `org.polvera.polvo.dir` (set on volume create from now on) does not hold an install with that id, and no container carries the id; it lists them, then needs `delete` typed (or `--yes`); `--dry-run` lists only. Unlabelled and otherwise labelled volumes are never deleted. `polvo uninstall` without `--delete-data` now says what removing the folder leaves and prints both commands. Volumes made before this commit have no dir label; for those the container check is the only proof the install is gone. |
| N8 | fixed | `1724ecc` | `take_lock` in `start`, `stop`, `restart`, `uninstall` (before `require_own`), and in `install.sh` (early for an existing install, after `prepare_dir` for a new one; not in `--dry-run`). The holder exports `POLVO_LOCK_OWNER=<its pid>`; a child that finds the lock's pid equal to it shares it (install.sh's `polvo start`, polvo upgrade's `install.sh`), so `--from-upgrade` needs no special case. A pid that answers `kill -0` refuses with that pid; a dead one is moved aside to `.polvo.lock.stale.<pid>`, re-checked, removed and the lock retaken with a warning; no pid at all refuses with the `rm -r`. Not covered: a pid reused by an unrelated process reads as live (the message says to `rm -r` if it is not polvo). |
| m10 (f) | fixed in code; owner steps remain | `8203073` | `build` runs in environment `release` too, so no push (not even by digest) happens before the environment's rules. Header and README say the `version` job's tag check is not a gate. Effect: with required reviewers, a run asks at build and again at publish and release (not tried). |
| N7 | fixed | `285367d` | `[[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]]` in `install.sh`, and the same check in `polvo upgrade --digest` before anything runs. |
| N6 | fixed | `70a5aa4` | The fifteen paths listed in N6 added to `SIGN_IN_FILES` (`deploy/homelab/backup.sh`) and the README list; eight of them in the M2 test. |
| N5 | partly | `aec97cd`, `8372a8a` | For a version other than the script's own (upgrade, `--version`), the eight files are also checked against `RELEASE_SUMS` stamped into the fetched release's `install.sh` when its `DEFAULT_VERSION` matches. Same origin, so it only catches files swapped without their `install.sh`; the commit and README say so. README: "anchors the rest" now adds "provided that file is the release's own", with `gh attestation verify`. |

Deferred, and why:

- **N5, the rest:** requiring `gh` (or `--allow-unverified`) for a release upgrade, and taking
  `DEFAULT_DIGEST` from the verified new `install.sh`. Both change the upgrade's trust flow and
  depend on `gh attestation verify --bundle` behaviour that has never run (owner steps in M3);
  better done with one real signed release in hand.
- **N9:** loading the dump as a non-superuser, or an `internal` network for `db`. Both change the
  compose file and the restore path; needs a real runtime to prove the stack and restore still
  work.
- **N10:** `require_own` on `backup` and `verify`, `require_volumes` on restart/upgrade/rollback,
  stopping a db the upgrade started when it fails, and the legacy network label change. Left as
  the orchestrator scoped this round to the cheap notes; each is small but changes command
  behaviour that wants its own test.
- **m10 (b):** pinning base images by digest, unchanged from round 1.
- **SC2015 at `release-assets.sh:63`** (info only, harmless as the re-check says): left.
