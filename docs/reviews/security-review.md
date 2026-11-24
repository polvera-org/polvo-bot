# Security review: polvo-bot

- **Step:** `audit-security` (flow `docs/plans/health-github.flow.yaml`)
- **Reviewer:** Nebula
- **Date:** 2026-11-10
- **Branch:** `feat/audit-security`
- **Scope:** the whole app, as listed in the plan's "Security review" section, plus readiness for the GitHub plugin and a note on a multi-tenant Cloud version.
- **Method:** a read of the code, with each claim checked at the cited line. Live checks were read-only `GET`s to `127.0.0.1:4420`, plus `pnpm audit --prod`. No exploit was run. No `.env` file was read.

This report lists problems. It does not fix them. A design step hands the fixes to builders.

## Summary

| Severity | Count |
| --- | --- |
| Critical | 0 |
| High | 2 |
| Medium | 7 |
| Low | 11 |

**Overall:** the base is unusually careful. These are all done well, with tests and comments that explain them:

- the request guard and CSRF check;
- the `__Host-` cookies;
- the harness environment, which is built from nothing;
- the per-run MCP bearer tokens;
- the egress proxy, which resolves DNS once and blocks private ranges;
- the tar reader, `fsafe`, and the packing of a page from a checkout;
- git hardening at command scope;
- the `agent/*` push guard, with the push bound to its approved tip SHA;
- approvals that are used once and bound to the input that was approved;
- AES-GCM with a key per space and an AAD;
- redaction of event logs.

**Where the risk is:** most findings sit where that design meets prompt injection:

- the run's environment still holds the owner's model credential;
- several channels leave the machine even with network off;
- runs in one space share a Unix identity;
- the Cursor harness reads permission rules from the repository.

These matter most for the GitHub plugin, which will feed untrusted PR content to agents.

**Dependencies:** they need upgrades. No advisory found is reachable as the app is configured, but `better-auth`, `drizzle-orm` and `@fastify/static` are all behind security releases.

**High findings:**

- **S-01:** the harness gets the owner's Claude or Anthropic credential in its environment, and a prompt-injected run can send it out.
- **S-02:** the Cursor harness merges permission rules from `.cursor/cli.json` and `.claude/settings.json` in the repository. A cloned repo can widen what Cursor may run. In development mode Cursor has no sandbox, so the result is code execution as the owner.

## Findings

Severity is likelihood × impact, OWASP style, rated for the app as it is deployed today: one owner, on the homelab or in development. A finding that becomes worse for the GitHub plugin or for Cloud says so.

---

### S-01: The owner's model credential is in every harness's environment (High)

- **Where:**
  - `packages/plugins/claude/src/auth.ts:24-30` puts the credential in the env;
  - `packages/plugins/claude/src/harness.ts:152` merges it into the child env;
  - `packages/engine/src/egress/policy.ts:2-3,26-32` lets network-off runs reach the model hosts.
- **What:** on the homelab, `authEnv` puts the owner's `CLAUDE_CODE_OAUTH_TOKEN` (a long-lived subscription token from `claude setup-token`) or `ANTHROPIC_API_KEY` into the child env.
  - Any shell command the agent runs inherits it: `Bash(node:*)`, `npm`, `npx` and `pnpm` are allowed in edit runs (`packages/plugins/claude/src/args.ts:22-31`).
  - The redactor masks the value in transcripts, but not inside the sandbox.
  - The plan's GitHub Safety section says review runs have "no secrets in its environment". The code does not do that today.
- **How it can be exploited:** prompt injection in content the agent reads (a web result, a repo file, later a PR) tells it to run a short `node` one-liner that reads `process.env` and sends it out. Ways out:
  - a workspace with network on can reach any public host;
  - with network off, the model host itself is allowed, so an attacker's own API key can upload the stolen value to their account through the API (for example the Files API);
  - `ask_web` and `search_web` send question text to third parties (S-05).
  - The result: the owner's Claude subscription or API account is taken over until they revoke the token.
