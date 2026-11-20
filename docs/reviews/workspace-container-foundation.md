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

---

## Re-check (2026-11-19)

Step `review-foundation-fix`. Scope: `git diff 662fe9e..80d251a -- . ':!apps/www' ':!docs/plans'`
(49 files): the fix commits cd6631e to e2c5578, the Node 26 change 6ca92c2 to 223e12e, the
test-only follow-ups bf6948b, 0358f3b, e2ec2fe, c9450ff, and the homelab run report 80d251a. I
re-attacked each old finding rather than reading the commit message, then reviewed the new code
as a fresh diff.

### Verdict

**PASS WITH FIXES.** The blocker is closed, and I confirmed that by replaying the attack. M1's
kill is sound, and the old findings m1 to m7 are closed. One new **Major** is open: the seccomp
profile is again wider than Docker's default, this time on the engine the homelab actually runs.
It touches only `deploy/workspace/seccomp.json` and its README, and does not block work that
builds on the API or engine (W7). It must be fixed before the container runs on the homelab
engine (W10) and before anything relies on `isolationProven` (W11).

| # | Grade | Status | One line |
| --- | --- | --- | --- |
| B1 | Blocker | **closed** | Every accept names 127.0.0.1 or ::1. The resolver's real TCP and UDP ports are refused to pool and sandbox uids. Replayed. |
| M1 | Major | **closed** (one weak layer: R2) | The `kill -9 -1` sweep as the uid runs before the hold and the purge. It is fork-safe. If it fails, nothing is deleted. |
| M2 | Major | **closed for engine 29.1.3; reopened as R1 for 29.9.3** | Equal to moby/profiles v0.1.0 apart from the three namespace rules. Docker 29.9.3 builds in v0.2.4, which refuses AF_ALG. |
| m1 | Minor | closed | The verify tests count `ISOLATION_CHECK_IDS.length`. |
| m2 | Minor | closed | When the socket exists, the CLI asks the API. compose sets `POLVO_DATA_DIR` for exec. A test covers the exec environment. |
| m3 | Minor | closed | New lines `api-bounding-set`, `loopback-others-refused`, `gateway-refused`, `userns-refused` and `sandbox-refused`. The loopback refusal is probed at both ends of the pool. |
| m4 | Minor | closed | README: a root exec shell can read everything. |
| m5 | Minor | closed | env.example describes the background retry. |
| m6 | Minor | closed | The entrypoint requires `protected_symlinks=1` too. |
| m7 | Minor | closed as asked | The listed token files are excluded. It is still a denylist (see RN4). |
| R1 | **Major** | new | `seccomp.json` allows `socket(AF_ALG)`, which Docker 29.9.3's default refuses. |
| R2 | Minor | new | `uidHasProcesses` reports "free" for a non-dumpable process under `ProtectProc=invisible` (the plain host). |
| R3 | Minor | new | The repo's `pnpm-workspace.yaml` overrides the sandbox's `npm_config_manage_package_manager_versions=false` and `npm_config_ignore_scripts=true`. |
| R4 | Minor | new | The homelab run report overclaims: the shipped image target was never built, and the seccomp profile was not diffed for 29.9.3. |
| R5 | Minor | new | No test proves that `deleteSpace`/`deleteInstall` call `stopRunUser` in users mode. |

### Old findings, re-attacked

**B1: closed.**
- **Ruleset** (`deploy/homelab/polvo.nft:72-99`):
  - Every accept in `harness_out` and `untrusted_out` names `ip daddr 127.0.0.1` or
    `ip6 daddr ::1`, and only for TCP.
  - UDP and ICMP of every family reach only the final reject. So do the bridge address, the
    gateway and the rest of 127.0.0.0/8.
  - An IPv4-mapped connect from an AF_INET6 socket is an IPv4 packet, so it meets the
    `ip daddr` rules and is refused.
  - `ct status dnat` stays as a first layer.
- **Renderers**: the two still agree. `entrypoint.sh:166-174` and `deploy.sh:431-437` use the
  same placeholders and the same sed lists. Both delete the two `@TEST_PG_PORT@` lines when
  there is no test URL.
