# Install Polvo on a server

This guide puts Polvo on a Linux server (a VPS), behind HTTPS at an address of your own, so you can
use it from your phone as an app. It covers the one command, the questions it asks, the reverse
proxy, the private option with Tailscale, claiming your Polvo, the sandbox, upgrades and
troubleshooting.

To run Polvo on your own computer for development, see [dev.md](dev.md) instead. The installer's
every step and flag, for any machine, is in [deploy/workspace](../deploy/workspace/README.md#install).

**Not published yet.** The command below fetches the newest published release. Until the first
release with this server install is published, it fails.

## What you need

- **A Linux server**, x86_64 (amd64) or arm64, and root on it (`sudo`). Other processors are
  refused.
- **Tools:** `curl`, `openssl`, `tar`, `awk`, `sed`, `grep`, `mktemp` and `sha256sum`. Most
  distributions have them.
- **Docker** (Docker Engine, rootful) with Compose v2 2.17 or newer. When Docker is missing, the
  installer offers to install it with Docker's own script and asks first.
- **Disk:** at least 5 GB free on Docker's folder and on `/var/lib`; 20 GB or more is
  recommended. Below 5 GB the installer stops.
- **Network:** the server must reach `github.com` and `ghcr.io`.
- **An address.** Either a domain name with two DNS records pointing at the server (one for the
  app, one for pages, for example `polvo.example.com` and `pages.polvo.example.com`) and ports 80
  and 443 open, or [Tailscale](#private-with-tailscale).

### Which servers get the sandbox

Polvo can start each agent run in a sandbox of its own, run by Sandcrab
([The sandbox](#the-sandbox)). The installer turns it on by default where the server supports it:

- x86_64, with glibc 2.39 or newer (Ubuntu 24.04, Debian 13 or later);
- systemd, rootful Docker (not rootless Docker, not Podman) and cgroup v2;
- no Sandcrab already installed by someone else.

Elsewhere, including every arm64 server, Polvo runs with `users` isolation: each agent run gets
its own Linux user inside Polvo's container, behind a network filter of its own. The sandbox is
not offered on arm64 because Sandcrab's release and the sandbox image are built for x86_64 only.
[security.md](security.md#the-modes) explains what each mode protects.

**Memory.** Each sandbox takes 2 GB of memory, outside Polvo's own limit. On a server with less
than 4 GB of memory the sandbox is off by default, and you can still say yes. On larger servers
the installer sets how many agent runs may run at once (1 to 4) so that they fit.

## Install

As root on the server:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh | sudo bash
```

`latest` is the newest published release. Drafts and pre-releases are never served there.

To give the answers up front:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh \
  | sudo bash -s -- --public-url polvo.example.com --yes
```

### Check the script before you run it

The script you fetch holds the image digest and the checksums of every other file it downloads,
so it is the one file to trust. To read it and check its signature first (the check needs the
GitHub CLI, `gh`):

```sh
curl -fsSLO https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh
less install.sh
gh attestation verify install.sh --repo polvera-org/polvo-bot \
  --signer-workflow polvera-org/polvo-bot/.github/workflows/image.yml --source-ref refs/tags/v<version>
sudo bash install.sh
```

`<version>` is the one the script names in its `DEFAULT_VERSION` line. More on what the release
signs: [Releases](../deploy/workspace/README.md#releases).

### What it asks

One question at a time, then one summary:

1. `What URL should your Polvo be reachable from? (example: localhost, or polvo.example.com)`.
   The default is `localhost`. A bare name such as `polvo.example.com` becomes
   `https://polvo.example.com`. `http://` is refused for anything but `localhost` and `127.0.0.1`,
   because sign-in needs HTTPS on any other address.
2. `Published pages need an address of their own. Pages URL:`. The default is worked out from the
   first answer: `https://pages.polvo.example.com` for a domain; the same name on port 8443 for a
   Tailscale name (`*.ts.net`) or an IP address; port 4430 for `localhost`. It must not be the same
   address as the app.
3. `Run each agent run in its own Sandcrab sandbox?`. Asked only on a server that supports it
   ([above](#which-servers-get-the-sandbox)). Elsewhere one sentence says why not.

It also checks the DNS records of both names and warns (it does not stop) when a name has no
record yet, or points somewhere other than this server.

Then it shows what will change on the server, and asks `Go ahead? [Y/n]`. Nothing changes before
that answer.

### Flags

| Flag | What |
| --- | --- |
| `--public-url <url>` | Answer 1: `localhost`, a name (`polvo.example.com`), or `https://<name>[:port]` |
| `--pages-url <url>` | Answer 2 |
| `--sandbox yes\|no` | Answer 3 |
| `--yes` | Take the defaults and the summary without asking. It never installs Docker |
| `--install-runtime=get-docker` | Your consent to install Docker with Docker's script when it is missing |
| `--port <n>`, `--pages-port <n>` | The ports Polvo listens on, on `127.0.0.1` (default 4420 and 4430) |
| `--dry-run` | Print every action and change nothing |

Every other flag is in [deploy/workspace](../deploy/workspace/README.md#flags).

### With no terminal

With no terminal (in a script, with `--json`, or with `POLVO_NONINTERACTIVE=1`) nothing is asked.
Every default is taken and your flags override them. Docker is installed only with
`--install-runtime=get-docker`. The setup code is not printed, only the command to read it
([Claim your Polvo](#claim-your-polvo)), because unattended logs are often kept.

### What it changes on the server

| Where | What |
| --- | --- |
| `/opt/polvo` | The install: compose files, settings (`.env`) and secrets (`polvo.env`), readable by root only, and the `polvo` command |
| `/usr/local/bin/polvo` | A link to `/opt/polvo/bin/polvo` |
| `/var/lib/polvo` | Polvo's data: the database, repositories, memory, pages |
| `/opt/polvo-harness` | The agent CLIs you install from the app |
| Docker | Polvo's containers and network, in the Compose project `polvo-ws` |
| With the sandbox | Sandcrab: `/usr/local/bin/sandcrab`, `/etc/sandcrab`, `/var/lib/sandcrab`, `/srv/sandcrab-scratch` and the systemd service `sandcrab-server` |

Polvo listens on `127.0.0.1` only. The installer installs no proxy and opens no port. The proxy, or
Tailscale, is what makes Polvo reachable.

### localhost: only through an SSH tunnel

With `localhost` as the URL, Polvo is reachable from the server itself only. From your computer,
open a tunnel and use your own browser:

```sh
ssh -L 4420:127.0.0.1:4420 -L 4430:127.0.0.1:4430 <you>@<your server>
```

Then open `http://localhost:4420/welcome`. Sign-in works, because browsers treat `localhost` as
secure. A phone cannot use this address. To change the address later, run the installer again
with `--public-url` ([Run it again](#run-it-again)).

### When it ends

It prints the URL, the pages address, the isolation, a warning that your Polvo is not claimed yet,
the claim address and the setup code, and what to do next. The next step is the proxy:
[Reverse proxy and TLS](#reverse-proxy-and-tls), or [Private with Tailscale](#private-with-tailscale).

### Run it again

Running the command again finds the install in `/opt/polvo`:

- **The same version:** it offers to repair (`Repair? [Y/n]`): the files again, a start and a
  check. It asks no other question.
- **A newer release:** it offers the upgrade (`Upgrade <old> -> <new>? [Y/n]`) and hands over to
  `polvo upgrade` ([Upgrade and roll back](#upgrade-and-roll-back)).
- **An older release:** it refuses, and names `polvo rollback` as the way back.
- **With `--public-url`, `--pages-url` or `--sandbox`:** it applies that change, restarts and
  checks.
- **After a stop half-way** (Ctrl-C, a lost SSH session): run it again. Each step checks what is
  already there.

## Reverse proxy and TLS

The proxy listens on ports 80 and 443, gets the certificates, and forwards each name to its port on
`127.0.0.1`:

| Name | Forwarded to |
| --- | --- |
| `polvo.example.com` (your URL) | `127.0.0.1:4420` |
| `pages.polvo.example.com` (your pages URL) | `127.0.0.1:4430` |

Use the ports the installer printed at the end, if it chose others. Both names need a DNS record
pointing at the server before the proxy can get certificates.

### Why pages need their own address

Pages that agents build run their own scripts. On an origin of their own, those scripts cannot
reach your session or the app; [pages.md](pages.md#where-pages-are-served) says how you are still
signed in to see them.

### Caddy

Caddy gets and renews the certificates by itself. Install it with
[Caddy's instructions](https://caddyserver.com/docs/install), then put this in its Caddyfile
(`/etc/caddy/Caddyfile` with Caddy's Debian and Ubuntu package), with your own names:

```caddyfile
polvo.example.com {
	reverse_proxy 127.0.0.1:4420
}

pages.polvo.example.com {
	reverse_proxy 127.0.0.1:4430
}
```

Then reload it:

```sh
sudo systemctl reload caddy
```

Nothing else is needed. Caddy passes the `Host` header on unchanged, sets `X-Forwarded-For`, and
sends Polvo's live updates (server-sent events) to the browser as they come.

### nginx and certbot

nginx needs a few settings Caddy has by default. Put this in a site file (for example
`/etc/nginx/sites-available/polvo`, linked into `sites-enabled/`), with your own names:

```nginx
server {
    listen 80;
    server_name polvo.example.com;
    # Attachments and dictation go up to 10 MB, sent as larger requests.
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:4420;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}

server {
    listen 80;
    server_name pages.polvo.example.com;

    location / {
        proxy_pass http://127.0.0.1:4430;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
    }
}
```

Then get the certificates. Certbot's nginx plugin adds the HTTPS part to these blocks and
redirects HTTP to HTTPS:

```sh
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d polvo.example.com -d pages.polvo.example.com
sudo certbot renew --dry-run
```

Why each line:

- `Host $host`: passes on the name the browser used, which Polvo checks against its two
  addresses. Without it nginx sends `127.0.0.1:4420`.
- `X-Forwarded-For $remote_addr`: sign-in limits count each visitor's real address.
- `proxy_http_version 1.1` and an empty `Connection`: nginx before 1.29.7 speaks HTTP/1.0 to the
  backend by default. Live updates stream unbuffered without more settings, because Polvo sends
  `X-Accel-Buffering: no` with them, and a keep-alive line every 15 seconds.
- `client_max_body_size`: nginx refuses request bodies over 1 MB by default.

### Voice calls

Voice calls need a third public name for the voice listener, and nothing else in this guide does.
[voice.md](voice.md#1-the-public-address) has the recipe.

## Private with Tailscale

With Tailscale, Polvo is reachable only from your own devices in your tailnet. Nothing is open to
the internet, and you need no domain and no open ports. Tailscale gives the HTTPS certificate.

1. Install Tailscale on the server and on your phone, and sign both in to the same tailnet.
2. In the Tailscale admin console, on the **DNS** page: turn on MagicDNS, then **Enable HTTPS**.
   The certificate puts the server's machine name in a public certificate log, so choose a name
   that says nothing private.
3. Install Polvo with the server's tailnet name as the URL, for example
   `--public-url polvo-server.tail1234.ts.net`. A `*.ts.net` name cannot have a sub-name, so pages
   default to the same name on port 8443: `https://polvo-server.tail1234.ts.net:8443`.
4. Serve both ports over HTTPS in your tailnet:

   ```sh
   sudo tailscale serve --bg --https=443 4420
   sudo tailscale serve --bg --https=8443 4430
   tailscale serve status
   ```

To stop serving: `sudo tailscale serve --https=443 off` and `sudo tailscale serve --https=8443 off`.
Do not use `tailscale funnel` for the app: that makes it public. For a public Polvo, use a
[reverse proxy](#reverse-proxy-and-tls).

Not yet verified on a real server: pages on port 8443 through `tailscale serve`, and whether
`tailscale serve` keeps the browser's `Host` header (Polvo accepts both cases), and notifications
on a phone that reaches Polvo only through the tailnet.

## Claim your Polvo

A new Polvo has no owner. The first person to finish setup with the setup code becomes its owner.

- **Where:** the claim address is your URL plus `/welcome`, for example
  `https://polvo.example.com/welcome`. The installer prints it.
- **The setup code:** printed once at the end of the install, when it ran in a terminal. To read it
  again:

  ```sh
  sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env
  ```

**Until you claim it**, anyone who can reach your URL can open the setup page and see which agent
CLIs the server has. Nobody can claim it without the setup code: a wrong code is refused, and tries
are rate-limited. The code works once: after the claim, setup answers that Polvo is set up already.
So claim it as soon as the address works. Behind Tailscale only your tailnet can reach the page.

Setup then asks for your account, your main agent, its team and your first space:
[onboarding.md](onboarding.md).

## Install it on your phone

Polvo works as an app on your phone's Home Screen (a progressive web app). That needs an `https://`
address: the proxy or Tailscale above. Over `localhost` it works only in a browser on the computer
with the SSH tunnel.

- **iPhone or iPad:** open your URL in **Safari**, tap **Share**, then **Add to Home Screen**, then
  **Add**. Open Polvo from the Home Screen icon from then on.
- **Android:** open your URL in Chrome, then choose **Install app** in the browser's menu.

**Notifications.** In the app, open **Settings › Notifications** on each device and choose **Turn
on notifications**. On an iPhone this works only from the Home Screen icon. The server needs a
key pair for them; with an `https://` URL the installer makes it once. When it could not, the
screen says "Off on this server", and [notifications.md](notifications.md#for-admins) says how to
make the keys.

## The sandbox

The `polvo sandbox` commands manage Sandcrab, the service that starts each agent run in a sandbox
of its own. Run them as root:

| Command | What it does |
| --- | --- |
| `sudo polvo sandbox status` | One line: `state=on\|off supported=yes\|no sandcrab=<version\|none> template=<digest\|none>` |
| `sudo polvo sandbox check` | Says whether this server can run the sandbox, and if not, why |
| `sudo polvo sandbox on` | Installs Sandcrab at the version this release pins, starts its service, switches Polvo to it and checks it. It asks first; `--yes` answers |
| `sudo polvo sandbox off` | Switches Polvo back to `users` isolation and checks it. Sandcrab stays installed |
| `sudo polvo sandbox repin` | Brings Sandcrab and the sandbox image to this release's versions. Upgrades and rollbacks run it for you |

Running `on` twice is safe: each step checks what is there first. The Sandcrab archive is
installed only when its checksum is the one the release pins.

**When it cannot be turned on**, it goes back to `users` isolation, restarts Polvo, checks it, and
tells you the step that failed:

```text
The sandbox could not be turned on: <the step and why>. Polvo runs with users isolation. Fix that and run: sudo polvo sandbox on
```

On a server that does not support it, `check` and `on` say why in one sentence, ending
`…, so each agent run will use users isolation instead: its own user inside Polvo's container.`

The sandbox needs Polvo's data in host folders, which is how this server install keeps it. An
install made as a normal user keeps its data in Docker volumes and cannot turn it on.

More on Sandcrab itself: [deploy/sandcrab](../deploy/sandcrab/README.md) and
[security.md](security.md#sandcrab-sandboxes-one-per-harness-run).

## Upgrade and roll back

```sh
sudo polvo upgrade
```

With no version, it upgrades to the newest published release. Running the install command again
does the same, after asking. To pick a release: `sudo polvo upgrade <version> --digest
sha256:<digest>`, both from the release notes.

An upgrade first makes a backup into `/opt/polvo/backups/`, keeps a copy of the current files, and
pulls the new image before it stops anything. When the new version does not start or does not pass
its checks, the previous one comes back by itself. With the sandbox on, Polvo is stopped first, and
Sandcrab and the sandbox image are brought to the new release's versions. Sandcrab is never
downgraded: a newer one already installed stays. When this step fails, the upgrade goes on with
`users` isolation and says why; fix it and run `sudo polvo sandbox on`.

To go back to the version before the last upgrade:

```sh
sudo polvo rollback
```

It puts the previous files and image back, and with the sandbox on, the previous sandbox image is
pinned again. The Sandcrab program is not rolled back. Database changes (migrations) the new
version made are not undone. The backup taken before the upgrade holds the database as it was, but
restoring a SQLite backup has a known bug (issue #83), so do not count on it yet.

The details of each step: [Upgrade](../deploy/workspace/README.md#upgrade).

## Uninstall

```sh
sudo polvo uninstall
```

It stops and removes Polvo's containers and network. When Polvo installed Sandcrab, it also
removes the Sandcrab service and its files; a Sandcrab someone else installed is left alone. The
sandbox image stays in Docker.

It does not delete your data. On this server install the data is in host folders, which `polvo`
never deletes. To delete it, which cannot be undone:

```sh
sudo rm -rf /var/lib/polvo /opt/polvo-harness
```

The settings and secrets stay in `/opt/polvo`. `CREDENTIALS_MASTER_KEY` in `/opt/polvo/polvo.env`
is the only key to the saved logins in a backup made without `--include-secrets`, so keep a copy
before you remove the folder. Then:

```sh
sudo rm -rf /opt/polvo
sudo rm /usr/local/bin/polvo
```

Remove the proxy's site, or `tailscale serve`'s entries, yourself.

## Troubleshooting

The installer prints its own lines as `FAILED: …` or `WARN: …`; the `polvo` command prints
`polvo: ERROR: …` or `polvo: WARN: …`.

| What you see | What it means, and what to do |
| --- | --- |
| `no container runtime. Install one, or run again with --install-runtime=get-docker (your consent to install it)` | There is no Docker and no terminal to ask. Install Docker yourself, or give that flag. Nothing was changed |
| `the docker CLI works but Compose v2 (2.17.0 or newer) is missing: …` | Install the Docker Compose plugin, then run the command again |
| `port 4420 on 127.0.0.1 is in use by something else (it is left alone); 4421 is free` | Another program has the port. Take the free one, and use the ports printed at the end in your proxy |
| `the armv7l processor is not supported (arm64 and amd64 only)` | Polvo runs on x86_64 and arm64 servers only |
| `Sandboxes are not offered on Linux arm64 yet, so each agent run will use users isolation instead: …` (or another reason before the comma) | Polvo is installed and runs with `users` isolation. See [Which servers get the sandbox](#which-servers-get-the-sandbox) |
| `3 GB free on /var/lib; Polvo needs at least 5 GB (20 GB recommended)` | Free some disk, then run the command again. Nothing was changed |
| `cannot reach ghcr.io, where Polvo's image is. Check this server's outbound network or DNS, then run this again.` | The server cannot reach GitHub's registry (or `github.com`, for the release files). Check its firewall and DNS |
| `the image could not be pulled (see above). Nothing was started; volumes were not created` | The download stopped. Run the command again; it repairs |
| `took over a stale lock: pid …, which held it, no longer runs` | A warning after an interrupted run. The install goes on |
| `/var/lib/polvo exists, is not empty, and no polvo install here recorded it. …` | Data that is not this install's is in the way (exit 6). Polvo never takes it over. Move it away, then run the command again |
| `--postgres is not offered on a server install in this release: …` | The server install uses SQLite only, for now |
| `The sandbox could not be turned on: <why>. Polvo runs with users isolation. …` | See [The sandbox](#the-sandbox). Polvo runs. Fix the step named, then `sudo polvo sandbox on` |
| `the Sandcrab archive does not match the sha256 this release pins; not installed` | The download is not the file the release names. Polvo stays on `users`. Try again later; if it repeats, report it |
| `polvo: ERROR: cannot download https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh to find the newest release: …` | `polvo upgrade` found no published release, or the server is offline. Nothing was changed |
| `the isolation self-test failed on this runtime … so the API refused to run and the stack was stopped` | The walls between agents did not hold (exit 5). `sudo polvo logs workspace` and `sudo polvo doctor` say more |
| The browser shows `This server does not answer for that address.` | The proxy sent a host name Polvo does not know. Check `Host $host` (nginx), and that the names in the proxy are your URL and pages URL |
| Sign-in does not stick | The address is not `https://`. Sign-in needs HTTPS on anything but `localhost` |

`sudo polvo status`, `sudo polvo logs workspace` and `sudo polvo doctor` show the state of the
install. `sudo polvo verify` runs the isolation check again.
