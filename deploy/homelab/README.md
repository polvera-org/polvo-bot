# polvo-bot on a home machine

How to run polvo-bot v1 on one Linux PC at home, reachable from your phone and laptop over
Tailscale with HTTPS. HTTPS comes either from `tailscale serve` (section 8) or from a reverse
proxy you already run, such as Caddy (section 8b). Nothing here uses a cloud.

**Not the recommended way to run polvo.** Use the workspace container instead
([deploy/workspace](../workspace/README.md): `install.sh`, SQLite by default). This systemd setup
is kept until it is removed, and runs on Postgres only (`DATABASE_URL` in `polvo.env`). Its
`backup.sh` and `restore.sh` stay: their `--volume` mode is what `polvo backup` and
`polvo restore` of a workspace install run.

**Status: written, never run.** Every file in this folder was written and checked by reading,
with `bash -n` and `shellcheck` on the scripts and `docker compose config` on the compose file.
None of it has run on a Linux machine yet: the systemd units, the nftables table, the user
setup and the privilege drop are unproven until you do it. Section 17 lists what to watch on the
first run; `sudo ./deploy.sh verify` checks the isolation once it is up.

Placeholders used below. Replace them with your own values, never commit them:

| Placeholder | Meaning |
| --- | --- |
| `<admin>` | Your own login user on the machine, a member of `sudo` |
| `<machine>` | The machine's name in your tailnet |
| `<tailnet>` | Your tailnet's DNS name, so the app is at `https://<machine>.<tailnet>.ts.net` |
| `<domain>` | Behind your own proxy (8b): the app's name; pages are at `pages.<domain>` |
| `<git-ref>` | The tag, branch or commit to deploy |
| `<repo-url>` | Where you clone polvo-bot from |

## 1. What runs where

```
phone / laptop ── HTTPS on the tailnet ──▶ tailscale serve (section 8)
                                            :443  → 127.0.0.1:4420   app and API
                                            :8443 → 127.0.0.1:4430   published pages
                                       or ▶ your Caddy (section 8b)
                                            <domain>       → 127.0.0.1:4420
                                            pages.<domain> → 127.0.0.1:4430
polvo-api.service   one Node 26 process, user `polvo`
  127.0.0.1:4420 app + API     127.0.0.1:4430 pages
  127.0.0.1:4421 MCP tool proxy   127.0.0.1:4422 egress proxy   127.0.0.1:4423 model proxy
  └─ harness children (claude, cursor-agent), one per run slot (POLVO_MAX_RUNS),
     as the space's pool user polvo-agent-NN, through /usr/bin/setpriv;
     each slot's own test servers on 127.0.0.1:20000+100×slot (100 ports)
  └─ sandboxed checks (GitHub Auto fix) as a slot user polvo-untrusted-NN
polvo-db.service    Postgres 17 + pgvector in Docker, 127.0.0.1:POLVO_PG_PORT (default 5432)
polvo-test-db       optional throwaway Postgres for the runs' test databases, data in memory,
  (container)       127.0.0.1:POLVO_TEST_PG_PORT (default 5442); started by install, kept up by
                    Docker's restart policy
polvo-firewall.service   nftables: pool users may only reach 4421, 4422, 4423, the test
                         Postgres, the run slots' ports and the ephemeral port range, on loopback
                         addresses; slot users only 4422
polvo-backup.timer  nightly dump + data archive into /var/backups/polvo
```

Nothing listens on the LAN or the tailnet except `tailscaled` or your proxy (and your SSH server).

**What goes where**

| Path | Owner, mode | What |
| --- | --- | --- |
| `/opt/polvo/releases/<sha12>/` | `<admin>`, read-only to others | Built code, one folder per release |
| `/opt/polvo/current` | root | Symlink to the active release; the units run from here |
| `/opt/polvo/stack/compose.yaml` | root | Postgres, and the test Postgres (`test-db`) |
| `/opt/polvo/stack/.env` | root:root 0600 | `POLVO_PG_PORT`, and with a test Postgres `POLVO_TEST_PG_PORT` and `POLVO_TEST_PG_PASSWORD`, rendered by `install` from `polvo.env`. Root-only because it holds that password; every compose command here runs as root |
| `/etc/polvo/polvo.env` | root:polvo 0640 | App configuration and secrets (`env.example`). The agent's computer switch `POLVO_COMPUTER=on` goes here, never in the compose `.env` |
| `/etc/polvo/postgres.env` | root:root 0600 | Postgres password (`postgres.env.example`) |
| `/etc/polvo/polvo.nft` | root 0644 | Egress filter, rendered from `polvo.nft` |
| `/var/lib/polvo/` | polvo:polvo 0711 | Data directory (`POLVO_DATA_DIR`) |
| `/var/backups/polvo/` | root:root 0700 | Backups |
| Docker volume `polvo_pgdata` | Docker | The database files |

Inside the data directory (architecture 14.3). The install creates the top-level folders; the
app creates everything per space:

```
/var/lib/polvo/                          polvo:polvo 0711
  repos/<space>/<workspace>.git          polvo:<space group> 0750   mirrors
  checkouts/<space>/<session>/           polvo:<space group> 2770   agent working folders
  scratch/<space>/<session>/             polvo:<space group> 2770
  memory/<space>/<agent>/                polvo:<space group> 2770   agent memory (its .git is polvo-only)
  agent-home/<space>/                    <pool user> 0700           harness HOME, conversation stores
  harness-state/                         polvo:polvo 0711           run users pass through, never list
    <space>/                             polvo:<space group> 2750   what harnesses keep across runs (Cursor's chats)
  runs/<run>/                            polvo:<space group> 0750   per-run files, removed at run end
  untrusted/                             polvo:polvo 0711
    <run>/                               polvo:<space group> 0710   an untrusted run's HOME parent
      home/                              polvo:<space group> 2770   its HOME, removed at run end
    bin/                                 polvo 0755                 the `pnpm` shim for slots (engine)
    slot-<uid>/                          polvo:polvo 0711           one per sandbox slot (install)
      home/  work/                       <slot user> 0700           HOME and the copy checks run in
  pages/                                 polvo 0700                 published pages
  policy/                                polvo 0700                 permission rules
```

polvo's own temp files (git's SSH key and askpass for a fetch or push, the harness probes'
throwaway HOMEs) go to `/run/polvo`: systemd makes it for `polvo-api.service`
(`RuntimeDirectory=polvo`, 0700, tmpfs, `TMPDIR=/run/polvo`) and removes it when the unit stops.
It is never in the data folder, so never in a backup. An older install kept it in
`/var/lib/polvo/tmp`; `install` removes that folder, `polvo-backup` skips it, and `verify` fails
while it exists.

**Users.** `polvo` runs the app and owns the data. `polvo-agent-01` to `-08` are the pool of
harness users: one per space, each with its own group of the same number, no password, no login
shell. `polvo` is a member of all their groups (to read what agents write), they are members of
nothing. A space takes a free pool user when it is created; a ninth space is refused until the
pool grows. Why per space and not one for all: so a run in one space cannot read another space's
checkouts or conversations (architecture 14.2, decision 4).

## 2. Prerequisites

A fresh Ubuntu 24.04 or Debian 12 machine with systemd, on your tailnet, with your `<admin>`
user able to `sudo`. Other systemd distributions should work with their own package commands;
only these two were considered.

