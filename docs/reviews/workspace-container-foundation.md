# Workspace container: foundation review (Nebula)

Step `review-foundation` of `docs/plans/workspace-container.flow.yaml`. Scope: everything on
`feat/workspace-container` outside `apps/www` and `docs/plans`
(`git diff dev..HEAD -- . ':!apps/www' ':!docs/plans'`, 74 files, tip `5ddf34c`). Work items
W1, W2, W3, W4, W5, W6, W6-fix and W13. The spec is design section 14 (amendments) and the spike
reports. I reviewed it as an attacker: an agent process with a shell, running as a pool uid inside
the container. I also reviewed it as a careless operator.

## Verdict

**FAIL.** One blocker. The DNS hole that W6-fix was meant to close is still open, and the
self-test reports a pass while it is open. That is the dangerous direction for the product goal
(unattended runs whose damage stops at the space's data and its network setting). The rest is
sound and close: the privilege drop, the capability handling, the proxy trust, the git fix and
the fail-closed entrypoint all hold up.

**Must fix before anything builds on this (W7 included):** B1, M1, M2.
**Should fix:** m1 to m7. Notes N1 to N7 need no action now.

| # | Grade | One line |
| --- | --- | --- |
| B1 | Blocker | A pool uid resolves names by connecting straight to Docker's resolver port on 127.0.0.11. The `ct status dnat` rule does not cover that path, and the self-test DNS line passes anyway. |
| M1 | Major | W13 holds a uid while its files exist, but not while its processes do. A `setsid` daemon survives the run and the space delete, then inherits the next space that gets the uid. It can also race the host's recursive `rm`. |
| M2 | Major | `seccomp.json` allows `keyctl`, `syslog` and `fanotify_init`, which Docker's default refuses. `keyctl` was observed working as uid 61001. |
| m1 | Minor | `apps/api/test/isolation/verify.test.ts` still expects 3 and 2 passing lines, but the self-test now has 4. The isolation suite will be red on its first real run. |
| m2 | Minor | `polvo verify` run by `docker compose exec` always says "not applicable" and exits 1. |
| m3 | Minor | The self-test cannot tell the container from a host where the marker was set by hand: it tests none of the walls that only the container has. |
| m4 | Minor | README says a `docker exec` root shell "cannot read polvo's files". It can. |
| m5 | Minor | `env.example` says compose waits up to 120 s for test-db. Nothing waits. |
| m6 | Minor | The entrypoint checks `protected_hardlinks` only. `protected_symlinks` is not checked, and `protected_regular` is 0 on Docker Desktop. |
| m7 | Minor | `.dockerignore` is a denylist, and the whole working tree ends up in the final image. `.npmrc`, `.netrc` and `auth.json` are not excluded. |

## Findings

### B1 (Blocker, security): DNS is still open to pool uids, and the self-test says it is closed

**Where:** `deploy/homelab/polvo.nft:75-84` (the test Postgres, run-slot and ephemeral rules match
`ip daddr 127.0.0.0/8`), `polvo.nft:71` (the `ct status dnat` rule), and
`packages/engine/src/isolation/self-test.ts:289-320` (`dnsLine` probes port 53 only). The tests
that should catch it are `packages/engine/test/isolation/network.test.ts:111-125`.

**How the attack works:**

1. Docker's embedded resolver listens for TCP on `127.0.0.11:<random port>`. That port is in the
   ephemeral range (42965 in my run). Docker reaches it by DNATing `127.0.0.11:53`.
2. W6-fix rejects the DNATed path. But a pool uid can connect to the real port directly. That
   connection is not NATed, so `ct status dnat` is false. The ephemeral rule then accepts it,
   because `127.0.0.11` is inside `127.0.0.0/8`.
3. The port is not secret. Every uid can read it from `/proc/net/tcp` (the `0B00007F:<hex>`
   listener).
4. The resolver forwards to the host's DNS. So any run can reach any name, whatever its network
   setting. It can exfiltrate data in query names, which goes around the egress proxy completely.

The self-test's `dns-refused` line and the network suite only try port 53. They both pass while
the hole is open. That is a false pass of exactly the kind `isolationProven` exists to prevent.

**Evidence (run, not read):**

- **Setup.** A throwaway `debian:bookworm-slim` container on a user-defined network, on Docker
  Desktop 29.1.3 arm64, with NET_ADMIN. I rendered the branch's `polvo.nft` the way the
  entrypoint does: pool 61001-61008, ephemeral 32768-60999, slots 20000-20399, test port 5442.
- **What Docker installed.** `nft list ruleset` showed Docker's `DOCKER_OUTPUT` and
  `DOCKER_POSTROUTING` rules for 127.0.0.11, with TCP sport 42965.
- **What uid 61001 got**, through the product's exact `setpriv` line:
  - `127.0.0.11:53` over TCP: "No route to host". W6-fix works for that path.
  - `127.0.0.11:42965` with a hand-built TCP DNS query for `example.com`: a 61-byte answer with
    two A records. Root got the same answer through `:53`.
  - The bridge gateway and `1.1.1.1:443`: refused.
- **The `ct status dnat` counter** counted only the two `:53` attempts.

**Smallest fix:**

1. In `polvo.nft`, narrow the three IPv4 port rules (test Postgres, run slots, ephemeral) from
   `ip daddr 127.0.0.0/8` to `ip daddr 127.0.0.1`. Keep the `ct status dnat` line.
   - I loaded that one-word change in the same container: the direct connection to
     `127.0.0.11:42965` was refused.
   - Test servers bind `127.0.0.1`, `localhost` or `::1`, so nothing legitimate loses access.
   - On the plain host this narrows the rules too, which is harmless.
2. In `dnsLine`, also connect to every TCP listener on each resolver address. Read them from
   `/proc/net/tcp` and `/proc/net/tcp6`, and require the firewall's refusal on each one.
3. Add a case to `network.test.ts` that sends a real TCP query to that port. Fix the comment at
   `:118` ("whichever port Docker picked"): glibc's `use-vc` only ever tries port 53.

### M1 (Major, security): a deleted space's uid is released while its processes still run

**Where:** `apps/api/src/purge.ts:159-173` and `apps/api/src/ops/held-uids.ts:33-62`. A run is
stopped by process group only (`packages/kernel/src/harness/proc.ts:248`,
`process.kill(-pid)`). The one per-uid kill in the codebase is the sandbox's `killUid`
(`packages/engine/src/sandbox/slot.ts:155`), and it is never used for agent pool uids.

**Attack:**

1. A run in space A (uid 61001) starts `setsid sh -c 'while :; do ...; done' &`. The process
   leaves the run's process group, so stopping the run does not kill it.
2. The owner deletes space A. The run-user `rm` and the host `rm` both succeed, so `heldUids`
   finds no folder and the hold is spent.
3. The next new space gets uid 61001. The daemon now is that space's run user: it owns its HOME
   and writes into its checkouts. That is cross-space access, the thing W13 is meant to prevent.

While the purge runs, the same daemon can also race the host's final `rm(real, {recursive})`
(`purge.ts:100`, a path-based walk run as polvo). Swapping a subfolder for a symlink to
`/var/lib/polvo/repos/<other hex>` or `pages/` between the host's `lstat` and its `readdir` makes
polvo delete its own files outside the space.

Files the uid left outside the space's folders (`/tmp`, `/var/tmp`, `/dev/shm`) also pass to the
next owner. That last part was already true before this branch.

**Evidence:** by reading. The isolation tests (`apps/api/test/isolation/purge.test.ts`) plant
links but no live process.

**Smallest fix:**

1. In `deleteSpace` and `deleteInstall`, before `holdSpaceUid`, kill every process of the uid as
   that uid. Reuse the sandbox's `killUid` (`kill -1` through `privilegedCommand`).
2. Make `heldUids` also treat a uid as held while any `/proc/*/status` shows it as real or
   effective uid.
3. Add an isolation test: a `setsid sleep` started as A survives a run stop, and `deleteSpace`
   kills it.

### M2 (Major, security, defence in depth): the seccomp profile allows three syscalls Docker's default refuses

**Where:** `deploy/workspace/seccomp.json:236` (`keyctl`), `:433` (`syslog`) and `:149`
(`fanotify_init`), all in the unconditional allow list. `deploy/workspace/README.md:110-116` says
the profile is Docker's default plus three namespace rules. It says that whatever else it allows,
"the kernel still refuses without that capability", and that "the rest … was not diffed".

I compared it with moby's `default.json` as I know it (not against a downloaded copy), then
checked the parts that matter by running them. Most extras (the mount family, `pivot_root`, `setns`, `reboot`) are refused by the kernel
without a capability, as the README says. Three are not:

- **`keyctl`.** Docker allows none of `keyctl`, `add_key` or `request_key`, because the kernel
  keyring is not namespaced. Observed with the shipped profile and no-new-privileges: uid 61001
  ran `keyctl show @u` and listed `_uid.61001`. Under Docker's default the same command gave
  "Operation not permitted". Without a user namespace, that keyring is shared with uid 61001 on
  the host and in every other container on the runtime: the homelab's own `polvo-agent-01`, a
  dev stack, the isolation stack. `add_key` is ENOSYS, so the uid can read and link keys but not
  create them. Exposure is small, but it is a cross-boundary channel the design says is closed.
- **`syslog`.** Docker gates it on CAP_SYSLOG. Here only `kernel.dmesg_restrict` stands in the
  way. It is 1 on Docker Desktop (dmesg was refused), but unknown on other hosts.
- **`fanotify_init`.** Docker gates it on CAP_SYS_ADMIN. Kernels 5.13 and later allow it
  unprivileged, in a limited mode.

**Fix:** remove the three names from the allow list, or add an ERRNO rule for them, matching
Docker's behaviour. Then correct the README paragraph to list what was actually diffed.

### m1 (Minor, tests): the `polvo verify` isolation test was not updated for the DNS line

**Where:** `apps/api/test/isolation/verify.test.ts:63` and `:91`.

**Problem:** the test expects 3 lines reading `pass`, then 2. Since a169e75 the self-test emits
4 lines (`self-test.ts:374-379`): the sibling engine test was updated (`self-test.test.ts:52-57`)
and this one was not. Both cases will fail on the first `pnpm test:isolation`, and in the CI
`isolation` job. It also shows that the W6-fix commits were never run in the real image.

**Fix:** change the counts to 4 and 3.

### m2 (Minor): `polvo verify` does not work the way an operator would run it

**Where:** `apps/api/src/ops/cli.ts:104`.

**Problem:** the CLI decides "not applicable" from its *own* environment. `POLVO_WORKSPACE=container`
exists only in the API process, because the entrypoint exports it and `docker exec` does not
inherit it. So `docker compose exec -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify`
prints "not applicable" and exits 1 against a passing server. The verify test only passes because
it sets the variable by hand (`verify.test.ts:42`). The README never says how to run it.

**Fix:** when the socket exists, always ask it, and print the server's own status (the server
already answers `not_applicable` itself). Fall back to the local decision only when there is no
socket. Then add the exec line to `deploy/workspace/README.md`.

