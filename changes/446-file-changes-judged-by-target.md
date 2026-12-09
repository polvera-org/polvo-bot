---
section: Fixes
issues: [446]
---
**A file change is judged by where it lands, not by what it says.** On Claude Code and the other
ACP agents, a write or edit whose text names Claude's settings folder is allowed, or asked, like
any other change: a notebook cell's new text no longer counts as a path either. The path is now
followed to where it really lands, so a write through a link or a `..` into a control folder or
polvo's run folder is refused like a write straight into it, and so is a path polvo cannot follow
(a loop of links, a folder it may not read).
