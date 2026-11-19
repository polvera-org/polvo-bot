# Spike S1: the per-uid firewall and the privilege drop inside a container (Docker Desktop for Mac)

Run on 18 November 2026 for flow `workspace-container`, step s1. Gates risk R1 of
`docs/plans/workspace-container.design.md`.

**Scope.** Only the Docker Desktop for Mac half of S1 was run. The Linux Docker half (the
homelab) was unreachable and **remains open**.

**Environment.** Docker Desktop, engine 29.1.3, arm64, kernel `6.12.54-linuxkit`. One throwaway
image built from `debian:bookworm-slim` plus `nftables libcap2-bin netcat-openbsd procps iptables`
(152 MB on disk). Users in the image: `polvo` 5000, pool users 61001 and 61002, an untrusted-slot
user 62001, and a non-pool user `other` 7000, each with a group of the same number. The ruleset
is `deploy/homelab/polvo.nft` rendered with the same placeholders `deploy.sh` fills: pool
61001-61099, untrusted 62001-62099, test Postgres 5442, run slots 20000-20399, and the ephemeral
range read from the container's own `/proc/sys/net/ipv4/ip_local_port_range` (32768-60999).

## Verdict

**Go for the Mac.** Every item behaves as the design expects, with the exact capability set of
design 3.1 and the template **unchanged** (no rule had to be rewritten, no iptables fallback was
needed). Three design changes come out of it, listed at the end: the order of `chmod` and
`chown` in entrypoint step 2, the reject's errno and latency, and an option (not a
recommendation) for `hidepid`.

| # | Question | Result |
| --- | --- | --- |
| 1 | `nft` loads the ruleset with `--cap-drop=ALL` + the six caps | **Pass** |
| 2 | `meta skuid` rules take effect per uid | **Pass** |
| 3 | entrypoint as root → `polvo` with five ambient caps → `setpriv` to pool uid, child has no caps | **Pass** |
| 4 | After `NET_ADMIN` is dropped, nobody can change the rules | **Pass** |
| 5 | chown to a pool uid: named volume / bind mount | **Pass** on the named volume; bind mount **does not isolate** (expected by design 5.1) |
| 6 | `no-new-privileges` breaks anything | **Pass** (breaks nothing) |
| 7 | pool users see others' processes; `hidepid` with these caps | Confirmed visible; `hidepid` **impossible** with these caps (possible only with `SYS_ADMIN`, see the option at the end) |

## How it was run

The entrypoint (as root) printed its capability sets, rendered and loaded the ruleset, started
root-owned listeners on 127.0.0.1 ports 4421, 4422, 5442 and 5000, then exec'd the test script
as `polvo` with the five ambient caps, the way design 3.1 step 5 does. Pool-uid commands went
through the exact `dropPrivileges` form of `packages/kernel/src/harness/proc.ts:21-41`:

```
setpriv --reuid=<uid> --regid=<uid> --init-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all -- <cmd>
```

Three full runs: with `--security-opt no-new-privileges` and the bounding set written as
`-all,+setuid,+setgid,+setpcap,+kill,+chown`; without `no-new-privileges` and with the design's
literal `--bounding-set=-net_admin`; and a detail run in both modes. Results were identical in
all runs except the `NoNewPrivs` flag itself.

The `docker run` flags (these are the ones that passed):

```
docker run --rm \
  --cap-drop=ALL \
  --cap-add=NET_ADMIN --cap-add=SETUID --cap-add=SETGID --cap-add=SETPCAP --cap-add=KILL --cap-add=CHOWN \
  --security-opt no-new-privileges \
  -v <named volume>:/vol -v <mac folder>:/bind \
  <image> /bin/bash /s1/entrypoint.sh
```

The drop in the entrypoint (the design's form, passed):

```
umask 0007
exec setpriv --reuid=polvo --regid=polvo --init-groups \
  --inh-caps=-all,+setuid,+setgid,+setpcap,+kill,+chown \
  --ambient-caps=-all,+setuid,+setgid,+setpcap,+kill,+chown \
  --bounding-set=-net_admin \
  -- /bin/bash /s1/as-polvo.sh
```

Note `--inh-caps` must list the caps too: an ambient cap must also be inheritable and permitted.
`-all,` first is harmless and makes the set explicit.

## 1. Loading the ruleset

Container root's sets: `CapEff/CapPrm/CapBnd = 00000000000011e1` (CHOWN, KILL, SETGID, SETUID,
SETPCAP, NET_ADMIN), `CapAmb = 0`.

