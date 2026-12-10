---
section: Fixes
issues: [522]
---
**A message no longer drops out of "work without asking" because one read of the agent's setting failed.**
When the engine could not re-read the agent's setting as a run started, it took that as "off" and
said nothing, so one message of a chat ran on the agent's own computer and the next asked for
approval. It now keeps the setting the message was queued with, logs the failed read and says so in the run log.
