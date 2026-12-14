# Review: lane 6, hire proposals (#177)

Steps H-8 (review) and H-9 (docs). Lane commits `03e0ae73 2c09a00f ad39b5e7 77ff7a36 f9fbc973
d85a0d2e b42f4cac`, then the integration branch merged in (`4112c32b`, clean, no conflicts), then
the review's fixes listed below.

## Verdict

Pass after fixes. One security defect found and fixed (an approval without the reviewed hash went
through). The lane also left the API build, typecheck and lint red, a stale route table and one
web test broken by the new fixture; all fixed. Every box of #177 that is in scope is met; the
Market suggestion is out of scope by the owner's decision and is tracked in #617.

## Security questions

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | Can approval act on a payload the owner did not see? | **Was yes, now no.** `decide` checked `reviewedHash` only when sent: an approve without it applied whatever the draft held at click time, so a lead revision or an edit between reading and clicking went through. A hire approval now needs `reviewedHash` equal to `hireHash(payload)` (400 `review_hash_required`, 409 `stale`). Other kinds unchanged: their hash is the target's and `force` already needs it. The card always sends `currentHash`; the mock now refuses the same way. | `01fdcaf8`, `9ef9df9c`; test "an approval without the reviewed hash is refused …", "an approval sent with the hash from before the edit is refused as stale" |
| 2 | Can a proposal, revision or edit produce autonomy, lead rights, credentials, folders, extra delegation or limits above the owner's? | No. The payload schema is `.strict()` with only name, job, instructions, harness, model, skills, two limits and gap; `propose` re-parses with it. `apply` builds the input itself with `canLead: false`, `autonomy: false`, no credential or workspace ids, folders forced to none, one edge proposer → new agent. Harness must be a switched-on harness plugin's, model one of its listed models. Skills must exist in the space (skills are instruction text, they grant nothing; there is no per-agent skill ownership to narrow to). Limits ≤ the space's per-run limit and ≤ min(agent weekly, space weekly), shown on the card; null means the space's. PATCH takes only name, job, instructions (`.strict()`), re-runs `validate` and refreshes the hash. `validate` runs again at approval. | `change-proposals.ts` `agentHirePayload`, `agent-hire.ts` `apply`/`checkProgram`/`checkLimits`; tests "refuses forbidden fields …", "approving creates the agent …" (DTO asserts canLead, autonomy, credentialIds, folder) and the edit tests |
| 3 | Does agent-written text reach the card unescaped? | No. Name, job, instructions, gap, title and summary lines are React text nodes; no `Markdown` or `dangerouslySetInnerHTML` under `routes/review`. Secret scan (redactor + the `[REDACTED]` mark) on name, job, instructions and gap at propose, edit and approve; title at propose. Caps: name 80, job 200, instructions 50 000, gap 2 000, title 140. A detail with masked text cannot be approved. | `9ef9df9c` test "draws the lead's text as text: no HTML, no links"; edit test (secret → 400) |
| 4 | Can an agent that is not the lead cause a hire? | No. `propose_hire` is offered and accepted only at depth 0 for a live agent with `canLead`, never in an untrusted run (the change-proposals extension refuses). A hired agent starts without `canLead`. Cap of 3 is counted inside the submit transaction (Postgres `LOCK TABLE … SHARE ROW EXCLUSIVE`, SQLite `BEGIN IMMEDIATE` behind the file mutex), so concurrent proposals cannot make a 4th. | tests "only a lead, in its own chat …", "concurrent proposals never pass the cap of 3" (5 at once → 3) |
| 5 | Does a rejected or failed proposal leave an agent, thread or edge? Is apply atomic, approval idempotent, owner-only, space-bound? | No residue. Create, skills and edge run in one `inAgentsTx`; the name is re-read inside it; the chat opens after commit. Reject touches only the row. Decide, edit and withdraw share a per-proposal mutex and move state only from `open`, so two approvals make one agent (the second gets 409 `not_open`). Routes call `requireSpaceOwner` (member → 403). Proposals live in the space's own database, so an id from another space is 404. | tests "rejecting leaves no agent …", "a name taken between proposal and approval …", "… two approvals create one agent", "a non-owner cannot approve", edit 403/404 |
| 6 | Audit trail | Was: who approved, no hash. Now the `change_proposal.approved` row carries `{ kind, hash, targetId }` and `change_proposal.edited` carries the new hash. | `01fdcaf8`; asserted in the double-approve test |

