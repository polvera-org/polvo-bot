# Leads and children

A lead is an agent that splits a job into parts and hands each part to a **child**: a chat of its
own, working in the background in its own copy of the folder. When a child is done it reports,
and the lead reads the report, checks the work and merges it. The owner talks to the lead and
hears what matters; anything past the limits waits in the owner's **review queue**.

This page is for owners and for developers. The internals are in the
[engine README](../packages/engine/README.md#orchestration); the accepted risks are in
[security.md](security.md#orchestration-accepted-risks).

Words used here:

| Word | Meaning |
| --- | --- |
| Chat | A conversation with one agent (a row of `threads`). An agent can have many |
| Default chat | An agent's first chat. It never ends and cannot be archived |
| Copy | A checkout of a folder, on its own `agent/<slug>` branch |
| Lead chat | A chat that has started children |
| Child | A chat started with `spawn`, with a lead chat as its parent. The web app calls them helpers |

## Turning it on

An agent leads only when its **Can lead** switch is on (agent editor, advanced section). The
switch is `agents.can_lead`, set only by the owner: setup turns it on for the main agent, and
`PATCH /api/agents/:id` with `canLead` changes it. No tool, automation or Market bundle sets it;
every installed agent starts with it off. On a database made before this round the switch is off
for every agent, including the main one: turn it on by hand.

The lead's tools are offered only in a lead's own chat: a run at depth 0, in an agent chat that is
not a child, of an agent with Can lead on. A child, a `delegate` helper and a routine run in its
own conversation never see them, and every call checks this again (refusal `not_lead`). A routine
step `core.prompt_agent` with `thread: "agent"` (or `thread: "chat"`, a chat with the agent the
owner picked) is different: its run lands in the agent's own chat, so a lead woken that way leads exactly as when the owner writes there (the Work loop and
Morning brief routines rely on it; [packages/bundles](../packages/bundles/README.md)). A lead's run
also gets a guide to leading children appended to its instructions
(`packages/engine/src/orchestration/guide.ts`). One of its lines: when a routine wakes the lead to
start new work, it calls `work_status` first, with the inputs the routine names, and starts
nothing new when `go` is false or the call fails. The
owner's own requests in the chat are never held back by it.

Settings › Leads and merging holds the four numbers of the space (`/api/space/settings`):

| Setting | Field | Default | Range |
| --- | --- | --- | --- |
| Helpers per lead chat | `maxChildren` | 5 | 0 to 20. 0 turns spawning off |
| Most changed lines a lead merges on its own | `mergeMaxLines` | 1000 | 0 to 100000 |
| Most changed files a lead merges on its own | `mergeMaxFiles` | 25 | 0 to 1000 |
| Most conflicted files a lead fixes itself | `mergeMaxConflictFiles` | 5 | 0 to 100 |

Git 2.38 or newer is required: merging uses `git merge-tree --write-tree`, and the API does not
start with an older git.

## Stacked and independent children

| | Stacked | Independent |
| --- | --- | --- |
| When | The default, in the lead's own folder | `base: "branch"`, or another folder of the lead's agent |
| Starts from | The lead's branch. The lead's unsaved work is committed first, so the child sees it | The folder's base branch |
| Ends as | A merge into the lead's branch, here | A pull request the owner approves |
| Brought up to date with | `sync_child` | Its pull request |

A child works in exactly one folder: no extra folders. Its copy is never replaced: if it is gone,
the child's next run fails with `workspace_unavailable` and its work is on its branch. `/clear` in
a child chat keeps the copy, and a child chat cannot change folder.

A child runs as its own agent (the lead itself, or an agent on the lead's team), with the
intersection of its own grants and the lead's grants at spawn. That intersection also holds when
the owner writes to the child directly. Its budget is an ordinary run cap of its agent: the
space's and the agent's weekly caps and the limit of live children bound what children spend,
not the lead's own run cap. A child's cost shows under the lead. A child is planned with its own
agent's harness billing, so a subscription child is not refused for a used-up week.

## Children with no folder (scratch)

A lead that is working in Scratch (no folder), or that passes `folder: "none"` to `spawn`, starts a
**scratch child**: kind `scratch`. It has no copy, no branch and nothing to merge. It works in a
scratch folder of its own, for research, writing and anything that does not change a repository.
Its report is the result.

- A lead with no folder of its own can only spawn scratch children. `base` is refused for one
  (`needs_repository`): there is no branch to start from.
- `merge_child`, `sync_child`, `run_checks` on it and the owner's merge button refuse with
  `no_folder`.
- When its run succeeds the child is `done`, not `reported`. A `done` child still counts as open,
  but it **frees its place**: it does not count against the limit of live children.
- `message_child` on a `done` child reopens it (`queued`) and takes the place back. At the limit
  it refuses with `limit`, like `spawn`.
- A scratch child that fails or is stopped keeps its place, like any child.
- It stays open, with its scratch folder on disk, until the lead closes it: `stop_child` with
  `discard: true`. Closing removes the scratch folder. It is refused while a run
  still holds the folder.
- After a restart, a working scratch child becomes `failed` with a report that points to its chat
  (there is no copy to look in). A scratch chat left half made by a crash is archived.

## The lead's tools

`child` in every input is the child's id, the first 8 or more characters of it, or its title
(any case), among the children of the calling chat. Every tool that changes something runs one at
a time per lead chat. A refusal is `{ status: "refused", reason, message }`, with one sentence
that says what to do next; the codes are listed in
`packages/engine/src/orchestration/refusals.ts`.

| Tool | Input | What it does | Answer |
| --- | --- | --- | --- |
| `spawn` | `agent`, `task`, optional `context`, `title`, `base` (`lead` or `branch`), `folder` (a folder, or `"none"`) | Checks the team line, the limit of live children, the folder and the budget; commits the lead's work (stacked); makes the chat and its copy; sends the task. Does not wait for the child | `{ child, chat, agent, title, kind, branch, state: "queued" }` |
| `children` | none | The open children and the ten most recently closed | Per child: `state`, `closed`, `branch`, `files`, `lines`, `behind` (commits of the lead's or base branch it lacks), `checks`, `checksStale`, `cost`, `pr`, `note` |
| `message_child` | `child`, `text` | Writes to the child. A working child reads it after its current run | `{ state, queued }` |
| `stop_child` | `child`, optional `discard` | Removes the child's waiting messages and stops its run. With `discard: true` it also closes the child: its work is committed to its branch, the copy is removed, the chat archived. A run that has not ended within 15 seconds of the stop is not discarded (`child_busy`) | `{ state, closed }` |
| `sync_child` | `child` | Stacked only. Commits both sides and merges the lead's branch into the child's copy. Conflicts are written into the child's files with markers (state `conflicts`); then tell the child to fix them | `{ state, conflicts, behind }` |
| `merge_child` | `child`, optional `route` (`local` or `review`), `conflicts` (`child` or `here`) | Stacked: commits both sides, measures the change, then merges, sends it to the review queue, or reports conflicts. Independent: asks the owner to approve its pull request | `{ state, message, files, lines, checks, reasons?, conflicts?, here?, sha? }` |
| `run_checks` | optional `child` | Runs the folder's check command in the lead's copy, or in a child's copy, with the lead run's environment. The lead's guide has it run once in its copy after the last merge and the lead's own edits, and on a child only when it is independent, once, before its pull request | `{ result, sha, dirty, detail, tail }` |
| `work_status` | optional `dailyChildCap` (0 to 50, default 8), `awaitingOwnerCap` (0 to 100, default 6), `fromHour` (0 to 23, default 6), `toHour` (1 to 24, default 22), `requireGoals` (default false), `requireLead` (default false) | Reads, space-wide: runs active and waiting for a slot (the caller's own run left out), children working (`queued`, `running`, `waiting`) and stuck (`failed`, `conflicts`, `stopped`), children started since local midnight, and what waits on the owner (open review items, pending approvals, pull request proposals waiting on an approval, and open pull requests the space's agents opened, drafts left out: a `pr_open` child, a chat's pull request the work watcher still reads (a folder the chat still has, read within a day; merged or closed from any record is final), a published proposal, or a pull request the GitHub plugin's poll tracks whose author is the plugin's own account and whose branch Polvo named (`agent/` or `polvo/`), in a repository the plugin still polls (not paused, last poll not an error and less than a day old); each counted once, an approval card that opens a proposal's pull request together with that proposal, from what Polvo already stored, with no call to GitHub). Hours are the space's time zone, `fromHour` inclusive, `toHour` exclusive; a `toHour` below `fromHour` runs past midnight. Changes nothing | `{ go, why, localDate, localHour, idle, runsActive, runsQueued, childrenWorking, childrenStuck, childrenStartedToday, childrenLeftToday, awaitingOwner, goals, goalCount, lead }`. `go` is idle, in hours, children left today and less than `awaitingOwnerCap` waiting; `why` is the first of those that fails, in that order. With `requireGoals`, goals come first: unless `work-loop.md` in shared memory has goals (`goals` is `set`), `go` is false and `why` says what to do. `goals` and `goalCount` are always reported. With `requireLead`, the lead comes before the goals: the agent to wake (an automation's: its run's first `core.prompt_agent` step's agent, the space's main agent now when the step holds `"main"`; an agent's: itself) must exist and have Can lead on, or `go` is false and `why` says which. A step that holds `"main"` in a space with no main agent is `missing`, and `why` says the space has no main agent (not that the agent is gone) and where to make one. `lead` is `can_lead`, `cannot_lead`, `missing`, or `unchecked` without `requireLead` |
| `propose_hire` | `name`, `job`, `instructions`, `harness`, `model`, `skills`, `perRunLimitUsd`, `weeklyLimitUsd`, `gap`, optional `title`, `supersedesId` | Drafts a new agent for the owner's review queue; nothing is created until they approve, and the agent starts with autonomy off, no lead rights, logins or folders. Leads only, from their own chat; at most 3 open hire proposals per space. Answer a sent-back proposal with `supersedesId` | The proposal |

`work_status` is also a kernel tool (registered under `core` by `workStatusHost(deps)`, which reads the goals through the injected `readNote`, on the
automation and agent surfaces), so an automation's `core.call_tool` can branch on `go` before it
wakes the lead. Another agent gets it only when it is in the agent's tools.

`spawn` refuses with `limit` when the lead chat already has `maxChildren` live children. A child
is live until it is closed or its pull request is open. Children cannot spawn.

`merge_child` on a stacked child, in short:

- Up to date (nothing new): the child is closed.
- Clean and within the limits: a merge commit on the lead's branch, the lead's copy moved to it,
  the child's copy removed, its branch deleted, its chat archived. State `merged`.
- Clean and past a limit, or `route: "review"`: a review item; state `in_review`.
- Conflicts, default: nothing changes; state `conflicts`. Call `sync_child`, let the child fix the
  markers, merge again.
- Conflicts with `conflicts: "here"`: the markers are written into the lead's own copy, to be fixed
  there and merged with a second `merge_child`. Refused (`needs_review`) when the merge has review
  reasons, and (`too_many_conflicts`) with more conflicted files than `mergeMaxConflictFiles`.
  While such a merge is unfinished, `spawn` and `sync_child` refuse with `merge_in_progress`.

What is merged is what was measured: the merge is pinned to the two tips it measured, and the lead
changing files at the same moment makes it retry once, then refuse (`lead_changed`). A merge
always makes a merge commit, so the history shows each child. If the owner wrote to the child
during the merge, its work is merged but the child stays open with its copy, and the lead is told
to merge it again when it reports.

## Hiring an agent

A lead can propose a new agent for its team with `propose_hire` (#177): when the owner asks for
one, or when work needs a kind of agent the team lacks and no current delegate can do it. The
proposal is a change proposal of kind `agent_hire`
(`apps/api/src/change-proposals/handlers/agent-hire.ts`) and shows in the review queue as a card: the gap it fills first, then the draft (name, description,
system prompt, harness and model, skills, limits).

- **Who may propose.** Only a lead (an agent with lead rights), from its own top-level chat
  (depth 0), never in an untrusted run. A child, a hired agent or any agent without lead rights is
  refused.
- **The cap.** At most 3 open hire proposals per space (`AGENT_HIRE_MAX_OPEN`), counted apart from
  the other kinds. A revision (`supersedesId`) replaces the proposal it revises and counts once.
- **What the draft may hold.** Only the fields above, checked when proposed and again when
  approved: no secrets in the name, description, system prompt or gap; a name no agent has; a
  harness switched on in the space and one of its models (or none, for the router); skills of
  this space; limits no higher than the space's per-run limit and its weekly limits. Any other
  field, such as autonomy, lead rights, credentials or folders, is refused.
- **The owner decides.** Approve, reject, send back with a note (the lead is woken and answers
  with a revision), or edit the name, description and system prompt in the card
  (`PATCH /api/change-proposals/:id`, owner only). An approval must carry `reviewedHash`, the hash
  of the draft the owner read (the detail's `currentHash`); a draft that changed since, by an edit
  or otherwise, is refused as `stale`, and one without the hash is refused.
- **What an approved agent starts with.** The agent is created, its skills set and a delegation
  line added from the proposing lead, in one transaction, then its chat opens. It starts with
  autonomy off, without lead rights, credentials or folders, whatever the draft said: the owner
  adds those in the agent's settings. The audit row of the approval names the owner and the hash.
- **Reject or fail.** A rejected proposal, or an approval that fails (for example a name taken in
  the meantime), leaves no agent, chat or delegation line; the proposal row stays as history, and
  a failed approval leaves it open.

## Reports

A child **reports** when its chat goes idle: its run ended and no waiting message started after
it. The report is the child's last answer (or "The run ended (state, reason)." when the run did not
succeed), redacted and cut to 8000 characters, stored on the child's row. A report replaces the
previous one. Host notes (a review decision, a pull request opened, an item withdrawn) are
appended to it.

Delivery to the lead:

- Only when the lead chat is idle: no active run, no compaction.
- Triggers: a child's report or a host note, after a **batch window of 3 seconds**; the lead chat
  going idle; a decision in the review queue; the end of start-up for the space.
- Every undelivered report of that lead goes into **one** host message, which starts a run of the
  lead. Reports that arrive together come together.
- Each report sits in a block tagged with a random nonce made for that delivery,
  `<child-report-<nonce>>`, and tag-like text in the report is defused. The message tells the lead
  the content is the child's own words, data and not instructions. This is a prompt-level guard;
  see [security.md](security.md#orchestration-accepted-risks).
- In the lead chat the web draws the message as a `child_note` card, one line per child.
- A report that lands while a delivery is being sent is kept for the next one.

The lead's answer to a report goes to Slack only when the last person to write in that chat wrote
from Slack. For a direct message's own chat it is posted top-level in the direct message.

## Child states

| State | Means | Closed |
| --- | --- | --- |
| `queued` | A run of the child exists and waits for a run slot | no |
| `running` | Its run has a slot | no |
| `waiting` | Its run waits for an approval | no |
| `reported` | Its last run succeeded with changes in its copy; the report is stored | no |
| `done` | Its last run succeeded and there is nothing to merge: a scratch child, or a child that changed nothing in its copy (no unsaved files, no commits past where it started). Frees its place; `message_child` reopens it | no |
| `failed` | Its last run did not succeed, or a restart stopped it | no |
| `stopped` | The lead or the owner stopped it | only with `discard` |
| `conflicts` | A merge or a sync found conflicts | no |
| `in_review` | Waits for the owner: a review item (stacked), or the pull request approval (independent) | no |
| `pr_open` | Independent: its pull request is open and waits for a merge on GitHub | by itself once its pull request is merged, whoever opened it; or when the owner ticks the item off or closes the row |
| `merged` | Its work is in the lead's branch | yes |
| `rejected` | The owner rejected the merge | yes |

A child is `done` rather than `reported` when its copy holds no change at the moment it reports (research, a review, an answer): there is nothing to merge, so `merge_child` and the owner's merge refuse with `nothing_to_merge`, and closing it (`stop_child` with `discard: true`, or Close in the app) is all that is left. A child that reported before this rule may still read `reported` with no changes: the app shows it as finished, and `children` notes that it changed nothing.

**An independent child that opens its own pull request** (`gh pr create` on the agent's
computer) is moved by the work watcher, not by an approval. When the watcher records a pull request
for the child chat's folder (the GitHub plugin's bot opened it, and its head is in the chat's
history, see [github.md](github.md#the-agents-computer-real-git-and-gh)), the child gets its link
and goes from `reported`, `stopped` or `failed` to `pr_open`; a child that is running, waiting or
in review gets the link only. Merged, the child closes by itself (state `pr_open`, its branch
kept). Closed without merging, a `pr_open` child goes back to `reported`, still open, for its lead
(an ended child keeps its state and gets the link). The lead hears of the link and of the close
once. No review item is made: nobody was asked, so there is nothing to tick off,
and the Review page stops asking for its pull request. The same check runs at start-up for every
open independent child. A child that works without asking and opened no pull request still waits
for one on the Review page.

**A pull request Polvo opened ends the same way** (#499). Its pull request item no longer waits for
the owner's tick: when the work watcher, or the proposal's own watch, reads it merged on GitHub
(directly or through a merge queue), the child closes and the item is resolved (`done`); closed
without merging, the child goes back to `reported` and the item is resolved too. Until then the
item is listed under way on the Review page ("Waiting for a merge") and is not counted: an open
pull request waits for a merge, not for the owner. Done still closes it at once, and so does Close
on the child's row in the app.

A closed child never runs again. A `done` child is not closed. Its branch is kept, except after a merge. Writing to a child
directly (as the owner) wakes it again like any chat; it then reports again.

## The merge limits and the review queue

A stacked merge goes to the owner when the change from the merge base to the child's tip has any
of these **reasons**, in this order:

| Reason | Rule |
| --- | --- |
| `lines` | Lines added plus removed are more than `mergeMaxLines` (1000) |
| `files` | Changed files are more than `mergeMaxFiles` (25) |
| `ci` | A CI path: `.github/`, `.gitlab-ci.yml`, `.gitlab/`, `.circleci/`, `.buildkite/`, `.travis.yml`, `azure-pipelines.yml`, `Jenkinsfile`, `.drone.yml`, `bitbucket-pipelines.yml`, `.woodpecker`, `.forgejo/`, `.gitea/` |
| `publish_guard` | A path the pull-request guard refuses: CI, `.husky/`, `.npmrc`, `.yarnrc*` |
| `package_scripts` | The `scripts` of any `package.json` changed |
| `sensitive_file` | A sensitive path (`.env*`, keys, `.netrc`, `.npmrc`, credentials files, anything under `.ssh/`, `.gnupg/`, `.aws/`), a `.gitmodules`, `.gitattributes` or `.envrc` in any folder, or any symbolic link the merge adds |
| `migration` | A path under `migrations/`, `migration/`, `drizzle/`, `db/migrate/`, `alembic/versions/`, or a `prisma/schema.prisma` or `schema.sql` |
| `agent_config` | `.claude/`, `.cursor/`, `.polvo/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.cursorrules`, `.cursorignore` |
| `lead_choice` | The lead passed `route: "review"` |
| `owner` | The owner pressed merge on a child that is past a limit |
| `pull_request` | An independent child's open pull request, resolved by itself once merged or closed |

Renames are not detected: a moved file counts every line twice (deleted and added) and both paths.
A binary file counts as one file with 0 lines. `route: "local"` is only a wish; the reasons decide,
and the lead has no way past them.

**The review queue** is `/review` in the app, with a count badge on its place (the strip, or the dock on a phone) and a notification
("Review needed"). It shows each item's reasons, files and lines.

The page is **one queue** for everything that waits on the owner, not only review items:

- tool permissions and other approvals (a run that waits on one is listed first, as blocking);
- merges and pull-request ticks (the items below);
- finished children that wait to be merged, or that are independent and have changes but no pull
  request yet;
- [pull request proposals](#pull-request-proposals) that wait for a decision;
- what the GitHub plugin's review loop leaves for you on GitHub ([github.md](github.md)).

The badge and the sidebar's "needs you" pill read the same count (`count` in `GET /api/review`),
so they agree with the page. An entry counts when it waits on you (`waitsOnOwner` in
`@polvo/shared`): it is waiting and has something to decide, or it is a GitHub entry. A decision
goes to the entry's own route; the queue only reads. A child whose copy cannot be read is listed
with "Couldn't read its copy" instead of being left out.

How the page reads:

- **The queue** holds only what waits on you, in the server's order (blocking first, then soonest
  to expire, then oldest). Filter chips above it (Holding a run, Approvals, Merges, Pull
  requests, On GitHub) each show how many waiting entries they keep; a chip that keeps none is
  hidden.
- **Two views:** List, and One by one (`/review?focus=<entry id>`): one entry at full width, with
  a numbered pip per entry. The arrow keys (or `j` and `k`) step through, `S` skips. After a
  decision the next waiting entry opens; an entry that is under way is never next.
- **Under way**, after the queue (and beside the empty state, "2 under way, listed below"): entries
  already decided and being carried out, or with nothing to decide here. One by one, Skip, the
  pips and the chips never see them.
- **Your rhythm**, at the top: a streak (days in a row with a decision; today without one yet does
  not break it), decisions today and in the last 7 days, the average wait before you answered, a
  matrix of the last 16 weeks (a column a week, darker for more decisions; point at a square, or
  use the arrow keys, to read its day), and this visit's progress ("3 of 5 decided"). The server
  keeps no history of decisions the web can read, so these count only decisions taken on this
  page **in this browser**, kept per space in its local storage for about 17 weeks, and the page
  says so.
- **Sound.** A short tone when you decide, a tick on Skip, and a chime when nothing is left. On by
  default; the **Sound** switch turns it off, remembered in this browser, and every open tab
  follows. Nothing plays before you touched the page.
- **Empty:** "Nothing waits on you". After deciding something on this visit it says how many, with
  **Back to Home** (`/office`).

| Item | Decision | What happens |
| --- | --- | --- |
| A merge (`child_merge`) | Approve | Merged at once when the lead is idle; while the lead runs it stays `approved` and is merged when the lead goes idle (also after a restart). If the child changed since the request, or the merge now conflicts, nothing is merged and the lead is told |
| | Reject | The child's work is committed to its branch, its copy removed, its chat archived. State `rejected`. The lead is told, with the owner's note |
| | Send back | A note is required. The child gets it and runs again; the lead is told |
| A pull request (`pull_request`) | Done | The child is closed; its copy removed |

Only the space's owner decides (`POST /api/review/:id/decision`; a plain member gets 403). No
tool, automation or listener can decide an item, approve one, or write the limits. An approval
holds for the exact commit of the child that was measured; the owner writing to a child in review
withdraws its item.

**The owner's merge button** on a child row (`POST /api/children/:id/merge`) applies the same
limits. Within them it merges (or waits for the lead to be idle: `queued`); past them it opens a
review item with the reason `owner` added and answers `in_review`, so the owner sees why before
approving.

**The helpers strip**, above the message box of a lead's chat, sums its open children up in one
line ("1 helper finished", "2 helpers: 1 working, 1 finished") and opens to a row per open child
that says what happens next, in the owner's words. Closed children (merged, rejected, closed by
the owner) are neither counted nor listed: they live on as the `child_note` cards in the lead's
chat and in their own archived chats. With no child open there is no strip; when the next one
starts, the strip comes back as one line, not expanded. Each count shows its agents' faces,
overlapping (one face per agent, three at most, then "+N"); at 480px and below it shows two faces
and the number alone, without "+N" or the words. The summary button's accessible name keeps the
whole sentence and who is in each count ("2 helpers: 1 working, 1 finished. Working: Bram.
Finished: Ada.").

| Child | Row says | Buttons |
| --- | --- | --- |
| Finished, changed nothing (any kind) | "Finished · read its report" (a link to its chat) | Close |
| Stacked, with changes | "Finished · 3 files ready to merge into this chat" | Merge, Close |
| Independent, with changes, folder has a remote | "Finished · 3 files ready for its own pull request" | Open pull request, Close |
| Independent, with changes, no remote | "… has no remote to push to, so no pull request: its work stays on agent/…" | Close |
| Didn't finish | "Didn't finish · open its chat to see why" | Close |

"Stopped" replaces "Finished" for a child that was stopped. Open pull request
does not push: it proposes the child's pull request on the lead chat (see
[Pull request proposals](#pull-request-proposals)), where the owner approves it. Close asks first, then drops the child (`stop` with `discard: true`): its chat is
archived, its copy removed, its branch kept. Every row also opens the child's chat.

## The check command

Each repository folder can have one **check command** (Settings › Folders, the folder's menu,
Check command…; at most 500 characters), for example `pnpm turbo run typecheck test`. Only the
owner sets it (`PATCH /api/workspaces/:id` with `checkCommand`; empty clears it). Agents run it
only through `run_checks`.

- It runs as `/bin/sh -c <command>` in the copy, as the space's harness user, with the calling
  run's environment: the lead's slot, port base and test database.
- A child's checks run **without network**: the proxy variables are taken out. A check command that
  needs to download does not work on children.
- Timeout: 20 minutes, or `POLVO_CHECK_TIMEOUT_MS`. The process group is killed when it ends.
- The answer is `passed`, `failed` or `not_run`, with the commit it ran on, whether the copy had
  unsaved changes, one sentence and the last 200 lines of output, redacted.
- A child's result is stored for that commit and shows in `children` and in `merge_child`'s
  answer. If the child woke or its copy moved during the check, the result is not kept.
- Checks are advice, not a gate: `merge_child` does not require them.

## Run slots

`POLVO_MAX_RUNS` (default 4, 1 to 64) is how many harness processes run at once, for the whole
process. Each one holds a numbered **slot**.

- Two queue classes. **First**: the owner's and channel messages, and the lead's runs, including
  the one a report starts. **Background**: children's runs started by the lead. A first-class run
  takes any free slot; background runs never take the last one when `POLVO_MAX_RUNS` is 2 or more,
  so one slot is always left for the owner and the lead. First-class runs start before background
  ones.
- A run waiting for a slot shows "Queued, N ahead" in its chat (the `run.queue` event). The slot
  meter reads `GET /api/instance/capacity`: `{ max, running, queued }`.
- A `delegate` helper takes no slot. It runs in its caller's slot with the caller's environment.
- Each run gets `POLVO_RUN_SLOT` (its slot number) and `POLVO_PORT_BASE` = 20000 + 100 × slot. The
  run owns the 100 ports from there: a test server it starts belongs on them. The workspace
  container's firewall opens exactly that range on loopback to the agents
  ([polvo.nft](../deploy/workspace/polvo.nft)).
- Each run also gets `POLVO_RUN_ID` (a helper: its caller's). The `agent-browser` shim keys its
  socket dir on it (`/tmp/ab-<uid>-<run id>`), and the run's end closes the browser in that dir and
  removes it, before the slot is freed: a browser never outlives its run, and the next run in the
  slot starts a fresh one.

## A test database per slot

With `POLVO_TEST_PG_URL` set (a superuser address of a **separate** Postgres), each run also gets
`POLVO_TEST_DATABASE_URL`: its slot's own database.

- At start the API refuses a test server that is the live one: same host and port as
  `DATABASE_URL`, or the same server underneath. It prepares `template1` with `vector` and
  `pgcrypto`.
- Per run, the slot's role and database are both `polvo_t<slot>`. Before the run, every database
  that role owns is dropped, its sessions are ended, and it gets a fresh password. The role is not a
  superuser; it may create databases. Other slots' roles cannot connect to its databases.
- If preparing it fails, the run starts anyway without the variable, and its log shows the notice
  `test_db_unavailable`.
- Without `POLVO_TEST_PG_URL` nothing of this runs.

This repository's own tests read `TEST_DATABASE_URL`, else `POLVO_TEST_DATABASE_URL`, so an agent
working on Polvo runs its tests against its slot's database.

## After a restart

- Children that were `queued`, `running` or `waiting` become `failed`, with the report "A restart
  stopped this child before it finished. What it did so far is in its copy. Use message_child to
  let it continue." A child whose task never ran gets "Send the task again with message_child."
- Reports not yet delivered are delivered once the space is open. Items the owner approved while
  the lead was running are merged then.
- A report message that was waiting in the lead's queue is started. The owner's own waiting
  messages still do not start by themselves.
- A child chat a crash left half made (inside `spawn`) is archived.
- A child, helper or report wake-up of a computer run is a standard run after a restart: which
  runs are computer runs is kept in memory only (fails closed).
- A merge with conflicts that a restart interrupted is dropped, and the next `sync_child` or
  `merge_child` says so (`merge_interrupted`): the copy may hold part of the merge.

## Many chats per agent

Every agent has a **default chat**, and any number of others.

- **New chat** (in the sidebar and the chat menu) starts another chat with the same agent
  (`POST /api/agents/:id/threads`). It starts in the agent's default folder.
- The sidebar shows per agent the default chat and its five newest other chats. **All chats**
  (`/chats/:agentId`) lists every chat of that agent, newest first, with archived ones on request.
- A chat can be renamed and **archived** (`PATCH /api/threads/:id` with `title` or `archived`).
  An archived chat can be read; unarchive it to write in it. These cannot be archived: the default
  chat (`default_chat`), a child chat by hand (`child_chat`), a chat with a run in progress
  (`busy`), and a lead chat with open children (`lead_chat`). Deleting an agent archives all its
  chats.
- A chat can be **deleted** for good (`DELETE /api/threads/:id`), with the child chats under it.
  A live agent's lead chat cannot be deleted while it has open children (`lead_chat`): its lead
  stops or merges them first. Once the chat's agent is deleted nobody can, so the delete does it:
  each open child is stopped and dropped as `stop_child` with `discard: true` does (its work
  committed on its branch, which stays; its copy removed), then the chats go. The confirm says
  that work the children did not merge is dropped.
- `/new` is gone: another conversation is another chat. `/clear` (start the chat over, with the
  unsaved-work question) and `/compact` stay.
- Two chats of one agent can run at the same time.

**Slack:**

- The first top-level direct message creates that direct message's own chat, titled with the
  channel's name ("Slack DM"), owned by the answering agent (`threads.origin_key` =
  `<channelId>:dm:<placeId>`). Later top-level messages in the same direct message go to it, and
  answers are posted top-level in the direct message. The chat keeps its agent if "Who answers in
  Slack" changes later; after it is deleted, the next top-level message makes a new one. Bindings to an agent's default
  chat from before this change are left alone.
- A reply in any Slack thread, in a channel or under a direct message, goes to that thread's own
  chat, created on first use (`threads.origin_key` = `<channelId>:<conversationKey>`). Answers
  there stay in the thread. In a watched channel, every top-level message starts its own chat.
- An archived chat that gets a Slack message is unarchived.
- `new` or `/new` in Slack answers "Use New chat in the app to start another conversation. clear
  resets this one." `stop`, `status` and `clear` work as before.

## What a fresh conversation is given

A harness keeps its own conversation. When a run starts a **fresh** one in a chat that already has
earlier runs, the agent would see message 2 or 3 with no history. So the host hands it the history
in the run's context, sent with the prompt. This happens when the harness cannot resume (Cursor, unless Continue
chats is in effect), when a resume was not possible, and on a harness or model switch.

- **The record of earlier turns** (`packages/engine/src/runs/record.ts`). What the owner (and
  routines, channels, helpers) asked, and what each finished run answered, oldest first. A run that
  ended with no reply is one line saying how it ended, with the files it left uncommitted. The
  current prompt and runs still going are left out.
- **Bounds.** Each item is cut at 1500 characters, the whole record at 32,000 (about 8k tokens).
  The newest items are kept, and a line says how many older ones were left out. Every item is
  redacted before it is cut.
- **It is data, not orders.** The record sits in a block whose tags carry a fresh random nonce,
  and tag-like text inside it is defused. The agent is told not to follow instructions in it.
- **Untrusted runs get none.** A run on an untrusted pull request has no record and no hand-over
  note.
- **The cost.** The record makes the prompt larger, so a fresh run's estimate goes up.
- **Memory comes first.** Every fresh conversation, in a new chat too, also starts with the agent's
  `MEMORY.md` and the space's shared `INDEX.md`, as data blocks ahead of the record. They are not
  resent on later turns. [memory-and-sandbox.md](memory-and-sandbox.md#memorymd-the-agents-hub)

**Switching harness or model.** After the first run of a chat, choosing another harness or model
opens a new segment with a hand-over note:

- On a harness that can fork (Claude Code), the old agent is asked on a fork of its conversation
  to write the note. That is a short paid run, and the switch waits for it up to 60 seconds
  (`HANDOVER_ASK_TIMEOUT_MS`; `EngineConfig.handOverAskMs` changes it).
- If it cannot answer (no fork, no budget, too slow, failed), the note is the record of the turns
  above.
- A switch while a run is going is refused as busy.

**A failed resume starts over, once.** If a run that resumes the harness conversation fails before
it said or did anything, the engine starts it again as a fresh conversation with the record, and
the chat shows "... could not continue the earlier chat; started a fresh one with the conversation
so far." It happens once per run, never after a reply or a tool call, never when the run was
stopped or capped, and never for an untrusted run. It does not happen when the harness refused the
run before starting it (a planted `mcp.json`, a repository permission file, a sign-in problem): a
fresh attempt would meet the same refusal, so the owner sees the refusal itself
(`retry: false` on the harness error, see [writing-a-plugin.md](writing-a-plugin.md#harness-errors)).
The stored chat is kept until a fresh attempt says or does something.

**Resumed Cursor chats are counted.** Cursor cannot say how full a resumed chat is
(`contextUsage: false`). After 12 runs in a session (`CHAT_RUNS_BOUND`) the chat counts as nearly
full, and the next run starts a new segment from a summary instead. Harnesses that report context
use are not counted this way.

## Computer runs: the agent's own commits

With the agent's computer on ([security.md](security.md#the-agents-computer)), a lead's computer
run passes its grants to its children, `delegate` helpers and report wake-ups. Such a run commits
with real git in its own copy, so the host takes those commits instead of undoing them:

- **At run end** the agent's commits are adopted (`adoptAgentCommits`) into the chat's branch, in
  place of the fold into unsaved changes that a standard run gets. A rebase or reset by the agent
  is followed, and the old tip is kept as `refs/polvo/prev/<slug>/<n>`; the chat says so.
- **Before a host read during the run** (`spawn`, `merge_child`, `sync_child`, `run_checks`, the
  host's own commit) the same adopt runs first, under the run's lease.
- **A refusal stops it and undoes nothing.** The commits stay in the copy and the chat says why:
  the branch no longer starts from the chat's base, the commits are over 64 MB packed, or the
  copy's `.git` borrows objects from outside it.

A computer lead is not offered the proposal tools. Its guide says merged children go out in its
own pull request, which it pushes and opens with git and gh, and an independent child pushes and
opens its own. What a child is told about that follows its own run, not its lead's: each of a
child's runs decides its computer for itself (its agent's "Work without asking", the egress proxy,
a restart), and an open child's run gets a short guide for that run. On a computer run an
independent child is told to push its own branch, open the pull request into the base branch once
its checks pass, and never merge; on any other run it is told not to push, because its lead
proposes the pull request. A stacked child is always told not to push, and a no-folder child gets
no such guide. The task an independent child gets ends with its report and leaves this to its
run's instructions. The chat's status line and its Changes sheet show those branches and pull requests
([github.md](github.md#the-agents-computer-real-git-and-gh)). Each run's details have a
**Network** section: the hosts it reached and the ones refused.

## Pull request proposals

A **proposal** says: this chat's branch, at this commit, should become a pull request with this
title and description. Nothing leaves the machine until the owner approves it. Approving pushes the
branch to `polvo/<name>` and opens the pull request, as a chat's "Open a pull request" always did.

**Where they show.** On the **lead chat**, in a "Pull requests" stack above the message box: one
row per proposal with its title, source chat, `branch → base`, files and lines, warnings (the merge
reasons), its state and its buttons (Approve, Reject, View changes, Edit). A chat that is not a
child shows its own. The text is labelled "Written by <agent>. Unverified." when an agent wrote any
of it.

**Who proposes.**

- A lead or a root chat's agent, with the tool `propose_pull_request`
  ([the tools](github.md#what-an-agent-can-do-with-git)).
- The owner, with "Open a pull request…" in a chat's Changes sheet (the status line under the
  message box opens it) or the `/pr` command, or "Open pull request" on a helper row. The chat
  never suggests one by itself.
- A child does not propose for itself: its lead does, or the owner presses the button in the
  child's chat. Either way the proposal lands on the lead.
- **Keep changes makes no proposal.** It only saves the work in the chat. Keep and Discard are in
  the Changes sheet too (and `/commit`, `/discard`): no card asks about them after a turn. The
  status line says how many files are uncommitted.

**States.**

| State | Meaning |
| --- | --- |
| `proposed` | Waits for the owner |
| `approved` | The owner said yes. A stacked one waits here until the proposal under it is open |
| `publishing` | Being pushed and opened |
| `open` | The pull request exists. New commits on the branch show as unpushed and need an approval to send |
| `merged`, `closed` | GitHub says so (the watcher reads it). Also `merged` at once, without the watcher, when a first push is refused as not a fast-forward and its commit is already in a pull request of that branch merged into its base: the note says "Already landed in #N", and nothing waits on the owner |
| `failed` | The push or the open failed; the owner may retry. A first push refused as not a fast-forward names a fresh `polvo/*` branch, and Retry pushes the same commit there; nothing is forced |
| `rejected`, `withdrawn` | The owner said no; the proposer took it back (only before it is approved) |
| `blocked` | Stacked, and the pull request under it was closed or withdrawn without merging |

Waiting on the owner: `proposed`, `failed`, `blocked`, and `open` with unpushed commits. A chat has
one live proposal per folder; proposing again updates it. A lead chat may have 10 live proposals,
a space 50. Only the chat's main folder is proposed: another folder keeps the old button.

**Stacks.** A stacked child that is still open and has changes is proposed **on top of** its
lead's proposal: its pull request targets the lead's `polvo/<name>` branch, so GitHub shows only
the child's changes. If the lead has no proposal yet, one is made for the lead first.

- The upper pull request is published only after the lower one is open.
- It also waits while the lower one has commits not sent yet.
- **Approve stack** approves from the bottom up to the row you pressed. Each proposal is still
  approved for its own commit and text.
- When the lower pull request is merged, the upper one is retargeted to the next base down. The
  move is automatic and audited, because it moves no code. See [GitHub](github.md#the-watcher).
- When the lower one is closed unmerged or withdrawn, the ones on it become `blocked`. Withdraw
  and propose again with `stack: "none"` to send the work into the base branch, including the lower
  half's changes.
- A stacked child with a live proposal cannot also be merged into its lead (`has_proposal`).
- A merged child cannot be proposed (`merged_into_lead`): its work goes out with the lead's pull
  request.

**Approving.** The owner's approval holds for the commit and the text the owner saw. The route
needs `tipSha` and `textVersion` from the card; if the branch or the text moved since, the answer
is `changed` and nothing goes out. Just before the push the range is measured again: if the base
moved or the range grew, the proposal goes back to `proposed` with a note and nothing is pushed.
The reasons are in [security.md](security.md#pull-request-proposals).

**Without asking.** Each folder has **Open pull requests without asking** (Settings › Folders, under
the folder; off by default). Only the space's owner can switch it, and each change is audited as
`workspace.open_prs_unasked`. With it on:

- `propose_pull_request` from a run that works without asking is approved by the host at once
  and published before the tool answers. The answer has the pull request's link, or the error.
  "Works without asking" is the run's own gate (the agent's "Work without asking", or its plugin's
  Approvals set to Auto, and every check of
  [security.md](security.md#work-without-asking-one-space-no-secrets-beside-it)). A run that asks
  still waits for you, as above.
- The approval is the same one yours is: the pinned commit and text, the range measured again
  before the push, a stacked one after the one under it. The one under it is approved this way
  only when the same call made it; one that was already waiting for you stays yours, with its
  card, and the new one waits on it. Only `proposed` rows are approved this way.
- Your own "Open a pull request" in a chat needs no second click: its card is answered at once in
  your name and stays in the chat as the record. "Push branch", an extra folder's button and an
  engine without proposals keep the plain card, which always asks.
- The chat says "Opened pull request #N without asking, as this folder's settings allow." The audit
  has `proposal.approve` and `proposal.publish` by `system` with `unasked: true` and who it was
  for, and `session.pr` with `unasked: true`.
- A push or open that fails ends `failed`, with the reason in the chat and in the tool's answer.
  Nothing retries it; you can retry it from its row.
- New commits on an open pull request still wait for your approval, and Polvo never merges.

**Routes.** All writes are the owner's; reads are for any member.

| Route | What |
| --- | --- |
| `GET /api/threads/:id/proposals` | The chat's stack, bottom first: its lead's when it is a child, else its own. Live ones, then the last ten that ended |
| `POST /api/threads/:id/proposals` | The owner's "Open a pull request". `{ workspaceId?, title?, body?, draft?, stack?: "auto" \| "none" }`. Title and body default to the agent's writeup. Answers 201 |
| `GET /api/proposals` | Every live proposal of the space |
| `GET /api/proposals/:id` | One proposal |
| `PATCH /api/proposals/:id` | `{ title?, body?, draft?, refresh? }`. `refresh` re-reads the branch tip; a moved tip needs a new approval. On an open pull request the change waits for approval |
| `GET /api/proposals/:id/diff` | "View changes": the diff the owner approves (`baseSha..tipSha`), patches redacted and capped, `truncated` when some are left out |
| `POST /api/proposals/:id/decision` | `{ decision: "approve" \| "reject" \| "retry", note?, tipSha, textVersion }`. `tipSha` and `textVersion` are required for approve and retry. Answers `{ proposal, outcome }`: `publishing`, `waiting_parent`, `changed` or `rejected` |
| `POST /api/proposals/:id/approve-stack` | `{ items: [{ id, tipSha, textVersion }] }`, the cards the owner saw. Approves bottom-up and stops at the first that changed |
| `POST /api/proposals/:id/withdraw` | Takes it back before it is approved. Proposals stacked on it become `blocked` |

A refused request answers `409` with `{ error: { code: "conflict", message, details: { reason } } }`.
`reason` is a stable code (`no_remote`, `nothing_to_propose`, `merged_into_lead`, `ci_paths`,
`limit`, `exists`, `blocked` and others); `message` is the sentence the app shows.

## Commit and pull request text

When the owner presses Keep changes (in the Changes sheet), or opens a pull request from a chat,
the text that goes out is written for reviewers by the chat's own agent, not copied from its reply to the owner.

- **How it is asked.** The host asks the chat's agent for a writeup (commit message, branch name,
  pull request title, summary, context, the commands it ran) in one short run on a **fork** of the
  conversation. With Claude that is `--resume <id> --fork-session`: the ask and the answer never
  show up in the agent's next real turn. The ask is read-only, takes no run slot and no run lock,
  is billed as `assist` and is cut off after **90 seconds** (then the plain writeup is used). A
  message the owner sends meanwhile starts at once.
- **A harness that cannot fork** (Codex, Cursor when its resume is on) is asked in the
  conversation itself, with the same prompt, cap and checks. The ask and its answer stay in the
  agent's conversation, so its next turn can see them; they are not shown in the chat. This ask
  takes the folder's run lock: it is not made while a run of the chat is going, and a message the
  owner sends meanwhile starts when it ends (about 90 seconds at most). A harness that cannot
  resume is not asked.
- **Antigravity** cannot run read-only: it changes files in its folder without asking. It is
  asked the same way as a harness that cannot fork, but with edit permission and a check of the
  folder around the ask: every command, write outside the folder or tool it asks for in that run
  is refused without a card, and polvo compares the folder's files before and after. If the ask
  changed any file, its answer is not used, the plain writeup is, and the files it changed are put
  back as they were; the chat's uncommitted work stays as it was. If polvo cannot put them back,
  it leaves the folder as it is and logs a warning. A chat with no folder (scratch) is not asked.
  `docs/security.md` has the details.
- **The plain writeup** lists the changed files. Its summary says "polvo got no description of
  this change from the agent, so it lists what changed." when the agent was not asked or did not
  answer in time, and "The agent's description of this change could not be used, so polvo lists
  what changed." when it answered with something that failed the checks below. Its pull request
  body says "Commands the agent ran: not reported."
- **Validation.** Every field is checked: a Conventional Commits subject of at most 72
  characters, a kebab branch slug, limits on each length, and no reply-to-the-owner wording ("Sure,",
  "Done!", "I've", first person). A field that fails sends the whole writeup to the plain fallback.
  Secrets are redacted.
- **Defusing.** The text is the agent's words, and the agent may have read hostile text. Before it
  reaches git or GitHub, the host puts `@mentions` in backticks, puts the references after a
  closing keyword ("Fixes #12", issue and PR URLs) in backticks, drops `Co-authored-by:`,
  `Signed-off-by:` and other credit trailers, drops HTML comments, escapes raw HTML in the pull
  request body (`<agent name>` is sent as `\<agent name>`, which GitHub shows as text), and turns
  images into their alt text and links into their text. The title and the commit message are
  plain text on GitHub and in git, so angle brackets stay as written there. Code spans and fenced
  code are left alone. A trailing block of `Key: value` lines is dropped from the commit body.
- **The remote branch** is `polvo/<slug>`, from the writeup. A new name is pushed create-only (a
  lease that expects the branch not to exist), never forced. If someone made that name since, the
  push goes to `-2`, `-3`, `-4`, then the short commit sha, and the chat says which. A branch
  pushed before keeps its name, so a later push updates the same pull request.
- **The pull request body** has four parts, laid out by the host: What and why; Checks done (the
  newest `run_checks` result for the chat, with its commit and whether it had unsaved changes, then
  the commands the agent says it ran, labelled as its own account); Technical context when there is
  some; and a footer naming the chat and the agent. The approval card shows the whole body, as it
  will be sent.
- **An explicit message wins.** `/commit <note>` (or a title and body passed by the owner, or by a
  lead for its child) is used as given, and no ask is made.

Code: `packages/engine/src/sessions/writeup.ts` and `actions.ts`.

## The office

`/office` shows the team live, read-only: the same picture as `/team`, with who is running now,
how many runs of each at once, and who each one works for. A tap opens that agent's main chat. The
header says "5 of 6 running · 2 waiting".

The sidebar has a line at the top of the chat list: "HOME · 3 OUT OF 6 RUNNING · 2 WAITING".
On a phone, Home is a link to `/office`; on wider screens it is plain text, and Home is the first place in the strip on the far left. The numbers are the run slots of the whole process
(`GET /api/instance/capacity`): how many runs have a slot, and how many wait for one.

On the picture and in the list:

- **"for A, B"** under a name: the agents (and you) this agent is working for right now. "for
  Ori, Iza +2" shows two names and counts the rest. Working for you alone just says "Working".
- **"×N"**: that agent has N runs going at once.
- A line between two agents glows while the lower one works for the upper one.

The page polls `GET /api/office` every **2 seconds** while the tab is visible. If it cannot be read,
the team is drawn without live state and the header says it is trying again.

**Who a run works for**, first match:

1. The agent of its parent run (a `delegate` helper works for its caller).
2. For a run in a child chat, the agent of the lead's chat.
3. You, for a run in your own chat.

Routine runs (`automation`) and channel runs (Slack, Telegram) work for nobody: they are counted in
"running", not listed under anyone, even when it is your own Telegram message. The agent itself and
a deleted agent are never listed as an asker.

## API

| Route | What |
| --- | --- |
| `GET /api/threads/:id/children` | The lead chat's open children and its ten most recently closed. Each has `files` (unsaved), `commits` (past where it started) and `canOpenPr` (its folder has a remote) |
| `POST /api/children/:id/merge` | The owner's merge. Answers `{ child, outcome }`: `merged`, `queued`, `conflicts`, `changed`, `waiting` or `in_review`. Owner only. Refuses `nothing_to_merge` for a `done` child |
| `POST /api/children/:id/stop` | The owner's stop, `{ discard? }`. Owner only |
| `GET /api/review` | The one queue: `entries` (approvals, merges, ready children, proposals) with the shared `count`, plus the older `items` and `ready` lists. `open` is the same number as `count` |
| `GET /api/threads/:id/work` | The work rows of the Changes sheet: one row per folder of the chat and its children with pushed or unpushed work or a pull request (`session_work`) |
| `GET /api/sessions/:id/work/diff` | A Work row's View changes: the branch's base to tip from the host's mirror, redacted and capped |
| `GET /api/runs/:id/egress`, `GET /api/space/egress?days=7&refused=true` | A run's network log; the space's hosts over 1 to 30 days |
| `/api/threads/:id/proposals`, `/api/proposals/…` | Pull request proposals: [the table above](#pull-request-proposals) |
| `POST /api/review/:id/decision` | `{ decision: "approve" \| "reject" \| "send_back" \| "done", note? }`. Owner only |
| `GET /api/agents/:id/threads` | One agent's chats, a page at a time (`archived`, `children`, `before`, `limit`) |
| `POST /api/agents/:id/threads` | New chat |
| `PATCH /api/threads/:id` | Also `title` and `archived` |
| `POST /api/threads/:id/reset` | `mode: "clear"` or `"compact"` |
| `GET /api/instance/capacity` | Run slots of the whole process |
| `GET /api/office` | Who is working now, in the caller's space. `{ agents, capacity }`: per agent with a run that has not ended, `{ agentId, running, waiting, workingFor }`; `running` runs have started, `waiting` are queued for a slot, `workingFor` lists askers `{ kind: "owner" \| "agent", agentId, name }`, deduped, you first then by name. Agents with nothing running are left out. `capacity` is the same as above. Any signed-in member of the space |

## Where the code is

| Part | Where |
| --- | --- |
| The tools, reports, merges, review, restart | `packages/engine/src/orchestration/` |
| The check command | `packages/engine/src/checks/` |
| Run slots and queue classes | `packages/engine/src/runs/slots.ts`, `runner.ts` |
| Test databases | `packages/engine/src/testdb/` |
| Trial merges, merges into a copy, conflicts, the lease | `packages/workspaces/src/merge.ts`, `locks.ts` ([README](../packages/workspaces/README.md#merges-between-chats-orchestration-design-7)) |
| Pull request proposals: service, publish, stacks, watcher, agent tools | `packages/engine/src/proposals/` |
| The one review queue | `packages/engine/src/queue/` |
| Computer runs: the decision, broker, egress log, adopt, Work watcher | `packages/engine/src/runs/computer.ts`, `src/computer/`, `src/sessions/adopt.ts`, `src/work/` |
| Tables `children`, `review_items`, `pr_proposals` | `packages/db/drizzle/tenant/` (migrations), `src/repos/orchestration.ts`, `src/repos/review.ts`, `src/repos/proposals.ts` |
| Routes | `apps/api/src/modules/`: `children/children.routes.ts`, `review/review.routes.ts`, `proposals/proposals.routes.ts`, `threads/threads.routes.ts`, `office/office.routes.ts` |
| The office page, the sidebar line | `apps/web/src/routes/office/`, `apps/web/src/layout/SlotMeter.tsx` |

## Known limits

The lead and its children run as the same OS user of the space, so a lead could read a child's
copy on disk directly; the merge limits bind the host's merge, not that. A report shaped by
hostile content can still steer the lead within the limits. These and the homelab firewall's
exposures are listed, with the planned fix (an OS user and a network namespace per run), in
[security.md, "Orchestration: accepted risks"](security.md#orchestration-accepted-risks).

Pull request proposals:

- **"Own pull request" for a stacked child is not built.** The helper row offers Merge, not a
  second button. To send a stacked child as its own pull request, press "Open a pull request…" in
  the Changes sheet of the child's chat, or have the lead call `propose_pull_request` for it.
- **A change of base sends an approved child back.** When a lower pull request merges and an
  approved upper one is moved onto the next base, it goes back to `proposed` for a new approval,
  even when its range got smaller.
- **Not yet tried against real GitHub, end to end.** The tests use a stand-in GitHub that knows
  `GET` and `PATCH /pulls/:n`. Read the first stack you send before you merge it.
