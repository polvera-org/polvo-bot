# @polvo/acp

The base every ACP harness plugin builds on. A plugin describes its agent as an `AcpProfile` and
calls `createAcpHarness(profile, options)`; the base speaks the Agent Client Protocol (JSON-RPC
over the child's stdin and stdout, through the official `@agentclientprotocol/sdk`, pinned
exactly) and gives the engine an ordinary harness contract v2 `Harness`. It is a library, not a
plugin. It imports `@polvo/kernel`, `@polvo/base`, the SDK and node builtins, never the engine.
The design is `docs/plans/acp.design.md`.

```ts
import { approvalsFromSettings, createAcpHarness } from "@polvo/acp";
import { Redact, RunPermissions } from "@polvo/kernel";

const harness = createAcpHarness(codexProfile, {
  bins: { codex: "/opt/polvo-harness/codex/current/node_modules/@agentclientprotocol/codex-acp/dist/index.js", node },
  auth: lender,                                   // lends the stored key for one call
  approvals: approvalsFromSettings(ctx.config),   // "ask" | "auto"
  permissions: ctx.services.maybe(RunPermissions),
  redact: ctx.services.maybe(Redact),             // a failed call's cause, redacted before it is cut
  space: ctx.space,
  log: ctx.log,
});
```

## Files

| File | What |
| --- | --- |
| `src/profile.ts` | `AcpProfile` and the option types. Types only. |
| `src/connection.ts` | a `HarnessTransport` as an SDK client connection. `session/update` is taken off the stream before the SDK and handed over raw (the SDK drops updates its schema does not know); lines that are not JSON are dropped and counted, their content never logged. Requests answer as values (`RpcResult`), with an optional timeout. |
| `src/session.ts` | `createAcpDriver`: one run's lifecycle. |
| `src/events.ts` | `session/update` → `HarnessEvent`, the open tool calls, the reply, usage, cost, context. |
| `src/bridge.ts` | `session/request_permission` → the answer. |
| `src/probe.ts` | the health check's conversation. |
| `src/local.ts` | **the only file that touches the host**: pinned artifacts, homes, the control-file strip, argv and env, and the kernel's duplex launcher. Sandcrab replaces this file and the transport. |
| `src/skills.ts` | the agent's skills as SKILL.md folders (`skillFiles`, `skillDirName`, `skillMarkdown`; Claude's plugin uses the same layout under `skills/`) and the hashed skills folder (`skillsRootOf`, `acpSkillsRoot`), and the skills index of an `index` agent (`skillsIndex`, `acpSkillsIndex`). Pure. |
| `src/computer.ts` | a computer run's checks: pinned artifacts under the harness root, the engine's env unchanged. Pure. |
| `src/harness.ts` | `createAcpHarness`: start, resume, prepare, probe, models, billing, approvals, `withUpstreamAuth`, the sign-in loan, `readSignIn` (what the sign-in is, for billing before the first run). |
| `src/settings.ts` | the `approvals` plugin setting, shared by every ACP plugin, |
| `src/login.ts` | `AcpLoginRecipe`: the shape of the engine's file sign-in recipe, which a plugin exports for `apps/api` (a plugin never imports the engine), with `plainText` and `loginEnv` for writing one. |
| `src/testing.ts` | `@polvo/acp/testing`: scripts for the kernel's fake agent and conformance fixtures. |

## A run

One process per run; a run is one `session/prompt`.

1. `initialize` (protocol version 1, no file system and no terminal offered to the agent). Any
   other version refuses the run (`retry: false`).
2. `session/new` with the run's folder, its extra folders (then the skills folder, below), polvo's MCP server (`profile.mcpServer`;
   the bearer token travels only inside this message, never on argv or in env), `_meta` from
   `profile.sessionMeta`, and for `persona: "std"` the instructions as `systemPrompt` (append),
   followed by the skills index for a `skills: "index"` profile ("Skills", below).
   A resume uses `session/resume`, or `session/load` when resume is not offered (the replayed
   updates are ignored); it carries the same `std` persona, byte-identical (`req.instructions`
   is the session's own, so the model's prompt cache holds). No MCP server for a summary run.