## #177 boxes

| Box | Met by |
| --- | --- |
| Both triggers work: a need found during work, and a direct request | Guide text names both (`guide.ts`, guide.test.ts); the tool is the same for both. The trigger itself is the lead's judgement: tested as text, not as model behaviour. |
| An approved proposal creates a working agent the orchestrator can delegate to | "approving creates the agent on the lead's team …": the lead's `spawn` passes the team check, and fails `not_on_team` once the edge is removed |
| A rejected one leaves nothing behind | "rejecting leaves no agent, thread or line; the row stays" |
| (Wanted) suggest a Market agent | Out of this branch (owner's decision); #617 |

## Lane check

- Commits touched files outside their step's `artifacts`: H-3 moved `create-agent.ts` to
  `apps/api/src/` (H-2 listed `modules/agents/`); H-5 edited `packages/db/src/index.ts`,
  `packages/db/src/repos/change-proposals.ts`, `apps/api/test/support/world.ts`; H-6 added
  `apps/web/src/mock/hireHash.ts`. All are needed by the step; none widens scope.
- Left red by the lane and fixed here: unused imports after the H-2 extraction broke `@polvo/api`
  build and typecheck (`fe9cec32`); `require-await` and `no-helper-copies` lint errors in the
  handler and service, and an untyped `payload.gap` in the test (`6b84f062`); needless casts in
  the web mock and test (`bbd2e4c6`); the new PATCH route missing from the route table
  (`3045f980`); the drift test in `orchestration.test.tsx` took the first fixture row, now the
  hire, which has no target (`c09089d1`).
- Migrations: Postgres `tenant/0048` drops and re-adds `change_proposals_kind_check` (the name
  Postgres gives the inline check of `0040`). SQLite `space/0024` rebuilds the table with the same
  columns, defaults, foreign keys and the three indexes of `0016`, under `legacy_alter_table` so
  `agent_prompt_versions` keeps pointing at it. Rows are copied. Both match.

## Check

`POLVO_TEST_DB=sqlite pnpm check:changed --base feat/ui-changes-and-owner-qol-pass`, once, started
on `9ef9df9c` (the lint and route-table fixes below were made while it ran), on a Mac:

- build, lint, lint:root: failed (`@polvo/api` build and lint, `@polvo/web` lint), all from the
  lane, fixed in `fe9cec32`, `6b84f062`, `bbd2e4c6`.
- typecheck: failed (`@polvo/api`), same causes, fixed.
- test: shared 8/8, db 35 passed (6 skipped), web 4 failed of 121, api 5 failed of 121, engine 8
  failed of 132.

Not in the baseline list and fixed: api `route-table.test.ts` (`3045f980`), web
`orchestration.test.tsx` (`c09089d1`). Every other failure is in
`baseline-fails.txt` or a known Mac extra: api `pi-isolated-run` (ENOENT), `proposals`, `review`,
`run-images`; web `settings-screens`, `chat-tool-rows`, `agent-editor-voice`; engine
`harness-install/npm` (npm), `boot-self-test`, `proposals`, `proposals/watch`, `runs/slots`,
`sessions/writeup`, `threads/apply-pick`, `threads/threads`.

Rerun after the fixes: `turbo run build lint typecheck` for shared, db, engine, api and web, 38/38
green, and `pnpm lint:root` green (changelog check passes). The fixed files rerun alone
(`--maxWorkers=3`): api route-table, change-proposals-hire (12 tests), change-proposals,
contract/agents, 26 passed; web orchestration and change-proposals-hire, 26 passed.

## Residual risks

- `apply` commits the agent in its own transaction, then the proposal row moves to `approved` in
  another. If that second write fails (database error, or a second API process deciding the same
  row, which the in-process mutex does not cover), the agent exists while the proposal stays
  open; a retry then fails cleanly on the taken name. Single-process servers are not exposed to
  the race.
- The delegation edge is added even if the proposer lost lead rights between proposal and
  approval (it must still exist). Harmless: an agent without lead rights cannot spawn.
- `supersedesId` is not checked to be the same kind: a lead can replace its own open proposal of
  another kind with a hire. Its own proposals only; no privilege gained.
- Screenshots of the card (H-6) were not retaken in this review.
