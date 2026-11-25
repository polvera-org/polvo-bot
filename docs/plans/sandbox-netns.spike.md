# Spike: sandbox slot in a user+net namespace (sandbox-netns)

Run 2026-11-23 on private-mesh.cloud (kernel 7.0.0-38, `apparmor_restrict_unprivileged_userns=1`).
Throwaway containers `spike-netns-*` from `polvo-local:b6317921d338` (+ a committed copy with
`bubblewrap iproute2` for tool tests), same caps as live (`cap_drop ALL`, add SETUID SETGID SETPCAP
KILL CHOWN NET_ADMIN), `no-new-privileges:true`, seccomp = copy of `/opt/polvo/stack/seccomp.json`
± deltas. Slot uid 62001 via `setpriv --reuid 62001 --regid 62001 --clear-groups`. Live stack untouched;
containers, image, AppArmor test profiles and scratch dir removed afterwards.

## Verdict

**Works with a seccomp-only delta; AppArmor stays `docker-default`.** Plain `unshare` (util-linux 2.38.1,
already in the image) + `iproute2` (to bring `lo` up). bubblewrap also works but needs `mount`
syscalls + a custom AppArmor profile with `mount,` — a much bigger hole. Recommend `unshare`.

## Attempt log (uid 62001, `unshare -rn`)

| seccomp | AppArmor | result |
|---|---|---|
| live (`base`) | docker-default | `unshare failed: Operation not permitted` (seccomp: `unshare` not listed; `clone` mask blocks ns flags) |
| + usernet delta | docker-default | **OK** |
| + usernet delta | unconfined | `write failed /proc/self/uid_map: Operation not permitted` (host userns restriction applies to unconfined) |
| + usernet delta | custom `polvo-workspace` (`userns,`) | OK (not needed) |
| usernet delta | docker-default, `unshare -rm` / `-rp` | `Operation not permitted` (NEWNS/NEWPID still blocked, as intended) |

bwrap 0.8.0 (`--unshare-user --unshare-net --dev-bind / /`), not setuid:

| seccomp | AppArmor | result |
|---|---|---|
| usernet delta | docker-default | `No permissions to create new namespace` (needs NEWNS) |
| + NEWNS/PID/IPC/UTS | docker-default / custom | `Failed to make / slave: Operation not permitted` (seccomp `mount` gated on CAP_SYS_ADMIN) |
| + `mount umount2 pivot_root ...` unconditional | docker-default / custom w/o `mount,` | `Failed to make / slave: Permission denied` (AppArmor mount mediation) |
| same | custom with `userns, mount, pivot_root, remount,` | OK, uid 62001, lo up |

Key finding: docker-default on this kernel does **not** block userns creation; the gate is only our seccomp.
`no-new-privileges` is no obstacle (non-setuid unshare/bwrap).

## Exact seccomp delta that worked

Appended to `deploy/workspace/seccomp.json` `syscalls` (0x2e020000 = all ns flags except NEWUSER|NEWNET;
args must be 0 under that mask). `clone3` stays ENOSYS → glibc falls back to `clone`.

```json
{ "names": ["unshare"], "action": "SCMP_ACT_ALLOW",
  "args": [{ "index": 0, "value": 771883008, "valueTwo": 0, "op": "SCMP_CMP_MASKED_EQ" }] },
{ "names": ["clone"], "action": "SCMP_ACT_ALLOW",
  "args": [{ "index": 0, "value": 771883008, "valueTwo": 0, "op": "SCMP_CMP_MASKED_EQ" }] }
```
(`value` is the mask; `valueTwo` 0 is the required masked result.) No AppArmor change, no sysctl.

## Launcher shape that worked

```sh
# as root in container → drop to slot uid → userns(root-mapped)+netns → lo up → nested userns back to 62001
setpriv --reuid 62001 --regid 62001 --clear-groups \
  unshare -rn sh -c 'ip link set lo up && exec unshare -U --map-user=62001 --map-group=62001 "$@"' _ CMD...
```
Final process: `uid=62001`, `uid_map 62001 0 1` (→ host 62001). Without the nested userns the batch runs as
"root" inside the ns (still host 62001) — the nested step keeps tools' uid checks sane for ~free.
`lo` is DOWN in a fresh netns: without `ip link set lo up`, self-connect → `ENETUNREACH`. Needs `iproute2`
in the image (3.5 MB installed) — or bwrap, which brings lo up itself.

## Inside the ns (Q2 evidence)

`/proc/self/net/dev` → `[lo]`; 0 routes; Node server on 127.0.0.1:0 + self-connect → `pong`;
connect 1.1.1.1:443 and 172.30.44.1:4420 → `ENETUNREACH`; 127.0.0.1:4422 → `ECONNREFUSED` (nothing listening).

## Egress (Q3/Q4 evidence)

Stub HTTP proxy listening on unix socket `/run/spike/proxy.sock` (0666) **outside** the ns; inside, a
6-line Node relay (127.0.0.1:4422 → socket). No bind mount needed: `unshare` keeps the mount ns, so the
socket path is visible. `curl -x http://127.0.0.1:4422 http://example.com/x` → `stub-ok GET http://example.com/x`;
direct `curl http://1.1.1.1/` → `Couldn't connect to server`.

## Overhead (per batch, avg)

`setpriv true` 1 ms vs ns launcher `true` 9 ms (+8 ms). `node -e 0`: 36 ms vs 41 ms. Relay startup
(Node) adds a process (~35 ms) — fold it into the launcher or the batch runner's own process to avoid it.

## Open questions — recommendations

1. **Mechanism:** `unshare` + `iproute2`, not bwrap. bwrap needs unconditional `mount`/`pivot_root` in
   seccomp and `mount,` in a custom AppArmor profile — the opposite of "smallest delta". Mount/pid
   isolation can be revisited for the agent's computer (Q6).
2. **Kernel gate:** neither. docker-default already allows `userns` here; unconfined is what the host
   restriction blocks. No custom profile, no host sysctl. Keep `apparmor=docker-default` explicit in compose
   so nobody switches to unconfined (that breaks it).
3. **Seccomp delta:** exactly the two rules above (NEWUSER|NEWNET only). Verified NEWNS/NEWPID still denied.
4. **Forwarder:** proxy gets a unix listener; in-ns relay is a few lines of Node (proven). Socket perms:
   group-owned by the untrusted group rather than 0666 in prod.
5. **nftables:** keep as second layer. Netfilter is per-netns: container rules never see in-ns traffic, and
   relay traffic crosses as a unix socket, not IP — so `untrusted_out` is irrelevant to in-ns batches and
   only matters if ns setup fails / for processes run without the launcher. The launcher must fail closed
   (no fallback to running outside the ns). Note: the 1.1.1.1 block above held with no nft loaded in the
   throwaway — the ns alone isolates.
6. **Agent's computer:** same launcher reusable; design for it, don't build.
7. **Test Postgres:** same pattern. Simplest: test-db exposes its unix socket dir in a shared path; since
   the mount ns is shared, checks use `host=/path/to/socketdir` with no relay. If clients need TCP, a
   second relay 127.0.0.1:5432 → socket. Assessed only, not built.

## Not tested

Real proxy (CONNECT/TLS via relay — byte pipe, should be transparent); nft rules loaded in the throwaway;
behaviour under `init: true` / long-running batches.
