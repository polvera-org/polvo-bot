# Review: sandbox-netns (feat/sandbox-netns)

Reviewer: Nebula. Date: 2026-11-23. Design: `docs/plans/sandbox-netns.spike.md`, `sandbox-netns.plan.mdx`.

## Verdict

**Approved**. M1 (container-wide user namespaces exposed in-namespace `CAP_NET_ADMIN`/nf_tables
to every uid) is fixed without any host AppArmor dependence (see Findings). Two minors fixed in
this review; the rest are notes.

## Focus check

| # | Item | Result |
|---|------|--------|
| 1 | seccomp mask math | Met. `0x2E020000` = all clone ns flags (0x7E020000) minus NEWUSER (0x10000000) and NEWNET (0x40000000); unshare adds NEWTIME 0x80 → `0x2E020080` (771883136). s390 arg-1 form present. `clone3` ENOSYS rule unchanged and applies to all. Live: nested `unshare -rm` / `-rp` → EPERM. |
| 1 | in-ns root trusted? | Command runs in a nested userns mapped back to the slot uid, no caps; cannot ptrace the launcher (target in parent userns, needs CAP_SYS_PTRACE there). /proc/sys read-only (Docker), no mount ns → no fresh proc. Nested userns refused (M1 fixed). |
| 2 | Fail closed | Met. Outer `unshare` failure → command never runs; `ip link set lo up` / relay listen / inner unshare failure → exit 125; registry step without unix socket → `SlotError`. No path falls back to the container network. |
| 3 | Relay | Met. Relay target is the fixed socket path only; listens on 127.0.0.1 inside the ns. Socket 0666 in `DATA/untrusted` (0711): any container uid that knows the path can connect (agent users too) — same reach as the TCP proxy they already have; every CONNECT still needs a granted token (self-test asserts 407 without one). |
| 4 | Boot self-test | Met after m1 fix. Runs the real launcher as a slot uid: lo only, self-connect, API/proxy ports, gateway:53, 1.1.1.1:443 unreachable, 407 through relay. |
| 5 | nftables | Unchanged rules (comment only); still governs non-ns paths (agent users, a slot process outside a namespace). |
| 6 | systemd install | Fails closed (`RestrictNamespaces=yes` → unshare EPERM) but was undocumented → fixed (m2). |
| 7 | Isolation regressions | None. `pnpm test:isolation` on the VPS: 9+1+2 files, 144+7+12 passed, 1 skipped, exit 0. |

## Findings

