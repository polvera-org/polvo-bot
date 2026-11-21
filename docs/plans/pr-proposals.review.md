# Review: pr-proposals (Nebula)

Branch `feat/pr-proposals`, diff `dev...feat/pr-proposals` (docs/plans skipped). Read against
`docs/plans/pr-proposals.design.md` sections 2, 3 and 5, and the owner's decided rules.

## Verdict: FAIL

One blocker: the owner's approval is not bound to what the owner saw. The server approves whatever
commit and text the row holds when the click arrives, and an agent can change both at any time.
Two majors: commits the lead has not had approved can go out through a stacked child, and v1 has
no "View changes" diff. Everything else is minor. Most of the design holds: credentials stay inside
`withGitAuth`, remote names are always made by the server, retargets are audited, and the queue,
badge and pill share one count.

Not run here, as instructed: build, typecheck, lint, tests, live check. Their results come
separately. Everything below comes from reading the code.

## Findings

### B1 (blocker, security). An approval is not pinned to the commit or text the owner reviewed

- `packages/shared/src/proposals.ts:177-180`: `proposalDecisionInput` is `{ decision, note }`. It
  carries no `tipSha`.
- `apps/api/src/routes/proposals.ts:111-115` and `:127-129` (approve-stack) pass no expected
  commit.
- `packages/engine/src/proposals/service.ts:1030-1075`: `decide` calls `decideLocked` with no
  `expectTip`. `approveLocked` (`:955`, `:986`) only checks that the branch is still at the
  **row's current** `tipSha`. Only the legacy card path (`approveFromCard`, `:1116`) passes
  `expectTip`, and it checks the commit only, not the title or body.
- Web: `apps/web/src/routes/chat/ProposalStack.tsx:424-426` sends `{ id, decision }`.

Failure scenario: the owner opens the stack and reads proposal P at commit A, title T. A
prompt-injected lead calls `update_pull_request { refresh: true }` (or a new title or body). The
row is re-pinned to commit B (still `proposed`, or still `open` with `unpushed`), or its text
becomes T2. The owner clicks Approve on the stale card. `pinState` sees branch == B == row tip,
so it reports "pinned" and B is pushed with T2.

The same holds for:
- "Approve stack" (`approveStack`, `:1080`): every lower row is approved at whatever tip it has
  now.
- The approved update of an open PR: `sendText` PATCHes title and body the owner may never have
  seen.
- The legacy card: its Title and Description were fixed when the card was made, but the row's
  current text is what gets sent.

This breaks the owner's rule "each pinned to its commit": the gate checks that the row did not
move during the click, not that it is what the owner looked at.

Fix:
1. Make `expectTip` (and a text fingerprint, e.g. `updatedAt` or a hash of title, body and draft)
   required for `approve` and `retry` in `proposalDecisionInput`. Pass it through the route to
   `decideLocked`, which already answers `changed` on a mismatch. Extend that check to the text.
2. `approve-stack` takes `[{ id, tipSha, version }]` for the chain the UI showed. It stops with
   `changed` on the first mismatch.
3. `approveFromCard` also compares title and body with `b.title` / `b.body`.
4. Add tests: "agent refresh between view and approve → `changed`, nothing pushed", the same for
   text, and the same for approve-stack.

### M1 (major, security). A stacked child pushes the lead's unapproved commits, and its card does not count them

`packages/engine/src/proposals/stack.ts:47` and `:58`: `guardBase = parent.tipSha`. For an `open`
lower proposal whose lead has new commits waiting for approval (`tipSha` L2 ≠ `pushedSha` L1), that
is L2, a commit that is not on the remote.

Failure scenario:
1. The lead's PR is open at L1.
2. The lead commits and calls `update_pull_request refresh` (row tip L2, waiting for the owner).
3. The lead spawns a stacked child from L2.
4. The lead proposes the child: `measure` diffs from merge-base(L2, child) = L2, so the card
   shows only the child's files and lines.