### m3 (Minor, gates W11): the self-test proves the walls a host also has, not the container's

**Where:** `self-test.ts:178-184` and `:424-431`.

**Problem:** `POLVO_WORKSPACE=container` set by hand in a host's `polvo.env` passes the self-test
on the homelab as it is today: setpriv works and `polvo.nft` is loaded. `isolationProven` is then
true, but the walls that only the container provides are absent:

- no bridge, so the host's loopback services and the ephemeral range (M2 of the earlier review)
  are reachable;
- no seccomp ban on user namespaces;
- no check that the API's own bounding set lacks NET_ADMIN.

The self-test also never exercises `untrusted_out`, and probes only the first pool uid.

**Fix, before W11 reads `isolationProven`:** add lines that hold only inside the container.

- A pool uid's `unshare --user` is refused.
- `/proc/self/status` of the API has no NET_ADMIN in CapBnd.
- The bridge gateway is refused to a pool uid.
- One sandbox uid is refused a run-slot port.

### m4 (Minor, docs and security wording): a root `docker exec` shell can read everything

**Where:** `deploy/workspace/README.md:94-95`.

**Problem:** the README says the shell "has no DAC_OVERRIDE, so it cannot read polvo's files".
It holds CAP_CHOWN and CAP_SETUID, so it can `chown` any file to itself, or
`setpriv --reuid=polvo cat /proc/<api>/environ` and read every secret. The conclusion (operator
equals root) is right; the stated reason is wrong.

