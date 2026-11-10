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

## Moments of delight

General: the preview changes the moment the theme is picked. Keys: after saving, the secret
field empties and the row says "Saved. It will not be shown again." Budget: the bar fills in sky
and turns lime when close to a limit, with words as well as colour.