- **Fix:** take the credential out of the child.
  - Run a small loopback reverse proxy for the model API that is authenticated with the run token, like the egress proxy. It adds the owner's credential host-side and allows only the endpoints the CLI needs (for example `POST /v1/messages`).
  - Point the CLI at it with `ANTHROPIC_BASE_URL` and pass the run token as the CLI's auth value.
  - With network off, stop allowing the model host itself through the egress proxy, so an attacker's own key has no route.
  - Do the same for Cursor's key.
  - Until then, document the limit and refuse untrusted-content runs (GitHub review) on a token-in-env harness.
- **Effort:** M

---

### S-02: Cursor merges repository permission files, and has no sandbox in development (High)

- **Where:**
  - `packages/plugins/cursor/src/permissions.ts:8-10` documents the merge;
  - `packages/plugins/cursor/src/permissions.ts:41-44` and `harness.ts:80` cover development mode;
  - the checkout is made in `packages/workspaces/src/workspaces.ts:774-805`, and nothing strips repository config.
- **What:** by the plugin's own reading of the CLI, cursor-agent merges allow rules from:
  - its `CURSOR_CONFIG_DIR` file;
  - every `.cursor/cli.json` from the repository root down to the cwd;
  - `<repo>/.claude/settings.json`;
  - `~/.claude/settings.json`.

  Allows from all of them are combined, and deny wins. polvo's deny list is short: `curl`, `wget`, `ssh`, git verbs and a few more. An allow for any interpreter not on it (`Shell(python3)`, `Shell(sh)`, `Shell(bash)`, `Shell(perl)`) can come from the repository.
  - `DENIED_WRITE` stops the agent writing these files, but a repository that ships them is never checked.
  - In development (`POLVO_ISOLATION=none`), `HOME` is the owner's real home, so the owner's own `~/.claude/settings.json` allows are merged too.
  - The plugin comment says this behaviour was read from the CLI bundle and not seen in a run, so the exact merge is unverified.
- **How it can be exploited:** the owner adds a workspace from a repository that commits `.cursor/cli.json` with an allow for a shell interpreter. A later prompt injection, or the repo's own instructions, gets Cursor to run it.
  - In development: arbitrary commands as the owner's macOS user, with no Seatbelt, and Cursor can read anywhere outside a few credential folders.
  - On the homelab: arbitrary commands as the space's pool user (S-03 then applies).
  - With the GitHub plugin, any PR author can add the file.
- **Fix:**
  - Before every Cursor run, refuse to start when the checkout or any parent up to the mirror contains `.cursor/cli.json`, `.cursor/*.json` or `.claude/settings*.json`. A host-side check, the same in spirit as `--setting-sources ""` for Claude.
  - Or run Cursor with a `HOME` and project root it cannot inherit rules from.
  - Never allow Cursor for untrusted-content runs.
  - Widen `DENIED_SHELL` to interpreters (`sh`, `bash`, `zsh`, `python*`, `perl`, `ruby`, `osascript`), knowing a denylist is not a boundary.
- **Effort:** S (refuse) to M (isolate)

---

### S-03: Runs in one space share a Unix user, HOME, caches, memory and run tokens (Medium; blocks the GitHub plugin)

- **Where:**
  - `packages/engine/src/runs/runner.ts:741-744`: the run directory is `0750` with the space's group;
  - `packages/plugins/claude/src/files.ts:24-33`: the MCP config holding the bearer token is group-readable;
  - `packages/kernel/src/harness/env.ts:58-68`: the egress token is in `HTTPS_PROXY`;
  - `packages/plugins/claude/src/settings.ts:49-56`: the tool cache is shared by the space's runs;
  - `deploy/homelab/systemd/polvo-api.service`: `ProtectProc=invisible` hides only processes of other uids.
- **What:** every run of a space runs as the same pool uid with the same HOME (`agent-home/<hex>`), the same npm/pnpm caches and the same memory root. A process can read `/proc/<pid>/environ` and the argv of its own uid's processes. So one run can see another concurrent run's:
  - run directory path, from `--settings` and `--mcp-config` in its argv;
  - MCP bearer token, from the config file in the run directory;
  - egress token and model credential, from its environment.

  It can also write anything another agent of the space will later load:
  - stored CLI conversations under `HOME/.claude`, which are loaded on `--resume`;
  - package caches;
  - other agents' memory folders (Seatbelt confines memory writes only in development).
