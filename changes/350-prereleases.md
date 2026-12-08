---
section: Server install
---
**Pre-releases of the next version.** Every change to a version branch (`v0.5.0`) is built,
tested and signed as a pre-release, `prerelease-<version>` on GitHub with images tagged
`<version>` (`0.5.0-pre.<N>.g<commit>`), by the new `.github/workflows/prerelease.yml`; the newest
5 per branch are kept. `sudo polvo upgrade --branch v0.5.0 [--sha <commit>]` installs one, with
the same backup, checks and rollback as a release, except that its signature must be checked
(`gh` 2.49 or newer on the server); from a pre-release, an older version is
refused (exit 14) and the way back is the backup. A server on 0.4.0 switches once by running the
build's own `install.sh`. `polvo upgrade` now ends with its own exit codes: 12 rolled back, 13
no such build, 14 forward only (a rollback was 1).
