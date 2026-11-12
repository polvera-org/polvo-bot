# Office review (Nebula)

Scope: `git diff dev...HEAD` at `709760e` (26 commits): scratch children, `GET /api/office`, the
/office prototype and sidebar line, PR writeups, the `polvo/*` remote name, and the review base fix.
Not reviewed: the office-wire step (useOffice polling), which is built in parallel.
Acceptance criteria: decisions 1 to 16 in `docs/plans/office.plan.mdx`.
Method: read the code. No tests run, no browser. The reply-detector false positives below were
checked by running the regex in node.

**Verdict: no blockers. Four majors to fix (or accept explicitly) before release.**

## Major

### M1. PR text from the model can ping people, close issues and hide content, and the owner sees 300 characters of it
- `packages/engine/src/sessions/writeup.ts:315-341` (`composePrBody`), `:186-189`;
  `packages/engine/src/sessions/actions.ts:641` (card shows `bodyPreview`, 300 chars).
- `summary`, `context` and the commit body go into GitHub as raw Markdown. Nothing neutralizes
  `@user` / `@org/team` (GitHub notifies them), closing keywords (`Fixes #12`, `Closes org/repo#3`,
  which close issues when the PR merges, and do the same from the commit body on the default
  branch), `Co-authored-by:` trailers in the commit body, HTML comments (`<!-- … -->`, hidden on
  GitHub), or images (`![](https://x/?q=…)`, a beacon fetched by every viewer).
- Failure scenario: the agent read an issue or README with hostile text earlier in the
  conversation. Its writeup says "Fixes #4 #5 #6, cc @someone". The card shows the first 300
  characters of "What and why". The owner approves. Three issues close on merge and a stranger is
  pinged from the owner's account.
- Redaction (`redacted()`) covers secrets only; it is right but does not touch this.
- Fix: in `composePrBody` (and `commitMessageOf` for the body), wrap `@name` in backticks, defuse
  closing keywords before `#N` / `owner/repo#N` (backtick the reference), drop HTML comments and
  tags, turn images into plain links, drop trailer-shaped lines (`^[A-Za-z-]+: .+$` at the end of
  the commit body). Show the full body on the approval card (scrollable, `custom-scrollbar`), not
  only the start. Tests for each.

### M2. The reply detector throws away good writeups (the "I" check and more)
- `packages/engine/src/sessions/writeup.ts:126-132`, used on the subject (`:183`), title (`:185`)
  and the required summary (`:187`). A rejected summary discards the whole agent writeup and the
  PR gets the plain fallback ("The agent did not describe this change…").
- Checked in node, all reported as replies:
  `fix(io): retry on I/O errors`, `feat(i18n): add I18N keys`, `docs: add Part I of the guide`,
  `feat(auth): add remember-me option`, summary `Lets you filter runs by agent.`,
  `Adds a /me endpoint…`, `No-op when the cache is cold.`, `Done button now saves drafts.`
- "you/your" is normal in a PR summary ("lets you…"), so this will fire often and silently.
- Fix: keep the strict check for the commit subject only. For title and summary, reject only
  answer openers at the very start (`Sure,`, `Done.`, `Here's`, `I've`/`I'm`/`I will`), and the
  first person when `I` is followed by a space and a lowercase word (`I changed`, `I added`), not
  `I/O`, `I18N`, `Part I`. Drop the `you/your/me` rule for summary and context, or demote it to
  "strip the sentence" instead of "reject everything". Add these cases to `writeup.test.ts`. Say
  in the prompt that "you" is fine when it means the user of the software.

### M3. `message_child` on a `done` child skips the limit of live children (known carry-over)
- `packages/engine/src/orchestration/tools.ts:166-205`. `done` is not counted
  (`countLiveChildren`, `packages/db/src/repos/orchestration.ts:81`), and waking it checks budget
  and pause, not `max_children`.
- Failure scenario: limit 4. The lead spawns 4 scratch children, they end `done`, it spawns 4
  more, then messages the first 4: 8 busy children. Repeat: unbounded. Run slots cap real
  parallelism (about 5) and the weekly budget caps spend, so the damage is queueing and cost, but
  the limit the owner set no longer means anything. Same path when the owner writes to a done
  child's chat (fine: the owner chose it).
- Judgment: fix it, it is small. Inside the lead lock, when `child.state === "done"` and
  `countLiveChildren(lead) >= max`, refuse with `limit` and the existing sentence. Test: spawn to
  the limit, let one end done, spawn one more, `message_child` the done one → `limit`.

