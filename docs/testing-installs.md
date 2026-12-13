# Testing an install in VMs

How to test the server install ([install.md](install.md)) on clean machines before a release is
published, or after a change to `deploy/workspace/install.sh`, `polvo` or the compose files. The
script tests in `scripts/` run the installer against stubs; only a real machine shows what Docker,
systemd, Sandcrab, the kernel and a slow processor do with it. This is a contributor guide: none
of it is needed to install Polvo.

The lab is plain QEMU: [`deploy/vm-lab/vm`](../deploy/vm-lab/vm). Each VM is a copy-on-write
overlay on a pristine Ubuntu cloud image, so a reset gives a clean server in about 30 seconds, and
QEMU's user-mode network needs no bridge or firewall change on the host.

## The host

- Linux on x86_64 with KVM (`/dev/kvm`, and your user in the `kvm` group). Ubuntu or Debian: the
  script reads the arm64 firmware from `/usr/share/AAVMF`.
- A checkout of this repository: the commands below run `deploy/vm-lab/vm` from its root.
- Enough room for the VMs: about 4 GB of memory and 30 GB of disk for each x86_64 VM that runs the
  sandbox, and about 1.9 GB for the three images. The script holds all running VMs to a budget
  ([settings](#settings)), so a shared host (a check host, say) keeps room for its other work.
- `curl`, `ssh` and OpenBSD netcat (`nc -U`, for a clean shutdown), which Ubuntu ships, and the
  packages:

  ```sh
  sudo apt-get install -y --no-install-recommends \
    qemu-system-x86 qemu-system-arm qemu-utils qemu-efi-aarch64 cloud-image-utils
  ```

  They add no service, bridge, firewall rule or group. `qemu-system-arm` and `qemu-efi-aarch64`
  are only for arm64 VMs.

Everything the script makes is under `~/polvo-vms` (`POLVO_VMS_ROOT`): `images/` (the pristine
images, read-only), `keys/` (one SSH key for all VMs; it never leaves the host) and `vms/<name>/`
(the overlay, the cloud-init seed, the serial log).

### Settings

Each is an environment variable, read at every command; set it the same way for every command (in
your shell profile, say).

| Variable | Default | What |
| --- | --- | --- |
| `POLVO_VMS_ROOT` | `~/polvo-vms` | Where the images, the key and the VMs live |
| `POLVO_VMS_MAX_VMS` | `4` | How many VMs may run at once |
| `POLVO_VMS_MAX_MEM_MB` | `12288` | The memory of all running VMs together, in MB |
| `POLVO_VMS_MAX_CPUS` | `8` | The vCPUs of all running VMs together |
| `POLVO_VMS_SSH_PORT_BASE` | `2220` | The first host port for the VMs' SSH, on `127.0.0.1`; each new VM takes the next free one |
| `POLVO_VMS_LOWPORT_QEMU` | `/usr/local/lib/polvo-vms/qemu-system-x86_64-lowports` | The QEMU copy used for host ports below 1024 ([A public HTTPS test](#a-public-https-test)) |
| `POLVO_VMS_IMAGE_BASE_URL` | `https://cloud-images.ubuntu.com` | Where `vm images` downloads from (`<release>/current/` below it) |

On a shared host where something else uses ports from 2220 up, move the base, for example
`export POLVO_VMS_SSH_PORT_BASE=22200`. A VM keeps the port it was given when it was created.

## The commands

```sh
deploy/vm-lab/vm images                                  # all three: noble/amd64, jammy/amd64, noble/arm64
deploy/vm-lab/vm images noble/amd64                      # or only the ones named, as <release>/<arch>
deploy/vm-lab/vm create t-noble noble amd64 4096 2 30    # name, release, arch, memory MB, vCPUs, disk GB
deploy/vm-lab/vm start t-noble                           # waits for SSH
deploy/vm-lab/vm ssh t-noble                             # as ubuntu, passwordless sudo
deploy/vm-lab/vm reset t-noble                           # a fresh overlay: a clean server again
deploy/vm-lab/vm stop t-noble
deploy/vm-lab/vm destroy t-noble
deploy/vm-lab/vm list                                    # state, ports, the budget in use
```

Links named `vm-create`, `vm-start` and so on, next to the script or on your `PATH`, run the same
commands. SSH is forwarded from `127.0.0.1:2220` upwards (`POLVO_VMS_SSH_PORT_BASE`), one port a
VM. The SSH host key changes on every reset, so the script keeps no `known_hosts`.

`vm images` checks each image against Ubuntu's `SHA256SUMS` and downloads it again only when it
does not match, which happens when Ubuntu publishes a newer image. Each VM's disk is an overlay
that reads its image at every boot, so `vm images` refuses to replace an image while a VM is built
on it, and names those VMs: destroy them first, then create them again after. `vm create` refuses
a disk smaller than the image's own virtual size.

A VM can forward more ports, each bound to `127.0.0.1` unless an address is given:
`18080:80` (host 127.0.0.1:18080 to guest 80), `0.0.0.0:443:443` (public), or a raw QEMU rule
(`tcp:127.0.0.1:18080-:80`, `udp:...`).

The guests are Ubuntu with an `ubuntu` user, the lab key, passwordless sudo and password logins
off. They start without Docker, so the installer's own Docker path (`--install-runtime=get-docker`)
is tested every time.

## The test matrix

| VM | Image | Memory | What it covers |
| --- | --- | --- | --- |
| x86_64, sandbox | Ubuntu 24.04 amd64, KVM | 4 GB | The default server install with the Sandcrab sandbox. `-cpu host` passes nested KVM through, so `/dev/kvm` exists in the guest |
| x86_64, no sandbox | Ubuntu 22.04 amd64, KVM | 2 GB | A server that cannot run the sandbox: glibc 2.35 is below the sandbox's 2.39, so the server install stops before any change with that reason (#572) |
| arm64 | Ubuntu 24.04 arm64, emulated | 4 GB (a suggestion) | The arm64 image, and the sentence that the sandbox is not offered on arm64. Slow: see below |
| public HTTPS | Ubuntu 24.04 amd64, ports 80 and 443 forwarded | 4 GB, 2 vCPUs | The reverse proxy recipe with real certificates: [A public HTTPS test](#a-public-https-test) |

To test a release candidate, install it from its own URL: a pre-release is never served at
`releases/latest`, and its `install.sh` carries its version, so no `--version` is needed:

```sh
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/download/v<version>/install.sh | sudo bash
```

## What to check

Run each scenario from a fresh `reset`. Note the exit code of every run.

**A fresh install**, once in a terminal (`vm ssh <name>` gives one) and once without (`curl ... |
sudo bash -s -- --install-runtime=get-docker`, from a script or with no tty):

- the exit code, and the closing block as [install.md](install.md#when-it-ends) shows it;
- the setup code printed in a terminal, and only the `sudo grep` line without one;
- `sudo ss -ltnp`: Polvo's only new listeners are `127.0.0.1:4420` and `127.0.0.1:4430`;
- `sudo polvo status`, `sudo polvo verify` (exit 0) and `sudo polvo sandbox status`
  (`state=on` where the sandbox is supported, `supported=no` on 22.04 and arm64);
- `stat -c '%u:%g %a' /opt/polvo-harness` gives `60999:60999 755` (Polvo's user owns it, so the app
  can install agent CLIs there);
- with the sandbox: `sudo sandcrab --json doctor --server-config /etc/sandcrab/server.toml` reports
  `"ok": true`.

**Running it again and upgrading:**

- the same command again: `Repair? [Y/n]`, and `/opt/polvo/polvo.env` unchanged;
- a new `--public-url`: the change listed, the pages address worked out again, `verify` passes;
- `sudo polvo upgrade` and `sudo polvo upgrade <the installed version>`: both say there is nothing
  to do, and nothing is stopped;
- from the previous release: install it, then run the new release's install command; it upgrades
  in place (`polvo: upgrade <old> -> <new>`) and `.env` records `POLVO_PREVIOUS_VERSION`;
- `sudo polvo sandbox on --yes` (twice), `repin`; `sudo polvo sandbox off` is refused (the
  container has no mode without the sandbox) and changes nothing; a `reboot` with the sandbox on
  comes back healthy;
- `sudo bash /opt/polvo/install.sh --uninstall`, then the install again: a repair back to healthy.

**Refusals**, each with nothing changed:

- `--public-url http://<a name>`: exit 2;
- `--sandbox yes` on 22.04: exit 1, with the glibc sentence;
- a non-empty `/opt/polvo` that is not an install: exit 6 before any question and before Docker is
  installed.

**Tampering.** Serve the release files from a mirror inside the VM (an HTTPS server whose CA only
that VM trusts) and point the installer at it with `POLVO_RELEASE_BASE_URL` (and
`POLVO_SANDCRAB_BASE_URL` for Sandcrab's archive). A changed file with a regenerated `SHA256SUMS`,
a corrupted `SHA256SUMS` and a missing file must each be refused with exit 1; the untouched mirror
must pass.

**The signature with Ubuntu's own `gh`.** `sudo apt-get install gh` gives gh 2.45 on 24.04, which
has no `gh attestation`: the install must go on with one `WARN: NOT verified: ...` line. A current
gh ([cli.github.com](https://cli.github.com)) must verify the signature without a login.

**An agent CLI install** (optional): claim the instance, install Claude Code from the app, and
check `docker exec -u polvo polvo-ws-workspace-1 claude --version`. Do this only on a VM nobody
else can reach, and read the setup code inside the VM, never into a log.

## What we learned building the lab

- **arm64 is emulated, and about 25 times slower.** A boot takes 5 to 6 minutes. The first start
  of Polvo (its migrations) took about 4 to 5 minutes, which is why `POLVO_START_PERIOD` defaults
  to 600 s ([install.md](install.md#troubleshooting)). Timing on real arm64 hardware has not been
  measured.
- **The arm64 CPU model.** With QEMU 10.2 and the AAVMF 2025.11 firmware, `-cpu max` hung in the
  firmware and `cortex-a76` and `neoverse-n1` stalled at GRUB. `cortex-a72` (ARMv8.0, Ubuntu's arm64
  baseline) boots, so the script uses it.
- **Ports below 1024 without root.** QEMU runs as your user, and Linux keeps ports below 1024 for
  root. Rather than lowering `net.ipv4.ip_unprivileged_port_start` for every process, give
  `cap_net_bind_service` to a root-owned copy of QEMU used only by VMs that forward such a port
  (below). After a `qemu-system-x86` upgrade, copy it again and set the capability again.
- **IPv4 only.** QEMU's user-mode network forwards IPv4 only (it rejects an IPv6 host address in a
  forward), so a domain pointing at the lab must have an `A` record and no `AAAA`.
- **Every client is `10.0.2.2`.** The guest sees every connection as coming from the user-mode
  network's gateway, not the real client, so per-address limits see one visitor.
- **One file for every VM.** Fetch `install.sh` once and compare its sha256 with the release's
  `SHA256SUMS` before a run, so every VM tests the same file.

## A public HTTPS test

This exposes the host to the internet on ports 80 and 443 for the length of the test. Do it only on
a host you may open, and close it after.

1. DNS: two `A` records, for the app name and the pages name (`polvo.example.com`,
   `pages.polvo.example.com`), pointing at the host's public IPv4 address. No `AAAA` record: see
   [IPv4 only](#what-we-learned-building-the-lab).
2. On the host:

   ```sh
   sudo install -d -m 755 /usr/local/lib/polvo-vms
   sudo install -m 755 /usr/bin/qemu-system-x86_64 /usr/local/lib/polvo-vms/qemu-system-x86_64-lowports
   sudo setcap cap_net_bind_service=+ep /usr/local/lib/polvo-vms/qemu-system-x86_64-lowports
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   deploy/vm-lab/vm create t-web noble amd64 4096 2 30 0.0.0.0:80:80 0.0.0.0:443:443
   deploy/vm-lab/vm start t-web
   ```

   Open the same ports in the provider's firewall too, if it has one.
3. In the VM: install with `--public-url https://polvo.example.com`, then follow
   [Caddy](install.md#caddy) as written. Caddy got certificates for both names within seconds of
   the reload.
4. From another machine: a valid certificate on both names, `http://` redirected to `https://`,
   `/`, `/welcome`, `/manifest.webmanifest`, `/sw.js` and `/health` answering through the proxy, and
   only ports 80 and 443 open on the host's public address.
5. Claim it, or destroy it, soon: until it is claimed, anyone who reaches the address and has the
   setup code can claim it. Read the code inside the VM only:
   `deploy/vm-lab/vm ssh t-web sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env`.

Caddy also offers HTTP/3 on UDP port 443 (`alt-svc: h3=":443"`). The forward and the `ufw` rule
above are TCP only, so browsers use HTTP/2; nothing breaks. Add `udp:0.0.0.0:443-:443` and `sudo
ufw allow 443/udp` to test HTTP/3 too.

Close it after:

```sh
deploy/vm-lab/vm destroy t-web
sudo ufw delete allow 80/tcp
sudo ufw delete allow 443/tcp
sudo rm -rf /usr/local/lib/polvo-vms
```

## Remove the lab

```sh
root=${POLVO_VMS_ROOT:-$HOME/polvo-vms}
for c in "$root"/vms/*/config; do
  [ -f "$c" ] && deploy/vm-lab/vm destroy "$(basename "$(dirname "$c")")"
done
rm -rf "$root"
sudo apt-get purge -y qemu-system-x86 qemu-system-arm qemu-utils qemu-efi-aarch64 cloud-image-utils
sudo apt-get autoremove --purge -y
```

Check `apt-get -s autoremove` first: it also lists anything else already orphaned on the host.