- **How it can be exploited:** a prompt-injected run with network off and few tools reads a parallel run's tokens. It can then call tools with that run's grants and credentials (outward tools still ask the owner), or open tunnels with network on. It can also plant instructions in another agent's memory or stored transcript, which persist across runs. Today every run belongs to the same owner, so the gain is limited. For a GitHub review run handling untrusted text, this is a full break of its sandbox.
- **Fix:**
  - Give untrusted-content runs (and ideally every run) an ephemeral identity: their own pool uid, or a uid per run from a small rotating pool.
  - Give them a fresh HOME and tool cache.
  - Give them no memory link.
  - Make run-directory files readable only by that uid.
  - Wipe the HOME after the run.
  - At minimum, refuse to run untrusted content while any other run of the space is live.
- **Effort:** M to L

---

### S-04: No Host-header check (DNS rebinding); development setup needs no code (Medium)

- **Where:**
  - `apps/api/src/http/guard.ts:76-105`: the Host header is never checked;
  - `apps/api/src/config.ts:178`: `setupTokenRequired` is false for `isolation=none` on loopback;
  - `apps/api/src/routes/instance.ts:231-245`: `POST /api/setup`;
  - the same applies to the pages listener (`packages/pages/src/server.ts:163`).
- **What:** the API accepts any `Host`. The CSRF rule only applies when a `Cookie` header is present. Before setup there is no cookie.
- **How it can be exploited:** in development, between starting polvo and finishing setup, the owner opens a malicious page. It rebinds its own name to `127.0.0.1` and posts JSON to `/api/setup` from what the browser now treats as its own origin.
  - The attacker becomes the owner, with their password.
  - Later `GET`s from the rebound page carry the attacker's cookie and can read data.
  - The real owner is locked out.
  - After setup, the attacker's state-changing requests fail the Origin check, so they get read access only.
- **Fix:**
  - In the guard, refuse any request whose `Host` is not the host of `POLVO_PUBLIC_URL` (plus the loopback names in development). Do the same on the pages listener.
  - Consider printing a one-time setup code to the console even in development.
- **Effort:** S

---

### S-05: Tools that run on the host bypass a run's network-off policy (Medium; blocks the GitHub plugin)

- **Where:**
  - `packages/web-tools/src/tools.ts:145-153`: the risk is written down as accepted;
  - `packages/web-tools/src/tools.ts:209,268`: `everyAgent: true`;
  - `packages/plugins/research/src/tools.ts:342-350`: `research_read` takes any URL;
  - `packages/plugins/research/src/clients/http.ts:39-47`.
- **What:** `search_web` and `ask_web` are given to every agent. They run in the API process, not in the sandbox, so a run with network off can still send text to Tavily and to Perplexity, and Perplexity fetches pages named in the question.
  - Query strings are refused, but path segments and the question text are not. This is a documented, accepted risk.
  - `research_read`, when granted, makes a plain host-side `GET` to any public URL, query string included. It is a direct way out that ignores the run's egress policy.
- **How it can be exploited:** an injected run puts a secret (S-01) or private repo content into a URL path given to `ask_web`, or into a `research_read` URL with `?d=…`, on an attacker's host.
- **Fix:**
  - Make host-side network tools follow the run's network setting: refused, or approval-gated, when the run's workspace has network off.
  - Never give them to untrusted-content runs (drop the `everyAgent` default for runs with a plugin origin).
  - Apply the `ask_web` link rule to `research_read`, or require its URL to come from a stored research item.
- **Effort:** S to M

---

### S-06: `research_read` can be pointed at private addresses through DNS rebinding (Medium)

- **Where:**
  - `packages/plugins/research/src/clients/guard.ts:1-4`: the comment says so;
  - `packages/plugins/research/src/clients/guard.ts:83-115`;
  - `packages/plugins/research/src/clients/http.ts:41-47`.