### M4. The writeup ask runs in the agent's real conversation, and holds the chat for up to 5 minutes
- `packages/engine/src/runs/runner.ts:1959-2041` (`askSession`), `harness.resume(req)` with the
  session's `conversationId`; `packages/kernel/src/points/harness.ts:339-356` (5 min timeout, 2 min
  idle, 4 turns); `packages/plugins/claude/src/args.ts` passes no fork flag.
- Before, the same path ran only right before a compaction, so whatever it appended was thrown
  away. Now it runs mid-conversation on every Keep, every "Open pull request" and every `/new`
  with "commit" (`threads/service.ts` → `commitRef` with an empty message). If the CLI appends the
  resumed turn to the same conversation (current Claude Code `--resume` does unless
  `--fork-session` is passed; **not verified here**), the agent's next turn sees "Do not call
  tools. Do not change files." and its own JSON. That can make it refuse to edit on the next real
  turn.
- The ask also takes the chat's run lock (`workspaces.acquireRun`). An owner message sent
  meanwhile waits behind it for up to 5 minutes with no sign why. The ask does not take a run
  slot, so busy Keeps can exceed the machine's slot count. Each Keep now costs a model call.
- Fix: run the ask as a fork (`--fork-session` for `purpose: "summary"` in the claude adapter, the
  cursor equivalent, or skip the ask when the harness cannot fork). Cap the writeup ask at about
  90 s. In the web, show "Writing the description…" on Keep / PR and disable the button (a second
  click today gets `free === false` and a different, plain card). Consider a plain message for
  Keep and the agent's writeup for the PR only, where it matters.

## Minor

### m1. The remote name can still fast-forward someone else's branch
- `packages/engine/src/sessions/actions.ts:241-276` (`remoteNameFor`), push in
  `packages/workspaces/src/workspaces.ts` `push()`.
- No `+` is ever used (good), and a name whose head differs from our tip is skipped. But a push
  without force still updates a remote branch whose tip is an ancestor of ours. Two ways in:
  the lookup fails and the code returns the base name (`:268-271`), or someone creates
  `polvo/<slug>` at the base commit between the card and the approval (the card can wait
  `chatApprovalMinutes`). Our commits then land on their branch, and their open PR, if any.
- Fix: make the first push create-only, `--force-with-lease=refs/heads/<to>:` (empty expected
  value: the ref must not exist), and later pushes `--force-with-lease=refs/heads/<to>:<last sha we
  pushed>` (record it beside the remote name). Check git's lease semantics with a fast-forward in
  `remote-branch.test.ts`. On a failed lookup, prefer the sha-suffixed name over the bare one.

### m2. "Checks done" can be wrong in two ways
- `actions.ts:220-235` (`checksOf`) reads `listAudit(db, { target })`, which returns the newest
  100 rows of every action. A long chat with many audit rows after the last check says "not run".
  Filter by action in the query (add an `action` option to `listAudit`).
- `writeup.ts:302-308` ignores `dirty`, which is recorded: "passed on this commit" for a check that
  ran with uncommitted changes on top. Say "with uncommitted changes" when `dirty`.

### m3. Branch name and footer can publish the chat title, unredacted
- `writeup.ts:279-284` (fallback branch from `chatTitle`), `:338` (footer), `:355-364`
  (`redacted()` skips `branch`).
- The chat title is usually the first line of the owner's first message. It becomes the remote
  branch name and is quoted in the PR footer, in a repository that may be public. Slugify happens
  after any redaction would, so a secret-shaped word in a title or the model's `branch` field
  survives as `ghp-…` in the branch name.
- Fix: redact before slugifying; build the fallback branch from the files (`update-<dir>`), not the
  title; consider leaving the chat title out of the footer (the agent name is enough).

### m4. Scratch folders of closed children are never removed; done children never close (known carry-over)
- `packages/engine/src/orchestration/service.ts:432-446` (`closeChild` removes a copy only when
  `childRef` exists, which is never for a scratch child). `done` children stay open until the lead
  drops them, so they pile up in the strip and in `children`.
- Judgment: fine for this round, small fix: in `closeChild`, when the child session has no
  `workspaceId` and a `checkoutPath`, call `workspaces.removeDirectory` and clear the path. Propose
  closing `done` children after N days in the operator's queue.

### m5. Review base fix: edge cases
- `packages/workspaces/src/workspaces.ts:1136-1160`, `:181`; `packages/plugins/github/src/review.ts:333`.
- Safe: `baseRef` passes `assertBranchName` before any git call, the fetch is `--`-separated, the
  refspec is fixed `+refs/heads/<base>:refs/heads/<base>` and matches what `updateBase` already
  does, `agent/*` is excluded.