```sh
# Base tools. util-linux gives /usr/bin/setpriv (the privilege drop); python3 starts every run-user
# child unable to create a user namespace; nftables the egress filter.
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssl rsync nftables util-linux python3
git --version                        # 2.38 or newer: polvo-api does not start with an older git
                                     # (merging children uses git merge-tree --write-tree)

# Node 26 from NodeSource, so it lands in /usr/bin/node where the unit expects it.
# (A per-user Node from nvm is invisible to the service.) Read the script before piping it.
curl -fsSL https://deb.nodesource.com/setup_26.x -o /tmp/nodesource_setup.sh
sudo bash /tmp/nodesource_setup.sh
sudo apt-get install -y nodejs
node --version                       # v26.x

# pnpm, once, as root, at the exact version the repo pins (package.json, "packageManager").
# Node 26 ships no corepack, and nothing downloads pnpm for you: this one global pnpm builds
# releases and runs the sandboxed checks of every slot user, who can run it but not change it.
# With NodeSource's Node it lands in /usr/bin/pnpm. `deploy.sh release` stops when the installed
# pnpm is not the version the release pins, and prints this command with the right version.
sudo npm install -g pnpm@10.30.3     # the "packageManager" version in the repo's package.json
pnpm --version                       # 10.30.3

# Docker Engine with the compose plugin, for Postgres only. Docker's own apt repository:
# https://docs.docker.com/engine/install/ (Ubuntu or Debian page). Then:
docker compose version               # v2.x
# Do not add <admin> or polvo to the docker group: it is root-equivalent. The scripts use sudo.

# Tailscale, joined to your tailnet (skip if the machine is already on it).
curl -fsSL https://tailscale.com/install.sh -o /tmp/tailscale-install.sh
sudo sh /tmp/tailscale-install.sh
sudo tailscale up

# Claude Code, installed system-wide so every pool user can run the same binary.
# npm's global prefix with NodeSource is /usr, so this gives /usr/bin/claude; other setups put it
# in /usr/local/bin/claude. Either works: set POLVO_CLAUDE_BIN in polvo.env to what
# `command -v claude` prints. NOT a per-user install (~/.local/bin/claude, or a /usr/local/bin
# symlink into a HOME): the service runs with ProtectHome=yes and cannot see /home or /root.
# `deploy.sh install` resolves the path and refuses one under a HOME.
# Prefer the version packages/plugins/claude/README.md was checked against.
sudo npm install -g @anthropic-ai/claude-code
command -v claude && readlink -f "$(command -v claude)" && claude --version

# The kernel setting packages/workspaces relies on (default 1 on Ubuntu and Debian; check it).
sysctl fs.protected_hardlinks        # must print 1
```

**Signing Claude Code in: there is no login on the server.** No service or pool user ever runs
`claude login`, and no credential file sits in any HOME. You create a long-lived token once, on
any machine where you can open a browser (your laptop is fine), and paste it into the app in
step 9:

```sh
claude setup-token                   # prints a token; treat it like a password
```

The app stores it encrypted (`CREDENTIALS_MASTER_KEY`) and hands it to each run as
`CLAUDE_CODE_OAUTH_TOKEN`. One token serves every space (architecture 14.4, decision 5).

**Cursor CLI (optional, off by default).** The Cursor plugin is off until you enable it in the
app, and it signs in with an API key pasted the same way. Its installer puts the binary in the
installing user's HOME, which pool users cannot reach; a system-wide install path is not worked
out here. Skip Cursor on the first deploy.

## 3. Get the code

```sh
# As <admin>, anywhere in your home:
git clone <repo-url> ~/src/polvo-bot
cd ~/src/polvo-bot
```

The scripts run from this clone. Releases are exported from it with `git archive` into
`/opt/polvo/releases/`, so your clone's uncommitted changes never reach the server.

## 4. Configuration and secrets

```sh
sudo install -d -o root -g root -m 0755 /etc/polvo

# Postgres password. Generate it, then put it in both files below.
openssl rand -hex 24
sudo install -o root -g root -m 0600 deploy/homelab/postgres.env.example /etc/polvo/postgres.env
sudoedit /etc/polvo/postgres.env     # POSTGRES_PASSWORD=<the value>

# App configuration. Group polvo does not exist yet; install fixes the group in step 5.
sudo install -o root -g root -m 0640 deploy/homelab/env.example /etc/polvo/polvo.env
sudoedit /etc/polvo/polvo.env
```

In `polvo.env`, fill in (each line in `env.example` says what it is):

- `DATABASE_URL`: the Postgres password in place of `<POSTGRES_PASSWORD>`.
- `POLVO_PG_PORT`: 5432 unless something already listens there (`sudo ss -tlnp | grep 543`);
  then a free port, and the same port in `DATABASE_URL`. `install` checks both.
- `POLVO_PUBLIC_URL` and `POLVO_PAGES_URL`: with `tailscale serve`, your
  `<machine>.<tailnet>.ts.net` name (`tailscale status --self` shows it) and the same name on
  `:8443`; behind Caddy, `https://<domain>` and `https://pages.<domain>` (section 8b).
- `BETTER_AUTH_SECRET`: `openssl rand -hex 32`.
- `CREDENTIALS_MASTER_KEY`: `openssl rand -hex 32`.
- `POLVO_SETUP_TOKEN`: `openssl rand -hex 16`.
- `POLVO_CLAUDE_BIN`: what `command -v claude` prints (section 2).
- The test Postgres (optional; leave all three empty or commented to turn it off):
  `POLVO_TEST_PG_PORT` (default 5442; not `POLVO_PG_PORT`, not in the run slots' range, not in
  the ephemeral range), `POLVO_TEST_PG_PASSWORD` (`openssl rand -hex 24`: at least 16 letters or
  digits, since it also goes in the URL) and `POLVO_TEST_PG_URL`
  (`postgres://postgres:<POLVO_TEST_PG_PASSWORD>@127.0.0.1:<POLVO_TEST_PG_PORT>/postgres`).
  `install` checks all three. Each run then gets its own empty database as
  `POLVO_TEST_DATABASE_URL` (docs/orchestration.md).
- `POLVO_MAX_RUNS`: harness processes at once. `env.example` starts at 6 (five children plus the
  slot kept for you and the lead; the code default is 4). Each slot owns 100 ports from 20000,
  and the firewall opens exactly that range, so rerun `install` after changing it.
- Leave `POLVO_ISOLATION=users`, `POLVO_AGENT_POOL=61001-61008`, `POLVO_UNTRUSTED_POOL=62001-62004`
  and `POLVO_DATA_DIR=/var/lib/polvo` unless you have a reason. Never set `POLVO_GITHUB_API_BASE`
  or `POLVO_GITHUB_GIT_BASE` (test values; `install` refuses loopback ones).

**Copy `/etc/polvo/polvo.env` somewhere safe off the machine now** (a password manager). Without
`CREDENTIALS_MASTER_KEY`, a backup restores everything except the saved secrets, and you would
paste every token again. Without `BETTER_AUTH_SECRET`, everyone is signed out.

## 5. System setup

```sh
cd ~/src/polvo-bot
sudo deploy/homelab/deploy.sh install
```

It prints what it will make sure of and asks once. Then, creating only what is missing:

- the `polvo` user and group, and the pool users `polvo-agent-01..08` (uids and gids 61001 to
  61008), with `polvo` added to each pool group;
- the sandbox slot users `polvo-untrusted-01..04` (62001 to 62004, from `POLVO_UNTRUSTED_POOL`),
  in no group of `polvo`'s and with `polvo` in none of theirs;