- **Self-test DNS line** (`self-test.ts`, `dnsLine`):
  - It reads `/proc/net/{tcp,tcp6,udp,udp6}` for listeners on each loopback resolver, and
    probes 53 plus every listener port, over TCP and UDP.
  - It passes only on EHOSTUNREACH or EPERM.
- **Can the DNS line pass with the hole open? No.**
  - `/proc/net` is per network namespace, not per uid. hidepid does not filter it, and
    Docker's resolver sockets live in the container's own namespace, so the API sees them.
  - If the resolver listens on UDP only, the TCP list is empty and the UDP port is still probed.
  - If `resolv.conf` names a non-loopback server, only :53 is probed, and the final reject
    covers it.
  - Independently of resolver discovery, `othersLine` binds its own listeners on 127.0.0.2 and
    127.0.0.11 at kernel-picked ephemeral ports and requires the firewall's refusal. So even a
    hidden resolver port could not make a 127/8 hole pass.
- **"Fails closed when the ports cannot be found":** the self-test never runs on a plain host
  (`notApplicable`). On a host-network setup the resolver is `127.0.0.53` (systemd-resolved),
  whose :53 listener is found and refused, so the line passes truthfully; the container-only
  lines then fail, which is right. The one odd case is RN3.
- **Replayed** on Docker Desktop 29.1.3 arm64, in `polvo-review-b1` on the user-defined
  network `polvo-review-net` (both removed). Rendered as the entrypoint does, with ephemeral
  range 32768-60999.
  - Root got a 63-byte answer from `127.0.0.11:37459`, the resolver's real TCP port.
  - Uids 61001, 61008 and 61101 (sandbox) each got "No route to host" on `:37459` and on `:53`.
  - Each got EPERM on UDP `:56228`, and "No route to host" on `127.0.0.2:60999`.
  - The loaded chain has no `127.0.0.0/8` rule left.
  - `network.test.ts` now sends a real TCP query to the resolver's real port, with root as the
    control. That suite passed on the homelab, per the run report; I did not re-run it.

**M1: closed. One defence-in-depth layer is weak (R2).**
- **Order** (`apps/api/src/purge.ts:187-195`): `stopRunUser` → `holdSpaceUid` → `purgeSpace`
  → `removeAll`. On any throw, the space is reopened (unless archived) and nothing is held or
  removed. `deleteInstall` does the same per space. A failure part-way leaves extra hold lines
  for spaces that still exist; they are harmless, because a live space owns its uid anyway. The
  state is recoverable, and the error text tells the owner to retry.
- **Fork races:** `kill(-1)` walks the task list under `tasklist_lock`. `copy_process` restarts
  a fork that sees a pending signal, so a fork bomb cannot outrun one sweep.
  - The delete path does no `/proc` check before the kill. The `left` loop only confirms
    afterwards.
  - Observed with `/proc` mounted `hidepid=invisible`: a non-dumpable `setsid` daemon of uid
    61001 that `left` could not see was still killed by the sweep.
