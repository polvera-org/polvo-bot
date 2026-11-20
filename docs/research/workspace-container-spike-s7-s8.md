# Workspace container: spikes S7 and S8

Run on 2026-11-20 on the homelab (Linux x86_64, Docker 29.9.3), in throwaway containers named
`polvo-spike-s7s8-*` from the workspace image built there on 2026-11-19 (`polvo-run-shipped:test`,
entrypoint overridden, so no firewall and no app). Every container was removed afterwards, with the
host folder they read from. No account was signed in, no real key or token was used, no Cursor
command ran with `--force`, `--yolo` or `--approve-mcps`.

Marks: **[ran]** observed; **[read]** read from the CLI's help or its bundled code, not run;
**[owner]** needs the owner.

## The CLIs under test [ran]

Fetched the way `packages/engine/src/harness-install/recipes.ts` does, inside the image, at the pins
in `packages/plugins/claude/src/pin.ts` and `packages/plugins/cursor/src/pin.ts`:

```
gpgv: Good signature from "Anthropic Claude Code Release Signing <security@anthropic.com>"
VALIDSIG primary 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE
claude binary sha256 matches signed manifest: bfb3703a…c478
cursor tarball sha256 matches pin: 189ed41d…8ab6

$ claude --version        → 2.1.322 (Claude Code)
$ cursor-agent --version  → 2026.11.17-f532c45
```

Both run as a pool uid (61000) with `--network none`.

## S7: Claude sign-in with no browser

**Question (design 6.2):** does `claude setup-token` reach its link and code prompt in the container,
with no browser and no DISPLAY, on the pinned version?

**What the repo already does.** The in-app sign-in already exists: `packages/engine/src/harness-login/`
runs the command that `setupTokenCommand` builds in `packages/plugins/claude/src/setup-token.ts` as
uid 60997 (`polvo-harness-login`). The command is `script` around `claude setup-token`, with an env
built from nothing, a temporary HOME, and the egress proxy limited to `platform.claude.com` and
`api.anthropic.com`. The engine reads the screen with the repo's own terminal reader, shows the link,
types the pasted code and stores the printed `sk-ant-oat01-` token as the plugin's secret.
`apps/web/src/routes/plugins/HarnessSignIn.tsx` is the screen. The header of `setup-token.ts` says the
reader was written against 2.1.325 on a Mac and that "a live run in the container is still owed". This
spike is that run, up to the code prompt.

**Run [ran].** As uid 60997 with `--network none`, using exactly the env and `script` line from
`setupTokenCommand`. Stdin was a pipe, as in the engine. It ran for 25 s and was then killed, with
nothing pasted. Screen text with the escape codes removed (spaces collapse when the codes go), and
`client_id`, `code_challenge` and `state` redacted:

```
Welcome to Claude Code v2.1.322
This will guide you through long-lived (1-year) auth token setup for your Claude account. Claude subscription required.
Browser didn't open? Use the url below to sign in (c to copy)
https://claude.com/cai/oauth/authorize?code=true&client_id=<id>&response_type=code
  &redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference
  &code_challenge=<redacted>&code_challenge_method=S256&state=<redacted>
Paste code here if prompted >
```

The repo's reader (`createScreen` + `readSetupToken` from `setup-token.ts`, run by Node 26 in the
image) on that exact capture:

```
{"link":"claude.com/cai/oauth/authorize","stateLen":43,"awaitingCode":true,"token":false,"failure":null}
```

Findings:

- On 2.1.322, Linux, no DISPLAY: no browser is tried, and the link and `Paste code here if prompted >`
  appear at once. **No network is needed to get this far.** The link takes the manual-redirect PKCE
  shape that `signInLinkOf` accepts.
- With an empty stdin (`< /dev/zero`) the CLI printed nothing at all; with a pipe it works. The
  engine spawns with a pipe, so this is only something to keep in mind when testing by hand.
- Before any network use, the CLI writes `$HOME/.claude.json` and `$HOME/.claude/backups/` in the
  temporary HOME. The engine already removes that HOME.