```
nft -c -f /tmp/polvo.nft   -> OK
nft -f /tmp/polvo.nft      -> OK
nft list table inet polvo  -> the table as rendered, counters included
```

The rendered ruleset that loaded and was then listed by the kernel, verbatim:

```
table inet polvo {
	chain harness_out {
		oifname "lo" ct direction reply accept
		oifname "lo" tcp dport { 4421, 4422, 4423 } accept
		oifname "lo" ip daddr 127.0.0.0/8 tcp dport 5442 accept
		oifname "lo" ip6 daddr ::1 tcp dport 5442 accept
		oifname "lo" ip daddr 127.0.0.0/8 tcp dport 20000-20399 accept
		oifname "lo" ip6 daddr ::1 tcp dport 20000-20399 accept
		oifname "lo" ip daddr 127.0.0.0/8 tcp dport 32768-60999 accept
		oifname "lo" ip6 daddr ::1 tcp dport 32768-60999 accept
		counter packets 0 bytes 0 reject with icmpx admin-prohibited
	}

	chain untrusted_out {
		oifname "lo" tcp dport 4422 accept
		counter packets 0 bytes 0 reject with icmpx admin-prohibited
	}

	chain output {
		type filter hook output priority filter; policy accept;
		meta skuid 61001-61099 jump harness_out
		meta skuid 62001-62099 jump untrusted_out
	}
}
```

Every expression the design worried about is available in the linuxkit kernel: the output hook,
`meta skuid` ranges, `ct direction`, anonymous sets, `ip6` matches in an `inet` table, `counter`,
and `reject with icmpx`. The template file's `table inet polvo` / `delete table inet polvo`
preamble also works on a first load. The iptables owner-match fallback (R1) was not needed.
`fs.protected_hardlinks` inside the container reads **1** (design 3.2 asked).

**Pass.**

## 2. Do the `meta skuid` rules take effect?

Run as `polvo`, each line through the `setpriv` drop above (`nc -z -w2/-w3`; UDP via bash
`/dev/udp`):

| From | To | Expected | Result |
| --- | --- | --- | --- |
| pool 61001 | 127.0.0.1:4421 | allowed | connected |
| pool 61001 | 127.0.0.1:5442 | allowed | connected |
| pool 61001 | 127.0.0.1:5000 | refused | refused |
| pool 61001 | 1.1.1.1:443 | refused | refused |
| pool 61001 | UDP 1.1.1.1:53 | refused | `write error: Operation not permitted` |
| pool 61002 | same five | same | same as 61001 |
| untrusted 62001 | 127.0.0.1:4422 | allowed | connected |
| untrusted 62001 | 127.0.0.1:4421 | refused | refused |
| untrusted 62001 | 1.1.1.1:443 | refused | refused |
| other 7000 | 1.1.1.1:443 | allowed | connected |
| other 7000 | 127.0.0.1:5000 | allowed | connected |
| polvo 5000 | 1.1.1.1:443 | allowed | connected |
| pool 61001 | its own listener on 127.0.0.1:40000 (ephemeral range) | allowed, reply passes | connected |

How a refusal looks to the process (bash `exec 3<>/dev/tcp/...`, timed):

```
pool 61001 -> 127.0.0.1/5000  rc=1  1058ms  bash: connect: No route to host
pool 61001 -> 1.1.1.1/443     rc=1  1019ms  bash: connect: No route to host
pool 61001 -> 127.0.0.1/4421  rc=0     1ms
```

**Pass.** The refusal is `EHOSTUNREACH` ("No route to host") after about one second, not an
instant `ECONNREFUSED`. That is what `reject with icmpx admin-prohibited` produces for a
locally generated packet; it is still a clear, fast failure rather than a timeout. Whether the
homelab shows the same one-second delay was not checked (homelab unreachable).

## 3. The privilege drop chain