- **Processes that start after the sweep:** possible only if `spaces.close` fails ("deleting
  anyway", `purge.ts:185`), or if an `open` of the same space is still in flight. In those
  cases a run can spawn as the uid again.
  - In the container, `ensureHarnessUser` then skips the busy uid.
  - On the plain host it may not (R2).
  - Git as the run user cannot be turned into a spawner: hooks and fsmonitor are off in command
    scope (`workspaces/src/proc.ts:155-156`).
- **Can it be turned against the service?** `refuseOwnUid` refuses uid ≤ 0, non-integers and
  the API's own uid. `kill -1` never reaches pid 1, and setpriv drops every capability, so the
  signal reaches only processes whose real or saved uid is the target. A uid outside the pools
  is not refused (RN2).
- **The kill or the check fails:** `killUidProcesses` returns false, `stopRunUser` throws, the
  space is reopened and nothing is deleted. `uidHasProcesses` throws on anything other than
  `busy`/`free`, and `ensureHarnessUser` then refuses to assign a uid. Both fail closed.
- **0e5bb10's diagnosis is right.**
  - `kill_something_info(-1)` returns 0 whenever it iterated any process other than pid 1 and
    itself, even if every send was EPERM. Observed: `kill -9 -1` as 61001, with only a root
    `sleep` beside init, exited 0. With nothing else present, it exited 1 (ESRCH).
  - So the old `kill -9 -1 || exit 0` loop could never succeed on a real host, and every slot
    was quarantined.
- **The `/proc` check is sound where `/proc` is not hidepid.**
  - Builtins only, apart from `sleep`, which has exited before the next scan. It skips its own
    `$$` and zombies (`State` precedes `Uid` in `status`), and matches the real, effective,
    saved and fs uid.
  - It exits 3 without `/proc`.

**M2: closed against the profile it names. Reopened for the homelab engine as R1.** I fetched
moby/profiles `seccomp/default.json` at `seccomp/v0.1.0` (git blob `dafe5cf`, hash checked) and
diffed it rule by rule with a script, both by index and as a set of (name, rule) pairs.
- `defaultAction`, `defaultErrnoRet` and `archMap` are equal (x86_64 with x86/x32, aarch64 with
  arm, …).
- The only differences are rules 15 to 18, exactly as the README says:
  - `clone`, `clone3` and `unshare` are out of the CAP_SYS_ADMIN list;
  - the masked-flags `clone` rules no longer exclude CAP_SYS_ADMIN;
  - `clone3` is always ENOSYS.
- That makes it narrower than Docker's default, never wider.
- `keyctl`, `syslog` and `fanotify_init` are gone from every allow rule.
- moby's `go.mod` at `docker-v29.1.3` pins `profiles/seccomp v0.1.0`, which confirms the README
  for Docker Desktop. But at `docker-v29.9.3` (the homelab) it pins **v0.2.4**: see R1.

**m1 to m7: closed.**
- m2: `apps/api/src/ops/cli.ts:120-147` asks whenever the socket exists. `compose.yaml:43` and
  `Dockerfile:141` give `docker compose exec` a `POLVO_DATA_DIR`. `verify.test.ts:94-99` covers it.
- Ops socket (point 4): unchanged, a 0700 folder holding a 0600 socket, owned by polvo.
  - Pool uids cannot create anything in the 0711 data folder, so they can neither reach nor
    plant the socket.
  - `present()` treats EACCES as "there", so an agent who runs the CLI gets "No access"
    (tested, `verify.test.ts:113-117`).
  - The only thing it can trigger is a re-run of the self-test.

### New findings

#### R1 (Major, security, defence in depth): the profile allows AF_ALG sockets, which Docker 29.9.3's default refuses

**Where:** `deploy/workspace/seccomp.json:436-446`, the `socket` rule `arg0 != 40`. The README
says "Re-diff when Docker Engine moves" (`deploy/workspace/README.md:108-122`); the homelab has
already moved.

**Problem:** moby/profiles `seccomp/v0.2.4` (blob `77df9d1`, hash checked), which Docker Engine
29.9.3 builds in, replaces `socket arg0 != 40` with `arg0 < 38` plus `== 39, 41, 42, 43, 44, 45`.
So it refuses AF_ALG (38, the kernel crypto API, a recurring source of local kernel bugs) as
well as AF_VSOCK (40). Apart from that rule and the three intended namespace rules, the set diff
between the two is empty. On the homelab, any pool or sandbox uid in the container can open
AF_ALG sockets, which a plain `docker run` there would refuse. This is the same class as M2:
kernel attack surface reachable without a capability, beyond Docker's default.

**Evidence (run):** on Docker Desktop 29.1.3, `docker run -u 61001 --security-opt
no-new-privileges --security-opt seccomp=deploy/workspace/seccomp.json debian:bookworm-slim perl
-e 'socket(S,38,5,0) …'` printed "AF_ALG socket opened". Not run on the homelab. To confirm
there, run this from the repo and compare:

```sh
docker run --rm -u 61001 --security-opt no-new-privileges debian:bookworm-slim \
  perl -e 'socket(S,38,5,0) or die "refused: $!\n"; print "opened\n"'          # expect: refused
docker run --rm -u 61001 --security-opt no-new-privileges \
  --security-opt seccomp=deploy/workspace/seccomp.json debian:bookworm-slim \
  perl -e 'socket(S,38,5,0) or die "refused: $!\n"; print "opened\n"'          # today: opened
```

**Smallest fix:**
1. Rebase `seccomp.json` on `seccomp/v0.2.4` (the newest version among the engines in use),
   keeping the three namespace changes.
2. In the README, name v0.2.4 and both engine versions.
3. Commit the diff script with a pinned upstream hash, so the next re-diff is mechanical.
4. Optional: a `network.test.ts`-style isolation assertion that `socket(AF_ALG)` is refused to a
   pool uid.

#### R2 (Minor, security, defence in depth): the "busy uid" check cannot see a non-dumpable process on the plain host

**Where:** `packages/engine/src/sandbox/slot.ts:70-87` (`LEFT_FN`), `:225-233`
(`uidHasProcesses`), and its use in `apps/api/src/ops/harness-user.ts:23-48`.

**Attack:**
1. On the homelab unit (`ProtectProc=invisible`), the API and its setpriv children see `/proc`
   with `hidepid=invisible`. A process is listed to its own uid only if `ptrace_may_access`
   succeeds, which fails once it calls `prctl(PR_SET_DUMPABLE, 0)`.
2. If a process of a deleted space's uid starts after the sweep (a failed `spaces.close`,
   "deleting anyway", or an open of that space still in flight), it can make itself
   non-dumpable.
