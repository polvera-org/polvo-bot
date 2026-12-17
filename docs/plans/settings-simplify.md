# Settings and first-run setup, simplified: architecture

> **Partly superseded:** the AI connection page (`/settings/ai`) was folded into Plugins and
> "Basics" became "System", listed after Connections. See `apps/web/src/routes/plugins/DESIGN.md`.

- **Decision:** Settings home is regrouped around what an owner actually decides (four groups, no
  row for engineers), with everything a newcomer can ignore behind one "Advanced" page. Setup becomes two questions
  before the account exists (you, your main agent) and, once signed in, one step that connects the
  program the agents think with, so setup ends with a main agent that can answer.
- **Cost:** no database migration, no API change, no route removed. It is a web change plus
  `advanced: true` flags on plugin settings fields, and optionally one line in the installer.
- **Audience:** Ayan builds from sections 5 to 7, Vero checks against section 8, Pixel draws from
  sections 3, 4 and 9.

Everything below was read from the code on `feat/settings-ux` (off `origin/dev`). Where something
was not verified it says so.

## 1. What is wrong today

Read from `apps/web/src/routes/settings/`, `apps/web/src/routes/auth/`,
`apps/web/src/layout/destinations.ts`, `apps/web/src/routes/plugins/` and
`apps/api/src/modules/instance/instance.routes.ts`.

1. **Setup can end with an agent that cannot answer.** The "This computer" step only looks for a
   program (`GET /api/setup`, `harnesses`). It cannot install or sign in, because installing and
   signing in are signed-in, per-space routes (`/api/plugins/:id/install`, `/api/plugins/:id/sign-in`)
   and setup runs before an account exists. On a server install nothing is signed in yet, so the
   owner finishes setup, lands in a silent chat, and has to find Plugins, Claude Code, Install,
   Log in on their own. This is the largest gap.
2. **Setup asks things that have a good default.** Eight screens (hello, you, main agent, team,
   space, setup code, this computer, ready). The space name, the team and the summary are
   decisions nobody needs to make to get started.
3. **"Is my AI connected?" has no home.** The programs appear in About (a read-only list), in
   Plugins (install, sign-in, settings) and in the agent editor (a select labelled "Harness").
4. **Settings home lists 15 rows in five groups** (two on top, thirteen below), and three of them are for engineers:
   "Leads and merging" (four numbers about lines, files and conflicts), "Security" (a network log
   and the walls' self-test) and "Who can ask whom".
5. **About is five things**: the account, the server, the app's cache, the programs and the two
   hard deletes.
6. **No plugin settings field is marked `advanced`.** `SchemaForm` supports it
   (`settingsFieldSchema.advanced`), but Claude Code's page shows "Claude Code binary", "Transport",
   "Extra allowed commands", "Approvals" and the subscription limits at the same level as the
   sign-in.
7. **The same number is shown two ways**: an agent's limit is "per week" in the agent editor
   (`AdvancedSection.tsx`, "Most per week") and "per month" on the Budget page
   (`BudgetSettings.tsx`, `monthlyOf`).

## 2. Shapes considered

### Setup

- **Shape A (chosen): two phases.** Before the account: "You" and "Your main agent", ending in the
  same `POST /api/setup` as today. After it, signed in, outside the app's frame: "Connect" (only
  when no program is ready) and "Say hi". The connect step uses the plugin routes that exist. What
  it shows is read from the server each time, so a reload, a second device or an install that never
  finished all land in the right place.
  - For: closes gap 1 with no new server surface; the connect piece is one component used by setup
    and by Settings.
  - Against: the account is created before the last screen, so "Back" cannot cross that line. The
    main agent is edited in the app from then on (it always could be).
- **Shape B (rejected): keep one request at the end, add a checklist in the app afterwards.**
  Smaller change, but setup still ends with an agent that cannot answer, and the checklist is a new
  thing to store, dismiss and keep true.
