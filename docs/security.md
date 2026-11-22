# Security notes

How Polvo protects your keys and your machine, what is enforced in code, what is only declared,
and what is known not to be covered yet. To report a problem, see [SECURITY.md](../SECURITY.md).

The detailed audits are in [docs/reviews/security-review.md](reviews/security-review.md)
(findings S-01 to S-20) and [docs/reviews/health-github-review.md](reviews/health-github-review.md)
(findings R-01 to R-20). This page is the summary a developer or an admin needs.

## The two modes

Everything below depends on `POLVO_ISOLATION`:

- **`none` (development, your Mac).** Agents run as your own OS user, with your own Claude login,
  inside the harness's own sandbox. There is no second user and no network filter.
  [dev.md](dev.md) says plainly what this does and does not protect.
- **`users` (a deployed host).** Each space's agents run as their own OS user from
  `POLVO_AGENT_POOL`, network access goes through the egress proxy, and repository code (fix
  checks) runs as separate slot users from `POLVO_UNTRUSTED_POOL`. The setup is
  [deploy/homelab](../deploy/homelab/README.md). Its users-mode paths are covered by tests that
  are skipped on macOS; check that README for what has been run on Linux.

## Threat model: agents on untrusted pull requests

The GitHub plugin points an agent at text and code written by strangers. We assume:

- **The attacker** is anyone who can open a pull request or comment on one, including from a
  fork. They control the diff, every file in it, the title, the description and the comments.
- **Their goals:** read the owner's Claude token or GitHub token; make Polvo act on GitHub beyond
  a comment (approve, merge, push to a real branch, change CI workflows); ping or spam people
  through Polvo's account; reach another space's files; run their code on the host; or get Polvo
  stuck reviewing its own output.
- **What we trust:** the owner, the host process and its plugins, the harness binaries, and
  GitHub's API.

The main control is simple: **an untrusted run starts no process.** Everything else is defence in
depth.

### Enforced in code

