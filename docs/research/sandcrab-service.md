# Sandcrab as a root service on the server (phase 1, 2026-11-27)

Phase 1 of [the Sandcrab adoption plan](../plans/sandcrab-adoption.design.md#7-the-port-in-phases):
`sandcrab server` installed on polvo's live server as a root systemd service, with no change to
polvo. The files and the install steps are in [deploy/sandcrab](../../deploy/sandcrab/README.md).
Everything below was run on 2026-11-27 unless it says otherwise.

## Setup

| What | Value |
| --- | --- |
| Sandcrab | `main` at `6d992dc5e1d770fe35ee555310a114f87566b818` |
| Build | on the build host (bare metal, Ubuntu 26.04, glibc 2.43, Rust 1.100.0): `cargo build --release --locked -p sandcrab-cli --bin sandcrab`, then `scripts/build-crabd.sh x86_64`. 281 s for both |
| `sandcrab` | 9 198 400 bytes, SHA-256 `246cc7bc82f26a02f91e924faff96d654ff15367a4d9f04143ecf836c5e45f77`. Dynamic, needs glibc 2.39 at most; the server has 2.43 |
| `crabd` | 5 941 064 bytes, static-pie (musl), SHA-256 `1c7ee2e1ca657b00fbeebd643e62bd21423f6b499ff126ae5c4f89d824b5e290` |
| Copy | build host to the operator's machine to the server, hashes checked at each end. The build host has no credential for the server |
| Server | x86_64, 2 vCPU, 7.9 GB, no swap, no KVM, Ubuntu 26.04, Docker 29.10 (containerd image store), polvo's stack running |
| Template `polvo` | external, `polvo-isolation@sha256:f01651ff9918541ab0a937b73580df95793ac69075f58bd820407b18ffbbbee5` (the `base` stage, built on the server on 2026-11-24, 979 MB), pinned with `template pin` (`source: adopt`). 2 vCPU, 2048 MB, network `disabled` |
| Config | [server.toml](../../deploy/sandcrab/server.toml): `allow_uids = [60999]`, sandbox uids and gids `[[60997, 61255], [62000, 62063]]`, socket `0660 root:sandcrab`, one mount root `/srv/sandcrab-scratch` (rw, owned 60999), `selftest_on_start = ["polvo"]` |
| Client | the vendored SDK (`vendor/sandcrab-pilot/sandcrab-sdk-0.1.0.tgz`, SHA-256 `afabac6f…115901`) in a throwaway container from the same image: `--user 60999:60999`, group 61001 added (polvo is in every agent group in its image), `--network none`, only `/run/sandcrab-server` and `/srv/sandcrab-scratch` mounted |

The ranges are narrower than the plan's "60997 to 62063": 61256 to 61999 are no polvo user
(`deploy/workspace/Dockerfile`: `LOGIN_UID` 60997, `CHECK_UID` 60998, `POLVO_UID` 60999,
`AGENT_UIDS` 61000-61255, `UNTRUSTED_UIDS` 62000-62063), so they stay out. No host user or group
has a number in either range.

## Results

| # | Check | Result |
| --- | --- | --- |
| 1 | `sandcrab doctor --server-config` | Every `server:` line and `template:polvo` ok. Firecracker and libkrun lines warn (no KVM), as expected |
| 2 | Service start | `active (running)`; socket `srw-rw---- root sandcrab`, directory `/run/sandcrab-server` `0755 root:root`. Unix socket only: the TCP listeners and the firewall are unchanged |
| 3 | Self-test at start | `selftest_on_start` ran as 60999: `capabilities("polvo").selftest.ok = true` |
| 4 | Self-test, called as uid 60999 | **15 of 15 pass**, twice; 10.5 s and 10.7 s |
| 5 | A sandbox as a pool uid | Pass. Sandbox `user: 61001:61001` on the root service: `id` is `uid=61001(polvo-agent-61001) gid=61001 groups=61001` |
| 6 | File owners in a mount | Pass. In a folder `/srv/sandcrab-scratch/probe-pool-1` (made by the client, `60999:61001`, `2770`), what the sandbox wrote is `61001:61001` on the host; the client's file stays `60999:61001` and the sandbox reads it |
| 7 | Users refused | `1000:1000`, `61001:1000`, `0:0`, `61256:61256`: each `POLICY_UNENFORCEABLE`. Accepted: `62000:62000`, `60997:60997` |
| 8 | Inside the sandbox | `ls /srv/sandcrab-scratch` shows only the mounted folder; `/var/lib/polvo` and `/run/sandcrab-server` do not exist. `nproc` 2, `memory.max` 2147483648, `cpu.max` `200000 100000`: the template's resources apply |
| 9 | Server restart with a live sandbox | Below |
| 10 | Clean-up | No `sandcrab-*` or probe container left; the probe folder removed. polvo's three containers kept their uptime |

Self-test lines (both runs): `caps-empty`, `no-new-privs`, `userns-refused`, `net-loopback-only`,
`net-external-refused`, `dns-refused`, `gateway-refused`, `metadata-refused`,
`forward-reaches-target`, `forward-only-declared`, `forward-fails-closed`, `fs-outside-mounts`,
`other-sandbox-unreachable`, `exec-env-exact`, `tree-kill`: all `pass`.

### What a restart does

A client (in the container above) held one sandbox with `sleep 600` running in it, then the
server got `systemctl restart`:

| Time | Event |
| --- | --- |
| 0 | `systemctl restart`; the client gets `shutdown {graceMs: 5000}` (the journal's "Stopping" is 17 ms after the command) |
| +10 ms | the `sleep` ends: `signal SIGTERM, cancelled: true, treeClean: true` |
| +1.5 s | `disconnect`; the old server logs `stopped` |
| +1.6 s | the new server listens; the SDK's `connect` comes 111 ms after the `disconnect`, through the directory mount |
| after | the old sandbox id answers `SANDBOX_NOT_FOUND`; `listSandboxes()` is empty; a new sandbox runs |

So a restart ends every run, as Sandcrab documents. The client process survives and reconnects
on its own.

## Numbers

Measured with the server shared with polvo's stack. **The server's disk was saturated by
something else for the whole session**: the root file system is mounted with `discard`, and a
kernel worker was in an ext4 online discard (`ext4_discard_work`) from 10:49 on, after the day's
disk clean-up freed space. I/O pressure stayed at 75 to 89 % (`/proc/pressure/io`, `some avg300`),
with no throughput. The create times below are therefore not the service's cost; a plain
`docker run --rm --network none --entrypoint true` of the same image took 2.4 to 3.5 s in the
same minutes.

| What | Value |
| --- | --- |
| Create + first exec (`true`), as 61001, 8 sequential, two rounds | 1.7, 1.9, 1.7, 1.8, 1.9, 4.8, 5.5, 5.0 s; then 4.5, 4.1, 3.9, 4.5, 5.0, 4.6, 3.8, 2.5 s |
| Warm exec (`true`), 50 sequential, two rounds | p50 7.4 ms, p95 11.8 ms; then p50 18.4 ms, p95 31.0 ms |
| Destroy | 2.0 to 2.5 s |
| Self-test `polvo` | 10.5 to 10.7 s (Sandcrab measured 1.1 to 1.4 s for `base` on an idle disk) |
| Service idle, after a minute | RSS 11 MB (VmHWM 11 MB), cgroup memory 1.8 MB, 3 threads; CPU 28 ms over 60 s |
| `systemctl restart` | 1.6 s from the command to the new socket |

Sandcrab's own numbers for the same size of server, on an unloaded disk, are 0.42 to 0.45 s per
create and 9 ms per warm exec (its `docs/reviews/sdk-milestone-live-linux.md`). The warm execs
here match; the creates should be measured again once the discard has finished.

## Not verified

- **The self-test from inside polvo's container.** The plan asks for it "called as polvo's uid
  from inside polvo's container". The socket is not in that container, and adding it is a change
  to polvo's compose file, which was not approved for this phase. The self-test ran as uid 60999
  from a throwaway container of polvo's own image instead, with the same uid, gid and image. The
  in-container form needs, in polvo's compose service: the bind `/run/sandcrab-server:/run/sandcrab-server`,
  and later the data folders at the same path (no extra group: see the socket's group below). It belongs to phase 2 or to the mode switch.
- **Create times on a quiet disk** (above).
- **polvo's data folders as mount roots.** They do not exist until phase 2; they are listed,
  commented, in `server.toml` and `polvo.conf`.
- **A forward to a real polvo proxy, and a real harness in a sandbox** (phase 3).
- **A sandbox killed by Docker for memory.**
- **Whether a rebuild or prune of `polvo-isolation:base` on the server breaks spawns.** The
  template names the image by digest, so a rebuild of the tag does not change what runs; but a
  `docker image rm` or prune of the old image would, and nothing protects it.

## For the adapter (phases 3 and 4)

What the live service showed that the launcher adapter must handle:

- **Sandbox user.** Send `user: {uid, gid}` with the space's run uid and the same number as gid.
  The sandbox gets that one group and no supplementary group, which matches the local launcher's
  `--clear-groups`. The image's `/etc/passwd` names the pool users, so `id` and tools that look up
  the user work.
- **umask.** A process in the sandbox runs with umask `022`: a new file is `0644`, a new folder
  `0755`, so polvo (in the agent's group) can read but not write them. polvo's entrypoint sets
  `umask 0007` and the local launcher's children inherit it. The adapter must set it in the argv
  (a `sh -c 'umask 0007; exec "$@"'` wrapper) or Sandcrab needs a umask option; otherwise file
  modes differ between the two launch paths.
- **setgid folders work.** A folder made by polvo with group 61001 and mode `2770` passes its
  group to what the sandbox creates in it.
- **HOME and cwd.** Nothing sets `HOME`: pass it in the env. The template's `workdir`
  `/workspace` does not exist in the image, so Docker creates it `0755 root:root`, not writable
  by the sandbox user: set `cwd` to a mount.
- **Mounts.** A mount must be below a mount root and is seen at the same absolute path; nothing
  else of the host's folders is visible. Phase 1 has only `/srv/sandcrab-scratch`.
- **Resources.** The template's 2 vCPU and 2048 MB apply to every sandbox that asks for none
  (seen in the sandbox's cgroup). With 7.9 GB on the server, two runs at that size take most of
  what is left beside polvo (decision Q8).
- **Labels and recovery.** `destroyByLabel` and `listSandboxes` work as uid 60999. After a
  restart the list is empty and old ids answer `SANDBOX_NOT_FOUND`.
- **Self-test duration.** 10 s on this server while its disk is busy; the adapter should not run
  it on a hot path. `selftest_on_start` already proves the template at each start;
  `capabilities("polvo").selftest` reports it.
- **The socket's group is polvo's own gid.** The first install used a `sandcrab` system group, as
  Sandcrab documents; polvo's container would then need that group's number, which differs per
  host, in `group_add`. The owner chose `socket_group = "60999"` instead (2026-11-27): polvo's gid
  is already the container's main group, so no extra group exists and the uid check is unchanged.
  After the change the self-test passed 15 of 15 from a client with no added socket group.

## Phase 2: the same path (2026-11-27)

The files: [compose.sandcrab.yaml](../../deploy/workspace/compose.sandcrab.yaml) for polvo's
stack, the move and the way back in
[deploy/workspace/README.md](../../deploy/workspace/README.md#same-path-for-sandcrab), and the
phase 2 form of [server.toml](../../deploy/sandcrab/server.toml) and
[polvo.conf](../../deploy/sandcrab/polvo.conf). Why an overlay, not a change to `compose.yaml`:
an install without Sandcrab (a Mac, Podman, a second stack on the same host) keeps its volumes,
and the switch is one line of `.env` (`COMPOSE_FILE`) that a plain `docker compose`, `bin/polvo`
and `install.sh` all read. The paths are fixed in the file, not settings: another host path would
break the rule the layout exists for.

Tried on the check host (bare metal, Ubuntu 26.04, Docker 29.10, Compose 5.8), not on the live
server: a throwaway stack (own project, ports, subnet and volumes) from the product image built at
`4a572fb8`, run through `bin/polvo` as an install would, on SQLite. Everything it made was removed
afterwards.

| # | Check | Result |
| --- | --- | --- |
| 1 | `docker compose config` with the overlay | The service's two volumes are replaced by the binds (Compose merges by target); the unused external volumes drop out of the project, so a missing old volume does not block a start. `POLVO_ISOLATION` is `users` unset, `sandcrab` from the environment |
| 2 | Healthy on named volumes, with test data written | Files of uids 60999, 61001, 61002 and 62001; a setgid `2770` folder; a hard link across `repos/` and `checkouts/`; a symlink; a 64 MB sparse file; a `user.` xattr and a POSIX ACL; a file in the harness volume |
| 3 | `polvo backup` on volumes | ok; `data_volume=sptest_data` |
| 4 | `cp -a` of both volume folders after `polvo stop` | A `find -printf '%U %G %m %n %y %s %T@ %p'` listing of each volume and its copy: identical (38 and 3 entries). xattrs and the ACL identical; the hard link one inode with 2 links; the sparse file still 0 blocks; `polvo.db` the same sha256. After a clean stop `db/` held `polvo.db` and its lock, no `-wal` file |
| 5 | Healthy on the binds | `bind /var/lib/polvo`, `bind /opt/polvo-harness`, `bind /run/sandcrab-server` (read-only), no volume. `polvo doctor`: the folders, health ok, isolation self-test passed. Owners and modes inside the container as on the host |
| 6 | `/run/sandcrab-server` under the `/run` tmpfs | Mounted after `/run` and beside `/run/polvo-tmp`; read-only (`touch` gives "Read-only file system") |
| 7 | A socket in that folder (a stand-in server, `0660 root:60999`) | polvo's uid connects from the container. After the stand-in is stopped, its socket removed and a new one made in the same folder, the same container connects to the new one: a server restart is survived |
| 8 | `polvo backup` on the binds | ok; `data_volume=/var/lib/polvo`, numeric owners in the archive |
| 9 | A missing folder | `polvo start` refuses with the folder's name; a plain `docker compose up` fails with "bind source path does not exist". No empty folder is made |
| 10 | `/run/sandcrab-server` missing at a container start (as after a reboot, before the server) | A plain `docker start` made it (`root 0755`) and started |
| 11 | Back to the volumes as they were | Healthy; the data as at the move |
| 12 | Folders copied back into a new volume (`cp -a /var/lib/polvo/. <volume>/`) | Listing and xattrs identical, top folder included; healthy on it |
| 13 | systemd `ReadWritePaths=` naming a missing path | The unit fails with `226/NAMESPACE`: install the phase 2 drop-in only once the folders exist |

### Not verified

- **`polvo restore` of a SQLite backup.** It failed on the binds, and the same way on volumes, so
  it is not the layout: restore.sh stages the database copy in `/var/lib/polvo/tmp/` and then
  runs `polvo db-restore` in a one-off container, whose entrypoint removes `/var/lib/polvo/tmp`
  at start ("An earlier image kept it in the data volume"). db-restore then finds no
  `manifest.json` and stops; the database and data are left as they were. Until that is fixed,
  the way back from a failed move is the untouched volumes, not a restore.
- The move on the live server, and its length for about 5 GB: the check host's data was a few
  MB, so its copy time says nothing.
- A host reboot with the overlay and the Sandcrab server (the order Docker, server, polvo).
- The Sandcrab server with the phase 2 roots: whether it starts with a root missing, and the
  self-test with them.
- Postgres installs with the overlay (only SQLite was run), and `install.sh` on a same-path
  install. `install.sh` does not ship `compose.sandcrab.yaml` yet: that needs its file list, the
  release files and the installer's tests changed together.