- **Shape C (rejected): let the setup page install and sign in before the account exists.** This
  would open install and vendor sign-in to anyone who can reach an unclaimed address. Today that
  visitor can only see which programs are present ([install.md](../install.md#claim-your-polvo)).
  Not worth it.

### Settings

- **Shape A (chosen): the same home list, regrouped, with one "Advanced" page.** Every existing
  route stays. Three thin pages are added (`/settings/ai`, `/settings/account`,
  `/settings/advanced`); they hold moved content, not new options.
  - For: deep links, the jump sheet, docs and tests keep working; each slice is small.
  - Against: "Advanced" is one more level for the few who need it.
- **Shape B (rejected): a "Simple / Expert" switch for the whole app.** One more piece of state, two
  versions of every screen to test, and a risky setting could be on while the switch hides it.
- **Shape C (rejected): one long page with sections.** Already rejected in
  `apps/web/src/routes/settings/DESIGN.md` (one thing per screen, short pages on a phone). Nothing
  has changed that.

## 3. The new settings: what lives where

### Home (`/settings`)

Four groups, thirteen rows, plus the owner on top. Today: five groups, thirteen rows, plus two on
top. The count barely moves; what changes is that no row on the home needs an engineer, the first
group is the four things everyone sets, and the home says when something is wrong.

| Group | Row | Goes to | One line under it | Scope |
| --- | --- | --- | --- | --- |
| (top) | the owner's name and email | `/settings/account` | "Your account, and signing out" | me |
| **Basics** | AI connection | `/settings/ai` (new) | "What your agents think with", with the state as the value: "Claude Code, ready" or "Not connected" | space |
| | Spending | `/settings/budgets` | "How much agents may spend before they stop and ask", value: this month's spend | space |
| | Notifications | `/settings/notifications` | unchanged | me |
| | General | `/settings/general` | "Light or dark, your space's name and time zone" | me + space |
| **Your team** | Agents | `/agents` | unchanged | space |
| | Skills | `/skills` | unchanged | space |
| | Who can ask whom | `/team` | unchanged (this row is the only link to `/team` in the app, so it stays) | space |
| **Connections** | Keys & logins | `/settings/credentials` | unchanged | space |
| | Folders | `/settings/workspaces` | unchanged | space |
| | Plugins | `/plugins` | "Extra abilities: Slack, GitHub, voice calls" | space |
| | Marketplace | `/market` | unchanged | space |
| **More** | Advanced | `/settings/advanced` (new) | "Limits and checks most people never change" | space |
| | About | `/settings/about` | "Version, and where Polvo runs" | server |

- The **space row** leaves the top. With one space (most owners) "Your space. Rename it, or add
  another for a separate team" is a question nobody asked; renaming stays in General. With two or
  more spaces the row comes back under the owner, as today.
- **GitHub** stays a row of its own while its plugin is on, at the end of Connections (the
  "Connected services" group is merged into it).
- A row that **needs the owner** shows it on the home: "AI connection" carries the warning state
  when no program is ready. This is the one place the home says something is wrong.

### AI connection (`/settings/ai`, new)

Answers "what do my agents think with, is it working, and how do I pay for it". It replaces the
"Programs on this machine" group of About.

- One row per program plugin (a plugin whose `provides` holds `harness`), switched on first, each
  with its state in words: ready, needs you to sign in, not installed, switched off.
- A program that is not ready shows the same **connect piece** as setup (section 4): Install, then
  "Log in with your … account" or paste a key.
- A ready program's row opens its plugin page (`/plugins/:id`) for everything else.
- "Check again" is the page's one action (`useRecheckPrograms`, as About has today).

### Account (`/settings/account`, new)

Who is signed in, Sign out, and at the end "Delete account" (the same `DeleteDialog`, unchanged).
Moved from About. This is the page every person will have of their own when servers take more than
one user.

### Advanced (`/settings/advanced`, new)

A menu page, like the home. First line: "You can leave all of this alone. The defaults are safe."

| Row | Goes to | Was |
| --- | --- | --- |
| Helpers and merging | `/settings/leads` | "Leads and merging" on the home |
| Network and safety checks | `/settings/security` | "Security" on the home |
| Spaces | `/settings/spaces` | the space row on top of the home (shown here while there is one space) |
| Delete this space | the same `DeleteDialog` | About, "Danger zone" |

"Delete this space" is the last row of the last group, in flame, as the screen grammar asks.

### About (`/settings/about`)

Keeps: version, "Runs on", the sentence on what isolation means, the "No isolation. This is unsafe."
banner, "Reload now", the demo reset (mock only). Loses: the account (to Account), the programs (to
AI connection), the danger zone (to Account and Advanced). The no-isolation banner stays on a page
reachable from the home in one tap; it is not moved behind Advanced.

### Scope, for the invite-only servers that come next

Each destination gets a `scope`: `me` (this person), `space` (this team) or `server` (this
install). Nothing reads it for behaviour in this work; it is there so the next change can show a
member only `me` pages and leave the rest to the owner without regrouping the home again. Two
places are kept free for it: a "People" row in Basics, and a "Per person" group on the Spending
page beside "Per agent". Neither is built now.

## 4. The new setup

### Steps

| # | Screen | Asks | Skipped when |
| --- | --- | --- | --- |
| 1 | **You** (`/welcome`) | Name, email, password. The setup code, only when the server asks for one. Polvo's hello and the three promises are on this screen, not on a screen of their own. | never |
| 2 | **Your main agent** (`/welcome?step=lead`) | Name (prefilled), look, how it talks: all prefilled, so Continue is enough. Under it one line: "Ori starts with a team of four: Iza, Ayan, Vero and Mila." with "Change", which opens the same checklist as today. | the catalog has no main agent (then the team checklist is the screen) |
| | *the account is made here: `POST /api/setup`, the body as today* | | |
| 3 | **Connect** (`/start`) | Nothing when a program is ready: the screen is not shown. Otherwise the connect piece: Install (when the server installs programs itself), then "Log in with your Claude account" or paste a key. "Check again", and "Do this later". | a program is ready |
| 4 | **Say hi** (`/start`) | The first message, prefilled, editable. "Say hi to Ori", or "Open the chat without sending". | no program is ready (then the button is "Open Ori's chat") |

Where a program is already signed in: three screens. Otherwise four. Today: seven, or eight with the
setup code. There is no step counter: with one screen skipped by state, a count would be wrong half
the time. "Back" exists only before the account is made.

### What is no longer asked

| Was a step | Now | Behaviour change |
| --- | --- | --- |
| Hello | Its words sit on "You". | None. |
| Its team | All starters, unless "Change" is opened on screen 2. | None: all were already picked by default, and picking none is still allowed. |
| Space | Named for the owner: "Sam's space" ("My space" without a name). Renamed in General. | **New installs only**: the first space gets this name instead of a typed one. Existing installs are untouched. |
| Setup code (own step) | A field on "You", shown only when `tokenRequired`. | None on the server. A wrong code is known only after screen 2 (the server checks it on `POST /api/setup`), and brings the owner back to "You" with the error on the field. |
| This computer | "Connect", after the account. | It now acts, where it only looked. It never installs or signs in without a click. |
| Ready (summary rows) | Removed. Two screens need no summary. | None. |

### The connect piece

One component, `ConnectProgram`, used by setup's screen 3 and by `/settings/ai`. It draws nothing
of its own: it arranges what the plugin page already has (`HarnessInstall`, `HarnessSignIn` in
`apps/web/src/routes/plugins/`) for one program, in order, with one thing to do at a time.

- **Which program:** Claude Code (its plugin is the only program switched on by default,
  `defaultEnabled: true` in `packages/plugins/claude/src/plugin.ts`). Setup offers the others as one
  quiet link, "Use another program", that goes to `/settings/ai` once setup is done. See open
  question 7.
- **Where the server cannot install or sign in** (the owner installs the program by hand, as on a
  development machine): the piece says what to do in one line (the probe's own `hint`), with "Check
  again". This is what today's step shows.
- **It is a place where a key is pasted**, so the rule for consent surfaces applies: words, fields
  and buttons, no face on the piece itself.

### After setup, for an install that skipped "Connect"

- The home's "AI connection" row carries the warning (section 3).
- The chat's existing notice (`apps/web/src/routes/chat/sheets.tsx`, "No program is switched on in
  this space. Switch one on under Plugins.") points to `/settings/ai` instead.
- No checklist, no "setup progress" stored anywhere. Whether a program is ready is asked of the
  server each time.

## 5. Today's inventory, with a verdict for each

Verdicts: **keep** (as is), **merge** (into another place), **default** (no longer asked, a default
is used), **advanced** (behind an "Advanced" disclosure or the Advanced page), **delete** (removed
from the screen). Nothing is deleted from the server.

### First-run setup (`apps/web/src/routes/auth/`)

| Item | Verdict | Why |
| --- | --- | --- |
| Hello screen, "The deal" | merge into "You" | A screen with one button is a step that asks nothing. |
| Name, email, password | keep | The account. |
| Main agent: name, "Another name" | keep, prefilled | Continue is the short path. |
| Main agent: look, "More looks" | keep, prefilled | It is the moment the agent becomes theirs; costs no decision. |
| Main agent: how it talks (5) | keep, prefilled | Same. |
| Team checklist (4 starters) | default (all), "Change" on screen 2 | Already all by default. |
| The GitHub line under the team | keep, inside "Change" only | Only matters to someone choosing. |
| Space name, suggestions | default | A newcomer does not know what a space is yet. |
| Setup code | merge into "You" | One field, not a step. Prefilled from the link (open question 2). |
| "This computer" (look only) | merge into "Connect" | It must be able to fix what it finds. |
| "Continue without one" | keep, as "Do this later" | Nobody is locked out of their own install. |
| Summary rows, "Tap a row to change it" | delete | Two screens need no summary. |
| First message | keep | The first reply is the proof it works. |

### Settings home (`SettingsHome.tsx`, `layout/destinations.ts`)

| Item | Verdict | Why |
| --- | --- | --- |
| Owner row | keep, goes to Account | It opened About, which is not about the owner. |
| Space row | advanced while there is one space | See section 3. |
| Agents, Skills | keep | |
| Who can ask whom | keep | The only link to `/team`. Setup and the Market draw the lines already. |
| Leads and merging | advanced | Four numbers about code merges. |
| Plugins, Marketplace | keep, in Connections | "Add-ons" as a group of two is merged away. |
| Folders, Keys & logins | keep | |
| Budget | keep, renamed "Spending" | Plainer word (open question 5). |
| Security | advanced, renamed "Network and safety checks" | A read-only report; the name promised settings. |
| General, Notifications | keep | |
| About | keep, slimmer | |
| "Connected services" group | merge into Connections | One group for everything Polvo is connected to. |

### General (`GeneralSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| Theme (light, dark, device) with preview | keep | |
| Space name | keep | The one place to rename with a single space. |
| Time zone | keep | Set from the browser at setup; needed when it is wrong. |

### Spaces (`SpacesSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| List, Switch, Add a space | advanced while there is one space | A second space is an expert's move. |
| Rename | keep (also in General) | |
| Archive (with its dialog) | keep | Already asks and says what happens. |

### Folders (`WorkspacesSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| List, who starts there, Check, Remove | keep | |
| Add: empty folder, a folder I have, from GitHub | keep | |
| Add › Advanced: git address, branch to start from | keep (already advanced) | |
| Per folder: "Open pull requests without asking" | advanced, and asks before it is switched on | It removes an approval. Today it is a bare switch on the row. Label and behaviour unchanged (owner only, audited). Switching it off never asks. |
| Per folder: check command | advanced | A terminal command. |
| Per folder: target branch | advanced | A git word. |

The three per-folder items move into one "Advanced" disclosure in the folder's row menu sheet. A
folder where "Open pull requests without asking" is on says so on its row, so it is never on and
out of sight.

### Keys & logins (`CredentialsSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| The reassurance line | keep | |
| "Model routing (OpenRouter)" row | keep, renamed, in a group "Optional extras" | "Model routing" explains nothing. Say what it gives: "Better answers about the web, and help writing instructions (OpenRouter)". |
| "Web search (Tavily)" row | keep, same group | |
| "For plugins", "For agents' tools" | keep | |
| Add a key, known kind (web search, OpenRouter): the secret | keep, as three numbered steps (make the account, copy the key, paste it) | One field. The kind is chosen by the row's "Set up", not by a select. |
| Add a key, known kind: name, who may use it | advanced | The name is prefilled and the answer to "who" is fixed ("every agent's web search"). |
| Add a key, known kind: only on this website | advanced, **read-only** | The website of a known kind is fixed by the kind today (`KINDS` in `CredentialsSettings.tsx`); it is shown, not edited, so a known key can never be pointed elsewhere. |
| Add a key, "another website": what for, name, website, secret, who may use it | keep, all visible | Here each one is a real decision. |
| Add › Advanced: kind of secret | keep (already advanced) | |
| Replace, Remove (with dialog), Who may use it | keep | |

### Spending (`BudgetSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| Spent this month, the bar, who spent it | keep | |
| Limit for the whole space, per month | keep, as presets: $25, $50, $100, Other… | The one limit everyone should see, set without typing. "Other…" opens today's sheet, which keeps every amount and "No limit". A saved value that is not one of the three shows "Other…" selected with the amount in words. Saved as picked. |
| Limit for a single job | advanced | Second-order. `DESIGN.md` already lists it as tucked away; the screen shows it at the same level. |
| Per agent, per month | advanced | Same. One "Advanced" disclosure holds both. |
| Agent editor: "Most per week" | keep, shown per month | One unit everywhere. Stored per week as today (`weeklyOf`, `monthlyOf`). |

### Helpers and merging (`LeadsSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| Helpers per lead chat (default 5) | advanced (page moves) | |
| Most changed lines a lead merges alone (1000) | advanced | |
| Most changed files (25) | advanced | |
| Most conflicted files (5) | advanced | |

Values, bounds and the rule that CI files, migrations and package scripts always wait are unchanged.

### Network and safety checks (`SecuritySettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| Hosts and refused hosts, 7 to 30 days | advanced (page moves) | Read-only. |
| Walls self-test, agent's computer checks | advanced (page moves) | Read-only, owner only as today. |

### Notifications (`NotificationsSettings.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| This device: on, off, blocked, Home Screen steps | keep | Already plain. |
| "Something needs your OK", "A task is done or failed" | keep | |
| Devices, remove, "Send a test" | keep | |
| "Off on this server" with the three variable names | keep, the names under "Advanced" | The owner needs "ask whoever installed it"; the installer needs the names. |

### About (`AboutSettings.tsx`, `DangerZone.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| You, Sign out | merge into Account | |
| Runs on, Version, the isolation sentence and banner | keep | |
| This app: Reload now, build | keep | |
| Programs on this machine, Check again | merge into AI connection | |
| Delete this space | advanced (last row of Advanced) | Dialog unchanged: phrase and password, checked again by the server. |
| Delete account | merge into Account (last row) | Dialog unchanged. |
| Demo reset | keep (mock only) | |

### GitHub (`Github*.tsx`)

| Item | Verdict | Why |
| --- | --- | --- |
| Connection guide, token, Check again, Disconnect | keep | |
| Per repo: Auto review, Pause | keep | |
| Per repo: Fixes, "Runs on" | keep | |
| Per repo: Fixes go onto, Checks before landing, Checks, Who may answer, Daily limits | advanced: one disclosure per repo | Daily limits already are; the others join them. |
| Pause everything | keep | |
| Custom automation: link, Reset… | keep | |

This screen was built for a non-engineer already. The change is one disclosure, not a redesign.

### Plugin settings pages (`SchemaForm`, each plugin's `settings.fields`)

No field is marked `advanced` today. Marked now:

| Plugin | Stays visible | Marked `advanced` |
| --- | --- | --- |
| Claude Code | the token (with the account sign-in), Billing | Claude Code binary, Extra allowed commands, Ask polvo about other commands, Transport, Approvals, the two subscription limits |
| Codex | OpenAI API key (with the sign-in), Billing if present | Codex ACP adapter, Approvals if present |
| Cursor | Cursor API key | Cursor CLI binary, Default model, Estimate factor, Extra allowed commands, Continue chats (experimental), Polvo's tools (experimental) |
| Antigravity | Gemini API key (with the sign-in) | Antigravity CLI binary, Approvals |
| Voice calls | ElevenLabs API key, Calls on, Default voice | Fast model, Let the fast model reason, Fallback model |
| GitHub | as today (its own screen) | |
| Slack, Research | as today | not read in detail; apply the same rule |

**Approvals** ("Ask me" or "Approve automatically") is the risky one: it moves under Advanced and is
not removed. Two guards so that it is never on and out of sight:

1. The Advanced toggle of a plugin page **counts what was changed inside** ("Advanced · 1
   changed", section 7.6), and the changed field wears a "Changed" badge.
2. `/settings/ai` shows one line on a program whose approvals are "Approve automatically": "Works
   without asking you first".

## 6. Plain words

These add to the glossary in `docs/design/ux.md` section 5 (harness, credentials, delegation,
workspace, approval, session), which stays in force.

| Do not show | Say |
| --- | --- |
| harness, CLI, binary | "program" ("the program your agents think with"), and its name |
| model routing, router | what it gives: "picks the best program for each job" |
| token, API key, secret, PAT | "key" (GitHub's own screen keeps "token": that is the word on GitHub's page) |
| isolation, sandbox, walls | "kept apart": "each agent's work is kept apart from your files" |
| egress, proxy, firewall, host (as a noun for a site) | "where your agents went on the internet", "website" |
| lead, child, spawn, orchestration | "main agent", "helper", "start a helper" |
| merge, diff, conflict, branch | Advanced pages only, and glossed once there |
| repository, repo, clone | "code project", "copy" (outside the GitHub screen) |
| run, turn | "job", "step" |
| transport, ACP | Advanced only |
| metered, subscription | "Pay for what you use", "Use your plan" |
| budget | "spending", "limit" |
| autonomy, yolo, approvals (as a setting name) | "Ask me first" / "Work without asking" |
| `POLVO_*`, `.env` | never in the app outside Advanced. Setup says "the setup code from the install", not `POLVO_SETUP_TOKEN` in the `.env` file |
| setup token | "setup code" |
| plugin `id`s, "space-scoped", "tenant" | never |
| "This is unsafe." alone | what happens and what to do about it |

Rules:

1. A label is what the owner gets, not what the system has. "Web search", not "Tavily".
2. A product name follows in brackets only where the owner must recognise it to act:
   "(OpenRouter)", "Claude Code".
3. Every row on a menu page has one line under it that a newcomer understands without opening it.
4. A number has its unit and its consequence: "$50 a month, then they stop and ask you".
5. A risky switch says what it removes ("no approval card") before it is switched on.
6. The word "Advanced" is the only word used for tucked-away options: not "Expert", "More options"
   or "Developer".
7. No exclamation marks in new copy. The one exception is setup's "Hi, I'm Polvo!", which exists
   today, is the landing page's line and is in the mascot's voice. It stays.

## 7. Frozen contracts

### 7.1 Destinations (`apps/web/src/layout/destinations.ts`)

```ts
export type DestinationScope = "me" | "space" | "server";

export interface Destination {
  to: string;
  label: string;
  gloss: string;
  icon: IconGlyph;
  keywords?: string;
  scope: DestinationScope; // new, required
}

export const SETTINGS_GROUPS: readonly DestinationGroup[]; // Basics, Your team, Connections, More
export const ADVANCED_GROUP: DestinationGroup;             // the rows of /settings/advanced
```

- The jump sheet searches `SETTINGS_GROUPS` and `ADVANCED_GROUP`: a page behind Advanced is still
  found by typing its name. Old words stay as `keywords` ("budget", "security", "leads", "merging",
  "programs").
- `PLUGIN_SCREENS` (GitHub) is drawn at the end of the Connections group.

### 7.2 Routes

| Route | State |
| --- | --- |
| `/settings`, `/settings/general`, `/settings/spaces`, `/settings/workspaces`, `/settings/credentials`, `/settings/budgets`, `/settings/about`, `/settings/github`, `/settings/notifications`, `/settings/leads`, `/settings/security` | all stay, same paths |
| `/settings/ai` | new: `AiSettings.tsx` |
| `/settings/account` | new: `AccountSettings.tsx` |
| `/settings/advanced` | new: `AdvancedSettings.tsx` |
| `/welcome` | stays, steps `you` and `lead` |
| `/start` | new: signed in, outside the app's frame (inside `RequireAuth`, outside `Shell`), drawn in `AuthFrame` |

Back targets: Leads, Security and Spaces go back to `/settings/advanced`; Spaces goes back to
`/settings` when the owner has more than one space.

### 7.3 Setup, before the account (`apps/web/src/routes/auth/steps.ts`)

```ts
export type StepId = "you" | "lead";

export interface Answers {
  name: string;
  email: string;
  password: string;      // never stored
  setupCode: string;     // never stored
  leadName: string;
  leadSeed: string | null;
  personality: string;
  team: string[] | null; // null = all starters
  message: string | null;
}

export const defaultSpaceName = (name: string): string; // "Sam's space"; "My space" when empty
```

- `stepsFor(status)`: `["you", "lead"]`. Without a main agent in the catalog and with starters,
  `lead` is the team checklist; with neither, `["you"]`.
- `POST /api/setup` body: unchanged (`setupInput` in `packages/shared/src/auth.ts`). `spaceName` is
  `defaultSpaceName(name)`. `team` is sent as today.
- The draft key becomes `polvo.welcome.v3`. A `v2` draft is read once for name, email, the main
  agent's fields, `team` and `message`; `spaceName` and `furthest` are dropped. The password and the
  setup code are never written, as today.
- An old address (`?step=hello|space|team|code|check|ready`) opens the nearest step that exists:
  `resolveStep` already falls back, and its fallback becomes `you`.
- A wrong setup code (403 `forbidden` while `tokenRequired`): back to `you`, error on the field.
  The other failures (409, 400, refused, offline) show on `lead`, as they do on `ready` today.

### 7.4 Setup, after the account (`/start`)

```ts
/** What `/start` shows, worked out from the server each time it opens. */
export type StartStep = "connect" | "hi" | "done";

/** Kept for this tab only, written when `POST /api/setup` answers. Holds no secret. */
interface StartHandoff {
  agentId: string | null;
  agentName: string;
  avatarSeed: string;
  firstMessage: string;
}
// sessionStorage key: "polvo.start.v1"
```

- `connect` when no program is ready in the active space. `hi` when one is ready and the handoff
  has a first message not yet sent. Otherwise `done`: go to the main agent's chat, or `/`.
- "Do this later" on `connect` goes to `hi` with "Open Ori's chat" as its one button.
- Without a handoff (a reload in another tab, another device) there is no `hi`: `/start` shows
  `connect` or goes to `/`. Nothing is lost; the chat is there.
- `/start` opened by a signed-in owner whose install is long set up goes to `/`.
- `useCompleteSetup` (`apps/web/src/api/auth.ts`) stops sending the first message; `/start` sends it
  with the calls that exist (`openAgentChat`, `sendThreadMessage`).
- `enterApp()` is called when `POST /api/setup` answers, then `navigate("/start")`.

### 7.5 The connect piece

```ts
// apps/web/src/components/programs/ConnectProgram.tsx
export function ConnectProgram(props: {
  /** A program plugin's id: "claude". */
  pluginId: string;
  /** Called once the program is ready. */
  onReady?: () => void;
}): ReactNode;

// apps/web/src/components/programs/usePrograms.ts
/** The space's program plugins and whether each is ready, from GET /api/plugins. */
export function useProgramPlugins(): { programs: ProgramState[]; anyReady: boolean; isPending: boolean };
```

- `HarnessInstall.tsx` and `HarnessSignIn.tsx` move from `apps/web/src/routes/plugins/` to
  `apps/web/src/components/programs/` (two areas use them now; AGENTS.md, "Where code goes"). The
  plugin page imports them from there. No copy stays behind.
- "Ready" is read from `PluginDto.status` for plugins that provide `harness`. Ayan: confirm the
  exact field against `pluginStatusSchema` in `packages/shared/src/plugins.ts` before building, and
  reuse `usePrograms` / `useRecheckPrograms` from `apps/web/src/api` if they already answer it.
- No new API route. Mock: `apps/web/src/mock/domains/plugins.ts` already serves these.

### 7.6 Advanced, and what was changed inside it

One wrapper, so "Advanced" reads the same everywhere and reports on itself:

```ts
// apps/web/src/components/Disclosure.tsx (added beside Disclosure; Disclosure itself is unchanged)
export function AdvancedDisclosure(props: {
  /** How many settings inside differ from their default. Omit where no default is known. */
  changed?: number;
  defaultOpen?: boolean;
  children: ReactNode;
}): ReactNode;
// summary: "Advanced" | "Advanced · nothing changed" | "Advanced · 1 changed" | "Advanced · N changed"
```

- Every disclosure labelled "Advanced" in settings, the plugin pages and the add sheets uses it.
  Other disclosures ("Paste a new token", "Demo states") stay plain `Disclosure`.
- `changed` is worked out on the client by a pure function per screen, from data the screen has
  already loaded. A setting with no declared default is never counted. A secret is never counted.
- Where the defaults come from, with no server change:

| Screen | Default | Source |
| --- | --- | --- |
| Plugin page | each field's `default` | the settings schema the page already draws (`settingsFieldSchema`) |
| Spending | single job: no limit; an agent: no limit | `null` in `BudgetDto` / `weeklyLimitUsd` |
| Folder | "Open pull requests without asking" off; check command empty | the folder's own fields. The target branch has no default the client knows: not counted. |
| Helpers and merging (the row on `/settings/advanced`) | 5, 1000, 25, 5 | new export `ORCHESTRATION_DEFAULTS` in `packages/shared/src/settings.ts`, which `spaceSettingsSchema` then reads, so the numbers are written once |
| Add-key sheet | name as prefilled; nothing else to change | local |

- A changed row inside wears a "Changed" `Badge`.
- The disclosure still opens by itself when a problem is inside it (`SchemaForm`, as today). It does
  **not** open by itself for a change: the count says it, and the two risky values are also named
  outside the disclosure (invariant 5).
- `advanced: true` on the plugin fields listed in section 5. No key, default or stored value
  changes.

### 7.7 Server

Nothing required. Two optional changes are open questions 1 and 2.

## 8. Invariants and failure modes

What must stay true. Each is a line for Vero.

1. **The setup code is still required** wherever `tokenRequired` is true, still checked only by the
   server, still constant-time, still rate-limited. The web never stores it (not in the draft, not
   in the handoff). If it arrives in the address (open question 2) it is read from the part after
   `#`, which browsers do not send to a server, and removed from the address at once.
2. **Nothing new works without an account.** `/start` and `ConnectProgram` call only signed-in
   routes. `GET /api/setup` gives an unclaimed visitor nothing more than today.
3. **`POST /api/setup` still works once** (409 after), with the same body, so an older client and
   the `firstAgent` field keep working.
4. **Hard deletes are unchanged**: same dialog, same phrase and password, same server check. Only
   the row that opens it moves.
5. **A risky setting is never on and out of sight**: approvals on "Approve automatically" (a line
   on the program's row in `/settings/ai`), "Open pull requests without asking" (a line on the
   folder's row) and no isolation (the banner in About) are each named in words on a page, outside
   any disclosure. The "N changed" count is an extra signal, never the only one.
6. **Every setting that exists today can still be reached and changed.** No stored value is
   rewritten by this work.
7. **Secrets stay write-only** on every screen that moves.
8. **A reload never loses the install.** Before the account, the draft restores all but the
   password. After it, `/start` is worked out from the server.
9. **Two tabs finishing setup**: the second gets 409 and "Go to sign in", as today.
10. **Each new and moved screen works** in light and dark, at 360 px, with `@polvo/ui` controls
    only, and with no face on a consent surface (the connect piece, the delete dialogs, the folder
    switch's confirmation).

Failure modes to design for:

- **Install fails or the vendor's sign-in is abandoned** on `connect`: the piece shows what failed
  and "Try again"; "Do this later" always works.
- **A program becomes ready in another tab**: "Check again", and the piece rechecks when the tab
  regains focus.
- **`POST /api/setup` makes the account but a later step fails** (it answers 201 with what it
  made): `agentId` may be null. `/start` then has no `hi` and goes to `/`.

## 9. For Pixel

Screens to draw, each in light and dark, at 360 px and at desktop width:

1. Settings home: four groups, thirteen rows, the owner on top; and the same with "AI connection"
   needing the owner.
2. AI connection: one program ready; none ready (the connect piece in place); two programs.
3. Advanced: the menu page with its first line and the flame last row.
4. Account.
5. Setup "You": with and without the setup code field; where the hello and the three promises go on
   a phone without pushing the form below the fold.
6. Setup "Your main agent": the collapsed team line and its "Change" state.
7. Setup "Connect": install running, sign-in waiting for a code, failed, and "the server cannot do
   this here".
8. Setup "Say hi": with a program, and without one.

Constraints from the structure: no screen whose only content is a button; one "Advanced"
disclosure per screen; the connect piece is the same component in setup and in Settings, so it
cannot depend on the setup frame; it carries no face (the host may sit above it in setup, as the
frame's title, if that reads right).

### Cross-review of the mockups

Read: the mockups' README, their index and the boards. They follow sections 3 and 4. Each place
they differ or add:

| # | Mockup | Verdict | Why |
| --- | --- | --- | --- |
| 1 | Add-key sheet for a known kind: three steps and one field; Name and "Who may use it" under Advanced | **Adopted** (section 5, slice S6), with one correction | The mock draws "Only on this website" as a field under Advanced. For a known kind it is read-only: the website is fixed by the kind. |
| 2 | Spending: presets $25, $50, $100, Other… | **Adopted** (section 5, S6) | Not the case rejected in question 6: it is one number, and "Other…" is today's sheet, so no option is added or lost. "No limit" lives behind "Other…". |
| 3 | "Advanced · N changed", a "Changed" badge, "1 changed" on the Advanced menu's rows | **Adopted** (section 7.6, S5 and S6) | Better than the plan's first rule (open by itself on a change): it reports without unfolding. Every default it needs is on the client already, except the four merge numbers, which become one export in `packages/shared`. |
| 4 | Two panes on desktop: the list stays, the section opens beside it | **Not in this branch** (owner question 4) | See below. |
| 5 | No progress dashes in setup | **Adopted** (section 4) | |
| 6 | "Hi, I'm Polvo!" keeps its exclamation mark | **Adopted** (section 6, rule 7) | |
| 7 | "AI connection", brain icon | **Adopted** | |
| 8 | "Say hi" prints "Agents stop and ask at $50 a month" | **Depends on owner question 1** | Drawn so the owner can see it. Removed if the answer is no. |

**Two panes, and why later.** It is drawn as "layout only", but it is not only CSS:

- Six of the thirteen rows (Agents, Skills, Who can ask whom, Plugins, Marketplace, and GitHub's
  sub-pages) open screens outside `routes/settings/` with their own bars and widths. In two panes
  either they leave the pane (the list vanishes on some rows and not others) or those five areas
  must learn to render inside it.
- `/settings` on desktop would show a section beside the list, so the address and the screen
  disagree, or `/settings` redirects by width. Back, the focus handle (`RouteHandle` in
  `layout/Shell.tsx`) and the 720 px reading column of `PageScaffold` all assume one column.
- The settings routes become nested under a layout route: every settings test that renders a page
  alone changes.
- Nothing in this plan depends on it, and the mockups say every screen works in one column.

So: a slice of its own after this branch (S9 below), as its own issue, designed against the
single-column screens once they exist. Pixel's boards stand as its brief.

Corrections for Pixel's next pass: the read-only website field (row 1); the home's row count is
thirteen, as drawn, not the "eleven" this plan first said; where a saved limit is "No limit" or an
unusual amount, the preset row needs its "Other… · $250 a month" state drawn.

## 10. Implementation slices

One branch (`feat/settings-ux`). A slice is one or a few commits. An arrow is a real dependency;
no arrow means the slices can be built at the same time in separate worktrees.

```
S1 words + destinations ──► S3 settings pages ──┐
S2 programs pieces ───────► S3                  ├──► S8 docs, design notes, tests sweep
                 └────────► S4 setup            │
S5 Advanced, counted ──► S6 screen-level tucking (folders, spending, keys, GitHub) ─┤
S7 installer link (only if question 2 is yes) ──┘
```

| Slice | What | Files | Proof |
| --- | --- | --- | --- |
| **S1** Words and destinations | `scope`, the four groups, `ADVANCED_GROUP`; the jump sheet reads both. | `apps/web/src/layout/destinations.ts`, `apps/web/src/layout/JumpSheet.tsx` | A test that every old label is still found by the jump sheet; a test that each destination has a scope. |
| **S2** Programs pieces | Move `HarnessInstall`, `HarnessSignIn`; add `ConnectProgram`, `useProgramPlugins`. | `apps/web/src/components/programs/*` (new), `apps/web/src/routes/plugins/PluginDetail.tsx` and whoever imports the two moved files | Tests move with the files. `ConnectProgram` test: not installed, needs sign-in, ready, cannot do it here. |
| **S3** Settings pages | Home regrouped; `AiSettings`, `AccountSettings`, `AdvancedSettings`; About slimmed; `DangerZone` split into its two rows; back targets; the chat notice points to `/settings/ai`. | `apps/web/src/routes/settings/{index,SettingsHome,AboutSettings,DangerZone,LeadsSettings,SecuritySettings,SpacesSettings}.tsx`, three new files, `settings.css`, `apps/web/src/routes/chat/sheets.tsx` | `apps/web/test/settings-screens.test.tsx` updated; both deletes still need phrase and password; browser pass in light and dark. |
| **S4** Setup | Steps `you`, `lead`; default space name; draft v3; `/start` with `connect` and `hi`; `useCompleteSetup` no longer sends the message. | `apps/web/src/routes/auth/{Welcome.tsx,steps.ts,lead.ts,index.tsx,auth.css}`, new `Start.tsx` and `start.ts` there, `apps/web/src/api/auth.ts`, the router file, `apps/web/src/mock/domains/auth.ts` | Unit tests for `stepsFor`, `resolveStep` with old addresses, the v2 draft, `defaultSpaceName`, `StartStep`. Browser pass of the whole flow on the mock and on a real fresh install, with and without a setup code, with and without a ready program. |
| **S5** Advanced, counted | `AdvancedDisclosure`; `advanced: true` on plugin fields; the plugin page counts changed fields; `ORCHESTRATION_DEFAULTS`. | `apps/web/src/components/Disclosure.tsx`, `packages/plugins/{claude,codex,cursor,antigravity,elevenlabs}/src/plugin.ts`, `packages/kernel/src/harness/billing.ts`, `packages/acp/src/settings.ts`, `apps/web/src/routes/plugins/{formState.ts,SchemaForm.tsx}`, `packages/shared/src/settings.ts` | Tests: the summary's four wordings; a saved "Approve automatically" reads "Advanced · 1 changed"; a secret is never counted; `spaceSettingsSchema` still defaults to 5, 1000, 25, 5; each plugin's manifest test still passes. |
| **S6** Tucking, screen by screen | Folders: the three per-folder items in one disclosure, a confirmation before "Open pull requests without asking" goes on, the state on the row. Spending: the preset row with "Other…", single job and per agent under Advanced with their count; rename. Keys: "Optional extras", the new labels, and the three-step sheet for a known kind with its read-only website. The Advanced menu shows "N changed" on "Helpers and merging". GitHub: one disclosure per repo. Agent editor: the limit per month. | `WorkspacesSettings.tsx`, `BudgetSettings.tsx`, `CredentialsSettings.tsx`, `AdvancedSettings.tsx`, `GithubRepos.tsx`, `GithubFixSettings.tsx`, `apps/web/src/routes/agents/editor/AdvancedSection.tsx` | `PRS_UNASKED_LABEL` is pinned by a test and does not change. Tests: a limit of $250 or "No limit" shows "Other…" and is not rewritten; a known kind's key is saved with the kind's own website whatever the sheet holds. `apps/web/test/github-settings.test.tsx` updated. |
| **S7** Installer link | Print the claim address with the code after `#`. | `deploy/workspace/install.sh`, `scripts/workspace-install.test.mjs` | The installer test; S4 reads it. |
| **S8** Docs and sweep | Rewrite the notes to match. | `docs/onboarding.md`, `docs/install.md` ("Claim your Polvo"), `apps/web/src/routes/settings/DESIGN.md`, `apps/web/src/routes/auth/DESIGN.md`, `apps/web/src/routes/plugins/DESIGN.md` | Every route, label and variable named in a doc exists in the code. |

**S9, after this branch, its own issue:** two panes on desktop (section 9). Files it will touch:
`apps/web/src/routes/settings/index.tsx` (a layout route), a new `SettingsLayout.tsx`,
`settings.css`, `apps/web/src/components/PageScaffold.tsx`, `apps/web/src/layout/Shell.tsx`. Not
started until S1 to S8 are merged.

S6 now needs S5 (`AdvancedDisclosure`) and, for the count on the Advanced menu, S3
(`AdvancedSettings.tsx`).

**Shared files, one writer at a time:** `apps/web/src/routes/settings/settings.css` (S3, S6),
`apps/web/test/settings-screens.test.tsx` (S3, S6), the router file (S3, S4),
`apps/web/src/mock/domains/plugins.ts` (S2, S5). Build S3 before S6, or give S6 its own CSS block
and merge S3 first. `docs/design/` is build history and is not edited (AGENTS.md); the new words
live in section 6 here and in the three `DESIGN.md` notes.

### Migration and compatibility

- **Database:** none. **API:** none. **Environment variables:** none added, none removed.
- **Existing installs:** every setting keeps its value and its address. What moves: where the row
  is. What an owner will notice: "Leads and merging" and "Security" are under Advanced, the
  programs list left About, and on plugin pages some fields are under "Advanced", whose toggle
  says how many of them were changed. A space limit that is not $25, $50 or $100 (or is "No limit")
  shows as "Other…" with its amount; it is not rewritten.
- **New installs:** the first space is named for the owner; the team is all starters unless
  changed; everything else as today.
- **Bookmarks and docs:** no path changes. `/welcome?step=…` with an old step opens the nearest one.
- **A setup in progress during the upgrade:** its `v2` draft is read once; the owner retypes the
  password, as after any reload.
- **Tests pinned on words** (`PRS_UNASKED_LABEL`, the GitHub words in `githubWords.ts`,
  `notificationWords.ts`): unchanged. The renamed labels ("Spending", "Network and safety checks",
  "Helpers and merging", the OpenRouter row) need their assertions updated in the slice that
  renames them.

## 11. Open questions for the owner

Each can be answered "yes" or "no". The recommendation is in bold.

1. **Start new installs with a $50 a month spending limit?** **Yes.** Today a new owner who pastes a
   pay-as-you-go key has no ceiling unless they open Spending (what a new space gets was not
   confirmed in `packages/db`; check before S6). Agents would pause and ask at $50; the "Say hi"
   screen says so, and Spending changes it in one tap. New installs only; existing ones are not
   touched. If no, the line on "Say hi" is removed.
2. **Put the setup code in the installer's link** (`https://…/welcome#code=…`), so nobody copies
   it by hand? **Yes.** The part after `#` is not sent to the server or the proxy, so it stays out
   of logs; the page reads it and removes it from the address. The code works once. It is printed
   in the terminal already.
3. **Stop asking for the first space's name in setup** and call it "Sam's space"? **Yes.** General
   renames it.
4. **Two panes on desktop in this branch?** **No: next, as its own issue.** It reaches into the
   app's layout and five areas outside settings (section 9). Everything else ships without it.
5. **Rename "Budget" to "Spending"?** **Yes.** The address and the search word "budget" stay.
6. **Presets (Careful, Balanced, Hands-off) on "Helpers and merging"?** **No.** It is under
   Advanced now; presets would be new words for a page few open.
7. **Offer only Claude Code in setup's "Connect" step**, the other programs one link away in
   Settings? **Yes.** It is the only program on by default, and whether the ready-made agents run on
   another program alone was not verified (Ayan confirms in S2; if they do not, that is a bug to
   file).
8. **Add "change password" to Account in this branch?** **No: open an issue**, build it with the
   invite work, which needs it anyway. No such screen or route exists today.

Decided without the owner (say so if you disagree): the name "AI connection"; "Hi, I'm Polvo!"
keeps its exclamation mark; no step counter in setup; the team is all four starters unless
"Change" is opened; presets on Spending; "Advanced · N changed".

To verify while building, not to decide: whether signing in with a Claude account sets Billing to
"Use your plan" by itself. If not, a plan user's work is counted at API prices and a $50 limit
bites for no reason; fix it in S2 before question 1 ships.

## 12. Not in this work

- Invites, people and per-person limits. Section 3 leaves room; nothing is built.
- New options of any kind.
- A redesign of the Plugins list, the Marketplace, the agent editor or the GitHub screen beyond the
  disclosures named above.
- Changing what any limit, guard or check does.

## 13. Owner answers (2026-12-03)

The owner accepted every recommendation in section 11:
1. **Yes.** New installs start with a $50/month spending limit. Verify the subscription-billing point in S2 first.
2. **Yes.** The setup code goes in the installer's link after `#`.
3. **Yes.** Setup no longer asks for the space's name; the space is called "<Name>'s space".
4. **No.** Two-pane desktop is a separate issue (S9), after this branch.
5. **Yes.** "Budget" becomes "Spending".
6. **No.** There are no presets for "Helpers and merging".
7. **Yes.** Setup's Connect step offers only Claude Code.
8. **No.** "Change password" is built with the invite-only accounts work (#152).
