---
section: Contributing
issues: [621]
---
**A plugin can serve a folder of static files without changing core.** The kernel has a static
folders point: a plugin provides `staticFolderKey("<id>")` with the folder's absolute path, and
the API serves it at `/api/static/<id>/` to signed-in users. Only GET and HEAD are taken (405
otherwise), a folder answers its `index.html`, and nothing outside the folder is ever sent: dot
segments, encoded steps, null bytes, hidden files and links that lead out all answer 404. The
files run no script and cannot be framed. No plugin uses it yet; it is the seam a future
publishing service plugs into.