3. `ensureHarnessUser` then hands the uid to the next space as "free".

**Evidence (run):** in `polvo-review-m1` (removed), with `/proc` remounted
`hidepid=invisible`, a non-dumpable daemon of uid 61001 was alive per root's view. The exact
`BUSY_SCRIPT` as 61001 printed `free`. With a second, dumpable daemon it printed `busy`. In the
container, `/proc` is not hidepid, so the check is sound there.

**Smallest fix:** for a pool uid that no space owns, kill rather than look. In
`ensureHarnessUser`, replace `busy(u)` with `killUidProcesses(u)`, and skip the uid unless it
returns true. A free uid has no legitimate process, and the sweep does not depend on `/proc`
visibility. Keep `uidHasProcesses` for diagnostics only, or have it refuse to answer `free` when
`/proc` is mounted with `hidepid` other than 0.

#### R3 (Minor, docs and defence in depth): a repository's `pnpm-workspace.yaml` overrides the sandbox's pnpm settings

**Where:** `packages/engine/src/sandbox/slot.ts:153-156`, and the claims in
`deploy/workspace/Dockerfile:91-94` and `slot.ts:107-113`.

**Problem:** pnpm 10.30.3 applies every key of `pnpm-workspace.yaml` after environment and
`.npmrc` config, and only CLI flags beat it (`config/src/index.ts`, the
`getOptionsFromPnpmSettings` merge). So a repo controls both settings:
- `managePackageManagerVersions: true` restores the version switch: the installed pnpm
  downloads and runs the version `packageManager` names, through the registry egress when the
  step has it.
- `ignoreScripts: false` restores lifecycle scripts.

**Is this a wall?** No. A sandbox step is already a free-form command with at most registry
egress, so a repo choosing a published pnpm version or running scripts gains nothing it could
not do with `node x.js`. But the comments and README present these settings as controls.

**Evidence (run, pnpm 10.30.3, scratch dir, offline):**
- With env `false` and no yaml setting: `pnpm --version` gave 10.30.3.
- With `managePackageManagerVersions: true` in the yaml: pnpm tried
  `pnpm add @pnpm/exe@10.29.1` (the switch).
- `.npmrc` with `=true`: env wins, 10.30.3.
- `ignoreScripts: false` in the yaml: `pnpm config get ignore-scripts` gave `false` despite
  `npm_config_ignore_scripts=true`.

**Fix:** reword the three places. Say these are defaults that the repository can change, and
that the wall is the slot uid plus the egress filter, not the pnpm binary. Do not claim that "a
repo that pins another pnpm runs this one".

#### R4 (Minor, report accuracy): `docs/research/workspace-container-homelab-run.md`

