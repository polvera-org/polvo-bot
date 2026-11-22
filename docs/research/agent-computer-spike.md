---
title: Agent computer, step A0 spike (no-token items)
created: 2026-11-22
updated: 2026-11-22
tags: [spike, agent-computer, a0]
---

# Agent computer, A0 spike: what can be settled without a GitHub token

Settles design section 16 items (`docs/plans/agent-computer.design.md`). Token items deferred.

## Setup

- Homelab, image `polvo-local:345371d67659` (pnpm 10.30.3, node 26.13.1, git 2.39.5, util-linux
  choom/prlimit/setpriv). Kernel 7.0.0-42, Yama `ptrace_scope=1`.
- Throwaway containers `spike-ac-1..4`, `docker run --rm`, all gone. Scratch dir `~/spike-ac` removed.
- Container shape copied from live `polvo-workspace` (inspect only): `--cap-drop ALL`, add
  `CHOWN KILL NET_ADMIN SETGID SETPCAP SETUID`, `no-new-privileges`, seccomp =
  `/opt/polvo/current/deploy/workspace/seccomp.json` (copied), `--init`, pids 2048, memory 6g,
  `/tmp` tmpfs exec. Entry `/bin/sh` as root, then drop exactly like `dropPrivileges` +
  `withProcessLimits` (`packages/kernel/src/harness/proc.ts`):
  `setpriv --reuid=61000 --regid=61000 --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs -- prlimit --nproc=1024 --data=8589934592 --fsize=1073741824 --nofile=8192 -- ...`
  (values = `RUN_PROCESS_LIMITS`, `packages/engine/src/runs/limits.ts`). `/proc/self/limits` confirmed.
- Run 1 accidentally also had DAC_OVERRIDE/FOWNER; items 1-3 re-ran or are cap-independent; items 2, 4
  results quoted below are from run 2 with the exact live cap set.
- Not reproduced: `polvo.nft` (entrypoint renders it from env; not run). So "no direct route" is not
  tested here; proxy use is proven by the proxy log and a dead-proxy test instead.

## 1. git over https through a CONNECT-only proxy

Proxy: engine's egress proxy is not runnable standalone without the engine (grants, per-run token).
Used a 12-line node CONNECT proxy: CONNECT only, port 443 only, 405 on other methods, logs host.

Commands (as 61000 under prlimit, `env -i`, `HTTPS_PROXY=http://127.0.0.1:18443`, `GIT_TERMINAL_PROMPT=0`):
- `git ls-remote https://github.com/octocat/Hello-World.git` → refs listed, rc 0.
- `git clone --depth 1` same repo, empty commit, `git push origin HEAD:refs/heads/spike-never` →
  `fatal: could not read Username for 'https://github.com': terminal prompts disabled` (reached
  the auth step through the proxy; no credential, so no push. Expected).
- Proxy log: `CONNECT github.com:443` x3 (ls-remote, clone, push).
- `HTTPS_PROXY=http://127.0.0.1:1` → `Failed to connect to 127.0.0.1 port 1` → git honours HTTPS_PROXY,
  no fallback to direct.
- `git ls-remote http://github.com/...` with only HTTPS_PROXY set → went direct and hung (timeout 124).
  `http://` uses `http_proxy`, not `HTTPS_PROXY`.

Verdict: **holds** (push path up to auth; real authenticated push deferred to token step).
Design change: set `http_proxy`/`HTTP_PROXY` too (same proxy URL), so `http://` fails fast with the
proxy's `405` + `X-Polvo-Egress` as 3.6 promises, instead of depending only on nft reject. Also set
lowercase `https_proxy` (curl-based tools read lowercase first; git reads both). Add `no_proxy=127.0.0.1,localhost`
so the broker (4421) and model proxy are not sent through the egress proxy.

## 2. pnpm install + test as pool uid with network, under prlimit

Project: `vitest@3.2.4` + `esbuild@0.25.9` devDeps, one test. Store/cache in HOME `tool-cache`.
- `pnpm install` → done in 5.9 s, rc 0. 155 CONNECTs to `registry.npmjs.org:443`, nothing else.
  Warning `Ignored build scripts: esbuild@0.25.9, esbuild@0.28.2` (pnpm 10 default: deps' build
  scripts off).
- `pnpm test` → 1 file, 1 test passed, rc 0.
- Limits seen in child: nproc 1024, data 8 GiB, fsize 1 GiB, nofile 8192. No limit hit.

