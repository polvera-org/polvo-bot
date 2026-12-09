---
section: Fixes
issues: [485]
---
**pi runs start again on a server with isolation on.** Every pi run was refused with "A secret
would have reached pi's environment": the proxy address that gives a run its network carried the
run's token for polvo's tools. Each run's network now has a token of its own, so the run's commands
can no longer call polvo's tools with it, whatever the harness. When pi still refuses a run for
this reason, the message names the variable, never its value.