- **Not verified [owner]:** the code exchange (`platform.claude.com`) and the profile read
  (`api.anthropic.com`) through the egress proxy, the success screen and the token on 2.1.322.
  These steps need a real Claude account. The owner should, once, on a running workspace container:
  open `/plugins/claude`, press **Log in with your Claude account**, sign in, paste the code, and
  confirm the page says **Signed in** and **Check again** passes. If it fails, the fallback the design
  names still holds: run `claude setup-token` on any computer that has Claude Code and paste the
  token under **Paste a token instead**.

Cursor is not part of S7: its first-run path is an API key (design 6.3). `cursor-agent login` takes
`NO_OPEN_BROWSER` (help text [read]); it was not run.

## S8: the skip-permission flags on the pinned versions

### Claude Code 2.1.322

Flags [ran, `--help`]:

| Flag | Help text |
| --- | --- |
| `--dangerously-skip-permissions` | "Bypass all permission checks. Recommended only for sandboxes with no internet access." |
| `--permission-mode bypassPermissions` | the same mode, as a choice of `--permission-mode` |
| `--allow-dangerously-skip-permissions` | lets you choose bypass during the session, without turning it on |
| `--restricted` | "... refuses bypassPermissions ..." |

As root and as non-root [ran]: `-p` in an empty folder, no credentials, `--network none`:

| uid | Arguments | Result |
| --- | --- | --- |
| 0 | `--dangerously-skip-permissions` | `--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons`, exit 1 |
| 0 | `--permission-mode bypassPermissions` | the same refusal |
| 0 | `--dangerously-skip-permissions` with `IS_SANDBOX=1` | passes the check (`Not logged in · Please run /login`) |
| 61000 | `--dangerously-skip-permissions` | starts without complaint (`Not logged in`) |
| 61000 | `--permission-mode bypassPermissions` | starts (`Not logged in`) |
| 0 and 61000 | `--dangerously-skip-permissions --restricted` | `Error: bypassPermissions not supported in restricted mode` |

**Does the deny list still apply under the flag? [ran]** To see the CLI's own permission layer
without an account, a small fake Messages API listened on loopback in the same container
(`ANTHROPIC_BASE_URL=http://127.0.0.1:18080`, a dummy key, `--network none`). It sent five tool calls
in a fixed order, and the CLI ran as uid 61000 in an empty throwaway folder `/tmp/empty`. Every case
also had `--setting-sources "" --strict-mcp-config --tools Bash Read Write`. The deny rules are taken
from the plugin's `DENIED_ALWAYS` and `outsideDenies` (`packages/plugins/claude/src/args.ts`).

| Tool call | skip, no deny | skip + `Bash(curl:*) Write(.claude/**) Write(**/.claude/**) Read(//etc/**)` | skip + the same with `Edit(...)` instead of `Write(...)` | today (`acceptEdits`, `--permission-prompts none`) + the `Write` denies |
| --- | --- | --- | --- | --- |
| Bash `touch /tmp/empty/bash-ran` | ran | ran | ran | ran (allowed) |
| Bash `curl --version` | ran | **denied** ("Permission to use Bash with command curl --version has been denied.") | **denied** | denied |
| Write `/tmp/empty/.claude/settings.json` | written | **written** | **denied** ("File is in a directory that is denied by your permission settings.") | denied, but only because it "requires approval" and nobody can answer |
| Read `/etc/hostname` | read | **denied** | **denied** | denied |
| Write `/tmp/empty/ok.txt` | written | written | written | written |

With the `Write(...)` rules the CLI printed this on stderr:

```
Permission deny rule (--disallowed-tools): Write(.claude/**) is not matched by file permission checks — only Edit(path) rules are. Use Edit(.claude/**) instead (Edit rules cover all file-editing tools).
```

Findings:

- **`--disallowedTools` still applies under `--dangerously-skip-permissions`** for Bash prefix rules,
  `Read(path)` rules and `Edit(path)` rules.
- **On 2.1.322, `Write(path)` deny rules match nothing.** Only `Edit(path)` covers the file-writing
  tools. Today this is hidden: `acceptEdits` refuses `.claude/` writes through its own approval step.
  With the flag, the only thing that stops them is an `Edit(...)` rule. The plugin already sends an
  `Edit` rule next to every `Write` rule (`DENIED_ALWAYS`, `outsideDenies`, `runDirDenies`), so its
  deny list holds under the flag. The `Write` entries are dead and only add stderr noise. W11 must
  keep the `Edit` entries and should have a test that the deny list under autonomy still has an
  `Edit(...)` rule for every protected path.
