# Settings: design note

Who is here: the owner, usually once, setting something up and leaving. They are not technical.
Every section is a page reached from the home list; the sheet is for short tasks (add, rename,
replace a secret). One primary action per screen, in the bar (floating on a phone).

## Layout choice

Considered: (a) one long settings page with anchors; (b) a home list that opens one calm page per
section, like a messenger's settings. Chose (b): it matches `ux.md` (one thing per screen), every
section is a real URL, and each page stays short enough for a phone.

## Screens

| Route | First thing seen | Primary action | Tucked away |
| --- | --- | --- | --- |
| `/settings` | the owner and the current space, then four calm groups | none (it is a menu) | nothing |
| `/settings/general` | Appearance: three big choices that preview at once | none (theme applies instantly); "Save" only for the space name and time zone | demo reset on the mock only |
| `/settings/spaces` | the spaces as rows, the current one marked | Add a space | archive is in a row's menu |
| `/settings/workspaces` ("Folders": the word "workspace" is never shown) | one sentence on what a folder is, then the list | Add a folder | git branch, clone address under "Advanced"; the git words appear only in that disclosure |
| `/settings/credentials` | a reassurance line, then the model-routing row, then keys by what they are for | Add a key | which sites it may be used on (Advanced) |
| `/settings/budgets` | what was spent this month, as one calm bar and a list of who spent it | Edit the limits through rows | per-job limit |
| `/settings/github` (row under "Connected services" while the plugin is on) | the bot account and its token's state; before a token, a four-step setup guide and the paste field | none in the bar; each row acts on itself | daily limits under a disclosure per repo; "Demo states" on the mock only |
| `/settings/notifications` | this device: on, off, blocked, or "Add Polvo to your Home Screen first" on an iPhone in Safari | Turn on notifications (the permission prompt opens only from this click) | the per-kind switches and the device list sit below; "Send a test" at the end of the list |
| `/settings/about` | who is signed in | none; Sign out is a quiet row | the programs list is a group, not a table; "Danger zone" last: delete this space, delete account (each a dialog that lists what goes, then asks for `sudo delete <space name>` and the password) |

## Direction A

Every section is rows printed on the page: a small mono label, then rows ruled by hairlines
(`RowGroup`). Nothing is a card and nothing sits in a box inside a group. An icon at the start of
a row is printed on the row with no tile behind it. Icons are Phosphor through the kit's `Icon`.

- **One ink button per screen**: the bar's primary action. A row's own action ("Add key",
  "Switch", "Check", "Replace") is an edged pill.
- **General**: the theme preview is a piece of a chat printed on the page, with no frame: Polvo's
  words on the paper next to its face, yours in the one bubble.
- **Budget**: the amount is a heavy number on the page. The bar is sky while money is simply being
  spent, lime (your turn) close to the limit, flame at it, always with words.
- **Danger zone** (About): two rows in flame words. The delete dialog is the most serious consent
  in the app, so it is plain and has no mascot or expressions: a flame edge where an approval
  wears ink (flame means "this cannot be undone"), the warning in flame words behind a small flame
  mark, the list of what goes marked in flame, and the kit's solid flame confirm. The behaviour is
  unchanged: the confirm stays off until `sudo delete <space name>` matches exactly and a password
  is typed, and the server checks both again.

## States

- First use and empty: workspaces and keys teach in one line plus the same action as the bar.
  Spaces and budgets are never empty (there is always a space).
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
  picker (the kit's `Select`), and the daily limits under a disclosure. A repo whose automation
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
field empties and the row says "Saved. It will not be shown again." Budget: the bar fills in sky
and turns lime when close to a limit, with words as well as colour.
