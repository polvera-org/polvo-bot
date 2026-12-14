---
section: Chat
issues: [553, 554]
---
**`/compact` lets the program compact its own conversation.** On Claude Code, Codex and pi,
`/compact` now asks the program to compact in place: the agent keeps its conversation, with the
program's own summary, instead of starting over from a short note by Polvo. Where a program cannot
(Cursor, or when its own compaction fails), Polvo's summary is longer and organised, sized to the
chat, ends with the folder's current state and brings the last few turns along word for word. A
message sent while `/compact` runs now starts as soon as it is done.