Verdict: **holds** for a small project. Not tested: a monorepo-size install (this repo) under nproc
1024 shared by all runs of the space; worth one try in A12.
Design note: esbuild ran (vitest works) with its build script ignored, because the platform binary
ships as an optional dep. Packages needing postinstall will fail quietly; prompt text (7.1) should
mention `pnpm approve-builds` / `onlyBuiltDependencies` as the agent's own decision.

## 3. `choom -n 800` under our seccomp and cap set

As 61000 under prlimit:
- before `oom_score_adj=0`; `choom -n 800 -- sh -c ...` → child `800`, `oom_score=1199`, grandchild `800`
  (inherited). rc 0.
- `choom -n -100` as 61000 → `Permission denied` (lowering needs CAP_SYS_RESOURCE; good, a run cannot
  undo it... only raise further).
- Root `choom -n 800 -- setpriv ... sh` → dropped child `800`. Either order works.

Verdict: **holds**. Not a syscall (write to `/proc/self/oom_score_adj`), seccomp irrelevant; raising
needs no cap. Not tested: an actual OOM kill choosing the run over the API (needs memory pressure in
a 6g container; optional in A12).
Design change: none. Recommend order `setpriv ... -- prlimit ... -- choom -n 800 -- <bin>` (as run
user, inside the drop) so no root-side step is added; note the run may raise its own score further
(harmless) but cannot lower it.

## 4. pnpm 10.30.3 release-age delay from env

- `npm_config_minimum_release_age=1440 pnpm config get minimum-release-age` → `1440`.
- `NPM_CONFIG_MINIMUM_RELEASE_AGE=1440` → `1440`.
- `pnpm_config_minimum_release_age=1440` → `undefined`. Unset → `undefined`.
- Behaviour: `is-number@*` with `npm_config_minimum_release_age=5256000` (10 years, minutes) →
  resolved `3.0.0 (7.0.0 is available)`; with the `pnpm_config_` spelling → `7.0.0`. So the
  `npm_config_` env is enforced on resolution.

Verdict: **holds** via `npm_config_minimum_release_age` (minutes). G6: add it to the computer-run env
(e.g. `1440` = 1 day). Caveats: a project `.npmrc`/`pnpm-workspace.yaml` in the checkout can override
env? (env beats `.npmrc` in npm-conf order; pnpm-workspace.yaml `minimumReleaseAge` not tested) and
the agent can unset it in its own command. It is hygiene, not a boundary. Applies only to pnpm;
npm 11 has its own `min-release-age` semantics (not tested), yarn/bun none.

## 5. `--disallowedTools "Bash(git push:*)"` under `--dangerously-skip-permissions` (2.1.322)

Answered from docs only, no CLI run (standing rule).
- Our own evidence, spike S8 (`docs/research/workspace-container-spike-s7-s8.md`, uid 61000, fake API):
  under the flag, `Bash(curl:*)` deny **still refused** `curl --version`; `Read(...)`/`Edit(...)` denies
  held; `Write(...)` denies matched nothing. So `Bash(git push:*)` is enforced on a command that
  starts with `git push`.
- Claude Code permission docs: Bash rules are prefix matches; the CLI splits on shell operators
  (`&&`, `;`, `|`) so `x && git push` is also caught, but docs warn argument-shaped Bash rules are
  fragile. Not matched: `git -C . push`, `git -c alias.p=push p`, `/usr/bin/git push`,
  `env git push`, `sh -c 'git push'`, a script file or `npm run` that pushes.
- So security.md ("deny list holds under the flag") and the autonomy notice in
  `apps/web/src/routes/agents/editor/form.ts:115` ("a shell command gets past it") **both are true**:
  the rule is enforced, but only on the literal prefix.

Verdict: **partly**: enforced, trivially bypassed. Design change: none beyond what it already says
(drop those denies for computer runs). For standard/autonomous non-computer runs, security.md
should state "enforced on the literal prefix only; not a boundary" so the two texts stop
disagreeing. Not verified on the pin: exact handling of `env`/`sh -c` wrappers (some CLI versions
strip `env`/`timeout`-style wrappers); a fake-API rerun like S8 would settle it without skipping
permissions on a real account... but the S8 method itself runs the CLI with the flag, so it needs
owner approval.

## 6. G2: what a pool uid can read (image + code; live data dir NOT touched)

Throwaway container, same caps/seccomp, as 61000:
- `/opt/polvo/**`: world-readable: app source/dist (`/opt/polvo/current/...`, public code),
  `/opt/polvo/workspace/{entrypoint.sh,polvo.nft,image.env}`. `image.env` holds only
  `IMAGE_*_UID/GID` ranges (keys checked, values not printed). No `.env*`, `*.pem`, key files
  readable (only source files named `web-keys.*`, code). OK/known public.
