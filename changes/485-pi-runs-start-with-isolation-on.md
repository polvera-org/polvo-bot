---
section: Fixes
issues: [485]
---
**pi runs start again on a server with isolation on.** Every pi run was refused with "A secret
would have reached pi's environment": the proxy address that gives a run its network carried the
run's token for polvo's tools. Each run's network now has a token of its own, revoked when the run
ends however it ends, so the proxy variables of an isolated run's environment hold only that
network token, never the tools token. When pi still refuses a run for this reason, the message
names the variable, never its value. Security: on earlier versions with isolation on, the runs of
every other harness had their tools token in those proxy variables; the run user could already
read the same token from the harness's tools config file, which is unchanged.
