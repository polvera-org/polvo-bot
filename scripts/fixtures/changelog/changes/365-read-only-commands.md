---
section: Fixes
issues: [365]
---
**A command that only reads is no longer refused for naming a control file.** A search such as
`grep -rn "\.agents" <folder>` or `ls .pi/` used to stop an agent with "it touches .agents,
which can start programs"; now it is asked, or allowed when the agent works without asking, like
any other command. Only `grep`, `rg`, `ls`, `cat`, `find`, `head`, `tail` and `wc`, joined by
pipes or `&&`, count; a redirect, `find -delete`/`-exec`, a `$(…)` or a glob still refuses. A
file change is judged by its path: an Antigravity edit of the agent's own notes whose old or new
text mentions `.agents` is allowed again. Writing, moving or deleting a control file stays
refused, on the ACP agents and pi alike.