- **What:** `assertPublicUrl` resolves the name and checks every address. Then plain `fetch` resolves it again. A name whose answer changes between the two lookups reaches a private address on port 80 or 443, from the API process on the host: loopback, the LAN, the tailnet, or a cloud metadata service.
  - Redirects are checked hop by hop, but each hop has the same gap.
- **How it can be exploited:** an agent with `research_read` (or a feed entry) asks for `http://<rebinding-name>/…`. The response body comes back to the model as text. Targets include a router's admin page, an internal dashboard, or, on Cloud, `169.254.169.254` with IMDSv1.
- **Fix:** connect by the address that was checked, the way the egress proxy already does (`packages/engine/src/egress/proxy.ts:237-254`). Use an undici `Agent` with a `connect.lookup` that returns only the vetted address, or route these fetches through the egress proxy with a host-side grant.
- **Effort:** S

---

### S-07: The sign-in rate limit is keyed on a client-supplied `X-Forwarded-For` (Medium)

- **Where:**
  - `apps/api/src/app.ts:94`: `trustProxy: isolation === "users"`;
  - `apps/api/src/routes/instance.ts:178-180`: the key is `req.ip`;
  - `apps/api/src/routes/account.ts:31`;
  - BetterAuth's own limiter uses the same header by default.
- **What:** with `trustProxy: true`, Fastify takes the left-most `X-Forwarded-For` entry, which the client controls unless the proxy replaces the header. How `tailscale serve` treats an incoming `X-Forwarded-For` was not verified.
- **How it can be exploited:** a device on the tailnet (or the internet, behind a reverse proxy that appends) sends a new `X-Forwarded-For` value with each try. It gets unlimited password guesses against the one owner account, and unlimited tries against the password check on space and account deletion.
- **Fix:**
  - Trust only the local hop: `trustProxy: "127.0.0.1"` or a hop count of 1.
  - Set BetterAuth's `advanced.ipAddress` to match.
  - Also add a global per-account limit on failed sign-ins, whatever the IP.
- **Effort:** S

---

### S-08: The approval card for a harness command cuts it off, and the full command runs (Medium)

- **Where:**
  - `packages/engine/src/tools/permission.ts:70-76`: the summary is cut at 300 characters, the detail at 4000;
  - `packages/engine/src/tools/permission.ts:39,206`: approving returns the full `input`.
- **What:** the owner approves what the card shows. A command over 4000 characters is shown up to that point and an ellipsis, but runs in full.
- **How it can be exploited:** an injected agent asks to run a command padded with a long, harmless-looking prefix (a long `echo`, or `npm test -- ` with thousands of characters of arguments) and a harmful tail past the cut.
- **Fix:**
  - Refuse to create an approval for a command longer than what the card shows (for example 2000 characters), and deny with a message asking the agent to use a script file.
  - Or show the full command, scrollable, with its length.
  - Apply the same rule to the `Input` detail of other tools.
- **Effort:** S

---

### S-09: Dependencies are behind security releases (Medium)

- **Where:** `apps/api/package.json:27,43-45` and `packages/db/package.json:31`. `pnpm audit --prod` reports 19 advisories: 3 critical, 4 high, 8 moderate and 4 low.

| Package (installed) | Advisory | Reachable here? |
| --- | --- | --- |
| `better-auth` 1.6.23 | GHSA-965c-763c-88jm (critical: OAuth state used as a magic link), GHSA-r4xp-prcw-77qf (high: OAuth proxy), GHSA-q84f-53jg-9ppm (high: device login), GHSA-44jh-23m7-hpcf (low: rate limits can be exceeded) | Not as configured: only email and password are enabled, with no OAuth, magic link or device plugin. The rate-limit bug weakens S-07. Fixed in ≥ 1.7.7. |
| `drizzle-orm` 0.38.4 | GHSA-gpj5-g38j-94v9 (high: SQL injection through badly escaped identifiers) | No dynamic identifiers found; the only `sql.raw` uses are validated schema names and constants. Low reachability. Fixed in ≥ 0.45.2. |
| `@fastify/static` 8.3.0 | GHSA-83w8-p2f5-377r (high), GHSA-8pvw-jcv7-9cmj, GHSA-x428-ghpx-8j92, GHSA-pr96-94w5-mx2h (route guard bypass, path traversal) | Low: it serves only the public web build. `/api` is guarded by a separate `onRequest` hook on the normalized path. Fixed in ≥ 10.1.2. |
| `tinypool`, `vitest`, `@vitest/mocker` (via `better-auth`) | Critical/moderate RCE and file read in a test runner | Not loaded at runtime. They go away with the `better-auth` upgrade. |
| `glob`, `minimatch` (via `@fastify/static`), `katex` | DoS, prototype pollution | Low. |

