# Deleting a space or the account

Both live in **Settings › About**, under "Danger zone". Both are hard deletes and cannot be undone.
Archiving a space is the reversible option.

## Confirming

The dialog lists what goes, then asks for two things:

- the phrase `sudo delete <space name>`, typed exactly (spaces at either end are ignored), and
- the owner's password.

The server checks both again, whatever the app did. Only the space's owner can delete it, and only
the owner can delete the account. Tries are rate-limited per address, as sign-in is. A wrong phrase
answers 400 `validation_error`; a wrong password answers 403.

| Action | Route | Body |
| --- | --- | --- |
| Delete one space | `DELETE /api/spaces/:id` | `{ confirm, password }` |
| Delete the account | `DELETE /api/account` | `{ spaceId, confirm, password }` (the phrase names that space) |

## What gets deleted

**A space.** Its runs and automations stop first. Then its database schema (on SQLite, its file
`db/spaces/<schema>.db`) and its rows go. Then its folders under the data folder:

| Folder | What it held |
| --- | --- |
| `repos/<hex>/` | workspace mirrors (polvo's own clones) |
| `checkouts/<hex>/` | session checkouts, with the agent's copy of each file attached in a chat |
| `scratch/<hex>/` | scratch folders of chats without a workspace |
| `memory/<hex>/` | the agents' memory |
| `agent-home/<hex>/` | the harness's home for the space |
| `harness-state/<hex>/` | what harnesses keep across runs (Cursor's chats) |
| `policy/<hex>/` | the older permission-rules file |
| `attachments/<hex>/` | the copies polvo keeps of files attached to chats, by you or by agents, one folder per chat |
| `runs/<run id>/` | one folder per run of the space |

If the database part fails, the space is opened again and nothing is lost.

**The account.** Every space as above, plus the owner, every session and sign-in, and the setup
claim, so the next visit runs first-run setup again. It also empties every run folder, unfinished
page uploads and the stored SSH known hosts. The browser is signed out.

## Leftovers

A folder that cannot be removed does not stop the rest. It is logged (its path under the data folder
and an error code, nothing else) and returned as `{ leftovers: [...] }`. The app says how many
folders were left and points to the server's log, so you can remove them by hand.

What is never touched:

- A workspace that is one of your own folders, not a clone polvo made. It is yours.
- Anything outside the data folder: Claude Code's or Cursor's own conversation history, your git
  remotes and anything already pushed, published copies you downloaded.
- `apps/api/.env` and the Postgres container.
- Anything on your ElevenLabs account from the Voice calls plugin: the `Polvo: <name>` agents, the
  `polvo_voice_key_<key id>` secret, and whatever ElevenLabs keeps of your calls. Delete them on
  ElevenLabs. ([voice.md](voice.md))
