---
section: Agents
issues: [644]
---
**Set when crabagent compacts a conversation, per model and per agent.** Each crabagent model now
carries a compaction target: a share of its context window from 1 to 100 %, set for every model
under Compact at or per model under Model context on the plugin page (crabagent's own default is
40 %). An agent can set its own target under Advanced, Long conversations, which wins over the
model's; leave it empty for the model's default. The SubQ Savant models now carry their true
4M-token window, so they no longer compact near 52k tokens as if they had crabagent's 128000-token
fallback.
