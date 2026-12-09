---
section: Fixes
issues: [478]
---
**pi runs with Polvo's tools start on a deployed workspace again.** Under users isolation a pi run
stopped before it began with "EPERM: operation not permitted, chmod … mcp.json": polvo gave the
file to the run user and then tried to change its mode, which the workspace container may not do.
polvo now sets the mode first, for the tools file and the key file alike; owners and modes are the
same as before.
