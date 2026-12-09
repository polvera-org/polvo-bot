---
section: Fixes
issues: [450]
---
**pi's file tools are judged by where their path lands.** A read, write or edit by pi through a
link, a `..` or `~` into Claude's settings folder, pi's own folder or polvo's run folder is now
refused like one straight into it, as on the ACP agents since #446, and so is a path polvo cannot
follow (a loop of links, a folder it may not read). An upper-case spelling of those folders is
refused too, and so is a read whose other spelling, the one pi opens when the path is missing (a
curly apostrophe, the NFD form, a macOS screenshot name), lands there. Outside a computer run pi's home folder is inside polvo's run folder, so a `~` path
there is refused, as the same path written out already was.