- `/opt/polvo-harness`: image has an empty `polvo 0755` dir; live it is volume `polvo_harness`.
  By code (`harness-install/installer.ts`): version dirs 0755, files 0755/0644 (CLI binaries,
  public), `.check` 0711 (live listing seen: `drwx--x--x polvo .check`), installer work dirs 0700,
  stage 0711, manifest 0600. Expected readable: CLI binaries only.
- `/run`: tmpfs in live; entrypoint writes `/run/polvo/polvo.nft` 0644 (firewall rules, not
  secret). `/run/polvo-tmp` polvo 0700. Nothing else from code.
- Copy-shaped data dir (entrypoint section 2 modes: top 0711; `repos checkouts scratch memory
  agent-home harness-state runs untrusted` 0711; `pages policy` 0700): as 61000, `find $D` →
  `Permission denied` at top (0711 = traverse, no list). Readable only by guessed names; other
  uid's `agent-home/<hex>` 0700 refused.
- Important for the live box: entrypoint only sets modes on a **fresh** volume (root-owned) and
  creates missing subdirs; an existing dir keeps its old modes. Homelab `/var/lib/polvo` is a host
  bind mount that predates the container (earlier systemd install), so its real modes are unknown.
  That is the G2 risk, and only the live `find` settles it.

Verdict: **partly**: image + code clean; live data dir unverified by design.

One-time command for the verify step (read-only, runs inside the live container as a pool uid
with no caps; prints metadata, not contents):

```sh
docker exec -u 61000:61000 polvo-workspace sh -c '
  for r in /var/lib/polvo /run /opt/polvo-harness; do
    find "$r" -xdev -maxdepth 3 ! -user 61000 \( -readable -o \( -type d -executable \) \) \
      -printf "%M %u:%g %s %p\n" 2>/dev/null
  done' | grep -v "^d--x" | sort -k4
```

Plus top-level modes from the host (metadata only, no sudo): `stat -c '%a %U:%G %n' /var/lib/polvo /var/lib/polvo/*`.
Pass = only 0711 traverse dirs, CLI binaries under `/opt/polvo-harness/{claude,cursor}/<ver>`, and
`/run/polvo/polvo.nft`. Anything under `repos/*/polvo`, `pages`, `policy`, other `agent-home/*`,
`runs/*` files, or `memory` readable → fix modes before `POLVO_COMPUTER` turns on.

## Side finding (design 5 table)

Design 5 row "Slack tokens in use" says "seccomp bans `ptrace`". It does not: our profile (Docker's)
allows `ptrace`/`process_vm_readv` from kernel 4.8 (`deploy/workspace/README.md:241` says so). What
stops a pool uid is: different uid, no `CAP_SYS_PTRACE` (dropped), Yama `ptrace_scope=1` on the
homelab, `no-new-privileges`. Same-uid ptrace (sibling run of the same space) is allowed, already
accepted. Design change: fix that cell's wording.

## Deferred: token items (owner creates the fine-grained token later)

Token per design 4.5: selected repo(s) only, Metadata R, Contents RW, Pull requests RW, Issues RW,
Commit statuses R, Actions R. No account permissions. Test as 61000, via proxy, `GH_TOKEN` in env:

| Test | Command | Expect | Settles |
| --- | --- | --- | --- |
| push | `git push origin HEAD:polvo/a0-spike` (helper returning token) | ok | Contents RW over proxy |
| pr create | `gh pr create -R o/r -H polvo/a0-spike -t a0 -b a0 --draft` | ok | Pull requests RW |
| pr checks | `gh pr checks <n> -R o/r` | ok or which 403 | needs Checks R? (fine-grained "Checks" is not grantable to PATs; statuses via Commit statuses R; check-runs via Actions R or Metadata?) → record exact perm |
| pr comment/edit | `gh pr comment <n> -b x`; `gh pr edit <n> --add-label x` | ok | PR RW, Issues RW for labels |
| issue | `gh issue create/comment/list -R o/r` | ok | Issues RW |
| run view | `gh run list -R o/r; gh run view <id> --log-failed` | ok | Actions R |
| no repo create | `gh repo create spike-a0-x --private` | 403 | no Administration/account perm |
| no gist | `gh gist create f.txt` | 403/404 | no Gists account perm |
| no workflow push | push a commit touching `.github/workflows/x.yml` | refused | Workflows not granted |
| other repo | `gh pr list -R <unselected repo>` / `git ls-remote` private unselected | 404 | repo scoping |
| drop one perm | rerun `gh pr checks` with token lacking Commit statuses/Actions | note message | what connection.ts should name |

Cleanup: close PR, delete `polvo/a0-spike` branch, delete issue.
