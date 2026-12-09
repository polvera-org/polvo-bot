---
section: Fixes
issues: [102]
---
**A channel message no longer lands in a deleted agent's chat.** When a direct message or a Slack
thread used to talk to an agent that has since been deleted, its next message answered with an
error. It now starts a new chat with the agent who answers the channel, and the old chat stays
archived and readable, marked "Agent deleted".