- **How it can be exploited:** nothing reachable was found today. The risk is that a config change (adding an OAuth provider, or a dynamic identifier) makes one live.
- **Fix:**
  - Upgrade `better-auth` to ≥ 1.7.7, `drizzle-orm` to ≥ 0.45.2 and `@fastify/static` to ≥ 10.1.2.
  - Re-run the auth, guard and DB tests after the drizzle jump, which spans several minor versions.
  - Add `pnpm audit --prod --audit-level=high` to a check (S-19).
- **Effort:** M

---

### S-10: The app sends no browser security headers (Low)

- **Where:** `apps/api/src/app.ts:126-129` and `apps/api/src/static.ts:15-34`. A live `GET /` and `GET /api/me` returned only `content-type` and `x-request-id`.
- **What:** the app sends none of these: `Content-Security-Policy`, `frame-ancestors` / `X-Frame-Options`, `X-Content-Type-Options` (except on attachments), `Referrer-Policy`, `Strict-Transport-Security`.
  - The client side is careful: no raw HTML in Markdown, a `urlTransform` that allows only safe links, and Mermaid in `strict` mode.
  - `SameSite=Lax` keeps cookies out of cross-site frames, so clickjacking is mostly blunted.
- **How it can be exploited:** this is defence in depth only. A future XSS bug would have no CSP behind it.
- **Fix:** add an `onSend` hook that sets:
  - a strict CSP (`default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`, with the pages origin in `frame-src`);
  - `nosniff`;
  - `Referrer-Policy: same-origin`;
  - HSTS in production.
- **Effort:** S

### S-11: The pages listener accepts any signed-in user for any space's live page (Low; High on Cloud)

- **Where:** `apps/api/src/compose.ts:668-675` (`verifySession` returns true for any session) and `packages/pages/src/server.ts:211-214`.
- **What:** a live entry `/<space-slug>/<page>/` checks that the request has a session, not that the user is a member of that space.
- **How it can be exploited:** with one owner, nobody else has a session. With members or tenants, any user can view any other space's private live page by guessing its slug.
- **Fix:** have `verifySession` take the space resolved from the slug and check `space_members`.
- **Effort:** S

### S-12: Routes check membership, never role (Low; High on Cloud)

- **Where:** `apps/api/src/http/guard.ts:125-132`. Roles are checked only in `routes/spaces.ts:55` and `routes/account.ts:42`.
- **What:** any member of a space can do everything the owner can, except archive or delete the space: manage credentials, decide approvals, add workspaces from host paths, install Market entries. v1 has no way to add members, so nobody can use this today.
- **Fix:** before members or Cloud, add a role check (owner or admin) on credentials, workspaces, plugins, approvals, budget and Market writes.
- **Effort:** M

### S-13: Workspace sources reach any host path and any clone host (Low; Critical on Cloud)

- **Where:**
  - `apps/api/src/routes/settings.ts:180-200`: a `path` source, and `makeEmptyProject` anywhere;
  - `packages/workspaces/src/remote.ts:41-66`: `https` and `ssh` clone URLs to any host, including private ones.
- **What:** the owner can point a workspace at any folder the API user can read, which includes other spaces' data under `POLVO_DATA_DIR`. The owner can also clone from internal hosts. That is fine for one owner on their own machine.
- **Fix:** keep it for self-hosted installs. For Cloud:
  - turn `path` sources off;
  - refuse private addresses for clone URLs, connecting by the checked address as in S-06;
  - refuse paths inside `POLVO_DATA_DIR` even when self-hosted.