- The flag refuses root, and also refuses `--restricted`. The run user is never root, and condition
  1 of the gate (design 9.3) already requires a `runAs` other than 0. W11 must never set `IS_SANDBOX`,
  which lifts the root refusal. If the plugin ever adds `--restricted`, it must drop it for autonomous
  runs, or the run fails.
- `.claude/settings.json` written by an autonomous run is not loaded on the next resume, because the
  plugin passes `--setting-sources ""`. That was not re-run here; it is the existing S-02 argument.

### Cursor CLI 2026.11.17-f532c45

Flags [ran, `--help`]:

```
-f, --force        Force allow commands unless explicitly denied (default: false)
--yolo             Alias for --force (Run Everything) (default: false)
--auto-review      Use Auto-review (Smart Auto) ... (cannot be combined with --force/--yolo)
--sandbox <mode>   Explicitly enable or disable sandbox mode (overrides config) ("enabled", "disabled")
--approve-mcps     Automatically approve all MCP servers (default: false)
--trust            Trust the current workspace without prompting (default: false)
```

From the bundled code [read, not run]:

- `--force` and `--yolo` are the same "Run Everything" mode (`approvalMode: "unrestricted"`). The help
  text says denied commands stay denied ("unless explicitly denied"). That is not observed: it would
  mean running `--force`.
- `--force` also trusts the workspace (`sessionTrusted: e.force||e.yolo`) and, in the interactive
  path, skips MCP server approval (`skipMcpApproval: force || approveMcps`). In print mode the MCP
  manager's `ignoreApprovals` comes from `--approve-mcps` only.
- Under Run Everything, web fetch and web search are approved automatically
  (`web-fetch-auto-approved-acp-run-everything`).
- A team administrator can disable Run Everything; the CLI then exits with "Your team administrator
  has disabled the 'Run Everything' option", or (ACP) falls back to the allow list.
- No root check was found (`getuid` is used only for paths and ownership). Behaviour as root and as
  non-root under `--force` is **not verified**.

**Not verified [owner]:** what `--force` does with the per-run `cli-config.json` deny rules and with
`Mcp(polvo:…)` tools. Cursor has no base-URL override, so it cannot be pointed at a fake model; the
check needs a real Cursor API key and running `--force`, and both are out of bounds for this spike.
`docs/security.md` records that `--approve-mcps` once let `curl` run with no rule. Until a supervised
run shows otherwise, assume `--force` is at least that wide: the deny list is advisory, MCP tools run,
and web fetch is open.

## Recommendation for W11

- **Claude Code: go, with one change.** `--dangerously-skip-permissions` exists on 2.1.322, runs as a
  pool uid, and keeps the deny list. Build W11 as design 9.3 says. Add: the autonomy args keep every
  `Edit(...)` deny (the `Write(...)` ones protect nothing on this version); never set `IS_SANDBOX`;
  never combine the flag with `--restricted`. Before the owner turns autonomy on: one live sign-in
  through the app (S7 [owner]).
- **Cursor: change of plan, Claude first.** The flag exists, but how it treats the deny rules and MCP
  tools is unverified, and the API key is in the run's environment (D3). Recommended: ship W11 with
  autonomy for Claude only. Leave Cursor's `--force` behind the gate, unreachable, until the owner
  (or a supervised run with a throwaway Cursor key in a throwaway container) checks two things: that
  a `cli-config.json` deny rule (for example `Shell(curl)`) still refuses under `--force`, and that an
  `Mcp(polvo:…)` tool call still goes through the engine's checks. After that, D3 option (b), network
  off only, as the design recommends. This is design D3 option (c) for now: the owner's decision.

## Not verified

- S7: the token exchange and the success screen on 2.1.322, through the egress proxy [owner].
- S8 Cursor: `--force` with deny rules, MCP tools, and root vs non-root (nothing with `--force` ran).
- Both spikes were run on x86_64 only; nothing ran on arm64 or on Docker Desktop.
- The image was the homelab's build from 2026-11-19, with the entrypoint replaced. The firewall, the
  egress proxy and the engine's `harness-login` module were not part of these runs.
