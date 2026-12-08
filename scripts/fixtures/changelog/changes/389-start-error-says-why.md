---
section: Fixes
issues: [389]
---
**"Could not start a conversation (Internal error)" now says why.** When Codex, Antigravity,
crabagent or another ACP agent fails at start, on resume or mid-answer with a generic error, the
chat card now adds the agent's own reason on one short line, for example "Codex could not start
a conversation (Internal error: Codex did not return any models)". That line is redacted whole
(the run's token, stored keys, token shapes and values under keys such as `token`) before it is
cut to length, so no part of a secret reaches the card. The server log gets the whole error ("an
agent call failed": run, harness, call, code and details), with the run's token and stored keys
masked. Before, the reason was dropped and nothing was logged.