3. The conversation id is reported.
4. **Hardening, every time, new or resumed.** `session/set_mode` to `modes.edit` (an edit run) or
   `modes.read`, which must be in the session's `availableModes` when it lists them; the mode the
   agent then reports (in the answer, else the next `current_mode_update` or mode config option,
   within 5 s) must be that one and not in `forbiddenModes`. A profile with `modeReport:
   "changes"` (Codex, Antigravity: they report only a change) takes set_mode's bare answer when
   the session itself just reported the wanted mode; from any other mode the report is required. Then `session/set_config_option` for the model (`profile.modelValue` when
   the agent lists it under another value, but the id itself when the session's `model` option
   lists the id and not that value) and `profile.modelOptions`;
   each answer must echo the value, or for the model another name of the same model when the
   profile says so (`profile.sameModel`). Any mismatch, error or timeout kills the agent with a fatal
   `retry: false` error, before any prompt. A mode reported later in the turn that is not the one
   set kills the run.
5. `session/prompt` with `req.context` first, in a nonce-tagged frame (`withRunContext`; per-run
   text never goes in the system prompt), then the prompt and the attachments as paths, under `profile.attachmentsLine`
   (default: no tool named).
6. The answer: a `usage` event (when the agent reports tokens), every open tool call ended with
   `ok: false`, one non-fatal error if lines were dropped, then the `result`. `ok` is
   `end_turn`, or `cancelled` that the host did not ask for (an agent that ends the turn after a
   refusal). A turn that ends with no text after a refusal reads `Stopped: <why>`.

Cancel sends `session/cancel` (best effort) and the kernel kills the process group at once. No
result follows. Before the prompt, a request unanswered for 60 s ends the run.