5. The parent is `open`, so `parentReady` is true. The owner approves the child, and
   `agent/<child>` (holding L1..L2) is pushed to `polvo/<child>`. The PR base `polvo/<lead>` is
   at L1, so GitHub shows L1..L2 inside the child's PR.

Result: the lead's commits leave the machine under an approval whose numbers left them out, while
the lead's own update still waits for the owner. CI paths are still caught, because L2 passed
`measure` when it was stored. The diff and the card are still wrong.

Fix: when the parent is `open`, measure and guard from what the remote base holds:
`guardBase = parent.pushedSha ?? parent.tipSha`, in both `stackBase` and `baseOfRow`. Re-measure
in `publish` before pushing. Or refuse to publish an upper whose fork point is not an ancestor of
`parent.pushedSha` ("the lead's new commits must go out first").

### M2 (major, spec / security section 5). No "View changes" diff for a proposal

Design 2.7 lists `GET /api/proposals/:id/diff` (redacted `base_sha..tip_sha`). Design 5 says the
card **must** show a View changes diff. Neither exists: there is no route in
`apps/api/src/routes/proposals.ts` and no action in `ProposalStack.tsx` or the review card.

The session diff in the source chat is not a substitute:
- It is measured from the session's `baseSha`, not the proposal's base.
- For a stacked proposal it also hides the case in M1.

The owner approves an outward push after seeing only counts. Fix: add the route (member read,
reuse `redactedPatches`) and a "View changes" action on the card and on the review entry.

### m1 (minor, security). Secrets are redacted before invisible characters are stripped

`packages/engine/src/proposals/service.ts:308-316`: `cleanTitle` and `cleanBody` call
`redactor.redact(raw)` first, then `stripControl` and `defuse`. A token split by a zero-width
character (`ghp_​…`) slips past the redactor. `stripControl` then rejoins it, and the whole
token is stored and later sent to GitHub.

Fix: run `stripControl` first, then `defuse`, then redact the final string (and after `capped`).

### m2 (minor). Rows waiting above a lower PR that merged can be stranded

`packages/engine/src/proposals/watch.ts:278` and `:291`. Retargeting is retried only for `open`
uppers (`readOne`, `:249-258`).

Failure scenario: a `proposed`, `approved` or `failed` upper is left on a `merged` lower. This
happens when the round stops (`if (stopped) return`) or `retarget` throws.
- `parentReady` is never true for it again.
- `lowerWontLand("merged")` is false, so it never becomes `blocked`.
- `recover` skips it.

An approved one waits forever, and an approve answers `waiting_parent` forever.

Fix: in `approveLocked`, `recover` and `publishAbove`, treat a parent in `merged` as "retarget
now": call `retarget` with `needsSync` computed conservatively.

### m3 (minor, audit). The GitHub PATCH can happen with no audit row

`watch.ts:281-291`: `updatePr` (base PATCH) runs before `retarget`. If `retarget` returns null (the
row moved meanwhile) or throws, the change on GitHub is not audited. The owner rule says every
retarget is audited.

Fix: write an audit row for each PATCH attempt and its result in the watcher, apart from the state
move.

### m4 (minor). Refusing a child's proposal can still leave a lead proposal behind

`service.ts:604-631`: `lowerFor` (`:608`) creates the lead's proposal (and commits the lead's
unsaved work as the owner) before the child's `measure` (`ci_paths`) and the limit checks
(`:613`).

Failure scenario: a refused child proposal still leaves a new lead proposal that nobody asked for,
and the tool reply does not mention it.

Fix: run the child's measure and the limits before `lowerFor`, or roll back the lower row on
refusal.

### m5 (minor, spec). Owner-button proposals are labelled "Proposed by you" when an agent wrote the text

`proposedBy: "owner"` renders as "Proposed by you." (`ProposalStack.tsx`). But when the owner gives
no title or body, the title and body come from the agent's writeup. That covers the plain owner
button and the lead proposal made by `lowerFor`.

Design 5 says to label model text "Written by <agent>. Unverified."

Fix: record whether the text came from a writeup (`textBy: "agent" | "owner"`) and label the card
from that.

