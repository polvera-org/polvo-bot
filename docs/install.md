# Install Polvo on a server

This guide puts Polvo on a Linux server (a VPS), behind HTTPS at an address of your own, so you can
use it from your phone as an app. It covers the one command, the questions it asks, the reverse
proxy, the private option with Tailscale, claiming your Polvo, the sandbox, upgrades and
troubleshooting.

To run Polvo on your own computer for development, see [dev.md](dev.md) instead. The installer's
every step and flag, for any machine, is in [deploy/workspace](../deploy/workspace/README.md#install).
To test an install on throwaway machines, see [testing-installs.md](testing-installs.md).

The command below installs the newest release. To install a specific version, a release
candidate included, use that release's own `install.sh`
([the releases](https://github.com/polvera-org/polvo-bot/releases) list them); it carries its version:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/download/v<version>/install.sh | sudo bash
```

## What you need

- **A Linux server**, x86_64 (amd64) or arm64, and root on it (`sudo`). Other processors are
  refused.
- **Tools:** `curl`, `openssl`, `tar`, `awk`, `sed`, `grep`, `mktemp` and `sha256sum`. Most
  distributions have them. The GitHub CLI (`gh`) is optional: with it the installer checks the
  release's signature; without it (or with a `gh` older than 2.49, which has no `gh attestation`)
  it says plainly that the signature was not checked.
- **Docker** (Docker Engine, rootful) with Compose v2 2.17 or newer. When Docker is missing, the
  installer offers to install it with Docker's own script and asks first.
- **Disk:** at least 5 GB free on Docker's folder and on `/var/lib`; 20 GB or more is
  recommended. Below 5 GB the installer stops.
- **Network:** the server must reach `github.com` (the release files, and Sandcrab's) and
  `ghcr.io` (the images). The installer checks both before it asks anything.
- **An address.** Either a domain name with two DNS records pointing at the server (one for the
  app, one for pages, for example `polvo.example.com` and `pages.polvo.example.com`) and ports 80
  and 443 open ([how](#open-ports-80-and-443)), or [Tailscale](#private-with-tailscale).

### Which servers get the sandbox

Polvo can start each agent run in a sandbox of its own, run by Sandcrab
([The sandbox](#the-sandbox)). The installer turns it on by default where the server supports it:

- x86_64, with glibc 2.39 or newer (Ubuntu 24.04, Debian 13 or later);
- systemd, rootful Docker (not rootless Docker, not Podman) and cgroup v2;
- no Sandcrab already installed by someone else;
- a release's own `install.sh`, which carries the versions to install. An install from a clone of
  the repository has no published sandbox image, so it is not offered there.

Elsewhere, including every arm64 server, Polvo runs with `users` isolation: each agent run gets
its own Linux user inside Polvo's container, behind a network filter of its own. The sandbox is
not offered on arm64 because Sandcrab's release and the sandbox image are built for x86_64 only.
[security.md](security.md#the-modes) explains what each mode protects.

**Memory.** Each sandbox takes 2 GB of memory by default, outside Polvo's own limit. On a server with less
than about 4 GB the sandbox is off by default, and you can still say yes. The exact line is
3.5 GiB of memory as the kernel reports it: a server sold as 4 GB reports a little less than 4
(the kernel keeps its share), so it is above the line and gets the sandbox by default. With the
sandbox, the installer sets how many agent runs may run at once (1 to 4) so that Polvo's own
limit plus 2 GB a run fits in the memory, at most 2: for example 1 run on a 4 or 8 GB server, 2
on 16 GB. To give each sandbox more, set `POLVO_SANDBOX_MEMORY_MB` (for example `4096`) in the
install folder's `.env` and run `sudo polvo sandbox repin` (or give it to the first install:
`POLVO_SANDBOX_MEMORY_MB=4096` in the installer's environment): the template takes the value, and it
is kept across `polvo upgrade`. A `POLVO_MAX_RUNS` you set yourself in `polvo.env` is never
changed.

## Install

As root on the server:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh | sudo bash
```

`latest` is the newest published release. Drafts and pre-releases are never served there: the
release workflow marks every version with a pre-release part (`0.2.0-rc.1`) as a pre-release.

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

Before the first question it only reads: the processor, Docker, the free disk, whether
`github.com` and `ghcr.io` answer, and whether the ports are free. Then one question at a time:

1. `What URL should your Polvo be reachable from? (example: localhost, or polvo.example.com)
   [localhost]`. A bare name such as `polvo.example.com` becomes `https://polvo.example.com`.
   `http://` is refused for anything but `localhost` and `127.0.0.1`, because sign-in needs HTTPS
   on any other address. Give the address only: no path, no user name, no IPv6 address.
2. `Published pages need an address of their own. Pages URL: [<default>]`. The default is worked
   out from the first answer: `https://pages.polvo.example.com` for a domain; the same name on port
   8443 for a Tailscale name (`*.ts.net`) or an IP address; `http://localhost:4430` (the pages
   port) for `localhost`. It must not be the same address as the app.
3. `Run each agent run in its own Sandcrab sandbox? [Y/n]`. Asked only on a server that supports
   it ([above](#which-servers-get-the-sandbox)); elsewhere one sentence says why not, and the
   install goes on with `users` isolation. Below about 4 GB of memory a sentence says so first, and
   the question is `[y/N]`. With `--sandbox no` nothing about the sandbox is checked or asked.

Each address question takes five tries, then stops. It also checks the DNS records of both names
and warns (it does not stop) when a name has no record yet, points somewhere other than this
server, or is an IP address (most proxies need a name to get a certificate).

Then it shows one summary, for example:

```text
Polvo <version> will be installed:
  URL         https://polvo.example.com       -> 127.0.0.1:4420 on this server
  Pages       https://pages.polvo.example.com -> 127.0.0.1:4430
  Isolation   Sandcrab sandboxes (one per agent run)
  Files       /opt/polvo (settings and secrets, readable by root only)
  Command     /usr/local/bin/polvo -> /opt/polvo/bin/polvo
  Data        /var/lib/polvo, /opt/polvo-harness
  Sandcrab    <version>: /usr/local/bin/sandcrab, /etc/sandcrab, /var/lib/sandcrab,
              /srv/sandcrab-scratch, the systemd service sandcrab-server; the template
              image ghcr.io/polvera-org/polvo-isolation, pinned by digest
```

and asks `Go ahead? [Y/n]`. Nothing changes before that answer. When Docker is to be installed, the
summary says so too.

### Flags

| Flag | What |
| --- | --- |
| `--public-url <url>` | Answer 1: `localhost`, a name (`polvo.example.com`), or `https://<name>[:port]` |
| `--pages-url <url>` | Answer 2 |
| `--sandbox yes\|no` | Answer 3. `yes` on a server that cannot run the sandbox stops before any change (exit 1), and says why |
| `--yes` | Take the defaults and the summary without asking. It never installs Docker |
| `--install-runtime=get-docker` | Your consent to install Docker with Docker's script when it is missing |
| `--port <n>`, `--pages-port <n>` | The ports Polvo listens on, on `127.0.0.1` (default 4420 and 4430) |
| `--dry-run` | Print every action and change nothing |

`--dir` and `--postgres` are refused on a server install: it lives in `/opt/polvo`, on SQLite.
Every other flag is in [deploy/workspace](../deploy/workspace/README.md#flags).

### With no terminal

With no terminal (in a script, with `--json`, or with `POLVO_NONINTERACTIVE=1`) nothing is asked.
Every default is taken and your flags override them; a busy port is swapped for the next free one.
Docker is installed only with `--install-runtime=get-docker`. The setup code is not printed, only
the command to read it ([Claim your Polvo](#claim-your-polvo)), because unattended logs are often
kept. The same holds in a terminal whose output goes to a file (`| tee install.log`): the code is
printed only when both the output and the errors go to the terminal.

**Exit 7 after `--sandbox yes`.** When you asked for the sandbox by name and it could not be turned
on, Polvo is installed and running with `users` isolation, and the installer exits 7 so a script
does not take it for a sandboxed install. In a terminal, and without `--yes`, it asks `Continue
without the sandbox? [y/N]` instead: only `y` or `yes` gives exit 0; `n`, Enter or no answer gives
exit 7. `--yes` does not answer this question. When the sandbox was only the default, the same
failure is a warning and the exit is 0. Either way, `sudo polvo sandbox status` says which isolation runs.

When Polvo does not come back on `users` either (it does not start, or its wall check fails and
`polvo` stops it), that is no fallback: the installer stops there with exit 1, or 5 when the stack
was stopped, and prints no final block.

| Exit | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Failed (the message says where) |
| 2 | Bad usage: a flag or a value it refuses |
| 3 | No usable Docker (missing, not consented to, or not running) |
| 4 | Docker was installed and needs a step of yours before a second run |
| 5 | The isolation check failed: the walls between agents did not hold, and the stack was stopped |
| 6 | Something of that name (a Compose project, a volume, a data folder) is not this install's |
| 7 | Running on `users` isolation although `--sandbox yes` asked for the sandbox |

### What it changes on the server

| Where | What |
| --- | --- |
| `/opt/polvo` | The install: compose files, settings (`.env`) and secrets (`polvo.env`), readable by root only, the `polvo` command in `bin/`, the release's Sandcrab files in `sandcrab/`, and later `backups/` and `rollback/` |
| `/usr/local/bin/polvo` | A link to `/opt/polvo/bin/polvo`. When something else is already there, it is left alone and the installer says so |
| `/var/lib/polvo` | Polvo's data: the database, repositories, memory, pages |
| `/opt/polvo-harness` | The agent CLIs you install from the app |
| Docker | The Polvo image and Postgres for test databases, pulled; Polvo's containers (`workspace`, `test-db`) and network, in the Compose project `polvo-ws`. No Docker volume: the data is in the two folders above |
| With the sandbox | Sandcrab: `/usr/local/bin/sandcrab`, `/usr/local/lib/sandcrab/crabd`, `/etc/sandcrab`, `/var/lib/sandcrab`, `/srv/sandcrab-scratch`, the systemd service `sandcrab-server` (its unit and a drop-in in `/etc/systemd/system/`), and the sandbox image `ghcr.io/polvera-org/polvo-isolation`, pulled by digest |
| Only when you agreed | Docker Engine, through Docker's own script |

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

For a domain name, in a terminal, with the sandbox on, the end looks like this:

```text
Polvo <version> is running.

  URL        https://polvo.example.com          (served by Polvo on 127.0.0.1:4420)
  Pages      https://pages.polvo.example.com    (127.0.0.1:4430)
  Isolation  Sandcrab: each agent run starts in a sandbox of its own
  Install    /opt/polvo   (the command: polvo)

WARNING: this Polvo is not claimed yet.
Until you claim it, anyone who can reach https://polvo.example.com can open its
setup page, and whoever enters the setup code becomes its owner. Claim it as
soon as the address works.

  Claim it at   https://polvo.example.com/welcome#code=<the code>
                (the link carries the setup code; later: sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env)

Next:
  1. Put a reverse proxy with TLS in front of the two ports above:
     https://github.com/polvera-org/polvo-bot/blob/v<version>/docs/install.md#reverse-proxy-and-tls
     To keep Polvo private instead, use Tailscale:
     https://github.com/polvera-org/polvo-bot/blob/v<version>/docs/install.md#private-with-tailscale
  2. Open the claim link: it fills in the setup code.
  3. On your phone, open https://polvo.example.com and add it to the Home Screen
     (iPhone: Share, Add to Home Screen; Android: Install app).
```

What changes in other cases:

- **`localhost`:** the URL line ends `(on this server only)`, the warning says "anyone who can
  reach port 4420 on this server", and step 1 is the SSH tunnel instead of the proxy. There is no
  step 3, because a phone cannot use `localhost`:

  ```text
  Next:
    1. From your computer: ssh -L 4420:127.0.0.1:4420 -L 4430:127.0.0.1:4430 <you>@<this server>
    2. Open the claim link: it fills in the setup code.
  ```

- **`users` isolation:** `Isolation  users: each agent run has its own user inside Polvo's
  container`. When the sandbox could not be turned on: `Isolation  users (the sandbox could not be
  turned on: <why>; sudo polvo sandbox on)`. On a repair, where the server supports the sandbox,
  one more line under it: `The sandbox is off, and this server supports it: sudo polvo sandbox on`.
- **No terminal** (or the output going to a file): the claim link has no code in it, then `Setup
  code    not printed without a terminal; read it with:` and the `sudo grep` line, and step 2 reads
  `Open the claim URL and enter the setup code.`
- **Already claimed** (a repair): the block stops after the `Install` line.

The ports are the ones the installer used; when it chose others, use those in your proxy.

### Run it again

Running the command again finds the install in `/opt/polvo`:

- **The same version:** it shows the URL, pages URL and isolation it has, and offers to repair
  (`Repair? [Y/n]`): the files again, a start and a check. It changes no setting.
- **A newer release:** it offers the upgrade (`Upgrade <old> -> <new>? [Y/n]`) and hands over to
  `polvo upgrade` ([Upgrade and roll back](#upgrade-and-roll-back)). `--public-url`, `--pages-url`
  and `--sandbox` are refused on that run: upgrade first, then give them on a run of their own.
- **An older release:** it refuses, and names `polvo rollback` as the way back. Release candidates
  count as older than their release: `0.2.0-rc.1` < `0.2.0-rc.2` < `0.2.0`.
- **With `--public-url`, `--pages-url` or `--sandbox`:** it lists what changes, asks `Go ahead?
  [Y/n]`, applies it, restarts and checks. A new `--public-url` without `--pages-url` takes the
  pages address worked out from it. `--sandbox no` leaves the Sandcrab service installed.
- **After a stop half-way** (Ctrl-C, a lost SSH session): run it again. Each step checks what is
  already there. If the stop came after the settings were written, the second run is a repair
  and does not ask about the sandbox again: where the server supports it, its end says the sandbox
  is off in one line. Turn it on with `sudo polvo sandbox on` if you wanted it.

## Reverse proxy and TLS

The proxy listens on ports 80 and 443, gets the certificates, and forwards each name to its port on
`127.0.0.1`:

| Name | Forwarded to |
| --- | --- |
| `polvo.example.com` (your URL) | `127.0.0.1:4420` |
| `pages.polvo.example.com` (your pages URL) | `127.0.0.1:4430` |

Use the ports the installer printed at the end, if it chose others. Both names need a DNS record
pointing at the server before the proxy can get certificates.

### DNS records

Give each name an `A` record with the server's public IPv4 address. Add an `AAAA` record only when
the server answers on ports 80 and 443 over IPv6 too. Let's Encrypt
[always tries IPv6 first](https://letsencrypt.org/docs/ipv6-support/) when a name has an `AAAA`
record, and falls back to IPv4 only when the IPv6 connection times out: an `AAAA` record that
points at another machine, or at a server whose IPv6 is refused or answered by something else,
makes the certificate fail.

### Open ports 80 and 443

The proxy needs ports 80 (for the certificate check and the redirect) and 443 open from the
internet. Polvo's own ports stay closed: they listen on `127.0.0.1` only. When the server runs
`ufw`:

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp     # optional: HTTP/3 (Caddy)
sudo ufw status
```

Open the same ports in your provider's firewall (often called a security group or a cloud
firewall), if it has one: a server can have both, and either one closed means no certificate.

Caddy also serves HTTP/3, over UDP port 443. With only TCP 443 open, browsers use HTTP/2 instead,
with no error; open UDP 443 as well to use HTTP/3.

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
sends Polvo's live updates (server-sent events) to the browser as they come. It also redirects
`http://` to `https://`. Polvo sets its own security headers, HSTS included, behind any proxy
([security.md](security.md#the-apps-response-headers)). With the ports open, Caddy had
certificates for both names within seconds of the reload on a clean Ubuntu 24.04 server;
`sudo journalctl -u caddy` shows how it went.

A name that is not in the Caddyfile gets an empty page from Caddy, not Polvo's own refusal.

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
- **The setup code:** printed once at the end of the install, when it ran in a terminal, inside the
  claim link after `#` (`https://polvo.example.com/welcome#code=<the code>`). A browser never sends
  the part after `#` to the server or to a proxy's log; the setup page reads the code into its
  field and takes it out of the address at once. The link you opened can still sit in the
  browser's history; that is harmless, because the code stops working once Polvo is claimed.
  Opened without it, the page asks for the code on its first screen. To read it again:

  ```sh
  sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env
  ```

**Until you claim it**, anyone who can reach your URL can open the setup page and see which agent
CLIs the server has. Nobody can claim it without the setup code: a wrong code is refused, and tries
are rate-limited. The code works once: after the claim, setup answers that Polvo is set up already.
So claim it as soon as the address works. Behind Tailscale only your tailnet can reach the page.

Setup then asks for your account and your main agent (its team is one **Change** away), then
connects a program and says hi: [onboarding.md](onboarding.md).

## Install it on your phone

Polvo works as an app on your phone's Home Screen (a progressive web app). That needs an `https://`
address: the proxy or Tailscale above. Over `localhost` it works only in a browser on the computer
with the SSH tunnel.

- **iPhone or iPad:** open your URL in **Safari**, tap **Share**, then **Add to Home Screen**, then
  **Add**. Open Polvo from the Home Screen icon from then on.
- **Android:** open your URL in Chrome, then choose **Install app** in the browser's menu.

**Notifications.** In the app, open **Settings › Notifications** on each device and choose **Turn
on notifications**. On an iPhone this works only from the Home Screen icon. The server needs a
key pair for them. The installer makes it once, when the URL is `https://`; with `localhost` it
makes none, and a later run that gives an `https://` URL makes it then. When it could not, the
screen says "Off on this server", and [notifications.md](notifications.md#for-admins) says how to
make the keys.

## The sandbox

The `polvo sandbox` commands manage Sandcrab, the service that starts each agent run in a sandbox
of its own. Run them as root:

| Command | What it does |
| --- | --- |
| `sudo polvo sandbox status` | One line: `state=on\|off supported=yes\|no sandcrab=<version\|none> template=<digest\|none>` |
| `sudo polvo sandbox check` | Says whether this server can run the sandbox (exit 0), and if not, why (exit 10) |
| `sudo polvo sandbox on` | Installs Sandcrab at the version this release pins, starts its service, switches Polvo to it, restarts Polvo and checks it. Before it installs Sandcrab it asks; `--yes` answers, and with no terminal `--yes` is required |
| `sudo polvo sandbox off` | Switches Polvo back to `users` isolation, restarts it and checks it. Sandcrab stays installed |
| `sudo polvo sandbox repin` | Brings Sandcrab and the sandbox image to this release's versions, with Polvo stopped meanwhile. Upgrades and rollbacks run it for you. With the sandbox off it does nothing |

`on`, `off` and `repin` restart Polvo, which ends the agent runs in flight. Running `on` twice is
safe: each step checks what is there first. The Sandcrab archive is installed only when its sha256
is the one the release pins, and the sandbox image is pulled by the digest the release pins.

**When it cannot be turned on**, Polvo stays on, or goes back to, `users` isolation (restarted and
checked when it had switched already), the service is stopped again if this run started it, and
one sentence names the step that failed (exit 11):

```text
The sandbox could not be turned on: <the step and why>. Polvo runs with users isolation. Fix that and run: sudo polvo sandbox on
```

When going back fails too, it is not reported as running on `users`: when Polvo does not start
again the stack is stopped and the sentence says `Polvo did not start again on users isolation
either, so the stack was stopped` (exit 1), and when
its wall check fails on `users` the stack is stopped, so no agent runs without checked walls
(exit 5).

**How many agent runs at once** (`POLVO_MAX_RUNS` in `polvo.env`) follows the isolation: `on`
lowers it so that `POLVO_SANDBOX_MEMORY_MB` (2 GB by default) a sandbox fits beside Polvo's own limit (1 run on an 8 GB server), and `off`
or a fallback to `users` raises it again (4 runs there), by the installer's own formula. It changes
only the value the installer or `polvo` wrote, which `.env` records in `POLVO_MAX_RUNS_AUTO`; a
value you set by hand in `polvo.env` stays as it is. When `on` keeps one above what the formula
gives (or the app's default of 4, with none set), it says so in one warning line.

On a server that does not support it, `check` and `on` say why in one sentence (exit 10), ending
`…, so each agent run will use users isolation instead: its own user inside Polvo's container.`

The sandbox needs Polvo's data in host folders, which is how this server install keeps it. An
install made as a normal user keeps its data in Docker volumes and cannot turn it on.

More on Sandcrab itself: [deploy/sandcrab](../deploy/sandcrab/README.md) and
[security.md](security.md#sandcrab-sandboxes-one-per-harness-run).

## Agent harnesses

A harness is the coding agent an agent runs on. Claude Code is the one switched on from the
start; the others are off until you switch them on under **Plugins**. The agent CLIs you install
from a harness's page go into `/opt/polvo-harness`.

### crabagent

crabagent is Sandcrab's own coding agent. It is off until you switch it on:

- **Install crabagent** on its plugin page puts the version this release pins (Sandcrab's static
  Linux build, `amd64` and `arm64`) in `/opt/polvo-harness/crabagent/current/crabagent`, like the
  other agent CLIs: the download is checked against the archive's and the binary's pinned sha256,
  then `crabagent --version` runs as the check user with no network before it is switched in.
  `POLVO_HARNESS_AUTO_INSTALL=crabagent` installs it at start. `POLVO_CRABAGENT_BIN` in
  `polvo.env`, or the plugin's **crabagent binary** setting, runs another binary instead.
- The installed binary is reachable in both isolations: as the run user, and inside the run's
  Sandcrab sandbox, which mounts `/opt/polvo-harness` read-only.
- By default it runs inside Polvo's own isolation, like any other agent CLI: as the space's run
  user (`POLVO_ISOLATION=users`) or in the run's Sandcrab sandbox (`POLVO_ISOLATION=sandcrab`, the
  strongest). Its file and command tools run in its own process, so that isolation is its whole
  boundary (see [security](security.md#crabagent-tools-in-its-own-process)). With
  `POLVO_ISOLATION=none` there is no run user and it refuses to run; choose `libkrun` or `docker`
  under **Advanced** there, which make a sandbox of crabagent's own and need `/dev/kvm` or the
  Docker socket.
- Only providers Polvo's model proxy reaches (OpenRouter, OpenAI, OpenCode, Anthropic) run with
  Polvo's isolation: crabagent never holds the key, only a per-run token.
- Its key is the **API key** of the **Model provider** chosen in its settings (OpenRouter by
  default), billed per use: runs count against your budgets like any other API key.

What it needs on the computer, every setting and what was checked against the real binary:
[packages/plugins/crabagent](../packages/plugins/crabagent/README.md).

## Upgrade and roll back

```sh
sudo polvo upgrade
```

With no version, it upgrades to the newest published release, pinned by the image digest that
release's `install.sh` carries. On a release candidate (a version such as `0.1.0-rc.1`) the newest
release counts release candidates too. When you are on it already, it says so and changes nothing.
Running the install command again does the same, after asking. To pick a release, such as a
release candidate: `sudo polvo upgrade <version>` (for example `sudo polvo upgrade 0.2.0-rc.1`).
It reads that release's `install.sh` without running it and takes the image digest from there, the
same way as with no version; a release with no `install.sh`, one that names another version, or
one that pins no digest is refused and nothing changes. This needs a `polvo` newer than 0.2.2; on
0.2.2 and older, give the digest from the release notes: `sudo polvo upgrade <version> --digest
sha256:<digest>`. `sudo polvo upgrade <the version you are on>` changes nothing; to repair an
install, run the install command again.

An upgrade first makes a backup into `/opt/polvo/backups/`, keeps a copy of the current files, and
pulls the new image before it stops anything. When the new version does not start or does not pass
its checks, the previous one comes back by itself. With the sandbox on, Polvo is stopped after the
pull, and Sandcrab and the sandbox image are brought to the new release's versions. Sandcrab is
never downgraded: a newer one already installed stays.

**When that step fails, the upgrade still finishes**, on `users` isolation, and exits 0. It prints
one warning: `The sandbox could not be re-pinned: <why>. Polvo runs with users isolation. Fix that
and run: sudo polvo sandbox on`. So after every upgrade, check:

```sh
sudo polvo sandbox status       # state=on when the sandbox is still on
```

**Pre-releases** are builds of the next version's branch, made on every change to it, for
testing before the release: `sudo polvo upgrade --branch v0.5.0` takes the newest. Pre-releases
contain in-flight features that are guaranteed to introduce more bugs to your experience. Stick to
the official releases if you want the most stable version of Polvo. They only go forward: from a
pre-release, `sudo polvo upgrade` waits for the official release, and the way back before that is
restoring the backup the upgrade took. A server on 0.4.0 needs one step first
([deploy/workspace/README.md, "Pre-releases"](../deploy/workspace/README.md#pre-releases)).
`polvo upgrade --branch` installs a build only once its signature is checked, which needs the
GitHub CLI (`gh`) 2.49 or newer on the server. The install also puts a `polvo-update` service in
place, for the app's update screen in a later change; until then it runs only a request written by
hand ([deploy/workspace/README.md, "Updates from the app"](../deploy/workspace/README.md#updates-from-the-app)).

To go back to the version before the last upgrade:

```sh
sudo polvo rollback
```

It puts the previous files and image back. The isolation stays as it is now: a sandbox you turned
on since the upgrade stays on (and the previous sandbox image is pinned again), one you turned off
stays off. The Sandcrab program is not rolled back. Database changes (migrations) the new
version made are not undone. The backup taken before the upgrade holds the database as it was:
`sudo polvo restore <that file> --force` puts it back. It is in `/opt/polvo/backups/`, named
`pre-upgrade-<old>-to-<new>-<time>.tar` (with `-2`, `-3` and so on before `.tar` when that name
was taken).

The details of each step: [Upgrade](../deploy/workspace/README.md#upgrade).

## Uninstall

```sh
sudo bash /opt/polvo/install.sh --uninstall
```

It runs `polvo uninstall`, then removes the link `/usr/local/bin/polvo`, and only when it points to
`/opt/polvo/bin/polvo`. `sudo polvo uninstall` alone does the same but leaves the link.

`polvo uninstall` stops and removes Polvo's containers and network. When Polvo installed Sandcrab,
it also removes the Sandcrab service and its files; a Sandcrab someone else installed is left
alone. The sandbox image stays in Docker.

It does not delete your data, and asks nothing about it: the data is in host folders, not Docker
volumes, and `polvo` never deletes a host folder. It prints what to remove by hand instead. To
delete the data, which cannot be undone:

```sh
sudo rm -rf /var/lib/polvo /opt/polvo-harness
```

The settings and secrets stay in `/opt/polvo`, and so do the backups, in `/opt/polvo/backups/`:
removing the folder deletes them too, so copy what you want to keep first. A backup holds the
database and `/var/lib/polvo`, less, among other things, what can be made again: the tools agents
installed, and the pull requests' review caches in `untrusted-cache/`, which can reach gigabytes
and which the next review builds again. Without `--include-secrets` it also leaves out the agents'
sign-in files, which cannot be made again. The full list is in
[Backup and restore](../deploy/workspace/README.md#backup-and-restore).
`CREDENTIALS_MASTER_KEY` in `/opt/polvo/polvo.env` is the only key to the
saved logins in a backup made without `--include-secrets`, so keep a copy of it too. Then:

```sh
sudo rm -rf /opt/polvo
sudo rm /usr/local/bin/polvo     # only if you used polvo uninstall alone
```

Remove the proxy's site, or `tailscale serve`'s entries, yourself.

## Troubleshooting

The installer prints its own lines as `FAILED: …` or `WARN: …`, and a flag it refuses as
`install.sh: … (install.sh --help)` (exit 2). The `polvo` command prints `polvo: ERROR: …` or
`polvo: WARN: …`.

| What you see | What it means, and what to do |
| --- | --- |
| `no container runtime. Install one, or run again with --install-runtime=get-docker (your consent to install it)` | There is no Docker and no terminal to ask. Install Docker yourself, or give that flag. Nothing was changed |
| `the docker CLI works but Compose v2 (2.17.0 or newer) is missing: …` | Install the Docker Compose plugin, then run the command again |
| `port 4420 on 127.0.0.1 is in use by something else (it is left alone); 4421 is free` | Another program has the port. Take the free one, and use the ports printed at the end in your proxy |
| `the armv7l processor is not supported (arm64 and amd64 only)` | Polvo runs on x86_64 and arm64 servers only |
| `Sandboxes are not offered on Linux arm64 yet, so each agent run will use users isolation instead: …` (or another reason before the comma) | Polvo is installed and runs with `users` isolation. See [Which servers get the sandbox](#which-servers-get-the-sandbox) |
| `--sandbox yes, but: <why>. Nothing was changed. …` | You asked for the sandbox on a server that cannot run it. Run again without `--sandbox yes` |
| `3 GB free on /var/lib; Polvo needs at least 5 GB (20 GB recommended)` | Free some disk, then run the command again. Nothing was changed |
| `cannot reach ghcr.io, where Polvo's image is. Check this server's outbound network or DNS, then run this again.` | The server cannot reach GitHub's registry (or `github.com`, for the release files: `cannot reach github.com, where Polvo's release files are. …`). Check its firewall and DNS |
| `--public-url: http://polvo.example.com would not work: sign-in needs https on any address other than localhost. …` | Give the `https://` address your proxy will serve, or the bare name |
| `the image could not be pulled (see above). Nothing was started; volumes were not created` | The download stopped. Run the command again; it repairs |
| `took over a stale lock: pid …, which held it, no longer runs (killed or crashed)` | A warning after an interrupted run. The install goes on |
| `/var/lib/polvo exists, is not empty, and no polvo install here recorded it. …` | Data that is not this install's is in the way (exit 6). Polvo never takes it over. Move it away, then run the command again |
| `/opt/polvo exists, is not empty, and is not a polvo install. …` | Files that are not a polvo install are in `/opt/polvo` (exit 6). A server install lives only there: move them away, then run the command again |
| `/opt/polvo holds a polvo install that is not a server install …` | An install made another way is in `/opt/polvo` (exit 6). Moving it to a server install is not supported |
| `--postgres is not offered on a server install in this release: …` | The server install uses SQLite only, for now |
| `polvo <old> is installed here and this is <new>: upgrade first …` | Run the command again without `--public-url`, `--pages-url` and `--sandbox`, then with them |
| `the sandbox could not be turned on: <why>. Polvo runs with users isolation. …` | See [The sandbox](#the-sandbox). Polvo runs. Fix the step named, then `sudo polvo sandbox on` |
| `the Sandcrab archive does not match the sha256 this release pins; not installed` | The download is not the file the release names. Polvo stays on `users`. Try again later; if it repeats, report it |
| `The sandbox could not be re-pinned: <why>. Polvo runs with users isolation. …` | After an upgrade or a rollback. Polvo runs on `users`. Fix the step named, then `sudo polvo sandbox on` |
| `polvo: ERROR: cannot download https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh to find the newest release: …` | `polvo upgrade` found no published release, or the server is offline. Nothing was changed. On 0.1.0-rc.1 this is expected: its `polvo` reads only `latest`, which serves no release candidate. Run the newer release's install command instead (`…/releases/download/v<version>/install.sh \| sudo bash`), or `sudo polvo upgrade <version> --digest sha256:<digest>` from its release notes |
| `polvo: ERROR: cannot download https://github.com/polvera-org/polvo-bot/releases/download/v<version>/install.sh to find the digest of <version>: …` | `polvo upgrade <version>`: no release `v<version>` is published, or the server is offline. Nothing was changed. Check the version on the releases page, or give the digest from its release notes: `sudo polvo upgrade <version> --digest sha256:<digest>` |
| `the isolation self-test failed on this runtime … so the API refused to run and the stack was stopped` (or `the isolation check failed on this runtime …, so polvo was stopped`) | The walls between agents did not hold (exit 5). `sudo polvo logs workspace` and `sudo polvo doctor` say more |
| `polvo sandbox on failed its isolation check on users isolation too, so agents would not be walled off; …` | Neither the sandbox nor `users` passed the wall check (exit 5). polvo's line above says whether it stopped the stack; if not, `sudo polvo stop`. `sudo polvo doctor` says more |
| `polvo sandbox off failed its isolation check; …` | A second run with `--sandbox no`: `users` did not pass the wall check (exit 5). polvo's line above says whether it stopped the stack. `sudo polvo doctor` says more |
| `polvo sandbox on failed with exit 1, and Polvo is not known to run on verified walls …` | The sandbox failed and Polvo did not start again on `users`. `sudo polvo status` and `sudo polvo logs workspace` say more |
| `/usr/local/bin/polvo: Permission denied` | The install is root's: run `sudo polvo …` |
| `WARN: NOT verified: this gh (gh version 2.45.0) has no attestation command (gh 2.49 or newer has), …` | A `gh` older than 2.49, such as Ubuntu 24.04's own package. The install goes on; the files were checked against the checksums in `install.sh`, which catches a broken download but not a changed release. To check the signature, install a current `gh` from [cli.github.com](https://cli.github.com) and run the command again |
| `Docker runs, but this user cannot reach it (permission denied on its socket): …` | You ran the installer without `sudo`, as a user outside the `docker` group, so it tried an install for that user. For a server install run it as root: `… \| sudo bash` |
| `still starting (60 s so far): the first start runs the database migrations, …` | Normal on a slow or small server: the first start can take minutes. Polvo waits up to `POLVO_START_PERIOD` (in `/opt/polvo/.env`, 600 s by default), then three failed health checks |
| `polvo did not start, so the stack was stopped …` | Read `sudo polvo logs workspace`. If it was still starting (migrations) when the time ran out, set a longer `POLVO_START_PERIOD` in `/opt/polvo/.env` (for example `900s`), then `sudo polvo start` |
| `polvo: ERROR: the stack did not become healthy. …` right after you pressed Ctrl-C | The wait was stopped, not Polvo. `sudo polvo status` says whether it is up |
| The browser shows `This server does not answer for that address.` | The proxy sent a host name Polvo does not know. Check `Host $host` (nginx), and that the names in the proxy are your URL and pages URL |
| An empty page, behind Caddy | The name you opened is not in the Caddyfile. Use the names in it, or add the name |
| No certificate: Caddy's log (`sudo journalctl -u caddy`) shows a timeout or a refused connection for the name | Ports 80 and 443 are closed in the server's firewall or the provider's ([Open ports 80 and 443](#open-ports-80-and-443)), or the name's DNS points elsewhere: check its `A` record, and any `AAAA` record ([DNS records](#dns-records)) |
| Sign-in does not stick | The address is not `https://`. Sign-in needs HTTPS on anything but `localhost` |

`sudo polvo status`, `sudo polvo logs workspace` and `sudo polvo doctor` show the state of the
install. `sudo polvo verify` runs the isolation check again.
