---
section: Fixes
issues: [227]
---
**A folder that could not be prepared now says why.** A run that could not use a folder said only
that it "could not be prepared". It now names the cause: its base branch does not exist on the
remote (naming the branch), the remote refused or asked for a login, the repository was not
found, or the remote could not be reached. A folder whose copy failed names the same cause on its
row in Settings. Saving a folder's target branch now checks it against
the remote: a branch the remote does not have is refused in the dialog, and one polvo cannot check
(offline, or the folder is still being copied) is saved with a warning that says so.