- Edge: a PR whose base is a name `assertBranchName` refuses but git allows (rare) now fails the
  whole review instead of falling back to the folder's base. In the plugin, drop `baseRef` when it
  does not pass the check. A base named `agent/…` silently diffs against the local agent branch
  of that name, if any; acceptable.

### m6. `/office` "working for" judgments
- `apps/api/src/routes/office.ts:31-38`.
- Owner writing via Telegram (channel origin) shows "Working", not "for you": acceptable, because
  a channel chat may be someone other than the owner. Keep, and document it.
- The owner's own message in a child chat shows "for <lead>" (decision 8 reads it that way).
  Acceptable.
- A self-spawned child (lead spawns itself) lists nobody; fine.

### m7. Nits
- `apps/api/src/routes/team.ts:51-56`: the second `union` branch lacks `c.agent_id is not null`
  (harmless key `x>null`).
- Children's own PR commits still use "Work of <title>" / "Before merging …"
  (`orchestration/merge.ts:170`, `merge-tools.ts:357`), which are not Conventional Commits. Decision
  15 covers Keep only; the next round might extend it.
- `SlotMeter.tsx`: hover and `aria-current` share one colour on purpose (comment says so); the
  underline thickens on hover only. Fine. The live region re-announces on every capacity change in
  every page (as before).

## Checked and fine

