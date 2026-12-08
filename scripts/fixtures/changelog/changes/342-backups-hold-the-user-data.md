---
section: Server install
issues: [342]
---
**Backups hold the database and the user data, not build output.** `polvo backup`, and the
backup `polvo upgrade` takes first, now archive the database plus agents' memory, published
pages, `policy/`, `harness-state/`, `known_hosts`, the scratch folders (without the
`node_modules`, `target`, `.cache`, `.npm`, `.venv` and `__pycache__` in them) and the chats'
attachments in checkouts. Agent homes (build folders, caches, downloads, the CLIs' sign-ins and
conversations), the rest of the checkouts and the mirrors are left out: on a large install that
was many gigabytes and minutes per upgrade, and those stay only on the install. `polvo restore`
of such a backup puts the database and that data back and leaves the rest of the data folder as
it is, so going back after a failed upgrade still returns the database to before the migration;
the folders of spaces the restored database does not have move to a folder only root can open.
`polvo backup --full` keeps the whole data folder, as before, for a move to another machine. A
`restore.sh` from before this change refuses the new kind of backup instead of emptying the
data folder.
