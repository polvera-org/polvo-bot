---
section: Server install
---
**The server side of updates from the app.** A server install puts the `polvo-update` systemd
units in place: when a request is written to `/var/lib/polvo/ops/upgrade/request`,
`polvo update-request` runs the upgrade as root and reports its progress in
`/var/lib/polvo-update/status.json`, read-only in the container. The app's update screen that
writes the request comes in a later change; until then a request is written by hand. Not
installed when `/var/lib/polvo-update` is on another filesystem than `/var/lib/polvo`.
`/api/about` names the build (`build`, the commit) and reports a pre-release's version.