### m6 (minor, spec gaps vs v1)

- Tool `available` does not exclude untrusted or channel-origin runs (design 2.6: "not untrusted").
  `chatOf` in `tools.ts:177-185` checks depth, thread kind and agent only. The impact is low: the
  owner still approves.
- There is no "Own pull request" action for stacked children in the children strip, and the child
  changes card does not say "Propose a pull request in <lead chat>" (design 2.8). The owner can
  still propose through the child's "Open a pull request".
- The watcher retries refused rows hourly instead of stopping "until the owner acts" (design 5).
  This is acceptable and documented in the file header.

## Deferred

- **"Own pull request" for stacked children (m6, design 2.8).** Left out of this round on purpose.
  The children strip has no "Own pull request" action, and the child's changes card does not say
  "Propose a pull request in <lead chat>". The owner can still propose a child's work through the
  child's "Open a pull request".
- **Channel-origin runs and the tools (m6).** Only untrusted runs are excluded (no tool server, and
  `chatOf` refuses a scope marked `untrusted`). Channel-origin runs still reach the tools. The
  owner still approves every push.

## Owner rules: check

| Rule | Status |
| --- | --- |
| Lead and root chats propose by tool; children only through their lead or the owner's button | Met. `writable` excludes children (`tools.ts:221`), `mayAct` (`service.ts:461`), `mayTouch` |
| "Keep changes" creates no proposal | Met. The commit path is unchanged |
| Retargeting the upper PR is automatic and audited | Met, except a PATCH can go unaudited (m3) |
| Approve stack: one approval per proposal, bottom-up, each pinned to its commit | Partly met. Bottom-up per row works; pinned to the commit the owner saw: **not met** (B1) |
| Running chats' tool permissions listed first in Review as blocking | Met. `approvalBlocks` (`queue/approvals.ts:23`), `compareEntries` |
| Review lists everything waiting on the owner; badge and pill share one count | Met. `waitingCount`; `MainDock` and `Roster` read `count`; carded proposals and proposed children are de-duplicated |

## Checked and sound

- **Credentials**: the token is only in `githubHeaders`. `GithubFailure` has no body text.
  Watcher and publish logs use redacted errors. No token appears in tool output, audit detail or
  DTOs.
- **Push guard**: `expectSha` refuses a moved tip under the mirror lock. `guardBase` uses the
  merge-base CI diff (folder base: from the mirror's `refs/heads/<base>`, which is host-owned).
  The legacy card now guards against `b.base` (stricter than before). No `+` and no delete.
  `createOnly` uses a lease.
- **Names**: remote names are always `polvo/<branchSlug>` from the server, with collisions
  stepped `-2…-sha`. The agent has no base or branch input, only `stack: auto|none`.
- **Routes**: every write calls `requireSpaceOwner`. Reads need membership. The tenant schema per
  space rules out IDOR across spaces.
- **Child lookup**: `child` in tools goes through `pickChild`, which matches an exact id or title,
  a unique hex prefix of 8 or more, and is scoped to the lead's children. It refuses on
  ambiguity.
- **Web text**: title and body render as plain text. PR links in the stack are https-only. The
  Review "Pull request" detail goes through `safeHref`, and its sources are server-made.
- **State machine**: every change is a CAS under the lead lock. Double approve is a no-op.
  Withdraw is refused once approved. A crash in `publishing` becomes `failed` (or back to `open`
  for an update). The unique-violation retry turns a second propose into an update.
- **Migration 0013**: adds a new table only, safe on existing spaces. The branch check matches
  `AGENT_BRANCH_RE`.
- **S1**: `closeMerged` sets `changes: "none"`. `canOpenPr` needs a checkout. `requestPr` and
  `propose` refuse with `merged_into_lead`. The card links to the lead.
- **Legacy flows**: "Open a pull request" in the chat goes through a proposal with a card pinned
  to the commit. A denied card rejects the proposal. An expired card leaves it in the queue.
  Merging a stacked child is refused with `has_proposal`. An independent child moves to
  `pr_open` through `tellPublished`.
