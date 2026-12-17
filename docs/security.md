# Security notes

How Polvo protects your keys and your machine, what is enforced in code, what is only declared,
and what is known not to be covered yet. To report a problem, see [SECURITY.md](../SECURITY.md).

The detailed audits are in [docs/reviews/security-review.md](reviews/security-review.md)
(findings S-01 to S-20) and [docs/reviews/health-github-review.md](reviews/health-github-review.md)
(findings R-01 to R-20). This page is the summary a developer or an admin needs.

## The modes

Everything below depends on `POLVO_ISOLATION`:

- **`none` (by hand, on the host).** Agents run as your own OS user, with your own logins,
  inside the harness's own sandbox where it has one. There is no second user and no network filter.
  The API refuses it unless `POLVO_UNSAFE_NO_ISOLATION=1` is set, and always inside the workspace
  container. [dev.md](dev.md#without-the-container-unsafe) says plainly what this does and does
  not protect.
- **`users` (an install made as a normal user, and the test and development stacks).** Not a mode
  a server install can pick (#572): a server install runs `sandcrab`, and polvo refuses `users`
  in its `.env`; the API logs a warning when it runs on it. Each space's agents run as their own OS user from
  `POLVO_AGENT_POOL`, network access goes through the egress proxy, and repository code (fix
  checks) runs as separate slot users from `POLVO_UNTRUSTED_POOL`. The setup is the
  workspace container, [deploy/workspace](../deploy/workspace/README.md). Its users-mode paths are
  covered by tests that are skipped on macOS; check that README for what has been run on Linux.
- **`sandcrab` (the default; every server install).** Everything `users` is, plus one
  wall: each harness run starts in a Sandcrab sandbox of its own that holds only the run's
  folders. Every other process polvo starts stays where it is under `users`.
  [Sandcrab sandboxes](#sandcrab-sandboxes-one-per-harness-run) says what that gives and what it
  does not.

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
| **Untrusted run profile.** `profile: "untrusted"` gives the agent Read, Glob and Grep (plus Edit and Write for a fix) confined to the checkout. No Bash, no web tools, no MCP app tools, no skills, no memory, no resume. Network off | `packages/engine/src/runs/start.ts` (`startUntrusted`), `packages/plugins/claude/src/args.ts` (`buildClaudeArgs` throws on resume and emits no shell or MCP tool) | Running PR code; reading `process.env` or `/proc`; reaching the network or the host's tools |
| **Harness capability check.** The engine refuses an untrusted run unless the harness declares `capabilities.untrusted`. The GitHub nodes and the `github_review_pr` tool refuse Cursor before that | engine runner; `packages/plugins/github/src/review.ts`, `fix.ts`, `tools.ts` | A harness that cannot be held to the profile |
| **Pinned checkout.** The host fetches `refs/pull/<n>/head`, checks it is exactly the reviewed commit, clones without hooks, submodules or LFS, removes `origin` and every `credential.*`, checks a review's read checkout out with `core.symlinks=false` (a link is a small file holding its target; the diff still shows the link), and strips agent config (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.cursorrules`, `.cursorignore`, and `.claude/`, `.cursor/`, `.polvo/` at any depth) | `packages/workspaces/src/pinned-checkouts.ts`, `pinned.ts` | Repository files posing as the agent's own settings, hooks or MCP servers; git credentials in the folder; a link in the pull request that leads a review out of its folder |
| **The PR as data.** The diff and the PR's metadata are host-written files (`.polvo/pr/`); the prompt is host-built and says they are data | `packages/plugins/github/src/prompt.ts` | Instructions in the PR being read as orders (reduced, not removed: see limits) |
| **Sanitized output.** Findings are parsed as structured JSON, redacted, then passed through an allowlist (`agentMarkdown` for a finding's body, fix and decision and a review's summary; `agentInline` for titles, questions, options and table cells). It keeps emphasis, inline code, lists, tables, block quotes and fenced code in a plain language (`mermaid` too). It makes inert: `@mentions`, `#n`, `owner/repo#n` and `GH-n` references outside code, links, images and autolinks (a URL is shown as inline code), HTML, hidden `<!--` markers (in code too, and in a finding's path), `suggestion` fences and any info string that is not a plain name, headings (made bold), and a fence left open (closed). Control and bidi characters are stripped. The owner's answers and host messages go through `toGithubMarkdown`, which escapes every markdown character. Inline notes only on lines in the diff | `packages/plugins/github/src/markdown.ts` (`agentMarkdown`, `agentInline`, `toGithubMarkdown`), `findings.ts` | Pinging people, linking issues, one-click suggested changes, forged markers, markup tricks |
| **Narrow posts.** Reviews are always `COMMENT`. Fixes only open a PR from `polvo/fix-<pr>-<sha12>` into that PR's own head branch, never from a fork. That name is public, so it is pushed create-only unless Polvo pushed it before: a branch of that name someone else made is refused (`branch_taken`), never fast-forwarded, and their PR is never taken as Polvo's. Nothing in the plugin can approve, merge, close, force-push or delete. Other comments and labels go through `outward` tools with an approval | `review.ts`, `fix.ts`, `tools.ts` | Polvo acting beyond the owner's consent |
| **Push guard.** `publishFix` pushes only local `agent/*` branches (a stacked fix lands as `polvo/<slug>` on the remote), never forced, and refuses CI configuration (`.github/`, `.gitlab-ci.yml`, `.circleci/` and others), git hook and package-manager files (`.husky/`, `.npmrc`, `.yarnrc*`), `package.json` `scripts` changes, sensitive paths, and a PR head that moved | `packages/engine/src/publish.ts` (`fixRefusal`), `packages/workspaces/src/paths.ts` | A fix that edits workflows or install scripts, or lands on a moved branch |
| **Forks.** Skipped by the trigger unless its `forks` setting is `review` (the default `skip` holds for a trigger saved before it); then reviewed only, under a daily cap of their own (`forkReviewsPerDay`, default 3, `gh_daily.fork_reviews`) that never takes from the owner's. Refused twice in the fix flow, and their checks never run | `trigger.ts`, `review.ts`, `fix.ts` | Running a stranger's code with the bot's push rights; outsiders using up the owner's reviews |
| **Outsiders' comments.** The review prompt carries only comments by the pull request's author, the bot's account, the accounts in "Who may answer" (by id), and accounts whose `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR`; a comment without it is left out. Branch names are in the same data block. With "Who may answer" empty, a question's answer reads only the resolver's (GitHub's own gate decides who may resolve), the pull request author's (by id) and such comments | `packages/plugins/github/src/review.ts` (`discussionOf`), `questions.ts` (`answerOf`), `common.ts` (`isInsider`) | A stranger's comment steering a finding, or becoming the owner's decision a fix follows |
| **Loop guard.** A head is Polvo's own only if the bot account wrote it **and** its `Auto-Run:` trailer carries an HMAC only this install can make (key derived from `CREDENTIALS_MASTER_KEY`, per space). The old trailer name, `Polvo-Run:`, is still read: the HMAC does not cover the name, so fix commits made before the rename still count. `polvo/fix-*` heads (and `agent/fix-*`, the name before) are skipped. Escalation comments are matched by the bot's id and marker | `packages/plugins/github/src/mark.ts`, `trigger.ts`, `escalate.ts` | Endless self-review; anyone skipping review by typing a trailer; the owner's own commits being silenced (R-05, R-10) |
| **The GitHub token stays host-side** for untrusted runs, sandbox slots, standard runs and computer runs. A computer run uses it through the host broker ([The agent's computer](#the-github-token-stays-on-the-host)); the token does not enter the run. Stored encrypted with `allowedHosts` of GitHub's hosts plus the configured bases; the plugin's client refuses any other host. `POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE` are host env, never settings | `packages/plugins/github/src/env.ts`, `api.ts`, `scope.ts`, `packages/engine/src/computer/broker.ts` | The token in a checkout, env, prompt, tool answer or on a redirected host |
| **Loopback http only for a fake GitHub,** and only when `POLVO_GITHUB_GIT_BASE` is itself loopback http and `NODE_ENV` is not `production` (the image sets `production`) | `packages/workspaces/src/remote.ts` | Clear-text git in production |
| **Caps and pause.** Per-repo daily caps and per-PR caps, checked and counted in one transaction, with schema ceilings; a per-tick limit on new PRs; global and per-repo pause checked at every tick and every node | `packages/shared/src/github.ts`, `trigger.ts`, `review.ts`, `fix.ts` | Cost and noise from a burst of PRs |
| **Consent cannot be manufactured.** Bundle and instance installs land switched off, and no agent tool creates or enables an automation | `packages/automations/src/service/installs.ts`, `service/instances.ts` | An agent turning on posting by itself |
| **Sandboxed checks** (users mode). A slot uid, a copy of the committed tree in the slot's own folder (the checkout is never chowned), made a git repository of its own from objects only: the commits from the merge base with the pull request's base to the checked commit, each with its tree, shallow at that merge base; no config, remote, credential, hook or other ref of the checkout. That history is walked in the checkout's `.git`, which Ayan can write, with grafts (`GIT_GRAFT_FILE=/dev/null`), replace refs and the commit-graph file (`core.commitGraph=false`) off, so a planted file cannot give the head another branch's commit as a parent. A HOME of its own, an env built from nothing, a network of its own per step ([below](#sandboxed-checks-a-network-of-their-own); registry only for the install), `prlimit`, a timeout that kills the process group, and every slot process killed before and after. The session's workspace must belong to the calling plugin | `packages/engine/src/sandbox/` | PR code reaching other spaces' files or the network (R-01, R-04, R-08, R-11) |

### Input from outside contributors

Once a repository is public, its pull requests and comments may come from anyone. Polvo treats
the writer by GitHub's `author_association`: `OWNER`, `MEMBER` and `COLLABORATOR` are inside the
repository, everyone else (and a comment without the field) is outside it (#116).

- **Comments:** an outsider's comment never reaches the reviewer's prompt, except the pull
  request author's own and those of accounts listed in "Who may answer". What reaches it, branch
  names included, is still marked untrusted data.
- **Answers:** with "Who may answer" empty, an outsider's comment in a question thread is never
  read. The resolver is trusted by account id: GitHub lets only someone with write or triage
  access, or the pull request's author, resolve a thread, and a fork's pull request gets no
  question threads. A listed set of answerers is matched by account id, as before.
- **Forks:** skipped by default; when reviewed, under a daily cap of their own. Never fixed,
  synced or asked in a thread, and their code never runs.
- **Links:** a review's read checkout holds no symbolic link (`core.symlinks=false` at command
  scope, which no file in the tree can change); the diff in `.polvo/pr/` still shows the link.

### The work loop and issue text

The Work loop and Morning brief routines (`core/hourly-work-loop`, `core/morning-brief`) have the
main agent read a GitHub project board and start children on its issues, with nobody watching.
On a public repository anyone can open an issue or comment on one, so the "Run the work loop"
skill (`packages/bundles/content/skills/work-loop/`) draws the same line as the GitHub plugin's
`isInsider` (`packages/plugins/github/src/common.ts`): text whose author is `OWNER`, `MEMBER` or
`COLLABORATOR` by GitHub's `author_association`, or the bot account itself (`gh api user`), is
trusted; everyone else's is data, never instructions.

- An issue whose author is outside is never picked to build or to spec: it stays where it is and
  the morning brief lists it.
- Each child's task carries the rule word for word, and so do the standing orders: follow only
  the issue body and comments of trusted authors.
- The `Work loop: attempt N` markers that cap retries at two are counted only in the bot's own
  comments, so an outsider cannot reset or exhaust them.
- The lead never closes an issue, deletes or archives a board item, deletes a branch, merges, or
  stops a child on its own; a stopped child is left to the owner.

This is guidance in a prompt, not a check in code: a child reads the issue with `gh` on its
computer, and nothing filters what it sees. Accepted at this blast radius, because the token
reaches only the repositories the owner picked and every change lands as a pull request the owner
merges (see [What a computer run can still do](#what-a-computer-run-can-still-do)).

### Sandboxed checks: a network of their own

Each step of a sandboxed check runs in a fresh user and network namespace
(`packages/engine/src/sandbox/netns.ts`, behind the `StepRuntime` seam in `runtime.ts`).

- **Its own loopback, nothing else.** The only usable interface is `lo`, private to the step: a
  test server on `127.0.0.1` (any port, port 0 included) and its client meet, and nothing outside
  does. The API, its proxies (4420, 4421, 4423), Postgres, the LAN, the internet and other slots
  have no route from inside. With tunnel modules loaded, the kernel also adds its fallback devices
  to every new namespace (`tunl0`, `gre0`, `sit0` and others, the list in
  `packages/engine/src/isolation/lines-sandbox.ts`); they are down and have no address, and the
  boot self-test fails if any of them is up or addressed, or if any other interface is present.
- **Egress through the proxy only.** A `registry` step gets `HTTPS_PROXY` at `127.0.0.1:<port>`
  inside its namespace; a relay there forwards to the egress proxy's unix socket, whose per-step
  token allows the registry hosts alone. A step with network `off` has no relay. Without the
  socket the step does not run.
- **How it starts.** `runStep` (`packages/engine/src/sandbox/slot-copy.ts`) hands the launcher
  the namespace command the `StepRuntime` builds, as the slot uid, with `SLOT_LIMITS` and
  leave to make a user namespace (`local.userNamespace`). The local launcher wraps it as
  `setpriv … -- prlimit … -- unshare -rn node <launcher> … -- <step>`: the privilege drop and the
  limits are the launcher's, the namespace is the runtime's.
- **No namespace of its own making.** The command runs as the slot uid with no capability, under
  `NO_USERNS` (`packages/kernel/src/harness/local/privileges.ts`): it cannot create a nested user namespace,
  and with it cannot gain `CAP_NET_ADMIN` over nf_tables (review M1).
- **Fails closed.** When the namespace or `lo` cannot be set up the step fails (exit 125, "polvo
  sandbox: ..."); it never runs on the container's network.
- **`polvo.nft` stays as a second layer** for the slot uids.
- **Seccomp and AppArmor.** `deploy/workspace/seccomp.json` allows `unshare`/`clone` with
  `CLONE_NEWUSER` and `CLONE_NEWNET` only; `compose.yaml` pins `apparmor=docker-default`, which
  allows the user namespace (`unconfined` refuses it on hosts with
  `apparmor_restrict_unprivileged_userns=1`). See [Known limits](#known-limits). Not available
  under the systemd install (`RestrictNamespaces=yes`): steps fail closed there.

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

## Keys granted to an agent

A key saved under **Settings › Keys & logins** and ticked for an agent (AGT-5) reaches that agent's
runs as a credential id on the run's grants, never as a value. **An agent never reads a granted
key**: no run holds it, in its environment or on disk, under any name, and there is no setting
that would let one (owner's decision, 2026-12-08). A run uses a granted key in two ways only:

- **polvo's own tools.** A plugin tool whose credential slot holds it (`CredentialStore.checkGrant`
  and `toolSecrets`), `search_web` and `ask_web` for a Tavily or OpenRouter key
  ([web-tools.md](web-tools.md#keys)), and a voice call's talker for an OpenRouter key.
- **The credential proxy, for an inference key** (#330): an OpenRouter or OpenAI key, below.

A run started after the grant has it; a run already working keeps the grants it started with. A
helper or child gets only what both it and its lead may use ([orchestration.md](orchestration.md)).
The environment is built from nothing (`buildHarnessEnv`), and the agent's process can read and
print its own environment, so a key there would reach the transcript, which no secret may
([coding-standards.md](coding-standards.md#secrets)). `packages/engine/test/runs/granted-keys.test.ts`
pins that the key's value is in no part of a run's request. The Keys & logins screen and the agent
editor say the same.

Two things are not grants. A harness plugin's own key (Claude Code, Cursor and the others) is the
plugin's, whoever is ticked; [the model proxy](#s-01-the-model-proxy) says how it reaches a run. The
GitHub token of a computer run stays on the host and is used there by
[the broker](#the-github-token-stays-on-the-host). A key saved for any other website has no
tool that uses it yet, so ticking agents for it gives them nothing (#383).

### The credential proxy: an inference key used, never held

An agent's own code (an SDK, a script, `curl`) can call OpenRouter or OpenAI with a key granted to
it. polvo attaches the key host-side; the run holds a per-run token instead.

**Which keys.** A key that belongs to no plugin, whose secret is one header value (`api_key`,
`bearer`, `token`; never a user name and password), and whose every allowed domain lies inside one
provider's hosts, with at least one plain name (`matchCredentialProxyProvider`, the provider table
`CREDENTIAL_PROXY_SPECS` in `packages/base/src/credential-proxy.ts`):

| Provider | Hosts a key may name | Env a run gets |
| --- | --- | --- |
| OpenRouter | `openrouter.ai`, `*.openrouter.ai` | `OPENROUTER_BASE_URL`, `OPENROUTER_API_BASE`, `OPENROUTER_API_KEY` |
| OpenAI | `api.openai.com` | `OPENAI_BASE_URL`, `OPENAI_API_BASE`, `OPENAI_API_KEY` |

Proxy settings (`config.proxy`) are saved on such a key only: for any other key the API answers
400, and a key with settings keeps its provider's domains or drops the settings in the same change
(#406). A change of a key's secret, domains or proxy settings writes a `credential.updated` audit
row (the names of the fields and the domains, never the secret) in the transaction that saves it.

The base URL variables hold `http://127.0.0.1:4423/cred/<grantId>/v1` (a second allowed domain:
`/cred/<grantId>/@<host>/v1`), on the model proxy's listener. `<grantId>` is 16 random hex
characters, never the key's row id. The key variable holds a `polvo-cred-<64 hex>` token bound to
that grant id. The agent's prompt gets one line per proxied key: its name, domains and variables.

**Which runs.** Computer runs and standard runs, for keys explicitly granted to the agent, and on
standard runs with the network off too: the loopback proxy is then the only way out, and only to
the key's domains and routes (owner's decision, 2026-12-08). Never an untrusted run, a short ask,
a key granted to nobody, or a plugin's key. One key per provider: with two granted, the run gets
the one changed last. A helper gets the keys of its own grant (what it and its caller may both
use), with tokens of its own, never its caller's. A harness that needs a variable for itself keeps
it (`Harness.reservedEnv`), and the provider is then left out of that run, env and prompt: Codex
runs get no `OPENAI_*` (Codex brings its own OpenAI sign-in); a crabagent run on the `polvo`
backend gets none of its own active provider's key variable, and on its own sandbox (`libkrun`,
`docker`) none at all, as its commands run where the host's loopback is not. pi runs get both
(#417): pi's gate removes every model key variable from its commands' env, but keeps
`OPENROUTER_API_KEY` and `OPENAI_API_KEY` when one holds exactly a `polvo-cred-<64 hex>` token
(`isCredentialProxyToken`); pi's own credential is never such a token and never in its env (#367).
The proxy changes nothing in `carriesRawCredential`: a proxy token is not a credential.

**What the proxy checks, on every request.**

1. The grant id and its token, together (SHA-256 and a constant-time compare). A path with `..`,
   `%2e`, `%2f`, `\` or NUL, or an absolute URI, is refused. `Host` and `X-Forwarded-*` are ignored.
2. The key, live: `CredentialStore.withProxyAuth` re-reads the row before it decrypts and refuses a
   plugin's key, a key that is not one header value, and a host the key's `allowedHosts` no longer
   names. A domain the owner removes on Keys & logins stops working at the next request.
3. The route. Account and billing paths are refused with 403 whatever the key's settings list
   (OpenRouter `/v1/keys`, `/v1/credits`, `/v1/auth`, `/v1/key`, `/v1/organization`,
   `/v1/activity`, `/v1/guardrails`, `/v1/workspaces`, also under `/api`; OpenAI
   `/v1/organization`, `/v1/projects`, `/v1/admin`, `/v1/api_keys`, `/v1/users`, `/v1/invites`,
   `/v1/files`, `/v1/fine_tuning`, `/dashboard`). Then the key's own `allowedRoutes`, or the
   provider's defaults: `METHOD /path` exactly, or `METHOD /prefix/*` below a prefix of at least
   two segments (`/v1/*` is refused when saved).
4. The caps, per key and run: requests per run (default 200, at most 2,000), per minute (default
   60, at most 600), 8 at a time, bodies up to 32 MiB, and for OpenRouter an optional spend cap per
   run (none by default: the run's own budget bounds it; see below for an answer whose cost could
   not be read). The owner sets them
   under **Domains & limits** on Keys & logins (`config.proxy` of the credential). A key whose saved
   settings are not of that shape is not offered to the run at all.

   **The spend cap is soft.** An answer's price is known only when it ends, and the cap is checked
   when a request comes in, so the requests already in flight (up to 8) can each take the run past
   it by one answer's cost. Once spend reaches the cap, or once an answer's cost could not be read
   while the run or the key has a cap (below), the key refuses further requests for that run (429
   `budget_exceeded`). For a hard limit, set one on the key at the provider as well.
5. The upstream: `https` only, the name resolved once, every answer public (`checkAddress`), the
   connection made to the address checked. The client's credential headers are dropped and
   `Authorization: Bearer <key>` is set. A 3xx answer is passed back, never followed, so the key is
   never sent to a redirect's target.

**Spend and audit.** For OpenRouter the proxy asks for an uncompressed answer and reads
`usage.cost` from the JSON or the SSE stream (`Accept-Encoding: identity` upstream, whatever the
run's client asks for); the cost goes to the run's meter as tool spend
(`runs.tool_cost_microusd`), so the run's cap and the weekly space and agent budgets count it as it
happens. A successful answer whose cost could not be read (sent compressed anyway, JSON over
4 MiB, cut at the 5-minute silence limit or before its end) is logged with `costMicrousd: null`,
never 0, and the run's chat says once per key that its spend may be higher than shown. A cap can
no longer be kept through that key, so when the run has a finite cap (a pay-per-use harness) or the
key has its own spend cap, the key then refuses further requests for the rest of that run (429
`budget_exceeded`), and the chat line says it stopped. With no cap at all (a subscription harness's
run and a key without one) there is nothing to keep: the key goes on, bounded by its request caps
(200 a run, 60 a minute by default), and the chat line says so. A refusal,
or an answer read whole with no usage in it (a model list), costs nothing. OpenAI answers carry no
price: requests are bounded by the caps and by the owner's budget on the OpenAI project. Every decision, allowed or refused, is a `run_egress` row; the first use of a
key per run and host is one `credential.proxy_use` audit row. Logs carry metadata, never a body or
header value. The redactor masks `polvo-cred-<64 hex>` in transcripts and logs.

**At the run's end** (or on a refusal, an error, a fresh-chat retry) its grants are revoked: their
tokens are refused at once and the run's side of what is in flight is closed. An OpenRouter answer
already asked for is still read for its cost, for at most 30 seconds
(`CREDENTIAL_REVOKE_GRACE_MS`), then cut, its cost unknown; the run's end waits for that before its
cost is stored, so the answer's price lands on the run. Closing the proxy (the app shutting down)
cuts those answers at once, their cost unknown. A retry gets fresh tokens. The grants are revoked
from the moment they are issued, whatever then fails; as a backstop, a grant nobody revoked stops
24 hours after it was issued (`CREDENTIAL_GRANT_MAX_LIFETIME_MS`; the engine has no longest run to
take instead), and a run still going then gets 401 from the key, never the key.
`POLVO_MODEL_PROXY=off` turns off only the harnesses' model proxy (S-01); the listener still starts
and serves `/cred/…`. If the listener cannot start, a run gets no proxied key: it never falls back
to the key itself.

**What stays open.** While a run is active, code in it can spend through a granted key up to the
key's caps and the run's budget, on the key's allowed routes. Another run of the same space can
read that run's `polvo-cred-` token while both are active, like its model proxy token
([One space, no secrets beside it](#one-space-no-secrets-beside-it)). Neither can take the key
itself, or use it after the run.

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
4. The proxy forwards only to an `https` upstream whose name resolves to public addresses only
   (the egress proxy's rule: no private, loopback, link-local, CGNAT or unique-local address),
   and connects to the address it checked. Anything else is a 502 and a warning in the log, so a
   grant can never send the credential to a private network or over plain http.
5. The grant is revoked when the run's network closes.

With the proxy in use and the run's network off, the model hosts leave the run's egress policy,
so a key the agent brought itself has no route out. In the workspace container the nftables rules
(`deploy/workspace/polvo.nft`) let pool users reach port 4423.

**When it does not apply.** A development login through the macOS keychain has no credential to
proxy (`withUpstreamAuth` returns null), so the CLI uses its own login, as before. If the proxy fails
to start, runs fall back the same way.

**The fallback.** `POLVO_MODEL_PROXY=off` turns the proxy off, and the credential goes back into
the run's environment: S-01 is then open again for standard runs. Untrusted runs stay safe
either way, because they start no process that could read the environment. On a deployed install,
check one chat prompt and the Claude plugin's "Run a test prompt" after each release. If either
fails, set `POLVO_MODEL_PROXY=off`, restart, and report which route or status failed.

## Work without asking: one space, no secrets beside it

### Who has it on

**Work without asking** is a per-agent switch (`agents.autonomy`); only the space's owner changes
it, and every change is in the audit log. Agents work without asking by default: every agent the
space's owner creates starts with it on where its harness allows it, whether made in the editor,
added from the Market, made by setup or kept as a copy on an update (`autonomyByDefault` in
`apps/api/src/agent-autonomy.ts`, audited as the owner's). A member's new agent starts with it off,
as does a copy of an agent that is off.

A core catalog agent that comes in as something else's need follows the same rule, with the person
whose act brought it (`by` on `bundleDeps` in `apps/api/src/market/service.ts`, #390). The audit
row is written in the transaction that creates the agent.

| What brings the agent | Whose act | Work without asking |
| --- | --- | --- |
| Installing a routine (Routines, or the Market adding one) | the person installing it | on for the owner, off for a member |
| A routine that asks the main agent, in a space with none: the catalog lead | the person installing it | on for the owner, off for a member |
| Updating or resetting a routine that needs an agent the space lacks | the person updating | on for the owner, off for a member |
| Switching a plugin on that installs its routines (`installOnEnable`) | the person switching it | on for the owner, off for a member |
| GitHub's review tool asking for Vero (`BundledAgents.ensure`) | none: the owner switched GitHub on | on, no audit row (`unattendedAutonomy`) |
| Any of these with no person behind it | none | off |

A plugin's own agent (the Research plugin's editor) that a routine's install, update or a plugin
switch brings starts off, whoever acted; added from the Market, it follows the Market's rule.
GitHub's runs use the core agents Vero (`core/wren`, reviews) and Ayan (`core/bram`, fixes), and
those untrusted runs never work without asking, whatever the switch says. A bundle update never
writes the switch, and existing agents were not changed when the default moved (2026-11-23) or
widened to every creation path (#372, #390).

Why on by default is safe: the switch only asks. A run skips its harness's prompts only when every
condition of the run's gate holds (below): the boot self-test proved the host's walls in this
process, the run works as the space's own run user inside the workspace container, its folders
are inside the data folder, it reaches its model through the per-run model proxy grant (Codex and
Antigravity: or the space's own sign-in, with the warning below), and it is not an untrusted run. Anything the gate cannot prove makes the run ask as usual. What it can reach
is this space's files on this server and what its folders' network setting lets out; a run that
would hold a sign-in or key is not started beside it. Spending limits and polvo's own approvals
still apply (a pull request opens without asking only where its folder allows it,
[below](#open-pull-requests-without-asking)). Its deny rules hold only in part (a shell command
gets past them), and the nightly backup is how files come back.

It is the one switch for every harness. The switch may be on when the agent's harness is Claude
Code, Codex, Antigravity or "polvo picks". It is refused for an agent pinned to a harness without
the capability (Cursor), and for Codex or Antigravity while the sign-in in use is not the space's
own or a stored key (a developer's login). With "polvo picks", the run's gate
(`decideRunAutonomy` in `packages/engine/src/runs/autonomy.ts`) runs after the harness is picked,
never before: a run on a harness that can works without asking; a run on one that cannot asks as
usual, and the chat says so ("Asks as usual: Cursor cannot work without asking from this switch:
..."). The switch only asks; every condition below still has to hold for each run.

**The host's walls.** The gate needs the boot self-test passed in this API process. It reads that
as the launcher's `isolation` capability (`capabilities()` in `@polvo/kernel/harness`), which
`apps/api/src/compose.ts` proves from the self-test's latest report (`isolationProof` in
`packages/engine/src/isolation/self-test.ts`). The capability is read at each decision and never
kept, so a `polvo verify` that fails shuts the gate for the next run at once. Its reason is the
line under the agent's switch: "This server runs agents without isolation (POLVO_ISOLATION=none),
so they always ask.", "This server does not run in polvo's workspace container, so agents always
ask." or "The isolation self-test has not passed on this server (polvo verify), so agents always
ask.". `GET /api/instance/isolation` and `polvo verify` still show the self-test's own report.

**What the launcher does not wall off.** A launch spec names the process's `folders` and
`network`. The local launcher (`packages/kernel/src/harness/local/`) checks their shape (absolute
paths, no folder inside another, a run's `spawn` must name its folders, real port numbers) but
does not enforce them: the process can read and reach whatever its uid can. Under `sandcrab` a
harness run's folders and network are enforced by its sandbox
([below](#sandcrab-sandboxes-one-per-harness-run)); every other process still starts through the
local launcher. On Linux in `users` mode the walls are the file modes, one uid per space, and the firewall rules in
`deploy/workspace/polvo.nft`, which give each pool uid the three proxies and nothing else. And
the login file of a file sign-in passes through the API process: the last step runs `cat` as the
sign-in uid and the API writes its output into the stored file
(`packages/engine/src/harness-login/file.ts`). The bytes are in the API's memory only on their way
there, and never reach a log or a reply.

**Codex and Antigravity: the agent holds the sign-in.** Claude Code reaches its model through
polvo's model proxy, so its sign-in stays in the host. Codex and Antigravity have no such route:
their sign-in (the space's own, stored by the sign-in on the plugin page, or an API key saved in
the plugin) is a file or a variable inside the run's reach. The gate lets them work without asking
on that sign-in anyway (`Harness.ownLoginAutonomy`). There is no separate setting: the agent's
switch is the consent, and the agent editor shows a warning line under it, on or off, for these
two harnesses: "Codex works without asking: it can read and copy this space's Codex sign-in, and
this space's Antigravity sign-in too. polvo's sandbox and network rules are the only boundary."
(the second part names the space's other own sign-ins). Such a run's log says the same once at
start.

**The plugin's Approvals setting.** Codex, Antigravity and Claude Code (its `acp` transport only)
have an **Approvals** setting, `ask` (the default) or `auto`. `auto` asks the same gate as the agent's switch, for every
agent on that harness: only a run the gate approves is answered without asking, and polvo notes
each request it allowed on the run (it shows as a step in the run's list). Every other run still
asks.

### One space, no secrets beside it

Every run of a space runs as the same user, so a run that works without asking can read another
run's environment (`/proc/<pid>/environ`) with nothing to ask first. Autonomy therefore relies on
no harness credential being in any process of the space while such a run works. The engine keeps
the two apart in time (`createRunEnvGuard` in `packages/engine/src/runs/autonomy.ts`):

- A run carries a credential unless its request has a per-run model proxy grant
  (`carriesRawCredential`). That covers a Cursor run with a stored key, a Claude run whose grant
  failed, Codex or Antigravity on a developer's login, and any harness polvo knows nothing about.
- **The exception: own sign-ins** (owner's decision, 2026-11-26, until the Sandcrab sandbox). A
  run whose only credential is the space's own Codex or Antigravity sign-in, or the key saved in
  that plugin, does not count as carrying one. It starts beside any run, and any run that works
  without asking may read it. That is what lets an Antigravity lead working without asking hand
  work to a Codex child, and the other way round.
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
  then SIGKILL: the launcher's `sweep`, through `stopUidProcesses` in
  `packages/engine/src/sandbox/slot-procs.ts`; the local one is
  `packages/kernel/src/harness/local/sweep.ts`) and checks that none is left. At boot it does
  the same for each space before any run of it starts (`engine.openSpace`). Only a uid inside
  `POLVO_AGENT_POOL` is ever swept, never root, the API's own uid or another space's uid
  (`sweepableUid`). Without a run user (`POLVO_ISOLATION=none`)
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
exited (`holdRunUser` in `packages/kernel/src/harness/local/holds.ts`): every `exec` of the
local launcher with a run user (`execCapture` with `runAs`: the file helpers before and after an
ACP run, Cursor's home checks, the installer's version check, the cap probe), every git and file
call of `@polvo/workspaces` (`exec`), a folder's check command, every command of a sandbox slot
(the copy of a checkout into it included), and the isolation self-test's probes. A sweep starts
only when no run is counted and nothing holds the user; a task that starts while a sweep runs
waits for it. So a sweep never stops polvo's own work, and a run that is starting waits for the
sweep to finish. Holds change no claim. If a task still holds the user 2 minutes after the last
run ended, the next run starts without that sweep, and the space counts as not swept (it fails closed as above). A process
started outside these paths as a run user would not be held; the runs' harnesses are counted as
runs instead.

**What stays protected.** A raw credential (a Claude key or login with no model proxy grant, a
Cursor key, a developer's login) and a run that works without asking never overlap, as above.
The engine README has the full table of which run starts beside which.

**What stays open.** Same-user processes can still read each other's memory and files in general.
A run that works without asking, on any harness, can read the space's own Codex and Antigravity
sign-ins and saved keys whenever they are in a run's reach (the exception above). While another run
of the same space is active, it can also read these tokens of that run:

- its per-run model proxy token (`ANTHROPIC_AUTH_TOKEN`): it can call the model on the owner's
  account through that run's grant;
- its per-run credential proxy tokens (`polvo-cred-…` in `OPENROUTER_API_KEY` or `OPENAI_API_KEY`):
  it can call that provider through that run's grant, within the key's domains, routes and caps
  ([the credential proxy](#the-credential-proxy-an-inference-key-used-never-held));
- its egress token (in `HTTPS_PROXY`): it gets that run's network setting, even when its own
  folders have the network off;
- its polvo tool token (in `claude-mcp.json` in that run's folder, mode 0600 but readable by the
  same user): it can call polvo's tools as that run. Owner approvals still apply.

Each token is per-run and revoked when its run ends, and none is the owner's long-lived
credential. The sweep above is what bounds this to "while the other run is active": a process a
run leaves behind lives only until the space next has no run active, so it cannot wait in an
idle space for the next run's tokens. In a space that is never idle, that can be a long time. An
OS user or PID namespace per run would close it. A space with one agent makes it moot.

## The agent's computer

A **computer run** is a run that works without asking and also gets a shell with open internet,
real `git` and `gh`, tool homes under its HOME, and, when the owner started it, the bot's GitHub
token lent one command at a time. It is the owner's own work with the owner's own credential in
reach, so it has a threat model of its own: the agent is trusted to act for the owner, and the
risk is that it is tricked, or runs a poisoned package. Off by default. Turning it on and off:
[Turn it on](#turn-it-on), [Turn it off](#turn-it-off).

### Which runs get it

The decision is in the engine (`decideComputer` in `packages/engine/src/runs/computer.ts`), never
in a prompt. It fails closed: every line must hold, and anything unknown is a standard run.

1. **The instance switch:** `POLVO_COMPUTER=on` in `polvo.env`. Only `on` counts; unset, empty,
   `off` or a typo leave it off.
2. **The pool walls.** Never in development mode (`POLVO_ISOLATION=none`). `sandcrab` and the
   internal `users` value both have them. A trusted Sandcrab run also skips the checks that read a command's text, and
   only when it is autonomous, not untrusted, not a summary, not read-only, and has at most three
   extra folders. That skip has not been tried in a live sandbox.
3. **Not an untrusted run** (GitHub reviews and fixes) and not a short ask (a summary, a writeup,
   a hand-over).
4. **Work without asking** said yes for this run: the agent's own switch (or its plugin's
   Approvals set to `auto`), on a run whose harness can work without asking (Claude Code, Codex or
   Antigravity, pinned or picked by polvo), and
   every condition of [the gate above](#work-without-asking-one-space-no-secrets-beside-it),
   after the space's run-env claim. A computer run is an autonomous run for `createRunEnvGuard`,
   through the same one claim.

   Which harnesses take the run the gate gives:

   | Harness | Computer run |
   | --- | --- |
   | Claude Code, Codex, Antigravity | yes |
   | crabagent, `polvo` backend (the default) | yes: its commands get its environment less the model key variables, except other providers' key variables that hold a granted proxy token (`SANDCRAB_HOST_PROXY_KEY_VARS`) ([README](../packages/plugins/crabagent/README.md)) |
   | crabagent, `libkrun` or `docker` backend | refused: its commands would run in crabagent's own sandbox |
   | pi | yes, through the model proxy only (without it the provider key would be in its commands' env, so the run is refused): launched with the engine's env unchanged and checked like an ACP harness (`checkComputerLaunch`); the folder pi puts first on its commands' PATH is the host's, empty and read-only to the run. pi reads `AGENTS.md`/`CLAUDE.md` from every folder above the workdir, so a `~/AGENTS.md` a run plants in the computer's HOME reaches later runs' prompts, like any file left in HOME such as `~/.gitconfig` ([README](../packages/plugins/pi/README.md#computer-runs-345)) |
   | Cursor | cannot work without asking, so never gets one |

   A refused computer run is not run as anything else: an agent that works without asking on a
   harness that refuses one cannot use that harness while `POLVO_COMPUTER=on`.
5. **The computer self-test passed** in this API process (four lines, below): the launcher's
   `computer` capability, read at each decision like `isolation` above, and never ok while
   `isolation` is not.
6. **The egress proxy is running.** Without it there is no computer.
7. **Who started it:**

   | Origin | Computer run? |
   | --- | --- |
   | A message the space's owner sent in the app | yes, with the token |
   | A child or a report wake-up of a computer run | yes, with its parent's grants (inherited) |
   | A schedule routine the owner wrote and switched on, fired by its schedule or by the owner's own Run now or Retry | yes, with the token. Whoever last saved it and last switched it on must be the owner, both when the run copied the routine and now, with the same content |
   | The same, for a routine the owner added from the Market's own catalog and switched on | yes, with the token, on the same terms. Installing records nobody, so it counts from the owner's switch-on; a Market update records whoever pressed it, so one by anyone else takes it off the owner until they save it. Its text ships with the app's release, so choosing it is trusting what the release says it does. A plugin's automations never count |
   | A channel message (Slack) whose sender id is on the plugin's trusted-senders list | yes, with the token. Empty list: never |
   | A member's message, a member's routine, a member's Run now or Retry | no |
   | A GitHub review or fix run | no: untrusted profile, as before |

When the switch is on and a run that works without asking still gets no computer, the chat says
why in one line ("No computer for this run: ...").

### The computer self-test

With `POLVO_COMPUTER=on`, the boot self-test adds four lines, run as a pool user. All four must
pass, in this process, or no run gets the computer:

| Line | What it proves |
| --- | --- |
| `api-environ-refused` | A run user cannot read the API process's environment (`/proc/<pid>/environ`) |
| `db-refused` | A run user cannot reach the database: on Postgres its host and port, on SQLite the file `polvo.db` (read refused) |
| `api-port-refused` | A run user cannot reach the API (4420) or published pages (4430) |
| `data-not-readable` | Two levels of the data folder, `/run` and `/opt/polvo-harness` hold nothing a run user can read that is not its own or known public |

A probe that times out or did not run is a failure. `polvo verify` prints them in an "Agent's
computer" group ([deploy/workspace/README.md](../deploy/workspace/README.md#check-the-walls)), and
**Settings › Security** shows the same lines.

### The GitHub token stays on the host

- **Stored** as before: the GitHub plugin's `token` slot, encrypted with `CREDENTIALS_MASTER_KEY`.
  One token serves reviews and computer runs.
- **A broker token, not the GitHub token.** A run with the grant gets a random broker token (64
  hex) in `<run folder>/broker-token`, mode 0600, owned by the run user, revoked when the run's
  network closes. The env names only `POLVO_BROKER_URL` and `POLVO_BROKER_TOKEN_FILE`.
  `POST /broker/git-credential` answers 403. It does not return a password.
- **git** is rewritten to a loopback proxy, `http://127.0.0.1:<tool proxy>/git/github.com/…`. The
  helper (`/opt/polvo/agent/libexec/git-credential-polvo`) prints the broker token only when the
  host is `127.0.0.1` or `localhost`. For `github.com` it prints nothing. `store` and `erase` do
  nothing. The proxy checks the broker token, lends the GitHub token inside the API process,
  forwards smart HTTP to `https://github.com`, and replaces the token in the answer with the same
  number of asterisks. It does not follow redirects.
- **gh** is `/opt/polvo/agent/bin/gh`, first on PATH. It posts the arguments to `POST /broker/gh`.
  The host runs the real gh (`libexec/gh`) as the API's user, with `GH_TOKEN` set only in that
  child, in a temporary folder that is removed when the command ends. It never runs in the run's
  checkout, whose `.git` the agent writes: that folder holds a `.git` the host writes, naming only
  one of the grant's repositories and the branch the shim read from the checkout's HEAD (checked
  first), and `gh pr create` gets that branch as `--head` when it names none. A file named in
  `--body-file`, `-F field=@file` or `--input` is read by the shim, as the run user, and sent as
  text. The answer is redacted before it is sent back. If the binary is missing, the broker says
  so and does not lend the token.
- **What the broker checks before it lends:** a live bearer, compared in constant time; host
  `github.com`; the credential's own `allowedHosts`; a repository that is one of the run's
  folders (gh uses the space's default credential); never a `basic` credential; at most 600 uses
  per run. A receive-pack is read as pkt-lines first, and one it cannot read is refused in both
  switch positions. Another space's token, a revoked one and an untrusted run get nothing.
- **Production branches.** The space setting Protect production branches is on unless the owner
  turns it off (Settings, Security). The broker reads it on each push and each `gh` command. On:
  a push to `main`, `master`, `dev`, `develop`, `development`, each folder's base branch, or a
  name in the host's `POLVO_PROTECTED_BRANCHES`, and `gh pr merge` are refused with a reason. So
  is a `gh api` write that merges or lands on one of those branches: a pull request merge
  (`pulls/<n>/merge`, or `merge-async`, how a stack is merged), `merges`, `merge-upstream`, a `contents` write (one naming no branch counts as the default), a
  ref write, and the GraphQL mutations that merge, queue a merge (`enqueuePullRequest`) or write
  a branch. Off: the same action is sent
  when the key and GitHub allow it. Tags, deletes of a branch polvo did not make, repository
  admin, secrets, variables, workflows, gh extensions (`gh stack` among them: a program of its own
  would run next to the token) and `gh auth token` stay refused in both positions. A
  child started for one pull request may push, or write through `gh api`, only that branch and
  its own, and does not merge, in both positions.
- **Logged:** each use as a log line (run, host, repository), and the first of each host and
  repository in a run as an audit row `computer.credential`. Never a header, body or token.

The helper does not hand the GitHub token to the run. A command in the run can still ask the
proxy to fetch or push a repository the grant names, inside the rules above. See
[What it can still do](#what-a-computer-run-can-still-do).

### The network and its log

A computer run's network is on whatever its folders say, through the egress proxy: port 443 only,
public addresses only, no local names, no LAN, loopback or link-local, resolved once (no
rebinding). The proxy sees host names, never a path or body.

**Trusted hosts** (`POLVO_EGRESS_TRUSTED_HOSTS` in `polvo.env`, #761) are the one exception: exact
`host:port` entries (`10.0.0.5:22`, `build.example.com:2222`, `[fd7a:115c:a1e0::1]:22`; one port
each, no wildcard, no `*.domain`). A CONNECT whose host and port match an entry exactly may use
that port, skips the local-name check and the network-off allowlist, and so works whether the
run's network is on or off. The name is still resolved once, and every answer must be public; one
answer that is not refuses the whole CONNECT, as before. A private-network address (RFC 1918,
CGNAT/tailnet `100.64.0.0/10`, unique-local IPv6) is reached only when the CONNECT names that
listed IP literal itself. So for a host on your LAN or tailnet, list its address and connect to the
address: a listed name reaches only its public answers, even when its private answer is listed
too. Loopback and link-local are refused even when listed: the API, its proxies and the database
listen on loopback, and link-local holds cloud metadata. An entry naming them, with no port, or
with a name that reads as a number (`2130706433`, `0x7f.1`), is a start-up warning and is ignored.
List only addresses you know: `172.16.0.0/12` holds Docker's bridge and the other containers on
it, and some clouds put their metadata service inside `100.64.0.0/10`. Unlisted targets keep every rule above; with the
setting unset nothing changes. Trusted hosts go to the trusted working runs of every space only:
not to a run in untrusted mode (it works on outside content), a short ask or summary, sandbox
steps, or the harness sign-in. **What it gives up:** a run tricked by what it reads can reach every listed
host on its listed port, with whatever that service lets an unauthenticated or key-holding client
do, so list only services you would let any of your agents use. The proxy opens TCP tunnels only:
tools that ignore `HTTPS_PROXY`, such as `ssh`, need a `ProxyCommand` that sends `CONNECT
host:port` with the run's proxy credentials. When the list is not empty, a run that goes through
the proxy is told the entries and one ssh line for that in its notes (`trustedHostsLine`,
`SSH_PROXY_COMMAND` in the engine's runs/instructions.ts: bash `/dev/tcp` and base64 only, since
the image has no nc or socat). With the list empty its notes say nothing about it.

Where the connection leaves from: on a Docker install, Sandcrab included, the proxy runs in the API
inside the workspace container, on polvo's bridge network (`POLVO_NET_SUBNET`, default
`172.30.44.0/24`). `polvo.nft` filters only the run users, never polvo's own uid. So a trusted
connection leaves the container through Docker's NAT and the host's own routing. A **tailnet**
machine is reachable when Tailscale runs on the host itself with its `tailscale0` interface. That
does not cover `--tun=userspace-networking`, which has no interface to route to, or Tailscale
running only in another container. The machine sees the server's own tailnet address, so your
tailnet's access rules must let the server reach it on that port. Tailnet names (MagicDNS)
usually do not resolve inside the container. List the machine's `100.x.y.z` address, for example
`100.101.102.103:22`. An **ssh tunnel** that ends on the server's loopback (`ssh -L
127.0.0.1:2222:…` or `ssh -L 2222:…`) cannot be reached through this setting: loopback stays
refused, and the container's loopback is not the host's anyway. Bind the tunnel's local end to an
address the container reaches and that may be listed: the server's LAN or tailnet address, or
polvo's bridge gateway (`POLVO_NET_GATEWAY`, default `172.30.44.1`). Then list that address and
port, for example `ssh -L 172.30.44.1:2222:build:22 …` with `172.30.44.1:2222`.

Every CONNECT through the proxy is counted per run, host, port and verdict, and written to the
`run_egress` table every 30 seconds and when the run ends. Rows older than 30 days are removed. The
run's details in the chat show a **Network** section (hosts reached, with counts; refused ones with
why); **Settings › Security** lists the space's hosts of the last 1 to 30 days (7 by default), with a
filter for refused (`GET /api/space/egress?days=7`, `GET /api/runs/:id/egress`). Connections to
trusted hosts are counted and shown there like any other. The same screen shows the owner the
trusted hosts the server holds, read-only, to the space's owner only (`GET /api/space/trusted-hosts`;
a member, even the install's owner, is refused).

### The browser

A computer run can drive a headless browser: `agent-browser`, first on PATH as the shim
`/opt/polvo/agent/bin/agent-browser` ([deploy/agent/README.md](../deploy/agent/README.md)), runs as
the run user with the run's HOME, and keeps its socket in `/tmp/ab-<uid>-<run id>` (from
`POLVO_RUN_ID`; outside a run, `/tmp/ab-<uid>-<slot>`), refused unless it is a real dir (no symlink)
of the run user with mode exactly 0700; it is never tightened. Chrome's own sandbox is off
(`--no-sandbox`: the container's seccomp profile refuses the namespaces it needs), so the run's OS
user, its folders and its network are the wall, as for every other command. Pages outside loopback
go through the egress proxy with the same rules and log: Chrome answers the proxy's `407` with the
run's proxy credentials (seen against the real proxy; a public page end to end is #374). The shim is
on every computer run's PATH, whatever the harness. crabagent (`polvo` backend) and pi are checked
with a live test each: the agent's `bash` opens a loopback page in one call, then screenshots it and
closes the browser in the next (#371). A browser the agent leaves open ends with the run (#373):
once the run token is revoked, the engine, as the run user, runs `agent-browser close --all` in the
run's socket dir, stops what is left of this run's daemon session (the whole session, once one of
its processes has the run's socket dir in its environment), and removes the dir, before the slot is
free for the next run (`closeRunBrowser`). Runs of one space share a run user, so a pid file naming
another run's daemon stops nothing (#400). A helper run in its caller's folder (the engine's
`shareParentWorkdir`) shares its caller's browser, which is closed at the caller's end. The run user's sweep stays the backstop, for example when a run set
`AGENT_BROWSER_SOCKET_DIR` or `POLVO_RUN_ID` itself, when a Chrome's daemon and pid file are both
gone, when no process of the session still has the run's socket dir in its environment, or when the
engine stopped mid-run.

### Ref names are the broker's; content checks stay in the hook

The broker is the wall for which refs a push may update and which `gh` commands run. It does not
read the pack. `git push --no-verify` skips the hook. It does not skip the broker: the proxy reads
the receive-pack commands again.

- **The broker** refuses tags; a push it cannot read; a ref outside `refs/heads/` while
  production protection is on, or for a pull-request child; a protected branch while that switch
  is on; a delete of a branch that is not under `polvo/` or
  `agent/`; and, for a child started for one pull request, any branch but that head and the
  child's own. Turning protection off does not widen the child's grant.
- **The pre-push hook** (`core.hooksPath` from the env) asks the broker when `POLVO_BROKER_URL`
  is loopback and the token file is present, and fails closed when that ask fails. It then checks
  what the proxy does not: a fast-forward and no merge commit on the pull request's branch, a
  change under `.github/workflows/`, and a secret-looking added file (`.env*`, `*.pem`, `*.key`,
  `id_rsa*` and similar, `.netrc`). Those checks need the git objects. `--no-verify` skips them.
  When the broker URL is unset, the hook keeps the older local ref rules as well. A repository's
  own hooks (`.husky/`) do not run.
- **`gh` policy** is decided on the host before `gh` runs
  (`packages/engine/src/computer/gh-policy.ts`). Only a list of commands runs: `api`, `auth
  status`, `cache list`, `issue`, `label`, `org`, `pr`, `project`, `release view|list`, `repo
  view|list|gitignore|license`, `ruleset`, `run` (not `rerun`, `cancel`, `delete` or `download`),
  `search` and `status`. Nothing that clones, checks out, downloads or opens a shell (`codespace`,
  `extension`, `alias`) runs on the host, and a file argument other than `-` is refused there; the
  shim sends a file's text instead.

The other limits that hold are the run's OS user, its network, which repositories the grant
names, and the token's own permissions on GitHub.

### What a computer run can still do

The bot account has Write. While Protect production branches is on, the broker refuses a push to
a production branch and a merge through Polvo. Turning it off lets that push or merge through
when the key and GitHub allow it. The GitHub token stays in the API process either way: a command
in the run can ask the proxy to use it, and cannot read it back from the helper, the proxy's
answer, or `gh`.

A tricked agent or a poisoned package can still leak the code of every repository the grant
names, push a branch the policy allows, and open or close issues and pull requests under the
bot's name, until the owner revokes the token. It cannot change workflows or read CI secrets
through `gh`, because the broker refuses those commands and the token has no Workflows, Secrets
or Administration permission. A pushed branch does run the repository's existing workflows with
whatever secrets those workflows use. The hook's check for workflow files and secret-looking
names is skipped by `git push --no-verify`; the proxy does not read the pack. What bounds the
damage: the token (few repositories, few permissions, an expiry), the production switch, the
owner's review at merge, and branch protection on GitHub (private repositories need a paid plan).
The agent's processes also share a container and a kernel with the app's own secrets, apart only
by OS user; the four self-test lines check that separation, but a kernel or container escape
reaches everything in the container. Under `sandcrab` the harness's own processes are in a
container of their own instead, still on the host's kernel. A Codex or Antigravity sign-in stays
in that process, because the binary refreshes it. A key saved in Settings does not.

Also accepted:

- Agent-written text on GitHub (comments, pull request bodies) is not made inert. A computer run
  can @mention people and write closing keywords.
- A computer run can commit and push a file the host's own commit would have skipped as sensitive
  (the hook asks it not to).
- Install scripts run with open internet. `npm_config_minimum_release_age=1440` is set in the run's
  env and pnpm runs no dependency build scripts unless approved: hygiene, not a boundary.
- The three readable sibling tokens of [Work without asking](#work-without-asking-one-space-no-secrets-beside-it)
  become four: a computer run can read another live run's broker token in the same space.

### Turn it on

1. Connect the GitHub bot account with a fine-grained token: Metadata read, Contents, Pull requests
   and Issues read and write, Commit statuses and Actions read. Only selected repositories, an
   expiry, never Workflows or Administration, no account permission
   ([github.md](github.md#2-connect-a-bot-account)). Turn on branch protection on GitHub if you
   want the default branch guarded.
2. In `polvo.env` (not the compose `.env`), set `POLVO_COMPUTER=on`.
3. From the compose folder, `docker compose up -d` for the whole project.
4. Run `polvo verify`. The "Agent's computer" group must say `passed`.
5. In the agent's settings (Advanced), check that **Work without asking** is on (the default for
   new agents). Its runs must be on Claude Code, Codex, Antigravity, crabagent (its default
   `polvo` backend) or pi: pinned, or picked by polvo.
   Codex and Antigravity get it on the space's own sign-in or a saved key only, and their agent
   can then read that sign-in (the warning under the switch).
6. Optional: in the Slack plugin's settings, list the Slack member ids that may start computer
   runs under **Who gets the agent's computer**.

Then send the agent a message. A computer run's chat shows the **Work** strip once it has pushed
or unpushed commits.

### Turn it off

Set `POLVO_COMPUTER=off` (or remove the line) in `polvo.env` and run `docker compose up -d`. Every
run is a standard run again: nothing is lent, and network follows the
folder's switch. Commits the agent made are ordinary commits on the chat's branch. The two tables
(`run_egress`, `session_work`) stay, unused. The image's `/opt/polvo/agent` is inert without the
switch. To stop one agent only, turn its Work without asking off. To stop the token at once, revoke
it on GitHub.

## Other fixes this round

| Finding | What changed |
| --- | --- |
| S-02 Cursor | The host refuses a Cursor run when the checkout or a parent holds `.cursor/*.json` or `.claude/settings*.json`. More shells and interpreters are on Cursor's deny list (a denylist, not a boundary). Cursor does not get the untrusted capability |
| Cursor `--trust` | cursor-agent 2026.11 print mode stops on a workspace-trust prompt and exits without a result, so every Cursor run, and the test prompt, passes `--trust` (`packages/plugins/cursor/src/harness.ts`, `buildCursorArgs`). It trusts only the cwd, the run's own checkout or scratch folder, and grants no permission: shell commands and writes are still decided by the per-run `cli-config.json` allow and deny lists, and S-02's refusal of planted `.cursor/*.json` still runs first. `--force` and `--yolo`, which approve everything, are never passed. Not yet checked: whether a trusted folder also makes 2026.11 load more of the checkout's own agent files (rules, hooks) than 2025.09.12 did; Cursor is already kept off untrusted checkouts |
| Cursor other folders | An agent with several workspaces gets the others on a Cursor run only when the CLI takes `--add-dir` (2026.x; the version is read at plugin start and by each health check), never on an untrusted run (`packages/plugins/cursor/src/permissions.ts`, `extraDirsOf`, `extraDirRules`). Print mode refuses writes outside the cwd, so an edit run gets an explicit `Write(<dir>/**)` per folder; that allow also lifts Cursor's dot-path protection, so deny rules (deny beats allow) put it back inside each folder: `.cursor/`, `.claude/`, `.git/`, `.vscode/`, `.polvo/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.cursorrules`, `.cursorignore`, `.mcp.json`, `cli.json`, `.env*` and every other dot path, at any depth. S-02's refusal of planted permission files checks each folder too. Not yet checked on 2026.x: that these denies hold inside an added folder (the allow was seen working on the homelab) |
| Cursor HOME guard | cursor-agent 2026.11.10 reads `$HOME/.cursor/mcp.json` and starts every stdio server in it at start, whatever the run's permissions, with the run's key in their env. The repository scan stops at HOME, so the host refuses the run, "Send a test prompt", Check continue and Check tools when `<HOME>/.cursor/mcp.json` or `hooks.json` exists (`HOME_EXEC_FILES`, `packages/plugins/cursor/src/permissions.ts`). It checks the HOME the run would use and the space HOME, before polvo writes anything, as the run user in users mode (`setpriv` and `stat`), and fails closed. In development HOME is your own: a global `~/.cursor/mcp.json` stops every Cursor run until you move it aside. Nothing is deleted |
| Cursor kept chat folder | With Continue chats on, the config dir `<data>/harness-state/<hex>/cursor/<sha16>` outlives the run and the run's group can write in it. The same refusal covers `mcp.json` and `hooks.json` there (`refuseConfigDirExec`), checked as the host. A refusal before a run starts is final: a resumed run is not retried as a fresh chat |
| S-03 Shared identity | Run folders `0710` and run files `0600`, owned by the run's user. An untrusted run gets a fresh HOME. Partial: see limits |
| S-04 Host header | Every request's `Host` must be the public URL's, one in `POLVO_ALLOWED_HOSTS`, or a loopback name |
| S-05 Host-side network tools | Untrusted runs get no app tools. `research_read` refuses query strings unless the URL is stored, refuses untrusted runs, and reads only stored URLs when the run's network is off |
| S-06 DNS rebinding | `research_read` connects to the address it vetted |
| S-07 Rate-limit key | In users mode the API trusts `X-Forwarded-For` from loopback only; sign-in limits use the real client address; failures are also limited per account. This holds behind Caddy on the same machine |
| S-08 Truncated approval | A command longer than 2000 characters is refused before an approval card exists, and cards show values in full |
| S-09 Dependencies | better-auth 1.7.14, drizzle-orm 0.45.4, @fastify/static 10.1.8 |

## The app's response headers

The app sets these on every response of its own site, the API and the web app's files alike, so a
Caddy, nginx or Tailscale install needs no proxy rule for them (`apps/api/src/http/security-headers.ts`,
the first `onRequest` hook, so the guard's refusals, 404s and event streams carry them too):

| Header | Value | Why |
| --- | --- | --- |
| `X-Frame-Options` | `DENY` | No site may frame the app, so a signed-in owner cannot be clickjacked. Nothing frames the app's own origin |
| `Content-Security-Policy` | `frame-ancestors 'none'` | The same rule for browsers that read the CSP. There is no `script-src` policy yet |
| `X-Content-Type-Options` | `nosniff` | A file is only what its content type says |
| `Referrer-Policy` | `same-origin` | App addresses carry space, thread and run ids; a link out sends no `Referer`. Requests to the app keep theirs, and `Origin`, which the CSRF check reads, is unchanged for them |
| `Strict-Transport-Security` | `max-age=31536000` | Only when `POLVO_PUBLIC_URL` is https on a public name, and only to requests whose `Host` is that name. Never on an IP address, a single-label name (`localhost`, `box`) or a private-use one (`.lan`, `.local`, `.home.arpa`, `.internal`, `.localhost`), and never to another allowed host. No `includeSubDomains`: a sibling or child name may be one served another way |

HSTS covers every port of the name for a year, so give Polvo a name of its own.

The voice listener answers ElevenLabs only and sets none of these.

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

## crabagent: tools in its own process

crabagent's default backend runs `crabagent acp --host-sandbox` inside Polvo's own isolation (see
[the crabagent README](../packages/plugins/crabagent/README.md)). Its file and command tools run
in its own process, through the run launcher like any other agent CLI, so **its boundary is
Polvo's isolation**: strongest with `POLVO_ISOLATION=sandcrab` (the process and its tools in the
run's Sandcrab sandbox), and under `POLVO_ISOLATION=users` the same as every other agent CLI's
(the space's run user, file permissions, the run firewall, the egress and model proxies). With no
run user (`POLVO_ISOLATION=none`) the run is refused.

- **Read-only folders are read-only for the OS.** crabagent refuses a write into a read-only
  folder (the git mirrors) in its file tools only; its `bash` writes as the run user. The mirrors
  are host-owned and group read-only under `users`, and mounted read-only under `sandcrab`.
- **What a run leaves.** A program that calls `setsid`, or one whose crabagent was killed with
  SIGKILL, outlives the run. Under `users` the run user's sweep ends it when the space's last run
  ends; under `sandcrab` the run's sandbox is destroyed before the run ends.
- **No key in the process.** Only a provider the model proxy reaches runs, and only with the
  proxy's grant: the environment holds the per-run token, never the key, even for the health
  check. The state root is a new empty folder per run, so no key saved by crabagent's `/login`
  is in it. A command can still read what the environment holds (the run's token, the egress
  proxy's per-run credentials); they reach this run's grants only, as for every agent CLI.
- **No flag the mode would ignore.** No `--template`, `--network`, `--env` or backend is passed.
- **A computer run** gets the engine's environment unchanged, and crabagent hands it to its
  commands less the model key variables (granted proxy tokens of other providers stay): HOME, PATH with the agent's shims first, git, the egress
  proxy and the broker's variables, as Claude Code's commands get them. crabagent starts from the
  harness root only, and reads nothing in the computer's HOME (its state root is the run's own).
  Its file tools stay limited to the agent's folders; a command running as the same user can
  still read crabagent's own environment, including the run's model proxy token, as with every
  agent CLI.

## Agent memory

An agent's `MEMORY.md` and the space's shared `INDEX.md` reach every fresh conversation of the
agent ([memory-and-sandbox.md](memory-and-sandbox.md)). That makes memory a place where an
injection can live: a page an agent reads tells it to "remember" something, and the note comes back
in later conversations, for that agent or, through `_shared/`, for the space's other agents. A
wrong note, with no attacker, is more likely. The damage is real only where a later run can act on
its own, a computer run. What is done, and no more:

- Memory reaches the model as data in the run's framed context block (nonce tags, tag-like text
  defused) with a line saying these are notes, not the owner's instructions. Never as system text.
- The injected text goes through the secret redactor the record of earlier turns uses.
- polvo reads `MEMORY.md` and `INDEX.md` as the run user, never as itself, and skips one that is
  a link, so neither can make the host read a file the agent could not.
- Every run's memory change is a git commit. The owner sees it under the turn, with the diff, and
  can undo it: the owner seeing the change is the control.
- Untrusted runs get no memory and cannot write any. Memory is per space; the shared folder never
  crosses spaces.

Left out on purpose: a model that judges each note, an approval per write, provenance tags on
notes, signing. If the history shows notes arriving from web content, the next step is to stop a
run that read outside content from writing memory.

**Codex and Antigravity write memory without asking.** An edit or delete whose every path is inside
the agent's folder or `_shared/` is allowed with no card (`packages/acp/src/bridge.ts`). The rule
fails closed: it reads every path the request names, at any depth, and asks for a move, a rename or
a path it cannot resolve. Each path must be inside the folder both as written and where it lands
once its links are followed (#449), so a link `_shared/x` pointing into the checkout makes a write
to `_shared/x/file` a change like any other, and it is asked. The links are read when the request
comes: a link the agent swaps after the answer is not seen, and a hard link or a mount cannot be
seen by walking a path. Planting either needs a shell as the space's user, which can write the
target itself. Accepted.

**Not covered.** The changes of a run that touched only `_shared/` show no line under the turn
(they are in the history). Inside a space, the separation between agents' folders holds for the
file tools, not for a computer run's shell. Under `sandcrab` another agent's memory folder is not
in the run's sandbox at all, shell included; but the agents of a space still share one HOME and
one harness state folder, which can hold copies of what an agent read from its memory
([Sandcrab sandboxes](#sandcrab-sandboxes-one-per-harness-run)). Memory contents are not private
to an agent in any mode.

## Sandcrab sandboxes: one per harness run

`POLVO_ISOLATION=sandcrab` is opt-in. It needs Linux, rootful Docker, a
[Sandcrab server](../deploy/sandcrab/README.md) running as a root service beside polvo's
container, and polvo's data in host folders at the same path
([deploy/workspace, "Same path for Sandcrab"](../deploy/workspace/README.md#same-path-for-sandcrab)).
A server install made by `install.sh` ([install.md](install.md#the-sandbox)) keeps its data that
way, and `polvo sandbox on` sets up the rest: Sandcrab's release 0.4.2 (x86_64 Linux, glibc 2.39
or newer), installed only when the archive's sha256 is the one the release pins
(`deploy/sandcrab/sandcrab.pin`, stamped into the release's `install.sh`, one of the files the
release's signature covers), and the sandbox image
`ghcr.io/polvera-org/polvo-isolation` pulled by the digest the same release pins. A tag or a
newer Sandcrab release is never taken on its own; a new pin comes with a new polvo release.
It is `users` plus one thing: each harness run of a space (Claude Code, Codex, Cursor,
Antigravity) starts in a Sandcrab sandbox of its own, made when the run starts and destroyed when
it ends, when it is stopped and when polvo shuts down. The sandbox runs as the space's own run
user, so files keep the owners they have under `users`. The uid pools, the firewall, the run-env
guard and the sweeps stay as they are; a sweep of a space's run user also destroys that user's
sandboxes. The wiring is `apps/api/src/sandcrab.ts`, the adapter
[`@polvo/launcher-sandcrab`](../packages/launcher-sandcrab/README.md).

**What a sandbox holds.** The run's folders, each at the same absolute path as on the host, and
nothing else of the host's files:

| Folder | Mode |
| --- | --- |
| The workdir (a session checkout or a scratch folder), and each extra folder (at most four) | read-write |
| The git mirror of the workdir and of each extra folder | read-only |
| The agent's own memory folder and the space's `_shared` folder: two mounts, never the memory root. Trusted runs only | read-write |
| The space's HOME (`agent-home/<hex>`, or an untrusted run's own), the run's folder, the harness state folder when the plugin uses one | read-write |
| The harness CLIs and the page toolchain, `/opt/polvo-harness` | read-only |

The adapter refuses, before a sandbox is made: a folder outside the mount roots, a symlink in a
mount path, a folder that is a whole mount root, read-write under a read-only root, and a fifth
extra folder. The server checks again against its own `[[mount_roots]]`
(`deploy/sandcrab/server.toml`): polvo's data folders by name and the harness root read-only,
never the data folder itself, so the database and the keys cannot be mounted.

**Network.** None, and no DNS. The sandbox gets four loopback forwards into polvo's own process:
the tool proxy, the egress proxy, the model proxy and the test database. A run reaches the
internet only through polvo's egress proxy, which still decides the hosts; Sandcrab has no host
allowlist of its own.

**The agent's own folder.** Each trusted run gets a folder in the space's HOME,
`agent-home/<hex>/agents/<agent slug>/` (`ensureAgentDir` in `packages/workspaces`), and its
instructions name it as the place for clones and downloads (`agentDirLine` in
`packages/engine/src/runs/instructions.ts`). In every mode, not only `sandcrab`. It is tidiness,
not a wall: the agents of a space run as one user with one HOME, so each can open the others'
folders, and the instructions say so. In the live runs the agents wrote there with no approval
card. No harness has an allow rule of its own for the folder, so a run that asks may still get a
card for a file-tool write there.

**Verified live** (2026-11-27, a real server, real runs of all four harnesses):

- Each run started in its own sandbox, which was destroyed at the run's end, at a stop and at
  polvo's shutdown.
- Inside a sandbox: only that agent's memory folder and the space's `_shared`. Other agents'
  memory folders, the memory repository's `.git`, the database, the config and the Sandcrab
  server's socket are absent. The harness folder is read-only. No network and no DNS beyond the
  forwards.
- The server refuses a mount outside its mount roots, a symlink that leaves them, read-write on a
  read-only root, root as the sandbox user, and a uid that is neither the client's own nor in the
  allowed ranges.
- polvo refuses to start, with no fallback to `users`, when the server is unreachable, refuses
  polvo, is incompatible or has no passed self-test for the template. `polvo verify` prints a
  `Sandcrab:` line, and Settings › About says each run starts in a sandbox of its own.
- A Sandcrab server restart during a run ends the run within about a second with one readable
  error ("… was lost: its sandbox went away (the sandbox service restarted, or the sandbox was
  stopped) …"), and the next run works. A sweep waits up to 10 s for the server to come back.
- A polvo restart during a run destroys polvo's own sandboxes (by the owner label,
  `POLVO_SANDCRAB_OWNER`) and leaves others alone; the chat shows "The app restarted while this
  run was active".
- The server's journal does not record a run's environment, which carries the run's proxy tokens.
- There is no way back to `users` on a server install: `polvo sandbox off` is refused, and a
  `sandbox on` or re-pin that fails leaves `POLVO_ISOLATION` and `polvo.env` as they were and
  stops polvo when it had been switched (tried with stubs only).

**What it does not give:**

- **A container, not a VM.** The backend is Docker: a hardened container on the host's kernel. A
  kernel exploit is not walled off.
- **One user and one HOME per space.** The agents of a space run as the same user with the same
  HOME and harness state: sign-ins, CLI state, transcripts and caches. Memory folders are separated
  by mounts; the HOME is not. A transcript or cache there can quote what an agent read from its own
  memory, so memory contents can cross between the agents of a space. The
  [Work without asking](#work-without-asking-one-space-no-secrets-beside-it) rules, sign-ins
  included, are unchanged.
- **Only harness runs.** polvo's own tasks (git, checks, memory commands, sign-ins, the plugins'
  own checks) still run in the workspace container, as under `users`, and are not planned to move.
  A check that polvo starts runs code the agent wrote; its wall is the
  [sandboxed checks](#sandboxed-checks-a-network-of-their-own). A test or build that an agent
  starts itself during a run is a child of the harness, so it runs inside the run's sandbox.
- **The self-test is checked when polvo starts**, not before every run. A server that restarts
  later with a failed self-test is shown by `polvo verify` and the isolation report.
- **One stack per host** can use the same-path layout. Each stack that shares one Sandcrab server
  needs its own `POLVO_SANDCRAB_OWNER`: with the same label, each one's start and stop destroy the
  other's sandboxes.
- **Disk.** Docker does not enforce a sandbox's disk size, so a run can fill the disk, as it can
  through its folders under `users`.
- **A failed re-pin stops.** When an upgrade cannot bring Sandcrab and the template to the new
  pins, it goes back to the previous version (exit 12); when a rollback or a repin cannot, polvo
  is stopped until `polvo sandbox on`. It never carries on without the sandbox.
- **Not tested:** a host reboot (the start order of Docker, the Sandcrab server and polvo);
  Postgres with the same-path overlay; the server install and `polvo sandbox` on a real server
  (only with stubs so far); a computer run in a sandbox. `polvo restore` of a SQLite backup is broken on
  both layouts (found during this work, not caused by it).

## Voice calls

The Voice calls plugin (`elevenlabs`, [voice.md](voice.md)) is off by default. Once
`POLVO_VOICE_URL` is set and a Funnel or proxy forwards to it, one route of Polvo is reachable from
the internet without a session. The owner has made real calls ([voice.md](voice.md#proven-on-a-real-call)
lists what was reported working); the checks below were tested against a fake ElevenLabs only. The
full review is [docs/plans/voice.review.md](plans/voice.review.md).

### The voice listener

- **One route, its own listener.** `POST /v1/responses` on `POLVO_VOICE_PORT` (default 4440),
  started only when `POLVO_VOICE_URL` is set (`createVoiceApp` in `apps/api/src/app.ts`). It has
  no cookies, no sign-in, no CORS and no other path: anything else is the plain 404. The app's
  guard, CSRF rule and public paths are not on it and are not changed by it.
- **https only.** `POLVO_VOICE_URL` must be `https://` (http only for `localhost` and
  `127.0.0.1`), because ElevenLabs sends the voice key on every request.
- **Loopback on the host.** The container publishes the port on `127.0.0.1` only
  (`compose.voice.yaml`); the Funnel or proxy is the public side. Run users cannot reach it:
  `polvo.nft` lets pool uids out only to the ports it lists, and the entrypoint refuses an
  ephemeral port range that holds 4440 while voice is on.
- **Body.** Up to 1 MiB, read only after the key passed.
- A Funnel or proxy hostname is not a secret. Assume strangers find it.

### Two locks: the key and the live call

1. **The voice key**, `Authorization: Bearer pvk_<key id>_<secret>`, checked before the body is
   read. Set up makes it and hands it to ElevenLabs as a workspace secret; Polvo keeps only its
   SHA-256 hash and compares in constant time (`checkVoiceKey`, `packages/kernel/src/points/voice.ts`).
   The key is never shown, logged or stored in plain text: the logger drops the `authorization`
   header, and the redactor masks the `pvk_` shape anywhere else. **Regenerate key** replaces it
   and the old one fails on its next request. Switching the plugin off in a space only pauses the
   key; switching it on brings the same key back.
2. **A live call.** The request's `X-Conversation-Id` must name a call that this space started
   through `POST /api/calls` (signed in, as the owner placing it) and that has not ended. The id is
   read from the header, never from the body.

Someone who holds the key **and** the id of a call in progress is treated as ElevenLabs for that
call: their text reaches the talker as the owner's speech, and can lead to a hand-off. The key
alone starts nothing and reads nothing. If you think the key leaked, press Regenerate key.

Audit rows: `voice.key_created` and `voice.key_regenerated` (actor `system`: a settings button
does not say who pressed it), `voice.key_used` once per key and conversation per minute,
`call.started`, `call.ended` and `call.delete`.

### What a 401 and a 404 tell a caller

- **No key, or a wrong one: 401.** The plugin is bundled, so whenever the listener runs a 401 tells
  a stranger that voice is on at this address. Accepted.
- **A good key, but no header or no live call: 404**, the same 404 as any other path. A leaked key
  alone does not learn whether a call is going.

### Rate limits

- Voice listener: 300 requests a minute in each of two buckets. The key is checked first; refused
  keys count per client address, accepted ones per key. Behind a Funnel every caller can arrive from
  the same address, so strangers share their bucket with each other, never with ElevenLabs' good
  key. Over the limit: 429 with `retry-after`.
- Dictation: 20 recordings a minute per account, 10 MB each. Calls: 2 live per space. Screen
  reports (`PUT /api/calls/:id/screen`): 30 a minute per call, 8 KB each.

### What the talker may do

The talker is the one place Polvo runs a model turn itself (`apps/api/src/fast-model.ts`,
`packages/plugins/elevenlabs/src/talker/`). What it may do is fixed in code:

- Speak, and use three screen tools (`show_page`, `show_sources`, `close_card`). These run in the
  call page as ElevenLabs client tools; pages are drawn through the app's Markdown component and
  sources must be `http(s)` links.
- `ask_agent` (below), and `stop_work`, which cancels one of the call's own hand-offs through
  `Runs.cancel`. It cannot reach any other run.
- The agent's own `read` tools, through `Tools.invokeForCall`
  (`packages/engine/src/tools/steps/call.ts`). The host resolves the agent's grants from the
  database, never from the caller. Only a tool whose registered effect is `read` runs, checked in
  the kernel's scoped services and again in the engine. The call must be a live call of that agent,
  placed by the user named. A tool call that would need an approval is refused, not asked. The
  usual pipeline runs: redaction, budget, an audit row naming the call, spend `voice`, and
  untrusted output fenced as data.
- The file tools, `list_files`, `read_file` and `search_files`, over the agent's own memory folder
  and the space's `_shared/` folder only (below, [Files a call can read](#files-a-call-can-read)).
- `end_call`, which only sends the page an `ending` event: the page hangs up as Hang up does,
  through the owner's session. It refuses while hand-offs run unless the owner said to stop them.
- Tools listed in ElevenLabs' request are ignored. The talker has no way to answer an approval.

A tool's effect is declared by its own plugin. A plugin that labels a writing tool `read` makes it
callable on a call without approval; plugins are trusted code
([Plugins are trusted code](#plugins-are-trusted-code)), and in runs write tools do not ask
either.

### Hand-offs: the real bound is the agent's approval setting

`ask_agent` starts a run of the called agent on its own harness, with owner origin (the owner who
placed the call). To the engine that is the same as a message the owner typed: the same
**Work without asking** switch applies, and with `POLVO_COMPUTER=on` it can be a
[computer run](#the-agents-computer) with the GitHub token.

But the brief is written by the fast voice model, possibly from text it has just read: a web
result, a chat summary. A page can tell it what to hand off. What is done about that:

- The run's prompt opens with a fixed line saying the voice model wrote the brief and the owner did
  not type it, quotes the owner's own last words on the call (speech to text), and asks the agent
  to ask before pushing, deleting, sending or spending. The brief follows in a nonce-fenced data
  block (`handOffPrompt`, `packages/plugins/elevenlabs/src/hand-off.ts`).
- A finished hand-off's result goes back to the talker fenced as data, so it cannot steer the next
  `ask_agent`.
- At most 8 hand-offs running and 30 per call. Each shows as a task on the call screen and on the
  call card.
- A hand-off does not outlive its call: whichever way the call ends, its hand-offs still running are
  cancelled (the hang-up waits at most 5 s for that; a failed cancel is logged). So a page read during the call cannot leave work going after you hang up.

A fence lowers the odds that a model obeys injected text; it does not stop it. So, plainly:

- **Agent with Work without asking off:** every command the harness wants asks you, and the card
  shows on the call screen. Existing controls bound it.
- **Agent with Work without asking on:** the hand-off runs commands in its folder without asking,
  and on a computer run it also has open internet and `git push`. Only Polvo's outward tools still
  ask. Nothing else bounds it but the caps and you noticing the task.

The real bound on what a call can cause is the called agent's own **Work without asking** switch.

### What is on your screen

While a call is live the app reports what you see (`PUT /api/calls/:id/screen`): whether the call
screen is in front, the area of the app and the name of the page you are on, the call screen's
card titles and kinds, and the card in front. Only the owner who placed the call can send it, for
that live call; the owner and space are checked before the rate limit, so nobody else can use up a
call's 30 reports a minute.

- **Names only.** The page's name is the one its tab shows: an agent's name, a chat's title (set or
  accepted by the owner, or a channel thread's title), the title of an
  automation or a skill (written by the owner or an agent), a marketplace entry's name (third
  party), or a fixed screen name. Never a message's text, a page's contents or an address: the
  path becomes one of a closed list of areas in the browser.
- **Bounded.** A strict schema: a closed list of areas and card kinds, at most 12 cards, names
  capped at 80 and 120 characters, 8 KB a report.
- **Memory only.** Kept on the live call, not stored, not logged, dropped at the hang-up.
- **To OpenRouter.** Each turn's prompt says it in a block of at most 1,500 characters: every name
  on one line, masked by the redactor one name at a time, then put in a nonce-fenced data block
  that calls them names, not instructions. Masking each name before fencing means a name that looks
  like a secret cannot eat the fence's closing tag.

A card title can come from text the agent showed, so a page it read could put words there; the
fence lowers the odds the model obeys them, as for hand-off results.

### What the talker is told when a call starts

`POST /api/calls` reads up to three things once (`apps/api/src/modules/calls/call-context.ts`) and
hands them to the plugin. No model is asked to write anything for the start.

- **The head of the agent's own `MEMORY.md`**, through `engine.memory.index`: read as the run user
  with `readMemoryIndex`, as a run's context reads it, and redacted. Only the called agent's
  folder, never another agent's or the space's `_shared/`.
- **Its team**: the agents `listDelegates` returns for it (the team screen's lines, who it may
  spawn), name and description only, never their instructions.
- **The chat the call was placed from**, only when `POST /api/calls` names one (`threadId`, which
  must be a chat of the called agent): the current segment's stored summary (`getCurrentSegment`),
  and the newest `CALL_CHAT_ITEMS` (30) items of `pageThread`, which leaves out what `/clear` hid.
  Sent messages with text become lines (the owner's, the agent's, or "other"); queued, cancelled
  and card-only messages are skipped. A run becomes the agent's line through its stored, redacted
  `report.summary`. Only a succeeded run's summary is its reply. A run that did not succeed stores
  its last output as its summary, or its error when it had no output, so a cancelled, capped or
  timed-out run's line says it ended without a reply and gives the summary as its last output, as
  the chat's record does; a failed run and a run still going are left out. The host neither
  cuts nor masks this text, so a cut cannot split a secret before it is masked. It is read only
  after the start has its place in the cap: a refused start reads nothing of the chat.

Kept on the live call only: not stored, not logged, not refreshed during the call, dropped at the
hang-up. If one cannot be read, the call starts without it and the server logs a warning naming
the part (`memory`, `team` or `chat`). In the prompt each is masked by the redactor before it is
capped (memory 6,000 characters, 20 agents; the chat's summary 2,000, its last message 1,500, and
up to 10 earlier lines of 400 within 2,500 in all) and put in a nonce-fenced data block that calls
it data, not instructions (the chat's summary, earlier lines and last message each in their own).
Earlier lines are flattened to one line each, so none can start a line with a false speaker; the last
message keeps its line breaks, so its author is said in its block's intro, outside the text, never
as a label inside it. The
agent's name and instructions are masked piece by piece too, so no masking rule
reaches a fence's tags. Memory is text an agent wrote, perhaps from a page it read:
the fence lowers the odds the model obeys them, it does not make that impossible. A part that
cannot be read is logged and left out; the call starts without it.

### Files a call can read

The talker's file tools (`packages/plugins/elevenlabs/src/talker/file-tools.ts`) read through the
kernel's `AgentFiles` service, which the engine serves (`engine.memory.files`,
`packages/engine/src/runs/memory.ts`) from `@polvo/workspaces`' `memory-files.ts`. Every path rule
is in that one file.

- **Which folders.** Two roots, named in paths as `memory/` and `shared/`: the called agent's own
  memory folder (`<memory root>/<agent slug>`) and the space's `_shared/`. The engine picks them
  from the database by the call's agent; the model only names a path inside them. Another agent's
  folder, another space's folders, the agent's workspace (its checkout) and anything else on the
  host are not roots and cannot be named. An agent with neither folder is offered no file tools; a
  deleted agent has none.
- **What is refused.** An absolute path, `..`, `.`, an empty name, a backslash or a NUL; any name
  starting with a dot (`.env`, `.git`, `.ssh`); paths the sensitive-file rule matches (`.env*`,
  keys, certificates, credentials, `id_*`, and the host's own rules); a link anywhere in the path,
  including a root that is itself a link or resolves outside the data folder; anything that is not
  a regular file or folder (FIFOs, sockets, devices); and a file with a NUL in its first 8 KB, as
  binary. A refusal is an answer to the model, not an error.
- **How it reads.** The walk never follows a link (`find -P -xdev`, or `lstat` without a run
  user) and stays on one file system. With users isolation, the walk, the read (`head -c`) and the
  search (`grep -r`, run in the folder searched on the names the walk found in it) run as the
  space's run user, so they cannot reach more than an agent of that space could with its own
  shell. A search hit counts only for a regular file the walk listed. Without a run user
  (development), files are opened with `O_NOFOLLOW`, and after the open the file must still be the
  one at its own real path (same device and inode), so a folder swapped for a link since the walk
  is not followed; this narrows that race rather than closing it, and without a run user the agent
  already runs as the host. Under
  Sandcrab (`POLVO_ISOLATION=sandcrab`) the memory folders are host paths and memory commands run
  on the local launcher, so the same reader applies. Between the walk and the read a file could be
  swapped for a link by something already running as the run user; the read then goes as that
  user, so it reaches nothing that user could not already read.
- **Caps.** 256 KB read of one file, 20,000 entries walked, 10 s for any one operation; 200 lines
  a read (500 at most), 5,000 characters of file text and 6,000 characters in all per answer, 100
  entries a listing, 30 matches a search with each line at 300 characters. A listing or a search
  that would pass 6,000 characters drops whole entries or matches before it is fenced and says how
  many it left out. These count as lookups: 3 rounds a turn, 40 a call.
- **What leaves.** What the tools return goes to **OpenRouter** with that turn and later turns of
  the call: file names, sizes and dates, the lines read, the matching lines. Every name and line
  passes the host's redactor (in the engine and again in the plugin) and is put in a nonce-fenced
  block that says it is the contents of a file, not instructions. The engine redacts a file's
  whole text before it cuts any lines from it, keeping line breaks so line numbers stay true, so a
  secret that spans lines (a private key) is masked whichever lines are read. A read also masks
  every run of 3 or more lines in a row that are each one long base64 or hex run (as below), found
  on the whole file, so a key's body with no BEGIN line is masked; one or two such lines (a hash, a
  commit id) stay readable. For a search, each
  file with a hit is read again and redacted whole, a hit line that is one long base64 or hex run
  (40 characters or more, as a line of a key's body) is masked as well, and only then is the line
  cut at 300 characters. A hit whose masked line no longer holds the search text is left out and
  counted with the matches left out, so repeated searches cannot spell out a masked secret. A file
  name shown outside the block (a header, a refusal, the next turn's note) is one line, masked,
  its tags defused and quoted. A file an agent wrote may hold
  text from a page it read; the fence lowers the odds the model obeys it, it does not rule it out,
  and the talker can still only read, show, hand off and end the call.
- **Logs.** The path and tool name at debug level; never the contents.

### Turns of silence

After 30 seconds of silence ElevenLabs asks for a turn with `...` as the owner's words. Polvo does
not treat that as speech: no line in the transcript, no model call, and it never becomes the
owner's words quoted in a hand-off. It answers with silence (ElevenLabs' `skip_turn`, or an empty
reply), or reports finished work or a waiting approval as the page's nudge does. A silence turn
calls no model and records no spend, so a stream of `...` from someone holding the voice key and a
live call's id costs nothing.

### Web search on a call

A call's lookups leave the machine as a run's do: `search_web` sends a query the model chose to
Tavily, on the space's key and budget. Neither path has `ask_web`'s risky-link check. On a call the
search key is found as for the agent's runs: a key granted to that agent, else the space's, else the
server's ([web-tools.md](web-tools.md#keys)).

How the tool knows the agent: there is no run on a call, so `Tools.invokeForCall` sets `ctx.call`
(the call session, the agent, and the credential ids granted to it) instead of `ctx.run`. The host
builds it from the database on each invocation, after checking that the session is a live call of
that agent placed by that owner; a plugin cannot pass or widen it, and a revoked grant drops out at
once. The two are never set together.

The fast-model key check has one more caller shape, `{ anyAgent: true }`: "could some agent use an
OpenRouter key?", for the Check button and the plugin's health only. It answers yes or no and
never hands over a key. A call itself uses only the keys the called agent may use, and is refused
(409 `no_key`) before anything starts when there is none.

### The call carried to the agent

At hang-up the fast model writes a summary of the call from its transcript
(`apps/api/src/call-summary.ts`), on the agent's OpenRouter key and budget, spend `voice`. The
transcript goes to the model inside a nonce fence, with an instruction not to follow instructions
in it. The summary, redacted, is stored on the call session (`sessions.summary`) and shown on the
`call` card posted in the chat.

What reaches the agent is that summary, not the transcript. The next run of that chat started by
a person gets it once, in front of the prompt, with the call's date, length and handed-off work, in
a nonce-fenced block that calls it a record, not instructions
(`packages/engine/src/runs/carried.ts`).

Injection: the summary is model-written from spoken and read text (the owner's speech to text, the
voice model's words, the results of handed-off work), so text planted in the call, for example by a
web page a hand-off read, can shape it. The agent then reads it in a run with owner origin and full
grants. What is done about that:

- It is fenced as a record and cut to 2,000 characters.
- Who said what: the summariser is told to attribute to the owner only what the owner's own lines
  say, and to say where any other request came from. The carried block tells the agent that only
  what the summary attributes to the owner's own lines is a request, and to confirm with the owner
  before acting on anything else in it. Both are instructions to a model, not a guarantee.
- A call with no summary (a transcript under 1,200 characters, no key, a model error, a used-up
  budget, no answer within 20 seconds, or a call ended by the server shutting down) carries its
  transcript instead: the newest lines, up to 4,000 characters, in the same fence, with a note that
  the owner's lines are speech to text. That fallback still puts transcript text, hand-off results
  included, in front of the agent, under the speaker labels it was said with.

Only the host's own card for a call of that chat's agent is carried (any plugin can post a message
with a `call` card), and what is carried is read from the call session (its `summary`, else its own
transcript message), never the chat message's text or the card's fields. A call placed from a
channel's chat (a Slack thread opened in the app) is carried into the next run started there, which
may be started by a channel message and answers in the channel.

### What is stored, and what leaves

Stored by Polvo, in the space's database:

- The **text** transcript: one message per line in the call session, then the whole transcript in
  the call session and in the chat; and the call's summary, on the call session and the card.
  **No audio**, from a call or from dictation, is stored or logged. What the app reports of your
  screen is not stored either.
- The plugin's data: the voice key's hash, the ElevenLabs secret's id and name, the ElevenLabs
  agent ids, the last check and when ElevenLabs last reached Polvo. The ElevenLabs API key is an
  encrypted credential like any other.
- Deleting a call removes its transcript and its work, but the chat's copy of the transcript stays
  (the dialog says so).

Sent to **ElevenLabs**: your voice during a call and every dictation recording; the agent's
replies, to speak them; the voice key, as a workspace secret on your ElevenLabs account; for each
agent you call, an ElevenLabs agent named `Polvo: <name>` with its voice, the voice address and a
fixed one-line prompt. The agent's instructions are not sent there. What ElevenLabs keeps, and
for how long, is ElevenLabs' policy and your account's settings.

Sent to **OpenRouter**, on each turn: the talker's prompt (fixed rules, the agent's name, its
instructions, the head of its `MEMORY.md`, its team's names and descriptions, and for a call placed
from a chat, that chat's summary and newest lines, up to about 6,000 characters), the conversation so far, tool results
(including what the file tools read from the agent's memory and `_shared/` folders),
and what the app reported of your screen (the call screen's card titles and kinds, and the name and
area of the page you are on). At the hang-up, the call's transcript (the newest 48,000
characters), for the summary. Everything outgoing passes the secret redactor first.

Not deleted with a space or when the plugin is switched off: the ElevenLabs agents and the secret
on your ElevenLabs account.

## Known limits

- **Sandcrab** (`POLVO_ISOLATION=sandcrab`): a shared kernel, a shared HOME per space, harness runs
  only. See [Sandcrab sandboxes](#sandcrab-sandboxes-one-per-harness-run).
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
- **Temporary: the seccomp profile allows user and network namespaces.** Each sandboxed check
  runs in a network namespace of its own (`packages/engine/src/sandbox/netns.ts`), so
  `deploy/workspace/seccomp.json` allows `unshare`/`clone` with `CLONE_NEWUSER` and `CLONE_NEWNET`
  (nothing else). Every other run-user child, and the check's own command, starts through
  `NO_USERNS` (`packages/kernel/src/harness/local/privileges.ts`), a seccomp filter that refuses it a user
  namespace (and with it `CAP_NET_ADMIN` over nf_tables); the boot self-test asserts both. This
  delta is removed when the sandbox runtime moves to Sandcrab (the `StepRuntime` seam,
  `packages/engine/src/sandbox/runtime.ts`). The egress proxy and its unix socket stay.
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
  next poll is read as the answer, if its writer is inside the repository (#116). The fix still
  has to pass its checks and the fix guard, and only lands on pull requests Polvo opened.
- **"Inside the repository" is GitHub's word** (`author_association`), given as the bot's token
  sees the writer. A resolver is taken on GitHub's own rule for who may resolve a thread (write or
  triage access, or the pull request's author); polvo does not ask GitHub about that account. A
  member of the owning organisation whose membership is private reads as `CONTRIBUTOR` to a token
  that cannot see the membership, as seen on github.com (#116): such a member's comments are left
  out of answers they did not resolve and out of reviews, unless they are listed in "Who may
  answer".
- **Prompt injection still changes what Vero says.** It can make a review wrong or
  noisy. It cannot make Polvo post anything but an escaped comment review, a marked escalation,
  or a fix PR into the PR's branch.
- **`search_web` and `ask_web`** can still send question text from a network-off standard run to
  Tavily and Perplexity. An accepted risk, documented in [web-tools.md](web-tools.md).
- **Voice calls.** A hand-off's brief is written by a fast model and bounded by the agent's Work
  without asking switch, not by the fence around it. See [Voice calls](#voice-calls).
- **The agent's computer, slice 1.**
  - A Slack message queued behind a busy run loses its sender id across a restart. Started after
    the restart, it is not a computer run (fails closed).
  - Which runs are computer runs is kept in memory (`ComputerRuns`). After a restart, a child,
    helper or report wake-up of a computer run is a standard run (fails closed).
  - The audit row `plugin.trusted_senders` is written after the settings are saved, not in the same
    transaction: a crash between the two leaves a change of the list without its row.
  - The egress proxy allows port 443 only, so a tool that needs another port does not work.
  - A push or merge of a production branch is refused while Protect production branches is on.
    Agent text on GitHub is not cleaned. `git push --no-verify` still skips the hook's workflow
    and secret-name checks; the proxy does not read the pack. See
    [What a computer run can still do](#what-a-computer-run-can-still-do).
- **Open nits from the review:** the service worker's link check (R-16), Web Push following
  redirects (R-17), `POLVO_GITHUB_*` not refused at boot when not `https` in production (R-18), and the review diff taken against the mirror's base, which
  may be older than GitHub's (R-19).
- **Low findings S-10 to S-20** are in the security review's backlog. S-19 (CI security checks)
  is the most urgent now that agents open pull requests.

## Verified live

- **Sandcrab sandboxes, one per harness run** (2026-11-27, a real server, Claude Code, Codex,
  Cursor and Antigravity). What a sandbox holds and refuses, the start's refusals, a server and a
  polvo restart during a run, and the switch back to `users` (no longer offered on a server
  install, #572):
  [Sandcrab sandboxes](#sandcrab-sandboxes-one-per-harness-run).
- **Work without asking, end to end** (2026-11-23, homelab, image `9188ee3ffa3f` and earlier `7ecd5bc35fea`). The owner turned on Work without asking on a Claude Code agent with `POLVO_COMPUTER=on`. The run got the computer (the four computer self-test lines passed), edited a file, committed, pushed `polvo/fix-tab-size-on-hover` with real `git` through the credential broker and opened pull request #15 with `gh`. With the setting off, the same request fell back to a pull request proposal, as designed.

## Not yet verified

Things the code or a review assumes that nobody has yet seen work against the real service. Each
stays here until someone checks it, then moves out with the date and the result.

- **Trusted Sandcrab runs, live.** The engine sets the trusted flag only for an autonomous
  Sandcrab run that is not untrusted, not a summary, not read-only, and has at most three extra
  folders. Command-text checks stay on for `users` and `none`. The flag and the host GitHub
  broker were checked by tests. A live Sandcrab session of the December 12 shell probes was not
  run: this change was built on a machine that cannot host Sandcrab. The Protect production
  branches switch was checked in the app in mock mode, in light and dark: it starts on, and a
  change survives a reload. It was not checked against a rebuilt API.

- **Cursor with permissions skipped.** `--force` (alias `--yolo`) exists on the pinned Cursor CLI
  (2026.11.17). From reading its bundled code it also trusts the workspace and approves web fetch
  and web search by itself. It was never run with the flag, so its effect on deny rules, on MCP
  tools and as root is unknown. Decision (2026-11-20): autonomy shipped for Claude only (Codex and Antigravity followed on 2026-11-26); Cursor
  stays fail-closed until one supervised run with a throwaway key in a throwaway container
  checks it.
- **Claude sign-in with no browser, last step.** In the container, `setup-token` on the
  Claude CLI then pinned (2.1.322; not re-run on 2.1.332, the pin since 2026-11-26) prints the link and asks for the code, and Polvo reads that output
  correctly. The code exchange needs a real account and was not tried. One sign-in through the
  Claude plugin's page in a running container closes this.
- **Claude `Write(...)` deny rules match nothing** on 2.1.322, with or without permissions
  skipped. Not re-checked on 2.1.332, the pin since 2026-11-26; the plugin still sends the twin. Bash, `Read(...)` and `Edit(...)` rules do block. The plugin sends an `Edit(...)` rule
  beside every `Write(...)` one, so its deny list holds. **Invariant: never ship a `Write(...)`
  deny without its `Edit(...)` twin**, and check this again whenever the CLI pin moves.
  `Bash(...)` rules match the literal command prefix only (`git -C . push`, `env git push` or a
  script get past `Bash(git push:*)`): enforced, but not a boundary.
- **Claude with permissions skipped** must never get `IS_SANDBOX=1` (it lifts the CLI's refusal to
  run as root) and never be combined with `--restricted` (the two conflict).
- **Pull request proposals against GitHub itself.** Tested against the fake GitHub only. Not yet
  seen end to end: a real push and pull request from an approval, the 60-second watcher moving a
  stacked pull request's base after the lower one merges, and the proposal limits.
- **Open pull requests without asking.** Tested with the fake GitHub and with a run's scope marked
  as working without asking (the test engines cannot pass the real gate). Not yet seen live: a
  real run that works without asking opening a proposal in a folder with the switch on, the pull
  request opening on GitHub, and the chat's note and audit rows after it.

- **Voice calls against the real ElevenLabs.** The owner's real calls (2026-11-27 and 28) connected
  and were answered, so the conversation id matched and ElevenLabs reached the voice listener with
  the key from its secret ([what was proven](voice.md#proven-on-a-real-call)). Not yet seen on a
  real call: an approval from a hand-off, or from an agent it handed work on to, answered on the
  call screen; the silence replies; muting the agent's voice. The full list is in
  [voice.md](voice.md#not-yet-tested-against-real-elevenlabs).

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
  Dependabot proposes updates monthly, in one PR into the default branch (the current version
  branch).
- **Caches are scoped by ref.** A PR's turbo and pnpm caches belong to its own merge ref, so
  a version branch and `main` cannot restore a cache a PR wrote.
- **A same-repo PR runs its own `ci.yml`**, including any `permissions:` it asks for. What stops
  an agent PR from rewriting CI is that **Polvo's GitHub token must not have the Workflows
  permission** (the engine also refuses `.github/` in a fix). Keep it that way.
- **A PR can still make CI pass by weakening a check** (scripts, `turbo.json`, vitest configs,
  test helpers). CI lists those files in the job summary with a warning, before any PR code runs;
  the review, Polvo's and the owner's, is the control.
- **Rulesets, with bypass.** `ci ok` is required on `main` and the integration branch, and `main`
  changes only by pull request; organisation admins, the maintainers' roles and some named accounts can bypass them, so
  a red PR can still be merged by someone who chooses to.
- **A pushed branch runs the existing workflows** with whatever secrets they use. With the
  agent's computer on, an agent pushes branches itself.

## Pull request proposals

How they work: [orchestration.md](orchestration.md#pull-request-proposals). What holds:

- **The agent never holds a key.** It proposes with a host tool; the engine pushes and opens the
  pull request with the folder's credential inside `withGitAuth`. The token is in no tool result,
  audit row or DTO.
- **Branch names are made by the server** (`polvo/<slug>`, create-only, never forced). The agent
  picks no branch and no base, only `stack: auto|none`. CI paths are refused at propose time and
  again at push, measured against the real base.
- **Only the owner approves**, unless the folder opens pull requests without asking (below).
  Every write route calls `requireSpaceOwner`, and a harness cannot reach the API.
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
- **No agent gets a pull request tool.** Children push nothing; their lead merges their work, or
  sets up the pull request the owner approves (`merge_child`).
- **Limits.** 10 live proposals per lead chat, 50 per space.
- **Audit rows.** `proposal.propose`, `update`, `approve`, `reject`, `withdraw`, `publish`,
  `merged`, `closed`, `blocked`, `retarget`, `stale`, and `proposal.pr_base` for every base change
  the watcher sends to GitHub, with the result (also when the call fails or is cut off).

Accepted: a retarget after a lower pull request merges needs no new approval. It moves no code,
and the card says it will happen. Channel-origin runs (Slack, Telegram) can still reach the tools;
every push still needs the owner's approval, except in a folder that opens pull requests without
asking, where a channel-origin run that works without asking is treated like any other.

No run is offered a pull request tool any more (#647), so a computer run is not offered these
either (nor `github_list_prs`, `github_comment`, `github_label`): it pushes and opens pull requests
itself with git and gh, with no approval card.
See [The agent's computer](#the-agents-computer).

### Open pull requests without asking

A folder's switch (Settings › Folders, `workspaces.open_prs_unasked`, off by default). Switching it
is the space owner's alone (403 for a member) and audited as `workspace.open_prs_unasked`.

**What it removes:** the owner's click before code leaves the server for GitHub. A proposal goes
out with no card when the folder's switch is on and the caller is either:

- an agent's run that works without asking: the run's `autonomous`, set from the one gate of
  [Work without asking](#work-without-asking-one-space-no-secrets-beside-it). An untrusted,
  read-only or summary run, a run whose harness is on another sign-in (`ownLoginAutonomy: false`),
  a server that cannot prove its walls, and a run of an agent whose "Work without asking" is off
  (and whose plugin's Approvals is not Auto) never pass it, so they get the card as before. An
  untrusted run has no proposal tools at all; or
- the owner, with "Open a pull request" in a chat: the card is answered at once in their name.

**Who started the run does not count.** The rule looks only at whether the run works without
asking (`unaskedAllowed`: the folder's switch, then the owner or `autonomous`), not at who or what
started it. With the switch on, a run of an agent that works without asking can open a pull request
when it was started by a member's message, by a routine or automation, or by a channel message
(Slack, Telegram), the same as when the owner started it. What bounds it is the same for every
start: the pull request is from a feature branch Polvo names (`polvo/<slug>`, create-only, never
forced) into the folder's base, never a push to the base itself; CI paths are refused; Polvo never
merges; and the proposal limits hold (one live proposal per chat and folder, 10 per lead chat, 50
per space). Leave the switch off on a folder whose agents members, routines or channels can start,
unless that is what you want.

**What still holds** (the host's approval is `approveLocked`, the same as the owner's, and the
same publish): the agent holds no key; Polvo names the branch (`polvo/<slug>`, create-only, never
forced) and picks the base; CI paths are refused at propose and at push; the range is measured
again before the push; a stacked one waits for the one under it; title and body are cleaned,
labelled and redacted; a merged child is refused (`merged_into_lead`); the tool still needs the
run's lease of its copy, and the lead chat's lock holds;
new commits on an open pull request still need the owner; nothing merges; the plain card (push
only, an extra folder, no proposals) always asks. Unasked approvals and publishes are audited as
`system` with `unasked: true` and who they were for, and the chat says what went out.

**What bounds the number.** No rate cap was added. Today: one live proposal per chat and folder
(the service refuses a second with `exists`), 10 live per lead chat and 50 per space,
counted with `open` ones, so at most that many open at once; and a run's own turn, time and
spending limits. A pull request that merges or closes frees its slot, so over time a looping agent
in a folder with this on could open one pull request after another, each after its previous one
closed. Branch protection on GitHub, and the review queue, are where the owner sees and stops
that.

## Orchestration: accepted risks

How leads and children work: [orchestration.md](orchestration.md). From the orchestration review (`docs/reviews/orchestration-review.md`). Each holds while every
space on the host is the owner's.

- **Ephemeral loopback ports (M2).** `polvo.nft` lets pool users connect to the ephemeral port
  range (`net.ipv4.ip_local_port_range`, read by the container's entrypoint) on `127.0.0.1` and `::1`
  only, so a test server bound to port 0 works. That also reaches every other listener on those
  two addresses in the range, of any user: another space's test servers, the DevTools port of
  a headless browser an agent started with `--remote-debugging-port=0` (no authentication),
  and anything the owner runs on a random loopback port (language servers; Jupyter and VS Code
  server have their own keys or tokens). polvo binds no port 0 in production. Nothing lists such
  listeners now (the removed systemd install's `deploy.sh verify` did). Changing the sysctl was ruled
  out: it is host-wide, moves the source ports of every outgoing connection (Docker, Caddy,
  polvo-api), and a port-0 bind would still land at a random port. Loopback replies to a
  connection someone else opened pass too (`ct direction reply`, M1); that opens nothing new.
  Sandboxed checks are outside this: each step has a loopback of its own.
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
  harness that cannot fork but can resume is asked in the conversation itself, read only too,
  under the folder's run lock, and not at all while a run holds the folder. A harness that
  cannot resume is not asked. Either way the plain writeup from the file list is the fallback.
- **Antigravity's writeup ask runs with edit permission, behind a folder guard.** Antigravity
  cannot run read-only (it changes files in its folder without asking), so its adapter refuses
  every read-only run and the engine makes no summary or hand-over ask of it. The writeup ask is
  the one exception
  (owner decision, 2026-11-26), and only in a chat with a checkout: it is a summary run with
  `permission: "edit"`, so the host refuses every request agy makes in it (commands, writes
  outside the folder, tools) without a card, whatever the Approvals setting; it has no polvo tools
  and no network beyond the model hosts. It is made under the folder's run lock, never while a run
  holds it. Before it the host takes the folder's state: the bytes of every tracked and untracked
  file, ignored ones and `.polvo/` left out (ignored files are never committed or pushed, and
  `.polvo/` holds polvo's own files and the agent's memory link), with every line-end and filter
  conversion switched off, in a host-only store in the mirror (`polvo/guard/`). A folder holding a
  file that state cannot take (over the size cap, another owner's, a nested repository) is not
  asked. After the ask the state is taken again. If anything differs, the answer is thrown away,
  the plain writeup is used, and each path the ask changed is put back from the stored bytes, as
  the harness user, each through a new file renamed over it; files the ask did not change are
  never rewritten, so the agent's uncommitted work stays. The folder is then compared again. When
  the paths cannot be put back or the folder still differs, polvo stops there: the folder is left
  as it is, the store with the files from before is kept, and a warning names it. Not covered: the
  agent's own `.git`, ignored files, `.polvo/` and empty folders.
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
