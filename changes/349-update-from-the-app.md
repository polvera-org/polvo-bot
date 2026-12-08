---
section: Server install
---
**Update from the app.** Settings › Updates shows this install's version, the newest official
release and, on a server install with the `polvo-update` helper, updates to it after a confirm:
the page follows the steps, the restart, and says how it ended (updated, did not start, or went
back by itself, with the backup's name and the log). Under Advanced, "Show pre-releases" lists
each version branch's newest build for testing, behind a warning. Only the install's owner sees
it (`GET/POST /api/instance/update`, `GET /api/instance/update/prereleases`). An install without
the helper gets the `sudo polvo upgrade` command to run on the server instead.