- **Scratch children never reach a folder.** `spawn.ts:121-162` makes `scratch` for
  `folder: "none"` (any case) or a lead with no folder, refuses `base` with one, and creates the
  chat with `workspaceId: null` explicitly (`threads/service.ts:888-914` keeps null, so the
  agent's default folder is not used; covered by `scratch.test.ts:133-171` with a teammate whose
  default is the crew's workspace). Child chats get no extra folders (`workdir.ts:145`), `/clear`
  keeps the child's folder (`threads/service.ts:727`), a helper shares the scratch folder
  (delegation refuses an agent with another default). `merge_child`, `sync_child`, `run_checks`
  on a child and the owner's merge refuse with `no_folder` before any copy lookup. Grants are
  `intersectGrants(lead, child)` as before.
- **States.** `done` is in `OPEN_STATES`, so a woken done child goes `queued` and a drop closes
  it; `stateAfter` makes only a succeeded scratch run `done`; failed and stopped scratch children
  hold a place like the others. Recovery: a busy scratch child fails with a report that names its
  chat, not a copy; an orphan scratch chat is archived.
- **Git and GitHub inputs from the writeup.** Commit messages go through `commit-tree -F -` (stdin).
  The remote name is `polvo/` + `slugify` (`[a-z0-9-]`, no leading `-`), re-checked by
  `POLVO_REMOTE_BRANCH_RE` and length at request, at push (`pushRefspec` → `assertRemoteBranch`,
  never the base) and when read back from the host-owned record (`remoteBranchOf`). The refspec has
  no `+`. The PR goes to GitHub as a JSON body. A later push reuses the recorded name; a branch
  pushed before names existed keeps its own name. The fallback never reads the chat reply, and the
  web no longer sends `run.report.summary` or "Changes from …".
- **`/api/office`.** Default route config, so the guard requires a session and `x-space-id`;
  `inSpace` runs the query in the caller's tenant schema, so only that space's runs and agent
  names are visible. Deleted agents and deleted askers are left out. One query per poll; the
  `status in ('queued','running')` filter matches the partial index `runs_one_active_uq`, so it
  reads active rows only. Capacity is the process-wide figure that `/api/instance/capacity`
  already gives any signed-in user.
- **/office is read-only.** `TeamPicture readOnly` drops the pointer handler and `onConnect`;
  `TeamSentences` has no controls; a tap navigates to the main chat or the profile.
- **Migration 0010.** Drops and re-adds both check constraints with supersets of the old values,
  so existing `children` rows validate. Brief `ACCESS EXCLUSIVE` lock on a small table.

## Accepted risks (proposals for `docs/security.md`)

1. **PR text is the agent's words.** After M1, the body is defused Markdown the owner sees in full
   before approving. A hostile page can still steer what the description says, within what the
   owner approves. Holds while the owner reads the card.
2. **Writeup asks sit outside run slots.** They are short, capped, and billed as `assist`; many
   Keeps at once can briefly exceed the slot count.
3. **The office shows the machine's slot numbers**, which include other spaces' runs. Same as
   `/api/instance/capacity`; holds while every space on the host is the owner's.
4. **Channel runs work for nobody on /office**, including the owner's own Telegram messages.
5. **A scratch child still holds a run slot** and its scratch folder stays on disk until m4 lands.

## Fixes

Branch `office/fixes`. Decisions by Nova; tests listed are the ones added or changed.

| Finding | What was done | Commit |
| --- | --- | --- |
| M1 | `defuse()` in `writeup.ts`: `@name` and `@org/team` go in backticks; references after a closing keyword (`#N`, `GH-N`, `owner/repo#N`, issue or PR URLs, lists of them) go in backticks; `Co-authored-by:`, `Signed-off-by:` and other credit trailers are dropped on any line; HTML comments and tags are dropped; images become their alt text and links their text. Code spans and fenced code are left alone. A trailing block of `Key: value` lines is dropped from the commit body. Applied to the commit subject and body, the PR title, summary and context, the footer's chat title, and the child PR text and titles (`merge.ts`). The card shows the whole body (`FactValue`, the kit's `ScrollArea`, lines kept). Tests: `writeup.test.ts` "defusing…", `chat-cards.test.tsx`. | `fdc509b`, `3a0e777` |
| M2 | The strict check (`subjectLooksLikeReply`, also refusing "you"/"your"/"we") is on the commit subject only. Title, summary, context and body refuse answer openers at the very start ("Sure,", "Done!", "Here's", "I've", "I have", "I'll", "Let me", "You can"; a bare word only with punctuation after it) and the first person as a word ("I" before a lowercase word at a sentence start or after a lowercase word, "I'm/I've/I'll/I'd", "me", "my", "mine"). Every false positive in the review is a test. The prompt says "you" is fine for the user of the software. | `fdc509b` |
| M3 | `message_child` on a `done` child refuses with `limit` when the lead is at `max_children` (or `spawningOff` at 0). Test in `scratch.test.ts`. | `f32819a` |
| M4 | Harness contract: `RunRequest.fork` and `capabilities.fork` (optional). Claude passes `--resume <id> --fork-session` and reports the fork's own conversation id; the fake harness forks too; cursor does not, so it is not asked. The writeup ask is a fork, capped at 90 s (timeout → plain writeup), and takes no run lock (read-only), so an owner message sent meanwhile starts at once. The ask's cost no longer includes the session's earlier runs. Web: Keep and "Open a pull request" show "Writing the message…" / "Writing the description…" in the button's loading state; a second click from any of those buttons sends nothing (keyed mutations). Tests: `writeup.test.ts` (fork, cap, owner message not held, no fork → no ask), `args.test.ts`, `chat-cards.test.tsx`. `--fork-session` was not run against a real CLI here. | `70880c2`, `3a0e777` |
| m1 | A new `polvo/*` name is pushed with `--force-with-lease=refs/heads/<name>:` (empty expected value: must not exist; checked in `remote-branch.test.ts` against a branch at an ancestor of ours, which a plain push would fast-forward). A taken name answers `stale` and the engine tries the next candidate (`-2` to `-4`, short sha). A recorded name is pushed as before (no lease, no force). Test in `writeup.test.ts`. | `0f17764` |
| m2 | `listAudit` takes an `action` filter; `checksOf` reads the newest `session.checks` row directly. A dirty check says "with uncommitted changes on top". Tests: 105 later audit rows in `writeup.test.ts`, the dirty line in the unit test. | `0963dab` (the `checksOf` change itself is in `fdc509b`) |
| m3 | The chat title is redacted before it names a fallback branch, the footer or the PR title fallback; the model's `branch` is redacted before it is slugged. | `fdc509b` |
| m4 | `closeChild` removes a scratch child's scratch folder (refused while a run holds it). Done children stay open (owner decision). Test in `scratch.test.ts`. | `5db9c5b` |
| m5 | A PR base our check refuses: the pinned checkout diffs against the folder's base and `meta.json` gets `baseNote`. Done in the engine (`workdir.ts`), not the plugin, so the note reaches the review. Test in `untrusted.test.ts`. | `c7547d3` |
| m6 | No change (accepted). Written into `docs/security.md`. | — |
| m7 | `team.ts`: the child-chat branch also requires `c.agent_id is not null`. The host's commits of a child's work are Conventional Commits now (`chore: save the work of …`), with the title defused. `SlotMeter` left as is. | `0104077` |

Accepted risks proposed above are in `docs/security.md` under "Orchestration: accepted risks",
updated for the fixes (risk 5 now reads: a done scratch child stays open with its folder until
the lead closes it).