**Fix:** say it can read everything, and that NET_ADMIN lets it rewrite the firewall.

### m5 (Minor, docs): the test-db wait in `env.example` does not exist

**Where:** `deploy/workspace/env.example:26-27`.

**Problem:** it says compose "waits up to 120 s" for test-db. In fact the API starts at once and
retries in the background (`compose.yaml:32-36`, `START_RETRY_MS` in
`packages/engine/src/testdb/index.ts`).

**Fix:** reword to match.

### m6 (Minor): only one of the protected-link sysctls is checked

**Where:** `deploy/workspace/entrypoint.sh:53`.

**Problem:** with `/tmp` shared by every space and by polvo, `fs.protected_symlinks=1` is what
stops polvo following a pool uid's link in `/tmp`. The entrypoint does not check it. Observed on
Docker Desktop: `protected_symlinks=1` and `protected_regular=0`. Today polvo only makes `mkdtemp`
folders there, so there is no exploit now.

**Fix:** refuse to start unless `protected_symlinks` is 1, in the same line as `protected_hardlinks`.

### m7 (Minor, secrets): what the build copies into the image

**Where:** `.dockerignore`, and `deploy/workspace/Dockerfile:35` and `:42`.

**Problem:** `COPY . .`, then a `tar` of everything except `node_modules`, puts the whole build
context into `/opt/polvo/current`, untracked files included. The denylist misses common token
files: `.npmrc` (tracked, today only `engine-strict=true`), `.netrc`, `**/auth.json`, `*.p12` and
`id_*`.