- **The image built was `--target base` only** (`:45`; `test-isolation.mjs` builds `base` and
  mounts the host build). The `build`, `prod` and `app` stages were not built on Linux amd64:
  the build stage's `npm install -g pnpm`, the `prod` stage's
  `pnpm install --prod --frozen-lockfile`, and the shipped image as a whole. "Not covered"
  does not say so, and the title "full run … passes" reads as if it does. Add it to "Not
  covered", or build `--target app` once with `--network=host`.
- **The seccomp profile was not compared with engine 29.9.3's default** (R1). The run's pass of
  `userns-refused` proves the namespace ban only.
- **The commits are ambiguous:** "Run at `e2ec2fe` (the test suites at `c9450ff`)". The
  container-conditional assertion e2ec2fe adds would fail in the isolation suite at c9450ff. Say
  which row ran at which commit (I read it as: `pnpm test` at c9450ff, the isolation suite at
  e2ec2fe).

#### R5 (Minor, tests): wiring of `stopRunUser` into the deletes is untested in users mode

**Where:** `apps/api/test/purge.test.ts:192-206` tests `stopRunUser` alone, with an injected
kill. `apps/api/test/isolation/purge.test.ts:128-164` calls `stopRunUser` directly. The contract
delete tests run with isolation `none`, where it is a no-op.

**Problem:** deleting `await stopRunUser(as)` from `deleteSpace` or `deleteInstall` fails no
test.

**Fix:** let `deleteSpace`/`deleteInstall` take the kill function through `deps` (the same
seam as `ensureHarnessUser`'s `busy`). Add one unit test each: kill returns false → the delete
rejects, `purgeSpace` is not called, and the space is reopened.

#### Notes

- **RN1. How pnpm is trusted** (`Dockerfile:30-34, 42-45`; homelab README): `npm install -g
  pnpm@10.30.3` trusts TLS to the registry and npm's immutable versions. The `+sha512` part of
  `packageManager` is split off and never checked (and none is set). Acceptable for a pinned
  version. Cheap hardening: add the hash to `packageManager`, and check
  `npm view pnpm@<v> dist.integrity` against it before the install, or run
  `npm audit signatures`.
- **Who can write it:** root owns the global prefix in the image (`COPY --from=node` keeps
  root:root 0755), and NodeSource's `/usr/lib/node_modules` on the host.
- **The service user's PATH** (`Dockerfile:140`: `/usr/local/bin:/usr/bin:/bin`, and the build
  path from `which`) holds no agent-writable folder.
- **The new shim** only prints and exits 127; it is replaced atomically by `ensureShim`'s rename.
- **RN2. Pool bounds:** `refuseOwnUid` (`slot.ts:202-205`) does not limit the uid to
  `POLVO_AGENT_POOL ∪ POLVO_UNTRUSTED_POOL`. The uid comes from `harness_uid`, which only
  `ensureHarnessUser` writes, so this is defence in depth: pass the pool and refuse anything
  outside it.
- **Other containers:** on the plain host, `kill -1` as 61001 also reaches any container
  process running as 61001 (host PID namespace). Keep the homelab's other containers off the
  pool's uid range.