| Control | Where | What it stops |
| --- | --- | --- |
| **Untrusted run profile.** `profile: "untrusted"` gives the agent Read, Glob and Grep (plus Edit and Write for a fix) confined to the checkout. No Bash, no web tools, no MCP app tools, no skills, no memory, no resume. Network off | `packages/engine/src/runs/runner.ts` (`startUntrusted`), `packages/plugins/claude/src/args.ts` (`buildClaudeArgs` throws on resume and emits no shell or MCP tool) | Running PR code; reading `process.env` or `/proc`; reaching the network or the host's tools |
| **Harness capability check.** The engine refuses an untrusted run unless the harness declares `capabilities.untrusted`. The GitHub nodes and the `github_review_pr` tool refuse Cursor before that | engine runner; `packages/plugins/github/src/review.ts`, `fix.ts`, `tools.ts` | A harness that cannot be held to the profile |
| **Pinned checkout.** The host fetches `refs/pull/<n>/head`, checks it is exactly the reviewed commit, clones without hooks, submodules or LFS, removes `origin` and every `credential.*`, and strips agent config (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.cursorrules`, `.cursorignore`, and `.claude/`, `.cursor/`, `.polvo/` at any depth) | `packages/workspaces/src/workspaces.ts`, `pinned.ts` | Repository files posing as the agent's own settings, hooks or MCP servers; git credentials in the folder |
| **The PR as data.** The diff and the PR's metadata are host-written files (`.polvo/pr/`); the prompt is host-built and says they are data | `packages/plugins/github/src/prompt.ts` | Instructions in the PR being read as orders (reduced, not removed: see limits) |
| **Escaped output.** Findings are parsed as structured JSON, redacted, then made inert: `@mentions`, `#n` and `GH-n` references, URLs, HTML, code fences, `suggestion` blocks, control and bidi characters. Inline notes only on lines in the diff | `packages/plugins/github/src/markdown.ts` (`toGithubMarkdown`), `findings.ts` | Pinging people, one-click suggested changes, markup tricks |
| **Narrow posts.** Reviews are always `COMMENT`. Fixes only open a PR from `polvo/fix-<pr>-<sha12>` into that PR's own head branch, never from a fork. That name is public, so it is pushed create-only unless Polvo pushed it before: a branch of that name someone else made is refused (`branch_taken`), never fast-forwarded, and their PR is never taken as Polvo's. Nothing in the plugin can approve, merge, close, force-push or delete. Other comments and labels go through `outward` tools with an approval | `review.ts`, `fix.ts`, `tools.ts` | Polvo acting beyond the owner's consent |
| **Push guard.** `publishFix` pushes only local `agent/*` branches (a stacked fix lands as `polvo/<slug>` on the remote), never forced, and refuses CI configuration (`.github/`, `.gitlab-ci.yml`, `.circleci/` and others), git hook and package-manager files (`.husky/`, `.npmrc`, `.yarnrc*`), `package.json` `scripts` changes, sensitive paths, and a PR head that moved | `packages/engine/src/publish.ts` (`fixRefusal`), `packages/workspaces/src/paths.ts` | A fix that edits workflows or install scripts, or lands on a moved branch |
| **Forks.** Reviewed only, refused twice in the fix flow, and their checks never run | `fix.ts` | Running a stranger's code with the bot's push rights |
| **Loop guard.** A head is Polvo's own only if the bot account wrote it **and** its `Polvo-Run:` trailer carries an HMAC only this install can make (key derived from `CREDENTIALS_MASTER_KEY`, per space). `polvo/fix-*` heads (and `agent/fix-*`, the name before) are skipped. Escalation comments are matched by the bot's id and marker | `packages/plugins/github/src/mark.ts`, `trigger.ts`, `escalate.ts` | Endless self-review; anyone skipping review by typing a trailer; the owner's own commits being silenced (R-05, R-10) |
| **The GitHub token stays host-side.** Stored encrypted with `allowedHosts` of GitHub's hosts plus the configured bases; the plugin's client refuses any other host. Used only by the host's API client and by git at command scope. `POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE` are host env, never settings | `packages/plugins/github/src/env.ts`, `api.ts`, `scope.ts` | The token in a checkout, env, prompt or on a redirected host |
| **Loopback http only for a fake GitHub,** and only when `POLVO_GITHUB_GIT_BASE` is itself loopback http and `NODE_ENV` is not `production`. `deploy.sh install` refuses http or loopback GitHub bases | `packages/workspaces/src/remote.ts` | Clear-text git in production |
| **Caps and pause.** Per-repo daily caps and per-PR caps, checked and counted in one transaction, with schema ceilings; a per-tick limit on new PRs; global and per-repo pause checked at every tick and every node | `packages/shared/src/github.ts`, `trigger.ts`, `review.ts`, `fix.ts` | Cost and noise from a burst of PRs |
| **Consent cannot be manufactured.** Bundle and instance installs land switched off, and no agent tool creates or enables an automation | `packages/automations/src/automations.ts` | An agent turning on posting by itself |
| **Sandboxed checks** (users mode). A slot uid, a copy of the committed tree in the slot's own folder (the checkout is never chowned), made a git repository of its own from objects only: the commits from the merge base with the pull request's base to the checked commit, each with its tree, shallow at that merge base; no config, remote, credential, hook or other ref of the checkout. That history is walked in the checkout's `.git`, which the fixer can write, with grafts (`GIT_GRAFT_FILE=/dev/null`), replace refs and the commit-graph file (`core.commitGraph=false`) off, so a planted file cannot give the head another branch's commit as a parent. A HOME of its own, an env built from nothing, network off (registry only for the install), `prlimit`, a timeout that kills the process group, and every slot process killed before and after. The session's workspace must belong to the calling plugin | `packages/engine/src/sandbox/` | PR code reaching other spaces' files or the network (R-01, R-04, R-08, R-11) |

### Advisory: declared, recorded, not enforced

- **Plugin `uses`.** A plugin declares the services, secrets, hosts and events it uses. Undeclared
  service use is written to the audit log (or refused with `POLVO_PLUGIN_STRICT=1`), and
  undeclared event keys cannot be emitted. Declared **hosts are not enforced** at all.
- **The PR is data.** Telling a model that text is data lowers the odds it obeys it. It is not a
  guarantee. That is why the profile, not the prompt, carries the weight.

### Plugins are trusted code

Plugins run in the API's Node process. The kernel guards every call with a deadline and an error
boundary, scopes services to one space, and records failures, so a broken plugin cannot take the
app down. None of that stops a malicious plugin: it could import `node:fs` or open a socket.
Install only plugins you would run as the `polvo` user. See [Writing a plugin](writing-a-plugin.md).

## S-01: the model proxy

**The problem.** A harness CLI needs the owner's Claude credential. In the child's environment,
any process the agent starts can read it.

**The fix.** The engine runs a small proxy on `127.0.0.1:4423` (`POLVO_MODEL_PROXY_PORT` to
change it; `packages/engine/src/egress/model-proxy.ts`). For each run:

1. The harness lends its upstream credential to the proxy's grant
   (`Harness.withUpstreamAuth(fn)`), from inside the secret store's callback. Only the per-run
   token comes back out; the store refuses a callback result that carries the secret.
2. The proxy registers a grant under a fresh per-run token, and the engine gives the CLI only
   `ANTHROPIC_BASE_URL=http://127.0.0.1:4423` and `ANTHROPIC_AUTH_TOKEN=<run token>`. No
   `CLAUDE_CODE_OAUTH_TOKEN`, no `ANTHROPIC_API_KEY`.
3. The proxy accepts only that run token, forwards only `POST /v1/messages` and
   `POST /v1/messages/count_tokens`, drops the client's credential headers, adds the real ones
   (`x-api-key` for an API key; `authorization: Bearer` plus the OAuth beta header for a setup
   token), streams the answer, caps request bodies at 32 MiB, and logs no body or header value.
4. The grant is revoked when the run's network closes.

With the proxy in use and the run's network off, the model hosts leave the run's egress policy,
so a key the agent brought itself has no route out. On the homelab the nftables rules let pool
users reach port 4423.

**When it does not apply.** A development login through the macOS keychain has no credential to
proxy (`withUpstreamAuth` returns null), so the CLI uses its own login, as before. If the proxy fails
to start, runs fall back the same way.

**The fallback.** `POLVO_MODEL_PROXY=off` turns the proxy off, and the credential goes back into
the run's environment: S-01 is then open again for standard runs. Untrusted runs stay safe
either way, because they start no process that could read the environment. On the homelab,
check one chat prompt and the Claude plugin's "Run a test prompt" after each release. If either
fails, set `POLVO_MODEL_PROXY=off`, restart, and report which route or status failed.

## Work without asking: one space, no secrets beside it

Every run of a space runs as the same user, so a run that works without asking can read another
run's environment (`/proc/<pid>/environ`) with nothing to ask first. Autonomy therefore relies on
no harness credential being in any process of the space while such a run works. The engine keeps
the two apart in time (`createRunEnvGuard` in `packages/engine/src/runs/autonomy.ts`):

- A run carries a credential unless its request has a per-run model proxy grant
  (`carriesRawCredential`). That covers a Cursor run with a stored key, a Claude run whose grant
  failed, and any harness polvo knows nothing about.
- While such a run is active in the space, a run that would work without asking asks as usual,
  and the chat says why.
- While a run that works without asking is active in the space, a run that would carry a
  credential is not started. It ends failed with a line saying so; send it again once that run
  ends. It never falls back to starting.
- The check and the record are one synchronous step, taken when every start path (a turn, its
  fresh-chat retry, a child or helper run, a short ask) builds its request, and released when the
  process has ended. Two runs starting together cannot both pass.

**Processes that outlive their run.** A run can leave a process behind: a `setsid` child escapes
the harness's process group, which is all the runner stops at the end of a run. So the guard also
counts every run of a space, from before its folders are made (`enter`) until its process has
ended (`release`), and:

- When the space's last run ends, polvo stops every process of the space's run user (SIGTERM,
  then SIGKILL, `stopUidProcesses` in `packages/engine/src/sandbox/slot.ts`) and checks that none
  is left. At boot it does the same for each space before any run of it starts
  (`engine.openSpace`). Only a uid inside `POLVO_AGENT_POOL` is ever swept, never root, the API's
  own uid or another space's uid (`sweepableUid`). Without a run user (`POLVO_ISOLATION=none`)
  nothing is swept; autonomy is off there anyway.
- A run that would work without asking does so only when the run user was confirmed empty the
  last time no run was active, and no run with a credential has run since. Otherwise it asks as
  usual, and the chat says why.
- A run that would carry a credential is not started when a run that worked without asking has
  run since the last confirmed sweep. It ends failed with a line saying so; send it again once
  every run in the space has ended.
- Anything unknown counts as the worst case: a sweep that failed, a space not yet swept since a
  restart, a run user that changed.

polvo's own tasks that run as a run user hold that user from before they spawn until they have
exited (`holdRunUser` in `packages/kernel/src/harness/run-user-holds.ts`): every git and file
call of `@polvo/workspaces` (`exec`), a folder's check command, the copy of a checkout into a
sandbox slot, and the isolation self-test's probes. A sweep starts only when no run is counted
and nothing holds the user; a task that starts while a sweep runs waits for it. So a sweep never
stops polvo's own work, and a run that is starting waits for the sweep to finish. Holds change no
claim. If a task still holds the user 2 minutes after the last run ended, the next run starts
without that sweep, and the space counts as not swept (it fails closed as above). A process
started outside these paths as a run user would not be held; the runs' harnesses are counted as
runs instead.

**What stays open.** Same-user processes can still read each other's memory and files in general.
While another run of the same space is active, a run that works without asking can read three of
that run's tokens:

- its per-run model proxy token (`ANTHROPIC_AUTH_TOKEN`): it can call the model on the owner's
  account through that run's grant;
- its egress token (in `HTTPS_PROXY`): it gets that run's network setting, even when its own
  folders have the network off;
- its polvo tool token (in `claude-mcp.json` in that run's folder, mode 0600 but readable by the
  same user): it can call polvo's tools as that run. Owner approvals still apply.

Each token is per-run and revoked when its run ends, and none is the owner's long-lived
credential. The sweep above is what bounds this to "while the other run is active": a process a
run leaves behind lives only until the space next has no run active, so it cannot wait in an
idle space for the next run's tokens. In a space that is never idle, that can be a long time. An
OS user or PID namespace per run would close it. A space with one agent makes it moot.

## Other fixes this round

| Finding | What changed |
| --- | --- |
| S-02 Cursor | The host refuses a Cursor run when the checkout or a parent holds `.cursor/*.json` or `.claude/settings*.json`. More shells and interpreters are on Cursor's deny list (a denylist, not a boundary). Cursor does not get the untrusted capability |
| Cursor `--trust` | cursor-agent 2026.11 print mode stops on a workspace-trust prompt and exits without a result, so every Cursor run, and the test prompt, passes `--trust` (`packages/plugins/cursor/src/harness.ts`, `buildCursorArgs`). It trusts only the cwd, the run's own checkout or scratch folder, and grants no permission: shell commands and writes are still decided by the per-run `cli-config.json` allow and deny lists, and S-02's refusal of planted `.cursor/*.json` still runs first. `--force` and `--yolo`, which approve everything, are never passed. Not yet checked: whether a trusted folder also makes 2026.11 load more of the checkout's own agent files (rules, hooks) than 2025.09.12 did; Cursor is already kept off untrusted checkouts |
| Cursor other folders | An agent with several workspaces gets the others on a Cursor run only when the CLI takes `--add-dir` (2026.x; the version is read at plugin start and by each health check), never on an untrusted run (`packages/plugins/cursor/src/permissions.ts`, `extraDirsOf`, `extraDirRules`). Print mode refuses writes outside the cwd, so an edit run gets an explicit `Write(<dir>/**)` per folder; that allow also lifts Cursor's dot-path protection, so deny rules (deny beats allow) put it back inside each folder: `.cursor/`, `.claude/`, `.git/`, `.vscode/`, `.polvo/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.cursorrules`, `.cursorignore`, `.mcp.json`, `cli.json`, `.env*` and every other dot path, at any depth. S-02's refusal of planted permission files checks each folder too. Not yet checked on 2026.x: that these denies hold inside an added folder (the allow was seen working on the homelab) |
| Cursor HOME guard | cursor-agent 2026.11.10 reads `$HOME/.cursor/mcp.json` and starts every stdio server in it at start, whatever the run's permissions, with the run's key in their env. The repository scan stops at HOME, so the host refuses the run, "Send a test prompt", Check continue and Check tools when `<HOME>/.cursor/mcp.json` or `hooks.json` exists (`HOME_EXEC_FILES`, `packages/plugins/cursor/src/permissions.ts`). It checks the HOME the run would use and the space HOME, before polvo writes anything, as the run user in users mode (`setpriv` and `stat`), and fails closed. In development HOME is your own: a global `~/.cursor/mcp.json` stops every Cursor run until you move it aside. Nothing is deleted |
| Cursor kept chat folder | With Continue chats on, the config dir `<data>/harness-state/<hex>/cursor/<sha16>` outlives the run and the run's group can write in it. The same refusal covers `mcp.json` and `hooks.json` there (`refuseConfigDirExec`), checked as the host. A refusal before a run starts is final: a resumed run is not retried as a fresh chat |
| S-03 Shared identity | Run folders `0710` and run files `0600`, owned by the run's user. An untrusted run gets a fresh HOME. Partial: see limits |
| S-04 Host header | Every request's `Host` must be the public URL's, the pages URL's, one in `POLVO_ALLOWED_HOSTS`, or a loopback name. The pages listener checks it too |
| S-05 Host-side network tools | Untrusted runs get no app tools. `research_read` refuses query strings unless the URL is stored, refuses untrusted runs, and reads only stored URLs when the run's network is off |
| S-06 DNS rebinding | `research_read` connects to the address it vetted |
| S-07 Rate-limit key | In users mode the API trusts `X-Forwarded-For` from loopback only; sign-in limits use the real client address; failures are also limited per account. This holds behind Caddy on the same machine |
| S-08 Truncated approval | A command longer than 2000 characters is refused before an approval card exists, and cards show values in full |
| S-09 Dependencies | better-auth 1.7.14, drizzle-orm 0.45.4, @fastify/static 10.1.8 |

## Cursor: chats and Polvo's tools

Both are off until the owner presses Check continue or Check tools and switches the setting on
(see [the Cursor README](../packages/plugins/cursor/README.md)). A CLI update turns them off again
until the check passes on the new version.

**The chat store** (Continue chats). `<data>/harness-state/` is `polvo:polvo 0711`: run users pass
through and cannot list it. Each space has `<hex>/` (`2750`, the space's group), and inside it
`cursor/` (`2750`) and one `<sha16>/` per checkout (`2770`, the run's group). Another space's run
user is not in the group and cannot enter. In users mode every session of a space shares one uid,
so a run's shell can read a sibling session's chat; that is not a new boundary, and the agent's
own tools are denied there. Never for an untrusted run. The agent's tools are denied the whole
folder (`readWriteTree`), as they are the space HOME's credential folders. The folder goes with
the space and is in `backup.sh`. `cli-config.json` in the config dir is made new each run.

**Polvo's tools on Cursor** (over MCP).
- **Per-run HOME.** The run gets its own HOME, `<runDir>/cursor-home-<random>`, made new for each
  attempt and removed with the run, because 2026.11.10 reads MCP servers only from
  `$HOME/.cursor/mcp.json`. Only the plugin writes it, and it lists only the `polvo` server. A
  planted `mcp.json` there or in the repository is refused.
- **Exact allow rules.** One `Mcp(polvo:<tool>)` per granted tool, never a wildcard. The server
  name is fixed and each tool name must match `TOOL_NAME_RE`, so no `*`, `:`, `)` or space can
  widen a rule. Summary and untrusted runs get none.
- **No flags.** `--approve-mcps` and `--force` are never passed. On 2026.11.10 `--approve-mcps`
  let `curl` run with no allow rule.
- **The token.** The run's token is in `<runDir>/cursor-home-*/.cursor/mcp.json`, mode `0640`,
  in a folder the run cannot replace. It is removed with the attempt and revoked with the run's
  scope. A fresh retry reuses the same token in a new HOME. The agent's tools cannot read it
  (`.cursor` is denied under the per-run HOME). **Accepted residual:** the run's own shell, such
  as an allowed `npm` script, can read it. The token only reaches this run's grants, and the tool
  pipeline (scope, approvals, budget) is the boundary, as it is for Claude Code.
- **The Cursor API key** stays in the env inside the sign-in loan and is redacted from details.

**Remaining residual (time of check).** The HOME and kept-folder checks run once, at spawn time.
A process running as the same uid that plants `mcp.json` or `hooks.json` after the check, but
before the CLI reads it, is not stopped. Doing so needs code already running as the space's uid.
The CLI in use does not read a config dir `mcp.json`. Reviews:
[reviews/cursor-continuity-c.md](reviews/cursor-continuity-c.md),
[reviews/cursor-continuity-final.md](reviews/cursor-continuity-final.md).

## Known limits

- **S-03 is partial (R-09).** An untrusted review or fix run still runs as the space's pool user,
  not a slot user. That is safe only because the untrusted profile starts no process and reads
  are confined by the harness's allow rules. **Invariant: an untrusted run never gets a tool
  that starts a process** (Bash, Task, an MCP tool). Relaxing that reopens S-03 in full. Leasing
  slot users for harness runs is planned.
- **Cursor has no untrusted capability.** It cannot be held to read-only, no-shell runs, and has
  no model proxy. GitHub runs refuse it. It stays available for your own work.
- **Development mode.** On `POLVO_ISOLATION=none` there is no second user. Reviews rest on the
  untrusted profile alone, and fix checks are not run: fix PRs open as drafts that say so.
- **The proxy's OAuth path** has not been checked against the real API at the time of writing
  (R-03). Hence the after-release check and the `POLVO_MODEL_PROXY=off` fallback above.
- **No cgroup per sandboxed check.** Limits are per process (`prlimit`, `SLOT_LIMITS` in
  `packages/engine/src/sandbox/slot.ts`): 8 GiB of data memory per process and up to 1024
  processes for the slot's uid, under the service's own `MemoryMax`. A check can still use far
  more than 8 GiB of host memory across its processes (github-autofix review m6).
- **GitHub questions on github.com only, up to 250 threads.** The review threads are read over
  GraphQL at `<api base>/graphql`, which is wrong on GitHub Enterprise Server (`/api/graphql`
  there), and only a pull request's first 250 threads are read: a question beyond them is never
  seen as answered (github-autofix review m3).
- **A question's answer can include a late comment (github-autofix review m4).** With an empty
  answerers list and a resolver who wrote no comment, a comment posted between the resolve and the
  next poll is read as the answer (the owner chose "anyone may answer"). The fix still has to pass
  its checks and the fix guard, and only lands on pull requests Polvo opened.
- **Prompt injection still changes what the Reviewer says.** It can make a review wrong or
  noisy. It cannot make Polvo post anything but an escaped comment review, a marked escalation,
  or a fix PR into the PR's branch.
- **`search_web` and `ask_web`** can still send question text from a network-off standard run to
  Tavily and Perplexity. An accepted risk, documented in [web-tools.md](web-tools.md).
- **Open nits from the review:** the service worker's link check (R-16), Web Push following
  redirects (R-17), `POLVO_GITHUB_*` not refused at boot when not `https` in production (R-18;
  `deploy.sh install` refuses them), and the review diff taken against the mirror's base, which
  may be older than GitHub's (R-19).
- **Low findings S-10 to S-20** are in the security review's backlog. S-19 (CI security checks)
  is the most urgent now that agents open pull requests.

## Not yet verified

Things the code or a review assumes that nobody has yet seen work against the real service. Each
stays here until someone checks it, then moves out with the date and the result.

- **Cursor with permissions skipped.** `--force` (alias `--yolo`) exists on the pinned Cursor CLI
  (2026.11.17). From reading its bundled code it also trusts the workspace and approves web fetch
  and web search by itself. It was never run with the flag, so its effect on deny rules, on MCP
  tools and as root is unknown. Decision (2026-11-20): autonomy ships for Claude only; Cursor
  stays fail-closed until one supervised run with a throwaway key in a throwaway container
  checks it.
- **Claude sign-in with no browser, last step.** In the container, `setup-token` on the pinned
  Claude CLI (2.1.322) prints the link and asks for the code, and Polvo reads that output
  correctly. The code exchange needs a real account and was not tried. One sign-in through the
  Claude plugin's page in a running container closes this.
- **Claude `Write(...)` deny rules match nothing** on 2.1.322, with or without permissions
  skipped. Bash, `Read(...)` and `Edit(...)` rules do block. The plugin sends an `Edit(...)` rule
  beside every `Write(...)` one, so its deny list holds. **Invariant: never ship a `Write(...)`
  deny without its `Edit(...)` twin**, and check this again whenever the CLI pin moves.
- **Claude with permissions skipped** must never get `IS_SANDBOX=1` (it lifts the CLI's refusal to
  run as root) and never be combined with `--restricted` (the two conflict).
- **Work without asking, end to end.** The gate (`packages/engine/src/runs/autonomy.ts`) and the
  Claude arguments are tested with fakes only. No Claude run with `--dangerously-skip-permissions`
  has gone through polvo itself: the per-run `--settings` file (which leaves out
  `disableBypassPermissionsMode` only on such a run), the model proxy, the firewall and the MCP
  tools were not part of spike S8. One supervised run in the container closes this. Cursor never
  gets the flag (`capabilities.autonomy` is false; the API refuses the setting for it).
- **Pull request proposals against GitHub itself.** Tested against the fake GitHub only. Not yet
  seen end to end: a real push and pull request from an approval, a real Claude or Cursor run
  calling the proposal tools, the 60-second watcher moving a stacked pull request's base after
  the lower one merges, and the proposal limits.

Evidence for the first four: [the S7 and S8 spikes](research/workspace-container-spike-s7-s8.md).

## CI threat model

The workflow is `.github/workflows/ci.yml`. It assumes the author of a pull request is hostile
(for example an agent that read hostile text). Review: [reviews/ci-review.md](reviews/ci-review.md).

- **No secrets.** The workflow names none and asks for no identity token; there is no deploy
  step. A run holds one read-only `GITHUB_TOKEN` (`contents: read`) for this repository, and
  checkout does not leave it in `.git/config`.
- **No `pull_request_target`, `workflow_run` or `issue_comment`**: none of the events that run
  with the base branch's rights on someone else's input.
- **Pinned.** Every action is pinned by full commit SHA and the Postgres image by digest.
  Dependabot proposes updates monthly, in one PR into `dev`.
- **Caches are scoped by ref.** A PR's turbo and pnpm caches belong to its own merge ref, so
  `dev` and `main` cannot restore a cache a PR wrote.
- **A same-repo PR runs its own `ci.yml`**, including any `permissions:` it asks for. What stops
  an agent PR from rewriting CI is that **Polvo's GitHub token must not have the Workflows
  permission** (the engine also refuses `.github/` in a fix). Keep it that way.
- **A PR can still make CI pass by weakening a check** (scripts, `turbo.json`, vitest configs,
  test helpers). CI lists those files in the job summary with a warning, before any PR code runs;
  the review, Polvo's and the owner's, is the control.
- **No branch protection** on the Free plan: a red PR can still be merged.

## Pull request proposals

How they work: [orchestration.md](orchestration.md#pull-request-proposals). What holds:

- **The agent never holds a key.** It proposes with a host tool; the engine pushes and opens the
  pull request with the folder's credential inside `withGitAuth`. The token is in no tool result,
  audit row or DTO.
- **Branch names are made by the server** (`polvo/<slug>`, create-only, never forced). The agent
  picks no branch and no base, only `stack: auto|none`. CI paths are refused at propose time and
  again at push, measured against the real base.
- **Only the owner approves.** Every write route calls `requireSpaceOwner`, and a harness cannot
  reach the API.
- **An approval is bound to what the owner saw.** The decision carries the commit (`tipSha`) and a
  hash of the title, body and draft (`textVersion`). If the agent changed either since the card was
  drawn, the answer is `changed` and nothing is pushed. "Approve stack" carries the pair for every
  card, and stops at the first mismatch.
- **The range is measured again before the push.** If the base moved (a lower one was reset,
  amended or rebased) or the range grew, the proposal goes back to `proposed` with a note and
  nothing is pushed. This is audited as `proposal.stale`.
- **A stacked child waits for its lead's unsent commits.** While the lower pull request has commits
  not pushed yet, the upper one stays `approved` and does not publish, so it never carries
  commits the owner has not approved under its own approval.
- **Agent text is labelled and cleaned.** Title and body are marked "Written by <agent>.
  Unverified." when an agent wrote them. Invisible characters are stripped first, then mentions,
  closing keywords, credit trailers, HTML and links are defused, then secrets are redacted, so a
  token split by a zero-width character does not get through. The title is one line of at most 120
  characters, the body at most 20,000. They show as plain text in the app.
- **Untrusted runs get no pull request tools.** Children get only the read tools; their lead
  proposes for them.
- **Limits.** 10 live proposals per lead chat, 50 per space.
- **Audit rows.** `proposal.propose`, `update`, `approve`, `reject`, `withdraw`, `publish`,
  `merged`, `closed`, `blocked`, `retarget`, `stale`, and `proposal.pr_base` for every base change
  the watcher sends to GitHub, with the result (also when the call fails or is cut off).

Accepted: a retarget after a lower pull request merges needs no new approval. It moves no code,
and the card says it will happen. Channel-origin runs (Slack, Telegram) can still reach the tools;
every push still needs the owner's approval.

## Orchestration: accepted risks

How leads and children work: [orchestration.md](orchestration.md). From the orchestration review (`docs/reviews/orchestration-review.md`). Each holds while every
space on the host is the owner's.

- **Ephemeral loopback ports (M2).** `polvo.nft` lets pool users connect to the ephemeral port
  range (`net.ipv4.ip_local_port_range`, read by `deploy.sh install`) on `127.0.0.1` and `::1`
  only, so a test server bound to port 0 works. That also reaches every other listener on those
  two addresses in the range, of any user: another space's test servers, the DevTools port of
  a headless browser an agent started with `--remote-debugging-port=0` (no authentication),
  and anything the owner runs on a random loopback port (language servers; Jupyter and VS Code
  server have their own keys or tokens). polvo binds no port 0 in production. `deploy.sh verify`
  warns with the list of such listeners that are not a pool user's. Changing the sysctl was ruled
  out: it is host-wide, moves the source ports of every outgoing connection (Docker, Caddy,
  polvo-api), and a port-0 bind would still land at a random port. Loopback replies to a
  connection someone else opened pass too (`ct direction reply`, M1); that opens nothing new.
- **Child reports steer the lead (M4).** A child's report or note wakes its lead in a run of
  its own, with `merge_child`, `spawn`, `message_child` and `stop_child`, and no owner message in
  between. The host puts each report in a block tagged with a random nonce made for that
  delivery, removes anything tag-like from the child's text, and tells the lead the content is
  data, not instructions. That is a prompt-level guard. A report shaped by hostile content (an
  issue body, a README, a page) can still steer the lead to merge children within the merge
  limits, or to spawn children within the weekly budget, without the owner looking first.
  Outward actions still need approvals, and a merge past a limit still goes to the review queue.
- **The child-checks "no network" rule is env-only (m7).** `run_checks` on a child strips the
  proxy variables. The child's own agent runs as the same pool user as the lead (S-03), so while
  both run it can read `/proc/<lead harness pid>/environ`, which holds the lead's egress token.
  The rule is defence in depth until there is an OS user per run. In development
  (`POLVO_ISOLATION=none`) there is no firewall at all.
- **Detached check processes (m12).** A check command that detaches with `setsid` (or a double
  fork into a new session) survives the process-group kill. It lives on as the pool user, with
  the same reach as the agent itself, and may hold a slot-range port and the run's test-database
  address (which stops working at that slot's next run: each run gets a fresh password).
- **A lead and its children share a user (design 16.2).** They run as the same pool user of the
  space, so a lead can read a child's copy on disk and copy files by hand. The merge limits bind
  the host's merge, not that.
- **Cross-slot test servers (design 16.2).** The slot port range matches the port only: a pool
  user of one space can reach another space's test server on that space's slot ports.

**Deferred: S-03, a separate OS user per run.** It closes m7 (no shared `/proc`), m12 (kill
the run's user, or its cgroup) and a lead reading its children's copies. A network namespace per run (a private loopback, with the
proxies reached over a veth or a unix socket) closes M2, m8 and the cross-slot exposure, and
removes the slot and ephemeral rules. Plan both together.

From the office review (`docs/reviews/office-review.md`), after its fixes:

- **PR text is the agent's words (M1).** The commit message, the PR title and body are written by
  the chat's agent. The host defuses them before they reach git or GitHub (no mentions that ping,
  no closing keywords, no credit trailers, no HTML comments, raw HTML escaped in the body so it
  shows as text, no images or link targets; code spans and fenced code are left as they are) and
  the approval card shows the whole body.
  A hostile page the agent read can still steer what the description says, within what the owner
  approves. Holds while the owner reads the card.
- **Writeup asks sit outside run slots (M4).** A Keep or a pull request request asks the agent
  for its writeup in a short run on a fork of its conversation (Claude `--fork-session`), read
  only, capped at 90 s, billed as `assist`. It takes no run slot and no run lock, so many Keeps
  at once can briefly exceed the slot count. An owner message sent meanwhile starts at once; if
  its run is still editing when the ask ends, the Keep answers busy instead of committing
  half-written files. Each fork leaves a session file in the harness's home, like any run. A
  harness that cannot fork is not asked: the plain writeup from the file list is used.
- **A taken remote name moves the push (m1).** A new `polvo/*` name is pushed create-only. When
  someone made a branch of that name after the card, the push goes to the next free name
  (`-2` to `-4`, the short sha) instead, and the chat says which. The owner approved the commit
  and the remote, not that exact name.
- **The office shows the machine's slot numbers.** They include other spaces' runs: the same
  figure `/api/instance/capacity` gives any signed-in user. Holds while every space on the host is
  the owner's.
- **Channel runs work for nobody on /office (m6)**, including the owner's own Telegram
  messages: a channel chat may be someone other than the owner.
- **A done scratch child stays open (m4).** A scratch child holds a run slot while it works.
  When it is done it stays open, with its scratch folder on disk, until the lead closes it
  (`stop_child` with `discard: true`), so the lead can follow up. Closing removes the folder.
