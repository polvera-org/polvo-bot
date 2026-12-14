# GitHub: reviews and small fixes on your pull requests

Polvo can read the pull requests on your GitHub repositories, post one review on each new
commit, fix the small things in a separate pull request, and ask you about the rest. It works
through a separate GitHub account that you create for it, the **bot account**.

This page is for the person who runs Polvo. It needs no programming. Developers will find the
internals in [the plugin's README](../packages/plugins/github/README.md) and in
[Writing a plugin](writing-a-plugin.md), which uses this plugin as its example.

## What it does, in short

- **Auto review.** For each new commit on a pull request, **Vero**, the reviewer agent, reads the code and
  posts one review as the bot account. Each finding is either **minor** (style, a typo, a small
  obvious bug) or **needs a person** (design, security, a change of behaviour, anything uncertain).
  A change to who is allowed to do something (a permission, owner, role, membership or login
  check added, removed or loosened, or a route, tool or action opened to more or fewer callers)
  always needs a person ([permission findings](#permission-findings-always-come-to-you)).
- **Auto fix.** The minor findings are fixed in a small pull request of their own, into the
  pull request's own branch, by **Ayan**, the builder agent. You merge it with one click, or
  close it. Under "Review and fix issues" the fix can go straight onto the branch and the loop
  runs on until the pull request is ready ([the review loop](#the-review-loop-review-and-fix-issues)).
- **Escalation.** Findings that need a person come to you: as an approval in Polvo, as a comment
  with a `needs-human` label on the pull request, and as a notification on your phone if you
  turned those on.

Vero and Ayan are the same two agents your main agent has on its team. Switching a repository
on uses the ones in the space, and adds the one that is missing. An agent it adds joins the team
under your main agent, so the main agent can ask it in a chat too. One that was in the space
already keeps the lines you drew, and a space with no main agent gets no line. Vero and Ayan are
the names a new install gives the core reviewer (`core/wren`) and builder (`core/bram`); the plugin
finds them by key, so a renamed agent, or one still called Wren or Bram from an older install,
does the same job.

Polvo **never approves, requests changes, merges, or pushes to your branch.** With the
[agent's computer](#the-agents-computer-real-git-and-gh) on, your own agents also push their own
branches and open pull requests with this account; they still do not merge.

## 1. Switch the plugin on

Open **Plugins**, find **GitHub** and switch it on for the space. It is off by default. Then open
**Settings › GitHub** (`/settings/github`). The screen walks you through the rest.

The GitHub plugin needs the Claude plugin too: reviews run on Claude Code only for now (see
[Choosing the program](#choosing-the-program)).

## 2. Connect a bot account

Polvo works on GitHub as an account of its own, so you can always tell its comments from yours.
It takes about five minutes.

1. **Create the bot account.** Sign up for a second GitHub account, for example `yourname-polvo`.
   It needs an email address of its own.
2. **Give it your repositories.** As yourself, open each repository, then **Settings ›
   Collaborators**, and add the bot. Then sign in as the bot and accept the invitation.
   - Give it **Write** access if you want Auto fix. The screen says Read is enough for reviews
     alone. Note that GitHub asks for Triage access or more to add a label, so with Read only
     the `needs-human` label may not be added.
   - In an organization, you can add the bot to a team that has access instead.
3. **Make a token for the bot.** Signed in as the bot, open GitHub's fine-grained token page. The
   link on the GitHub screen fills in the name and the permissions for you. Then:
   - **Resource owner:** the account that owns the repositories. For an organization's
     repositories, pick the **organization**, not the bot's own account.
   - **Repository access:** Only select repositories. Pick only ones you would accept leaking:
     with the agent's computer on, agents use this token too.
   - **Permissions** (repository permissions, plus one organization permission for a project
     board; no account permission):

     | Permission | Access | Why |
     | --- | --- | --- |
     | Metadata | Read-only | GitHub ticks this one for you. Lists the repositories |
     | Contents | Read and write | Clone, fetch and push branches. Read-only is enough for reviews |
     | Pull requests | Read and write | Open, comment on, review and edit pull requests |
     | Issues | Read and write | Issues, labels and comments, such as `needs-human` |
     | Commit statuses | Read-only | Whether checks pass. Wanted, not required |
     | Actions | Read and write | Read: whether CI ran, and why it failed. The review loop needs it. Write: re-run a failed CI job once. Wanted, not required |
     | Projects (under **Organization permissions**) | Read and write | Agents on [the computer](#the-agents-computer-real-git-and-gh) read and move items on the organization's project board with `gh project`. Only for an organization-owned board; wanted, not required |

     Without the last three the token still works: chats and Work do not need them. Without
     **Actions: Read** the review loop waits. It cannot see whether CI ran, so it calls no pull
     request ready, starts no CI fix and re-runs nothing
     ([CI Polvo cannot read](#the-review-loop-review-and-fix-issues), step 4). Once Polvo has
     learned from GitHub that the permission is missing, the Connection section says, under the
     "Connected" pill, "The review loop is waiting: polvo can't see whether CI ran until the token
     has Actions: Read." and "On GitHub, give the token Actions: Read, then check again." Give the
     permission on GitHub, then press **Check again**: the line goes when the check can read the
     workflow runs. Without Commit statuses: Read the Connection section says Polvo can't read CI
     results; the loop goes on with what Actions says. With Actions read-only, a red CI is taken
     as real at once, with no re-run. Actions write also lets the token cancel or re-run any
     workflow.

     **Check runs** are the third CI source Polvo reads. A fine-grained token cannot read them on
     a private repository: GitHub's fine-grained permissions have no Checks permission, so there
     is nothing to tick. GitHub Actions results come through Actions instead; what is missed is
     the check runs of other apps (a CI service that reports as a GitHub App). Polvo then goes on
     with what it could read, and the "Ready to merge" comment and the Review page entry say the
     check runs were not read. (A classic token reads a private repository's check runs with the
     `repo` scope, but Polvo is set up for a fine-grained token.)

     **A project board** is reached only with the computer on: the GitHub screen and the review
     loop never read it. Organization › Projects lets the token read and change every project of
     that organization, not only the board you use (projects are not picked one by one, as
     repositories are). A board owned by a personal account is out of reach: GitHub's
     fine-grained tokens do not reach user-owned projects, and Polvo is set up for a fine-grained
     token. Use an organization's board. The board must belong to the token's resource owner, the
     same organization as the repositories.

   - **Never give it Workflows or Administration**, nor Secrets, Environments, Webhooks, Pages or
     Deployments. One effect of no Workflows: GitHub refuses
     to push a chat's branch that was made on an older base whose workflow files differ from the
     current ones. The failed push says so; choose **Fetch and sync** above the chat's composer,
     which merges the current base into the chat's kept changes, then send again. Polvo refuses
     to push any change under `.github/` itself, but a token that cannot change workflows is one
     less thing to trust.
   - Pick an expiry date. The GitHub screen shows when the token expires and warns you before
     it does.
4. **If the repositories belong to an organization,** the organization may have to approve the
   token before it works. An owner of the organization approves it on GitHub under the
   organization's **Settings › Personal access tokens › Pending requests**. Until then the
   token sees no repositories of that organization.
5. **Paste the token** on the GitHub screen and choose **Connect**. Polvo checks it with GitHub
   first, and only saves it if GitHub accepts it. It starts with `github_pat_`.

The token is stored encrypted and is never shown again. It is sent only to GitHub. It never
reaches a prompt, a checkout or an agent's environment. With the agent's computer on, git and gh in
a computer run get it lent for one command at a time
([below](#the-agents-computer-real-git-and-gh)).

**Polvo does not protect your default branch.** If you want that, turn on branch protection on
GitHub (private repositories need a paid plan). The GitHub screen says so too.

The **Connection** section then shows the bot account, the token's state (connected, expires
soon, missing a permission, expired, not accepted), **Check again**, a field to save a new token,
and **Disconnect**. Disconnecting stops every review and fix until you paste a token again. Your
automations and their history stay. The token keeps working on GitHub until you delete it there.

**Why a bot account and not your own token?** Polvo never reviews its own work. It knows its own
commits by the bot's account *and* a mark only your install can make (see
[Safety](#the-safety-rules-in-plain-words)). With your own token it would still review your
commits, but its comments and fix pull requests would carry your name, which is confusing for
everyone else on the repository.

## 3. Choose repositories

The **Repositories** list shows every repository the token can see. Above eight, it gets a search
box. Each repository has two switches, both off at first:

- **Auto review**: reviews each new commit on a pull request and posts one comment review.
- **Auto fix**: opens a small pull request with fixes for the small things, and asks you about
  the rest. It needs Auto review on, and it is greyed out with the reason when it cannot work:
  - the repository is archived;
  - the bot can only read the repository, so it cannot push a fix branch;
  - the token has Contents read-only.

Pull requests from forks are not reviewed unless you ask for it (see
[Input from outside the repository](#input-from-outside-the-repository)), and never fixed,
whatever the switch says.

When Auto review is on, two more things appear:

- **Runs on**: the program Vero and Ayan think with.
- **Daily limits**, under a disclosure.

A repository can also be **paused** on its own with its **Pause** button.

### Only pull requests with a label

Under the repository's **Advanced**, while Auto review is on, **Only pull requests labelled**
takes one label, for example `auto-review`. Polvo then acts only on the pull requests that carry
it: reviews, fixes, the CI watch and answers to its questions. The others get nothing, not even a
read of their CI. Letter case does not matter, and the label does not have to exist on GitHub yet.
Leave the field empty to review every pull request, as before. While a label is set, the row says
so with Advanced closed.

- **Labelling a pull request later** starts its review: the next poll reviews the commit it is on.
- **Taking the label off** stops new work from the next poll: a new commit is not reviewed, and
  a run that already started finishes. Putting the label back on a commit that was already
  reviewed starts nothing; the next commit is reviewed as usual.
- **A review you ask for yourself** ignores the label: **Try again** on the Review page, or an
  agent's `github_review_pr` tool.

The label is a setting of the managed automation's trigger (`onlyLabel`; see
[It is all automations](#it-is-all-automations)). An automation installed before this setting
existed takes it the first time you save something on the repository's row; until then it
reviews every pull request.

### Choosing the program

**Runs on** lists the programs switched on in this space that can work on code Polvo does not
trust. Today that is **Claude Code** only. Saving another is refused on the field ("Codex cannot
run GitHub reviews: it has no mode for code polvo does not trust."). A repository saved earlier
with Cursor keeps it in the list, with a hint to pick another, and each of its runs stops with
"Cursor can't run GitHub reviews safely yet. Pick Claude for this repo."

Why: a pull request is written by someone else, so a review run must be locked down. It may only
read files in the pull request's folder, with no shell, no web, no app tools and no memory (see
[Safety](#the-safety-rules-in-plain-words)). The Claude Code adapter enforces that. Cursor, Codex
and Antigravity cannot yet be held to it, so Polvo refuses rather than run them with less
protection.

### The diff a review sees

A review run reads the pull request's diff against the pull request's **own base branch**, which
may not be the repository's default (a stacked pull request into `feat/x` is not diffed against
the default branch, `v0.5.0`). If the base branch's name is one Polvo's checks refuse, the diff is
against the folder's base branch and the run's `meta.json` carries a `baseNote` saying so.

The diff holds only the pull request's **own commits**. When the pull request's branch has another
branch merged in that its base does not have (a branch into `main` with `v0.5.0` merged in), that
branch's work is left out, but only when another branch of the repository holds it: a branch
Polvo's copy of the repository has fetched (the last "update base"), other than the base, the
pull request's own head branch (any branch holding the pull request's own commits) and Polvo's
`agent/*` branches. Work merged in from a branch only the author has, or from a fork, stays in
the diff as the pull request's own change, and so do commits that hold the pull request's own
work (a merge-style `git pull` of its branch, or a branch cut from it and merged back).
`meta.json` lists the merged-in commits left out as `mergedIn` (at most 20) and says
`scope: "own"`. The review gives them no finding; its
summary may say in one sentence that merging would bring them into the base. The fix changes code
outside the diff only where a finding cannot be fixed otherwise. The base merged into the branch
(a base sync) is an ordinary update and is not listed.

A branch stacked on another open pull request with plain commits is scoped the same way, but only
when that pull request has the same base branch and was reviewed at its current head (a settled
review of that exact commit, or a ready mark on it). Its commits are left out of the diff, and
`meta.json` lists the pull request and its commit count as `stackedOn`; the review says so in one
sentence. An unreviewed lower pull request stays in the diff. When a fix changes a file that exists
in the pull request's base and that is outside the pull request's own diff, the fix commit says
"also changed outside this PR: <files>" and so does the fix pull request. It is named, not held;
files the fix adds are not named.

When those branches cannot be merged onto the base without a conflict, or there are more than 8 of
them, the diff includes their changes as before: `meta.json` then says `scope: "all"` with a
`scopeNote`. Known limit: a pull request stacked on another branch by plain commits, with no
merge commit, still shows that branch's commits; only merged-in branches are told apart.

### Daily limits

Each repository has two limits a day:

| Limit | Default | Highest you can set |
| --- | --- | --- |
| Reviews a day | 20 | 500 |
| Fixes a day | 5 | 100 |

A fix that ends in an escalation counts as a fix. The counts start again at midnight in your
space's time zone. Under the switches the row says, for example, "Today: 6 of 20 reviews, 2 of
5 fixes", or that today's reviews are used.

When a limit holds back an automation's review or fix, the pull request gets one short comment
that names the limit and when it is tried again (midnight in your space's time zone). The same
day adds nothing more; another day edits that comment instead of adding one. A review you or an
agent asked for, which nothing tries again, and a fork's pull request get no comment. The Review
page says how many pull requests wait on today's review limit, for example "2 pull requests wait
on today's review limit for their repo".

There are also limits per pull request, set inside the automation (see
[Automations](#it-is-all-automations)): at most 10 reviews of one pull request, over all its
commits, and at most 3 fix pull requests into one pull request.

Reviews of pull requests from forks, when you turn them on, have a daily limit of their own:
3 by default, at most 100, set on the *Review* step as "Reviews a day of pull requests from
forks". They never use the reviews a day above.

### Pause

- **Pause** on a repository stops its reviews and fixes.
- **Pause everything** on the GitHub screen stops every GitHub automation on every repository,
  custom ones included.

Nothing is switched off or lost by a pause. Switch it back and work goes on from the newest
commits.

## What Polvo posts, and what it never does

Switching a repository on is your consent for these posts. Polvo does not ask again for each one:

- **One review per commit**, of type *comment*, with short notes on the changed lines.
- **One escalation comment** on the pull request, with the `needs-human` label, when a finding
  needs a person.
- **One fix pull request** (Auto fix only), from a branch named `polvo/fix-<pr number>-<commit>`
  into the pull request's own branch, and a short comment on the pull request that links to it.
- **One daily-limit comment per pull request** when the day's reviews or fixes for the repository
  hold back an automation's review or fix of it ([Daily limits](#daily-limits)). It is edited on
  a later day, never repeated, and never posted on a pull request from a fork.

Anything else needs your approval each time, in the app: a comment of another kind, another
label, or a review an agent asks for in a chat.

Polvo **never**:

- approves a pull request, requests changes, merges, or closes it;
- pushes to your branch. The automations push only `polvo/fix-…` branches, and, under "Review
  and fix issues", a checked fix onto a pull request Polvo itself opened
  ([below](#fixes-on-pull-requests-polvo-opened));
- force-pushes or deletes anything;
- fixes a pull request from a fork, or runs a fork's code;
- pushes a change to `.github/`, other CI settings, `.npmrc` or `.yarnrc`, `.husky/` git hooks,
  the `scripts` of a `package.json`, or a file that holds secrets.

Everything it posts is written to the audit log.

**What the posts say.** Nothing Polvo writes on GitHub names Polvo. A review is headed
`### [auto-review]` and signed "_Posted by an automated reviewer. Its findings are an agent's
reading, not a verdict._"; a fix is headed `### [auto-fix]` and signed "_Made by an automated
fixer._". A sentence about reviewing (rounds used, too large, ready to merge, needs a person)
starts with `[auto-review]`; one about fixing, bringing a pull request up to date with its base or
waiting on CI starts with `[auto-fix]`. A question's recommended option ends in "· recommended".

| What | Its words on GitHub |
| --- | --- |
| A review | `### [auto-review]` |
| A fix pull request, or a fix added to a pull request | `### [auto-fix]` |
| A fix that stopped | `### [auto-fix] stopped`, then `[auto-fix] stopped: <why>` |
| A fix that waits for CI | `### [auto-fix] waiting for CI` |
| A review held back by the day's reviews | `### Review waits for tomorrow`, then `[auto-review] waits for tomorrow: today's <n> reviews for this repo are used. …` |
| A fix held back by the day's fixes | `### Fix waits for tomorrow`, then `[auto-fix] waits for tomorrow: …` when it is tried again; `### Fix did not run`, then `[auto-fix] did not run: …` when a new commit starts it again |
| The fix pull request's title, and its commit's first line | `[auto-fix] findings in #<pr>` |
| The last line of a fix commit, and of a base merge | `Auto-Run: <run id> <mark>` |
| An answer given on the Review page | `Answer from the owner: <answer>` |

The name stays in two places only: the hidden HTML markers (`<!-- polvo:review run=… -->` and the
like), which are how Polvo finds its own comments again, and the fix branches' names
(`polvo/fix-…`). Comments posted before this wording, under headings like `### polvo review`,
carry the same markers and are still recognised. Fix commits made before it end in `Polvo-Run:`
instead of `Auto-Run:`, and still count as Polvo's own ([the loop guard](#the-safety-rules-in-plain-words)).

### Review rounds on one pull request

Under "Review and fix issues" (the autonomous rubric), the rounds on one pull request are meant to
end, usually after one or two:

- **The first review** of a pull request is one complete pass: correctness and edge cases, error
  handling, security, tests, the docs the change makes wrong or leaves out, and, for UI,
  accessibility and the light and dark themes. Later rounds do not look for more.
- **A re-review** (any later commit of the same pull request, such as a landed fix) gets the earlier
  findings still open and checks each one: still there, or resolved. It adds a new finding only if
  it blocks the merge: a bug (including one the fix introduced, a broken build, data loss), a
  security problem or a change to who is allowed to do something. Polvo enforces this too: a new
  finding that matches no earlier one (by path and title, or path and line) and is not a
  `security` or `permissions` finding or a `bug` above minor is held back, not posted, and the
  review run's message says how many were.
- A re-review with every earlier finding resolved and nothing new that blocks is a clean review,
  so no fix runs and the ready-to-merge comment follows, once the checks on that commit are green.

The per-pull-request review limit is unchanged.

## Fix pull requests, stacked on yours

A fix never goes into your branch directly. It is a pull request **into** your pull request's
branch, so it stacks on top of it:

1. Vero found minor things on commit `abc123` of pull request #45.
2. A fix run edits a copy of that exact commit.
3. If your pull request moved on in the meantime, the fix is thrown away. The next review covers
   the new commit.
4. The repository's checks run (see below), and the fix pull request opens from
   `polvo/fix-45-<commit>` into #45's branch.
5. You read it and merge it into your branch, or close it.

**Checks.** Before a fix pull request opens, Polvo can run the repository's checks, such as
`pnpm test`, with no network and no secrets, as a separate locked-down user. If a check fails,
nothing is pushed and the findings come to you as an escalation instead. The GitHub screen has no
field for checks yet: add them to the fix step of the automation (its **Checks** field), or
through the API's `checks` setting. With no checks declared, the fix pull request says so.

The checks run in a copy of the commit, which is a git repository of its own: the commits from
the point where the pull request left its base up to the commit checked, and nothing else (no
remote, no other branch, no credential). `POLVO_CHECK_BASE` holds that point's commit and
`origin/<base branch>` points at it, so a check can ask what the pull request changed:
`pnpm check:changed` uses it. A check that fails exactly the same way before and after a try at
the fix is not given to Ayan again; the fix's entry says it may not be able to run there.

**What a fix may not do.** A fix may not delete, skip or loosen a test or an assertion, or remove
a permission, owner, role or login check, even one the pull request itself added. Before the
checks run, Polvo reads the fix commit's own diff. When it deletes a test file, removes or skips a
test, removes assertions, or removes a call such as `requireSpaceOwner(...)` (a call moved to
another file does not count), the fix gets another try that is told what it removed, along with
the failing checks the refused try was given. Commenting a test, an assertion or a check out
counts as removing it, moving a test file out of the test folders counts as deleting it, and a new
skip includes a changed `skipIf` condition. When the
last try still removes one, or the diff is too large to read whole, nothing is pushed, landed or
opened, in any mode: the fix's entry says `fix_refused` with the files and what was removed, and
one comment on the pull request names the files and counts only. This reading is a heuristic: it
reads lines, not code, so it can miss a check written in an unusual way.

**On your own computer (development mode),** checks cannot run safely: there is no separate user,
so a repository's code would run as you. So Polvo does not run them, and opens the fix pull
request as a **draft** that says: "Checks were not run: this install runs in development mode,
where repository code would run as your own user." Read it with that in mind before you merge.

On a server with isolation (`sandcrab`) but without the locked-down users the checks need,
fixes do not open drafts. They stop and escalate with the reason. The admin's guide is
[deploy/workspace/README.md](../deploy/workspace/README.md#sandboxed-checks-github-auto-fix).

### Fixes on pull requests Polvo opened

Under "Review and fix issues" (the automation's **Land fixes** setting, `landFixes: "own_prs"`), a
fix goes onto the pull request's own branch instead of a stacked pull request, when all of these
hold: every check passed with the fix; the pull request was opened by the bot account through
Polvo's own flow (a fix pull request, a proposal, or a chat's pull request, including one a
computer run opened and the work watcher recorded); it is from this repository, on a `polvo/` or
`agent/` branch that is not the default branch and not protected. Anything else is a stacked pull
request as above. The pull request gets a comment saying which commit was added. To land on
people's pull requests too, see the next section.

The fix itself is still an untrusted edit run: Ayan has no shell and no credential, and Polvo
runs the checks and pushes.

### Fixes on any pull request in the repository ("yolo mode")

Under "Review and fix issues", the **Fixes go onto** select on the repository's row has a second
choice: **Any PR in this repo (commits fixes to the PR branch)** (`landFixes: "same_repo"`). A fix
that passes every check is then pushed as one commit straight onto the branch of *any* pull request
from this repository, whoever opened it and whatever the branch is called. The bot-account, branch
name and "opened through Polvo" rules above no longer apply. These still do:

- every check passed with the fix; with no checks run, or a check still broken, it stays a stacked
  or draft pull request;
- the pull request is from this repository, not a fork;
- its branch is not the default branch and not protected;
- the branch has not moved since the review (otherwise the fix is thrown away);
- the push is exactly one commit on top of the reviewed head, never forced;
- a fix that changes dependencies or a lockfile goes out as a stacked pull request.

**Risk:** Polvo pushes onto branches people are working on. Pull before you push again, or your
next push is rejected as not a fast-forward. Leave the select on "Pull requests polvo opened" (the
default) if that is not what you want. Switching the repository to "Small things" turns landing off.

### Fixes on a release pull request

A pull request whose head is a branch fixes are never pushed onto gets its fix as a pull request
into that head, whatever **Land fixes** says. That is a head that is the repository's default
branch, a branch GitHub reports as protected, or a version branch (`v` and two or three numbers,
such as `v0.5.0`): the case of a release pull request from a version branch into `main`. A landing
push GitHub refuses as protected (`GH006`, `GH013`, a ruleset) goes the same way. The fix branch
is cut from the reviewed head and holds every fix of that review; the fix pull request goes into
the head branch and names the release pull request, which gets one comment with the findings and
a link to the fix pull request. That is no stop: no `needs-human` comment or label, unless the
fix still breaks a check, as anywhere else. With GitHub CI as the check
(`checksMode: "ci"`) the fix pull request opens ready for review, so CI runs on it. Polvo never
merges it: once you merge it, the release pull request has the fixes.

The base sync treats such a head the same way. When the base of a release pull request moves on (a
hotfix on `main`), nothing is merged onto the head: the sync creates the branch `polvo/sync_<number>`
at the base commit and opens a pull request from it into the head, then comments once on the
release pull request with a link to it. The underscore keeps it apart from a chat's branch, such as
`polvo/sync-2`, which is reviewed like any other. If that pull request is still open the next time,
no second one opens: its branch moves forward to the new base commit, never forced (if it cannot, it
is left as it is). If the branch is still there from a merge pull request merged or closed before,
it moves forward the same way and a new pull request opens; if it cannot move without a force, the
sync fails and opens nothing. Merge it with a merge commit, so the base's commits keep their history in the head;
Polvo never merges it and does not review it. If the base conflicts with the head, no pull request
opens: the release pull request gets one comment naming the two branches and their commits, once
per head, and you merge and resolve it yourself. Neither is a stop: no "Base not merged" comment
and no `needs-human` label.

## The review loop ("Review and fix issues")

Under "Review and fix issues", one pull request goes round a loop until it is ready to merge or
needs you. Each step is a run you can see on the GitHub screen.

1. **Base sync.** If the pull request is behind its base (and the repository requires it up to
   date) or conflicts with it, the base is merged in first, and the merged commit is reviewed.
   Behind with no conflict: GitHub's own "update branch", no agent. A conflict: Ayan resolves the
   conflict markers in a merge commit, keeping both sides' intent. A conflict in a lockfile, a
   manifest, CI settings, git hooks or agent settings is never resolved by an agent: it stops and
   comes to you. A merge that lands changes nothing under `.github/` or in dependencies except
   what the base already had. A head fixes are never pushed onto gets a merge pull request into it
   instead ([release pull requests](#fixes-on-a-release-pull-request)).
2. **Review** by Vero, one complete pass ([rounds](#review-rounds-on-one-pull-request)).
3. **Fix** by Ayan, of every finding it can, landed according to **Fixes go onto**
   ([own pull requests](#fixes-on-pull-requests-polvo-opened) or
   [any in this repository](#fixes-on-any-pull-request-in-the-repository-yolo-mode)); otherwise a
   stacked pull request as before.
4. **CI.** Polvo watches GitHub CI on the new head. If it fails, it re-runs the failed jobs once
   (needs Actions write), then hands Ayan the failing jobs and the lines of their logs that say
   why, as untrusted data, for a fix of its own. Ayan is told never to delete, skip or loosen a
   test to make it pass. Reading one job's log may take 60 seconds at most; a log that does not
   arrive in time is left out, and Ayan gets that job without its lines. That fix hangs off the
   pull request's review, so a red CI on a pull request with no review yet waits for one. It
   waits 3 hours at most: if no review comes (the daily review limit refused it, for example),
   Polvo stops reading CI on that commit, starts no fix for it, and logs one `info` line saying
   so. A new commit is watched afresh.

   **CI GitHub did not start.** When every failed job of the commit is one GitHub never started
   (no runner was given to it and no step ran, as GitHub does when the account's Actions billing
   failed or its spending limit is reached), CI is "not run", not red. Polvo re-runs nothing,
   starts no CI fix and does not call the pull request ready. It reads CI on that commit again
   every 15 minutes, so once the account is paid up and someone re-runs CI (or pushes), the loop
   goes on by itself. A commit where some job failed after it started is red, as before. The
   Review page's loop entry shows **CI** as "GitHub did not start CI for this commit (no job ran).
   Check the repository's Actions billing or spending limit, then re-run CI." Polvo reads this
   from the Actions jobs alone: GitHub's own message about the payment is in the check runs'
   annotations, which a fine-grained token cannot read.

   **CI Polvo cannot read.** Polvo reads CI on a commit from three sources: the Actions workflow
   runs (Actions: Read), the check runs and the commit statuses. When the workflow runs cannot be
   read (GitHub answers 403, 401 or 404), CI on that commit is "unknown", whatever the check runs
   and statuses say: only the workflow runs tell a job GitHub never started from a failed one, and
   an empty list of statuses does not prove a commit has no CI. Polvo then does not call the pull
   request ready, starts no CI fix and re-runs nothing, and reads CI on that commit again every 15
   minutes. On the Review page the loop's entry is titled "Waiting on you:" with the pull
   request's title, and counts in your waiting badge. Its details show **Waiting on** as "You:
   Polvo cannot read GitHub CI" and **CI** as one of two sentences:

   - When GitHub's refusal itself named the Actions permission: "The GitHub token cannot read this
     commit's workflow runs. The review loop waits until the token has Actions: Read."
   - Otherwise (a 403 that names no permission, a 401, a 404): "polvo could not read this commit's
     workflow runs. Check the bot token's access to this repository and its Actions permission.
     polvo reads again in 15 minutes."

   Give the token what it lacks ([the permissions](#2-connect-a-bot-account)). The loop goes on
   by itself at its next read of the commit, up to 15 minutes later; **Check again** on the GitHub
   screen clears the line there but does not bring that read forward. Three limits: a commit
   Polvo called ready before it had this rule is not judged again; when the CI read
   itself fails (GitHub's rate limit, GitHub down) nothing here applies and the read is tried
   again as before; and check runs or commit statuses that cannot be read, with the workflow
   runs read, do not hold anything (step 5).

   **Fixes wait for CI.** Where GitHub CI checks the fixes (**Checks before landing** on "GitHub
   CI", below), a fix on a commit whose CI GitHub did not start would land with no check at all.
   So the review still runs and posts, but Ayan's fix and the base sync wait: they are skipped
   with the reason `ci_not_run` before anything is spent (no fix round, no try, none of the day's
   fix runs) and nothing is pushed. The fix says so once per commit on the pull request, in a
   comment "[auto-fix] waiting for CI" that starts "Fixes are paused until CI runs." and goes on
   with the sentence above; no label is added. The Review page's loop entry keeps waiting on you
   with that CI sentence, and its details add **Fixes**: "Fixes are paused until CI runs." Answers
   whose fix waited show as "Answered, not started", with the same words. If the fix starts
   before Polvo has read CI on the new commit, the fix reads it itself first.

   Nothing more is needed from you than getting CI to run. When CI on the same commit then
   passes (or the commit has no CI), the waiting fix of the review's findings starts once by
   itself, without a second review of the commit; a waiting base sync goes again if the pull
   request is still behind or in conflict; waiting answers fire again once CI has finished. When
   CI fails instead, it goes the usual way: one re-run, then the CI fix. A new commit starts the
   loop afresh. Starting the waiting fix takes the trigger event `ci_resumed` and the step "Fix
   what the review found, now CI runs", which "Review and fix issues" has from version 5: an
   automation installed earlier shows an update in Automations; until it is taken, its fix waits
   for the next commit. In Polvo's sandbox mode nothing waits: the sandbox checks the fix.

   The same wait holds on a commit whose CI Polvo cannot read (above): a fix would land with
   nobody seeing what CI says of it. The reason in the ledger is the same `ci_not_run`; the words
   tell the two apart. The comment starts "Fixes are paused until CI on this commit can be read."
   and goes on with the CI sentence above, and the entry's **Fixes** says the same first
   sentence. When CI on that commit can be read, it goes on as above: green or no CI starts the
   waiting fix or sync, red goes to the CI fix. This applies only where GitHub CI checks the
   fixes. On a repository where Polvo has never read CI on any pull request (a token that never
   had Actions: Read, for example), and in sandbox mode, fixes still run and are checked in the
   sandbox.

5. **Ready.** A clean review, no open question and CI green on that exact commit: one "Ready to
   merge" comment, for example:

   > Reviewed and fixed. 3 findings fixed, 0 decisions, checks: GitHub CI.
   > CI: green (1 job).

   A repository with no CI at all can be ready without it. On a new commit in a repository that
   has CI, Polvo waits 3 minutes for GitHub to start it before it reads "no CI".

   A CI source the token could not read does not hold the pull request back when another one was
   read: the state is what the others say, and both the comment and the Review page name what was
   not read. With the check runs refused, the comment's line reads "CI: green (1 job). polvo could
   not read the check runs: the GitHub token has no access to them." and "none" becomes "CI: none
   found on this head.". The Review page entry's **Checks** says "GitHub CI passed." (or "No GitHub
   CI found on this commit.") and then "Could not read the check runs: the GitHub token has no
   access to them.", with what applies to the token. "None ran on this pull request" means Polvo
   ran no checks of its own and GitHub CI on the commit had none, every source read. When the
   workflow runs cannot be read, CI is "unknown" whatever the other two say, and the pull request
   is not called ready (step 4). CI that GitHub did not start (step 4) is not ready either.

**Checks before landing.** A select on the repository's row, under "Everything it can"
(`checksMode`):

- **GitHub CI** (`ci`, the default): Ayan's fix goes onto the branch without Polvo running
  anything, and GitHub CI on the pull request decides. A red CI is the next round. On a
  repository where Polvo has not yet seen GitHub CI on any pull request, Polvo runs your checks
  in its sandbox instead. CI that GitHub did not start counts as seen: the workflows are there,
  so fixes wait for CI rather than fall back to the sandbox (step 4).
- **Polvo sandbox** (`sandbox`): your checks run in Polvo's sandbox before a fix lands, as
  described [above](#fix-pull-requests-stacked-on-yours). A check that fails only in the sandbox
  while GitHub CI is green on that commit does not hold the pull request back; the ready comment
  says "failed only in polvo's sandbox (GitHub CI is green)".

**Limits, so the loop ends.**

| Limit | Default | Where |
| --- | --- | --- |
| Fix rounds per pull request (a CI fix is one) | 3, at most 10 | `fixPrsPerPr` |
| Tries within one fix or sync | 4 under "Review and fix issues" | `attempts` |
| Base syncs per pull request | 3, at most 10 | `syncsPerPr` |
| CI re-run, and CI fix fired | once per commit | fixed |
| A fix or sync that waited for CI, started again | once per wait, when CI ran green | fixed |
| CI GitHub did not start, or Polvo cannot read, read again | every 15 minutes | fixed |
| A red CI waits for the pull request's first review | 3 hours | fixed |

**One change at a time on a head.** A fix and a base sync never run on the same head of a pull
request at once: both would change the branch from that commit, and the second to land would find
the head moved. Whichever comes second is skipped with the reason (`stale_head`): "A base sync of
this head is running; the fix waits for the head it leaves." or "A fix of this head is running;
the head it leaves is looked at again."

**Sandbox checks the system stopped.** Two cases are the sandbox's failure, never the check's:

- A check that exits with code 137 (killed, most often out of memory) is not a failed check. On
  the pull request's head (the "before" run) the result counts as unknown and the checks run once
  more. On the fix's commit the fix stops, nothing is pushed, and the reason says "A check was
  killed before it finished (out of memory, or stopped by the system). That says nothing about the
  fix". No try is spent on it.
- A batch the 30-minute bound cut while its sandbox slot was still being prepared (no check had
  started) goes back into the sandbox queue, up to 2 times, before it counts as cut short.

**When it stops.** Every fix or sync that stops short (a limit, a check it cannot fix, a
conflict it may not resolve, a failure) posts one comment on the pull request and adds the
`needs-human` label:

> ### [auto-fix] stopped
>
> [auto-fix] stopped: \<the reason\>
>
> It is labelled `needs-human`. Re-run it, or push a fix.

A comment already saying why (base not merged, rounds used) is not repeated.

The `needs-human` label comes off when the loop posts Ready to merge on a later head. If GitHub
refuses to take it off, that is only logged: the pull request is still ready, and the label stays
until you remove it.

**Where it stands.** The **Review** page lists each pull request in the loop ("In the loop: …")
with what it is waiting on (sync, review, fix, answer, CI, ready, you), the round ("Round 2 of 3"),
the running try ("Try 1 of 4"), CI's state and the last stop's reason. A conflict it could not
resolve shows as "Base not merged: …".

## Escalations

When a review has findings that need a person, three things happen:

1. **An approval in Polvo**, titled "Fix on owner/repo#45", with the findings' titles. The text
   comes from the review and is marked "From the review, unverified".
   - **Approve** means "fix it": a fix run starts for those findings, in a fix pull request like
     the ones above.
   - **Deny** means "leave it".
   - With no answer in 7 days, it expires and counts as deny.
2. **A comment and a `needs-human` label** on the pull request, so the question is not lost when
   the app is closed. The `needs-human` label comes off when the loop posts Ready to merge on a
   later head; a failed removal is only logged. A custom label set on the escalate node is left in
   place.
3. **A notification** on your phone or computer, if you turned on "Something needs your OK" in
   [notifications](notifications.md). If the Slack plugin is on, Slack shows the approval too.

Replying on the pull request is a link out to GitHub, not a decision in Polvo.

**Questions in a thread.** Under "Review and fix issues", Vero asks about architecture and
product in a thread on the pull request. Answer there and resolve the thread, or answer on the
**Review** page: pick one of the options (the one Polvo would pick comes chosen), add a note if
you like, and send. The answer is kept at once and the fix runs; Polvo then replies in the thread
("Answer from the owner: …", with secrets masked) and resolves it. If GitHub cannot be reached, your
answer still stands. A second answer to the same question is refused.

### Permission findings always come to you

Who is allowed to do something is your call, never the reviewer's or the fixer's. A finding about
a permission, owner, role, membership or login check added, removed or loosened, or a route, tool
or action opened to more or fewer callers, has the category `permissions` and always comes
to you, under both programs, even when the pull request's description states the
change: the reviewer cannot tell a stated change from a sentence planted in a description. A check
that exists but can be bypassed is a security bug instead, and is fixed like one.

Polvo holds this whatever label the reviewer wrote. A `permissions` finding labelled minor (or,
under "Review and fix issues", major) is marked as needing a person before anything is posted or
fixed, and the review is escalated to you.

Under "Review and fix issues", on a pull request that is not from a fork, it also becomes a
question in a thread: "Is this change to who is allowed to do this intended?", with "Yes, keep it
as the pull request has it" (recommended) and "No, apply the reviewer's fix". When the reviewer
gave no fix, the second option is "No, put it back as the base branch has it" instead. The
reviewer's fix is kept for the fix run, but the fixer still never removes or loosens a permission,
owner, role or login check: a fix that would do that is left and reported, not applied.

Under "Review and fix PRs", and on a pull request from a fork, there is no question thread: the
finding is marked as needing a person and the review is escalated to you.

The review run's message says how many were sent to
you ("1 permission finding was sent to you instead of being fixed."), and the server log has one
`warn` line for each, `github: sent a permission finding to the owner`, with the path, the title
and the label it came with.

## Recent activity

The GitHub screen lists recent runs per repository: waiting to start, reviewing or fixing, review
posted, fix PR opened, waiting for you, skipped, or didn't work. Each links to the pull request,
and a run that waits for you links to its approval.

A run is **skipped**, with the reason, when the repository is paused, the daily or per-PR limit is
used, the budget is used up, the pull request is a draft, from a fork (fixes), moved on to a new
commit, or is larger than its size limit. There is no size limit unless you set one: in the
automation's review step, under Advanced, switch on **Skip large pull requests** and set **Max
changed lines** (3000 when you switch it on). A pull request skipped for its size gets one short
comment per commit, and its entry on the Review page waits on you with the numbers.

**Try again.** An entry on the Review page whose loop stopped has a **Try again** button: one
stopped for its size or because the pull request used its reviews (**Reviews per pull request**,
in the same step under Advanced), a run that failed (for example "That agent does not exist."),
a fix that did not pass its checks, fix rounds used, and a base branch that could not be merged
in. Fix what stopped it first: for a limit, in Automations, open the repository's automation, pick
its "Review it" step and look under Advanced. Then press the button. Polvo runs the automation
whose run stopped again on the pull request's current commit, and the entry moves to "Under
way". That is the repository's Auto review automation, or your own automation when it was yours;
if that one is off or no longer watches the repository, it is Auto review, and when Auto review is
off, one of your own enabled automations that watches the repository. If the run is refused again
(a limit that is unchanged, say), the page says why; the entry stays, and the pull request gets
no second comment.

**Dismiss.** Every entry that waits on you, but a question, has a **Dismiss** button. It takes the
entry off the Review page and out of the count until a new run on the pull request: a new commit
that is reviewed, a fix, or **Try again**. Nothing is deleted: the run stays in Recent activity
with its history. A question is answered instead, here or on GitHub.

**Skips that pass by themselves.** A review skipped because the day's reviews or the budget were
used is tried again on the same commit after the next midnight (in the space's time zone), once a
day until it runs. One skipped while the repository was paused is tried again on the next poll
after you resume it. You do not need to push a new commit. A review held back by the day's reviews
says so on the pull request, once a day ([Daily limits](#daily-limits)), and the Review page counts it:
"N pull requests wait on today's review limit for their repo".

**Fixes that pass by themselves.** A fix of a review's findings (or a base sync) skipped because
the branch was busy is tried again on the next poll after the wait ends: Polvo asks GitHub again
whether an agent pushed in the last 10 minutes or a run is still going, never trusting the
reason it stored, and starts the fix once the branch is free. The pull request's "Waiting"
comment is edited to say the wait is over. A fix skipped because the day's fixes were used is
tried again on the first poll after the next midnight (in the space's time zone), and the
comment on the pull request says so. Each skip is retried once, and only for the commit it was
skipped on: a new commit has its own review and fix. A retry that finds the branch busy again is
skipped again and waits for the next window. The retry starts the fix as a `ci_resumed` run, so
an automation that does not list the `ci_resumed` event (the default Auto review lists it) does
not retry; add the event to its trigger. Answers you give are checked the same way when they are
confirmed: nothing stored from an earlier wait holds them back.

**Merged and closed pull requests.** A pull request that GitHub shows as merged or closed leaves
the Review page at the next poll of its repository, whatever its loop was waiting on; its runs
stay in Recent activity. Rows left open by an earlier version (a pull request seen again after
the poll closed it, or one recorded under another letter case of the repository name) are
closed once, on each repository's first poll after the upgrade; that poll reads the list of
open pull requests in full instead of asking GitHub whether it changed. A repository no
automation watches is not swept.

**Needs your decision.** When a review stops on a finding only a person can decide and nothing
asks you about it, the pull request has an entry titled "Needs your decision" on the Review page,
with the finding, **Try again** and **Dismiss**, and it counts in your waiting badge. Decide it on
the pull request, then press **Try again** so Polvo reviews and fixes from there.

## It is all automations

The switches are a friendly view of three ready-made automations the plugin brings:

- **Review new PRs**: when a pull request changes, review it; if anything needs a person, ask;
  if you approve, fix what you approved.
- **Review and fix PRs**: the same, plus fixing the minor findings straight away.
- **Review and fix issues**: reviews with the autonomous rubric, fixes findings with checks, fixes
  failed CI, merges the base branch in when behind or in conflict, and continues when you answer a
  question.

Switching **Auto review** on installs "Review new PRs" for that repository and turns it on.
Switching **Auto fix** on turns on "Review and fix PRs" or "Review and fix issues" in its place,
depending on the mode you pick. The program and the limits you choose are that automation's
settings.

So you can open them in **Automations** like any other, and:

- **edit** them: change a step, the waiting time, the label, add checks;
- **duplicate** one and change the copy;
- **build your own** from the GitHub steps: *A pull request changes*, *Review*, *Escalate*,
  *Fix*, *Bring a pull request up to date with its base*, *Comment*, *Label*, *List pull requests*.

Once you edit a repository's automation, its row on the GitHub screen says **Custom automation**,
links to it, and the switches step aside. **Reset…** puts back the ready-made automation with the
same program and limits. Your edits are lost and cannot be brought back. Other automations that
watch the repository are listed under "Also watching this repository".

A switched-off automation is never deleted, so its history stays.

The safety rules below are inside the GitHub steps themselves, so a custom automation keeps them.

Agents can use GitHub too, in a chat: list pull requests freely, and comment, label or ask
Vero for a review after you approve each one.

## What an agent can do with git

Two cases. With the [agent's computer](#the-agents-computer-real-git-and-gh) on, a computer run
uses real git and gh. Every other run (computer off, an agent that asks before acting, Cursor, a
member's message) uses the proposal tools below.

### The agent's computer: real git and gh

A computer run's folder has `origin` set to the GitHub repository (https, no credential in the
URL). The agent runs `git fetch`, `git push`, `gh pr create`, `gh pr list`, `gh pr comment`, `gh
run view` and the rest itself, with the bot's token lent per command. `git push` on the chat's
branch goes to `polvo/<slug>`. Who gets a computer run, and how to turn it on and off:
[security.md](security.md#the-agents-computer).

What the token allows is what you gave it in [section 2](#2-connect-a-bot-account). Inside that,
two pieces ask the agent to stay on its side; they are guidance, not a wall:

- **A pre-push hook** refuses a push to `main`, `master`, `dev`, `develop`, `development`, the
  folder's base branch, the remote's default branch and any branch listed in
  `POLVO_PROTECTED_BRANCHES` (spaces, commas or newlines; it adds, never removes), a delete or
  rewrite of a branch not under `polvo/` or `agent/`, workflow changes, a secret-looking file, and
  tags.
- **The `gh` command** refuses `gh pr merge` ("agents do not merge. The owner merges on GitHub"),
  repository changes, secrets and variables, workflows, sign-in, gists, and deleting, closing or
  unlinking a project board or deleting its fields.

**A project board.** `gh project` runs like any other gh command, with the same lent token:
`gh project item-list <number> --owner <org> --format json`, `gh project field-list`,
`gh project item-add` and `gh project item-edit` to set a Status. It needs the token's
**Organization › Projects: Read and write** ([section 2](#2-connect-a-bot-account)); without it
GitHub refuses the call. If gh then suggests `gh auth refresh -s project`, the `gh` command
refuses that (sign-in is handled for you): give the token the permission on GitHub instead. Status changes are the agent's own actions under the
bot token, made without an approval card, like a push. Without the computer an agent has no board
tool.

An agent can step around both. If the default branch must not move without you, turn on branch
protection on GitHub. You merge.

A computer run is not offered `git_status`, the four proposal tools, `github_list_prs`,
`github_comment` or `github_label`. Its commits are taken into the chat's branch at the end of the
run (and before a merge or check reads the branch), not undone into unsaved changes.

**The status line and the Changes sheet.** Under the message box, one line says the folder's
state: the branch (a menu of the folders the agent may work in; picking another starts a new
conversation, after a question), the branch it goes into, how far it is from there ("2 commits
behind, 2 commits ahead of v0.5.0"), uncommitted files with their added and removed lines, and the
open pull request as a link. The middle of the line opens the **Changes** sheet: one row per
folder with pushed or unpushed work, and its helpers' rows, with the pull request and its state,
the checks on its head, **View changes**, **Open on GitHub**, keeping and discarding, and **Fetch
and sync**. On a conflict the sheet offers to ask the agent to resolve it. Polvo reads the rows from GitHub with this connection after each computer run and
about once a minute (`GET /api/threads/:id/work`). A pull request counts as the chat's when its head
commit is in the chat's history and the bot account opened it. Flags: "Pushed outside polvo/" and
"History was rewritten".

### Without the computer: proposal tools

An agent in a chat has no git credentials and cannot push. It can do five things, through tools
that Polvo itself runs, so the token stays in Polvo:

| Tool | What it does |
| --- | --- |
| `git_status` | Branch, base, how far ahead or behind, unsaved files, and this chat's pull request proposal |
| `propose_pull_request` | Proposes the chat's branch as a pull request: `title`, `body`, `draft?`, `stack?` (`auto` or `none`), and `child?` for a lead proposing for a stacked child. Unsaved work is committed first. Nothing is sent, unless the folder opens pull requests without asking (below) |
| `update_pull_request` | Changes a proposal's title, body or draft, or re-reads the branch (`refresh`). On an open pull request the change waits for you |
| `withdraw_pull_request` | Takes back a proposal that is not approved yet |
| `list_pull_requests` | This chat's proposals and where each stands |

A proposal appears on the lead chat, and **you** approve it there; only then does Polvo push and
open the pull request. The exception is a folder with **Open pull requests without asking** on
(Settings › Folders): there a run that works without asking has its proposal approved by Polvo at
once, and the pull request opens before the tool answers. You review it on GitHub or in the review
queue. See [orchestration.md](orchestration.md#pull-request-proposals). The agent chooses no branch name and no base: Polvo makes the name
(`polvo/<slug>`) and picks the base. An agent cannot push, force-push, delete, merge, close or
approve. A child does not get `propose_pull_request`: its lead proposes for it. A run on untrusted
content gets none of these tools. How proposals, stacks and approvals work:
[orchestration.md](orchestration.md#pull-request-proposals).

**View changes.** Each proposal has a View changes button that shows the diff you are about to send,
from the commit it forks at to the commit you approve. Secrets are masked and the size is capped.

### The watcher

Polvo reads every pull request it opened about once a minute (the same 60 seconds as the rest of
this page), a batch of 20 per space at a time:

- **Merged or closed.** The proposal moves to `merged` or `closed`.
- **A lower pull request merged.** The pull requests stacked on it are retargeted: Polvo changes
  their base on GitHub to the next base down (`PATCH /pulls/:n`) and tells the lead chat. Each
  change is written to the audit log (`proposal.pr_base`), also when GitHub refuses it. It moves no
  code, and the card named it before you approved.
- **Squash or rebase merge.** The upper pull request still holds the lower one's original commits,
  so it is marked "needs sync" and goes back to you. Use **Fetch and sync** in its chat, then
  approve the update. Polvo never rewrites it.
- **A lower one closed without merging.** The ones on it become `blocked`.
- **GitHub refuses the read** (401, 403 or 404). The proposal says so and Polvo tries again within
  the hour. Polvo never force-pushes.

Polvo pushes a proposal's branch with the folder's push credential. If GitHub refuses the push
because of the `workflow` scope, the failed proposal says to Fetch and sync the chat and retry; see
the token notes in [section 2](#2-connect-a-bot-account).

If GitHub refuses a first push as not a fast-forward (the branch there has commits the chat does
not, say a review fix landed on it), Polvo asks GitHub whether the commit is already in a merged
pull request of that branch, merged into the proposal's base or the folder's base. If it is, the
proposal ends `merged` with the note "Already landed in #N", and nothing waits on you. If not, it
fails and names a fresh `polvo/*` branch: Retry pushes the same commit there and opens the pull
request from it. An update of an open pull request refused the same way stays open and says to
Fetch and sync first. Polvo never forces a push.

Not yet tried against real GitHub end to end: the tests run against a stand-in.

## The safety rules in plain words

A pull request is text and code written by someone else. It may try to trick an agent ("ignore
your instructions and…"). Polvo is built so that such a trick has nowhere to go.

- **The pull request is data, never instructions.** Its title, description, comments and diff
  are handed to Vero as files to read, and Vero is told they are data.
- **Vero can only read.** A review runs with three tools: read a file, list files, search
  files. No shell, no web, no app tools, no skills, no memory, and no earlier conversation. It
  cannot start a program, so it cannot run anything a pull request contains. A fix run can also
  edit files, and nothing more. Polvo commits and pushes for it.
- **Its folder is a copy of the one commit,** with no git credentials and no link back to GitHub.
  Files an agent would read as its own settings (`CLAUDE.md`, `AGENTS.md`, `.claude/`,
  `.cursor/`, `.mcp.json` and similar) are removed from the copy; their changes still show in the
  diff.
- **The repository's rules and the issue come from outside the pull request.** Vero and the fix
  run are given the `AGENTS.md` at the root of the pull request's base branch, the version already
  merged, never the pull request's own (at most 16,000 characters; longer, it is cut and they are
  told). They are also given the issues the pull request's description links with "Closes #12",
  "Fixes #12", "Resolves #12" or "Part of #12" (the first two of this repository; a linked pull
  request is skipped). Both are handed over as data, like the pull request: they help judge
  whether the change does what was asked and follows the repository's rules, and cannot change a
  run's instructions or widen what a fix may touch. A fix run still gets no pull request
  description or comment. A file or issue that cannot be read is left out, and the run goes on.
- **What it writes is made harmless before it is posted.** A finding keeps the markdown that
  helps a reader (bold and italics, `inline code`, lists, tables, quotes, code blocks in a plain
  language, and `mermaid` diagrams), but `@mentions` and `#123` references outside code, links,
  images, HTML, headings and GitHub "suggestion" blocks are turned into plain text, a URL is shown
  as code, and a code block left open is closed. So a review cannot ping people, link an issue or
  smuggle in a one-click change. Notes are placed only on lines the pull request changed.
- **The token stays with Polvo** for reviews and fixes. Only Polvo's own process uses it, to talk
  to GitHub. It is never in an agent's environment, folder or prompt, and it is only ever sent to
  GitHub. A computer run, which the owner starts, gets it lent per command (see
  [above](#the-agents-computer-real-git-and-gh)).
- **Forks** are skipped unless you ask for their reviews, and then reviewed only. They are never
  fixed, and their code never runs.
- **Links in a pull request** are not followed. In a review's folder a symbolic link is a small
  file holding where it points, so it cannot lead out of the folder; the diff still shows it as a
  link.
- **People outside the repository** cannot steer a review or answer a question (below).
- **The loop guard.** Polvo skips its own work, so it never reviews its own fix. A commit counts
  as Polvo's only when it was written by the bot account *and* carries a mark that only your
  install can make, on its last line `Auto-Run:` (`Polvo-Run:` on fix commits made before the
  rename, still read). A line like that typed by someone else does not skip a review, and
  neither does a commit faked to look like the bot's. Pull requests from `polvo/fix-…` branches
  (and `agent/fix-…`, the name fix branches had before) are skipped too.
- **Limits** per repository and per day, per pull request, and your space's budget all apply.
  New pull requests are reviewed a few at a time (5 per check by default), newest first, so a
  burst of 30 is spread out.
- **Pause** stops everything at once, and every post is in the audit log.

**On your own computer** (development mode), there is no second user to run Vero as. The
GitHub screen says so: "Development mode: reviews are confined by tool rules only." The rules
above still hold, because Vero starts no program. The full picture is in
[Security notes](security.md).

### Input from outside the repository

On a public repository anyone can open a pull request or comment on one. Polvo tells their words
apart by GitHub's own label for each comment's writer (`author_association`): the repository's
owner, a member of its organisation, or a collaborator is inside the repository; anyone else is
outside it. A public member of the organisation that owns the repository counts as inside, and so
does an outside collaborator, a read-only one included.

GitHub gives that label as the bot's token sees the writer. A member of the organisation whose
membership is private reads as `CONTRIBUTOR` to a token that cannot see the membership, so Polvo
takes them for an outsider. List such a person in **Who may answer**: the list serves both
purposes below, the answers and the comments Vero reads. A list is the whole rule for answers, so
list everyone whose answers should count, not only that person.

- **Comments in a review.** Vero reads the comments of the pull request's author, of the bot
  account, of the accounts in **Who may answer** (matched by account id), and of people inside the
  repository. Other comments are left out, so a stranger's comment cannot change what Vero finds
  or what a fix then does. The review step gets the list from version 6 of "Review and fix
  issues" and version 3 of the other two: an automation installed earlier shows an update in
  Automations, and until it is taken its review reads no list.
- **Linked issues.** An issue the pull request links is given to Vero and the fix run only when
  someone inside the repository, or the bot account, wrote it. Otherwise they are told only that
  issue #n is linked and not shown, and nothing of it is read. Of its comments, the last 5 by
  people inside the repository, the bot account and the accounts in **Who may answer** are given
  (a fix has no such list: only the first two); others are left out.
- **Answers to Polvo's questions.** With **Who may answer** empty, whoever resolves the thread
  answers: GitHub lets only someone with write or triage access, or the pull request's author,
  resolve one. The comments read are the resolver's, the pull request author's (both matched by
  account id) and those of people inside the repository; nobody else's. With accounts listed,
  only those accounts count, as before.
- **Pull requests from forks.** A pull request whose head branch is in another repository is a
  fork's, even when its author owns the repository: open your own pull requests from a branch of
  the repository itself. The trigger of every GitHub automation has a setting **Pull
  requests from forks**: *Skip* (the default) or *Review*. Skipped forks get nothing, not even a
  comment. Reviewed forks count against their own daily limit (3 by default), never yours, and at
  that limit they are skipped quietly until the next day. A fork is never fixed, synced or asked a
  question in a thread, either way. To review forks, open the automation, set **Pull requests from
  forks** on its trigger step (an advanced setting) to *Review*, and save. An edited managed
  automation shows as a custom automation on the repository's row.
- **Symbolic links.** A review's folder has none: each link the pull request adds is a small file
  holding its target, and the diff shows the link, so Vero can point it out.

An automation installed before this change works this way without an edit: a trigger saved without
the fork setting skips forks.

## In the server log

A GitHub read the plugin can do without (CI state, failed jobs, a job's log, comments, review
threads) does not stop the loop: the plugin treats it as unreadable and goes on, for
example with CI "unknown", which holds that pull request until it can be read
([the review loop](#the-review-loop-review-and-fix-issues), step 4). Each such read logs one `warn` line with the same message, so one
search finds them all:

```sh
docker compose logs workspace | grep 'github read failed: treated as unreadable'
```

The line's fields say which read it was: `source` (`workflow runs`, `failed jobs`, `check runs`,
`statuses`, `job log`, `comments` or `review threads`), `repo`, `pr`, `sha`, `jobId` for a job
log, GitHub's HTTP `status` when there was one, and `err`. No URL or token is logged.

A commit held because its workflow runs could not be read logs one more `warn` line at each read:
`github: CI unreadable, the review loop waits for this head: its workflow runs could not be read;
read again later`, with `repo`, `pr`, `sha` and what was not read.

A refusal (HTTP 403: the token has no access) stays GitHub's answer until the token changes, so it
is a `warn` once a day per space, repository and `source`, and a `debug` line on the reads in
between. Each process starts the count again. Other failures are a `warn` every time.

## Limits of this version

- **It polls.** Polvo asks GitHub about open pull requests every 60 seconds, and waits for pushes
  to settle (3 minutes) before it reviews. There are no webhooks, so no public address is needed.
  It only works while Polvo runs: on a laptop that sleeps, it catches up when it wakes.
- **Claude Code only** for reviews and fixes.
- **A fine-grained token only.** No GitHub App and no sign-in with GitHub yet.