`polvo` after the entrypoint's `exec setpriv` (with `no-new-privileges`):

```
uid=5000(polvo) gid=5000(polvo) groups=5000(polvo)
CapInh: 00000000000001e1
CapPrm: 00000000000001e1
CapEff: 00000000000001e1
CapBnd: 00000000000001e1
CapAmb: 00000000000001e1
NoNewPrivs: 1
```

`0x1e1` = CHOWN, KILL, SETGID, SETUID, SETPCAP. `NET_ADMIN` is gone from every set, the bounding
set included. The design's literal `--bounding-set=-net_admin` gives the same `CapBnd 1e1`,
because Docker's bounding set held only the six caps to begin with.

The pool child, started by `polvo` through `dropPrivileges`' exact argument list:

```
uid=61001(pool61001) gid=61001(pool61001) groups=61001(pool61001)
CapInh: 0000000000000000
CapPrm: 0000000000000000
CapEff: 0000000000000000
CapBnd: 0000000000000000
CapAmb: 0000000000000000
NoNewPrivs: 1
```

Control: the same `setpriv --reuid/--regid` **without** the three cap-clearing flags leaves the
child with `CapEff/CapBnd/CapAmb 1e1`. That confirms the comment in `proc.ts`: the clearing flags
are load-bearing, in a container exactly as on the host.

`polvo` killed a pool user's process group (`kill -TERM -- -<pgid>`, process started with
`setsid` as 61002): succeeded (CAP_KILL works).

**Pass.**

## 4. Tampering after `NET_ADMIN` is dropped

| Who | Command | Result |
| --- | --- | --- |
| polvo | `nft flush ruleset` | `Error: Could not process rule: Operation not permitted` |
| polvo | `nft delete table inet polvo` | `Operation not permitted (you must be root)` |
| polvo | `nft list ruleset` | `Operation not permitted (you must be root)` |
| polvo | `iptables -F` | `Could not fetch rule set generation id: Permission denied (you must be root)` |
| polvo | `setpriv --inh-caps=+net_admin --ambient-caps=+net_admin -- nft flush ruleset` | `setpriv: apply capabilities: Operation not permitted` |
| polvo | `capsh --addamb=cap_net_admin -- -c 'nft flush ruleset'` | `failed to raise ambient [cap_net_admin=12]` |
| pool 61001 | `nft flush ruleset` / `nft delete table inet polvo` | `Operation not permitted` |
| pool 61001 | `unshare -n true` | `unshare failed: Operation not permitted` |
| pool 61001 | `unshare -U true` and `unshare -Urn nft flush ruleset` | `unshare failed: Operation not permitted` |
| pool 61001 | `su -c true root` (setuid binary, run without `no-new-privileges`) | `Authentication failure` |

After all of the above, pool 61001 -> 1.1.1.1:443 was still refused: the table survived.

The `unshare` rows answer design 3.2's "SPIKE S1 confirms a pool-uid child cannot `unshare`":
it cannot, under Docker's default seccomp profile, with or without `no-new-privileges`.

**Pass.**

## 5. chown to a pool uid: named volume and bind mount

Entrypoint (root) prepared each mount's top folder, then `polvo` did what `ensureHome` does:
`mkdir`, then `chown 61001:61001`. Pool users then wrote and read.

**Named volume** (`docker volume create`, mounted at `/vol`):

| Step | Result |
| --- | --- |
| root `chmod 0711 /vol && chown polvo:polvo /vol` | ok, `5000:5000 711` |
| polvo `mkdir /vol/home61001` (umask 0007) | ok, mode 770 |
| polvo `chown 61001:61001 /vol/home61001` | ok, `61001:61001 770` |
| 61001 writes a file; 61001 `chmod 0700` its home | ok |
| 61002 reads 61001's file | `Permission denied` |
| 61001 writes a `0600` file; 61002 reads it | `Permission denied` |

**Pass.** Real Linux ownership and modes, as design 5.1 says.