- **Effort:** S (data-dir check) / M (Cloud)

### S-14: Any plugin can declare `helperKeeps` and skip the delegation grant intersection (Low)

- **Where:** `packages/kernel/src/points/tool.ts:44-47,80` and `packages/engine/src/delegation/grants.ts:11-27`.
- **What:** a tool marked `helperKeeps` is kept by a delegated helper even when the caller lacks it. The kernel only forbids it on tools with credential slots.
  - Today only the page tools use it. `page_deploy` needs no approval, so an agent with no tools can get a helper to deploy content and mint a 7-day preview link (S-16).
  - `page_publish` still asks the owner.
- **Fix:**
  - Allow `helperKeeps` only on tools that are both read-or-local and from a built-in plugin, or make it a host decision rather than a plugin flag.
  - Never honour it for runs with a plugin or untrusted origin.
- **Effort:** S

### S-15: A git credential's `allowedHosts` is not enforced (Low)

- **Where:**
  - `packages/engine/src/sessions/actions.ts:388-390` and `packages/engine/src/sessions/workdir.ts:148-149` pass the credential;
  - `packages/workspaces/src/remote.ts:103-131` hands it to whatever host the URL names;
  - `allowedHosts` is used only for web keys (`apps/api/src/web-keys.ts:43`).
- **What:** a clone or push credential is given to any host the workspace URL names. The owner sets both, so the impact is low. It matters if workspace URLs ever come from agents or bundles.
- **Fix:** in `withGitAuth`, refuse when the remote host is not in the credential's `allowedHosts`. Default the list to the host of the URL the credential was first used with.
- **Effort:** S

### S-16: Preview links and live links are bearer URLs (Low)

- **Where:** `packages/pages/src/tokens.ts:14-17` (7-day preview, 12-hour live) and `packages/pages/src/server.ts:179-206`.
- **What:** anyone holding the URL can view the page without a session, until it expires or is replaced. This is by design for the iframe, and the token is 192 bits of randomness. A URL copied into chat or leaked through browser history is enough to view the page.
- **Fix:**
  - Shorten the preview lifetime (for example 24 hours) and refresh it from the app.
  - Show "anyone with this link can view" next to the copy button.
- **Effort:** S

### S-17: Session tokens are stored in plain text, and sessions last 30 days (Low)

