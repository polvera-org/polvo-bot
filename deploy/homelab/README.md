# The homelab systemd install (removed)

polvo used to have a second way to run on a Linux machine: systemd units, a `deploy.sh` that
built releases in place, and an nftables table loaded on the host. It was written but never the
recommended path, and every machine that ran it moved to the workspace container on 2026-11-21
([how](../../docs/research/workspace-container-homelab-cutover.md)). The files are gone; git
history has them.

Run polvo with the workspace container: [deploy/workspace](../workspace/README.md).

What used to live here:

| Was | Now |
| --- | --- |
| `polvo.nft` (the egress filter template) | [`deploy/workspace/polvo.nft`](../workspace/polvo.nft), rendered by the entrypoint |
| `backup.sh`, `restore.sh` | [`deploy/workspace/`](../workspace/README.md#backup-and-restore), run by `polvo backup` and `polvo restore` |
| Sandboxed checks (GitHub Auto fix) | [deploy/workspace/README.md, Sandboxed checks](../workspace/README.md#sandboxed-checks-github-auto-fix) |
| `deploy.sh`, `compose.yaml`, `systemd/`, `caddy/`, `env.example`, `postgres.env.example`, `askpass.sh` | Removed with the systemd install |