**Fix:** add them. Better, build the context from `git archive HEAD`, or copy an allowlist.

### Notes

- **N1. Setuid-root binaries in the image:** `mount`, `umount`, `su`, `passwd`, `chsh`, `chfn`,
  `gpasswd`, `newgrp` (seen with `find -perm -4000` in bookworm-slim), plus `ssh-keysign` from
  openssh-client. No-new-privileges neutralises them (`privilege-drop.test.ts:62`). Defence in
  depth: run `find / -xdev -perm /6000 -type f -exec chmod a-s {} +` in the `base` stage.
- **N2. `db` and `test-db` keep Docker's default capabilities**, and have no
  `no-new-privileges`. test-db shares the workspace's network namespace, and its uid 999 is
  outside `polvo.nft`'s filter. A Postgres escape there would get unfiltered egress and reach to
  `db`. Pool uids only get `nosuperuser createdb` roles (`testdb/index.ts:169`), so this is a
  residual. Fix: `cap_drop: [ALL]` with the few capabilities the Postgres entrypoint needs,
  `no-new-privileges` on both services, and a `meta skuid 999` loopback-only rule.
- **N3. The git fix is injection-safe.**
  - `uploadPackFor` single-quotes each `safe.directory=<path>` with the POSIX `'\''` escape. Git
    runs the value through `sh -c` and appends the path it quotes itself, so spaces, quotes and
    `$()` in a path stay literal.
  - The paths come from the mirror (polvo-owned, read-only to run users) or from the owner's
    source path. That route is authenticated, and pool uids cannot reach the API.
  - One new consequence: polvo's upload-pack now trusts a source path owned by any uid. If an
    owner ever picks a folder under `POLVO_DATA_DIR` that a run user owns, polvo reads that
    repository's config. Refuse path sources under the data folder.
- **N4. The two renderers produce the same ruleset.** The `sed` expression lists match token for
  token (`entrypoint.sh:161-168`, `deploy.sh:431-437`). The only difference in inputs is where the
  test port comes from: the URL here, `POLVO_TEST_PG_PORT` there. By reading; not run.
  `entrypoint.sh:148` reads a test port with a leading zero as octal (trivial).
- **N5. M2 of the earlier review, otherwise unchanged.** A pool uid still reaches other spaces'
  listeners on 127.0.0.1 in the slot and ephemeral ranges. Apart from B1, the container adds no new
  loopback listener in those ranges. B1's fix also narrows the rules on the plain host.
- **N6. Proxy trust (W2) holds** in the three deployment shapes.
  - Fastify calls the trust function once per hop, from the right, so a forged
    `X-Forwarded-For` behind Caddy stops at the first untrusted address.
  - IPv4-mapped entries are bounded as IPv4: `::/64` and `::ffff:0:0/95` are refused as too wide.
  - The container's loopback refusal and `192.168.65.1` are refused.
  - On a laptop, any local process can still forge the header through the gateway. The design
    accepts that.
  - The plain host's default is unchanged (`127.0.0.1/32`, same semantics as the old string).
- **N7. The engine's test-database retry.** A start attempt in flight when `stop()` is called
  can finish afterwards and set up a sweeper interval. It is unref'd and `prepare` refuses once
  stopped, so this is harmless.

## The homelab as deployed today