- the directories in section 1 with their owners and modes (top level only, never recursive),
  plus `untrusted/slot-<uid>/` (0711) above each slot's HOME and work folder, and
  `untrusted/bin/` (0755) for the engine's `pnpm` shim;
- `/etc/polvo/polvo.nft` for those uid ranges, the test Postgres port, the run slots' ports
  (20000 to 20000 + 100 × `POLVO_MAX_RUNS` - 1) and the ephemeral port range read from
  `/proc/sys/net/ipv4/ip_local_port_range`, checked with `nft -c` before it is written (a
  placeholder left unreplaced stops it);
- the units in `/etc/systemd/system/`, `/usr/local/sbin/polvo-backup` and `polvo-restore`,
  `/opt/polvo/stack/compose.yaml` and the root-only `/opt/polvo/stack/.env` (the Postgres port,
  and the test Postgres's port and password);
- the Docker volume `polvo_pgdata`;
- then it enables and starts `polvo-firewall`, `polvo-db` (pulls the Postgres image and waits
  until it is healthy) and `polvo-backup.timer`, starts the test Postgres `polvo-test-db` when
  `POLVO_TEST_PG_URL` is set (recreated when its port or password changed; its data is in memory
  anyway), and enables `polvo-api` without starting it.

Before changing anything it checks `polvo.env`: the pool ranges, that `DATABASE_URL` uses
`POLVO_PG_PORT` and that no other program holds that port, that `POLVO_CLAUDE_BIN` is an
executable the service can see, and that no fake-GitHub base is set. For this round's settings:
`POLVO_MAX_RUNS` is 1 to 64; the three test Postgres variables agree with each other, the port is
not `POLVO_PG_PORT`, not in the run slots' range and not taken by another program; and the
ephemeral range overlaps none of 4420-4430, the Postgres ports or the run slots. It never changes
that sysctl: it is host-wide.

A file that already exists but differs is shown as a diff and replaced only if you say yes.
Rerunning `install` is safe and is how unit or firewall changes from a new release are applied.

The same, by hand, if you want to see each command (what `install` runs for one pool user):

```sh
sudo useradd --system --user-group --home-dir /var/lib/polvo --no-create-home \
  --shell /usr/sbin/nologin --comment "polvo-bot service" polvo
sudo groupadd --gid 61001 polvo-agent-01
sudo useradd --uid 61001 --gid 61001 --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin --comment "polvo harness user" polvo-agent-01
sudo usermod -aG polvo-agent-01 polvo
sudo install -d -o polvo -g polvo -m 0711 /var/lib/polvo /var/lib/polvo/{repos,checkouts,scratch,memory,agent-home,harness-state,runs}
sudo install -d -o polvo -g polvo -m 0700 /var/lib/polvo/{pages,policy}
sudo install -d -o root -g root -m 0700 /var/backups/polvo
sudo chown root:polvo /etc/polvo/polvo.env && sudo chmod 0640 /etc/polvo/polvo.env
```

**How agents are kept apart (architecture 7.4).** Three walls, all set up by `install`:

1. *No credentials.* Each harness starts with an environment built from nothing: no git
   credential, no database URL, no master key. This is in the app, not in these files.
2. *A separate OS user per space.* `polvo-api.service` holds `CAP_SETUID`, `CAP_SETGID`,
   `CAP_SETPCAP`, `CAP_KILL` and `CAP_CHOWN` and nothing else, and starts every harness with
   `setpriv --reuid=<uid> --regid=<gid> --clear-groups --inh-caps=-all --ambient-caps=-all
   --bounding-set=-all --no-new-privs`, so the child holds no capability and, with `NoNewPrivileges`, can never
   gain one. The unit file explains each capability.
3. *Filtered egress.* `polvo.nft` rejects every packet from the pool uids except, on loopback:
   - TCP to ports 4421 (tool proxy), 4422 (egress proxy) and 4423 (model proxy, which adds the
     Claude token host-side);
   - TCP to the test Postgres port (only when `POLVO_TEST_PG_URL` is set), the run slots' ports
     and the ephemeral port range. The slots' ports are where a run's own test servers listen
     (`POLVO_PORT_BASE`); the ephemeral range is for a test server bound to port 0;
   - every one of the above only to `127.0.0.1` or `::1`: not to the rest of `127.0.0.0/8` (in
     the workspace container, Docker's DNS resolver listens on `127.0.0.11`), and not to the
     host's own LAN or tailnet address;
   - reply packets (`ct direction reply`) of a connection someone else opened, so a pool user's
     own test server can answer its own client.

   The egress proxy then allows only the model's hosts, plus `POLVO_EGRESS_ALLOW`, or any public
   host when a workspace has network on. Slot uids get 4422 only. `polvo-api` refuses to start if
   the table is not loaded. The slot and ephemeral rules also let one space's agents reach other
   loopback listeners in those ranges; the list is in `docs/security.md`, "Orchestration: accepted
   risks", and `verify` shows what is exposed.

**There is no sudoers file, on purpose.** The engine drops privileges with `setpriv` and the
capabilities above (`packages/kernel/src/harness/proc.ts`, `packages/workspaces/src/proc.ts`).
Nothing runs `sudo`, and `NoNewPrivileges=yes` would make sudo fail inside the service anyway.
Architecture risk 3 describes a sudo-based launcher as the alternative if `CAP_SETUID` in the
app process ever becomes unacceptable; it is not built.

## 6. Build and first start

```sh
cd ~/src/polvo-bot
deploy/homelab/deploy.sh release <git-ref>
```

As `<admin>`, not root: it refuses to run as root, because building runs package scripts. It:

1. exports `<git-ref>` to `/opt/polvo/releases/<sha12>/`, runs `pnpm install --frozen-lockfile`
   and `pnpm build` with the global pnpm, which must be the version the release pins (it
   stops otherwise and prints the `npm install -g` command; needs internet; takes a few minutes);
2. dumps the database (`polvo-backup --db-only --label pre-<sha12>`);
3. points `/opt/polvo/current` at the new folder (sudo);
4. restarts `polvo-api` (sudo). The unit runs `polvo migrate` first, then
   `node apps/api/dist/main.js`. A failed migration leaves the unit stopped with the error in
   the journal; nothing half-migrated serves requests;
5. waits up to five minutes for `http://127.0.0.1:4420/health` to answer 200.

```sh
deploy/homelab/deploy.sh status
curl -s http://127.0.0.1:4420/health  # {"status":"ok",...}
```

### Running it unattended

Everything that asks goes through one yes/no question, and `--yes` answers it. Nothing else
waits for input: pnpm runs with `CI=true` and `git fetch`
fails instead of asking for credentials. Over SSH with no terminal:

```sh
# install runs as root; sudo -S reads the password from stdin.
ssh <admin>@<machine> 'cd ~/src/polvo-bot && sudo -S deploy/homelab/deploy.sh install --yes' <<<"$PW"

# release runs as <admin> and calls sudo itself (symlink, backup, restart). Without a terminal,
# sudo uses the askpass helper in this folder; release checks sudo works before it builds.
ssh <admin>@<machine> 'read -r POLVO_SUDO_PW; export POLVO_SUDO_PW;
  cd ~/src/polvo-bot && SUDO_ASKPASS=$PWD/deploy/homelab/askpass.sh deploy/homelab/deploy.sh release <git-ref> --yes' <<<"$PW"
```

`askpass.sh` holds no password: it prints `POLVO_SUDO_PW` from its caller's environment, which
only `<admin>` and root can read. `polvo-restore` has no `--yes` on purpose; run it with `ssh -t`.

## 7. Check the isolation

```sh
sudo deploy/homelab/deploy.sh verify
```

Read-only, apart from one probe folder under `untrusted/` that it removes again. It checks that the firewall table is loaded; that `polvo` can start a child as
`polvo-agent-01` the way the app does and the child ends with uid 61001 and every capability
set at 0 (the check architecture 14.2 asks for); that the pool user cannot reach the internet,
the API port or Postgres (on `POLVO_PG_PORT`), but can reach ports 4421, 4422 and 4423; that a
slot user reaches none of the internet, Postgres, 4421 or 4423; that the pool user cannot read
`/etc/polvo/polvo.env` or list the data directory; and that every polvo port listens on
127.0.0.1 only. For the untrusted paths it also checks that a pool user can write an untrusted
run's HOME made the way the engine makes it (review R-02); that a slot user can reach and write
its own `home/` and `work/` but cannot list `checkouts/`; that `pnpm --version` runs on the
sandbox PATH and `/usr/bin/prlimit` exists (R-04); and that no slot user has a process
left (R-08).

For leads and children it checks, as the first pool user:

- it reaches the test Postgres (skipped, with a note, when `POLVO_TEST_PG_URL` is empty), and a
  slot user does not;
- the loaded table has the run slots' rule for 20000 to 20000 + 100 × `POLVO_MAX_RUNS` - 1, the
  loopback reply rule, and the ephemeral rule for the range the kernel uses now (a FAIL means
  install was not rerun after a change);
- nothing listens in the run slots' range (a FAIL is fine only while a run's own test server is
  up);
- two round trips, each one process that listens on `127.0.0.1` and connects to itself: on the
  last slot port, and on port 0. They prove the reply rule and the ephemeral rule.

It then prints a **WARN** (not a FAIL) with every loopback listener in the ephemeral range whose
owner is not a pool user, with its uid and process: those are what every pool user can reach
(language servers, a headless browser's DevTools port, and so on). Look at the list; it is the
exposure `docs/security.md` accepts. Every other line should say PASS. Do not go on with a FAIL.

### Sandboxed checks (GitHub Auto fix)

How `Sandbox.exec` runs a fix's checks (review R-01, R-04, R-08; `packages/engine/src/sandbox`):

- A slot user (`polvo-untrusted-NN`) is leased for the whole batch: the install, then each check.
- The checks never run in the agent's checkout. `git archive HEAD` of the checkout runs as the
  space's pool user and is extracted by `tar` running as the slot, into
  `untrusted/slot-<uid>/work/`. The host chowns nothing but the slot's two empty folders, so a
  symlink in a pull request cannot hand the slot anything outside its own folder. The checks
  see the committed fix, without `.git`.
- PATH is `/usr/local/bin:/usr/bin:/bin`, then Node's folder, then `untrusted/bin/`. The slot
  runs the global pnpm (Prerequisites); nothing downloads pnpm. The engine's `untrusted/bin/pnpm`
  is found only when no pnpm is installed, and it says so and exits 127. The step env sets
  `npm_config_manage_package_manager_versions=false` and `npm_config_ignore_scripts=true`, so by
  default a repo whose `packageManager` names another pnpm runs the installed one instead of
  fetching its own, and no lifecycle script runs. These are defaults, not walls: a repo's
  `pnpm-workspace.yaml` overrides both (`managePackageManagerVersions`, `ignoreScripts`), and pnpm
  then fetches the pinned version through the registry egress when the step has it. That gains a
  repo nothing its own step command could not do; the walls are the slot uid and the egress filter.
- Limits per process (`prlimit`): 512 processes for the uid, 4 GiB of data memory
  (`RLIMIT_DATA`), 1 GiB per file, 4096 open files, and `NODE_OPTIONS=--max-old-space-size=3072`.
  There is no address-space cap (`--as`): Node reserves far more address space than it uses and
  aborts under one. There is no cgroup either: `polvo` cannot create systemd scopes. The unit's
  own `MemoryMax` is the ceiling for everything.
- **Not available under this systemd install.** Each step runs in a user and network namespace
  of its own (`packages/engine/src/sandbox/netns.ts`), and `polvo-api.service` sets
  `RestrictNamespaces=yes`, so `unshare` is refused and every step fails before its command runs
  (exit 1, `unshare: unshare failed: Operation not permitted`). It fails closed: no step runs on
  the host's network. Use the workspace container (`deploy/workspace`) for Auto fix with checks.
- Before and after every batch, and after every step, every process of the slot uid is killed
  (`kill -9 -1` run as the slot), and its `home/` and `work/` are emptied as the slot. A slot that
  cannot be emptied is never leased again until `polvo-api` restarts, and the journal says so.

**After the first deploy with Auto fix wanted**, before switching it on:

1. `sudo deploy/homelab/deploy.sh verify`: every sandbox line PASS.
2. Switch on Auto fix for one test repository with `checks` set (for example `pnpm test`),
   open a small PR with a minor finding, and let one fix run.
3. The fix PR body says the checks passed. If it escalates with `checks_failed`, its summary
   names the step and exit code; `journalctl -u polvo-api | grep sandbox` shows slot problems.
   Exit 127 on the install: no pnpm installed. A `Permission denied` now points at a slot
   folder, not at the checkout.
4. `pgrep -u 62001,62002,62003,62004` prints nothing, and
   `sudo find /var/lib/polvo/untrusted/slot-* -mindepth 2 | head` prints nothing.

## 8. HTTPS over Tailscale

In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS certificates (once per
tailnet). Then on the machine:

```sh
sudo tailscale serve --bg --https=443  http://127.0.0.1:4420
sudo tailscale serve --bg --https=8443 http://127.0.0.1:4430
tailscale serve status
```

`--bg` makes the mapping persistent: `tailscaled` restores it after a reboot, so no unit is
needed for it. Tailscale gets and renews the certificate. Only devices on your tailnet can open
these addresses; use `tailscale serve`, never `tailscale funnel` (funnel publishes to the
internet). To remove a mapping: `sudo tailscale serve --https=443 off`.

Why HTTPS matters: the web app installs as an app on your phone (PWA) only over HTTPS.

If a proxy of yours already owns port 443 on the tailnet address, skip this section and use 8b.

## 8b. Serving behind Caddy (or another proxy)

Use this instead of section 8 when the machine already runs a reverse proxy that owns 443, for
example a Caddy that serves several apps by host name. polvo then gets two names of its own:
`<domain>` for the app and `pages.<domain>` for published pages (a separate origin on purpose).

**1. DNS.** `<domain>` and `*.<domain>` resolve to the address the proxy listens on (a tailnet
IP is fine: only tailnet devices reach it). The certificate comes by DNS-01, which works for
names that resolve only inside the tailnet.

**2. polvo.env.**

```sh
POLVO_PUBLIC_URL=https://<domain>
POLVO_PAGES_URL=https://pages.<domain>
POLVO_HOST=127.0.0.1           # unchanged: the proxy connects over loopback
POLVO_ALLOWED_HOSTS=           # empty: the two hosts above are allowed already
```

What the app expects from the proxy, all of it Caddy's default behaviour:

- **Host passed through.** The API and the pages listener answer only to the host names of
  `POLVO_PUBLIC_URL` and `POLVO_PAGES_URL` plus loopback (S-04, DNS rebinding), and refuse any
  other `Host` with 403 "This server does not answer for that address". Never rewrite `Host`
  to the upstream address. A proxy that must send another name: add it to `POLVO_ALLOWED_HOSTS`.
- **Forwarded headers from loopback.** The API trusts `X-Forwarded-For` only from 127.0.0.1
  (Fastify `trustProxy`, S-07), for the sign-in rate limit's client address. The proxy must reach
  4420 and 4430 at 127.0.0.1, which a host-network container or a host service does.
- **No buffering.** The app streams events (SSE). Caddy flushes `text/event-stream` at once; do
  not put `encode` (compression) in front of polvo.
- **HTTPS at the browser.** Cookies are `__Host-` and `Secure`, and the CSRF check compares the
  `Origin` header with `POLVO_PUBLIC_URL`, so the browser must use exactly `https://<domain>`.

**3. The Caddy site block.** `caddy/polvo.caddy` is ready to paste: `<domain>, *.<domain>`
bound to `<bind-ip>`, DNS-01 through Cloudflare with the token in the env var `<token-env>`,
`<domain>` → 127.0.0.1:4420, `pages.<domain>` → 127.0.0.1:4430, every other name → 404. It needs
a Caddy built with the `caddy-dns/cloudflare` module. Render it and append it to your Caddyfile:

```sh
sed -e 's/<domain>/polvo.example.org/g' -e 's/<bind-ip>/100.x.y.z/g' \
    -e 's/<token-env>/CF_API_TOKEN_POLVO/g' deploy/homelab/caddy/polvo.caddy > /tmp/polvo.caddy
grep -n '<' /tmp/polvo.caddy                  # no placeholder left: prints nothing
```

The token: a Cloudflare API token with Zone › DNS › Edit on `<domain>`'s zone, in Caddy's
environment under `<token-env>`. A separate variable from any token you already use, because a
token scoped to one zone cannot answer the challenge for another. Caddy reads its environment at
start, so a new variable needs the container recreated, not only a config reload.

For a Caddy in Docker with its config in `/opt/stacks/caddy` (adjust the paths and the container
name, `docker ps` shows it):

```sh
cd /opt/stacks/caddy
sudo cp Caddyfile Caddyfile.bak.$(date +%s)
sudoedit .env                                 # add: CF_API_TOKEN_POLVO=<token>
grep -n 'env_file\|CF_API_TOKEN' compose.y*ml # the new variable must reach the container:
                                              # env_file: .env passes it; an explicit
                                              # environment: list needs a line for it
sudo tee -a Caddyfile </tmp/polvo.caddy >/dev/null   # appends: a file bind mount sees it
# Validate BEFORE restarting: a Caddyfile that does not load takes every site down.
# --env-file gives the check the new token the running container does not have yet.
sudo docker exec --env-file .env <caddy-container> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
#   fails: sudo cp Caddyfile.bak.<time> Caddyfile, fix, try again
docker compose up -d --force-recreate         # new env; a few seconds of downtime for every
                                              # site this Caddy serves
docker logs --since 5m <caddy-container> 2>&1 | grep -i 'polvo\|<domain>\|error'   # certificates obtained
```

Without a new variable (the token was already there), validate and then reload in place, with no
downtime: `docker exec <caddy-container> caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`.

**4. Check.**

```sh
curl -sI https://<domain>/health              # 200, from a tailnet device
curl -sI https://pages.<domain>/              # an answer from the pages listener, not 404 from Caddy
curl -sI https://other.<domain>/              # 404 from Caddy
```

nginx or another proxy: the same three rules (Host through, connect over 127.0.0.1, no
buffering of `text/event-stream`), two server names, two upstreams.

## 9. First-run setup

1. Open `https://<machine>.<tailnet>.ts.net` on a tailnet device.
2. The setup screen asks for the setup token: the `POLVO_SETUP_TOKEN` value from
   `/etc/polvo/polvo.env` (`sudo grep POLVO_SETUP_TOKEN /etc/polvo/polvo.env`).
3. Create the owner account and the first space; pick a starter agent if you like.
4. Settings › Plugins › Claude Code: paste the `claude setup-token` token into **token**, save,
   and run the plugin's health check or test prompt.
5. Send the agent a message.

Setup works once; after that it answers "already set up". You may empty `POLVO_SETUP_TOKEN` and
`sudo systemctl restart polvo-api`.

If you forget the owner password, this reads a new one from stdin (it shows as you type) and
signs out every device. It runs as `polvo` with the service's env file, so no secret lands on a
command line:

```sh
sudo systemd-run --quiet --wait --pipe --uid=polvo --gid=polvo \
  -p EnvironmentFile=/etc/polvo/polvo.env \
  /usr/bin/node /opt/polvo/current/apps/api/bin/polvo.mjs reset-password --email <email>
```

## 10. Firewall: nothing beyond loopback and the tailnet

All polvo ports bind 127.0.0.1, so the LAN cannot reach them even without a firewall. To also
close everything else to the LAN (optional, recommended), with ufw:

```sh
sudo apt-get install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow in on tailscale0               # everything over the tailnet (SSH included)
# Only if you SSH from the LAN rather than over Tailscale, BEFORE enabling:
#   sudo ufw allow from <your LAN range> to any port 22 proto tcp
sudo ufw enable
```

**Careful:** `ufw enable` over an SSH session that does not come through `tailscale0` (or an
allowed LAN rule) cuts you off. Do it from the machine's own keyboard or over Tailscale SSH.

ufw and Docker: Docker's published ports bypass ufw, which is why `compose.yaml` publishes
Postgres on 127.0.0.1 only. ufw and the polvo table are separate nftables tables and do not
interfere.

**Verify:**

```sh
sudo ss -tlnp                                # 4420-4423, 4430 and POLVO_PG_PORT only on 127.0.0.1
sudo deploy/homelab/deploy.sh verify         # the same, plus the isolation checks
# From another LAN device (not on the tailnet), these must fail:
#   curl -m 3 http://<machine LAN IP>:4420/health
#   nc -zv -w 3 <machine LAN IP> <POLVO_PG_PORT>
```

`tailscaled` answers on the tailnet address for ports 443 and 8443; depending on its mode it may
not show in `ss`. `tailscale serve status` is the truth for those.

## 11. Backups

**What is backed up** (`polvo-backup`, nightly at about 03:30 by `polvo-backup.timer`):

| File | Kept | Holds |
| --- | --- | --- |
| `/var/backups/polvo/db/scheduled/polvo-db-<time>.dump` | 7 | `pg_dump -Fc` of the whole database |
| `/var/backups/polvo/db/manual/polvo-db-<time>-<label>.dump` | 10 | Dumps before each release and restore |
| `/var/backups/polvo/data/polvo-data-<time>.tar.gz` | 3 | The data directory without `runs/` |

The data archive holds `repos/` (the workspace mirrors with agent branches), `memory/`, `pages/`,
`agent-home/` (conversation stores; resume needs them), `harness-state/` (Cursor's chats;
continuing a chat needs them), `checkouts/` and `scratch/` (uncommitted agent work) and `policy/`.
Change how many are kept with the `Environment=` lines in `polvo-backup.service`.

**Not backed up, keep it yourself:** `/etc/polvo/polvo.env` (secrets: copy it off the machine
once, step 4) and `/etc/polvo/postgres.env`. The code is not backed up; it is in git.

```sh
sudo systemctl start polvo-backup            # run one now
journalctl -u polvo-backup -n 50             # what the last run did
systemctl list-timers polvo-backup           # when the next one runs
sudo ls -lh /var/backups/polvo/*/ /var/backups/polvo/db/*/
```

A backup on the same disk does not survive the disk. **Copy `/var/backups/polvo` to another
machine.** A root cron example that pushes it over the tailnet each morning (needs an SSH key
for root that only this target accepts):

```sh
# sudo crontab -e
30 5 * * *  rsync -a --delete /var/backups/polvo/ <backup-user>@<backup-machine>:polvo-backups/
```

The archives contain your repositories and agent conversations: store them as you would the
repositories themselves. The database dump contains saved secrets encrypted with
`CREDENTIALS_MASTER_KEY`, not in clear.

The data archive is taken while the app runs. A file an agent is writing at that moment may be
partial in it (the log says so); everything else is consistent. The database dump is always
consistent.

### Restore

```sh
sudo ls /var/backups/polvo/db/scheduled/ /var/backups/polvo/data/
sudo polvo-restore --db /var/backups/polvo/db/scheduled/polvo-db-<time>.dump \
                   --data /var/backups/polvo/data/polvo-data-<time>.tar.gz
```

It prints its plan and waits for you to type `restore`. It stops the app, dumps the current
database once more, renames it to `polvo_before_restore_<time>`, loads the dump into a fresh
`polvo` (on failure it puts the old one back), moves `/var/lib/polvo` aside to
`/var/lib/polvo.before-restore-<time>`, unpacks the archive, and starts the app. **Nothing old is
deleted**: it prints the two commands to remove the kept copies once you are satisfied. You
need free disk for a second copy of both. `--db` and `--data` also work alone.

**Restore onto a new machine:** steps 2 to 6 with the same `polvo.env` (same
`CREDENTIALS_MASTER_KEY`, same `POLVO_AGENT_POOL`: the archive stores numeric uids), copy the
backup files to the new machine, then `sudo polvo-restore --db ... --data ...`, then step 8.

## 12. Updating to a new version

```sh
cd ~/src/polvo-bot
git fetch --tags
deploy/homelab/deploy.sh release <git-ref>
```

Same steps as the first start. Before restarting it checks for running agent processes and asks,
because **a restart ends active runs** (their checkouts and conversations are kept; the next
message resumes). It warns when the release's units, scripts or compose file differ from the
installed ones; then apply them with `sudo deploy/homelab/deploy.sh install` (shows each diff).
After a successful update it offers to delete release folders beyond the newest three (code
only; the current and previous ones are always kept).

Running `release` again with the same ref is safe: it reuses the build and restarts.

**Deploys stay manual.** GitHub runs CI on pull requests and on pushes to `dev` and `main`
([CONTRIBUTING.md](../../CONTRIBUTING.md#continuous-integration)), but nothing deploys from it:
that is the owner's choice, because the tailnet is shared with other machines and no CI runner
joins it. After a merge into `main`, run `deploy/homelab/deploy.sh release main` on the homelab.

### Upgrading to the Node 26 release

This release requires Node 26 (`package.json` engines `>=26`), and Node 26 ships no corepack, so
the host needs a global pnpm before the next `release`. `release` stops, before it changes
anything, while `/usr/bin/node` or the `node` on your PATH is older than 26, while there is no
`pnpm` on PATH, or while it is not the version the release pins.

1. In the clone: `git fetch --tags && git checkout <git-ref>`.
2. Node 26 from NodeSource, as in Prerequisites (`setup_26.x`, then
   `sudo apt-get install -y nodejs`). The running `polvo-api` keeps its old Node until it
   restarts; a restart before step 5 runs the old release on Node 26.
3. If you once ran `sudo corepack enable`, its links are left pointing at a corepack that is
   gone: `ls -l /usr/bin/pnpm /usr/bin/pnpx`, and if they lead into `corepack`,
   `sudo rm /usr/bin/pnpm /usr/bin/pnpx`. Then `sudo npm install -g pnpm@10.30.3` and
   `pnpm --version`.
4. `sudo deploy/homelab/deploy.sh install`: checks Node 26 and applies the unit file.
5. `deploy/homelab/deploy.sh release <git-ref>`.
6. `sudo deploy/homelab/deploy.sh verify`: the sandbox line reads "pnpm 10.30.3 runs on the
   sandbox PATH".

Rolling back (section 13) to a release built before this one still runs on Node 26: those
releases ask for Node 22 or newer, and their sandbox finds the global pnpm before their corepack
shim.

### Upgrading to the leads-and-children release

This release adds settings, a container and firewall rules, so the order matters. `install` uses
the files of your clone, so check out the new ref there first.

1. `git --version` on the machine: 2.38 or newer, or `polvo-api` will not start.
2. In the clone: `git fetch --tags && git checkout <git-ref>`.
3. `sudoedit /etc/polvo/polvo.env`: add `POLVO_TEST_PG_PORT`, `POLVO_TEST_PG_PASSWORD`,
   `POLVO_TEST_PG_URL` and `POLVO_MAX_RUNS` as in `env.example` (section 4).
4. `sudo deploy/homelab/deploy.sh install`: renders the new firewall rules, writes the root-only
   stack `.env` and starts `polvo-test-db`. **Before `release`:** with `POLVO_TEST_PG_URL` set
   and no test server reachable, `polvo-api` fails at start.
5. `deploy/homelab/deploy.sh release <git-ref>`: builds, dumps the database, migrates (new tables
   `children` and `review_items`; every agent's chat becomes its default chat) and restarts.
6. `sudo deploy/homelab/deploy.sh verify`: every line PASS; read the WARN list.
7. In the app: on a database from before this release, **Can lead** is off for every agent,
   including the main one. Turn it on for the agents that should lead (agent editor, advanced
   section). Give each repository folder a check command if you want `run_checks` (Settings ›
   Folders). Check the limits in Settings › Leads and merging.

Then measure: with every slot running a check command, the load average should stay under the
number of CPUs and available memory above about 8 GiB (the test Postgres's 4 GiB of memory counts).
If not, lower `POLVO_MAX_RUNS`, rerun `install`, and restart `polvo-api`.

### Upgrading to the Cursor continuity release

No new settings or services. `release` runs two migrations (`0011_plugin_data`, then
`0012_subscription_billing`; both are additive and quick). `harness-state/` (section 1) is made at
install and again at run time; on a host installed before this release, `sudo deploy/homelab/deploy.sh install`
makes it, or the first Cursor run does.

After the release, **Continue chats and Polvo's tools show off** on the Cursor plugin page, with
"Not checked yet", even if Continue chats was on before. The setting is kept, but it counts only
after a check passes on the installed CLI. In Settings › Plugins › Cursor:

1. Press **Check continue**, then switch **Continue chats (experimental)** on and save.
2. Press **Check tools**, then switch **Polvo's tools (experimental)** on and save.

Each check sends real prompts, so it uses some of your Cursor quota. A Cursor CLI update turns
both off again until the checks pass on the new version.

A Cursor run, **Send a test prompt**, and both checks are refused with "Cursor's home folder holds
a file ..." when a run's HOME holds `.cursor/mcp.json` or `.cursor/hooks.json`, or when a kept chat
folder under `harness-state/<space>/cursor/` holds one. Nothing is deleted. Look first:
`sudo ls -l /var/lib/polvo/agent-home/*/.cursor/`. If a space HOME has one and you did not put it
there, find out why before moving it aside: it starts programs with the run's key in their
environment.

## 13. Rolling back

```sh
deploy/homelab/deploy.sh rollback
```

Points `/opt/polvo/current` back at the previous release and restarts. **Migrations are not
undone.** If the release you are leaving changed the database, the old code may not start
against the newer schema. Then restore the dump taken just before that release:

```sh
sudo ls /var/backups/polvo/db/manual/       # polvo-db-<time>-pre-<sha12>.dump
sudo polvo-restore --db /var/backups/polvo/db/manual/polvo-db-<time>-pre-<sha12>.dump
```

That loses whatever happened in the app between the release and the restore.

## 14. Logs

Everything goes to journald.

```sh
journalctl -u polvo-api -f                   # the app, live
journalctl -u polvo-api -b -p warning        # warnings and errors since boot
journalctl -u polvo-api --since "1 hour ago"
journalctl CONTAINER_NAME=polvo-db -n 100    # Postgres
journalctl -u polvo-backup -n 50
journalctl -u polvo-firewall
sudo nft list table inet polvo               # the counter shows rejected harness packets
```

Configuration problems at boot appear as one "Configuration problems:" block listing all of them.
Set `POLVO_LOG_LEVEL=debug` in `polvo.env` and restart for more detail.

## 15. What can go wrong

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| `polvo-api` fails at once, "Configuration problems" | A missing or malformed variable | Fix `/etc/polvo/polvo.env`, `sudo systemctl restart polvo-api` |
| `polvo-api` fails in `ExecStartPre` with `nft` | The firewall table is not loaded (e.g. `nftables.service` flushed it) | `sudo systemctl restart polvo-firewall polvo-api` |
| `polvo-api` fails in `ExecStartPre` with `migrate` | A migration failed, or Postgres is down | Journal shows the SQL error. Fix, or roll back and restore the pre-release dump |
| `status=203/EXEC` | `/usr/bin/node` missing, or `/opt/polvo/current` points nowhere | Reinstall Node 26 from NodeSource; `deploy.sh status` |
| Runs fail with "Operation not permitted" at start | `SystemCallFilter` or a capability missing for `setpriv` | `sudo deploy.sh verify`; comment out `SystemCallFilter=` in the unit, `daemon-reload`, restart, and report it |
| Runs fail "not logged in" | No Claude token saved, or it expired | Settings › Plugins › Claude Code: paste a new `claude setup-token` token |
| Runs cannot reach the model | The CLI ignored `HTTPS_PROXY`, or the model host is not on the egress allowlist | Journal shows the egress proxy's refusals; the nft counter rising means the CLI tried to go direct (architecture risk 6) |
| A space cannot be opened: "no harness user" | The space has no pool user, or all are taken | Grow `POLVO_AGENT_POOL`, `sudo deploy.sh install`, restart `polvo-api` |
| Agent cannot use its HOME | `CAP_CHOWN` removed from the unit, or `agent-home/<space>` owned by polvo | `sudo ls -l /var/lib/polvo/agent-home`; it must belong to the pool user |
| Phone says certificate error or no HTTPS | HTTPS certificates not enabled in the tailnet | Admin console › DNS › HTTPS; `tailscale serve status` |
| Sign-in loops or "csrf_forbidden" | `POLVO_PUBLIC_URL` does not match the address in the browser | Use exactly the address you open (`https://<machine>.<tailnet>.ts.net` or `https://<domain>`), no port, no trailing path |
| 403 "This server does not answer for that address" | The proxy sends a `Host` that is not the host of `POLVO_PUBLIC_URL`/`POLVO_PAGES_URL` | Pass `Host` through unchanged (section 8b), or add the name to `POLVO_ALLOWED_HOSTS` |
| Caddy answers but no certificate | DNS-01 token missing in Caddy's env, or scoped to another zone | `docker logs <caddy-container>`; the `<token-env>` variable needs DNS edit on `<domain>`'s zone, and a recreated container |
| `install` stops: "port N is taken" | Another Postgres holds `POLVO_PG_PORT` | Pick a free port for `POLVO_PG_PORT` and the same in `DATABASE_URL`, rerun install |
| `polvo-db` fails to start | Docker down, or the port was taken after install | `systemctl status docker`; `sudo ss -tlnp 'sport = :<POLVO_PG_PORT>'` |
| `install` stops: "POLVO_CLAUDE_BIN resolves to /home/..." | Claude Code installed per user | `sudo npm install -g @anthropic-ai/claude-code`, set `POLVO_CLAUDE_BIN` to it |
| `release` stops: "no terminal for the sudo password" | Run over SSH without a terminal | `SUDO_ASKPASS` (section 6, "Running it unattended") |
| Auto fix says checks cannot run: "no sandbox users" | `POLVO_UNTRUSTED_POOL` empty, or its users missing | Set it, `sudo deploy.sh install`, restart `polvo-api` |
| Auto fix: "every sandbox slot is out of use" | A slot's processes survived every kill, or its folders could not be emptied | `pgrep -u <slot uid>`, `sudo ls -la /var/lib/polvo/untrusted/slot-<uid>/`; clean up, restart `polvo-api` |
| Auto fix: install exits 127 | No global `pnpm` on the box | `sudo npm install -g pnpm@<packageManager version>` (Prerequisites) |
| `release` stops: "pnpm X is installed; this release pins pnpm Y" | The repo moved its pnpm pin | Run the `sudo npm install -g pnpm@Y` it prints, then release again |
| Untrusted (GitHub review) runs fail at start in users mode | The run's HOME cannot be reached by the pool user | `sudo deploy.sh verify` ("pool user can write an untrusted HOME") |
| A Cursor run is refused: "Cursor's home folder holds a file ..." | `.cursor/mcp.json` or `.cursor/hooks.json` in the run's HOME or the kept chat folder | See "Upgrading to the Cursor continuity release". Look at what it starts, then remove it (in development, rename it) |
| Disk fills | Backups, release folders, checkouts | `sudo du -sh /var/backups/polvo /opt/polvo/releases /var/lib/polvo/*`; lower the keep counts |
| OOM kills inside the unit | More runs than memory | Lower `POLVO_MAX_RUNS`, or raise `MemoryMax` in the unit |
| New pool users have no effect | `polvo` joined the groups but the process predates it | `sudo systemctl restart polvo-api` |
| Backup timer fails with `pg_dump` | `polvo-db` stopped | `sudo systemctl start polvo-db`, then `sudo systemctl start polvo-backup` |
| `polvo-api` fails: "Polvo needs git 2.38 or newer" | An old git | Install a newer git (backports or the distribution's next release), restart `polvo-api` |
| `polvo-api` fails: "POLVO_TEST_PG_URL points at the live database server" | The test URL names the live Postgres | Point it at `polvo-test-db` (`127.0.0.1:<POLVO_TEST_PG_PORT>`), or empty all three test variables |
| `polvo-api` fails at start with a connection error to the test port | `polvo-test-db` is not running (install not rerun, or the container stopped) | `sudo deploy.sh install`; `journalctl CONTAINER_NAME=polvo-test-db -n 50` |
| A run's log says `test_db_unavailable` | The slot's test database could not be made | `journalctl -u polvo-api` (area `testdb`); the run went on without `POLVO_TEST_DATABASE_URL` |
| An agent's own test server cannot be reached ("host unreachable" or a timeout) | Firewall rules older than this release, or `POLVO_MAX_RUNS` / `ip_local_port_range` changed since install | `sudo deploy.sh install`, then `sudo deploy.sh verify` (the round trips) |
| `install` stops: the ephemeral port range overlaps | `net.ipv4.ip_local_port_range` holds 4420-4430, a Postgres port or the run slots | Move the Postgres port below the range, or lower `POLVO_MAX_RUNS`; do not change the sysctl for polvo |
| Children stay "Queued" a long time | Every slot is busy; background runs never take the last slot | Normal under load. The slot meter in the app shows it; raise `POLVO_MAX_RUNS` only after measuring (section 12) |

## 16. Irreversible or risky steps

- **Changing `CREDENTIALS_MASTER_KEY`** makes every saved secret unreadable. There is no
  re-encryption command. Keep the original.
- **Changing `POSTGRES_PASSWORD`** in `postgres.env` after the first start does nothing to the
  database; the database keeps the old one. To change it:
  `sudo docker compose -f /opt/polvo/stack/compose.yaml exec db psql -U polvo -d postgres -c "alter role polvo password '<new>'"`,
  then update both env files and restart `polvo-api`.
- **`docker volume rm polvo_pgdata`** deletes the database. No script here ever runs it, and the
  volume is `external` so `docker compose down -v` does not remove it either.
- **`sudo rm -rf /var/lib/polvo...`** deletes agent work, memory, conversations and pages.
- **Migrations** are one-way (section 13).
- **Removing a pool user** whose space still exists leaves files owned by a bare uid and the space
  unable to run. Do not shrink `POLVO_AGENT_POOL` below spaces in use.
- **`ufw enable`** can lock you out of SSH (section 10).
- **`polvo-restore`** replaces what the app shows with the backup; it keeps the old copies, but
  anything done after the backup is no longer in the running app.

## 17. Differences from the architecture, and what the wiring step must honour

Written against `docs/plans/polvo-bot.architecture.md` sections 7.4 and 14, and the package
READMEs as they are. Where they differ, these files follow the code.

**Differences from the architecture**

1. **No sudoers drop-in.** The engine drops privileges with `setpriv` and ambient capabilities,
   not sudo (14.2). Nothing to allow.
2. **Two more capabilities than 14.2 lists:** `CAP_SETPCAP` (required by
   `setpriv --bounding-set=-all`; agentd's unit had it too), `CAP_KILL` (stopping a run signals a
   process of another uid) and `CAP_CHOWN` (the engine chowns `agent-home/<space>` to the pool
   user). 14.2 named only `CAP_SETUID` and `CAP_SETGID`.
3. **Backups run as root and live in `/var/backups/polvo`,** not as `polvo` in
   `/var/lib/polvo/backups` (14.1, 14.3): `polvo` cannot read the pool users' 0700 HOMEs, and
   backups the app cannot touch are worth more.
4. **Migrations run in the unit's `ExecStartPre`** (`polvo migrate`), not only inside the app at
   boot (14.5). Same effect; if `main.ts` also migrates, the second run does nothing.
5. **`POLVO_AGENT_POOL` is a uid range** (`61001-61008`), as `apps/api/src/config.ts` parses it,
   not a count.
6. **File names:** `compose.yaml` and `env.example`, as the flow step asked, where 14.1 and 14.4
   say `compose.yml` and `.env.example`.
7. **The setpriv flags are the same everywhere.** The kernel's `dropPrivileges` builds the one
   line (`--clear-groups`, the three capability-clearing flags, `--no-new-privs`), and
   `packages/workspaces` and `verify` use it. Pool users have no supplementary groups, so
   clearing them changes nothing; a pool user given extra groups by hand would lose them in a
   run.
8. **`RestrictSUIDSGID` is off** because the data layout uses setgid directories.

**Assumptions the `assemble` step (main.ts, compose.ts) must make true**

1. The entry is `apps/api/dist/main.js`, produced by `pnpm build` at the repo root; it listens
   on `POLVO_HOST:POLVO_PORT` (4420), the pages listener on 127.0.0.1:4430, the MCP proxy on
   127.0.0.1:4421, the egress proxy on 127.0.0.1:4422 and the model proxy on 127.0.0.1:4423,
   never on another interface.
2. `apps/api/bin/polvo.mjs migrate` keeps working from the built output (`dist/ops/cli.js`).
3. On SIGTERM it ends runs and exits within 30 s (`TimeoutStopSec`); on a fatal boot error it
   exits non-zero.
4. It serves `POLVO_WEB_DIST` (`/opt/polvo/current/apps/web/dist`) and `GET /health` returns 200
   when healthy (the scripts wait on it).
5. It passes `POLVO_BUILD_PATH`, `POLVO_CLAUDE_BIN`, `POLVO_CURSOR_BIN`, `HOME`, `USER`, `PATH`
   and `POLVO_ISOLATION` into the kernel's `env` (engine README, "What the API must call").
   `HOME` of `polvo` is `/var/lib/polvo`.
6. **Pool assignment is not implemented anywhere yet.** With `POLVO_ISOLATION=users`, a space
   without `harness_uid`/`harness_gid` cannot be opened. Setup and space creation must give each
   new space the lowest free uid in `POLVO_AGENT_POOL`, with gid equal to uid (that is how
   `install` creates them), and refuse a space when the pool is full.
7. With isolation `users` it creates the per-space directories with the space's group (`chgrp`
   works because `polvo` is in every pool group) and the modes in section 1; `install` creates
   only the top level, owned by `polvo`, mode 0711 (pages and policy 0700).
8. Anything a harness must write inside `runs/<run>/` (Cursor's `cursor-config` directory, for
   example) must be created as, or chowned to, the pool user: the run folder is
   `polvo:<group> 0750` and not writable by the harness.
9. `createLocalTarget(store, { baseUrl })` for pages uses `POLVO_PAGES_URL`, and the pages
   listener's `appUrl` uses `POLVO_PUBLIC_URL`; the hardcoded `http://127.0.0.1:4430` in the
   pages README is development only.
10. `/usr/bin/setpriv` (the kernel's `SETPRIV_BIN`) exists on Debian and Ubuntu in util-linux.

**Not verified, to watch on the first real run**

- systemd unit syntax (`systemd-analyze verify /etc/systemd/system/polvo-*.service` on the
  machine; it does not exist on macOS, where these files were written).
- The nftables table (`install` runs `nft -c` before loading it).
- That `SystemCallFilter=@system-service` allows everything `setpriv`, Node and the harness CLIs
  call. `verify` exercises `setpriv` under the same capabilities, but not under the filter.
- That Claude Code works with proxy-only egress and no DNS (architecture 7.4, verified by
  `plugin-claude` on macOS through a proxy, not behind this firewall).
- `ProtectProc=invisible` and `PrivateTmp=yes` with the harness CLIs.
- `ExecPaths=/run/polvo`: Debian mounts `/run` noexec, and git runs its askpass script from
  polvo's TMPDIR there. An HTTPS fetch with a token is the test.
- Shared clones across OS users (`packages/workspaces`, "to check on the homelab").
- Sandboxed checks (GitHub Auto fix) as a slot user. See **Sandboxed checks** below; one real
  install and check must run through it on the box before Auto fix is switched on.
- The leads-and-children rules (test Postgres, slot range, reply rule, ephemeral range) were
  written and read, not run here: `nft` is not available on macOS. The reply rule's behaviour
  comes from reading the kernel path; `verify`'s round trips are the check, on the machine.
- The Caddy block (8b) was checked with `caddy adapt --validate` on stock Caddy without the
  Cloudflare line; the `dns cloudflare` part is checked only by your own `caddy validate`.
