# Workspace container: the homelab cutover (2026-11-21)

The homelab moved from the plain-host service (`polvo-api.service`) to the workspace container,
at commit `3a2b584`. Until this date the flow marked the cutover as done, but the host was still
running the systemd service: the API's own log said "Isolation self-test: not applicable.
POLVO_WORKSPACE is not container". "Work without asking" could therefore never turn on there.

## What runs now

| Thing | Where |
| --- | --- |
| Stack | `/opt/polvo/stack-ws`: `compose.yaml`, `compose.homelab.yaml`, `compose.local.yaml`, `seccomp.json`, `.env` |
| Settings | `/etc/polvo-ws` (root, 0600): `polvo.env`, `postgres.env`, `test-postgres.env` |
| Image | `polvo-local:<12-char commit>`, built on the box |
| Containers | `polvo-workspace`, `polvo-db`, `polvo-test-db` (names kept by `compose.local.yaml`, so `docker exec polvo-db psql` and the backup still work) |
| Data | `/var/lib/polvo`, bind-mounted in place; database volume `polvo_pgdata`, unchanged |
| Logs | `journalctl CONTAINER_TAG=polvo-workspace` |

`polvo.env` is a copy of the old file with four changes: the database host is `db:5432`,
`POLVO_CLAUDE_BIN` is empty, `POLVO_UID=994` and `POLVO_GID=980` (the owner of the data folder),
and `POLVO_HARNESS_AUTO_INSTALL=claude,cursor`. Both CLIs installed themselves into the
`polvo_harness` volume at first start (Claude Code 2.1.322, Cursor 2026.11.17).

## What was done, in order

1. No run was active. `polvo-backup --label pre-cutover` (database and data).
2. Image built on the box with `docker build --network=host` (BuildKit cannot resolve names
   there otherwise).
3. New stack and settings written beside the old ones. Nothing of the old install was edited.
4. `systemctl disable --now polvo-api`; `systemctl stop polvo-db` and `disable polvo-db`.
5. `docker compose up -d --wait --pull never --no-build`: all three healthy.
6. The Claude and Cursor plugins' `binaryPath` setting named host paths (`/usr/local/bin/...`)
   that do not exist in the container. Removed from `plugin_state`, so each plugin uses the
   installed CLI.
7. `polvo verify` inside the container: every line passed. `/health` and the public address
   answer 200.

## Not done

- Step 11 of the design (11.1): the host firewall unit `polvo-firewall` is still enabled, there
  is no `polvo.service` for the stack (the containers restart by `restart: unless-stopped`), and
  `polvo-backup` still names the old compose file (it works: same project and service names).
- No harness run was started after the cutover. Signing in to Claude or Cursor again, and
  **Check continue** / **Check tools** on the Cursor plugin page, are the owner's.
- `deploy/homelab/deploy.sh release` no longer deploys this box: a deploy is now an image build
  and `docker compose up` in `/opt/polvo/stack-ws`. W14 is where `deploy.sh` is cut down.

## Rollback (until step 11)

`cd /opt/polvo/stack-ws && docker compose down`, then `systemctl enable --now polvo-db
polvo-api`. `/etc/polvo` and `/opt/polvo/stack` are as they were. Put the two `binaryPath`
values back (`/usr/local/bin/claude`, `/usr/local/bin/cursor-agent`).

## The same night: chats reset

On the owner's word, the space's chats were reset straight in the database, because the app has
no way to delete a chat: every session, message, run, approval, review item, proposal and child
chat went; the six agents' own chats and the two automations' chats stay, empty. Agents, skills,
workspaces, automations, credentials and GitHub state were not touched. Session checkouts,
scratch folders and the `agent/*` branches of the mirrors were removed. A dump labelled
`pre-chat-reset` was taken first.