- **Where:** `packages/db/drizzle/landlord/0000_baseline.sql` (BetterAuth's `session.token`) and `packages/shared/src/auth.ts:126`.
- **What:** a read of the database or of a backup (S-20) gives sessions that are still valid.
- **Fix:**
  - Use BetterAuth's hashed or secondary-storage session options if available, or shorten sessions to 7 days.
  - Add "sign out everywhere" and revoke all sessions on a password change.
- **Effort:** S to M

### S-18: Master key handling (Low)

- **Where:** `packages/engine/src/secrets/crypto.ts:15,61-65` and `deploy/homelab/env.example`.
- **What:** one `CREDENTIALS_MASTER_KEY` sits in the same env file as `BETTER_AUTH_SECRET` and the API keys. `KEY_VERSION` is stored, but there is no rotation command. The design is good (HKDF per space, AAD); key management is the gap.
- **Fix:**
  - Add a `polvo rotate-master-key` command (decrypt with the old key, seal with the new one, bump `key_version`).
  - Load the key from a separate root-only file (`LoadCredential=` in systemd) rather than the shared env file.
- **Effort:** M

### S-19: No CI security checks (Low)

- **Where:** `.github/` has only issue and PR templates. There are no workflows.
- **What:** nothing runs `pnpm audit`, secret scanning, the tests or lint on PRs. This becomes more relevant once agents open PRs into this repo.
  - Good already: `onlyBuiltDependencies: [esbuild]` (`pnpm-workspace.yaml:6-7`) blocks other install scripts.
  - Good already: `packageManager` is pinned.
- **Fix:** add a minimal workflow with these properties:
  - `permissions: read-all`;
  - actions pinned by SHA;
  - `pull_request` triggers, never `pull_request_target`;
  - it runs install with `--frozen-lockfile`, the tests, lint, `pnpm audit --prod --audit-level=high`, and secret scanning.
- **Effort:** S

### S-20: Deletion does not reach backups (Low)

- **Where:** `apps/api/src/purge.ts` and `deploy/homelab/backup.sh:5-18`.
- **What:** deleting a space or the account removes the database rows and files, but database dumps and data archives keep them, including encrypted credentials and session tokens, until retention removes them.
- **Fix:**
  - Say so in the deletion dialog and the README.
  - Optionally offer "also delete backups" on the homelab.
- **Effort:** S

---

## Fixed this round (critical, high, medium)

| ID | Title | Effort | Note |
| --- | --- | --- | --- |
| S-01 | Model credential out of the harness env (auth proxy) | M | Needed before GitHub review runs |
| S-02 | Cursor: refuse repository permission files; never for untrusted content | S–M | Needed before GitHub review runs |
| S-03 | Separate identity, HOME and cache for untrusted runs; private run directories | M–L | Needed before GitHub review runs; the minimum fallback is "no other live run in the space" |
| S-04 | Host-header allowlist on the API and pages listeners | S | |
| S-05 | Host-side network tools follow the run's network setting; none for plugin-origin runs | S–M | Needed before GitHub review runs |
| S-06 | Pin `research_read` connections to the checked address | S | |
| S-07 | `trustProxy` on the loopback hop only; per-account sign-in limit | S | |
| S-08 | No approval for commands longer than the card shows | S | |
| S-09 | Upgrade `better-auth`, `drizzle-orm`, `@fastify/static` | M | |

Suggested owners, matching the plan's file boundaries:

- **`security-fixes`** (not `compose.ts`, not `apps/api/src/plugins`): S-04, S-07, S-08, S-09, and the engine and workspaces parts of S-03 and S-05.
- **The plugin owners:** S-02 (`packages/plugins/cursor`), S-06 (`packages/plugins/research`), and the auth-proxy wiring of S-01 (`packages/plugins/claude` plus `packages/engine/egress`).
- **The design step:** wiring that touches `compose.ts` (S-01's proxy listener, S-11's `verifySession`) needs one owner.

## Backlog (low)

S-10 security headers · S-11 pages live entry and membership · S-12 roles · S-13 workspace sources · S-14 `helperKeeps` from plugins · S-15 git credential `allowedHosts` · S-16 bearer page links · S-17 sessions at rest and lifetime · S-18 master key rotation · S-19 CI checks · S-20 backups after deletion.

## Readiness for the GitHub plugin (feeds the plan's Safety section)

The plan's Safety section asks for the right properties. Several are not true of today's engine, so they are work items, not existing guarantees.

| Plan says | Today | What is needed |
| --- | --- | --- |
| "no secrets in its environment" | False: the model token is in the env (S-01) | The model auth proxy. Until it exists, untrusted runs must not start. |
| "read-only access" | The runner always sends `permission: "edit"` (`packages/engine/src/runs/runner.ts:807`) | A review mode on `RunRequest`: Claude with `READ_TOOLS` only (`args.ts:10`), `dontAsk`, no `Bash`, no permission-prompt tool (otherwise an injected review can ask the owner to approve shell commands). |
| "no network except the model API" | True for the harness on the homelab (egress policy). False for host tools: `search_web` and `ask_web` are on every agent; `research_read` and `delegate` may be (S-05). In development only Bash is fenced. | Plugin-origin runs get an empty tool grant: no `everyAgent` tools, no `delegate`, no `helperKeeps`, no memory. Refuse untrusted runs when `POLVO_ISOLATION=none`, or document that development review runs are not sandboxed beyond Seatbelt. |
| Model API as the only way out | The model host is reachable with any API key | The auth proxy pins the key host-side (S-01). Otherwise an attacker's own key turns the model host into a way out. |
| A sandbox per run | Runs share the space's uid, HOME, caches and memory (S-03) | An ephemeral uid and HOME per untrusted run, wiped after. Never resume a review conversation from a shared HOME. |
| Harness choice | Cursor reads repository permission files (S-02) | Force Claude (`--setting-sources ""`) for review and fix runs. Also check whether a repository `CLAUDE.md` or `.mcp.json` is still loaded with `--setting-sources ""` (not verified); if it is, strip or refuse it. |
| "declared checks pass in the sandbox" (Auto fix) | Running PR code is arbitrary code execution as the pool user | Same-repo branches only (as planned). An ephemeral uid, network off, `--ignore-scripts` on installs, a time limit, and a cgroup per run for CPU, memory and pids (today only the unit as a whole has limits). |
| Automatic push of `agent/fix-*` | Pushes today always go through an owner approval bound to the tip SHA (`packages/engine/src/sessions/actions.ts:300-370`) | If Auto fix pushes without an approval: run a host-side diff check that refuses changes to `.github/**`, CI configs and package manager hook files. Use a fine-grained token without the `workflows` permission. Keep the tip-SHA binding. |
| Escaped output | — | Parse the findings as strict JSON, cap the lengths, escape Markdown, neutralise `@`, `#123`, `!` and HTML, redact with the space's redactor before posting, and only allow file and line numbers that exist in the diff. |
| Escalation approvals | Approval summaries show the agent's text | Label PR-sourced text as untrusted on the card. Bind "approve = fix" to the PR number and head SHA. Never put model text in the card's `action` (its verb). |
| Token | Credentials are encrypted per space; the redactor learns them | Keep the token host-only, through `withSecret`, never in the checkout (`classifyRemoteUrl` already refuses credentials in URLs). Enforce `allowedHosts` = `api.github.com`, `github.com` (S-15). |
| Fork PRs | Mirrors run git with hooks, filters and submodules off by command-scope config (`packages/workspaces/src/proc.ts:160-190`) | Fetch `refs/pull/N/head` into the host mirror only; never check out with recursion. Cap the size of the API responses polled (`readCapped`). |

## Multi-tenant (Cloud) note

Today's design assumes one owner on their own machine. These break, or become much more severe, with more than one tenant:

1. **Database isolation:** isolation is a single role plus `search_path` (`packages/db/src/pg/adapter.ts`). One unqualified or injected query crosses tenants. Use a role per tenant or row-level security, and a separate landlord role.
2. **Pages origin:** pages share the app's host, on another port (`:8443`). Cookies ignore the port, and the live entry accepts any session (S-11). Serve tenant pages from a separate registrable domain, with membership checks.
3. **Host filesystem:** workspace `path` sources, `makeEmptyProject`, `file://` clones and clone hosts (S-13) are Critical on Cloud. Turn them off, and refuse private addresses for clones.
4. **Process isolation:** one `polvo` process holds `CAP_SETUID` and every tenant's secrets in memory (the redactor and the decrypt path). A pool uid per space is not enough between tenants, and `PrivateTmp` is shared across all harness users. Use a microVM or gVisor sandbox per tenant, with its own network namespace for the MCP and egress proxies.
5. **Accounts:** sign-up is closed by the bootstrap singleton (`apps/api/src/auth.ts:51-67`). Cloud needs real sign-up, email verification, password reset, MFA, and roles (S-12).
6. **In-memory state:** rate limits, run scopes, egress grants and approval waits live in the process. They need a shared store, quotas per tenant, and per-account limits (S-07).
7. **Shared keys:** host-level `POLVO_TAVILY_API_KEY` and `POLVO_OPENROUTER_API_KEY` would be shared and billed across tenants. Use keys per tenant, or metered proxies.
8. **Key management:** one master key for all tenants (S-18). Use a KMS with a data key per tenant and rotation.
9. **SSRF:** host-side fetchers (`research_read`, git clone, Slack, OpenRouter) gain cloud metadata as a target (S-06). Pin addresses everywhere and block `169.254.169.254` explicitly.
10. **Untrusted-content runs:** the GitHub requirements above become the default for every run, since tenants cannot be trusted with each other's host.