- **M1 major, fixed** — `deploy/workspace/seccomp.json` (the `unshare`/`clone` user+net rules), `scripts/seccomp-profile.mjs` `USER_NET_RULES`.
  The profile is container-wide: every uid (agent run users, slot uids, and a step's own command,
  by nesting) could make a user+net namespace and hold `CAP_NET_ADMIN`/`CAP_SYS_ADMIN` inside it.
  Verified live on the VPS (uid 62001, image `polvo-isolation:base`, product seccomp + docker-default):
  `unshare -rn unshare -rn /usr/sbin/nft add table ip t` succeeded. Not an escape by itself, but it
  reopens the in-namespace kernel surface (nf_tables, netlink, packet sockets) that has produced
  host-root CVEs (e.g. CVE-2024-1086), which the old profile closed for everyone.
  Fix (no AppArmor; works on Docker Desktop): a per-process seccomp filter, `NO_USERNS`
  (`packages/kernel/src/harness/proc.ts`), run as `python3 -I -S -c NO_USERNS bin args`: sets
  no-new-privs, adds a BPF filter answering EPERM to `unshare`/`clone` with `CLONE_NEWUSER`
  (x86_64/x32, i386, aarch64, arm; unknown arch killed), then execs. Inherited, irremovable.
  `dropPrivileges` applies it to every run-user child (harness, git, helpers, sign-in, slot
  prep); only the sandbox launcher's drop passes `allowUserNamespace`, and the launcher applies
  the same filter to the step command inside its nested userns (`sandbox/netns.ts`). The homelab
  install gains `python3` (README, `deploy.sh` preflight).
  Owner's preferred option, rejected on evidence: writing `0` to `/proc/sys/user/max_user_namespaces` inside the step's userns.
  `/proc/sys` is mounted read-only by Docker and there is no mount ns to remount it: on the VPS
  `echo 0 > /proc/sys/user/max_user_namespaces` inside `unshare -rn` as uid 62001 →
  `Read-only file system`.
  Evidence (VPS, product seccomp, uid 62001): under the filter `unshare -U`, `sh -c "unshare -rn
  unshare -rn nft add table ip t"` and raw `clone(CLONE_NEWUSER|SIGCHLD)` → EPERM; `unshare -rn
  python3 NO_USERNS sh -c "unshare -rn nft ..."` (launcher shape) → EPERM; fork/exec unaffected.
  Boot self-test: `userns-refused` now probes `unshare --user` through the drop; `sandbox-refused`
  requires `unshare --user` inside a step to be refused. Isolation suite: new tests in
  `privilege-drop.test.ts` (unshare, nested, raw clone) and `sandbox-network.test.ts` (nested
  `unshare -rn nft` in a step). Launcher now sits behind `StepRuntime`
  (`packages/engine/src/sandbox/runtime.ts`: argv, uid, workspace, network none|proxy+socket) for a
  later Sandcrab adapter; `docs/security.md` marks the seccomp userns/netns delta temporary.
  Checks (VPS, non-root, renamed project `polvo-iso-m1`): build + typecheck green; `pnpm
  test:isolation` 9+1+2 files, 146+7+12 passed, 1 skipped, exit 0; live boot self-test in the
  container: every line pass, incl. `userns-refused` and `sandbox-refused` "...cannot create a user
  namespace".
- **m1 minor, fixed** — `packages/engine/src/isolation/self-test.ts:751`. The sandbox line accepted
  `ECONNREFUSED`/`EHOSTUNREACH` for non-loopback targets; a refusal from 1.1.1.1 or the gateway
  means a packet left the namespace. Now non-127 targets must be `ENETUNREACH`. Tests added
  (`boot-self-test.test.ts`, fail-closed cases).
- **m2 minor, fixed** — `deploy/homelab/README.md` (Sandboxed checks), `deploy/homelab/systemd/polvo-api.service`.
  Documented that under the systemd install every sandbox step fails closed (unshare EPERM) and Auto
  fix checks need the workspace container.
- **n1 note** — `packages/engine/src/isolation/probes.ts:526`. Boot line `userns-refused` probes only
  the mount namespace; pid/ipc/uts/cgroup are covered by the isolation suite (dd880f5) and the
  `seccomp-profile.mjs` equality check, not at boot. Acceptable.
- **n2 note** — `netns.ts:76`. Outer `unshare` failure exits 1, indistinguishable from a failing
  check in the step result. Fail-closed, but a clearer code (125) would aid triage.
- **n3 note** — `apps/api/src/compose.ts:457`. Socket only created when `DATA/untrusted` exists at
  boot; registry steps then throw. Fine (fail-closed).
- **n4 note (pre-existing)** — `packages/engine/test/isolation/boot-self-test.test.ts:1211` fails in
  any container whose seccomp already refuses `unshare` (e.g. `node` image with Docker default);
  passes on CI runners and in the workspace container. Unrelated to this branch.

## What I verified

- VPS scratch clone `/opt/polvo/work/netns-review` at dd880f5: `node scripts/test-isolation.mjs`
  under `flock /opt/polvo/checks.lock` → exit 0 (all suites green, as `polvo` inside the container).
- Throwaway `nr-ns` (product seccomp, docker-default, cap-drop ALL, uid 62001): nested user+net ns
  OK, nft works inside, `unshare -rm`/`-rp` EPERM.
- Engine `test/isolation` unit run (uid 1000) with the m1 change: new fail-closed cases pass; only n4 fails.
