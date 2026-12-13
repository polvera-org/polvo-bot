---
section: Server install
issues: [572]
---
**A server install runs every agent run in a Sandcrab sandbox, with no other mode.**
`POLVO_ISOLATION=users` is no longer a mode for installs: on a server install `polvo` refuses it,
and `sudo polvo sandbox on` moves you to `sandcrab`, which is now the default when the setting is
unset. Where Sandcrab cannot run, the installer stops before any change and says why. `--sandbox no`
and `polvo sandbox off` are refused. A `polvo sandbox on` or re-pin that fails leaves the settings
as they were, stops Polvo and exits non-zero; an upgrade whose re-pin fails goes back to the
previous version. Without isolation (`POLVO_ISOLATION=none` with `POLVO_UNSAFE_NO_ISOLATION=1`),
Polvo runs only outside its container. An install made as a normal user (a Mac, Docker Desktop,
rootless Docker) works as before, without Sandcrab sandboxes, and says so.