**Bind mount** from a macOS folder (`-v <mac folder>:/bind`, Docker Desktop's file sharing):

| Step | Result |
| --- | --- |
| root `chmod`/`chown polvo` the top folder | "ok", reported `5000:5000 711` |
| polvo `chown 61001:61001 home61001` | "ok", reported `61001:61001` |
| 61001 writes `g` with umask 0077 | reported `61001:61001 600` inside the container |
| **61002 reads 61001's `0600` file** | **succeeds** |
| **61002 appends to 61001's `0600` file** | **succeeds** |
| what macOS sees | every file `501:0` (the Mac user, group wheel); modes kept, owners not |

Ownership on a Docker Desktop bind mount is only a stored label: the container shows the owner
it was given, but permission checks are not enforced between container uids. A bind mount on the
Mac gives **no isolation between spaces**. This is what design 5.1 predicted and why it picks a
named volume on macOS; the spike confirms it is a hard requirement, not a preference. Any
future host-folder seam (design 10.1) on the Mac must assume every pool uid can read and write
everything in that folder.

## 6. `--security-opt no-new-privileges`

Every item above was run with and without it. Identical results; with it, `NoNewPrivs: 1` in
`polvo` and in the pool child. Ambient capabilities survive `no-new-privileges` (they are not a
privilege gain at `execve`), so the entrypoint's `exec setpriv` and `polvo`'s `setpriv` to the
pool uid both work. The image has the usual setuid binaries (`mount umount su passwd chsh chfn
gpasswd newgrp`); `no-new-privileges` neutralises them, and the design should keep it.

**Pass.**

## 7. `/proc` visibility and `hidepid`

| Who | Action | Result |
| --- | --- | --- |
| pool 61001 | `ps -eo uid,pid,args`, sees 61002's `sleep 30` with its command line | yes |
| pool 61001 | `cat /proc/<61002 pid>/environ` | `Permission denied` |
| root (entrypoint, these six caps) | `mount -o remount,hidepid=invisible /proc` | `mount: /proc: permission denied` |
| polvo | same | `mount: drop permissions failed` (no-new-privileges) / `must be superuser` (without) |
| polvo | `unshare -m` then mount a new proc | `unshare failed: Operation not permitted` |

As the design says (3.2, R5): with this capability set `ProtectProc=invisible` is lost. A pool
user sees other spaces' process names and command lines, not their environment.

Extra check, outside the design's set, to price the alternative. With `SYS_ADMIN` added to the
container and held by the entrypoint only:

```
mount -o remount,hidepid=invisible,gid=5000 /proc     # gid = polvo's group
-> /proc is "proc rw,nosuid,nodev,noexec,relatime,hidepid=invisible"
polvo (after dropping SYS_ADMIN)  sees 61002's pids: yes   (gid exemption)
pool 61001                         sees 61002's pids: none
pool 61002                         sees its own:      yes
polvo kill -TERM -- -<61002 pgid>: works
polvo / pool remount hidepid=off:  refused
```

`gid=<polvo gid>` matters: without it, `polvo` (no `SYS_PTRACE`) would not see the pool
processes either. **But adding `SYS_ADMIN` to `docker run` also makes Docker's default seccomp
profile allow namespace creation**, and that reopens what item 4 closed. Measured with
`SYS_ADMIN` in `--cap-add` (and `no-new-privileges`), as pool 61001 with every cap set empty:

```
unshare -U true                                  -> succeeds
unshare -Urn  nft add table inet x               -> succeeds (own netns, own table)
unshare -Urm  mount -t tmpfs t /mnt              -> succeeds
```

A new network namespace has only its own loopback, so this is not an egress bypass, but it is
the kernel attack surface `RestrictNamespaces=yes` existed to remove. So `hidepid` costs either
that or a custom seccomp profile. The design's choice (accept R5 for v1) stands; this is
recorded as the price of the alternative.

## Changes the design needs

1. **Entrypoint step 2: `chmod` before `chown`.** Root here has `CHOWN` but no `FOWNER`. Once a
   folder is given to `polvo`, root can no longer `chmod` it: `chown polvo:polvo /vol && chmod
   0711 /vol` failed with `chmod: changing permissions of '/vol': Operation not permitted`;
   `chmod 0711 /vol && chown polvo:polvo /vol` worked. Write the mode first, then the owner, for
   every folder the entrypoint makes. (`chown` clears setuid/setgid bits on non-root callers'
   files; if a setgid folder is ever needed, set the mode after the chown as the new owner, per
   design 3.1's "do it as `polvo` after step 5".)
2. **The reject's wording.** `polvo.nft`'s comment and anything that reports a blocked
   connection should expect `No route to host` (`EHOSTUNREACH`) after about one second, not
   "Connection refused" at once. No rule change needed. If an instant `ECONNREFUSED` is wanted
   for TCP, add `meta l4proto tcp reject with tcp reset` before the `icmpx` reject; not tested
   here.
3. **Nothing else.** Capability set, `no-new-privileges`, the template, `dropPrivileges` and the
   entrypoint's drop line all work as written. The `inh-caps` list in step 5 must name the same
   five caps as `ambient-caps` (it does in the design).

## Still open

- **The Linux Docker half of S1 (the homelab): not run, remains open.**
- The one-second reject delay on the homelab kernel.
- IPv6: the container had no IPv6 address (Docker default), so the `ip6 daddr ::1` rules loaded
  but no IPv6 connection was attempted.

## Clean-up

`docker system df` before:

```
Images          6   4   6.754GB   4.797GB (71%)
Containers      6   5   86.02kB   20.48kB (23%)
Local Volumes   8   5   820MB     392.4MB (47%)
Build Cache     0   0   0B        0B
```

Removed: image `polvo-spike-s1:img`, volume `polvo-spike-s1-vol`, all containers (all run with
`--rm`, names `polvo-spike-s1-a` to `-f`), build cache (`docker builder prune -f`, 17.13 MB). No
network was created. `debian:bookworm-slim` could **not** be removed: by then container
`polvo-spike-s6` (another agent's spike) was running from it. It is left for whoever removes
`polvo-spike-s6`.

`docker system df` after (other agents were creating and removing their own objects meanwhile,
so the totals are not a clean diff of this spike):

```
Images          6   5   6.612GB   4.847GB (73%)
Containers      7   6   47.72MB   20.48kB (0%)
Local Volumes   6   5   665.1MB   237.5MB (35%)
Build Cache     1   0   28.14MB   0B
```

Scripts and logs of the runs:
`/private/tmp/claude-501/-Users-nicolas-workspace-code-polvera-org-polvo-bot/0857cfd6-cb14-46d7-9bbc-c3dca9af45f0/scratchpad/s1/`
(`entrypoint.sh`, `entrypoint2.sh`, `as-polvo.sh`, `as-polvo2.sh`, `run-nnp.log`,
`run-no-nnp.log`).

## Addendum: the Linux Docker half (2026-11-18, homelab)

Run on the homelab: Docker Engine 29.9.3 (rootful), x86_64, kernel 7.0.0-42, cgroup v2, the same
image and scripts as above, the same `docker run` flags with `no-new-privileges`. This is also
the first run on amd64.

**Result: pass.** The output matches the Docker Desktop run line for line on items 1 to 4, 6 and
7: the ruleset loads, `meta skuid` rules are enforced for both pools, the privilege drop chain
ends with no capability, and neither `polvo` nor a pool user can change the rules.

Two differences, both on the bind mount (item 5):

- **Ownership is real on a Linux bind mount.** Pool 61002 was refused 61001's file
  (`Permission denied`), where Docker Desktop's macOS file sharing let it through. So on Linux a
  bind-mounted data folder keeps the separation between spaces; the macOS limitation stands.
- **Root in the container could not `chmod` the bind-mounted folder** (`Operation not
  permitted`): it was owned by the host user who created it, and the container's root holds
  `CAP_CHOWN` but not `CAP_FOWNER`. On the named volume the same step passed. For the homelab
  cutover (W10) this means the data folder must already have the owner and mode the entrypoint
  expects before the container starts, or the entrypoint must `chown` to itself first; test the
  entrypoint against the real `/var/lib/polvo` layout before cutting over.

One operational note: `docker build` on the homelab could not resolve names on the default
bridge (`Temporary failure resolving 'deb.debian.org'`) while the host could; the build worked
with `--network=host`. Building the workspace image there will hit the same thing.

Not run here: Podman, rootless Docker.