| Error | Event |
| --- | --- |
| `-32000` (sign-in) on a session call or the prompt | fatal, `retry: false`, `profile.auth.notSignedIn` (or `profile.classifyError`); before the prompt, a profile with `auth.signInProblem` stops the agent and may replace the sentence from what its launch wrote on stderr (#389); `options.onSignIn` hears `accepted: false` here and `accepted: true` once a session opens |
| resume or load refused | fatal, retry allowed: the engine starts a fresh chat |
| protocol, hardening, a missing artifact, a control file that would not go | fatal, `retry: false` |
| another JSON-RPC error on the prompt | `result { ok: false, stopReason: "error" }` |
| the agent died | the kernel's "exited without a result" |

### Updates → events

| ACP | Event |
| --- | --- |
| `agent_message_chunk` | `text`, delta; message id the agent's, else `m<n>`, bumped after each tool call; `profile.noise` dropped |
| `tool_call`, or an update for a call not seen | `turn { n }` (one per tool call: ACP has no model-turn event) and `tool start` (`origin: "app"` when `profile.appTool` names a polvo tool), with the row's input (`profile.describe`), `stepKind` (`stepKindOf`) and every `diff` content |
| `tool_call_update` of an open call | `tool update` when the summary, kind, input or diff changed since last sent (only the fields that changed, the summary always); nothing when none did |
| `tool_call_update` `completed` / `failed` | `tool end`, once, after that frame's `update`; `output` from the frame's text content (one wrapping code fence stripped), else `rawOutput` (a string, or its `output`, `stdout` and `stderr`), else the last an earlier update showed. A text item equal to the input's `description` (or `command_description`) is not output: Claude's adapter shows a command's description as text content. Nor is text content on the frame that starts the call without ending it. No exit code: no recorded frame of Claude, Codex or Antigravity shows one |
| `usage_update` | `context { used, size }`; `cost` (total, exact) when `profile.cost` reads one |
| `current_mode_update`, mode in `config_option_update` | the hardening check only |
| anything else, unknown kinds, extra fields | ignored |

The reply text is the text since the last tool call.

A row's kind (`stepKindOf`): `app` when `profile.appTool` names a polvo tool, else
`profile.stepKind` when it returns one (Claude: its CLI tool names; Codex: `other` for an MCP
call, which it sends as `execute`), else the ACP kind: `execute` is `terminal`; `edit`, `delete`
and `move` are `edit`; `read`, `search` as they are; `fetch` is `web`; anything else `other`.

## Permissions

Every `session/request_permission` is answered by the host, in this order. One that arrives
before hardening finished, or after the run failed or was cancelled, is refused whatever follows
(review L2).

1. a polvo tool (`profile.appTool`) the run was granted → allow; polvo's tool pipeline is its gate;
2. a summary or untrusted run → reject;
3. a read run and a kind that changes something (`edit`, `delete`, `move`, `execute`) → reject;
4. a title, path, diff or input that names a control file (`profile.controlFiles`, `.claude/`)
   or the run's folder → reject (a string check, nothing more, in any case: macOS's default file
   system takes an upper-case spelling for the same folder). It reads paths, keys, patch
   headers and commands at any depth, never the text of a change (`TEXT_END` keys and the
   profile's own `textKeys`, such as agy's `Target` and `Replacement`); a request too deep or too
   big to read whole is refused. Two exceptions, for a control file only (#365; the run's folder has
   its own, below): an `execute` call whose every command field (`command`, `CommandLine`, a string or an
   argv) only reads (`readOnlyCommand`: `grep`, `egrep`, `fgrep`, `rg`, `ls`, `cat`, `find`,
   `head`, `tail`, `wc`, joined by `|`, `&&`, `||`, `;`, with no expansion, glob, write
   redirection, `find -exec`/`-delete`/`-fprint*`, `rg --pre` or `rg --hostname-bin`; an argv
   not run through a shell is judged by its own words, `readOnlyArgv`) may name one in those fields and
   in a title that quotes the command; and a file change (`edit`, `delete`, `move`) that names a
   path elsewhere is not judged by its title, since its paths decide. Any other `execute` call
   whose every command field splits the same way is read by its words, redirection targets
   included, instead of its text (#387, `wordsOutsideText`, `argvOutsideText`): the value of a
   known text option of a built-in subcommand is left out (`TEXT_OPTIONS`: `--body`/`-b` and
   `--title`/`-t` of `gh pr comment`/`create`/`edit`/`review`/`merge` and
   `gh issue comment`/`create`/`edit` (the title only where the subcommand has one;
   `gh pr merge`'s is `--subject`/`-t`); `--notes` and `--title` of `gh release create`/`edit`;
   `gh api --raw-field`; `git commit -m`/`--message` and a flag cluster ending in `m` such as
   `-am`; never for a `gh` alias or extension, never an attached `-bx`, nothing after `--`). That
   value may be Claude Code's quoted heredoc (`"$(cat <<'EOF'` … `EOF` `)"`), which expands
   nothing; any other substitution is not split. A quoted heredoc (`<<'EOF'`, `<<"EOF"`) given on
   standard input to one of those subcommands whose file option is `-` (`--body-file -`, `-F -`,
   `--notes-file -`) is text too and its body is not read (#492); a heredoc to any other command
   or option, an unquoted delimiter, a body that does not end or a second heredoc is read as text,
   as before. A value attached to a short option is read as a
   word of its own (`-o'.claude/x'` names `.claude/x`). So a comment's body or a commit's message
   may name a control file, while every path the command names is still read; a line it cannot
   split is read as text, as before. The run's folder is refused in every case but one
   (#548): a profile's `readableInRun(req)` names folders inside it (the results the agent's
   tools saved) that a `read` call may name, one file, and only when the path lands in one of them
   with every link followed (a link out, a `..` out, any other file of the run's folder is refused).
   A `search`, and any command, whatever it is, stay refused where they name the run's folder: a
   shell's own reading (options that follow links, expansions, `cd`) cannot be judged by its words. Before
   that, the path words of an `execute` call are placed (#556, `placedWords`, read loosely: cut at
   spaces and operators, single-quoted text literal): a leading `~`, `$HOME` or `${HOME}` is the
   run's HOME (the profile's `homes().env.HOME`, else the request's env or `home`) and a relative
   word is from the folder the line is in (`req.workdir`, then where each `cd` or `pushd` whose target
   can be placed went; `git -C x`, `env -C x`/`--chdir`, `tar --directory`/`-C`, `--git-dir` and
   `--work-tree` move only their own command), folded; one that lands in the run's folder is
   refused. A glob word is judged by its literal directory (`src/*.ts`: `src/`), refused when that
   is inside the run's folder and unplaceable when it is the folder or above it. A path word that
   cannot be placed is a card when the owner is asked, and refused when the run works without
   asking: any other `$`, a backquote, `$(…)/`, `~name`, a `~` past its start, such a glob, or a
   relative word after a `popd` or a `cd` whose target cannot be placed;
5. any request but an `execute` call whose path lands in a control file or the run's folder once
   resolved → reject (#446, `landsAt`; not a `read` of a `readableInRun` folder, see 4): each path is resolved against `req.workdir` (`~` against
   the run's HOME, as above; a path with a `$` is refused as unfollowable) part by part as the kernel opens it, every link followed (the last one too, so a
   write to a link that points into the folder counts; a link before a `..` first), and what does
   not exist yet kept as written until a `..` steps back to a folder that does. The path is also
   read with its `..` folded first, as a tool that cleans the string before it opens the file
   would, and its links followed: either reading landing there refuses. A path polvo cannot
   follow (a loop, more than 40 links, a folder it may not read) is refused too. Only paths are
   resolved, never the text of a change; a path it cannot resolve (another URI scheme) is left to
   the string check above. It reads the disk when the request comes, so a link the agent changes
   after the answer is not seen. A hard link to a control file, and a bind mount or any other
   mount of one, cannot be seen by walking a path: the run user and the sandbox are the wall, this
   check is not. pi's gate, which does not go through this bridge, calls the same resolver
   (`landedIn`, exported) for the paths of pi's own tools (#450);
6. an `edit` or `delete` (not a polvo tool) whose every path is inside `req.memoryDir` or
   `req.knowledgeDir` → allow, not recorded (agent memory). Fails closed: every path the request
   names, at any depth, must be inside; a move or rename anywhere, or a path it cannot resolve,
   falls through. Two checks: each path as written is inside a folder as written (so the link in
   the checkout, `.polvo/memory/<agent>/`, is not mapped and still asks), and where it lands
   (`landsAt`, both readings as in rule 5) is inside where a folder lands (#449). A link in the
   folder to a file elsewhere asks, as any other change; a folder under a linked path still holds
   its own files. A path it cannot follow asks (rule 5 has refused it already);
7. no `RunPermissions` service → reject;
8. `unasked` (the engine's gate set `req.autonomy`, or `approvals: "auto"` on an agent with no
   model-proxy route, for a run with its own non-root user, unless the plugin declares
   `ownLoginAutonomy`: then the engine's gate is asked for `auto` too and only `req.autonomy`
   counts) → allow,
   recorded with `RunPermissions.allowed`;
9. otherwise `RunPermissions.ask`: the owner's card or a stored rule.

Options are picked by kind: `allow_once` to allow (none offered: reject), `reject_once` to reject
(none offered: `cancelled`). Never an "always" option, never by option id.

An agent that changes files in its folder without asking (`profile.unaskedWrites`, Antigravity)
never sends a request for those changes, so the order above cannot see them (review H2). For it
a `permission: "read"` run is refused before the spawn (`unaskedWrites.readOnly`, never retried;
the harness reports `capabilities.unaskedWrites` so the engine knows; a summary run with
`permission: "edit"`, the engine's guarded ask, starts, and the order above refuses its every request),
and every `tool_call`/`tool_call_update` it reports is checked as it comes: a file change (kind
`edit`, `delete` or `move`; not a polvo tool) whose path names a control file (the profile's or
Claude's settings folder, as for a request) or lands in one once resolved (as in step 5, #446),
or a change in a
read run, ends the run (fatal, never retried; its tool entry, and any other open one, is closed
with `ok: false` first). Paths only:
`locations[].path`, the diff's path and the profile's `unaskedWrites.paths` — never the new
content, a summary, the title, a command or a search (review N1). Commands are asked, so the
order above checks them.

A profile may refuse a run for a reason of its own (`profile.runRefusal(req)`, crabagent: a
provider key beside its tools): on start, resume and prepare, before the sign-in is lent and
anything spawned, never retried. The health check is not a run and never asks it.

### Known limits of the command check

The guard reads the text of a command, so it is not a hard wall: the run user and the sandbox are.
It does not cover `CDPATH`, links the agent creates itself, `find -exec`/`-execdir` or `xargs`
started from a folder above the run's, and a `bash -c` script in double quotes (the script is read
as ordinary words, not as a second shell line). On Antigravity, the sign-in token in the run's
folder is the user's own credential; the other providers' keys are proxied and never on disk.

## On the host (`local.ts`)

- Every artifact in `bins` must be an absolute path that exists; otherwise the run is refused.
- `profile.placement: "host"`: the agent starts through `currentLauncher()` (the launcher bound
  for everything but harness runs) instead of `currentRunLauncher()`. With
  `POLVO_ISOLATION=sandcrab` that is the local launcher, so the agent's process runs on the host
  as the space's run user and not in the run's sandbox; with `users` or `none` both are the same
  launcher and nothing changes. The spec is the same `launchSpecOf` result, so the run user, the
  limits, the firewall and the sweep hold. Only for an agent that runs every tool in a sandbox of
  its own (crabagent); every other profile leaves it out and stays in the run's sandbox.
- `profile.sessionDirs(req)` (optional): more folders for the session's `additionalDirectories`,
  after the extra folders and the skills folder, each once. For an agent whose tools see only the
  session's folders.
- `profile.classifyError(err)` gets the JSON-RPC error's `data` too, as the agent sent it.
  `profile.stopMessage(answer)` (optional): why a turn stopped at a reason other than `end_turn`
  and `cancelled`, as the failed result's text instead of the agent's text so far.
  `profile.compaction(update)` (optional, capability `compaction: "self"`): a `usage_update` that
  reports the agent compacting its own context is a `compacted` event, before its `context`.
- `profile.homes(req)`: `perRun` folders (inside `req.runDir`, removed by cleanup) and `make`
  folders (inside `req.stateDir` or `req.runDir`, kept) end with mode 2770, group the run's.
  Every folder made above one is 2750 (the run's group enters, never writes). Each folder is made
  0700 (no umask adds a bit), then owned and given its mode through a descriptor opened
  `O_DIRECTORY|O_NOFOLLOW`: nothing is chowned or chmodded by path, and a link at a folder's place
  refuses the run (review H1). `make` folders open top down; `perRun` folders stay 0700 until the
  links are in, then open deepest first. HOME may be replaced only by a folder inside `req.runDir`.
- `profile.links(i)` (optional): symlinks made after the folders, each `path` strictly inside a
  `perRun` folder and each `target` inside `req.stateDir` (or, in development with no run user,
  the developer's own login home). Anything else refuses the run (`bad_path`). They are made in
  the new, still closed per-run folders. Antigravity links its conversations and its token file.
- Deletes (review N1, as the engine's `removeRunDir`): the host never deletes recursively by path
  inside a tree a run user can write. A per-run folder an earlier attempt left, and every per-run
  folder at cleanup, is emptied as the run user (`find -P … -delete`), then by the host (`find -P`,
  never following a link), then removed with `rmdir`; its parent is the runDir or a 2750 folder,
  which no run user can write. A cleanup error is logged, never fatal.
- Skills (`profile.skills: "extraRoot"` or `"index"`, see "Skills" below): written after the homes.
- Env: `req.env`, then the homes' env, then the sign-in (`profile.auth.env`, or
  `profile.proxyEnv` through the model proxy), then `launch().env`. argv is `launch().argv` plus
  the homes' args; a secret on it refuses the run.
- `stripControlFiles`: before the spawn, each of `profile.controlFiles` is removed from the run's
  folder and its extra folders, and from each parent up to the folder holding `.git` (never above
  it; with no checkout found, the folder alone). A symlink is removed itself, never followed. With
  a run user the delete runs as that user (`rm -rf`), whose checkout it is; first that user gets
  its owner rights back on every folder of the control path (`find -P … -type d -exec chmod u+rwx`,
  never through a link), so a `chmod 0500 .agents` by an earlier run cannot block later runs
  (review N2); the host only checks the path is gone. A path that cannot be removed refuses the
  run, with the delete's error and "remove it from the workspace, or reset the workspace". When
  something was removed, the agent's
  instructions get one line saying so.

## Skills

For a profile with `skills: "extraRoot"` (Codex, Antigravity) the base delivers the agent's skills
(`req.skills`). Both agents load `<folder>/.agents/skills/<name>/SKILL.md` from every folder of
the session's `additionalDirectories` (probed 2026-11-26: Codex 0.171.0 through adapter 2.12.0,
whose `refreshSkills` makes them Codex skill roots; Antigravity 1.5.17). Each listed a planted
skill, read its SKILL.md and followed it, on `session/new` and on `session/resume`, and a folder
left out on the next resume took its skill with it.

For a profile with `skills: "index"` (crabagent, #488), an agent that loads no skills itself, the
base stages the same folder and adds it to the session the same way, and gives the agent an index
of it (`acpSkillsIndex`, `skillsIndex`). The index follows `req.instructions` in the `std`
persona's `systemPrompt` append, separated by a `---` line (alone when there are no
instructions): `SKILLS_INDEX_HEAD` (read a skill's SKILL.md with your file tool before using it),
then one line per skill, `- <folder name> (<its SKILL.md path>): <description>`, in the order
`skillFiles` writes them. The description is on one line and cut at
`SKILLS_INDEX_DESCRIPTION_MAX` (300) characters with `…`, never inside a character. Bodies are not
inlined: the agent reads a SKILL.md with its own file tool. The index depends only on the folder's
path and the skills, so the same skills give the same bytes and the prompt cache holds. An
`extraRoot` agent gets no index.

- **What.** One folder per skill named by `skillDirName` (`-2`, `-3` for a repeat), its SKILL.md
  with `name` and `description` front matter (`skillMarkdown`), then its bundled files; a bundled
  file that escapes its folder refuses the run (`bad_path`). The layout of Claude's skills plugin.
- **Where.** `<stateDir>/<skillsStateDir ?? profile id>/skills/<hash>/.agents/skills/…`.
  `profile.skillsStateDir` names another folder of the state folder than the profile's id, for an
  agent that may write its own (crabagent's is `crabagent-skills`, beside `<stateDir>/crabagent`
  where it makes its sessions folder), so the skills folder sits where the run can only read. The
  hash is of every file in it: a run with the same skills gets the same path (the agent's skill list, and so the prompt
  cache, stay as they were); a changed or removed skill is a new folder without it; agents of one
  space with other skills never share one. Not in `req.runDir`: Codex reads a file with a shell
  command it asks the host about, and the bridge refuses any request that names the run's folder.
  Not in `CODEX_HOME/skills` or the `--gemini-dir`: the runs of a space share CODEX_HOME, and the
  run can write both. The folder is added after `req.extraDirs` to `additionalDirectories` on new,
  resume and load; it is not stripped (it is not a checkout).
- **Who may change it.** The folder, everything in it and every folder above it up to the state
  folder are the host's, 2750 (the run's group enters and reads, never writes); files 0640. It may
  not lie inside a `homes` folder (`bad_path`). Since no run can write there, the host writes and
  removes by path. A new folder is written under `.new-<uuid>` and renamed into place whole, so a
  run beside it sees all of it or none; when another run put the same folder first, its copy wins.
- **Kept, then swept.** Not removed at cleanup (another run may use it). A run marks its folder
  used (mtime) and removes the folders beside it unused for `SKILLS_KEEP_MS` (7 days), leftovers
  of an unfinished write included. A session idle longer gets its folder written again.
- **None** for a summary or untrusted run, a run with no skills, or no `req.stateDir`: no folder,
  and for an `index` agent no index either.
- Profiles without `skills` get nothing from the base. Claude does not write its own folder: its
  harness calls `placeSkillFiles` (exported, with `skillsRootOf`) with its own plugin layout, so
  its plugin lives at `<stateDir>/claude/skills/<hash>`, its `skills/` 2710 (`parentMode`).

## Computer runs

A computer run (`req.computer.box`, set only by the engine's gate, on top of `req.autonomy`;
never an untrusted or summary run: `acpComputerRun`) gets what the Claude `cli` transport
guarantees one (`src/computer.ts`), or is not started:

- A profile without `computer` refuses it before anything is spawned (`retry: false`).
- Codex and Antigravity get one on the space's own sign-in (`ownLoginAutonomy`, below): they
  have no model-proxy route, so the engine's gate lets them through on that exception alone. For a computer run their profile keeps the engine's HOME (the
  computer's) and PATH, and their own state apart: Codex's `CODEX_HOME` is the space's state
  folder, agy's `--gemini-dir` the run's own (a `~/.gemini` in the computer's HOME is not read:
  probed). Every Codex run gets a base `CODEX_CONFIG` (bundled skills off, no login shell, no
  shell snapshot, the sandbox note; see the Codex README); a computer run's adds
  `shell_environment_policy` inherit all, default excludes off, the API key excluded, so the
  broker's, proxy and git variables reach `git` and `gh`. agy passes its whole env on (spike 3,
  A4).
- With `computer: { hostBins }` (Claude, Codex: node; Antigravity and crabagent's `polvo` backend: none;
  crabagent's own sandbox backends leave `computer` unset, so they refuse one): every pinned artifact must resolve under
  `/opt/polvo-harness` (`HARNESS_ROOT`, as `computerBin` on `cli`; `..` folded), except the
  `hostBins` (node from the build path), which must lie outside every folder the run can write
  (workdir, extra folders, memory, HOME, the run's folder, the state folder, TMPDIR); the program
  started must be an absolute path outside those folders too; and every variable of `req.env`
  must reach the agent unchanged: PATH (the agent's shims first, no build path in front), HOME,
  git, proxy and broker variables. Anything else refuses the run (`bad_path` / `refused_run`, never
  retried), naming the artifact or the variables, never a value.
- Permissions: as for any run. A gate-approved run (`req.autonomy`) gets `allow_once` for every
  request the order above reaches at step 6, each noted with `RunPermissions.allowed`; it is never
  asked, and no bypass mode or option is ever chosen.

### Working without asking on the space's own sign-in

`AcpPluginOptions.ownLoginAutonomy` is for an agent with no model-proxy route (Codex and
Antigravity pass `true`). It is not a plugin setting: the one switch is the agent's "Work without
asking", and the editor shows the engine's `ownLoginWarning` beside it (the agent can read and copy
the sign-in). A leftover `ownLoginAutonomy` key in a plugin's saved settings is ignored. Set, the
harness has a `Harness.ownLoginAutonomy` getter: `true` only while the sign-in lent is the space's
own (`space`) or a stored key (`secret`); before any sign-in was lent it is `true` (a developer's
`login` exists only in development, where the gate always says no). A gate-approved run lent any
other kind is refused. `unasked` drops its `approvals: "auto"` shortcut, so the engine's gate and
the host never disagree: `auto` asks the gate exactly as the agent's switch does. Unset (Claude),
the getter is absent and nothing changes.

Every run start logs `harness run start` with `runId`, `harness` (the profile id), `transport:
"acp"`, `computer` and `autonomy`; the Claude plugin's `cli` harness logs the same line with
`transport: "cli"`.

## Sign-in kinds

`AcpAuth`, lent by the plugin per call:

| Kind | What | Billing (`profile.auth.metered`) |
| --- | --- | --- |
| `secret` | a stored key or token, in env through `profile.auth.env` | the profile's answer (a key: metered) |
| `login` | development: the developer's own CLI login under `home` | the profile's answer |
| `space` | the space's own subscription login, a file polvo's sign-in stored under `req.stateDir`; the profile links the run to it | the profile's answer: not metered for Codex and Antigravity, so `subscription` applies |
| `none` | nothing | never asked: billing stays metered |

A probe has no state folder, so with `space` it stops after `initialize` and reports the agent
ready ("a run without one says so"); the owner's sign-in state comes from the engine's
`HarnessLogin.signedIn`.

## Tests

`pnpm --filter @polvo/acp test`. Nothing needs a real agent: every run uses the kernel's scripted
agent (`fake-acp.mjs`) with a neutral test profile (`test/support.ts`), which passes the harness
conformance suite. A plugin's tests use `@polvo/acp/testing`:

```ts
import { fakeAcpFixtures, FAKE_ACP_PATH } from "@polvo/acp/testing";

registerConformance(
  harnessConformance(() => createAcpHarness(profile, { bins: { codex: FAKE_ACP_PATH }, ... }),
    fakeAcpFixtures(profile, { made })),
  it,
);
```

## Not done here

- Built-in skills are the profile's business, not the base's. Codex hides its own with
  `skills.bundled.enabled = false` in every run's config. Antigravity's six built-ins still show:
  nothing found turns them off (the Antigravity README has the probe).
- The base's tests run the kernel's scripted agent only. What ran against the real agents is in
  each plugin's README.
- `session/fork` is not used (unstable in ACP); a profile declares `fork: false`.
- No mid-run scan for control files: a shell command that writes one is caught by the next run's
  strip.