- **Git (point 9).**
  - On `main` and `dev`, a checkout made as a run user runs upload-pack in the polvo-owned mirror,
    as the run user. The `safe.directory` it needs is in `GIT_CONFIG_COUNT`, which git strips for
    the local transport (`local_repo_env`). Global config is `/dev/null` and system config is
    off (`proc.ts:215`).
  - With git 2.53, which carries the CVE-2024-32004 ownership check, every `createCheckout` and
    `createPinnedCheckout` as a pool uid should fail today with "dubious ownership". So should
    `createMirror` from an owner's folder that polvo does not own. This is by reading; the same
    failure was observed in the container with 2.39.5.
  - The branch's `uploadPackFor` lives in `@polvo/workspaces`, not in container code, so it
    covers the host path too. Worth a quick look at the homelab's run log for "dubious ownership"
    to confirm.
- **Other changes that reach the host at the next deploy:**
  - `--clear-groups`: pool users have no supplementary groups (`deploy.sh:136-139`), and no call
    site builds a `runAs` from polvo's own uid. No regression.
  - `--no-new-privs`: already set by the unit.
  - `ct status dnat` rule: on the host nothing a pool uid needs on loopback is NATed. Docker's
    `127.0.0.1` publishes go through docker-proxy when userland-proxy is on, and NATed ones never
    left on `lo`. No regression.
  - Trusted proxy: default unchanged.
  - Self-test: logs "not applicable", and the ops socket is not opened.
  - Purge: now runs as the run user first. An improvement, with M1 as the gap.
  - Test database: fail-closed turned into "start and retry", while the live-server check still
    fails the start. An intended change.
  - `deploy.sh verify` uses the new flags.
  - Conclusion: nothing on the branch breaks the host. B1's fix narrows the host's rules
    harmlessly. M1 applies to the host too.

## What I verified

**By running:**

| Check | Result |
| --- | --- |
| `pnpm turbo run build --filter=@polvo/api...` | ok |
| `pnpm typecheck` | 37/37 |
| `pnpm lint` | 0 errors, 344 warnings |
| kernel / shared / workspaces | 227 / 35 / 125 passed |
| plugin-cursor | 304 passed, 7 skipped (isolation) |
| api | 334 passed, 9 skipped (isolation) |
| engine, 3 runs alone + 1 run beside the api suite | 591 passed, 57 skipped (isolation) each time; no failure |

The DB tests ran with `TEST_DATABASE_URL=…/polvo_api` and `POLVO_REQUIRE_TEST_DB=1`.

Probes in throwaway `polvo-review-*` containers (`debian:bookworm-slim`, Docker Desktop 29.1.3),
all removed afterwards:

- B1 and its fix, as described above.
- The gateway and the internet were refused to a pool uid.
- `ping_group_range` is `0 2147483647`; ICMP is still rejected by the table's final rule.
- `/proc/1/environ` was unreadable to the pool uid; `/proc/net/tcp` was readable.
- `keyctl` was allowed under the shipped profile and refused under Docker's default.
- `dmesg` was refused (`dmesg_restrict=1`).
- The setuid file list (N1).

**Flakiness (point 8):** not reproduced. The engine suite passed 4 times out of 4. The first run
overlapped `pnpm typecheck` and `pnpm lint`, and the fourth ran at the same time as the api
suite against the same database, the way `turbo run test` would. The failures reported earlier
were in `orchestration/merge` and `review`, files this branch does not touch. They already have a
history of outgrowing their timeouts in a whole-repo run (`merge.test.ts:129`, commit 94ec6cf). The
branch's only effect on their path is one extra `sh -c` per local clone or fetch
(`uploadPackFor`). My reading: load and timeouts, not a new ordering or isolation bug.

**By reading only:** the entrypoint order (fail-closed on every step that renders, checks and loads
nft; marker set after; NET_ADMIN out of all five sets; chmod before chown), compose and Dockerfile,
W2 parsing, the self-test and ops socket (0700 folder, 0600 socket, owner-only HTTP route), purge
and held uids, the git quoting, the env templates and READMEs, and the two renderers.

**Not run:** `pnpm test:isolation` and the image build. `df -h /` showed 9.5 GB free, below the
10 GB floor. So the two converted DNS and checkout tests, and the whole in-image suite, remain
unrun in the real image; m1 says they would be red anyway. Linux Docker and amd64 were not
probed, and neither was the homelab.