- **RN3. A resolver on 127.0.0.1 makes the DNS line fail falsely.** If `resolv.conf` names
  127.0.0.1 or nothing at all (glibc's default), `listenersOn("127.0.0.1")` returns the proxies,
  4422 connects, and the line says "can resolve names". This fails safe, but the message
  misleads. Exclude the firewall's own allowed ports when building the probe list for 127.0.0.1
  and ::1, or say "a loopback resolver on an allowed address" instead.
- **RN4. `.dockerignore` is still a denylist.** `.mcp.json`, `**/.aws`, `**/.config/gh` and
  `*.sqlite` are not excluded. The allowlist or `git archive` route from m7 is still the robust one.
- **RN5. For W7 (Mac dev stack, Node 26):** the Claude plugin still documents and forwards
  `COREPACK_HOME` and claims "node's `pnpm` shim runs offline" (`packages/plugins/claude/README.md:23,73`,
  `settings.ts:29-33,94-95`, `compose.ts:271`). On Node 26 there is no corepack. pnpm comes from
  wherever `which pnpm` points (here `~/Library/pnpm`, a wrapper into `.tools/`). `harnessBuildPath`
  makes that folder readable, so it should work, but this is unverified. A repo pinning another pnpm
  would make pnpm try to write `~/Library/pnpm/.tools`, which the sandbox refuses. W7 should run
  `pnpm --version` from an agent's Bash under the dev sandbox once, then drop the corepack text.
- **RN6. A stale comment:** `boot-self-test.test.ts:806` says "No /proc here". In the container
  there is a `/proc`, and the DNS line fails there because `listenersOn("127.0.0.1")` finds
  connectable ports (RN3), not because `/proc` is missing. The assertion (`ok: false`) is still
  right. The two conditional assertions (0358f3b, e2ec2fe) are honest:
  - each wall they flip is real only in the container (seccomp; the suite's bounding set);
  - the else branch still expects a failure everywhere else.
  - bf6948b only changes the test realm (a browser has one realm); it hides no app bug.
- **RN7. deploy.sh on the plain host, if the operator does nothing:**
  - `release` stops before touching anything: `check_node /usr/bin/node`, then `check_node node`,
    `find_pnpm` and `check_pnpm_pin`, each with the exact command to run.
  - The running service is untouched.
  - A dangling corepack `pnpm` link fails `command -v` with a clear message. README §"Upgrading
    to the Node 26 release" covers it.
  - One risk: upgrading Node before `release` and restarting runs the old release on Node 26,
    where its sandbox shim finds no corepack and exits 127, so sandboxed checks fail until the
    release. The README says so (step 2).

### What I verified

**By running** (Node 26.12.0, `--pool=forks --poolOptions.forks.maxForks=2`):

| Check | Result |
| --- | --- |
| engine `boot-self-test`, `self-test`, `network`, `sandbox` tests | 52 passed, 23 skipped (container-only) |
| api `purge`, `harness-user`, `isolation` tests, with `TEST_DATABASE_URL=…/polvo_api` and `POLVO_REQUIRE_TEST_DB=1` | 28 passed |
| B1 replay against the new ruleset (`polvo-review-b1`, user-defined network) | refused for 61001, 61008, 61101 on TCP real port, TCP 53, UDP real port and 127.0.0.2; root answered |
| `kill -9 -1` exit status with only foreign processes | 0 (confirms the 0e5bb10 diagnosis) |
| `BUSY_SCRIPT` and `KILL_SCRIPT` under `hidepid=invisible` (`polvo-review-m1`) | busy check: `free` with a non-dumpable daemon alive (R2); the kill sweep still killed it |
| seccomp diff against moby/profiles v0.1.0 and v0.2.4 (fetched, blob hashes checked), and moby `go.mod` at docker-v29.1.3 / v29.9.3 | as in M2 and R1 |
| AF_ALG under the shipped profile, uid 61001, Docker Desktop 29.1.3 | opened |
| pnpm 10.30.3: env versus `.npmrc` versus `pnpm-workspace.yaml` | the yaml wins (R3) |

Every throwaway container and the network were removed by exact name. No image was built and no
prune was run.

**By reading only:** the ruleset and both renderers, the self-test lines, cli/ops socket,
purge/harness-user/held-uids, slot.ts, Dockerfile, deploy.sh (`check_node`, `find_pnpm`,
`check_pnpm_pin`, `verify`), entrypoint, `.dockerignore`, READMEs, env.example, the test diffs
and the homelab report.

**Not tested here:**
- `pnpm test:isolation` and the image build, not run on this Mac; I rely on the homelab report,
  with R4's caveats.
- AF_ALG on engine 29.9.3 (the command is under R1).
- `deploy.sh release`/`verify` on a Node 26 plain host.
- Podman and rootless Docker.
- The dev-mode Claude sandbox on Node 26 (RN5).
- Walls with no test at all:
  - AF_ALG and other socket families;
  - `keyctl` refusal (verified once by hand on Docker Desktop, per the README, but no
    regression test);
  - the busy check under hidepid;
  - the delete wiring (R5).
