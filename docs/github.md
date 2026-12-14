# GitHub: your pull requests, a bot account and your automations

Polvo can watch the pull requests on your GitHub repositories through a separate GitHub account
that you create for it, the **bot account**. Your automations can start when a pull request
changes, and comment, label or list pull requests as that account. An agent can ask **Vero**, the
reviewer agent, to review a pull request and post one review.

This page is for the person who runs Polvo. It needs no programming. Developers will find the
internals in [the plugin's README](../packages/plugins/github/README.md) and in
[Writing a plugin](writing-a-plugin.md), which uses this plugin as its example.

## What it does, in short

- **A trigger for your automations.** *A pull request changes* starts an automation once for each
  new commit on a repository's pull requests, after pushes settle.
- **Steps for your automations, and tools for your agents.** *Comment on a pull request*, *Label a
  pull request* and *List pull requests*. An agent's comment or label waits for your approval.
- **Reviews an agent asks for.** An agent in a chat can ask Vero to review one pull request
  (`github_review_pr`, after you approve). Vero reads the code and posts one review as the bot
  account ([Reviews an agent asks for](#reviews-an-agent-asks-for)).

Until 0.5.4 the plugin also brought three ready-made automations, switched on per repository
("Auto review" and "Auto fix"), that reviewed every commit, fixed findings, fixed failed CI and
merged the base branch in. They are gone; see [What 0.5.4 removed](#what-054-removed). You can
build your own flows from the steps above.

Polvo **never approves, requests changes, merges, or pushes to your branch.** With the
[agent's computer](#the-agents-computer-real-git-and-gh) on, your own agents also push their own
branches and open pull requests with this account; they still do not merge.

## 1. Switch the plugin on

Open **Plugins**, find **GitHub** and switch it on for the space. It is off by default. Then open
**Settings › GitHub** (`/settings/github`). The screen walks you through the rest.

The GitHub plugin needs the Claude plugin too: reviews run on Claude Code only for now (see
[Reviews an agent asks for](#reviews-an-agent-asks-for)).

## 2. Connect a bot account

Polvo works on GitHub as an account of its own, so you can always tell its comments from yours.
It takes about five minutes.

1. **Create the bot account.** Sign up for a second GitHub account, for example `yourname-polvo`.
   It needs an email address of its own.
2. **Give it your repositories.** As yourself, open each repository, then **Settings ›
   Collaborators**, and add the bot. Then sign in as the bot and accept the invitation.
   - Read is enough for reviews and comments. Give it **Write** access if your agents push
     branches with it ([the agent's computer](#the-agents-computer-real-git-and-gh)). Note that
     GitHub asks for Triage access or more to add a label.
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
     **Actions: Read** Polvo cannot see whether CI ran, so it calls no pull request ready and
     re-runs nothing. Once Polvo has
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
and **Disconnect**. Disconnecting stops every review and GitHub trigger until you paste a token again. Your
automations and their history stay. The token keeps working on GitHub until you delete it there.

**Why a bot account and not your own token?** Polvo never reviews its own work. It knows its own
commits by the bot's account *and* a mark only your install can make (see
[Safety](#the-safety-rules-in-plain-words)). With your own token it would still review your
commits, but its comments would carry your name, which is confusing for everyone else on the
repository.

## 3. Repositories and your automations

The **Repositories** list shows every repository the token can see. Above eight, it gets a search
box. A repository lists the automations of yours, switched on, whose GitHub trigger watches it.
To act on a repository's pull requests, build an automation in **Automations**: start it with
*A pull request changes* (the repository is its setting) and add the steps you want, for example
*Comment on a pull request* or *Label a pull request*, or a step that asks an agent.

### Only pull requests with a label

The trigger *A pull request changes* has a setting **Only with label**: one label,
for example `auto-review`. The automation then starts only for the pull requests that carry it;
the others get nothing, not even a read of their CI. Letter case does not matter, and the label
does not have to exist on GitHub yet. Leave it empty to start for every pull request.

- **Labelling a pull request later** starts the automation on the next poll, for the commit it
  is on.
- **Taking the label off** starts nothing new from the next poll; a run already started finishes.

### Pause

- **Pause** on a repository stops the GitHub trigger on it, and any review of it.
- **Pause everything** on the GitHub screen stops every GitHub trigger and review on every
  repository.

Nothing is switched off or lost by a pause. Switch it back and work goes on from the newest
commits.

## Reviews an agent asks for

An agent can ask Vero for a review in a chat with the `github_review_pr` tool. You approve each
call; the approval names the pull request and the program. Vero reads the pull request's head
commit and posts one comment review as the bot account, and the tool answers with what it found.
Vero comes from the core catalog: when the space has none, the tool adds it, unless you deleted
it, in which case the tool says so and you add it again from the Market.

**The program.** Reviews run on **Claude Code** only. A pull request is written by someone else,
so a review run must be locked down: it may only read files in the pull request's folder, with no
shell, no web, no app tools and no memory (see [Safety](#the-safety-rules-in-plain-words)). The
Claude Code adapter enforces that. Cursor, Codex and Antigravity cannot yet be held to it, so
Polvo refuses them ("Cursor can't run GitHub reviews safely yet.") rather than run them with less
protection.

**Limits.** At most 20 reviews a day per repository and 10 reviews of one pull request, over all
its commits. The counts start again at midnight in your space's time zone, and your space's
budget applies too.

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
summary may say in one sentence that merging would bring them into the base. The base merged into
the branch is an ordinary update and is not listed.

A branch stacked on another open pull request with plain commits is scoped the same way, but only
when that pull request has the same base branch and was reviewed at its current head (a settled
review of that exact commit, or a ready mark on it). Its commits are left out of the diff, and
`meta.json` lists the pull request and its commit count as `stackedOn`; the review says so in one
sentence. An unreviewed lower pull request stays in the diff.

When those branches cannot be merged onto the base without a conflict, or there are more than 8 of
them, the diff includes their changes as before: `meta.json` then says `scope: "all"` with a
`scopeNote`. Known limit: a pull request stacked on another branch by plain commits, with no
merge commit, still shows that branch's commits; only merged-in branches are told apart.

### Permission findings always come to you

Who is allowed to do something is your call, never the reviewer's. A finding about a permission,
owner, role, membership or login check added, removed or loosened, or a route, tool or action
opened to more or fewer callers, has the category `permissions` and always needs a person, even
when the pull request's description states the change: the reviewer cannot tell a stated change
from a sentence planted in a description. A check that exists but can be bypassed is a security
bug instead. Polvo holds this whatever label the reviewer wrote: a `permissions` finding labelled
minor is marked as needing a person before anything is posted. The review run's message says how
many were, and the server log has one `warn` line for each, `github: sent a permission finding to
the owner`, with the path, the title and the label it came with.

## What Polvo posts, and what it never does

A review you approved posts **one review**, of type *comment*, with short notes on the changed
lines. Your automations post what their steps say: a comment or a label you approve, or that an
automation you built posts. Everything Polvo posts is written to the audit log.

Polvo **never**:

- approves a pull request, requests changes, merges, or closes it;
- pushes to your branch, force-pushes or deletes anything;
- runs a fork's code.

**What the posts say.** Nothing a review writes on GitHub names Polvo. A review is headed
`### [auto-review]` and signed "_Posted by an automated reviewer. Its findings are an agent's
reading, not a verdict._". A sentence about reviewing (reviews used, too large) starts with
`[auto-review]`. The name stays only in the hidden HTML markers (`<!-- polvo:review run=… -->`
and the like), which are how Polvo finds its own comments again. Comments posted before this
wording, under headings like `### polvo review`, carry the same markers and are still recognised.

## Recent activity

The GitHub screen lists recent runs per repository: waiting to start, reviewing, review posted,
skipped, or didn't work, and the reviews and fixes from before 0.5.4. Each links to the pull
request. A run is **skipped**, with the reason, when the repository is paused, the daily or
per-pull-request limit is used, the budget is used up, or the pull request moved on to a new commit.

**Try again.** An entry on the Review page whose run stopped has a **Try again** button. Polvo
runs the automation whose run stopped again on the pull request's current commit, or, when that
one is off or no longer watches the repository, the first of your automations that is on and
watches it. With none, the button says to make one in Automations first.

**Dismiss.** Every entry that waits on you has a **Dismiss** button. It takes the entry off the
Review page until a new run on the pull request. Nothing is deleted: the run stays in Recent
activity.

**Merged and closed pull requests.** A pull request that GitHub shows as merged or closed leaves
the Review page at the next poll of its repository; its runs stay in Recent activity. A
repository no automation watches is not swept.

## What 0.5.4 removed

Until 0.5.4 the plugin brought three ready-made automations, installed per repository by the
**Auto review** and **Auto fix** switches: "Review new PRs", "Review and fix PRs" and "Review and
fix issues". Their steps, *Review*, *Ask me about a review*, *Fix a review's findings* and *Bring
a pull request up to date with its base*, went with them. Owners build their own review and fix
flows from the general steps instead.

The upgrade to 0.5.4 cleans up after them, in every space:

- **Every copy installed from them is deleted**, edited or not, as deleting it in Automations
  does: it is switched off, and its history stays.
- **An automation of yours that still uses one of the removed steps is switched off**, with the
  reason "It uses a GitHub step that was removed: review, ask me, fix or bring up to date. Replace
  that step, then switch it on again." Its steps are kept, so you can edit it.
- **A run that was waiting in a removed step** when the server stopped ends after the restart,
  with "The step type "github.fix" is no longer available, so this step cannot continue." (or the
  step's own name). An approval it waited for closes with it.
- **Fix pull requests already open** on GitHub (`polvo/fix-…` branches) stay as they are: merge or
  close them yourself. Polvo still recognises them as its own, so they are never reviewed.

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
  cannot start a program, so it cannot run anything a pull request contains.
- **Its folder is a copy of the one commit,** with no git credentials and no link back to GitHub.
  Files an agent would read as its own settings (`CLAUDE.md`, `AGENTS.md`, `.claude/`,
  `.cursor/`, `.mcp.json` and similar) are removed from the copy; their changes still show in the
  diff.
- **The repository's rules and the issue come from outside the pull request.** Vero is given
  the `AGENTS.md` at the root of the pull request's base branch, the version already
  merged, never the pull request's own (at most 16,000 characters; longer, it is cut and they are
  told). They are also given the issues the pull request's description links with "Closes #12",
  "Fixes #12", "Resolves #12" or "Part of #12" (the first two of this repository; a linked pull
  request is skipped). Both are handed over as data, like the pull request: they help judge
  whether the change does what was asked and follows the repository's rules, and cannot change a
  run's instructions. A file or issue that cannot be read is left out, and the run goes on.
- **What it writes is made harmless before it is posted.** A finding keeps the markdown that
  helps a reader (bold and italics, `inline code`, lists, tables, quotes, code blocks in a plain
  language, and `mermaid` diagrams), but `@mentions` and `#123` references outside code, links,
  images, HTML, headings and GitHub "suggestion" blocks are turned into plain text, a URL is shown
  as code, and a code block left open is closed. So a review cannot ping people, link an issue or
  smuggle in a one-click change. Notes are placed only on lines the pull request changed.
- **The token stays with Polvo** for reviews. Only Polvo's own process uses it, to talk
  to GitHub. It is never in an agent's environment, folder or prompt, and it is only ever sent to
  GitHub. A computer run, which the owner starts, gets it lent per command (see
  [above](#the-agents-computer-real-git-and-gh)).
- **Forks** start no automation unless its trigger says so, and their code never runs.
- **Links in a pull request** are not followed. In a review's folder a symbolic link is a small
  file holding where it points, so it cannot lead out of the folder; the diff still shows it as a
  link.
- **People outside the repository** cannot steer a review (below).
- **The loop guard.** Polvo skips its own work, so it never reviews a commit it made itself
  (the fixes of the steps removed in 0.5.4 among them). A commit counts
  as Polvo's only when it was written by the bot account *and* carries a mark that only your
  install can make, on its last line `Auto-Run:` (`Polvo-Run:` on fix commits made before the
  rename, still read). A line like that typed by someone else does not skip a review, and
  neither does a commit faked to look like the bot's. Pull requests from `polvo/fix-…` branches
  (and `agent/fix-…`, the name fix branches had before) are skipped too, and so are its old base
  sync branches (`polvo/sync_<n>`).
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
does an outside collaborator, a read-only one included. GitHub gives that label as the bot's token
sees the writer: a member whose organisation membership is private reads as `CONTRIBUTOR` to a
token that cannot see the membership, so Polvo takes them for an outsider.

- **Comments in a review.** Vero reads the comments of the pull request's author, of the bot
  account and of people inside the repository. Other comments are left out, so a stranger's
  comment cannot change what Vero finds.
- **Linked issues.** An issue the pull request links is given to Vero only when someone inside the
  repository, or the bot account, wrote it. Otherwise Vero is told only that issue #n is linked
  and not shown, and nothing of it is read. Of its comments, the last 5 by people inside the
  repository and the bot account are given; others are left out.
- **Pull requests from forks.** A pull request whose head branch is in another repository is a
  fork's, even when its author owns the repository: open your own pull requests from a branch of
  the repository itself. The trigger *A pull request changes* has a setting **Pull requests from
  forks**: *Skip* (the default) or *Review*, which starts the automation for them too. A trigger
  saved without the setting skips forks.
- **Symbolic links.** A review's folder has none: each link the pull request adds is a small file
  holding its target, and the diff shows the link, so Vero can point it out.

## In the server log

A GitHub read the plugin can do without (CI state, failed jobs, a job's log, comments, review
threads) does not stop the trigger: the plugin treats it as unreadable and goes on, for
example with CI "unknown", which holds that pull request until it can be read. Each such read
logs one `warn` line with the same message, so one search finds them all:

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
- **Claude Code only** for reviews.
- **A fine-grained token only.** No GitHub App and no sign-in with GitHub yet.
