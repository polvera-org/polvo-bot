# Polvera: the v0.2.2 → v0.5.5 stretch, in detail

A self-analysis of the work done from 2026-12-03 to 2026-12-19, across polvo-bot and sandcrab:
what shipped, what it cost, what broke, and what we learned. Every number below is counted
from a source I could check (git, gh, the ledgers, the changelog); the count is named beside it.

---

## 1. In short

- **Seven releases shipped in seventeen days**: v0.3.0, v0.4.0, v0.5.0, v0.5.1, v0.5.2, v0.5.3,
  v0.5.4, with v0.5.5 prepped and waiting on the owner's merge-and-tag. Polvera went from a
  single-agent chat app to a multi-agent IDE-ish cockpit where agents run on their own computer,
  push their own branches and open their own pull requests.
- **256 pull requests merged** into polvo-bot in the window (gh search, merged 12-03..12-19),
  **57 in sandcrab**. polvo-bot's net change over the same span is **+203,410 / −60,754 lines over
  2,103 files** (git diff v0.2.2..v0.5.5 head).
- **405 issues created and 282 closed** in polvo-bot; **80 created and 51 closed** in sandcrab.
- The agent team went from one builder to a roster (Ayan, Mini/Ada, Vero, Mila, Iza, Pixel, Pena)
  working in parallel, with a review-before-merge rule for every change, and the owner kept the
  final merge and deploy.
- **The biggest costs were not code**: shell-guard false refusals that made the product
  unusable, children hitting usage limits and $5 run caps, merge conflicts between parallel
  branches, and a chat checkout that silently went five days stale. Each of those became a
  ticket and, mostly, a fix.

---

## 2. The numbers

### Releases (gh release list + tags)

| Version | Released | Notes |
|---|---|---|
| v0.3.0 | 2026-12-06 | multi-user groundwork, voice context, agent browser spec |
| v0.4.0 | 2026-12-08 | pi + crabagent harness plugins, credential proxy |
| v0.5.0 | 2026-12-10 | the big one: sidebar, picture grid, backups, gh in runs, silhouettes |
| v0.5.1 | 2026-12-12 | trusted runs, in-app review, proposals |
| v0.5.2 | 2026-12-13 | evals seam, custom models, SubQ |
| v0.5.3 | 2026-12-14 | Folders, phone navigation, native compaction |
| v0.5.4 | 2026-12-16 | Less handholding: agents push and open PRs, Pages and proposals removed |
| v0.5.5 | release PR #832 open, 2026-12-19 | Multiplexing; owner merges and tags |

sandcrab released v0.4.0 (12-13), v0.4.1, v0.4.2 (12-14), v0.5.0 and v0.5.1 (12-17).

### Code (git, polvo-bot)

| Span | Commits | Merged PRs | Lines |
|---|---|---|---|
| v0.2.2 → v0.3.0 | 220 | 32 | +18,860 / −3,342 |
| v0.3.0 → v0.4.0 | 225 | 33 | +25,809 / −2,296 |
| v0.4.0 → v0.5.0 | 429 | 67 | +46,651 / −6,910 |
| v0.5.0 → v0.5.1 | 113 | 23 | +18,079 / −2,636 |
| v0.5.1 → v0.5.2 | 77 | 13 | +12,896 / −3,638 |
| v0.5.2 → v0.5.3 | 283 | 3 | +36,510 / −6,170 |
| v0.5.3 → v0.5.4 | 240 | 28 | +24,484 / −59,233 |
| v0.5.4 → v0.5.5 head | 289 | 49 | +49,417 / −6,894 |
| **v0.2.2 → v0.5.5 head** | **1,876** | **248** | **+203,410 / −60,754, 2,103 files** |

