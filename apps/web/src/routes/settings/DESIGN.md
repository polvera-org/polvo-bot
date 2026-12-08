# Settings: design note

Who is here: the owner, usually once, setting something up and leaving. They are not technical.
Every section is a page reached from the home list; the sheet is for short tasks (add, rename,
replace a secret). One primary action per screen, in the bar (floating on a phone).

## Layout choice

Considered: (a) one long settings page with anchors; (b) a home list that opens one calm page per
section, like a messenger's settings. Chose (b): it matches `ux.md` (one thing per screen), every
section is a real URL, and each page stays short enough for a phone.

## The settings sidebar (tablet and desktop)

From 768 px the sidebar beside the page belongs to the place you are in. In Settings (and on the
screens tucked into it: Agents, Skills, Who can ask whom, Plugins, Marketplace) it lists the
sections instead of the agents, a split of list and page like a desktop app's settings
(`SettingsSidebar.tsx`, registered in `layout/sidebars.tsx`).

- **Top to bottom:** the sidebar's band as everywhere (the space, Search), a "Search settings"
  field, then Your account (and Spaces, with more than one space) and the four groups of the home
  under their mono labels, in the home's words and glyphs. GitHub joins Connections while its
  plugin is on, as on the home.
- **The open section is lit** (the row's selected fill), and so is the row of the page it sits
  under: an agent's editor lights Agents, the pages behind Advanced light Advanced.
- **No back arrow** on a section's page while the sidebar is beside it: the list it would go back
  to is on screen. A page deeper than a section (Helpers and merging, under Advanced) keeps its
  arrow to that section.
- **Search settings** narrows the rows by the words the jump sheet knows (old names included);
  while it has words, the pages behind Advanced are listed too. Nothing matching says so in words.
- **The one warning it carries:** a lime dot on "AI connection" while no program is ready, read out
  as "Not connected". The other values (counts, this month's spend) stay on the home.
- **`/settings` stays the overview** at every width: the rows with their values. Each section is
  still its own address, so a link, a reload or turning a tablet lands on the same page.
- **Phone, and a tablet screen that took the whole width:** no sidebar beside the page; the home
  list → section page → back flow is unchanged.
- **Width:** the sidebar's right edge can be dragged between 264 px and 480 px (at most 40% of the
  window), or moved with the arrow keys once focused (Shift for bigger steps, Home and End for the
  ends); a double-click, or Enter on the focused edge, goes back to the frame's width. Kept on this device. Rows keep one line
  and end in an ellipsis at the narrow end.

## Screens

| Route | First thing seen | Primary action | Tucked away |
| --- | --- | --- | --- |
| `/settings` | "Your account" on top, the current space only when there is more than one, then four calm groups: Basics, Your team, Connections, More | none (it is a menu) | nothing; "AI connection" says "Not connected" in words when no program is ready |
| `/settings/ai` ("AI connection") | each program switched on in this space, with its state in words; one that is not ready shows the connect piece in place (the same as setup's) | none; each row acts on itself | the programs switched off are one row away ("Use another program", Plugins); a program whose approvals are on "Approve automatically" says "Works without asking you first" on its row |
| `/settings/account` ("Your account") | who is signed in | none; Change password and Sign out are quiet rows | "Delete account" last, in flame (the same dialog as before); Change password opens a small sheet (current password, new one with setup's "8 characters or more." hint); a wrong current password is said under its field, success is a toast that says other devices were signed out |
| `/settings/general` | Appearance: three big choices that preview at once | none (theme applies instantly); "Save" only for the space name and time zone | demo reset on the mock only |
| `/settings/workspaces` ("Folders": the word "workspace" is never shown) | one sentence on what a folder is, then the list | Add a folder | per folder, one "Advanced · N changed": target branch, check command, "Open pull requests without asking" (switching it on asks first; while on, the folder's row says so outside the disclosure) |
| `/settings/credentials` ("Keys & logins") | a reassurance line, then keys by what they are for; the optional extras (OpenRouter, web search) as one group with three numbered steps each | Add a key | a known kind opened from its row shows only the secret; its name, who may use it and where it may be sent sit under Advanced |
| `/settings/budgets` ("Spending"; the address and the search word "budget" stay) | what was spent this month, as one calm bar, then the space's monthly limit as presets ($25, $50, $100, Other…) | a preset saves at once; Other… opens a sheet | the per-job and per-agent limits, under "Advanced · N changed" |
| `/settings/github` (row under "Connections" while the plugin is on) | the bot account and its token's state; before a token, a four-step setup guide and the paste field | none in the bar; each row acts on itself | per repo, one "Advanced · N changed": where fixes land, checks, who may answer, daily limits (counted against their defaults); while fixes land on any pull request's branch, the repo's row says so outside it; "Demo states" on the mock only |
| `/settings/notifications` | this device: on, off, blocked, or "Add Polvo to your Home Screen first" on an iPhone in Safari | Turn on notifications (the permission prompt opens only from this click) | the per-kind switches and the device list sit below; "Send a test" at the end of the list |
| `/settings/advanced` ("Advanced") | a menu of what most people never change: Helpers and merging (`/settings/leads`), Network and safety checks (`/settings/security`), Spaces (`/settings/spaces`) | none (it is a menu) | "Delete this space" last, in flame (the same dialog as before); Helpers and merging says "N changed" |
| `/settings/about` | the version, where polvo runs and what that means for safety; Version links to Updates | none | the no-isolation warning stays here in flame, one tap from the home |
| `/settings/updates` ("Updates", install owner only) | this install's version and channel, then the newest official release | "Update to <version>" (asks first); without the server's update helper, the `sudo polvo upgrade` command to run instead | pre-releases under Advanced, behind a flame warning, unticked unless the install runs one |

**Advanced, everywhere.** A screen with settings most people never change has one disclosure,
"Advanced · N changed" (or "nothing changed"), closed by default. It counts only settings with a
known default that differ from it, never secrets. Inside, a changed field carries a "Changed"
badge. A risky setting (approvals on "Approve automatically", pull requests opened without asking,
fixes committed onto any pull request's branch on GitHub, no isolation) is never only inside one:
it is named in words on the page too. Plugin settings pages
(`SchemaForm`) do the same for the fields their plugin marks `advanced`.

## Direction A

Every section is rows printed on the page: a small mono label, then rows ruled by hairlines
(`RowGroup`). Nothing is a card and nothing sits in a box inside a group. An icon at the start of
a row is printed on the row with no tile behind it. Icons are Phosphor through the kit's `Icon`.

- **One ink button per screen**: the bar's primary action. A row's own action ("Add key",
  "Switch", "Check", "Replace") is an edged pill.
- **General**: the theme preview is a piece of a chat printed on the page, with no frame: Polvo's
  words on the paper next to its face, yours in the one bubble.
- **Spending**: the amount is a heavy number on the page. The bar is sky while money is simply being
  spent, lime (your turn) close to the limit, flame at it, always with words.
- **Hard deletes** (Your account, Advanced): one row each, in flame words, last on its page. The delete dialog is the most serious consent
  in the app, so it is plain and has no mascot or expressions: a flame edge where an approval
  wears ink (flame means "this cannot be undone"), the warning in flame words behind a small flame
  mark, the list of what goes marked in flame, and the kit's solid flame confirm. The behaviour is
  unchanged: the confirm stays off until `sudo delete <space name>` matches exactly and a password
  is typed, and the server checks both again.

## States

- First use and empty: workspaces and keys teach in one line plus the same action as the bar.
  Spaces and spending are never empty (there is always a space).
- Loading: skeleton rows (`QueryView`). Error: banner with Try again, the frame stays.
- A lot of content: rows wrap their second line; nothing is truncated without a title.
- Phone at 360 px: one column, sheets rise from the bottom, no horizontal scroll (the spend bar
  and rows use `min-width: 0`).
- Wide desktop: the 720 px reading column.
- Both themes: only tokens; selected is a fill and hover an overlay.

## Words

Checked against the glossary: "Keys & logins" (not credentials); "A folder of work an agent can
open: usually a project's code" (not repository); "programs" for harnesses (with the names
Claude Code and Cursor); "space" glossed on its screen. No token counts anywhere. No "tenant".

## GitHub (`/settings/github`)

The plugin's own screen, for a non-engineer (contract: `docs/plans/health-github.contract.md`).
Top to bottom: the connection, the repositories, recent activity, "Pause everything".

- **Connection.** Before a token: four numbered steps printed on the page (bot account, add it to
  the repos, a fine-grained token with the permissions listed and a link to GitHub's page,
  paste it). After: the bot's login and avatar, the token's state as a `StatusPill` (done,
  lime for expiring or a missing permission, flame for expired or not accepted) with GitHub's
  message and the fix (between them, in the warning colour, the line that the review loop waits
  while the token is known to lack Actions: Read, `loopMissing`), Check again, a "Paste a new token" disclosure (open by itself when the
  token no longer works) and Disconnect (a plain ink confirm: nothing is deleted). The paste
  field, the disconnect and the reset dialogs are consent surfaces: no face anywhere on them.
- **Repositories.** One row each, printed on the group: the Reviewer's face shows the last run's
  state (sleeping while paused), the name with a lock for private, the last activity and today's
  use against the limits (lime words when a limit is reached). Under it the two switches (Auto
  fix stays off with the reason until Auto review is on and the bot can push), the program
  picker (the kit's `Select`), and one Advanced holding where fixes land, the checks, who may
  answer and the daily limits. A repo whose automation
  was edited shows "Custom automation" with a link to it and Reset… (a flame-edged confirm: the
  edits cannot be brought back) instead of the switches. A search box appears above 8 repos.
- **Recent activity.** The Reviewer's face per run, the state in words, the findings, plain-text
  PR title, links out. An escalated run says it waits for you and links to the automation run
  where the yes or no lives. "Show older" pages by cursor. It refreshes every 2 s while a run is
  going, every 30 s otherwise, and not at all in a hidden tab.

## Notifications (`/settings/notifications`)

Per owner, not per space: a phone is turned on once and hears from every space. Asking the
browser for permission is consent, so the screen is words, switches and buttons only, with no
face. Top to bottom: this device (a `StatusPill` and one line on what to do), "Tell me when" (two
switches: something needs your OK; a task is done or failed, only while no window of Polvo is in
view), then the devices, each with remove, and "Send a test". On an iPhone in a Safari tab the
device row says "Add Polvo to your Home Screen first" with three numbered steps and no button.
Without server keys it says notifications are off on this server and names the three variables.

## Moments of delight

General: the preview changes the moment the theme is picked. Keys: after saving, the secret
field empties and the row says "Saved. It will not be shown again." Spending: the bar fills in sky
and turns lime when close to a limit, with words as well as colour.
