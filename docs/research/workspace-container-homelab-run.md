# Workspace container: full run on the homelab (2026-11-19)

The first full verification of `feat/workspace-container` on Linux Docker and amd64, and on
Node 26. Run at commit `e2ec2fe` (the test suites at `c9450ff`, one commit earlier; the commit
between them changes one test file).

**Where:** the homelab, Docker Engine 29.9.3 (rootful), x86_64, kernel 7.0.0-42, cgroup v2. In its
own folder (`~/polvo-run`), with Node 26.12.0 and pnpm 10.30.3 unpacked there (checksum of the
Node tarball verified; no sudo, nothing system-wide), a throwaway Postgres
(`pgvector/pgvector:0.8.0-pg17`, tmpfs data, loopback port 5540) and the isolation suite's own
Compose project (`polvo-isolation`, ports 4820/4830, subnet 172.30.48.0/24). The live Polvo
service, `~/src/polvo-bot` and `/var/lib/polvo` were not touched.

## Results

| Step | Command | Result |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | pass |
| Build | `pnpm turbo run build --force` | 20 of 20, none cached |
| Typecheck | `pnpm typecheck` | 37 of 37 |
| Lint | `pnpm lint` | 0 errors (353 warnings) |
| Tests | `TEST_DATABASE_URL=… POLVO_REQUIRE_TEST_DB=1 pnpm test` | 38 of 38 tasks |
| Isolation | `node scripts/test-isolation.mjs --no-build --no-image-build` | pass: engine 100, Cursor plugin 7, API 12, plus the entrypoint checks |

Test counts of note: web 768, engine 606 (59 skipped: the isolation files, which only run in the
container), API 338 (12 skipped, the same), Cursor plugin 304 (7 skipped, the same), ui 428,
www 134, kernel 227, workspaces 125.

## What this run found

1. **Web tests under Node 24 and later.** 109 of 768 failed: vitest's jsdom environment replaces
   `AbortController`/`AbortSignal` but keeps Node's `Request`, and Undici 7 and 8 refuse a signal
   from another realm. Every data-router navigation failed. Fixed in `bf6948b` (a jsdom
   environment that puts Node's two classes back). Test-only; a browser has one realm.
2. **Two assertions in `boot-self-test.test.ts` assumed macOS.** With a stub `setpriv`, the
   `userns-refused` and `api-bounding-set` lines were expected to fail; inside the container both
   legitimately pass (the seccomp profile refuses `unshare` for everyone, and the suite holds the
   API's bounding set). Fixed in `0358f3b` and `e2ec2fe`.
3. **The failure diagnostics could not list the ruleset** (`nft` not on that user's PATH). Fixed
   in `c9450ff`; that path has not run since, because the suite passed.
4. **`docker build` cannot resolve names on this box.** The host's upstream resolver is the
   router's link-local IPv6 address (`fe80::1%2`, from `resolvectl`). `docker run` falls back to
   8.8.8.8 and works; BuildKit copies the link-local address into the build container, where it
   is unreachable (`Temporary failure resolving 'deb.debian.org'`). The image was built with
   `docker build --network=host --target base -t polvo-isolation:base -f
   deploy/workspace/Dockerfile .` and the suite run with `--no-image-build`.
   For the cutover (W10): pull a published image (W9) rather than building here, or build with
   the host network, or set `dns` in `/etc/docker/daemon.json` (needs a Docker restart, which
   restarts every container on the box).

## Not covered

- Podman and rootless Docker.
- IPv6 inside the container beyond what the suite asserts.
- A real harness run (Claude Code or Cursor) inside the container: no CLI is installed in the
  image, and logins need the owner (S7, S8).
- `deploy.sh` on the plain host with Node 26: the box still runs Node 22 with corepack; `release`
  will refuse until Node 26 and pnpm 10.30.3 are installed there.
- The GitHub Actions job: never run.