Reading the table: the commit count includes every commit on the branch (merges and all their
incoming history), so it is much bigger than the top-level PR count. The v0.5.3 line is the clearest
case: 283 commits from only 3 merged PRs, because most of it arrived through one integration
branch, the owner's UI and quality-of-life pass #619, which itself merged dozens of work branches.
The −59,233 in the v0.5.4 line is mostly the Pages, bundled-automations and proposal removals
(#656, #654, #677), not lost work; the v0.5.4 changelog lists each removal.

- **Per PR, merged in the window** (gh, additions+deletions from each PR): 256 PRs carrying
  +428,492 / −154,432 across 9,081 files. Those totals are larger than the branch net because
  release PRs and restacked/rebased PRs count the same lines again. Excluding the 20 release PRs:
  236 PRs, +205,286 / −72,953 on 4,802 files.
- **PR kinds** (title prefix): 63 feat, 51 fix, 8 chore, 7 docs, 5 refactor, 5 test, 1 revert,
  87 without a conventional prefix.
- **Authors**: 207 PRs merged by the bot account, 48 by the owner, 1 by Blacksmith CI.
- **87 PRs were review-queue-sized** (≥25 files or >1,000 changed lines): the big ones were the
  owner's UI pass #619 (541 files), Remove Pages #656 (274 files), the automations removal #654,
  the proposals removal #676, and the multiplexing steps #792/#817/#818/#819/#827.

### Issues (gh search, created/closed 12-03..12-19)

| Repo | Created | Closed | Open today |
|---|---|---|---|
| polvo-bot | 405 | 282 | 1 PR open (#832), board 548 items |
| sandcrab | 80 | 51 | |

The board (/orgs/polvera-org/projects/1) holds **548 items: 271 Done, 245 Backlog, 10 Ready,
2 In progress, 1 In review** and 19 with no Status (a recurring hygiene gap, see §4).

### Milestones delivered (gh issue list per milestone)

| Milestone | Closed | Open |
|---|---|---|
| v0.3.0 | 19 | 0 |
| v0.4.0 | 23 | 0 |
| v0.5.0 | 33 | 0 |
| v0.5.1 | 13 | 0 |
| v0.5.2 | 12 | 0 |
| v0.5.3 | 8 | 0 |
| v0.5.4 | 43 | 0 |
| v0.5.5 | 36 | 3 |
| v0.5.6 | 0 | 27 |

### Changelog (polished entries per release)

0.3.0: 24 · 0.4.0: 18 · 0.5.0: 48 · 0.5.1: 19 · 0.5.2: 9 · 0.5.3: 13 · 0.5.4: 26 · 0.5.5: 40.

### Pre-releases (tags)

53 `prerelease-*` tags: 33 around 0.5.0, 7 around 0.5.1, 2 around 0.5.2, 1 around 0.5.3,
3 around 0.5.4, 7 around 0.5.5. Each one was a real install the owner tested before a cut.

---

## 3. Wins

1. **Seven releases in seventeen days, every one tested on the owner's server first.**
   v0.5.0 alone was 67 merged PRs and ~47k added lines.
2. **The team model works.** Parallel builders (Ayan on Codex, Mini/Ada on a smaller model) with
   an independent reviewer (Vero) per change caught real defects before merge: a chown that followed
   links (#483), a proxy token leaking into every run's environment (#485/#487), a key-file window pi
   could read (#396/#397), panes keys leaving the caret in the old pane (#808), 23 web tsc errors after
   a removal (#676). The double-review rule (pre-push on local commits, then a PR comment) became
   standing policy on 2026-12-13.
3. **v0.5.4 "Less handholding" changed the agent's posture**: agents on a computer push their own
   branch and open their own PRs with git and gh, stack PRs, and keep a daily log. That removed the
   worst bottleneck of the first weeks (every child's PR cost an owner approval).
4. **The credential proxy shipped end to end** (#330 → #391–#395): agents use saved keys through a
   host-side injecting proxy and never hold the secret; per-key domains, caps, redaction.
5. **Multiplexing landed** (#496): up to 8 panes, tab groups synced across devices, the full keyboard
   map, drag a tab or an agent onto a pane. Every step reviewed twice.
6. **Sandcrab came into the team** as the isolation boundary (Sandcrab runs replaced Docker shared-kernel runs), with its own SDK, server and TypeScript client, and it released five versions.
7. **The board became a real instrument**: 271 Done items, milestones with zero open issues after each release, sizes, priorities and areas on nearly everything.

---

## 4. Problems and hurdles

Grouped by where they came from. Each is a real incident from the ledgers, not a complaint.

### 4.1 Polvo's own environment and the agent UX (the friction category, label `agent-friction`)

38 agent-friction issues were filed in the window; 41 carry the label today. The ones that mattered:

- **Shell-guard false refusals (the worst).** Commands that merely assigned a variable and used it
  (`x=hello; echo "$x"`), or whose text named a control folder (`.agents`), were refused, sometimes
  reported as "the user refused" when nobody had. It escalated to making a pre-release unshippable:
  the owner implemented the fix outside Polvo in Grok Build (#567, #570). Related: #365, #387,
  #446, #492, #548, #505. Lesson recorded: stop iterating on a heuristic when it stands in for the
  real security boundary.
- **Run mode flipping message by message** ("own computer" vs owner-approves) in one day, which
  broke children mid-task (#522).
- **Children's briefs said "do not push"** while the task needed a PR (#308, #289), so every build
  ended in an owner approval until the template was fixed.
- **The $24.93 phantom spend** that killed a Mila run in 7 minutes with nothing written (#402).
  Cause: a crabagent cost count that multiplied the whole context once per parallel tool call.
- **A granted secret never reached runs** (#330): the screen promised more than the design did.
- **Usage limits and run caps** on children (Claude quota, Ayan's model limit, the $5 per-run cap),
  each costing a restart or a split scope.
- **Per-chat checkout staleness (#831, filed from my own experience 12-18):** this chat's branch
  was cut 12-13 from the v0.5.2 era; by the time I noticed it was **813 commits behind**, a whole
  release. My file tools were answering from a five-day-old tree, plausibly and wrongly, while only
  `git show origin/v0.5.5:…` showed the truth. Nothing told me I was stale.
- **Spawn refused at the 5-open-children limit** on busy days, so Ready work queued behind slots.
- **Board Status edits refused with a stale option id**, and GraphQL rate limits during heavy board work.
- **Long-running children: idle timeouts and $5 caps** left uncommitted work twice on 12-17 (#737/#738, #799), needing handoffs and bundles to rescue.

### 4.2 Process and coordination

- **Merge conflicts between parallel branches** were the most frequent repeated cost: CHANGELOG
  conflicts alone hit #190, #191, #254, #268, #363, #369, #398, #407, #422, #436, #444, #46/#58
  (sandcrab). They led to per-PR changelog fragments (#415), stacked PRs, and a standing restack
  procedure (2026-12-15).
- **Stacked PRs and the merge queue**: a merge of the lower PR dirties the upper one; the queue
  groups a batch and one flaky test kicks out every PR of the group (#818).
- **Flaky tests on CI**: #278, #411, #451, #51 (sandcrab lease), #62, #829 (api-e2e race still open).
  The switch to GitHub-hosted runners in 12-08 surfaced timing flakes (isolation timeouts 2/8 vs 0/23).
- **The review loop was too strict at times**: six Vero rounds on #676 over one class of finding (guide sentences that assumed a computer) before escalating to a capability model instead of more patches. Owner judged it too strict and switched to a fresh reviewer.
- **Review loop and an agent fixer working the same PR at once** (#456, #454).
- **A child's local narrow test run is not CI** (#676: CI red after Vero passed locally).
- **Attempts that failed without product edits**: a builder made eight identical invalid `process_start` calls after 149 turns (#737/#738, 12-17).

### 4.3 Tooling and hosting

- **CI was slow and expensive**: 25 pre-release builds in one day at ~7 min each on 3 runners; PR p50 3m38, p90 5m13. Led to #423/#424/#426/#428 (light tier, merge queue, on-demand prerelease).
- **Mila burned a budget** on a harness with no computer runs, then two harness swaps before a working smoke test.
- **No ssh key to give a run** until Machines (#778): the real-install ssh check was dropped.
- **Harness/model churn**: Claude quota out (#554), Ayan's model limit, Vero pushed to the limit (#724), and the model switch that fixed it.

---

## 5. What changed in how we work (lessons that stuck)

- Dev is retired: PRs target the current version branch; the owner releases it to main by one PR and tags (2026-12-08).
- Review twice: pre-push on the exact local commits, then a comment on the PR (2026-12-13).
- Route by size: S and well-specified steps to Mini, M/L to Ayan (2026-12-13).
- Targeted tests on this machine; full suites and shards in CI (2026-12-17).
- Stack PRs from the start, restack only a stable head, never rebase a pushed branch, merge bottom-up.
- When a finding belongs to a class, sweep the class or escalate the model; do not patch one line at a time.
- Treat a child's report as a claim: check it against the ticket, the PR's checks and the base branch.
- Ephemeral facts (credit levels, quotas, ticket statuses) never go into permanent memory.
- A chat checkout is a frozen private copy: check its date against the version branch before trusting a grep (#831).

---

## 6. Day by day

Dates are the UTC ledger dates; entries after midnight sometimes belong to the previous local day
(the owner is on America/Maceio, UTC−3). Rounds ran roughly hourly from 06:00.

### 2026-12-03 (v0.2.2 era → the start of the run)
- Board and goals set up. 27 issues created. #163 (owner-only "Try again") claimed and built: its child hit the "no folder" error (`unknown_folder: polvo-bot is not a folder Ori can use`) until the owner enabled the folder, then PR #184.
- Specs for #165, #169, #56, #185. The daily child cap hit at 5 open children; #65 refused.
- First merges: #184, then #189, #190, #191, #192. CHANGELOG conflicts began (#191 DIRTY, rebased).

### 2026-12-04
- 27 issues created, 10 PRs merged. #194, #129, #206, #130, #193 built; #152 and #193 specced (#152 split into #200–#206 with 9 owner questions).
- Owner gave the lead autonomy over the board. Re-plan: goals reliability / v0.3.0 / autonomy.
- Friction: the work-loop skill's references missing; standing orders written by hand. A child's "never push" role text blocked its PR; the owner changed the rule to "may open PRs, never merges".

### 2026-12-05
- #211 (voice call gets chat context), #217 (push guard), #224 (non-fast-forward retry), #234, sandcrab #8 built. #152 milestone fixed.
- Owner merged #223, #225, #236, #238, #239. `gh pr merge` refused for agents ("agents do not merge") - by design.
- The delegate helper was killed when my run ended; partial work rescued and pushed (filed #244). Lesson: delegate has no handle after a timeout.

### 2026-12-06 (v0.3.0 release)
- 18 issues created, 16 PRs merged. #244, #246, #247, #240, #235, #183, #174, #241, #270, #268 built; #218 specced into #256–#259.
- Release prep: PR #279 (API_VERSION, install.sh, CHANGELOG), release PR #281 into main. Tag push refused ("agents do not push tags") - owner pushed it.
- v0.3.0 released 19:25 UTC (release date says 12-06). Goals re-planned: v0.4.0, pi, browser, reliability.

### 2026-12-07
- 26 issues created, 27 PRs merged. Mila research on pi and agents' environment (pi-harness-research.md, agent-environment.md); the AGENTS.md "do not push unless asked" line traced (#289).
- Built #257, #261, #260, #173 step 1, #278, #258, #221, #289, #294, #302, #308, #299... pi plugin scaffolded and brought to a real run against fakes.
- The token-URL overflow screenshot became #356 and was fixed the next day.
- Guard false positive on a spec child reading `.agents` (#365).
- Slot limit (5) refused #183/#183 spec, then #263's spec.

### 2026-12-08 (v0.4.0 release)
- The most PRs merged in one day: 39. Owner's 17 merges cleared a 20-PR backlog.
- #346 cost counts, #344 false awaiting-owner, #345 pi computer runs, #356 URL overflow, #371 browser live proof, #372 autonomy default, #365 guard, #330 credential-proxy investigation, #367 pi key never in env, #373 browser cleanup, #391/#392/#393 proxy sub-issues, #400, #402, #389, #226, #414, #359, #415 changelog fragments, #411 flaky isolation, #423 CI plan specced...
- Credential proxy design decided with the owner (option B, host-side injecting proxy).
- Mila's $24.93 failure, two harness swaps, then a working run. CI runner switch to GitHub-hosted (2/8 isolation timeouts vs 0/23 on Blacksmith).
- v0.4.0 tagged at the end of the day (released 01:58 UTC 12-08).

### 2026-12-09
- 35 issues created, 30 merged. Work loop moved to its own chat. sandcrab wave: #82 Ctrl-C, #83 HOME, #87 vercel env, #71 lazy sandbox, #96 caller race, #25 context budget, #27 result cap, #70 events.
- Board tidy of 23 closed items; spec #27/#29 rewritten and split.
- Codex stale-login bug (#389 → #483) traced: token refresh broke a symlink; Vero found a chown-follows-links hole, fixed.
- The egress proxy credential leak (#485 → #487) found by pi's own guard; Vero asked for changelog honesty and revoke tests.

### 2026-12-10 (v0.5.0 release)
- 32 issues created, 11 merged (the release PR #504 carried many). sandcrab v0.5.0 Phase A started: serve, sessions, events, caller tools, lazy sandbox, host mode.
- The in-app review design (#382) planned into 10 sub-issues #463–#473.
- The environment flipped between "own computer" and no gh/cargo mid-round (recorded in the ledger), filed later as #522.
- Mila produced the compaction and tool-search research; specs for #26/#28.
- v0.5.0 released 10:12 UTC; goals re-planned around v0.5.1, sandcrab v0.4.0, v0.5.2/v0.5.3.

### 2026-12-11
- 10 issues created, 9 merged. Ayan hit its model usage limit (until 12-17) → the owner switched Ayan to Sonnet, then later to Codex. Mila stopped by a guard refusal (#548).
- Built #140, #176, #506, #492/#548, #556 (three review rounds of bypasses; owner: ship with known limits in the README), #553/#554 compaction, #518/#519 diagnostics, #547 Run 1 (quality anchor), #531 custom models + SubQ, sandcrab #38/#136, sandcrab release PR #138.
- Owner approved Option A: swap v0.5.2/v0.5.3, hold compaction until it is specced with him.
- 15 blind calibration labels drafted by Mila at $0 spend; a gate bug flagged in the calibration script.
- WAVE COMPLETE and a STOP for the owner's v0.5.1 pre-release test.

### 2026-12-12 (v0.5.1 release)
- The retrospective entry: the v0.5.1 pre-release was unshippable because of the shell-guard false refusals (#567); PR #570 moved trusted Sandcrab runs off shell-text checks. The owner did the fix himself outside Polvo.
- Smoke test of the pre-release after switching the stack to Sandcrab: all seven probes passed (read-only; writes untested).
- v0.5.1 published 17:01 UTC. Workspace composer (#276), Turns, and directory reading.
- 14 issues created, 6 merged (after the cut the branch moved to v0.5.2).

### 2026-12-13 (v0.5.2 release)
- Standing rule: Vero reviews every change twice. One goal: release v0.5.2 with the evals seam (#602). No agent starts without the owner's go (token budget).
- 20 issues created, 13 merged. v0.5.2 published 21:32 UTC (evals seam, custom models).
- #547 moved to v0.5.3 (calibration only).

### 2026-12-14 (v0.5.3 release and the v0.5.4 push)
- 42 issues created, 45 closed, 10 merged. The owner set a single goal: release v0.5.4, with 3 children, two lanes at a time.
- Lanes built #620 (Pages removal), #623 (bundled GitHub automations), #643 (work loop read nodes), #645 (plugin cards), #474, #661, #499, #666, #660, #647, #649, #650, #651 - the proposal path fully retired in four stacked PRs (#675 → #676 → #677).
- v0.5.3 published 12:10 UTC (Folders, phone nav drawer, native compaction, nav reorder, hire proposals).
- Six Vero rounds on #676; the owner judged it too strict and the lesson was a capability model instead of one-line patches.
- Owner lifted the per-day stack limit: "keep stacking with no limit until v0.5.4 is complete".

### 2026-12-15
- 24 issues created, 20 merged. The owner merged the whole proposal-removal stack plus #674, #669, #670, #675, #673. Conflicted PRs (#674, #676, #677) cleared in parallel. Stacked-PR procedure written down; #678 (`gh stack`) filed.
- v0.5.5 planning began: #716 HTML/PDF previews, #717 agent file attachments, #718 uploads, #496 multiplexing epic.

### 2026-12-16 (v0.5.4 release)
- v0.5.4 published 00:40 UTC. 10 issues created, 23 merged. #69 and #691 closed; v0.5.5 became the main goal.
- 4 builders started at once (#719+#704, #462+#479, #632+#633, #712+#663), then more (#726, #689, #89, #564, #730). Owner enqueued all open PRs.
- Multiplexing UI hold lifted: the owner approved the mockup, Iza's blueprint (#736) and 4 blocking questions answered 1A-4A in one message.
- v0.5.6 was reframed as "Trust the agents" and milestones renumbered in place.

### 2026-12-17 (v0.5.6 design and the multiplexing wave)
- 44 issues created, 12 closed, 18 merged. Mila's gate inventory; Iza's design PR #763 (five rounds of review: Vero x4, owner Q1-Q4 all A); 22 tickets #770-#791 filed. Egress trusted hosts (#761) built and merged as #765. `#763` merged 68c91df07; pre-release live on the owner's server.
- Multiplexing steps continued: #792 (step 9), then #799, #800 (ring), #801 (helpers), #802 (header), #803 (same-agent picker), #804 (step 12/13). The ring was reverted next day on the owner's taste (filed #806).
- The two failed builders (#737/#738, #799) with idle timeouts and $5 caps; WIP rescued from a bundle.
- Fewer tools decided (#793 becomes v0.5.7; milestones renamed again). Hindsight shelved.

### 2026-12-18
- 7 issues created, 9 merged (the loop's rounds did not run; the Home chat did the work). The multiplexing wave finished: #817 phone pane pairs, #819 keyboard map (caret-follow race found by Vero and fixed through two re-reviews), #818 tab drag (one merge-queue flake fixed with SLOW_RENDER_MS), #827 drag agents/files from the sidebars.
- #830 (Files sidebar order + drag) and #831 (per-chat checkout friction) filed from this chat.
- The image-viewer "failure" was explained: the previous model was not multimodal; both PNGs render now.

### 2026-12-19 (today)
- One issue created (#831's follow-through), zero merged. The v0.5.5 release prep: PR #832 `chore(release): 0.5.5` (40 changelog fragments rolled up, API_VERSION/DEFAULT_VERSION, README), CI green, labelled needs-human for the owner.
- The owner merges #832, opens the release PR into main, tags v0.5.5, approves the publish.

Held after v0.5.5: #829 (api-e2e race), #634 (phone edge-swipe, needs a real device), epic #496; then v0.5.6's 27 open tickets wait on the owner's go.

---

## 7. Where the friction still is

1. #831: one checkout per chat with nothing that keeps it current - a proposal to make chat branches track the version branch, or auto-sync on wake, is with the owner for v0.5.6 placement.
2. #829: the api-e2e merge-queue race (still open).
3. #634: phone edge-swipe needs a physical device.
4. #198: a lead's run waits while a spawned child's first run hangs (open).
5. #220: draft PRs get no CI, and agents cannot read PR checks (open).
6. #364: web:screenshot cannot reach inside a scrolling panel (open).
7. #565: Cursor cannot explain unavailable tools, shell refusals or unreadable skills (open).
8. #589: the gh wrapper cuts piped output at 64 KiB (open).
9. #423: CI speed plan (open).
10. The board still has 19 items without a Status and some closed issues left in review states - a Done sweep is cheap housekeeping.

---

## 8. How this report was made

Sources: the work-loop ledgers in the shared folder (12-03..12-18), my own daily logs
(12-16..12-19), MEMORY.md, the git history and tags of polvo-bot and sandcrab, `gh` searches
for issues and PRs, the board's item list, and CHANGELOG.md. Ledgers before 12-14 mix UTC and
local times; the numbers here are counted from the repositories, not from the prose, wherever
both exist. Where the ledgers and the repositories disagree, the repositories won.
